//! Historial auditable en JSONL. El hook de eventos registra cambios de estado; la TUI, operaciones del usuario.

use crate::contract::{Envelope, Kind};
use crate::error::Result;
use crate::state::append_line;
use serde_json::{json, Value};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

const MAX_BYTES: u64 = 5 * 1024 * 1024;

pub fn path(root: &Path) -> PathBuf {
    root.join("activity.jsonl")
}

/// Registra una entrada; rota el archivo al superar 5 MiB.
pub fn record(root: &Path, entry: &Envelope) -> Result<()> {
    let file = path(root);
    if std::fs::metadata(&file).is_ok_and(|m| m.len() > MAX_BYTES) {
        let _ = std::fs::rename(&file, file.with_extension("jsonl.1"));
    }
    append_line(&file, &entry.to_line())
}

/// Traduce `HERDR_PLUGIN_EVENT_JSON` a una entrada de actividad [V S4].
pub fn from_hook(event_json: &str) -> Option<Envelope> {
    let value: Value = serde_json::from_str(event_json).ok()?;
    let data = &value["data"];
    let kind = data["type"].as_str().or_else(|| value["event"].as_str())?;
    let event = kind.trim_start_matches("pane_");
    let pane = data["pane_id"].as_str();
    Some(
        Envelope::new(
            Kind::Event,
            event,
            data["agent"].as_str(),
            json!({"status": data["agent_status"], "title": data["title"]}),
        )
        .with_pane(pane, data["workspace_id"].as_str()),
    )
}

/// Últimas `limit` entradas (lee solo la cola del archivo).
pub fn tail(root: &Path, limit: usize) -> Vec<Envelope> {
    let Ok(mut file) = std::fs::File::open(path(root)) else {
        return vec![];
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let window = (limit as u64 * 600).clamp(64 * 1024, 4 * 1024 * 1024);
    let start = len.saturating_sub(window);
    if file.seek(SeekFrom::Start(start)).is_err() {
        return vec![];
    }
    let mut text = String::new();
    let mut bytes = Vec::new();
    if file.read_to_end(&mut bytes).is_ok() {
        text = String::from_utf8_lossy(&bytes).into_owned();
    }
    let mut lines: Vec<&str> = text.lines().collect();
    if start > 0 && !lines.is_empty() {
        lines.remove(0); // primera línea posiblemente cortada
    }
    let mut entries: Vec<Envelope> = lines
        .iter()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect();
    if entries.len() > limit {
        entries.drain(..entries.len() - limit);
    }
    entries
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hook_payload_is_parsed() {
        let raw = r#"{"event":"pane_agent_status_changed","data":{"type":"pane_agent_status_changed","pane_id":"wA:p1","workspace_id":"wA","agent_status":"blocked","agent":"claude"}}"#;
        let entry = from_hook(raw).unwrap();
        assert_eq!(entry.event, "agent_status_changed");
        assert_eq!(entry.pane_id.as_deref(), Some("wA:p1"));
        assert_eq!(entry.data["status"], "blocked");
        assert!(from_hook("not json").is_none());
    }

    #[test]
    fn tail_returns_recent_entries_in_order() {
        let root = std::env::temp_dir().join(format!("acc-act-{}", crate::state::unique_id(8)));
        std::fs::create_dir_all(&root).unwrap();
        for i in 0..30 {
            record(
                &root,
                &Envelope::new(Kind::Event, "e", Some(&format!("a{i}")), json!({})),
            )
            .unwrap();
        }
        let last = tail(&root, 5);
        assert_eq!(last.len(), 5);
        assert_eq!(last[4].agent.as_deref(), Some("a29"));
        let _ = std::fs::remove_dir_all(root);
    }
}
