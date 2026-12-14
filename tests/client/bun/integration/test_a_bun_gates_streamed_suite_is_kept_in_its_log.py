"""A bun `pre-merge-gate --log <path>` keeps the output of a suite whose
`crucible.targets` entry declares a `stream` in that log, and never on its
stdout, which holds the gate's envelope alone.

The real bun client's gate is driven, as an OS subprocess, over a scratch
package declaring one suite: a `test:` script whose table entry streams its
record (framework `vitest`, codec `crucible-events` through
`env:CRUCIBLE_STREAM`), so the gate runs it on its own, as a stream target,
and runs no whole bun suite. The script is a shell line the real `bun run`
runs: it prints one line on its stdout and one on its stderr, each unique to
the drive. The board is the recording `GateBoard`, whose health lists the
stream codec. The gate skips its check, lint and unit-check stages, which
the stream target's run does not need.

The real `bun` FAILS these tests when it is not on PATH, naming what is
missing.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.bun.integration.test_a_bun_gates_streamed_suite_is_kept_in_its_log
"""

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
import uuid
from pathlib import Path

from tests.client.a_gates_help_names_the_stages_it_runs_helpers import (
    CLIENT_FILES,
    GATE_VERB,
    GateBoard,
    gate_envelope,
)
from tests.client.bun_targets_harness import VITEST_STREAM_ENTRY
from tests.client.client_fleet_envelope_census_helpers import (
    declare_and_require_board,
    install_project_limits,
)
from tests.client.live_run_harness import scrubbed_env

TIMEOUT = 180
#: The streamed suite's script: a `test:` key, so the gate runs it.
STREAM_SCRIPT = "test:stream"


class ABunGatesStreamedSuiteIsKeptInItsLogTest(unittest.TestCase):
    """One bun gate, given `--log`, over a package whose one suite streams."""

    maxDiff = None
    _drive = None
    _gap = None
    _scratch = None
    _board = None

    @classmethod
    def setUpClass(cls):
        bun = shutil.which("bun")
        if bun is None:
            cls._gap = "the real `bun` on PATH: the gate runs the streamed suite with it"
            return
        cls._scratch = Path(tempfile.mkdtemp(prefix="bun-gate-streamed-log-"))
        cls._board = GateBoard("bun-gate-streamed-log")
        token = uuid.uuid4().hex
        cls.said_out = f"streamed suite stdout {token}"
        cls.said_err = f"streamed suite stderr {token}"
        project = cls._scratch / "project"
        project.mkdir()
        (project / ".env").write_text(f"CRUCIBLE_PROJECT_KEY={cls._board.key}\n",
                                      encoding="utf-8")
        install_project_limits(project)
        (project / "package.json").write_text(json.dumps({
            "name": "bun-gate-streamed-log", "private": True,
            "scripts": {STREAM_SCRIPT: f"echo '{cls.said_out}' && "
                                       f"echo '{cls.said_err}' 1>&2"},
            "crucible": {"targets": {STREAM_SCRIPT: VITEST_STREAM_ENTRY}}}),
            encoding="utf-8")
        declare_and_require_board(project, cls._board.url, CLIENT_FILES["bun"].name)
        cycle_id = cls._board.file_plan("bun-gate-streamed-log")
        log_path = cls._scratch / "logs" / "gate.log"
        log_path.parent.mkdir()
        env = scrubbed_env()
        for name in ("CRUCIBLE_URL", "CRUCIBLE_BASE", "CRUCIBLE_AGENT_ID",
                     "CRUCIBLE_PROJECT_KEY", "BUN_CRUCIBLE_PROJECT_DIR",
                     "BUN_CRUCIBLE_PACKAGE_DIR", "BUN_CRUCIBLE_BUN"):
            env.pop(name, None)
        argv = [sys.executable, str(CLIENT_FILES["bun"]), GATE_VERB,
                "--agent", "bun-gate-streamed-log-agent",
                "--project-dir", str(project), "--package-dir", str(project),
                "--cycle", str(cycle_id), "--reports", "reports", "--bun", bun,
                "--skip-check", "--skip-lint", "--skip-unit-check",
                "--log", str(log_path)]
        result = subprocess.run(argv, cwd=str(project), env=env,
                                capture_output=True, text=True, timeout=TIMEOUT,
                                check=False)
        cls._drive = {
            "result": result, "envelope": gate_envelope(result.stdout),
            "log": (log_path.read_text(encoding="utf-8", errors="replace")
                    if log_path.exists() else None)}

    @classmethod
    def tearDownClass(cls):
        if cls._board is not None:
            cls._board.close()
        if cls._scratch is not None:
            shutil.rmtree(cls._scratch, ignore_errors=True)

    def drive(self):
        if self._gap:
            self.fail(f"this proof needs {self._gap}")
        if self._drive is None:
            self.fail("the gate was never driven")
        return self._drive

    def transcript(self, drive):
        result = drive["result"]
        return (f"exit={result.returncode}\nenvelope={drive['envelope']!r}\n"
                f"stdout={(result.stdout or '')[-2500:]!r}\n"
                f"stderr={(result.stderr or '')[-2500:]!r}\n"
                f"log={'<no file>' if drive['log'] is None else drive['log'][-2500:]!r}")

    def ran_the_streamed_suite(self, drive):
        rows = [row for row in (drive["envelope"] or {}).get("suites") or []
                if isinstance(row, dict) and row.get("suite") == STREAM_SCRIPT]
        self.assertEqual(len(rows), 1,
                         f"the gate ran its one streamed suite; {self.transcript(drive)}")

    def test_the_streamed_suites_output_is_in_the_gates_log(self):
        drive = self.drive()
        self.ran_the_streamed_suite(drive)
        self.assertIsNotNone(drive["log"],
                             f"the gate leaves its log; {self.transcript(drive)}")
        lines = drive["log"].splitlines()
        missing = [said for said in (self.said_out, self.said_err) if said not in lines]
        self.assertEqual(
            missing, [],
            f"every line the streamed suite printed, on its stdout and on its "
            f"stderr, is in the gate's log; {self.transcript(drive)}")

    def test_the_gates_stdout_holds_its_envelope_alone(self):
        drive = self.drive()
        self.ran_the_streamed_suite(drive)
        stdout = drive["result"].stdout or ""
        leaked = [said for said in (self.said_out, self.said_err) if said in stdout]
        self.assertEqual(
            leaked, [],
            f"nothing the streamed suite printed reaches the gate's stdout; "
            f"{self.transcript(drive)}")
        self.assertTrue(
            stdout.startswith("axi:"),
            f"the gate's stdout opens with its envelope; {self.transcript(drive)}")


if __name__ == "__main__":
    unittest.main()
