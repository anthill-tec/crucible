"""A `[[eda.perfboard.boards]]` board may name the `.net` netlist its layout
was imported from, and eda's reader reads it or refuses it.

- A board's `netlist` is optional: an existing `.net` file, relative to the
  project dir or absolute. It is read into the board's layout as `netlist`,
  that path resolved against the project dir; a board that declares none
  reads None.
- A board's netlist need not be listed in `[eda.skidl] netlists` (a `.net`
  can come from elsewhere): a project mapping no netlist capability at all,
  and one whose `[eda.skidl] netlists` lists another file, each read it.
  Two boards may share one netlist.
- A file that does not exist, a directory, a file whose suffix is not
  `.net`, an empty string and a value that is not a string (a number, a
  list) are each refused naming `[[eda.perfboard.boards]]`, `netlist`, and
  what the field takes (a `.net` file) -- a refusal of the value, never of
  the key.
- `netlist` beside an `eda-pytest` or an `eda-gate` `[targets]` entry is
  refused naming the entry's table and `netlist`, as the other board fields
  are.

Every refusal is the shared `DeclarationRefused`, raised at the declaration
read -- before a verb could post anything.

The seam is eda's own `_read_declaration`, loaded by file path and driven
in-process over a temporary project dir holding the schema harness's path
fixture (its `layout/led_board.perf`) and copies of the committed LED board
netlist (`tests/fixtures/skidl-netlists/led_board.net`). No process is
spawned and no board is touched.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.unit.test_an_eda_perfboard_board_declares_the_netlist_its_layout_was_imported_from
"""

import json
import os
import shutil
import unittest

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
from tests.client.skidl_erc_interpreter import LED_BOARD_NET

#: The trait that maps the layout to Perfboard Studio, and how crucible.toml
#: writes one board.
LAYOUT_PERFBOARD = '[eda.traits]\nlayout = "perfboard"\n'
BOARDS = "[[eda.perfboard.boards]]"
#: How a refusal names the field.
NETLIST_FIELD = f"{BOARDS} netlist"
#: Where the project keeps its netlists, relative to the project dir.
BOARD_NET = "nets/led_board.net"
OTHER_NET = "nets/spare_board.net"
#: An existing file whose suffix is not `.net`: the same netlist, misnamed.
MISNAMED_NET = "nets/led_board.netlist"
#: A complete `[targets]` entry of each eda framework a target may name,
#: over the path fixture's `.py` file.
TARGETS_ENTRIES = {
    "eda-pytest": f'framework = "eda-pytest"\npaths = ["{FIXTURE_FILE}"]\n',
    "eda-gate": (f'framework = "eda-gate"\nscript = "{FIXTURE_FILE}"\n'
                 'stream = { codec = "crucible-events", path = "env:CRUCIBLE_STREAM" }\n'),
}
#: The second board's document, a copy of the path fixture's.
SPARE_PERF = "layout/spare_board.perf"
SPARE_RESULTS = "layout/spare_board-results"


def board(document=FIXTURE_PERF, results=FIXTURE_RESULTS, netlist=None):
    """One `[[eda.perfboard.boards]]` table; `netlist`, when given, is
    written as the TOML value it already is."""
    lines = [BOARDS, f'document = "{document}"', f'results = "{results}"']
    if netlist is not None:
        lines.append(f"netlist = {netlist}")
    return "\n".join(lines) + "\n\n"


class _BoardNetlistRead(unittest.TestCase):
    """A temporary project holding the path fixture, a second `.perf`
    document and three copies of the LED board netlist (one misnamed), read
    by eda's reader."""

    def setUp(self):
        self.eda = client("eda")
        self.project = new_project(self)
        write_path_fixture(self.project)
        shutil.copyfile(os.path.join(self.project, FIXTURE_PERF),
                        os.path.join(self.project, SPARE_PERF))
        for rel in (BOARD_NET, OTHER_NET, MISNAMED_NET):
            target = os.path.join(self.project, rel)
            os.makedirs(os.path.dirname(target), exist_ok=True)
            shutil.copyfile(LED_BOARD_NET, target)
        self.toml_path = os.path.join(self.project, "crucible.toml")

    def read(self, text):
        write_toml(self.project, text)
        return self.eda._read_declaration(self.project)

    def layouts(self, text):
        """`{entry key: layout}` of every board `text` declares."""
        return {entry.key: entry.layout for entry in self.read(text).entries
                if entry.layout is not None}

    def refused(self, text):
        """eda's refusal of `text`, backticks dropped; it names the file."""
        with self.assertRaises(declaration_refused("eda"),
                               msg=f"eda accepts {text!r}") as caught:
            self.read(text)
        detail = str(caught.exception).replace("`", "")
        self.assertIn(self.toml_path, detail, f"the refusal names the file; {detail!r}")
        return detail


class ABoardsNetlistIsReadTest(_BoardNetlistRead):

    def test_a_relative_netlist_is_read_resolved_against_the_project_dir(self):
        found = self.layouts(f"{LAYOUT_PERFBOARD}\n{board(netlist=json.dumps(BOARD_NET))}")
        self.assertEqual(list(found), ["module/layout/led_board"])
        self.assertEqual(found["module/layout/led_board"].netlist,
                         os.path.join(self.project, BOARD_NET))

    def test_an_absolute_netlist_is_read_as_its_own_path(self):
        absolute = os.path.join(self.project, BOARD_NET)
        found = self.layouts(f"{LAYOUT_PERFBOARD}\n{board(netlist=json.dumps(absolute))}")
        self.assertEqual(found["module/layout/led_board"].netlist, absolute)

    def test_a_board_that_declares_no_netlist_reads_none(self):
        found = self.layouts(f"{LAYOUT_PERFBOARD}\n{board()}")
        self.assertIsNone(found["module/layout/led_board"].netlist)

    def test_two_boards_may_share_one_netlist_each_reading_it(self):
        shared = json.dumps(BOARD_NET)
        found = self.layouts(f"{LAYOUT_PERFBOARD}\n{board(netlist=shared)}"
                             f"{board(SPARE_PERF, SPARE_RESULTS, netlist=shared)}")
        self.assertEqual({key: layout.netlist for key, layout in found.items()},
                         {"module/layout/led_board": os.path.join(self.project, BOARD_NET),
                          "module/layout/spare_board": os.path.join(self.project, BOARD_NET)})

    def test_one_board_with_a_netlist_beside_one_without_reads_each_as_declared(self):
        found = self.layouts(f"{LAYOUT_PERFBOARD}\n{board(netlist=json.dumps(BOARD_NET))}"
                             f"{board(SPARE_PERF, SPARE_RESULTS)}")
        self.assertEqual({key: layout.netlist for key, layout in found.items()},
                         {"module/layout/led_board": os.path.join(self.project, BOARD_NET),
                          "module/layout/spare_board": None})

    def test_a_netlist_no_skidl_table_lists_is_read(self):
        # The project maps both capabilities, and `[eda.skidl] netlists`
        # lists another file than the board's.
        text = ('[eda.traits]\nnetlist = "skidl"\nlayout = "perfboard"\n\n'
                f'[eda.skidl]\nscripts = ["{FIXTURE_FILE}"]\n'
                f"netlists = {json.dumps([OTHER_NET])}\n\n"
                f"{board(netlist=json.dumps(BOARD_NET))}")
        declaration = self.read(text)
        self.assertEqual([n.declared for n in declaration.skidl_netlists], [OTHER_NET])
        (entry,) = [e for e in declaration.entries if e.layout is not None]
        self.assertEqual(entry.layout.netlist, os.path.join(self.project, BOARD_NET))


class AWrongBoardNetlistIsRefusedTest(_BoardNetlistRead):

    def assert_refused_naming_the_field(self, value, *named, declared=()):
        """A board's `netlist = <value>` is refused naming the field, each of
        `named`, and the `.net` file the field takes -- said in the refusal's
        own words, not only inside a path it quotes (`declared`, the paths
        `value` names, the board's own paths and the file are set aside
        before that is read)."""
        detail = self.refused(f"{LAYOUT_PERFBOARD}\n{board(netlist=value)}")
        self.assertIn(NETLIST_FIELD, detail)
        for word in named:
            self.assertIn(word, detail)
        own_words = detail.replace(self.toml_path, "")
        for path in (*named, *declared, FIXTURE_PERF, FIXTURE_RESULTS):
            own_words = own_words.replace(path, "")
        self.assertIn(".net", own_words,
                      f"the refusal says the field takes a .net file; {detail!r}")

    def test_a_netlist_that_does_not_exist_is_refused_naming_the_field_and_it(self):
        absent = "nets/absent_board.net"
        self.assert_refused_naming_the_field(json.dumps(absent), absent)

    def test_an_absolute_netlist_that_does_not_exist_is_refused(self):
        absent = os.path.join(self.project, "nets", "absent_board.net")
        self.assert_refused_naming_the_field(json.dumps(absent), absent)

    def test_a_file_whose_suffix_is_not_net_is_refused_naming_the_field_and_it(self):
        for rel in (MISNAMED_NET, FIXTURE_FILE, FIXTURE_PERF):
            with self.subTest(file=rel):
                self.assert_refused_naming_the_field(json.dumps(rel), rel)

    def test_a_directory_named_like_a_netlist_is_refused(self):
        os.makedirs(os.path.join(self.project, "nets/folder.net"))
        self.assert_refused_naming_the_field(json.dumps("nets/folder.net"),
                                             declared=("nets/folder.net",))

    def test_a_value_that_is_not_a_string_is_refused_naming_the_field(self):
        for value in ("1", "true", json.dumps([BOARD_NET])):
            with self.subTest(value=value):
                self.assert_refused_naming_the_field(value, declared=(BOARD_NET,))

    def test_an_empty_string_is_refused_naming_the_field(self):
        self.assert_refused_naming_the_field('""')


class TheTargetsEntriesRefuseABoardsNetlistTest(_BoardNetlistRead):
    """`netlist` is a board's field: beside an `eda-pytest` or `eda-gate`
    `[targets]` entry it is refused naming the entry's table and the field,
    never the framework."""

    def test_netlist_beside_each_targets_framework_is_refused_naming_it(self):
        for framework, body in TARGETS_ENTRIES.items():
            with self.subTest(framework=framework):
                detail = self.refused(f'[targets."integration/net"]\n{body}'
                                      f"netlist = {json.dumps(BOARD_NET)}\n")
                self.assertIn('[targets."integration/net"] netlist', detail)
                self.assertNotIn('[targets."integration/net"] framework', detail)

    def test_the_same_entries_without_netlist_are_read(self):
        for framework, body in TARGETS_ENTRIES.items():
            with self.subTest(framework=framework):
                declaration = self.read(f'[targets."integration/net"]\n{body}')
                self.assertEqual([(e.key, e.framework) for e in declaration.entries],
                                 [("integration/net", framework)])


del _BoardNetlistRead

if __name__ == "__main__":
    unittest.main()
