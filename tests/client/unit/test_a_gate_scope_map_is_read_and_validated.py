"""A project's `[gate.scope]` table is read from its `crucible.toml`, and an
invalid one is refused naming the table and the entry.

The table maps each declared suite to the path globs that affect it
(`suites`), lists the globs that force a full gate (`full`), lists the globs
of paths that affect no suite (`ignore`), and names the git ref a change is
measured from (`base`, `develop` unless declared).

Driven in-process through the shared core every client loads
(`_crucible_axi.py`), bound to a temporary project dir, with the install dir
pointed at an empty temporary dir so only the test's own file is read:

    resolve_gate_scope_declaration() -> None | dict

- None when the project declares no `[gate.scope]` table;
- otherwise `{"suites": {<name>: [<glob>, ...]}, "full": [<glob>, ...],
  "ignore": [<glob>, ...], "base": <ref>}`, each field at its default when
  the table leaves it out (`{}`, `[]`, `[]`, `"develop"`);
- raises the core's `DeclarationRefused`, its message naming `[gate.scope]`
  and the entry at fault, for an invalid table.

No board and no subprocess.
"""

import os
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tests.client import load_client

TABLE = "[gate.scope]"
DEFAULT_BASE = "develop"
SUITE = "fleet-suite"


class _GateScopeCase(unittest.TestCase):
    """A fresh core bound to a temporary project, its install dir empty."""

    def setUp(self):
        self.axi = load_client("_crucible_axi.py")
        self.project = tempfile.mkdtemp(prefix="gate-scope-project-")
        self.addCleanup(shutil.rmtree, self.project, True)
        install = tempfile.mkdtemp(prefix="gate-scope-install-")
        self.addCleanup(shutil.rmtree, install, True)
        patch = mock.patch.object(self.axi, "_INSTALL_DIR", install)
        patch.start()
        self.addCleanup(patch.stop)
        self.axi.bind_project_dir(self.project)
        self.addCleanup(self.axi.bind_project_dir, None)

    def declare(self, text):
        Path(self.project, "crucible.toml").write_text(text, encoding="utf-8")

    def resolve(self):
        return self.axi.resolve_gate_scope_declaration()

    def assert_refused_naming(self, text, entry):
        """The table in `text` is refused, the message naming the table and
        `entry`."""
        self.declare(text)
        with self.assertRaises(self.axi.DeclarationRefused) as caught:
            self.resolve()
        message = str(caught.exception)
        self.assertIn(TABLE, message,
                      f"the refusal must name the table {TABLE}: {message!r}")
        self.assertIn(entry, message,
                      f"the refusal must name the entry {entry!r}: {message!r}")


class AValidGateScopeTableIsReadTest(_GateScopeCase):

    def test_suites_map_each_suite_name_to_its_path_globs(self):
        self.declare(
            "[gate.scope]\n"
            "[gate.scope.suites]\n"
            "unit = [\"clients/*.py\", \"tests/client/unit/**\"]\n"
            "\"integration/fleet\" = [\"tests/client/integration/**\"]\n")
        declared = self.resolve()
        self.assertEqual(declared, {
            "suites": {"unit": ["clients/*.py", "tests/client/unit/**"],
                       "integration/fleet": ["tests/client/integration/**"]},
            "full": [],
            "ignore": [],
            "base": DEFAULT_BASE,
        })

    def test_full_lists_its_globs(self):
        self.declare("[gate.scope]\nfull = [\"crucible.toml\", \"clients/_crucible_axi.py\"]\n")
        declared = self.resolve()
        self.assertEqual(declared["full"], ["crucible.toml", "clients/_crucible_axi.py"])
        self.assertEqual(declared["suites"], {})

    def test_ignore_lists_its_globs(self):
        self.declare("[gate.scope]\nignore = [\"docs/**\", \"*.md\"]\n")
        declared = self.resolve()
        self.assertEqual(declared["ignore"], ["docs/**", "*.md"])
        self.assertEqual(declared["full"], [],
                         "an ignore glob is not read as a full glob")
        self.assertEqual(declared["suites"], {})

    def test_ignore_defaults_to_an_empty_list(self):
        self.declare("[gate.scope]\nfull = [\"crucible.toml\"]\n")
        declared = self.resolve()
        self.assertIn("ignore", declared, f"ignore is read at its default: {declared!r}")
        self.assertEqual(declared["ignore"], [])

    def test_base_defaults_to_develop(self):
        self.declare("[gate.scope]\nfull = [\"crucible.toml\"]\n")
        self.assertEqual(self.resolve()["base"], DEFAULT_BASE)

    def test_base_can_be_declared(self):
        self.declare("[gate.scope]\nbase = \"main\"\n")
        declared = self.resolve()
        self.assertEqual(declared["base"], "main")
        self.assertNotEqual(declared["base"], DEFAULT_BASE)

    def test_an_empty_table_is_declared_with_every_field_at_its_default(self):
        self.declare("[gate.scope]\n")
        self.assertEqual(self.resolve(),
                         {"suites": {}, "full": [], "ignore": [], "base": DEFAULT_BASE},
                         "an empty [gate.scope] is declared, and distinct from none")

    def test_no_gate_scope_table_answers_none_declared(self):
        self.declare("[gate]\nskip = [\"pr\"]\n")
        self.assertIsNone(self.resolve(),
                          "a [gate] table with no scope declares no scope map")

    def test_no_crucible_toml_answers_none_declared(self):
        self.assertIsNone(self.resolve())

    def test_the_gate_skip_list_still_reads_beside_a_scope_table(self):
        self.declare("[gate]\nskip = [\"pr\", \"ci\"]\n\n"
                     "[gate.scope]\nfull = [\"crucible.toml\"]\n")
        self.assertEqual(self.resolve(),
                         {"suites": {}, "full": ["crucible.toml"], "ignore": [],
                          "base": DEFAULT_BASE})
        steps, source = self.axi.resolve_gate_skip(None)
        self.assertEqual(steps, ["pr", "ci"])
        self.assertIn(os.path.join(self.project, "crucible.toml"), source)


class AnInvalidGateScopeTableIsRefusedTest(_GateScopeCase):

    def test_an_unknown_key_is_refused_naming_it(self):
        self.assert_refused_naming(
            "[gate.scope]\nfull = [\"crucible.toml\"]\ncolour = \"blue\"\n", "colour")

    def test_a_suite_whose_globs_are_a_string_not_a_list_is_refused_naming_it(self):
        self.assert_refused_naming(
            f"[gate.scope.suites]\n\"{SUITE}\" = \"clients/**\"\n", SUITE)

    def test_a_suite_whose_globs_hold_a_non_string_is_refused_naming_it(self):
        self.assert_refused_naming(
            f"[gate.scope.suites]\n\"{SUITE}\" = [\"clients/**\", 7]\n", SUITE)

    def test_an_empty_glob_in_a_suite_is_refused_naming_the_suite(self):
        self.assert_refused_naming(
            f"[gate.scope.suites]\n\"{SUITE}\" = [\"clients/**\", \"\"]\n", SUITE)

    def test_an_empty_glob_in_full_is_refused_naming_full(self):
        self.assert_refused_naming("[gate.scope]\nfull = [\"\"]\n", "full")

    def test_full_that_is_not_a_list_is_refused_naming_full(self):
        self.assert_refused_naming("[gate.scope]\nfull = \"crucible.toml\"\n", "full")

    def test_ignore_that_is_not_a_list_is_refused_naming_ignore(self):
        self.assert_refused_naming("[gate.scope]\nignore = \"docs/**\"\n", "ignore")

    def test_an_empty_glob_in_ignore_is_refused_naming_ignore(self):
        self.assert_refused_naming("[gate.scope]\nignore = [\"docs/**\", \"\"]\n", "ignore")

    def test_a_non_string_in_ignore_is_refused_naming_ignore(self):
        self.assert_refused_naming("[gate.scope]\nignore = [\"docs/**\", 7]\n", "ignore")

    def test_base_that_is_not_a_string_is_refused_naming_base(self):
        self.assert_refused_naming("[gate.scope]\nbase = 7\n", "base")

    def test_suites_that_is_not_a_table_is_refused_naming_suites(self):
        self.assert_refused_naming("[gate.scope]\nsuites = [\"clients/**\"]\n", "suites")

    def test_a_scope_that_is_not_a_table_is_refused_naming_the_table(self):
        self.declare("[gate]\nscope = \"clients/**\"\n")
        with self.assertRaises(self.axi.DeclarationRefused) as caught:
            self.resolve()
        self.assertIn(TABLE, str(caught.exception))

    def test_an_absolute_glob_in_a_suite_is_refused_naming_the_glob(self):
        self.assert_refused_naming(
            f"[gate.scope.suites]\n\"{SUITE}\" = [\"/src/**\"]\n", "/src/**")

    def test_an_absolute_glob_in_full_is_refused_naming_full_and_the_glob(self):
        self.assert_refused_naming("[gate.scope]\nfull = [\"/crucible.toml\"]\n", "full")
        self.assert_refused_naming("[gate.scope]\nfull = [\"/crucible.toml\"]\n",
                                   "/crucible.toml")

    def test_a_glob_ending_in_a_slash_is_refused_naming_it(self):
        self.assert_refused_naming("[gate.scope]\nignore = [\"docs/\"]\n", "docs/")
        self.assert_refused_naming("[gate.scope]\nignore = [\"docs/\"]\n", "ignore")

    def test_a_glob_ending_in_a_slash_in_a_suite_is_refused_naming_the_suite(self):
        self.assert_refused_naming(
            f"[gate.scope.suites]\n\"{SUITE}\" = [\"src/**\", \"tests/\"]\n", SUITE)

    def test_a_valid_table_beside_the_refused_one_is_not_read_instead(self):
        """A refusal is not degraded to a default: the install's valid table
        is never read in place of the project's invalid one."""
        Path(self.axi._INSTALL_DIR, "crucible.toml").write_text(
            "[gate.scope]\nfull = [\"crucible.toml\"]\n", encoding="utf-8")
        self.assert_refused_naming("[gate.scope]\nbase = 7\n", "base")


if __name__ == "__main__":
    unittest.main()
