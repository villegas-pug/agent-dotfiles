//! Kimi Code: alias de modelos por `kimi provider list --json`, `--model` y `--plan`.

use super::{result_json, Adapter, Launch, Model, Report};
use crate::error::{Error, Result};
use crate::spec::{valid_identifier, AgentSpec};
use serde_json::json;
use std::path::Path;

pub struct Kimi;

impl Adapter for Kimi {
    fn kind(&self) -> &str {
        "kimi"
    }
    fn native_picker(&self) -> Option<&str> {
        Some("Usa /model en el panel de Kimi para confirmar el modelo de la sesión.")
    }

    fn catalog(&self, report: &mut Report, cwd: &Path) -> Result<()> {
        let data = result_json(
            "kimi",
            &["provider".into(), "list".into(), "--json".into()],
            cwd,
        )?;
        let providers: Vec<String> = match &data["providers"] {
            serde_json::Value::Object(map) => map.keys().cloned().collect(),
            serde_json::Value::Array(items) => items
                .iter()
                .filter_map(|i| i.as_str().map(Into::into))
                .collect(),
            _ => vec![],
        };
        report.providers = providers
            .iter()
            .map(|p| json!({"id": p, "label": p, "auth": "unknown"}))
            .collect();
        if let Some(models) = data["models"].as_object() {
            for (alias, item) in models {
                let efforts = item["supportEfforts"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|e| e.as_str().map(Into::into))
                    .collect();
                let label = item["displayName"].as_str().unwrap_or(alias);
                report.models.push(Model::new(
                    alias,
                    label,
                    item["provider"].as_str(),
                    efforts,
                    None,
                ));
            }
        }
        report.notes.push(
            "Alias configurados, con acceso sin confirmar. Ask When Needed permite acciones rutinarias automáticas \
             y no equivale a aprobación manual."
                .into(),
        );
        Ok(())
    }

    fn configure(
        &self,
        spec: &AgentSpec,
        report: &Report,
        selected: Option<&Model>,
    ) -> Result<Launch> {
        let mut launch = Launch::default();
        if let Some(model) = selected {
            if !report.help.contains("--model") || !valid_identifier(&model.id, 180) {
                return Err(Error::new("Kimi: el alias no es compatible con este CLI."));
            }
            launch.args.extend(["--model".into(), model.id.clone()]);
        }
        if spec.mode == "Plan" {
            if !report.help.contains("--plan") {
                return Err(Error::new("Kimi: esta versión no admite --plan."));
            }
            launch.args.push("--plan".into());
        }
        if !spec.effort.is_empty() {
            launch.checkpoints.push(format!(
                "Establece y verifica en el panel el esfuerzo {} antes del encargo.",
                spec.effort
            ));
        }
        Ok(launch)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plan_and_alias_translate_to_flags() {
        let report = Report {
            version: Some("2.0.2".into()),
            auth: "unknown".into(),
            permissions: vec!["Default".into()],
            models: vec![Model::new(
                "k2",
                "K2",
                Some("moonshot"),
                vec!["high".into()],
                None,
            )],
            help: "-m, --model <model>\n--plan\n".into(),
            ..Report::default()
        };
        let spec = AgentSpec {
            model: "k2".into(),
            effort: "high".into(),
            mode: "Plan".into(),
            permission: "Default".into(),
            allow_unknown_auth: true,
            ..AgentSpec::default()
        };
        let launch = Kimi.launch(&spec, &report).unwrap();
        assert_eq!(launch.args, ["--model", "k2", "--plan"]);
        assert_eq!(
            launch.checkpoints.len(),
            1,
            "el esfuerzo de Kimi se verifica en el panel"
        );
        let strict = AgentSpec {
            strict_read_only: true,
            ..spec.clone()
        };
        assert!(
            Kimi.launch(&strict, &report).is_err(),
            "Kimi no anuncia solo lectura estricta"
        );
        let no_consent = AgentSpec {
            allow_unknown_auth: false,
            ..spec
        };
        assert!(Kimi.launch(&no_consent, &report).is_err());
    }
}
