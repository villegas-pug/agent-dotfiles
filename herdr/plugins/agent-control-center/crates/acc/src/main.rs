//! Agent Control Center: plugin TUI para Herdr.
//!
//! - `acc tui [--view V] [--compact] [--caller PANE]`: interfaz interactiva.
//! - `acc core <cmd>`: CLI JSON compartida con la skill `herdr-orchestrator`.
//! - `acc hook event`: registra `HERDR_PLUGIN_EVENT_JSON` en la actividad (único escritor de estados).
//! - `acc open <entry>`: abre un entrypoint del plugin vía socket (admite `popup`).

mod core_cli;
mod tui;

use hoc::herdr::pipe::Pipe;
use hoc::state::{state_root, PLUGIN_ID};
use serde_json::json;

const ENTRIES: [(&str, &str); 3] = [
    ("main", "overlay"),
    ("inbox", "popup"),
    ("monitor", "split"),
];

fn hook() -> i32 {
    // Nunca falla ruidosamente: un hook no debe molestar a Herdr.
    let Ok(raw) = std::env::var("HERDR_PLUGIN_EVENT_JSON") else {
        return 0;
    };
    if let Some(entry) = hoc::activity::from_hook(&raw) {
        let _ = hoc::activity::record(&state_root(), &entry);
    }
    0
}

fn open(entry: &str, placement: Option<&str>) -> i32 {
    let Some((id, default_placement)) = ENTRIES.iter().find(|(id, _)| *id == entry) else {
        eprintln!("Entrypoint desconocido: {entry}");
        return 2;
    };
    let placement = placement.unwrap_or(default_placement);
    if !["overlay", "popup", "split", "tab", "zoomed"].contains(&placement) {
        eprintln!("Placement inválido: {placement}");
        return 2;
    }
    let Some(pipe) = Pipe::from_env() else {
        eprintln!("HERDR_SOCKET_PATH no está definido: ejecuta dentro de Herdr.");
        return 1;
    };
    let mut params = json!({"plugin_id": PLUGIN_ID, "entrypoint": id, "placement": placement, "focus": true, "env": tui::caller_env()});
    if placement == "popup" {
        params["width"] = json!("80%");
        params["height"] = json!("70%");
    }
    match pipe.request("plugin.pane.open", params) {
        Ok(_) => 0,
        Err(e) => {
            eprintln!("No se pudo abrir {id}: {} ({})", e.message, e.code);
            1
        }
    }
}

fn flag_value(args: &[String], name: &str) -> Option<String> {
    args.iter()
        .position(|a| a == name)
        .and_then(|i| args.get(i + 1))
        .cloned()
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let code = match args.first().map(String::as_str) {
        Some("core") => core_cli::main(&args[1..]),
        Some("hook") if args.get(1).map(String::as_str) == Some("event") => hook(),
        Some("open") => match args.get(1) {
            Some(entry) => open(entry, flag_value(&args, "--placement").as_deref()),
            None => {
                eprintln!("uso: acc open <main|inbox|monitor> [--placement P]");
                2
            }
        },
        Some("tui") | None => tui::run(tui::Options {
            view: flag_value(&args, "--view"),
            compact: args.iter().any(|a| a == "--compact"),
            caller: flag_value(&args, "--caller"),
        }),
        Some("--version") => {
            println!("acc {}", env!("CARGO_PKG_VERSION"));
            0
        }
        _ => {
            eprintln!("uso: acc [tui|core|hook event|open <entry>|--version]");
            2
        }
    };
    std::process::exit(code);
}
