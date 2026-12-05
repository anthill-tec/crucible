"""The bun client's lifecycle and plan verbs answer in the TOON-AXI envelope.

CR-CRU-008/CR-CRU-030 §S1 for `clients/bun-crucible.py`: `register`,
`unregister`, `plan-file`, `cycle-activate`, `cycle-done` and `cr-close` each
print one decodable `axi:` envelope naming its verb, its `ok` and the ids the
board assigned or the error it gave.

In process: `module.main()` runs with the module's `_post`/`_get`/`_patch`
mocked where a test answers the board, and `urllib.request.urlopen` refusing
as an unreachable board does everywhere else, so no socket is opened. The
ingest verbs, which spawn a stand-in `bun`, are
`tests/client/integration/test_bun_crucible_toon_envelope.py`.
"""

import contextlib
import importlib.util
import io
import os
import shutil
import sys
import tempfile
import unittest
import urllib.error
from unittest import mock

from tests.client import client_script
from tests.client.client_fleet_envelope_census_helpers import install_project_limits

SCRIPT_PATH = client_script("bun-crucible.py")

#: What `urlopen` raises when no board listens.
_NO_BOARD = urllib.error.URLError(ConnectionRefusedError(111, "Connection refused"))


def _load_bun_crucible_module():
    spec = importlib.util.spec_from_file_location(
        "bun_crucible_under_test_toon_unit", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run_main(module, argv):
    """Invoke module.main() with sys.argv patched to `argv`. Returns
    (exit_code, stdout, stderr). Only SystemExit is caught."""
    full_argv = ["bun-crucible.py"] + argv
    stdout = io.StringIO()
    stderr = io.StringIO()
    with mock.patch.object(sys, "argv", full_argv), \
            contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
        try:
            module.main()
            code = 0
        except SystemExit as e:
            if e.code is None:
                code = 0
            elif isinstance(e.code, int):
                code = e.code
            else:
                code = 1
    return code, stdout.getvalue(), stderr.getvalue()


def _open_plans_response(plans):
    return {"ok": True, "plans": plans}


def _post_call_for_path(post_mock, path):
    """The first recorded `_post(path, payload)` call matching `path`
    exactly, or None."""
    for call in post_mock.call_args_list:
        args, kwargs = call
        call_path = args[0] if args else kwargs.get("path")
        if call_path == path:
            return call
    return None


class _BaseEnvelopeTest(unittest.TestCase):
    """Shared tmp-project-dir + WORKFLOW_* env isolation."""

    PROJECT_KEY = "test-key-override-me"
    ENV_KEYS = ("WORKFLOW_WAVE", "WORKFLOW_ROLE", "WORKFLOW_CYCLE_ID", "WORKFLOW_CYCLE")

    def setUp(self):
        self.module = _load_bun_crucible_module()
        self.toon = self.module._toon()
        self.tmpdir = tempfile.mkdtemp(prefix="bun-crucible-toon-")
        self.addCleanup(shutil.rmtree, self.tmpdir, True)
        with open(os.path.join(self.tmpdir, ".env"), "w") as f:
            f.write(f"CRUCIBLE_PROJECT_KEY={self.PROJECT_KEY}\n")
        install_project_limits(self.tmpdir)
        patcher = mock.patch.dict(os.environ)
        patcher.start()
        self.addCleanup(patcher.stop)
        for k in self.ENV_KEYS:
            os.environ.pop(k, None)
        transport = mock.patch("urllib.request.urlopen", side_effect=_NO_BOARD)
        transport.start()
        self.addCleanup(transport.stop)

    def _decode_axi(self, stdout_text):
        decoded = self.toon.decode(stdout_text)
        self.assertIn("axi", decoded,
                      f"stdout must decode to a TOON envelope with a top-level "
                      f"'axi' key; got {decoded!r} from stdout={stdout_text!r}")
        return decoded["axi"]


class RegisterUnregisterEnvelopeTest(_BaseEnvelopeTest):
    PROJECT_KEY = "test-key-toon-register"

    def test_register_emits_toon_envelope_and_moves_text_line_to_stderr(self):
        with mock.patch.object(self.module, "_post", return_value={"ok": True}):
            code, out, err = _run_main(self.module, [
                "register", "--agent", "CR-X-1-RED", "--role", "RED",
                "--project-dir", self.tmpdir,
            ])

        self.assertEqual(code, 0)
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "register")
        self.assertIs(axi.get("ok"), True)
        self.assertEqual(axi.get("agent"), "CR-X-1-RED")

        context = axi.get("context")
        self.assertIsInstance(context, dict)
        self.assertEqual(context.get("projectKey"), self.PROJECT_KEY)
        self.assertEqual(context.get("agentId"), "CR-X-1-RED")

        self.assertEqual(axi.get("warnings"), [])

        # The former stdout line is now interactive-only, on stderr.
        legacy_line = "register: ok=True agent=CR-X-1-RED role=RED source=claude-md"
        self.assertIn(legacy_line, err)
        # And it must be GONE from stdout -- stdout is the TOON channel only.
        self.assertNotIn(legacy_line, out)

    def test_register_failure_still_emits_ok_false_envelope(self):
        with mock.patch.object(self.module, "_post",
                                return_value={"ok": False, "error": "boom"}):
            code, out, _err = _run_main(self.module, [
                "register", "--role", "report", "--agent", "CR-X-2-RED", "--project-dir", self.tmpdir,
            ])

        self.assertEqual(code, 1)
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "register")
        self.assertIs(axi.get("ok"), False)

    def test_unregister_emits_toon_envelope_and_moves_text_line_to_stderr(self):
        with mock.patch.object(self.module, "_post", return_value={"ok": True}):
            code, out, err = _run_main(self.module, [
                "unregister", "--agent", "CR-X-1-RED", "--project-dir", self.tmpdir,
            ])

        self.assertEqual(code, 0)
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "unregister")
        self.assertIs(axi.get("ok"), True)
        self.assertEqual(axi.get("agent"), "CR-X-1-RED")
        context = axi.get("context")
        self.assertEqual(context.get("projectKey"), self.PROJECT_KEY)
        self.assertEqual(context.get("agentId"), "CR-X-1-RED")

        legacy_line = "unregister: ok=True agent=CR-X-1-RED"
        self.assertIn(legacy_line, err)
        self.assertNotIn(legacy_line, out)

    def test_unregister_failure_still_emits_ok_false_envelope(self):
        with mock.patch.object(self.module, "_post",
                                return_value={"ok": False, "error": "boom"}):
            code, out, _err = _run_main(self.module, [
                "unregister", "--agent", "CR-X-2-RED", "--project-dir", self.tmpdir,
            ])

        self.assertEqual(code, 1)
        axi = self._decode_axi(out)
        self.assertIs(axi.get("ok"), False)


class PlanFileEnvelopeTest(_BaseEnvelopeTest):
    PROJECT_KEY = "test-key-toon-planfile"

    def test_plan_file_emits_toon_envelope_with_planid_cr_and_cycles_table(self):
        server_resp = {
            "ok": True, "planId": "plan-77", "cr": "CR-X",
            "cycles": [{"label": "a", "id": 101}, {"label": "b", "id": 102}],
        }
        with mock.patch.object(self.module, "_post", return_value=server_resp):
            code, out, err = _run_main(self.module, [
                "plan-file", "--cr", "CR-X",
                "--cycle", "a", "--cycle-kind", "red-green",
                "--cycle", "b", "--cycle-kind", "verify",
                "--agent", "test-agent", "--project-dir", self.tmpdir,
            ])

        self.assertEqual(code, 0)
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "plan-file")
        self.assertIs(axi.get("ok"), True)
        self.assertEqual(axi.get("planId"), "plan-77")
        self.assertEqual(axi.get("cr"), "CR-X")
        # The "never guess ids" contract must hold under TOON (AC 124): the
        # ASSIGNED numeric cycle ids stay machine-readable in the envelope.
        self.assertEqual(
            axi.get("cycles"),
            [{"label": "a", "id": 101}, {"label": "b", "id": 102}],
        )

        context = axi.get("context")
        self.assertEqual(context.get("projectKey"), self.PROJECT_KEY)

        legacy_line = "plan-file: ok=True planId=plan-77 cr=CR-X cycles: a=101 b=102"
        self.assertIn(legacy_line, err)
        self.assertNotIn(legacy_line, out)

    def test_plan_file_attaches_track_context_from_workflow_role(self):
        os.environ["WORKFLOW_ROLE"] = "Track 2"
        server_resp = {"ok": True, "planId": "plan-9", "cr": "CR-Y",
                        "cycles": [{"label": "a", "id": 201}]}
        with mock.patch.object(self.module, "_post", return_value=server_resp):
            code, out, _err = _run_main(self.module, [
                "plan-file", "--cr", "CR-Y",
                "--cycle", "a", "--cycle-kind", "red-green",
                "--agent", "test-agent", "--project-dir", self.tmpdir,
            ])

        self.assertEqual(code, 0)
        axi = self._decode_axi(out)
        context = axi.get("context")
        self.assertEqual(context.get("track"), "Track 2")

    def test_plan_file_failure_still_emits_ok_false_envelope(self):
        with mock.patch.object(self.module, "_post",
                                return_value={"ok": False, "error": "bad cr"}):
            code, out, err = _run_main(self.module, [
                "plan-file", "--cr", "CR-BAD",
                "--cycle", "a", "--cycle-kind", "red-green",
                "--agent", "test-agent", "--project-dir", self.tmpdir,
            ])

        self.assertEqual(code, 1)
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "plan-file")
        self.assertIs(axi.get("ok"), False)
        self.assertIn("bad cr", err)


class CycleTransitionEnvelopeTest(_BaseEnvelopeTest):
    PROJECT_KEY = "test-key-toon-cycle"

    def _open_plan_with_cycle(self, cycle_id, plan_id="plan-9"):
        return _open_plans_response([
            {"planId": plan_id, "cr": "CR-Z", "status": "open",
             "cycles": [{"id": cycle_id, "status": "pending"}]},
        ])

    def test_cycle_activate_emits_toon_envelope_with_cycle_and_plan_fields(self):
        with mock.patch.object(self.module, "_get",
                                return_value=self._open_plan_with_cycle(55)), \
             mock.patch.object(self.module, "_patch", return_value={"ok": True}):
            code, out, err = _run_main(self.module, [
                "cycle-activate", "55", "--agent", "test-agent", "--project-dir", self.tmpdir,
            ])

        self.assertEqual(code, 0)
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "cycle-activate")
        self.assertIs(axi.get("ok"), True)
        self.assertEqual(axi.get("cycle"), 55)
        self.assertEqual(axi.get("plan"), "plan-9")

        legacy_line = "cycle-activate: ok=True cycle=55 plan=plan-9"
        self.assertIn(legacy_line, err)
        self.assertNotIn(legacy_line, out)

    def test_cycle_done_emits_toon_envelope_with_cycle_and_plan_fields(self):
        with mock.patch.object(self.module, "_get",
                                return_value=self._open_plan_with_cycle(56)), \
             mock.patch.object(self.module, "_patch", return_value={"ok": True}):
            code, out, err = _run_main(self.module, [
                "cycle-done", "56", "--agent", "test-agent", "--project-dir", self.tmpdir,
            ])

        self.assertEqual(code, 0)
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "cycle-done")
        self.assertIs(axi.get("ok"), True)
        self.assertEqual(axi.get("cycle"), 56)
        self.assertEqual(axi.get("plan"), "plan-9")

    def test_cycle_activate_unknown_cycle_still_emits_ok_false_envelope(self):
        with mock.patch.object(self.module, "_get",
                                return_value=_open_plans_response([])):
            code, out, err = _run_main(self.module, [
                "cycle-activate", "999", "--agent", "test-agent", "--project-dir", self.tmpdir,
            ])

        self.assertEqual(code, 1)
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "cycle-activate")
        self.assertIs(axi.get("ok"), False)
        self.assertIn("999", err)


class CrCloseEnvelopeTest(_BaseEnvelopeTest):
    PROJECT_KEY = "test-key-toon-crclose"
    CR_ID = "CR-CRU-777"
    PLAN_ID = "plan-cr-cru-777"

    def _open_plan(self):
        return _open_plans_response([
            {"planId": self.PLAN_ID, "cr": self.CR_ID, "status": "open", "cycles": []},
        ])

    def test_cr_close_emits_toon_envelope_with_plan_cr_commit_and_wave_context(self):
        os.environ["WORKFLOW_WAVE"] = "4"
        board = self._open_plan()
        # cr-close closes only over a green pre-merge-gate result: the board holds one.
        board["milestones"] = [{"type": "pre-merge-gate", "label": self.CR_ID, "outcome": "pass", "passed": 1, "failed": 0, "timestamp": 1}]
        with mock.patch.object(self.module, "_get", return_value=board), \
             mock.patch.object(self.module, "_patch", return_value={"ok": True}), \
             mock.patch.object(self.module, "_post", return_value={"ok": True}):
            code, out, err = _run_main(self.module, [
                "cr-close", "--commit", "abc1234", "--agent", "test-agent", "--cr", self.CR_ID,
                "--project-dir", self.tmpdir,
            ])

        self.assertEqual(code, 0)
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "cr-close")
        self.assertIs(axi.get("ok"), True)
        self.assertEqual(axi.get("plan"), self.PLAN_ID)
        self.assertEqual(axi.get("cr"), self.CR_ID)
        self.assertEqual(axi.get("commit"), "abc1234")

        context = axi.get("context")
        self.assertEqual(context.get("projectKey"), self.PROJECT_KEY)
        self.assertEqual(context.get("cr"), self.CR_ID)
        self.assertEqual(str(context.get("wave")), "4")

        legacy_line = f"cr-close: ok=True plan={self.PLAN_ID} cr={self.CR_ID} commit=abc1234"
        self.assertIn(legacy_line, err)
        self.assertNotIn(legacy_line, out)

    def test_cr_close_ambiguous_open_plans_still_emits_ok_false_envelope(self):
        two_open = _open_plans_response([
            {"planId": "plan-a", "cr": "CR-A", "status": "open", "cycles": []},
            {"planId": "plan-b", "cr": "CR-B", "status": "open", "cycles": []},
        ])
        with mock.patch.object(self.module, "_get", return_value=two_open):
            code, out, err = _run_main(self.module, [
                "cr-close", "--commit", "abc1234", "--agent", "test-agent", "--project-dir", self.tmpdir,
            ])

        self.assertEqual(code, 1)
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "cr-close")
        self.assertIs(axi.get("ok"), False)


if __name__ == "__main__":
    unittest.main()
