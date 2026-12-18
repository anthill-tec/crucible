"""An ngspice deck's run is stored on a real board without its passing values.

A project maps `sim = "ngspice"` and declares two decks, each its own
`integration/sim/<stem>` entry: `sim/rc.cir`, bounding `vmax` within
`[4.9, 5.0]` (C1: it passes), and `sim/failed-meas.cir`, bounding `tcross`
and `vmax` (C3: `tcross` failed!, `vmax` passes). One `integration --agent`
drive files one run per deck, and the board stores, for each:

- framework `eda-ngspice`, tier `integration`;
- a `run-start` total of 1 + its declared measurements, streamed to the run;
- every case under one suite, the declared `deck` path;
- `raw` = ngspice's stderr: empty for the clean deck, the `failed!` stderr
  for C3. No passing measured value (`4.96629`) is in any field of either
  stored run, nor in anything the client posted.

Each stored run is read back through `GET /api/v2/events/<id>`. The client is
the REAL `clients/eda-crucible.py`, spawned as an OS subprocess on a scratch
copy of `tests/fixtures/eda-project` declaring an `[eda] python` (a recording
interpreter in the copy), against a REAL throwaway board
(`tests/client/real_board.py`) behind a recording proxy. ngspice is the STUB of
`tests/client/ngspice_stub.py`, first on the client's `PATH`, replaying the
committed ngspice-47 captures.

Invocation:
    .venv/bin/python clients/python-crucible.py test \\
        --tests tests.client.eda.integration.test_an_eda_ngspice_deck_run_is_stored_on_a_real_board
"""

import json
import os
import re
import shutil
import unittest

from tests.client.eda_project_harness import (
    EdaProject,
    RecordingInterpreter,
    diagnostics,
    scratch,
)
from tests.client.ngspice_stub import (
    FAILED_MEAS,
    RC,
    NgspiceStub,
    Replay,
    deck_text,
    recorded,
)
from tests.client.real_board import RealBoard

_MODULE = {}

VERB = "integration"
AGENT = "eda-ngspice-real-board-agent"
FRAMEWORK = "eda-ngspice"
TIER = "integration"
STREAM_ROUTE = re.compile(r"^/api/v2/runs/(?P<run>[^/]+)/stream$")
RUN_START = "/api/v2/runs/start"
PYTHON = "tools/eda-python"
CLEAN_DECK = "sim/rc.cir"
FAILED_DECK = "sim/failed-meas.cir"
#: The value C1 and C3 measure for `vmax`, within its bounds in both decks.
PASSING_VALUE = "4.96629"


def setUpModule():
    bun = shutil.which("bun")
    if bun is None:
        _MODULE["gap"] = "bun is not on PATH: the runs are stored on a real board"
        return
    _MODULE["board"] = RealBoard(bun, "eda-ngspice-real-board", proxy=True)


def tearDownModule():
    board = _MODULE.pop("board", None)
    if board is not None:
        board.close()


def leaves(tree):
    """Every leaf of a stored tree, as `(name, status, failure message)`."""
    found = []
    for node in tree or []:
        children = node.get("children")
        if children:
            found += leaves(children)
        else:
            found.append((node.get("name"), node.get("status"),
                          (node.get("failure") or {}).get("message")))
    return found


class ADeckRunIsStoredWithoutItsPassingValuesTest(unittest.TestCase):
    """One drive of `integration --agent` over the clean deck and C3."""

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        cls.gap = _MODULE.get("gap")
        if cls.gap:
            return
        cls.board = _MODULE["board"]
        cls.project = EdaProject(cls, board=cls.board, project_key=cls.board.key)
        cls.project.declare_only_the_board()
        RecordingInterpreter(cls.project.path(PYTHON))
        cls.project.write(CLEAN_DECK, deck_text(RC))
        cls.project.write(FAILED_DECK, deck_text(FAILED_MEAS))
        cls.project.declare(
            f'[eda]\npython = "{PYTHON}"\n\n[eda.traits]\nsim = "ngspice"\n\n'
            f'[[eda.ngspice.decks]]\ndeck = "{CLEAN_DECK}"\n'
            "meas = { vmax = { min = 4.9, max = 5.0 } }\n\n"
            f'[[eda.ngspice.decks]]\ndeck = "{FAILED_DECK}"\n'
            "meas = { tcross = { max = 1 }, vmax = { min = 4.9, max = 5.0 } }\n")
        cls.ngspice = NgspiceStub(os.path.join(scratch(cls, "eda-ngspice-real-board-"), "bin"),
                                  {"rc.cir": Replay(RC), "failed-meas.cir": Replay(FAILED_MEAS)})
        env = cls.project.env()
        env["PATH"] = os.pathsep.join([cls.ngspice.dir, env.get("PATH", "")])
        registered = cls.project.drive("register", "--role", "report", agent=AGENT, env=env)
        if registered.returncode != 0:
            raise RuntimeError(f"register {AGENT}: {diagnostics(registered)}")
        mark = cls.board.proxy.count()
        cls.result = cls.project.drive(VERB, agent=AGENT, env=env)
        cls.records = cls.board.proxy.since(mark)

    def setUp(self):
        if self.gap:
            self.fail(f"missing toolchain: {self.gap}")

    # ── readers ────────────────────────────────────────────────────────────
    def where(self):
        return f"ngspice={self.ngspice.calls()!r}; {diagnostics(self.result)}"

    def stored_runs(self):
        """`{suite names of its tree: (listed event, full event)}` for every
        run the agent filed."""
        found = {}
        for listed in self.board.test_events(AGENT):
            event = self.board.event(listed["id"])
            suites = tuple(sorted(str(node.get("name")) for node in event.get("tree") or []))
            found[suites] = (listed, event)
        return found

    def the_stored_run(self, deck):
        runs = self.stored_runs()
        self.assertIn((deck,), runs,
                      f"one stored run whose only suite is {deck!r}; "
                      f"stored={sorted(runs)!r}; {self.where()}")
        self.assertEqual(len(runs), 2, f"one stored run per deck; {sorted(runs)!r}")
        return runs[(deck,)]

    def streamed(self, run_id):
        """The stream the client sent run `run_id`, reassembled at each
        batch's offset."""
        held = bytearray()
        for record in self.records:
            match = STREAM_ROUTE.match(str(record.get("path")))
            if record.get("method") != "POST" or match is None or match.group("run") != run_id:
                continue
            body = record.get("body") or {}
            start = int(body.get("from") or 0)
            data = str(body.get("data") or "").encode("utf-8")
            if start <= len(held):
                held[start:start + len(data)] = data
        return [json.loads(line) for line in held.decode("utf-8").splitlines() if line.strip()]

    def opened_runs(self):
        """`[(start body, runId)]` for every run the drive opened."""
        return [(r.get("body") or {}, (r.get("answer") or {}).get("runId"))
                for r in self.records
                if r.get("method") == "POST" and r.get("path") == RUN_START]

    # ── the tests ──────────────────────────────────────────────────────────
    def test_each_deck_is_stored_as_an_eda_ngspice_run_under_integration(self):
        for deck in (CLEAN_DECK, FAILED_DECK):
            with self.subTest(deck=deck):
                listed, _event = self.the_stored_run(deck)
                self.assertEqual({k: listed.get(k) for k in ("framework", "tier", "stack")},
                                 {"framework": FRAMEWORK, "tier": TIER, "stack": "eda"},
                                 f"the stored run; {listed!r}")

    def test_every_case_is_stored_under_the_declared_deck_path(self):
        for deck, cases in ((CLEAN_DECK, {"runs", "vmax"}),
                            (FAILED_DECK, {"runs", "tcross", "vmax"})):
            with self.subTest(deck=deck):
                _listed, event = self.the_stored_run(deck)
                tree = event.get("tree") or []
                self.assertEqual([node.get("name") for node in tree], [deck], repr(tree))
                self.assertEqual({name for name, _s, _m in leaves(tree)}, cases, repr(tree))

    def test_the_stored_counts_are_the_decks_cases(self):
        for deck, counts in ((CLEAN_DECK, (2, 2, 0)), (FAILED_DECK, (3, 2, 1))):
            with self.subTest(deck=deck):
                listed, _event = self.the_stored_run(deck)
                self.assertEqual(tuple(listed.get(k) for k in ("total", "passed", "failed")),
                                 counts, repr(listed))

    def test_the_clean_decks_stored_raw_is_empty(self):
        _listed, event = self.the_stored_run(CLEAN_DECK)
        self.assertIn(event.get("raw"), ("", None),
                      f"the clean deck's ngspice stderr is empty; {event!r}")

    def test_the_failed_measurements_stored_raw_is_ngspices_failed_stderr(self):
        _listed, event = self.the_stored_run(FAILED_DECK)
        self.assertEqual((event.get("raw") or "").strip(), recorded(FAILED_MEAS, "stderr").strip(),
                         f"raw is C3's stderr; {event!r}")

    def test_no_field_of_either_stored_run_carries_the_passing_value(self):
        for deck in (CLEAN_DECK, FAILED_DECK):
            with self.subTest(deck=deck):
                listed, event = self.the_stored_run(deck)
                self.assertNotIn(PASSING_VALUE, json.dumps(listed), repr(listed))
                self.assertNotIn(PASSING_VALUE, json.dumps(event), repr(event))

    def test_nothing_the_client_posted_carries_the_passing_value(self):
        self.assertEqual([start.get("framework") for start, _run in self.opened_runs()],
                         [FRAMEWORK, FRAMEWORK],
                         f"the drive opened one eda-ngspice run per deck; {self.where()}")
        self.assertEqual(len(self.ngspice.calls()), 2, f"ngspice ran each deck; {self.where()}")
        for record in self.records:
            if record.get("method") != "POST":
                continue
            with self.subTest(path=record.get("path")):
                self.assertNotIn(PASSING_VALUE, json.dumps(record.get("body")), repr(record))

    def test_each_runs_stream_starts_with_one_plus_its_declared_measurements(self):
        totals = {}
        for start, run_id in self.opened_runs():
            self.assertEqual(start.get("framework"), FRAMEWORK, f"{start!r}; {self.where()}")
            events = self.streamed(run_id)
            suites = {e.get("suite") for e in events if e.get("event") == "test-end"}
            totals[tuple(sorted(str(s) for s in suites))] = [
                e.get("total") for e in events if e.get("event") == "run-start"]
        self.assertEqual(totals, {(CLEAN_DECK,): [2], (FAILED_DECK,): [3]}, self.where())


if __name__ == "__main__":
    unittest.main()
