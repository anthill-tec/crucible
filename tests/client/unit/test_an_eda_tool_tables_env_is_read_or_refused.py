"""`[eda.skidl]` and `[eda.kicad]` each accept an optional `env`, a table of
names to string values; eda's reader refuses an `env` it does not honour.

- Read: an `env` naming `KICAD8_SYMBOL_DIR`, names that match
  `[A-Za-z_][A-Za-z0-9_]*` and sit beside a protected one without being it
  (`MY_PATH`, `HOMEDIR`, `_LEADING`, `lower_case`), an empty string value,
  values holding `~`, `$HOME` or a relative path, and an empty `env`, on
  either table, the table's own fields read as before.
- Refused, naming the file, the table and its `env` key, for its own fault
  (never as a key the table does not accept): `env` that is not a table (a
  string, a list, a number); a name that does not match the pattern (empty,
  holding `=`, starting with a digit, holding `-`); a value that is not a
  string (a number, a boolean, a table, a list); each protected name or
  pattern, one case each -- `PATH`, `HOME`, `DOCKER_HOST`, an `XDG_*`, an
  `LD_*`, a `PYTHON*`, a `CRUCIBLE_*`, a `HERMETIC_*`, an `EDA_CRUCIBLE_*`,
  `QT_QPA_PLATFORM`, `DISPLAY`, `WAYLAND_DISPLAY` and each operator-registry
  name. A refusal of a non-empty name names that name too.
- `env` does not count toward `[eda.kicad]`'s at-least-one-of `pcb`/`sch`: a
  table holding only `env` (or `env` beside empty lists) is refused naming
  `pcb` and `sch`.
- `[eda]` itself, a board and `[eda.traits]` stay closed to `env`.

Every refusal is the shared `DeclarationRefused`, raised at the declaration
read -- before a verb could post anything.

The seam is eda's own `_read_declaration`, loaded by file path and driven
in-process over a temporary project dir holding the schema harness's path
fixture. No process is spawned and no board is touched.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.unit.test_an_eda_tool_tables_env_is_read_or_refused
"""

import os
import re
import unittest

from tests.client.declaration_schema_harness import (
    FIXTURE_FILE,
    FIXTURE_KICAD_PCB,
    FIXTURE_KICAD_SCH,
    FIXTURE_PERF,
    FIXTURE_RESULTS,
    client,
    declaration_refused,
    new_project,
    toml_value,
    write_path_fixture,
    write_toml,
)

SKIDL = "[eda.skidl]"
KICAD = "[eda.kicad]"
#: Each tool table, its trait and the field it holds beside `env`.
TABLES = {
    SKIDL: ('[eda.traits]\nnetlist = "skidl"\n', f'scripts = ["{FIXTURE_FILE}"]'),
    KICAD: ('[eda.traits]\ndrc = "kicad"\n', f'pcb = ["{FIXTURE_KICAD_PCB}"]'),
}
#: How the reader refuses a key a closed table does not list.
UNLISTED_KEY_WORDS = re.compile(r"is not a key .* accepts")

#: One case per protected name or pattern: the pattern, and the name tried.
PROTECTED = {
    "PATH": "PATH",
    "HOME": "HOME",
    "DOCKER_HOST": "DOCKER_HOST",
    "XDG_*": "XDG_RUNTIME_DIR",
    "LD_*": "LD_PRELOAD",
    "PYTHON*": "PYTHONHOME",
    "CRUCIBLE_*": "CRUCIBLE_URL",
    "HERMETIC_*": "HERMETIC_STAGE",
    "EDA_CRUCIBLE_*": "EDA_CRUCIBLE_PYTHON",
    "QT_QPA_PLATFORM": "QT_QPA_PLATFORM",
    "DISPLAY": "DISPLAY",
    "WAYLAND_DISPLAY": "WAYLAND_DISPLAY",
    "SANDESH_PROJECT": "SANDESH_PROJECT",
    "SANDESH_ADDRESS": "SANDESH_ADDRESS",
    "WORKFLOW_ORCHESTRATOR": "WORKFLOW_ORCHESTRATOR",
    "PROJECT_TOKEN": "PROJECT_TOKEN",
    "PROJECT_STACKS": "PROJECT_STACKS",
    "KNOWLEDGE_CATEGORY": "KNOWLEDGE_CATEGORY",
}


def tool_table(table, env_line):
    """The trait and the tool table `table` holding its own field and
    `env_line` (`env = …`)."""
    trait, field = TABLES[table]
    return f"{trait}\n{table}\n{field}\n{env_line}\n"


def with_env(table, env):
    return tool_table(table, f"env = {toml_value(env)}")


class _ToolEnvRead(unittest.TestCase):
    """A temporary project holding the path fixture, read by eda's reader."""

    def setUp(self):
        self.eda = client("eda")
        self.project = new_project(self)
        write_path_fixture(self.project)
        self.toml_path = os.path.join(self.project, "crucible.toml")

    def read(self, text):
        write_toml(self.project, text)
        return self.eda._read_declaration(self.project)

    def accepted(self, text):
        try:
            return self.read(text)
        except declaration_refused("eda") as refusal:
            raise self.failureException(f"eda refuses {text!r}: {refusal}") from refusal

    def refused(self, text):
        """eda's refusal of `text`: `(its detail with the file's path cut,
        its detail and help)`, backticks dropped. The refusal names the
        file."""
        with self.assertRaises(declaration_refused("eda"),
                               msg=f"eda accepts {text!r}") as caught:
            self.read(text)
        refusal = caught.exception
        detail = str(refusal).replace("`", "")
        words = " ".join([str(refusal), *map(str, getattr(refusal, "help", []))])
        self.assertIn(self.toml_path, detail, f"the refusal names the file; {detail!r}")
        return detail.replace(self.toml_path, "<file>"), words.replace("`", "")

    def assert_env_refused(self, table, env_line, name=None):
        """`env_line` in `table` is refused naming the table and its `env`
        key (and `name`, when given), for its own fault: never as a key the
        table does not list."""
        detail, _words = self.refused(tool_table(table, env_line))
        self.assertIn(f"{table} env", detail)
        self.assertNotRegex(detail, UNLISTED_KEY_WORDS,
                            "env is a key the table accepts: the refusal is for its value")
        if name:
            self.assertIn(name, detail, f"the refusal names {name!r}")


class AToolTablesEnvIsReadTest(_ToolEnvRead):
    """A valid `env` on either table is read; the table reads as before."""

    VALID = (
        {"KICAD8_SYMBOL_DIR": "/usr/share/kicad/symbols"},
        {"MY_PATH": "/opt/a", "HOMEDIR": "/opt/b", "_LEADING": "c", "lower_case": "d"},
        {"KICAD8_SYMBOL_DIR": ""},
        {"TILDE": "~/symbols", "HOME_VAR": "$HOME/symbols", "RELATIVE": "kicad/symbols"},
        {},
    )

    def test_a_skidl_env_is_read_beside_its_scripts(self):
        for env in self.VALID:
            with self.subTest(env=env):
                declared = self.accepted(with_env(SKIDL, env))
                self.assertEqual([s.declared for s in declared.skidl], [FIXTURE_FILE])
                self.assertEqual(declared.entries, ())

    def test_a_kicad_env_is_read_beside_its_files(self):
        for env in self.VALID:
            with self.subTest(env=env):
                declared = self.accepted(with_env(KICAD, env))
                self.assertEqual([k.declared for k in declared.kicad], [FIXTURE_KICAD_PCB])
                self.assertEqual(declared.entries, ())

    def test_both_tables_each_declare_an_env_beside_a_schematic(self):
        text = ('[eda.traits]\nnetlist = "skidl"\ndrc = "kicad"\n\n'
                f'{SKIDL}\nscripts = ["{FIXTURE_FILE}"]\n'
                'env = { KICAD8_SYMBOL_DIR = "/opt/symbols" }\n\n'
                f'{KICAD}\nsch = ["{FIXTURE_KICAD_SCH}"]\n'
                'env = { KICAD8_FOOTPRINT_DIR = "/opt/footprints" }\n')
        declared = self.accepted(text)
        self.assertEqual([s.declared for s in declared.skidl], [FIXTURE_FILE])
        self.assertEqual([k.declared for k in declared.kicad], [FIXTURE_KICAD_SCH])


class AnEnvThatIsNotATableIsRefusedTest(_ToolEnvRead):

    def test_a_string_a_list_or_a_number_is_refused_naming_env(self):
        for table in TABLES:
            for value in ('"KICAD8_SYMBOL_DIR=/opt/symbols"', '["KICAD8_SYMBOL_DIR"]', "7"):
                with self.subTest(table=table, value=value):
                    self.assert_env_refused(table, f"env = {value}")


class ANameOffThePatternIsRefusedTest(_ToolEnvRead):

    def test_an_empty_name_is_refused(self):
        for table in TABLES:
            with self.subTest(table=table):
                self.assert_env_refused(table, 'env = { "" = "/opt/symbols" }')

    def test_a_name_holding_equals_is_refused_naming_it(self):
        for table in TABLES:
            with self.subTest(table=table):
                self.assert_env_refused(table, 'env = { "A=B" = "/opt/symbols" }', "A=B")

    def test_a_name_starting_with_a_digit_is_refused_naming_it(self):
        for table in TABLES:
            with self.subTest(table=table):
                self.assert_env_refused(table, 'env = { 8KICAD_DIR = "/opt/symbols" }',
                                        "8KICAD_DIR")

    def test_a_name_holding_a_dash_is_refused_naming_it(self):
        for table in TABLES:
            with self.subTest(table=table):
                self.assert_env_refused(table, 'env = { KICAD-DIR = "/opt/symbols" }',
                                        "KICAD-DIR")


class AValueThatIsNotAStringIsRefusedTest(_ToolEnvRead):

    def test_a_number_a_boolean_a_table_or_a_list_is_refused_naming_the_name(self):
        for table in TABLES:
            for value in ("8", "true", '{ dir = "/opt/symbols" }', '["/opt/symbols"]'):
                with self.subTest(table=table, value=value):
                    self.assert_env_refused(table, f"env = {{ KICAD8_SYMBOL_DIR = {value} }}",
                                            "KICAD8_SYMBOL_DIR")


class AProtectedNameIsRefusedTest(_ToolEnvRead):
    """One case per protected name or pattern, on each table."""

    def test_each_protected_name_or_pattern_is_refused_naming_the_name(self):
        for table in TABLES:
            for pattern, name in PROTECTED.items():
                with self.subTest(table=table, pattern=pattern):
                    self.assert_env_refused(table, f'env = {{ {name} = "/opt/value" }}', name)

    def test_a_protected_name_beside_a_valid_one_is_still_refused(self):
        self.assert_env_refused(
            SKIDL, 'env = { KICAD8_SYMBOL_DIR = "/opt/symbols", PATH = "/opt/bin" }', "PATH")


class AKicadTableHoldingOnlyEnvIsRefusedTest(_ToolEnvRead):
    """`env` is no KiCad file: `[eda.kicad]` with only `env`, or `env` beside
    two empty lists, is refused naming `pcb` and `sch`."""

    def test_env_alone_or_beside_empty_lists_is_refused_naming_pcb_and_sch(self):
        trait = TABLES[KICAD][0]
        env = 'env = { KICAD8_SYMBOL_DIR = "/opt/symbols" }'
        for body in (env, f"pcb = []\nsch = []\n{env}"):
            with self.subTest(body=body):
                detail, words = self.refused(f"{trait}\n{KICAD}\n{body}\n")
                self.assertNotIn(f"{KICAD} env", detail,
                                 "env is a key the table accepts; the fault is no file")
                rest = words.replace(self.toml_path, "")
                self.assertRegex(rest, r"\bpcb\b")
                self.assertRegex(rest, r"\bsch\b")


class OtherTablesStayClosedToEnvTest(_ToolEnvRead):
    """`[eda]`, a board and `[eda.traits]` still refuse `env` as a key they
    do not accept."""

    ENV = 'env = { KICAD8_SYMBOL_DIR = "/opt/symbols" }'

    def test_eda_env_is_refused_as_an_unlisted_key(self):
        detail, _words = self.refused(f"[eda]\n{self.ENV}\n\n{with_env(SKIDL, {})}")
        self.assertIn("[eda] env", detail)
        self.assertRegex(detail, UNLISTED_KEY_WORDS)

    def test_a_boards_env_is_refused_as_an_unlisted_key(self):
        text = ('[eda.traits]\nlayout = "perfboard"\n\n[[eda.perfboard.boards]]\n'
                f'document = "{FIXTURE_PERF}"\nresults = "{FIXTURE_RESULTS}"\n{self.ENV}\n')
        detail, _words = self.refused(text)
        self.assertIn("env", detail)
        self.assertRegex(detail, UNLISTED_KEY_WORDS)

    def test_eda_traits_env_is_refused_as_no_capability(self):
        detail, words = self.refused(
            f'[eda.traits]\nnetlist = "skidl"\n{self.ENV}\n\n'
            f'{SKIDL}\nscripts = ["{FIXTURE_FILE}"]\n')
        self.assertIn("[eda.traits] env", detail)
        self.assertIn("netlist (skidl), layout (perfboard), drc (kicad)", words)


del _ToolEnvRead

if __name__ == "__main__":
    unittest.main()
