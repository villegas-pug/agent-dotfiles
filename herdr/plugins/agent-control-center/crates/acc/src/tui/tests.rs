//! Snapshots de renderizado con `TestBackend` (80×24, 120×32, 200×60) y pruebas del mapa de clics.

use super::app::{App, Modal};
use super::data::fixtures;
use super::hit::{Act, Field, Hit, Tab};
use super::jobs::Job;
use super::ui;
use ratatui::backend::TestBackend;
use ratatui::crossterm::event::{
    KeyCode, KeyEvent, KeyModifiers, MouseButton, MouseEvent, MouseEventKind,
};
use ratatui::Terminal;

fn app(tab: Tab) -> App {
    let mut app = App::new(tab, false, Some("wA:p1".into()), "F:\\work\\repo", "wA");
    app.set_snapshot(fixtures::snapshot());
    app.switch(tab);
    app.jobs.clear();
    app.busy = 0;
    app
}

fn draw(app: &mut App, width: u16, height: u16) -> String {
    let mut terminal = Terminal::new(TestBackend::new(width, height)).unwrap();
    terminal.draw(|f| ui::render(f, app)).unwrap();
    let buffer = terminal.backend().buffer().clone();
    let mut out = String::new();
    for y in 0..height {
        for x in 0..width {
            out.push_str(buffer[(x, y)].symbol());
        }
        out.push('\n');
    }
    out
}

fn click(app: &mut App, x: u16, y: u16) {
    app.on_mouse(MouseEvent {
        kind: MouseEventKind::Down(MouseButton::Left),
        column: x,
        row: y,
        modifiers: KeyModifiers::NONE,
    });
}

/// Coordenadas de la primera zona que cumple el predicado (barrido del mapa).
fn find(app: &App, width: u16, height: u16, wanted: Hit) -> Option<(u16, u16)> {
    (0..height)
        .flat_map(|y| (0..width).map(move |x| (x, y)))
        .find(|(x, y)| app.hits.at(*x, *y) == Some(wanted))
}

const SIZES: [(u16, u16); 3] = [(80, 24), (120, 32), (200, 60)];

#[test]
fn agents_view_renders_at_all_sizes() {
    for (w, h) in SIZES {
        let mut a = app(Tab::Agents);
        let screen = draw(&mut a, w, h);
        assert!(screen.contains("AGENT CONTROL CENTER"), "{w}x{h}");
        assert!(screen.contains("backend-dev"), "{w}x{h}\n{screen}");
        assert!(
            screen.contains("Approval required") || screen.contains("Approval req"),
            "{w}x{h}\n{screen}"
        );
        if w >= 120 {
            assert!(screen.contains("ACTIVE 1"), "contadores {w}x{h}");
            assert!(
                screen.contains("(reg)") || screen.contains("(det)"),
                "procedencia {w}x{h}\n{screen}"
            );
            assert!(screen.contains("[Open pane]"), "{w}x{h}");
        }
    }
}

#[test]
fn unknown_model_is_never_invented() {
    let mut a = app(Tab::Agents);
    a.selection[0] = 3; // security-review: modelo desconocido
    let screen = draw(&mut a, 200, 60);
    assert!(screen.contains("model     ? (?)"), "{screen}");
}

#[test]
fn inbox_shows_only_safe_answers() {
    for (w, h) in SIZES {
        let mut a = app(Tab::Inbox);
        let screen = draw(&mut a, w, h);
        assert!(screen.contains("PERMISSION"), "{w}x{h}\n{screen}");
        assert!(
            !screen.contains("[2."),
            "la opción que eleva permisos nunca es un botón ({w}x{h})"
        );
        if w >= 80 && h >= 32 {
            assert!(screen.contains("Approve once"), "{w}x{h}\n{screen}");
        }
    }
}

#[test]
fn approve_once_requires_confirmation_then_queues_answer() {
    let mut a = app(Tab::Inbox);
    draw(&mut a, 120, 32);
    let (x, y) = find(&a, 120, 32, Hit::Button(Act::Answer(1))).expect("botón Approve once");
    click(&mut a, x, y);
    assert!(matches!(a.modal, Some(Modal::Confirm { .. })));
    assert!(a.jobs.is_empty(), "nada se envía sin confirmar");
    draw(&mut a, 120, 32);
    let (x, y) = find(&a, 120, 32, Hit::Button(Act::ModalOk)).expect("confirmar");
    click(&mut a, x, y);
    assert!(matches!(a.jobs.as_slice(), [Job::Answer { index: 1, .. }]));
    // La opción elevadora no se puede pedir ni por teclado.
    a.act(Act::Answer(2));
    assert!(a.modal.is_none());
}

#[test]
fn plans_view_and_diff() {
    for (w, h) in SIZES {
        let mut a = app(Tab::Plans);
        let screen = draw(&mut a, w, h);
        assert!(screen.contains("frontend-audit"), "{w}x{h}");
        assert!(screen.contains("Optimizar"), "visor {w}x{h}\n{screen}");
    }
    let mut a = app(Tab::Plans);
    a.act(Act::PlanDiff);
    let screen = draw(&mut a, 200, 60);
    assert!(screen.contains("+ 2. Optimizar"), "{screen}");
    a.act(Act::PlanApprove);
    a.on_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE));
    assert!(matches!(
        a.jobs.as_slice(),
        [Job::PlanReview {
            status: hoc::plans::PlanStatus::Approved,
            comment: None,
            ..
        }]
    ));
}

#[test]
fn tabs_are_clickable() {
    let mut a = app(Tab::Agents);
    draw(&mut a, 120, 32);
    let (x, y) = find(&a, 120, 32, Hit::Tab(Tab::Plans)).expect("pestaña Plans");
    click(&mut a, x, y);
    assert_eq!(a.tab, Tab::Plans);
    draw(&mut a, 120, 32);
    let (x, y) = find(&a, 120, 32, Hit::Tab(Tab::Activity)).unwrap();
    click(&mut a, x, y);
    let screen = draw(&mut a, 120, 32);
    assert!(screen.contains("plan_detected"), "{screen}");
}

#[test]
fn rows_select_on_click_and_wheel() {
    let mut a = app(Tab::Agents);
    draw(&mut a, 120, 32);
    let (x, y) = find(&a, 120, 32, Hit::Row(2)).unwrap();
    click(&mut a, x, y);
    assert_eq!(a.selected(), 2);
    a.on_mouse(MouseEvent {
        kind: MouseEventKind::ScrollDown,
        column: x,
        row: y,
        modifiers: KeyModifiers::NONE,
    });
    assert_eq!(a.selected(), 3);
}

#[test]
fn modal_blocks_clicks_underneath() {
    let mut a = app(Tab::Agents);
    a.act(Act::Help);
    draw(&mut a, 120, 32);
    let center = (60, 16);
    assert_eq!(a.hits.at(center.0, center.1), Some(Hit::Block));
    click(&mut a, center.0, center.1);
    assert_eq!(a.tab, Tab::Agents);
}

#[test]
fn delegate_form_uses_selects_and_review() {
    let mut a = app(Tab::Delegate);
    let mut report = hoc::adapters::Report {
        kind: "codex".into(),
        auth: "authenticated".into(),
        strict_read_only: true,
        ..Default::default()
    };
    report.models = vec![hoc::adapters::Model::new(
        "gpt-x",
        "GPT X",
        None,
        vec!["high".into()],
        None,
    )];
    a.delegate.reports.insert("codex".into(), report);
    for (w, h) in SIZES {
        let screen = draw(&mut a, w, h);
        assert!(screen.contains("Harness"), "{w}x{h}\n{screen}");
        assert!(screen.contains("Review & deploy"), "{w}x{h}");
    }
    draw(&mut a, 120, 32);
    let (x, y) = find(&a, 120, 32, Hit::Field(0, Field::Harness)).unwrap();
    click(&mut a, x, y);
    assert!(matches!(&a.modal, Some(Modal::Select { options, .. }) if options == &["codex"]));
    draw(&mut a, 120, 32);
    let (x, y) = find(&a, 120, 32, Hit::ModalItem(0)).unwrap();
    click(&mut a, x, y);
    assert_eq!(a.delegate.agents[0].harness, "codex");
    a.act(Act::Validate);
    assert!(matches!(a.jobs.last(), Some(Job::Validate(_))));
}

#[test]
fn bypass_needs_explicit_authorization() {
    let mut a = app(Tab::Delegate);
    a.delegate.agents[0].mode = "Build".into();
    a.edit_field(0, Field::Permission);
    let Some(Modal::Select { options, .. }) = a.modal.clone() else {
        panic!("select")
    };
    let bypass = options.iter().position(|o| o == "Bypass").unwrap();
    a.on_hit(Hit::ModalItem(bypass));
    assert!(matches!(
        a.modal,
        Some(Modal::Confirm {
            bypass: Some(0),
            ..
        })
    ));
    assert_eq!(
        a.delegate.agents[0].permission, "Default",
        "sin autorizar aún"
    );
    a.act(Act::ModalOk);
    assert_eq!(a.delegate.agents[0].permission, "Bypass");
    assert!(a.delegate.agents[0].confirm_bypass);
}

#[test]
fn compact_mode_keeps_actions_reachable() {
    let mut a = app(Tab::Agents);
    a.compact = true;
    let screen = draw(&mut a, 60, 20);
    assert!(screen.contains("[Open pane]"), "{screen}");
    assert!(find(&a, 60, 20, Hit::Button(Act::Message)).is_some());
}

/// Volcado manual: `cargo test -p acc dump_screens -- --ignored --nocapture`.
#[test]
#[ignore]
fn dump_screens() {
    let (w, h) = std::env::var("ACC_DUMP_SIZE")
        .ok()
        .and_then(|s| {
            s.split_once('x')
                .map(|(a, b)| (a.parse().unwrap(), b.parse().unwrap()))
        })
        .unwrap_or((120, 32));
    for tab in Tab::ALL {
        let mut a = app(tab);
        println!("{}", draw(&mut a, w, h));
    }
}
