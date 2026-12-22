"""The installer ships the session report schema and the session verbs' module
beside the clients, and its manifest lists the schema.

A dispatcher finds the session report schema through the install, so the
install owes:

  - LAY-DOWN. The `[fleet]` stage lays the packaged schema down at
    `<target-dir>/clients/crucible-session-report.schema.json`, and the shared
    module that carries the four session verbs at
    `<target-dir>/clients/_crucible_session.py`, each byte-equal to its
    packaged copy.
  - MANIFEST. `crucible-clients.json` lists the schema as
    `session_report_schema: {"path": <that path>, "version": <int>}`, the
    version read from the packaged copy, as `declaration_schema` is; so
    `build_manifest(<empty dir>)` lists it with no installed fleet.

Every test installs into its own scratch root under `/tmp`
(`SandboxedInstallMixin`): `[server]` and `[unit]` stubbed, the rest real.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.unit.test_the_installer_ships_the_session_report_schema
"""

import json
import os
import unittest
from pathlib import Path

from tests.client import CLIENT_SOURCE_DIR
from tests.client.session_verbs_harness import (
    MANIFEST_KEY,
    PACKAGED_SCHEMA,
    SCHEMA_NAME,
    SESSION_MODULE,
    SandboxedInstallMixin,
    read_schema,
)


class TheInstallLaysTheSessionFilesDownTest(SandboxedInstallMixin, unittest.TestCase):

    def assert_landed_byte_equal(self, name, source):
        landed = os.path.join(self.installed_clients, name)
        self.assertTrue(source.is_file(), f"no packaged {name} at {source}")
        self.assertTrue(os.path.isfile(landed),
                        f"no {name} at {landed}; clients/ holds "
                        f"{sorted(os.listdir(self.installed_clients))}")
        self.assertEqual(source.read_bytes(), Path(landed).read_bytes(),
                         f"the installed {name} is byte-equal to the packaged one")

    def test_an_install_lays_the_schema_down_beside_the_clients(self):
        self.install_once()
        self.assert_landed_byte_equal(SCHEMA_NAME, PACKAGED_SCHEMA)

    def test_an_install_lays_the_session_verbs_module_down_beside_the_clients(self):
        self.install_once()
        self.assert_landed_byte_equal(SESSION_MODULE, CLIENT_SOURCE_DIR / SESSION_MODULE)


class TheManifestListsTheSessionSchemaTest(SandboxedInstallMixin, unittest.TestCase):

    def test_the_installed_manifest_lists_the_schema_path_and_its_version(self):
        self.install_once()
        document = json.loads(Path(self.manifest_file).read_text(encoding="utf-8"))
        self.assertEqual(
            {"path": self.installed_schema, "version": read_schema(self)["version"]},
            document.get(MANIFEST_KEY),
            f"manifest keys={sorted(document)}")

    def test_the_listed_path_holds_the_listed_version(self):
        self.install_once()
        listed = json.loads(Path(self.manifest_file).read_text(encoding="utf-8")).get(MANIFEST_KEY)
        self.assertIsInstance(listed, dict, f"{MANIFEST_KEY}={listed!r}")
        on_disk = json.loads(Path(listed["path"]).read_text(encoding="utf-8"))
        self.assertEqual(on_disk["version"], listed["version"])
        self.assertIs(type(listed["version"]), int)

    def test_build_manifest_lists_the_schema_with_no_installed_fleet(self):
        empty = os.path.join(self.root, "empty")
        os.makedirs(empty)
        document = self.manifest.build_manifest(empty)
        self.assertEqual(
            {"path": os.path.join(empty, "clients", SCHEMA_NAME),
             "version": read_schema(self)["version"]},
            document.get(MANIFEST_KEY))
        self.assertEqual([], os.listdir(empty), "build_manifest writes nothing")


if __name__ == "__main__":
    unittest.main()
