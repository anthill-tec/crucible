"""A shipped CR's lost landing is recorded from its merge commit, on every
client.

    milestone --type cr-merged --cr <id> --label <id> --commit <sha> --agent <id>

The client resolves `<sha>` in the PROJECT's git repository and posts the
`cr-merged` milestone carrying the full sha as `commit` and the merge
commit's committer date (`git log -1 --format=%ct <sha>`, epoch seconds) as
`mergedAt`, so the board places the landing at the merge rather than at the
moment it was recorded. A commit git cannot resolve is refused before
anything is posted, and a board refusal is relayed: `ok: false`, the board's
own error and help, a non-zero exit; a help line that names the board's
address is not relayed, since an answer to a client names commands.

INTEGRATION: the project directory is a throwaway git-flow repository built
by a real local `git` (no global or system configuration, no hooks, no
signing) whose merge commit is not HEAD and whose author and committer dates
differ. The board is a scripted fake of `urllib.request.urlopen` that logs
every request; each client is driven in process through its real `main()`.
The tests run from this checkout, whose repository does not hold the scratch
commits, so a client resolving in the wrong repository cannot send them.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.fleet.integration.test_a_lost_landing_is_recorded_from_its_merge_commit
"""

import shutil
import subprocess
import unittest

from tests.client.a_lost_landing_is_recorded_from_its_merge_helpers import (
    AGENT,
    MERGE_AUTHORED_AT,
    MERGE_COMMITTED_AT,
    MERGED_TYPE,
    MILESTONES_PATH,
    SHIPPED_CR,
    UNKNOWN_COMMIT,
    MergeRepository,
    clear_fleet_context,
    clients,
    drive_milestone,
    git_environment,
    restore_fleet_context,
    scratch_project,
)
from tests.client.a_release_start_is_recorded_through_the_client_helpers import (
    PROJECT_KEY,
    UNREACHABLE_BOARD,
    ScriptedBoard,
)
from tests.client.client_fleet_envelope_census_helpers import declare_and_require_board
from tests.client.command_walk import server_addresses
from tests.client.live_run_harness import load_toon

RECORDED = (201, {"ok": True, "changed": True, "event": "evt-lost-landing"})

#: The refusals a guarded `cr-merged` post can meet, each in the board's own
#: `{ok: false, error, help}` shape.
BOARD_REFUSALS = (
    (400, "type must be one of: release, cr-merged, pre-merge-gate, release-gate",
     ["read the accepted milestone types back with GET /api/v2/projects"]),
    (404, f"no stored release names {SHIPPED_CR}, and it has no open plan",
     [f"history --cr {SHIPPED_CR}", "release --label <version> --crs <ids>"]),
    (409, f"{SHIPPED_CR} already has a landing at commit 1234567",
     [f"queue --cr {SHIPPED_CR}"]),
)


class LostLandingCase(unittest.TestCase):
    """A scratch git-flow repository as the project, declaring an unreachable
    board so only the scripted transport ever answers, with the fleet's
    context keys and git's user configuration cleared."""

    @classmethod
    def setUpClass(cls):
        cls.clients = clients()
        assert cls.clients, "no client found in the test install"
        cls.toon = load_toon()

    def setUp(self):
        root, self.project_dir = scratch_project("lost-landing-")
        self.addCleanup(shutil.rmtree, root, True)
        git_env = git_environment(root)
        git_env.start()
        self.addCleanup(git_env.stop)
        self.repo = MergeRepository(self.project_dir)
        with open(f"{self.project_dir}/.env", "w", encoding="utf-8") as fh:
            fh.write(f"CRUCIBLE_PROJECT_KEY={PROJECT_KEY}\n"
                     "CRUCIBLE_PROJECT_NAME=lost-landing-project\n")
        declare_and_require_board(self.project_dir, UNREACHABLE_BOARD,
                                  "a lost-landing drive")
        self.addCleanup(restore_fleet_context, clear_fleet_context())

    def drive(self, client, board, commit):
        return drive_milestone(
            self.clients[client], client, self.project_dir, self.toon,
            "--type", MERGED_TYPE, "--cr", SHIPPED_CR, "--label", SHIPPED_CR,
            "--commit", commit, urlopen=board)


class ALandingIsPostedAtItsMergeCommitTest(LostLandingCase):

    def test_the_post_carries_the_full_merge_sha_and_its_committer_date(self):
        # Fixture premises: the merge is not HEAD, its committer date is the
        # one the fixture set and differs from its author date, and this
        # checkout cannot resolve it.
        self.assertNotEqual(self.repo.merge, self.repo.head)
        self.assertEqual(self.repo.committer_date(self.repo.merge), MERGE_COMMITTED_AT)
        self.assertNotEqual(MERGE_AUTHORED_AT, MERGE_COMMITTED_AT)
        here = subprocess.run(
            ["git", "rev-parse", "--verify", "--quiet",
             f"{self.repo.abbreviated_merge}^{{commit}}"],
            capture_output=True, text=True, check=False)
        self.assertNotEqual(here.returncode, 0, "this checkout must not hold the scratch merge")
        for client in self.clients:
            with self.subTest(client=client):
                board = ScriptedBoard({("POST", MILESTONES_PATH): RECORDED})

                code, axi, err = self.drive(client, board, self.repo.abbreviated_merge)

                self.assertEqual(code, 0, f"[{client}] axi={axi!r} stderr={err!r}")
                self.assertIs(axi.get("ok"), True, f"[{client}] {axi!r}")
                posts = board.sent("POST", MILESTONES_PATH)
                self.assertEqual(len(posts), 1, f"[{client}] exactly one post; {board.requests!r}")
                body = posts[0][2]
                self.assertEqual(body.get("type"), MERGED_TYPE, f"[{client}] body={body!r}")
                self.assertEqual(body.get("commit"), self.repo.merge, f"[{client}] body={body!r}")
                self.assertEqual(body.get("mergedAt"), MERGE_COMMITTED_AT,
                                 f"[{client}] body={body!r}")
                self.assertIsInstance(body.get("mergedAt"), int, f"[{client}] body={body!r}")
                self.assertEqual(body.get("label"), SHIPPED_CR, f"[{client}] body={body!r}")
                self.assertEqual((body.get("context") or {}).get("cr"), SHIPPED_CR,
                                 f"[{client}] body={body!r}")
                self.assertEqual(body.get("agentId"), AGENT, f"[{client}] body={body!r}")

    def test_a_full_sha_given_is_posted_with_that_commits_date(self):
        for client in self.clients:
            with self.subTest(client=client):
                board = ScriptedBoard({("POST", MILESTONES_PATH): RECORDED})

                code, axi, err = self.drive(client, board, self.repo.merge)

                self.assertEqual(code, 0, f"[{client}] axi={axi!r} stderr={err!r}")
                posts = board.sent("POST", MILESTONES_PATH)
                self.assertEqual(len(posts), 1, f"[{client}] {board.requests!r}")
                self.assertEqual(posts[0][2].get("commit"), self.repo.merge,
                                 f"[{client}] body={posts[0][2]!r}")
                self.assertEqual(posts[0][2].get("mergedAt"), MERGE_COMMITTED_AT,
                                 f"[{client}] body={posts[0][2]!r}")


class ACommitGitCannotResolveIsRefusedBeforeAnythingIsPostedTest(LostLandingCase):

    def test_an_unknown_commit_is_refused_naming_it_and_nothing_is_posted(self):
        for client in self.clients:
            with self.subTest(client=client):
                # The board would record it: only the client's own check can
                # stop the post.
                board = ScriptedBoard({("POST", MILESTONES_PATH): RECORDED})

                code, axi, err = self.drive(client, board, UNKNOWN_COMMIT)

                self.assertNotEqual(code, 0, f"[{client}] axi={axi!r} stderr={err!r}")
                self.assertIs(axi.get("ok"), False, f"[{client}] {axi!r}")
                self.assertIn(UNKNOWN_COMMIT, str(axi.get("error") or ""),
                              f"[{client}] the refusal names the commit; {axi!r}")
                self.assertEqual(board.sent("POST", MILESTONES_PATH), [],
                                 f"[{client}] nothing posted; {board.requests!r}")

    def test_a_ref_that_names_no_commit_is_refused_and_nothing_is_posted(self):
        for client in self.clients:
            with self.subTest(client=client):
                board = ScriptedBoard({("POST", MILESTONES_PATH): RECORDED})

                code, axi, err = self.drive(client, board, "feature/never-merged")

                self.assertNotEqual(code, 0, f"[{client}] axi={axi!r} stderr={err!r}")
                self.assertIs(axi.get("ok"), False, f"[{client}] {axi!r}")
                self.assertIn("feature/never-merged", str(axi.get("error") or ""),
                              f"[{client}] {axi!r}")
                self.assertEqual(board.sent("POST", MILESTONES_PATH), [],
                                 f"[{client}] {board.requests!r}")


class ABoardRefusalIsRelayedWholeTest(LostLandingCase):

    def test_each_refusal_is_relayed_with_the_boards_error_and_its_help_but_no_address(self):
        for status, error, help_lines in BOARD_REFUSALS:
            for client in self.clients:
                with self.subTest(client=client, status=status):
                    board = ScriptedBoard({("POST", MILESTONES_PATH): (
                        status, {"ok": False, "error": error, "help": help_lines})})

                    code, axi, err = self.drive(client, board, self.repo.abbreviated_merge)

                    self.assertNotEqual(code, 0, f"[{client}] axi={axi!r} stderr={err!r}")
                    self.assertIs(axi.get("ok"), False, f"[{client}] {axi!r}")
                    self.assertEqual(len(board.sent("POST", MILESTONES_PATH)), 1,
                                     f"[{client}] posted once, never retried; {board.requests!r}")
                    self.assertIn(error, str(axi.get("error") or ""),
                                  f"[{client}] the board's error is relayed; {axi!r}")
                    relayed = [str(line) for line in axi.get("help") or []]
                    for line in help_lines:
                        if server_addresses(line):
                            self.assertNotIn(
                                line, relayed,
                                f"[{client}] a line naming the board's address is not "
                                f"relayed; {axi!r}")
                        else:
                            self.assertIn(line, relayed,
                                          f"[{client}] the board's help is relayed; {axi!r}")
                    self.assertEqual([line for line in relayed if server_addresses(line)], [],
                                     f"[{client}] no help line names a server address; {axi!r}")


if __name__ == "__main__":
    unittest.main()
