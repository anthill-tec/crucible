"""The `next` lane carries its RELEASE and its WAVE, in every client.

`next --release <label> --wave <n>` reads the server's decision for that
lane: each client's own `next`, run as a real subprocess against a recording
board double, sends both dimensions on its one `GET …/next` and answers with
the decision it read. The agreement criteria, which need the server's write
side, are the live-board module `test_next_lane_carries_release_and_wave`; the
in-process flag surface is `tests/client/unit/
test_next_takes_release_wave_and_track_but_no_agent.py`.

Integration: every drive starts a client process.
"""

import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import urllib.parse
from pathlib import Path

from tests.client.client_fleet_envelope_census_helpers import (
    declare_and_require_board,
)
from tests.client.fleet_client_table import client_files
from tests.client.live_run_harness import RecordingBoard, load_toon

#: Every client stack -> its script, from the fleet's one client table.
CLIENT_FILES = client_files()
CLIENTS = tuple(CLIENT_FILES)

PROJECT_KEY = "next-lane-fleet-key"
NEXT_PATH = f"/api/v2/projects/{PROJECT_KEY}/next"
RELEASE = "0.4.0"
WAVE = "6"
DECISION = {"ok": True, "decision": "NEXT", "cr": "NL-FLEET-001", "seq": 10,
            "release": RELEASE, "wave": WAVE}

# The env keys the fleet's `context` block reads, cleared so an ambient
# orchestrator session never colours a drive.
ENV_KEYS = ("WORKFLOW_WAVE", "WORKFLOW_ROLE", "WORKFLOW_CYCLE_ID",
            "WORKFLOW_CYCLE", "CRUCIBLE_AGENT_ID", "CRUCIBLE_PROJECT_KEY")


class EveryClientsNextReadsTheReleaseAndWaveItNamesTest(unittest.TestCase):
    """Each client's `next --release --wave` sends both on the one read and
    answers ok with the decision the board gave."""

    def setUp(self):
        self.tmpdir = tempfile.mkdtemp(prefix="next-lane-fleet-")
        self.addCleanup(shutil.rmtree, self.tmpdir, True)
        self.board = RecordingBoard()
        self.addCleanup(self.board.close)
        self.board.answer("GET", NEXT_PATH, DECISION, prefix=True)
        (Path(self.tmpdir) / ".env").write_text(
            f"CRUCIBLE_PROJECT_KEY={PROJECT_KEY}\n"
            f"CRUCIBLE_PROJECT_NAME=next-lane-fleet-project\n")
        self.toon = load_toon()

    def _next(self, client):
        script = CLIENT_FILES[client]
        declare_and_require_board(self.tmpdir, self.board.url, Path(script).name)
        env = {k: v for k, v in os.environ.items() if k not in ENV_KEYS}
        return subprocess.run(
            [sys.executable, str(script), "next", "--project-dir", self.tmpdir,
             "--release", RELEASE, "--wave", WAVE],
            cwd=self.tmpdir, env=env, capture_output=True, text=True,
            timeout=120)

    def _next_reads(self, since):
        return [path for _at, method, path, _body in self.board.events[since:]
                if method == "GET" and path.startswith(NEXT_PATH)]

    def test_every_clients_next_sends_the_release_and_wave_on_its_one_read(self):
        self.assertTrue(CLIENTS, "the fleet table names no client")
        for client in CLIENTS:
            with self.subTest(client=client):
                before = len(self.board.events)

                run = self._next(client)

                where = (f"{client}: stdout={run.stdout.strip()[:600]!r} "
                         f"stderr={run.stderr.strip()[-1500:]!r}")
                self.assertEqual(run.returncode, 0, where)
                reads = self._next_reads(before)
                self.assertEqual(len(reads), 1, f"exactly one next read; {where}")
                query = urllib.parse.parse_qs(urllib.parse.urlsplit(reads[0]).query)
                self.assertEqual(
                    (query.get("release"), query.get("wave")), ([RELEASE], [WAVE]),
                    f"the read carries the release and wave verbatim; "
                    f"read={reads[0]!r}; {where}")
                axi = self.toon.decode(run.stdout).get("axi") or {}
                self.assertEqual(
                    (axi.get("verb"), axi.get("ok"), axi.get("cr")),
                    ("next", True, DECISION["cr"]),
                    f"the envelope is the decision the board gave; {where}")


if __name__ == "__main__":
    unittest.main()
