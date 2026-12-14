"""rust's `regression` keeps the run's full output in the file `--log` names,
with and without `--coverage`; without `--log` it runs as it always has.

`regression --log <path>` leaves a file at `<path>` holding the run's output:
every line the workspace's nextest run printed that the client relayed to its
console, in the order nextest printed it. That holds for the coverage-free run
and for the `--coverage` run alike. The same `regression` without `--log`
exits as the logged run does, with the same envelope verdict, and leaves no
file in the directory it ran from.

Everything is real but the board: the real `clients/rust-crucible.py`, real
cargo, cargo-nextest (0.9.130 or later) and cargo-llvm-cov, over the workspace
committed at `tests/fixtures/nextest/graph`, copied to /tmp and built there in
its own target directory. `cargo` is a recording shim first on PATH
(`a_run_keeps_its_log_helpers`) that hands each call to the real cargo and
keeps what it printed. The board is a recording one. Nothing builds in the
repository's tree.

A missing toolchain FAILS every test here, naming what is missing.

Invocation:
    .venv/bin/python clients/python-crucible.py integration \
        --start-dir tests/client/rust/integration \
        --pattern test_a_rust_regression_keeps_its_log.py
"""

import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from tests.client import client_script
from tests.client.a_gates_help_names_the_stages_it_runs_helpers import GateBoard
from tests.client.a_run_keeps_its_log_helpers import (
    drive,
    drive_env,
    missing_from_log,
    relayed_output,
    transcript,
    usage_refused,
    write_runner_shim,
)
from tests.client.live_run_harness import install_project

REPO_ROOT = Path(__file__).resolve().parents[4]
FIXTURE = REPO_ROOT / "tests" / "fixtures" / "nextest" / "graph"
RUST_CLIENT = client_script("rust-crucible.py")
VERB = "regression"
MIN_NEXTEST = (0, 9, 130)
RUN_TIMEOUT = 900

#: Each drive: its label and the flags it adds to `regression`. A logged
#: drive names its log; its unlogged twin runs the same flags without one.
DRIVES = (("plain", ()), ("plain-logged", ()),
          ("coverage", ("--coverage",)), ("coverage-logged", ("--coverage",)))
LOGGED = {"plain": "plain-logged", "coverage": "coverage-logged"}

_MODULE = {}


def _version_tuple(text):
    found = re.search(r"(\d+)\.(\d+)\.(\d+)", text or "")
    return tuple(int(x) for x in found.groups()) if found else None


def _toolchain_gap():
    """What is missing to run these tests, or None."""
    cargo = shutil.which("cargo")
    if cargo is None:
        return "cargo"
    missing = []
    nextest = subprocess.run([cargo, "nextest", "--version"], capture_output=True,
                             text=True, check=False)
    version = _version_tuple(nextest.stdout) if nextest.returncode == 0 else None
    if version is None or version < MIN_NEXTEST:
        missing.append(f"cargo-nextest 0.9.130 or later (found: "
                       f"{(nextest.stdout or nextest.stderr).strip()[:80] or 'none'})")
    llvm_cov = subprocess.run([cargo, "llvm-cov", "--version"], capture_output=True,
                              text=True, check=False)
    if llvm_cov.returncode != 0:
        missing.append("cargo-llvm-cov (a --coverage run)")
    return "; ".join(missing) or None


def is_nextest_run(argv):
    """Whether a cargo call is the run of the workspace's tests."""
    return argv[:1] == ["nextest"] and "run" in argv


def setUpModule():
    gap = _toolchain_gap()
    if gap:
        _MODULE["gap"] = f"the real-toolchain regression log tests need: {gap}"
        return
    scratch = tempfile.mkdtemp(prefix="rust-regression-log-", dir="/tmp")
    _MODULE["scratch"] = scratch
    project = os.path.join(scratch, "project")
    shutil.copytree(FIXTURE, project, ignore=shutil.ignore_patterns("target"))
    board = GateBoard("rust-regression-log")
    _MODULE["board"] = board
    install_project(project, board.url, board.key, board.name)
    shim_dir = os.path.join(scratch, "shim")
    write_runner_shim(shim_dir, "cargo")
    env = drive_env(shim_dir, CARGO_TARGET_DIR=os.path.join(project, "target"))
    runs = {}
    for label, flags in DRIVES:
        cycle_id = board.file_plan(f"rust-regression-log-{label}")
        log_path = os.path.join(scratch, "logs", f"{label}.log")
        os.makedirs(os.path.dirname(log_path), exist_ok=True)
        argv = [VERB, "--agent", f"rust-regression-log-{label}-agent",
                "--project-dir", project, "--cycle", str(cycle_id),
                "--min-free-g", "0", *flags]
        if label.endswith("-logged"):
            argv += ["--log", log_path]
        run = drive(RUST_CLIENT, argv, cwd=os.path.join(scratch, "cwd", label),
                    env=env, keep_dir=os.path.join(scratch, "keep", label),
                    timeout=RUN_TIMEOUT)
        run["log"] = log_path
        runs[label] = run
    _MODULE["runs"] = runs


def tearDownModule():
    board = _MODULE.pop("board", None)
    if board is not None:
        board.close()
    scratch = _MODULE.pop("scratch", None)
    if scratch:
        shutil.rmtree(scratch, ignore_errors=True)


class _RealRegression(unittest.TestCase):
    maxDiff = None

    def runs(self):
        if "gap" in _MODULE:
            self.fail(_MODULE["gap"])
        return _MODULE["runs"]


class ARustRegressionGivenALogWritesTheRunsOutputThereTest(_RealRegression):
    """`regression --log <path>`, with and without `--coverage`."""

    def test_a_regression_given_a_log_leaves_the_runs_output_at_that_path(self):
        runs = self.runs()
        for label in LOGGED.values():
            run = runs[label]
            with self.subTest(drive=label):
                self.assertFalse(
                    usage_refused(run["result"]),
                    f"`regression` accepts --log; {transcript(run)}")
                self.assertTrue(
                    os.path.isfile(run["log"]),
                    f"the run leaves its log at {run['log']}; {transcript(run)}")
                relayed = relayed_output(run["calls"], run["result"].stderr,
                                         is_nextest_run)
                self.assertTrue(
                    relayed,
                    f"the workspace's nextest run printed output the client "
                    f"relayed; {transcript(run)}")
                log_text = Path(run["log"]).read_text(encoding="utf-8",
                                                      errors="replace")
                self.assertEqual(
                    missing_from_log(relayed, log_text), [],
                    f"the log holds every line of the run's output, in the "
                    f"order nextest printed it; the log holds "
                    f"{log_text[-2000:]!r}")


class ARustRegressionWithoutALogRunsAsItDoesWithOneTest(_RealRegression):
    """`regression` without `--log` leaves no log and exits as the logged run
    of the same flags does."""

    def test_a_regression_without_a_log_runs_as_the_logged_one_and_leaves_no_log(self):
        runs = self.runs()
        for label, logged_label in LOGGED.items():
            run, logged = runs[label], runs[logged_label]
            with self.subTest(drive=label):
                self.assertTrue(
                    relayed_output(run["calls"], run["result"].stderr,
                                   is_nextest_run),
                    f"the unlogged run ran the workspace's tests; {transcript(run)}")
                self.assertIsNotNone(run["envelope"],
                                     f"the unlogged run answers in its envelope; "
                                     f"{transcript(run)}")
                self.assertEqual(
                    os.listdir(run["cwd"]), [],
                    f"the unlogged run leaves no file where it ran; "
                    f"{transcript(run)}")
                self.assertEqual(
                    logged["result"].returncode, run["result"].returncode,
                    f"the logged run exits as the unlogged one does; "
                    f"unlogged: {transcript(run)}; logged: {transcript(logged)}")
                self.assertEqual(
                    (logged["envelope"] or {}).get("ok"), run["envelope"].get("ok"),
                    f"the logged run's verdict is the unlogged one's; "
                    f"logged: {transcript(logged)}")
                self.assertEqual(
                    os.listdir(logged["cwd"]), [],
                    f"the logged run writes its log where --log names, not "
                    f"where it ran; {transcript(logged)}")


if __name__ == "__main__":
    unittest.main()
