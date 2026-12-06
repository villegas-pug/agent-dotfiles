//! Tipos de configuración normalizada y utilidades de validación de texto.

use crate::error::{fail, Result};
use serde::{Deserialize, Serialize};

pub const STRATEGIES: [&str; 5] = [
    "Parallel",
    "Sequential",
    "Collaborative",
    "Pipeline",
    "Auto",
];
pub const MODES: [&str; 3] = ["Plan", "Build", "Auto"];
pub const PERMISSIONS: [&str; 4] = ["Default", "Manual", "Auto", "Bypass"];
pub const MAX_AGENTS: usize = 32;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct GitInfo {
    pub root: String,
    #[serde(default)]
    pub git_dir: String,
    pub head: Option<String>,
    #[serde(default)]
    pub branch: Option<String>,
    pub dirty: bool,
}

/// Agente validado y normalizado (equivale a `normalize_agent` de la skill Python).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct AgentSpec {
    pub name: String,
    pub harness: String,
    pub mode: String,
    pub permission: String,
    pub model: String,
    pub effort: String,
    pub native_agent: String,
    pub cwd: String,
    pub task: String,
    pub scope: Vec<String>,
    pub depends_on: Vec<String>,
    pub isolation: String,
    pub strict_read_only: bool,
    pub allow_plan_approximation: bool,
    pub allow_unknown_auth: bool,
    pub confirm_bypass: bool,
    pub deliverable: String,
    #[serde(default)]
    pub git: Option<GitInfo>,
}

/// Valida un nombre de agente con el patrón de Herdr `[a-z][a-z0-9_-]{0,31}`.
pub fn valid_name(name: &str) -> bool {
    let mut chars = name.chars();
    matches!(chars.next(), Some('a'..='z'))
        && name.len() <= 32
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
}

/// Identificadores conservables en perfiles y argumentos (modelos, alias, agentes nativos).
pub fn valid_identifier(value: &str, max: usize) -> bool {
    value.len() <= max
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "_.:/-[]".contains(c))
}

/// Rechaza caracteres de control (salvo salto de línea, tabulación y retorno de carro).
pub fn clean_text(value: &str, name: &str, required: bool) -> Result<String> {
    if required && value.trim().is_empty() {
        return fail(format!("{name} debe ser texto no vacío."));
    }
    if value
        .chars()
        .any(|c| ((c as u32) < 32 && !"\n\t\r".contains(c)) || (127..=159).contains(&(c as u32)))
    {
        return fail(format!("{name} contiene caracteres de control."));
    }
    Ok(value.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_follow_herdr_pattern() {
        assert!(valid_name("backend-dev"));
        assert!(valid_name("a"));
        assert!(!valid_name("Backend"));
        assert!(!valid_name("1agent"));
        assert!(!valid_name(&"a".repeat(33)));
        assert!(!valid_name("bad name"));
    }

    #[test]
    fn control_characters_are_rejected() {
        assert!(clean_text("línea\nsiguiente", "task", true).is_ok());
        assert!(clean_text("\u{1b}[31m", "task", false).is_err());
        assert!(clean_text("  ", "task", true).is_err());
    }
}
