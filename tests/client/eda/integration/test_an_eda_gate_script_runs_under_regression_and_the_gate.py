"""A declared eda gate script runs under `regression` and the pre-merge gate,
alone or beside pytest entries.

`regression` files one run per `eda-gate` entry, under `regression`, plus --
only when an `eda-pytest` entry is declared -- the one pytest run over every
`eda-pytest` entry's paths (the union run). Its one envelope lists every run
in `entries[]`, keyed as the tier verbs key them (the union run keyed
`regression`), and its `run` block sums their counts. `pre-merge-gate` runs
each entry, a gate entry included, as a suite of its own: a `suites[]` row and
a run of its own under the entry's tier. A scoped gate (`--suites`) runs only
the entries it names, whatever else the project declares.

A project that declares only gate entries needs no pytest: `regression` and
the gate run with an interpreter that cannot import it, and `regression` opens
no pytest run. A gate script run by `regression` or by a gate suite runs in its
own directory, headless, whatever display the client had. A gate whose every
entry is an excluded `e2e` one probes nothing: neither pytest nor
`crucible_gate` is asked for, so no interpreter is spawned.

Every run drives the REAL `clients/eda-crucible.py` as an OS subprocess on a
scratch copy of `tests/fixtures/eda-project`, filing to a REAL throwaway board
behind a recording proxy (`tests/client/real_board.py`), with a REAL
interpreter (`tests/client/eda_gate_interpreter.py`): a scratch venv the gate
wheel is installed into, with no pytest, or one that imports this suite's
pytest beside it.

A missing `bun` or `uv` FAILS every test here, naming it.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.eda.integration.test_an_eda_gate_script_runs_under_regression_and_the_gate
"""

import json
import os
import shutil
import unittest
from pathlib import Path

from tests.client.eda_gate_interpreter import (
    build_gate_wheel,
    gate_and_pytest_python,
    gate_python,
)
from tests.client.eda_project_harness import (
    FRAMEWORK,
    EdaProject,
    RecordingInterpreter,
    diagnostics,
    envelope,
    scratch,
)
from tests.client.eda.integration.test_an_eda_gate_runs_each_entry_as_its_own_suite import (
    finished_cycle,
)
from tests.client.live_run_harness import RecordingBoard
from tests.client.real_board import RealBoard

_MODULE = {}

RUN_START = "/api/v2/runs/start"
GATE = "pre-merge-gate"
REGRESSION = "regression"
STREAM_CODEC = "crucible-events"
GATE_FRAMEWORK = "eda-gate"
GATE_STREAM = '{ codec = "crucible-events", path = "env:CRUCIBLE_STREAM" }'
#: What the client is handed as its own display, which no gate script may see.
CLIENT_DISPLAY = ":77"
CLIENT_WAYLAND_DISPLAY = "wayland-77"
#: The counts an envelope or a stored run states.
FIGURES = ("total", "passed", "failed", "pending")

# A passing check, a failing one and a check that cannot be made: 1/1/1.
FAILING_ROWS_GATE = '''"""A passing check, a failing one and a skip."""

from crucible_gate import check, skip

check("rowA", True)
check("rowB", False, "U4 B3 unconnected")
skip("bench", "not populated")
'''
# Two passing checks and a check that cannot be made: 2/0/1.
PASSING_ROWS_GATE = '''"""Two passing checks and a skip."""

from crucible_gate import check, skip

check("rowA", True)
check("rowB", True)
skip("bench", "not populated")
'''
ROWS_SCRIPT = "gates/rows_gate.py"

# A script that writes, beside itself, the directory it runs in and whether
# and how the display variables are set, then makes one passing check.
ENV_RECORD = "gate-env.json"
ENV_GATE = f'''"""Records the working directory and the display it was given."""

import json
import os
from pathlib import Path

WATCHED = ("QT_QPA_PLATFORM", "DISPLAY", "WAYLAND_DISPLAY")
Path(__file__).resolve().parent.joinpath({ENV_RECORD!r}).write_text(json.dumps({{
    "cwd": os.getcwd(),
    "env": {{name: os.environ.get(name) for name in WATCHED}},
    "set": {{name: name in os.environ for name in WATCHED}},
}}))

from crucible_gate import check  # noqa: E402

check("the environment is recorded", True)
'''
# Its own directory is neither the project dir nor `gates/`, as a board's
# tools live under `hardware/controller-board/`.
ENV_SCRIPT = "boards/controller/env_gate.py"

# The fixture's `tests/integ`: one test passes, one fails.
PYTEST_PATHS = ["tests/integ"]


def gate_entry(key, script):
    """An `eda-gate` entry's TOML under `key`, naming `script`."""
    return (f'[targets."{key}"]\nframework = "{GATE_FRAMEWORK}"\n'
            f'script = "{script}"\nstream = {GATE_STREAM}\n')


def pytest_entry(key, paths):
    """An `eda-pytest` entry's TOML under `key`, over `paths`."""
    return (f'[targets."{key}"]\nframework = "{FRAMEWORK}"\n'
            "paths = [" + ", ".join(f'"{p}"' for p in paths) + "]\n")


def counts(record):
    """The counts a stored run or an envelope block states."""
    return {key: (record or {}).get(key) for key in FIGURES}


def rows_by_suite(axi):
    """The gate envelope's `suites[]` rows, keyed by `suite`."""
    return {str(row.get("suite")): row
            for row in (axi or {}).get("suites") or [] if isinstance(row, dict)}


def setUpModule():
    bun = shutil.which("bun")
    if bun is None:
        _MODULE["gap"] = "bun is not on PATH: these runs file to a real board"
        return
    _MODULE["board"] = RealBoard(bun, "eda-gate-regression", proxy=True)


def tearDownModule():
    board = _MODULE.pop("board", None)
    if board is not None:
        board.close()


class Drive:
    """One client run: its exit, its envelope, what it sent the board and
    what the environment-recording script recorded while it ran (None when
    it never ran)."""

    def __init__(self, result, records, env_record):
        self.returncode = result.returncode
        self.stdout = result.stdout or ""
        self.stderr = result.stderr or ""
        self.axi = envelope(self.stdout)
        self.records = records
        self.env_record = env_record

    def starts(self):
        """The bodies of every run start, in wire order."""
        return [r.get("body") or {} for r in self.records
                if r.get("method") == "POST" and r.get("path") == RUN_START]

    def envelope_lines(self):
        return [line for line in self.stdout.splitlines() if line.startswith("axi:")]

    def diag(self):
        return (f"exit={self.returncode} stdout={self.stdout[-2500:]!r} "
                f"stderr={self.stderr[-2500:]!r}")


class _GateEntriesOnARealBoard(unittest.TestCase):
    """One scratch copy and one interpreter per class, on the module's real
    board; each class drives its verbs once, each under an agent of its own,
    in `drive_all`."""

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        cls.gap = _MODULE.get("gap")
        if cls.gap:
            return
        cls.board = _MODULE["board"]
        cls.project = EdaProject(cls, board=cls.board, project_key=cls.board.key)
        cls.project.declare_only_the_board()
        cls.python = cls.interpreter(build_gate_wheel(scratch(cls, "eda-gate-wheel-")))
        cls.prepare()
        cls.drives = {}
        cls.drive_all()

    @classmethod
    def interpreter(cls, wheel):
        """The interpreter this class's runs are handed."""
        raise NotImplementedError

    @classmethod
    def prepare(cls):
        """Write this class's scripts and declare its entries."""

    @classmethod
    def drive_all(cls):
        """Drive this class's verbs, each kept in `cls.drives`."""

    @classmethod
    def drive(cls, name, verb, *argv):
        """Register `name`'s agent, drive `verb` once with `argv`, and keep
        it as `name`, with what the environment-recording script recorded
        during it (the record is then removed, so the next drive starts
        without one)."""
        agent = cls.agent(name)
        registered = cls.project.drive("register", "--role", "report", agent=agent)
        if registered.returncode != 0:
            raise RuntimeError(f"register {agent}: {diagnostics(registered)}")
        mark = cls.board.proxy.count()
        result = cls.project.drive(
            verb, *argv, agent=agent, python=cls.python,
            env=cls.project.env(DISPLAY=CLIENT_DISPLAY, WAYLAND_DISPLAY=CLIENT_WAYLAND_DISPLAY))
        record = Path(cls.project.path(ENV_SCRIPT)).parent / ENV_RECORD
        recorded = None
        if record.is_file():
            recorded = json.loads(record.read_text(encoding="utf-8"))
            record.unlink()
        cls.drives[name] = Drive(result, cls.board.proxy.since(mark), recorded)
        return cls.drives[name]

    @classmethod
    def agent(cls, name):
        return f"{cls.__name__}-{name}"

    def setUp(self):
        if self.gap:
            self.fail(f"missing toolchain: {self.gap}")

    # ── readers ────────────────────────────────────────────────────────────
    def the_envelope(self, name):
        drive = self.drives[name]
        self.assertEqual(len(drive.envelope_lines()), 1, f"one envelope; {drive.diag()}")
        if drive.axi is None:
            self.fail(f"stdout must be one AXI envelope; {drive.diag()}")
        return drive.axi

    def stored(self, name):
        """Every test run `name`'s agent filed, as the board's list holds it."""
        return self.board.test_events(self.agent(name))

    def stored_by_framework(self, name):
        """`name`'s stored runs as `{framework: (tier, counts)}`, each
        framework filed exactly once."""
        stored = self.stored(name)
        frameworks = [e.get("framework") for e in stored]
        self.assertEqual(len(frameworks), len(set(frameworks)),
                         f"one stored run per framework; {stored!r} {self.drives[name].diag()}")
        return {e.get("framework"): (e.get("tier"), counts(e)) for e in stored}

    def assert_ran_in_its_own_directory_headless(self, name):
        drive = self.drives[name]
        recorded = drive.env_record
        if recorded is None:
            self.fail(f"the script never ran under {name}: it records {ENV_RECORD} "
                      f"beside itself; {drive.diag()}")
        self.assertEqual(recorded["cwd"],
                         os.path.realpath(os.path.dirname(self.project.path(ENV_SCRIPT))),
                         f"the script's working directory is its own directory; {recorded!r}")
        self.assertEqual(
            (recorded["env"]["QT_QPA_PLATFORM"], recorded["set"]["DISPLAY"],
             recorded["set"]["WAYLAND_DISPLAY"]),
            ("offscreen", False, False),
            f"Qt draws offscreen and no display reaches the script, though the client had "
            f"DISPLAY={CLIENT_DISPLAY} and WAYLAND_DISPLAY={CLIENT_WAYLAND_DISPLAY}; {recorded!r}")


class AProjectOfOnlyGateScriptsNeedsNoPytestTest(_GateEntriesOnARealBoard):
    """Only gate entries -- `integration/net` (a passing check, a failing one
    and a skip) and `module/env` (the environment-recording script, in a
    directory of its own) -- and an interpreter that cannot import pytest:
    `regression` and the full gate."""

    @classmethod
    def interpreter(cls, wheel):
        return gate_python(cls, wheel)

    @classmethod
    def prepare(cls):
        cls.project.write(ROWS_SCRIPT, FAILING_ROWS_GATE)
        cls.project.write(ENV_SCRIPT, ENV_GATE)
        cls.project.declare(gate_entry("integration/net", ROWS_SCRIPT))
        cls.project.declare(gate_entry("module/env", ENV_SCRIPT))

    @classmethod
    def drive_all(cls):
        cls.drive("regression", REGRESSION)
        cls.drive("gate", GATE)

    def test_regression_files_each_gate_script_as_its_own_run_under_regression(self):
        stored = self.stored_by_total("regression")
        self.assertEqual(stored,
                         [("regression", GATE_FRAMEWORK,
                           {"total": 1, "passed": 1, "failed": 0, "pending": 0}),
                          ("regression", GATE_FRAMEWORK,
                           {"total": 3, "passed": 1, "failed": 1, "pending": 1})],
                         f"one stored run per gate entry, each under regression; "
                         f"{self.drives['regression'].diag()}")

    def test_regression_opens_no_pytest_run(self):
        drive = self.drives["regression"]
        starts = drive.starts()
        self.assertEqual(sorted((s.get("tier"), s.get("stack"), s.get("framework"))
                                for s in starts),
                         [("regression", "eda", GATE_FRAMEWORK)] * 2,
                         f"two runs open, both gate runs under regression, and no pytest "
                         f"run; {drive.diag()}")

    def test_the_regression_envelope_lists_each_gate_entry_and_sums_them(self):
        drive = self.drives["regression"]
        axi = self.the_envelope("regression")
        events = {str(e.get("id")): e for e in self.stored("regression")}
        entries = sorted(axi.get("entries") or [], key=lambda e: str(e.get("key")))
        self.assertEqual([{k: e.get(k) for k in ("key", "verdict", "passed", "failed", "pending")}
                          for e in entries],
                         [{"key": "integration/net", "verdict": "fail", "passed": 1, "failed": 1,
                           "pending": 1},
                          {"key": "module/env", "verdict": "pass", "passed": 1, "failed": 0,
                           "pending": 0}],
                         f"one entry per gate run, keyed by its entry, no union run; "
                         f"{drive.diag()}")
        self.assertEqual(sorted(str(e.get("event")) for e in entries), sorted(events),
                         f"each entry names its own stored run; {drive.diag()}")
        self.assertEqual(counts(axi.get("run")),
                         {"total": 4, "passed": 2, "failed": 1, "pending": 1},
                         f"the run block sums the two runs; {drive.diag()}")
        self.assertEqual(axi.get("verdict"), "fail", f"a failed check fails it; {drive.diag()}")
        self.assertEqual(drive.returncode, 1, drive.diag())

    def test_regression_runs_the_script_in_its_own_directory_headless(self):
        self.assert_ran_in_its_own_directory_headless("regression")

    def test_the_gate_has_a_row_per_gate_entry_each_its_own_run_and_outcome(self):
        drive = self.drives["gate"]
        rows = rows_by_suite(self.the_envelope("gate"))
        expected = {"integration/net": ({"passed": 1, "failed": 1, "pending": 1}, "fail"),
                    "module/env": ({"passed": 1, "failed": 0, "pending": 0}, "pass")}
        self.assertEqual(sorted(rows), sorted(expected), f"one row per entry; {drive.diag()}")
        for suite, (figures, outcome) in expected.items():
            with self.subTest(suite=suite):
                row = rows.get(suite) or {}
                self.assertEqual((row.get("client"), row.get("stack"), row.get("gated")),
                                 ("eda-crucible.py", "eda", True),
                                 f"the row is the eda client's own suite; row={row!r}")
                self.assertEqual({k: row.get(k) for k in figures}, figures,
                                 f"the row's own counts; row={row!r}")
                self.assertEqual(row.get("outcome"), outcome, f"row={row!r}")
        stored = self.stored("gate")
        self.assertEqual(sorted((e.get("tier"), e.get("framework"), e.get("passed"),
                                 e.get("failed"), e.get("pending")) for e in stored),
                         [("integration", GATE_FRAMEWORK, 1, 1, 1),
                          ("module", GATE_FRAMEWORK, 1, 0, 0)],
                         f"one stored run per entry, under its own tier; {stored!r}")

    def test_a_gate_suite_runs_the_script_in_its_own_directory_headless(self):
        self.assert_ran_in_its_own_directory_headless("gate")

    def stored_by_total(self, name):
        """`name`'s stored runs as `(tier, framework, counts)`, ordered by
        total."""
        return sorted(((e.get("tier"), e.get("framework"), counts(e)) for e in self.stored(name)),
                      key=lambda item: item[2]["total"] or 0)


class AGateEntryBesideAPytestEntryTest(_GateEntriesOnARealBoard):
    """`integration/py` (`eda-pytest` over `tests/integ`: one passes, one
    fails) beside `integration/net` (a gate script: two passing checks and a
    skip), and an interpreter with pytest and the gate wheel: the
    `integration` tier verb, `regression`, the full gate and the gate scoped
    to `integration/py`."""

    @classmethod
    def interpreter(cls, wheel):
        return gate_and_pytest_python(cls, wheel)

    @classmethod
    def prepare(cls):
        cls.project.write(ROWS_SCRIPT, PASSING_ROWS_GATE)
        cls.project.declare(pytest_entry("integration/py", PYTEST_PATHS))
        cls.project.declare(gate_entry("integration/net", ROWS_SCRIPT))
        _plan, cls.cycle_id = finished_cycle(cls.board, "eda-gate-beside-pytest-scoped",
                                             closed_after=cls)

    @classmethod
    def drive_all(cls):
        cls.drive("integration", "integration")
        cls.drive("regression", REGRESSION)
        cls.drive("gate", GATE)
        cls.drive("scoped", GATE, "--suites", "integration/py", "--cycle", str(cls.cycle_id))

    def test_the_integration_tier_opens_one_run_per_entry(self):
        drive = self.drives["integration"]
        self.assertEqual(sorted((s.get("tier"), s.get("framework")) for s in drive.starts()),
                         [("integration", GATE_FRAMEWORK), ("integration", FRAMEWORK)],
                         f"two runs open under integration, one per entry; {drive.diag()}")
        self.assertEqual(self.stored_by_framework("integration"),
                         {FRAMEWORK: ("integration",
                                      {"total": 2, "passed": 1, "failed": 1, "pending": 0}),
                          GATE_FRAMEWORK: ("integration",
                                           {"total": 3, "passed": 2, "failed": 0, "pending": 1})},
                         f"each entry's run is stored with its own counts; {drive.diag()}")

    def test_regression_files_the_union_run_and_the_gate_run_under_regression(self):
        drive = self.drives["regression"]
        self.assertEqual(sorted((s.get("tier"), s.get("framework")) for s in drive.starts()),
                         [("regression", GATE_FRAMEWORK), ("regression", FRAMEWORK)],
                         f"the union run and the gate run open, both under regression; "
                         f"{drive.diag()}")
        self.assertEqual(self.stored_by_framework("regression"),
                         {FRAMEWORK: ("regression",
                                      {"total": 2, "passed": 1, "failed": 1, "pending": 0}),
                          GATE_FRAMEWORK: ("regression",
                                           {"total": 3, "passed": 2, "failed": 0, "pending": 1})},
                         f"the union run over the pytest paths and the script's run, each "
                         f"stored under regression; {drive.diag()}")

    def test_the_regression_envelope_keys_the_union_run_regression_and_sums_both(self):
        drive = self.drives["regression"]
        axi = self.the_envelope("regression")
        stored = {e.get("framework"): str(e.get("id")) for e in self.stored("regression")}
        entries = sorted(axi.get("entries") or [], key=lambda e: str(e.get("key")))
        self.assertEqual([{k: e.get(k) for k in ("key", "verdict", "passed", "failed", "pending")}
                          for e in entries],
                         [{"key": "integration/net", "verdict": "pass", "passed": 2, "failed": 0,
                           "pending": 1},
                          {"key": "regression", "verdict": "fail", "passed": 1, "failed": 1,
                           "pending": 0}],
                         f"the gate entry keyed by its entry, the union run keyed regression; "
                         f"{drive.diag()}")
        self.assertEqual([str(e.get("event")) for e in entries],
                         [stored.get(GATE_FRAMEWORK), stored.get(FRAMEWORK)],
                         f"each entry names its own stored run; {drive.diag()}")
        self.assertEqual(counts(axi.get("run")),
                         {"total": 5, "passed": 3, "failed": 1, "pending": 1},
                         f"the run block sums the two runs; {drive.diag()}")
        self.assertEqual(axi.get("verdict"), "fail",
                         f"the failing pytest test fails it; {drive.diag()}")

    def test_the_gate_has_a_row_per_entry_each_its_own_run_and_outcome(self):
        drive = self.drives["gate"]
        rows = rows_by_suite(self.the_envelope("gate"))
        expected = {"integration/py": ({"passed": 1, "failed": 1, "pending": 0}, "fail"),
                    "integration/net": ({"passed": 2, "failed": 0, "pending": 1}, "pass")}
        self.assertEqual(sorted(rows), sorted(expected), f"one row per entry; {drive.diag()}")
        for suite, (figures, outcome) in expected.items():
            with self.subTest(suite=suite):
                row = rows.get(suite) or {}
                self.assertEqual((row.get("client"), row.get("stack"), row.get("gated")),
                                 ("eda-crucible.py", "eda", True),
                                 f"the row is the eda client's own suite; row={row!r}")
                self.assertEqual({k: row.get(k) for k in figures}, figures,
                                 f"the row's own counts; row={row!r}")
                self.assertEqual(row.get("outcome"), outcome, f"row={row!r}")
        self.assertEqual(self.stored_by_framework("gate"),
                         {FRAMEWORK: ("integration",
                                      {"total": 2, "passed": 1, "failed": 1, "pending": 0}),
                          GATE_FRAMEWORK: ("integration",
                                           {"total": 3, "passed": 2, "failed": 0, "pending": 1})},
                         f"each row is a run of its own, under its entry's tier; {drive.diag()}")

    def test_a_gate_scoped_to_the_pytest_entry_runs_only_that_suite(self):
        drive = self.drives["scoped"]
        axi = self.the_envelope("scoped")
        self.assertEqual([(s.get("tier"), s.get("framework")) for s in drive.starts()],
                         [("integration", FRAMEWORK)],
                         f"one run opens, the pytest entry's, and the script never runs; "
                         f"{drive.diag()}")
        self.assertEqual(self.stored_by_framework("scoped"),
                         {FRAMEWORK: ("integration",
                                      {"total": 2, "passed": 1, "failed": 1, "pending": 0})},
                         f"only the named suite is stored; {drive.diag()}")
        row = rows_by_suite(axi).get("integration/py") or {}
        self.assertEqual(({k: row.get(k) for k in ("passed", "failed", "pending")},
                          row.get("outcome")),
                         ({"passed": 1, "failed": 1, "pending": 0}, "fail"),
                         f"the named suite's row; {drive.diag()}")


class AGateOfOnlyExcludedE2eEntriesProbesNothingTest(unittest.TestCase):
    """`e2e` (an `eda-pytest` entry) and `e2e/net` (an `eda-gate` entry), and
    nothing else, gated once with a recording interpreter, against a
    `RecordingBoard`."""

    @classmethod
    def setUpClass(cls):
        cls.python = RecordingInterpreter(
            os.path.join(scratch(cls, "eda-gate-e2e-only-python-"), "bin", "python"))
        board = RecordingBoard()
        cls.addClassCleanup(board.close)
        cls.project = EdaProject(cls, board=board)
        cls.project.declare_only_the_board()
        cls.project.write(ROWS_SCRIPT, PASSING_ROWS_GATE)
        cls.project.declare(pytest_entry("e2e", PYTEST_PATHS))
        cls.project.declare(gate_entry("e2e/net", ROWS_SCRIPT))
        cls.result = cls.project.drive(GATE, python=cls.python.path)

    def test_no_interpreter_is_spawned_not_even_a_probe(self):
        where = diagnostics(self.result)
        axi = envelope(self.result.stdout) or {}
        self.assertEqual(axi.get("verb"), GATE, f"the gate answers with its envelope; {where}")
        self.assertEqual(self.python.calls(), [],
                         f"no pytest probe and no crucible_gate probe: nothing runs; {where}")
        self.assertEqual(self.project.run_route_posts(), [], f"no run is opened; {where}")


# The shared base drives nothing of its own: out of the module's namespace, so
# unittest's loader collects only the concrete classes above.
del _GateEntriesOnARealBoard

if __name__ == "__main__":
    unittest.main()
