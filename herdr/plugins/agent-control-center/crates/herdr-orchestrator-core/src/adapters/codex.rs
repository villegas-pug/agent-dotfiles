//! Codex CLI: catálogo por `codex app-server` (JSON-RPC stdio), sandbox y política de aprobación nativos.

use super::{Adapter, Launch, Model, Report};
use crate::error::{Error, Result};
use crate::proc::{executable, invoke};
use crate::spec::{valid_identifier, AgentSpec};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::time::{Duration, Instant};

pub struct Codex;

const PICKER: &str =
    "Usa /model en el panel de Codex y confirma el modelo y esfuerzo de esta sesión.";

/// Consulta `model/list` sin crear hilos de conversación ni ejecutar inferencia.
fn codex_models(cwd: &Path) -> Result<Vec<Value>> {
    let path = executable("codex").ok_or_else(|| Error::new("Codex no está instalado."))?;
    if path
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("ps1"))
    {
        return Err(Error::new(
            "Codex: el catálogo por stdio requiere el ejecutable nativo.",
        ));
    }
    let mut child = Command::new(&path)
        .args(["app-server", "--listen", "stdio://"])
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| Error::new("No se pudo iniciar codex app-server."))?;
    let mut stdin = child.stdin.take().expect("stdin");
    let stdout = child.stdout.take().expect("stdout");
    let (sender, receiver) = channel::<String>();
    let reader = std::thread::spawn(move || {
        for line in BufReader::new(stdout)
            .lines()
            .map_while(std::result::Result::ok)
        {
            if sender.send(line).is_err() {
                break;
            }
        }
    });
    let deadline = Instant::now() + Duration::from_secs(15);
    let mut send = |method: &str, params: Value, id: Option<u64>| -> Result<Option<Value>> {
        let mut message = json!({"method": method, "params": params});
        if let Some(id) = id {
            message["id"] = json!(id);
        }
        writeln!(stdin, "{message}")
            .and_then(|()| stdin.flush())
            .map_err(|_| Error::new("Codex cerró el canal de catálogo."))?;
        let Some(id) = id else { return Ok(None) };
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            match receiver.recv_timeout(remaining) {
                Ok(line) => {
                    let Ok(reply) = serde_json::from_str::<Value>(&line) else {
                        continue;
                    };
                    if reply["id"] == json!(id) {
                        return reply
                            .get("result")
                            .cloned()
                            .map(Some)
                            .ok_or_else(|| Error::new("El catálogo de Codex no respondió."));
                    }
                }
                Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => {
                    return Err(Error::new("El catálogo de Codex no respondió."))
                }
            }
        }
    };
    let result = (|| {
        send(
            "initialize",
            json!({"clientInfo": {"name": "agent-control-center", "version": env!("CARGO_PKG_VERSION")}}),
            Some(1),
        )?;
        send("initialized", json!({}), None)?;
        let (mut output, mut cursor) = (Vec::new(), Value::Null);
        for id in 2..52 {
            let page = send(
                "model/list",
                json!({"cursor": cursor, "limit": 100, "includeHidden": false}),
                Some(id),
            )?
            .unwrap_or_default();
            output.extend(page["data"].as_array().cloned().unwrap_or_default());
            cursor = page.get("nextCursor").cloned().unwrap_or(Value::Null);
            if cursor.is_null() {
                return Ok(output);
            }
        }
        Err(Error::new(
            "Se excedió el máximo de páginas del catálogo de Codex.",
        ))
    })();
    let _ = child.kill();
    let _ = child.wait();
    let _ = reader.join();
    result
}

impl Adapter for Codex {
    fn kind(&self) -> &str {
        "codex"
    }
    fn native_picker(&self) -> Option<&str> {
        Some(PICKER)
    }

    fn permission_choices(&self, help: &str) -> Vec<String> {
        if !help.contains("--sandbox") || !help.contains("--ask-for-approval") {
            return vec!["Default".into()];
        }
        let mut choices = vec!["Default".into(), "Manual".into(), "Auto".into()];
        if help.contains("--dangerously-bypass-approvals-and-sandbox") {
            choices.push("Bypass".into());
        }
        choices
    }

    fn catalog(&self, report: &mut Report, cwd: &Path) -> Result<()> {
        let status = invoke(
            "codex",
            &["login".into(), "status".into()],
            Some(cwd),
            super::QUERY_TIMEOUT,
            &[],
        )?;
        let text = format!("{}\n{}", status.stdout, status.stderr).to_lowercase();
        if text.contains("not logged in") {
            report.auth = "unauthenticated".into();
        } else if status.ok() && text.contains("logged in") {
            report.auth = "authenticated".into();
        }
        match codex_models(cwd) {
            Ok(items) => {
                for item in items.iter().filter(|i| i["hidden"].as_bool() != Some(true)) {
                    let efforts = item["supportedReasoningEfforts"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|e| e["reasoningEffort"].as_str().map(Into::into))
                        .collect();
                    let id = item["model"].as_str().unwrap_or("");
                    report.models.push(Model::new(
                        id,
                        item["displayName"].as_str().unwrap_or(id),
                        None,
                        efforts,
                        None,
                    ));
                }
            }
            Err(_) => report
                .notes
                .push("model/list no está disponible; usa el selector nativo o el default.".into()),
        }
        Ok(())
    }

    fn configure(
        &self,
        spec: &AgentSpec,
        report: &Report,
        selected: Option<&Model>,
    ) -> Result<Launch> {
        let help = &report.help;
        let mut launch = Launch::default();
        if help.contains("--no-alt-screen") {
            launch.args.push("--no-alt-screen".into());
        }
        if let Some(model) = selected {
            if !help.contains("--model") || !valid_identifier(&model.id, 180) {
                return Err(Error::new(
                    "Codex: no se pudo verificar el argumento del modelo.",
                ));
            }
            launch.args.extend(["--model".into(), model.id.clone()]);
        }
        if !spec.effort.is_empty() {
            launch.args.extend([
                "-c".into(),
                format!("model_reasoning_effort={}", json!(spec.effort)),
            ]);
        }
        if spec.permission == "Bypass" {
            launch
                .args
                .push("--dangerously-bypass-approvals-and-sandbox".into());
        } else if spec.permission != "Default" || spec.mode == "Plan" {
            let sandbox = if spec.mode == "Plan" {
                "read-only"
            } else {
                "workspace-write"
            };
            let approval = if sandbox == "read-only" || spec.permission == "Auto" {
                "never"
            } else {
                "on-request"
            };
            if !help.contains("--sandbox") || !help.contains("--ask-for-approval") {
                return Err(Error::new(
                    "Codex: no se pueden aplicar los permisos solicitados.",
                ));
            }
            if spec.mode == "Plan" && spec.permission == "Manual" {
                return Err(Error::new(
                    "Codex: Plan usa un sandbox read-only sin escaladas; elige Default o Auto.",
                ));
            }
            launch.args.extend([
                "--sandbox".into(),
                sandbox.into(),
                "--ask-for-approval".into(),
                approval.into(),
            ]);
            if approval == "on-request" && help.contains("--config") {
                launch
                    .args
                    .extend(["-c".into(), "approvals_reviewer=\"user\"".into()]);
            }
        }
        if spec.mode == "Plan" {
            launch.checkpoints.push(
                "Activa /plan en el panel y comprueba el sandbox y la política en /status.".into(),
            );
        }
        Ok(launch)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_and_reasoning_must_be_discovered() {
        let report = Report {
            version: Some("1".into()),
            auth: "authenticated".into(),
            models: vec![Model::new(
                "codex-model",
                "Codex",
                None,
                vec!["high".into()],
                None,
            )],
            permissions: vec!["Manual".into()],
            help: "--model --sandbox --ask-for-approval --config".into(),
            ..Report::default()
        };
        let spec = AgentSpec {
            model: "codex-model".into(),
            effort: "high".into(),
            permission: "Manual".into(),
            mode: "Build".into(),
            ..AgentSpec::default()
        };
        let chosen = Codex.launch(&spec, &report).unwrap();
        assert!(chosen.args.contains(&"workspace-write".into()));
        assert!(chosen.args.contains(&"on-request".into()));
        assert!(chosen
            .args
            .contains(&"model_reasoning_effort=\"high\"".into()));
        let medium = AgentSpec {
            effort: "medium".into(),
            ..spec.clone()
        };
        assert!(Codex
            .launch(&medium, &report)
            .unwrap_err()
            .message
            .contains("esfuerzo"));
        let unknown = Report {
            auth: "unknown".into(),
            ..report.clone()
        };
        assert!(Codex
            .launch(&spec, &unknown)
            .unwrap_err()
            .message
            .contains("autenticación"));
    }

    #[test]
    fn plan_is_read_only_without_escalation() {
        let report = Report {
            version: Some("1".into()),
            auth: "authenticated".into(),
            permissions: vec!["Default".into(), "Manual".into(), "Auto".into()],
            help: "--sandbox --ask-for-approval --config".into(),
            ..Report::default()
        };
        let plan = AgentSpec {
            mode: "Plan".into(),
            permission: "Default".into(),
            ..AgentSpec::default()
        };
        let launch = Codex.launch(&plan, &report).unwrap();
        assert!(launch
            .args
            .windows(2)
            .any(|w| w == ["--sandbox", "read-only"]));
        assert!(launch
            .args
            .windows(2)
            .any(|w| w == ["--ask-for-approval", "never"]));
        let manual = AgentSpec {
            permission: "Manual".into(),
            ..plan
        };
        assert!(Codex.launch(&manual, &report).is_err());
    }
}
