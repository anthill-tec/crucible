"""An eda project declares its capabilities in `[eda.traits]` and each tool's
settings in its own table, and eda's reader refuses what it does not honour.

- `[eda.traits]` maps a capability to its tool; `netlist = "skidl"` is read.
  An unknown capability (`sim`, `drc`, `foo`, and a key such as `headless`)
  and an unknown tool (`netlist = "kicad"`) are refused naming the
  vocabulary, `netlist (skidl)` among it.
- The agreement: `netlist = "skidl"` with no `[eda.skidl]`, an empty one, or
  an empty `scripts` list is refused naming `[eda.skidl] scripts`;
  `[eda.skidl]` with no trait naming it is refused naming `[eda.traits]` and
  `netlist = "skidl"`.
- Closed tables: an unknown key in `[eda]` (`headless`, `env`) is refused
  naming the keys it accepts (`python`, `traits`, `skidl`); an unknown key in
  `[eda.skidl]` (`netlists`, `env`) is refused naming `scripts`.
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
import unittest

from tests.client.declaration_schema_harness import (
    FIXTURE_FILE,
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
#: How a refusal names SKiDL in the vocabulary, the key a `netlist` trait
#: needs, and the trait a SKiDL table needs.
NETLIST_VOCABULARY = "netlist (skidl)"
SKIDL_KEY = "[eda.skidl] scripts"
NETLIST_TRAIT = 'netlist = "skidl"'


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

    def test_sim_drc_and_foo_are_each_refused_naming_the_capability_and_the_vocabulary(self):
        for capability, tool in (("sim", "ngspice"), ("drc", "kicad"), ("foo", "skidl")):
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
    `scripts`. Anything else is refused naming the table, the key and what
    the table accepts."""

    def test_an_unknown_key_in_eda_is_refused_naming_the_keys_it_accepts(self):
        for line in ("headless = true", 'env = { KICAD8_SYMBOL_DIR = "/opt/symbols" }'):
            key = line.split(" ", 1)[0]
            text = f"[eda]\n{line}\n\n{NETLIST_SKIDL}\n{SKIDL_SCRIPTS}"
            with self.subTest(key=key):
                detail, words = self.refused(text)
                self.assertIn(f"[eda] {key}", detail)
                for accepted in ("python", "traits", "skidl"):
                    self.assertIn(accepted, words,
                                  f"the refusal names the accepted key {accepted!r}")

    def test_an_unknown_key_in_eda_skidl_is_refused_naming_scripts(self):
        for line in (f'netlists = ["{FIXTURE_FILE}"]',
                     'env = { KICAD8_SYMBOL_DIR = "/opt/symbols" }'):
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


if __name__ == "__main__":
    unittest.main()
