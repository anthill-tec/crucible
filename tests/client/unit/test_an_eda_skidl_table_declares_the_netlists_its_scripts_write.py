"""`[eda.skidl] netlists` names the `.net` files a project's SKiDL scripts
write, and eda's reader reads it or refuses it.

- `netlists` is optional: a non-empty list of existing `.net` files, each
  relative to the project dir or absolute. It is read into the declaration as
  `skidl_netlists`, one entry per file in declared order, each carrying the
  path as declared (`declared`) and that path resolved against the project
  dir (`path`); a project that declares none reads `()`.
- A file that does not exist, a file whose suffix is not `.net`, a value
  that is not a list (a string, a number), an item that is not a path, and
  an empty list are each refused naming `[eda.skidl] netlists`, the file, and
  what the field takes (`.net` files) -- a refusal of the value, never of
  the key.

Every refusal is the shared `DeclarationRefused`, raised at the declaration
read -- before a verb could post anything.

The seam is eda's own `_read_declaration`, loaded by file path and driven
in-process over a temporary project dir holding the schema harness's path
fixture and a copy of the committed LED board netlist
(`tests/fixtures/skidl-netlists/led_board.net`). No process is spawned and no
board is touched.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.unit.test_an_eda_skidl_table_declares_the_netlists_its_scripts_write
"""

import json
import os
import shutil
import unittest

from tests.client.declaration_schema_harness import (
    FIXTURE_FILE,
    client,
    declaration_refused,
    new_project,
    write_path_fixture,
    write_toml,
)
from tests.client.skidl_erc_interpreter import LED_BOARD_NET

#: The trait that maps the netlist to SKiDL, and the SKiDL table naming the
#: path fixture's `.py` file as its one script.
NETLIST_SKIDL = '[eda.traits]\nnetlist = "skidl"\n'
SKIDL_SCRIPTS = f'[eda.skidl]\nscripts = ["{FIXTURE_FILE}"]\n'
#: How a refusal names the field.
NETLISTS_FIELD = "[eda.skidl] netlists"
#: Where the project keeps its netlists, relative to the project dir.
BOARD_NET = "boards/led/led_board.net"
SPARE_NET = "boards/spare/spare_board.net"
#: An existing file whose suffix is not `.net`: the same netlist, misnamed.
MISNAMED_NET = "boards/led/led_board.netlist"


class _NetlistsRead(unittest.TestCase):
    """A temporary project holding the path fixture and two netlists, read
    by eda's reader."""

    def setUp(self):
        self.eda = client("eda")
        self.project = new_project(self)
        write_path_fixture(self.project)
        for rel in (BOARD_NET, SPARE_NET, MISNAMED_NET):
            target = os.path.join(self.project, rel)
            os.makedirs(os.path.dirname(target), exist_ok=True)
            shutil.copyfile(LED_BOARD_NET, target)
        self.toml_path = os.path.join(self.project, "crucible.toml")

    @staticmethod
    def declaring(value):
        """The netlist trait, its one script, and `netlists = <value>`
        (`value` written as TOML)."""
        return f"{NETLIST_SKIDL}\n{SKIDL_SCRIPTS}netlists = {value}\n"

    def read(self, text):
        write_toml(self.project, text)
        return self.eda._read_declaration(self.project)

    def refused(self, text):
        """eda's refusal of `text`, backticks dropped; it names the file."""
        with self.assertRaises(declaration_refused("eda"),
                               msg=f"eda accepts {text!r}") as caught:
            self.read(text)
        detail = str(caught.exception).replace("`", "")
        self.assertIn(self.toml_path, detail, f"the refusal names the file; {detail!r}")
        return detail


class NetlistsAreReadTest(_NetlistsRead):

    def test_one_relative_netlist_is_read_as_declared_and_resolved(self):
        declaration = self.read(self.declaring(json.dumps([BOARD_NET])))
        self.assertEqual([(n.declared, n.path) for n in declaration.skidl_netlists],
                         [(BOARD_NET, os.path.join(self.project, BOARD_NET))])

    def test_two_netlists_are_read_in_declared_order(self):
        declaration = self.read(self.declaring(json.dumps([SPARE_NET, BOARD_NET])))
        self.assertEqual([n.declared for n in declaration.skidl_netlists],
                         [SPARE_NET, BOARD_NET])

    def test_an_absolute_netlist_is_read_as_its_own_path(self):
        absolute = os.path.join(self.project, BOARD_NET)
        declaration = self.read(self.declaring(json.dumps([absolute])))
        self.assertEqual([(n.declared, n.path) for n in declaration.skidl_netlists],
                         [(absolute, absolute)])

    def test_a_project_that_declares_no_netlists_reads_none(self):
        declaration = self.read(f"{NETLIST_SKIDL}\n{SKIDL_SCRIPTS}")
        self.assertEqual(tuple(declaration.skidl_netlists), ())
        self.assertEqual(len(declaration.skidl), 1, "the script is still read")


class AWrongNetlistsValueIsRefusedTest(_NetlistsRead):

    def assert_refused_naming_the_field(self, value, *named, declared=()):
        """`netlists = <value>` is refused naming the field, each of `named`,
        and the `.net` files the field takes -- said in the refusal's own
        words, not only inside a path it quotes (`declared`, the paths
        `value` names, and the file are set aside before that is read)."""
        detail = self.refused(self.declaring(value))
        self.assertIn(NETLISTS_FIELD, detail)
        for word in named:
            self.assertIn(word, detail)
        own_words = detail.replace(self.toml_path, "")
        for path in (*named, *declared):
            own_words = own_words.replace(path, "")
        self.assertIn(".net", own_words,
                      f"the refusal says the field takes .net files; {detail!r}")

    def test_a_netlist_that_does_not_exist_is_refused_naming_the_field_and_it(self):
        absent = "boards/led/absent_board.net"
        self.assert_refused_naming_the_field(json.dumps([BOARD_NET, absent]), absent,
                                             declared=(BOARD_NET,))

    def test_a_file_whose_suffix_is_not_net_is_refused_naming_the_field_and_it(self):
        for rel in (MISNAMED_NET, FIXTURE_FILE):
            with self.subTest(file=rel):
                self.assert_refused_naming_the_field(json.dumps([rel]), rel)

    def test_a_directory_named_like_a_netlist_is_refused(self):
        os.makedirs(os.path.join(self.project, "boards/folder.net"))
        self.assert_refused_naming_the_field(json.dumps(["boards/folder.net"]),
                                             declared=("boards/folder.net",))

    def test_a_value_that_is_not_a_list_is_refused_naming_the_field(self):
        for value in (json.dumps(BOARD_NET), "1", "true"):
            with self.subTest(value=value):
                self.assert_refused_naming_the_field(value, declared=(BOARD_NET,))

    def test_an_item_that_is_not_a_path_is_refused_naming_the_field(self):
        for value in ("[1]", '[""]'):
            with self.subTest(value=value):
                self.assert_refused_naming_the_field(value)

    def test_an_empty_list_is_refused_naming_the_field(self):
        self.assert_refused_naming_the_field("[]")


del _NetlistsRead

if __name__ == "__main__":
    unittest.main()
