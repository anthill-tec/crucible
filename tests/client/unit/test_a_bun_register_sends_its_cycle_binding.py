"""A bun `register` sends the cycle binding it is given, and nothing else.

CR-CRU-056 §S3: `register --cycle <id>` carries `cycleId` in its register
body verbatim, a register without `--cycle` carries no `cycleId` key, and the
board's refusal of an unbound TDD role reaches the envelope as the board said
it.

In process: the client's `main()` runs with `_post` mocked and
`urllib.request.urlopen` refusing as an unreachable board does, so no socket
is opened.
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
from tests.client.client_fleet_envelope_census_helpers import (
    _UNREACHABLE_CRUCIBLE_URL,
    declare_and_require_board,
)

SCRIPT_PATH = client_script("bun-crucible.py")

#: What `urlopen` raises when no board listens.
_NO_BOARD = urllib.error.URLError(ConnectionRefusedError(111, "Connection refused"))


def _load_bun_crucible_module():
    spec = importlib.util.spec_from_file_location(
        "bun_crucible_under_test_register_binding", SCRIPT_PATH)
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


def _post_call_for_path(post_mock, path):
    """The first recorded `_post(path, payload)` call matching `path`
    exactly, or None."""
    for call in post_mock.call_args_list:
        args, kwargs = call
        call_path = args[0] if args else kwargs.get("path")
        if call_path == path:
            return call
    return None


class _BaseAutoAttachTest(unittest.TestCase):
    PROJECT_KEY = "test-key-auto-attach"
    ENV_KEYS = ("WORKFLOW_WAVE", "WORKFLOW_ROLE", "WORKFLOW_CYCLE_ID", "WORKFLOW_CYCLE")

    def setUp(self):
        self.module = _load_bun_crucible_module()
        self.toon = self.module._toon()
        self.tmpdir = tempfile.mkdtemp(prefix="bun-crucible-register-binding-")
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

    def _decode_axi(self, stdout_text):
        decoded = self.toon.decode(stdout_text)
        self.assertIn("axi", decoded,
                      f"stdout must decode to a TOON envelope with a top-level "
                      f"'axi' key; got stdout={stdout_text!r}")
        return decoded["axi"]


class RegisterCycleBindingWireTest(_BaseAutoAttachTest):
    """CR-CRU-056 §S1/§S2/§S4 — `register --cycle <id>` rides the wire as
    `cycleId` verbatim; omitting it omits the key (never a fabricated
    default); a server refusal (409, unbound TDD role / stale binding /
    unknown-pending-done cycle / closed plan) is surfaced faithfully
    (ok:false, the server's message, non-zero exit) -- this supersedes
    AutoAttachToActiveCycleTest's auto-attach pins, which exercised the now
    -deleted client-side plans lookup."""

    def test_register_cycle_flag_sends_cycleid_in_register_payload(self):
        with mock.patch.object(self.module, "_post", return_value={"ok": True}) as post_mock:
            code, out, _err = _run_main(self.module, [
                "register", "--role", "RED", "--agent", "CR-CRU-056-bound",
                "--cycle", "149", "--project-dir", self.tmpdir,
            ])
        self.assertEqual(code, 0, f"stdout={out!r}")
        register_call = _post_call_for_path(post_mock, "/api/v2/agents/register")
        self.assertIsNotNone(register_call, "register must actually POST")
        self.assertEqual(
            register_call[0][1].get("cycleId"), 149,
            "the --cycle flag must ride the register body as cycleId verbatim")

    def test_register_without_cycle_flag_omits_cycleid_key(self):
        with mock.patch.object(self.module, "_post", return_value={"ok": True}) as post_mock:
            code, out, _err = _run_main(self.module, [
                "register", "--role", "report", "--agent", "CR-CRU-056-unbound",
                "--project-dir", self.tmpdir,
            ])
        self.assertEqual(code, 0, f"stdout={out!r}")
        register_call = _post_call_for_path(post_mock, "/api/v2/agents/register")
        self.assertIsNotNone(register_call)
        self.assertNotIn(
            "cycleId", register_call[0][1],
            "no --cycle supplied -- the client must not fabricate a cycleId key")

    def test_register_409_refusal_envelope_surfaced_faithfully(self):
        server_message = "role RED requires a cycle binding — register with --cycle <cycleId>"
        with mock.patch.object(self.module, "_post",
                                return_value={"ok": False, "error": server_message}) as post_mock:
            code, out, _err = _run_main(self.module, [
                "register", "--role", "RED", "--agent", "CR-CRU-056-refused",
                "--project-dir", self.tmpdir,
            ])
        self.assertNotEqual(code, 0, "a 409 refusal must exit non-zero")
        axi = self._decode_axi(out)
        self.assertIs(axi.get("ok"), False)
        self.assertEqual(
            axi.get("error"), server_message,
            "the server's refusal message must be passed through faithfully")
        self.assertIsNotNone(_post_call_for_path(post_mock, "/api/v2/agents/register"))


if __name__ == "__main__":
    unittest.main()
