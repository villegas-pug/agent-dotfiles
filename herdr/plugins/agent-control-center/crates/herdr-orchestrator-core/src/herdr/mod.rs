//! Integración con Herdr: CLI (operaciones) y pipe/socket NDJSON (snapshot y eventos).

pub mod pipe;

use crate::error::{require, Error, Result};
use crate::proc::{invoke, structured};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;

pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(12);

/// Convierte literales en argv.
pub fn argv(items: &[&str]) -> Vec<String> {
    items.iter().map(|item| (*item).to_owned()).collect()
}

/// Superficie mínima de Herdr que usa el motor. Permite sustituir Herdr por un fake en pruebas.
pub trait HerdrApi: Sync {
    /// Ejecuta `herdr <args>` y devuelve `.result`.
    fn call(&self, args: &[String], timeout: Duration) -> Result<Value>;

    /// Texto plano de `agent read`.
    fn read(&self, target: &str, source: &str, lines: u32) -> Result<String>;

    fn occupant(&self, target: &str) -> Result<Value> {
        Ok(self.call(&argv(&["agent", "get", target]), DEFAULT_TIMEOUT)?["agent"].clone())
    }
}

/// Implementación real sobre la CLI de Herdr (`HERDR_BIN_PATH`).
pub struct HerdrCli;

impl HerdrCli {
    pub fn new() -> Result<Self> {
        Self::check_env(std::env::var("HERDR_ENV").ok().as_deref())?;
        Ok(Self)
    }

    pub fn check_env(value: Option<&str>) -> Result<()> {
        if value != Some("1") {
            return Err(Error::coded(
                "outside_herdr",
                "Este comando requiere ejecutarse dentro de un panel de Herdr.",
            ));
        }
        Ok(())
    }
}

/// Traduce un fallo de la CLI de Herdr a un error con código estable.
pub fn failure(args: &[String], output: &crate::proc::Output) -> Error {
    if args.first().map(String::as_str) == Some("status")
        && output.stderr.to_lowercase().contains("permissiondenied")
    {
        return Error::coded(
            "herdr_access_denied",
            "El ejecutor de comandos del anfitrión no puede acceder al servidor de Herdr. \
             Verifica el acceso a la sesión desde ese ejecutor o usa otro anfitrión autorizado.",
        );
    }
    let code = error_code(&output.stdout, &output.stderr);
    let head: Vec<&str> = args.iter().take(2).map(String::as_str).collect();
    Error::coded(code.clone(), format!("Herdr: {} ({code}).", head.join(" ")))
}

pub fn error_code(stdout: &str, stderr: &str) -> String {
    for stream in [stderr, stdout] {
        if let Ok(value) = serde_json::from_str::<Value>(stream.trim()) {
            if let Some(code) = value["error"]["code"].as_str() {
                if !code.is_empty() && code.chars().all(|c| c.is_ascii_lowercase() || c == '_') {
                    return code.to_owned();
                }
            }
        }
    }
    "herdr_error".to_owned()
}

impl HerdrApi for HerdrCli {
    fn call(&self, args: &[String], timeout: Duration) -> Result<Value> {
        let output = invoke("herdr", args, None, timeout, &[])?;
        if !output.ok() {
            return Err(failure(args, &output));
        }
        let response = structured(&output, "Herdr")?;
        Ok(response.get("result").cloned().unwrap_or(response))
    }

    fn read(&self, target: &str, source: &str, lines: u32) -> Result<String> {
        let args = argv(&[
            "agent",
            "read",
            target,
            "--source",
            source,
            "--lines",
            &lines.to_string(),
            "--format",
            "text",
        ]);
        let output = invoke("herdr", &args, None, DEFAULT_TIMEOUT, &[])?;
        if !output.ok() {
            let code = error_code(&output.stdout, &output.stderr);
            return Err(Error::coded(
                if code == "herdr_error" {
                    "read_failed".into()
                } else {
                    code
                },
                "No se pudo leer el panel.",
            ));
        }
        Ok(output.stdout)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct Caller {
    pub pane_id: String,
    pub tab_id: String,
    pub workspace_id: String,
    pub cwd: String,
}

/// Contexto de planificación: servidor, panel de origen, layout de su pestaña y agentes vivos.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Context {
    pub herdr: Value,
    pub caller: Caller,
    pub layout: Value,
    pub herdr_kinds: Vec<String>,
    pub live_agents: Vec<Value>,
}

/// Construye el contexto. `caller_pane` permite planificar en otro panel (el plugin no es el origen).
pub fn context(api: &dyn HerdrApi, caller_pane: Option<&str>) -> Result<Context> {
    let status = api.call(&argv(&["status", "--json"]), DEFAULT_TIMEOUT)?;
    let server = &status["server"];
    require(
        server["running"].as_bool() == Some(true)
            && server["compatible"].as_bool() == Some(true)
            && server["endpoint_compatible"].as_bool() == Some(true),
        "Herdr no tiene un servidor activo y compatible.",
    )?;
    let pane = match caller_pane {
        Some(id) => api.call(&argv(&["pane", "get", id]), DEFAULT_TIMEOUT)?["pane"].clone(),
        None => {
            api.call(&argv(&["pane", "current", "--current"]), DEFAULT_TIMEOUT)?["pane"].clone()
        }
    };
    let caller: Caller = serde_json::from_value(pane.clone())
        .map_err(|_| Error::new("Herdr no devolvió la identidad completa del panel de origen."))?;
    let layout = api.call(
        &argv(&["pane", "layout", "--pane", &caller.pane_id]),
        DEFAULT_TIMEOUT,
    )?["layout"]
        .clone();
    require(
        layout["zoomed"].as_bool() != Some(true),
        "La pestaña está ampliada. Restablece su distribución antes de configurar paneles.",
    )?;
    let agents = api.call(&argv(&["agent", "list"]), DEFAULT_TIMEOUT)?["agents"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let kinds = agent_kinds()?;
    let live_agents = agents
        .iter()
        .map(|agent| {
            let mut entry = serde_json::Map::new();
            for key in [
                "name",
                "agent_name",
                "agent",
                "agent_status",
                "pane_id",
                "tab_id",
                "terminal_id",
            ] {
                if let Some(value) = agent.get(key) {
                    entry.insert(key.into(), value.clone());
                }
            }
            Value::Object(entry)
        })
        .collect();
    Ok(Context {
        herdr: serde_json::json!({
            "client": status["client"]["version"], "server": server["version"],
            "session": server.get("session"), "protocol": server.get("protocol"),
        }),
        caller,
        layout,
        herdr_kinds: kinds,
        live_agents,
    })
}

/// Tipos de agente que `herdr agent start --kind` anuncia en la versión instalada.
pub fn agent_kinds() -> Result<Vec<String>> {
    let help = invoke(
        "herdr",
        &argv(&["agent", "start", "--help"]),
        None,
        DEFAULT_TIMEOUT,
        &[],
    )?;
    let text = help.stdout;
    let start = text.find("[possible values:");
    match (help.code, start) {
        (0, Some(index)) => {
            let rest = &text[index + "[possible values:".len()..];
            let end = rest.find(']').unwrap_or(rest.len());
            Ok(rest[..end]
                .split(',')
                .map(|item| item.trim().to_owned())
                .filter(|item| !item.is_empty())
                .collect())
        }
        _ => Err(Error::new(
            "Herdr no anuncia los tipos compatibles con el lanzamiento interactivo.",
        )),
    }
}

/// Agente tal como lo informa `agent list` / `agent get`. Campos opcionales: Herdr puede omitirlos.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct LiveAgent {
    #[serde(default)]
    pub agent: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub agent_session: Option<AgentSession>,
    #[serde(default)]
    pub agent_status: Option<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub focused: bool,
    pub pane_id: String,
    #[serde(default)]
    pub tab_id: String,
    #[serde(default)]
    pub workspace_id: String,
    #[serde(default)]
    pub terminal_id: String,
    #[serde(default)]
    pub terminal_title_stripped: Option<String>,
    #[serde(default)]
    pub state_change_seq: Option<u64>,
    #[serde(default)]
    pub completion_seq: Option<u64>,
    #[serde(default)]
    pub screen_detection_skipped: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct AgentSession {
    #[serde(default)]
    pub agent: Option<String>,
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub value: Option<String>,
}

impl LiveAgent {
    /// Nombre visible: nombre de Herdr si existe; si no, el identificador del panel.
    pub fn label(&self) -> String {
        self.name.clone().unwrap_or_else(|| self.pane_id.clone())
    }

    pub fn status(&self) -> &str {
        self.agent_status.as_deref().unwrap_or("unknown")
    }

    pub fn harness(&self) -> &str {
        self.agent.as_deref().unwrap_or("?")
    }
}

pub fn parse_agents(value: &Value) -> Vec<LiveAgent> {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| serde_json::from_value(item.clone()).ok())
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proc::Output;

    #[test]
    fn outside_herdr_stops_before_call() {
        assert_eq!(
            HerdrCli::check_env(Some("0")).unwrap_err().code,
            "outside_herdr"
        );
        assert_eq!(HerdrCli::check_env(None).unwrap_err().code, "outside_herdr");
        assert!(HerdrCli::check_env(Some("1")).is_ok());
    }

    #[test]
    fn host_without_socket_access_is_reported() {
        let denied = Output {
            code: 1,
            stdout: String::new(),
            stderr: "Error: Custom { kind: PermissionDenied }".into(),
        };
        assert_eq!(
            failure(&argv(&["status", "--json"]), &denied).code,
            "herdr_access_denied"
        );
        let blocked = Output {
            code: 1,
            stdout: String::new(),
            stderr: r#"{"error":{"code":"agent_blocked","message":"x"}}"#.into(),
        };
        assert_eq!(
            failure(&argv(&["agent", "prompt"]), &blocked).code,
            "agent_blocked"
        );
        let opaque = Output {
            code: 1,
            stdout: "boom".into(),
            stderr: String::new(),
        };
        assert_eq!(
            failure(&argv(&["pane", "split"]), &opaque).code,
            "herdr_error"
        );
    }

    #[test]
    fn live_agents_parse_tolerates_missing_fields() {
        let agents = parse_agents(&serde_json::json!([
            {"agent": "claude", "pane_id": "w1:p1", "agent_status": "idle", "terminal_id": "t1", "state_change_seq": 4},
            {"pane_id": "w1:p2"},
            {"no_pane": true}
        ]));
        assert_eq!(agents.len(), 2);
        assert_eq!(agents[0].harness(), "claude");
        assert_eq!(agents[1].status(), "unknown");
    }
}
