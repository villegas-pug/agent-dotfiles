//! Modelo del formulario Delegate. Las opciones salen del descubrimiento real de cada arnés;
//! lo que no se puede consultar se muestra como "native default".

use super::hit::Field;
use hoc::adapters::{ModelInput, Report};
use hoc::spec::{MODES, PERMISSIONS, STRATEGIES};
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub const NATIVE_DEFAULT: &str = "native default";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentDraft {
    pub name: String,
    pub harness: String,
    pub model: String,
    pub effort: String,
    pub mode: String,
    /// Solo en Plan: `strict` (solo lectura efectiva) o `approximate` (limitación aceptada).
    pub plan_access: String,
    pub permission: String,
    pub confirm_bypass: bool,
    pub cwd: String,
    pub task: String,
}

impl AgentDraft {
    fn new(index: usize, cwd: &str) -> Self {
        Self {
            name: format!("agent-{index:02}"),
            harness: String::new(),
            model: String::new(),
            effort: String::new(),
            mode: "Plan".into(),
            plan_access: "strict".into(),
            permission: "Default".into(),
            confirm_bypass: false,
            cwd: cwd.into(),
            task: String::new(),
        }
    }
}

/// Resumen revisable antes de desplegar.
#[derive(Debug, Clone, PartialEq)]
pub struct Review {
    pub config: Value,
    pub confirmation: String,
    pub summary: Vec<String>,
}

#[derive(Debug, Clone, Default)]
pub struct DelegateForm {
    pub agents: Vec<AgentDraft>,
    pub selected: usize,
    pub objective: String,
    pub strategy: String,
    pub reports: BTreeMap<String, Report>,
    pub discovering: bool,
    pub default_cwd: String,
}

impl DelegateForm {
    pub fn new(cwd: &str) -> Self {
        Self {
            agents: vec![AgentDraft::new(1, cwd)],
            strategy: "Parallel".into(),
            default_cwd: cwd.into(),
            ..Self::default()
        }
    }

    pub fn add(&mut self) {
        if self.agents.len() < hoc::spec::MAX_AGENTS {
            let mut draft = AgentDraft::new(self.agents.len() + 1, &self.default_cwd);
            // Evita nombres repetidos al añadir tras borrar.
            while self.agents.iter().any(|a| a.name == draft.name) {
                draft.name.push('x');
            }
            self.agents.push(draft);
            self.selected = self.agents.len() - 1;
        }
    }

    pub fn remove(&mut self) {
        if self.agents.len() > 1 {
            self.agents.remove(self.selected);
            self.selected = self.selected.min(self.agents.len() - 1);
        }
    }

    fn report(&self, index: usize) -> Option<&Report> {
        self.agents
            .get(index)
            .and_then(|a| self.reports.get(&a.harness))
    }

    /// Arneses instalados (si aún no hay descubrimiento, lista vacía).
    pub fn harnesses(&self) -> Vec<String> {
        self.reports
            .values()
            .filter(|r| r.auth != "not_installed")
            .map(|r| r.kind.clone())
            .collect()
    }

    /// Opciones de un campo de selección; `None` indica entrada de texto libre.
    pub fn options(&self, index: usize, field: Field) -> Option<Vec<String>> {
        let report = self.report(index);
        let draft = self.agents.get(index);
        match field {
            Field::Harness => Some(self.harnesses()),
            Field::Model => match report {
                Some(r) if r.model_input == ModelInput::Catalog => {
                    let mut items = vec![String::new()];
                    items.extend(r.models.iter().map(|m| m.id.clone()));
                    Some(items)
                }
                _ => None,
            },
            Field::Effort => {
                let mut items = vec![String::new()];
                if let (Some(r), Some(d)) = (report, draft) {
                    items.extend(r.efforts_for(&d.model));
                }
                Some(items)
            }
            Field::Mode => Some(MODES.iter().map(|s| s.to_string()).collect()),
            Field::PlanAccess => Some(if report.is_some_and(|r| r.strict_read_only) {
                vec!["strict".into(), "approximate".into()]
            } else {
                vec!["approximate".into()]
            }),
            Field::Permission => Some(
                match report.map(|r| &r.permissions).filter(|p| !p.is_empty()) {
                    Some(list) => list.clone(),
                    None => PERMISSIONS.iter().map(|s| s.to_string()).collect(),
                },
            ),
            Field::Strategy => Some(STRATEGIES.iter().map(|s| s.to_string()).collect()),
            Field::Name | Field::Cwd | Field::Task | Field::Objective => None,
        }
    }

    pub fn value(&self, index: usize, field: Field) -> String {
        if field == Field::Objective {
            return self.objective.clone();
        }
        if field == Field::Strategy {
            return self.strategy.clone();
        }
        let Some(d) = self.agents.get(index) else {
            return String::new();
        };
        match field {
            Field::Name => d.name.clone(),
            Field::Harness => d.harness.clone(),
            Field::Model => d.model.clone(),
            Field::Effort => d.effort.clone(),
            Field::Mode => d.mode.clone(),
            Field::PlanAccess => d.plan_access.clone(),
            Field::Permission => d.permission.clone(),
            Field::Cwd => d.cwd.clone(),
            Field::Task => d.task.clone(),
            Field::Objective | Field::Strategy => unreachable!(),
        }
    }

    /// Asigna un valor y reajusta los campos dependientes (modelo → esfuerzo, arnés → todo).
    pub fn set(&mut self, index: usize, field: Field, value: String) {
        match field {
            Field::Objective => return self.objective = value,
            Field::Strategy => return self.strategy = value,
            _ => {}
        }
        let strict_supported =
            |form: &Self, i: usize| form.report(i).is_some_and(|r| r.strict_read_only);
        let Some(d) = self.agents.get_mut(index) else {
            return;
        };
        match field {
            Field::Name => d.name = value,
            Field::Harness => {
                d.harness = value;
                d.model.clear();
                d.effort.clear();
                d.permission = "Default".into();
                d.confirm_bypass = false;
            }
            Field::Model => {
                d.model = value;
                d.effort.clear();
            }
            Field::Effort => d.effort = value,
            Field::Mode => {
                d.mode = value;
                if d.mode == "Plan" && d.permission == "Bypass" {
                    d.permission = "Default".into();
                    d.confirm_bypass = false;
                }
            }
            Field::PlanAccess => d.plan_access = value,
            Field::Permission => {
                d.confirm_bypass = false;
                d.permission = value;
            }
            Field::Cwd => d.cwd = value,
            Field::Task => d.task = value,
            Field::Objective | Field::Strategy => {}
        }
        // Plan estricto solo si el arnés lo garantiza; si no, se exige elegir "approximate" explícitamente.
        if field == Field::Harness || field == Field::Mode {
            let supported = strict_supported(self, index);
            let d = &mut self.agents[index];
            if d.mode == "Plan" && !supported && d.plan_access == "strict" {
                d.plan_access = String::new();
            } else if d.mode == "Plan" && supported && d.plan_access.is_empty() {
                d.plan_access = "strict".into();
            }
        }
    }

    pub fn confirm_bypass(&mut self, index: usize) {
        if let Some(d) = self.agents.get_mut(index) {
            d.permission = "Bypass".into();
            d.confirm_bypass = true;
        }
    }

    /// Avisos visibles antes de validar (la validación definitiva es la del core).
    pub fn warnings(&self, index: usize) -> Vec<String> {
        let Some(d) = self.agents.get(index) else {
            return vec![];
        };
        let mut out = Vec::new();
        if d.harness.is_empty() {
            out.push("Elige un arnés.".into());
        } else if let Some(r) = self.report(index) {
            if r.auth != "authenticated" && r.auth != "available" {
                out.push(format!("Autenticación: {}.", r.auth));
            }
            if r.model_input == ModelInput::Free && !r.model_hints.is_empty() && d.model.is_empty()
            {
                out.push(format!(
                    "Modelo libre; alias: {}.",
                    r.model_hints.join(", ")
                ));
            }
        }
        if d.mode == "Plan" && d.plan_access.is_empty() {
            out.push("Este arnés no garantiza solo lectura: elige Plan access = approximate para aceptarlo.".into());
        }
        if d.mode == "Plan" && d.plan_access == "approximate" {
            out.push("Plan aproximado: el arnés puede escribir si se le pide.".into());
        }
        if d.permission == "Bypass" {
            out.push("Bypass: sin aprobaciones del arnés.".into());
        }
        if d.task.trim().is_empty() && self.objective.trim().is_empty() {
            out.push("Indica la tarea o un objetivo común.".into());
        }
        out
    }

    pub fn to_config(&self) -> Value {
        let agents: Vec<Value> = self
            .agents
            .iter()
            .map(|d| {
                let plan = d.mode == "Plan";
                let mut agent = json!({
                    "name": d.name, "harness": d.harness, "mode": d.mode, "permission": d.permission,
                    "model": d.model, "effort": d.effort, "cwd": d.cwd, "task": d.task,
                    "strict_read_only": plan && d.plan_access == "strict",
                    "allow_plan_approximation": plan && d.plan_access == "approximate",
                });
                if d.permission == "Bypass" {
                    agent["confirm_bypass"] = json!(d.confirm_bypass);
                }
                agent
            })
            .collect();
        json!({"objective": self.objective, "strategy": self.strategy, "agents": agents})
    }
}

/// Muestra un valor de selección vacío como el predeterminado nativo.
pub fn shown(value: &str) -> &str {
    if value.is_empty() {
        NATIVE_DEFAULT
    } else {
        value
    }
}

/// Resumen legible de un plan validado por el core.
pub fn summarize(plan: &Value) -> Vec<String> {
    let mut lines = vec![format!(
        "Strategy: {}",
        plan["strategy"].as_str().unwrap_or("?")
    )];
    for agent in plan["agents"].as_array().into_iter().flatten() {
        let name = agent["name"].as_str().unwrap_or("?");
        let field = |k: &str| {
            agent[k]
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or(NATIVE_DEFAULT)
                .to_owned()
        };
        lines.push(format!(
            "• {name}: {} · model {} · effort {} · {} · {}",
            field("harness"),
            field("model"),
            field("effort"),
            field("mode"),
            field("permission")
        ));
        lines.push(format!("    cwd {}", field("cwd")));
        let launch = &plan["launch"][name];
        if let Some(args) = launch["args"].as_array().filter(|a| !a.is_empty()) {
            let args: Vec<&str> = args.iter().filter_map(Value::as_str).collect();
            lines.push(format!("    args {}", args.join(" ")));
        }
        for checkpoint in launch["checkpoints"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            lines.push(format!("    ! {checkpoint}"));
        }
    }
    lines.push(format!(
        "Confirmation: {}",
        plan["confirmation"].as_str().unwrap_or("?")
    ));
    lines
}

#[cfg(test)]
mod tests {
    use super::*;
    use hoc::adapters::Model;

    fn form() -> DelegateForm {
        let mut f = DelegateForm::new("F:\\repo");
        let mut codex = Report {
            kind: "codex".into(),
            auth: "authenticated".into(),
            strict_read_only: true,
            ..Report::default()
        };
        codex.models = vec![Model::new(
            "gpt-x",
            "GPT X",
            None,
            vec!["low".into(), "high".into()],
            None,
        )];
        codex.permissions = vec!["Default".into(), "Manual".into(), "Bypass".into()];
        let kimi = Report {
            kind: "kimi".into(),
            auth: "unknown".into(),
            model_input: ModelInput::Free,
            ..Report::default()
        };
        f.reports = BTreeMap::from([
            ("codex".into(), codex),
            ("kimi".into(), kimi),
            ("opencode".into(), Report::empty("opencode")),
        ]);
        f
    }

    #[test]
    fn options_come_from_discovery() {
        let mut f = form();
        assert_eq!(f.harnesses(), ["codex", "kimi"], "no instalados se ocultan");
        f.set(0, Field::Harness, "codex".into());
        assert_eq!(f.options(0, Field::Model).unwrap(), ["", "gpt-x"]);
        f.set(0, Field::Model, "gpt-x".into());
        assert_eq!(f.options(0, Field::Effort).unwrap(), ["", "low", "high"]);
        f.set(0, Field::Harness, "kimi".into());
        assert!(f.options(0, Field::Model).is_none(), "modelo libre");
        assert_eq!(f.agents[0].model, "", "cambiar de arnés limpia el modelo");
    }

    #[test]
    fn plan_without_strict_support_needs_explicit_choice() {
        let mut f = form();
        f.set(0, Field::Harness, "kimi".into());
        assert_eq!(f.agents[0].plan_access, "");
        assert!(f.warnings(0).iter().any(|w| w.contains("approximate")));
        assert_eq!(f.options(0, Field::PlanAccess).unwrap(), ["approximate"]);
        f.set(0, Field::PlanAccess, "approximate".into());
        let config = f.to_config();
        assert_eq!(config["agents"][0]["allow_plan_approximation"], true);
        assert_eq!(config["agents"][0]["strict_read_only"], false);
    }

    #[test]
    fn bypass_requires_confirmation_and_leaves_plan() {
        let mut f = form();
        f.set(0, Field::Harness, "codex".into());
        f.set(0, Field::Mode, "Build".into());
        f.set(0, Field::Permission, "Bypass".into());
        assert_eq!(f.to_config()["agents"][0]["confirm_bypass"], false);
        f.confirm_bypass(0);
        assert_eq!(f.to_config()["agents"][0]["confirm_bypass"], true);
        f.set(0, Field::Mode, "Plan".into());
        assert_eq!(
            f.agents[0].permission, "Default",
            "Plan nunca hereda Bypass"
        );
    }

    #[test]
    fn add_and_remove_keep_unique_names() {
        let mut f = form();
        f.add();
        f.add();
        f.selected = 1;
        f.remove();
        f.add();
        let names: std::collections::BTreeSet<_> =
            f.agents.iter().map(|a| a.name.clone()).collect();
        assert_eq!(names.len(), f.agents.len());
    }
}
