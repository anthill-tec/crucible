"""Each `pre-merge-gate` skip flag's help names the stage that flag skips,
on every client that offers the flag, and none of that gate's other stages.

An agent reads a skip flag's help to know what passing it leaves out of the
gate. Nothing here says which stage a flag skips: every client's REAL gate is
driven, as an OS subprocess, over the gate-help scratch projects, against a
recording board (`a_skip_flags_help_names_the_stage_it_skips_helpers`):

  * the gate that stops on a stage tool's failure names that tool's stage in
    its envelope's `stage`;
  * the gate run with a skip flag passes, and the one stage tool it does
    not run (which the passing gate does) is the stage the flag skipped.

The skip flags are read off each client's own `pre-merge-gate --help`, every
spelling of each (an alias included), and each is driven.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.fleet.integration.test_each_skip_flags_help_names_the_stage_it_skips
"""

import unittest

from tests.client.a_gates_help_names_the_stages_it_runs_helpers import (
    GateBoard,
    ScratchOwner,
    first_named,
    transcript,
    words,
)
from tests.client.a_skip_flags_help_names_the_stage_it_skips_helpers import (
    SkipObserved,
    passed,
    skip_flags,
)

_BOARD = None


def setUpModule():
    global _BOARD
    _BOARD = GateBoard("skip-flag-help")


def tearDownModule():
    global _BOARD
    ScratchOwner.close()
    if _BOARD is not None:
        _BOARD.close()
        _BOARD = None


class _EachSkipFlagsHelpNamesTheStageItSkips(unittest.TestCase):
    """One client's skip flags, read against its own gate."""

    maxDiff = None
    CLIENT = ""

    def test_each_skip_flags_help_names_the_stage_it_skips(self):
        if _BOARD is None:
            raise AssertionError("the module's board was never started")
        offered = skip_flags(self.CLIENT)
        self.assertTrue(
            offered,
            f"{self.CLIENT}: its `pre-merge-gate --help` offers at least one "
            f"--skip- flag to read")
        seen = SkipObserved(self.CLIENT, _BOARD)
        self.assertEqual(seen.faults(), [],
                         f"{self.CLIENT}: the gate's drives must be readable "
                         f"before its skip flags can be")
        stages = set(seen.stage_of.values())
        for spellings, help_line in offered:
            help_words = words(help_line)
            for flag in spellings:
                with self.subTest(flag=flag):
                    gate, skipped = seen.skipped_by(flag)
                    self.assertTrue(
                        passed(gate),
                        f"{self.CLIENT}: the gate run with {flag} passes; "
                        f"{transcript(gate)}")
                    self.assertEqual(
                        len(skipped), 1,
                        f"{self.CLIENT}: {flag} leaves exactly one stage out "
                        f"of the gate; it left out {skipped}")
                    named = sorted(stage for stage in stages
                                   if first_named(help_words, stage, stages) is not None)
                    self.assertEqual(
                        named, skipped,
                        f"{self.CLIENT}: the help of {flag} names the stage it "
                        f"skips ({skipped[0]}) and none of the gate's other "
                        f"stages ({sorted(stages - set(skipped))}); its help is "
                        f"{help_line!r}")


class TheBunGatesSkipFlagsTest(_EachSkipFlagsHelpNamesTheStageItSkips):
    CLIENT = "bun"


class ThePythonGatesSkipFlagsTest(_EachSkipFlagsHelpNamesTheStageItSkips):
    CLIENT = "python"


class TheRustGatesSkipFlagsTest(_EachSkipFlagsHelpNamesTheStageItSkips):
    CLIENT = "rust"


class TheMavenGatesSkipFlagsTest(_EachSkipFlagsHelpNamesTheStageItSkips):
    CLIENT = "mvn"


class TheArduinoGatesSkipFlagsTest(_EachSkipFlagsHelpNamesTheStageItSkips):
    CLIENT = "arduino"


class TheGoGatesSkipFlagsTest(_EachSkipFlagsHelpNamesTheStageItSkips):
    CLIENT = "go"


class TheEdaGatesSkipFlagsTest(_EachSkipFlagsHelpNamesTheStageItSkips):
    CLIENT = "eda"


# The abstract scenario is no test of its own: only the seven clients run.
del _EachSkipFlagsHelpNamesTheStageItSkips
