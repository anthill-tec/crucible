"""The pre-merge gate runs an ngspice deck with `[eda.ngspice] env`, and under
`--hermetic` inside the hermetic wrap.

A deck is a gate suite under `integration`, run through the same deck run as
the tier verbs, so:

- without `--hermetic`, the gate gives ngspice the declared
  `env = { SPICE_LIB_DIR = "<dir>" }`, and ngspice sees the caller's own
  `HOME`;
- with `--hermetic`, ngspice runs inside the wrap: its `HOME` is a scratch
  directory -- neither the caller's nor this suite's -- its `DOCKER_HOST` the
  wrap's, and the declared `SPICE_LIB_DIR` is kept.

Each gate files the deck's run and passes. Every drive spawns the REAL
`clients/eda-crucible.py` as an OS subprocess on a scratch copy of
`tests/fixtures/eda-project` declaring an `[eda] python` (a recording
interpreter in the copy), the deck and its `env`, and the board's port as its
hermetic board port, against a `RecordingBoard`. ngspice is the STUB of
`tests/client/ngspice_stub.py`, first on the client's `PATH`, replaying the
committed ngspice-47 captures and recording the variables it was given.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \\
        tests.client.eda.integration.test_an_eda_gate_runs_ngspice_with_its_declared_env_and_in_the_hermetic_wrap
"""

import os
import unittest
from urllib.parse import urlparse

from tests.client.eda_project_harness import (
    EdaProject,
    RecordingInterpreter,
    diagnostics,
    envelope,
    real_dir,
    scratch,
)
from tests.client.live_run_harness import RecordingBoard
from tests.client.ngspice_stub import RC, NgspiceStub, Replay, deck_text

GATE = "pre-merge-gate"
HERMETIC = "--hermetic"
PYTHON = "tools/eda-python"
DECK = "sim/rc.cir"
DECK_FILE = "rc.cir"
DECK_KEY = "integration/sim/rc"
NAME = "SPICE_LIB_DIR"
DECLARED = "/opt/declared/spice/lib"
WATCHED = (NAME, "HOME", "DOCKER_HOST")
#: The `DOCKER_HOST` every hermetic run's child is handed.
HERMETIC_DOCKER_HOST = "unix:///nonexistent"


class TheGateRunsNgspiceWithItsDeclaredEnvTest(unittest.TestCase):
    """The deck alone, its table declaring `env`: the full gate driven once
    without `--hermetic` and once with it."""

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        cls.board = RecordingBoard()
        cls.addClassCleanup(cls.board.close)
        cls.project = EdaProject(cls, board=cls.board)
        cls.project.declare_only_the_board()
        RecordingInterpreter(cls.project.path(PYTHON))
        cls.project.write(DECK, deck_text(RC))
        port = urlparse(cls.board.url).port
        cls.project.declare(
            f'[eda]\npython = "{PYTHON}"\n\n[eda.traits]\nsim = "ngspice"\n\n'
            f'[eda.ngspice]\nenv = {{ {NAME} = "{DECLARED}" }}\n\n'
            f'[[eda.ngspice.decks]]\ndeck = "{DECK}"\n'
            "meas = { vmax = { min = 4.9, max = 5.0 } }\n\n"
            f"[hermetic]\ndefault_board_port = {port}\n")
        tools = scratch(cls, "eda-ngspice-gate-env-")
        cls.outer_home = os.path.join(tools, "outer-home")
        os.makedirs(cls.outer_home)
        cls.ngspice = NgspiceStub(os.path.join(tools, "bin"), {DECK_FILE: Replay(RC)},
                                  recorded=WATCHED)
        cls.drives = {"plain": cls.drive_gate(), "hermetic": cls.drive_gate(HERMETIC)}

    @classmethod
    def drive_gate(cls, *argv):
        """Drive the gate once; `(result, the deck's ngspice calls)`."""
        env = cls.project.env(HOME=cls.outer_home)
        env.pop("DOCKER_HOST", None)
        env.pop(NAME, None)
        env["PATH"] = os.pathsep.join([cls.ngspice.dir, env.get("PATH", "")])
        before = len(cls.ngspice.calls())
        result = cls.project.drive(GATE, *argv, env=env)
        calls = [c for c in cls.ngspice.calls()[before:]
                 if c["argv"] and os.path.basename(c["argv"][-1]) == DECK_FILE]
        return result, calls

    def the_deck_call(self, name):
        result, calls = self.drives[name]
        self.assertEqual(len(calls), 1, f"ngspice ran the deck once under the {name} gate; "
                                        f"calls={calls!r}; {diagnostics(result)}")
        return calls[0]["env"], diagnostics(result)

    def assert_the_gate_passed_the_deck(self, name):
        result, _calls = self.drives[name]
        axi = envelope(result.stdout) or {}
        rows = {str(row.get("suite")): row for row in axi.get("suites") or []
                if isinstance(row, dict)}
        self.assertEqual((rows.get(DECK_KEY) or {}).get("outcome"), "pass",
                         f"the deck's suite passes; {diagnostics(result)}")
        self.assertIs(axi.get("ok"), True, diagnostics(result))
        self.assertEqual(result.returncode, 0, diagnostics(result))

    def test_the_gate_gives_ngspice_its_declared_env(self):
        seen, where = self.the_deck_call("plain")
        self.assertEqual(seen.get(NAME), DECLARED,
                         f"ngspice is given [eda.ngspice] env under the gate; seen={seen!r}; {where}")
        self.assertEqual(real_dir(seen.get("HOME") or ""), real_dir(self.outer_home),
                         f"without --hermetic ngspice sees the caller's HOME; seen={seen!r}; {where}")
        self.assert_the_gate_passed_the_deck("plain")

    def test_under_hermetic_ngspice_runs_in_the_wrap_with_a_scratch_home(self):
        seen, where = self.the_deck_call("hermetic")
        where = f"seen={seen!r}; {where}"
        self.assertTrue(seen.get("HOME"), f"ngspice has a HOME; {where}")
        self.assertNotEqual(real_dir(seen["HOME"]), real_dir(self.outer_home),
                            f"ngspice's HOME is the wrap's, not the caller's; {where}")
        own_home = os.environ.get("HOME")
        if own_home:
            self.assertNotEqual(real_dir(seen["HOME"]), real_dir(own_home),
                                f"ngspice's HOME is not this suite's; {where}")
        self.assertEqual(seen.get("DOCKER_HOST"), HERMETIC_DOCKER_HOST,
                         f"ngspice runs in the wrap's environment; {where}")
        self.assert_the_gate_passed_the_deck("hermetic")

    def test_under_hermetic_the_declared_env_is_kept(self):
        seen, where = self.the_deck_call("hermetic")
        self.assertEqual(seen.get(NAME), DECLARED,
                         f"the wrap keeps [eda.ngspice] env; seen={seen!r}; {where}")


if __name__ == "__main__":
    unittest.main()
