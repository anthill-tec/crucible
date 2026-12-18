"""An eda project's ngspice decks need `ngspice` on the child's `PATH`; a
project with no deck never looks for it.

`ngspice` is found on the `PATH` every eda child gets -- venv-first when the
declared interpreter sits in a venv -- as `drc` finds `kicad-cli`. It is
looked for once per invocation, only when a deck is among the entries a verb
runs, before any run opens:

- with no `ngspice` on that `PATH`, `integration`, `regression` and the
  pre-merge gate are each refused naming `ngspice`, with a hint to install it
  or put it in the venv's `bin/`, and nothing is posted: no run opens, no
  pytest runs. In the gate the refusal comes where the interpreter refusals
  come, after the check stage (a clean SKiDL ERC script) and the drc stage
  (kicad-cli on a clean board), which both ran first;
- a project with no deck runs `integration`, `regression` and the gate with
  no `ngspice` anywhere on the `PATH`, and passes;
- with the declared interpreter in a venv, the `ngspice` in that venv's
  `bin/` is the one run, even when another `ngspice` comes first on the
  client's own `PATH`.

Every drive spawns the REAL `clients/eda-crucible.py` as an OS subprocess on a
scratch copy of `tests/fixtures/eda-project` declaring an `[eda] python` (a
recording interpreter), against a `RecordingBoard`. ngspice is the STUB of
`tests/client/ngspice_stub.py` and kicad-cli the STUB of
`tests/client/kicad_cli_stub.py`. A `PATH` with no ngspice holds only a
directory of links to the few tools the client itself may call (and, for the
gate, the stub kicad-cli's directory), so the host's own ngspice is never
reachable.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \\
        tests.client.eda.integration.test_an_eda_ngspice_deck_needs_ngspice_on_the_childs_path
"""

import json
import os
import shutil
import unittest
from pathlib import Path

from tests.client.eda_project_harness import (
    EdaProject,
    RecordingInterpreter,
    diagnostics,
    envelope,
    is_pytest_argv,
    real_dir,
    said,
    scratch,
)
from tests.client.kicad_cli_stub import EUROCARD_PCB_DRC, KicadCliStub, reported
from tests.client.live_run_harness import RecordingBoard
from tests.client.ngspice_stub import RC, NgspiceStub, Replay, deck_text
from tests.client.skidl_erc_interpreter import CLEAN

GATE = "pre-merge-gate"
REGRESSION = "regression"
INTEGRATION = "integration"
VERBS = (INTEGRATION, REGRESSION, GATE)
RUN_ROUTES = "/api/v2/runs"
NGSPICE = "ngspice"
PYTHON = "tools/eda-python"
DECK = "sim/rc.cir"
DECK_FILE = "rc.cir"
PYTEST_KEY = "integration/net"
PYTEST_NODE = "tests/integ/check_net.py::test_the_ground_net_joins_every_ground_pin"
ERC_SCRIPT = "erc/board.py"
PCB = "pcb/controller.kicad_pcb"
_KICAD_TEXT = '(kicad_pcb (version 20241229) (generator "pcbnew"))\n'
CLEAN_BOARD = reported(EUROCARD_PCB_DRC, 0, "Found 0 violations\nFound 0 unconnected items\n")
#: The tools the client itself may call, linked into a PATH that holds no ngspice.
CLIENT_TOOLS = ("git",)

_REPLAYING_SCRIPT = '''"""A SKiDL netlist script stand-in: it writes a committed SKiDL ERC capture
to stderr, as SKiDL's ERC() does, and exits 0."""

import sys

with open({capture!r}, encoding="utf-8") as capture:
    sys.stderr.write(capture.read())
'''


def deck_table():
    return (f'[[eda.ngspice.decks]]\ndeck = "{DECK}"\n'
            "meas = { vmax = { min = 4.9, max = 5.0 } }\n")


def pytest_entry():
    return (f'[targets."{PYTEST_KEY}"]\nframework = "eda-pytest"\n'
            f'paths = ["{PYTEST_NODE}"]\n')


def client_tools_dir(case, prefix):
    """A directory of links to the few tools the client itself may call, and
    never an ngspice."""
    directory = os.path.join(scratch(case, prefix), "client-bin")
    os.makedirs(directory)
    for tool in CLIENT_TOOLS:
        found = shutil.which(tool)
        if found is not None:
            os.symlink(found, os.path.join(directory, tool))
    return directory


class Drive:
    """One client drive: its result and envelope, the board writes it made
    and the interpreter calls it caused."""

    def __init__(self, result, posts, calls):
        self.result = result
        self.axi = envelope(result.stdout)
        self.posts = posts
        self.calls = calls

    def run_route_posts(self):
        return [p for p, _b in self.posts if p.startswith(RUN_ROUTES)]

    def pytest_calls(self):
        return [c for c in self.calls if is_pytest_argv(c["argv"])]

    def diag(self):
        return (f"posts={[p for p, _b in self.posts]!r}; "
                f"calls={[c['argv'][1:] for c in self.calls]!r}; {diagnostics(self.result)}")


class _OnARecordingBoard(unittest.TestCase):
    """One scratch copy per class on its own `RecordingBoard`, with a
    recording interpreter at `PYTHON`."""

    maxDiff = 8000

    @classmethod
    def make_project(cls):
        cls.board = RecordingBoard()
        cls.addClassCleanup(cls.board.close)
        cls.project = EdaProject(cls, board=cls.board)
        cls.project.declare_only_the_board()

    @classmethod
    def drive(cls, python, verb, path):
        """Drive `verb` once with the client's `PATH` set to `path`."""
        env = cls.project.env()
        env["PATH"] = path
        posts_before = len(cls.board.posts())
        calls_before = len(python.calls())
        result = cls.project.drive(verb, env=env)
        return Drive(result, cls.board.posts()[posts_before:], python.calls()[calls_before:])


class NoNgspiceOnTheChildPathIsRefusedTest(_OnARecordingBoard):
    """A project mapping `netlist = "skidl"` (a clean ERC script), `drc =
    "kicad"` (a clean board) and `sim = "ngspice"` (the deck), beside a
    pytest entry; no ngspice on the client's `PATH`: `integration`,
    `regression` and the full gate, each driven once."""

    @classmethod
    def setUpClass(cls):
        cls.make_project()
        cls.python = RecordingInterpreter(cls.project.path(PYTHON))
        cls.script = real_dir(cls.project.write(
            ERC_SCRIPT, _REPLAYING_SCRIPT.format(capture=str(CLEAN))))
        cls.project.write(PCB, _KICAD_TEXT)
        cls.project.write(DECK, deck_text(RC))
        cls.project.declare(
            f'[eda]\npython = "{PYTHON}"\n\n'
            '[eda.traits]\nnetlist = "skidl"\ndrc = "kicad"\nsim = "ngspice"\n\n'
            f"[eda.skidl]\nscripts = [{json.dumps(ERC_SCRIPT)}]\n\n"
            f"[eda.kicad]\npcb = [{json.dumps(PCB)}]\n\n"
            f"{deck_table()}\n{pytest_entry()}")
        tools = scratch(cls, "eda-ngspice-missing-tools-")
        cls.kicad = KicadCliStub(os.path.join(tools, "kicad-bin"),
                                 {cls.project.path(PCB): CLEAN_BOARD})
        # A stub ngspice nowhere on the client's PATH: it must never run.
        cls.unreachable = NgspiceStub(os.path.join(tools, "unreachable-bin"),
                                      {DECK_FILE: Replay(RC)})
        path = os.pathsep.join([cls.kicad.dir,
                                client_tools_dir(cls, "eda-ngspice-missing-client-")])
        cls.drives = {}
        for verb in VERBS:
            kicad_before = len(cls.kicad.calls())
            cls.drives[verb] = cls.drive(cls.python, verb, path)
            cls.drives[verb].kicad = cls.kicad.calls()[kicad_before:]

    def erc_calls(self, drive):
        return [call for call in drive.calls
                if len(call["argv"]) == 2
                and real_dir(os.path.join(call["cwd"], call["argv"][1])) == self.script]

    def assert_refused_naming_ngspice(self, verb):
        drive = self.drives[verb]
        axi = drive.axi or {}
        words = said(axi)
        self.assertIn(NGSPICE, words, f"{verb}'s refusal names ngspice; {drive.diag()}")
        self.assertIn("install", words, f"the refusal hints to install ngspice; {drive.diag()}")
        self.assertIn("bin/", words,
                      f"the refusal hints at the venv's bin/; {drive.diag()}")
        self.assertIs(axi.get("ok"), False, f"{verb} is refused; {drive.diag()}")
        self.assertNotEqual(drive.result.returncode, 0, drive.diag())
        self.assertEqual(drive.run_route_posts(), [],
                         f"no run is opened or filed; {drive.diag()}")
        self.assertEqual(drive.pytest_calls(), [], f"no pytest runs; {drive.diag()}")
        self.assertEqual(self.unreachable.calls(), [],
                         f"the unreachable ngspice never ran; {drive.diag()}")

    def test_integration_is_refused_naming_ngspice_and_posts_nothing(self):
        self.assert_refused_naming_ngspice(INTEGRATION)
        drive = self.drives[INTEGRATION]
        self.assertEqual(drive.posts, [], f"refused before any POST; {drive.diag()}")

    def test_regression_is_refused_naming_ngspice_and_posts_nothing(self):
        self.assert_refused_naming_ngspice(REGRESSION)
        drive = self.drives[REGRESSION]
        self.assertEqual(drive.posts, [], f"refused before any POST; {drive.diag()}")

    def test_the_gate_is_refused_naming_ngspice_and_opens_no_run(self):
        self.assert_refused_naming_ngspice(GATE)

    def test_in_the_gate_the_refusal_comes_after_the_check_and_drc_stages(self):
        drive = self.drives[GATE]
        self.assertIn(NGSPICE, said(drive.axi), f"the gate is refused naming ngspice; {drive.diag()}")
        self.assertEqual(drive.run_route_posts(), [],
                         f"the refusal comes before any suite's run opens; {drive.diag()}")
        self.assertEqual(len(self.erc_calls(drive)), 1,
                         f"the check stage ran the ERC script once first; {drive.diag()}")
        self.assertEqual([(" ".join(call["argv"][:2]), KicadCliStub.checked(call))
                          for call in drive.kicad],
                         [("pcb drc", real_dir(self.project.path(PCB)))],
                         f"the drc stage ran kicad-cli once first; {drive.diag()}")


class AProjectWithNoDeckNeverLooksForNgspiceTest(_OnARecordingBoard):
    """Only the pytest entry, no ngspice anywhere on the client's `PATH`:
    `integration`, `regression` and the full gate, each driven once."""

    @classmethod
    def setUpClass(cls):
        cls.make_project()
        cls.python = RecordingInterpreter(cls.project.path(PYTHON))
        cls.project.declare(f'[eda]\npython = "{PYTHON}"\n\n{pytest_entry()}')
        path = client_tools_dir(cls, "eda-ngspice-no-deck-client-")
        cls.drives = {verb: cls.drive(cls.python, verb, path) for verb in VERBS}

    def test_each_verb_runs_and_passes_with_no_ngspice_on_the_path(self):
        for verb, drive in self.drives.items():
            with self.subTest(verb=verb):
                axi = drive.axi or {}
                self.assertNotIn(NGSPICE, said(axi),
                                 f"nothing is said of ngspice; {drive.diag()}")
                self.assertIs(axi.get("ok"), True, f"{verb} passes; {drive.diag()}")
                self.assertEqual(drive.result.returncode, 0, drive.diag())
                self.assertEqual(len(drive.pytest_calls()), 1,
                                 f"the pytest entry ran once; {drive.diag()}")


class AnNgspiceInTheInterpretersVenvIsTheOneRunTest(_OnARecordingBoard):
    """Only the deck, the declared interpreter in a venv of the copy whose
    `bin/` holds a stub ngspice, and another stub ngspice first on the
    client's own `PATH`: `integration`, driven once."""

    VENV = "tools/venv"
    VENV_PYTHON = "tools/venv/bin/python"

    @classmethod
    def setUpClass(cls):
        cls.make_project()
        Path(cls.project.path(cls.VENV)).mkdir(parents=True, exist_ok=True)
        Path(cls.project.path(cls.VENV), "pyvenv.cfg").write_text(
            "home = /usr/bin\ninclude-system-site-packages = false\n", encoding="utf-8")
        cls.python = RecordingInterpreter(cls.project.path(cls.VENV_PYTHON))
        cls.project.write(DECK, deck_text(RC))
        cls.project.declare(f'[eda]\npython = "{cls.VENV_PYTHON}"\n\n'
                            f'[eda.traits]\nsim = "ngspice"\n\n{deck_table()}')
        cls.in_venv = NgspiceStub(os.path.dirname(cls.project.path(cls.VENV_PYTHON)),
                                  {DECK_FILE: Replay(RC)})
        cls.elsewhere = NgspiceStub(
            os.path.join(scratch(cls, "eda-ngspice-elsewhere-"), "bin"), {DECK_FILE: Replay(RC)})
        env_path = cls.project.env().get("PATH", "")
        cls.result = cls.drive(cls.python, INTEGRATION,
                               os.pathsep.join([cls.elsewhere.dir, env_path]))

    def test_the_venvs_ngspice_runs_the_deck_and_the_one_first_on_the_path_never_runs(self):
        drive = self.result
        where = (f"in_venv={self.in_venv.calls()!r}; elsewhere={self.elsewhere.calls()!r}; "
                 f"{drive.diag()}")
        self.assertEqual(len(self.in_venv.calls_for(DECK_FILE)), 1,
                         f"the venv's ngspice ran the deck once; {where}")
        self.assertEqual(self.elsewhere.calls(), [],
                         f"the ngspice the client's PATH names first never ran; {where}")
        self.assertIs((drive.axi or {}).get("ok"), True, where)
        self.assertEqual(drive.result.returncode, 0, where)


del _OnARecordingBoard

if __name__ == "__main__":
    unittest.main()
