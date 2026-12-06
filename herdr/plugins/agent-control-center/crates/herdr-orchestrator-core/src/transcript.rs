//! Inferencia de modelo, esfuerzo y permisos desde transcripciones nativas (solo lectura) [V S7].
//! Todo lo obtenido aquí se etiqueta como `inferred`, nunca como configuración registrada.

use serde::Serialize;
use serde_json::Value;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Inferred {
    pub model: Option<String>,
    pub effort: Option<String>,
    pub permission_mode: Option<String>,
    pub sandbox: Option<String>,
    pub approval: Option<String>,
    pub transcript: Option<String>,
}

fn home() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

/// Lee como máximo los últimos `bytes` de un archivo (las transcripciones pueden ser grandes).
fn read_tail(path: &Path, bytes: u64) -> Option<String> {
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    file.seek(SeekFrom::Start(len.saturating_sub(bytes))).ok()?;
    let mut buf = Vec::new();
    file.read_to_end(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

fn safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() < 100
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Transcripción de Claude Code para una sesión: `~/.claude/projects/*/<id>.jsonl`.
pub fn claude_transcript(session: &str) -> Option<PathBuf> {
    if !safe_id(session) {
        return None;
    }
    let base = std::env::var_os("CLAUDE_CONFIG_DIR")
        .map(PathBuf::from)
        .or_else(|| home().map(|h| h.join(".claude")))?;
    std::fs::read_dir(base.join("projects"))
        .ok()?
        .flatten()
        .map(|e| e.path().join(format!("{session}.jsonl")))
        .find(|p| p.is_file())
}

/// Parsea las líneas JSONL de Claude: último `message.model`, `effort` y `permissionMode`.
pub fn parse_claude(text: &str) -> Inferred {
    let mut out = Inferred::default();
    for line in text.lines() {
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if let Some(model) = value["message"]["model"]
            .as_str()
            .filter(|m| !m.starts_with('<'))
        {
            out.model = Some(model.into());
        }
        if let Some(effort) = value["effort"].as_str() {
            out.effort = Some(effort.into());
        }
        if let Some(mode) = value["permissionMode"].as_str() {
            out.permission_mode = Some(mode.into());
        }
    }
    out
}

/// Rollout de Codex cuyo nombre termina en `<id>.jsonl` (búsqueda acotada a los días más recientes).
pub fn codex_rollout(session: &str) -> Option<PathBuf> {
    if !safe_id(session) {
        return None;
    }
    let base = std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .or_else(|| home().map(|h| h.join(".codex")))?
        .join("sessions");
    let sorted = |dir: &Path| -> Vec<PathBuf> {
        let mut items: Vec<PathBuf> = std::fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
            .collect();
        items.sort();
        items.reverse();
        items
    };
    let suffix = format!("{session}.jsonl");
    let mut visited_days = 0;
    for year in sorted(&base) {
        for month in sorted(&year) {
            for day in sorted(&month) {
                visited_days += 1;
                if visited_days > 60 {
                    return None;
                }
                if let Some(found) = sorted(&day).into_iter().find(|p| {
                    p.file_name()
                        .is_some_and(|n| n.to_string_lossy().ends_with(&suffix))
                }) {
                    return Some(found);
                }
            }
        }
    }
    None
}

/// Parsea `turn_context` de Codex: modelo, esfuerzo, sandbox y política de aprobación.
pub fn parse_codex(text: &str) -> Inferred {
    let mut out = Inferred::default();
    for line in text.lines() {
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if value["type"] != "turn_context" {
            continue;
        }
        let p = &value["payload"];
        out.model = p["model"].as_str().map(Into::into).or(out.model);
        out.effort = p["effort"].as_str().map(Into::into).or(out.effort);
        out.sandbox = p["sandbox_policy"]["type"]
            .as_str()
            .map(Into::into)
            .or(out.sandbox);
        out.approval = match &p["approval_policy"] {
            Value::String(s) => Some(s.clone()),
            Value::Object(map) => map.keys().next().cloned(),
            _ => out.approval,
        };
    }
    out
}

/// Inferencia por arnés a partir del identificador de sesión que informa Herdr.
pub fn infer(harness: &str, session: Option<&str>) -> Option<Inferred> {
    let session = session?;
    let (path, parsed) = match harness {
        "claude" => {
            let path = claude_transcript(session)?;
            let text = read_tail(&path, 512 * 1024)?;
            (path, parse_claude(&text))
        }
        "codex" => {
            let path = codex_rollout(session)?;
            let text = read_tail(&path, 512 * 1024)?;
            (path, parse_codex(&text))
        }
        _ => return None,
    };
    Some(Inferred {
        transcript: Some(path.display().to_string()),
        ..parsed
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_fields_take_latest_values() {
        let text = r#"{"type":"user","permissionMode":"plan"}
{"message":{"model":"claude-opus-5-5"},"effort":"medium"}
{"message":{"model":"<synthetic>"}}
{"permissionMode":"bypassPermissions"}"#;
        let i = parse_claude(text);
        assert_eq!(i.model.as_deref(), Some("claude-opus-5-5"));
        assert_eq!(i.effort.as_deref(), Some("medium"));
        assert_eq!(i.permission_mode.as_deref(), Some("bypassPermissions"));
    }

    #[test]
    fn codex_turn_context_is_parsed() {
        let text = r#"{"type":"session_meta","payload":{"id":"x"}}
{"type":"turn_context","payload":{"model":"gpt-6.2-sol","effort":"high","approval_policy":{"granular":{}},"sandbox_policy":{"type":"workspace-write"}}}"#;
        let i = parse_codex(text);
        assert_eq!(i.model.as_deref(), Some("gpt-6.2-sol"));
        assert_eq!(i.effort.as_deref(), Some("high"));
        assert_eq!(i.sandbox.as_deref(), Some("workspace-write"));
        assert_eq!(i.approval.as_deref(), Some("granular"));
    }

    #[test]
    fn unsafe_session_ids_are_ignored() {
        assert!(claude_transcript("../../etc").is_none());
        assert!(codex_rollout("a/b").is_none());
    }
}
