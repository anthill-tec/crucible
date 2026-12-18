"""An eda child's tools come from its interpreter's venv first.

When the interpreter sits in a venv -- its unresolved directory's parent
holds `pyvenv.cfg` -- every eda child the client spawns with it runs with
that `bin/` first on `PATH`, the client's own `PATH` after it: a gate script,
a pytest entry's run and the pytest probe before it, a SKiDL script under
`check`. An interpreter that sits in no venv leaves `PATH` exactly as the
client had it. Both hold under `--hermetic`.

The proof is a gate script that resolves (`shutil.which`) and runs a tool
present both in the interpreter's venv `bin/` and in a directory the
client's `PATH` names first:

* with a REAL venv's interpreter (a venv built `--without-pip`, the gate
  wheel installed into it by `uv`, its `bin/python` a symlink into another
  interpreter, so only its unresolved directory is the venv's) the script
  runs the venv's copy;
* with an interpreter that sits in no venv -- an executable of its own in a
  `bin/` that holds a third copy of the tool, exec'ing the gate venv's
  interpreter -- the script runs the copy the client's `PATH` names first,
  never the one beside the interpreter.

Every other child is shown through a PATH-RECORDING interpreter: an
executable script that logs each call's argv and `PATH`, then hands the
call to this suite's own interpreter (which has pytest). Laid down in a
directory whose parent holds a `pyvenv.cfg`, it sits in a venv; laid down
without one, it does not.

Every drive spawns the REAL `clients/eda-crucible.py` as an OS subprocess on
a scratch copy of `tests/fixtures/eda-project`, against a `RecordingBoard`.
A `--hermetic` drive declares its board's own port as `[hermetic]
default_board_port`. A missing `uv` FAILS the gate-script tests, naming it.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.eda.integration.test_an_eda_childs_tools_come_from_its_interpreters_venv_first
"""

import collections
import json
import os
import sys
import unittest
from pathlib import Path
from urllib.parse import urlparse

from tests.client.eda_gate_interpreter import build_gate_wheel, gate_python
from tests.client.eda_project_harness import (
    PROBE_ARGV,
    EdaProject,
    diagnostics,
    envelope,
    is_pytest_argv,
    scratch,
    skidl_tables,
)
from tests.client.live_run_harness import RecordingBoard

HERMETIC = "--hermetic"
#: The file whose presence in an interpreter's grandparent directory makes
#: that directory its venv.
VENV_MARKER = "pyvenv.cfg"
RUN_START = "/api/v2/runs/start"

#: The tool a gate script resolves, and what each copy of it prints.
TOOL = "eda-venv-first-tool"
FROM_THE_VENV = "venv-bin"
FROM_THE_CLIENTS_PATH = "client-path"
FROM_BESIDE_THE_INTERPRETER = "beside-interpreter"

GATE_FRAMEWORK = "eda-gate"
GATE_STREAM = '{ codec = "crucible-events", path = "env:CRUCIBLE_STREAM" }'
GATE_KEY = "integration/tool"
GATE_SCRIPT = "gates/tool_gate.py"
#: What the gate script writes beside itself.
TOOL_RECORD = "tool-record.json"
TOOL_GATE = f'''"""Records the tool it resolves and runs, and the PATH it was given."""

import json
import os
import shutil
import subprocess
from pathlib import Path

found = shutil.which({TOOL!r})
ran = (subprocess.run([{TOOL!r}], capture_output=True, text=True, check=False).stdout.strip()
       if found else None)
Path(__file__).resolve().parent.joinpath({TOOL_RECORD!r}).write_text(json.dumps({{
    "which": found, "ran": ran, "path": os.environ.get("PATH"),
}}))

from crucible_gate import check  # noqa: E402

check("tool-resolved", found is not None)
'''

#: One SKiDL script whose ERC is clean, relative to the project dir.
SKIDL_SCRIPT = "erc/board.py"
CLEAN_SKIDL_SCRIPT = ('import sys\n'
                      'sys.stderr.write("ERC INFO: No errors or warnings found '
                      'while running ERC.\\n")\n')

_PATH_RECORDING_INTERPRETER = '''#!{real}
import json
import os
import sys

with open({log!r}, "a", encoding="utf-8") as handle:
    handle.write(json.dumps({{"argv": sys.argv[1:], "path": os.environ.get("PATH")}}) + "\\n")
os.execv({real!r}, [{real!r}, *sys.argv[1:]])
'''


def gate_entry(key, script):
    """An `eda-gate` entry's TOML under `key`, naming `script`."""
    return (f'[targets."{key}"]\nframework = "{GATE_FRAMEWORK}"\n'
            f'script = "{script}"\nstream = {GATE_STREAM}\n')


def write_tool(directory, prints):
    """An executable copy of `TOOL` in `directory` that prints `prints`."""
    path = Path(directory, TOOL)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"#!/bin/sh\necho {prints}\n", encoding="utf-8")
    os.chmod(path, 0o700)
    return str(path)


def declare_hermetic_port(project):
    """Declare `project`'s board's own port as its hermetic board port."""
    port = urlparse(project.board.url).port
    project.declare(f"[hermetic]\ndefault_board_port = {port}")


class PathRecordingInterpreter:
    """An executable at `<root>/bin/python` logging each call's argv (after
    the interpreter) and `PATH`, then exec'ing this suite's interpreter. With
    `in_venv`, `<root>` holds a `pyvenv.cfg`, so it sits in a venv."""

    def __init__(self, root, in_venv):
        self.bin = os.path.join(root, "bin")
        self.path = os.path.join(self.bin, "python")
        self.log = f"{self.path}.calls.jsonl"
        Path(self.bin).mkdir(parents=True, exist_ok=True)
        Path(self.path).write_text(_PATH_RECORDING_INTERPRETER.format(
            real=sys.executable, log=self.log), encoding="utf-8")
        os.chmod(self.path, 0o700)
        if in_venv:
            Path(root, VENV_MARKER).write_text(
                f"home = {os.path.dirname(sys.executable)}\n"
                f"include-system-site-packages = false\n", encoding="utf-8")

    def calls(self):
        if not os.path.exists(self.log):
            return []
        with open(self.log, encoding="utf-8") as handle:
            return [json.loads(line) for line in handle if line.strip()]


#: One gate drive: its project, the client's result, and the `PATH` the
#: client was handed.
GateDrive = collections.namedtuple("GateDrive", ("project", "result", "client_path"))


class AGateScriptResolvesItsToolFromTheInterpretersVenvFirstTest(unittest.TestCase):
    """`integration` over one gate entry, driven once per interpreter, plain
    and under `--hermetic`: the gate venv's own interpreter, and one that
    sits in no venv. The client's `PATH` names a copy of the tool first."""

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        cls.venv_python = gate_python(cls, build_gate_wheel(scratch(cls, "eda-venv-first-wheel-")))
        cls.venv_bin = os.path.dirname(cls.venv_python)
        if not Path(cls.venv_bin).parent.joinpath(VENV_MARKER).is_file():
            raise RuntimeError(f"fixture broken: {cls.venv_python} sits in no venv")
        if not os.path.islink(cls.venv_python):
            raise RuntimeError(f"fixture broken: {cls.venv_python} is not a symlink, so its "
                               f"unresolved directory is not what this module shows")
        write_tool(cls.venv_bin, FROM_THE_VENV)
        cls.elsewhere = scratch(cls, "eda-venv-first-elsewhere-")
        write_tool(cls.elsewhere, FROM_THE_CLIENTS_PATH)
        plain_root = scratch(cls, "eda-venv-first-plain-")
        cls.plain_bin = os.path.join(plain_root, "bin")
        cls.plain_python = os.path.join(cls.plain_bin, "python")
        Path(cls.plain_bin).mkdir(parents=True)
        Path(cls.plain_python).write_text(
            f'#!/bin/sh\nexec "{cls.venv_python}" "$@"\n', encoding="utf-8")
        os.chmod(cls.plain_python, 0o700)
        write_tool(cls.plain_bin, FROM_BESIDE_THE_INTERPRETER)
        cls.drives = {
            "venv": cls.drive(cls.venv_python, hermetic=False),
            "venv-hermetic": cls.drive(cls.venv_python, hermetic=True),
            "plain": cls.drive(cls.plain_python, hermetic=False),
            "plain-hermetic": cls.drive(cls.plain_python, hermetic=True),
        }

    @classmethod
    def drive(cls, python, hermetic):
        """Drive `integration` over the one gate entry with `python`, the
        client's `PATH` naming `cls.elsewhere` first."""
        board = RecordingBoard()
        cls.addClassCleanup(board.close)
        project = EdaProject(cls, board=board)
        project.declare_only_the_board()
        project.write(GATE_SCRIPT, TOOL_GATE)
        project.declare(gate_entry(GATE_KEY, GATE_SCRIPT))
        argv = ()
        if hermetic:
            declare_hermetic_port(project)
            argv = (HERMETIC,)
        client_path = os.pathsep.join([cls.elsewhere, project.env()["PATH"]])
        result = project.drive("integration", *argv, python=python,
                               env=project.env(PATH=client_path))
        return GateDrive(project, result, client_path)

    def record(self, name):
        """What the gate script of drive `name` recorded, once the drive is
        shown to have run it as one passing run."""
        drive = self.drives[name]
        where = f"{name}; {diagnostics(drive.result)}"
        record = Path(drive.project.path(GATE_SCRIPT)).parent / TOOL_RECORD
        if not record.is_file():
            self.fail(f"the gate script never ran: it records {TOOL_RECORD} beside itself; {where}")
        self.assertEqual(drive.result.returncode, 0, f"the gate run passes; {where}")
        axi = envelope(drive.result.stdout)
        self.assertIsNotNone(axi, f"one TOON envelope on stdout; {where}")
        self.assertIs((axi or {}).get("ok"), True, where)
        starts = [path for path, _body in drive.project.posts() if path == RUN_START]
        self.assertEqual(len(starts), 1, f"exactly one run is opened; {where}")
        return drive, json.loads(record.read_text(encoding="utf-8"))

    # ── a venv interpreter: its bin/ first ─────────────────────────────────
    def assert_ran_the_venvs_tool(self, name):
        drive, seen = self.record(name)
        where = f"seen={seen!r}; {diagnostics(drive.result)}"
        self.assertEqual(seen["which"], os.path.join(self.venv_bin, TOOL),
                         f"the tool resolves to the venv's copy, not the one the client's "
                         f"PATH names first ({self.elsewhere}); {where}")
        self.assertEqual(seen["ran"], FROM_THE_VENV, f"the venv's copy is the one run; {where}")

    def assert_venv_bin_then_the_clients_path(self, name):
        drive, seen = self.record(name)
        where = f"seen={seen!r}; {diagnostics(drive.result)}"
        self.assertEqual((seen["path"] or "").split(os.pathsep),
                         [self.venv_bin, *drive.client_path.split(os.pathsep)],
                         f"PATH is the venv's unresolved bin/, then the client's PATH; {where}")

    def test_a_venv_interpreters_gate_script_runs_the_venvs_tool_over_the_clients_path(self):
        self.assert_ran_the_venvs_tool("venv")

    def test_a_venv_interpreters_gate_script_has_the_venv_bin_first_then_the_clients_path(self):
        self.assert_venv_bin_then_the_clients_path("venv")

    def test_under_hermetic_a_venv_interpreters_gate_script_still_runs_the_venvs_tool(self):
        self.assert_ran_the_venvs_tool("venv-hermetic")

    def test_under_hermetic_a_venv_interpreters_gate_script_still_has_the_venv_bin_first(self):
        self.assert_venv_bin_then_the_clients_path("venv-hermetic")

    # ── an interpreter in no venv: PATH as the client had it ───────────────
    def assert_path_left_as_the_client_had_it(self, name):
        drive, seen = self.record(name)
        where = f"seen={seen!r}; {diagnostics(drive.result)}"
        self.assertEqual(seen["path"], drive.client_path,
                         f"PATH is exactly the client's; {where}")
        self.assertEqual(seen["which"], os.path.join(self.elsewhere, TOOL),
                         f"the tool resolves to the copy the client's PATH names first, never "
                         f"the one beside the interpreter ({self.plain_bin}); {where}")
        self.assertEqual(seen["ran"], FROM_THE_CLIENTS_PATH, where)

    def test_an_interpreter_in_no_venv_leaves_the_gate_scripts_path_as_the_client_had_it(self):
        self.assert_path_left_as_the_client_had_it("plain")

    def test_under_hermetic_an_interpreter_in_no_venv_still_leaves_path_as_it_is(self):
        self.assert_path_left_as_the_client_had_it("plain-hermetic")


class EveryOtherEdaChildOfAVenvInterpreterHasItsBinFirstTest(unittest.TestCase):
    """A PATH-recording interpreter, in a venv or in none, driving `unit`
    (the pytest probe, then the unit entry's pytest run) or `check` (one
    SKiDL script)."""

    maxDiff = 8000

    def setUp(self):
        self.project = EdaProject(self)
        self.client_path = self.project.env()["PATH"]

    def interpreter(self, in_venv):
        return PathRecordingInterpreter(scratch(self, "eda-venv-first-recording-"), in_venv)

    def drive(self, verb, python):
        result = self.project.drive(verb, python=python.path,
                                    env=self.project.env(PATH=self.client_path))
        self.assertEqual(result.returncode, 0,
                         f"{verb} passes; calls={python.calls()!r} {diagnostics(result)}")
        return result

    def pytest_probe_and_run(self, python, result):
        """The one pytest probe and the one pytest run `unit` spawned."""
        calls = python.calls()
        where = f"calls={calls!r} {diagnostics(result)}"
        probes = [c for c in calls if c["argv"] == PROBE_ARGV]
        runs = [c for c in calls if is_pytest_argv(c["argv"])]
        self.assertEqual(len(probes), 1, f"pytest is probed once; {where}")
        self.assertEqual(len(runs), 1, f"the unit entry runs as one pytest; {where}")
        return [*probes, *runs], where

    def test_the_pytest_probe_and_the_pytest_run_have_the_venv_bin_first(self):
        python = self.interpreter(in_venv=True)
        result = self.drive("unit", python)
        children, where = self.pytest_probe_and_run(python, result)
        for child in children:
            self.assertEqual((child["path"] or "").split(os.pathsep),
                             [python.bin, *self.client_path.split(os.pathsep)],
                             f"{child['argv']!r} runs with the venv's bin/ first, then the "
                             f"client's PATH; {where}")

    def test_with_an_interpreter_in_no_venv_the_pytest_probe_and_run_keep_the_clients_path(self):
        python = self.interpreter(in_venv=False)
        result = self.drive("unit", python)
        children, where = self.pytest_probe_and_run(python, result)
        for child in children:
            self.assertEqual(child["path"], self.client_path,
                             f"{child['argv']!r} runs with exactly the client's PATH; {where}")

    def test_a_skidl_script_under_check_has_the_venv_bin_first(self):
        script = self.project.write(SKIDL_SCRIPT, CLEAN_SKIDL_SCRIPT)
        self.project.declare(skidl_tables(SKIDL_SCRIPT))
        python = self.interpreter(in_venv=True)
        result = self.drive("check", python)
        calls = python.calls()
        where = f"calls={calls!r} {diagnostics(result)}"
        runs = [c for c in calls if c["argv"] == [script]]
        self.assertEqual(len(runs), 1, f"the SKiDL script runs once; {where}")
        self.assertEqual((runs[0]["path"] or "").split(os.pathsep),
                         [python.bin, *self.client_path.split(os.pathsep)],
                         f"the SKiDL script runs with the venv's bin/ first, then the "
                         f"client's PATH; {where}")


if __name__ == "__main__":
    unittest.main()
