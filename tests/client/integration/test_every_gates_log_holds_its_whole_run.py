"""Every client's `pre-merge-gate --log <path>` leaves a log holding the
whole gate: the output of every stage it ran, in the order it ran them, each
stage's output under a line naming the stage -- its check stage where it has
one, lint, unit-check and each suite, a suite it dispatched to a sibling
client included. A gate stopped at an early stage (a failing lint, a failing
check) still leaves its log, holding the output up to and including the
failed stage and nothing after it.

Nothing here says what a gate's stages are or what they print. Each
client's REAL gate is driven, as an OS subprocess, over a scratch project
declaring a `[lint]` linter, a `[unit-check]` command and suites (bun's
`test:client` a python suite its gate dispatches to the python client),
against a recording board, with every tool a recording fake that says one
line, unique to its call, on its stderr
(`a_gates_log_holds_its_whole_run_helpers`). The stages and their names are
read off the gate: each stage switch thrown alone stops the gate at the
stage its envelope names, the passing gate's `suites` rows name its suites
and the sibling client each dispatched one ran under, and the fakes' own
records say which call ran when, and beneath what.

A stage's output is what its calls said: a stage switch's saying line (and
its failure line when it was thrown), every saying line of a dispatched
suite's calls, and every saying line of the gate's own suite runs that
reached the gate's console. A line heading a stage is any log line that is
no fake's output and names the stage as a word of its own, between the
previous stage's output and the stage's first line.

eda's gate composes no lint and no unit-check stage, so it is not driven
here.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.integration.test_every_gates_log_holds_its_whole_run
"""

import unittest

from tests.client.a_gates_help_names_the_stages_it_runs_helpers import LINT_PROBE
from tests.client.a_gates_log_holds_its_whole_run_helpers import (
    GateBoard,
    GateLogDrives,
    close_scratch,
    is_fake_output,
    later_stage_names,
    log_problems,
    names_stage,
    segments,
    stopped_log_problems,
    suite_rows,
    transcript,
)

_BOARD = None
_DRIVES = {}


def setUpModule():
    global _BOARD
    _BOARD = GateBoard("gate-log-whole-run")


def tearDownModule():
    global _BOARD
    close_scratch()
    if _BOARD is not None:
        _BOARD.close()
        _BOARD = None


def drives_of(client):
    """`client`'s gate, driven once per module run."""
    if client not in _DRIVES:
        if _BOARD is None:
            raise AssertionError("the module's board was never started")
        _DRIVES[client] = GateLogDrives(client, _BOARD)
    return _DRIVES[client]


class _AGatesLogHoldsItsWholeRun(unittest.TestCase):
    """One client's gate log, read against what its gate ran."""

    maxDiff = None
    CLIENT = ""

    def readable(self):
        drives = drives_of(self.CLIENT)
        self.assertEqual(drives.faults(), [],
                         f"{self.CLIENT}: the gate's drives must be readable "
                         f"before its log can be")
        return drives

    def assertStoppedLog(self, drives, switch):
        drive = drives.stopped[switch]
        stage = drives.stage_of[switch]
        self.assertEqual((drive["envelope"] or {}).get("stage"), stage,
                         f"the gate stopped at its {stage} stage; {transcript(drive)}")
        self.assertNotEqual(drive["result"].returncode, 0, transcript(drive))
        self.assertEqual(
            stopped_log_problems(drive, drives.stage_of,
                                 later_stage_names(drives, switch)), [],
            f"{self.CLIENT}: a gate stopped at its {stage} stage leaves its log "
            f"holding every stage it ran up to and including {stage}, each "
            f"under a line naming it, and nothing after it; {transcript(drive)}")

    def test_a_passing_gates_log_holds_every_stage_it_ran_in_order_each_under_its_name(self):
        drives = self.readable()
        passing = drives.passing
        self.assertEqual(
            log_problems(passing, drives.stage_of), [],
            f"{self.CLIENT}: the gate's log holds the output of every stage it "
            f"ran, in the order it ran them, each under a line naming the "
            f"stage; stages in run order: "
            f"{[names for names, _ in segments(passing, drives.stage_of)]!r}; "
            f"{transcript(passing)}")

    def test_a_passing_gates_log_names_every_suite_the_gate_ran(self):
        drives = self.readable()
        passing = drives.passing
        log = passing["log"]
        self.assertIsNotNone(log, f"the gate leaves its log; {transcript(passing)}")
        lines = [line for line in log.splitlines() if not is_fake_output(line)]
        unnamed = [row.get("suite") for row in suite_rows(passing)
                   if not any(names_stage(line, name) for line in lines
                              for name in (row.get("suite"), row.get("coveredBy")))]
        self.assertEqual(
            unnamed, [],
            f"{self.CLIENT}: every suite the gate's envelope names is named in "
            f"its log, as the suite or as the run that covered it; "
            f"{transcript(passing)}")

    def test_a_gate_stopped_by_a_failing_lint_leaves_its_log_up_to_its_lint_and_nothing_after(self):
        drives = self.readable()
        self.assertStoppedLog(drives, LINT_PROBE)


class _AGateWithACheckStage(_AGatesLogHoldsItsWholeRun):
    """A client whose gate runs a check stage before its lint: every case
    above, and its check stopping the gate."""

    def check_switch(self, drives):
        """The stage switch the passing gate ran before its lint stage."""
        lint = drives.stage_of[LINT_PROBE]
        order = [names[0] for names, _ in segments(drives.passing, drives.stage_of)]
        before = order[:order.index(lint)] if lint in order else []
        found = [switch for switch, stage in drives.stage_of.items()
                 if stage in before]
        self.assertEqual(len(found), 1,
                         f"{self.CLIENT}: the gate runs one check stage before "
                         f"its lint; stages in run order {order!r}")
        return found[0]

    def test_a_gate_stopped_by_a_failing_check_leaves_its_log_up_to_its_check_and_nothing_after(self):
        drives = self.readable()
        self.assertStoppedLog(drives, self.check_switch(drives))


class TheBunGatesLogHoldsItsWholeRunTest(_AGateWithACheckStage):
    CLIENT = "bun"

    def test_the_suite_bun_dispatches_to_python_is_in_its_log_under_its_name(self):
        drives = self.readable()
        passing = drives.passing
        dispatched = [names for names, _lines in segments(passing, drives.stage_of)
                      if any(row.get("suite") in names and row.get("client")
                             for row in suite_rows(passing)
                             if row.get("stack") != self.CLIENT)]
        self.assertEqual(
            len(dispatched), 1,
            f"the passing gate dispatched one suite whose run said its lines; "
            f"{transcript(passing)}")
        problems = [problem for problem in log_problems(passing, drives.stage_of)
                    if any(f"stage {name}:" in problem for name in dispatched[0])]
        self.assertEqual(
            problems, [],
            f"the dispatched suite's output is in the gate's log under a line "
            f"naming it; {transcript(passing)}")


class ThePythonGatesLogHoldsItsWholeRunTest(_AGateWithACheckStage):
    CLIENT = "python"


class TheArduinoGatesLogHoldsItsWholeRunTest(_AGateWithACheckStage):
    CLIENT = "arduino"


class TheRustGatesLogHoldsItsWholeRunTest(_AGatesLogHoldsItsWholeRun):
    CLIENT = "rust"


class TheMavenGatesLogHoldsItsWholeRunTest(_AGatesLogHoldsItsWholeRun):
    CLIENT = "mvn"


class TheGoGatesLogHoldsItsWholeRunTest(_AGatesLogHoldsItsWholeRun):
    CLIENT = "go"


# The abstract scenarios are no tests of their own: only the six clients run.
del _AGatesLogHoldsItsWholeRun, _AGateWithACheckStage


if __name__ == "__main__":
    unittest.main()
