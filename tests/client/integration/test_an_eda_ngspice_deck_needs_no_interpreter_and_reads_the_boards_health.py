"""An eda project whose only entries are ngspice decks needs no interpreter,
and a deck run still reads the board's health.

The tier verbs, `regression` and the gate require a declared `[eda] python`
only when an entry they run spawns one. A deck spawns ngspice, never the
project's interpreter, so:

- a project whose only entry is the deck `sim/rc.cir` (C1, `vmax` bounded
  within `[4.9, 5.0]`), with NO `[eda] python` (and no `--python`, no
  `EDA_CRUCIBLE_PYTHON`), runs `integration`, `regression` and the pre-merge
  gate: each opens the deck's run (framework `eda-ngspice`) and files its
  two passing cases, `runs` and `vmax`, and exits 0; no envelope carries a
  `gateHelper` (no `crucible_gate` is probed);
- a tier that mixes a pytest entry and a deck with no interpreter is refused
  as today, naming the missing interpreter, before anything is posted or run.

A deck run checks the board's health and reads its body limit, without the
gate helper:

- on a board whose health lists no `crucible-events` under `codecs.stream`
  the deck's run is refused, naming that codec, before any run opens and
  before ngspice runs -- with an interpreter declared or without one;
- on a board whose `limits.ingest_body_bytes` is small, every batch of the
  deck's stream is sent within it, and the whole stream still reaches the
  board.

Every drive spawns the REAL `clients/eda-crucible.py` as an OS subprocess on a
scratch copy of `tests/fixtures/eda-project` against a `RecordingBoard`.
ngspice is the STUB of `tests/client/ngspice_stub.py`, first on the client's
`PATH`, replaying the committed ngspice-47 captures.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \\
        tests.client.integration.test_an_eda_ngspice_deck_needs_no_interpreter_and_reads_the_boards_health
"""

import json
import os
import re
import unittest
from pathlib import Path

from tests.client.eda_project_harness import (
    EdaProject,
    RecordingInterpreter,
    diagnostics,
    envelope,
    said,
    scratch,
)
from tests.client.live_run_harness import RecordingBoard
from tests.client.ngspice_stub import RC, NgspiceStub, Replay, deck_text

GATE = "pre-merge-gate"
REGRESSION = "regression"
INTEGRATION = "integration"
RUN_START = "/api/v2/runs/start"
RUN_ROUTES = "/api/v2/runs"
STREAM_ROUTE = re.compile(r"^/api/v2/runs/(?P<run>[^/]+)/stream$")
DECK_FRAMEWORK = "eda-ngspice"
STREAM_CODEC = "crucible-events"
PYTHON = "tools/eda-python"
DECK = "sim/rc.cir"
DECK_FILE = "rc.cir"
DECK_KEY = "integration/sim/rc"
PYTEST_KEY = "integration/net"
PYTEST_NODE = "tests/integ/check_net.py::test_the_ground_net_joins_every_ground_pin"
#: The words of the refusal of a project that names no interpreter.
NO_INTERPRETER = "no interpreter resolves for this project"
#: The deck's two passing cases.
DECK_CASES = {"runs": ("pass", None), "vmax": ("pass", None)}
#: The tier each verb files the deck's run under.
TIERS = {INTEGRATION: INTEGRATION, REGRESSION: REGRESSION, GATE: INTEGRATION}
#: A body limit small enough that the deck's stream needs several batches.
BODY_LIMIT = 512
#: The measurements the body-limit deck declares beside `vmax`; C1 measures
#: none of them, so each is a case `<name> was not measured`.
UNMEASURED = tuple(f"m{index:02d}" for index in range(1, 13))


def deck_table(meas="{ vmax = { min = 4.9, max = 5.0 } }"):
    return f'[[eda.ngspice.decks]]\ndeck = "{DECK}"\nmeas = {meas}\n'


def sim_trait():
    return '[eda.traits]\nsim = "ngspice"\n'


def python_table():
    return f'[eda]\npython = "{PYTHON}"\n'


def pytest_entry():
    return (f'[targets."{PYTEST_KEY}"]\nframework = "eda-pytest"\n'
            f'paths = ["{PYTEST_NODE}"]\n')


class Drive:
    """One client drive: its result and envelope, the board writes it made,
    the runs it opened (`{run id: start body}`) and the ngspice calls it
    caused."""

    def __init__(self, result, posts, opened, calls):
        self.result = result
        self.axi = envelope(result.stdout)
        self.posts = posts
        self.opened = opened
        self.calls = calls

    def run_route_posts(self):
        return [p for p, _b in self.posts if p.startswith(RUN_ROUTES)]

    def diag(self):
        return (f"posts={[p for p, _b in self.posts]!r}; ngspice={self.calls!r}; "
                f"{diagnostics(self.result)}")


def cases_of(stream):
    """`{name: (status, failure message or None)}` over a stream's `test-end`s."""
    events = [json.loads(line) for line in stream.splitlines() if line.strip()]
    return {e.get("name"): (e.get("status"), (e.get("failure") or {}).get("message"))
            for e in events if e.get("event") == "test-end"}


class _DeckProject:
    """One scratch copy on its own `RecordingBoard` (`board`), the deck
    written and a stub ngspice first on the client's `PATH`; `declare` adds
    the copy's tables."""

    def __init__(self, case, declaration, board=None):
        self.board = board or RecordingBoard()
        cleanup = case.addClassCleanup if isinstance(case, type) else case.addCleanup
        cleanup(self.board.close)
        self.project = EdaProject(case, board=self.board)
        self.project.declare_only_the_board()
        self.project.write(DECK, deck_text(RC))
        self.project.declare(declaration)
        self.ngspice = NgspiceStub(os.path.join(scratch(case, "eda-ngspice-no-python-"), "bin"),
                                   {DECK_FILE: Replay(RC)})
        self.env = self.project.env()
        self.env["PATH"] = os.pathsep.join([self.ngspice.dir, self.env.get("PATH", "")])

    def drive(self, verb, *argv):
        posts_before = len(self.board.posts())
        runs_before = len(self.board.run_ids_opened())
        calls_before = len(self.ngspice.calls())
        result = self.project.drive(verb, *argv, env=self.env)
        posts = self.board.posts()[posts_before:]
        starts = [body for path, body in posts if path == RUN_START]
        run_ids = self.board.run_ids_opened()[runs_before:]
        opened = {run_id: (starts[index] if index < len(starts) else None)
                  for index, run_id in enumerate(run_ids)}
        return Drive(result, posts, opened, self.ngspice.calls()[calls_before:])


class ADeckOnlyProjectRunsWithNoInterpreterTest(unittest.TestCase):
    """Only the deck, and no `[eda] python`: `integration`, `regression` and
    the full gate, each driven once."""

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        cls.deck = _DeckProject(cls, f"{sim_trait()}\n{deck_table()}")
        cls.drives = {verb: cls.deck.drive(verb) for verb in (INTEGRATION, REGRESSION, GATE)}

    def test_the_copy_declares_no_interpreter(self):
        self.assertNotIn("python =", Path(self.deck.project.toml).read_text(encoding="utf-8"),
                         "fixture broken: the copy declares an interpreter")

    def test_each_verb_runs_the_deck_and_passes(self):
        for verb, drive in self.drives.items():
            with self.subTest(verb=verb):
                self.assertIsNotNone(drive.axi, f"one envelope; {drive.diag()}")
                self.assertIs((drive.axi or {}).get("ok"), True,
                              f"{verb} runs a deck-only project with no interpreter; "
                              f"{drive.diag()}")
                self.assertEqual(drive.result.returncode, 0, drive.diag())
                self.assertEqual(len([c for c in drive.calls
                                      if os.path.basename(c["argv"][-1]) == DECK_FILE]), 1,
                                 f"ngspice ran the deck once; {drive.diag()}")

    def test_each_verb_files_the_decks_run_with_its_two_passing_cases(self):
        for verb, drive in self.drives.items():
            with self.subTest(verb=verb):
                self.assertEqual(
                    [((start or {}).get("tier"), (start or {}).get("framework"))
                     for start in drive.opened.values()],
                    [(TIERS[verb], DECK_FRAMEWORK)],
                    f"one run opens, the deck's, under {TIERS[verb]}; {drive.diag()}")
                streams = [self.deck.board.held_stream(run_id) for run_id in drive.opened]
                self.assertEqual([cases_of(stream) for stream in streams], [DECK_CASES],
                                 f"the deck's cases reach the board; streams={streams!r}; "
                                 f"{drive.diag()}")

    def test_no_envelope_carries_a_gate_helper(self):
        for verb, drive in self.drives.items():
            with self.subTest(verb=verb):
                self.assertIsNotNone(drive.axi, f"one envelope; {drive.diag()}")
                self.assertNotIn("gateHelper", drive.result.stdout,
                                 f"a run with only decks names no gate helper; {drive.diag()}")

    def test_the_gate_shows_the_decks_passing_row(self):
        drive = self.drives[GATE]
        rows = {str(row.get("suite")): row for row in (drive.axi or {}).get("suites") or []
                if isinstance(row, dict)}
        row = rows.get(DECK_KEY) or {}
        # The row's counts are the board's answer to the close, which a
        # `RecordingBoard` does not decode: the cases are read off the stream.
        self.assertEqual((row.get("gated"), row.get("outcome")), (True, "pass"),
                         f"the deck is a gated suite of its own that passes; rows={rows!r}; "
                         f"{drive.diag()}")


class AMixedTierWithNoInterpreterIsRefusedTest(unittest.TestCase):
    """A pytest entry and the deck under `integration`, and no `[eda]
    python`: `integration` and `regression`, each driven once."""

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        cls.deck = _DeckProject(cls, f"{sim_trait()}\n{deck_table()}\n{pytest_entry()}")
        cls.drives = {verb: cls.deck.drive(verb) for verb in (INTEGRATION, REGRESSION)}

    def test_each_verb_is_refused_naming_the_missing_interpreter_and_runs_nothing(self):
        for verb, drive in self.drives.items():
            with self.subTest(verb=verb):
                axi = drive.axi or {}
                self.assertIs(axi.get("ok"), False, f"{verb} is refused; {drive.diag()}")
                self.assertNotEqual(drive.result.returncode, 0, drive.diag())
                self.assertIn(NO_INTERPRETER, said(axi),
                              f"the refusal names the missing interpreter; {drive.diag()}")
                self.assertEqual(drive.posts, [], f"refused before any POST; {drive.diag()}")
                self.assertEqual(drive.calls, [], f"ngspice never runs; {drive.diag()}")


class ADeckRunReadsTheBoardsHealthTest(unittest.TestCase):
    """The deck alone, on boards whose health a test states, each driven by
    `integration` once."""

    maxDiff = 8000

    def assert_refused_naming_the_stream_codec(self, declaration):
        deck = _DeckProject(self, declaration, board=RecordingBoard(stream_codec=False))
        drive = deck.drive(INTEGRATION)
        axi = drive.axi or {}
        self.assertIs(axi.get("ok"), False,
                      f"a board that takes no {STREAM_CODEC} stream refuses the deck run; "
                      f"{drive.diag()}")
        self.assertNotEqual(drive.result.returncode, 0, drive.diag())
        self.assertIn(STREAM_CODEC, said(axi),
                      f"the refusal names the stream codec the board lacks; {drive.diag()}")
        self.assertEqual(drive.run_route_posts(), [],
                         f"no run is opened or filed; {drive.diag()}")
        self.assertEqual(drive.calls, [], f"ngspice never runs; {drive.diag()}")

    def test_a_board_that_takes_no_event_stream_refuses_a_deck_only_run_with_no_interpreter(self):
        self.assert_refused_naming_the_stream_codec(f"{sim_trait()}\n{deck_table()}")

    def test_a_board_that_takes_no_event_stream_refuses_a_deck_run_with_an_interpreter(self):
        deck_dir = scratch(self, "eda-ngspice-health-python-")
        python = RecordingInterpreter(os.path.join(deck_dir, "bin", "python"))
        self.assert_refused_naming_the_stream_codec(
            f'[eda]\npython = "{python.path}"\n\n{sim_trait()}\n{deck_table()}')

    def test_every_batch_of_the_decks_stream_stays_within_the_boards_body_limit(self):
        meas = ", ".join(["vmax = { min = 4.9, max = 5.0 }",
                          *(f"{name} = {{ max = 1 }}" for name in UNMEASURED)])
        board = RecordingBoard(ingest_body_bytes=BODY_LIMIT, stream_limit=1 << 20)
        deck = _DeckProject(self, f"{python_table()}\n{sim_trait()}\n{deck_table('{ ' + meas + ' }')}",
                            board=board)
        RecordingInterpreter(deck.project.path(PYTHON))
        drive = deck.drive(INTEGRATION)
        self.assertEqual(len(drive.opened), 1, f"the deck's run opens; {drive.diag()}")
        run_id = next(iter(drive.opened))
        batches = [body for path, body in drive.posts
                   if (match := STREAM_ROUTE.match(path)) and match.group("run") == run_id]
        sizes = [len(json.dumps(body).encode("utf-8")) for body in batches]
        self.assertTrue(sizes, f"the stream is sent; {drive.diag()}")
        self.assertLessEqual(max(sizes), BODY_LIMIT,
                             f"every stream batch's body fits the board's "
                             f"ingest_body_bytes of {BODY_LIMIT}; sizes={sizes!r}")
        expected = {"runs": ("pass", None), "vmax": ("pass", None),
                    **{name: ("fail", f"{name} was not measured") for name in UNMEASURED}}
        self.assertEqual(cases_of(board.held_stream(run_id)), expected,
                         f"the whole stream reaches the board; sizes={sizes!r}; {drive.diag()}")


if __name__ == "__main__":
    unittest.main()
