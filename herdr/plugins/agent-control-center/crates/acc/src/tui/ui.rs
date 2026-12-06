//! Renderizado. Cada zona clicable se registra en `app.hits` durante el dibujo.
//! Disposición: ≥120 columnas lista y detalle lado a lado; 80–119 detalle debajo; <80 (o `--compact`) solo lista.

use super::app::{App, Modal};
use super::delegate::shown;
use super::hit::{Act, Field, Hit, Tab};
use super::{markdown, theme};
use hoc::inbox::{RequestKind, Role};
use hoc::plans::PlanStatus;
use hoc::registry::{AgentView, Field as RegField, Provenance};
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, Clear, Paragraph, Wrap};
use ratatui::Frame;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Size {
    Wide,
    Medium,
    Narrow,
}

pub fn size(area: Rect, compact: bool) -> Size {
    if compact || area.width < 80 {
        Size::Narrow
    } else if area.width < 120 {
        Size::Medium
    } else {
        Size::Wide
    }
}

/// Recorta por caracteres añadiendo `…`.
pub fn fit(text: &str, width: usize) -> String {
    let count = text.chars().count();
    if count <= width {
        return format!("{text:width$}");
    }
    if width == 0 {
        return String::new();
    }
    let mut out: String = text.chars().take(width - 1).collect();
    out.push('…');
    out
}

fn ago(ts: u64) -> String {
    let secs = hoc::state::now_ms().saturating_sub(ts) / 1000;
    match secs {
        0..=59 => format!("{secs}s"),
        60..=3599 => format!("{}m", secs / 60),
        3600..=86_399 => format!("{}h", secs / 3600),
        _ => format!("{}d", secs / 86_400),
    }
}

/// Envuelve texto por caracteres (para logs y pantallas).
fn wrap(text: &str, width: usize) -> Vec<String> {
    let width = width.max(1);
    let mut out = Vec::new();
    for line in text.lines() {
        let chars: Vec<char> = line.chars().collect();
        if chars.is_empty() {
            out.push(String::new());
        }
        for chunk in chars.chunks(width) {
            out.push(chunk.iter().collect());
        }
    }
    out
}

/// Botonera que fluye y salta de línea. Devuelve las filas usadas.
fn buttons(frame: &mut Frame, app: &mut App, area: Rect, items: &[(&str, Act, Style)]) -> u16 {
    let (mut x, mut y) = (area.x, area.y);
    for (label, act, style) in items {
        let text = format!("[{label}]");
        let width = text.chars().count() as u16;
        if x > area.x && x + width > area.x + area.width {
            x = area.x;
            y += 1;
        }
        if y >= area.y + area.height {
            break;
        }
        frame
            .buffer_mut()
            .set_stringn(x, y, &text, (area.x + area.width - x) as usize, *style);
        app.hits.push(
            Rect::new(x, y, width.min(area.x + area.width - x), 1),
            Hit::Button(*act),
        );
        x += width + 1;
    }
    y - area.y + 1
}

fn button_rows(area_width: u16, items: &[(&str, Act, Style)]) -> u16 {
    let mut rows = 1;
    let mut x = 0u16;
    for (label, _, _) in items {
        let width = label.chars().count() as u16 + 2;
        if x > 0 && x + width > area_width {
            rows += 1;
            x = 0;
        }
        x += width + 1;
    }
    rows
}

pub fn render(frame: &mut Frame, app: &mut App) {
    app.hits.clear();
    let area = frame.area();
    let mut title = vec![Span::styled(
        " HERDR · AGENT CONTROL CENTER ",
        theme::accent(),
    )];
    if !app.workspace.is_empty() {
        title.push(Span::styled(format!("· {} ", app.workspace), theme::dim()));
    }
    let outer = Block::bordered()
        .border_style(theme::dim())
        .title(Line::from(title));
    let inner = outer.inner(area);
    frame.render_widget(outer, area);
    let narrow = size(area, app.compact) == Size::Narrow;
    let [counters, tabs, body, footer] = Layout::vertical([
        Constraint::Length(if narrow { 0 } else { 1 }),
        Constraint::Length(1),
        Constraint::Min(3),
        Constraint::Length(1),
    ])
    .areas(inner);
    render_counters(frame, app, counters);
    render_tabs(frame, app, tabs, narrow);
    match app.tab {
        Tab::Agents => render_agents(frame, app, body),
        Tab::Inbox => render_inbox(frame, app, body),
        Tab::Plans => render_plans(frame, app, body),
        Tab::Results => render_results(frame, app, body),
        Tab::Activity => render_activity(frame, app, body),
        Tab::Delegate => render_delegate(frame, app, body),
    }
    render_footer(frame, app, footer);
    if app.modal.is_some() {
        render_modal(frame, app, area);
    }
}

fn render_counters(frame: &mut Frame, app: &mut App, area: Rect) {
    if area.height == 0 {
        return;
    }
    let c = app.snapshot.counters;
    let line = Line::from(vec![
        Span::styled(
            format!(" AGENTS {} ", c.total),
            Style::default().add_modifier(Modifier::BOLD),
        ),
        Span::styled(
            format!(" ● ACTIVE {} ", c.active),
            Style::default().fg(theme::ACTIVE),
        ),
        Span::styled(
            format!(" ■ PENDING {} ", c.pending),
            Style::default().fg(theme::BLOCKED),
        ),
        Span::styled(
            format!(
                " ◆ PLANS {} ",
                app.snapshot
                    .plans
                    .iter()
                    .filter(|p| p.status == Some(PlanStatus::Pending))
                    .count()
            ),
            Style::default().fg(theme::PLAN),
        ),
        Span::styled(
            format!(" ✓ DONE {} ", c.done),
            Style::default().fg(theme::ACTIVE),
        ),
    ]);
    frame.render_widget(Paragraph::new(line), area);
    if app.tab == Tab::Agents {
        let harness = app
            .filter_harness
            .clone()
            .unwrap_or_else(|| "harness".into());
        let items = [
            (
                format!("filter: {} ▾", app.filter_state.label()),
                Act::FilterState,
            ),
            (format!("{harness} ▾"), Act::FilterHarness),
        ];
        let width: u16 = items
            .iter()
            .map(|(l, _)| l.chars().count() as u16 + 3)
            .sum();
        let start = Rect::new(
            area.x + area.width.saturating_sub(width),
            area.y,
            width.min(area.width),
            1,
        );
        let refs: Vec<(&str, Act, Style)> = items
            .iter()
            .map(|(l, a)| (l.as_str(), *a, theme::button()))
            .collect();
        buttons(frame, app, start, &refs);
    }
}

fn render_tabs(frame: &mut Frame, app: &mut App, area: Rect, narrow: bool) {
    let mut x = area.x + 1;
    for tab in Tab::ALL {
        let count = match tab {
            Tab::Inbox => app.snapshot.requests.len(),
            Tab::Plans => app
                .snapshot
                .plans
                .iter()
                .filter(|p| p.status == Some(PlanStatus::Pending))
                .count(),
            Tab::Results => app.results().iter().filter(|r| r.2 == "Reviewing").count(),
            _ => 0,
        };
        let title = if narrow {
            tab.title()
                .trim_start_matches("+ ")
                .chars()
                .take(3)
                .collect::<String>()
        } else {
            tab.title().into()
        };
        let label = if count > 0 {
            format!(" {title} {count} ")
        } else {
            format!(" {title} ")
        };
        let width = label.chars().count() as u16;
        if x + width > area.x + area.width {
            break;
        }
        let style = if tab == app.tab {
            theme::accent().add_modifier(Modifier::REVERSED)
        } else if count > 0 {
            Style::default().fg(theme::PENDING)
        } else {
            Style::default()
        };
        frame
            .buffer_mut()
            .set_stringn(x, area.y, &label, width as usize, style);
        app.hits.push(Rect::new(x, area.y, width, 1), Hit::Tab(tab));
        x += width + 1;
    }
}

fn render_footer(frame: &mut Frame, app: &mut App, area: Rect) {
    let live = match app.snapshot.live {
        super::data::Live::Events => Span::styled("● live", Style::default().fg(theme::ACTIVE)),
        super::data::Live::Polling => {
            Span::styled("◌ polling", Style::default().fg(theme::PENDING))
        }
        super::data::Live::Offline => {
            Span::styled("✕ offline", Style::default().fg(theme::BLOCKED))
        }
    };
    let mut spans = vec![Span::raw(" "), live];
    if app.busy > 0 {
        spans.push(Span::styled(
            format!(" · {} en curso…", app.busy),
            Style::default().fg(theme::PENDING),
        ));
    }
    if let Some((text, error, at)) = &app.toast {
        if at.elapsed().as_secs() < 8 {
            let style = if *error {
                Style::default().fg(theme::BLOCKED)
            } else {
                Style::default().fg(theme::ACTIVE)
            };
            spans.push(Span::styled(format!(" · {text}"), style));
        }
    } else if let Some(error) = &app.snapshot.error {
        spans.push(Span::styled(
            format!(" · {error}"),
            Style::default().fg(theme::BLOCKED),
        ));
    }
    frame.render_widget(Paragraph::new(Line::from(spans)), area);
    let help = [("?", Act::Help), ("q", Act::Quit)];
    let right = Rect::new(
        area.x + area.width.saturating_sub(10),
        area.y,
        10.min(area.width),
        1,
    );
    let refs: Vec<(&str, Act, Style)> = help.iter().map(|(l, a)| (*l, *a, theme::dim())).collect();
    buttons(frame, app, right, &refs);
}

/// Divide el cuerpo en lista y detalle según el ancho.
fn split(area: Rect, size: Size, list_share: u16) -> (Rect, Option<Rect>) {
    match size {
        Size::Wide => {
            let [list, detail] =
                Layout::horizontal([Constraint::Percentage(list_share), Constraint::Min(30)])
                    .areas(area);
            (list, Some(detail))
        }
        Size::Medium => {
            let rows = (area.height / 2).max(3);
            let [list, detail] =
                Layout::vertical([Constraint::Length(rows), Constraint::Min(3)]).areas(area);
            (list, Some(detail))
        }
        Size::Narrow => (area, None),
    }
}

fn list_block(frame: &mut Frame, title: &str, area: Rect) -> Rect {
    let block = Block::bordered()
        .border_style(theme::dim())
        .title(Span::styled(format!(" {title} "), theme::accent()));
    let inner = block.inner(area);
    frame.render_widget(block, area);
    inner
}

/// Dibuja filas seleccionables con desplazamiento automático para mantener visible la selección.
fn rows(
    frame: &mut Frame,
    app: &mut App,
    area: Rect,
    header: Option<Line<'static>>,
    items: Vec<Line<'static>>,
    selected: usize,
) {
    let mut area = area;
    if let Some(header) = header {
        frame.render_widget(
            Paragraph::new(header.style(theme::dim())),
            Rect { height: 1, ..area },
        );
        area = Rect {
            y: area.y + 1,
            height: area.height.saturating_sub(1),
            ..area
        };
    }
    let visible = area.height as usize;
    let offset = if selected >= visible {
        selected + 1 - visible
    } else {
        0
    };
    for (row, (index, line)) in items
        .into_iter()
        .enumerate()
        .skip(offset)
        .take(visible)
        .enumerate()
    {
        let rect = Rect::new(area.x, area.y + row as u16, area.width, 1);
        let style = if index == selected {
            theme::selected()
        } else {
            Style::default()
        };
        frame.render_widget(Paragraph::new(line).style(style), rect);
        app.hits.push(rect, Hit::Row(index));
    }
}

fn empty(frame: &mut Frame, area: Rect, text: &str) {
    frame.render_widget(
        Paragraph::new(Line::styled(text.to_owned(), theme::dim())).wrap(Wrap { trim: true }),
        area,
    );
}

// ----- Agents -----

fn tag(field: &RegField) -> Span<'static> {
    let style = match field.provenance {
        Provenance::Registered => Style::default().fg(theme::ACTIVE),
        Provenance::Detected => Style::default().fg(theme::ACCENT),
        Provenance::Inferred => Style::default().fg(theme::PENDING),
        Provenance::Unknown => theme::dim(),
    };
    Span::styled(format!(" ({})", field.provenance.short()), style)
}

fn agent_row(view: &AgentView, width: u16) -> Line<'static> {
    let display = view.display_state();
    let (symbol, style) = theme::state(&display);
    let name = format!(
        "{}{}",
        if view.is_orchestrator { "◉ " } else { "" },
        view.name
    );
    let wide = width >= 60;
    let mut spans = vec![Span::raw(format!(
        " {} ",
        fit(&name, if wide { 18 } else { 14 })
    ))];
    spans.push(Span::styled(fit(&view.harness, 9), theme::dim()));
    if wide {
        let model = view.model.value.clone().unwrap_or_else(|| "?".into());
        spans.push(Span::raw(format!(" {}", fit(&model, 16))));
    }
    spans.push(Span::styled(
        format!(" {symbol} {}", fit(&display, 18)),
        style,
    ));
    if wide && view.origin != Provenance::Registered {
        spans.push(Span::styled(" manual", theme::dim()));
    }
    Line::from(spans)
}

fn render_agents(frame: &mut Frame, app: &mut App, area: Rect) {
    let size = size(frame.area(), app.compact);
    let (list_area, detail) = split(area, size, 55);
    let inner = list_block(frame, "Agents", list_area);
    let views: Vec<AgentView> = app.agents().into_iter().cloned().collect();
    let selected = app.selected();
    if views.is_empty() {
        empty(
            frame,
            inner,
            "No hay agentes detectados con este filtro. Usa + Delegate para crear uno.",
        );
    } else {
        let header = (inner.width >= 60).then(|| {
            Line::raw(format!(
                " {} {} {} STATE",
                fit("NAME", 18),
                fit("HARNESS", 9),
                fit("MODEL", 16)
            ))
        });
        let header = header.or_else(|| {
            Some(Line::raw(format!(
                " {} {} STATE",
                fit("NAME", 14),
                fit("HARNESS", 9)
            )))
        });
        let lines = views.iter().map(|v| agent_row(v, inner.width)).collect();
        rows(frame, app, inner, header, lines, selected);
    }
    let Some(view) = views.get(selected).cloned() else {
        return;
    };
    let actions = agent_actions(&view, app.snapshot.orchestrator.is_some());
    match detail {
        Some(detail) => render_agent_detail(frame, app, detail, &view, &actions),
        None => {
            // Compacto: acciones del seleccionado en la última fila.
            let bar = Rect {
                y: inner.y + inner.height.saturating_sub(1),
                height: 1,
                ..inner
            };
            frame.render_widget(Clear, bar);
            let compact: Vec<(&str, Act, Style)> = actions.iter().take(4).cloned().collect();
            buttons(frame, app, bar, &compact);
        }
    }
}

fn agent_actions(view: &AgentView, has_orchestrator: bool) -> Vec<(&'static str, Act, Style)> {
    let mut items = vec![
        ("Open pane", Act::OpenPane, theme::button()),
        ("Message", Act::Message, theme::button()),
        ("Logs", Act::Logs, theme::button()),
        ("View plan", Act::ViewPlan, theme::button()),
    ];
    if view.membership.is_some() {
        items.push(("Advance", Act::Advance, theme::button()));
    }
    if view.is_orchestrator {
        items.push((
            "Unset orchestrator",
            Act::ClearOrchestrator,
            theme::button(),
        ));
    } else {
        items.push(("Set orchestrator", Act::SetOrchestrator, theme::button()));
    }
    if has_orchestrator && !view.is_orchestrator {
        items.push(("Ask orchestrator", Act::AskOrchestrator, theme::button()));
    }
    if view.native() == "working" {
        items.push(("Interrupt", Act::Interrupt, theme::danger_button()));
    }
    items
}

fn render_agent_detail(
    frame: &mut Frame,
    app: &mut App,
    area: Rect,
    view: &AgentView,
    actions: &[(&str, Act, Style)],
) {
    let origin = match view.origin {
        Provenance::Registered => "registered",
        Provenance::Detected => "detected",
        Provenance::Inferred => "inferred",
        Provenance::Unknown => "unknown",
    };
    let inner = list_block(frame, &format!("{} · {origin}", view.name), area);
    let kv = |key: &str, value: String| {
        Line::from(vec![
            Span::styled(format!("{key:<10}"), theme::dim()),
            Span::raw(value),
        ])
    };
    let kvf = |key: &str, field: &RegField| {
        Line::from(vec![
            Span::styled(format!("{key:<10}"), theme::dim()),
            Span::raw(field.text().to_owned()),
            tag(field),
        ])
    };
    let display = view.display_state();
    let (symbol, style) = theme::state(&display);
    let mut lines = vec![
        Line::from(vec![
            Span::styled(format!("{:<10}", "state"), theme::dim()),
            Span::styled(format!("{symbol} {display}"), style),
            Span::styled(format!("  native: {}", view.native()), theme::dim()),
        ]),
        kv("harness", view.harness.clone()),
        kvf("model", &view.model),
        kvf("reasoning", &view.reasoning),
        kvf("mode", &view.mode),
        kvf("sandbox", &view.sandbox),
        kvf("approval", &view.approval),
    ];
    if let Some(task) = &view.task {
        lines.push(kv("task", task.clone()));
    }
    lines.push(kv(
        "where",
        format!(
            "{} › {} › {}",
            view.live.workspace_id, view.live.tab_id, view.live.pane_id
        ),
    ));
    lines.push(kv(
        "cwd",
        view.live.cwd.clone().unwrap_or_else(|| "?".into()),
    ));
    if let Some(m) = &view.membership {
        let run = std::path::Path::new(&m.run)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        lines.push(kv("run", run));
    }
    if let Some(note) = &view.note {
        lines.push(Line::styled(
            note.clone(),
            Style::default().fg(theme::PENDING),
        ));
    }
    if view.is_orchestrator {
        lines.push(Line::styled("◉ orquestador principal", theme::accent()));
    }
    let bar_rows = button_rows(inner.width, actions);
    let [text, bar] =
        Layout::vertical([Constraint::Min(1), Constraint::Length(bar_rows)]).areas(inner);
    frame.render_widget(Paragraph::new(lines).wrap(Wrap { trim: false }), text);
    buttons(frame, app, bar, actions);
}

// ----- Inbox -----

fn render_inbox(frame: &mut Frame, app: &mut App, area: Rect) {
    let size = size(frame.area(), app.compact);
    let (list_area, detail) = split(area, size, 40);
    let inner = list_block(frame, "Inbox", list_area);
    let requests = app.snapshot.requests.clone();
    let selected = app.selected();
    if requests.is_empty() {
        empty(frame, inner, "Sin solicitudes pendientes.");
        return;
    }
    let lines = requests
        .iter()
        .map(|r| {
            let (mark, style) = match r.kind {
                RequestKind::Unrecognized => ("?", theme::dim()),
                RequestKind::PlanApproval => ("◆", Style::default().fg(theme::PLAN)),
                _ => ("!", Style::default().fg(theme::BLOCKED)),
            };
            Line::from(vec![
                Span::styled(format!(" {mark} {} ", fit(r.kind.label(), 13)), style),
                Span::raw(fit(&r.agent, 16)),
                Span::styled(format!(" {} · {}", r.harness, ago(r.ts)), theme::dim()),
            ])
        })
        .collect();
    rows(frame, app, inner, None, lines, selected);
    let Some(request) = requests.get(selected) else {
        return;
    };
    let target = detail.unwrap_or(Rect {
        y: inner.y + inner.height.saturating_sub(4),
        height: 4.min(inner.height),
        ..inner
    });
    if detail.is_none() {
        frame.render_widget(Clear, target);
    }
    let inner = if detail.is_some() {
        list_block(
            frame,
            &format!("{} · {}", request.kind.label(), request.agent),
            target,
        )
    } else {
        target
    };
    let mut lines = vec![];
    if detail.is_some() {
        let rule = request.rule.clone().unwrap_or_else(|| "—".into());
        let recognized = if request.kind == RequestKind::Unrecognized {
            "no reconocida"
        } else {
            "reconocida ✓"
        };
        lines.push(Line::styled(
            format!(
                "{} · seq {} · regla {rule} · {recognized}",
                request.harness,
                request.seq.map_or("?".into(), |s| s.to_string())
            ),
            theme::dim(),
        ));
        if request.kind == RequestKind::Unrecognized {
            lines.push(Line::raw("No se envía nada sin un reconocimiento exacto. Revisa la pantalla original o abre el panel."));
        } else {
            lines.extend(request.detail.iter().map(|d| Line::raw(format!("  {d}"))));
            lines.push(Line::styled(
                request.question.clone(),
                Style::default().add_modifier(Modifier::BOLD),
            ));
        }
        if let Some(reason) = app.approval_withheld(request) {
            lines.push(Line::styled(reason, Style::default().fg(theme::PENDING)));
        }
        for option in &request.options {
            if !option.allowed {
                let reason = option.reason.clone().unwrap_or_default();
                lines.push(Line::from(vec![
                    Span::styled(
                        format!("  {}. {}", option.index, option.label),
                        theme::disabled(),
                    ),
                    Span::styled(format!("  — {reason}"), theme::dim()),
                ]));
            }
        }
    }
    let mut actions: Vec<(String, Act, Style)> = request
        .options
        .iter()
        .filter(|o| {
            o.allowed && !(o.role == Role::ApproveOnce && app.approval_withheld(request).is_some())
        })
        .map(|o| {
            let label = match o.role {
                Role::ApproveOnce => format!("{}. Approve once · {}", o.index, o.label),
                Role::Reject => format!("{}. Reject · {}", o.index, o.label),
                _ => format!("{}. {}", o.index, o.label),
            };
            let style = if o.role == Role::Reject {
                theme::danger_button()
            } else {
                theme::button()
            };
            (label, Act::Answer(o.index), style)
        })
        .collect();
    actions.push(("Raw screen".into(), Act::RawScreen, theme::button()));
    if app.snapshot.orchestrator.is_some() {
        actions.push((
            "Ask orchestrator".into(),
            Act::AskOrchestrator,
            theme::button(),
        ));
    }
    actions.push(("Open pane".into(), Act::OpenPane, theme::button()));
    let refs: Vec<(&str, Act, Style)> = actions
        .iter()
        .map(|(l, a, s)| (l.as_str(), *a, *s))
        .collect();
    let bar_rows = button_rows(inner.width, &refs);
    let [text, bar] =
        Layout::vertical([Constraint::Min(0), Constraint::Length(bar_rows)]).areas(inner);
    frame.render_widget(Paragraph::new(lines).wrap(Wrap { trim: false }), text);
    buttons(frame, app, bar, &refs);
}

// ----- Plans -----

fn render_plans(frame: &mut Frame, app: &mut App, area: Rect) {
    let size = size(frame.area(), app.compact);
    let (list_area, detail) = split(area, size, 28);
    let plans = app.snapshot.plans.clone();
    let selected = app.selected();
    let (list_area, detail) = match (size, detail) {
        // En compacto, el visor ocupa casi todo y la lista se reduce a 3 filas.
        (Size::Narrow, None) => {
            let [l, d] = Layout::vertical([Constraint::Length(5), Constraint::Min(3)]).areas(area);
            (l, Some(d))
        }
        other => (list_area, other.1),
    };
    let inner = list_block(frame, "Plans", list_area);
    if plans.is_empty() {
        empty(
            frame,
            inner,
            "Sin planes detectados. Los agentes en modo Plan aparecen aquí al entregar su plan.",
        );
        return;
    }
    let lines = plans
        .iter()
        .map(|p| {
            let status = p.status.unwrap_or(PlanStatus::Pending);
            let color = match status {
                PlanStatus::Pending => theme::PLAN,
                PlanStatus::Approved => theme::ACTIVE,
                PlanStatus::ChangesRequested => theme::PENDING,
                PlanStatus::Rejected => theme::BLOCKED,
            };
            Line::from(vec![
                Span::raw(format!(" {} ", fit(&p.agent, 16))),
                Span::styled(
                    format!("v{} {}", p.versions.len(), status.label()),
                    Style::default().fg(color),
                ),
            ])
        })
        .collect();
    rows(frame, app, inner, None, lines, selected);
    let (Some(doc), Some(detail)) = (plans.get(selected), detail) else {
        return;
    };
    let version = doc.latest().map_or(0, |v| v.n);
    let title = format!(
        "{} · v{version} · {} · {}",
        doc.agent,
        doc.harness,
        doc.model.clone().unwrap_or_else(|| "?".into())
    );
    let inner = list_block(frame, &title, detail);
    let actions = [
        (
            "Approve plan",
            Act::PlanApprove,
            Style::default().fg(theme::ACTIVE),
        ),
        ("Request changes", Act::PlanChanges, theme::button()),
        ("Reject", Act::PlanReject, theme::danger_button()),
        ("Comment", Act::PlanComment, theme::button()),
        ("v1↔vN", Act::PlanDiff, theme::button()),
        ("Send review", Act::PlanSend, theme::button()),
        ("Ask orchestrator", Act::AskOrchestrator, theme::button()),
        ("Export .md", Act::PlanExport, theme::button()),
        ("Open pane", Act::OpenPane, theme::button()),
    ];
    let bar_rows = button_rows(inner.width, &actions);
    let [text, bar] =
        Layout::vertical([Constraint::Min(1), Constraint::Length(bar_rows)]).areas(inner);
    let mut lines = if app.show_diff && doc.versions.len() >= 2 {
        let previous = &doc.versions[doc.versions.len() - 2];
        let mut l = vec![Line::styled(
            format!("diff v{} → v{}", previous.n, version),
            theme::accent(),
        )];
        l.extend(markdown::diff_lines(
            &previous.content,
            &doc.latest().map(|v| v.content.clone()).unwrap_or_default(),
        ));
        l
    } else {
        markdown::render(&doc.latest().map(|v| v.content.clone()).unwrap_or_default())
    };
    if !doc.comments.is_empty() {
        lines.push(Line::raw(""));
        lines.push(Line::styled("Comentarios", theme::accent()));
        lines.extend(
            doc.comments
                .iter()
                .map(|c| Line::styled(format!("v{}: {}", c.version, c.text), theme::dim())),
        );
    }
    frame.render_widget(
        Paragraph::new(lines)
            .wrap(Wrap { trim: false })
            .scroll((app.scroll, 0)),
        text,
    );
    buttons(frame, app, bar, &actions);
}

// ----- Results -----

fn render_results(frame: &mut Frame, app: &mut App, area: Rect) {
    let size = size(frame.area(), app.compact);
    let (list_area, detail) = split(area, size, 45);
    let inner = list_block(frame, "Results", list_area);
    let results = app.results();
    let selected = app.selected();
    if results.is_empty() {
        empty(
            frame,
            inner,
            "Sin resultados por revisar. Aparecen cuando un agente registrado entrega su turno.",
        );
        return;
    }
    let lines = results
        .iter()
        .map(|(run, agent, status, _, owned)| {
            let (symbol, style) = theme::state(status);
            Line::from(vec![
                Span::raw(format!(" {} ", fit(agent, 16))),
                Span::styled(format!("{symbol} {}", fit(status, 10)), style),
                Span::styled(
                    format!(" {}{}", fit(run, 22), if *owned { "" } else { " (skill)" }),
                    theme::dim(),
                ),
            ])
        })
        .collect();
    rows(frame, app, inner, None, lines, selected);
    let Some((_, agent, status, text, owned)) = results.get(selected).cloned() else {
        return;
    };
    let mut actions = vec![("Read output", Act::ReadOutput, theme::button())];
    if owned {
        actions.push(("Accept", Act::Accept, Style::default().fg(theme::ACTIVE)));
        actions.push(("Advance", Act::Advance, theme::button()));
    }
    if app.snapshot.orchestrator.is_some() {
        actions.push(("Share with orchestrator", Act::Share, theme::button()));
    }
    let Some(detail) = detail else {
        let bar = Rect {
            y: inner.y + inner.height.saturating_sub(1),
            height: 1,
            ..inner
        };
        frame.render_widget(Clear, bar);
        buttons(frame, app, bar, &actions);
        return;
    };
    let inner = list_block(frame, &format!("{agent} · {status}"), detail);
    let bar_rows = button_rows(inner.width, &actions);
    let [body, bar] =
        Layout::vertical([Constraint::Min(1), Constraint::Length(bar_rows)]).areas(inner);
    let mut lines = vec![Line::styled(
        "Un agente idle no significa terminado: acepta solo con evidencia de la respuesta.",
        theme::dim(),
    )];
    lines.extend(text.lines().map(|l| Line::raw(l.to_owned())));
    frame.render_widget(Paragraph::new(lines).wrap(Wrap { trim: false }), body);
    buttons(frame, app, bar, &actions);
}

// ----- Activity -----

fn render_activity(frame: &mut Frame, app: &mut App, area: Rect) {
    let inner = list_block(frame, "Activity", area);
    let entries = &app.snapshot.activity;
    if entries.is_empty() {
        empty(frame, inner, "Sin actividad registrada.");
        return;
    }
    let lines: Vec<Line> = entries
        .iter()
        .rev()
        .map(|e| {
            let kind = serde_json::to_value(e.kind)
                .ok()
                .and_then(|v| v.as_str().map(str::to_owned))
                .unwrap_or_default();
            let color = match kind.as_str() {
                "decision" => theme::PENDING,
                "plan" => theme::PLAN,
                "message" => theme::ACCENT,
                _ => theme::DIM,
            };
            let data = match &e.data {
                serde_json::Value::Object(map) => map
                    .iter()
                    .filter(|(_, v)| !v.is_null())
                    .take(4)
                    .map(|(k, v)| {
                        format!(
                            "{k}={}",
                            v.as_str()
                                .map(str::to_owned)
                                .unwrap_or_else(|| v.to_string())
                        )
                    })
                    .collect::<Vec<_>>()
                    .join(" "),
                _ => String::new(),
            };
            Line::from(vec![
                Span::styled(format!("{:>4} ", ago(e.ts)), theme::dim()),
                Span::styled(format!("{} ", fit(&kind, 8)), Style::default().fg(color)),
                Span::raw(format!("{} ", fit(&e.event, 24))),
                Span::styled(
                    format!("{} ", fit(e.agent.as_deref().unwrap_or("-"), 16)),
                    theme::accent(),
                ),
                Span::styled(data, theme::dim()),
            ])
        })
        .collect();
    let max = (lines.len() as u16).saturating_sub(inner.height);
    app.scroll = app.scroll.min(max);
    frame.render_widget(Paragraph::new(lines).scroll((app.scroll, 0)), inner);
}

// ----- Delegate -----

fn render_delegate(frame: &mut Frame, app: &mut App, area: Rect) {
    let size = size(frame.area(), app.compact);
    let [top, body] = Layout::vertical([Constraint::Length(1), Constraint::Min(3)]).areas(area);
    let target = app.caller.clone().map_or_else(
        || "sin panel de origen".to_owned(),
        |p| format!("destino: pestaña de {p}"),
    );
    let status = if app.delegate.discovering {
        format!("descubriendo arneses… · {target}")
    } else {
        format!(
            "{} arneses disponibles · {target}",
            app.delegate.harnesses().len()
        )
    };
    let top_actions = [
        ("+ Add", Act::AddAgent, theme::button()),
        ("✕ Remove", Act::RemoveAgent, theme::danger_button()),
        ("Refresh discovery", Act::Refresh, theme::button()),
    ];
    let used: u16 = top_actions
        .iter()
        .map(|(l, _, _)| l.chars().count() as u16 + 3)
        .sum();
    buttons(frame, app, top, &top_actions);
    frame.buffer_mut().set_stringn(
        top.x + used,
        top.y,
        format!(" {status}"),
        top.width.saturating_sub(used) as usize,
        theme::dim(),
    );
    let (list_area, detail) = split(
        body,
        if size == Size::Narrow {
            Size::Medium
        } else {
            size
        },
        32,
    );
    let inner = list_block(
        frame,
        &format!("New delegation · {} agents", app.delegate.agents.len()),
        list_area,
    );
    let selected = app.delegate.selected;
    let lines = app
        .delegate
        .agents
        .iter()
        .enumerate()
        .map(|(i, d)| {
            let ok = app.delegate.warnings(i).is_empty();
            Line::from(vec![
                Span::raw(format!(" {:02} {} ", i + 1, fit(&d.name, 14))),
                Span::styled(
                    format!(
                        "{} · {} · {}",
                        if d.harness.is_empty() {
                            "?"
                        } else {
                            &d.harness
                        },
                        shown(&d.model),
                        d.mode
                    ),
                    theme::dim(),
                ),
                Span::styled(
                    if ok { " ✓" } else { " !" },
                    Style::default().fg(if ok { theme::ACTIVE } else { theme::PENDING }),
                ),
            ])
        })
        .collect();
    rows(frame, app, inner, None, lines, selected);
    let Some(detail) = detail else { return };
    let inner = list_block(frame, &format!("Agent {:02}", selected + 1), detail);
    let mut fields = vec![
        ("Name", Field::Name),
        ("Harness", Field::Harness),
        ("Model", Field::Model),
        ("Reasoning", Field::Effort),
        ("Mode", Field::Mode),
    ];
    if app
        .delegate
        .agents
        .get(selected)
        .is_some_and(|d| d.mode == "Plan")
    {
        fields.push(("Plan access", Field::PlanAccess));
    }
    fields.extend([
        ("Approval", Field::Permission),
        ("Cwd", Field::Cwd),
        ("Task", Field::Task),
        ("Objective", Field::Objective),
        ("Strategy", Field::Strategy),
    ]);
    let mut y = inner.y;
    for (label, field) in fields {
        if y >= inner.y + inner.height {
            break;
        }
        let value = app.delegate.value(selected, field);
        let select = app.delegate.options(selected, field).is_some();
        let shown_value = match field {
            Field::Model | Field::Effort => shown(&value).to_owned(),
            _ if value.is_empty() => "—".into(),
            _ => value.replace('\n', " "),
        };
        let text = format!(
            "{}{}",
            fit(&shown_value, (inner.width as usize).saturating_sub(16)).trim_end(),
            if select { " ▾" } else { "" }
        );
        frame
            .buffer_mut()
            .set_stringn(inner.x, y, format!("{label:<12}"), 12, theme::dim());
        let rect = Rect::new(
            inner.x + 12,
            y,
            (text.chars().count() as u16 + 2).min(inner.width.saturating_sub(12)),
            1,
        );
        frame.buffer_mut().set_stringn(
            rect.x,
            y,
            format!("[{text}]"),
            rect.width as usize,
            theme::button(),
        );
        app.hits.push(rect, Hit::Field(selected, field));
        y += 1;
    }
    for warning in app.delegate.warnings(selected) {
        if y >= inner.y + inner.height.saturating_sub(1) {
            break;
        }
        frame.buffer_mut().set_stringn(
            inner.x,
            y,
            format!("! {warning}"),
            inner.width as usize,
            Style::default().fg(theme::PENDING),
        );
        y += 1;
    }
    let bar = Rect::new(
        inner.x,
        inner.y + inner.height.saturating_sub(1),
        inner.width,
        1,
    );
    buttons(
        frame,
        app,
        bar,
        &[(
            "Review & deploy",
            Act::Validate,
            Style::default()
                .fg(theme::ACTIVE)
                .add_modifier(Modifier::BOLD),
        )],
    );
}

// ----- Modales -----

fn centered(area: Rect, width: u16, height: u16) -> Rect {
    let width = width.min(area.width.saturating_sub(2)).max(10);
    let height = height.min(area.height.saturating_sub(2)).max(5);
    Rect::new(
        area.x + (area.width.saturating_sub(width)) / 2,
        area.y + (area.height.saturating_sub(height)) / 2,
        width,
        height,
    )
}

fn modal_frame(frame: &mut Frame, app: &mut App, rect: Rect, title: &str) -> Rect {
    frame.render_widget(Clear, rect);
    let block = Block::bordered()
        .border_style(theme::accent())
        .title(Span::styled(format!(" {title} "), theme::accent()));
    let inner = block.inner(rect);
    frame.render_widget(block, rect);
    app.hits.push(rect, Hit::Block);
    inner
}

fn render_modal(frame: &mut Frame, app: &mut App, area: Rect) {
    let Some(modal) = app.modal.clone() else {
        return;
    };
    let wide = (area.width * 3 / 4).max(60);
    match modal {
        Modal::Input {
            title,
            hint,
            buffer,
            ..
        } => {
            let inner = modal_frame(frame, app, centered(area, wide, 12), &title);
            let [hint_area, text, bar] = Layout::vertical([
                Constraint::Length(1),
                Constraint::Min(1),
                Constraint::Length(1),
            ])
            .areas(inner);
            frame.render_widget(Paragraph::new(Line::styled(hint, theme::dim())), hint_area);
            let shown = wrap(&format!("{buffer}▏"), text.width as usize);
            let skip = shown.len().saturating_sub(text.height as usize);
            frame.render_widget(
                Paragraph::new(
                    shown
                        .into_iter()
                        .skip(skip)
                        .map(Line::raw)
                        .collect::<Vec<_>>(),
                ),
                text,
            );
            buttons(
                frame,
                app,
                bar,
                &[
                    ("Enter · OK", Act::ModalOk, theme::button()),
                    ("Esc · Cancel", Act::ModalCancel, theme::dim()),
                ],
            );
        }
        Modal::Select {
            title,
            options,
            selected,
            ..
        } => {
            let height = (options.len() as u16 + 3).min(area.height.saturating_sub(2));
            let inner = modal_frame(frame, app, centered(area, 50, height), &title);
            let visible = inner.height.saturating_sub(1) as usize;
            let offset = selected.saturating_sub(visible.saturating_sub(1));
            for (row, (index, option)) in options
                .iter()
                .enumerate()
                .skip(offset)
                .take(visible)
                .enumerate()
            {
                let rect = Rect::new(inner.x, inner.y + row as u16, inner.width, 1);
                let style = if index == selected {
                    theme::selected()
                } else {
                    Style::default()
                };
                frame.render_widget(
                    Paragraph::new(format!(" {}", shown(option))).style(style),
                    rect,
                );
                app.hits.push(rect, Hit::ModalItem(index));
            }
            let bar = Rect::new(
                inner.x,
                inner.y + inner.height.saturating_sub(1),
                inner.width,
                1,
            );
            buttons(
                frame,
                app,
                bar,
                &[("Esc · Cancel", Act::ModalCancel, theme::dim())],
            );
        }
        Modal::Confirm {
            title,
            body,
            bypass,
            ..
        } => {
            let inner = modal_frame(
                frame,
                app,
                centered(area, 64, body.len() as u16 + 5),
                &title,
            );
            let [text, bar] =
                Layout::vertical([Constraint::Min(1), Constraint::Length(1)]).areas(inner);
            frame.render_widget(
                Paragraph::new(body.into_iter().map(Line::raw).collect::<Vec<_>>())
                    .wrap(Wrap { trim: false }),
                text,
            );
            let confirm = if bypass.is_some() {
                ("Authorize Bypass", Act::ModalOk, theme::danger_button())
            } else {
                ("Confirm", Act::ModalOk, Style::default().fg(theme::ACTIVE))
            };
            buttons(
                frame,
                app,
                bar,
                &[confirm, ("Cancel", Act::ModalCancel, theme::dim())],
            );
        }
        Modal::Text {
            title,
            body,
            scroll,
        } => {
            let inner = modal_frame(
                frame,
                app,
                centered(
                    area,
                    area.width.saturating_sub(4),
                    area.height.saturating_sub(2),
                ),
                &title,
            );
            let [text, bar] =
                Layout::vertical([Constraint::Min(1), Constraint::Length(1)]).areas(inner);
            let lines = wrap(&body, text.width as usize);
            let max = (lines.len() as u16).saturating_sub(text.height);
            let scroll = scroll.min(max);
            if let Some(Modal::Text { scroll: stored, .. }) = app.modal.as_mut() {
                *stored = scroll;
            }
            frame.render_widget(
                Paragraph::new(lines.into_iter().map(Line::raw).collect::<Vec<_>>())
                    .scroll((scroll, 0)),
                text,
            );
            buttons(
                frame,
                app,
                bar,
                &[("Close", Act::ModalCancel, theme::button())],
            );
        }
        Modal::Review { review, scroll } => {
            let inner = modal_frame(
                frame,
                app,
                centered(area, wide, review.summary.len() as u16 + 6),
                "Review & deploy",
            );
            let [text, bar] =
                Layout::vertical([Constraint::Min(1), Constraint::Length(1)]).areas(inner);
            let mut lines = vec![Line::styled("Revisa la configuración validada. Se desplegará en la pestaña del panel de origen.", theme::dim())];
            lines.extend(review.summary.iter().map(|l| Line::raw(l.clone())));
            frame.render_widget(
                Paragraph::new(lines)
                    .wrap(Wrap { trim: false })
                    .scroll((scroll, 0)),
                text,
            );
            buttons(
                frame,
                app,
                bar,
                &[
                    (
                        "Deploy",
                        Act::ModalOk,
                        Style::default()
                            .fg(theme::ACTIVE)
                            .add_modifier(Modifier::BOLD),
                    ),
                    ("Cancel", Act::ModalCancel, theme::dim()),
                ],
            );
        }
        Modal::Help => {
            let help = [
                "Ratón: clic en pestañas, filas, botones y campos; rueda para desplazar.",
                "1-6 / Tab   cambiar de pestaña        j/k ↑/↓   mover selección",
                "Enter / o   abrir panel del agente     m         mensaje",
                "l           salida reciente            p         ver plan",
                "i           interrumpir (confirma)     A         consultar orquestador",
                "f / h       filtrar estado / arnés     r         actualizar",
                "Inbox: a aprobar una vez · x rechazar (siempre con confirmación)",
                "Plans: a aprobar · d diff     Delegate: n añadir · v revisar",
                "Results: a aceptar con evidencia     q / Ctrl+C   cerrar",
                "",
                "Aprobar un plan no cambia permisos. Nunca se envía «don't ask again».",
            ];
            let inner = modal_frame(
                frame,
                app,
                centered(area, 76, help.len() as u16 + 4),
                "Ayuda",
            );
            let [text, bar] =
                Layout::vertical([Constraint::Min(1), Constraint::Length(1)]).areas(inner);
            frame.render_widget(
                Paragraph::new(help.iter().map(|l| Line::raw(*l)).collect::<Vec<_>>()),
                text,
            );
            let extra = [
                ("Close", Act::ModalCancel, theme::button()),
                ("Open as tab", Act::OpenTab, theme::button()),
                ("Open zoomed", Act::OpenZoomed, theme::button()),
            ];
            buttons(frame, app, bar, &extra);
        }
    }
}
