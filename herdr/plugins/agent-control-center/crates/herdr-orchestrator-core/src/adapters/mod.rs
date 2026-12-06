//! Adaptadores por arnés: descubrimiento de capacidades y traducción a argumentos nativos.
//! Cada adaptador es independiente; el registro solo los agrupa por `kind`.

mod claude;
mod codex;
mod kimi;
mod opencode;

pub use claude::Claude;
pub use codex::Codex;
pub use kimi::Kimi;
pub use opencode::{console_access, open_code_response, strict_rules, OpenCode};

use crate::error::{Error, Result};
use crate::proc::{executable, invoke, structured};
use crate::spec::{valid_identifier, AgentSpec};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

pub const QUERY_TIMEOUT: Duration = Duration::from_secs(12);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct Model {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub efforts: Vec<String>,
    #[serde(default)]
    pub access: Option<String>,
}

impl Model {
    pub fn new(
        id: &str,
        label: &str,
        provider: Option<&str>,
        efforts: Vec<String>,
        access: Option<&str>,
    ) -> Self {
        Self {
            id: id.into(),
            label: label.into(),
            provider: provider.map(Into::into),
            efforts,
            access: access.map(Into::into),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct NativeAgent {
    pub id: String,
    pub label: String,
}

/// Cómo se elige el modelo en un arnés.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ModelInput {
    /// Lista consultada al arnés.
    #[default]
    Catalog,
    /// Texto libre validado (el arnés acepta alias o nombres completos y no expone catálogo).
    Free,
}

/// Capacidades descubiertas de un arnés. Los campos privados no se exponen en JSON.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Report {
    pub kind: String,
    pub auth: String,
    pub version: Option<String>,
    pub models: Vec<Model>,
    pub providers: Vec<Value>,
    pub agents: Vec<NativeAgent>,
    pub permissions: Vec<String>,
    pub strict_read_only: bool,
    pub native_picker: Option<String>,
    pub notes: Vec<String>,
    #[serde(default)]
    pub default_model: Option<String>,
    #[serde(default)]
    pub model_input: ModelInput,
    /// Alias sugeridos cuando `model_input = free` (extraídos de `--help`).
    #[serde(default)]
    pub model_hints: Vec<String>,
    /// Niveles de esfuerzo globales cuando no dependen del modelo (p. ej. Claude `--effort`).
    #[serde(default)]
    pub efforts: Vec<String>,
    // Campos internos: se persisten en la caché y se ocultan en la salida pública (prefijo `_`).
    #[serde(default, rename = "_help")]
    pub help: String,
    #[serde(default, rename = "_rules")]
    pub rules: BTreeMap<String, Vec<Value>>,
    #[serde(default, rename = "_connected")]
    pub connected: BTreeSet<String>,
    #[serde(default, rename = "_free_models")]
    pub free_models: BTreeSet<String>,
}

/// Informe sin campos internos (equivale a `public_report` de la skill).
pub fn public_report(report: &Report) -> Value {
    let mut value = serde_json::to_value(report).unwrap_or_default();
    if let Some(map) = value.as_object_mut() {
        map.retain(|key, _| !key.starts_with('_'));
    }
    value
}

impl Report {
    pub fn empty(kind: &str) -> Self {
        Self {
            kind: kind.into(),
            auth: "not_installed".into(),
            ..Self::default()
        }
    }

    /// Esfuerzos aplicables al modelo elegido.
    pub fn efforts_for(&self, model: &str) -> Vec<String> {
        if self.model_input == ModelInput::Free {
            return self.efforts.clone();
        }
        self.models
            .iter()
            .find(|m| m.id == model)
            .map(|m| m.efforts.clone())
            .unwrap_or_default()
    }
}

/// Argumentos y preparación de lanzamiento para un agente.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct Launch {
    pub args: Vec<String>,
    pub model: Option<Value>,
    pub agent: Option<String>,
    pub rules: Option<Vec<Value>>,
    pub checkpoints: Vec<String>,
}

pub trait Adapter: Send + Sync {
    fn kind(&self) -> &str;
    fn command(&self) -> &str {
        self.kind()
    }
    fn strict_read_only(&self) -> bool {
        false
    }
    fn native_picker(&self) -> Option<&str> {
        None
    }
    fn permission_choices(&self, _help: &str) -> Vec<String> {
        vec!["Default".into()]
    }
    fn catalog(&self, _report: &mut Report, _cwd: &Path) -> Result<()> {
        Ok(())
    }
    fn authentication(
        &self,
        _spec: &AgentSpec,
        report: &Report,
        _selected: Option<&Model>,
    ) -> String {
        report.auth.clone()
    }
    fn configure(
        &self,
        spec: &AgentSpec,
        report: &Report,
        selected: Option<&Model>,
    ) -> Result<Launch>;
    /// Preparación nativa previa al arranque (p. ej. sesión OpenCode). Devuelve el ID nativo.
    fn prepare(
        &self,
        _spec: &AgentSpec,
        _launch: &mut Launch,
        _cwd: &Path,
    ) -> Result<Option<String>> {
        Ok(None)
    }
    fn verify(
        &self,
        _spec: &AgentSpec,
        _launch: &Launch,
        _cwd: &Path,
        _native_id: Option<&str>,
    ) -> Result<()> {
        Ok(())
    }
    /// Respuesta nativa del turno identificado por `marker`, si el arnés la expone.
    fn response(
        &self,
        _cwd: &Path,
        _native_id: Option<&str>,
        _marker: &str,
    ) -> Result<Option<String>> {
        Ok(None)
    }

    /// Descubre versión, ayuda, permisos y catálogo. Los fallos se anotan, nunca se inventan opciones.
    fn discover(&self, cwd: &Path) -> Report {
        let mut report = Report::empty(self.kind());
        if executable(self.command()).is_none() {
            return report;
        }
        report.auth = "unknown".into();
        let result = (|| -> Result<()> {
            let version = invoke(
                self.command(),
                &["--version".into()],
                Some(cwd),
                QUERY_TIMEOUT,
                &[],
            )?;
            report.version = first_semver(&(version.stdout.clone() + " " + &version.stderr));
            let help = invoke(
                self.command(),
                &["--help".into()],
                Some(cwd),
                QUERY_TIMEOUT,
                &[],
            )?;
            if !help.ok() || report.version.is_none() {
                return Err(Error::new("No se pudieron verificar las opciones del CLI."));
            }
            report.help = help.stdout;
            report.permissions = self.permission_choices(&report.help);
            report.strict_read_only = self.strict_read_only();
            report.native_picker = self.native_picker().map(Into::into);
            self.catalog(&mut report, cwd)
        })();
        if result.is_err() {
            report.notes.push("El descubrimiento nativo está incompleto; verifica las opciones pendientes en el panel.".into());
        }
        report
    }

    /// Valida la configuración contra lo descubierto y devuelve el lanzamiento nativo.
    fn launch(&self, spec: &AgentSpec, report: &Report) -> Result<Launch> {
        let kind = self.kind();
        if report.version.is_none() || !report.permissions.contains(&spec.permission) {
            return Err(Error::new(format!(
                "{kind}: versión o política de permisos sin verificar."
            )));
        }
        if spec.strict_read_only && !report.strict_read_only {
            return Err(Error::new(format!(
                "{kind}: solo lectura estricta no verificada; cambia de arnés o edita el requisito."
            )));
        }
        let selected = select_model(kind, spec, report)?;
        let auth = self.authentication(spec, report, selected.as_ref());
        if !matches!(auth.as_str(), "authenticated" | "not_required")
            && !(auth == "unknown" && spec.allow_unknown_auth)
        {
            return Err(Error::new(format!(
                "{kind}: autenticación {auth}; se requiere resolverla antes del lanzamiento."
            )));
        }
        let mut launch = self.configure(spec, report, selected.as_ref())?;
        if spec.model == "native" {
            if let Some(picker) = &report.native_picker {
                launch.checkpoints.push(picker.clone());
            }
        }
        Ok(launch)
    }
}

/// Selección y validación de modelo/esfuerzo común a todos los adaptadores.
fn select_model(kind: &str, spec: &AgentSpec, report: &Report) -> Result<Option<Model>> {
    if spec.model == "native" {
        if report.native_picker.is_none() || !spec.effort.is_empty() {
            return Err(Error::new(format!(
                "{kind}: completa modelo y esfuerzo en el selector nativo."
            )));
        }
        return Ok(None);
    }
    let selected = match report.model_input {
        ModelInput::Free if !spec.model.is_empty() => {
            if !valid_identifier(&spec.model, 120) {
                return Err(Error::new(format!(
                    "{kind}: el nombre de modelo contiene caracteres no admitidos."
                )));
            }
            Some(Model::new(
                &spec.model,
                &spec.model,
                None,
                report.efforts.clone(),
                None,
            ))
        }
        _ => {
            let found = report.models.iter().find(|m| m.id == spec.model).cloned();
            if !spec.model.is_empty() && found.is_none() {
                return Err(Error::new(format!(
                    "{kind}: el modelo solicitado no figura en el catálogo efectivo."
                )));
            }
            found
        }
    };
    if !spec.effort.is_empty() {
        let allowed = match (&selected, report.model_input) {
            (Some(model), _) => model.efforts.contains(&spec.effort),
            (None, ModelInput::Free) => report.efforts.contains(&spec.effort),
            (None, ModelInput::Catalog) => false,
        };
        if !allowed {
            return Err(Error::new(format!(
                "{kind}: el esfuerzo solicitado no figura para ese modelo."
            )));
        }
    }
    Ok(selected)
}

pub fn first_semver(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit()
            && (i == 0 || !(bytes[i - 1].is_ascii_digit() || bytes[i - 1] == b'.'))
        {
            let rest = &text[i..];
            let end = rest
                .find(|c: char| !(c.is_ascii_alphanumeric() || ".-+".contains(c)))
                .unwrap_or(rest.len());
            let candidate = rest[..end].trim_end_matches(['.', '-', '+']);
            let parts: Vec<&str> = candidate.splitn(3, '.').collect();
            if parts.len() == 3
                && parts[0].chars().all(|c| c.is_ascii_digit())
                && parts[1].chars().all(|c| c.is_ascii_digit())
                && parts[2].starts_with(|c: char| c.is_ascii_digit())
            {
                return Some(candidate.to_owned());
            }
            i += end.max(1);
        } else {
            i += 1;
        }
    }
    None
}

/// Ejecuta un comando y exige JSON en stdout.
pub fn result_json(command: &str, args: &[String], cwd: &Path) -> Result<Value> {
    let output = invoke(command, args, Some(cwd), QUERY_TIMEOUT, &[])?;
    if !output.ok() {
        return Err(Error::coded(
            "native_error",
            format!("{command} no aceptó la consulta solicitada."),
        ));
    }
    structured(&output, command)
}

pub type Registry = BTreeMap<String, Arc<dyn Adapter>>;

pub fn registry() -> Registry {
    let adapters: [Arc<dyn Adapter>; 4] = [
        Arc::new(OpenCode::default()),
        Arc::new(Codex),
        Arc::new(Claude),
        Arc::new(Kimi),
    ];
    adapters
        .into_iter()
        .map(|a| (a.kind().to_owned(), a))
        .collect()
}

/// Descubre todos los arneses en paralelo.
pub fn discover_all(adapters: &Registry, cwd: &Path) -> BTreeMap<String, Report> {
    std::thread::scope(|scope| {
        let handles: Vec<_> = adapters
            .values()
            .map(|adapter| scope.spawn(move || adapter.discover(cwd)))
            .collect();
        handles
            .into_iter()
            .filter_map(|h| h.join().ok())
            .map(|r| (r.kind.clone(), r))
            .collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_is_extracted_from_banners() {
        assert_eq!(
            first_semver("2.1.337 (Claude Code)").as_deref(),
            Some("2.1.337")
        );
        assert_eq!(
            first_semver("codex-cli 0.173.0").as_deref(),
            Some("0.173.0")
        );
        assert_eq!(first_semver("opencode v2.4.5").as_deref(), Some("2.4.5"));
        assert_eq!(first_semver("no version"), None);
    }
}
