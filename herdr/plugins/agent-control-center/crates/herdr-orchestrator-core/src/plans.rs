//! Planes de los agentes: detección por arnés, versiones, revisiones y exportación.
//! Aprobar un plan solo registra la decisión: nunca cambia modo ni permisos del agente.

use crate::activity;
use crate::contract::{Envelope, Kind};
use crate::error::{fail, Result};
use crate::state::{load_json, now_ms, save_json};
use crate::transcript::claude_transcript;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

pub const BEGIN: &str = "ACC-PLAN-BEGIN";
pub const END: &str = "ACC-PLAN-END";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanStatus {
    Pending,
    Approved,
    ChangesRequested,
    Rejected,
}

impl PlanStatus {
    pub fn label(self) -> &'static str {
        match self {
            Self::Pending => "ready",
            Self::Approved => "approved",
            Self::ChangesRequested => "changes",
            Self::Rejected => "rejected",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Comment {
    pub ts: u64,
    pub version: usize,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Version {
    pub n: usize,
    pub ts: u64,
    pub source: String,
    pub hash: String,
    pub content: String,
}

/// Historial de planes de un agente (clave: `terminal_id`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct PlanDoc {
    pub key: String,
    pub agent: String,
    pub harness: String,
    pub model: Option<String>,
    pub task: Option<String>,
    pub versions: Vec<Version>,
    pub status: Option<PlanStatus>,
    pub comments: Vec<Comment>,
}

impl PlanDoc {
    pub fn latest(&self) -> Option<&Version> {
        self.versions.last()
    }
}

fn store(root: &Path, key: &str) -> PathBuf {
    let safe: String = key
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    root.join("plans").join(format!("{safe}.json"))
}

pub fn load(root: &Path, key: &str) -> Option<PlanDoc> {
    load_json(&store(root, key)).ok()
}

pub fn save(root: &Path, doc: &PlanDoc) -> Result<()> {
    let path = store(root, &doc.key);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    save_json(&path, doc)
}

pub fn list(root: &Path) -> Vec<PlanDoc> {
    let mut docs: Vec<PlanDoc> = std::fs::read_dir(root.join("plans"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| load_json(&e.path()).ok())
        .collect();
    docs.sort_by_key(|d: &PlanDoc| std::cmp::Reverse(d.latest().map_or(0, |v| v.ts)));
    docs
}

fn digest(text: &str) -> String {
    Sha256::digest(text.trim().as_bytes())
        .iter()
        .take(10)
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Añade una versión si el contenido es nuevo. Una versión nueva vuelve a dejar el plan pendiente.
pub fn ingest(root: &Path, doc_seed: PlanDoc, content: &str, source: &str) -> Result<PlanDoc> {
    let content = content.trim();
    if content.is_empty() {
        return fail("Plan vacío.");
    }
    let mut doc = load(root, &doc_seed.key).unwrap_or(doc_seed.clone());
    doc.agent = doc_seed.agent;
    doc.model = doc_seed.model.or(doc.model);
    doc.task = doc_seed.task.or(doc.task);
    let hash = digest(content);
    if doc.versions.iter().any(|v| v.hash == hash) {
        return Ok(doc);
    }
    let n = doc.versions.len() + 1;
    doc.versions.push(Version {
        n,
        ts: now_ms(),
        source: source.into(),
        hash,
        content: content.into(),
    });
    doc.status = Some(PlanStatus::Pending);
    save(root, &doc)?;
    let _ = activity::record(
        root,
        &Envelope::new(
            Kind::Plan,
            "plan_detected",
            Some(&doc.agent),
            json!({"version": n, "source": source}),
        ),
    );
    Ok(doc)
}

/// Registra una revisión del usuario. No envía nada al agente ni toca permisos.
pub fn review(
    root: &Path,
    key: &str,
    status: PlanStatus,
    comment: Option<&str>,
) -> Result<PlanDoc> {
    let Some(mut doc) = load(root, key) else {
        return fail("Plan inexistente.");
    };
    let version = doc.versions.len();
    doc.status = Some(status);
    if let Some(text) = comment.map(str::trim).filter(|t| !t.is_empty()) {
        doc.comments.push(Comment {
            ts: now_ms(),
            version,
            text: text.into(),
        });
    }
    save(root, &doc)?;
    let event = match status {
        PlanStatus::Approved => "plan_approved",
        PlanStatus::Rejected => "plan_rejected",
        PlanStatus::ChangesRequested => "plan_changes_requested",
        PlanStatus::Pending => "plan_commented",
    };
    let _ = activity::record(
        root,
        &Envelope::new(
            Kind::Decision,
            event,
            Some(&doc.agent),
            json!({"version": version, "comment": comment}),
        ),
    );
    Ok(doc)
}

/// Exporta la última versión a Markdown dentro de la raíz de estado.
pub fn export(root: &Path, doc: &PlanDoc) -> Result<PathBuf> {
    let Some(version) = doc.latest() else {
        return fail("Plan sin versiones.");
    };
    let dir = root.join("exports");
    std::fs::create_dir_all(&dir)?;
    let safe: String = doc
        .agent
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let path = dir.join(format!("{safe}-plan-v{}.md", version.n));
    let mut text = format!(
        "# Plan · {} (v{})\n\n- Arnés: {}\n",
        doc.agent, version.n, doc.harness
    );
    if let Some(model) = &doc.model {
        text.push_str(&format!("- Modelo: {model}\n"));
    }
    if let Some(task) = &doc.task {
        text.push_str(&format!("- Tarea: {task}\n"));
    }
    text.push_str(&format!(
        "- Estado: {}\n\n---\n\n{}\n",
        doc.status.map_or("ready", PlanStatus::label),
        version.content
    ));
    if !doc.comments.is_empty() {
        text.push_str("\n## Comentarios\n\n");
        for c in &doc.comments {
            text.push_str(&format!("- v{}: {}\n", c.version, c.text));
        }
    }
    std::fs::write(&path, text)?;
    Ok(path)
}

/// Último bloque delimitado por líneas que contienen solo `ACC-PLAN-BEGIN` y `ACC-PLAN-END`.
/// Exigir líneas completas evita confundir el eco del encargo (que menciona ambos marcadores) con un plan.
pub fn marked_block(text: &str) -> Option<String> {
    let lines: Vec<&str> = text.lines().collect();
    let end = lines.iter().rposition(|l| l.trim() == END)?;
    let begin = lines[..end].iter().rposition(|l| l.trim() == BEGIN)?;
    let body = lines[begin + 1..end].join("\n");
    let body = body.trim();
    (!body.is_empty()).then(|| body.to_owned())
}

/// Planes de una sesión de Claude: entradas `ExitPlanMode` de la transcripción (o el archivo de plan citado).
pub fn claude_plans(session: &str) -> Vec<String> {
    let Some(path) = claude_transcript(session) else {
        return vec![];
    };
    let Ok(text) = std::fs::read_to_string(&path) else {
        return vec![];
    };
    let mut plans = Vec::new();
    for line in text.lines().filter(|l| l.contains("ExitPlanMode")) {
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        for part in value["message"]["content"].as_array().into_iter().flatten() {
            if part["type"] == "tool_use" && part["name"] == "ExitPlanMode" {
                let input = &part["input"];
                if let Some(plan) = input["plan"].as_str().filter(|p| !p.trim().is_empty()) {
                    plans.push(plan.to_owned());
                } else if let Some(file) = input["planFilePath"]
                    .as_str()
                    .or_else(|| input["plan_file_path"].as_str())
                {
                    if let Some(content) = read_plan_file(file) {
                        plans.push(content);
                    }
                }
            }
        }
    }
    plans
}

/// Lee un archivo de plan solo si está dentro de `~/.claude/plans`.
fn read_plan_file(file: &str) -> Option<String> {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    let base = std::fs::canonicalize(PathBuf::from(home).join(".claude").join("plans")).ok()?;
    let target = std::fs::canonicalize(file).ok()?;
    target
        .starts_with(&base)
        .then(|| std::fs::read_to_string(target).ok())
        .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("acc-plans-{}", crate::state::unique_id(8)));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn seed() -> PlanDoc {
        PlanDoc {
            key: "term-1".into(),
            agent: "frontend-audit".into(),
            harness: "opencode".into(),
            ..PlanDoc::default()
        }
    }

    #[test]
    fn versions_are_deduplicated_and_reset_review() {
        let root = root();
        let doc = ingest(&root, seed(), "## Fases\n1. Auditar", "opencode_session").unwrap();
        assert_eq!(doc.versions.len(), 1);
        let doc = ingest(&root, seed(), "## Fases\n1. Auditar\n", "opencode_session").unwrap();
        assert_eq!(doc.versions.len(), 1, "mismo contenido, misma versión");
        review(&root, "term-1", PlanStatus::Approved, Some("ok")).unwrap();
        let doc = ingest(
            &root,
            seed(),
            "## Fases\n1. Auditar\n2. Optimizar",
            "opencode_session",
        )
        .unwrap();
        assert_eq!(doc.versions.len(), 2);
        assert_eq!(doc.status, Some(PlanStatus::Pending));
        assert_eq!(doc.comments.len(), 1);
        let path = export(&root, &doc).unwrap();
        assert!(std::fs::read_to_string(path)
            .unwrap()
            .contains("2. Optimizar"));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn marked_block_takes_last_complete_block() {
        let text = "ACC-PLAN-BEGIN\nviejo\nACC-PLAN-END\n...\n  ACC-PLAN-BEGIN\n# Plan\n- paso\nACC-PLAN-END  \nHERDR-RESULT-X";
        assert_eq!(marked_block(text).as_deref(), Some("# Plan\n- paso"));
        assert!(marked_block("ACC-PLAN-BEGIN sin fin").is_none());
        let echo = "Si entregas un plan, enciérralo entre las líneas ACC-PLAN-BEGIN y ACC-PLAN-END (fases…).";
        assert!(
            marked_block(echo).is_none(),
            "el eco del encargo no es un plan"
        );
    }
}
