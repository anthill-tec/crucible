"""A tool table's declared `env` reaches only its own tool's runs.

One project maps all three capabilities and declares `[eda.skidl] env` and
`[eda.kicad] env` (each its own name), an `eda-pytest` entry, an `eda-gate`
entry and one `[[eda.perfboard.boards]]` board. One `pre-merge-gate` drive
runs them all: the check stage's SKiDL script, the drc stage's kicad-cli, the
pytest run, the gate script and the perfboard ingest.

- The SKiDL script sees `[eda.skidl] env`'s value and not `[eda.kicad]`'s;
  kicad-cli sees `[eda.kicad] env`'s and not `[eda.skidl]`'s.
- The pytest run, the gate script and the perfboard ingest see neither.

The interpreter is a recording one: for every call it appends the argv it
was given and the watched variables of its own environment (each value, or
null when unset), then `exec`s this suite's interpreter with the checkout's
`crucible_gate` (`packages/crucible-gate/src`, standard library only) first
on `PYTHONPATH`, so the gate script and the perfboard ingest run for real.
kicad-cli is the committed stub (`tests/client/kicad_cli_stub.py`).

The drive spawns the REAL `clients/eda-crucible.py` as an OS subprocess on a
scratch copy of `tests/fixtures/eda-project`, against a `RecordingBoard`.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.eda.integration.test_an_eda_tools_declared_env_stays_out_of_other_runs
"""

import json
import os
import shutil
import sys
import unittest
from pathlib import Path

from tests.client.declaration_schema_harness import toml_value
from tests.client.eda_project_harness import (
    EdaProject,
    diagnostics,
    envelope,
    scratch,
)
from tests.client.kicad_cli_stub import EUROCARD_PCB_DRC, KicadCliStub, reported
from tests.client.live_run_harness import REPO_ROOT, RecordingBoard

GATE = "pre-merge-gate"
#: The checkout's `crucible_gate` source, put first on the child's path.
GATE_SOURCE = REPO_ROOT / "packages" / "crucible-gate" / "src"
PERFBOARD_FIXTURE = REPO_ROOT / "tests" / "fixtures" / "perfboard"

#: The name and value each tool table declares.
SKIDL_NAME = "KICAD8_SYMBOL_DIR"
SKIDL_VALUE = "/opt/declared/kicad/symbols"
KICAD_NAME = "KICAD8_FOOTPRINT_DIR"
KICAD_VALUE = "/opt/declared/kicad/footprints"
WATCHED = (SKIDL_NAME, KICAD_NAME)

ERC_SCRIPT = "erc/board.py"
GATE_SCRIPT = "gates/env_gate.py"
PCB = "pcb/controller.kicad_pcb"
DOCUMENT = "layout/led_board.perf"
RESULTS = "layout/led_board-results"
_KICAD_TEXT = '(kicad_pcb (version 20241229) (generator "pcbnew"))\n'
CLEAN_BOARD = reported(EUROCARD_PCB_DRC, 0, "Found 0 violations\nFound 0 unconnected items\n")
#: The argv that marks each kind of interpreter call, after the interpreter.
PYTEST_ARGV = ["-m", "pytest"]
INGEST_ARGV = ["-m", "crucible_gate.perfboard", "ingest"]

_ERC_SCRIPT = '''"""A SKiDL stand-in: a clean ERC summary."""

import sys

sys.stderr.write("ERC INFO: No errors or warnings found while running ERC.\\n")
'''

_GATE_SCRIPT = '''"""One passing check."""

from crucible_gate import check

check("the gate script ran", True)
'''

_ENV_RECORDING_INTERPRETER = '''#!{real}
import json
import os
import sys

with open({log!r}, "a", encoding="utf-8") as handle:
    handle.write(json.dumps({{
        "argv": sys.argv[1:],
        "env": {{name: os.environ.get(name) for name in {watched!r}}},
    }}) + "\\n")
os.environ["PYTHONPATH"] = os.pathsep.join(
    part for part in ({source!r}, os.environ.get("PYTHONPATH")) if part)
os.execv({real!r}, [{real!r}, *sys.argv[1:]])
'''


def project_tables():
    """All three traits, each tool table, the two `[targets]` entries."""
    skidl_env = toml_value({SKIDL_NAME: SKIDL_VALUE})
    kicad_env = toml_value({KICAD_NAME: KICAD_VALUE})
    return (
        '[eda.traits]\nnetlist = "skidl"\nlayout = "perfboard"\ndrc = "kicad"\n\n'
        f'[eda.skidl]\nscripts = ["{ERC_SCRIPT}"]\nenv = {skidl_env}\n\n'
        f'[eda.kicad]\npcb = ["{PCB}"]\nenv = {kicad_env}\n\n'
        f'[[eda.perfboard.boards]]\ndocument = "{DOCUMENT}"\nresults = "{RESULTS}"\n'
        "height_limit_mm = 21.6\n\n"
        '[targets."unit"]\nframework = "eda-pytest"\npaths = ["tests/unit"]\n\n'
        '[targets."module/env-gate"]\nframework = "eda-gate"\n'
        f'script = "{GATE_SCRIPT}"\n'
        'stream = { codec = "crucible-events", path = "env:CRUCIBLE_STREAM" }\n')


class OnlyTheDeclaringToolsRunsSeeItsEnvTest(unittest.TestCase):
    """One gate drive over every kind of child the eda client spawns."""

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        board = RecordingBoard()
        cls.addClassCleanup(board.close)
        cls.project = EdaProject(cls, board=board)
        cls.project.declare_only_the_board()
        cls.project.write(ERC_SCRIPT, _ERC_SCRIPT)
        cls.erc_script = os.path.realpath(cls.project.path(ERC_SCRIPT))
        cls.project.write(GATE_SCRIPT, _GATE_SCRIPT)
        cls.gate_script = os.path.realpath(cls.project.path(GATE_SCRIPT))
        cls.project.write(PCB, _KICAD_TEXT)
        Path(cls.project.path(DOCUMENT)).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(PERFBOARD_FIXTURE / "led_board.perf", cls.project.path(DOCUMENT))
        shutil.copytree(PERFBOARD_FIXTURE / "led_board-results", cls.project.path(RESULTS))
        cls.project.declare(project_tables())
        root = scratch(cls, "eda-tool-env-scope-")
        cls.python = os.path.join(root, "bin", "python")
        cls.log = f"{cls.python}.calls.jsonl"
        Path(cls.python).parent.mkdir(parents=True)
        Path(cls.python).write_text(_ENV_RECORDING_INTERPRETER.format(
            real=sys.executable, log=cls.log, watched=WATCHED, source=str(GATE_SOURCE)),
            encoding="utf-8")
        os.chmod(cls.python, 0o700)
        cls.kicad = KicadCliStub(os.path.join(root, "kicad-bin"),
                                 {cls.project.path(PCB): CLEAN_BOARD}, recorded=WATCHED)
        env = cls.project.env()
        for name in WATCHED:
            env.pop(name, None)
        env["PATH"] = os.pathsep.join([cls.kicad.dir, env.get("PATH", "")])
        cls.result = cls.project.drive(GATE, python=cls.python, env=env)

    # ── what each child was given ─────────────────────────────────────────
    def calls(self):
        if not os.path.exists(self.log):
            return []
        with open(self.log, encoding="utf-8") as handle:
            return [json.loads(line) for line in handle if line.strip()]

    def where(self):
        return f"calls={self.calls()!r}; {diagnostics(self.result)}"

    def one_call(self, what, matches):
        """The env of the one interpreter call `matches` picks."""
        found = [c for c in self.calls() if matches(c["argv"])]
        self.assertEqual(len(found), 1, f"{what} ran once; {self.where()}")
        return found[0]["env"]

    def names_script(self, script):
        return lambda argv: any(os.path.realpath(a) == script for a in argv
                                if not a.startswith("-"))

    def assert_sees_neither(self, what, env):
        self.assertEqual(env, {SKIDL_NAME: None, KICAD_NAME: None},
                         f"{what} sees no declared value; {self.where()}")

    # ── the tests ──────────────────────────────────────────────────────────
    def test_the_gate_ran_each_declared_entry_as_a_suite(self):
        axi = envelope(self.result.stdout) or {}
        suites = {str(row.get("suite")) for row in axi.get("suites") or []
                  if isinstance(row, dict)}
        self.assertEqual(suites, {"unit", "module/env-gate", "module/layout/led_board"},
                         f"past both stages, every entry ran; {self.where()}")

    def test_the_skidl_script_sees_only_the_skidl_tables_value(self):
        env = self.one_call("the SKiDL script", self.names_script(self.erc_script))
        self.assertEqual(env, {SKIDL_NAME: SKIDL_VALUE, KICAD_NAME: None}, self.where())

    def test_kicad_cli_sees_only_the_kicad_tables_value(self):
        calls = self.kicad.calls()
        self.assertEqual(len(calls), 1, f"kicad-cli ran once; {self.where()}")
        self.assertEqual(calls[0]["env"] if calls else None,
                         {SKIDL_NAME: None, KICAD_NAME: KICAD_VALUE}, self.where())

    def test_the_pytest_run_sees_no_declared_value(self):
        env = self.one_call("the pytest run", lambda argv: argv[:2] == PYTEST_ARGV)
        self.assert_sees_neither("the pytest run", env)

    def test_the_gate_script_sees_no_declared_value(self):
        env = self.one_call("the gate script", self.names_script(self.gate_script))
        self.assert_sees_neither("the gate script", env)

    def test_the_perfboard_ingest_sees_no_declared_value(self):
        env = self.one_call("the perfboard ingest",
                            lambda argv: argv[:len(INGEST_ARGV)] == INGEST_ARGV)
        self.assert_sees_neither("the perfboard ingest", env)


if __name__ == "__main__":
    unittest.main()
