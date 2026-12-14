"""The rust, maven and arduino `pre-merge-gate` take `--log` and keep the
gate's test run in that file; without `--log` each gate runs as it always has.

`pre-merge-gate --log <path>` is accepted, not refused as usage, and the gate
leaves a file at `<path>` holding at least its own-stack test run's output:
every line its runner printed that the client relayed to its console, in the
order the runner printed it. The same gate without `--log` exits as the logged
gate does, with the same envelope verdict, and leaves no file in the directory
it ran from.

Each gate is real but its board: the real client, driven as an OS subprocess
over a scratch copy of the fixture its stack's real-runner gate tests use,
with its lint stage skipped:

  * rust: real cargo, cargo-nextest (0.9.130 or later) and cargo-llvm-cov,
    over `tests/fixtures/nextest/graph`, built in its own target directory;
  * maven: real maven and a real JVM over `tests/fixtures/reactor-live-project`,
    offline from the suite's own repository (`.cache/test-suite/m2`, filled
    by `scripts/provision-test-caches.sh`) under a HOME of its own; the
    project declares no compose file, so the gate's compose steps meet a
    `docker` that only answers success;
  * arduino: real `make` and `g++` over the native harness committed at
    `tests/fixtures/arduino-native` (its two green binaries); the compile
    check meets an `arduino-cli` that only answers success.

The runner (`cargo`, `mvn`, `make`) is a recording shim first on PATH
(`a_run_keeps_its_log_helpers`) handing each call to the real tool and keeping
what it printed. The board is a recording one. Nothing builds in the
repository's tree.

A missing toolchain or an unprovisioned repository FAILS that stack's tests,
naming what is missing.

Invocation:
    .venv/bin/python clients/python-crucible.py integration \
        --start-dir tests/client/fleet/integration \
        --pattern test_the_rust_maven_and_arduino_gates_keep_their_log.py
"""

import os
import shutil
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
from tests.client.rust.integration.test_a_rust_regression_keeps_its_log import (
    _toolchain_gap as rust_toolchain_gap,
)
from tests.client.rust.integration.test_a_rust_regression_keeps_its_log import (
    is_nextest_run,
)
from tests.client.maven.integration.test_a_scoped_maven_gate_runs_the_modules_a_change_reaches import (
    SUITE_MAVEN_REPO,
)
from tests.client.maven.integration.test_a_scoped_maven_gate_runs_the_modules_a_change_reaches import (
    _toolchain_gap as maven_toolchain_gap,
)
from tests.client.live_run_harness import install_project

REPO_ROOT = Path(__file__).resolve().parents[4]
FIXTURES = REPO_ROOT / "tests" / "fixtures"
GATE_VERB = "pre-merge-gate"
RUN_TIMEOUT = 900

#: The arduino gate's native dir, and the harness binaries it holds.
ARDUINO_NATIVE_DIR = "tests/native-green"
ARDUINO_STEMS = ("test_green_one", "test_green_two")


def _every_call(_argv) -> bool:
    return True


class _GateKeepsItsLog(unittest.TestCase):
    """One stack's gate, driven once without `--log` and once with it."""

    maxDiff = None
    STACK = ""
    CLIENT = ""
    RUNNER = ""
    _gap = None
    _runs = None
    _scratch = None
    _board = None

    # ── what a stack fills in ──────────────────────────────────────────────

    @classmethod
    def toolchain_gap(cls):
        raise NotImplementedError

    @classmethod
    def build_project(cls, scratch):
        """The scratch project; returns `(project, extra_env, extra_argv)`."""
        raise NotImplementedError

    @staticmethod
    def is_run_call(argv) -> bool:
        return _every_call(argv)

    # ── the drives ─────────────────────────────────────────────────────────

    @classmethod
    def setUpClass(cls):
        if not cls.STACK:
            return
        gap = cls.toolchain_gap()
        if gap:
            cls._gap = f"the real {cls.STACK} gate log tests need: {gap}"
            return
        cls._scratch = tempfile.mkdtemp(prefix=f"{cls.STACK}-gate-log-", dir="/tmp")
        cls._board = GateBoard(f"{cls.STACK}-gate-log")
        project, extra_env, extra_argv = cls.build_project(cls._scratch)
        install_project(project, cls._board.url, cls._board.key, cls._board.name)
        shim_dir = os.path.join(cls._scratch, "shim")
        write_runner_shim(shim_dir, cls.RUNNER)
        path_prefix = os.pathsep.join([shim_dir, *extra_env.pop("PATH_PREFIX", ())])
        env = drive_env(path_prefix, **extra_env)
        runs = {}
        for label in ("unlogged", "logged"):
            cycle_id = cls._board.file_plan(f"{cls.STACK}-gate-log-{label}")
            log_path = os.path.join(cls._scratch, "logs", f"{label}.log")
            os.makedirs(os.path.dirname(log_path), exist_ok=True)
            argv = [GATE_VERB, "--agent", f"{cls.STACK}-gate-log-{label}-agent",
                    "--project-dir", project, "--cycle", str(cycle_id),
                    "--skip-lint", *extra_argv]
            if label == "logged":
                argv += ["--log", log_path]
            run = drive(client_script(cls.CLIENT), argv,
                        cwd=os.path.join(cls._scratch, "cwd", label), env=env,
                        keep_dir=os.path.join(cls._scratch, "keep", label),
                        timeout=RUN_TIMEOUT)
            run["log"] = log_path
            runs[label] = run
        cls._runs = runs

    @classmethod
    def tearDownClass(cls):
        if cls._board is not None:
            cls._board.close()
        if cls._scratch:
            shutil.rmtree(cls._scratch, ignore_errors=True)

    def runs(self) -> dict:
        if self._gap:
            self.fail(self._gap)
        if self._runs is None:
            self.fail(f"{self.STACK}: the gate was never driven")
        return self._runs

    def relayed(self, run):
        return relayed_output(run["calls"], run["result"].stderr, self.is_run_call)

    # ── the tests ──────────────────────────────────────────────────────────

    def test_the_gate_given_a_log_leaves_its_test_runs_output_at_that_path(self):
        run = self.runs()["logged"]
        self.assertFalse(usage_refused(run["result"]),
                         f"{self.STACK}: `{GATE_VERB}` accepts --log; {transcript(run)}")
        self.assertIsNotNone(run["envelope"],
                             f"{self.STACK}: the gate answers in its envelope; "
                             f"{transcript(run)}")
        self.assertTrue(os.path.isfile(run["log"]),
                        f"{self.STACK}: the gate leaves its log at {run['log']}; "
                        f"{transcript(run)}")
        relayed = self.relayed(run)
        self.assertTrue(relayed,
                        f"{self.STACK}: the gate's test run printed output the "
                        f"client relayed; {transcript(run)}")
        log_text = Path(run["log"]).read_text(encoding="utf-8", errors="replace")
        self.assertEqual(
            missing_from_log(relayed, log_text), [],
            f"{self.STACK}: the log holds every line of the gate's test run, in "
            f"the order its runner printed it; the log holds {log_text[-2000:]!r}")

    def test_the_gate_without_a_log_runs_as_the_logged_one_and_leaves_no_log(self):
        runs = self.runs()
        run, logged = runs["unlogged"], runs["logged"]
        self.assertTrue(self.relayed(run),
                        f"{self.STACK}: the unlogged gate ran its tests; "
                        f"{transcript(run)}")
        self.assertIsNotNone(run["envelope"],
                             f"{self.STACK}: the unlogged gate answers in its "
                             f"envelope; {transcript(run)}")
        self.assertEqual(os.listdir(run["cwd"]), [],
                         f"{self.STACK}: the unlogged gate leaves no file where "
                         f"it ran; {transcript(run)}")
        self.assertEqual(
            logged["result"].returncode, run["result"].returncode,
            f"{self.STACK}: the logged gate exits as the unlogged one does; "
            f"unlogged: {transcript(run)}; logged: {transcript(logged)}")
        self.assertEqual(
            (logged["envelope"] or {}).get("ok"), run["envelope"].get("ok"),
            f"{self.STACK}: the logged gate's verdict is the unlogged one's; "
            f"logged: {transcript(logged)}")
        self.assertEqual(
            (logged["envelope"] or {}).get("stage"), run["envelope"].get("stage"),
            f"{self.STACK}: the logged gate stops where the unlogged one does; "
            f"logged: {transcript(logged)}")
        self.assertEqual(os.listdir(logged["cwd"]), [],
                         f"{self.STACK}: the logged gate writes its log where "
                         f"--log names, not where it ran; {transcript(logged)}")


class TheRustGateKeepsItsLogTest(_GateKeepsItsLog):
    STACK = "rust"
    CLIENT = "rust-crucible.py"
    RUNNER = "cargo"

    @classmethod
    def toolchain_gap(cls):
        return rust_toolchain_gap()

    @classmethod
    def build_project(cls, scratch):
        project = os.path.join(scratch, "project")
        shutil.copytree(FIXTURES / "nextest" / "graph", project,
                        ignore=shutil.ignore_patterns("target"))
        return (project, {"CARGO_TARGET_DIR": os.path.join(project, "target")},
                ["--min-free-g", "0"])

    @staticmethod
    def is_run_call(argv) -> bool:
        return is_nextest_run(argv)


class TheMavenGateKeepsItsLogTest(_GateKeepsItsLog):
    STACK = "mvn"
    CLIENT = "mvn-crucible.py"
    RUNNER = "mvn"

    @classmethod
    def toolchain_gap(cls):
        return maven_toolchain_gap()

    @classmethod
    def build_project(cls, scratch):
        project = os.path.join(scratch, "project")
        shutil.copytree(FIXTURES / "reactor-live-project", project,
                        ignore=shutil.ignore_patterns("target"))
        Path(project, ".mvn").mkdir(exist_ok=True)
        Path(project, ".mvn", "maven.config").write_text(
            f"-o\n-Dmaven.repo.local={SUITE_MAVEN_REPO}\n", encoding="utf-8")
        home = os.path.join(scratch, "home")
        os.makedirs(home)
        bin_dir = os.path.join(scratch, "bin")
        os.makedirs(bin_dir)
        docker = Path(bin_dir, "docker")
        docker.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        docker.chmod(0o755)
        return (project, {"PATH_PREFIX": (bin_dir,), "HOME": home,
                          "MAVEN_OPTS": f"-Duser.home={home}"}, [])


class TheArduinoGateKeepsItsLogTest(_GateKeepsItsLog):
    STACK = "arduino"
    CLIENT = "arduino-crucible.py"
    RUNNER = "make"

    @classmethod
    def toolchain_gap(cls):
        missing = [tool for tool in ("make", "g++") if shutil.which(tool) is None]
        return "; ".join(missing) or None

    @classmethod
    def build_project(cls, scratch):
        fixture = FIXTURES / "arduino-native"
        project = os.path.join(scratch, "project")
        native = os.path.join(project, *ARDUINO_NATIVE_DIR.split("/"))
        os.makedirs(native)
        shutil.copy(fixture / "crucible_native.h", native)
        for stem in ARDUINO_STEMS:
            shutil.copy(fixture / f"{stem}.cpp", native)
        Path(native, "Makefile").write_text(
            (fixture / "Makefile.in").read_text(encoding="utf-8")
            .replace("@TARGET@", "junit"), encoding="utf-8")
        bin_dir = os.path.join(scratch, "bin")
        os.makedirs(bin_dir)
        cli = Path(bin_dir, "arduino-cli")
        cli.write_text("#!/bin/sh\necho 'Sketch uses 1024 bytes'\nexit 0\n",
                       encoding="utf-8")
        cli.chmod(0o755)
        return (project, {"PATH_PREFIX": (bin_dir,), "ARDUINO_CLI": str(cli)},
                ["--dir", ARDUINO_NATIVE_DIR])


# The abstract scenario is no test of its own: only the three stacks run.
del _GateKeepsItsLog


if __name__ == "__main__":
    unittest.main()
