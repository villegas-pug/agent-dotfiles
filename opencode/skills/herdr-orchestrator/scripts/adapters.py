"""Adaptadores de lanzamiento interactivo y descubrimiento por arnés."""

from dataclasses import dataclass, field
from fnmatch import fnmatchcase
from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path
from queue import Empty, Queue
import re
import subprocess
from threading import Thread
from time import monotonic
from urllib.parse import quote, urlencode

from runtime import OrchestrationError, executable, invoke, same_path, structured


@dataclass
class Launch:
    args: list[str] = field(default_factory=list)
    model: dict | None = None
    agent: str | None = None
    rules: list[dict] | None = None
    checkpoints: list[str] = field(default_factory=list)


def model(id_, label, provider=None, efforts=(), access=None):
    return {"id": id_, "label": label, "provider": provider, "efforts": list(efforts), "access": access}


def result_json(command, args, cwd):
    result = invoke(command, args, cwd)
    if result.returncode:
        raise OrchestrationError(f"{command} no aceptó la consulta solicitada.", "native_error")
    return structured(result, command)


class Adapter:
    kind = ""
    command = ""
    strict_read_only = False
    permissions = ("Default",)
    native_picker = None

    def discover(self, cwd):
        report = {"kind": self.kind, "auth": "not_installed", "version": None, "models": [],
                  "providers": [], "agents": [], "permissions": [], "strict_read_only": False,
                  "native_picker": None, "notes": [], "_help": ""}
        if not executable(self.command):
            return report
        report["auth"] = "unknown"
        try:
            version = invoke(self.command, ["--version"], cwd)
            report["version"] = next(iter(re.findall(r"\d+\.\d+\.\d+(?:[-+][\w.]+)?", version.stdout)), None)
            help_result = invoke(self.command, ["--help"], cwd)
            if help_result.returncode or not report["version"]:
                raise OrchestrationError("No se pudieron verificar las opciones del CLI.")
            report["_help"] = help_result.stdout
            report["permissions"] = list(self.permission_choices(help_result.stdout))
            report["strict_read_only"] = self.strict_read_only
            report["native_picker"] = self.native_picker
            self.catalog(report, cwd)
        except (OrchestrationError, KeyError, TypeError, ValueError, AttributeError):
            report["notes"].append("El descubrimiento nativo está incompleto; verifica las opciones pendientes en el panel.")
        return report

    def permission_choices(self, help_text):
        return self.permissions

    def catalog(self, report, cwd):
        pass

    def launch(self, spec, report):
        if not report["version"] or spec["permission"] not in report["permissions"]:
            raise OrchestrationError(f"{self.kind}: versión o política de permisos sin verificar.")
        if spec["strict_read_only"] and not report["strict_read_only"]:
            raise OrchestrationError(f"{self.kind}: solo lectura estricta no verificada; cambia de arnés o edita el requisito.")
        selected = next((item for item in report["models"] if item["id"] == spec["model"]), None)
        if spec["model"] == "native":
            if not report["native_picker"] or spec["effort"]:
                raise OrchestrationError(f"{self.kind}: completa modelo y esfuerzo en el selector nativo.")
        elif spec["model"] and not selected:
            raise OrchestrationError(f"{self.kind}: el modelo solicitado no figura en el catálogo efectivo.")
        if spec["effort"] and (not selected or spec["effort"] not in selected["efforts"]):
            raise OrchestrationError(f"{self.kind}: el esfuerzo solicitado no figura para ese modelo.")
        auth = self.authentication(spec, report, selected)
        if auth not in {"authenticated", "not_required"} and not (auth == "unknown" and spec["allow_unknown_auth"]):
            raise OrchestrationError(f"{self.kind}: autenticación {auth}; se requiere resolverla antes del lanzamiento.")
        launch = self.configure(spec, report, selected)
        if spec["model"] == "native":
            launch.checkpoints.append(report["native_picker"])
        return launch

    def authentication(self, spec, report, selected):
        return report["auth"]

    def configure(self, spec, report, selected):
        return Launch()

    def prepare(self, spec, launch, cwd):
        return None

    def verify(self, spec, launch, cwd, native_id):
        pass

    def response(self, cwd, native_id, marker):
        return None


def open_api(cwd, path, body=None, location=False):
    if location:
        path += "?" + urlencode({"location[directory]": str(Path(cwd).resolve())}, quote_via=quote)
    args = ["api", "get" if body is None else "post", path]
    if body is not None:
        args += ["--data", json.dumps(body, ensure_ascii=True, separators=(",", ":"))]
    reply = result_json("opencode", args, cwd)
    if location and not same_path(reply.get("location", {}).get("directory"), cwd):
        raise OrchestrationError("OpenCode respondió con un catálogo de otra ubicación.")
    return reply["data"]


def strict_rules(agent_rules):
    # Conserva las restricciones de las acciones de lectura al cerrar todas las demás.
    rules = [{"action": "*", "resource": "*", "effect": "deny"}]
    for action in ("read", "glob", "grep", "question"):
        rules.append({"action": action, "resource": "*", "effect": "ask"})
        for rule in agent_rules:
            pattern = rule["action"].replace("[", "[[]")
            if fnmatchcase(action, pattern):
                rules.append({**rule, "action": action})
    return rules


def console_access(item):
    if item["providerID"] != "opencode":
        return None
    prices = item.get("cost")
    if not isinstance(prices, list) or not prices:
        return None
    for price in prices:
        cache = price.get("cache") or {}
        amounts = (price.get("input"), price.get("output"), cache.get("read", 0), cache.get("write", 0))
        if any(not isinstance(amount, (float, int)) or amount != 0 for amount in amounts):
            return None
    return "free"


def open_code_response(messages, marker):
    matched = False
    answers = []
    for message in reversed(messages):
        if message["type"] == "user":
            if matched:
                break
            matched = marker in message.get("text", "")
        elif matched and message["type"] == "assistant":
            answers.extend(part["text"] for part in message["content"] if part["type"] == "text" and part.get("text"))
    return "\n\n".join(answers) or None


class OpenCode(Adapter):
    kind = command = "opencode"
    strict_read_only = True
    native_picker = "Selecciona modelo y variante en el panel de OpenCode sin guardar un cambio global."

    def catalog(self, report, cwd):
        service = invoke("opencode", ["service", "status"], cwd)
        if service.returncode or not service.stdout.strip().startswith(("http://", "https://")):
            raise OrchestrationError("OpenCode no tiene un servicio activo verificable para consultar.")
        auth = result_json("opencode", ["auth", "list", "--format", "json"], cwd)
        connected = {item["id"] for item in auth if item.get("connections")}
        providers = open_api(cwd, "/api/provider", location=True)
        report["providers"] = [{"id": item["id"], "label": item["name"],
                                "auth": "authenticated" if item["id"] in connected else "unknown"}
                               for item in providers if item.get("activation") != "disabled"]
        report["auth"] = "authenticated" if connected else "unknown"
        free_models = set()
        catalog = open_api(cwd, "/api/model", location=True)
        for item in catalog:
            if not item.get("enabled") or item["status"] == "deprecated":
                continue
            key = f"{item['providerID']}/{item['id']}"
            access = console_access(item)
            report["models"].append(model(key, item["name"], item["providerID"],
                                          [variant["id"] for variant in item["variants"]], access))
            if access == "free":
                free_models.add(key)
        default = open_api(cwd, "/api/model/default", location=True)
        report["default_model"] = f"{default['providerID']}/{default['id']}" if default else None
        agents = open_api(cwd, "/api/agent", location=True)
        report["agents"] = [{"id": item["id"], "label": item["name"]} for item in agents
                            if not item["hidden"] and item["mode"] in {"primary", "all"}]
        report["_rules"] = {item["id"]: item["permissions"] for item in agents}
        report["_connected"] = connected
        report["_free_models"] = free_models
        if report["auth"] == "unknown" and free_models:
            report["notes"].append("El catálogo gratuito puede funcionar sin una conexión registrada.")
        report["notes"].append("Los importes del catálogo no prueban cobertura del plan; el acceso facturable no se clasifica.")

    def authentication(self, spec, report, selected):
        if not spec["model"]:
            selected = next((item for item in report["models"] if item["id"] == report.get("default_model")), None)
        if selected and selected["provider"] in report.get("_connected", set()):
            return "authenticated"
        if selected and selected["id"] in report.get("_free_models", set()):
            return "not_required"
        return "unknown"

    def configure(self, spec, report, selected):
        agent = spec["native_agent"] or ("plan" if spec["mode"] == "Plan" else "build")
        if "--session" not in report["_help"] or agent not in {item["id"] for item in report["agents"]}:
            raise OrchestrationError("OpenCode: no se pudo verificar el arranque de una sesión identificable con ese agente.")
        if spec["mode"] == "Plan" and agent != "plan" and not spec["strict_read_only"]:
            raise OrchestrationError("OpenCode: el agente personalizado en Plan requiere solo lectura estricta.")
        if spec["strict_read_only"] and spec["model"] == "native":
            raise OrchestrationError("OpenCode: para solo lectura elige un modelo verificable o el default.")
        if not spec["model"]:
            selected = next((item for item in report["models"] if item["id"] == report["default_model"]), None)
            if not selected:
                raise OrchestrationError("OpenCode: no se pudo verificar el modelo predeterminado de la ubicación.")
        ref = None
        if selected:
            provider = selected["provider"]
            ref = {"id": selected["id"].removeprefix(provider + "/"), "providerID": provider}
            if spec["effort"]:
                ref["variant"] = spec["effort"]
        rules = strict_rules(report["_rules"][agent]) if spec["strict_read_only"] else None
        return Launch(model=ref, agent=agent, rules=rules)

    def prepare(self, spec, launch, cwd):
        body = {"title": f"Herdr / {spec['name']}", "location": {"directory": str(Path(cwd).resolve())},
                "agent": launch.agent}
        if launch.model:
            body["model"] = launch.model
        if launch.rules:
            body["permissions"] = launch.rules
        session = open_api(cwd, "/api/session", body)
        native_id = session["id"]
        self.verify(spec, launch, cwd, native_id)
        launch.args += ["--session", native_id]
        return native_id

    def verify(self, spec, launch, cwd, native_id):
        if not native_id or not re.fullmatch(r"ses[a-zA-Z0-9_]+", native_id):
            raise OrchestrationError("OpenCode: no hay un ID de sesión válido.")
        session = open_api(cwd, f"/api/session/{native_id}")
        if (session["id"] != native_id or session.get("agent") != launch.agent
                or not same_path(session.get("location", {}).get("directory"), cwd)
                or (launch.rules is not None and session.get("permissions") != launch.rules)):
            raise OrchestrationError("OpenCode: la sesión no conserva el agente, la ubicación o las reglas acordadas.")
        if launch.model and any(session.get("model", {}).get(key) != value for key, value in launch.model.items()):
            raise OrchestrationError("OpenCode: el modelo o variante efectivos no coinciden.")

    def response(self, cwd, native_id, marker):
        if not native_id or not re.fullmatch(r"ses[a-zA-Z0-9_]+", native_id):
            return None
        messages = open_api(cwd, f"/api/session/{native_id}/message?limit=50&order=desc")
        return open_code_response(messages, marker)


def codex_models(cwd):
    path = executable("codex")
    if not path or path.lower().endswith(".ps1"):
        raise OrchestrationError("Codex: el catálogo por stdio requiere el ejecutable nativo.")
    # La consulta no crea hilos, no ejecuta inferencia ni escucha en red.
    with subprocess.Popen([path, "app-server", "--listen", "stdio://"], cwd=cwd,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          text=True, encoding="utf-8", errors="replace") as process:
        messages = Queue()

        def receive():
            for line in process.stdout:
                messages.put(line)
            messages.put(None)

        reader = Thread(target=receive, daemon=True)
        reader.start()
        deadline = monotonic() + 15

        def send(method, params, id_=None):
            message = {"method": method, "params": params}
            if id_ is not None:
                message["id"] = id_
            process.stdin.write(json.dumps(message) + "\n")
            process.stdin.flush()
            if id_ is None:
                return None
            while monotonic() < deadline:
                line = messages.get(timeout=max(0, deadline - monotonic()))
                if line is None:
                    break
                reply = json.loads(line)
                if reply.get("id") == id_:
                    if "result" in reply:
                        return reply["result"]
                    break
            raise OrchestrationError("El catálogo de Codex no respondió.")

        try:
            send("initialize", {"clientInfo": {"name": "herdr-orchestrator", "version": "0.1.0"}}, 1)
            send("initialized", {})
            output, cursor = [], None
            for id_ in range(2, 52):
                page = send("model/list", {"cursor": cursor, "limit": 100, "includeHidden": False}, id_)
                output.extend(page["data"])
                cursor = page.get("nextCursor")
                if not cursor:
                    return output
            raise OrchestrationError("Se excedió el máximo de páginas del catálogo de Codex.")
        except (OSError, Empty) as error:
            raise OrchestrationError("No se pudo completar el catálogo de Codex.") from error
        finally:
            if process.poll() is None:
                process.terminate()
            process.wait(timeout=5)
            reader.join(timeout=1)


class Codex(Adapter):
    kind = command = "codex"
    native_picker = "Usa /model en el panel de Codex y confirma el modelo y esfuerzo de esta sesión."

    def permission_choices(self, help_text):
        if "--sandbox" not in help_text or "--ask-for-approval" not in help_text:
            return self.permissions
        choices = ["Default", "Manual", "Auto"]
        if "--dangerously-bypass-approvals-and-sandbox" in help_text:
            choices.append("Bypass")
        return choices

    def catalog(self, report, cwd):
        status = invoke("codex", ["login", "status"], cwd)
        text = (status.stdout + "\n" + status.stderr).lower()
        if not status.returncode and "logged in" in text:
            report["auth"] = "authenticated"
        elif "not logged in" in text:
            report["auth"] = "unauthenticated"
        try:
            for item in codex_models(cwd):
                if not item.get("hidden"):
                    report["models"].append(model(item["model"], item["displayName"], None,
                                                  [effort["reasoningEffort"] for effort in item["supportedReasoningEfforts"]]))
        except (OSError, OrchestrationError, subprocess.TimeoutExpired):
            report["notes"].append("model/list no está disponible; usa el selector nativo o el default.")

    def configure(self, spec, report, selected):
        help_text = report["_help"]
        launch = Launch()
        if "--no-alt-screen" in help_text:
            launch.args.append("--no-alt-screen")
        if selected:
            if "--model" not in help_text or not re.fullmatch(r"[A-Za-z0-9_.:/-]+", selected["id"]):
                raise OrchestrationError("Codex: no se pudo verificar el argumento del modelo.")
            launch.args += ["--model", selected["id"]]
        if spec["effort"]:
            launch.args += ["-c", f"model_reasoning_effort={json.dumps(spec['effort'])}"]
        permission = spec["permission"]
        if permission == "Bypass":
            launch.args.append("--dangerously-bypass-approvals-and-sandbox")
        elif permission != "Default" or spec["mode"] == "Plan":
            sandbox = "read-only" if spec["mode"] == "Plan" else "workspace-write"
            approval = "never" if sandbox == "read-only" or permission == "Auto" else "on-request"
            if not all(flag in help_text for flag in ("--sandbox", "--ask-for-approval")):
                raise OrchestrationError("Codex: no se pueden aplicar los permisos solicitados.")
            if spec["mode"] == "Plan" and permission == "Manual":
                raise OrchestrationError("Codex: Plan usa un sandbox read-only sin escaladas; elige Default o Auto.")
            launch.args += ["--sandbox", sandbox, "--ask-for-approval", approval]
            if approval == "on-request" and "--config" in help_text:
                launch.args += ["-c", 'approvals_reviewer="user"']
        if spec["mode"] == "Plan":
            launch.checkpoints.append("Activa /plan en el panel y comprueba el sandbox y la política en /status.")
        return launch


class Claude(Adapter):
    kind = command = "claude"
    native_picker = "Usa /model en el panel de Claude; confirma el modelo y esfuerzo de sesión sin fijar un default persistente."

    def permission_choices(self, help_text):
        if "--permission-mode" not in help_text:
            return self.permissions
        choices = ["Default", *[label for label, flag in (("Manual", "manual"), ("Auto", "auto"))
                                if f'"{flag}"' in help_text]]
        if "--dangerously-skip-permissions" in help_text:
            choices.append("Bypass")
        return choices

    def catalog(self, report, cwd):
        status = invoke("claude", ["auth", "status", "--json"], cwd)
        logged_in = structured(status, "Claude").get("loggedIn")
        if isinstance(logged_in, bool):
            report["auth"] = "authenticated" if logged_in else "unauthenticated"
        report["notes"].append("Las familias y el esfuerzo efectivos se consultan en /model, sin una lista fija.")

    def configure(self, spec, report, selected):
        permission = spec["permission"]
        if spec["mode"] == "Plan" and permission != "Default":
            raise OrchestrationError("Claude: Plan ocupa el selector nativo de permisos; elige Default.")
        if spec["mode"] == "Plan":
            if "--permission-mode" not in report["_help"] or '"plan"' not in report["_help"]:
                raise OrchestrationError("Claude: esta versión no anuncia el modo Plan.")
            return Launch(args=["--permission-mode", "plan"])
        if permission == "Bypass":
            return Launch(args=["--dangerously-skip-permissions"])
        args = [] if permission == "Default" else ["--permission-mode", permission.lower()]
        return Launch(args=args)


class Kimi(Adapter):
    kind = command = "kimi"
    native_picker = "Usa /model en el panel de Kimi para confirmar el modelo de la sesión."

    def catalog(self, report, cwd):
        data = result_json("kimi", ["provider", "list", "--json"], cwd)
        report["providers"] = [{"id": key, "label": key, "auth": "unknown"} for key in data["providers"]]
        for alias, item in data["models"].items():
            report["models"].append(model(alias, item.get("displayName") or alias, item.get("provider"),
                                          item.get("supportEfforts") or []))
        report["notes"].append("Alias configurados, con acceso sin confirmar. Ask When Needed permite acciones "
                               "rutinarias automáticas y no equivale a aprobación manual.")

    def configure(self, spec, report, selected):
        launch = Launch()
        if selected:
            if "--model" not in report["_help"] or not re.fullmatch(r"[A-Za-z0-9_.:/-]+", selected["id"]):
                raise OrchestrationError("Kimi: el alias no es compatible con este CLI.")
            launch.args += ["--model", selected["id"]]
        if spec["mode"] == "Plan":
            if "--plan" not in report["_help"]:
                raise OrchestrationError("Kimi: esta versión no admite --plan.")
            launch.args.append("--plan")
        if spec["effort"]:
            launch.checkpoints.append(f"Establece y verifica en el panel el esfuerzo {spec['effort']} antes del encargo.")
        return launch


def registry():
    adapters = {adapter.kind: adapter for adapter in (OpenCode(), Codex(), Claude(), Kimi())}
    directory = Path(__file__).with_name("adapters_local")
    for path in sorted(directory.glob("*.py")):
        if path.name.startswith("_"):
            continue
        module_spec = spec_from_file_location(f"herdr_adapter_{path.stem}", path)
        module = module_from_spec(module_spec)
        module_spec.loader.exec_module(module)
        adapter = module.ADAPTER
        if not isinstance(adapter, Adapter) or not re.fullmatch(r"[a-z][a-z0-9_-]*", adapter.kind) or adapter.kind in adapters:
            raise OrchestrationError(f"Adaptador local inválido o repetido: {path.name}.")
        adapters[adapter.kind] = adapter
    return adapters
