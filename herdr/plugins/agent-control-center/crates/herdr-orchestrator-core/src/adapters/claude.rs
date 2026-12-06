//! Claude Code: `--model`, `--effort` y `--permission-mode` según lo que anuncia `claude --help`.
//! Divergencia intencional respecto a la skill Python, que delegaba modelo y esfuerzo al selector nativo.

use super::{Adapter, Launch, Model, ModelInput, Report};
use crate::error::{Error, Result};
use crate::proc::{invoke, structured};
use crate::spec::AgentSpec;
use std::path::Path;

pub struct Claude;

const PICKER: &str = "Usa /model en el panel de Claude; confirma el modelo y esfuerzo de sesión sin fijar un default persistente.";

/// Texto de ayuda de una opción, incluidas sus líneas de continuación.
fn option_help<'a>(help: &'a str, flag: &str) -> Option<&'a str> {
    let start = help.find(flag)?;
    let rest = &help[start + flag.len()..];
    // La descripción termina en la siguiente opción (`  -x` o `  --x` al inicio de línea).
    let end = rest
        .match_indices('\n')
        .map(|(i, _)| i)
        .find(|&i| rest[i + 1..].trim_start().starts_with('-'))
        .unwrap_or(rest.len());
    Some(&rest[..end])
}

/// Valores listados entre paréntesis: `(low, medium, high)` o `(choices: "a", "b")`.
pub fn listed_values(text: &str) -> Vec<String> {
    let Some(open) = text.find('(') else {
        return vec![];
    };
    let Some(close) = text[open..].find(')') else {
        return vec![];
    };
    let inner = text[open + 1..open + close].replace("choices:", "");
    inner
        .split(',')
        .map(|v| v.trim().trim_matches('"').trim().to_owned())
        .filter(|v| {
            !v.is_empty()
                && v.chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        })
        .collect()
}

/// Alias entre comillas simples en la ayuda de `--model` (p. ej. 'opus').
pub fn quoted_aliases(text: &str) -> Vec<String> {
    text.split('\'')
        .skip(1)
        .step_by(2)
        .filter(|s| {
            !s.is_empty()
                && s.len() < 40
                && s.chars()
                    .all(|c| c.is_ascii_alphanumeric() || "-_.[]".contains(c))
        })
        .map(Into::into)
        .collect()
}

impl Adapter for Claude {
    fn kind(&self) -> &str {
        "claude"
    }
    fn native_picker(&self) -> Option<&str> {
        Some(PICKER)
    }

    fn permission_choices(&self, help: &str) -> Vec<String> {
        let Some(modes) = option_help(help, "--permission-mode") else {
            return vec!["Default".into()];
        };
        let modes = listed_values(modes);
        let mut choices = vec!["Default".to_owned()];
        for (label, flag) in [("Manual", "manual"), ("Auto", "auto")] {
            if modes.iter().any(|m| m == flag) {
                choices.push(label.into());
            }
        }
        if help.contains("--dangerously-skip-permissions") {
            choices.push("Bypass".into());
        }
        choices
    }

    fn catalog(&self, report: &mut Report, cwd: &Path) -> Result<()> {
        if let Some(text) = option_help(&report.help, "--model ") {
            report.model_input = ModelInput::Free;
            report.model_hints = quoted_aliases(text);
        }
        if let Some(text) = option_help(&report.help, "--effort") {
            report.efforts = listed_values(text);
        }
        let status = invoke(
            "claude",
            &["auth".into(), "status".into(), "--json".into()],
            Some(cwd),
            super::QUERY_TIMEOUT,
            &[],
        )?;
        if let Some(logged) = structured(&status, "Claude")?["loggedIn"].as_bool() {
            report.auth = if logged {
                "authenticated"
            } else {
                "unauthenticated"
            }
            .into();
        }
        report.notes.push(if report.model_input == ModelInput::Free {
            "Modelo por alias o nombre completo (sin catálogo consultable); esfuerzos anunciados por --effort.".into()
        } else {
            "Las familias y el esfuerzo efectivos se consultan en /model, sin una lista fija.".into()
        });
        Ok(())
    }

    fn configure(
        &self,
        spec: &AgentSpec,
        report: &Report,
        selected: Option<&Model>,
    ) -> Result<Launch> {
        let help = &report.help;
        let modes = option_help(help, "--permission-mode")
            .map(listed_values)
            .unwrap_or_default();
        let mut launch = Launch::default();
        if let Some(model) = selected {
            launch.args.extend(["--model".into(), model.id.clone()]);
        }
        if !spec.effort.is_empty() {
            if !report.efforts.contains(&spec.effort) {
                return Err(Error::new("Claude: esta versión no anuncia ese esfuerzo."));
            }
            launch.args.extend(["--effort".into(), spec.effort.clone()]);
        }
        if spec.mode == "Plan" {
            if spec.permission != "Default" {
                return Err(Error::new(
                    "Claude: Plan ocupa el selector nativo de permisos; elige Default.",
                ));
            }
            if !modes.iter().any(|m| m == "plan") {
                return Err(Error::new("Claude: esta versión no anuncia el modo Plan."));
            }
            launch
                .args
                .extend(["--permission-mode".into(), "plan".into()]);
            return Ok(launch);
        }
        match spec.permission.as_str() {
            "Bypass" => launch.args.push("--dangerously-skip-permissions".into()),
            "Default" => {}
            other => launch
                .args
                .extend(["--permission-mode".into(), other.to_lowercase()]),
        }
        Ok(launch)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HELP: &str = "Options:\n  --effort <level>   Effort level for the current session\n                     (low, medium, high, xhigh, max)\n  --model <model>   Model for the current session. Use an\n                    alias for the latest model (e.g.\n                    'fable', 'opus', or 'sonnet') or a\n                    model's full name.\n  --permission-mode <mode>  Permission mode to use for the session\n                     (choices: \"acceptEdits\", \"auto\",\n                     \"bypassPermissions\", \"manual\",\n                     \"dontAsk\", \"plan\")\n  --dangerously-skip-permissions  Bypass\n";

    fn report() -> Report {
        let mut report = Report {
            version: Some("2.1.337".into()),
            auth: "authenticated".into(),
            help: HELP.into(),
            ..Report::default()
        };
        report.permissions = Claude.permission_choices(HELP);
        report.model_input = ModelInput::Free;
        report.model_hints = quoted_aliases(option_help(HELP, "--model ").unwrap());
        report.efforts = listed_values(option_help(HELP, "--effort").unwrap());
        report
    }

    #[test]
    fn help_is_parsed_without_fixed_lists() {
        let r = report();
        assert_eq!(r.efforts, ["low", "medium", "high", "xhigh", "max"]);
        assert_eq!(r.model_hints, ["fable", "opus", "sonnet"]);
        assert_eq!(r.permissions, ["Default", "Manual", "Auto", "Bypass"]);
    }

    #[test]
    fn model_effort_and_plan_translate_to_flags() {
        let spec = AgentSpec {
            model: "opus".into(),
            effort: "high".into(),
            mode: "Plan".into(),
            permission: "Default".into(),
            ..AgentSpec::default()
        };
        let launch = Claude.launch(&spec, &report()).unwrap();
        assert_eq!(
            launch.args,
            [
                "--model",
                "opus",
                "--effort",
                "high",
                "--permission-mode",
                "plan"
            ]
        );
        let manual = AgentSpec {
            mode: "Build".into(),
            permission: "Manual".into(),
            ..spec.clone()
        };
        assert!(Claude
            .launch(&manual, &report())
            .unwrap()
            .args
            .ends_with(&["--permission-mode".into(), "manual".into()]));
        let plan_manual = AgentSpec {
            permission: "Manual".into(),
            ..spec.clone()
        };
        assert!(Claude.launch(&plan_manual, &report()).is_err());
        let bad_effort = AgentSpec {
            effort: "ultra".into(),
            ..spec.clone()
        };
        assert!(Claude.launch(&bad_effort, &report()).is_err());
        let injection = AgentSpec {
            model: "opus --dangerously-skip-permissions".into(),
            ..spec
        };
        assert!(Claude.launch(&injection, &report()).is_err());
    }
}
