"""Validación de la configuración, dependencias, rutas y reparto de paneles."""

from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
from hashlib import sha256
import json
from pathlib import Path
import re

from runtime import OrchestrationError, check_command_length, git, git_info


NAME = re.compile(r"[a-z][a-z0-9_-]{0,31}\Z")
STRATEGIES = ("Parallel", "Sequential", "Collaborative", "Pipeline", "Auto")
MODES = ("Plan", "Build", "Auto")
PERMISSIONS = ("Default", "Manual", "Auto", "Bypass")
AGENT_FIELDS = {
    "name", "harness", "mode", "permission", "model", "effort", "native_agent", "cwd", "task",
    "scope", "depends_on", "isolation", "strict_read_only", "allow_plan_approximation",
    "allow_unknown_auth", "confirm_bypass", "deliverable",
}
PLAN_FIELDS = {"agents", "objective", "strategy", "allow_compact", "ack_dirty_baseline"}
MAX_AGENTS = 32


def error(message):
    raise OrchestrationError(message)


def text(value, name, optional=True):
    if not isinstance(value, str) or (not optional and not value.strip()):
        error(f"{name} debe ser texto{' no vacío' if not optional else ''}.")
    if any((ord(char) < 32 and char not in "\n\t\r") or 127 <= ord(char) <= 159 for char in value):
        error(f"{name} contiene caracteres de control.")
    return value


def boolean(data, key, default=False):
    value = data.get(key, default)
    if not isinstance(value, bool):
        error(f"{key} debe ser true o false.")
    return value


def strings(data, key):
    value = data.get(key, [])
    if not isinstance(value, list) or not all(isinstance(item, str) and item.strip() for item in value):
        error(f"{key} debe ser una lista de textos no vacíos.")
    return list(dict.fromkeys(value))


def choice(data, key, default, values):
    value = data.get(key, default)
    if value not in values:
        error(f"{key} debe ser uno de: {', '.join(values)}.")
    return value


def layout_split(rects, compact=False):
    # Favorece celdas de proporción similar a una terminal y divide el panel más grande.
    width_min, height_min = (24, 7) if compact else (55, 13)
    candidates = []
    for pane, (width, height) in rects.items():
        for direction, left, right in (
            ("right", ((width - 1) // 2, height), (width // 2, height)),
            ("down", (width, (height - 1) // 2), (width, height // 2)),
        ):
            if all(w >= width_min and h >= height_min for w, h in (left, right)):
                balance = -abs(left[0] / left[1] - 3.0)
                candidates.append((width * height, balance, pane, direction, left, right))
    if not candidates:
        return None
    _, _, pane, direction, left, right = max(candidates)
    return pane, direction, left, right


def owned_rects(layout, owned):
    return {pane["pane_id"]: (pane["rect"]["width"], pane["rect"]["height"])
            for pane in layout["panes"] if pane["pane_id"] in owned}


def capacity(layout, caller, compact=False):
    rects = owned_rects(layout, {caller})
    for index in range(MAX_AGENTS):
        split = layout_split(rects, compact)
        if not split:
            return index
        pane, _, left, right = split
        rects[pane], rects[f"virtual-{index}"] = left, right
    return MAX_AGENTS


def public_report(report):
    return {key: value for key, value in report.items() if not key.startswith("_")}


def discover_all(adapters, cwd):
    with ThreadPoolExecutor(max_workers=4) as pool:
        reports = pool.map(lambda adapter: adapter.discover(cwd), adapters.values())
        return {report["kind"]: report for report in reports}


def normalize_agent(data, index, default_cwd, objective, known_harnesses):
    if not isinstance(data, dict) or set(data) - AGENT_FIELDS:
        error(f"El agente {index} contiene campos inválidos.")
    name = text(data.get("name") or f"agent-{index:02d}", "name")
    if not NAME.fullmatch(name):
        error(f"Nombre inválido: {name!r}. Usa el patrón de nombres de Herdr.")
    task = text(data.get("task", ""), "task")
    if not task.strip() and not objective.strip():
        error(f"{name}: indica la tarea o un objetivo común.")
    cwd = Path(text(data.get("cwd", default_cwd), "cwd", False))
    if not cwd.is_absolute():
        error(f"{name}: cwd debe ser una ruta absoluta.")
    cwd = cwd.resolve()
    if not cwd.is_dir():
        error(f"{name}: el directorio de trabajo no existe.")
    scope = []
    for entry in strings(data, "scope"):
        relative = Path(text(entry, "scope", False))
        resolved = (cwd / relative).resolve()
        if relative.is_absolute() or not resolved.is_relative_to(cwd):
            error(f"{name}: scope debe contener rutas relativas dentro de cwd.")
        scope.append(str(resolved.relative_to(cwd)))
    mode = choice(data, "mode", "Plan", MODES)
    strict = boolean(data, "strict_read_only", mode == "Plan")
    if strict and mode != "Plan":
        error(f"{name}: solo lectura estricta requiere Plan.")
    if mode == "Plan" and not strict and not boolean(data, "allow_plan_approximation"):
        error(f"{name}: confirma explícitamente las limitaciones del Plan nativo.")
    permission = choice(data, "permission", "Default", PERMISSIONS)
    if permission == "Bypass" and (mode == "Plan" or not boolean(data, "confirm_bypass")):
        error(f"{name}: Bypass requiere autorización separada y no es compatible con Plan.")
    return {
        "name": name, "harness": choice(data, "harness", "", known_harnesses),
        "mode": mode, "permission": permission,
        "model": text(data.get("model", ""), "model"), "effort": text(data.get("effort", ""), "effort"),
        "native_agent": text(data.get("native_agent", ""), "native_agent"),
        "cwd": str(cwd), "task": task, "scope": scope, "depends_on": strings(data, "depends_on"),
        "isolation": choice(data, "isolation", "shared", ("shared", "worktree")),
        "strict_read_only": strict, "allow_plan_approximation": boolean(data, "allow_plan_approximation"),
        "allow_unknown_auth": boolean(data, "allow_unknown_auth"), "confirm_bypass": boolean(data, "confirm_bypass"),
        "deliverable": text(data.get("deliverable", ""), "deliverable"),
    }


def graph(agents):
    by_name = {agent["name"]: agent for agent in agents}
    if len(by_name) != len(agents):
        error("Los nombres de los agentes deben ser únicos.")
    ancestry = {}

    def visit(name, visiting):
        if name in visiting:
            error(f"Hay una dependencia circular que incluye {name}.")
        if name not in by_name:
            error(f"Dependencia inexistente: {name}.")
        if name not in ancestry:
            ancestors = set(by_name[name]["depends_on"])
            for parent in by_name[name]["depends_on"]:
                ancestors.update(visit(parent, visiting | {name}))
            ancestry[name] = ancestors
        return ancestry[name]

    for name in by_name:
        visit(name, set())
    return ancestry


def overlaps(left, right):
    return left.is_relative_to(right) or right.is_relative_to(left)


def may_write(agent):
    return not agent["strict_read_only"]


def can_share_in_parallel(left, right):
    if not (may_write(left) or may_write(right)):
        return True
    if left["isolation"] == "worktree" or right["isolation"] == "worktree":
        return True
    left_root, right_root = Path(left["cwd"]), Path(right["cwd"])
    same_repo = left["git"] and right["git"] and left["git"]["root"] == right["git"]["root"]
    if may_write(left) and may_write(right) and same_repo:
        return False
    if not overlaps(left_root, right_root):
        return True
    if may_write(left) and may_write(right):
        return False
    return not any(overlaps(left_root / a, right_root / b)
                   for a in left["scope"] or ["."] for b in right["scope"] or ["."])


def add_sequence(agents):
    for previous, item in zip(agents, agents[1:]):
        if previous["name"] not in item["depends_on"]:
            item["depends_on"].append(previous["name"])


def verify_worktree(agent, ack_dirty_baseline):
    info = agent["git"]
    if not info or not info["head"]:
        error(f"{agent['name']}: el worktree requiere un repositorio Git con HEAD.")
    if info["dirty"] and not ack_dirty_baseline:
        error(f"{agent['name']}: el worktree parte de HEAD y excluye cambios locales. Confirma esa base o usa ejecución compartida.")
    subpath = Path(agent["cwd"]).relative_to(info["root"])
    if subpath != Path("."):
        result = git(info["root"], "cat-file", "-t", f"{info['head']}:{subpath.as_posix()}")
        if result.returncode or result.stdout.strip() != "tree":
            error(f"{agent['name']}: el directorio no existe en el HEAD del worktree.")


def plan(raw, context, adapters):
    if not isinstance(raw, dict) or set(raw) - PLAN_FIELDS:
        error("La configuración contiene campos desconocidos.")
    items = raw.get("agents")
    if not isinstance(items, list) or not 1 <= len(items) <= MAX_AGENTS:
        error(f"Configura entre 1 y {MAX_AGENTS} agentes.")
    caller = context["caller"]
    compact = boolean(raw, "allow_compact")
    if len(items) > capacity(context["layout"], caller["pane_id"], compact):
        error("No hay espacio suficiente en el panel de origen; reduce la cantidad o amplía la terminal.")
    objective = text(raw.get("objective", ""), "objective")
    agents = [normalize_agent(item, index, caller["cwd"], objective, adapters)
              for index, item in enumerate(items, 1)]
    unsupported = {agent["harness"] for agent in agents} - set(context["herdr_kinds"])
    if unsupported:
        error("La versión de Herdr no anuncia estos arneses: " + ", ".join(sorted(unsupported)) + ".")
    live = {item.get("agent_name") or item.get("name") for item in context["live_agents"]}
    if live.intersection(item["name"] for item in agents):
        error("Un nombre solicitado ya pertenece a un agente activo en Herdr.")
    ancestry = graph(agents)
    if len(agents) > 1 and not all(agent["task"].strip() for agent in agents):
        error("Para varios agentes, describe el encargo o rol específico de cada uno.")
    if len(agents) > 1 and len({agent["task"].strip() for agent in agents}) != len(agents):
        error("Dos agentes tienen el mismo encargo. Separa responsabilidades o delimita la revisión.")
    ack_dirty_baseline = boolean(raw, "ack_dirty_baseline")
    for item in agents:
        item["git"] = git_info(item["cwd"])
        if item["isolation"] == "worktree":
            verify_worktree(item, ack_dirty_baseline)
    strategy = choice(raw, "strategy", "Auto", STRATEGIES)
    independent = not any(ancestry.values())
    pairs = [(left, right) for index, left in enumerate(agents) for right in agents[index + 1:]
             if right["name"] not in ancestry[left["name"]] and left["name"] not in ancestry[right["name"]]]
    conflicts = [(left["name"], right["name"]) for left, right in pairs if not can_share_in_parallel(left, right)]
    if strategy == "Auto":
        strategy = "Parallel" if independent and not conflicts else "Sequential"
    if strategy in {"Sequential", "Pipeline"}:
        # Conserva dependencias explícitas al ordenar una estrategia seleccionada por el usuario.
        if raw.get("strategy", "Auto") == "Auto":
            agents.sort(key=lambda item: len(ancestry[item["name"]]))
        if strategy == "Pipeline" and not all(item["deliverable"].strip() for item in agents):
            error("Pipeline requiere un entregable por fase.")
        add_sequence(agents)
        graph(agents)
    if strategy == "Parallel" and not independent:
        error("Parallel requiere agentes sin dependencias. Usa Collaborative, Pipeline o Sequential.")
    if strategy in {"Parallel", "Collaborative"} and conflicts:
        left, right = conflicts[0]
        error(f"{left} y {right} comparten un ámbito con escrituras. Separa rutas, usa worktrees o agrega una dependencia.")

    def find_launch(item):
        adapter = adapters[item["harness"]]
        report = adapter.discover(item["cwd"])
        if item["native_agent"] and not any(agent["id"] == item["native_agent"] for agent in report["agents"]):
            error(f"{item['name']}: agente nativo no descubierto.")
        launch = adapter.launch(item, report)
        check_command_length(["herdr", "agent", "prompt", item["name"], objective + item["task"], "--wait"] + ["x" * 1024])
        selected = next((model for model in report["models"] if model["id"] == item["model"]), None)
        return launch, {"version": report["version"], "auth": adapter.authentication(item, report, selected)}

    with ThreadPoolExecutor(max_workers=4) as pool:
        launches = list(pool.map(find_launch, agents))
    result = {"agents": agents, "objective": objective, "strategy": strategy, "allow_compact": compact,
              "ack_dirty_baseline": ack_dirty_baseline, "caller": caller, "herdr": context["herdr"],
              "geometry": owned_rects(context["layout"], {caller["pane_id"]}),
              "verification": {item["name"]: verified for item, (_, verified) in zip(agents, launches)},
              "launch": {item["name"]: asdict(launch) for item, (launch, _) in zip(agents, launches)}}
    result["confirmation"] = sha256(json.dumps(result, sort_keys=True).encode("utf-8")).hexdigest()
    return result


def profile(data):
    if not isinstance(data, dict) or not isinstance(data.get("agents"), list) or not data["agents"]:
        error("Se requiere una configuración con agentes.")
    choices = ("name", "harness", "mode", "permission", "model", "effort", "native_agent",
               "isolation", "strict_read_only")
    output = []
    for agent in data["agents"]:
        if not isinstance(agent, dict):
            error("Agente inválido.")
        entry = {key: agent[key] for key in choices if key in agent}
        for key, value in entry.items():
            if key == "strict_read_only":
                boolean(entry, key)
            elif not re.fullmatch(r"[A-Za-z0-9_.:/-]{0,180}", text(value, key)):
                error(f"El perfil solo conserva identificadores en {key}.")
        output.append(entry)
    return {"version": 1, "strategy": choice(data, "strategy", "Auto", STRATEGIES), "agents": output}
