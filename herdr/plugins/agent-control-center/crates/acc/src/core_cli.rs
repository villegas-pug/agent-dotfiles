//! `acc core <comando>`: interfaz JSON compatible con `orchestrate.py` de la skill `herdr-orchestrator`.
//! Entrada por stdin (JSON), salida por stdout; los errores salen como `{"error": {code, message}}` con código 1.

use hoc::adapters::{public_report, registry, Registry, Report};
use hoc::error::{require, Error, Result};
use hoc::herdr::{context, HerdrApi, HerdrCli};
use hoc::plan::{capacity, plan, profile};
use hoc::proc::invoke;
use hoc::runtime::{self, Owner, StartOptions};
use hoc::state::{run_dir, state_root, Lock};
use hoc::{discovery, git};
use serde_json::{json, Value};
use std::io::Read;
use std::path::Path;
use std::time::Duration;

pub const USAGE: &str = "uso: acc core <preflight|plan|profile|start --confirmation T|inspect RUN|advance RUN [--timeout-ms N]|\
pause RUN|resume RUN|read RUN AGENT [--visible]|verify RUN AGENT|accept RUN AGENT|follow-up RUN AGENT> [--caller PANE]";

/// Argumentos ya separados en posicionales y opciones conocidas.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Args {
    pub command: String,
    pub positional: Vec<String>,
    pub confirmation: Option<String>,
    pub timeout_ms: u64,
    pub visible: bool,
    pub caller: Option<String>,
}

pub fn parse(raw: &[String]) -> Result<Args> {
    let mut args = Args {
        timeout_ms: 20_000,
        ..Args::default()
    };
    let mut items = raw.iter();
    args.command = items.next().cloned().ok_or_else(|| Error::new(USAGE))?;
    while let Some(item) = items.next() {
        let mut value = |name: &str| {
            items
                .next()
                .cloned()
                .ok_or_else(|| Error::new(format!("Falta el valor de {name}.")))
        };
        match item.as_str() {
            "--confirmation" => args.confirmation = Some(value("--confirmation")?),
            "--timeout-ms" => {
                args.timeout_ms = value("--timeout-ms")?
                    .parse()
                    .map_err(|_| Error::new("timeout-ms debe ser un entero."))?
            }
            "--caller" => args.caller = Some(value("--caller")?),
            "--visible" => args.visible = true,
            flag if flag.starts_with("--") => {
                return Err(Error::new(format!("Opción desconocida: {flag}")))
            }
            _ => args.positional.push(item.clone()),
        }
    }
    let expected = match args.command.as_str() {
        "preflight" | "plan" | "profile" | "start" => 0,
        "inspect" | "advance" | "pause" | "resume" => 1,
        "read" | "verify" | "accept" | "follow-up" => 2,
        _ => return Err(Error::new(USAGE)),
    };
    require(args.positional.len() == expected, USAGE)?;
    require(
        args.command == "start" || args.confirmation.is_none(),
        "--confirmation solo aplica a start.",
    )?;
    require(
        args.command != "start" || args.confirmation.is_some(),
        "start requiere --confirmation.",
    )?;
    if let Some(caller) = &args.caller {
        require(
            hoc::spec::valid_identifier(caller, 64),
            "Panel de origen inválido.",
        )?;
    }
    Ok(args)
}

fn stdin_json() -> Result<Value> {
    let mut raw = String::new();
    std::io::stdin().read_to_string(&mut raw)?;
    let text = raw.trim_start_matches('\u{feff}');
    serde_json::from_str(text).map_err(|_| {
        Error::coded(
            "invalid_input_or_response",
            "La entrada debe ser JSON válido.",
        )
    })
}

fn fresh_discovery(adapters: &Registry) -> impl Fn(&str, &Path) -> Report + Sync + '_ {
    move |kind: &str, cwd: &Path| {
        adapters
            .get(kind)
            .map(|a| a.discover(cwd))
            .unwrap_or_else(|| Report::empty(kind))
    }
}

pub fn run(args: &Args) -> Result<Value> {
    if args.command == "profile" {
        return profile(&stdin_json()?);
    }
    let api = HerdrCli::new()?;
    let adapters = registry();
    let caller = args.caller.as_deref();
    let git_probe = |cwd: &str| git::git_info(cwd);
    match args.command.as_str() {
        "preflight" => preflight(&api, &adapters, caller),
        "plan" => {
            let discover = fresh_discovery(&adapters);
            let planned = plan(
                &stdin_json()?,
                &context(&api, caller)?,
                &adapters,
                &discover,
                &git_probe,
            )?;
            Ok(serde_json::to_value(planned)?)
        }
        "start" => {
            let discover = fresh_discovery(&adapters);
            let options = StartOptions {
                owner: if caller.is_some() {
                    Owner::Plugin
                } else {
                    Owner::Skill
                },
                caller_pane: caller,
            };
            let token = args.confirmation.as_deref().unwrap_or_default();
            let (state, _) = runtime::start(
                &api,
                &adapters,
                &discover,
                &git_probe,
                &state_root(),
                &stdin_json()?,
                token,
                options,
            )?;
            Ok(state)
        }
        _ => run_action(&api, &adapters, args),
    }
}

fn preflight(api: &dyn HerdrApi, adapters: &Registry, caller: Option<&str>) -> Result<Value> {
    let ctx = context(api, caller)?;
    let skill = invoke(
        "herdr",
        &["--skill".into()],
        None,
        Duration::from_secs(12),
        &[],
    )?;
    require(
        skill.ok() && skill.stdout.contains("herdr"),
        "No se pudo consultar la skill oficial de Herdr.",
    )?;
    let cwd = ctx.caller.cwd.clone();
    let harnesses: serde_json::Map<String, Value> =
        discovery::discover_all_cached(adapters, &state_root(), Path::new(&cwd), false)
            .iter()
            .map(|(name, report)| (name.clone(), public_report(report)))
            .collect();
    let mut output = serde_json::to_value(&ctx)?;
    let map = output.as_object_mut().expect("objeto");
    map.insert("git".into(), serde_json::to_value(git::git_info(&cwd)?)?);
    map.insert("official_skill".into(), json!("available"));
    map.insert(
        "capacity".into(),
        json!(capacity(&ctx.layout, &ctx.caller.pane_id, false)),
    );
    map.insert(
        "compact_capacity".into(),
        json!(capacity(&ctx.layout, &ctx.caller.pane_id, true)),
    );
    map.insert("harnesses".into(), Value::Object(harnesses));
    map.insert(
        "state_root".into(),
        json!(state_root().display().to_string()),
    );
    Ok(output)
}

fn run_action(api: &dyn HerdrApi, adapters: &Registry, args: &Args) -> Result<Value> {
    let directory = run_dir(&state_root(), &args.positional[0])?;
    if args.command == "inspect" {
        let state = runtime::load(&directory)?;
        runtime::check_context(api, &state)?;
        return Ok(runtime::public_state(&state));
    }
    let _guard = Lock::acquire(&directory.join("operation.lock"))?;
    let mut state = runtime::load(&directory)?;
    runtime::check_context(api, &state)?;
    let output = match args.command.as_str() {
        "advance" => {
            require(
                (5_000..=120_000).contains(&args.timeout_ms),
                "timeout-ms debe estar entre 5000 y 120000.",
            )?;
            return runtime::advance(&directory, &mut state, api, adapters, args.timeout_ms);
        }
        "pause" | "resume" => {
            state.paused = args.command == "pause";
            runtime::public_state(&state)
        }
        command => {
            let agent = &args.positional[1];
            let harness = state
                .plan
                .agents
                .iter()
                .find(|a| &a.name == agent)
                .map(|a| a.harness.clone());
            let harness =
                harness.ok_or_else(|| Error::new("El agente no pertenece a esta ejecución."))?;
            let adapter = adapters
                .get(&harness)
                .ok_or_else(|| Error::new("Arnés no disponible."))?;
            // Igual que la skill: la entrada JSON solo se lee para las acciones que la necesitan.
            let data = if command == "read" {
                Value::Null
            } else {
                stdin_json()?
            };
            runtime::agent_action(
                command,
                api,
                &mut state,
                agent,
                args.visible,
                &data,
                adapter.as_ref(),
            )?
        }
    };
    if args.command != "read" {
        runtime::save(&directory, &state)?;
    }
    Ok(output)
}

/// JSON con escape ASCII (paridad con `json.dumps(ensure_ascii=True)`; evita problemas de codificación en consolas).
pub fn ascii_json(value: &Value) -> String {
    hoc::json::ascii_escape(&serde_json::to_string_pretty(value).unwrap_or_default())
}

pub fn main(raw: &[String]) -> i32 {
    let outcome = parse(raw).and_then(|args| run(&args));
    match outcome {
        Ok(value) => {
            println!("{}", ascii_json(&value));
            0
        }
        Err(error) => {
            println!(
                "{}",
                ascii_json(&json!({"error": {"code": error.code, "message": error.message}}))
            );
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn argv(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn parses_skill_command_lines() {
        let a = parse(&argv(&["advance", "run-1", "--timeout-ms", "30000"])).unwrap();
        assert_eq!(
            (a.command.as_str(), a.positional.as_slice(), a.timeout_ms),
            ("advance", &["run-1".to_owned()][..], 30_000)
        );
        let r = parse(&argv(&["read", "run-1", "qa", "--visible"])).unwrap();
        assert!(r.visible);
        assert!(parse(&argv(&["start"])).is_err(), "start sin confirmación");
        assert!(parse(&argv(&["read", "run-1"])).is_err(), "falta el agente");
        assert!(parse(&argv(&["plan", "--bogus"])).is_err());
        assert!(parse(&argv(&["inspect", "run-1", "--confirmation", "x"])).is_err());
        assert!(parse(&argv(&["plan", "--caller", "w1:p1;rm"])).is_err());
        assert_eq!(
            parse(&argv(&["plan", "--caller", "w1:p1"]))
                .unwrap()
                .caller
                .as_deref(),
            Some("w1:p1")
        );
    }

    #[test]
    fn output_is_ascii_escaped() {
        assert_eq!(
            ascii_json(&json!("ejecución 🚀")),
            "\"ejecuci\\u00f3n \\ud83d\\ude80\""
        );
    }
}
