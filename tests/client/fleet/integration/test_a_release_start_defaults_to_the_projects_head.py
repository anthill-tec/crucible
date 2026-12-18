"""A `release-start` with no `--commit` records the PROJECT's HEAD, on every
client.

    release-start --label <X> --agent <id>

sends `{agentId, commit}` with `commit` the project's `git rev-parse HEAD` --
the repository of the project directory the client works in, never the
directory the client was started from.

INTEGRATION: the project directory is a throwaway git repository built by a
real local `git` (no global or system configuration, no hooks, no signing),
with two commits so HEAD is not the root commit. The board is the scripted
fake of `urllib.request.urlopen`; each client is driven in process through
its real `main()`. The tests run from this checkout, whose own HEAD differs
from the scratch repository's, so a client reading the wrong repository
sends the wrong sha.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.fleet.integration.test_a_release_start_defaults_to_the_projects_head
"""

import os
import subprocess
import unittest
from pathlib import Path
from unittest import mock

from tests.client.a_release_start_is_recorded_through_the_client_helpers import (
    AGENT,
    LABEL,
    START_PATH,
    ReleaseStartCase,
    ScriptedBoard,
)


class AStartWithNoCommitRecordsTheProjectsHeadTest(ReleaseStartCase):

    def prepare_project(self):
        empty_config = os.path.join(self.tmpdir, "..", f"{os.path.basename(self.tmpdir)}.gitconfig")
        empty_config = os.path.realpath(empty_config)
        Path(empty_config).write_text("", encoding="utf-8")
        self.addCleanup(os.remove, empty_config)
        env = mock.patch.dict(os.environ, {
            "GIT_CONFIG_GLOBAL": empty_config,
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_AUTHOR_NAME": "release-start-fixture",
            "GIT_AUTHOR_EMAIL": "release-start-fixture@example.invalid",
            "GIT_COMMITTER_NAME": "release-start-fixture",
            "GIT_COMMITTER_EMAIL": "release-start-fixture@example.invalid",
        })
        env.start()
        self.addCleanup(env.stop)
        for name in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"):
            os.environ.pop(name, None)
        self.git("init", "-q", "-b", "release/" + LABEL)
        Path(self.tmpdir, "VERSION").write_text("0.0.0\n", encoding="utf-8")
        self.git("add", "VERSION")
        self.git("commit", "-q", "-m", "baseline")
        self.root_commit = self.git("rev-parse", "HEAD")
        Path(self.tmpdir, "VERSION").write_text(f"{LABEL}\n", encoding="utf-8")
        self.git("add", "VERSION")
        self.git("commit", "-q", "-m", "set the version")
        self.head = self.git("rev-parse", "HEAD")

    def git(self, *args):
        """Run git in the scratch project; a fixture that cannot build its
        repository is a fixture bug, so a failure raises."""
        return subprocess.run(
            ["git", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", *args],
            cwd=self.tmpdir, check=True, capture_output=True, text=True).stdout.strip()

    def test_the_start_carries_the_project_directorys_head_commit(self):
        # Fixture premises: two distinct commits, and this checkout's HEAD is
        # neither, so the sha sent names the repository it came from.
        self.assertNotEqual(self.head, self.root_commit)
        here = subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True,
                              text=True, check=False).stdout.strip()
        self.assertNotEqual(here, self.head)
        for client in self.clients:
            with self.subTest(client=client):
                started = {"label": LABEL, "startedAt": 1797000000, "startCommit": self.head}
                board = ScriptedBoard({
                    ("POST", START_PATH): (200, {"ok": True, "changed": True, "release": started}),
                })

                code, axi, err = self.drive(client, board, "--label", LABEL)

                self.assertEqual(code, 0, f"[{client}] axi={axi!r} stderr={err!r}")
                starts = board.sent("POST", START_PATH)
                self.assertEqual(len(starts), 1,
                                 f"[{client}] exactly one start; {board.requests!r}")
                _method, _path, body = starts[0]
                self.assertEqual(body.get("commit"), self.head, f"[{client}] body={body!r}")
                self.assertEqual(body.get("agentId"), AGENT, f"[{client}] body={body!r}")
                self.assertEqual(axi.get("release"), started, f"[{client}] {axi!r}")

    def test_a_given_commit_overrides_the_projects_head(self):
        for client in self.clients:
            with self.subTest(client=client):
                started = {"label": LABEL, "startedAt": 1797000000,
                           "startCommit": self.root_commit}
                board = ScriptedBoard({
                    ("POST", START_PATH): (200, {"ok": True, "changed": True, "release": started}),
                })

                code, axi, err = self.drive(client, board, "--label", LABEL,
                                            "--commit", self.root_commit)

                self.assertEqual(code, 0, f"[{client}] axi={axi!r} stderr={err!r}")
                starts = board.sent("POST", START_PATH)
                self.assertEqual(len(starts), 1, f"[{client}] {board.requests!r}")
                self.assertEqual(starts[0][2].get("commit"), self.root_commit,
                                 f"[{client}] body={starts[0][2]!r}")


if __name__ == "__main__":
    unittest.main()
