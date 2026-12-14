"""The python client's printed text names the runners it runs.

The client runs `unittest` (through its own runner, which writes the Crucible
event stream) by default and `pytest` when
the project declares `[python] runner = "pytest"` in its own `crucible.toml`
or the caller passes `--runner pytest`. What it prints must say so:

`TheEmptyCaptureFallbackNamesTheRunnerTest`
    When the runner wrote no report (pytest's JUnit XML, unittest's stream)
    and printed nothing at all, the text the client files as the compile
    record is its own fallback line. Under pytest that line names pytest (on
    `test` and on `regression`); under unittest it names unittest and the
    stream it never wrote (CR-CRU-224 S4 rewords `_no_xml_errors_text`).

A runner that produced no report and no output is made real by the
interpreter the client is handed: a wrapper that hands every call to this
suite's interpreter, except the run itself (the call carrying pytest's
`--junitxml`, or the client's unittest runner script), which it ends at once
with exit 1, writing nothing. pytest's import probe still goes through, so
the pytest path is genuinely chosen.

Every test drives the REAL `clients/python-crucible.py` as an OS subprocess;
the runs file to a `RecordingBoard` on loopback named by the scratch
project's own `crucible.toml`, never the live board. Wording is pinned only as
far as the requirement fixes it: words and names, never a full-text snapshot.

Invocation:
    python3 -m unittest tests.client.python.integration.test_python_client_text_names_the_runner_that_ran -v
"""

import os
import re
import subprocess
import sys
import unittest
from pathlib import Path

from tests.client.live_run_harness import CLIENTS, scrubbed_env
from tests.client.pytest_project_harness import (
    ScratchProject,
    diag,
    envelope,
    require_pytest_and_coverage,
)

TIMEOUT = 180
UNITTEST = "unittest"
PYTEST = "pytest"
SILENT_AGENT = "silent-runner-proof-agent"

_INHERITED_KEYS = ("PY_CRUCIBLE_PYTHON", "PY_CRUCIBLE_PROJECT_DIR", "PYTEST_ADDOPTS",
                   "PYTEST_PLUGINS", "COVERAGE_RCFILE", "COVERAGE_PROCESS_START")

# The silent-runner interpreter: every call is handed to `{real}` except the
# run itself, which exits 1 having written nothing.
_SILENT_RUNNER_INTERPRETER = '''#!{real}
import os
import sys

argv = sys.argv[1:]
is_run = (any(a.startswith("--junitxml") for a in argv)
          or any(os.path.basename(a) == "subtest_runner.py" for a in argv))
if is_run:
    sys.exit(1)
os.execv({real!r}, [{real!r}, *argv])
'''

_PROBE_TEST = '''import unittest


class ProbeTest(unittest.TestCase):

    def test_probe_passes(self):
        self.assertEqual(1 + 1, 2)
'''


def _word(name):
    return re.compile(rf"(?<![\w-]){re.escape(name)}(?![\w-])")


class TheEmptyCaptureFallbackNamesTheRunnerTest(unittest.TestCase):
    """A scratch project with one test under `tests/`, and the silent-runner
    interpreter the client is handed."""

    def setUp(self):
        require_pytest_and_coverage()
        self.project = ScratchProject("python-silent-runner-", from_fixture=False)
        self.addCleanup(self.project.close)
        self.project.write("tests/__init__.py", "")
        self.project.write("tests/test_probe.py", _PROBE_TEST)
        self.python = os.path.join(self.project.root, "silent_runner_python")
        Path(self.python).write_text(
            _SILENT_RUNNER_INTERPRETER.format(real=sys.executable))
        os.chmod(self.python, 0o700)

    def drive(self, *argv):
        env = scrubbed_env(None)
        for key in _INHERITED_KEYS:
            env.pop(key, None)
        cmd = [sys.executable, str(CLIENTS / "python-crucible.py"), *argv,
               "--agent", SILENT_AGENT, "--reports", "reports",
               "--python", self.python, "--project-dir", self.project.dir]
        return subprocess.run(cmd, cwd=self.project.dir, env=env, capture_output=True,
                              text=True, timeout=TIMEOUT, check=False)

    def the_one_compile_text(self, result):
        why = diag(result)
        self.assertNotEqual(result.returncode, 0,
                            f"a runner that produced nothing fails the run; {why}")
        self.assertIsNotNone(envelope(result.stdout),
                             f"stdout must be one AXI envelope; {why}")
        self.assertEqual(self.project.runs_ingests(), [],
                         f"no report, so no report ingest; {why}")
        compiled = self.project.compile_ingests()
        self.assertEqual(len(compiled), 1,
                         f"exactly one compile record is filed; {why}")
        text = compiled[0].get("errors")
        if not isinstance(text, str):
            self.fail(f"the compile record carries its text; record={compiled[0]!r}")
        return text

    def assert_names_pytest(self, verb):
        self.project.declare(PYTEST)
        result = self.drive(verb)
        text = self.the_one_compile_text(result)
        self.assertRegex(text, _word(PYTEST),
                         f"under pytest the `{verb}` fallback must name pytest: {text!r}")

    def test_a_silent_pytest_test_run_files_a_fallback_naming_pytest(self):
        self.assert_names_pytest("test")

    def test_a_silent_pytest_regression_files_a_fallback_naming_pytest(self):
        self.assert_names_pytest("regression")

    def test_a_silent_unittest_test_run_files_a_fallback_naming_unittest_and_its_stream(self):
        self.project.declare()
        result = self.drive("test")
        text = self.the_one_compile_text(result)
        self.assertRegex(text, _word(UNITTEST),
                         f"under unittest the fallback names unittest: {text!r}")
        self.assertRegex(text, r"\bstream\b",
                         f"under unittest the fallback names the stream the runner "
                         f"never wrote: {text!r}")


if __name__ == "__main__":
    unittest.main()
