//! Vista unificada de agentes: concilia lo que Herdr detecta con lo registrado por plugin/skill y lo inferido.
//! Cada dato lleva su procedencia; lo desconocido se muestra como tal.

use crate::herdr::LiveAgent;
use crate::runtime::{AgentRecord, RunState};
use crate::spec::AgentSpec;
use crate::state::{load_json, save_json};
use crate::transcript::Inferred;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Provenance {
    Registered,
    Detected,
    Inferred,
    Unknown,
}

impl Provenance {
    pub fn short(self) -> &'static str {
        match self {
            Self::Registered => "reg",
            Self::Detected => "det",
            Self::Inferred => "inf",
            Self::Unknown => "?",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Field {
    pub value: Option<String>,
    pub provenance: Provenance,
}

impl Field {
    pub fn unknown() -> Self {
        Self {
            value: None,
            provenance: Provenance::Unknown,
        }
    }
    fn of(value: Option<String>, provenance: Provenance) -> Self {
        match value.filter(|v| !v.is_empty()) {
            Some(v) => Self {
                value: Some(v),
                provenance,
            },
            None => Self::unknown(),
        }
    }
    pub fn text(&self) -> &str {
        self.value.as_deref().unwrap_or("?")
    }
}

/// Registro de la ejecución a la que pertenece un agente.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Membership {
    pub run: String,
    pub spec: AgentSpec,
    pub record: AgentRecord,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AgentView {
    pub live: LiveAgent,
    pub name: String,
    pub harness: String,
    pub origin: Provenance,
    pub model: Field,
    pub reasoning: Field,
    pub mode: Field,
    pub sandbox: Field,
    pub approval: Field,
    pub task: Option<String>,
    /// Estado funcional registrado (Ready, Working, Reviewing, Completed…); `None` si solo hay estado nativo.
    pub functional: Option<String>,
    pub note: Option<String>,
    pub membership: Option<Membership>,
    pub is_orchestrator: bool,
    pub transcript: Option<String>,
}

impl AgentView {
    pub fn native(&self) -> &str {
        self.live.status()
    }

    /// Estado presentado: funcional si existe; si no, el nativo de Herdr.
    pub fn display_state(&self) -> String {
        if let Some(functional) = &self.functional {
            // El estado nativo bloqueado siempre manda: requiere atención.
            if self.native() == "blocked" {
                return "Approval required".into();
            }
            return functional.clone();
        }
        match self.native() {
            "working" => "Working",
            "blocked" => "Approval required",
            "done" => "Done (unseen)",
            "idle" => "Ready",
            _ => "Unknown",
        }
        .into()
    }
}

/// Orquestador principal elegido por el usuario (persistido).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct OrchestratorChoice {
    pub terminal_id: String,
    pub pane_id: String,
    pub name: String,
}

pub fn load_orchestrator(root: &Path) -> Option<OrchestratorChoice> {
    load_json(&root.join("orchestrator.json")).ok()
}

pub fn save_orchestrator(root: &Path, choice: &OrchestratorChoice) -> crate::Result<()> {
    save_json(&root.join("orchestrator.json"), choice)
}

pub fn clear_orchestrator(root: &Path) {
    let _ = std::fs::remove_file(root.join("orchestrator.json"));
}

/// Índice de miembros registrados por `terminal_id` (o por `pane_id` + arnés si aún no hay identidad).
fn memberships(runs: &[RunState]) -> (BTreeMap<String, Membership>, BTreeMap<String, Membership>) {
    let (mut by_terminal, mut by_pane) = (BTreeMap::new(), BTreeMap::new());
    for run in runs {
        for spec in &run.plan.agents {
            let Some(record) = run.agents.get(&spec.name) else {
                continue;
            };
            let member = Membership {
                run: run.run.clone(),
                spec: spec.clone(),
                record: record.clone(),
            };
            match record.identity.as_ref().and_then(|i| i.terminal_id.clone()) {
                Some(terminal) => {
                    by_terminal.entry(terminal).or_insert(member);
                }
                // Sin identidad aún (arranque en curso): se concilia por panel y arnés.
                // Con identidad, el panel no basta: Herdr reutiliza IDs de panel.
                None => {
                    if let Some(pane) = &record.pane_id {
                        by_pane
                            .entry(format!("{pane}|{}", spec.harness))
                            .or_insert(member);
                    }
                }
            }
        }
    }
    (by_terminal, by_pane)
}

fn sandbox_for(spec: &AgentSpec) -> Option<String> {
    match (
        spec.harness.as_str(),
        spec.mode.as_str(),
        spec.permission.as_str(),
    ) {
        (_, _, "Bypass") => Some("none (bypass)".into()),
        ("codex", "Plan", _) => Some("read-only".into()),
        ("codex", _, "Default") => None,
        ("codex", _, _) => Some("workspace-write".into()),
        ("opencode", "Plan", _) if spec.strict_read_only => Some("strict read-only rules".into()),
        _ if spec.mode == "Plan" => Some("plan mode".into()),
        _ => None,
    }
}

/// Construye la vista. `runs` deben venir ordenadas de más reciente a más antigua.
pub fn build(
    live: &[LiveAgent],
    runs: &[RunState],
    orchestrator: Option<&OrchestratorChoice>,
    infer: &dyn Fn(&LiveAgent) -> Option<Inferred>,
    exclude_pane: Option<&str>,
) -> Vec<AgentView> {
    let (by_terminal, by_pane) = memberships(runs);
    live.iter()
        .filter(|agent| Some(agent.pane_id.as_str()) != exclude_pane)
        .map(|agent| {
            let membership = by_terminal
                .get(&agent.terminal_id)
                .or_else(|| by_pane.get(&format!("{}|{}", agent.pane_id, agent.harness())))
                .cloned();
            let is_orchestrator = orchestrator.is_some_and(|o| o.terminal_id == agent.terminal_id);
            match membership {
                Some(m) => {
                    let spec = &m.spec;
                    let reg = |v: &str| Field::of(Some(v.to_owned()), Provenance::Registered);
                    AgentView {
                        name: spec.name.clone(),
                        harness: spec.harness.clone(),
                        origin: Provenance::Registered,
                        model: if spec.model.is_empty() {
                            Field::of(Some("harness default".into()), Provenance::Registered)
                        } else {
                            reg(&spec.model)
                        },
                        reasoning: if spec.effort.is_empty() {
                            Field::unknown()
                        } else {
                            reg(&spec.effort)
                        },
                        mode: reg(&spec.mode),
                        sandbox: Field::of(sandbox_for(spec), Provenance::Registered),
                        approval: reg(&spec.permission),
                        task: Some(spec.task.clone()).filter(|t| !t.is_empty()),
                        functional: Some(m.record.status.clone()),
                        note: m.record.note.clone(),
                        is_orchestrator,
                        transcript: None,
                        live: agent.clone(),
                        membership: Some(m),
                    }
                }
                None => {
                    let inferred = infer(agent);
                    let inf = |v: Option<String>| Field::of(v, Provenance::Inferred);
                    let i = inferred.clone().unwrap_or_default();
                    let mode = match i.permission_mode.as_deref() {
                        Some("plan") => Some("Plan".to_owned()),
                        Some(other) => Some(format!("Build ({other})")),
                        None => None,
                    };
                    AgentView {
                        name: agent.label(),
                        harness: agent.harness().into(),
                        origin: Provenance::Detected,
                        model: inf(i.model),
                        reasoning: inf(i.effort),
                        mode: inf(mode),
                        sandbox: inf(i.sandbox),
                        approval: inf(i.approval.or(i.permission_mode)),
                        task: None,
                        functional: None,
                        note: None,
                        membership: None,
                        is_orchestrator,
                        transcript: i.transcript,
                        live: agent.clone(),
                    }
                }
            }
        })
        .collect()
}

/// Contadores globales: total, activos, pendientes (bloqueados), finalizados (registrados y aceptados).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Counters {
    pub total: usize,
    pub active: usize,
    pub pending: usize,
    pub done: usize,
}

pub fn counters(views: &[AgentView]) -> Counters {
    Counters {
        total: views.len(),
        active: views.iter().filter(|v| v.native() == "working").count(),
        pending: views.iter().filter(|v| v.native() == "blocked").count(),
        done: views
            .iter()
            .filter(|v| v.functional.as_deref() == Some("Completed"))
            .count(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::herdr::Caller;
    use crate::plan::Plan;
    use crate::runtime::{Identity, Owner};
    use serde_json::json;

    fn live(pane: &str, terminal: &str, harness: &str, status: &str) -> LiveAgent {
        LiveAgent {
            agent: Some(harness.into()),
            pane_id: pane.into(),
            terminal_id: terminal.into(),
            agent_status: Some(status.into()),
            ..LiveAgent::default()
        }
    }

    fn run(name: &str, terminal: &str, pane: &str) -> RunState {
        let spec = AgentSpec {
            name: name.into(),
            harness: "codex".into(),
            mode: "Build".into(),
            permission: "Manual".into(),
            model: "gpt-x".into(),
            effort: "high".into(),
            task: "Backend".into(),
            ..AgentSpec::default()
        };
        let record = AgentRecord {
            status: "Working".into(),
            pane_id: Some(pane.into()),
            identity: Some(Identity {
                terminal_id: Some(terminal.into()),
                ..Identity::default()
            }),
            ..AgentRecord::default()
        };
        RunState {
            version: 1,
            run: "run-1".into(),
            socket: None,
            owner: Owner::Plugin,
            plan: Plan {
                agents: vec![spec],
                objective: String::new(),
                strategy: "Parallel".into(),
                allow_compact: false,
                ack_dirty_baseline: false,
                caller: Caller::default(),
                herdr: json!({}),
                geometry: BTreeMap::new(),
                verification: BTreeMap::new(),
                launch: BTreeMap::new(),
                confirmation: String::new(),
            },
            paused: false,
            agents: BTreeMap::from([(name.to_owned(), record)]),
        }
    }

    #[test]
    fn registered_agents_match_by_terminal_even_after_pane_move() {
        let agents = vec![
            live("w1:p9", "term-1", "codex", "working"),
            live("w1:p3", "term-2", "claude", "blocked"),
        ];
        let views = build(
            &agents,
            &[run("backend", "term-1", "w1:p2")],
            None,
            &|_| None,
            None,
        );
        assert_eq!(views[0].name, "backend");
        assert_eq!(views[0].origin, Provenance::Registered);
        assert_eq!(views[0].model.text(), "gpt-x");
        assert_eq!(views[0].sandbox.text(), "workspace-write");
        assert_eq!(views[1].origin, Provenance::Detected);
        assert_eq!(
            views[1].model.provenance,
            Provenance::Unknown,
            "nunca se inventa el modelo"
        );
        assert_eq!(views[1].display_state(), "Approval required");
    }

    #[test]
    fn inferred_values_are_labelled_and_own_pane_is_excluded() {
        let agents = vec![
            live("w1:p1", "t1", "claude", "idle"),
            live("w1:p2", "t2", "claude", "idle"),
        ];
        let infer = |_: &LiveAgent| {
            Some(Inferred {
                model: Some("claude-opus".into()),
                permission_mode: Some("plan".into()),
                ..Inferred::default()
            })
        };
        let views = build(&agents, &[], None, &infer, Some("w1:p2"));
        assert_eq!(views.len(), 1);
        assert_eq!(views[0].model.provenance, Provenance::Inferred);
        assert_eq!(views[0].mode.text(), "Plan");
    }

    #[test]
    fn reused_pane_ids_do_not_inherit_old_runs() {
        // La ejecución antigua tenía terminal "old" en w1:p2; ahora otro codex ocupa w1:p2.
        let agents = vec![live("w1:p2", "new", "codex", "idle")];
        let views = build(
            &agents,
            &[run("backend", "old", "w1:p2")],
            None,
            &|_| None,
            None,
        );
        assert_eq!(views[0].origin, Provenance::Detected);
    }

    #[test]
    fn counters_do_not_treat_idle_as_done() {
        let agents = vec![
            live("p1", "t1", "codex", "idle"),
            live("p2", "t2", "codex", "working"),
            live("p3", "t3", "codex", "blocked"),
        ];
        let c = counters(&build(&agents, &[], None, &|_| None, None));
        assert_eq!(
            c,
            Counters {
                total: 3,
                active: 1,
                pending: 1,
                done: 0
            }
        );
    }
}
