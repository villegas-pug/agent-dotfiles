//! OpenCode: catálogo por `opencode api`, sesión preparada con agente, modelo y reglas verificables.

use super::{result_json, Adapter, Launch, Model, NativeAgent, Report};
use crate::error::{Error, Result};
use crate::git::same_path;
use crate::proc::invoke;
use crate::spec::AgentSpec;
use serde_json::{json, Value};
use std::path::Path;

/// Llamada a la API local de OpenCode (sustituible en pruebas).
pub type OpenApi = Box<dyn Fn(&Path, &str, Option<&Value>, bool) -> Result<Value> + Send + Sync>;

pub struct OpenCode {
    api: OpenApi,
}

impl Default for OpenCode {
    fn default() -> Self {
        Self {
            api: Box::new(open_api),
        }
    }
}

impl OpenCode {
    pub fn with_api(api: OpenApi) -> Self {
        Self { api }
    }
}

const PICKER: &str =
    "Selecciona modelo y variante en el panel de OpenCode sin guardar un cambio global.";

/// Codificación de URL equivalente a `urllib.parse.quote` (conserva `/`).
fn quote(value: &str) -> String {
    let mut out = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.~/".contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn resolved(cwd: &Path) -> String {
    crate::git::resolve(cwd)
        .unwrap_or_else(|| cwd.to_path_buf())
        .display()
        .to_string()
}

/// Llama a la API local de OpenCode. Con `location`, exige que la respuesta corresponda a `cwd`.
pub fn open_api(cwd: &Path, path: &str, body: Option<&Value>, location: bool) -> Result<Value> {
    let mut target = path.to_owned();
    if location {
        target = format!(
            "{target}?{}={}",
            quote("location[directory]"),
            quote(&resolved(cwd))
        );
    }
    let mut args = vec![
        "api".to_owned(),
        if body.is_none() { "get" } else { "post" }.to_owned(),
        target,
    ];
    if let Some(body) = body {
        args.push("--data".into());
        args.push(body.to_string());
    }
    let reply = result_json("opencode", &args, cwd)?;
    if location
        && !same_path(
            reply["location"]["directory"].as_str().unwrap_or(""),
            &resolved(cwd),
        )
    {
        return Err(Error::new(
            "OpenCode respondió con un catálogo de otra ubicación.",
        ));
    }
    Ok(reply["data"].clone())
}

fn fnmatch(pattern: &str, text: &str) -> bool {
    // Comodines `*` y `?` (suficiente para nombres de acción de OpenCode).
    let (p, t): (Vec<char>, Vec<char>) = (pattern.chars().collect(), text.chars().collect());
    let (mut pi, mut ti, mut star, mut mark) = (0, 0, None, 0);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = Some(pi);
            mark = ti;
            pi += 1;
        } else if let Some(s) = star {
            pi = s + 1;
            mark += 1;
            ti = mark;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

/// Reglas de solo lectura: niega todo y conserva las restricciones de las acciones de lectura.
pub fn strict_rules(agent_rules: &[Value]) -> Vec<Value> {
    let mut rules = vec![json!({"action": "*", "resource": "*", "effect": "deny"})];
    for action in ["read", "glob", "grep", "question"] {
        rules.push(json!({"action": action, "resource": "*", "effect": "ask"}));
        for rule in agent_rules {
            if fnmatch(rule["action"].as_str().unwrap_or(""), action) {
                let mut copy = rule.clone();
                copy["action"] = json!(action);
                rules.push(copy);
            }
        }
    }
    rules
}

/// Modelos de consola de OpenCode con todos los importes en cero.
pub fn console_access(item: &Value) -> Option<&'static str> {
    if item["providerID"] != "opencode" {
        return None;
    }
    let prices = item["cost"].as_array().filter(|p| !p.is_empty())?;
    for price in prices {
        let cache = &price["cache"];
        let zero = json!(0);
        let amounts = [
            &price["input"],
            &price["output"],
            cache.get("read").unwrap_or(&zero),
            cache.get("write").unwrap_or(&zero),
        ];
        if amounts.iter().any(|a| a.as_f64() != Some(0.0)) {
            return None;
        }
    }
    Some("free")
}

/// Respuesta del asistente posterior al mensaje de usuario que contiene `marker` (mensajes en orden desc).
pub fn open_code_response(messages: &[Value], marker: &str) -> Option<String> {
    let mut matched = false;
    let mut answers: Vec<String> = Vec::new();
    for message in messages.iter().rev() {
        match message["type"].as_str() {
            Some("user") => {
                if matched {
                    break;
                }
                matched = message["text"].as_str().unwrap_or("").contains(marker);
            }
            Some("assistant") if matched => {
                for part in message["content"].as_array().into_iter().flatten() {
                    if part["type"] == "text" {
                        if let Some(text) = part["text"].as_str().filter(|t| !t.is_empty()) {
                            answers.push(text.to_owned());
                        }
                    }
                }
            }
            _ => {}
        }
    }
    (!answers.is_empty()).then(|| answers.join("\n\n"))
}

fn valid_session(id: Option<&str>) -> Option<&str> {
    id.filter(|v| {
        v.starts_with("ses")
            && v.len() > 3
            && v.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    })
}

impl Adapter for OpenCode {
    fn kind(&self) -> &str {
        "opencode"
    }
    fn strict_read_only(&self) -> bool {
        true
    }
    fn native_picker(&self) -> Option<&str> {
        Some(PICKER)
    }

    fn catalog(&self, report: &mut Report, cwd: &Path) -> Result<()> {
        let service = invoke(
            "opencode",
            &["service".into(), "status".into()],
            Some(cwd),
            super::QUERY_TIMEOUT,
            &[],
        )?;
        let url = service.stdout.trim();
        if !service.ok() || !(url.starts_with("http://") || url.starts_with("https://")) {
            return Err(Error::new(
                "OpenCode no tiene un servicio activo verificable para consultar.",
            ));
        }
        let auth = result_json(
            "opencode",
            &[
                "auth".into(),
                "list".into(),
                "--format".into(),
                "json".into(),
            ],
            cwd,
        )?;
        report.connected = auth
            .as_array()
            .into_iter()
            .flatten()
            .filter(|item| {
                item["connections"]
                    .as_array()
                    .is_some_and(|c| !c.is_empty())
                    || item["connections"].as_bool() == Some(true)
            })
            .filter_map(|item| item["id"].as_str().map(Into::into))
            .collect();
        let providers = (self.api)(cwd, "/api/provider", None, true)?;
        report.providers = providers
            .as_array()
            .into_iter()
            .flatten()
            .filter(|item| item["activation"] != "disabled")
            .map(|item| {
                let id = item["id"].as_str().unwrap_or("");
                json!({"id": id, "label": item["name"], "auth": if report.connected.contains(id) { "authenticated" } else { "unknown" }})
            })
            .collect();
        report.auth = if report.connected.is_empty() {
            "unknown"
        } else {
            "authenticated"
        }
        .into();
        for item in (self.api)(cwd, "/api/model", None, true)?
            .as_array()
            .into_iter()
            .flatten()
        {
            if item["enabled"].as_bool() != Some(true) || item["status"] == "deprecated" {
                continue;
            }
            let provider = item["providerID"].as_str().unwrap_or("");
            let key = format!("{provider}/{}", item["id"].as_str().unwrap_or(""));
            let access = console_access(item);
            let efforts = item["variants"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| v["id"].as_str().map(Into::into))
                .collect();
            report.models.push(Model::new(
                &key,
                item["name"].as_str().unwrap_or(&key),
                Some(provider),
                efforts,
                access,
            ));
            if access == Some("free") {
                report.free_models.insert(key);
            }
        }
        let default = (self.api)(cwd, "/api/model/default", None, true)?;
        report.default_model = default["providerID"]
            .as_str()
            .map(|p| format!("{p}/{}", default["id"].as_str().unwrap_or("")));
        let agents = (self.api)(cwd, "/api/agent", None, true)?;
        for item in agents.as_array().into_iter().flatten() {
            let id = item["id"].as_str().unwrap_or("").to_owned();
            report.rules.insert(
                id.clone(),
                item["permissions"].as_array().cloned().unwrap_or_default(),
            );
            if item["hidden"].as_bool() != Some(true)
                && matches!(item["mode"].as_str(), Some("primary" | "all"))
            {
                report.agents.push(NativeAgent {
                    id,
                    label: item["name"].as_str().unwrap_or("").into(),
                });
            }
        }
        if report.auth == "unknown" && !report.free_models.is_empty() {
            report
                .notes
                .push("El catálogo gratuito puede funcionar sin una conexión registrada.".into());
        }
        report.notes.push("Los importes del catálogo no prueban cobertura del plan; el acceso facturable no se clasifica.".into());
        Ok(())
    }

    fn authentication(
        &self,
        spec: &AgentSpec,
        report: &Report,
        selected: Option<&Model>,
    ) -> String {
        let default = report
            .models
            .iter()
            .find(|m| Some(&m.id) == report.default_model.as_ref());
        let selected = if spec.model.is_empty() {
            default
        } else {
            selected
        };
        match selected {
            Some(m)
                if m.provider
                    .as_ref()
                    .is_some_and(|p| report.connected.contains(p)) =>
            {
                "authenticated".into()
            }
            Some(m) if report.free_models.contains(&m.id) => "not_required".into(),
            _ => "unknown".into(),
        }
    }

    fn configure(
        &self,
        spec: &AgentSpec,
        report: &Report,
        selected: Option<&Model>,
    ) -> Result<Launch> {
        let agent = if spec.native_agent.is_empty() {
            if spec.mode == "Plan" { "plan" } else { "build" }.to_owned()
        } else {
            spec.native_agent.clone()
        };
        if !report.help.contains("--session") || !report.agents.iter().any(|a| a.id == agent) {
            return Err(Error::new("OpenCode: no se pudo verificar el arranque de una sesión identificable con ese agente."));
        }
        if spec.mode == "Plan" && agent != "plan" && !spec.strict_read_only {
            return Err(Error::new(
                "OpenCode: el agente personalizado en Plan requiere solo lectura estricta.",
            ));
        }
        if spec.strict_read_only && spec.model == "native" {
            return Err(Error::new(
                "OpenCode: para solo lectura elige un modelo verificable o el default.",
            ));
        }
        let default;
        let selected = if spec.model.is_empty() {
            default = report
                .models
                .iter()
                .find(|m| Some(&m.id) == report.default_model.as_ref())
                .cloned();
            if default.is_none() {
                return Err(Error::new(
                    "OpenCode: no se pudo verificar el modelo predeterminado de la ubicación.",
                ));
            }
            default.as_ref()
        } else {
            selected
        };
        let model = selected.map(|m| {
            let provider = m.provider.clone().unwrap_or_default();
            let id =
                m.id.strip_prefix(&format!("{provider}/"))
                    .unwrap_or(&m.id)
                    .to_owned();
            let mut value = json!({"id": id, "providerID": provider});
            if !spec.effort.is_empty() {
                value["variant"] = json!(spec.effort);
            }
            value
        });
        let rules = spec
            .strict_read_only
            .then(|| strict_rules(report.rules.get(&agent).map(Vec::as_slice).unwrap_or(&[])));
        Ok(Launch {
            model,
            agent: Some(agent),
            rules,
            ..Launch::default()
        })
    }

    fn prepare(&self, spec: &AgentSpec, launch: &mut Launch, cwd: &Path) -> Result<Option<String>> {
        let mut body = json!({"title": format!("Herdr / {}", spec.name), "location": {"directory": resolved(cwd)}, "agent": launch.agent});
        if let Some(model) = &launch.model {
            body["model"] = model.clone();
        }
        if let Some(rules) = &launch.rules {
            body["permissions"] = json!(rules);
        }
        let session = (self.api)(cwd, "/api/session", Some(&body), false)?;
        let native_id = session["id"].as_str().unwrap_or("").to_owned();
        self.verify(spec, launch, cwd, Some(&native_id))?;
        launch
            .args
            .extend(["--session".to_owned(), native_id.clone()]);
        Ok(Some(native_id))
    }

    fn verify(
        &self,
        _spec: &AgentSpec,
        launch: &Launch,
        cwd: &Path,
        native_id: Option<&str>,
    ) -> Result<()> {
        let id = valid_session(native_id)
            .ok_or_else(|| Error::new("OpenCode: no hay un ID de sesión válido."))?;
        let session = (self.api)(cwd, &format!("/api/session/{id}"), None, false)?;
        let rules_ok = launch
            .rules
            .as_ref()
            .is_none_or(|rules| session["permissions"] == json!(rules));
        if session["id"] != id
            || session["agent"].as_str() != launch.agent.as_deref()
            || !same_path(
                session["location"]["directory"].as_str().unwrap_or(""),
                &resolved(cwd),
            )
            || !rules_ok
        {
            return Err(Error::new(
                "OpenCode: la sesión no conserva el agente, la ubicación o las reglas acordadas.",
            ));
        }
        if let Some(model) = launch.model.as_ref().and_then(Value::as_object) {
            if model
                .iter()
                .any(|(key, value)| &session["model"][key] != value)
            {
                return Err(Error::new(
                    "OpenCode: el modelo o variante efectivos no coinciden.",
                ));
            }
        }
        Ok(())
    }

    fn response(
        &self,
        cwd: &Path,
        native_id: Option<&str>,
        marker: &str,
    ) -> Result<Option<String>> {
        let Some(id) = valid_session(native_id) else {
            return Ok(None);
        };
        let messages = (self.api)(
            cwd,
            &format!("/api/session/{id}/message?limit=50&order=desc"),
            None,
            false,
        )?;
        Ok(open_code_response(
            messages.as_array().map(Vec::as_slice).unwrap_or(&[]),
            marker,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strict_projects_narrow_rules() {
        let result = strict_rules(&[
            json!({"action": "*", "resource": "*", "effect": "allow"}),
            json!({"action": "read", "resource": "private/*", "effect": "deny"}),
            json!({"action": "edit", "resource": "*", "effect": "allow"}),
        ]);
        assert_eq!(
            result[0],
            json!({"action": "*", "resource": "*", "effect": "deny"})
        );
        assert!(!result
            .iter()
            .any(|r| r["action"] == "edit" || r["action"] == "shell"));
        assert!(
            result.contains(&json!({"action": "read", "resource": "private/*", "effect": "deny"}))
        );
    }

    #[test]
    fn result_excludes_other_turns_and_echo() {
        let marker = "HERDR-RESULT-1";
        let user = json!({"type": "user", "text": format!("Escribe un informe. {marker}")});
        let answer = json!({"type": "assistant", "content": [{"type": "text", "text": "Informe verificado."}]});
        let other =
            json!({"type": "assistant", "content": [{"type": "text", "text": "Otro turno."}]});
        let next = json!({"type": "user", "text": "Siguiente."});
        assert_eq!(
            open_code_response(&[other.clone(), next, answer, user.clone()], marker).as_deref(),
            Some("Informe verificado.")
        );
        assert_eq!(open_code_response(&[user, other], marker), None);
    }

    #[test]
    fn free_console_model_does_not_require_connection() {
        let free = json!({"providerID": "opencode", "cost": [{"input": 0, "output": 0}]});
        assert_eq!(console_access(&free), Some("free"));
        assert_eq!(
            console_access(
                &json!({"providerID": "opencode-go", "cost": [{"input": 0, "output": 0}]})
            ),
            None
        );
        assert_eq!(
            console_access(
                &json!({"providerID": "opencode", "cost": [{"input": 0, "output": 0.05}]})
            ),
            None
        );
        let candidate = Model::new(
            "opencode/test-free",
            "Modelo gratuito",
            Some("opencode"),
            vec![],
            Some("free"),
        );
        let mut report = Report {
            models: vec![candidate.clone()],
            default_model: Some(candidate.id.clone()),
            ..Report::default()
        };
        report.free_models.insert(candidate.id);
        let spec = AgentSpec::default();
        assert_eq!(
            OpenCode::default().authentication(&spec, &report, None),
            "not_required"
        );
        let native = AgentSpec {
            model: "native".into(),
            ..AgentSpec::default()
        };
        assert_eq!(
            OpenCode::default().authentication(&native, &report, None),
            "unknown"
        );
    }

    #[test]
    fn checks_api_location_and_session_rules() {
        use std::sync::{Arc, Mutex};
        let cwd = std::env::temp_dir();
        let dir = resolved(&cwd);
        let reference = json!({"id": "example", "providerID": "provider", "variant": "medium"});
        let rules = strict_rules(&[]);
        let session = json!({"id": "ses_123", "location": {"directory": dir}, "agent": "plan", "model": reference, "permissions": rules});
        let posted: Arc<Mutex<Vec<Value>>> = Arc::default();
        let log = posted.clone();
        let reply = session.clone();
        let adapter = OpenCode::with_api(Box::new(move |_, _, body, _| {
            if let Some(body) = body {
                log.lock().unwrap().push(body.clone());
            }
            Ok(reply.clone())
        }));
        let mut launch = Launch {
            model: Some(reference.clone()),
            agent: Some("plan".into()),
            rules: Some(rules.clone()),
            ..Launch::default()
        };
        let spec = AgentSpec {
            name: "first".into(),
            ..AgentSpec::default()
        };
        assert_eq!(
            adapter
                .prepare(&spec, &mut launch, &cwd)
                .unwrap()
                .as_deref(),
            Some("ses_123")
        );
        assert_eq!(launch.args, ["--session", "ses_123"]);
        assert_eq!(posted.lock().unwrap()[0]["permissions"], json!(rules));
        let mut tampered = session;
        tampered["permissions"] = json!([]);
        let strict = OpenCode::with_api(Box::new(move |_, _, _, _| Ok(tampered.clone())));
        assert!(strict
            .verify(&spec, &launch, &cwd, Some("ses_123"))
            .unwrap_err()
            .message
            .contains("reglas"));
        assert!(strict.verify(&spec, &launch, &cwd, Some("bad id")).is_err());
    }

    #[test]
    fn url_quote_matches_python() {
        assert_eq!(quote("location[directory]"), "location%5Bdirectory%5D");
        assert_eq!(quote(r"C:\a b/c"), "C%3A%5Ca%20b/c");
    }
}
