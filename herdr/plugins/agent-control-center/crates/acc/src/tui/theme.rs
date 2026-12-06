//! Paleta: fondo heredado de Herdr (`Color::Reset`) y acentos semánticos por estado.

use ratatui::style::{Color, Modifier, Style};

pub const ACCENT: Color = Color::Cyan;
pub const ACTIVE: Color = Color::Green;
pub const PENDING: Color = Color::Yellow;
pub const BLOCKED: Color = Color::Red;
pub const PLAN: Color = Color::Magenta;
pub const DIM: Color = Color::DarkGray;
pub const TEXT: Color = Color::Reset;

pub fn dim() -> Style {
    Style::default().fg(DIM)
}

pub fn accent() -> Style {
    Style::default().fg(ACCENT).add_modifier(Modifier::BOLD)
}

pub fn selected() -> Style {
    Style::default().add_modifier(Modifier::REVERSED)
}

pub fn button() -> Style {
    Style::default().fg(ACCENT)
}

pub fn danger_button() -> Style {
    Style::default().fg(BLOCKED)
}

pub fn disabled() -> Style {
    Style::default().fg(DIM).add_modifier(Modifier::CROSSED_OUT)
}

/// Símbolo y estilo del estado mostrado.
pub fn state(display: &str) -> (&'static str, Style) {
    let (symbol, color) = match display {
        "Working" | "Planning" => ("●", ACTIVE),
        "Approval required" | "Blocked" => ("■", BLOCKED),
        "Reviewing" | "Done (unseen)" => ("◆", PENDING),
        "Completed" => ("✓", ACTIVE),
        "Ready" => ("○", TEXT),
        "Waiting" => ("◌", PENDING),
        "Failed" => ("✕", BLOCKED),
        _ => ("?", DIM),
    };
    (symbol, Style::default().fg(color))
}
