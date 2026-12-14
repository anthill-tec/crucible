"""An eda project that maps `netlist = "skidl"`, names its SKiDL scripts in
`[eda.skidl] scripts` and declares no `[targets]` entry gates on its check
alone, and that gate, run with `--agent`, records its outcome as
the CR's `pre-merge-gate` milestone, as every gate that ran does.

- A passing erc-only gate posts one `pre-merge-gate` milestone: outcome
  `pass`, 0 passed and 0 failed, no `suites` (it composed none), labelled
  with the CR of the plan its `--cycle` belongs to.
- A failing one (its check stopped it) posts one with outcome `fail`.
- The read `cr-close` makes of a CR's gate history (`gate_milestones`, then
  `judge_gate_history`) sees each: green after the passing gate, red after
  the failing one, the failing gate the one that stopped it.

Every drive spawns the REAL `clients/eda-crucible.py` as an OS subprocess on a
scratch copy of `tests/fixtures/eda-project`, with a recording interpreter,
filing to a REAL throwaway board behind a recording proxy. The ERC script is a
real Python script that writes a committed SKiDL 3.0.0 capture
(`tests/fixtures/skidl/`) to stderr and exits 0. A missing `bun` FAILS every
test here, naming it.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.eda.integration.test_an_eda_erc_only_gate_records_its_outcome_milestone
"""

import shutil
import unittest
from pathlib import Path

from tests.client import load_client
from tests.client.an_unattributed_run_is_refused_while_a_cycle_is_active_helpers import (
    _call,
)
from tests.client.eda_project_harness import (
    BoardDrive,
    EdaProject,
    RecordingInterpreter,
    diagnostics,
    scratch,
    skidl_tables,
)
from tests.client.real_board import RealBoard
from tests.client.skidl_erc_interpreter import CLEAN, ONE_ERROR

AXI = load_client("_crucible_axi.py")

_MODULE = {}

GATE = "pre-merge-gate"
MILESTONES = "/api/v2/milestones"
AGENT = "eda-erc-only-gate"
#: The CR whose plan the gate's cycle belongs to.
CR = "eda-erc-only-plan"
#: The one ERC script the project declares, relative to the project dir.
ERC_SCRIPT = "erc/board.py"

_REPLAYING_SCRIPT = '''"""A SKiDL netlist script stand-in: it writes a committed SKiDL ERC capture
to stderr, as SKiDL's ERC() does, and exits 0."""

import sys

with open({capture!r}, encoding="utf-8") as capture:
    sys.stderr.write(capture.read())
'''


def setUpModule():
    bun = shutil.which("bun")
    if bun is None:
        _MODULE["gap"] = "bun is not on PATH: these gates file to a real board"
        return
    _MODULE["board"] = RealBoard(bun, "eda-erc-only-gate", proxy=True)


def tearDownModule():
    board = _MODULE.pop("board", None)
    if board is not None:
        board.close()


def finished_cycle(board):
    """A plan for `CR` on this board whose one cycle has run and is done: its
    cycle id. A gate names it with `--cycle`; being done, it leaves no cycle
    active for any other drive on this board."""
    orchestrator = f"{CR}-orchestrator"
    registered = board.http("/api/v2/agents/register",
                            {"projectKey": board.key, "agentId": orchestrator,
                             "role": "ORCHESTRATOR"})
    if not registered.get("ok"):
        raise RuntimeError(f"orchestrator registration failed: {registered!r}")
    filed = board.http(f"/api/v2/projects/{board.key}/plans",
                       {"cr": CR, "cycles": [{"label": "solo"}],
                        "agentId": orchestrator})
    if not filed.get("ok"):
        raise RuntimeError(f"plan filing failed: {filed!r}")
    plan_id, cycle_id = filed["planId"], filed["cycles"][0]["id"]
    path = f"/api/v2/projects/{board.key}/plans/{plan_id}/cycles/{cycle_id}"
    for status in ("active", "done"):
        moved = _call(board.base, path, {"status": status, "agentId": orchestrator},
                      method="PATCH")
        if not moved.get("ok"):
            raise RuntimeError(f"cycle {status} failed: {moved!r}")
    return cycle_id


class _BoardReader:
    """The one board read `gate_milestones` makes, answered by the real
    board."""

    def __init__(self, board):
        self.board = board

    def get(self, path):
        return self.board.http(path)


class AnErcOnlyGateRecordsItsOutcomeMilestoneTest(unittest.TestCase):
    """One erc-only copy on the module's real board: its gate driven once over
    a clean ERC, then once over a failing one, under one finished cycle; the
    CR's gate history read after each."""

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        cls.gap = _MODULE.get("gap")
        if cls.gap:
            return
        cls.board = _MODULE["board"]
        cls.project = EdaProject(cls, board=cls.board, project_key=cls.board.key)
        cls.project.declare_only_the_board()
        cls.project.write(ERC_SCRIPT, _REPLAYING_SCRIPT.format(capture=str(CLEAN)))
        cls.project.declare(skidl_tables(ERC_SCRIPT))
        cls.python = RecordingInterpreter(
            Path(scratch(cls, "eda-erc-only-gate-python-"), "bin", "python"))
        cls.cycle = finished_cycle(cls.board)
        reader = _BoardReader(cls.board)
        cls.passing = cls.drive_gate()
        cls.after_pass = AXI.gate_milestones(reader, cls.board.key, CR)
        cls.project.write(ERC_SCRIPT, _REPLAYING_SCRIPT.format(capture=str(ONE_ERROR)))
        cls.failing = cls.drive_gate()
        cls.after_fail = AXI.gate_milestones(reader, cls.board.key, CR)

    @classmethod
    def drive_gate(cls):
        registered = cls.project.drive("register", "--role", "report", agent=AGENT)
        if registered.returncode != 0:
            raise RuntimeError(f"register {AGENT}: {diagnostics(registered)}")
        proxy = cls.board.proxy
        mark = proxy.count()
        result = cls.project.drive(GATE, "--cycle", str(cls.cycle), agent=AGENT,
                                   python=cls.python.path)
        return BoardDrive(result, proxy.since(mark), [], [])

    def setUp(self):
        if self.gap:
            self.fail(f"missing toolchain: {self.gap}")

    def the_one_milestone(self, drive):
        milestones = [body for body in drive.posted(MILESTONES)
                      if isinstance(body, dict) and body.get("type") == GATE]
        self.assertEqual(len(milestones), 1, f"one {GATE} milestone; {drive.diag()}")
        return milestones[0] if milestones else {}

    def assert_recorded(self, drive, outcome):
        milestone = self.the_one_milestone(drive)
        self.assertEqual(
            {k: milestone.get(k) for k in ("outcome", "passed", "failed", "scope", "label")},
            {"outcome": outcome, "passed": 0, "failed": 0, "scope": "full", "label": CR},
            f"milestone={milestone!r}; {drive.diag()}")
        self.assertNotIn("suites", milestone,
                         f"an erc-only gate composed no suite; milestone={milestone!r}")

    def test_a_passing_erc_only_gate_records_a_passing_milestone_with_no_suites(self):
        self.assertEqual(self.passing.result.returncode, 0, self.passing.diag())
        self.assert_recorded(self.passing, "pass")

    def test_a_failing_erc_only_gate_records_a_failing_milestone(self):
        self.assertNotEqual(self.failing.result.returncode, 0, self.failing.diag())
        self.assertEqual((self.failing.axi or {}).get("stage"), "check", self.failing.diag())
        self.assert_recorded(self.failing, "fail")

    def test_cr_closes_read_of_the_gate_history_sees_the_passing_gate_green(self):
        records, error = self.after_pass
        self.assertIsNone(error, f"the board answered; {error!r}")
        self.assertEqual([r.get("outcome") for r in records], ["pass"], f"records={records!r}")
        verdict = AXI.judge_gate_history(records)
        self.assertTrue(verdict.green, f"records={records!r}")

    def test_cr_closes_read_of_the_gate_history_sees_the_failing_gate_red(self):
        records, error = self.after_fail
        self.assertIsNone(error, f"the board answered; {error!r}")
        self.assertEqual([r.get("outcome") for r in records], ["pass", "fail"],
                         f"records={records!r}")
        verdict = AXI.judge_gate_history(records)
        self.assertFalse(verdict.green, f"records={records!r}")
        self.assertEqual((verdict.base or {}).get("outcome"), "fail",
                         f"the latest full gate is the failing one; records={records!r}")


if __name__ == "__main__":
    unittest.main()
