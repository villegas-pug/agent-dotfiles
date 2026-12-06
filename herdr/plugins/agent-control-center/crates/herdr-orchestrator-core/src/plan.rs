//! Validación de configuración, dependencias, rutas, estrategias y reparto de paneles (port de `planner.py`).

use crate::adapters::{Registry, Report};
use crate::error::{fail, Error, Result};
use crate::git::{self, is_within, resolve};
use crate::herdr::{Caller, Context};
use crate::proc::check_command_length;
use crate::spec::{
    clean_text, valid_identifier, valid_name, AgentSpec, GitInfo, MAX_AGENTS, MODES, PERMISSIONS,
    STRATEGIES,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Component, Path, PathBuf};

const AGENT_FIELDS: [&str; 17] = [
    "name",
    "harness",
    "mode",
    "permission",
    "model",
    "effort",
    "native_agent",
    "cwd",
    "task",
    "scope",
    "depends_on",
    "isolation",
    "strict_read_only",
    "allow_plan_approximation",
    "allow_unknown_auth",
    "confirm_bypass",
    "deliverable",
];
const PLAN_FIELDS: [&str; 5] = [
    "agents",
    "objective",
    "strategy",
    "allow_compact",
    "ack_dirty_baseline",
];

/// Plan confirmable. `confirmation` es el sha256 del resto del plan serializado.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Plan {
    pub agents: Vec<AgentSpec>,
    pub objective: String,
    pub strategy: String,
    // Valores por defecto: registros de versiones anteriores de la skill pueden omitirlos.
    #[serde(default)]
    pub allow_compact: bool,
    #[serde(default)]
    pub ack_dirty_baseline: bool,
    pub caller: Caller,
    pub herdr: Value,
    #[serde(default)]
    pub geometry: BTreeMap<String, (u32, u32)>,
    #[serde(default)]
    pub verification: BTreeMap<String, Value>,
    pub launch: BTreeMap<String, crate::adapters::Launch>,
    #[serde(default)]
    pub confirmation: String,
}

/// Funciones de Git sustituibles en pruebas.
pub type GitProbe<'a> = &'a dyn Fn(&str) -> Result<Option<GitInfo>>;

fn boolean(data: &Map<String, Value>, key: &str, default: bool) -> Result<bool> {
    match data.get(key) {
        None => Ok(default),
        Some(Value::Bool(b)) => Ok(*b),
        Some(_) => fail(format!("{key} debe ser true o false.")),
    }
}

fn text_field(data: &Map<String, Value>, key: &str, default: &str) -> Result<String> {
    match data.get(key) {
        None | Some(Value::Null) => Ok(default.to_owned()),
        Some(Value::String(s)) => clean_text(s, key, false),
        Some(_) => fail(format!("{key} debe ser texto.")),
    }
}

fn strings(data: &Map<String, Value>, key: &str) -> Result<Vec<String>> {
    let Some(value) = data.get(key) else {
        return Ok(vec![]);
    };
    let items = value
        .as_array()
        .ok_or_else(|| Error::new(format!("{key} debe ser una lista de textos no vacíos.")))?;
    let mut out: Vec<String> = Vec::new();
    for item in items {
        let s = item
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| Error::new(format!("{key} debe ser una lista de textos no vacíos.")))?;
        if !out.iter().any(|o| o == s) {
            out.push(s.to_owned());
        }
    }
    Ok(out)
}

fn choice(data: &Map<String, Value>, key: &str, default: &str, values: &[&str]) -> Result<String> {
    let value = match data.get(key) {
        None => default.to_owned(),
        Some(Value::String(s)) => s.clone(),
        Some(_) => String::new(),
    };
    if values.contains(&value.as_str()) {
        Ok(value)
    } else {
        fail(format!("{key} debe ser uno de: {}.", values.join(", ")))
    }
}

/// Tamaño de celda (ancho, alto).
pub type Cell = (u32, u32);

/// División elegida: panel a dividir, dirección y tamaños resultantes (original, nuevo).
pub type Split = (String, String, Cell, Cell);

/// Elige qué panel propio dividir y en qué dirección. Favorece celdas de proporción similar a una terminal.
pub fn layout_split(rects: &BTreeMap<String, Cell>, compact: bool) -> Option<Split> {
    let (wmin, hmin) = if compact { (24, 7) } else { (55, 13) };
    // (holgura, desviación de proporción, panel, dirección, celdas)
    type Candidate<'a> = (u64, f64, String, &'a str, Cell, Cell);
    let mut best: Option<Candidate> = None;
    for (pane, &(width, height)) in rects {
        for (direction, left, right) in [
            (
                "right",
                ((width.saturating_sub(1)) / 2, height),
                (width / 2, height),
            ),
            (
                "down",
                (width, (height.saturating_sub(1)) / 2),
                (width, height / 2),
            ),
        ] {
            if [left, right].iter().all(|&(w, h)| w >= wmin && h >= hmin) {
                let balance = -((f64::from(left.0) / f64::from(left.1)) - 3.0).abs();
                let candidate = (
                    u64::from(width) * u64::from(height),
                    balance,
                    pane.clone(),
                    direction,
                    left,
                    right,
                );
                let better = match &best {
                    None => true,
                    // Mismo orden que `max()` sobre tuplas en Python.
                    Some(b) => {
                        (candidate.0, candidate.1, &candidate.2, candidate.3)
                            > (b.0, b.1, &b.2, b.3)
                    }
                };
                if better {
                    best = Some(candidate);
                }
            }
        }
    }
    best.map(|(_, _, pane, direction, left, right)| (pane, direction.to_owned(), left, right))
}

pub fn owned_rects(layout: &Value, owned: &BTreeSet<String>) -> BTreeMap<String, (u32, u32)> {
    layout["panes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|pane| {
            let id = pane["pane_id"].as_str()?;
            owned.contains(id).then(|| {
                let rect = &pane["rect"];
                (
                    id.to_owned(),
                    (
                        rect["width"].as_u64().unwrap_or(0) as u32,
                        rect["height"].as_u64().unwrap_or(0) as u32,
                    ),
                )
            })
        })
        .collect()
}

/// Cuántos agentes caben dividiendo el panel de origen.
pub fn capacity(layout: &Value, caller: &str, compact: bool) -> usize {
    let mut rects = owned_rects(layout, &BTreeSet::from([caller.to_owned()]));
    for index in 0..MAX_AGENTS {
        let Some((pane, _, left, right)) = layout_split(&rects, compact) else {
            return index;
        };
        rects.insert(pane, left);
        rects.insert(format!("virtual-{index}"), right);
    }
    MAX_AGENTS
}

/// Normaliza una ruta relativa (`a/../b`) sin tocar el sistema de archivos.
fn lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn normalize_agent(
    raw: &Value,
    index: usize,
    default_cwd: &str,
    objective: &str,
    known: &[String],
) -> Result<AgentSpec> {
    let data = raw
        .as_object()
        .ok_or_else(|| Error::new(format!("El agente {index} contiene campos inválidos.")))?;
    if data.keys().any(|k| !AGENT_FIELDS.contains(&k.as_str())) {
        return fail(format!("El agente {index} contiene campos inválidos."));
    }
    let name = match data.get("name") {
        Some(Value::String(s)) if !s.is_empty() => clean_text(s, "name", false)?,
        _ => format!("agent-{index:02}"),
    };
    if !valid_name(&name) {
        return fail(format!(
            "Nombre inválido: {name:?}. Usa el patrón de nombres de Herdr."
        ));
    }
    let task = text_field(data, "task", "")?;
    if task.trim().is_empty() && objective.trim().is_empty() {
        return fail(format!("{name}: indica la tarea o un objetivo común."));
    }
    let cwd_text = text_field(data, "cwd", default_cwd)?;
    if cwd_text.trim().is_empty() {
        return fail("cwd debe ser texto no vacío.");
    }
    let cwd_path = Path::new(&cwd_text);
    if !cwd_path.is_absolute() {
        return fail(format!("{name}: cwd debe ser una ruta absoluta."));
    }
    let cwd = resolve(cwd_path)
        .filter(|p| p.is_dir())
        .ok_or_else(|| Error::new(format!("{name}: el directorio de trabajo no existe.")))?;
    let mut scope = Vec::new();
    for entry in strings(data, "scope")? {
        let relative = Path::new(&entry);
        let joined = lexical(&cwd.join(relative));
        if relative.is_absolute() || relative.has_root() || !is_within(&joined, &cwd) {
            return fail(format!(
                "{name}: scope debe contener rutas relativas dentro de cwd."
            ));
        }
        let rel = joined
            .strip_prefix(&cwd)
            .map(|p| p.display().to_string())
            .unwrap_or_default();
        scope.push(if rel.is_empty() {
            ".".into()
        } else {
            rel.replace('\\', "/")
        });
    }
    let mode = choice(data, "mode", "Plan", &MODES)?;
    let strict = boolean(data, "strict_read_only", mode == "Plan")?;
    if strict && mode != "Plan" {
        return fail(format!("{name}: solo lectura estricta requiere Plan."));
    }
    let approximation = boolean(data, "allow_plan_approximation", false)?;
    if mode == "Plan" && !strict && !approximation {
        return fail(format!(
            "{name}: confirma explícitamente las limitaciones del Plan nativo."
        ));
    }
    let permission = choice(data, "permission", "Default", &PERMISSIONS)?;
    let confirm_bypass = boolean(data, "confirm_bypass", false)?;
    if permission == "Bypass" && (mode == "Plan" || !confirm_bypass) {
        return fail(format!(
            "{name}: Bypass requiere autorización separada y no es compatible con Plan."
        ));
    }
    let known_refs: Vec<&str> = known.iter().map(String::as_str).collect();
    Ok(AgentSpec {
        harness: choice(data, "harness", "", &known_refs)?,
        name,
        mode,
        permission,
        model: text_field(data, "model", "")?,
        effort: text_field(data, "effort", "")?,
        native_agent: text_field(data, "native_agent", "")?,
        cwd: cwd.display().to_string(),
        task,
        scope,
        depends_on: strings(data, "depends_on")?,
        isolation: choice(data, "isolation", "shared", &["shared", "worktree"])?,
        strict_read_only: strict,
        allow_plan_approximation: approximation,
        allow_unknown_auth: boolean(data, "allow_unknown_auth", false)?,
        confirm_bypass,
        deliverable: text_field(data, "deliverable", "")?,
        git: None,
    })
}

/// Ancestros de cada agente; detecta ciclos y dependencias inexistentes.
pub fn graph(agents: &[AgentSpec]) -> Result<BTreeMap<String, BTreeSet<String>>> {
    let by_name: BTreeMap<&str, &AgentSpec> = agents.iter().map(|a| (a.name.as_str(), a)).collect();
    if by_name.len() != agents.len() {
        return fail("Los nombres de los agentes deben ser únicos.");
    }
    fn visit(
        name: &str,
        visiting: &mut Vec<String>,
        by_name: &BTreeMap<&str, &AgentSpec>,
        ancestry: &mut BTreeMap<String, BTreeSet<String>>,
    ) -> Result<BTreeSet<String>> {
        if visiting.iter().any(|v| v == name) {
            return fail(format!("Hay una dependencia circular que incluye {name}."));
        }
        let spec = by_name
            .get(name)
            .ok_or_else(|| Error::new(format!("Dependencia inexistente: {name}.")))?;
        if let Some(found) = ancestry.get(name) {
            return Ok(found.clone());
        }
        let mut ancestors: BTreeSet<String> = spec.depends_on.iter().cloned().collect();
        visiting.push(name.to_owned());
        for parent in &spec.depends_on {
            ancestors.extend(visit(parent, visiting, by_name, ancestry)?);
        }
        visiting.pop();
        ancestry.insert(name.to_owned(), ancestors.clone());
        Ok(ancestors)
    }
    let mut ancestry = BTreeMap::new();
    for name in by_name.keys() {
        visit(name, &mut Vec::new(), &by_name, &mut ancestry)?;
    }
    Ok(ancestry)
}

fn overlaps(left: &Path, right: &Path) -> bool {
    is_within(left, right) || is_within(right, left)
}

fn can_share_in_parallel(left: &AgentSpec, right: &AgentSpec) -> bool {
    let (lw, rw) = (!left.strict_read_only, !right.strict_read_only);
    if !(lw || rw) || left.isolation == "worktree" || right.isolation == "worktree" {
        return true;
    }
    let (lroot, rroot) = (Path::new(&left.cwd), Path::new(&right.cwd));
    let same_repo = matches!((&left.git, &right.git), (Some(a), Some(b)) if a.root == b.root);
    if lw && rw && same_repo {
        return false;
    }
    if !overlaps(lroot, rroot) {
        return true;
    }
    if lw && rw {
        return false;
    }
    let dot = vec![".".to_owned()];
    let ls = if left.scope.is_empty() {
        &dot
    } else {
        &left.scope
    };
    let rs = if right.scope.is_empty() {
        &dot
    } else {
        &right.scope
    };
    !ls.iter().any(|a| {
        rs.iter()
            .any(|b| overlaps(&lexical(&lroot.join(a)), &lexical(&rroot.join(b))))
    })
}

fn add_sequence(agents: &mut [AgentSpec]) {
    for index in 1..agents.len() {
        let previous = agents[index - 1].name.clone();
        if !agents[index].depends_on.contains(&previous) {
            agents[index].depends_on.push(previous);
        }
    }
}

fn verify_worktree(agent: &AgentSpec, ack_dirty: bool) -> Result<()> {
    let info = agent.git.as_ref().filter(|i| i.head.is_some());
    let Some(info) = info else {
        return fail(format!(
            "{}: el worktree requiere un repositorio Git con HEAD.",
            agent.name
        ));
    };
    if info.dirty && !ack_dirty {
        return fail(format!(
            "{}: el worktree parte de HEAD y excluye cambios locales. Confirma esa base o usa ejecución compartida.",
            agent.name
        ));
    }
    let subpath = Path::new(&agent.cwd)
        .strip_prefix(&info.root)
        .map(Path::to_path_buf)
        .unwrap_or_default();
    if !subpath.as_os_str().is_empty() {
        let object = format!(
            "{}:{}",
            info.head.as_deref().unwrap_or(""),
            subpath.display().to_string().replace('\\', "/")
        );
        let result = git::git(
            Path::new(&info.root),
            &["cat-file", "-t", &object],
            std::time::Duration::from_secs(12),
        )?;
        if !result.ok() || result.stdout.trim() != "tree" {
            return fail(format!(
                "{}: el directorio no existe en el HEAD del worktree.",
                agent.name
            ));
        }
    }
    Ok(())
}

/// Descubrimiento de un arnés para un directorio (sustituible en pruebas y cacheable).
pub type Discover<'a> = &'a (dyn Fn(&str, &Path) -> Report + Sync);

/// Valida y resuelve una configuración en un plan confirmable.
pub fn plan(
    raw: &Value,
    context: &Context,
    adapters: &Registry,
    discover: Discover,
    git_probe: GitProbe,
) -> Result<Plan> {
    let data = raw
        .as_object()
        .ok_or_else(|| Error::new("La configuración contiene campos desconocidos."))?;
    if data.keys().any(|k| !PLAN_FIELDS.contains(&k.as_str())) {
        return fail("La configuración contiene campos desconocidos.");
    }
    let items = data
        .get("agents")
        .and_then(Value::as_array)
        .filter(|a| (1..=MAX_AGENTS).contains(&a.len()));
    let Some(items) = items else {
        return fail(format!("Configura entre 1 y {MAX_AGENTS} agentes."));
    };
    let caller = &context.caller;
    let compact = boolean(data, "allow_compact", false)?;
    if items.len() > capacity(&context.layout, &caller.pane_id, compact) {
        return fail("No hay espacio suficiente en el panel de origen; reduce la cantidad o amplía la terminal.");
    }
    let objective = text_field(data, "objective", "")?;
    let known: Vec<String> = adapters.keys().cloned().collect();
    let mut agents = items
        .iter()
        .enumerate()
        .map(|(i, item)| normalize_agent(item, i + 1, &caller.cwd, &objective, &known))
        .collect::<Result<Vec<_>>>()?;
    let unsupported: BTreeSet<&str> = agents
        .iter()
        .map(|a| a.harness.as_str())
        .filter(|h| !context.herdr_kinds.iter().any(|k| k == h))
        .collect();
    if !unsupported.is_empty() {
        return fail(format!(
            "La versión de Herdr no anuncia estos arneses: {}.",
            unsupported.into_iter().collect::<Vec<_>>().join(", ")
        ));
    }
    let live: BTreeSet<&str> = context
        .live_agents
        .iter()
        .filter_map(|a| {
            a.get("agent_name")
                .or_else(|| a.get("name"))
                .and_then(Value::as_str)
        })
        .collect();
    if agents.iter().any(|a| live.contains(a.name.as_str())) {
        return fail("Un nombre solicitado ya pertenece a un agente activo en Herdr.");
    }
    let ancestry = graph(&agents)?;
    if agents.len() > 1 && !agents.iter().all(|a| !a.task.trim().is_empty()) {
        return fail("Para varios agentes, describe el encargo o rol específico de cada uno.");
    }
    if agents.len() > 1
        && agents
            .iter()
            .map(|a| a.task.trim())
            .collect::<BTreeSet<_>>()
            .len()
            != agents.len()
    {
        return fail(
            "Dos agentes tienen el mismo encargo. Separa responsabilidades o delimita la revisión.",
        );
    }
    let ack_dirty = boolean(data, "ack_dirty_baseline", false)?;
    for agent in &mut agents {
        agent.git = git_probe(&agent.cwd)?;
        if agent.isolation == "worktree" {
            verify_worktree(agent, ack_dirty)?;
        }
    }
    let requested = choice(data, "strategy", "Auto", &STRATEGIES)?;
    let mut strategy = requested.clone();
    let independent = ancestry.values().all(BTreeSet::is_empty);
    let mut conflicts = Vec::new();
    for (i, left) in agents.iter().enumerate() {
        for right in &agents[i + 1..] {
            let related = ancestry[&left.name].contains(&right.name)
                || ancestry[&right.name].contains(&left.name);
            if !related && !can_share_in_parallel(left, right) {
                conflicts.push((left.name.clone(), right.name.clone()));
            }
        }
    }
    if strategy == "Auto" {
        strategy = if independent && conflicts.is_empty() {
            "Parallel"
        } else {
            "Sequential"
        }
        .into();
    }
    if strategy == "Sequential" || strategy == "Pipeline" {
        // Conserva dependencias explícitas al ordenar una estrategia elegida por el usuario.
        if requested == "Auto" {
            agents.sort_by_key(|a| ancestry[&a.name].len());
        }
        if strategy == "Pipeline" && !agents.iter().all(|a| !a.deliverable.trim().is_empty()) {
            return fail("Pipeline requiere un entregable por fase.");
        }
        add_sequence(&mut agents);
        graph(&agents)?;
    }
    if strategy == "Parallel" && !independent {
        return fail(
            "Parallel requiere agentes sin dependencias. Usa Collaborative, Pipeline o Sequential.",
        );
    }
    if (strategy == "Parallel" || strategy == "Collaborative") && !conflicts.is_empty() {
        let (l, r) = &conflicts[0];
        return fail(format!("{l} y {r} comparten un ámbito con escrituras. Separa rutas, usa worktrees o agrega una dependencia."));
    }
    let resolved: Vec<Result<(crate::adapters::Launch, Value)>> = std::thread::scope(|scope| {
        let handles: Vec<_> = agents
            .iter()
            .map(|item| {
                let objective = &objective;
                scope.spawn(move || -> Result<(crate::adapters::Launch, Value)> {
                    let adapter = adapters
                        .get(&item.harness)
                        .ok_or_else(|| Error::new("Arnés desconocido."))?;
                    let report = discover(&item.harness, Path::new(&item.cwd));
                    if !item.native_agent.is_empty()
                        && !report.agents.iter().any(|a| a.id == item.native_agent)
                    {
                        return fail(format!("{}: agente nativo no descubierto.", item.name));
                    }
                    let launch = adapter.launch(item, &report)?;
                    let mut probe = vec![
                        "herdr".into(),
                        "agent".into(),
                        "prompt".into(),
                        item.name.clone(),
                    ];
                    probe.push(format!("{objective}{}", item.task));
                    probe.push("--wait".into());
                    probe.push("x".repeat(1024));
                    check_command_length(&probe)?;
                    let selected = report.models.iter().find(|m| m.id == item.model);
                    let auth = adapter.authentication(item, &report, selected);
                    Ok((launch, json!({"version": report.version, "auth": auth})))
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|h| {
                h.join()
                    .unwrap_or_else(|_| fail("Fallo interno al validar."))
            })
            .collect()
    });
    let mut launch = BTreeMap::new();
    let mut verification = BTreeMap::new();
    for (item, result) in agents.iter().zip(resolved) {
        let (l, v) = result?;
        launch.insert(item.name.clone(), l);
        verification.insert(item.name.clone(), v);
    }
    let mut result = Plan {
        agents,
        objective,
        strategy,
        allow_compact: compact,
        ack_dirty_baseline: ack_dirty,
        caller: caller.clone(),
        herdr: context.herdr.clone(),
        geometry: owned_rects(&context.layout, &BTreeSet::from([caller.pane_id.clone()])),
        verification,
        launch,
        confirmation: String::new(),
    };
    result.confirmation = confirmation(&result)?;
    Ok(result)
}

/// Huella del plan: cualquier edición produce un token distinto.
pub fn confirmation(plan: &Plan) -> Result<String> {
    let mut value = serde_json::to_value(plan)?;
    value.as_object_mut().map(|o| o.remove("confirmation"));
    // Misma serialización que la skill Python (`json.dumps(sort_keys=True)`): el token es intercambiable.
    let digest = Sha256::digest(crate::json::python_dumps(&value).as_bytes());
    Ok(digest.iter().map(|b| format!("{b:02x}")).collect())
}

/// Perfil reutilizable: solo identificadores de configuración (sin tareas, rutas ni autorizaciones).
pub fn profile(data: &Value) -> Result<Value> {
    let map = data
        .as_object()
        .ok_or_else(|| Error::new("Se requiere una configuración con agentes."))?;
    let agents = map
        .get("agents")
        .and_then(Value::as_array)
        .filter(|a| !a.is_empty());
    let Some(agents) = agents else {
        return fail("Se requiere una configuración con agentes.");
    };
    let keys = [
        "name",
        "harness",
        "mode",
        "permission",
        "model",
        "effort",
        "native_agent",
        "isolation",
        "strict_read_only",
    ];
    let mut output = Vec::new();
    for agent in agents {
        let agent = agent
            .as_object()
            .ok_or_else(|| Error::new("Agente inválido."))?;
        let mut entry = Map::new();
        for key in keys {
            let Some(value) = agent.get(key) else {
                continue;
            };
            if key == "strict_read_only" {
                if !value.is_boolean() {
                    return fail("strict_read_only debe ser true o false.");
                }
            } else {
                let text = value
                    .as_str()
                    .ok_or_else(|| Error::new(format!("{key} debe ser texto.")))?;
                if !valid_identifier(clean_text(text, key, false)?.as_str(), 180) {
                    return fail(format!("El perfil solo conserva identificadores en {key}."));
                }
            }
            entry.insert(key.into(), value.clone());
        }
        output.push(Value::Object(entry));
    }
    Ok(
        json!({"version": 1, "strategy": choice(map, "strategy", "Auto", &STRATEGIES)?, "agents": output}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adapters::{Adapter, Launch, Model};
    use std::sync::Arc;

    struct Fixture;
    impl Adapter for Fixture {
        fn kind(&self) -> &str {
            "fixture"
        }
        fn configure(&self, _: &AgentSpec, _: &Report, _: Option<&Model>) -> Result<Launch> {
            Ok(Launch::default())
        }
    }

    fn fixture_report(_: &str, _: &Path) -> Report {
        Report {
            kind: "fixture".into(),
            version: Some("1.0.0".into()),
            auth: "authenticated".into(),
            permissions: vec!["Default".into(), "Bypass".into()],
            strict_read_only: true,
            ..Report::default()
        }
    }

    struct Env {
        _dir: TempDir,
        cwd: String,
        context: Context,
        adapters: Registry,
    }

    /// Directorio temporal mínimo (evita una dependencia solo para pruebas).
    pub struct TempDir(pub PathBuf);
    impl TempDir {
        pub fn new(tag: &str) -> Self {
            let unique = format!(
                "acc-test-{tag}-{}-{:?}",
                std::process::id(),
                std::time::Instant::now()
            );
            let digest: String = Sha256::digest(unique.as_bytes())
                .iter()
                .take(6)
                .map(|b| format!("{b:02x}"))
                .collect();
            let path = std::env::temp_dir().join(format!("acc-test-{tag}-{digest}"));
            std::fs::create_dir_all(&path).unwrap();
            Self(resolve(&path).unwrap())
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn env(tag: &str) -> Env {
        let dir = TempDir::new(tag);
        let cwd = dir.0.display().to_string();
        let context = Context {
            herdr: json!({"client": "test"}),
            caller: Caller {
                pane_id: "caller".into(),
                workspace_id: "w".into(),
                tab_id: "t".into(),
                cwd: cwd.clone(),
            },
            layout: json!({"panes": [
                {"pane_id": "caller", "rect": {"width": 160, "height": 52}},
                {"pane_id": "foreign", "rect": {"width": 250, "height": 50}}]}),
            herdr_kinds: vec!["fixture".into()],
            live_agents: vec![],
        };
        let mut adapters: Registry = BTreeMap::new();
        adapters.insert("fixture".into(), Arc::new(Fixture));
        Env {
            _dir: dir,
            cwd,
            context,
            adapters,
        }
    }

    fn agent(name: &str, extra: Value) -> Value {
        let mut base = json!({"harness": "fixture", "name": name, "task": format!("Encargo {name}\nSegunda línea.")});
        for (k, v) in extra.as_object().unwrap() {
            base[k] = v.clone();
        }
        base
    }

    fn no_git(_: &str) -> Result<Option<GitInfo>> {
        Ok(None)
    }

    fn run(env: &Env, agents: Vec<Value>, fields: Value) -> Result<Plan> {
        let mut raw = json!({"agents": agents});
        for (k, v) in fields.as_object().unwrap() {
            raw[k] = v.clone();
        }
        plan(&raw, &env.context, &env.adapters, &fixture_report, &no_git)
    }

    #[test]
    fn two_readers_and_isolated_layout() {
        let e = env("readers");
        let result = run(
            &e,
            vec![agent("first", json!({})), agent("second", json!({}))],
            json!({}),
        )
        .unwrap();
        assert_eq!(result.strategy, "Parallel");
        assert_eq!(result.geometry.keys().collect::<Vec<_>>(), ["caller"]);
        let layout =
            json!({"panes": [{"pane_id": "foreign", "rect": {"width": 250, "height": 50}}]});
        assert_eq!(capacity(&layout, "caller", false), 0);
    }

    #[test]
    fn conflicts_are_serialized_or_rejected() {
        let e = env("conflicts");
        let agents = vec![
            agent("first", json!({"mode": "Build"})),
            agent("second", json!({})),
        ];
        assert_eq!(
            run(&e, agents.clone(), json!({})).unwrap().agents[1].depends_on,
            ["first"]
        );
        assert!(run(&e, agents, json!({"strategy": "Parallel"}))
            .unwrap_err()
            .message
            .contains("comparten"));
        let scoped = vec![
            agent("first", json!({"mode": "Build", "scope": ["back"]})),
            agent("second", json!({"scope": ["front"]})),
        ];
        assert_eq!(run(&e, scoped, json!({})).unwrap().strategy, "Parallel");
    }

    #[test]
    fn writers_in_two_subdirectories_of_one_repo() {
        let e = env("repo");
        for d in ["front", "back"] {
            std::fs::create_dir_all(Path::new(&e.cwd).join(d)).unwrap();
        }
        let root = e.cwd.clone();
        let probe = move |_: &str| -> Result<Option<GitInfo>> {
            Ok(Some(GitInfo {
                root: root.clone(),
                head: Some("abc".into()),
                dirty: false,
                ..GitInfo::default()
            }))
        };
        let first = agent(
            "first",
            json!({"mode": "Build", "cwd": format!("{}/front", e.cwd)}),
        );
        let second = agent(
            "second",
            json!({"mode": "Build", "cwd": format!("{}/back", e.cwd)}),
        );
        let raw = json!({"agents": [first, second]});
        assert_eq!(
            plan(&raw, &e.context, &e.adapters, &fixture_report, &probe)
                .unwrap()
                .strategy,
            "Sequential"
        );
    }

    #[test]
    fn dependencies_and_pipeline() {
        let e = env("pipeline");
        let first = agent("first", json!({"deliverable": "informe"}));
        let second = agent("second", json!({"deliverable": "revisión"}));
        assert_eq!(
            run(
                &e,
                vec![first.clone(), second.clone()],
                json!({"strategy": "Pipeline"})
            )
            .unwrap()
            .agents[1]
                .depends_on,
            ["first"]
        );
        let mut dependent = first.clone();
        dependent["depends_on"] = json!(["second"]);
        assert_eq!(
            run(
                &e,
                vec![second.clone(), dependent.clone()],
                json!({"strategy": "Collaborative"})
            )
            .unwrap()
            .strategy,
            "Collaborative"
        );
        let mut cyclic = second.clone();
        cyclic["depends_on"] = json!(["first"]);
        assert!(run(&e, vec![dependent, cyclic], json!({}))
            .unwrap_err()
            .message
            .contains("circular"));
        assert!(run(
            &e,
            vec![first, agent("second", json!({}))],
            json!({"strategy": "Pipeline"})
        )
        .unwrap_err()
        .message
        .contains("entregable"));
    }

    #[test]
    fn unconfirmed_or_dirty_worktree() {
        let e = env("worktree");
        let root = e.cwd.clone();
        let probe = move |_: &str| -> Result<Option<GitInfo>> {
            Ok(Some(GitInfo {
                root: root.clone(),
                head: Some("abc".into()),
                dirty: true,
                ..GitInfo::default()
            }))
        };
        let raw = json!({"agents": [agent("first", json!({"isolation": "worktree"}))]});
        assert!(plan(&raw, &e.context, &e.adapters, &fixture_report, &probe)
            .unwrap_err()
            .message
            .contains("cambios locales"));
        let raw = json!({"agents": [agent("first", json!({"isolation": "worktree"}))], "ack_dirty_baseline": true});
        let ok = plan(&raw, &e.context, &e.adapters, &fixture_report, &probe).unwrap();
        assert!(ok.agents[0].git.as_ref().unwrap().dirty);
    }

    #[test]
    fn bypass_scope_repeated_names_and_plan_approximation() {
        let mut e = env("guards");
        let msg = |r: Result<Plan>| r.unwrap_err().message;
        assert!(msg(run(
            &e,
            vec![agent(
                "first",
                json!({"mode": "Build", "permission": "Bypass"})
            )],
            json!({})
        ))
        .contains("autorización separada"));
        assert!(msg(run(
            &e,
            vec![agent("first", json!({"strict_read_only": false}))],
            json!({})
        ))
        .contains("limitaciones"));
        assert!(msg(run(
            &e,
            vec![agent("first", json!({"scope": ["../outside"]}))],
            json!({})
        ))
        .contains("dentro"));
        assert!(msg(run(
            &e,
            vec![agent("first", json!({})), agent("first", json!({}))],
            json!({})
        ))
        .contains("únicos"));
        e.context.live_agents = vec![json!({"agent_name": "first"})];
        assert!(msg(run(&e, vec![agent("first", json!({}))], json!({}))).contains("activo"));
    }

    #[test]
    fn confirmation_is_bound_to_edits() {
        let e = env("confirm");
        let first = run(&e, vec![agent("first", json!({}))], json!({})).unwrap();
        let second = run(
            &e,
            vec![agent("first", json!({"task": "Edited"}))],
            json!({}),
        )
        .unwrap();
        assert_ne!(first.confirmation, second.confirmation);
        let again = run(&e, vec![agent("first", json!({}))], json!({})).unwrap();
        assert_eq!(first.confirmation, again.confirmation);
    }

    #[test]
    fn profile_drops_authorization_and_task() {
        let e = env("profile");
        let values = profile(
            &json!({"agents": [agent("first", json!({"cwd": e.cwd, "allow_unknown_auth": true,
            "confirm_bypass": true, "model": "provider/model"}))], "objective": "privado"}),
        )
        .unwrap();
        assert_eq!(
            values["agents"],
            json!([{"name": "first", "harness": "fixture", "model": "provider/model"}])
        );
        assert!(values.get("objective").is_none());
    }

    #[test]
    fn layout_prefers_largest_pane() {
        let rects = BTreeMap::from([("a".to_owned(), (160, 52)), ("b".to_owned(), (80, 52))]);
        let (pane, direction, _, _) = layout_split(&rects, false).unwrap();
        assert_eq!((pane.as_str(), direction.as_str()), ("a", "right"));
        assert!(
            capacity(
                &json!({"panes": [{"pane_id": "c", "rect": {"width": 160, "height": 52}}]}),
                "c",
                false
            ) >= 2
        );
    }
}
