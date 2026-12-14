"""An eda project's declaration is read from its own `crucible.toml`, and what
it does not declare, or declares wrongly, is refused before any run.

An eda entry is a `[targets."<tier>"]` or `[targets."<tier>/<label>"]` table
whose `framework` is "eda-pytest"; its `paths` is a non-empty list of strings,
each a path relative to the project dir (optionally followed by
`::<node id>`) whose file or directory exists. What the client does with a
declaration:

* a tier verb whose tier holds no eda entry is refused with the shared
  tier-run-undeclared stop -- `ok: false`, a non-zero exit, help naming
  `[targets."<tier>"]` with framework "eda-pytest" -- and opens no run and
  runs no pytest; `regression` and `pre-merge-gate` on a project with no eda
  entry are refused the same way;
* another stack's entry -- one with no `framework` (rust's) or a framework
  another stack reserves -- is skipped: neither refused nor run;
* each of these is refused with the shared declaration-refused stop, naming
  the table, the field and the file: a framework no stack reserves; a key
  whose tier is not one of unit, module, integration, e2e, bdd; an empty
  label; a `paths` that is missing, empty or not a list of strings, or that
  names a missing file (also with `::<node id>`); a `crucible.toml` that does
  not parse;
* an absent `crucible.toml` declares nothing.

An eda entry may instead name the framework "eda-gate": its `script` names an
existing `.py` file, relative to the project dir or absolute, and its
`stream` is `{ codec = "crucible-events", path = "env:CRUCIBLE_STREAM" }`.
Such an entry is read beside the `eda-pytest` ones (a tier verb over another
tier runs as before); refused, naming the table, the field and the file: a
missing `script`, one that does not exist, is a directory or is not `.py`; a
missing `stream`, or one with another codec or path; `paths`, `junit`,
`console` or `coverage` beside `eda-gate`; and `script` or `stream` beside
`eda-pytest`.

An eda project may map `netlist = "skidl"` in `[eda.traits]` and name its
SKiDL scripts in `[eda.skidl] scripts`, a non-empty list, each naming an
existing `.py` file relative to the project dir or absolute. A valid pair is
read beside the entries (a tier verb runs as before, and runs no script); a
`scripts` that is an empty list, a non-list, holds a non-string item, a
missing path, a directory or a file that is not `.py` is refused through the
`unit` tier verb before any POST, naming `[eda.skidl] scripts` and the file.
So is, naming the file and the field: an unknown capability (naming the
vocabulary), `netlist = "skidl"` with no `[eda.skidl]` (naming its
`scripts`), `[eda.skidl]` with no trait (naming `netlist = "skidl"`), a key
`[eda]` does not list (naming the keys it accepts), and the retired
`[eda] erc` (naming `[eda.skidl] scripts` and `netlist = "skidl"`). The gate
on a project with no traits and no entries is refused naming the eda
entries, `[eda.traits]` and `--skip-check`.

A Perfboard Studio layout is declared as a board: `layout = "perfboard"` in
`[eda.traits]` and a `[[eda.perfboard.boards]]` table whose `document` names
an existing `.perf` file and whose `results` names a directory that may not
exist yet, each relative to the project dir or absolute, with an optional
finite positive `height_limit_mm`; it declares the `module/layout/<document
stem>` entry. Such a board is read beside the entries (a tier verb over
another tier runs as before, no results directory is made and an existing one
is left as it was); refused through `regression` before any POST, naming
`[[eda.perfboard.boards]]`, the field and the file: a missing `document` or
`results`; a `document` that does not exist, is a directory or is not
`.perf`; a `results` that is not a path, or names an existing file inside or
outside the project; a zero, negative, infinite, NaN or non-numeric
`height_limit_mm`; a key a board does not list (`paths`, `stream`, `script`,
`junit`, `console`, `coverage`, `headless`, `env`, `netlists`), naming the
keys it accepts; and `document`, `results` or `height_limit_mm` beside
`eda-pytest` or `eda-gate`. Through `unit`, before any POST: an unknown
layout tool, the trait with no board, a board with no trait, two documents
sharing a file name, a board key equal to a `[targets]` key, and the retired
`[targets.*]` framework `eda-perfboard` (naming `[[eda.perfboard.boards]]`
and `layout = "perfboard"`).

The faults are driven through `regression`, which reads every eda entry, so
the refusal cannot depend on which tier the fault sits in.

Every test drives the REAL client as an OS subprocess on a scratch copy of the
fixture, handed a recording interpreter that imports pytest, against a
`RecordingBoard`: "no run opened" is read from the board, "no pytest ran"
from the interpreter's log.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.eda.integration.test_an_eda_declaration_is_read_or_refused
"""

import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tests.client import TEST_INSTALL_MARKER, establish_test_install, pid_alive
from tests.client.client_fleet_envelope_census_helpers import declare_board
from tests.client.eda_project_harness import (
    DECLARATION_REFUSED_CODE,
    EDA_CLIENT,
    FRAMEWORK,
    TIER_RUN_UNDECLARED_CODE,
    EdaProject,
    RecordingInterpreter,
    diagnostics,
    envelope,
    raised_limits_table,
    said,
    scratch,
)
from tests.client.live_run_harness import REPO_ROOT


class _Declaration(unittest.TestCase):
    """A scratch copy of the fixture and an interpreter that imports pytest,
    built once per class."""

    maxDiff = 4000

    @classmethod
    def setUpClass(cls):
        root = scratch(cls, "eda-declaration-python-")
        cls.python = RecordingInterpreter(os.path.join(root, "bin", "eda-python"))

    def setUp(self):
        # Each test reads only the calls it caused.
        if os.path.exists(self.python.log):
            os.remove(self.python.log)
        self.project = EdaProject(self)

    def drive(self, verb, *argv, **kwargs):
        kwargs.setdefault("python", self.python.path)
        return self.project.drive(verb, *argv, **kwargs)

    def assert_nothing_ran(self, result, why):
        where = f"{why}; {diagnostics(result)}"
        self.assertEqual(self.project.run_route_posts(), [],
                         f"no run is opened; {where}")
        self.assertEqual(self.python.pytest_calls(), [],
                         f"no pytest runs; {where}")

    def assert_hard_stop(self, result, verb, why):
        """A refusal in the fleet's envelope: non-zero exit, `ok: false`,
        nothing run. Answers the envelope."""
        where = f"{why}; {diagnostics(result)}"
        self.assertNotEqual(result.returncode, 0, f"the verb is refused; {where}")
        axi = envelope(result.stdout)
        self.assertIsNotNone(axi, f"one TOON envelope on stdout; {where}")
        axi = axi or {}
        self.assertEqual(axi.get("verb"), verb, where)
        self.assertIs(axi.get("ok"), False, where)
        self.assert_nothing_ran(result, why)
        return axi

    def install_declaring(self, board_url):
        """An eda client of this test's own: a test install laid down by the
        suite's helper inside a parent this test owns, its `crucible.toml`
        declaring `board_url`. Answers the install's client."""
        parent = scratch(self, "eda-install-parent-")
        environ = {}
        with mock.patch.object(tempfile, "tempdir", parent):
            install = Path(establish_test_install(
                environ, pid=os.getpid(), pid_alive=pid_alive, at_exit=self.addCleanup))
        self.assertEqual(environ, {TEST_INSTALL_MARKER: str(install)})
        config = declare_board(install / "crucible.toml", board_url)
        with open(config, "a", encoding="utf-8") as handle:
            handle.write(raised_limits_table())
        return install / "clients" / EDA_CLIENT.name

    def assert_undeclared_tier(self, result, verb, tier, why):
        """The shared tier-run-undeclared stop, naming where an eda entry for
        `tier` goes; never a declaration refusal."""
        axi = self.assert_hard_stop(result, verb, why)
        words = said(axi)
        where = f"{why}; {diagnostics(result)}"
        self.assertIn(f"no {tier} target is declared", str(axi.get("error")), where)
        self.assertIn(f'[targets."{tier}"]', words, f"the help names the table; {where}")
        self.assertIn(FRAMEWORK, words, f"the help names the framework; {where}")
        self.assertIn(TIER_RUN_UNDECLARED_CODE, result.stderr, where)
        self.assertNotIn(DECLARATION_REFUSED_CODE, result.stderr + result.stdout,
                         f"an undeclared tier is not a refused declaration; {where}")

    def assert_declaration_refused(self, result, *named, verb="regression", why=""):
        """The shared declaration-refused stop, its words naming each of
        `named` (the table, the field, the file)."""
        axi = self.assert_hard_stop(result, verb, why)
        words = said(axi)
        where = f"{why}; {diagnostics(result)}"
        self.assertIn(DECLARATION_REFUSED_CODE, result.stderr,
                      f"the refusal is the shared declaration stop; {where}")
        for name in named:
            self.assertIn(name, words, f"the refusal names {name!r}; {where}")
        return words


class ATierWithNoEdaEntryIsRefusedTest(_Declaration):

    def test_module_with_no_module_entry_is_refused_naming_where_the_entry_goes(self):
        result = self.drive("module")
        self.assert_undeclared_tier(result, "module", "module",
                                    "the fixture declares no module entry")

    def test_regression_on_a_project_with_no_eda_entry_is_refused_naming_the_declaration(self):
        self.project.declare_only_the_board()
        result = self.drive("regression")
        axi = self.assert_hard_stop(result, "regression", "no eda entry is declared")
        words = said(axi)
        self.assertIn("[targets.", words, diagnostics(result))
        self.assertIn(FRAMEWORK, words, diagnostics(result))

    def test_the_gate_on_a_project_with_no_eda_entry_is_refused_naming_the_declaration(self):
        self.project.declare_only_the_board()
        result = self.drive("pre-merge-gate")
        axi = self.assert_hard_stop(result, "pre-merge-gate", "no eda entry is declared")
        words = said(axi)
        self.assertIn("[targets.", words, diagnostics(result))
        self.assertIn(FRAMEWORK, words, diagnostics(result))
        self.assertIn("[eda.traits]", words,
                      f"the refusal names where a capability goes; {diagnostics(result)}")
        self.assertIn("--skip-check", words,
                      f"the refusal names --skip-check; {diagnostics(result)}")

    def test_an_absent_crucible_toml_declares_nothing(self):
        # With no project file the board comes from an install of this test's
        # own, which declares it.
        os.remove(self.project.toml)
        client = self.install_declaring(self.project.board.url)
        result = self.drive("unit", client=client)
        self.assert_undeclared_tier(result, "unit", "unit",
                                    "the project has no crucible.toml")


class AnotherStacksEntryIsSkippedTest(_Declaration):
    """Entries another stack owns carry no `paths` an eda entry could take:
    read as eda, each would be refused; skipped, each is invisible."""

    OTHER_STACKS_MODULE_ENTRIES = '''
[targets."module"]
command = "cargo nextest run --profile module"

[targets."module/java"]
framework = "surefire"
'''

    def test_module_entries_of_other_stacks_leave_the_module_tier_undeclared(self):
        self.project.declare(self.OTHER_STACKS_MODULE_ENTRIES)
        result = self.drive("module")
        self.assert_undeclared_tier(
            result, "module", "module",
            "the only module entries are rust's (no framework) and maven's (surefire)")

    def test_regression_over_only_other_stacks_entries_is_refused_as_declaring_no_eda_entry(self):
        self.project.declare_only_the_board()
        self.project.declare(self.OTHER_STACKS_MODULE_ENTRIES)
        result = self.drive("regression")
        axi = self.assert_hard_stop(result, "regression",
                                    "the only entries are other stacks'")
        self.assertNotIn(DECLARATION_REFUSED_CODE, result.stderr + result.stdout,
                         f"another stack's entry is skipped, not refused; "
                         f"{diagnostics(result)}")
        self.assertIn(FRAMEWORK, said(axi), diagnostics(result))


class AFaultyEdaDeclarationIsRefusedTest(_Declaration):

    def refused(self, tables, *named, why):
        self.project.declare(tables)
        result = self.drive("regression")
        return self.assert_declaration_refused(result, *named, self.project.toml,
                                               why=why)

    def test_a_framework_no_stack_reserves_is_refused_naming_table_field_and_file(self):
        self.refused('[targets."unit/erc"]\nframework = "kicad-erc"\npaths = ["tests/unit"]\n',
                     '[targets."unit/erc"]', "framework",
                     why="framework kicad-erc is reserved by no stack")

    def test_a_key_whose_tier_is_not_one_of_the_five_is_refused(self):
        self.refused(f'[targets."smoke"]\nframework = "{FRAMEWORK}"\npaths = ["tests/unit"]\n',
                     '[targets."smoke"]', why="smoke is no tier")

    def test_a_key_naming_the_regression_tier_is_refused(self):
        self.refused(f'[targets."regression"]\nframework = "{FRAMEWORK}"\n'
                     'paths = ["tests/unit"]\n',
                     '[targets."regression"]',
                     why="regression is not one of unit, module, integration, e2e, bdd")

    def test_a_labelled_key_whose_tier_is_not_one_of_the_five_is_refused(self):
        self.refused(f'[targets."smoke/net"]\nframework = "{FRAMEWORK}"\n'
                     'paths = ["tests/integ"]\n',
                     '[targets."smoke/net"]', why="smoke/net's tier is no tier")

    def test_an_empty_label_is_refused(self):
        self.refused(f'[targets."integration/"]\nframework = "{FRAMEWORK}"\n'
                     'paths = ["tests/integ"]\n',
                     '[targets."integration/"]', why="the label after the slash is empty")

    def test_a_missing_paths_is_refused_naming_the_field(self):
        self.refused(f'[targets."unit/power"]\nframework = "{FRAMEWORK}"\n',
                     '[targets."unit/power"]', "paths", why="the entry has no paths")

    def test_an_empty_paths_is_refused_naming_the_field(self):
        self.refused(f'[targets."unit/power"]\nframework = "{FRAMEWORK}"\npaths = []\n',
                     '[targets."unit/power"]', "paths", why="paths is empty")

    def test_a_paths_that_is_a_string_not_a_list_is_refused_naming_the_field(self):
        self.refused(f'[targets."unit/power"]\nframework = "{FRAMEWORK}"\n'
                     'paths = "tests/unit"\n',
                     '[targets."unit/power"]', "paths", why="paths is a string")

    def test_a_paths_holding_a_non_string_is_refused_naming_the_field(self):
        self.refused(f'[targets."unit/power"]\nframework = "{FRAMEWORK}"\npaths = [7]\n',
                     '[targets."unit/power"]', "paths", why="paths holds an integer")

    def test_a_path_naming_a_missing_directory_is_refused_naming_it(self):
        self.refused(f'[targets."unit/power"]\nframework = "{FRAMEWORK}"\n'
                     'paths = ["tests/unit", "tests/power"]\n',
                     '[targets."unit/power"]', "paths",
                     why="tests/power does not exist")

    def test_a_node_id_on_a_missing_file_is_refused_naming_the_file(self):
        self.refused(f'[targets."unit/power"]\nframework = "{FRAMEWORK}"\n'
                     'paths = ["tests/unit/check_power.py::test_the_rail_holds"]\n',
                     '[targets."unit/power"]', "paths",
                     why="the node id's file does not exist")

    def test_a_node_id_on_an_existing_file_is_not_the_fault_refused(self):
        # Two entries, in key order: `unit/one` names a node id in a file that
        # exists (valid), `unit/zz` has no paths (the fault). Only the fault is
        # named; a reader that took the whole `<file>::<node id>` for a path
        # would refuse `unit/one` too.
        self.project.declare(
            f'[targets."unit/one"]\nframework = "{FRAMEWORK}"\n'
            'paths = ["tests/unit/check_board.py::test_the_netlist_names_every_part"]\n\n'
            f'[targets."unit/zz"]\nframework = "{FRAMEWORK}"\n')
        result = self.drive("regression")
        words = self.assert_declaration_refused(
            result, '[targets."unit/zz"]', "paths", self.project.toml,
            why="unit/zz has no paths beside a valid node-id entry")
        self.assertNotIn('[targets."unit/one"]', words,
                         f"a node id on an existing file is valid; {diagnostics(result)}")

    def test_a_fault_in_the_verbs_own_tier_refuses_that_tier_verb_too(self):
        self.project.declare(f'[targets."unit/power"]\nframework = "{FRAMEWORK}"\n'
                             'paths = ["tests/power"]\n')
        result = self.drive("unit")
        self.assert_declaration_refused(result, '[targets."unit/power"]', "paths",
                                        self.project.toml, verb="unit",
                                        why="the unit tier's own entry names a missing dir")

    def test_a_crucible_toml_that_does_not_parse_is_refused_naming_the_file(self):
        with open(self.project.toml, "a", encoding="utf-8") as handle:
            handle.write('\n[targets."unit/broken"\nframework = \n')
        # The project file no longer parses, so it declares no board either:
        # the board comes from an install of this test's own.
        client = self.install_declaring(self.project.board.url)
        result = self.drive("regression", client=client)
        self.assert_declaration_refused(result, self.project.toml,
                                        why="the project's crucible.toml does not parse")


# The fixture's gate script, relative to the project dir, and the stream an
# `eda-gate` entry declares.
GATE_SCRIPT = "gates/net_gate.py"
GATE_STREAM = '{ codec = "crucible-events", path = "env:CRUCIBLE_STREAM" }'
GATE_TABLE = '[targets."integration/gate"]'


def gate_entry(script: str | None = f'"{GATE_SCRIPT}"', stream: str | None = GATE_STREAM,
               key="integration/gate", **extra):
    """An `eda-gate` entry's TOML under `key`; `script` or `stream` None
    leaves it out, and each of `extra` is added as `name = <TOML value>`."""
    lines = [f'[targets."{key}"]', 'framework = "eda-gate"']
    if script is not None:
        lines.append(f"script = {script}")
    if stream is not None:
        lines.append(f"stream = {stream}")
    lines += [f"{name} = {value}" for name, value in extra.items()]
    return "\n".join(lines) + "\n"


class AnEdaGateEntryIsReadTest(_Declaration):
    """A complete `eda-gate` entry in another tier is read with the rest of
    the declaration: the `unit` tier verb runs its own entry as before."""

    def assert_unit_runs_beside(self, entry, why):
        self.project.declare(entry)
        result = self.drive("unit")
        where = f"{why}; {diagnostics(result)}"
        self.assertNotIn(DECLARATION_REFUSED_CODE, result.stderr + result.stdout,
                         f"the eda-gate entry is not refused; {where}")
        axi = envelope(result.stdout)
        self.assertIsNotNone(axi, f"one TOON envelope on stdout; {where}")
        self.assertEqual((axi or {}).get("verb"), "unit", where)
        self.assertTrue(self.project.run_route_posts(),
                        f"the unit entry's run is opened; {where}")
        self.assertEqual(len(self.python.pytest_calls()), 1,
                         f"the unit entry's pytest runs once, the gate never; {where}")

    def test_a_gate_entry_naming_its_script_relative_to_the_project_is_read(self):
        self.assert_unit_runs_beside(gate_entry(key="module/gate"), "the script is relative")

    def test_a_gate_entry_naming_its_script_by_an_absolute_path_is_read(self):
        absolute = self.project.path(GATE_SCRIPT)
        self.assertTrue(os.path.isabs(absolute))
        self.assertTrue(os.path.isfile(absolute), f"the fixture holds {GATE_SCRIPT}")
        self.assert_unit_runs_beside(gate_entry(script=f'"{absolute}"', key="module/gate"),
                                     "the script is absolute")


class AFaultyEdaGateDeclarationIsRefusedTest(_Declaration):
    """Each fault in an `eda-gate` entry, or a gate field beside
    `eda-pytest`, is refused through `regression` before any run, naming the
    table, the field and the file -- never the framework."""

    def refused(self, tables, table, field, why):
        self.project.declare(tables)
        result = self.drive("regression")
        words = self.assert_declaration_refused(result, table, f"`{field}`",
                                                self.project.toml, why=why)
        self.assertIn(f"{table} `{field}`", words, diagnostics(result))
        self.assertNotIn("`framework`", words,
                         f"eda-gate is a framework eda reads; {diagnostics(result)}")

    def test_a_missing_script_is_refused_naming_script(self):
        self.refused(gate_entry(script=None), GATE_TABLE, "script",
                     why="the gate entry names no script")

    def test_a_script_that_does_not_exist_is_refused_naming_script(self):
        self.refused(gate_entry(script='"gates/absent_gate.py"'), GATE_TABLE, "script",
                     why="gates/absent_gate.py does not exist")

    def test_a_script_that_is_a_directory_is_refused_naming_script(self):
        self.refused(gate_entry(script='"gates"'), GATE_TABLE, "script",
                     why="gates is a directory")

    def test_a_script_that_is_not_a_py_file_is_refused_naming_script(self):
        self.assertTrue(os.path.isfile(self.project.path("pytest.ini")))
        self.refused(gate_entry(script='"pytest.ini"'), GATE_TABLE, "script",
                     why="pytest.ini is a file but not .py")

    def test_a_missing_stream_is_refused_naming_stream(self):
        self.refused(gate_entry(stream=None), GATE_TABLE, "stream",
                     why="the gate entry declares no stream")

    def test_a_stream_with_another_codec_is_refused_naming_stream(self):
        self.refused(gate_entry(stream='{ codec = "nextest", path = "env:CRUCIBLE_STREAM" }'),
                     GATE_TABLE, "stream", why="the stream's codec is nextest")

    def test_a_stream_with_another_path_is_refused_naming_stream(self):
        self.refused(gate_entry(stream='{ codec = "crucible-events", path = "stdout" }'),
                     GATE_TABLE, "stream", why="the stream's path is stdout")

    def test_paths_beside_eda_gate_is_refused_naming_paths(self):
        self.refused(gate_entry(paths='["tests/unit"]'), GATE_TABLE, "paths",
                     why="an eda-gate entry carries paths")

    def test_junit_beside_eda_gate_is_refused_naming_junit(self):
        self.refused(gate_entry(junit='"flag"'), GATE_TABLE, "junit",
                     why="an eda-gate entry carries junit")

    def test_console_beside_eda_gate_is_refused_naming_console(self):
        self.refused(gate_entry(console='"bun-console"'), GATE_TABLE, "console",
                     why="an eda-gate entry carries console")

    def test_coverage_beside_eda_gate_is_refused_naming_coverage(self):
        self.refused(gate_entry(coverage='"lcov"'), GATE_TABLE, "coverage",
                     why="an eda-gate entry carries coverage")

    def test_script_beside_eda_pytest_is_refused_naming_script(self):
        self.refused(f'[targets."unit/py"]\nframework = "{FRAMEWORK}"\n'
                     f'paths = ["tests/unit"]\nscript = "{GATE_SCRIPT}"\n',
                     '[targets."unit/py"]', "script",
                     why="an eda-pytest entry carries script")

    def test_stream_beside_eda_pytest_is_refused_naming_stream(self):
        self.refused(f'[targets."unit/py"]\nframework = "{FRAMEWORK}"\n'
                     f'paths = ["tests/unit"]\nstream = {GATE_STREAM}\n',
                     '[targets."unit/py"]', "stream",
                     why="an eda-pytest entry carries stream")


# The SKiDL script a test's `[eda.skidl] scripts` names, relative to the
# project dir, and the text it holds (never run by a tier verb).
ERC_SCRIPT = "controller-board/board.py"
ERC_SCRIPT_TEXT = "from skidl import ERC\nERC()\n"
#: The trait that maps the netlist to SKiDL.
NETLIST_SKIDL = '[eda.traits]\nnetlist = "skidl"\n'


class _ErcDeclaration(_Declaration):
    """A scratch copy holding the SKiDL script `[eda.skidl] scripts` names."""

    def setUp(self):
        super().setUp()
        self.script = self.project.write(ERC_SCRIPT, ERC_SCRIPT_TEXT)

    def declare_scripts(self, value):
        """Map `netlist = "skidl"` and declare `[eda.skidl] scripts = <value>`
        (a TOML value) in the copy."""
        self.project.declare(f"{NETLIST_SKIDL}\n[eda.skidl]\nscripts = {value}\n")


class AValidEdaErcIsReadTest(_ErcDeclaration):
    """A valid `netlist = "skidl"` and `[eda.skidl] scripts` are read with
    the rest of the declaration: the `unit` tier verb runs its own entry as
    before, and runs no ERC script."""

    def assert_unit_runs_as_before(self, why):
        result = self.drive("unit")
        where = f"{why}; {diagnostics(result)}"
        self.assertNotIn(DECLARATION_REFUSED_CODE, result.stderr + result.stdout,
                         f"the skidl declaration is not refused; {where}")
        axi = envelope(result.stdout)
        self.assertIsNotNone(axi, f"one TOON envelope on stdout; {where}")
        self.assertEqual((axi or {}).get("verb"), "unit", where)
        self.assertTrue(self.project.run_route_posts(),
                        f"the unit entry's run is opened; {where}")
        self.assertEqual(len(self.python.pytest_calls()), 1,
                         f"the unit entry's pytest runs once; {where}")
        erc_runs = [c["argv"] for c in self.python.calls()
                    if any("board.py" in str(arg) for arg in c["argv"])]
        self.assertEqual(erc_runs, [], f"a tier verb runs no ERC script; {where}")

    def test_scripts_naming_a_script_relative_to_the_project_are_read(self):
        self.declare_scripts(f'["{ERC_SCRIPT}"]')
        self.assert_unit_runs_as_before("the ERC script is relative")

    def test_scripts_naming_a_relative_and_an_absolute_script_are_read(self):
        second = self.project.write("power-board/board.py", ERC_SCRIPT_TEXT)
        self.assertTrue(os.path.isabs(second))
        self.declare_scripts(f'["{ERC_SCRIPT}", "{second}"]')
        self.assert_unit_runs_as_before("one ERC script relative, one absolute")


class AFaultyEdaErcIsRefusedTest(_ErcDeclaration):
    """Each refused shape of `[eda.skidl] scripts` is refused through the
    `unit` tier verb before any POST, naming `[eda.skidl]`, `scripts` and the
    file."""

    def refused(self, value, why):
        self.declare_scripts(value)
        result = self.drive("unit")
        words = self.assert_declaration_refused(result, self.project.toml,
                                                verb="unit", why=why)
        self.assertIn("[eda.skidl] scripts", words.replace("`", ""), diagnostics(result))
        self.assertEqual(self.project.posts(), [],
                         f"refused before any POST; {why}; {diagnostics(result)}")
        self.assertNotIn("`python`", words, diagnostics(result))

    def test_empty_scripts_are_refused_naming_scripts(self):
        self.refused("[]", why="scripts is an empty list")

    def test_scripts_that_are_not_a_list_are_refused_naming_scripts(self):
        self.refused(f'"{ERC_SCRIPT}"', why="scripts is a string, not a list")

    def test_a_script_that_is_not_a_string_is_refused_naming_scripts(self):
        self.refused("[7]", why="scripts holds an integer")

    def test_a_script_that_does_not_exist_is_refused_naming_scripts(self):
        self.refused('["controller-board/absent.py"]',
                     why="controller-board/absent.py does not exist")

    def test_a_script_that_is_a_directory_is_refused_naming_scripts(self):
        self.assertTrue(os.path.isdir(self.project.path("gates")))
        self.refused('["gates"]', why="gates is a directory")

    def test_a_script_that_is_not_a_py_file_is_refused_naming_scripts(self):
        self.assertTrue(os.path.isfile(self.project.path("pytest.ini")))
        self.refused('["pytest.ini"]', why="pytest.ini is a file but not .py")

    def test_a_faulty_script_beside_a_valid_one_is_refused_naming_scripts(self):
        self.refused(f'["{ERC_SCRIPT}", "pytest.ini"]',
                     why="the second ERC script is not .py")


class AnEdaTableTheClientDoesNotHonourIsRefusedTest(_ErcDeclaration):
    """An unknown capability, a trait and a tool table that do not agree, a
    key `[eda]` does not list and the retired `[eda] erc` are each refused
    through the `unit` tier verb before any POST, with the shared
    declaration stop naming the file and the field."""

    def refused(self, text, field, *named, why):
        self.project.declare(text)
        result = self.drive("unit")
        words = self.assert_declaration_refused(result, self.project.toml,
                                                verb="unit", why=why)
        words = words.replace("`", "")
        for name in (field, *named):
            self.assertIn(name, words, f"the refusal names {name!r}; {diagnostics(result)}")
        self.assertEqual(self.project.posts(), [],
                         f"refused before any POST; {why}; {diagnostics(result)}")

    def test_an_unknown_capability_is_refused_naming_the_vocabulary(self):
        self.refused(f'{NETLIST_SKIDL}thermal = "elmer"\n\n[eda.skidl]\nscripts = ["{ERC_SCRIPT}"]\n',
                     "[eda.traits] thermal", "netlist (skidl)", why="thermal is no capability")

    def test_netlist_skidl_without_a_skidl_table_is_refused_naming_its_scripts(self):
        self.refused(NETLIST_SKIDL, "[eda.skidl] scripts",
                     why="netlist = skidl names no scripts")

    def test_a_skidl_table_without_its_trait_is_refused_naming_the_trait(self):
        self.refused(f'[eda.skidl]\nscripts = ["{ERC_SCRIPT}"]\n', "[eda.skidl]",
                     "[eda.traits]", 'netlist = "skidl"', why="no trait names [eda.skidl]")

    def test_a_key_eda_does_not_list_is_refused_naming_the_keys_it_accepts(self):
        self.refused("[eda]\nheadless = true\n", "[eda] headless", "python", "traits",
                     "skidl", why="[eda] lists no headless")

    def test_the_retired_erc_is_refused_naming_its_new_home_and_the_trait(self):
        self.refused(f'[eda]\nerc = ["{ERC_SCRIPT}"]\n', "[eda] erc", "[eda.skidl] scripts",
                     'netlist = "skidl"', why="[eda] erc is retired")


# The Perfboard Studio document a board names, relative to the project dir
# (each copy holds the committed perfboard fixture there), and the results
# directory beside it, which no test lays down.
PERF_DOCUMENT = "layout/led_board.perf"
PERF_RESULTS = "layout/results"
PERFBOARD_FIXTURE = REPO_ROOT / "tests" / "fixtures" / "perfboard" / "led_board.perf"
#: The entry a board over `layout/led_board.perf` declares, and how
#: crucible.toml writes a board.
PERFBOARD_KEY = "module/layout/led_board"
PERFBOARD_TABLE = "[[eda.perfboard.boards]]"
#: The trait that maps the layout to Perfboard Studio, and how a refusal
#: names it.
LAYOUT_PERFBOARD = '[eda.traits]\nlayout = "perfboard"\n'
LAYOUT_TRAIT = 'layout = "perfboard"'
#: The keys a board accepts.
BOARD_FIELDS = ("document", "results", "height_limit_mm")


def board(document: str | None = f'"{PERF_DOCUMENT}"',
          results: str | None = f'"{PERF_RESULTS}"', **extra):
    """One `[[eda.perfboard.boards]]` table; `document` or `results` None
    leaves it out, and each of `extra` is added as `name = <TOML value>`."""
    lines = [PERFBOARD_TABLE]
    if document is not None:
        lines.append(f"document = {document}")
    if results is not None:
        lines.append(f"results = {results}")
    lines += [f"{name} = {value}" for name, value in extra.items()]
    return "\n".join(lines) + "\n"


def perfboard_entry(document: str | None = f'"{PERF_DOCUMENT}"',
                    results: str | None = f'"{PERF_RESULTS}"', **extra):
    """`layout = "perfboard"` and one board (see `board`), which declare the
    `module/layout/led_board` entry."""
    return f"{LAYOUT_PERFBOARD}\n{board(document, results, **extra)}"


class _PerfboardDeclaration(_Declaration):
    """A scratch copy holding the perfboard fixture's `.perf` document."""

    def setUp(self):
        super().setUp()
        self.document = self.project.path(PERF_DOCUMENT)
        os.makedirs(os.path.dirname(self.document), exist_ok=True)
        shutil.copyfile(PERFBOARD_FIXTURE, self.document)


class AnEdaPerfboardEntryIsReadTest(_PerfboardDeclaration):
    """A complete board under `layout = "perfboard"` (a `module` entry) is
    read with the rest of the declaration: the `unit` tier verb runs its own
    entry as before, and no results directory is made."""

    def assert_unit_runs_beside(self, entry, results, why):
        self.project.declare(entry)
        result = self.drive("unit")
        where = f"{why}; {diagnostics(result)}"
        self.assertNotIn(DECLARATION_REFUSED_CODE, result.stderr + result.stdout,
                         f"the eda-perfboard entry is not refused; {where}")
        axi = envelope(result.stdout)
        self.assertIsNotNone(axi, f"one TOON envelope on stdout; {where}")
        self.assertEqual((axi or {}).get("verb"), "unit", where)
        self.assertIs((axi or {}).get("ok"), True, where)
        self.assertTrue(self.project.run_route_posts(),
                        f"the unit entry's run is opened; {where}")
        self.assertEqual(len(self.python.pytest_calls()), 1,
                         f"the unit entry's pytest runs once; {where}")
        self.assertFalse(os.path.exists(results),
                         f"no results directory is made at {results}; {where}")

    def test_a_perfboard_entry_with_a_relative_document_and_a_height_limit_is_read(self):
        self.assert_unit_runs_beside(perfboard_entry(height_limit_mm="20"),
                                     self.project.path(PERF_RESULTS),
                                     "relative document, absent results, height limit 20")

    def test_a_perfboard_entry_with_an_absolute_document_and_no_height_limit_is_read(self):
        self.assertTrue(os.path.isabs(self.document))
        self.assert_unit_runs_beside(perfboard_entry(document=f'"{self.document}"'),
                                     self.project.path(PERF_RESULTS),
                                     "absolute document, absent results, no height limit")

    def test_a_perfboard_entry_with_an_absolute_results_dir_and_a_float_limit_is_read(self):
        results = self.project.path("captures/layout-results")
        self.assertTrue(os.path.isabs(results))
        self.assert_unit_runs_beside(perfboard_entry(results=f'"{results}"',
                                                     height_limit_mm="13.5"),
                                     results,
                                     "absolute absent results dir, height limit 13.5")

    def test_a_perfboard_entry_whose_results_dir_exists_is_read_and_left_as_it_was(self):
        results = self.project.path("captures/layout-results")
        os.makedirs(results)
        self.assertTrue(os.path.isdir(results))
        self.assert_unit_runs_beside(perfboard_entry(results='"captures/layout-results"'),
                                     os.path.join(results, "run_lvs.json"),
                                     "an existing results dir, nothing captured into it")


class AFaultyEdaPerfboardDeclarationIsRefusedTest(_PerfboardDeclaration):
    """Each fault in a board, a key a board does not list, or a board field
    beside `eda-pytest` or `eda-gate`, is refused through `regression` before
    any POST, naming the table, the field and the file -- never the
    framework."""

    def refused(self, tables, table, field, why):
        self.project.declare(tables)
        result = self.drive("regression")
        words = self.assert_declaration_refused(result, table, f"`{field}`",
                                                self.project.toml, why=why)
        if table != PERFBOARD_TABLE:
            self.assertIn(f"{table} `{field}`", words, diagnostics(result))
        self.assertNotIn("`framework`", words,
                         f"the fault is the field's, never a framework's; {diagnostics(result)}")
        self.assertEqual(self.project.posts(), [],
                         f"refused before any POST; {why}; {diagnostics(result)}")

    def test_a_missing_document_is_refused_naming_document(self):
        self.refused(perfboard_entry(document=None), PERFBOARD_TABLE, "document",
                     why="the perfboard entry names no document")

    def test_a_missing_results_is_refused_naming_results(self):
        self.refused(perfboard_entry(results=None), PERFBOARD_TABLE, "results",
                     why="the perfboard entry names no results dir")

    def test_a_document_that_does_not_exist_is_refused_naming_document(self):
        self.refused(perfboard_entry(document='"layout/absent.perf"'), PERFBOARD_TABLE,
                     "document", why="layout/absent.perf does not exist")

    def test_a_document_that_is_a_directory_is_refused_naming_document(self):
        self.assertTrue(os.path.isdir(self.project.path("layout")))
        self.refused(perfboard_entry(document='"layout"'), PERFBOARD_TABLE, "document",
                     why="layout is a directory")

    def test_a_document_that_is_not_a_perf_file_is_refused_naming_document(self):
        self.assertTrue(os.path.isfile(self.project.path("pytest.ini")))
        self.refused(perfboard_entry(document='"pytest.ini"'), PERFBOARD_TABLE, "document",
                     why="pytest.ini is a file but not .perf")

    def test_a_results_that_is_not_a_path_is_refused_naming_results(self):
        self.refused(perfboard_entry(results="7"), PERFBOARD_TABLE, "results",
                     why="results is an integer")

    def test_a_results_naming_an_existing_file_in_the_project_is_refused_naming_results(self):
        self.assertTrue(os.path.isfile(self.project.path("pytest.ini")))
        self.refused(perfboard_entry(results='"pytest.ini"'), PERFBOARD_TABLE, "results",
                     why="results names pytest.ini, a file")

    def test_a_results_naming_an_existing_file_outside_the_project_is_refused_naming_it(self):
        outside = str(PERFBOARD_FIXTURE)
        self.assertTrue(os.path.isabs(outside) and os.path.isfile(outside))
        self.assertFalse(outside.startswith(self.project.path("")),
                         "the file lies outside the project")
        self.refused(perfboard_entry(results=f'"{outside}"'), PERFBOARD_TABLE, "results",
                     why="results names an absolute file outside the project")

    def test_a_zero_height_limit_is_refused_naming_it(self):
        self.refused(perfboard_entry(height_limit_mm="0"), PERFBOARD_TABLE,
                     "height_limit_mm", why="the height limit is zero")

    def test_a_negative_height_limit_is_refused_naming_it(self):
        self.refused(perfboard_entry(height_limit_mm="-1.5"), PERFBOARD_TABLE,
                     "height_limit_mm", why="the height limit is negative")

    def test_a_string_height_limit_is_refused_naming_it(self):
        self.refused(perfboard_entry(height_limit_mm='"20"'), PERFBOARD_TABLE,
                     "height_limit_mm", why="the height limit is a string")

    def test_a_boolean_height_limit_is_refused_naming_it(self):
        self.refused(perfboard_entry(height_limit_mm="true"), PERFBOARD_TABLE,
                     "height_limit_mm", why="the height limit is a boolean")

    def test_an_infinite_height_limit_is_refused_naming_it(self):
        self.refused(perfboard_entry(height_limit_mm="inf"), PERFBOARD_TABLE,
                     "height_limit_mm", why="the height limit is infinite")

    def test_a_nan_height_limit_is_refused_naming_it(self):
        self.refused(perfboard_entry(height_limit_mm="nan"), PERFBOARD_TABLE,
                     "height_limit_mm", why="the height limit is not a number")

    def refused_as_unlisted(self, tables, field, why):
        """A board's key it does not list: refused naming the board, the key
        and every key a board accepts."""
        self.refused(tables, PERFBOARD_TABLE, field, why=why)
        result_words = said(envelope(self.last.stdout) or {}).replace(PERF_DOCUMENT, "")
        result_words = result_words.replace(PERF_RESULTS, "").replace(f"`{field}`", "")
        for accepted in BOARD_FIELDS:
            self.assertIn(accepted, result_words,
                          f"the refusal names the accepted key {accepted!r}; "
                          f"{diagnostics(self.last)}")

    def drive(self, verb, *argv, **kwargs):
        self.last = super().drive(verb, *argv, **kwargs)
        return self.last

    def test_paths_beside_eda_perfboard_is_refused_naming_paths(self):
        self.refused_as_unlisted(perfboard_entry(paths='["tests/unit"]'), "paths",
                                 why="a board carries paths")

    def test_stream_beside_eda_perfboard_is_refused_naming_stream(self):
        self.refused_as_unlisted(perfboard_entry(stream=GATE_STREAM), "stream",
                                 why="a board carries stream")

    def test_script_beside_eda_perfboard_is_refused_naming_script(self):
        self.refused_as_unlisted(perfboard_entry(script=f'"{GATE_SCRIPT}"'), "script",
                                 why="a board carries script")

    def test_junit_beside_eda_perfboard_is_refused_naming_junit(self):
        self.refused_as_unlisted(perfboard_entry(junit='"flag"'), "junit",
                                 why="a board carries junit")

    def test_console_beside_eda_perfboard_is_refused_naming_console(self):
        self.refused_as_unlisted(perfboard_entry(console='"bun-console"'), "console",
                                 why="a board carries console")

    def test_coverage_beside_eda_perfboard_is_refused_naming_coverage(self):
        self.refused_as_unlisted(perfboard_entry(coverage='"lcov"'), "coverage",
                                 why="a board carries coverage")

    def test_headless_in_a_board_is_refused_naming_the_keys_it_accepts(self):
        self.refused_as_unlisted(perfboard_entry(headless="true"), "headless",
                                 why="a board carries headless")

    def test_env_in_a_board_is_refused_naming_the_keys_it_accepts(self):
        self.refused_as_unlisted(perfboard_entry(env='{ KICAD8_SYMBOL_DIR = "/opt" }'), "env",
                                 why="a board carries env")

    def test_netlists_in_a_board_is_refused_naming_the_keys_it_accepts(self):
        self.refused_as_unlisted(perfboard_entry(netlists='["layout/led_board.net"]'),
                                 "netlists", why="a board carries netlists")

    def pytest_entry_with(self, field, value):
        return (f'[targets."unit/py"]\nframework = "{FRAMEWORK}"\n'
                f'paths = ["tests/unit"]\n{field} = {value}\n')

    def test_document_beside_eda_pytest_is_refused_naming_document(self):
        self.refused(self.pytest_entry_with("document", f'"{PERF_DOCUMENT}"'),
                     '[targets."unit/py"]', "document",
                     why="an eda-pytest entry carries document")

    def test_results_beside_eda_pytest_is_refused_naming_results(self):
        self.refused(self.pytest_entry_with("results", f'"{PERF_RESULTS}"'),
                     '[targets."unit/py"]', "results",
                     why="an eda-pytest entry carries results")

    def test_height_limit_beside_eda_pytest_is_refused_naming_it(self):
        self.refused(self.pytest_entry_with("height_limit_mm", "20"),
                     '[targets."unit/py"]', "height_limit_mm",
                     why="an eda-pytest entry carries height_limit_mm")

    def test_document_beside_eda_gate_is_refused_naming_document(self):
        self.refused(gate_entry(document=f'"{PERF_DOCUMENT}"'), GATE_TABLE, "document",
                     why="an eda-gate entry carries document")

    def test_results_beside_eda_gate_is_refused_naming_results(self):
        self.refused(gate_entry(results=f'"{PERF_RESULTS}"'), GATE_TABLE, "results",
                     why="an eda-gate entry carries results")

    def test_height_limit_beside_eda_gate_is_refused_naming_it(self):
        self.refused(gate_entry(height_limit_mm="20"), GATE_TABLE, "height_limit_mm",
                     why="an eda-gate entry carries height_limit_mm")


class ALayoutDeclarationTheClientDoesNotHonourIsRefusedTest(_PerfboardDeclaration):
    """An unknown layout tool, a layout trait and boards that do not agree,
    two boards that collide, and the retired `eda-perfboard` framework are
    each refused through the `unit` tier verb before any POST, with the
    shared declaration stop naming the file and what to declare."""

    def refused(self, text, *named, why):
        self.project.declare(text)
        result = self.drive("unit")
        words = self.assert_declaration_refused(result, self.project.toml,
                                                verb="unit", why=why)
        words = words.replace("`", "")
        for name in named:
            self.assertIn(name, words, f"the refusal names {name!r}; {diagnostics(result)}")
        self.assertEqual(self.project.posts(), [],
                         f"refused before any POST; {why}; {diagnostics(result)}")

    def copy_document(self, rel):
        target = self.project.path(rel)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        shutil.copyfile(PERFBOARD_FIXTURE, target)

    def test_an_unknown_layout_tool_is_refused_naming_the_vocabulary(self):
        self.refused('[eda.traits]\nlayout = "kicad"\n', "[eda.traits] layout",
                     "netlist (skidl), layout (perfboard)", why="kicad is no layout tool")

    def test_layout_perfboard_with_no_board_is_refused_naming_the_boards_table(self):
        self.refused(LAYOUT_PERFBOARD, PERFBOARD_TABLE, why="layout = perfboard names no board")

    def test_a_board_with_no_trait_is_refused_naming_the_trait_to_add(self):
        self.refused(board(), "eda.perfboard", "[eda.traits]", LAYOUT_TRAIT,
                     why="no trait names the boards")

    def test_two_documents_sharing_a_file_name_are_refused_naming_both(self):
        first, second = "layout/top/led_board.perf", "layout/bottom/led_board.perf"
        self.copy_document(first)
        self.copy_document(second)
        boards = (board(json.dumps(first), json.dumps("layout/top/results"))
                  + "\n" + board(json.dumps(second), json.dumps("layout/bottom/results")))
        self.refused(f"{LAYOUT_PERFBOARD}\n{boards}", PERFBOARD_TABLE, first, second,
                     why="two boards share led_board.perf")

    def test_a_board_key_equal_to_a_targets_key_is_refused_naming_both(self):
        self.refused(f'[targets."{PERFBOARD_KEY}"]\nframework = "{FRAMEWORK}"\n'
                     f'paths = ["tests/unit"]\n\n{perfboard_entry()}',
                     "[targets.", PERFBOARD_KEY, PERFBOARD_TABLE, PERF_DOCUMENT,
                     why="the board's key is a [targets] key")

    def test_the_retired_perfboard_target_is_refused_naming_its_new_home_and_the_trait(self):
        self.refused(f'[targets."module/layout"]\nframework = "eda-perfboard"\n'
                     f'document = "{PERF_DOCUMENT}"\nresults = "{PERF_RESULTS}"\n',
                     "module/layout", "eda-perfboard", PERFBOARD_TABLE, LAYOUT_TRAIT,
                     why="an eda-perfboard target is retired")


# The ngspice deck a test's `[[eda.ngspice.decks]]` names, relative to the
# project dir, and the text it holds (never run: every declaration here is
# refused before anything runs).
NGSPICE_DECK = "sim/rc.cir"
NGSPICE_DECK_TEXT = "* rc\nV1 in 0 5\nR1 in out 1k\nC1 out 0 1u\n.tran 10u 5m\n.end\n"
#: The entry a deck over `sim/rc.cir` declares, how crucible.toml writes one
#: deck, the trait that maps the simulation to ngspice and how a refusal
#: names it, and the vocabulary a refusal names.
NGSPICE_KEY = "integration/sim/rc"
NGSPICE_DECKS = "[[eda.ngspice.decks]]"
SIM_NGSPICE = '[eda.traits]\nsim = "ngspice"\n'
SIM_TRAIT = 'sim = "ngspice"'
VOCABULARY_WITH_SIM = "netlist (skidl), layout (perfboard), drc (kicad), sim (ngspice)"


def deck(path: str = NGSPICE_DECK, meas: str | None = None, **extra):
    """One `[[eda.ngspice.decks]]` table naming `path`; each of `extra` is
    added as `name = <TOML value>`, and `meas`, when given, is written as the
    deck's `[eda.ngspice.decks.meas]` sub-table body."""
    lines = [NGSPICE_DECKS, f"deck = {json.dumps(path)}"]
    lines += [f"{name} = {value}" for name, value in extra.items()]
    if meas is not None:
        lines += ["", "[eda.ngspice.decks.meas]", meas]
    return "\n".join(lines) + "\n"


class AnNgspiceDeclarationTheClientDoesNotHonourIsRefusedTest(_Declaration):
    """`sim = "ngspice"` and `[[eda.ngspice.decks]]` that do not agree, a
    closed ngspice table holding a key it does not list, a deck that is not
    an existing `.cir` file, a bound or a measurement name the reader does
    not honour, two decks that collide, a deck key equal to a `[targets]`
    key, a protected `env` name and an unknown capability are each refused
    through the `unit` tier verb before any POST, with the shared
    declaration stop naming the file and what it refuses."""

    def setUp(self):
        super().setUp()
        self.project.write(NGSPICE_DECK, NGSPICE_DECK_TEXT)

    def refused(self, text, *named, why):
        self.project.declare(text)
        result = self.drive("unit")
        words = self.assert_declaration_refused(result, self.project.toml,
                                                verb="unit", why=why)
        words = words.replace("`", "")
        for name in named:
            self.assertIn(name, words, f"the refusal names {name!r}; {diagnostics(result)}")
        self.assertEqual(self.project.posts(), [],
                         f"refused before any POST; {why}; {diagnostics(result)}")

    def test_sim_ngspice_with_no_ngspice_table_is_refused_naming_the_decks(self):
        self.refused(SIM_NGSPICE, NGSPICE_DECKS, why="sim = ngspice names no deck")

    def test_decks_with_no_sim_trait_are_refused_naming_the_trait_to_add(self):
        self.refused(deck(), "eda.ngspice", "[eda.traits]", SIM_TRAIT,
                     why="no trait names the decks")

    def test_an_empty_decks_list_is_refused_naming_the_decks(self):
        self.refused(f"{SIM_NGSPICE}\n[eda.ngspice]\ndecks = []\n", NGSPICE_DECKS,
                     why="decks is an empty list")

    def test_an_unknown_key_in_a_deck_is_refused_naming_deck_and_meas(self):
        stray = deck(tier='"module"')
        self.refused(f"{SIM_NGSPICE}\n{stray}", "eda.ngspice.decks", "tier",
                     "meas", why="a deck lists no tier")

    def test_a_deck_that_is_not_a_cir_file_is_refused_naming_the_deck_field(self):
        self.project.write("sim/rc.sp", NGSPICE_DECK_TEXT)
        spice = deck("sim/rc.sp")
        self.refused(f"{SIM_NGSPICE}\n{spice}", f"{NGSPICE_DECKS} deck",
                     "sim/rc.sp", why="sim/rc.sp is not .cir")

    def test_a_bound_whose_min_is_above_its_max_is_refused_naming_it(self):
        inverted = deck(meas="vout = { min = 3.8, max = 3.5 }")
        self.refused(f"{SIM_NGSPICE}\n{inverted}",
                     "eda.ngspice.decks", "vout", why="vout's min is above its max")

    def test_a_measurement_named_runs_is_refused_naming_it(self):
        runs = deck(meas="RUNS = { max = 1 }")
        self.refused(f"{SIM_NGSPICE}\n{runs}",
                     "eda.ngspice.decks", "RUNS", why="RUNS is the deck's own case")

    def test_two_measurements_equal_once_lowercased_are_refused_naming_both(self):
        twins = deck(meas="vmax = { max = 5 }\nVMax = { min = 1 }")
        self.refused(f"{SIM_NGSPICE}\n{twins}",
                     "eda.ngspice.decks", "vmax", "VMax",
                     why="vmax and VMax are one name to ngspice")

    def test_two_decks_sharing_a_stem_are_refused_naming_both(self):
        first, second = "sim/top/rc.cir", "sim/bottom/rc.cir"
        self.project.write(first, NGSPICE_DECK_TEXT)
        self.project.write(second, NGSPICE_DECK_TEXT)
        both = deck(first) + "\n" + deck(second)
        self.refused(f"{SIM_NGSPICE}\n{both}", NGSPICE_DECKS,
                     first, second, why="two decks share rc.cir's stem")

    def test_a_deck_key_equal_to_a_targets_key_is_refused_naming_both(self):
        self.refused(f'[targets."{NGSPICE_KEY}"]\nframework = "{FRAMEWORK}"\n'
                     f'paths = ["tests/unit"]\n\n{SIM_NGSPICE}\n' + deck(),
                     "[targets.", NGSPICE_KEY, NGSPICE_DECKS, NGSPICE_DECK,
                     why="the deck's key is a [targets] key")

    def test_a_protected_env_name_is_refused_naming_ngspice_env(self):
        self.refused(f'{SIM_NGSPICE}\n[eda.ngspice]\nenv = {{ HOME = "/tmp" }}\n\n' + deck(),
                     "[eda.ngspice] env", "HOME", why="HOME is protected")

    def test_an_unknown_capability_names_sim_ngspice_after_drc_kicad(self):
        self.refused('[eda.traits]\nthermal = "elmer"\n', "[eda.traits] thermal",
                     VOCABULARY_WITH_SIM, why="thermal is no capability")


if __name__ == "__main__":
    unittest.main()
