"""Every closed list of the fleet's clients is built from ONE table derived
from the production tuple `crucible_axi.manifest.CLIENT_STACKS`, so a new
client joins every list by construction and a list that leaves a client out
says why.

The table is `tests.client.fleet_client_table`:

- `fleet_clients(*, exempt=None)` -- `{stack: FleetClient}` for every stack in
  `manifest.CLIENT_STACKS`, minus the stacks `exempt` names. Each
  `FleetClient` carries `stack`, `script` (the client's path in the test
  install, `<install>/clients/<stack>-crucible.py`, the path the installer
  publishes for it) and `project_dir_variable` (the
  `$<X>_CRUCIBLE_PROJECT_DIR` its project resolution reads).
- `client_files(*, exempt=None)` -- `{stack: script}`, the same table.
- `exempt` maps a stack to the REASON it is out. A blank reason, or a stack
  that is not a client stack, is refused with `ValueError` naming the stack.

What is driven, and why it is not a reading of any source: the lists below
are module attributes, imported and read as VALUES. The new-client proof
patches the production tuple with a synthetic stack, imports the table and
every in-scope list afresh, and reads what they now hold. A list that
restated the client names would not grow; no file's text is consulted.

The in-scope lists are the ones with real behaviour behind them: the fleet
inventory table eleven suites import, the relative-project-dir resolution,
the `next` help drive, the `gate-run` / `gate-report` help drives, the
`plan-file` help drive, and the status dashboard's per-client project-dir
variable that the widened inventory loop indexes.
"""

import contextlib
import importlib
import sys
import unittest
from pathlib import Path
from unittest import mock

from crucible_axi import manifest
from tests.client import TEST_INSTALL_CLIENTS, TEST_INSTALL_DIR, fleet_client_table

TABLE_MODULE = "tests.client.fleet_client_table"

#: (module, attribute) of every in-scope list. Each is keyed by client stack.
IN_SCOPE_LISTS = (
    ("tests.client.cr054_fleet_inventory_helpers", "CLIENT_FILES"),
    ("tests.client.unit.test_a_relative_project_dir_resolves_absolute",
     "CLIENT_PROJECT_DIR_ENV"),
    ("tests.client.integration.test_next_lane_carries_release_and_wave_without_a_board",
     "CLIENT_FILES"),
    ("tests.client.integration.test_gate_names_the_release_it_gates_without_a_board",
     "CLIENT_FILES"),
    ("tests.client.plan_file_names_the_release_it_plans_helpers", "CLIENT_FILES"),
    ("tests.client.unit.test_status_speaks_json_to_programs", "PROJECT_DIR_ENV_VAR"),
)

#: The in-scope lists whose values are the clients' script paths.
SCRIPT_PATH_LISTS = tuple(entry for entry in IN_SCOPE_LISTS if entry[1] == "CLIENT_FILES")

SYNTHETIC = "synthetic"

_MISSING = object()


@contextlib.contextmanager
def _fleet_built_from(stacks):
    """The table and every in-scope list module, imported AFRESH while
    `manifest.CLIENT_STACKS` is `stacks`. Yields `{module name: module}`.

    `sys.modules` and the package attributes an import sets are restored on
    exit, so no list built from the patched tuple outlives the block.

    The tuple is patched on the `crucible_axi.manifest` that is live in
    `sys.modules` NOW, not on the copy this module bound at import time:
    another suite may have dropped and re-imported `crucible_axi` since,
    and the table, imported afresh below, reads the live copy."""
    names = (TABLE_MODULE,) + tuple(dict.fromkeys(name for name, _ in IN_SCOPE_LISTS))
    bound = []
    for name in names:
        parent_name, _, child = name.rpartition(".")
        parent = importlib.import_module(parent_name)
        bound.append((parent, child, getattr(parent, child, _MISSING)))
    try:
        live_manifest = importlib.import_module("crucible_axi.manifest")
        with mock.patch.object(live_manifest, "CLIENT_STACKS", tuple(stacks)), \
                mock.patch.dict(sys.modules):
            for name in names:
                sys.modules.pop(name, None)
            yield {name: importlib.import_module(name) for name in names}
    finally:
        for parent, child, value in bound:
            if value is _MISSING:
                if hasattr(parent, child):
                    delattr(parent, child)
            else:
                setattr(parent, child, value)


def _list_named(modules, module_name, attribute):
    return getattr(modules[module_name], attribute)


class TheFleetTableIsTheClientStacksTest(unittest.TestCase):
    """The one shared table holds exactly the production client stacks, at the
    paths the installer publishes, and every in-scope list is that table."""

    def test_the_table_names_every_client_stack_including_go_and_eda(self):
        table = fleet_client_table.fleet_clients()
        self.assertEqual(
            sorted(table), sorted(manifest.CLIENT_STACKS),
            f"the table must name exactly manifest.CLIENT_STACKS "
            f"{manifest.CLIENT_STACKS!r}; got {sorted(table)!r}")
        self.assertEqual(
            len(table), len(manifest.CLIENT_STACKS),
            f"one entry per client stack, no more; got {list(table)!r}")
        for stack in ("go", "eda"):
            self.assertIn(stack, table, f"the table must carry {stack}")
        for stack, client in table.items():
            self.assertEqual(
                client.stack, stack,
                f"the record keyed {stack!r} must name its own stack; "
                f"got {client.stack!r}")

    def test_each_clients_script_is_the_path_the_installer_publishes(self):
        published = manifest.build_manifest(str(TEST_INSTALL_DIR))["clients"]
        table = fleet_client_table.fleet_clients()
        self.assertEqual(
            {stack: str(client.script) for stack, client in table.items()},
            published,
            "each client's script must be the very path the installer's "
            "manifest publishes for its stack under the test install")
        self.assertEqual(
            fleet_client_table.client_files(),
            {stack: Path(path) for stack, path in published.items()},
            "client_files() must be the same table, stack -> script Path")
        absent = sorted(stack for stack, client in table.items()
                        if not Path(client.script).is_file())
        self.assertEqual(
            absent, [],
            f"every real client's script must exist in the test install "
            f"{TEST_INSTALL_CLIENTS}; absent: {absent!r}")

    def test_every_in_scope_list_is_the_whole_table(self):
        modules = {name: importlib.import_module(name)
                   for name in dict.fromkeys(name for name, _ in IN_SCOPE_LISTS)}
        short = {}
        for module_name, attribute in IN_SCOPE_LISTS:
            listed = set(_list_named(modules, module_name, attribute))
            if listed != set(manifest.CLIENT_STACKS):
                short[f"{module_name}.{attribute}"] = sorted(listed)
        self.assertEqual(
            short, {},
            f"every in-scope list must hold every client stack "
            f"{sorted(manifest.CLIENT_STACKS)!r} (none is exempted today); "
            f"these differ: {short!r}")
        for module_name, attribute in SCRIPT_PATH_LISTS:
            self.assertEqual(
                _list_named(modules, module_name, attribute),
                fleet_client_table.client_files(),
                f"{module_name}.{attribute} must be the table's client files")


class ANewClientJoinsEveryListByConstructionTest(unittest.TestCase):
    """A stack added to `CLIENT_STACKS` appears in every in-scope list with no
    edit to any list; a stack removed from it leaves every list."""

    def test_a_synthetic_stack_appears_in_every_in_scope_list(self):
        stacks = tuple(manifest.CLIENT_STACKS) + (SYNTHETIC,)
        with _fleet_built_from(stacks) as modules:
            missing = {}
            for module_name, attribute in IN_SCOPE_LISTS:
                listed = set(_list_named(modules, module_name, attribute))
                if listed != set(stacks):
                    missing[f"{module_name}.{attribute}"] = sorted(listed)
            self.assertEqual(
                missing, {},
                f"with {SYNTHETIC!r} added to CLIENT_STACKS, every in-scope "
                f"list must hold exactly {sorted(stacks)!r}; these did not: "
                f"{missing!r}")
            for module_name, attribute in SCRIPT_PATH_LISTS:
                self.assertEqual(
                    _list_named(modules, module_name, attribute)[SYNTHETIC],
                    TEST_INSTALL_CLIENTS / f"{SYNTHETIC}-crucible.py",
                    f"{module_name}.{attribute} must point the new stack at "
                    f"its own script in the test install")

    def test_a_stack_removed_from_client_stacks_leaves_every_in_scope_list(self):
        stacks = tuple(s for s in manifest.CLIENT_STACKS if s != "arduino")
        with _fleet_built_from(stacks) as modules:
            still = sorted(f"{module_name}.{attribute}"
                           for module_name, attribute in IN_SCOPE_LISTS
                           if "arduino" in _list_named(modules, module_name, attribute))
            self.assertEqual(
                still, [],
                f"a list built from CLIENT_STACKS cannot hold a stack the "
                f"tuple no longer carries; these still name arduino: {still!r}")
            for module_name, attribute in IN_SCOPE_LISTS:
                self.assertEqual(
                    set(_list_named(modules, module_name, attribute)), set(stacks),
                    f"{module_name}.{attribute} must hold exactly the "
                    f"remaining stacks")

    def test_the_new_stack_gets_the_installers_path_and_its_own_project_dir_variable(self):
        stacks = tuple(manifest.CLIENT_STACKS) + (SYNTHETIC,)
        with _fleet_built_from(stacks) as modules:
            table = modules[TABLE_MODULE].fleet_clients()
            live_manifest = importlib.import_module("crucible_axi.manifest")
            published = live_manifest.build_manifest(
                str(TEST_INSTALL_DIR))["clients"]
            self.assertEqual(
                str(table[SYNTHETIC].script), published[SYNTHETIC],
                "the new stack's script must be the path the installer "
                "would publish for it")
            self.assertEqual(
                table[SYNTHETIC].project_dir_variable,
                "SYNTHETIC_CRUCIBLE_PROJECT_DIR",
                "a new stack's project-dir variable follows the fleet's "
                "`$<STACK>_CRUCIBLE_PROJECT_DIR` shape")


class AnExemptionIsStatedNotImpliedTest(unittest.TestCase):
    """A list leaves a client out only through the table's exemption, which
    carries its reason; a blank reason or a non-client stack is refused."""

    def test_an_exempted_client_leaves_the_list_and_every_other_stays(self):
        exempt = {"eda": "reports stream rather than land inline"}
        expected = [s for s in manifest.CLIENT_STACKS if s != "eda"]
        table = fleet_client_table.fleet_clients(exempt=exempt)
        self.assertEqual(
            sorted(table), sorted(expected),
            f"exempting eda must remove eda and only eda; got {sorted(table)!r}")
        files = fleet_client_table.client_files(exempt=exempt)
        self.assertEqual(
            sorted(files), sorted(expected),
            f"client_files honours the same exemption; got {sorted(files)!r}")
        self.assertNotIn("eda", files)

    def test_an_exemption_without_a_reason_is_refused(self):
        for blank in ("", "   "):
            for build in (fleet_client_table.fleet_clients,
                          fleet_client_table.client_files):
                with self.subTest(reason=blank, build=build.__name__):
                    with self.assertRaises(ValueError) as caught:
                        build(exempt={"go": blank})
                    self.assertIn(
                        "go", str(caught.exception),
                        "the refusal must name the client exempted without "
                        "a reason")

    def test_an_exemption_naming_no_client_stack_is_refused(self):
        for build in (fleet_client_table.fleet_clients,
                      fleet_client_table.client_files):
            with self.subTest(build=build.__name__):
                with self.assertRaises(ValueError) as caught:
                    build(exempt={"cobol": "never shipped a client"})
                self.assertIn(
                    "cobol", str(caught.exception),
                    "an exemption for a stack CLIENT_STACKS does not carry "
                    "must be refused, naming it")


if __name__ == "__main__":
    unittest.main()
