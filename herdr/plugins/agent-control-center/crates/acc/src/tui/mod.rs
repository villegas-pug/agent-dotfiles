//! TUI del Agent Control Center: bucle de eventos, hilos de datos y ejecución de trabajos.

pub mod app;
pub mod data;
pub mod delegate;
pub mod hit;
pub mod jobs;
pub mod markdown;
pub mod theme;
pub mod ui;

#[cfg(test)]
mod tests;

use app::App;
use data::{Collector, Live, Snapshot};
use hit::Tab;
use hoc::herdr::pipe::Pipe;
use hoc::herdr::HerdrCli;
use hoc::state::state_root;
use ratatui::crossterm::event::{
    self, DisableMouseCapture, EnableMouseCapture, Event, KeyEventKind,
};
use ratatui::crossterm::execute;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Arc;
use std::time::Duration;

pub struct Options {
    pub view: Option<String>,
    pub compact: bool,
    pub caller: Option<String>,
}

enum Msg {
    Snapshot(Box<Snapshot>),
    Done(hoc::Result<jobs::Outcome>),
}

const POLL: Duration = Duration::from_secs(2);

/// Contexto de invocación del plugin [V S6].
struct Invocation {
    caller: Option<String>,
    cwd: String,
    workspace: String,
}

fn plugin_context() -> Value {
    std::env::var("HERDR_PLUGIN_CONTEXT_JSON")
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or(Value::Null)
}

/// Variables que la acción `open` pasa al pane: el contexto del invocador no está garantizado en el pane abierto.
pub fn caller_env() -> Value {
    let context = plugin_context();
    let mut env = serde_json::Map::new();
    let fields: [(&str, &[&str]); 3] = [
        ("ACC_CALLER", &["focused_pane_id"]),
        ("ACC_CWD", &["focused_pane_cwd", "workspace_cwd"]),
        ("ACC_WORKSPACE", &["workspace_label", "workspace_id"]),
    ];
    for (key, sources) in fields {
        if let Some(value) = sources
            .iter()
            .find_map(|s| context[*s].as_str().filter(|v| !v.is_empty()))
        {
            env.insert(key.into(), json!(value));
        }
    }
    Value::Object(env)
}

/// Prioridad: argumento `--caller` → variables `ACC_*` de la acción → contexto propio del plugin → directorio actual.
fn invocation(options: &Options) -> Invocation {
    let context = plugin_context();
    let var = |key: &str| std::env::var(key).ok().filter(|s| !s.is_empty());
    let text = |key: &str| {
        context[key]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    };
    let caller = options
        .caller
        .clone()
        .or_else(|| var("ACC_CALLER"))
        .or_else(|| text("focused_pane_id"))
        .filter(|p| hoc::spec::valid_identifier(p, 64));
    let cwd = var("ACC_CWD")
        .or_else(|| text("focused_pane_cwd"))
        .or_else(|| text("workspace_cwd"))
        .or_else(|| {
            std::env::current_dir()
                .ok()
                .map(|p| p.display().to_string())
        })
        .unwrap_or_default();
    let workspace = var("ACC_WORKSPACE")
        .or_else(|| text("workspace_label"))
        .or_else(|| text("workspace_id"))
        .unwrap_or_default();
    Invocation {
        caller,
        cwd,
        workspace,
    }
}

/// Hilo de recolección: refresca cada 2 s o al recibir una señal (evento de Herdr o trabajo terminado).
fn spawn_collector(tx: Sender<Msg>, wake: Receiver<()>, live: Arc<AtomicU8>, root: PathBuf) {
    std::thread::spawn(move || {
        let own_pane = std::env::var("HERDR_PANE_ID").ok();
        let mut collector = Collector::default();
        loop {
            let snapshot = match HerdrCli::new() {
                Ok(api) => {
                    let mut s = collector.collect(&api, &root, own_pane.as_deref());
                    if s.live != Live::Offline {
                        s.live = if live.load(Ordering::Relaxed) == 1 {
                            Live::Events
                        } else {
                            Live::Polling
                        };
                    }
                    s
                }
                Err(e) => Snapshot {
                    error: Some(e.message),
                    live: Live::Offline,
                    ..Snapshot::default()
                },
            };
            if tx.send(Msg::Snapshot(Box::new(snapshot))).is_err() {
                return;
            }
            match wake.recv_timeout(POLL) {
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return,
                _ => while wake.try_recv().is_ok() {},
            }
        }
    });
}

/// Hilo de eventos: suscripción al socket; cada evento pide un refresco. Reintenta si se corta.
fn spawn_events(wake: Sender<()>, live: Arc<AtomicU8>) {
    std::thread::spawn(move || loop {
        let subscriptions = json!([
            {"type": "pane.agent_status_changed"}, {"type": "pane.created"}, {"type": "pane.closed"},
            {"type": "pane.agent_detected"}, {"type": "pane.updated"}
        ]);
        if let Some(Ok(events)) = Pipe::from_env().map(|p| p.subscribe(subscriptions)) {
            live.store(1, Ordering::Relaxed);
            for _ in events {
                if wake.send(()).is_err() {
                    return;
                }
            }
        }
        live.store(0, Ordering::Relaxed);
        std::thread::sleep(Duration::from_secs(5));
    });
}

pub fn run(options: Options) -> i32 {
    let inv = invocation(&options);
    let root = state_root();
    let tab = options
        .view
        .as_deref()
        .and_then(Tab::parse)
        .unwrap_or(Tab::Agents);
    let mut app = App::new(
        tab,
        options.compact,
        inv.caller.clone(),
        &inv.cwd,
        &inv.workspace,
    );
    let (tx, rx) = channel::<Msg>();
    let (wake_tx, wake_rx) = channel::<()>();
    let live = Arc::new(AtomicU8::new(0));
    spawn_collector(tx.clone(), wake_rx, live.clone(), root.clone());
    spawn_events(wake_tx.clone(), live);
    if tab == Tab::Delegate {
        app.switch(Tab::Delegate);
    }

    let mut terminal = ratatui::init();
    let _ = execute!(std::io::stdout(), EnableMouseCapture);
    let outcome = (|| -> std::io::Result<()> {
        while !app.quit {
            while let Ok(msg) = rx.try_recv() {
                match msg {
                    Msg::Snapshot(s) => app.set_snapshot(*s),
                    Msg::Done(result) => app.finish(result),
                }
            }
            terminal.draw(|frame| ui::render(frame, &mut app))?;
            if event::poll(Duration::from_millis(120))? {
                match event::read()? {
                    // En Windows crossterm emite pulsación y liberación: solo cuenta la pulsación.
                    Event::Key(key) if key.kind == KeyEventKind::Press => app.on_key(key),
                    Event::Mouse(mouse) => app.on_mouse(mouse),
                    _ => {}
                }
            }
            if app.act_refresh_requested() {
                let _ = wake_tx.send(());
            }
            for job in app.jobs.drain(..) {
                let (tx, wake, root, caller) = (
                    tx.clone(),
                    wake_tx.clone(),
                    root.clone(),
                    inv.caller.clone(),
                );
                std::thread::spawn(move || {
                    let result = HerdrCli::new().and_then(|api| {
                        jobs::execute(
                            job,
                            &jobs::Env {
                                api: &api,
                                root: &root,
                                caller: caller.as_deref(),
                            },
                        )
                    });
                    let _ = tx.send(Msg::Done(result));
                    let _ = wake.send(());
                });
            }
        }
        Ok(())
    })();
    let _ = execute!(std::io::stdout(), DisableMouseCapture);
    ratatui::restore();
    match outcome {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("acc: {e}");
            1
        }
    }
}
