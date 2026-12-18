"""An eda run opens its agent's identity before it streams, and removes only
the agent row it created.

Every eda verb that opens a run (`test`, `unit`, `module`, `integration`,
`e2e`, `regression`, `bdd` and `pre-merge-gate`) enters the shared gated-run
bracket once its refusals are behind it, as every other client's run does:

- with a `--agent` the board has never seen, the identity's heartbeat reaches
  the board before `POST /api/v2/runs/start`, so every run it opens is
  accepted and streams (no `run-lifecycle-unavailable` fallback), each ingest
  files the run that was opened, and the agent row that heartbeat created is
  removed exactly once, after the last thing the run posts -- for a gate,
  after its milestone, never between its suites. The board lists no row for
  the agent afterwards;
- with the agent registered first (`register --role report`), the run leaves
  that row where it was and posts no unregister;
- the same holds for a gate script's entry and an ngspice deck's, each run by
  its tier verb;
- a run refused before it runs posts no heartbeat, no unregister and no run,
  and leaves no row;
- a SIGTERM during a run with a fresh agent aborts the run it opened and
  removes the identity it created.

The copy every run verb is driven on is the fixture's (`unit` over
`tests/unit`, `integration/net` over `tests/integ`, `e2e` over `tests/bench`)
plus a `module` entry over `tests/unit` and a `bdd` entry over `tests/sim`,
so every verb has an entry to run and the gate runs four suites (`bdd`,
`integration/net`, `module`, `unit`; `e2e` is excluded from every gate).
The refusals are driven on the fixture's own declaration, which has no
`bdd` and no `module` entry.

Every run drives the REAL `clients/eda-crucible.py` as an OS subprocess on a
scratch copy of `tests/fixtures/eda-project`, with a recording interpreter,
filing to ONE real throwaway board behind a recording proxy; the board's
agent list is read straight from the board, never through the proxy. A
missing `bun` FAILS every test here, naming it.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.eda.integration.test_an_eda_run_removes_only_the_agent_row_it_created
"""

import os
import shutil
import signal
import subprocess
import time
import unittest
from pathlib import Path
from typing import TYPE_CHECKING

from tests.client.eda_gate_interpreter import build_gate_wheel, gate_python
from tests.client.eda_project_harness import (
    TIMEOUT,
    EdaProject,
    RecordingInterpreter,
    diagnostics,
    envelope,
    scratch,
)
from tests.client.eda.integration.test_an_eda_gate_script_runs_under_regression_and_the_gate import (
    PASSING_ROWS_GATE,
    ROWS_SCRIPT,
    gate_entry,
)
from tests.client.eda.integration.test_an_eda_ngspice_deck_runs_on_every_run_path import (
    DECK,
    DECK_FILE,
)
from tests.client.ngspice_stub import RC, NgspiceStub, Replay, deck_text
from tests.client.real_board import RealBoard

_MODULE = {}

HEARTBEAT = "/api/v2/agents/heartbeat"
UNREGISTER = "/api/v2/agents/unregister"
AGENT_ROUTES = "/api/v2/agents/"
RUN_START = "/api/v2/runs/start"
RUN_INGEST = "/api/v2/runs"
RUN_ROUTES = "/api/v2/runs"
MILESTONES = "/api/v2/milestones"
LIFECYCLE_UNAVAILABLE = "run-lifecycle-unavailable"
GATE = "pre-merge-gate"

#: The entries the run verbs' copy adds to the fixture's three, so `module`
#: and `bdd` each have one to run.
ADDED_ENTRIES = "\n".join([
    '[targets."module"]',
    'framework = "eda-pytest"',
    'paths = ["tests/unit"]',
    "",
    '[targets."bdd"]',
    'framework = "eda-pytest"',
    'paths = ["tests/sim"]',
])
#: The suites the gate runs on that copy, one run each (`e2e` is excluded).
GATE_SUITES = ("bdd", "integration/net", "module", "unit")

#: Every verb that opens a run, and the arguments it is driven with.
RUN_VERBS = {
    "test": ("--tests", "tests/unit"),
    "unit": (),
    "module": (),
    "integration": (),
    "e2e": (),
    "regression": (),
    "bdd": (),
    GATE: (),
}

#: A gate script's entry under `module`, and a deck (its `vmax` within its
#: bounds) as the `integration` entry: the copy the entry kinds other than
#: pytest are driven on, each tier verb running one entry.
GATE_SCRIPT_KEY = "module/net"
DECK_DECLARATION = (
    '[eda.traits]\nsim = "ngspice"\n\n'
    f'[[eda.ngspice.decks]]\ndeck = "{DECK}"\n'
    "meas = { vmax = { min = 4.9, max = 5.0 } }\n")
#: The tier verb that runs each of those entries.
ENTRY_KIND_VERBS = ("integration", "module")

#: Runs refused before they run, on the fixture's own declaration: a tier
#: with no entry, an `--entry` nothing declares, and a gate scoped to a
#: suite nothing declares.
REFUSALS = {
    "bdd-undeclared": ("bdd",),
    "unit-entry-undeclared": ("unit", "--entry", "nosuch"),
    "gate-suite-undeclared": (GATE, "--suites", "nosuch"),
}

# A check that says it has started (a file beside the copy's root) and then
# holds the run open until released, so a signal lands mid-run.
_HOLDING_CHECK = '''"""A check that holds the run open until released."""

import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_it_holds_the_run_open():
    (ROOT / "held-started").write_text("started")
    deadline = time.monotonic() + 60
    while not (ROOT / "held-release").exists() and time.monotonic() < deadline:
        time.sleep(0.05)
'''
HOLDING_ENTRY = '[targets."integration/hold"]\nframework = "eda-pytest"\npaths = ["tests/hold"]\n'


def setUpModule():
    bun = shutil.which("bun")
    if bun is None:
        _MODULE["gap"] = "bun is not on PATH: these runs file to a real board"
        return
    _MODULE["board"] = RealBoard(bun, "eda-run-identity", proxy=True)


def tearDownModule():
    board = _MODULE.pop("board", None)
    if board is not None:
        board.close()


def listed_agents(board):
    """The agent ids the board lists for its project, read straight from the
    board (never through the proxy, so the reading is no part of a drive)."""
    read = board.http(f"/api/v2/agents?project={board.key}")
    if not read.get("ok"):
        raise AssertionError(f"agents read failed: {read!r}")
    return [a.get("agentId") for a in read.get("agents") or [] if isinstance(a, dict)]


def accepted(record):
    status = record.get("status")
    return isinstance(status, int) and 200 <= status < 300


class Drive:
    """One eda client run: its result and envelope, every request it sent
    the board in wire order (`records`), and whether the board lists its
    agent once it has exited (`listed_after`)."""

    def __init__(self, agent, result, records, listed_after, reached=True):
        self.agent = agent
        self.returncode = result.returncode
        self.stdout = result.stdout or ""
        self.stderr = result.stderr or ""
        self.axi = envelope(self.stdout)
        self.records = records
        self.listed_after = listed_after
        self.reached = reached

    def at(self, path):
        """`(wire index, record)` of every POST to `path`, in wire order."""
        return [(i, r) for i, r in enumerate(self.records)
                if r.get("method") == "POST" and str(r.get("path")).split("?")[0] == path]

    def posts_under(self, prefix):
        return [r for r in self.records
                if r.get("method") == "POST" and str(r.get("path")).startswith(prefix)]

    def heartbeats(self):
        return [(i, r) for i, r in self.at(HEARTBEAT)
                if (r.get("body") or {}).get("agentId") == self.agent]

    def unregisters(self):
        return self.at(UNREGISTER)

    def starts(self):
        return self.at(RUN_START)

    def ingests(self):
        return self.at(RUN_INGEST)

    def opened(self):
        return [(r.get("answer") or {}).get("runId") for _i, r in self.starts()]

    def aborts(self):
        return [(i, r.get("path")) for i, r in enumerate(self.records)
                if r.get("method") == "POST" and str(r.get("path")).startswith("/api/v2/runs/")
                and str(r.get("path")).endswith("/abort")]

    def warnings_coded(self, code):
        return [w for w in (self.axi or {}).get("warnings") or []
                if isinstance(w, dict) and w.get("code") == code]

    def envelope_lines(self):
        return [line for line in self.stdout.splitlines() if line.startswith("axi:")]

    def wire(self):
        return [f"{r.get('method')} {str(r.get('path')).split('?')[0]} {r.get('status')}"
                for r in self.records]

    def diag(self):
        return (f"exit={self.returncode} wire={self.wire()!r} "
                f"stdout={self.stdout[-1500:]!r} stderr={self.stderr[-1500:]!r}")


class _OnTheModuleBoard(unittest.TestCase):
    """A scratch copy and a recording interpreter per class, on the module's
    one real board."""

    maxDiff = 8000
    #: The prefix of every agent id the class drives.
    PREFIX = "eda-identity"

    @classmethod
    def setUpClass(cls):
        cls.gap = _MODULE.get("gap")
        if cls.gap:
            return
        cls.board = _MODULE["board"]
        cls.project = EdaProject(cls, board=cls.board, project_key=cls.board.key)
        cls.python = RecordingInterpreter(
            Path(scratch(cls, f"{cls.PREFIX}-python-"), "bin", "python"))
        cls.prepare()
        cls.drives = cls.drive_all()

    @classmethod
    def prepare(cls):
        """Shape the class's copy before it is driven."""

    @classmethod
    def drive_all(cls):
        return {}

    @classmethod
    def register(cls, agent):
        registered = cls.project.drive("register", "--role", "report", agent=agent)
        if registered.returncode != 0:
            raise RuntimeError(f"register {agent}: {diagnostics(registered)}")

    @classmethod
    def drive(cls, agent, verb, *argv, python=None, env=None):
        """Drive `verb` once as `agent`, handed `python` (by default the
        class's recording interpreter) and `env` (by default the copy's),
        recording what it sent the board and whether the board lists `agent`
        afterwards."""
        proxy = cls.board.proxy
        mark = proxy.count()
        result = cls.project.drive(verb, *argv, agent=agent,
                                   python=python or cls.python.path, env=env)
        records = proxy.since(mark)
        return Drive(agent, result, records, agent in listed_agents(cls.board))

    def setUp(self):
        if self.gap:
            self.fail(f"missing toolchain: {self.gap}")

    def each(self):
        return sorted(self.drives.items())


class _EveryRunVerb(_OnTheModuleBoard):
    """The copy declaring an entry for every tier verb, each run verb driven
    once by its own agent."""

    @classmethod
    def prepare(cls):
        cls.project.declare(ADDED_ENTRIES)


# The tests below are mixed into a class on the module's board; typed as one,
# but a plain object at run time, so they are never collected on their own.
if TYPE_CHECKING:
    _FreshAgentBase = _OnTheModuleBoard
else:
    _FreshAgentBase = object


class _AFreshAgentStreamsAndLeavesNoRow(_FreshAgentBase):
    """What every drive of a class driven with a `--agent` nothing ever
    registered shows: its identity opens before its first `runs/start`, every
    run it opens streams, the row it created is removed once after its last
    post, and the board lists no row for it afterwards."""

    def test_the_identity_heartbeat_reaches_the_board_before_the_first_run_start(self):
        for verb, drive in self.each():
            with self.subTest(verb=verb):
                heartbeats, starts = drive.heartbeats(), drive.starts()
                self.assertTrue(starts, f"{verb}: the run opens a run; {drive.diag()}")
                self.assertTrue(heartbeats,
                                f"{verb}: the run opens its identity with a heartbeat "
                                f"naming its agent; {drive.diag()}")
                if not (heartbeats and starts):
                    continue
                first_beat, body = heartbeats[0]
                self.assertLess(
                    first_beat, starts[0][0],
                    f"{verb}: the identity's heartbeat precedes `runs/start` on the "
                    f"wire, so the run it opens belongs to a live agent; {drive.diag()}")
                self.assertEqual(
                    ((body.get("body") or {}).get("agentId"),
                     (body.get("body") or {}).get("projectKey")),
                    (drive.agent, self.board.key),
                    f"{verb}: the opening heartbeat names the run's agent and project")

    def test_every_run_start_is_accepted_and_the_run_streams_without_a_fallback(self):
        for verb, drive in self.each():
            with self.subTest(verb=verb):
                starts = drive.starts()
                self.assertTrue(starts, f"{verb}: the run opens a run; {drive.diag()}")
                refused = [(r.get("status"), r.get("answer")) for _i, r in starts
                           if not accepted(r)]
                self.assertEqual(
                    refused, [],
                    f"{verb}: every `runs/start` is accepted (2xx); a refused one "
                    f"costs the run its stream; {drive.diag()}")
                self.assertEqual(
                    drive.warnings_coded(LIFECYCLE_UNAVAILABLE), [],
                    f"{verb}: the run streams, so the envelope carries no "
                    f"`{LIFECYCLE_UNAVAILABLE}` warning; {drive.diag()}")

    def test_the_agent_row_the_run_created_is_removed_once_after_its_last_post(self):
        for verb, drive in self.each():
            with self.subTest(verb=verb):
                removals = drive.unregisters()
                self.assertEqual(
                    len(removals), 1,
                    f"{verb}: the agent row the run's own heartbeat created is "
                    f"removed exactly once; {drive.diag()}")
                if len(removals) != 1:
                    continue
                index, record = removals[0]
                body = record.get("body") or {}
                self.assertEqual(
                    (body.get("agentId"), body.get("projectKey")),
                    (drive.agent, self.board.key),
                    f"{verb}: the removal names the run's own agent and project; "
                    f"body={body!r}")
                self.assertTrue(accepted(record),
                                f"{verb}: the board accepts the removal; {drive.diag()}")
                last_ingest = max((i for i, _r in drive.ingests()), default=-1)
                self.assertGreater(
                    index, last_ingest,
                    f"{verb}: the agent is removed after the run's last ingest, "
                    f"never before it; {drive.diag()}")

    def test_the_board_lists_no_row_for_the_agent_once_the_run_is_over(self):
        for verb, drive in self.each():
            with self.subTest(verb=verb):
                self.assertFalse(
                    drive.listed_after,
                    f"{verb}: the run created {drive.agent}'s row, so it leaves "
                    f"none behind; {drive.diag()}")


class ARunWithAnAgentTheBoardHasNeverSeenStreamsAndLeavesNoRowTest(
        _AFreshAgentStreamsAndLeavesNoRow, _EveryRunVerb):
    """Each run verb, and the gate, driven with a `--agent` nothing ever
    registered."""

    PREFIX = "eda-identity-fresh"

    @classmethod
    def drive_all(cls):
        drives = {}
        for verb, argv in RUN_VERBS.items():
            agent = f"{cls.PREFIX}-{verb}"
            if agent in listed_agents(cls.board):
                raise RuntimeError(f"fixture broken: {agent} is already on the board")
            drives[verb] = cls.drive(agent, verb, *argv)
        return drives

    def test_each_ingest_files_a_run_the_run_opened(self):
        for verb, drive in self.each():
            with self.subTest(verb=verb):
                opened = drive.opened()
                ingests = drive.ingests()
                expected = len(GATE_SUITES) if verb == GATE else 1
                self.assertEqual(len(ingests), expected,
                                 f"{verb}: one ingest per run; {drive.diag()}")
                self.assertEqual(
                    [accepted(r) for _i, r in ingests], [True] * len(ingests),
                    f"{verb}: every ingest is accepted; {drive.diag()}")
                self.assertEqual(
                    [run_id for run_id in opened if not run_id], [],
                    f"{verb}: every `runs/start` answers the id of the run it "
                    f"opened, or the run filed nothing it streamed; "
                    f"opened={opened!r}; {drive.diag()}")
                self.assertEqual(
                    sorted(str((r.get("body") or {}).get("runId")) for _i, r in ingests),
                    sorted(str(run_id) for run_id in opened),
                    f"{verb}: each ingest files the run its `runs/start` opened "
                    f"(the run streamed), one for one; opened={opened!r}; {drive.diag()}")
                self.assertEqual(
                    len(self.board.test_events(drive.agent)), expected,
                    f"{verb}: the board holds the agent's filed runs; {drive.diag()}")

    def test_a_gate_removes_its_identity_once_after_its_milestone_never_between_suites(self):
        drive = self.drives[GATE]
        starts = drive.starts()
        self.assertEqual(len(starts), len(GATE_SUITES),
                         f"the gate opens one run per suite; {drive.diag()}")
        milestones = [(i, r) for i, r in drive.at(MILESTONES)
                      if (r.get("body") or {}).get("type") == GATE]
        self.assertEqual(len(milestones), 1,
                         f"the gate records its one milestone; {drive.diag()}")
        removals = drive.unregisters()
        self.assertEqual(len(removals), 1,
                         f"the gate removes the identity it created once, not once "
                         f"per suite; {drive.diag()}")
        if len(removals) != 1 or len(milestones) != 1:
            return
        self.assertGreater(
            removals[0][0], milestones[0][0],
            f"the identity is removed after the gate's milestone, its last post; "
            f"{drive.diag()}")
        heartbeats = drive.heartbeats()
        self.assertTrue(heartbeats, f"the gate opens its identity; {drive.diag()}")
        if heartbeats:
            self.assertLess(
                heartbeats[0][0], starts[0][0],
                f"the gate's identity is open before its first suite's "
                f"`runs/start`; {drive.diag()}")


class AGateScriptAndADeckWithAnAgentTheBoardHasNeverSeenLeaveNoRowTest(
        _AFreshAgentStreamsAndLeavesNoRow, _OnTheModuleBoard):
    """`module` over one gate script's entry (two passing checks and a skip)
    and `integration` over one ngspice deck (stubbed ngspice first on the
    client's PATH), each driven with a `--agent` nothing ever registered and
    handed an interpreter with the gate wheel installed."""

    PREFIX = "eda-identity-fresh-entry"

    @classmethod
    def prepare(cls):
        cls.project.declare_only_the_board()
        cls.project.write(ROWS_SCRIPT, PASSING_ROWS_GATE)
        cls.project.declare(gate_entry(GATE_SCRIPT_KEY, ROWS_SCRIPT))
        cls.project.write(DECK, deck_text(RC))
        cls.project.declare(DECK_DECLARATION)
        cls.gate_python = gate_python(
            cls, build_gate_wheel(scratch(cls, f"{cls.PREFIX}-wheel-")))
        ngspice = NgspiceStub(os.path.join(scratch(cls, f"{cls.PREFIX}-ngspice-"), "bin"),
                              {DECK_FILE: Replay(RC)})
        cls.env = cls.project.env()
        cls.env["PATH"] = os.pathsep.join([ngspice.dir, cls.env.get("PATH", "")])

    @classmethod
    def drive_all(cls):
        drives = {}
        for verb in ENTRY_KIND_VERBS:
            agent = f"{cls.PREFIX}-{verb}"
            if agent in listed_agents(cls.board):
                raise RuntimeError(f"fixture broken: {agent} is already on the board")
            drives[verb] = cls.drive(agent, verb, python=cls.gate_python, env=cls.env)
        return drives

    def test_each_entry_runs_and_files_its_one_run(self):
        """Guard -- each drive ran the entry kind it names, so the identity
        tests this class inherits speak about that kind."""
        for verb, drive in self.each():
            with self.subTest(verb=verb):
                self.assertEqual(drive.returncode, 0, drive.diag())
                self.assertEqual(
                    [(r.get("body") or {}).get("framework") for _i, r in drive.starts()],
                    ["eda-gate" if verb == "module" else "eda-ngspice"],
                    f"{verb}: the one run is the entry's own; {drive.diag()}")
                self.assertEqual(len(self.board.test_events(drive.agent)), 1,
                                 f"{verb}: the board holds its one filed run; {drive.diag()}")


class ARunWithAnAgentRegisteredFirstKeepsItsRowTest(_EveryRunVerb):
    """Each run verb, and the gate, driven by an agent that registered first
    (`register --role report`)."""

    PREFIX = "eda-identity-registered"

    @classmethod
    def drive_all(cls):
        drives = {}
        for verb, argv in RUN_VERBS.items():
            agent = f"{cls.PREFIX}-{verb}"
            cls.register(agent)
            if agent not in listed_agents(cls.board):
                raise RuntimeError(f"fixture broken: {agent} registered but is not listed")
            drives[verb] = cls.drive(agent, verb, *argv)
        return drives

    def test_the_run_posts_no_unregister(self):
        for verb, drive in self.each():
            with self.subTest(verb=verb):
                self.assertTrue(drive.starts(),
                                f"{verb}: the run opens a run, or this proves "
                                f"nothing; {drive.diag()}")
                self.assertEqual(
                    [r.get("body") for _i, r in drive.unregisters()], [],
                    f"{verb}: the agent's row is the caller's, so the run removes "
                    f"nothing; {drive.diag()}")

    def test_the_board_still_lists_the_agents_row_once_the_run_is_over(self):
        for verb, drive in self.each():
            with self.subTest(verb=verb):
                self.assertTrue(
                    drive.listed_after,
                    f"{verb}: {drive.agent} registered before the run, so its row "
                    f"survives it; {drive.diag()}")

    def test_every_run_start_is_accepted(self):
        for verb, drive in self.each():
            with self.subTest(verb=verb):
                starts = drive.starts()
                self.assertTrue(starts, f"{verb}: the run opens a run; {drive.diag()}")
                self.assertEqual(
                    [r.get("status") for _i, r in starts if not accepted(r)], [],
                    f"{verb}: a registered agent's runs stream; {drive.diag()}")


class ARunRefusedBeforeItRunsPostsNothingTest(_OnTheModuleBoard):
    """Runs refused before they run, on the fixture's own declaration (no
    `bdd`, no `module` entry), each by a `--agent` nothing ever registered."""

    PREFIX = "eda-identity-refused"

    @classmethod
    def drive_all(cls):
        return {name: cls.drive(f"{cls.PREFIX}-{name}", *argv)
                for name, argv in REFUSALS.items()}

    def test_the_run_is_refused(self):
        for name, drive in self.each():
            with self.subTest(refusal=name):
                self.assertNotEqual(drive.returncode, 0, drive.diag())
                self.assertIs((drive.axi or {}).get("ok"), False,
                              f"{name}: the refusal is stated in the envelope; "
                              f"{drive.diag()}")

    def test_no_heartbeat_unregister_or_run_is_posted(self):
        for name, drive in self.each():
            with self.subTest(refusal=name):
                self.assertEqual(
                    [r.get("path") for r in drive.posts_under(AGENT_ROUTES)], [],
                    f"{name}: a refused run posts no heartbeat and no unregister; "
                    f"{drive.diag()}")
                self.assertEqual(
                    [r.get("path") for r in drive.posts_under(RUN_ROUTES)], [],
                    f"{name}: a refused run opens and files no run; {drive.diag()}")

    def test_the_board_lists_no_row_for_the_agent(self):
        for name, drive in self.each():
            with self.subTest(refusal=name):
                self.assertFalse(drive.listed_after,
                                 f"{name}: a refused run leaves no row; {drive.diag()}")


def _wait_for(path, proc, timeout):
    """Whether `path` appears within `timeout` while `proc` still runs."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if os.path.exists(path):
            return True
        if proc.poll() is not None:
            return False
        time.sleep(0.05)
    return False


class ASigtermDuringARunWithAFreshAgentAbortsItAndRemovesTheIdentityTest(_OnTheModuleBoard):
    """`integration` over one entry whose check holds the run open, driven by
    a `--agent` nothing ever registered and sent SIGTERM mid-run."""

    PREFIX = "eda-identity-sigterm"
    AGENT = "eda-identity-sigterm-integration"

    @classmethod
    def prepare(cls):
        cls.project.declare_only_the_board()
        cls.project.write("tests/hold/check_hold.py", _HOLDING_CHECK)
        cls.project.declare(HOLDING_ENTRY)

    @classmethod
    def drive_all(cls):
        started = cls.project.path("held-started")
        release = cls.project.path("held-release")
        proxy = cls.board.proxy
        mark = proxy.count()
        proc = cls.project.spawn("integration", python=cls.python.path, agent=cls.AGENT)
        try:
            reached = _wait_for(started, proc, 60)
            if reached:
                proc.send_signal(signal.SIGTERM)
            stdout, stderr = proc.communicate(timeout=TIMEOUT)
        finally:
            Path(release).write_text("go", encoding="utf-8")
            if proc.poll() is None:
                proc.kill()
                proc.communicate()

        result = subprocess.CompletedProcess(proc.args, proc.returncode, stdout, stderr)
        return {"integration": Drive(cls.AGENT, result, proxy.since(mark),
                                     cls.AGENT in listed_agents(cls.board),
                                     reached=reached)}

    def test_the_client_exits_on_the_signal_with_one_envelope(self):
        drive = self.drives["integration"]
        self.assertTrue(drive.reached, f"the holding check started; {drive.diag()}")
        self.assertEqual(drive.returncode, 128 + signal.SIGTERM, drive.diag())
        self.assertEqual(len(drive.envelope_lines()), 1, f"one envelope; {drive.diag()}")
        self.assertEqual((drive.axi or {}).get("signal"), "SIGTERM", drive.diag())

    def test_the_run_it_opened_is_aborted(self):
        drive = self.drives["integration"]
        starts = drive.starts()
        self.assertEqual(len(starts), 1, f"the run opens one run; {drive.diag()}")
        self.assertEqual([accepted(r) for _i, r in starts], [True],
                         f"the fresh agent's run is accepted and streams; {drive.diag()}")
        opened = drive.opened()
        self.assertEqual(
            [path for _i, path in drive.aborts()],
            [f"/api/v2/runs/{opened[0]}/abort"] if opened else ["<a run opened>"],
            f"the run the signal interrupted is aborted, once; {drive.diag()}")
        self.assertEqual(drive.ingests(), [],
                         f"an aborted run files no ingest; {drive.diag()}")

    def test_the_identity_it_created_is_removed_after_the_abort(self):
        drive = self.drives["integration"]
        removals = drive.unregisters()
        self.assertEqual(len(removals), 1,
                         f"the identity the run created is removed once; {drive.diag()}")
        if len(removals) != 1:
            return
        index, record = removals[0]
        self.assertEqual((record.get("body") or {}).get("agentId"), drive.agent,
                         f"the removal names the run's own agent; {drive.diag()}")
        aborts = drive.aborts()
        self.assertTrue(aborts, f"the run was aborted; {drive.diag()}")
        if aborts:
            self.assertGreater(index, aborts[-1][0],
                               f"the identity is removed after the run is aborted; "
                               f"{drive.diag()}")
        self.assertFalse(drive.listed_after,
                         f"the board lists no row for {drive.agent}; {drive.diag()}")


if __name__ == "__main__":
    unittest.main()
