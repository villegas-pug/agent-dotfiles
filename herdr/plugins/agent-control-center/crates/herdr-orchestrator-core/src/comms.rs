//! Comunicación con paneles: mensajes verificados, consulta al orquestador, interrupción y lectura de logs.

use crate::activity;
use crate::contract::{orchestrator_message, Envelope, Kind};
use crate::error::{Error, Result};
use crate::herdr::{argv, HerdrApi, DEFAULT_TIMEOUT};
use crate::registry::OrchestratorChoice;
use crate::runtime::strip_terminal;
use serde_json::{json, Value};
use std::path::Path;
use std::time::Duration;

/// Plazo de verificación de entrega: Herdr confirma que el agente pasó a `working`/`blocked`.
const DELIVERY_MS: u64 = 15_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Delivery {
    pub received: bool,
    pub detail: String,
}

/// Envía texto a un agente y verifica la entrega con `agent prompt --wait`.
pub fn message(
    api: &dyn HerdrApi,
    root: &Path,
    target_pane: &str,
    agent: &str,
    text: &str,
    purpose: &str,
) -> Result<Delivery> {
    let text = crate::spec::clean_text(text, "message", true)?;
    let args = argv(&[
        "agent",
        "prompt",
        target_pane,
        &text,
        "--wait",
        "--until",
        "working",
        "--until",
        "blocked",
        "--timeout",
        &DELIVERY_MS.to_string(),
    ]);
    let result = api.call(&args, Duration::from_millis(DELIVERY_MS + 8000));
    let delivery = match &result {
        Ok(value) => Delivery {
            received: true,
            detail: value["agent"]["agent_status"]
                .as_str()
                .unwrap_or("working")
                .into(),
        },
        Err(e) if e.code == "agent_blocked" => {
            return Err(Error::coded(
                "agent_blocked",
                "El agente espera una respuesta: resuélvela en Inbox o en su panel.",
            ))
        }
        Err(e) if e.code == "timeout" || e.code == "agent_prompt_stalled" => Delivery {
            received: false,
            detail: e.code.clone(),
        },
        Err(e) => return Err(e.clone()),
    };
    let entry = Envelope::new(Kind::Message, purpose, Some(agent), json!({"chars": text.chars().count(), "received": delivery.received, "detail": delivery.detail}))
        .with_pane(Some(target_pane), None);
    let _ = activity::record(root, &entry);
    Ok(delivery)
}

/// Consulta para el orquestador: asunto, agente al que se refiere, contexto (datos) y pregunta.
pub struct Consultation<'a> {
    pub subject: &'a str,
    pub about: &'a str,
    pub context: Value,
    pub ask: &'a str,
}

/// Pide al orquestador un análisis. El contexto viaja como datos no confiables y la decisión sigue siendo del usuario.
pub fn ask_orchestrator(
    api: &dyn HerdrApi,
    root: &Path,
    orchestrator: &OrchestratorChoice,
    consultation: Consultation,
) -> Result<Delivery> {
    let text = orchestrator_message(
        consultation.subject,
        consultation.about,
        consultation.context,
        consultation.ask,
    );
    message(
        api,
        root,
        &orchestrator.pane_id,
        &orchestrator.name,
        &text,
        "orchestrator_consulted",
    )
}

/// Interrumpe el turno en curso con Esc (requiere confirmación previa en la UI).
pub fn interrupt(api: &dyn HerdrApi, root: &Path, pane: &str, agent: &str) -> Result<()> {
    api.call(&argv(&["agent", "send-keys", pane, "esc"]), DEFAULT_TIMEOUT)?;
    let _ = activity::record(
        root,
        &Envelope::new(
            Kind::Decision,
            "agent_interrupted",
            Some(agent),
            json!({"key": "esc", "decided_by": "user"}),
        )
        .with_pane(Some(pane), None),
    );
    Ok(())
}

/// Salida reciente del panel. Con el agente activo, Herdr solo permite la vista visible.
pub fn logs(api: &dyn HerdrApi, pane: &str, lines: u32) -> Result<String> {
    match api.read(pane, "recent-unwrapped", lines) {
        Ok(text) => Ok(strip_terminal(&text)),
        Err(e) if e.code == "agent_not_idle" => {
            Ok(strip_terminal(&api.read(pane, "visible", lines)?))
        }
        Err(e) => Err(e),
    }
}

/// Enfoca el panel del agente en Herdr.
pub fn focus(api: &dyn HerdrApi, pane: &str) -> Result<()> {
    api.call(&argv(&["agent", "focus", pane]), DEFAULT_TIMEOUT)
        .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    struct Fake {
        reply: Mutex<Option<Error>>,
        calls: Mutex<Vec<Vec<String>>>,
    }

    impl HerdrApi for Fake {
        fn call(&self, args: &[String], _: Duration) -> Result<Value> {
            self.calls.lock().unwrap().push(args.to_vec());
            match self.reply.lock().unwrap().clone() {
                Some(e) => Err(e),
                None => Ok(json!({"agent": {"agent_status": "working"}})),
            }
        }
        fn read(&self, _: &str, source: &str, _: u32) -> Result<String> {
            if source == "recent-unwrapped" {
                Err(Error::coded("agent_not_idle", "x"))
            } else {
                Ok("\u{1b}[1mvisible\u{1b}[0m".into())
            }
        }
    }

    #[test]
    fn message_is_verified_and_blocked_agents_are_redirected() {
        let root = std::env::temp_dir().join(format!("acc-comms-{}", crate::state::unique_id(8)));
        std::fs::create_dir_all(&root).unwrap();
        let api = Fake {
            reply: Mutex::new(None),
            calls: Mutex::default(),
        };
        assert!(
            message(&api, &root, "w1:p2", "qa", "Revisa el test", "message")
                .unwrap()
                .received
        );
        assert!(api.calls.lock().unwrap()[0].contains(&"--wait".to_owned()));
        *api.reply.lock().unwrap() = Some(Error::coded("agent_blocked", "b"));
        assert_eq!(
            message(&api, &root, "w1:p2", "qa", "x", "message")
                .unwrap_err()
                .code,
            "agent_blocked"
        );
        *api.reply.lock().unwrap() = Some(Error::coded("agent_prompt_stalled", "s"));
        assert!(
            !message(&api, &root, "w1:p2", "qa", "x", "message")
                .unwrap()
                .received
        );
        assert!(message(&api, &root, "w1:p2", "qa", "  ", "message").is_err());
        assert_eq!(logs(&api, "w1:p2", 50).unwrap(), "visible");
        let _ = std::fs::remove_dir_all(root);
    }
}
