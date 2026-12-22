"""A bun `gate-report`, `milestone` and `cr-close` post what CR-CRU-013 says.

CR-CRU-013 §S4c/§S5 for `clients/bun-crucible.py`:

  - `gate-report --outcome --commit --steps` posts one gate to
    `/api/v2/gates` with `context.wave` from `WORKFLOW_WAVE` (none when it is
    unset), and refuses what the board would refuse (AC 147);
  - `milestone --type --label` posts one marker to `/api/v2/milestones`;
  - a successful `cr-close` posts the `cr-merged` milestone
    `{type: "cr-merged", label: <CR>, context: {cr, wave}, commit}` (AC 141).

In process: `module.main()` runs through the real argparse dispatch with the
module's `_post`/`_get`/`_patch` mocked where a test answers the board, and
`urllib.request.urlopen` refusing as an unreachable board does everywhere
else, so no socket is opened. `gate-run`, which spawns a stand-in
`no-mistakes`, is `tests/client/bun/integration/test_bun_crucible_gates.py`.
"""

import contextlib
import copy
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
from tests.client.a_project_dirs_git_lookup_stops_at_the_project_helpers import (
    git_lookup_held_to,
)
from tests.client.client_fleet_envelope_census_helpers import (
    _UNREACHABLE_CRUCIBLE_URL,
    declare_and_require_board,
)

SCRIPT_PATH = client_script("bun-crucible.py")

#: What `urlopen` raises when no board listens.
_NO_BOARD = urllib.error.URLError(ConnectionRefusedError(111, "Connection refused"))


def _load_bun_crucible_module():
    spec = importlib.util.spec_from_file_location(
        "bun_crucible_under_test_gates_unit", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run_main(module, argv):
    """Invoke module.main() with sys.argv patched to `argv`. Returns
    (exit_code, captured_stdout, captured_stderr). Only SystemExit is
    caught."""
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


def _assert_subcommand_recognized(testcase, stderr):
    """A refusal test asserting only `code != 0` would also pass when argparse
    rejects an unregistered verb; this holds every such test to the verb's
    OWN error handling."""
    testcase.assertNotIn(
        "invalid choice", stderr,
        f"the subcommand itself must be registered (argparse rejected it "
        f"outright, this is not the target error path yet): {stderr!r}",
    )


class _BaseClientVerbTest(unittest.TestCase):
    """Shared tmp-project-dir + WORKFLOW_* env isolation for the verb tests."""

    PROJECT_KEY = "test-key-override-me"
    ENV_KEYS = ("WORKFLOW_WAVE", "WORKFLOW_ROLE", "WORKFLOW_CYCLE_ID", "WORKFLOW_CYCLE")

    def setUp(self):
        self.module = _load_bun_crucible_module()
        self.tmpdir = tempfile.mkdtemp(prefix="bun-crucible-gates-")
        self.addCleanup(shutil.rmtree, self.tmpdir, True)
        with open(os.path.join(self.tmpdir, ".env"), "w") as f:
            f.write(f"CRUCIBLE_PROJECT_KEY={self.PROJECT_KEY}\n")
        declare_and_require_board(self.tmpdir, _UNREACHABLE_CRUCIBLE_URL,
                                  "bun-crucible.py")
        patcher = mock.patch.dict(os.environ)
        patcher.start()
        self.addCleanup(patcher.stop)
        for k in self.ENV_KEYS:
            os.environ.pop(k, None)
        transport = mock.patch("urllib.request.urlopen", side_effect=_NO_BOARD)
        transport.start()
        self.addCleanup(transport.stop)


class GateReportClientVerbTest(_BaseClientVerbTest):
    PROJECT_KEY = "test-key-gatereport"

    def _post_recorder(self, calls, ok=True, error=None):
        def fake_post(path, payload):
            calls.append((path, copy.deepcopy(payload)))
            return {"ok": ok} if ok else {"ok": False, "error": error or "boom"}
        return fake_post

    def _base_argv(self, extra=None):
        argv = ["gate-report", "--outcome", "passed", "--commit", "abc1234",
                "--steps", "review:passed,test:passed", "--agent", "test-agent",
                "--project-dir", self.tmpdir]
        return argv + (extra or [])

    def test_gate_report_posts_valid_gate_with_wave_context_from_env(self):
        os.environ["WORKFLOW_WAVE"] = "3"
        calls = []
        with mock.patch.object(self.module, "_post", side_effect=self._post_recorder(calls)):
            code, _out, _err = _run_main(self.module, self._base_argv())

        self.assertEqual(code, 0)
        gate_calls = [c for c in calls if c[0] == "/api/v2/gates"]
        self.assertEqual(len(gate_calls), 1, f"expected exactly ONE gate POST, got {calls}")
        payload = gate_calls[0][1]
        self.assertEqual(payload.get("projectKey"), "test-key-gatereport")

        gate = payload.get("gate")
        self.assertIsInstance(gate, dict)
        self.assertEqual(gate.get("outcome"), "passed")
        self.assertEqual(
            gate.get("steps"),
            [{"name": "review", "status": "passed"}, {"name": "test", "status": "passed"}],
        )
        self.assertEqual(gate.get("push", {}).get("commit"), "abc1234")
        # gate.intent is REQUIRED server-side (400 if missing/empty) -- the
        # flags fallback path must still supply SOME non-empty intent string.
        self.assertIsInstance(gate.get("intent"), str)
        self.assertGreater(len(gate.get("intent") or ""), 0)

        context = payload.get("context") or {}
        self.assertEqual(str(context.get("wave")), "3")

    def test_gate_report_without_wave_env_omits_wave_key(self):
        os.environ.pop("WORKFLOW_WAVE", None)
        calls = []
        with mock.patch.object(self.module, "_post", side_effect=self._post_recorder(calls)):
            code, _out, _err = _run_main(self.module, self._base_argv())

        self.assertEqual(code, 0)
        gate_calls = [c for c in calls if c[0] == "/api/v2/gates"]
        self.assertEqual(len(gate_calls), 1)
        context = gate_calls[0][1].get("context") or {}
        self.assertNotIn("wave", context,
                          f"context must NOT carry a wave key when WORKFLOW_WAVE is unset: {context}")

    def test_gate_report_attaches_track_from_workflow_role(self):
        # Dispatch text: "Both auto-attach context.wave from WORKFLOW_WAVE and
        # track from WORKFLOW_ROLE (established pattern)."
        os.environ["WORKFLOW_ROLE"] = "Track 2"
        calls = []
        with mock.patch.object(self.module, "_post", side_effect=self._post_recorder(calls)):
            code, _out, _err = _run_main(self.module, self._base_argv())

        self.assertEqual(code, 0)
        gate_calls = [c for c in calls if c[0] == "/api/v2/gates"]
        context = gate_calls[0][1].get("context") or {}
        self.assertEqual(context.get("track"), "Track 2")

    def test_gate_report_malformed_steps_flag_does_not_post_garbage(self):
        argv = ["gate-report", "--outcome", "passed", "--commit", "abc1234",
                "--steps", "not-a-valid-step-entry-missing-colon", "--agent", "test-agent",
                "--project-dir", self.tmpdir]
        calls = []
        code, err = 1, ""
        try:
            with mock.patch.object(self.module, "_post", side_effect=self._post_recorder(calls)):
                code, _out, err = _run_main(self.module, argv)
        except Exception:
            code = 1  # any raised exception also counts as "did not succeed"

        # A bare `code != 0` would ALSO pass while `gate-report` isn't a
        # registered subcommand at all (argparse exit 2) -- pin that this is
        # the malformed-input error path, not the not-yet-wired-up one.
        _assert_subcommand_recognized(self, err)
        self.assertNotEqual(code, 0,
                             "a malformed --steps entry must fail, not silently succeed")
        self.assertEqual(calls, [], "a malformed --steps entry must not result in a POST")

    def test_gate_report_surfaces_server_failure_as_nonzero_exit(self):
        calls = []
        with mock.patch.object(self.module, "_post",
                                side_effect=self._post_recorder(
                                    calls, ok=False, error="gate.outcome must be one of: ...")):
            code, _out, err = _run_main(self.module, self._base_argv())

        _assert_subcommand_recognized(self, err)
        self.assertNotEqual(code, 0,
                             "a failed POST (server 400) must surface as a non-zero exit")


class MilestoneClientVerbTest(_BaseClientVerbTest):
    PROJECT_KEY = "test-key-milestone"

    def _post_recorder(self, calls, ok=True, error=None):
        def fake_post(path, payload):
            calls.append((path, copy.deepcopy(payload)))
            return {"ok": ok} if ok else {"ok": False, "error": error or "boom"}
        return fake_post

    def test_milestone_posts_type_label_and_cr_context(self):
        calls = []
        argv = ["milestone", "--type", "gap-analysis", "--label", "CR-NAI-043 gap-analysis",
                "--cr", "CR-NAI-043", "--agent", "test-agent", "--project-dir", self.tmpdir]
        with mock.patch.object(self.module, "_post", side_effect=self._post_recorder(calls)):
            code, _out, _err = _run_main(self.module, argv)

        self.assertEqual(code, 0)
        ms_calls = [c for c in calls if c[0] == "/api/v2/milestones"]
        self.assertEqual(len(ms_calls), 1, f"expected exactly ONE milestone POST, got {calls}")
        payload = ms_calls[0][1]
        self.assertEqual(payload.get("projectKey"), "test-key-milestone")
        self.assertEqual(payload.get("type"), "gap-analysis")
        self.assertEqual(payload.get("label"), "CR-NAI-043 gap-analysis")
        context = payload.get("context") or {}
        self.assertEqual(context.get("cr"), "CR-NAI-043")

    def test_milestone_without_cr_flag_omits_context_cr(self):
        calls = []
        argv = ["milestone", "--type", "stage-flip", "--label", "wave 3 -> gated",
                "--agent", "test-agent", "--project-dir", self.tmpdir]
        with mock.patch.object(self.module, "_post", side_effect=self._post_recorder(calls)):
            code, _out, _err = _run_main(self.module, argv)

        self.assertEqual(code, 0)
        ms_calls = [c for c in calls if c[0] == "/api/v2/milestones"]
        self.assertEqual(len(ms_calls), 1)
        payload = ms_calls[0][1]
        self.assertEqual(payload.get("type"), "stage-flip")
        context = payload.get("context") or {}
        self.assertNotIn("cr", context,
                          f"omitted --cr must not fabricate a context.cr: {context}")

    def test_milestone_surfaces_server_failure_as_nonzero_exit(self):
        calls = []
        argv = ["milestone", "--type", "deploy", "--label", "bogus",
                "--agent", "test-agent", "--project-dir", self.tmpdir]
        with mock.patch.object(self.module, "_post",
                                side_effect=self._post_recorder(
                                    calls, ok=False, error="type must be one of: ...")):
            code, _out, err = _run_main(self.module, argv)

        _assert_subcommand_recognized(self, err)
        self.assertNotEqual(code, 0,
                             "a failed POST (invalid type, server 400) must surface non-zero")


class CrCloseCrMergedMilestoneHookTest(_BaseClientVerbTest):
    PROJECT_KEY = "test-key-crclose"
    CR_ID = "CR-CRU-999"
    PLAN_ID = "plan-cr-cru-999"

    def setUp(self):
        super().setUp()
        # The close resolves its hex commit only inside a git repository: no
        # `.git` above the project directory may decide that.
        self.enterContext(git_lookup_held_to(self.module, self.tmpdir))

    def _get_recorder(self):
        def fake_get(path):
            # cr-close closes only over a green pre-merge-gate result: the board holds one.
            return {"ok": True, "plans": [
                {"planId": self.PLAN_ID, "cr": self.CR_ID, "status": "open", "cycles": []},
            ], "milestones": [{"type": "pre-merge-gate", "label": self.CR_ID, "outcome": "pass", "passed": 1, "failed": 0, "timestamp": 1}]}
        return fake_get

    def test_cr_close_emits_cr_merged_milestone_on_successful_close(self):
        os.environ["WORKFLOW_WAVE"] = "2"
        post_calls = []

        def fake_post(path, payload):
            post_calls.append((path, copy.deepcopy(payload)))
            return {"ok": True}

        def fake_patch(path, payload):
            return {"ok": True}

        argv = ["cr-close", "--commit", "abc1234", "--agent", "test-agent", "--cr", self.CR_ID,
                "--project-dir", self.tmpdir]
        with mock.patch.object(self.module, "_get", side_effect=self._get_recorder()), \
             mock.patch.object(self.module, "_patch", side_effect=fake_patch), \
             mock.patch.object(self.module, "_post", side_effect=fake_post):
            code, _out, _err = _run_main(self.module, argv)

        self.assertEqual(code, 0)
        ms_calls = [c for c in post_calls if c[0] == "/api/v2/milestones"]
        self.assertEqual(len(ms_calls), 1,
                          f"cr-close must emit exactly ONE cr-merged milestone POST, got {post_calls}")
        payload = ms_calls[0][1]
        self.assertEqual(payload.get("projectKey"), "test-key-crclose")
        self.assertEqual(payload.get("type"), "cr-merged")
        self.assertEqual(payload.get("label"), self.CR_ID)
        self.assertEqual(payload.get("commit"), "abc1234",
                          "the cr-merged commit must be the SAME sha passed via --commit")
        context = payload.get("context") or {}
        self.assertEqual(context.get("cr"), self.CR_ID)
        self.assertEqual(str(context.get("wave")), "2")

    def test_cr_close_emits_cr_merged_milestone_only_on_successful_close(self):
        """A bare 'no milestone on failure' check would ALSO pass vacuously
        today (the hook doesn't exist AT ALL yet, so nothing fires on either
        path). Pin both halves of the SAME invariant in one test: the failure
        path must emit ZERO milestones, and -- in the SAME test, so this
        cannot pass by simply never wiring the hook up -- the success path
        (already covered standalone above) must ALSO fire here, proving the
        zero-on-failure count is a genuine GUARD, not just permanent absence."""
        argv = ["cr-close", "--commit", "abc1234", "--agent", "test-agent", "--cr", self.CR_ID,
                "--project-dir", self.tmpdir]

        # -- failure half: PATCH close fails -> must NOT emit cr-merged --
        fail_calls = []

        def fake_post_during_failure(path, payload):
            fail_calls.append((path, payload))
            return {"ok": True}

        def fake_patch_fail(path, payload):
            return {"ok": False, "error": "boom"}

        with mock.patch.object(self.module, "_get", side_effect=self._get_recorder()), \
             mock.patch.object(self.module, "_patch", side_effect=fake_patch_fail), \
             mock.patch.object(self.module, "_post", side_effect=fake_post_during_failure):
            fail_code, _out, _err = _run_main(self.module, argv)

        self.assertNotEqual(fail_code, 0, "a FAILED close must surface non-zero")
        fail_ms_calls = [c for c in fail_calls if c[0] == "/api/v2/milestones"]
        self.assertEqual(len(fail_ms_calls), 0,
                          "a FAILED close must NOT emit a cr-merged milestone "
                          f"(the CR is not actually merged): {fail_calls}")

        # -- success half, same test: proves the above zero-count is a real
        # guard and not just an unimplemented hook. --
        success_calls = []

        def fake_post_on_success(path, payload):
            success_calls.append((path, copy.deepcopy(payload)))
            return {"ok": True}

        def fake_patch_ok(path, payload):
            return {"ok": True}

        with mock.patch.object(self.module, "_get", side_effect=self._get_recorder()), \
             mock.patch.object(self.module, "_patch", side_effect=fake_patch_ok), \
             mock.patch.object(self.module, "_post", side_effect=fake_post_on_success):
            ok_code, _out, _err = _run_main(self.module, argv)

        self.assertEqual(ok_code, 0)
        ok_ms_calls = [c for c in success_calls if c[0] == "/api/v2/milestones"]
        self.assertEqual(len(ok_ms_calls), 1,
                          f"a SUCCESSFUL close must emit exactly ONE cr-merged "
                          f"milestone, got {success_calls}")
        self.assertEqual(ok_ms_calls[0][1].get("type"), "cr-merged")


if __name__ == "__main__":
    unittest.main()
