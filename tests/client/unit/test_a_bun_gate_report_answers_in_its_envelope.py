"""A bun `gate-report` answers in its envelope and says to prefer `gate-run`.

CR-CRU-030 §S8: `gate-report` returns the §S1 TOON-AXI envelope (`verb`, `ok`,
`outcome`) and carries a `prefer-gate-run` warning in `warnings[]` and on
stderr naming `gate-run` as the streaming standard, whether or not the board
accepts the gate.

In process: `module.main()` runs with `_post` recorded and
`urllib.request.urlopen` refusing as an unreachable board does, so no socket
is opened. `gate-run`, which spawns a stand-in `no-mistakes`, is
`tests/client/bun/integration/test_bun_crucible_gate_axi.py`.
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

SCRIPT_PATH = client_script("bun-crucible.py")

#: What `urlopen` raises when no board listens.
_NO_BOARD = urllib.error.URLError(ConnectionRefusedError(111, "Connection refused"))


def _load_bun_crucible_module():
    spec = importlib.util.spec_from_file_location(
        "bun_crucible_under_test_gate_report_unit", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run_main(module, argv):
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


class _BaseGateAxiTest(unittest.TestCase):
    PROJECT_KEY = "test-key-override-me"
    ENV_KEYS = ("WORKFLOW_WAVE", "WORKFLOW_ROLE", "WORKFLOW_CYCLE_ID", "WORKFLOW_CYCLE")

    def setUp(self):
        self.module = _load_bun_crucible_module()
        self.toon = self.module._toon()
        self.tmpdir = tempfile.mkdtemp(prefix="bun-crucible-gateaxi-")
        self.addCleanup(shutil.rmtree, self.tmpdir, True)
        with open(os.path.join(self.tmpdir, ".env"), "w") as f:
            f.write(f"CRUCIBLE_PROJECT_KEY={self.PROJECT_KEY}\n")
        patcher = mock.patch.dict(os.environ)
        patcher.start()
        self.addCleanup(patcher.stop)
        for k in self.ENV_KEYS:
            os.environ.pop(k, None)
        transport = mock.patch("urllib.request.urlopen", side_effect=_NO_BOARD)
        transport.start()
        self.addCleanup(transport.stop)

    def _post_recorder(self, calls, ok=True, error=None):
        def fake_post(path, payload):
            calls.append((path, copy.deepcopy(payload)))
            return {"ok": ok} if ok else {"ok": False, "error": error or "boom"}
        return fake_post


class GateReportAxiEnvelopeTest(_BaseGateAxiTest):
    PROJECT_KEY = "test-key-gatereport-axi"

    def _base_argv(self):
        return ["gate-report", "--outcome", "passed", "--commit", "abc1234",
                "--steps", "review:passed,test:passed", "--agent", "test-agent",
                "--project-dir", self.tmpdir]

    def test_gate_report_envelope_decodes_with_verb_ok_and_outcome(self):
        calls = []
        with mock.patch.object(self.module, "_post", side_effect=self._post_recorder(calls)):
            code, out, err = _run_main(self.module, self._base_argv())

        self.assertEqual(code, 0, f"stdout={out!r} stderr={err!r}")
        decoded = self.toon.decode(out)
        self.assertIn("axi", decoded,
                      f"gate-report stdout must decode to a §S1 envelope; got out={out!r}")
        axi = decoded["axi"]
        self.assertEqual(axi.get("verb"), "gate-report")
        self.assertIs(axi.get("ok"), True)
        self.assertEqual(axi.get("outcome"), "passed")

    def test_gate_report_emits_prefer_gate_run_warning_in_envelope_and_stderr_on_success(self):
        calls = []
        with mock.patch.object(self.module, "_post", side_effect=self._post_recorder(calls)):
            code, out, err = _run_main(self.module, self._base_argv())

        self.assertEqual(code, 0)
        decoded = self.toon.decode(out)
        self.assertIn("axi", decoded,
                      f"gate-report stdout must decode to a §S1 envelope; got out={out!r}")
        axi = decoded["axi"]
        warnings_list = axi.get("warnings", [])
        codes = [w.get("code") for w in warnings_list]
        self.assertIn("prefer-gate-run", codes,
                       f"gate-report must warn to prefer gate-run; got warnings={warnings_list!r}")
        matching = [w for w in warnings_list if w.get("code") == "prefer-gate-run"]
        self.assertIn("gate-run", matching[0].get("detail", ""),
                      "the warning detail must NAME gate-run as the streaming standard")
        self.assertIn("prefer-gate-run", err,
                      "the prefer-gate-run warning must ALSO surface on stderr")

    def test_gate_report_emits_prefer_gate_run_warning_even_when_server_rejects(self):
        """The discouragement is a PROPERTY of using gate-report at all, not
        conditioned on the underlying POST succeeding -- a bare 'warns on
        success' assertion would leave the failure path unguarded."""
        calls = []
        with mock.patch.object(self.module, "_post",
                                side_effect=self._post_recorder(
                                    calls, ok=False, error="gate.outcome must be one of: ...")):
            code, out, err = _run_main(self.module, self._base_argv())

        self.assertNotEqual(code, 0)
        decoded = self.toon.decode(out)
        self.assertIn("axi", decoded,
                      f"gate-report stdout must decode to a §S1 envelope even on failure; "
                      f"got out={out!r}")
        axi = decoded["axi"]
        self.assertIs(axi.get("ok"), False)
        codes = [w.get("code") for w in axi.get("warnings", [])]
        self.assertIn("prefer-gate-run", codes,
                       f"the warning must fire regardless of POST outcome; got {axi!r}")


if __name__ == "__main__":
    unittest.main()
