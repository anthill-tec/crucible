"""An eda project that maps `drc = "kicad"`, names its board in
`[eda.kicad] pcb` and declares no `netlist` trait and no `[targets]` entry
gates on its drc alone, and that gate, run with `--agent`, records its outcome
as the CR's `pre-merge-gate` milestone, as every gate that ran does.

- A passing drc-only gate posts one `pre-merge-gate` milestone: outcome
  `pass`, 0 passed and 0 failed, no `suites` (it composed none), labelled
  with the CR of the plan its `--cycle` belongs to.
- A failing one (its drc stopped it, at `stage: drc`) posts one with outcome
  `fail`, and its failing board is stored on the board as one `kicad`
  compile run.
- The read `cr-close` makes of a CR's gate history (`gate_milestones`, then
  `judge_gate_history`) sees each: green after the passing gate, red after
  the failing one.

Every drive spawns the REAL `clients/eda-crucible.py` as an OS subprocess on a
scratch copy of `tests/fixtures/eda-project`, with no interpreter (a drc
spawns none), filing to a REAL throwaway board behind a recording proxy.
kicad-cli is the STUB of `tests/client/kicad_cli_stub.py`, first on the
client's `PATH`, replaying the committed kicad-cli 10.0.8 captures. A missing
`bun` FAILS every test here, naming it.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.eda.integration.test_an_eda_drc_only_gate_records_its_outcome_milestone
"""

import os
import shutil
import unittest

from tests.client import load_client
from tests.client.an_unattributed_run_is_refused_while_a_cycle_is_active_helpers import (
    _call,
)
from tests.client.eda_project_harness import (
    BoardDrive,
    EdaProject,
    diagnostics,
    scratch,
)
from tests.client.kicad_cli_stub import (
    ARDUINO_PCB_DRC,
    EUROCARD_PCB_DRC,
    KicadCliStub,
    reported,
)
from tests.client.real_board import RealBoard

AXI = load_client("_crucible_axi.py")

_MODULE = {}

GATE = "pre-merge-gate"
MILESTONES = "/api/v2/milestones"
RUN_COMPILE = "/api/v2/runs/compile"
AGENT = "eda-drc-only-gate"
#: The CR whose plan the gate's cycle belongs to.
CR = "eda-drc-only-plan"
#: The one KiCad board the project declares, relative to the project dir.
PCB = "pcb/controller.kicad_pcb"
_KICAD_TEXT = '(kicad_pcb (version 20241229) (generator "pcbnew"))\n'
CLEAN_BOARD = reported(EUROCARD_PCB_DRC, 0, "Found 0 violations\nFound 0 unconnected items\n")
FAILING_BOARD = reported(ARDUINO_PCB_DRC, 5, "Found 0 violations\nFound 8 unconnected items\n")


def setUpModule():
    bun = shutil.which("bun")
    if bun is None:
        _MODULE["gap"] = "bun is not on PATH: these gates file to a real board"
        return
    _MODULE["board"] = RealBoard(bun, "eda-drc-only-gate", proxy=True)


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


class ADrcOnlyGateRecordsItsOutcomeMilestoneTest(unittest.TestCase):
    """One drc-only copy on the module's real board: its gate driven once
    over a clean board, then once over a failing one, under one finished
    cycle; the CR's gate history read after each."""

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        cls.gap = _MODULE.get("gap")
        if cls.gap:
            return
        cls.board = _MODULE["board"]
        cls.project = EdaProject(cls, board=cls.board, project_key=cls.board.key)
        cls.project.declare_only_the_board()
        cls.project.write(PCB, _KICAD_TEXT)
        cls.project.declare(f'[eda.traits]\ndrc = "kicad"\n\n[eda.kicad]\npcb = ["{PCB}"]\n')
        cls.stub_dir = os.path.join(scratch(cls, "eda-drc-only-gate-kicad-"), "kicad-bin")
        cls.cycle = finished_cycle(cls.board)
        reader = _BoardReader(cls.board)
        cls.passing = cls.drive_gate(CLEAN_BOARD)
        cls.after_pass = AXI.gate_milestones(reader, cls.board.key, CR)
        cls.failing = cls.drive_gate(FAILING_BOARD)
        cls.after_fail = AXI.gate_milestones(reader, cls.board.key, CR)

    @classmethod
    def drive_gate(cls, replay):
        KicadCliStub(cls.stub_dir, {cls.project.path(PCB): replay})
        registered = cls.project.drive("register", "--role", "report", agent=AGENT)
        if registered.returncode != 0:
            raise RuntimeError(f"register {AGENT}: {diagnostics(registered)}")
        env = cls.project.env()
        env["PATH"] = os.pathsep.join([cls.stub_dir, env.get("PATH", "")])
        proxy = cls.board.proxy
        mark = proxy.count()
        result = cls.project.drive(GATE, "--cycle", str(cls.cycle), agent=AGENT, env=env)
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
                         f"a drc-only gate composed no suite; milestone={milestone!r}")

    def test_a_passing_drc_only_gate_records_a_passing_milestone_with_no_suites(self):
        self.assertEqual(self.passing.result.returncode, 0, self.passing.diag())
        self.assertEqual((self.passing.axi or {}).get("stage"), "drc", self.passing.diag())
        self.assert_recorded(self.passing, "pass")

    def test_a_failing_drc_only_gate_records_a_failing_milestone(self):
        self.assertNotEqual(self.failing.result.returncode, 0, self.failing.diag())
        self.assertEqual((self.failing.axi or {}).get("stage"), "drc", self.failing.diag())
        self.assert_recorded(self.failing, "fail")

    def test_the_failing_board_is_stored_as_one_kicad_compile_run(self):
        compiles = self.failing.posted(RUN_COMPILE)
        self.assertEqual(len(compiles), 1, f"one compile run; {self.failing.diag()}")
        body = compiles[0] if compiles else {}
        self.assertEqual((body.get("format"), body.get("agentId")), ("kicad", AGENT),
                         f"body={body!r}")
        compile_records = [r for r in self.failing.records
                           if r.get("method") == "POST" and r.get("path") == RUN_COMPILE]
        status = (compile_records[0] if compile_records else {}).get("status")
        self.assertIn(status, (200, 201),
                      f"the real board stored the kicad run; records={compile_records!r}")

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
