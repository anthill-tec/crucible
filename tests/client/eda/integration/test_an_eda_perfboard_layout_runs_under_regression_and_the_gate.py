"""A declared Perfboard Studio layout runs under the tier verbs, `regression`
and the pre-merge gate beside the other eda entries.

A board declared under `layout = "perfboard"` (`[[eda.perfboard.boards]]`) is
one entry keyed `module/layout/<document stem>`, framework `eda-perfboard` on
the board: one run and one gate row, as an `eda-gate` entry is. With
`module/layout/led_board` (the layout) and `module/board-check` (a gate
script) declared, `module` opens two runs, one per entry. Two boards are two
entries: `module` opens a run per board, `regression` files one per board,
the gate has a row per board, `--entry` and `--suites` select one board by
its key, and a stale result fails only its own board's row. `regression`
files one run per board and `eda-gate` entry under `regression`, plus -- only when
an `eda-pytest` entry is declared -- the one pytest run over every
`eda-pytest` entry's paths (the union run, keyed `regression`); its one
envelope lists every run in `entries[]`, each keyed by its entry, and its
`run` block sums their counts. `pre-merge-gate` runs each entry as a suite of
its own: a `suites[]` row of the eda client's, a run of its own under the
entry's tier, and its own outcome; a stale result fails only the layout's row;
`--suites module/layout/led_board` runs only that suite.

A project whose only entries are boards needs no pytest: `regression`
and the gate run its layout with an interpreter that cannot import it, and
never probe for it. Under `regression` and the gate, as under a tier verb, the
ingest runs as `<interpreter> -m crucible_gate.perfboard ingest --document
<abs> --results <abs> [--height-limit-mm N]` in the project dir, headless,
`CRUCIBLE_STREAM` naming the stream.

The layout is the committed `tests/fixtures/perfboard/led_board.perf` with
the results its capture wrote under a 21.6 mm height limit, laid into a
scratch copy of `tests/fixtures/eda-project`. Every run drives the REAL
`clients/eda-crucible.py` as an OS subprocess, filing to a REAL throwaway
board behind a recording proxy (`tests/client/real_board.py`), its interpreter
a recording wrapper that logs each argv, working directory and environment
and then `exec`s a scratch venv holding the gate wheel built from the checkout
(with no pytest, or importing this suite's pytest beside it).

A missing `bun` or `uv` FAILS every test here, naming it.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \\
        tests.client.eda.integration.test_an_eda_perfboard_layout_runs_under_regression_and_the_gate
"""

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
    diagnostics,
    envelope,
    scratch,
)
from tests.client.eda.integration.test_an_eda_gate_runs_each_entry_as_its_own_suite import (
    finished_cycle,
)
from tests.client.eda.integration.test_an_eda_gate_script_runs_under_regression_and_the_gate import (
    GATE_FRAMEWORK,
    PASSING_ROWS_GATE,
    PYTEST_PATHS,
    counts,
    gate_entry,
    pytest_entry,
    rows_by_suite,
)
from tests.client.eda.integration.test_an_eda_perfboard_layout_is_gated_from_its_committed_results import (
    CAPTURED_LIMIT,
    CHECKS,
    DOCUMENT,
    FIXTURE_PERF,
    FIXTURE_RESULTS,
    INGEST_ARGV,
    KEY,
    LAYOUT_TRAIT,
    RESULTS,
    RecordingGateInterpreter,
    board_table,
    flip_last_byte,
    lay_down,
    leaves,
    perfboard_entry,
    sha256,
)
from tests.client.real_board import RealBoard

_MODULE = {}

PERFBOARD_FRAMEWORK = "eda-perfboard"
#: The pytest entries' framework.
PYTEST_FRAMEWORK = FRAMEWORK
#: The layout entry's key: `module/layout/<document stem>`.
LAYOUT = KEY
#: A second board: a copy of the fixture document under another file name,
#: with a copy of its results, and the entry it declares.
SPARE_DOCUMENT = "layout/spare_board.perf"
SPARE_RESULTS = "layout/spare_board-results"
SPARE = "module/layout/spare_board"
RUN_START = "/api/v2/runs/start"
GATE = "pre-merge-gate"
REGRESSION = "regression"
MODULE = "module"
#: The gate-script entry declared beside the layout, under the same tier.
BOARD_CHECK = "module/board-check"
BOARD_CHECK_SCRIPT = "gates/board_check.py"
#: The pytest entry declared beside the layout in the union-run case.
PYTEST_KEY = "integration/py"
#: The argv of the client's pytest probe.
PYTEST_PROBE = ["-c", "import pytest"]

#: What the client is handed as its own display, which no ingest may see.
CLIENT_DISPLAY = ":77"
CLIENT_WAYLAND_DISPLAY = "wayland-77"

#: The layout's run over the fixture as captured: seven passing checks.
LAYOUT_PASSES = {"total": 7, "passed": 7, "failed": 0, "pending": 0}
#: The layout's run over a stale document: all seven fail.
LAYOUT_STALE = {"total": 7, "passed": 0, "failed": 7, "pending": 0}
#: `PASSING_ROWS_GATE`'s run: two passing checks and a skip.
BOARD_CHECK_PASSES = {"total": 3, "passed": 2, "failed": 0, "pending": 1}
#: The fixture's `tests/integ` under pytest: one passes, one fails.
PYTEST_UNION = {"total": 2, "passed": 1, "failed": 1, "pending": 0}


def setUpModule():
    bun = shutil.which("bun")
    if bun is None:
        _MODULE["gap"] = "bun is not on PATH: these runs file to a real board"
        return
    if shutil.which("uv") is None:
        _MODULE["gap"] = "uv is not on PATH: the gate wheel is installed through it"
        return
    _MODULE["board"] = RealBoard(bun, "eda-perfboard-regression", proxy=True)


def tearDownModule():
    board = _MODULE.pop("board", None)
    if board is not None:
        board.close()


def row_figures(row):
    return {key: (row or {}).get(key) for key in ("passed", "failed", "pending")}


class Drive:
    """One client run: its exit, its envelope, what it sent the board and
    every interpreter call made while it ran."""

    def __init__(self, result, records, calls):
        self.returncode = result.returncode
        self.stdout = result.stdout or ""
        self.stderr = result.stderr or ""
        self.axi = envelope(self.stdout)
        self.records = records
        self.calls = calls

    def starts(self):
        """The bodies of every run start, in wire order."""
        return [r.get("body") or {} for r in self.records
                if r.get("method") == "POST" and r.get("path") == RUN_START]

    def ingest_calls(self):
        return [c for c in self.calls if c["argv"][:len(INGEST_ARGV)] == INGEST_ARGV]

    def pytest_probes(self):
        return [c for c in self.calls if c["argv"] == PYTEST_PROBE]

    def envelope_lines(self):
        return [line for line in self.stdout.splitlines() if line.startswith("axi:")]

    def diag(self):
        return (f"exit={self.returncode} stdout={self.stdout[-2500:]!r} "
                f"stderr={self.stderr[-2500:]!r}")


class _PerfboardEntriesOnARealBoard(unittest.TestCase):
    """One scratch copy holding the layout and one recording interpreter per
    class, on the module's real board; each class drives its verbs once,
    each under an agent of its own, in `drive_all`."""

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        cls.gap = _MODULE.get("gap")
        if cls.gap:
            return
        cls.board = _MODULE["board"]
        cls.project = EdaProject(cls, board=cls.board, project_key=cls.board.key)
        cls.project.declare_only_the_board()
        lay_down(cls.project)
        cls.python = RecordingGateInterpreter(
            Path(scratch(cls, "eda-perfboard-regression-python-"), "bin", "python"),
            cls.interpreter(build_gate_wheel(scratch(cls, "eda-perfboard-regression-wheel-"))))
        cls.prepare()
        cls.drives = {}
        cls.drive_all()

    @classmethod
    def interpreter(cls, wheel):
        """The real interpreter the recording wrapper `exec`s."""
        raise NotImplementedError

    @classmethod
    def prepare(cls):
        """Write this class's scripts and declare its entries."""

    @classmethod
    def drive_all(cls):
        """Drive this class's verbs, each kept in `cls.drives`."""

    @classmethod
    def drive(cls, name, verb, *argv):
        """Register `name`'s agent, drive `verb` once with `argv` and keep it
        as `name`, with the interpreter calls made during it."""
        agent = cls.agent(name)
        registered = cls.project.drive("register", "--role", "report", agent=agent)
        if registered.returncode != 0:
            raise RuntimeError(f"register {agent}: {diagnostics(registered)}")
        mark = cls.board.proxy.count()
        called = len(cls.python.calls())
        result = cls.project.drive(
            verb, *argv, agent=agent, python=cls.python.path,
            env=cls.project.env(DISPLAY=CLIENT_DISPLAY, WAYLAND_DISPLAY=CLIENT_WAYLAND_DISPLAY))
        cls.drives[name] = Drive(result, cls.board.proxy.since(mark),
                                 cls.python.calls()[called:])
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

    def the_layout_run(self, name):
        """The one stored `eda-perfboard` run of `name`'s agent."""
        runs = [e for e in self.stored(name) if e.get("framework") == PERFBOARD_FRAMEWORK]
        self.assertEqual(len(runs), 1, f"one layout run is stored; {self.drives[name].diag()}")
        return runs[0]

    def assert_ingest_ran_in_the_project_dir_headless(self, name):
        drive = self.drives[name]
        calls = drive.ingest_calls()
        self.assertEqual(len(calls), 1,
                         f"the ingest is spawned once under {name}; {drive.calls!r} {drive.diag()}")
        call = calls[0]
        self.assertEqual(call["argv"],
                         [*INGEST_ARGV, "--document", self.project.path(DOCUMENT),
                          "--results", self.project.path(RESULTS),
                          "--height-limit-mm", CAPTURED_LIMIT],
                         f"the ingest's argv, its arguments absolute; {call!r}")
        self.assertEqual(call["cwd"], self.project.dir,
                         f"the ingest runs in the project dir; {call!r}")
        self.assertEqual(call["env"]["QT_QPA_PLATFORM"], "offscreen", f"{call!r}")
        self.assertEqual((call["set"]["DISPLAY"], call["set"]["WAYLAND_DISPLAY"]), (False, False),
                         f"the client's display (DISPLAY={CLIENT_DISPLAY}, WAYLAND_DISPLAY="
                         f"{CLIENT_WAYLAND_DISPLAY}) never reaches the ingest; {call!r}")
        self.assertTrue(os.path.isabs(call["env"]["CRUCIBLE_STREAM"] or ""),
                        f"the stream is named by an absolute path; {call!r}")


class APerfboardLayoutBesideAGateScriptTest(_PerfboardEntriesOnARealBoard):
    """`module/layout/led_board` (the fixture's board under its captured 21.6 mm limit:
    seven passing checks) beside `module/board-check` (a gate script: two
    passing checks and a skip), and an interpreter that cannot import pytest:
    the `module` tier verb, `regression`, the full gate, the gate scoped to
    `module/layout/led_board`, and -- the document then changed by one byte -- the full
    gate over a stale result."""

    @classmethod
    def interpreter(cls, wheel):
        return gate_python(cls, wheel)

    @classmethod
    def prepare(cls):
        cls.project.write(BOARD_CHECK_SCRIPT, PASSING_ROWS_GATE)
        cls.project.declare(perfboard_entry(CAPTURED_LIMIT))
        cls.project.declare(gate_entry(BOARD_CHECK, BOARD_CHECK_SCRIPT))
        _plan, cls.cycle_id = finished_cycle(cls.board, "eda-perfboard-beside-gate-scoped",
                                             closed_after=cls)

    @classmethod
    def drive_all(cls):
        cls.drive("module", MODULE)
        cls.drive("regression", REGRESSION)
        cls.drive("gate", GATE)
        cls.drive("scoped", GATE, "--suites", LAYOUT, "--cycle", str(cls.cycle_id))
        flip_last_byte(Path(cls.project.path(DOCUMENT)))
        cls.drive("stale", GATE)

    def test_the_module_tier_opens_one_run_per_entry_each_under_its_own_framework(self):
        drive = self.drives["module"]
        self.assertEqual(sorted((s.get("tier"), s.get("stack"), s.get("framework"))
                                for s in drive.starts()),
                         [(MODULE, "eda", GATE_FRAMEWORK), (MODULE, "eda", PERFBOARD_FRAMEWORK)],
                         f"two runs open under module, one per entry; {drive.diag()}")
        self.assertEqual(self.stored_by_framework("module"),
                         {PERFBOARD_FRAMEWORK: (MODULE, LAYOUT_PASSES),
                          GATE_FRAMEWORK: (MODULE, BOARD_CHECK_PASSES)},
                         f"each entry's run is stored with its own counts; {drive.diag()}")

    def test_regression_files_one_run_per_entry_under_regression_and_no_pytest_run(self):
        drive = self.drives["regression"]
        self.assertEqual(sorted((s.get("tier"), s.get("stack"), s.get("framework"))
                                for s in drive.starts()),
                         [(REGRESSION, "eda", GATE_FRAMEWORK),
                          (REGRESSION, "eda", PERFBOARD_FRAMEWORK)],
                         f"the layout's run and the script's run open under regression, and no "
                         f"pytest run; {drive.diag()}")
        self.assertEqual(self.stored_by_framework("regression"),
                         {PERFBOARD_FRAMEWORK: (REGRESSION, LAYOUT_PASSES),
                          GATE_FRAMEWORK: (REGRESSION, BOARD_CHECK_PASSES)},
                         f"each entry's run is stored under regression with its own counts; "
                         f"{drive.diag()}")
        self.assertEqual(drive.pytest_probes(), [],
                         f"no eda-pytest entry: pytest is never probed; {drive.calls!r}")

    def test_the_regression_envelope_lists_each_entry_by_its_key_and_sums_them(self):
        drive = self.drives["regression"]
        axi = self.the_envelope("regression")
        stored = {e.get("framework"): str(e.get("id")) for e in self.stored("regression")}
        entries = sorted(axi.get("entries") or [], key=lambda e: str(e.get("key")))
        self.assertEqual([{k: e.get(k) for k in ("key", "verdict", "passed", "failed", "pending")}
                          for e in entries],
                         [{"key": BOARD_CHECK, "verdict": "pass", "passed": 2, "failed": 0,
                           "pending": 1},
                          {"key": LAYOUT, "verdict": "pass", "passed": 7, "failed": 0,
                           "pending": 0}],
                         f"one entry per run, keyed by its entry, no union run; {drive.diag()}")
        self.assertEqual([str(e.get("event")) for e in entries],
                         [stored.get(GATE_FRAMEWORK), stored.get(PERFBOARD_FRAMEWORK)],
                         f"each entry names its own stored run; {drive.diag()}")
        self.assertEqual(counts(axi.get("run")),
                         {"total": 10, "passed": 9, "failed": 0, "pending": 1},
                         f"the run block sums the two runs; {drive.diag()}")
        self.assertEqual(axi.get("verdict"), "pass", f"nothing fails; {drive.diag()}")
        self.assertEqual(drive.returncode, 0, drive.diag())

    def test_regression_runs_the_ingest_in_the_project_dir_headless(self):
        self.assert_ingest_ran_in_the_project_dir_headless("regression")

    def test_the_gate_has_a_row_per_entry_each_the_eda_clients_own_run_and_outcome(self):
        drive = self.drives["gate"]
        rows = rows_by_suite(self.the_envelope("gate"))
        expected = {LAYOUT: ({"passed": 7, "failed": 0, "pending": 0}, "pass"),
                    BOARD_CHECK: ({"passed": 2, "failed": 0, "pending": 1}, "pass")}
        self.assertEqual(sorted(rows), sorted(expected), f"one row per entry; {drive.diag()}")
        for suite, (figures, outcome) in expected.items():
            with self.subTest(suite=suite):
                row = rows.get(suite) or {}
                self.assertEqual((row.get("client"), row.get("stack"), row.get("gated")),
                                 ("eda-crucible.py", "eda", True),
                                 f"the row is the eda client's own suite; row={row!r}")
                self.assertEqual(row_figures(row), figures, f"the row's own counts; row={row!r}")
                self.assertEqual(row.get("outcome"), outcome, f"row={row!r}")
        self.assertEqual(self.stored_by_framework("gate"),
                         {PERFBOARD_FRAMEWORK: (MODULE, LAYOUT_PASSES),
                          GATE_FRAMEWORK: (MODULE, BOARD_CHECK_PASSES)},
                         f"each row is a run of its own, under its entry's tier; {drive.diag()}")
        self.assertEqual(drive.pytest_probes(), [],
                         f"no eda-pytest suite: pytest is never probed; {drive.calls!r}")

    def test_a_gate_suite_runs_the_ingest_in_the_project_dir_headless(self):
        self.assert_ingest_ran_in_the_project_dir_headless("gate")

    def test_a_stale_result_fails_only_the_layout_row(self):
        drive = self.drives["stale"]
        self.assertNotEqual(sha256(self.project.path(DOCUMENT)), sha256(FIXTURE_PERF),
                            "the document was changed after its capture")
        rows = rows_by_suite(self.the_envelope("stale"))
        self.assertEqual(sorted(rows), sorted([LAYOUT, BOARD_CHECK]),
                         f"one row per entry; {drive.diag()}")
        layout, board_check = rows.get(LAYOUT) or {}, rows.get(BOARD_CHECK) or {}
        self.assertEqual((row_figures(layout), layout.get("outcome")),
                         ({"passed": 0, "failed": 7, "pending": 0}, "fail"),
                         f"every check of the layout fails as stale; row={layout!r}")
        self.assertEqual((row_figures(board_check), board_check.get("outcome")),
                         ({"passed": 2, "failed": 0, "pending": 1}, "pass"),
                         f"the gate script's row is untouched; row={board_check!r}")
        self.assertEqual(self.stored_by_framework("stale"),
                         {PERFBOARD_FRAMEWORK: (MODULE, LAYOUT_STALE),
                          GATE_FRAMEWORK: (MODULE, BOARD_CHECK_PASSES)},
                         f"each row's own stored run; {drive.diag()}")
        event = self.board.event(self.the_layout_run("stale")["id"])
        found = {name: (status, (message or "")) for name, status, message, _s
                 in leaves(event.get("tree"))}
        self.assertEqual(sorted(found), sorted(CHECKS), f"the seven checks; {found!r}")
        for name, (status, message) in found.items():
            with self.subTest(check=name):
                self.assertEqual(status, "fail", f"{name}; {found!r}")
                self.assertIn("stale", message, f"{name} fails as stale; {message!r}")
        self.assertNotEqual(drive.returncode, 0, f"a failing row fails the gate; {drive.diag()}")

    def test_a_gate_scoped_to_the_layout_runs_only_that_suite(self):
        drive = self.drives["scoped"]
        axi = self.the_envelope("scoped")
        self.assertEqual([(s.get("tier"), s.get("framework")) for s in drive.starts()],
                         [(MODULE, PERFBOARD_FRAMEWORK)],
                         f"one run opens, the layout's, and the script never runs; "
                         f"{drive.diag()}")
        self.assertEqual(self.stored_by_framework("scoped"),
                         {PERFBOARD_FRAMEWORK: (MODULE, LAYOUT_PASSES)},
                         f"only the named suite is stored; {drive.diag()}")
        row = rows_by_suite(axi).get(LAYOUT) or {}
        self.assertEqual((row_figures(row), row.get("outcome")),
                         ({"passed": 7, "failed": 0, "pending": 0}, "pass"),
                         f"the named suite's row; {drive.diag()}")
        self.assertNotIn(BOARD_CHECK, rows_by_suite(axi),
                         f"the unnamed suite has no row; {drive.diag()}")
        self.assertEqual(len(drive.ingest_calls()), 1, f"the ingest runs once; {drive.calls!r}")


class AProjectOfOnlyPerfboardLayoutsNeedsNoPytestTest(_PerfboardEntriesOnARealBoard):
    """Only `module/layout/led_board` (seven passing checks) and an interpreter that
    cannot import pytest: `regression` and the full gate."""

    @classmethod
    def interpreter(cls, wheel):
        return gate_python(cls, wheel)

    @classmethod
    def prepare(cls):
        cls.project.declare(perfboard_entry(CAPTURED_LIMIT))

    @classmethod
    def drive_all(cls):
        cls.drive("regression", REGRESSION)
        cls.drive("gate", GATE)

    def test_regression_runs_the_layout_with_an_interpreter_that_cannot_import_pytest(self):
        drive = self.drives["regression"]
        axi = self.the_envelope("regression")
        self.assertEqual([(s.get("tier"), s.get("stack"), s.get("framework"))
                          for s in drive.starts()],
                         [(REGRESSION, "eda", PERFBOARD_FRAMEWORK)],
                         f"one run opens, the layout's, and no pytest run; {drive.diag()}")
        self.assertEqual(self.stored_by_framework("regression"),
                         {PERFBOARD_FRAMEWORK: (REGRESSION, LAYOUT_PASSES)},
                         f"the layout's run, stored under regression; {drive.diag()}")
        self.assertEqual([(e.get("key"), e.get("verdict")) for e in axi.get("entries") or []],
                         [(LAYOUT, "pass")], f"one entry, keyed by the layout; {drive.diag()}")
        self.assertEqual(counts(axi.get("run")), LAYOUT_PASSES, drive.diag())
        self.assertEqual((axi.get("verdict"), drive.returncode), ("pass", 0), drive.diag())
        self.assertEqual(drive.pytest_probes(), [],
                         f"pytest is never probed; {drive.calls!r}")

    def test_regression_runs_the_ingest_in_the_project_dir_headless(self):
        self.assert_ingest_ran_in_the_project_dir_headless("regression")

    def test_the_gate_runs_the_layout_with_an_interpreter_that_cannot_import_pytest(self):
        drive = self.drives["gate"]
        rows = rows_by_suite(self.the_envelope("gate"))
        self.assertEqual(sorted(rows), [LAYOUT], f"one row, the layout's; {drive.diag()}")
        row = rows.get(LAYOUT) or {}
        self.assertEqual((row.get("client"), row.get("stack"), row.get("gated")),
                         ("eda-crucible.py", "eda", True), f"row={row!r}")
        self.assertEqual((row_figures(row), row.get("outcome")),
                         ({"passed": 7, "failed": 0, "pending": 0}, "pass"), f"row={row!r}")
        self.assertEqual(self.stored_by_framework("gate"),
                         {PERFBOARD_FRAMEWORK: (MODULE, LAYOUT_PASSES)},
                         f"the layout's run, stored under its tier; {drive.diag()}")
        self.assertEqual(drive.pytest_probes(), [],
                         f"pytest is never probed; {drive.calls!r}")

    def test_a_gate_suite_runs_the_ingest_in_the_project_dir_headless(self):
        self.assert_ingest_ran_in_the_project_dir_headless("gate")


class APerfboardLayoutBesideAPytestEntryTest(_PerfboardEntriesOnARealBoard):
    """`module/layout/led_board` (seven passing checks) beside `integration/py`
    (`eda-pytest` over `tests/integ`: one passes, one fails), and an
    interpreter with pytest and the gate wheel: `regression`."""

    @classmethod
    def interpreter(cls, wheel):
        return gate_and_pytest_python(cls, wheel)

    @classmethod
    def prepare(cls):
        cls.project.declare(perfboard_entry(CAPTURED_LIMIT))
        cls.project.declare(pytest_entry(PYTEST_KEY, PYTEST_PATHS))

    @classmethod
    def drive_all(cls):
        cls.drive("regression", REGRESSION)

    def test_regression_files_the_union_run_and_the_layout_run_under_regression(self):
        drive = self.drives["regression"]
        self.assertEqual(sorted((s.get("tier"), s.get("framework")) for s in drive.starts()),
                         [(REGRESSION, PERFBOARD_FRAMEWORK), (REGRESSION, PYTEST_FRAMEWORK)],
                         f"the union run and the layout's run open, both under regression; "
                         f"{drive.diag()}")
        self.assertEqual(self.stored_by_framework("regression"),
                         {PYTEST_FRAMEWORK: (REGRESSION, PYTEST_UNION),
                          PERFBOARD_FRAMEWORK: (REGRESSION, LAYOUT_PASSES)},
                         f"the union run over the pytest paths and the layout's run, each "
                         f"stored under regression; {drive.diag()}")

    def test_the_regression_envelope_keys_the_union_run_regression_and_the_layout_by_its_entry(self):
        drive = self.drives["regression"]
        axi = self.the_envelope("regression")
        stored = {e.get("framework"): str(e.get("id")) for e in self.stored("regression")}
        entries = sorted(axi.get("entries") or [], key=lambda e: str(e.get("key")))
        self.assertEqual([{k: e.get(k) for k in ("key", "verdict", "passed", "failed", "pending")}
                          for e in entries],
                         [{"key": LAYOUT, "verdict": "pass", "passed": 7, "failed": 0,
                           "pending": 0},
                          {"key": REGRESSION, "verdict": "fail", "passed": 1, "failed": 1,
                           "pending": 0}],
                         f"the layout keyed by its entry, the union run keyed regression; "
                         f"{drive.diag()}")
        self.assertEqual([str(e.get("event")) for e in entries],
                         [stored.get(PERFBOARD_FRAMEWORK), stored.get(PYTEST_FRAMEWORK)],
                         f"each entry names its own stored run; {drive.diag()}")
        self.assertEqual(counts(axi.get("run")),
                         {"total": 9, "passed": 8, "failed": 1, "pending": 0},
                         f"the run block sums the two runs; {drive.diag()}")
        self.assertEqual((axi.get("verdict"), drive.returncode), ("fail", 1),
                         f"the failing pytest test fails it; {drive.diag()}")

    def test_regression_runs_the_ingest_in_the_project_dir_headless(self):
        self.assert_ingest_ran_in_the_project_dir_headless("regression")


class TwoBoardsAreTwoEntriesTest(_PerfboardEntriesOnARealBoard):
    """Two boards under `layout = "perfboard"` -- `led_board.perf` and
    `spare_board.perf`, byte-for-byte copies with their captured results, each
    under the captured 21.6 mm limit -- and an interpreter that cannot import
    pytest: the `module` tier verb, `regression`, the full gate, `module
    --entry` and the gate `--suites` naming the spare board, and -- the spare
    document then changed by one byte -- the full gate over its stale
    result."""

    @classmethod
    def interpreter(cls, wheel):
        return gate_python(cls, wheel)

    @classmethod
    def prepare(cls):
        spare = Path(cls.project.path(SPARE_DOCUMENT))
        shutil.copyfile(FIXTURE_PERF, spare)
        shutil.copytree(FIXTURE_RESULTS, cls.project.path(SPARE_RESULTS))
        cls.project.declare(f"{LAYOUT_TRAIT}\n{board_table()}\n"
                            f"{board_table(SPARE_DOCUMENT, SPARE_RESULTS)}")
        _plan, cls.cycle_id = finished_cycle(cls.board, "eda-perfboard-two-boards-scoped",
                                             closed_after=cls)

    @classmethod
    def drive_all(cls):
        cls.drive("module", MODULE)
        cls.drive("regression", REGRESSION)
        cls.drive("gate", GATE)
        cls.drive("entry", MODULE, "--entry", SPARE)
        cls.drive("scoped", GATE, "--suites", SPARE, "--cycle", str(cls.cycle_id))
        flip_last_byte(Path(cls.project.path(SPARE_DOCUMENT)))
        cls.drive("stale", GATE)

    def stored_counts(self, name):
        """`(tier, framework, counts)` of every run `name`'s agent filed,
        sorted."""
        return sorted((e.get("tier"), e.get("framework"), tuple(counts(e).items()))
                      for e in self.stored(name))

    def documents(self, name):
        """The `--document` of each ingest `name` spawned, sorted."""
        calls = self.drives[name].ingest_calls()
        return sorted(c["argv"][c["argv"].index("--document") + 1] for c in calls)

    def test_module_opens_one_run_per_board_each_ingesting_its_own_document(self):
        drive = self.drives["module"]
        self.assertEqual([(s.get("tier"), s.get("stack"), s.get("framework"))
                          for s in drive.starts()],
                         [(MODULE, "eda", PERFBOARD_FRAMEWORK)] * 2,
                         f"two runs open under module, one per board; {drive.diag()}")
        self.assertEqual(self.documents("module"),
                         sorted([self.project.path(DOCUMENT), self.project.path(SPARE_DOCUMENT)]),
                         f"each board's ingest names its own document; {drive.calls!r}")
        axi = self.the_envelope("module")
        self.assertEqual(sorted((e.get("key"), e.get("verdict")) for e in axi.get("entries") or []),
                         [(LAYOUT, "pass"), (SPARE, "pass")],
                         f"one entry per board, keyed module/layout/<stem>; {drive.diag()}")
        self.assertEqual(self.stored_counts("module"),
                         [(MODULE, PERFBOARD_FRAMEWORK, tuple(LAYOUT_PASSES.items()))] * 2,
                         f"each board's run is stored with its seven checks; {drive.diag()}")

    def test_regression_files_one_run_per_board_and_lists_each_by_its_key(self):
        drive = self.drives["regression"]
        axi = self.the_envelope("regression")
        self.assertEqual([(s.get("tier"), s.get("framework")) for s in drive.starts()],
                         [(REGRESSION, PERFBOARD_FRAMEWORK)] * 2,
                         f"one run per board under regression, no pytest run; {drive.diag()}")
        self.assertEqual(self.stored_counts("regression"),
                         [(REGRESSION, PERFBOARD_FRAMEWORK, tuple(LAYOUT_PASSES.items()))] * 2,
                         drive.diag())
        entries = sorted(axi.get("entries") or [], key=lambda e: str(e.get("key")))
        self.assertEqual([(e.get("key"), e.get("verdict"), e.get("passed")) for e in entries],
                         [(LAYOUT, "pass", 7), (SPARE, "pass", 7)],
                         f"one entry per board, keyed by its entry; {drive.diag()}")
        self.assertEqual(sorted(str(e.get("event")) for e in entries),
                         sorted(str(e.get("id")) for e in self.stored("regression")),
                         f"each entry names its own stored run; {drive.diag()}")
        self.assertEqual(counts(axi.get("run")),
                         {"total": 14, "passed": 14, "failed": 0, "pending": 0},
                         f"the run block sums the two boards; {drive.diag()}")
        self.assertEqual((axi.get("verdict"), drive.returncode), ("pass", 0), drive.diag())

    def test_the_gate_has_one_row_per_board_each_the_eda_clients_own(self):
        drive = self.drives["gate"]
        rows = rows_by_suite(self.the_envelope("gate"))
        self.assertEqual(sorted(rows), [LAYOUT, SPARE], f"one row per board; {drive.diag()}")
        for suite in (LAYOUT, SPARE):
            with self.subTest(suite=suite):
                row = rows.get(suite) or {}
                self.assertEqual((row.get("client"), row.get("stack"), row.get("gated")),
                                 ("eda-crucible.py", "eda", True), f"row={row!r}")
                self.assertEqual((row_figures(row), row.get("outcome")),
                                 ({"passed": 7, "failed": 0, "pending": 0}, "pass"),
                                 f"row={row!r}")
        self.assertEqual(self.stored_counts("gate"),
                         [(MODULE, PERFBOARD_FRAMEWORK, tuple(LAYOUT_PASSES.items()))] * 2,
                         f"each row is a run of its own, under module; {drive.diag()}")
        self.assertEqual(drive.pytest_probes(), [], f"pytest is never probed; {drive.calls!r}")

    def test_module_entry_selects_one_board_by_its_key(self):
        drive = self.drives["entry"]
        axi = self.the_envelope("entry")
        self.assertEqual([(s.get("tier"), s.get("framework")) for s in drive.starts()],
                         [(MODULE, PERFBOARD_FRAMEWORK)],
                         f"one run opens, the named board's; {drive.diag()}")
        self.assertEqual(self.documents("entry"), [self.project.path(SPARE_DOCUMENT)],
                         f"only the spare board's document is ingested; {drive.calls!r}")
        self.assertEqual([(e.get("key"), e.get("verdict")) for e in axi.get("entries") or []],
                         [(SPARE, "pass")], f"one entry, the named board's; {drive.diag()}")
        self.assertEqual(drive.returncode, 0, drive.diag())

    def test_a_gate_scoped_to_one_board_runs_only_that_suite(self):
        drive = self.drives["scoped"]
        rows = rows_by_suite(self.the_envelope("scoped"))
        self.assertEqual(sorted(rows), [SPARE], f"only the named board's row; {drive.diag()}")
        self.assertEqual((row_figures(rows[SPARE]), rows[SPARE].get("outcome")),
                         ({"passed": 7, "failed": 0, "pending": 0}, "pass"), drive.diag())
        self.assertEqual(self.documents("scoped"), [self.project.path(SPARE_DOCUMENT)],
                         f"only the named board is ingested; {drive.calls!r}")

    def test_a_stale_result_fails_only_its_own_boards_row(self):
        drive = self.drives["stale"]
        self.assertNotEqual(sha256(self.project.path(SPARE_DOCUMENT)), sha256(FIXTURE_PERF),
                            "the spare document was changed after its capture")
        rows = rows_by_suite(self.the_envelope("stale"))
        self.assertEqual(sorted(rows), [LAYOUT, SPARE], f"one row per board; {drive.diag()}")
        self.assertEqual((row_figures(rows[LAYOUT]), rows[LAYOUT].get("outcome")),
                         ({"passed": 7, "failed": 0, "pending": 0}, "pass"),
                         f"the untouched board's row passes; row={rows[LAYOUT]!r}")
        self.assertEqual((row_figures(rows[SPARE]), rows[SPARE].get("outcome")),
                         ({"passed": 0, "failed": 7, "pending": 0}, "fail"),
                         f"every check of the stale board fails; row={rows[SPARE]!r}")
        self.assertEqual(self.stored_counts("stale"),
                         sorted([(MODULE, PERFBOARD_FRAMEWORK, tuple(LAYOUT_PASSES.items())),
                                 (MODULE, PERFBOARD_FRAMEWORK, tuple(LAYOUT_STALE.items()))]),
                         f"each board's own stored run; {drive.diag()}")
        failed = [e for e in self.stored("stale") if counts(e)["failed"]]
        self.assertEqual(len(failed), 1, f"exactly one stored run fails; {drive.diag()}")
        event = self.board.event(failed[0]["id"])
        found = {name: (status, message or "") for name, status, message, _s
                 in leaves(event.get("tree"))}
        self.assertEqual(sorted(found), sorted(CHECKS), f"the seven checks; {found!r}")
        for name, (status, message) in found.items():
            with self.subTest(check=name):
                self.assertEqual(status, "fail", f"{name}; {found!r}")
                self.assertIn("stale", message, f"{name} fails as stale; {message!r}")
        self.assertNotEqual(drive.returncode, 0, f"a failing row fails the gate; {drive.diag()}")


# The shared base drives nothing of its own: out of the module's namespace, so
# unittest's loader collects only the concrete classes above.
del _PerfboardEntriesOnARealBoard

if __name__ == "__main__":
    unittest.main()
