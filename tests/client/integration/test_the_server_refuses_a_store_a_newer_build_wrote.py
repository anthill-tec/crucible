"""The real server refuses a store a newer build wrote, untouched, in the words
the installer surfaces.

CR-CRU-071 AC5/AC8: a store whose `user_version` is above the schema version
this build speaks is REFUSED on open. The server does not start, says
`REFUSING TO OPEN <store>` and names the `<store>.pre-upgrade-<epoch>`
recovery point, and leaves the file byte-identical. The installer's upgrade
gate surfaces exactly that message when the restart fails
(`UpgradeIsGatedOnASafeMigrationTest` in
`tests/client/unit/test_cr071_upgrade_gate_and_restart.py`, which models the
journal around it with these same tokens); this drive proves the tokens are
the server's own.

Boots `bun run src/server.ts` over a scratch store, on an OS-assigned free
port declared beside it, never a live board's.
"""

import os
import shutil
import sqlite3
import subprocess
import tempfile
import unittest
from pathlib import Path

from tests.client.real_board import REPO_ROOT, _free_port

#: The tokens the installer-side fixtures model the server's refusal with.
REFUSAL_NEEDLE = "REFUSING TO OPEN"
BACKUP_SUFFIX_NEEDLE = "pre-upgrade"

#: A schema version no build of this server speaks.
FUTURE_SCHEMA_VERSION = 9999


class TheServerRefusesAStoreANewerBuildWroteTest(unittest.TestCase):

    def setUp(self):
        bun = shutil.which("bun")
        self.assertIsNotNone(bun, "this test boots the real server with `bun`")
        assert bun is not None
        self.bun = bun
        self.scratch = Path(tempfile.mkdtemp(prefix="server-store-too-new-"))
        self.addCleanup(shutil.rmtree, self.scratch, True)
        self.store = self.scratch / "crucible.db"
        db = sqlite3.connect(self.store)
        try:
            db.execute("CREATE TABLE written_by_a_newer_build (id INTEGER)")
            db.execute(f"PRAGMA user_version = {FUTURE_SCHEMA_VERSION}")
            db.commit()
        finally:
            db.close()
        (self.scratch / "crucible.toml").write_text(
            f'[server]\nhost = "127.0.0.1"\nport = {_free_port()}\n', encoding="utf-8")

    def boot(self):
        return subprocess.run(
            [self.bun, "run", "--no-env-file", "src/server.ts"], cwd=str(REPO_ROOT),
            env={**os.environ, "CRUCIBLE_DB": str(self.store)},
            capture_output=True, text=True, timeout=60, check=False)

    def test_the_server_refuses_the_store_naming_it_and_its_recovery_point(self):
        before = self.store.read_bytes()
        result = self.boot()
        where = (f"exit={result.returncode} stdout={result.stdout[-800:]!r} "
                 f"stderr={result.stderr[-1500:]!r}")
        self.assertNotEqual(result.returncode, 0, f"the server must not start; {where}")
        # The server's own refusal line; a CI host may echo it again as an
        # annotation, which is not the server speaking.
        refusals = [line for line in result.stderr.splitlines()
                    if REFUSAL_NEEDLE in line and not line.startswith("::")]
        self.assertTrue(refusals, f"the server states its refusal; {where}")
        refusal = refusals[0]
        self.assertIn(f"{REFUSAL_NEEDLE} {self.store}", refusal, where)
        self.assertIn(f"schema version {FUTURE_SCHEMA_VERSION}", refusal, where)
        self.assertIn(f".{BACKUP_SUFFIX_NEEDLE}-", refusal, where)
        self.assertEqual(self.store.read_bytes(), before,
                         f"a refused store is left byte-identical; {where}")
        self.assertEqual(sorted(p.name for p in self.scratch.iterdir()),
                         ["crucible.db", "crucible.toml"],
                         f"no quarantine copy and no fresh db beside it; {where}")


if __name__ == "__main__":
    unittest.main()
