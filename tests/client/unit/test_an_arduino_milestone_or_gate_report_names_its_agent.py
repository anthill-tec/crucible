"""An arduino `milestone` or `gate-report` names its agent, or hard-stops.

CR-CRU-044 §S5, for `clients/arduino-crucible.py`: with no `--agent` there is
no identity -- not a filename-derived fallback, and not `WORKFLOW_ROLE` -- so
the verb exits non-zero, posts nothing and names `--agent`. With an explicit
`--agent`, the verb posts once and `WORKFLOW_ROLE` still fills
`context.track`.

In process: the client's `main()` runs with `_post` recorded, and `_request`
and the transport under the core's own reads (the caller's session read)
answering as an unreachable board does, so no socket is opened. The
`gate-run` half, which spawns a stand-in `no-mistakes`, is
`tests/client/arduino/integration/test_arduino_crucible_agent_identity_required.py`.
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
from unittest import mock

from tests.client import client_script
from tests.client.client_fleet_envelope_census_helpers import (
    _UNREACHABLE_CRUCIBLE_URL,
    declare_and_require_board,
    refuse_every_connection,
)

SCRIPT_PATH = client_script("arduino-crucible.py")

#: What the fleet's transport answers when no board listens.
_NO_BOARD = {"ok": False, "error": "connection refused"}


def _load_client_module():
    spec = importlib.util.spec_from_file_location(
        "arduino_crucible_under_test_agent_identity_unit", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run_main(module, argv):
    full_argv = ["arduino-crucible.py"] + argv
    stdout = io.StringIO()
    stderr = io.StringIO()
    # os.environ is restored on exit: arduino's main() exports $AGENT_ID from --agent for its
    # children, which would otherwise leak into every later test in this process.
    with mock.patch.object(sys, "argv", full_argv), mock.patch.dict(os.environ), \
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


class _BaseAgentIdentityTest(unittest.TestCase):
    PROJECT_KEY = "test-key-agent-identity-arduino"
    PROJECT_NAME = "fixture-firmware"
    ENV_KEYS = ("WORKFLOW_WAVE", "WORKFLOW_ROLE", "WORKFLOW_CYCLE_ID", "WORKFLOW_CYCLE")

    def setUp(self):
        self.module = _load_client_module()
        self.tmpdir = tempfile.mkdtemp(prefix="arduino-crucible-agent-identity-")
        self.addCleanup(shutil.rmtree, self.tmpdir, True)
        with open(os.path.join(self.tmpdir, ".env"), "w") as f:
            f.write(f"CRUCIBLE_PROJECT_KEY={self.PROJECT_KEY}\n")
            f.write(f"CRUCIBLE_PROJECT_NAME={self.PROJECT_NAME}\n")
        declare_and_require_board(self.tmpdir, _UNREACHABLE_CRUCIBLE_URL,
                                  "arduino-crucible.py")
        patcher = mock.patch.dict(os.environ)
        patcher.start()
        self.addCleanup(patcher.stop)
        for k in self.ENV_KEYS:
            os.environ.pop(k, None)
        # Every read the verb makes is answered as by an unreachable board,
        # without a connection; each test records `_post` itself.
        transport = mock.patch.object(self.module, "_request", return_value=_NO_BOARD)
        transport.start()
        self.addCleanup(transport.stop)
        refuse_every_connection(self)

    def _post_recorder(self, calls, ok=True, error=None):
        def fake_post(path, payload, timeout=None):
            calls.append((path, copy.deepcopy(payload)))
            return {"ok": ok} if ok else {"ok": False, "error": error or "boom"}
        return fake_post

    def _gate_report_argv(self, extra=None):
        argv = ["gate-report", "--outcome", "passed", "--commit", "abc1234",
                "--steps", "review:passed,test:passed", "--project-dir", self.tmpdir]
        return argv + (extra or [])

    def _milestone_argv(self, extra=None):
        argv = ["milestone", "--type", "stage-flip", "--label", "wave 4 -> gated",
                "--project-dir", self.tmpdir]
        return argv + (extra or [])


class AMilestoneOrGateReportWithNoAgentHardStopsTest(_BaseAgentIdentityTest):

    def test_gate_report_with_no_agent_and_no_workflow_role_hard_stops(self):
        calls = []
        with mock.patch.object(self.module, "_post", side_effect=self._post_recorder(calls)):
            code, out, err = _run_main(self.module, self._gate_report_argv())

        self.assertNotEqual(code, 0,
                             "gate-report with no --agent and no WORKFLOW_ROLE must hard-stop, "
                             f"got code=0 stdout={out!r}")
        self.assertEqual(calls, [],
                          f"a hard-stopped gate-report must post NOTHING, got {calls}")
        self.assertIn("--agent", out + err,
                      "the hard-stop error must name --agent as how to supply the identity")

    def test_milestone_with_no_agent_and_no_workflow_role_hard_stops(self):
        calls = []
        with mock.patch.object(self.module, "_post", side_effect=self._post_recorder(calls)):
            code, out, err = _run_main(self.module, self._milestone_argv())

        self.assertNotEqual(code, 0,
                             "milestone with no --agent and no WORKFLOW_ROLE must hard-stop, "
                             f"got code=0 stdout={out!r}")
        self.assertEqual(calls, [],
                          f"a hard-stopped milestone must post NOTHING, got {calls}")
        self.assertIn("--agent", out + err,
                      "the hard-stop error must name --agent as how to supply the identity")


class WorkflowRoleIsNotAnIdentityTest(_BaseAgentIdentityTest):

    def test_milestone_with_workflow_role_mainline_and_no_agent_still_hard_stops(self):
        os.environ["WORKFLOW_ROLE"] = "mainline"
        calls = []
        with mock.patch.object(self.module, "_post", side_effect=self._post_recorder(calls)):
            code, out, err = _run_main(self.module, self._milestone_argv())

        self.assertNotEqual(code, 0,
                             "WORKFLOW_ROLE=mainline must NOT supply an identity -- milestone "
                             f"must still hard-stop, got code=0 stdout={out!r}")
        self.assertEqual(calls, [],
                          f"no milestone may be posted -- no agent named 'mainline' may reach "
                          f"the rail, got {calls}")

    def test_gate_report_with_workflow_role_track_n_and_no_agent_still_hard_stops(self):
        os.environ["WORKFLOW_ROLE"] = "track-2"
        calls = []
        with mock.patch.object(self.module, "_post", side_effect=self._post_recorder(calls)):
            code, out, err = _run_main(self.module, self._gate_report_argv())

        self.assertNotEqual(code, 0,
                             "WORKFLOW_ROLE=track-2 must NOT supply an identity -- gate-report "
                             f"must still hard-stop, got code=0 stdout={out!r}")
        self.assertEqual(calls, [],
                          f"no gate may be posted -- no agent named 'track-2' may reach the "
                          f"rail, got {calls}")


class WorkflowRoleStillPopulatesTrackTest(_BaseAgentIdentityTest):

    def test_milestone_with_explicit_agent_and_workflow_role_still_posts_track(self):
        os.environ["WORKFLOW_ROLE"] = "track-3"
        calls = []
        argv = self._milestone_argv(["--agent", "CR-CRU-044-C4-explicit"])
        with mock.patch.object(self.module, "_post", side_effect=self._post_recorder(calls)):
            code, out, err = _run_main(self.module, argv)

        self.assertEqual(code, 0, f"stdout={out!r} stderr={err!r}")
        ms_calls = [c for c in calls if c[0] == "/api/v2/milestones"]
        self.assertEqual(len(ms_calls), 1, f"expected exactly ONE milestone POST, got {calls}")
        payload = ms_calls[0][1]
        self.assertEqual(payload.get("context", {}).get("track"), "track-3",
                          "WORKFLOW_ROLE must still populate context.track "
                          "when --agent is explicit -- the identity fix must not "
                          f"silently break track attribution, got {payload}")

    def test_gate_report_with_explicit_agent_and_workflow_role_still_posts_track(self):
        os.environ["WORKFLOW_ROLE"] = "track-4"
        calls = []
        argv = self._gate_report_argv(["--agent", "CR-CRU-044-C4-explicit"])
        with mock.patch.object(self.module, "_post", side_effect=self._post_recorder(calls)):
            code, out, err = _run_main(self.module, argv)

        self.assertEqual(code, 0, f"stdout={out!r} stderr={err!r}")
        gate_calls = [c for c in calls if c[0] == "/api/v2/gates"]
        self.assertEqual(len(gate_calls), 1, f"expected exactly ONE gate POST, got {calls}")
        context = gate_calls[0][1].get("context") or {}
        self.assertEqual(context.get("track"), "track-4",
                          f"WORKFLOW_ROLE must still populate context.track, got {context}")


class ExplicitAgentStillWorksTest(_BaseAgentIdentityTest):

    def test_milestone_with_explicit_agent_and_no_workflow_role_succeeds(self):
        calls = []
        argv = self._milestone_argv(["--agent", "CR-CRU-044-C4-explicit-only"])
        with mock.patch.object(self.module, "_post", side_effect=self._post_recorder(calls)):
            code, out, err = _run_main(self.module, argv)

        self.assertEqual(code, 0, f"stdout={out!r} stderr={err!r}")
        ms_calls = [c for c in calls if c[0] == "/api/v2/milestones"]
        self.assertEqual(len(ms_calls), 1, f"expected exactly ONE milestone POST, got {calls}")


if __name__ == "__main__":
    unittest.main()
