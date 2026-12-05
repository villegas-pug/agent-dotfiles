from dataclasses import asdict
import json
from pathlib import Path
from subprocess import CompletedProcess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

from adapters import Adapter, Codex, Launch, OpenCode, console_access, model, open_code_response, strict_rules
from orchestrate import advance, agent_action, line_keys, result_from_screen, start
from planner import capacity, plan, profile
from runtime import Herdr, OrchestrationError


class FakeAdapter(Adapter):
    kind = "fixture"
    strict_read_only = True

    def discover(self, cwd):
        return {"version": "1.0.0", "auth": "authenticated", "models": [], "agents": [],
                "permissions": ["Default", "Bypass"], "strict_read_only": True}


class FakeHerdr:
    def __init__(self):
        self.prompts = []
        self.status = "idle"
        self.fail_dispatch = False
        self.sequence = 1
        self.screen = "Texto viejo que no es evidencia."

    def occupant(self, name):
        return {"agent": "fixture", "pane_id": "p1", "cwd": self.cwd, "terminal_id": "term",
                "state_change_seq": self.sequence, "completion_seq": self.sequence, "agent_status": self.status}

    def read(self, *args):
        return self.screen

    def call(self, group, action, target, *args, **kwargs):
        if (group, action) != ("agent", "prompt"):
            raise AssertionError((group, action))
        self.prompts.append(args[0])
        if self.fail_dispatch:
            raise OrchestrationError("Envío no confirmado.", "agent_prompt_stalled")
        self.sequence += 1
        self.status = "done"
        self.screen += "\nLa revisión concluyó con evidencia documentada.\n"
        return {}


class PlanTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.cwd = str(Path(self.temp.name).resolve())
        self.caller = {"pane_id": "caller", "workspace_id": "w", "tab_id": "t", "cwd": self.cwd}
        self.herdr = {"caller": self.caller, "herdr": {"client": "test"}, "herdr_kinds": ["fixture"],
                      "layout": {"panes": [{"pane_id": "caller", "rect": {"width": 160, "height": 52}},
                                           {"pane_id": "foreign", "rect": {"width": 250, "height": 50}}]},
                      "live_agents": []}
        self.adapters = {"fixture": FakeAdapter()}

    def agent(self, name, **fields):
        return {"harness": "fixture", "name": name, **{"task": f"Encargo {name}\nSegunda línea.", **fields}}

    def plan(self, *agents, **fields):
        return plan({"agents": list(agents), **fields}, self.herdr, self.adapters)

    def test_two_readers_and_isolated_layout(self):
        result = self.plan(self.agent("first"), self.agent("second"))
        self.assertEqual(result["strategy"], "Parallel")
        self.assertEqual(list(result["geometry"]), ["caller"])
        layout = {"panes": [{"pane_id": "foreign", "rect": {"width": 250, "height": 50}}]}
        self.assertEqual(capacity(layout, "caller"), 0)

    def test_conflicts_are_serialized_or_rejected(self):
        agents = self.agent("first", mode="Build"), self.agent("second")
        self.assertEqual(self.plan(*agents)["agents"][1]["depends_on"], ["first"])
        with self.assertRaisesRegex(OrchestrationError, "comparten"):
            self.plan(*agents, strategy="Parallel")
        self.assertEqual(self.plan(self.agent("first", mode="Build", scope=["back"]),
                                   self.agent("second", scope=["front"]))["strategy"], "Parallel")

    def test_writers_in_two_subdirectories_of_one_repo(self):
        for directory in ("front", "back"):
            (Path(self.cwd) / directory).mkdir()
        info = {"root": self.cwd, "head": "abc", "dirty": False}
        with patch("planner.git_info", return_value=info):
            first = self.agent("first", mode="Build", cwd=str(Path(self.cwd) / "front"))
            second = self.agent("second", mode="Build", cwd=str(Path(self.cwd) / "back"))
            self.assertEqual(self.plan(first, second)["strategy"], "Sequential")

    def test_dependencies_and_pipeline(self):
        first = self.agent("first", deliverable="informe")
        second = self.agent("second", deliverable="revisión")
        self.assertEqual(self.plan(first, second, strategy="Pipeline")["agents"][1]["depends_on"], ["first"])
        self.assertEqual(self.plan(second, {**first, "depends_on": ["second"]},
                                   strategy="Collaborative")["strategy"], "Collaborative")
        with self.assertRaisesRegex(OrchestrationError, "circular"):
            self.plan({**first, "depends_on": ["second"]}, {**second, "depends_on": ["first"]})
        with self.assertRaisesRegex(OrchestrationError, "entregable"):
            self.plan(first, self.agent("second"), strategy="Pipeline")

    def test_unconfirmed_or_dirty_worktree(self):
        desired = self.agent("first", isolation="worktree")
        info = {"root": self.cwd, "head": "abc", "dirty": True}
        with patch("planner.git_info", return_value=info):
            with self.assertRaisesRegex(OrchestrationError, "cambios locales"):
                self.plan(desired)
            self.assertEqual(self.plan(desired, ack_dirty_baseline=True)["agents"][0]["git"], info)

    def test_bypass_scope_repeated_names_and_plan_approximation(self):
        with self.assertRaisesRegex(OrchestrationError, "autorización separada"):
            self.plan(self.agent("first", mode="Build", permission="Bypass"))
        with self.assertRaisesRegex(OrchestrationError, "limitaciones"):
            self.plan(self.agent("first", strict_read_only=False))
        with self.assertRaisesRegex(OrchestrationError, "dentro"):
            self.plan(self.agent("first", scope=["../outside"]))
        with self.assertRaisesRegex(OrchestrationError, "únicos"):
            self.plan(self.agent("first"), self.agent("first"))
        self.herdr["live_agents"] = [{"agent_name": "first"}]
        with self.assertRaisesRegex(OrchestrationError, "activo"):
            self.plan(self.agent("first"))

    def test_confirmation_is_bound_to_edits(self):
        first = self.plan(self.agent("first"))
        second = self.plan(self.agent("first", task="Edited"))
        self.assertNotEqual(first["confirmation"], second["confirmation"])

        class FakeContext:
            def context(inner):
                return self.herdr

        with patch("orchestrate.tempfile.mkdtemp") as create:
            with self.assertRaisesRegex(OrchestrationError, "plan cambió"):
                start(FakeContext(), self.adapters, {"agents": [self.agent("first")]}, second["confirmation"])
            create.assert_not_called()

    def test_profile_drops_authorization_and_task(self):
        values = profile({"agents": [self.agent("first", cwd=self.cwd, allow_unknown_auth=True,
                                                confirm_bypass=True, model="provider/model")],
                          "objective": "privado"})
        self.assertEqual(values["agents"], [{"name": "first", "harness": "fixture", "model": "provider/model"}])
        self.assertNotIn("objective", values)


class AdapterTests(unittest.TestCase):
    def test_open_code_strict_projects_narrow_rules(self):
        result = strict_rules([{"action": "*", "resource": "*", "effect": "allow"},
                               {"action": "read", "resource": "private/*", "effect": "deny"},
                               {"action": "edit", "resource": "*", "effect": "allow"}])
        self.assertEqual(result[0], {"action": "*", "resource": "*", "effect": "deny"})
        self.assertFalse(any(rule["action"] in {"edit", "shell"} for rule in result))
        self.assertIn({"action": "read", "resource": "private/*", "effect": "deny"}, result)

    def test_model_and_reasoning_must_be_discovered(self):
        adapter = Codex()
        report = {"version": "1", "auth": "authenticated", "models": [model("codex-model", "Codex", efforts=["high"])],
                  "permissions": ["Manual"], "strict_read_only": False,
                  "_help": "--model --sandbox --ask-for-approval --config"}
        spec = {"model": "codex-model", "effort": "high", "permission": "Manual", "mode": "Build",
                "strict_read_only": False, "allow_unknown_auth": False}
        chosen = adapter.launch(spec, report)
        self.assertIn("workspace-write", chosen.args)
        self.assertIn("on-request", chosen.args)
        self.assertIn('model_reasoning_effort="high"', chosen.args)
        with self.assertRaisesRegex(OrchestrationError, "esfuerzo"):
            adapter.launch({**spec, "effort": "medium"}, report)
        with self.assertRaisesRegex(OrchestrationError, "autenticación"):
            adapter.launch(spec, {**report, "auth": "unknown"})

    def test_open_code_checks_api_location_and_session_rules(self):
        with tempfile.TemporaryDirectory() as cwd:
            ref = {"id": "example", "providerID": "provider", "variant": "medium"}
            launch = Launch(model=ref, agent="plan", rules=strict_rules([]))
            session = {"id": "ses_123", "location": {"directory": cwd}, "agent": "plan", "model": ref,
                       "permissions": launch.rules}
            with patch("adapters.open_api", side_effect=[session, session]) as api:
                self.assertEqual(OpenCode().prepare({"name": "first"}, launch, cwd), "ses_123")
                self.assertEqual(launch.args, ["--session", "ses_123"])
                self.assertEqual(api.call_args_list[0].args[2]["permissions"], launch.rules)
            with patch("adapters.open_api", return_value={**session, "permissions": []}):
                with self.assertRaisesRegex(OrchestrationError, "reglas"):
                    OpenCode().verify({}, launch, cwd, "ses_123")

    def test_outside_herdr_stops_before_call(self):
        with patch.dict("os.environ", {"HERDR_ENV": "0"}):
            with self.assertRaisesRegex(OrchestrationError, "dentro"):
                Herdr()

    def test_host_without_socket_access_stops_preflight(self):
        denied = CompletedProcess([], 1, "", "Error: Custom { kind: PermissionDenied }")
        with patch.dict("os.environ", {"HERDR_ENV": "1"}), patch("runtime.invoke", return_value=denied) as invoke:
            with self.assertRaises(OrchestrationError) as error:
                Herdr().context()
            self.assertEqual(error.exception.code, "herdr_access_denied")
            invoke.assert_called_once_with("herdr", ["status", "--json"], timeout=12)

    def test_open_code_result_excludes_other_turns_and_echo(self):
        marker = "HERDR-RESULT-1"
        user = {"type": "user", "text": "Escribe un informe. " + marker}
        answer = {"type": "assistant", "content": [{"type": "text", "text": "Informe verificado."}]}
        other = {"type": "assistant", "content": [{"type": "text", "text": "Otro turno."}]}
        self.assertEqual(open_code_response([other, {"type": "user", "text": "Siguiente."}, answer, user], marker),
                         "Informe verificado.")
        self.assertIsNone(open_code_response([user, other], marker))

    def test_open_code_free_console_model_does_not_require_registered_connection(self):
        free = {"providerID": "opencode", "cost": [{"input": 0, "output": 0}]}
        self.assertEqual(console_access(free), "free")
        self.assertIsNone(console_access({**free, "providerID": "opencode-go"}))
        self.assertIsNone(console_access({**free, "cost": [{"input": 0, "output": 0.05}]}))
        candidate = model("opencode/test-free", "Modelo gratuito", "opencode", access="free")
        report = {"models": [candidate], "_free_models": {candidate["id"]},
                  "default_model": candidate["id"], "_connected": set()}
        self.assertEqual(OpenCode().authentication({"model": ""}, report, None), "not_required")
        self.assertEqual(OpenCode().authentication({"model": "native"}, report, None), "unknown")


class RunTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name)
        self.herdr = FakeHerdr()
        self.herdr.cwd = str(self.path)
        spec = {"name": "agent-01", "harness": "fixture", "mode": "Plan", "strict_read_only": True,
                "task": "Analiza un archivo.", "scope": [], "depends_on": [], "deliverable": ""}
        self.record = {"pane_id": "p1", "cwd": str(self.path), "status": "Ready", "checkpoints": [],
                       "identity": {"terminal_id": "term", "native_id": None, "native_kind": None}}
        self.state = {"run": str(self.path), "plan": {"strategy": "Parallel", "caller": {},
                      "agents": [spec], "objective": "", "launch": {"agent-01": {"version": "test", **asdict(Launch())}}},
                      "paused": False, "agents": {"agent-01": self.record}}
        self.adapters = {"fixture": FakeAdapter()}

    def advance(self):
        return advance(self.path, self.state, self.herdr, self.adapters, 5000)

    def test_ambiguous_delivery_never_retries(self):
        self.herdr.fail_dispatch = True
        self.advance()
        self.advance()
        self.assertEqual(len(self.herdr.prompts), 1)
        self.assertEqual(self.record["status"], "Unknown")

    def test_ready_is_not_completed_and_evidence_must_be_new(self):
        self.advance()
        self.assertEqual(self.record["status"], "Reviewing")
        self.assertEqual(result_from_screen("old\nnew\n", {"before_lines": list(line_keys("old"))}), "new")
        args = type("Args", (), {"agent": "agent-01"})()
        with patch("orchestrate.input_json", return_value={"evidence": "Texto viejo que no es evidencia.", "summary": "a"}):
            with self.assertRaisesRegex(OrchestrationError, "fragmento nuevo"):
                agent_action("accept", self.herdr, self.state, args, self.adapters["fixture"])
        evidence = "La revisión concluyó con evidencia documentada."
        with patch("orchestrate.input_json", return_value={"evidence": evidence, "summary": "Revisión aceptada"}):
            agent_action("accept", self.herdr, self.state, args, self.adapters["fixture"])
        self.assertEqual(self.record["status"], "Completed")
        self.assertEqual(json.loads((self.path / "state.json").read_text(encoding="utf-8"))["run"], str(self.path))

    def test_pause_and_native_checkpoint_prevent_dispatch(self):
        self.state["paused"] = True
        with self.assertRaisesRegex(OrchestrationError, "pausada"):
            self.advance()
        self.state["paused"] = False
        self.record["checkpoints"] = ["Revisa el modelo."]
        self.advance()
        self.assertEqual(self.record["stage"], "native_check")
        self.assertEqual(self.herdr.prompts, [])


if __name__ == "__main__":
    unittest.main()
