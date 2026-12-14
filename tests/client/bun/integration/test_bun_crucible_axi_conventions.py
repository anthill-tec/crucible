"""CR-CRU-030 §S15 -- the bun client's `test` and `regression` ingest verbs,
which spawn a stand-in `bun`, carry a `help[]` array of next-step templates in
their envelope.

The rest of §S10-§S15 (minimal default fields, truncation and `--full`,
aggregates, structured errors, the no-arg dashboard, help templates, and the
`queue-file` and `plan-file` cycle flags) is driven in process by
`tests/client/unit/test_bun_crucible_verbs_follow_the_axi_conventions.py`.

Module loading and HTTP mocking: `clients/bun-crucible.py` is loaded by path
and driven through `module.main()` with `sys.argv` patched, its `_get`/`_post`
transport mocked so no board is touched.
"""

import contextlib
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
)
from tests.client.live_run_harness import get_answering_health

SCRIPT_PATH = client_script("bun-crucible.py")

# CR-CRU-030 C2 (cycle 84) -- fixtures for HelpArrayCoverageTest's ingest-verb
# help[] tests below (test/regression need a fake `bun` executable, same
# technique as test_bun_crucible_auto_attach.py / test_bun_crucible_toon_envelope.py).
_HELP_COVERAGE_PASS_JUNIT_XML = """<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
<testsuite name="toon.test.ts" tests="1" failures="0">
<testcase name="passes" time="0.001"></testcase>
</testsuite>
</testsuites>
"""

_HELP_COVERAGE_FAKE_BUN_SCRIPT_TEMPLATE = """#!{python}
import os
import sys

outfile = None
for a in sys.argv[1:]:
    if a.startswith("--reporter-outfile="):
        outfile = a.split("=", 1)[1]

content = os.environ.get("FAKE_BUN_JUNIT_CONTENT", "")
if outfile and content:
    d = os.path.dirname(outfile)
    if d:
        os.makedirs(d, exist_ok=True)
    with open(outfile, "w") as f:
        f.write(content)

sys.exit(int(os.environ.get("FAKE_BUN_EXIT_CODE", "0")))
"""

def _load_bun_crucible_module():
    if not SCRIPT_PATH.exists():
        raise unittest.SkipTest(f"bun-crucible.py not found at {SCRIPT_PATH}")
    spec = importlib.util.spec_from_file_location("bun_crucible_under_test_axi_conv", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run_main(module, argv):
    full_argv = ["bun-crucible.py"] + argv
    stdout = io.StringIO()
    stderr = io.StringIO()
    with mock.patch.object(sys, "argv", full_argv):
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


class _BaseAxiConventionsTest(unittest.TestCase):
    PROJECT_KEY = "test-key-axi-conventions"
    ENV_KEYS = ("WORKFLOW_WAVE", "WORKFLOW_ROLE", "WORKFLOW_CYCLE_ID", "WORKFLOW_CYCLE",
                "BUN_CRUCIBLE_PROJECT_DIR")

    def setUp(self):
        self.module = _load_bun_crucible_module()
        self.toon = self.module._toon()
        self.tmpdir = tempfile.mkdtemp(prefix="bun-crucible-axi-conv-")
        with open(os.path.join(self.tmpdir, ".env"), "w") as f:
            f.write(f"CRUCIBLE_PROJECT_KEY={self.PROJECT_KEY}\n")
        # A verb resolves its board from the project it works in: declare
        # one. The transport is patched, so it is never contacted.
        declare_and_require_board(self.tmpdir, _UNREACHABLE_CRUCIBLE_URL,
                                  "bun-crucible.py")
        self._saved_env = {k: os.environ.get(k) for k in self.ENV_KEYS}
        for k in self.ENV_KEYS:
            os.environ.pop(k, None)

    def tearDown(self):
        for k, v in self._saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        shutil.rmtree(self.tmpdir, ignore_errors=True)

    def _decode_axi(self, stdout_text):
        decoded = self.toon.decode(stdout_text)
        self.assertIn("axi", decoded,
                      f"stdout must decode to a TOON envelope with a top-level "
                      f"'axi' key; got {decoded!r} from stdout={stdout_text!r}")
        return decoded["axi"]


class HelpArrayCoverageTest(_BaseAxiConventionsTest):
    """§S15: the `test` and `regression` ingest verbs, which spawn a stand-in
    `bun`, carry a `help[]` array in their envelope. Every in-process verb's
    envelope is
    `tests/client/unit/test_bun_crucible_verbs_follow_the_axi_conventions.py`."""

    PROJECT_KEY = "test-key-help-coverage"

    def _help_list(self, out):
        axi = self._decode_axi(out)
        return axi, (axi.get("help") or [])

    def _write_fake_bun(self):
        fake_bun = os.path.join(self.tmpdir, "fake_bun.py")
        with open(fake_bun, "w") as f:
            f.write(_HELP_COVERAGE_FAKE_BUN_SCRIPT_TEMPLATE.format(python=sys.executable))
        os.chmod(fake_bun, 0o755)
        os.environ["FAKE_BUN_JUNIT_CONTENT"] = _HELP_COVERAGE_PASS_JUNIT_XML
        os.environ["FAKE_BUN_EXIT_CODE"] = "0"
        return fake_bun

    def test_test_verb_help_is_present_and_nonempty(self):
        os.environ["WORKFLOW_CYCLE_ID"] = "77"
        fake_bun = self._write_fake_bun()
        # The board's health is answered here: an ingest verb reads it first,
        # and no test of this file may reach a real board.
        with mock.patch.object(self.module, "_post", return_value={"ok": True}), \
                mock.patch.object(self.module, "_get", side_effect=get_answering_health()):
            code, out, err = _run_main(self.module, [
                "test", "--bun", fake_bun, "--project-dir", self.tmpdir,
                "--package-dir", self.tmpdir, "--reports", "reports",
                "--agent", "CR-HELP-test",
            ])

        self.assertEqual(code, 0, f"stdout={out!r} stderr={err!r}")
        axi, help_list = self._help_list(out)
        self.assertGreater(
            len(help_list), 0,
            f"§S15: the `test` ingest verb's envelope must carry a non-empty "
            f"help[]; got axi={axi!r}"
        )

    def test_regression_verb_help_is_present_and_nonempty(self):
        os.environ["WORKFLOW_CYCLE_ID"] = "77"
        fake_bun = self._write_fake_bun()
        with mock.patch.object(self.module, "_post", return_value={"ok": True}), \
                mock.patch.object(self.module, "_get", side_effect=get_answering_health()):
            code, out, err = _run_main(self.module, [
                "regression", "--bun", fake_bun, "--project-dir", self.tmpdir,
                "--package-dir", self.tmpdir, "--reports", "reports",
                "--agent", "CR-HELP-regression",
            ])

        self.assertEqual(code, 0, f"stdout={out!r} stderr={err!r}")
        axi, help_list = self._help_list(out)
        self.assertGreater(
            len(help_list), 0,
            f"§S15: the `regression` ingest verb's envelope must carry a "
            f"non-empty help[]; got axi={axi!r}"
        )


if __name__ == "__main__":
    unittest.main()
