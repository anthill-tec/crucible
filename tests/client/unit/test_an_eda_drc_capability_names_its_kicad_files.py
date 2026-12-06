"""An eda project maps `drc = "kicad"` in `[eda.traits]` and names its KiCad
files in `[eda.kicad]`; eda's reader refuses what it does not honour.

- `drc = "kicad"` is read beside `[eda.kicad]` naming `pcb` (a list of
  `.kicad_pcb` files), `sch` (a list of `.kicad_sch` files) or both, each
  relative to the project dir or absolute, alone or beside the other traits.
  It declares no `[targets]`-like entry.
- `drc` at any other tool (`perfboard`, `skidl`, `kicad-cli`, a non-string)
  is refused naming the vocabulary,
  `netlist (skidl), layout (perfboard), drc (kicad)`.
- The agreement: `drc = "kicad"` with no `[eda.kicad]`, an empty one, or one
  whose lists are both empty is refused naming `[eda.kicad]`, `pcb` and
  `sch`; `[eda.kicad]` with no `drc` trait (no `[eda.traits]`, or one mapping
  only another capability) is refused naming `[eda.traits]` and
  `drc = "kicad"`.
- `[eda.kicad]` is closed: a key it does not list is refused naming `pcb` and
  `sch`.
- A missing path, a file with the wrong suffix (another KiCad suffix, a
  `.py`), a directory, a non-string item and a value that is not a list are
  each refused naming `[eda.kicad]` and the field.

Every refusal is the shared `DeclarationRefused`, raised at the declaration
read -- before a verb could post anything -- naming the file.

The seam is eda's own `_read_declaration`, loaded by file path and driven
in-process over a temporary project dir holding the schema harness's path
fixture (which lays down a `.kicad_pcb` and a `.kicad_sch`). No process is
spawned and no board is touched.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.unit.test_an_eda_drc_capability_names_its_kicad_files
"""

import json
import os
import re
import unittest

from tests.client.declaration_schema_harness import (
    FIXTURE_DIR,
    FIXTURE_FILE,
    FIXTURE_KICAD_PCB,
    FIXTURE_KICAD_SCH,
    FIXTURE_PERF,
    FIXTURE_RESULTS,
    MISSING_PATH,
    client,
    declaration_refused,
    new_project,
    write_path_fixture,
    write_toml,
)

DRC_KICAD = '[eda.traits]\ndrc = "kicad"\n'
DRC_TRAIT = 'drc = "kicad"'
KICAD_TABLE = "[eda.kicad]"
VOCABULARY = "netlist (skidl), layout (perfboard), drc (kicad)"
#: The other traits and their complete tool tables, over the path fixture.
NETLIST_SKIDL = 'netlist = "skidl"\n'
SKIDL_TABLE = f'[eda.skidl]\nscripts = ["{FIXTURE_FILE}"]\n'
LAYOUT_PERFBOARD = 'layout = "perfboard"\n'
BOARD_TABLE = (f'[[eda.perfboard.boards]]\ndocument = "{FIXTURE_PERF}"\n'
               f'results = "{FIXTURE_RESULTS}"\n')


def kicad_table(**fields):
    """`[eda.kicad]` holding each of `fields` as TOML."""
    lines = [KICAD_TABLE] + [f"{name} = {json.dumps(value)}" for name, value in fields.items()]
    return "\n".join(lines) + "\n"


class _KicadDeclarationRead(unittest.TestCase):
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
        """eda's refusal of `text`: `(its detail, its detail and help)`, each
        with backticks dropped and the file's path cut out (so a word under
        test is never found in the path). The refusal names the file."""
        with self.assertRaises(declaration_refused("eda"),
                               msg=f"eda accepts {text!r}") as caught:
            self.read(text)
        refusal = caught.exception
        detail = str(refusal).replace("`", "")
        self.assertIn(self.toml_path, detail, f"the refusal names the file; {detail!r}")
        words = " ".join([str(refusal), *map(str, getattr(refusal, "help", []))])
        return (detail.replace(self.toml_path, "<file>"),
                words.replace("`", "").replace(self.toml_path, "<file>"))

    def assert_names_word(self, word, text):
        self.assertRegex(text, rf"(?<![\w.]){re.escape(word)}(?![\w])",
                         f"the refusal names {word!r}")


class DrcKicadIsReadTest(_KicadDeclarationRead):
    """`drc = "kicad"` beside a complete `[eda.kicad]` is read, declaring no
    entry and leaving the interpreter undeclared."""

    def assert_read(self, text):
        declared = self.accepted(text)
        self.assertEqual(declared.entries, (), f"drc declares no entry; {text!r}")
        self.assertIsNone(declared.python)
        return declared

    def test_drc_kicad_naming_one_board_is_read(self):
        self.assert_read(f"{DRC_KICAD}\n{kicad_table(pcb=[FIXTURE_KICAD_PCB])}")

    def test_drc_kicad_naming_one_schematic_is_read(self):
        self.assert_read(f"{DRC_KICAD}\n{kicad_table(sch=[FIXTURE_KICAD_SCH])}")

    def test_drc_kicad_naming_a_board_and_a_schematic_is_read(self):
        self.assert_read(f"{DRC_KICAD}\n"
                         f"{kicad_table(pcb=[FIXTURE_KICAD_PCB], sch=[FIXTURE_KICAD_SCH])}")

    def test_absolute_kicad_files_inside_the_project_are_read(self):
        self.assert_read(f"{DRC_KICAD}\n" + kicad_table(
            pcb=[os.path.join(self.project, FIXTURE_KICAD_PCB)],
            sch=[os.path.join(self.project, FIXTURE_KICAD_SCH)]))

    def test_drc_kicad_beside_the_netlist_and_the_layout_is_read(self):
        declared = self.accepted(
            f"[eda.traits]\n{NETLIST_SKIDL}{LAYOUT_PERFBOARD}{DRC_TRAIT}\n\n{SKIDL_TABLE}\n"
            f"{BOARD_TABLE}\n{kicad_table(pcb=[FIXTURE_KICAD_PCB])}")
        self.assertEqual([e.key for e in declared.entries], ["module/layout/led_board"],
                         "the board's entry is read as before, and drc adds none")
        self.assertEqual([s.declared for s in declared.skidl], [FIXTURE_FILE])


class AnotherDrcToolIsRefusedTest(_KicadDeclarationRead):
    """`drc` maps only to `kicad`: any other value is refused naming the
    capability, the value and the vocabulary."""

    def test_drc_perfboard_is_refused_naming_the_vocabulary(self):
        detail, words = self.refused('[eda.traits]\ndrc = "perfboard"\n')
        self.assertIn("[eda.traits] drc", detail)
        self.assertIn("perfboard", detail)
        self.assertIn(VOCABULARY, words)

    def test_any_other_drc_tool_is_refused_naming_the_vocabulary(self):
        for value in ('"skidl"', '"kicad-cli"', '"KiCad"', "7"):
            with self.subTest(drc=value):
                detail, words = self.refused(
                    f"[eda.traits]\ndrc = {value}\n\n{kicad_table(pcb=[FIXTURE_KICAD_PCB])}")
                self.assertIn("[eda.traits] drc", detail)
                self.assertIn(VOCABULARY, words)

    def test_an_unknown_capability_names_the_vocabulary_with_drc(self):
        _detail, words = self.refused('[eda.traits]\nthermal = "elmer"\n')
        self.assertIn(VOCABULARY, words)


class DrcKicadAndItsTableAgreeTest(_KicadDeclarationRead):
    """`drc = "kicad"` needs a `[eda.kicad]` naming at least one file;
    `[eda.kicad]` needs the trait that names it."""

    def assert_names_what_to_add(self, text):
        _detail, words = self.refused(text)
        self.assertIn(KICAD_TABLE, words)
        cut = words.replace(KICAD_TABLE, "")
        self.assert_names_word("pcb", cut)
        self.assert_names_word("sch", cut)

    def test_drc_kicad_with_no_kicad_table_is_refused_naming_its_keys(self):
        self.assert_names_what_to_add(DRC_KICAD)

    def test_drc_kicad_with_an_empty_kicad_table_is_refused_naming_its_keys(self):
        self.assert_names_what_to_add(f"{DRC_KICAD}\n{KICAD_TABLE}\n")

    def test_drc_kicad_whose_lists_are_both_empty_is_refused_naming_the_table(self):
        detail, _words = self.refused(f"{DRC_KICAD}\n{kicad_table(pcb=[], sch=[])}")
        self.assertIn(KICAD_TABLE, detail)

    def test_a_kicad_table_with_no_traits_is_refused_naming_the_drc_trait_to_add(self):
        detail, words = self.refused(kicad_table(pcb=[FIXTURE_KICAD_PCB]))
        self.assertIn(KICAD_TABLE, detail)
        self.assertIn("[eda.traits]", words)
        self.assertIn(DRC_TRAIT, words)

    def test_a_kicad_table_beside_traits_without_drc_is_refused_naming_the_trait(self):
        detail, words = self.refused(
            f"[eda.traits]\n{NETLIST_SKIDL}\n{SKIDL_TABLE}\n{kicad_table(pcb=[FIXTURE_KICAD_PCB])}")
        self.assertIn(KICAD_TABLE, detail)
        self.assertIn(DRC_TRAIT, words)


class TheKicadTableIsClosedTest(_KicadDeclarationRead):
    """`[eda.kicad]` accepts `pcb` and `sch`; any other key is refused naming
    the table, the key and both accepted keys."""

    def test_an_unknown_key_in_eda_kicad_is_refused_naming_pcb_and_sch(self):
        for line in ('drc = ["x.kicad_dru"]', f'boards = ["{FIXTURE_KICAD_PCB}"]',
                     'severity = "all"'):
            key = line.split(" ", 1)[0]
            text = f"{DRC_KICAD}\n{kicad_table(pcb=[FIXTURE_KICAD_PCB])}{line}\n"
            with self.subTest(key=key):
                detail, words = self.refused(text)
                self.assertIn(f"{KICAD_TABLE} {key}", detail)
                cut = words.replace(f"{KICAD_TABLE} {key}", "")
                self.assert_names_word("pcb", cut)
                self.assert_names_word("sch", cut)

    def test_an_unknown_eda_key_names_kicad_among_the_keys_it_accepts(self):
        _detail, words = self.refused(
            f"[eda]\nheadless = true\n\n{DRC_KICAD}\n{kicad_table(pcb=[FIXTURE_KICAD_PCB])}")
        for accepted in ("python", "traits", "skidl", "perfboard", "kicad"):
            self.assert_names_word(accepted, words.replace("[eda] headless", ""))


class AKicadFileAtFaultIsRefusedTest(_KicadDeclarationRead):
    """Each field holds a list of existing files with its own suffix; any
    other value is refused naming `[eda.kicad]` and the field."""

    def assert_field_refused(self, field, value):
        text = f"{DRC_KICAD}\n{kicad_table(**{field: value})}"
        detail, _words = self.refused(text)
        self.assertIn(f"{KICAD_TABLE} {field}", detail, f"{text!r}")

    def test_a_missing_board_or_schematic_is_refused_naming_the_field(self):
        for field, missing in (("pcb", "kicad/absent.kicad_pcb"),
                               ("sch", "kicad/absent.kicad_sch")):
            with self.subTest(field=field):
                self.assert_field_refused(field, [missing])

    def test_a_missing_absolute_path_is_refused_naming_the_field(self):
        self.assert_field_refused("pcb", [os.path.join(self.project, "kicad", "gone.kicad_pcb")])

    def test_a_file_with_the_wrong_suffix_is_refused_naming_the_field(self):
        for field, wrong in (("pcb", FIXTURE_KICAD_SCH), ("sch", FIXTURE_KICAD_PCB),
                             ("pcb", FIXTURE_FILE), ("sch", FIXTURE_PERF)):
            with self.subTest(field=field, value=wrong):
                self.assert_field_refused(field, [wrong])

    def test_a_directory_or_a_missing_py_is_refused_naming_the_field(self):
        for value in ([FIXTURE_DIR], [MISSING_PATH]):
            with self.subTest(value=value):
                self.assert_field_refused("pcb", value)

    def test_a_value_that_is_not_a_list_is_refused_naming_the_field(self):
        for field, value in (("pcb", FIXTURE_KICAD_PCB), ("sch", FIXTURE_KICAD_SCH),
                             ("pcb", 7), ("sch", True)):
            with self.subTest(field=field, value=value):
                self.assert_field_refused(field, value)

    def test_an_item_that_is_not_a_path_is_refused_naming_the_field(self):
        for value in ([7], [""], [FIXTURE_KICAD_PCB, 7]):
            with self.subTest(value=value):
                self.assert_field_refused("pcb", value)

    def test_a_good_board_beside_a_bad_schematic_is_refused_naming_sch(self):
        text = (f"{DRC_KICAD}\n"
                f"{kicad_table(pcb=[FIXTURE_KICAD_PCB], sch=['kicad/absent.kicad_sch'])}")
        detail, _words = self.refused(text)
        self.assertIn(f"{KICAD_TABLE} sch", detail)


del _KicadDeclarationRead


if __name__ == "__main__":
    unittest.main()
