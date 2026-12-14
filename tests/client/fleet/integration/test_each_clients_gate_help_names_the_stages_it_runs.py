"""Each client's `pre-merge-gate --help` names the stages its gate runs, in
the order the gate runs them, and no stage that client's gate never runs.

An agent reads a gate's help to know what the gate ran. Nothing here says
what a gate's stages are: every client's REAL gate is driven, as an OS
subprocess, over scratch projects declaring a `[lint]` linter, a
`[unit-check]` command and suites, against a recording board, and its stages
are read off what it did (`a_gates_help_names_the_stages_it_runs_helpers`):

  * each stage's tool is a recording fake that can be told to fail; the gate
    stopped by it names the stage in its envelope's `stage`, and the tools
    that ran before it, and whether any test run was opened, give the
    order;
  * the passing gates' opened runs and `suites` rows give the test stages:
    the declared suites (the rows, `suites`) and, where the stack has one,
    its whole-suite run, named by the tier it was filed under.

The fleet's stages are every stage any client's gate was seen to run. For
each client, the description of its `pre-merge-gate --help` must name
exactly its own: every stage its gate ran, and none of the fleet's other
stages. Every stage pair the drives ordered must be named in that order.

Every toolchain is a fake in the drive's own bin directory (bun, cargo,
mvn, docker, arduino-cli, make, go), as the census fixtures make them;
python's runs go through a recording interpreter that execs this suite's
own; eda's ERC script replays a committed SKiDL capture and its kicad-cli is
the stub replaying committed kicad-cli captures. No client is left out.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.fleet.integration.test_each_clients_gate_help_names_the_stages_it_runs
"""

import unittest

from tests.client.a_gates_help_names_the_stages_it_runs_helpers import (
    CLIENTS,
    GateBoard,
    ScratchOwner,
    description,
    first_named,
    gate_help,
    observe,
    words,
)

_BOARD = None
_OBSERVED = {}


def setUpModule():
    global _BOARD
    _BOARD = GateBoard("gate-help-stages")


def tearDownModule():
    global _BOARD
    ScratchOwner.close()
    if _BOARD is not None:
        _BOARD.close()
        _BOARD = None


def observed(client):
    """`client`'s gate, driven once per module run."""
    if client not in _OBSERVED:
        if _BOARD is None:
            raise AssertionError("the module's board was never started")
        _OBSERVED[client] = observe(client, _BOARD)
    return _OBSERVED[client]


class _AGatesHelpNamesTheStagesItRuns(unittest.TestCase):
    """One client's help, read against its own gate and the fleet's."""

    maxDiff = None
    CLIENT = ""

    def readable(self, client):
        seen = observed(client)
        self.assertEqual(seen.faults(), [],
                         f"{client}: the gate's drives must be readable before "
                         f"its stages can be")
        return seen

    def fleet_stages(self):
        """Every stage any client's gate ran."""
        stages = set()
        for client in CLIENTS:
            stages |= set(self.readable(client).stages)
        return stages

    def help_words(self):
        result = gate_help(self.CLIENT)
        self.assertEqual(result.returncode, 0,
                         f"{self.CLIENT}: `pre-merge-gate --help` exits 0; "
                         f"stderr={result.stderr[-1500:]!r}")
        text = description(result.stdout)
        return text, words(text)

    def test_its_help_names_exactly_the_stages_its_gate_runs(self):
        own = self.readable(self.CLIENT)
        fleet = self.fleet_stages()
        text, help_words = self.help_words()
        named = {stage for stage in fleet
                 if first_named(help_words, stage, fleet) is not None}
        ran = set(own.stages)
        self.assertEqual(
            {"named but never run": sorted(named - ran),
             "run but not named": sorted(ran - named)},
            {"named but never run": [], "run but not named": []},
            f"{self.CLIENT}: its `pre-merge-gate --help` names every stage its "
            f"gate ran ({sorted(ran)}) and none of the fleet's others "
            f"({sorted(fleet - ran)}); its description is {text!r}")

    def test_its_help_names_its_stages_in_the_order_its_gate_runs_them(self):
        own = self.readable(self.CLIENT)
        fleet = self.fleet_stages()
        text, help_words = self.help_words()
        self.assertTrue(
            own.before,
            f"{self.CLIENT}: the drives ordered at least one pair of its "
            f"stages; stages={own.stages!r}")
        out_of_order = []
        for earlier, later in own.before:
            first = first_named(help_words, earlier, fleet)
            then = first_named(help_words, later, fleet)
            if first is None or then is None or first >= then:
                out_of_order.append(f"{earlier} before {later}")
        self.assertEqual(
            out_of_order, [],
            f"{self.CLIENT}: its gate ran each of these stages before the "
            f"next, so its help names them in that order; its description is "
            f"{text!r}")


class TheBunGatesHelpNamesTheStagesItRunsTest(_AGatesHelpNamesTheStagesItRuns):
    CLIENT = "bun"


class ThePythonGatesHelpNamesTheStagesItRunsTest(_AGatesHelpNamesTheStagesItRuns):
    CLIENT = "python"


class TheRustGatesHelpNamesTheStagesItRunsTest(_AGatesHelpNamesTheStagesItRuns):
    CLIENT = "rust"


class TheMavenGatesHelpNamesTheStagesItRunsTest(_AGatesHelpNamesTheStagesItRuns):
    CLIENT = "mvn"


class TheArduinoGatesHelpNamesTheStagesItRunsTest(_AGatesHelpNamesTheStagesItRuns):
    CLIENT = "arduino"


class TheGoGatesHelpNamesTheStagesItRunsTest(_AGatesHelpNamesTheStagesItRuns):
    CLIENT = "go"


class TheEdaGatesHelpNamesTheStagesItRunsTest(_AGatesHelpNamesTheStagesItRuns):
    CLIENT = "eda"


# The abstract scenario is no test of its own: only the seven clients run.
del _AGatesHelpNamesTheStagesItRuns
