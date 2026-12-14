"""CR-CRU-044 C4 RED -- §S5 the agent identity hard stop, `clients/arduino-crucible.py`.

See `test_bun_crucible_agent_identity_required.py`'s module docstring for the
full defect narrative (live phantom `bun-crucible` row, the WORKFLOW_ROLE
gap-analysis resolution, PRD-crucible-v2.md:362 / DN-model-b-language.md:53 /
`axi_context`/`fleet_context` in `clients/_crucible_axi.py`). This file pins the identical
contract for arduino-crucible.py's own independently-copied `_agent_id()`
(today's fallback: `or "arduino-crucible"`).

RED phase: `_agent_id()` today returns the fallback string for `gate-report`,
`gate-run`, and `milestone` when `--agent` is omitted -- every hard-stop
assertion below fails against that current behaviour.

Module-loading + HTTP-mocking convention copied verbatim from the sibling
`test_arduino_crucible_axi.py` harness. Only the `gate-run` drives, which
spawn a stand-in `no-mistakes`, are here; the `milestone` and `gate-report`
half is `tests/client/unit/test_an_arduino_milestone_or_gate_report_names_its_agent.py`.

Invocation:
    python3 -m pytest tests/client/arduino/integration/test_arduino_crucible_agent_identity_required.py -q
Fallback:
    python3 tests/client/arduino/integration/test_arduino_crucible_agent_identity_required.py
"""

import contextlib
import copy
import importlib.util
import io
import os
import shutil
import stat
import sys
import tempfile
import unittest
from unittest import mock

from tests.client.client_fleet_envelope_census_helpers import (
    _UNREACHABLE_CRUCIBLE_URL,
    declare_and_require_board,
)
from tests.client import client_script

SCRIPT_PATH = client_script("arduino-crucible.py")

_RELAY_MARKER = "agent-identity-relay-marker-arduino321"
_FINAL_SNAPSHOT = (
    'run:\n'
    '  id: "agent-identity-test-001"\n'
    f'  branch: {_RELAY_MARKER}\n'
    '  status: completed\n'
    '  head: abc1234\n'
    '  findings: 0\n'
    '  steps[1]{step,status,findings,duration_ms}:\n'
    '    intent,completed,0,10\n'
    'outcome: passed\n'
)
_FAKE_NO_MISTAKES_BODY = f'''
import sys

argv = sys.argv[1:]
if len(argv) >= 2 and argv[0] == "axi" and argv[1] in ("run", "status"):
    sys.stdout.write({_FINAL_SNAPSHOT!r})
    sys.exit(0)
else:
    sys.stderr.write("fake no-mistakes: unsupported invocation: " + repr(argv) + "\\n")
    sys.exit(1)
'''


def _load_client_module():
    if not SCRIPT_PATH.exists():
        raise unittest.SkipTest(f"arduino-crucible.py not found at {SCRIPT_PATH}")
    spec = importlib.util.spec_from_file_location(
        "arduino_crucible_under_test_agent_identity", SCRIPT_PATH)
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
    with mock.patch.object(sys, "argv", full_argv), mock.patch.dict(os.environ):
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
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


def _write_fake_no_mistakes(bin_dir):
    fake_path = os.path.join(bin_dir, "no-mistakes")
    with open(fake_path, "w") as f:
        f.write(f"#!{sys.executable}\n")
        f.write(_FAKE_NO_MISTAKES_BODY)
    st = os.stat(fake_path)
    os.chmod(fake_path, st.st_mode | stat.S_IEXEC | stat.S_IXGRP | stat.S_IXOTH)


class _BaseAgentIdentityTest(unittest.TestCase):
    PROJECT_KEY = "test-key-agent-identity-arduino"
    PROJECT_NAME = "fixture-firmware"
    ENV_KEYS = ("WORKFLOW_WAVE", "WORKFLOW_ROLE", "WORKFLOW_CYCLE_ID", "WORKFLOW_CYCLE")

    def setUp(self):
        self.module = _load_client_module()
        self.tmpdir = tempfile.mkdtemp(prefix="arduino-crucible-agent-identity-")
        with open(os.path.join(self.tmpdir, ".env"), "w") as f:
            f.write(f"CRUCIBLE_PROJECT_KEY={self.PROJECT_KEY}\n")
            f.write(f"CRUCIBLE_PROJECT_NAME={self.PROJECT_NAME}\n")
        # A verb resolves its board from the project it works in: declare
        # one. `_post` is patched, so it is never contacted.
        declare_and_require_board(self.tmpdir, _UNREACHABLE_CRUCIBLE_URL,
                                  "arduino-crucible.py")
        self._saved_env = {k: os.environ.get(k) for k in self.ENV_KEYS}
        for k in self.ENV_KEYS:
            os.environ.pop(k, None)
        self._saved_path = os.environ.get("PATH", "")
        self.fake_bin_dir = tempfile.mkdtemp(prefix="fake-no-mistakes-agent-identity-arduino-")
        _write_fake_no_mistakes(self.fake_bin_dir)

    def tearDown(self):
        for k, v in self._saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        os.environ["PATH"] = self._saved_path
        shutil.rmtree(self.fake_bin_dir, ignore_errors=True)
        shutil.rmtree(self.tmpdir, ignore_errors=True)

    def _post_recorder(self, calls, ok=True, error=None):
        def fake_post(path, payload):
            calls.append((path, copy.deepcopy(payload)))
            return {"ok": ok} if ok else {"ok": False, "error": error or "boom"}
        return fake_post

    def _gate_run_argv(self, extra=None):
        os.environ["PATH"] = self.fake_bin_dir + os.pathsep + self._saved_path
        argv = ["gate-run", "--intent", "verify the identity fix", "--project-dir", self.tmpdir]
        return argv + (extra or [])


class GateMilestoneHardStopWithNoAgentTest(_BaseAgentIdentityTest):


    def test_gate_run_with_no_agent_and_no_workflow_role_hard_stops(self):
        calls = []
        with mock.patch.object(self.module, "_post", side_effect=self._post_recorder(calls)):
            code, out, err = _run_main(self.module, self._gate_run_argv())

        self.assertNotEqual(code, 0,
                             "gate-run with no --agent and no WORKFLOW_ROLE must hard-stop, "
                             f"got code=0 stdout={out!r}")
        self.assertEqual(calls, [],
                          f"a hard-stopped gate-run must post NOTHING, got {calls}")
        self.assertNotIn(_RELAY_MARKER, out,
                          "a hard-stopped gate-run must never even reach the no-mistakes "
                          "proxy -- the relay marker must not appear")
        self.assertIn("--agent", out + err,
                      "the hard-stop error must name --agent as how to supply the identity")


class WorkflowRoleIsNotAnIdentityTest(_BaseAgentIdentityTest):


    def test_gate_run_with_workflow_role_and_no_agent_still_hard_stops(self):
        os.environ["WORKFLOW_ROLE"] = "track-1"
        calls = []
        with mock.patch.object(self.module, "_post", side_effect=self._post_recorder(calls)):
            code, out, err = _run_main(self.module, self._gate_run_argv())

        self.assertNotEqual(code, 0,
                             "WORKFLOW_ROLE=track-1 must NOT supply an identity -- gate-run "
                             f"must still hard-stop, got code=0 stdout={out!r}")
        self.assertEqual(calls, [], f"no gate may be posted, got {calls}")
        self.assertNotIn(_RELAY_MARKER, out,
                          "a hard-stopped gate-run must never reach the no-mistakes proxy")


class ExplicitAgentStillWorksTest(_BaseAgentIdentityTest):


    def test_gate_run_with_explicit_agent_and_no_workflow_role_succeeds_and_relays(self):
        calls = []
        argv = self._gate_run_argv(["--agent", "CR-CRU-044-C4-explicit-only"])
        with mock.patch.object(self.module, "_post", side_effect=self._post_recorder(calls)):
            code, out, err = _run_main(self.module, argv)

        self.assertEqual(code, 0, f"stdout={out!r} stderr={err!r}")
        self.assertIn(_RELAY_MARKER, out,
                      "an explicit --agent must let gate-run proceed normally and relay "
                      "the no-mistakes axi detail")
        gate_calls = [c for c in calls if c[0] == "/api/v2/gates"]
        self.assertGreaterEqual(len(gate_calls), 1, f"expected >=1 gate POST, got {calls}")


if __name__ == "__main__":
    unittest.main()
