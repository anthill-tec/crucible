"""An eda project declares its capabilities in `[eda.traits]` and each tool's
settings in its own table, and eda's reader refuses what it does not honour.

- `[eda.traits]` maps a capability to its tool; `netlist = "skidl"` and
  `layout = "perfboard"` are read. An unknown capability (`thermal`, `foo`,
  and a key such as `headless`) and an unknown tool (`netlist = "kicad"`,
  `layout = "kicad"`) are refused naming the vocabulary,
  `netlist (skidl), layout (perfboard), drc (kicad), sim (ngspice)`.
- `layout = "perfboard"` names `[[eda.perfboard.boards]]`: each board is
  one `module/layout/<document stem>` entry of framework `eda-perfboard`.
  The trait with no board (no table, an empty one, an empty `boards`) is
  refused naming `[[eda.perfboard.boards]]`; a board with no trait is
  refused naming `[eda.traits]` and `layout = "perfboard"`. Two boards whose
  documents share a file name, and a board whose key equals a `[targets]`
  key, are refused naming both. A board is closed: a key it does not list
  (`headless`, `env`, `netlists`, `paths`) is refused naming `document`,
  `results`, `height_limit_mm` and `netlist`.
- A `[targets.*]` entry of framework `eda-perfboard` is retired: bare, as it
  was declared, or beside a complete board, it is refused naming
  `[[eda.perfboard.boards]]` and `layout = "perfboard"`.
- The agreement: `netlist = "skidl"` with no `[eda.skidl]`, an empty one, or
  an empty `scripts` list is refused naming `[eda.skidl] scripts`;
  `[eda.skidl]` with no trait naming it is refused naming `[eda.traits]` and
  `netlist = "skidl"`.
- Closed tables: an unknown key in `[eda]` (`headless`, `env`) is refused
  naming the keys it accepts (`python`, `traits`, `skidl`, `perfboard`,
  `kicad`, `ngspice`); an
  unknown key in
  `[eda.skidl]` (`headless`) is refused naming `scripts`; an unknown
  key in `[eda.perfboard]` itself (`foo`) is refused naming `boards`.
- `[eda] erc` is retired: at any value, alone or beside a complete
  declaration, it is refused naming `[eda.skidl] scripts` and
  `netlist = "skidl"`.

Every refusal is the shared `DeclarationRefused`, raised at the declaration
read -- before a verb could post anything -- naming the file and the field.

The seam is eda's own `_read_declaration`, loaded by file path and driven
in-process over a temporary project dir holding the schema harness's path
fixture. No process is spawned and no board is touched.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.unit.test_an_eda_declaration_maps_each_capability_to_its_tool
"""

import os
import shutil
import unittest
from pathlib import Path

from tests.client.declaration_schema_harness import (
    FIXTURE_FILE,
    FIXTURE_PERF,
    FIXTURE_RESULTS,
    client,
    declaration_refused,
    new_project,
    write_path_fixture,
    write_toml,
)

#: The trait that maps the netlist to SKiDL, and the SKiDL table naming the
#: path fixture's `.py` file as its one script.
NETLIST_SKIDL = '[eda.traits]\nnetlist = "skidl"\n'
SKIDL_SCRIPTS = f'[eda.skidl]\nscripts = ["{FIXTURE_FILE}"]\n'
#: How a refusal names the vocabulary, the key a `netlist` trait needs, and
#: the trait a SKiDL table needs.
NETLIST_VOCABULARY = ("netlist (skidl), layout (perfboard), drc (kicad), "
                      "sim (ngspice)")
SKIDL_KEY = "[eda.skidl] scripts"
NETLIST_TRAIT = 'netlist = "skidl"'
#: The trait that maps the layout to Perfboard Studio, how crucible.toml
#: writes one board, and the trait a board needs.
LAYOUT_PERFBOARD = '[eda.traits]\nlayout = "perfboard"\n'
BOARDS = "[[eda.perfboard.boards]]"
LAYOUT_TRAIT = 'layout = "perfboard"'
#: The fields a board accepts.
BOARD_FIELDS = ("document", "results", "height_limit_mm", "netlist")
#: The second board's document and results, a copy of the path fixture's.
SPARE_PERF = "layout/spare_board.perf"
SPARE_RESULTS = "layout/spare_board-results"


def board(document=FIXTURE_PERF, results=FIXTURE_RESULTS, **extra):
    """One `[[eda.perfboard.boards]]` table; each of `extra` is added as
    `name = <TOML value>`."""
    lines = [BOARDS, f'document = "{document}"', f'results = "{results}"']
    lines += [f"{name} = {value}" for name, value in extra.items()]
    return "\n".join(lines) + "\n\n"


class _EdaDeclarationRead(unittest.TestCase):
    """A temporary project holding the path fixture, read by eda's reader."""

    def setUp(self):
        self.eda = client("eda")
        self.project = new_project(self)
        write_path_fixture(self.project)
        self.toml_path = os.path.join(self.project, "crucible.toml")

    def read(self, text):
        write_toml(self.project, text)
        return self.eda._read_declaration(self.project)

    def refused(self, text):
        """eda's refusal of `text`: `(its detail, its detail and help)`, each
        with backticks dropped, so `[eda] `erc`` reads `[eda] erc`. The
        refusal names the file."""
        with self.assertRaises(declaration_refused("eda"),
                               msg=f"eda accepts {text!r}") as caught:
            self.read(text)
        refusal = caught.exception
        detail = str(refusal).replace("`", "")
        words = " ".join([str(refusal), *map(str, getattr(refusal, "help", []))])
        self.assertIn(self.toml_path, detail, f"the refusal names the file; {detail!r}")
        return detail, words.replace("`", "")


class AnUnknownCapabilityOrToolIsRefusedTest(_EdaDeclarationRead):
    """Beside a complete `netlist = "skidl"`, a capability the vocabulary does
    not list is refused naming it; a tool its capability does not list is
    refused naming the tool. Each names the vocabulary."""

    def test_thermal_and_foo_are_each_refused_naming_the_capability_and_the_vocabulary(self):
        for capability, tool in (("thermal", "elmer"), ("foo", "skidl")):
            text = f'{NETLIST_SKIDL}{capability} = "{tool}"\n\n{SKIDL_SCRIPTS}'
            with self.subTest(capability=capability):
                detail, words = self.refused(text)
                self.assertIn(f"[eda.traits] {capability}", detail)
                self.assertIn(NETLIST_VOCABULARY, words)

    def test_a_key_that_is_no_capability_is_refused_naming_the_vocabulary(self):
        detail, words = self.refused(
            f"{NETLIST_SKIDL}headless = true\n\n{SKIDL_SCRIPTS}")
        self.assertIn("[eda.traits] headless", detail)
        self.assertIn(NETLIST_VOCABULARY, words)

    def test_netlist_kicad_is_refused_naming_the_tool_and_the_vocabulary(self):
        detail, words = self.refused('[eda.traits]\nnetlist = "kicad"\n')
        self.assertIn("[eda.traits] netlist", detail)
        self.assertIn("kicad", detail)
        self.assertIn(NETLIST_VOCABULARY, words)

    def test_layout_kicad_is_refused_naming_the_tool_and_the_vocabulary(self):
        detail, words = self.refused('[eda.traits]\nlayout = "kicad"\n')
        self.assertIn("[eda.traits] layout", detail)
        self.assertIn("kicad", detail)
        self.assertIn(NETLIST_VOCABULARY, words)


class ATraitAndItsToolTableAgreeTest(_EdaDeclarationRead):
    """`netlist = "skidl"` needs `[eda.skidl] scripts`; `[eda.skidl]` needs
    the trait that names it."""

    def test_netlist_skidl_with_no_skidl_table_is_refused_naming_the_scripts_key(self):
        _detail, words = self.refused(NETLIST_SKIDL)
        self.assertIn(SKIDL_KEY, words)

    def test_netlist_skidl_with_an_empty_skidl_table_is_refused_naming_the_scripts_key(self):
        _detail, words = self.refused(f"{NETLIST_SKIDL}\n[eda.skidl]\n")
        self.assertIn(SKIDL_KEY, words)

    def test_netlist_skidl_with_an_empty_scripts_list_is_refused_naming_the_scripts_key(self):
        detail, _words = self.refused(f"{NETLIST_SKIDL}\n[eda.skidl]\nscripts = []\n")
        self.assertIn(SKIDL_KEY, detail)

    def test_a_skidl_table_with_no_traits_is_refused_naming_the_netlist_trait_to_add(self):
        detail, words = self.refused(SKIDL_SCRIPTS)
        self.assertIn("[eda.skidl]", detail)
        self.assertIn("[eda.traits]", words)
        self.assertIn(NETLIST_TRAIT, words)

    def test_a_skidl_table_beside_traits_without_netlist_is_refused_naming_the_trait(self):
        detail, words = self.refused(f"[eda.traits]\n\n{SKIDL_SCRIPTS}")
        self.assertIn("[eda.skidl]", detail)
        self.assertIn(NETLIST_TRAIT, words)


class AClosedTableRefusesAKeyItDoesNotListTest(_EdaDeclarationRead):
    """`[eda]` accepts `python`, `traits` and `skidl`; `[eda.skidl]` accepts
    `scripts`, `env` and `netlists`. Anything else is refused naming the table, the
    key and what the table accepts."""

    def test_an_unknown_key_in_eda_is_refused_naming_the_keys_it_accepts(self):
        for line in ("headless = true", 'env = { KICAD8_SYMBOL_DIR = "/opt/symbols" }'):
            key = line.split(" ", 1)[0]
            text = f"[eda]\n{line}\n\n{NETLIST_SKIDL}\n{SKIDL_SCRIPTS}"
            with self.subTest(key=key):
                detail, words = self.refused(text)
                self.assertIn(f"[eda] {key}", detail)
                for accepted in ("python", "traits", "skidl", "perfboard", "kicad"):
                    self.assertIn(accepted, words,
                                  f"the refusal names the accepted key {accepted!r}")

    def test_an_unknown_key_in_eda_skidl_is_refused_naming_scripts(self):
        for line in ("headless = true",):
            key = line.split(" ", 1)[0]
            text = f"{NETLIST_SKIDL}\n{SKIDL_SCRIPTS}{line}\n"
            with self.subTest(key=key):
                detail, words = self.refused(text)
                self.assertIn(f"[eda.skidl] {key}", detail)
                self.assertIn("scripts", words.replace(f"[eda.skidl] {key}", ""))


class TheRetiredEdaErcIsRefusedTest(_EdaDeclarationRead):
    """`[eda] erc` names its new home, `[eda.skidl] scripts`, and the trait
    to add, `netlist = "skidl"`, whatever it holds and whatever is beside
    it."""

    def assert_retired(self, text):
        detail, words = self.refused(text)
        self.assertIn("[eda] erc", detail)
        self.assertIn(SKIDL_KEY, words)
        self.assertIn(NETLIST_TRAIT, words)

    def test_an_erc_naming_an_existing_script_is_refused_naming_its_new_home(self):
        self.assert_retired(f'[eda]\nerc = ["{FIXTURE_FILE}"]\n')

    def test_an_empty_erc_is_refused_naming_its_new_home(self):
        self.assert_retired("[eda]\nerc = []\n")

    def test_an_erc_beside_a_complete_skidl_declaration_is_refused_naming_its_new_home(self):
        self.assert_retired(f'[eda]\nerc = ["{FIXTURE_FILE}"]\n\n{NETLIST_SKIDL}\n{SKIDL_SCRIPTS}')


class _BoardDeclarationRead(_EdaDeclarationRead):
    """The path fixture plus a second board's `.perf` document, a byte-for-byte
    copy of the first under another file name."""

    def setUp(self):
        super().setUp()
        self.copy_document(SPARE_PERF)

    def copy_document(self, rel):
        target = Path(self.project, rel)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(Path(self.project, FIXTURE_PERF), target)
        return str(target)

    def entries(self, text):
        """`[(key, tier, framework, document, results, height)]` of the
        entries eda reads from `text`, in key order; a refusal fails the test,
        naming it."""
        try:
            declared = self.read(text)
        except declaration_refused("eda") as refusal:
            raise self.failureException(f"eda refuses {text!r}: {refusal}") from refusal
        return sorted((e.key, e.tier, e.framework, e.layout.document, e.layout.results,
                       e.layout.height_limit_mm)
                      for e in declared.entries if e.layout is not None)

    def at(self, rel):
        return os.path.join(self.project, rel)


class LayoutPerfboardDeclaresOneEntryPerBoardTest(_BoardDeclarationRead):
    """`layout = "perfboard"` beside its boards: each board is read as one
    `module/layout/<document stem>` entry of framework `eda-perfboard`, its
    document and results resolved against the project dir."""

    def test_one_board_is_read_as_one_module_layout_entry_keyed_by_its_document_stem(self):
        found = self.entries(f"{LAYOUT_PERFBOARD}\n{board(height_limit_mm=21.6)}")
        self.assertEqual(found, [("module/layout/led_board", "module", "eda-perfboard",
                                  self.at(FIXTURE_PERF), self.at(FIXTURE_RESULTS), 21.6)])

    def test_two_boards_are_read_as_two_entries_each_keyed_by_its_own_stem(self):
        found = self.entries(f"{LAYOUT_PERFBOARD}\n{board()}"
                             f"{board(SPARE_PERF, SPARE_RESULTS, height_limit_mm=13.5)}")
        self.assertEqual(found, [
            ("module/layout/led_board", "module", "eda-perfboard",
             self.at(FIXTURE_PERF), self.at(FIXTURE_RESULTS), None),
            ("module/layout/spare_board", "module", "eda-perfboard",
             self.at(SPARE_PERF), self.at(SPARE_RESULTS), 13.5)])

    def test_boards_beside_netlist_skidl_and_a_targets_entry_are_each_read(self):
        text = (f'[targets."unit"]\nframework = "eda-pytest"\npaths = ["tests/unit"]\n\n'
                f'[eda.traits]\nnetlist = "skidl"\nlayout = "perfboard"\n\n'
                f"{SKIDL_SCRIPTS}\n{board()}")
        try:
            declared = self.read(text)
        except declaration_refused("eda") as refusal:
            raise self.failureException(f"eda refuses {text!r}: {refusal}") from refusal
        self.assertEqual(sorted((e.key, e.framework) for e in declared.entries),
                         [("module/layout/led_board", "eda-perfboard"),
                          ("unit", "eda-pytest")])
        self.assertEqual([s.declared for s in declared.skidl], [FIXTURE_FILE])


class ALayoutTraitAndItsBoardsAgreeTest(_BoardDeclarationRead):
    """`layout = "perfboard"` needs at least one board; a board needs the
    trait that names it."""

    def test_layout_perfboard_with_no_board_is_refused_naming_the_boards_table(self):
        for text in (LAYOUT_PERFBOARD, f"{LAYOUT_PERFBOARD}\n[eda.perfboard]\n",
                     f"{LAYOUT_PERFBOARD}\n[eda.perfboard]\nboards = []\n"):
            with self.subTest(text=text):
                _detail, words = self.refused(text)
                self.assertIn(BOARDS, words)

    def test_a_board_with_no_traits_is_refused_naming_the_layout_trait_to_add(self):
        for text in (board(), f"[eda.traits]\n\n{board()}", f"{NETLIST_SKIDL}\n{SKIDL_SCRIPTS}\n{board()}"):
            with self.subTest(text=text):
                detail, words = self.refused(text)
                self.assertIn("eda.perfboard", detail)
                self.assertIn("[eda.traits]", words)
                self.assertIn(LAYOUT_TRAIT, words)


class ThePerfboardTableRefusesAKeyItDoesNotListTest(_BoardDeclarationRead):
    """`[eda.perfboard]` itself accepts `boards` and nothing else: any other
    key is refused naming the table, the key and `boards`, whether or not a
    board or the trait that names the table is declared beside it. The
    reader refuses it, so nothing runs and nothing is posted."""

    def test_a_key_other_than_boards_is_refused_naming_it_and_boards(self):
        stray = "[eda.perfboard]\nfoo = 1\n\n"
        for text in (f"{LAYOUT_PERFBOARD}\n{stray}{board()}",
                     f"{LAYOUT_PERFBOARD}\n{stray}",
                     f"{stray}{board()}"):
            with self.subTest(text=text):
                detail, words = self.refused(text)
                self.assertIn("[eda.perfboard] foo", detail)
                # Neither the faulty key nor the file counts as naming
                # `boards`.
                rest = words.replace("[eda.perfboard] foo", "").replace(self.toml_path, "")
                self.assertIn("boards", rest, "the refusal names the key it accepts, boards")


class TwoBoardsMayNotCollideTest(_BoardDeclarationRead):
    """Two boards whose documents share a file name would declare one key,
    and a board whose key equals a `[targets]` key would shadow it: each is
    refused naming both."""

    def test_two_documents_sharing_a_file_name_are_refused_naming_both(self):
        first = "layout/top/led_board.perf"
        second = "layout/bottom/led_board.perf"
        self.copy_document(first)
        self.copy_document(second)
        text = (f"{LAYOUT_PERFBOARD}\n{board(first, 'layout/top/results')}"
                f"{board(second, 'layout/bottom/results')}")
        detail, words = self.refused(text)
        self.assertIn(BOARDS, words)
        self.assertIn(first, detail)
        self.assertIn(second, detail)

    def test_a_board_key_equal_to_a_targets_key_is_refused_naming_both(self):
        text = ('[targets."module/layout/led_board"]\nframework = "eda-pytest"\n'
                'paths = ["tests/unit"]\n\n'
                f"{LAYOUT_PERFBOARD}\n{board()}")
        detail, words = self.refused(text)
        self.assertIn("[targets.", words)
        self.assertIn("module/layout/led_board", detail)
        self.assertIn(BOARDS, words)
        self.assertIn(FIXTURE_PERF, words)

    def test_two_boards_with_distinct_file_names_are_not_a_collision(self):
        found = self.entries(f"{LAYOUT_PERFBOARD}\n{board()}{board(SPARE_PERF, SPARE_RESULTS)}")
        self.assertEqual([key for key, *_rest in found],
                         ["module/layout/led_board", "module/layout/spare_board"])


class ABoardRefusesAKeyItDoesNotListTest(_BoardDeclarationRead):
    """A board accepts `document`, `results`, `height_limit_mm` and `netlist`:
    any other key -- P1's planned `headless`, `env` and `netlists` among them, and a
    field the retired target took -- is refused naming the board, the key
    and the keys it accepts."""

    def test_an_unknown_key_in_a_board_is_refused_naming_the_keys_it_accepts(self):
        for line in ("headless = true", 'env = { KICAD8_SYMBOL_DIR = "/opt/symbols" }',
                     'netlists = ["layout/led_board.net"]', 'paths = ["tests/unit"]',
                     'framework = "eda-perfboard"'):
            key, value = line.split(" = ", 1)
            text = f"{LAYOUT_PERFBOARD}\n{board(**{key: value})}"
            with self.subTest(key=key):
                detail, words = self.refused(text)
                self.assertIn("eda.perfboard.boards", detail)
                self.assertIn(key, detail)
                # Neither the faulty key nor the board's own paths count as
                # naming an accepted key.
                rest = words.replace(f"{BOARDS} {key}", "")
                for path in (self.toml_path, FIXTURE_PERF, FIXTURE_RESULTS):
                    rest = rest.replace(path, "")
                # A whole word: `netlists` never counts as naming `netlist`.
                for accepted in BOARD_FIELDS:
                    self.assertRegex(rest, rf"\b{accepted}\b",
                                     f"the refusal names the accepted key {accepted!r}")


class TheRetiredPerfboardTargetIsRefusedTest(_BoardDeclarationRead):
    """A `[targets.*]` entry of framework `eda-perfboard` names its new home,
    `[[eda.perfboard.boards]]`, and the trait to add, `layout =
    "perfboard"`, whatever it holds and whatever is beside it."""

    OLD = '[targets."module/layout"]\nframework = "eda-perfboard"\n'

    def assert_retired(self, text):
        detail, words = self.refused(text)
        self.assertIn("module/layout", detail)
        self.assertIn("eda-perfboard", detail)
        self.assertIn(BOARDS, words)
        self.assertIn(LAYOUT_TRAIT, words)

    def test_a_complete_perfboard_target_is_refused_naming_its_new_home(self):
        self.assert_retired(f'{self.OLD}document = "{FIXTURE_PERF}"\n'
                            f'results = "{FIXTURE_RESULTS}"\nheight_limit_mm = 20\n')

    def test_a_bare_perfboard_target_is_refused_naming_its_new_home(self):
        self.assert_retired(self.OLD)

    def test_a_perfboard_target_beside_a_complete_board_is_refused_naming_its_new_home(self):
        self.assert_retired(f'{self.OLD}document = "{SPARE_PERF}"\n'
                            f'results = "{SPARE_RESULTS}"\n\n{LAYOUT_PERFBOARD}\n{board()}')


if __name__ == "__main__":
    unittest.main()
