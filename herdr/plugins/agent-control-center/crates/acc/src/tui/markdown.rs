//! Visor Markdown mínimo (títulos, listas, citas, código, negrita) y diff de líneas entre versiones.

use super::theme;
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};

/// Divide `**negrita**` y `` `código` `` en spans.
fn inline(text: &str, base: Style) -> Vec<Span<'static>> {
    let mut spans = Vec::new();
    let mut rest = text;
    while !rest.is_empty() {
        let next = [rest.find("**"), rest.find('`')]
            .into_iter()
            .flatten()
            .min();
        let Some(start) = next else {
            spans.push(Span::styled(rest.to_owned(), base));
            break;
        };
        if start > 0 {
            spans.push(Span::styled(rest[..start].to_owned(), base));
        }
        let (marker, style) = if rest[start..].starts_with("**") {
            ("**", base.add_modifier(Modifier::BOLD))
        } else {
            ("`", Style::default().fg(theme::PENDING))
        };
        let after = &rest[start + marker.len()..];
        match after.find(marker) {
            Some(end) => {
                spans.push(Span::styled(after[..end].to_owned(), style));
                rest = &after[end + marker.len()..];
            }
            None => {
                spans.push(Span::styled(rest[start..].to_owned(), base));
                break;
            }
        }
    }
    spans
}

pub fn render(text: &str) -> Vec<Line<'static>> {
    let mut lines = Vec::new();
    let mut code = false;
    for raw in text.lines() {
        let trimmed = raw.trim_start();
        if trimmed.starts_with("```") {
            code = !code;
            lines.push(Line::styled("─".repeat(24), theme::dim()));
            continue;
        }
        if code {
            lines.push(Line::styled(
                format!("  {raw}"),
                Style::default().fg(theme::PENDING),
            ));
            continue;
        }
        let hashes = trimmed.chars().take_while(|c| *c == '#').count();
        if (1..=6).contains(&hashes) && trimmed[hashes..].starts_with(' ') {
            let style = if hashes <= 2 {
                theme::accent()
            } else {
                Style::default().add_modifier(Modifier::BOLD)
            };
            lines.push(Line::styled(trimmed[hashes..].trim().to_owned(), style));
            continue;
        }
        let indent = raw.len() - trimmed.len();
        let pad = " ".repeat(indent);
        if let Some(item) = trimmed
            .strip_prefix("- ")
            .or_else(|| trimmed.strip_prefix("* "))
        {
            let mut spans = vec![Span::raw(pad), Span::styled("• ", theme::button())];
            spans.extend(inline(item, Style::default()));
            lines.push(Line::from(spans));
        } else if let Some(quote) = trimmed.strip_prefix("> ") {
            let mut spans = vec![Span::styled(format!("{pad}│ "), theme::dim())];
            spans.extend(inline(quote, theme::dim()));
            lines.push(Line::from(spans));
        } else {
            let mut spans = vec![Span::raw(pad)];
            spans.extend(inline(trimmed, Style::default()));
            lines.push(Line::from(spans));
        }
    }
    lines
}

/// Diff de líneas (LCS). Prefijo `+`, `-` o espacio.
pub fn diff(old: &str, new: &str) -> Vec<(char, String)> {
    let a: Vec<&str> = old.lines().collect();
    let b: Vec<&str> = new.lines().collect();
    // Limita el costo cuadrático en planes muy largos.
    if a.len() * b.len() > 4_000_000 {
        return b.iter().map(|l| ('+', (*l).to_owned())).collect();
    }
    let mut table = vec![vec![0u32; b.len() + 1]; a.len() + 1];
    for i in (0..a.len()).rev() {
        for j in (0..b.len()).rev() {
            table[i][j] = if a[i] == b[j] {
                table[i + 1][j + 1] + 1
            } else {
                table[i + 1][j].max(table[i][j + 1])
            };
        }
    }
    let (mut i, mut j, mut out) = (0, 0, Vec::new());
    while i < a.len() && j < b.len() {
        if a[i] == b[j] {
            out.push((' ', a[i].to_owned()));
            i += 1;
            j += 1;
        } else if table[i + 1][j] >= table[i][j + 1] {
            out.push(('-', a[i].to_owned()));
            i += 1;
        } else {
            out.push(('+', b[j].to_owned()));
            j += 1;
        }
    }
    out.extend(a[i..].iter().map(|l| ('-', (*l).to_owned())));
    out.extend(b[j..].iter().map(|l| ('+', (*l).to_owned())));
    out
}

pub fn diff_lines(old: &str, new: &str) -> Vec<Line<'static>> {
    diff(old, new)
        .into_iter()
        .map(|(sign, text)| {
            let style = match sign {
                '+' => Style::default().fg(theme::ACTIVE),
                '-' => Style::default().fg(theme::BLOCKED),
                _ => theme::dim(),
            };
            Line::styled(format!("{sign} {text}"), style)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markdown_elements_are_rendered() {
        let lines = render("# Título\n- **uno** y `x`\n```\ncode\n```\n> nota");
        let plain: Vec<String> = lines
            .iter()
            .map(|l| l.spans.iter().map(|s| s.content.as_ref()).collect())
            .collect();
        assert_eq!(plain[0], "Título");
        assert_eq!(plain[1], "• uno y x");
        assert_eq!(plain[3], "  code");
        assert_eq!(plain[5], "│ nota");
    }

    #[test]
    fn diff_marks_changes() {
        let d = diff("a\nb\nc", "a\nc\nd");
        assert_eq!(
            d,
            vec![
                (' ', "a".into()),
                ('-', "b".into()),
                (' ', "c".into()),
                ('+', "d".into())
            ]
        );
    }
}
