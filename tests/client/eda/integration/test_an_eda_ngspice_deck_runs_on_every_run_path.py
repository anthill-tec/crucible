"""An eda project's ngspice deck runs on every run path, beside a pytest entry.

A deck declared under `sim = "ngspice"` is the `integration` entry
`integration/sim/<stem>`, framework `eda-ngspice`, its own dispatch class: it
is neither a pytest entry nor a gate script. With `integration/net` (an
`eda-pytest` entry over one passing test of the fixture's `tests/integ`) and
`integration/sim/rc` (the deck `sim/rc.cir`, C1, bounding `vmax` within
`[4.9, 5.0]`: `runs` and `vmax` pass) declared:

- `integration` runs both, each filing its own run under `integration`;
- `integration --entry integration/sim/rc` runs only the deck;
- `regression` files the deck's own run under `regression` beside the one
  pytest run over the pytest paths (keyed `regression`), its envelope keying
  the deck's run by its entry -- the deck is never dropped silently;
- the pre-merge gate shows the deck as a suite of its own, `integration/sim/rc`,
  its row the eda client's with its own counts and outcome, its run filed
  under `integration`; a gate scoped with `--suites integration/sim/rc` runs
  only the deck.

Every drive spawns the REAL `clients/eda-crucible.py` as an OS subprocess on a
scratch copy of `tests/fixtures/eda-project` declaring an `[eda] python` (a
recording interpreter in the copy), each verb under an agent of its own,
filing to a REAL throwaway board behind a recording proxy
(`tests/client/real_board.py`). ngspice is the STUB of
`tests/client/ngspice_stub.py`, first on the client's `PATH`, replaying the
committed ngspice-47 captures.

A missing `bun` FAILS every test here, naming it.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \\
        tests.client.eda.integration.test_an_eda_ngspice_deck_runs_on_every_run_path
"""

import os
import shutil
import unittest

from tests.client.eda_project_harness import (
    EdaProject,
    RecordingInterpreter,
    diagnostics,
    envelope,
    is_pytest_argv,
    scratch,
)
from tests.client.eda.integration.test_an_eda_gate_runs_each_entry_as_its_own_suite import (
    finished_cycle,
)
from tests.client.ngspice_stub import RC, NgspiceStub, Replay, deck_text
from tests.client.real_board import RealBoard

_MODULE = {}

GATE = "pre-merge-gate"
REGRESSION = "regression"
INTEGRATION = "integration"
RUN_START = "/api/v2/runs/start"
DECK_FRAMEWORK = "eda-ngspice"
PYTEST_FRAMEWORK = "eda-pytest"
PYTHON = "tools/eda-python"
DECK = "sim/rc.cir"
DECK_FILE = "rc.cir"
DECK_KEY = "integration/sim/rc"
PYTEST_KEY = "integration/net"
#: The one passing test of the fixture's `tests/integ`.
PYTEST_NODE = "tests/integ/check_net.py::test_the_ground_net_joins_every_ground_pin"
FIGURES = ("total", "passed", "failed", "pending")
#: The deck's run: `runs` and `vmax`, both passing.
DECK_PASSES = {"total": 2, "passed": 2, "failed": 0, "pending": 0}
#: The pytest entry's run: its one passing test.
PYTEST_PASSES = {"total": 1, "passed": 1, "failed": 0, "pending": 0}

DECLARATION = (
    f'[eda]\npython = "{PYTHON}"\n\n'
    '[eda.traits]\nsim = "ngspice"\n\n'
    f'[[eda.ngspice.decks]]\ndeck = "{DECK}"\n'
    "meas = { vmax = { min = 4.9, max = 5.0 } }\n\n"
    f'[targets."{PYTEST_KEY}"]\nframework = "{PYTEST_FRAMEWORK}"\n'
    f'paths = ["{PYTEST_NODE}"]\n')


def setUpModule():
    bun = shutil.which("bun")
    if bun is None:
        _MODULE["gap"] = "bun is not on PATH: these runs file to a real board"
        return
    _MODULE["board"] = RealBoard(bun, "eda-ngspice-every-path", proxy=True)


def tearDownModule():
    board = _MODULE.pop("board", None)
    if board is not None:
        board.close()


def counts(record):
    return {key: (record or {}).get(key) for key in FIGURES}


def rows_by_suite(axi):
    """The gate envelope's `suites[]` rows, keyed by `suite`."""
    return {str(row.get("suite")): row
            for row in (axi or {}).get("suites") or [] if isinstance(row, dict)}


class Drive:
    """One client drive: its exit, its envelope, what it sent the board, and
    the interpreter and ngspice calls made while it ran."""

    def __init__(self, result, records, calls, ngspice):
        self.returncode = result.returncode
        self.stdout = result.stdout or ""
        self.stderr = result.stderr or ""
        self.axi = envelope(self.stdout)
        self.records = records
        self.calls = calls
        self.ngspice = ngspice

    def starts(self):
        """`(tier, framework)` of every run start, in wire order."""
        return [((r.get("body") or {}).get("tier"), (r.get("body") or {}).get("framework"))
                for r in self.records
                if r.get("method") == "POST" and r.get("path") == RUN_START]

    def pytest_calls(self):
        return [c for c in self.calls if is_pytest_argv(c["argv"])]

    def deck_calls(self):
        return [c for c in self.ngspice
                if c["argv"] and os.path.basename(c["argv"][-1]) == DECK_FILE]

    def diag(self):
        return (f"ngspice={self.ngspice!r} exit={self.returncode} "
                f"stdout={self.stdout[-2500:]!r} stderr={self.stderr[-2500:]!r}")


class ADeckBesideAPytestEntryRunsOnEveryPathTest(unittest.TestCase):
    """`integration/net` (one passing pytest test) beside `integration/sim/rc`
    (C1 within its bounds): `integration`, `integration --entry
    integration/sim/rc`, `regression`, the full gate and the gate scoped to
    the deck, each driven once under an agent of its own."""

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        cls.gap = _MODULE.get("gap")
        if cls.gap:
            return
        cls.board = _MODULE["board"]
        cls.project = EdaProject(cls, board=cls.board, project_key=cls.board.key)
        cls.project.declare_only_the_board()
        cls.python = RecordingInterpreter(cls.project.path(PYTHON))
        cls.project.write(DECK, deck_text(RC))
        cls.project.declare(DECLARATION)
        cls.ngspice = NgspiceStub(os.path.join(scratch(cls, "eda-ngspice-every-path-"), "bin"),
                                  {DECK_FILE: Replay(RC)})
        cls.env = cls.project.env()
        cls.env["PATH"] = os.pathsep.join([cls.ngspice.dir, cls.env.get("PATH", "")])
        _plan, cls.cycle_id = finished_cycle(cls.board, "eda-ngspice-every-path-scoped",
                                             closed_after=cls)
        cls.drives = {}
        cls.drive("integration", INTEGRATION)
        cls.drive("entry", INTEGRATION, "--entry", DECK_KEY)
        cls.drive("regression", REGRESSION)
        cls.drive("gate", GATE)
        cls.drive("scoped", GATE, "--suites", DECK_KEY, "--cycle", str(cls.cycle_id))

    @classmethod
    def agent(cls, name):
        return f"eda-ngspice-every-path-{name}"

    @classmethod
    def drive(cls, name, verb, *argv):
        """Register `name`'s agent, then drive `verb` once with `argv` and keep
        it as `name`."""
        agent = cls.agent(name)
        registered = cls.project.drive("register", "--role", "report", agent=agent,
                                       env=cls.env)
        if registered.returncode != 0:
            raise RuntimeError(f"register {agent}: {diagnostics(registered)}")
        mark = cls.board.proxy.count()
        called = len(cls.python.calls())
        ran = len(cls.ngspice.calls())
        result = cls.project.drive(verb, *argv, agent=agent, env=cls.env)
        cls.drives[name] = Drive(result, cls.board.proxy.since(mark),
                                 cls.python.calls()[called:], cls.ngspice.calls()[ran:])

    def setUp(self):
        if self.gap:
            self.fail(f"missing toolchain: {self.gap}")

    # ── readers ────────────────────────────────────────────────────────────
    def the_envelope(self, name):
        drive = self.drives[name]
        if drive.axi is None:
            self.fail(f"stdout must be one AXI envelope; {drive.diag()}")
        return drive.axi

    def stored_by_framework(self, name):
        """`name`'s stored runs as `{framework: (tier, counts)}`, each
        framework filed exactly once."""
        stored = self.board.test_events(self.agent(name))
        frameworks = [e.get("framework") for e in stored]
        self.assertEqual(len(frameworks), len(set(frameworks)),
                         f"one stored run per framework; {stored!r} {self.drives[name].diag()}")
        return {e.get("framework"): (e.get("tier"), counts(e)) for e in stored}

    def assert_the_deck_ran_once(self, name):
        drive = self.drives[name]
        self.assertEqual(len(drive.deck_calls()), 1,
                         f"ngspice ran the deck once under {name}; {drive.diag()}")

    # ── integration ────────────────────────────────────────────────────────
    def test_integration_runs_the_pytest_entry_and_the_deck_each_filing_its_own_run(self):
        drive = self.drives["integration"]
        self.assertEqual(sorted(drive.starts()),
                         [(INTEGRATION, DECK_FRAMEWORK), (INTEGRATION, PYTEST_FRAMEWORK)],
                         f"two runs open under integration, one per entry; {drive.diag()}")
        self.assertEqual(self.stored_by_framework("integration"),
                         {DECK_FRAMEWORK: (INTEGRATION, DECK_PASSES),
                          PYTEST_FRAMEWORK: (INTEGRATION, PYTEST_PASSES)},
                         f"each entry's run is stored with its own counts; {drive.diag()}")
        self.assert_the_deck_ran_once("integration")
        self.assertEqual(len(drive.pytest_calls()), 1, f"pytest ran once; {drive.diag()}")

    def test_the_integration_envelope_keys_each_run_by_its_entry(self):
        drive = self.drives["integration"]
        axi = self.the_envelope("integration")
        entries = sorted(axi.get("entries") or [], key=lambda e: str(e.get("key")))
        self.assertEqual([(e.get("key"), e.get("verdict")) for e in entries],
                         [(PYTEST_KEY, "pass"), (DECK_KEY, "pass")],
                         f"one entry per run, each keyed by its entry; {drive.diag()}")
        self.assertIs(axi.get("ok"), True, drive.diag())
        self.assertEqual(drive.returncode, 0, drive.diag())

    def test_integration_entry_naming_the_deck_runs_only_the_deck(self):
        drive = self.drives["entry"]
        self.assertEqual(drive.starts(), [(INTEGRATION, DECK_FRAMEWORK)],
                         f"only the deck's run opens; {drive.diag()}")
        self.assertEqual(self.stored_by_framework("entry"),
                         {DECK_FRAMEWORK: (INTEGRATION, DECK_PASSES)},
                         f"only the deck's run is stored; {drive.diag()}")
        self.assert_the_deck_ran_once("entry")
        self.assertEqual(drive.pytest_calls(), [], f"no pytest runs; {drive.diag()}")

    # ── regression ─────────────────────────────────────────────────────────
    def test_regression_files_the_decks_run_beside_the_pytest_run(self):
        drive = self.drives["regression"]
        self.assertEqual(sorted(drive.starts()),
                         [(REGRESSION, DECK_FRAMEWORK), (REGRESSION, PYTEST_FRAMEWORK)],
                         f"the pytest run and the deck's run open, both under regression: "
                         f"the deck is never dropped; {drive.diag()}")
        self.assertEqual(self.stored_by_framework("regression"),
                         {DECK_FRAMEWORK: (REGRESSION, DECK_PASSES),
                          PYTEST_FRAMEWORK: (REGRESSION, PYTEST_PASSES)},
                         f"the deck's run is stored beside the pytest run; {drive.diag()}")
        self.assert_the_deck_ran_once("regression")
        self.assertEqual(len(drive.pytest_calls()), 1,
                         f"one pytest run over the pytest paths; {drive.diag()}")

    def test_the_regression_envelope_keys_the_deck_by_its_entry_and_sums_both_runs(self):
        drive = self.drives["regression"]
        axi = self.the_envelope("regression")
        entries = sorted(axi.get("entries") or [], key=lambda e: str(e.get("key")))
        self.assertEqual([{k: e.get(k) for k in ("key", "verdict", "passed", "failed", "pending")}
                          for e in entries],
                         [{"key": DECK_KEY, "verdict": "pass", "passed": 2, "failed": 0,
                           "pending": 0},
                          {"key": REGRESSION, "verdict": "pass", "passed": 1, "failed": 0,
                           "pending": 0}],
                         f"the deck keyed by its entry, the pytest run keyed regression; "
                         f"{drive.diag()}")
        self.assertEqual(counts(axi.get("run")),
                         {"total": 3, "passed": 3, "failed": 0, "pending": 0},
                         f"the run block sums the two runs; {drive.diag()}")
        self.assertIs(axi.get("ok"), True, drive.diag())

    # ── the gate ───────────────────────────────────────────────────────────
    def test_the_gate_shows_the_deck_as_its_own_suite_under_integration(self):
        drive = self.drives["gate"]
        axi = self.the_envelope("gate")
        rows = rows_by_suite(axi)
        self.assertEqual(sorted(rows), [PYTEST_KEY, DECK_KEY],
                         f"one row per entry, the deck's its own; {drive.diag()}")
        row = rows.get(DECK_KEY) or {}
        self.assertEqual((row.get("client"), row.get("stack"), row.get("gated")),
                         ("eda-crucible.py", "eda", True),
                         f"the deck's row is the eda client's own suite; row={row!r}")
        self.assertEqual(({k: row.get(k) for k in ("passed", "failed", "pending")},
                          row.get("outcome")),
                         ({"passed": 2, "failed": 0, "pending": 0}, "pass"),
                         f"the deck's row carries its own counts and outcome; row={row!r}")
        self.assertEqual(self.stored_by_framework("gate"),
                         {DECK_FRAMEWORK: (INTEGRATION, DECK_PASSES),
                          PYTEST_FRAMEWORK: (INTEGRATION, PYTEST_PASSES)},
                         f"each row is a run of its own, under integration; {drive.diag()}")
        self.assert_the_deck_ran_once("gate")
        self.assertIs(axi.get("ok"), True, drive.diag())
        self.assertEqual(drive.returncode, 0, drive.diag())

    def test_a_gate_scoped_to_the_deck_runs_only_the_deck(self):
        drive = self.drives["scoped"]
        axi = self.the_envelope("scoped")
        self.assertEqual(drive.starts(), [(INTEGRATION, DECK_FRAMEWORK)],
                         f"one run opens, the deck's; {drive.diag()}")
        self.assertEqual(self.stored_by_framework("scoped"),
                         {DECK_FRAMEWORK: (INTEGRATION, DECK_PASSES)},
                         f"only the named suite is stored; {drive.diag()}")
        self.assertEqual(drive.pytest_calls(), [], f"the pytest entry never runs; {drive.diag()}")
        self.assert_the_deck_ran_once("scoped")
        row = rows_by_suite(axi).get(DECK_KEY) or {}
        self.assertEqual(({k: row.get(k) for k in ("passed", "failed", "pending")},
                          row.get("outcome")),
                         ({"passed": 2, "failed": 0, "pending": 0}, "pass"),
                         f"the named suite's row; {drive.diag()}")


if __name__ == "__main__":
    unittest.main()
