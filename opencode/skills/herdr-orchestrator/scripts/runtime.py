"""Operaciones locales y contrato de transporte con Herdr."""

import base64
import json
import os
from pathlib import Path
import re
import shutil
import subprocess


class OrchestrationError(Exception):
    def __init__(self, message, code="invalid"):
        super().__init__(message)
        self.code = code


def same_path(left, right):
    return bool(left and right) and Path(left).resolve() == Path(right).resolve()


def executable(name):
    if os.name != "nt":
        return shutil.which(name)
    for suffix in (".exe", ".com"):
        if found := shutil.which(name + suffix):
            return found
    if shutil.which("pwsh.exe"):
        for directory in os.get_exec_path():
            candidate = Path(directory) / (name + ".ps1")
            if candidate.is_file():
                return str(candidate)
    return None


def invoke(name, args, cwd=None, timeout=12, env=None):
    path = executable(name)
    if not path:
        raise OrchestrationError(f"No se encuentra un ejecutable compatible de {name}.", "not_installed")
    command = [path, *args]
    environment = dict(os.environ if env is None else env)
    if path.lower().endswith(".ps1"):
        # Pasar argumentos como datos evita que cmd.exe interprete el directorio o el JSON.
        script = """
        $spec = ConvertFrom-Json -InputObject $env:HERDR_ORCHESTRATOR_ARGV
        Remove-Item Env:HERDR_ORCHESTRATOR_ARGV
        [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
        $nativeArgs = [string[]]$spec.args
        & $spec.path @nativeArgs
        exit $LASTEXITCODE
        """
        encoded = base64.b64encode(script.encode("utf-16-le")).decode("ascii")
        environment["HERDR_ORCHESTRATOR_ARGV"] = json.dumps({"path": path, "args": args})
        command = [shutil.which("pwsh.exe"), "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded]
    check_command_length(command)
    try:
        return subprocess.run(
            command, cwd=cwd, env=environment, stdin=subprocess.DEVNULL, capture_output=True,
            encoding="utf-8", errors="replace", timeout=timeout, check=False,
        )
    except subprocess.TimeoutExpired:
        raise OrchestrationError(f"{name} no respondió dentro del plazo.", "timeout") from None
    except OSError:
        raise OrchestrationError(f"No se pudo iniciar {name}.", "launch_error") from None


def check_command_length(args):
    if os.name == "nt":
        size = len(subprocess.list2cmdline(args).encode("utf-16-le")) // 2
        limit = 27_000
    else:
        size = max(len(arg.encode("utf-8")) for arg in args)
        limit = 96_000
    if size > limit:
        raise OrchestrationError("El mensaje supera el límite de transporte; reduce el encargo o el contexto.")


def structured(result, source):
    try:
        return json.loads(result.stdout.lstrip("\ufeff"))
    except (json.JSONDecodeError, AttributeError):
        raise OrchestrationError(f"{source} no devolvió JSON válido.", "invalid_response") from None


class Herdr:
    def __init__(self):
        if os.environ.get("HERDR_ENV") != "1":
            raise OrchestrationError("Este comando requiere ejecutarse dentro de un panel de Herdr.", "outside_herdr")

    def call(self, *args, timeout=12):
        result = invoke("herdr", list(args), timeout=timeout)
        if result.returncode:
            if args[:1] == ("status",) and "permissiondenied" in result.stderr.lower():
                raise OrchestrationError(
                    "El ejecutor de comandos del anfitrión no puede acceder al servidor de Herdr. "
                    "Verifica el acceso a la sesión desde ese ejecutor o usa otro anfitrión autorizado.",
                    "herdr_access_denied",
                )
            code = "herdr_error"
            for stream in (result.stderr, result.stdout):
                try:
                    reported = json.loads(stream).get("error", {}).get("code")
                except (ValueError, AttributeError):
                    continue
                if isinstance(reported, str) and re.fullmatch(r"[a-z_]+", reported):
                    code = reported
                    break
            raise OrchestrationError(f"Herdr: {' '.join(args[:2])} ({code}).", code)
        response = structured(result, "Herdr")
        return response.get("result", response)

    def context(self):
        status = self.call("status", "--json")
        server = status.get("server", {})
        if not (server.get("running") and server.get("compatible") and server.get("endpoint_compatible")):
            raise OrchestrationError("Herdr no tiene un servidor activo y compatible.")
        pane = self.call("pane", "current", "--current")["pane"]
        layout = self.call("pane", "layout", "--pane", pane["pane_id"])["layout"]
        if layout.get("zoomed"):
            raise OrchestrationError("La pestaña está ampliada. Restablece su distribución antes de configurar paneles.")
        agents = self.call("agent", "list")["agents"]
        help_result = invoke("herdr", ["agent", "start", "--help"])
        kinds = re.search(r"\[possible values:\s*([a-z0-9_, -]+)\]", help_result.stdout)
        if help_result.returncode or not kinds:
            raise OrchestrationError("Herdr no anuncia los tipos compatibles con el lanzamiento interactivo.")
        return {
            "herdr": {"client": status["client"]["version"], "server": server["version"],
                      "session": server.get("session"), "protocol": server.get("protocol")},
            "caller": {key: pane[key] for key in ("pane_id", "tab_id", "workspace_id", "cwd")},
            "layout": layout,
            "herdr_kinds": [name.strip() for name in kinds[1].split(",")],
            "live_agents": [
                {key: agent[key] for key in ("name", "agent_name", "agent", "agent_status", "pane_id", "tab_id")
                 if key in agent}
                for agent in agents
            ],
        }

    def occupant(self, pane_id):
        return self.call("agent", "get", pane_id)["agent"]

    def read(self, pane_id, source, lines):
        result = invoke("herdr", ["agent", "read", pane_id, "--source", source,
                                  "--lines", str(lines), "--format", "text"])
        if result.returncode:
            raise OrchestrationError("No se pudo leer el panel delegado.", "read_failed")
        return result.stdout


def git_info(cwd):
    if not executable("git"):
        return None
    result = git(cwd, "rev-parse", "--show-toplevel", "--absolute-git-dir")
    if result.returncode:
        return None
    root, git_dir = result.stdout.strip().splitlines()
    head = git(root, "rev-parse", "--verify", "HEAD")
    branch = git(root, "branch", "--show-current")
    status = git(root, "status", "--porcelain=v1", "--untracked-files=normal")
    if status.returncode or branch.returncode:
        raise OrchestrationError("No se pudo verificar el estado de Git.")
    return {"root": str(Path(root).resolve()), "git_dir": git_dir,
            "head": head.stdout.strip() if not head.returncode else None,
            "branch": branch.stdout.strip() or None, "dirty": bool(status.stdout.strip())}


def git(cwd, *args, timeout=12):
    return invoke("git", list(args), cwd=cwd, timeout=timeout, env={**os.environ, "GIT_OPTIONAL_LOCKS": "0"})
