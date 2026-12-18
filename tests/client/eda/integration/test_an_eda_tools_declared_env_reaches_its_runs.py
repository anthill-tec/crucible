"""A tool table's declared `env` reaches every run of its own tool, hermetic
or not, and wins over the caller's own value.

- `[eda.skidl] env = { KICAD8_SYMBOL_DIR = "<dir>" }`: the SKiDL script
  `check` runs, and the one the gate's check stage runs (with and without
  `--hermetic`), is given that value. `check` itself takes no `--hermetic`.
- `[eda.kicad] env`: kicad-cli under `drc` and under the gate's drc stage,
  each with and without `--hermetic`, is given the declared value.
- A declared value wins over the same name set in the client's own
  environment.
- A value is literal: one holding `~`, `$HOME` or a relative path reaches the
  run unchanged (never expanded, never resolved against the project dir), and
  an empty string reaches it as set and empty.
- A protected name is refused at the declaration read: `check` and `drc`
  exit non-zero with one refusal envelope naming the file, the table and the
  name, before anything is posted and before any tool is spawned.

The SKiDL script is a fixture, not SKiDL: it appends the watched variables it
was given (each value, or null when unset) as one JSON line beside itself,
then prints a clean SKiDL ERC summary. kicad-cli is the committed stub
(`tests/client/kicad_cli_stub.py`), recording the same variables.

Every drive spawns the REAL `clients/eda-crucible.py` as an OS subprocess on
a scratch copy of `tests/fixtures/eda-project` that declares no `[targets]`
entry, against a `RecordingBoard`. The project declares `[hermetic]
default_board_port` as its board's own port.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.eda.integration.test_an_eda_tools_declared_env_reaches_its_runs
"""

import json
import os
import unittest
from pathlib import Path
from urllib.parse import urlparse

from tests.client.declaration_schema_harness import toml_value
from tests.client.eda_project_harness import (
    EdaProject,
    RecordingInterpreter,
    diagnostics,
    envelope,
    said,
    scratch,
)
from tests.client.kicad_cli_stub import EUROCARD_PCB_DRC, KicadCliStub, reported

GATE = "pre-merge-gate"
CHECK = "check"
DRC = "drc"
HERMETIC = "--hermetic"
#: The `DOCKER_HOST` every hermetic run's child is handed: proof a run went
#: through the wrap.
HERMETIC_DOCKER_HOST = "unix:///nonexistent"

#: The one ERC script a netlist project declares, relative to the project dir.
ERC_SCRIPT = "erc/board.py"
#: The file the ERC script appends what it was given to, beside itself.
ERC_RECORD = "erc-env.jsonl"
#: The one KiCad board a drc project declares, relative to the project dir.
PCB = "pcb/controller.kicad_pcb"
_KICAD_TEXT = '(kicad_pcb (version 20241229) (generator "pcbnew"))\n'
#: `EuroCard160mmX100mm`'s board: clean, exit 0.
CLEAN_BOARD = reported(EUROCARD_PCB_DRC, 0, "Found 0 violations\nFound 0 unconnected items\n")

#: The variable SKiDL resolves KiCad's standard symbols through, and the
#: directory a project declares for it.
SYMBOL_DIR = "KICAD8_SYMBOL_DIR"
DECLARED_SYMBOLS = "/opt/declared/kicad/symbols"
#: What the caller's own environment holds for the same name.
CALLER_SYMBOLS = "/opt/caller/kicad/symbols"
#: Literal values: each must arrive exactly as declared.
LITERAL_VALUES = {
    "SYMBOLS_UNDER_TILDE": "~/kicad/symbols",
    "SYMBOLS_UNDER_HOME_VAR": "$HOME/kicad/symbols",
    "SYMBOLS_RELATIVE": "kicad/symbols",
    "SYMBOLS_EMPTY": "",
}
#: Every variable a run records.
WATCHED = (SYMBOL_DIR, *LITERAL_VALUES, "HOME", "DOCKER_HOST")

_WITNESS_SCRIPT = '''"""An ERC script that appends, beside itself, each watched variable it was
given (its value, or null when unset) as one JSON line, then prints a clean
SKiDL ERC summary."""

import json
import os
import sys
from pathlib import Path

WATCHED = {watched!r}
with open(Path(__file__).with_name({record!r}), "a", encoding="utf-8") as handle:
    handle.write(json.dumps({{name: os.environ.get(name) for name in WATCHED}}) + "\\n")
sys.stderr.write("ERC INFO: No errors or warnings found while running ERC.\\n")
'''


def skidl_tables(env):
    """`netlist = "skidl"`, `[eda.skidl]` naming the ERC script and `env`."""
    return ('[eda.traits]\nnetlist = "skidl"\n\n[eda.skidl]\n'
            f'scripts = [{json.dumps(ERC_SCRIPT)}]\nenv = {toml_value(env)}\n')


def kicad_tables(env):
    """`drc = "kicad"`, `[eda.kicad]` naming the board and `env`."""
    return ('[eda.traits]\ndrc = "kicad"\n\n[eda.kicad]\n'
            f'pcb = [{json.dumps(PCB)}]\nenv = {toml_value(env)}\n')


class _DeclaredEnvProject(unittest.TestCase):
    """One scratch copy per test, naming its board as the hermetic board
    port; the caller's environment holds none of the watched names but what a
    test sets."""

    maxDiff = 8000

    def setUp(self):
        self.project = EdaProject(self)
        self.project.declare_only_the_board()
        port = urlparse(self.project.board.url).port
        self.project.declare(f"[hermetic]\ndefault_board_port = {port}")
        self.root = scratch(self, "eda-tool-env-")
        self.outer_home = os.path.join(self.root, "outer-home")
        os.makedirs(self.outer_home)

    def client_env(self, **extra):
        env = self.project.env(HOME=self.outer_home)
        for name in WATCHED:
            if name != "HOME":
                env.pop(name, None)
        env.update(extra)
        return env

    def the_envelope(self, result, verb):
        axi = envelope(result.stdout)
        if axi is None:
            self.fail(f"stdout must be one AXI envelope; {diagnostics(result)}")
        self.assertEqual(axi.get("verb"), verb, diagnostics(result))
        return axi

    def assert_passed(self, result, verb):
        axi = self.the_envelope(result, verb)
        self.assertIs(axi.get("ok"), True, f"the run passes; {diagnostics(result)}")
        self.assertEqual(result.returncode, 0, diagnostics(result))


class _SkidlProject(_DeclaredEnvProject):
    """A netlist-only project whose ERC script is the witness."""

    ENV = {SYMBOL_DIR: DECLARED_SYMBOLS}

    def setUp(self):
        super().setUp()
        self.script = Path(self.project.write(
            ERC_SCRIPT, _WITNESS_SCRIPT.format(watched=WATCHED, record=ERC_RECORD)))
        self.record = self.script.with_name(ERC_RECORD)
        self.project.declare(skidl_tables(self.ENV))
        self.python = RecordingInterpreter(Path(self.root, "bin", "python"))

    def seen(self, verb, *argv, env=None):
        """Drive `verb` with `argv`, which must pass, and answer what the one
        ERC script run was given."""
        self.record.unlink(missing_ok=True)
        result = self.project.drive(verb, *argv, python=self.python.path,
                                    env=env if env is not None else self.client_env())
        self.assert_passed(result, verb)
        lines = (self.record.read_text(encoding="utf-8").splitlines()
                 if self.record.is_file() else [])
        self.assertEqual(len(lines), 1, f"the ERC script ran once; {diagnostics(result)}")
        return json.loads(lines[0]), result


class TheSkidlScriptSeesItsDeclaredEnvTest(_SkidlProject):
    """`[eda.skidl] env = { KICAD8_SYMBOL_DIR = <dir> }` under `check` and the
    gate's check stage, plain and hermetic."""

    def assert_declared(self, seen, result):
        self.assertEqual(seen.get(SYMBOL_DIR), DECLARED_SYMBOLS,
                         f"the ERC script is given the declared value; seen={seen!r}; "
                         f"{diagnostics(result)}")

    def test_check_runs_the_script_with_the_declared_value(self):
        seen, result = self.seen(CHECK)
        self.assert_declared(seen, result)
        self.assertEqual(os.path.realpath(seen.get("HOME") or ""),
                         os.path.realpath(self.outer_home),
                         f"check runs the script outside the wrap; seen={seen!r}")

    def test_the_gates_check_stage_runs_the_script_with_the_declared_value(self):
        seen, result = self.seen(GATE)
        self.assert_declared(seen, result)
        self.assertIsNone(seen.get("DOCKER_HOST"), f"no wrap without --hermetic; {seen!r}")

    def test_the_hermetic_gates_check_stage_runs_the_script_with_the_declared_value(self):
        seen, result = self.seen(GATE, HERMETIC)
        self.assertEqual(seen.get("DOCKER_HOST"), HERMETIC_DOCKER_HOST,
                         f"the script ran inside the wrap; seen={seen!r}")
        self.assert_declared(seen, result)

    def test_the_declared_value_wins_over_the_callers_own_under_check(self):
        seen, result = self.seen(CHECK, env=self.client_env(**{SYMBOL_DIR: CALLER_SYMBOLS}))
        self.assert_declared(seen, result)

    def test_the_declared_value_wins_over_the_callers_own_under_the_gates_check_stage(self):
        seen, result = self.seen(GATE, env=self.client_env(**{SYMBOL_DIR: CALLER_SYMBOLS}))
        self.assertIsNone(seen.get("DOCKER_HOST"), f"no wrap without --hermetic; {seen!r}")
        self.assert_declared(seen, result)

    def test_the_declared_value_wins_over_the_callers_own_under_the_hermetic_gate(self):
        seen, result = self.seen(GATE, HERMETIC,
                                 env=self.client_env(**{SYMBOL_DIR: CALLER_SYMBOLS}))
        self.assertEqual(seen.get("DOCKER_HOST"), HERMETIC_DOCKER_HOST, f"{seen!r}")
        self.assert_declared(seen, result)


class TheSkidlScriptSeesLiteralValuesTest(_SkidlProject):
    """Values holding `~`, `$HOME`, a relative path, and an empty string."""

    ENV = dict(LITERAL_VALUES)

    def assert_literal(self, seen, result):
        for name, value in LITERAL_VALUES.items():
            with self.subTest(name=name):
                self.assertEqual(seen.get(name), value,
                                 f"{name} arrives exactly as declared; seen={seen!r}; "
                                 f"{diagnostics(result)}")

    def test_check_hands_each_value_over_unchanged(self):
        self.assert_literal(*self.seen(CHECK))

    def test_the_hermetic_gate_hands_each_value_over_unchanged(self):
        seen, result = self.seen(GATE, HERMETIC)
        self.assertEqual(seen.get("DOCKER_HOST"), HERMETIC_DOCKER_HOST, f"{seen!r}")
        self.assert_literal(seen, result)


class _KicadProject(_DeclaredEnvProject):
    """A drc-only project over a clean board; the stub kicad-cli records the
    watched variables."""

    ENV = {SYMBOL_DIR: DECLARED_SYMBOLS}

    def setUp(self):
        super().setUp()
        self.project.write(PCB, _KICAD_TEXT)
        self.project.declare(kicad_tables(self.ENV))
        self.kicad = KicadCliStub(os.path.join(self.root, "kicad-bin"),
                                  {self.project.path(PCB): CLEAN_BOARD}, recorded=WATCHED)

    def seen(self, verb, *argv, **extra):
        """Drive `verb` with `argv`, which must pass, the stub first on the
        client's PATH, and answer what the one kicad-cli call was given."""
        env = self.client_env(**extra)
        env["PATH"] = os.pathsep.join([self.kicad.dir, env.get("PATH", "")])
        before = len(self.kicad.calls())
        result = self.project.drive(verb, *argv, env=env)
        self.assert_passed(result, verb)
        calls = self.kicad.calls()[before:]
        self.assertEqual(len(calls), 1, f"kicad-cli ran once; {diagnostics(result)}")
        return calls[0]["env"], result


class KicadCliSeesItsDeclaredEnvTest(_KicadProject):
    """`[eda.kicad] env` under `drc` and the gate's drc stage, plain and
    hermetic."""

    def assert_declared(self, seen, result):
        self.assertEqual(seen.get(SYMBOL_DIR), DECLARED_SYMBOLS,
                         f"kicad-cli is given the declared value; seen={seen!r}; "
                         f"{diagnostics(result)}")

    def test_drc_runs_kicad_cli_with_the_declared_value(self):
        seen, result = self.seen(DRC)
        self.assertIsNone(seen.get("DOCKER_HOST"), f"{seen!r}")
        self.assert_declared(seen, result)

    def test_a_hermetic_drc_runs_kicad_cli_with_the_declared_value(self):
        seen, result = self.seen(DRC, HERMETIC)
        self.assertEqual(seen.get("DOCKER_HOST"), HERMETIC_DOCKER_HOST, f"{seen!r}")
        self.assert_declared(seen, result)

    def test_the_gates_drc_stage_runs_kicad_cli_with_the_declared_value(self):
        seen, result = self.seen(GATE)
        self.assertIsNone(seen.get("DOCKER_HOST"), f"{seen!r}")
        self.assert_declared(seen, result)

    def test_the_hermetic_gates_drc_stage_runs_kicad_cli_with_the_declared_value(self):
        seen, result = self.seen(GATE, HERMETIC)
        self.assertEqual(seen.get("DOCKER_HOST"), HERMETIC_DOCKER_HOST, f"{seen!r}")
        self.assert_declared(seen, result)

    def test_the_declared_value_wins_over_the_callers_own_under_drc(self):
        seen, result = self.seen(DRC, **{SYMBOL_DIR: CALLER_SYMBOLS})
        self.assert_declared(seen, result)

    def test_the_declared_value_wins_over_the_callers_own_under_the_gates_drc_stage(self):
        seen, result = self.seen(GATE, **{SYMBOL_DIR: CALLER_SYMBOLS})
        self.assertIsNone(seen.get("DOCKER_HOST"), f"no wrap without --hermetic; {seen!r}")
        self.assert_declared(seen, result)

    def test_the_declared_value_wins_over_the_callers_own_under_a_hermetic_drc(self):
        seen, result = self.seen(DRC, HERMETIC, **{SYMBOL_DIR: CALLER_SYMBOLS})
        self.assert_declared(seen, result)


class KicadCliSeesLiteralValuesTest(_KicadProject):
    """Values holding `~`, `$HOME`, a relative path, and an empty string."""

    ENV = dict(LITERAL_VALUES)

    def assert_literal(self, seen, result):
        for name, value in LITERAL_VALUES.items():
            with self.subTest(name=name):
                self.assertEqual(seen.get(name), value,
                                 f"{name} arrives exactly as declared; seen={seen!r}; "
                                 f"{diagnostics(result)}")

    def test_drc_hands_each_value_over_unchanged(self):
        self.assert_literal(*self.seen(DRC))

    def test_a_hermetic_drc_hands_each_value_over_unchanged(self):
        seen, result = self.seen(DRC, HERMETIC)
        self.assertEqual(seen.get("DOCKER_HOST"), HERMETIC_DOCKER_HOST, f"{seen!r}")
        self.assert_literal(seen, result)


class AProtectedNameIsRefusedBeforeAnythingRunsTest(_DeclaredEnvProject):
    """`check` over `[eda.skidl] env = { PATH = … }` and `drc` over
    `[eda.kicad] env = { LD_PRELOAD = … }`: each exits non-zero with one
    refusal envelope naming the file, the table and the name; nothing is
    posted and no tool is spawned."""

    def assert_refused(self, result, verb, table, name, posts_before):
        where = diagnostics(result)
        self.assertNotEqual(result.returncode, 0, where)
        axi = self.the_envelope(result, verb)
        self.assertIs(axi.get("ok"), False, where)
        words = said(axi).replace("`", "")
        self.assertIn(self.project.toml, words, f"the refusal names the file; {where}")
        self.assertIn(f"{table} env", words, f"the refusal names the table and key; {where}")
        self.assertIn(name, words.replace(self.project.toml, ""),
                      f"the refusal names the protected name; {where}")
        self.assertEqual(self.project.posts()[posts_before:], [],
                         f"nothing is posted; {where}")

    def test_check_refuses_a_protected_skidl_name_before_running_the_script(self):
        script = Path(self.project.write(
            ERC_SCRIPT, _WITNESS_SCRIPT.format(watched=WATCHED, record=ERC_RECORD)))
        self.project.declare(skidl_tables({"PATH": "/opt/kicad/bin"}))
        python = RecordingInterpreter(Path(self.root, "bin", "python"))
        before = len(self.project.posts())
        result = self.project.drive(CHECK, python=python.path, env=self.client_env())
        self.assert_refused(result, CHECK, "[eda.skidl]", "PATH", before)
        self.assertEqual(python.calls(), [], "no interpreter is spawned")
        self.assertFalse(script.with_name(ERC_RECORD).exists(), "the script never ran")

    def test_drc_refuses_a_protected_kicad_name_before_running_kicad_cli(self):
        self.project.write(PCB, _KICAD_TEXT)
        self.project.declare(kicad_tables({"LD_PRELOAD": "/opt/kicad/lib/shim.so"}))
        kicad = KicadCliStub(os.path.join(self.root, "kicad-bin"),
                             {self.project.path(PCB): CLEAN_BOARD}, recorded=WATCHED)
        env = self.client_env()
        env["PATH"] = os.pathsep.join([kicad.dir, env.get("PATH", "")])
        before = len(self.project.posts())
        result = self.project.drive(DRC, env=env)
        self.assert_refused(result, DRC, "[eda.kicad]", "LD_PRELOAD", before)
        self.assertEqual(kicad.calls(), [], "kicad-cli is never run")


# The shared bases drive nothing of their own: out of the module's namespace,
# so unittest's loader collects only the concrete classes above.
del _DeclaredEnvProject, _SkidlProject, _KicadProject

if __name__ == "__main__":
    unittest.main()
