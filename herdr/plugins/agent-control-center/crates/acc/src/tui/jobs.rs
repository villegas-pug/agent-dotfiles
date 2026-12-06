//! Efectos secundarios solicitados por la TUI. Se ejecutan en hilos de fondo y devuelven un `Msg`.

use super::delegate::{summarize, Review};
use hoc::adapters::{registry, Registry, Report};
use hoc::error::{require, Error, Result};
use hoc::herdr::pipe::Pipe;
use hoc::herdr::{context, HerdrApi};
use hoc::inbox::{self, Request};
use hoc::plans::{self, PlanStatus};
use hoc::registry::{clear_orchestrator, save_orchestrator, OrchestratorChoice};
use hoc::runtime::{self, Owner, StartOptions};
use hoc::state::{run_dir, Lock, PLUGIN_ID};
use hoc::{comms, discovery, git};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq)]
pub enum Job {
    Focus(String),
    Message {
        pane: String,
        agent: String,
        text: String,
    },
    Interrupt {
        pane: String,
        agent: String,
    },
    Logs {
        pane: String,
        title: String,
    },
    Answer {
        request: Box<Request>,
        index: u8,
    },
    AskOrchestrator {
        subject: String,
        about: String,
        context: Value,
        ask: String,
    },
    PlanReview {
        key: String,
        status: PlanStatus,
        comment: Option<String>,
    },
    PlanExport(String),
    SetOrchestrator(OrchestratorChoice),
    ClearOrchestrator,
    Advance(String),
    ReadOutput {
        run: String,
        agent: String,
    },
    Accept {
        run: String,
        agent: String,
        evidence: String,
    },
    Discover(bool),
    Validate(Value),
    Deploy {
        config: Value,
        token: String,
    },
    OpenEntry(&'static str),
}

/// Resultado de un trabajo.
#[derive(Debug, Clone)]
pub enum Outcome {
    Toast(String),
    Text { title: String, body: String },
    Reports(BTreeMap<String, Report>),
    Review(Review),
}

pub struct Env<'a> {
    pub api: &'a dyn HerdrApi,
    pub root: &'a Path,
    pub caller: Option<&'a str>,
}

fn fresh(adapters: &Registry) -> impl Fn(&str, &Path) -> Report + Sync + '_ {
    move |kind: &str, cwd: &Path| {
        adapters
            .get(kind)
            .map(|a| a.discover(cwd))
            .unwrap_or_else(|| Report::empty(kind))
    }
}

/// Opera una ejecución creada por el plugin con su bloqueo y validación de contexto.
fn with_run<T>(
    env: &Env,
    run: &str,
    operate: impl FnOnce(&PathBuf, &mut runtime::RunState) -> Result<T>,
) -> Result<T> {
    let dir = run_dir(env.root, run)?;
    let _guard = Lock::acquire(&dir.join("operation.lock"))?;
    let mut state = runtime::load(&dir)?;
    require(
        state.owner == Owner::Plugin,
        "Esta ejecución pertenece a la skill: opérala desde su panel de origen.",
    )?;
    runtime::check_context(env.api, &state)?;
    let output = operate(&dir, &mut state)?;
    runtime::save(&dir, &state)?;
    Ok(output)
}

fn adapter_for(
    state: &runtime::RunState,
    agent: &str,
) -> Result<std::sync::Arc<dyn hoc::adapters::Adapter>> {
    let harness = state
        .plan
        .agents
        .iter()
        .find(|a| a.name == agent)
        .map(|a| a.harness.clone());
    let harness = harness.ok_or_else(|| Error::new("El agente no pertenece a esta ejecución."))?;
    registry()
        .get(&harness)
        .cloned()
        .ok_or_else(|| Error::new("Arnés no disponible."))
}

pub fn execute(job: Job, env: &Env) -> Result<Outcome> {
    let toast = |s: &str| Ok(Outcome::Toast(s.to_owned()));
    match job {
        Job::Focus(pane) => comms::focus(env.api, &pane).and_then(|_| toast("Panel enfocado.")),
        Job::Message { pane, agent, text } => {
            let d = comms::message(env.api, env.root, &pane, &agent, &text, "message")?;
            toast(if d.received {
                "Mensaje entregado y recibido."
            } else {
                "Mensaje enviado; recepción no confirmada todavía."
            })
        }
        Job::Interrupt { pane, agent } => comms::interrupt(env.api, env.root, &pane, &agent)
            .and_then(|_| toast("Interrupción enviada (Esc).")),
        Job::Logs { pane, title } => Ok(Outcome::Text {
            title,
            body: comms::logs(env.api, &pane, 300)?,
        }),
        Job::Answer { request, index } => {
            let outcome = inbox::answer(env.api, env.root, &request, index)?;
            Ok(Outcome::Toast(if outcome.received {
                format!(
                    "Respuesta {} recibida (estado: {}).",
                    outcome.key, outcome.status_after
                )
            } else {
                format!(
                    "Respuesta {} enviada; el agente sigue {}. Revisa su panel.",
                    outcome.key, outcome.status_after
                )
            }))
        }
        Job::AskOrchestrator {
            subject,
            about,
            context,
            ask,
        } => {
            let choice = hoc::registry::load_orchestrator(env.root).ok_or_else(|| {
                Error::coded("no_orchestrator", "Elige primero un orquestador en Agents.")
            })?;
            let consultation = comms::Consultation {
                subject: &subject,
                about: &about,
                context,
                ask: &ask,
            };
            let d = comms::ask_orchestrator(env.api, env.root, &choice, consultation)?;
            toast(if d.received {
                "Consulta entregada al orquestador."
            } else {
                "Consulta enviada; recepción no confirmada."
            })
        }
        Job::PlanReview {
            key,
            status,
            comment,
        } => {
            plans::review(env.root, &key, status, comment.as_deref())?;
            toast(&format!(
                "Plan marcado como {} (sin cambiar permisos del agente).",
                status.label()
            ))
        }
        Job::PlanExport(key) => {
            let doc = plans::load(env.root, &key).ok_or_else(|| Error::new("Plan inexistente."))?;
            toast(&format!(
                "Exportado a {}",
                plans::export(env.root, &doc)?.display()
            ))
        }
        Job::SetOrchestrator(choice) => {
            save_orchestrator(env.root, &choice)?;
            toast(&format!("{} es ahora el orquestador.", choice.name))
        }
        Job::ClearOrchestrator => {
            clear_orchestrator(env.root);
            toast("Orquestador desasignado.")
        }
        Job::Advance(run) => {
            let adapters = registry();
            let state = with_run(env, &run, |dir, state| {
                runtime::advance(dir, state, env.api, &adapters, 20_000)
            })?;
            let summary: Vec<String> = state["agents"]
                .as_object()
                .into_iter()
                .flatten()
                .map(|(name, r)| format!("{name}: {}", r["status"].as_str().unwrap_or("?")))
                .collect();
            toast(&format!("Avance: {}", summary.join(" · ")))
        }
        Job::ReadOutput { run, agent } => {
            let dir = run_dir(env.root, &run)?;
            let mut state = runtime::load(&dir)?;
            let adapter = adapter_for(&state, &agent)?;
            let output = runtime::agent_action(
                "read",
                env.api,
                &mut state,
                &agent,
                false,
                &Value::Null,
                adapter.as_ref(),
            )?;
            let body = output["native_response"]
                .as_str()
                .or_else(|| output["text"].as_str())
                .unwrap_or_default()
                .to_owned();
            Ok(Outcome::Text {
                title: format!("{agent} · respuesta"),
                body,
            })
        }
        Job::Accept {
            run,
            agent,
            evidence,
        } => {
            let data = json!({"evidence": evidence, "summary": evidence});
            with_run(env, &run, |_, state| {
                let adapter = adapter_for(state, &agent)?;
                runtime::agent_action(
                    "accept",
                    env.api,
                    state,
                    &agent,
                    false,
                    &data,
                    adapter.as_ref(),
                )
            })?;
            toast(&format!("Resultado de {agent} aceptado."))
        }
        Job::Discover(force) => {
            let cwd = context(env.api, env.caller)
                .map(|c| c.caller.cwd)
                .unwrap_or_else(|_| ".".into());
            Ok(Outcome::Reports(discovery::discover_all_cached(
                &registry(),
                env.root,
                Path::new(&cwd),
                force,
            )))
        }
        Job::Validate(config) => {
            let caller = env.caller.ok_or_else(|| {
                Error::coded(
                    "no_caller",
                    "No hay panel de origen: abre el plugin desde un panel de Herdr.",
                )
            })?;
            let adapters = registry();
            let discover = fresh(&adapters);
            let git_probe = |cwd: &str| git::git_info(cwd);
            let plan = hoc::plan::plan(
                &config,
                &context(env.api, Some(caller))?,
                &adapters,
                &discover,
                &git_probe,
            )?;
            let value = serde_json::to_value(&plan)?;
            Ok(Outcome::Review(Review {
                summary: summarize(&value),
                confirmation: plan.confirmation.clone(),
                config,
            }))
        }
        Job::Deploy { config, token } => {
            let caller = env
                .caller
                .ok_or_else(|| Error::coded("no_caller", "No hay panel de origen."))?;
            let adapters = registry();
            let discover = fresh(&adapters);
            let git_probe = |cwd: &str| git::git_info(cwd);
            let options = StartOptions {
                owner: Owner::Plugin,
                caller_pane: Some(caller),
            };
            let (state, dir) = runtime::start(
                env.api, &adapters, &discover, &git_probe, env.root, &config, &token, options,
            )?;
            let failed = state["agents"]
                .as_object()
                .into_iter()
                .flatten()
                .filter(|(_, r)| r["status"] == "Failed")
                .count();
            let run = dir
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            toast(&format!(
                "Ejecución {run} desplegada ({failed} con fallo). Usa Advance cuando estén Ready."
            ))
        }
        Job::OpenEntry(placement) => {
            let pipe = Pipe::from_env()
                .ok_or_else(|| Error::coded("socket_unavailable", "Sin socket de Herdr."))?;
            let env = env
                .caller
                .map_or_else(|| json!({}), |caller| json!({"ACC_CALLER": caller}));
            pipe.request("plugin.pane.open", json!({"plugin_id": PLUGIN_ID, "entrypoint": "main", "placement": placement, "focus": true, "env": env}))?;
            toast(&format!("Abierto en {placement}."))
        }
    }
}
