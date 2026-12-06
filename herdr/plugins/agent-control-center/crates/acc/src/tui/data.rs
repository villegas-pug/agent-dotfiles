//! Recolección de datos para la TUI: agentes vivos, registro, solicitudes, planes y actividad.
//! Corre en un hilo de fondo; la TUI solo recibe instantáneas inmutables.

use hoc::contract::Envelope;
use hoc::herdr::{argv, parse_agents, HerdrApi, LiveAgent, DEFAULT_TIMEOUT};
use hoc::inbox::{self, Request};
use hoc::plans::{self, PlanDoc};
use hoc::registry::{self, AgentView, Counters, OrchestratorChoice};
use hoc::runtime::{self, RunState};
use hoc::transcript::{self, Inferred};
use hoc::{activity, comms};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Live {
    /// Suscripción a eventos de Herdr activa.
    Events,
    /// Sondeo periódico (sin suscripción).
    #[default]
    Polling,
    /// Sin acceso a Herdr.
    Offline,
}

/// Ejecución registrada (nombre del directorio `run-…`).
#[derive(Debug, Clone)]
pub struct RunSummary {
    pub run: String,
}

#[derive(Debug, Clone, Default)]
pub struct Snapshot {
    pub views: Vec<AgentView>,
    pub requests: Vec<Request>,
    pub plans: Vec<PlanDoc>,
    pub activity: Vec<Envelope>,
    pub runs: Vec<RunSummary>,
    pub states: Vec<RunState>,
    pub counters: Counters,
    pub orchestrator: Option<OrchestratorChoice>,
    pub error: Option<String>,
    pub live: Live,
}

/// Cachés entre recolecciones para no releer pantallas ni transcripciones sin cambios.
#[derive(Default)]
pub struct Collector {
    requests: BTreeMap<String, Request>,
    inferred: BTreeMap<String, (Option<u64>, Option<Inferred>)>,
    plan_scans: BTreeMap<String, Option<u64>>,
}

fn session(agent: &LiveAgent) -> Option<&str> {
    agent
        .agent_session
        .as_ref()
        .and_then(|s| s.value.as_deref())
}

impl Collector {
    pub fn collect(&mut self, api: &dyn HerdrApi, root: &Path, own_pane: Option<&str>) -> Snapshot {
        let mut snapshot = Snapshot::default();
        let live = match api.call(&argv(&["agent", "list"]), DEFAULT_TIMEOUT) {
            Ok(value) => parse_agents(&value["agents"]),
            Err(e) => {
                snapshot.error = Some(format!("Herdr: {} ({})", e.message, e.code));
                snapshot.live = Live::Offline;
                Vec::new()
            }
        };
        let runs = runtime::list_runs(root);
        snapshot.runs = runs
            .iter()
            .map(|(dir, _)| RunSummary {
                run: dir
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default(),
            })
            .collect();
        snapshot.states = runs.into_iter().map(|(_, s)| s).collect();
        snapshot.orchestrator = registry::load_orchestrator(root);
        // Ejecuciones de la skill Python (%TEMP%): solo para identificar agentes registrados, nunca para operar.
        let known: Vec<RunState> = snapshot
            .states
            .iter()
            .cloned()
            .chain(runtime::legacy_runs())
            .collect();
        let cache = &mut self.inferred;
        let infer = |agent: &LiveAgent| -> Option<Inferred> {
            // Solo se relee la transcripción cuando el agente completa un turno.
            let key = agent.terminal_id.clone();
            if let Some((seq, value)) = cache.get(&key) {
                if *seq == agent.completion_seq {
                    return value.clone();
                }
            }
            let value = transcript::infer(agent.harness(), session(agent));
            cache.insert(key, (agent.completion_seq, value.clone()));
            value
        };
        let infer_cell = std::cell::RefCell::new(infer);
        snapshot.views = registry::build(
            &live,
            &known,
            snapshot.orchestrator.as_ref(),
            &|a| (infer_cell.borrow_mut())(a),
            own_pane,
        );
        snapshot.counters = registry::counters(&snapshot.views);
        self.collect_requests(api, root, &mut snapshot);
        self.scan_plans(api, root, &snapshot.views);
        snapshot.plans = plans::list(root);
        snapshot.activity = activity::tail(root, 300);
        snapshot
    }

    fn collect_requests(&mut self, api: &dyn HerdrApi, root: &Path, snapshot: &mut Snapshot) {
        let mut current = BTreeSet::new();
        for view in snapshot.views.iter().filter(|v| v.native() == "blocked") {
            let id = format!(
                "{}:{}",
                view.live.terminal_id,
                view.live
                    .state_change_seq
                    .map_or("?".into(), |s| s.to_string())
            );
            current.insert(id.clone());
            if self.requests.contains_key(&id) || inbox::already_answered(root, &id) {
                continue;
            }
            let rule = inbox::matched_rule(api, &view.live.pane_id);
            if let Ok(request) = inbox::inspect(api, &view.live, &view.name, rule) {
                self.requests.insert(id, request);
            }
        }
        self.requests
            .retain(|id, _| current.contains(id) && !inbox::already_answered(root, id));
        snapshot.requests = self.requests.values().cloned().collect();
        snapshot.requests.sort_by_key(|r| r.ts);
    }

    /// Detecta planes nuevos al completarse turnos (no en cada sondeo).
    fn scan_plans(&mut self, api: &dyn HerdrApi, root: &Path, views: &[AgentView]) {
        for view in views {
            let key = view.live.terminal_id.clone();
            if key.is_empty() || self.plan_scans.get(&key) == Some(&view.live.completion_seq) {
                continue;
            }
            if !matches!(view.native(), "idle" | "done") {
                continue;
            }
            self.plan_scans
                .insert(key.clone(), view.live.completion_seq);
            let seed = PlanDoc {
                key: key.clone(),
                agent: view.name.clone(),
                harness: view.harness.clone(),
                model: view.model.value.clone(),
                task: view.task.clone(),
                ..PlanDoc::default()
            };
            if view.harness == "claude" {
                if let Some(session) = session(&view.live) {
                    for content in plans::claude_plans(session) {
                        let _ =
                            plans::ingest(root, seed.clone(), &content, "claude_exit_plan_mode");
                    }
                }
            }
            let plan_mode = view.mode.value.as_deref() == Some("Plan");
            if plan_mode {
                if let Ok(text) = comms::logs(api, &view.live.pane_id, 400) {
                    if let Some(block) = plans::marked_block(&text) {
                        let _ = plans::ingest(root, seed.clone(), &block, "acc_plan_block");
                    }
                }
            }
        }
    }
}

#[cfg(test)]
pub mod fixtures {
    //! Datos de ejemplo para pruebas de renderizado.
    use super::*;
    use hoc::contract::Kind;
    use hoc::registry::{Field, Provenance};
    use serde_json::json;

    fn view(
        name: &str,
        harness: &str,
        model: &str,
        native: &str,
        functional: Option<&str>,
        origin: Provenance,
    ) -> AgentView {
        let field = |v: &str, p| {
            if v.is_empty() {
                Field::unknown()
            } else {
                Field {
                    value: Some(v.into()),
                    provenance: p,
                }
            }
        };
        AgentView {
            live: LiveAgent {
                agent: Some(harness.into()),
                pane_id: format!("wA:{name}"),
                terminal_id: format!("t-{name}"),
                workspace_id: "wA".into(),
                tab_id: "wA:t1".into(),
                agent_status: Some(native.into()),
                cwd: Some("F:\\work\\repo".into()),
                ..LiveAgent::default()
            },
            name: name.into(),
            harness: harness.into(),
            origin,
            model: field(model, origin),
            reasoning: field(
                if origin == Provenance::Registered {
                    "high"
                } else {
                    ""
                },
                origin,
            ),
            mode: field(
                if functional == Some("Planning") {
                    "Plan"
                } else {
                    "Build"
                },
                origin,
            ),
            sandbox: Field::unknown(),
            approval: field("Manual", origin),
            task: functional.map(|_| "Auditar el módulo de pagos".into()),
            functional: functional.map(Into::into),
            note: None,
            membership: None,
            is_orchestrator: name == "orchestrator",
            transcript: None,
        }
    }

    pub fn snapshot() -> Snapshot {
        let views = vec![
            view(
                "orchestrator",
                "claude",
                "claude-opus-5-5",
                "idle",
                None,
                Provenance::Detected,
            ),
            view(
                "backend-dev",
                "codex",
                "gpt-6.1-sol",
                "working",
                Some("Working"),
                Provenance::Registered,
            ),
            view(
                "frontend-audit",
                "opencode",
                "openai/gpt-6.1-sol",
                "idle",
                Some("Planning"),
                Provenance::Registered,
            ),
            view(
                "security-review",
                "claude",
                "",
                "blocked",
                None,
                Provenance::Detected,
            ),
        ];
        let (kind, question, detail, options) = inbox::recognize(
            " Bash command\n   npm audit --json\n Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and don't ask again\n   3. No\n",
        )
        .expect("diálogo reconocido");
        let request = Request {
            id: "t-security-review:7".into(),
            agent: "security-review".into(),
            harness: "claude".into(),
            pane_id: "wA:security-review".into(),
            terminal_id: "t-security-review".into(),
            workspace_id: "wA".into(),
            seq: Some(7),
            fingerprint: "f".into(),
            rule: Some("bash_permission_prompt".into()),
            kind,
            question,
            detail,
            options,
            screen: "Do you want to proceed?".into(),
            ts: 0,
        };
        let plan = PlanDoc {
            key: "t-frontend-audit".into(),
            agent: "frontend-audit".into(),
            harness: "opencode".into(),
            model: Some("openai/gpt-6.1-sol".into()),
            versions: vec![
                plans::Version { n: 1, ts: 1, source: "acc_plan_block".into(), hash: "a".into(), content: "## Fases\n1. Auditar bundle".into() },
                plans::Version { n: 2, ts: 2, source: "acc_plan_block".into(), hash: "b".into(), content: "## Fases\n1. Auditar bundle\n2. Optimizar imágenes\n## Riesgos\n- Regresiones visuales".into() },
            ],
            status: Some(plans::PlanStatus::Pending),
            ..PlanDoc::default()
        };
        let activity = vec![
            Envelope::new(
                Kind::Event,
                "agent_status_changed",
                Some("claude"),
                json!({"status": "blocked"}),
            )
            .with_pane(Some("wA:security-review"), Some("wA")),
            Envelope::new(
                Kind::Plan,
                "plan_detected",
                Some("frontend-audit"),
                json!({"version": 2}),
            ),
        ];
        let counters = registry::counters(&views);
        Snapshot {
            views,
            requests: vec![request],
            plans: vec![plan],
            activity,
            counters,
            live: Live::Events,
            ..Snapshot::default()
        }
    }
}
