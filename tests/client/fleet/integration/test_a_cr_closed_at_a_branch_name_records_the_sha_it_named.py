"""A CR closed at a branch name records the full sha the branch named, and the
`cr-merged` repost its close names is stored on a real board.

    cr-close --commit develop --cr <id> --accept-failing-gate "<reason>" --agent <id>

`cr-close --commit <ref>` resolves a ref NAME in the project's git
repository: the plan closes with the FULL sha the ref names when the close
runs, never the text typed. A ref name git cannot resolve is refused before
anything is closed or posted. A HEX commit, full or abbreviated, is recorded
exactly as given, unless it is also the name of a branch or tag, which is
resolved like any ref name (the user's ruling); a hex commit needs no git
repository at all.

When the close's own `cr-merged` post fails, the repost its `help[]` names
(`milestone --type cr-merged ... --commit ...`) is stored by the board,
from the closed plan's merge commit, even after the branch has moved on; a marker at any other commit is still refused (409) and stores
nothing.

INTEGRATION: a real, throwaway board (`tests/client/real_board.py`: `bun run
src/server.ts` over a scratch store, on a free port, never a live one), with a
`RecordingProxy` in front of it that logs every request and, where a test
says so, answers the `cr-merged` post 503. No fake can prove this: the guard
that matches a repost to the closed plan's merge commit is the board's own.
The project is a scratch git-flow repository built by a real local `git`,
its `develop` branch at the merge commit; the python client is driven in
process through its real `main()`.

Invocation:
    .venv/bin/python clients/python-crucible.py integration \
        --start-dir tests/client/fleet/integration \
        --pattern test_a_cr_closed_at_a_branch_name_records_the_sha_it_named.py
"""

import json
import shlex
import shutil
import unittest
import urllib.request
from pathlib import Path

from tests.client.a_lost_landing_is_recorded_from_its_merge_helpers import (
    AFTER_MERGE_AT,
    AGENT,
    MERGE_COMMITTED_AT,
    MERGED_TYPE,
    MILESTONES_PATH,
    MergeRepository,
    _git,
    clear_fleet_context,
    clients,
    drive_milestone,
    drive_verb,
    git_environment,
    restore_fleet_context,
    scratch_project,
)
from tests.client.client_fleet_envelope_census_helpers import declare_and_require_board
from tests.client.live_run_harness import load_toon
from tests.client.real_board import RealBoard

BRANCH = "develop"
#: A ref name (not hex) no repository a test builds holds.
UNKNOWN_REF = "no-such-branch"
#: A hex commit no repository holds: recorded as given.
UNHELD_HEX = "feedc0de"
#: All-hex names a test gives a branch and a tag.
HEX_BRANCH = "cafe"
HEX_TAG = "deadbeef"
ACCEPT_REASON = "no gate runs in this scratch project"


class ACrClosedAtABranchNameRecordsTheShaItNamedTest(unittest.TestCase):

    real_board: RealBoard | None = None

    @classmethod
    def setUpClass(cls):
        cls.toon = load_toon()
        cls.client_path = clients()["python"]
        cls.real_board = None
        bun = shutil.which("bun")
        if bun is None:
            raise unittest.SkipTest(
                "the repost guard and the stored landing are the real board's: "
                "without `bun` there is no board to record to. A missing "
                "toolchain, not a passing assertion.")
        board = RealBoard(bun, "branch-name-close", proxy=True)
        cls.real_board = board
        registered = board.http("/api/v2/agents/register", {
            "projectKey": board.key, "agentId": AGENT, "role": "ORCHESTRATOR"})
        if not registered.get("ok"):
            board.close()
            cls.real_board = None
            raise AssertionError(f"registration failed: {registered!r}")

    @classmethod
    def tearDownClass(cls):
        board, cls.real_board = cls.real_board, None
        if board is not None:
            board.close()

    @property
    def board(self) -> RealBoard:
        board = self.real_board
        if board is None:
            raise RuntimeError("the scratch board was never started")
        return board

    @property
    def proxy(self):
        proxy = self.board.proxy
        if proxy is None:
            raise RuntimeError("the scratch board stands no proxy")
        return proxy

    def setUp(self):
        root, self.project_dir = scratch_project("branch-name-close-")
        self.addCleanup(shutil.rmtree, root, True)
        git_env = git_environment(root)
        git_env.start()
        self.addCleanup(git_env.stop)
        self.repo = MergeRepository(self.project_dir)
        # `develop` names the merge commit, as it does right after a merge;
        # the later commit stays in the repository as another commit.
        _git(self.project_dir, "reset", "-q", "--hard", self.repo.merge)
        self.assertEqual(_git(self.project_dir, "rev-parse", BRANCH), self.repo.merge,
                         "premise: the branch names the merge commit")
        self.board.install(self.project_dir)
        declare_and_require_board(self.project_dir, self.board.url,
                                  "a branch-name close on a real board")
        self.addCleanup(restore_fleet_context, clear_fleet_context())

    # ── the board ───────────────────────────────────────────────────────────

    def _patch(self, path, payload):
        request = urllib.request.Request(  # noqa: S310 - the scratch board's own http URL
            self.board.base + path, data=json.dumps(payload).encode(), method="PATCH",
            headers={"content-type": "application/json"})
        with urllib.request.urlopen(request, timeout=20) as response:  # noqa: S310
            answer = json.loads(response.read().decode())
        self.assertIs(answer.get("ok"), True, f"PATCH {path} failed: {answer!r}")

    def _plan_through_its_cycle(self, cr):
        """An open plan for `cr` whose one cycle is done: ready to close."""
        filed = self.board.http(f"/api/v2/projects/{self.board.key}/plans", {
            "agentId": AGENT, "cr": cr, "cycles": [{"label": "solo"}]})
        self.assertIs(filed.get("ok"), True, f"plan filing failed: {filed!r}")
        cycle = (f"/api/v2/projects/{self.board.key}/plans/{filed['planId']}"
                 f"/cycles/{filed['cycles'][0]['id']}")
        self._patch(cycle, {"agentId": AGENT, "status": "active"})
        self._patch(cycle, {"agentId": AGENT, "status": "done"})
        return filed["planId"]

    def _abort(self, plan_id):
        """Abort an open plan through the board's own route, freeing the lane."""
        aborted = self.board.http(
            f"/api/v2/projects/{self.board.key}/plans/{plan_id}/abort", {
                "agentId": AGENT, "userApproved": True,
                "reason": "the refused close left the plan open",
                "cause": "spec-design", "specRef": "CR-CRU-320"})
        self.assertIs(aborted.get("ok"), True, f"plan abort failed: {aborted!r}")

    def _plans(self, cr):
        """`(status, merge commit)` of every plan the board holds for `cr`."""
        read = self.board.http(f"/api/v2/projects/{self.board.key}/plans?cr={cr}")
        return [(p.get("status"), (p.get("merge") or {}).get("commit"))
                for p in read.get("plans") or []]

    def _landings(self, cr):
        read = self.board.http(
            f"/api/v2/projects/{self.board.key}/milestones"
            f"?type={MERGED_TYPE}&label={cr}")
        self.assertIs(read.get("ok"), True, f"landings read failed: {read!r}")
        return [(m.get("label"), m.get("commit"), m.get("mergedAt"))
                for m in read.get("milestones") or []]

    # ── the close ───────────────────────────────────────────────────────────

    def _green_gate(self, cr):
        """A passing full `pre-merge-gate` for `cr` on the board: its close
        needs no `--accept-failing-gate`."""
        posted = self.board.http(MILESTONES_PATH, {
            "projectKey": self.board.key, "agentId": AGENT,
            "type": "pre-merge-gate", "label": cr,
            "outcome": "pass", "passed": 1, "failed": 0})
        self.assertIs(posted.get("ok"), True, f"gate post failed: {posted!r}")

    def _close(self, cr, commit, project_dir=None, accept=True):
        accepting = ("--accept-failing-gate", ACCEPT_REASON) if accept else ()
        return drive_verb(
            self.client_path, "python", project_dir or self.project_dir, self.toon,
            "cr-close", "--commit", commit, "--cr", cr, *accepting)

    def _close_at_the_branch_with_the_marker_post_failing(self, cr):
        """`cr-close` the CR at `develop`, its `cr-merged` post answered 503;
        asserts the plan closed at the full sha the branch named and no marker
        is stored. Answers the close's envelope."""
        self._plan_through_its_cycle(cr)

        def fail_the_marker(method, path, body):
            posted = json.loads(body) if body else {}
            if method == "POST" and path == MILESTONES_PATH and posted.get("type") == MERGED_TYPE:
                return 503, b'{"ok": false, "error": "the board is unavailable"}'
            return None

        self.proxy.intercept = fail_the_marker
        try:
            code, axi, err = self._close(cr, BRANCH)
        finally:
            self.proxy.intercept = None
        self.assertEqual(code, 1, f"axi={axi!r} stderr={err!r}")
        self.assertIs(axi.get("ok"), False, f"{axi!r}")
        self.assertEqual(self._plans(cr), [("closed", self.repo.merge)],
                         f"the plan closes at the full sha `{BRANCH}` named; "
                         f"axi={axi!r}")
        self.assertEqual(self._landings(cr), [], "premise: the marker was not recorded")
        return axi

    def _move_the_branch_on(self):
        """A commit on `develop` after the close: the branch no longer names
        the merge."""
        Path(self.project_dir, "MOVED").write_text("after the close\n", encoding="utf-8")
        _git(self.project_dir, "add", "MOVED")
        _git(self.project_dir, "commit", "-q", "-m", "after the close",
             authored_at=AFTER_MERGE_AT + 1000, committed_at=AFTER_MERGE_AT + 1000)
        moved = _git(self.project_dir, "rev-parse", BRANCH)
        self.assertNotEqual(moved, self.repo.merge, "premise: the branch moved on")

    # ── the tests ───────────────────────────────────────────────────────────

    def test_a_cr_closed_at_a_branch_name_records_the_full_sha_the_branch_named(self):
        cr = "BRANCH-CLOSE-1"
        self._plan_through_its_cycle(cr)

        code, axi, err = self._close(cr, BRANCH)

        self.assertEqual(code, 0, f"axi={axi!r} stderr={err!r}")
        self.assertIs(axi.get("ok"), True, f"{axi!r}")
        self.assertEqual(self._plans(cr), [("closed", self.repo.merge)],
                         f"the plan records the full sha, not `{BRANCH}`")
        self.assertEqual([(label, commit) for label, commit, _at in self._landings(cr)],
                         [(cr, self.repo.merge)],
                         "the close's cr-merged marker is stored once, at the "
                         "sha the branch named")

    def test_a_ref_git_cannot_resolve_is_refused_before_anything_is_closed_or_posted(self):
        cr = "BRANCH-CLOSE-2"
        plan_id = self._plan_through_its_cycle(cr)
        # The refused close leaves this plan open on the module's one plan
        # lane: abort it afterwards, so the next test can file its own.
        self.addCleanup(self._abort, plan_id)
        start = self.proxy.count()

        code, axi, err = self._close(cr, UNKNOWN_REF)

        self.assertEqual(code, 1, f"axi={axi!r} stderr={err!r}")
        self.assertEqual((axi.get("verb"), axi.get("ok")), ("cr-close", False), f"{axi!r}")
        self.assertIn(UNKNOWN_REF, str(axi.get("error")),
                      f"the refusal names the ref git could not resolve; {axi!r}")
        self.assertEqual(axi.get("help"),
                         [f'cr-close --commit <sha> --cr {cr} '
                          f'--accept-failing-gate "<reason>" --agent {AGENT}'],
                         "the re-run carries the gate acceptance the close was "
                         "given, so the gate does not refuse it")
        self.assertEqual(self._plans(cr), [("open", None)], "nothing was closed")
        self.assertEqual(self._landings(cr), [], "nothing was posted")
        plan_path = f"/api/v2/projects/{self.board.key}/plans/{plan_id}"
        writes = [(r["method"], r["path"]) for r in self.proxy.since(start)
                  if r["method"] != "GET"
                  and (r["path"] == plan_path or r["path"] == MILESTONES_PATH)]
        self.assertEqual(writes, [], "neither the plan nor a milestone was written")

    def test_a_refused_ref_on_a_green_gate_offers_a_re_run_without_a_gate_acceptance(self):
        cr = "BRANCH-CLOSE-5"
        plan_id = self._plan_through_its_cycle(cr)
        self.addCleanup(self._abort, plan_id)
        self._green_gate(cr)

        code, axi, err = self._close(cr, UNKNOWN_REF, accept=False)

        self.assertEqual(code, 1, f"axi={axi!r} stderr={err!r}")
        self.assertEqual((axi.get("verb"), axi.get("ok")), ("cr-close", False), f"{axi!r}")
        self.assertIn(UNKNOWN_REF, str(axi.get("error")), f"{axi!r}")
        self.assertEqual(axi.get("help"), [f"cr-close --commit <sha> --cr {cr} --agent {AGENT}"],
                         "a close given no gate acceptance is offered none")
        self.assertEqual(self._plans(cr), [("open", None)], "nothing was closed")
        self.assertEqual(self._landings(cr), [], "nothing was posted")

    def _assert_closed_as_given(self, cr, commit, project_dir):
        self._plan_through_its_cycle(cr)

        code, axi, err = self._close(cr, commit, project_dir)

        self.assertEqual(code, 0, f"axi={axi!r} stderr={err!r}")
        self.assertIs(axi.get("ok"), True, f"{axi!r}")
        self.assertEqual(self._plans(cr), [("closed", commit)],
                         "a hex commit is recorded unchanged, never "
                         "expanded or refused")

    def test_an_abbreviated_sha_that_names_no_branch_or_tag_is_recorded_exactly_as_given(self):
        # Control (the user's ruling): an abbreviation git could expand is
        # still recorded as typed when no branch or tag bears it as a name.
        self._assert_closed_as_given("HEX-CLOSE-1", self.repo.abbreviated_merge,
                                     self.project_dir)

    def test_a_made_up_hex_commit_in_a_directory_git_does_not_know_is_recorded_exactly_as_given(self):
        root, bare_dir = scratch_project("hex-close-no-git-")
        self.addCleanup(shutil.rmtree, root, True)
        self.board.install(bare_dir)
        declare_and_require_board(bare_dir, self.board.url,
                                  "a hex close in a non-git directory")
        self._assert_closed_as_given("HEX-CLOSE-2", UNHELD_HEX, bare_dir)

    def test_an_all_hex_branch_or_tag_name_is_resolved_to_the_full_sha_it_names(self):
        # The branch and the tag name the later commit, not the merge
        # `develop` names, so the sha recorded is the one the name chose.
        _git(self.project_dir, "branch", HEX_BRANCH, self.repo.head)
        _git(self.project_dir, "tag", HEX_TAG, self.repo.head)
        for cr, name in (("HEX-BRANCH-1", HEX_BRANCH), ("HEX-TAG-1", HEX_TAG)):
            with self.subTest(cr=cr, name=name):
                self._plan_through_its_cycle(cr)

                code, axi, err = self._close(cr, name)

                self.assertEqual(code, 0, f"axi={axi!r} stderr={err!r}")
                self.assertIs(axi.get("ok"), True, f"{axi!r}")
                self.assertEqual(axi.get("commit"), self.repo.head, f"{axi!r}")
                self.assertEqual(self._plans(cr), [("closed", self.repo.head)],
                                 f"the plan records the full sha `{name}` names")
                self.assertEqual(
                    [(label, commit) for label, commit, _at in self._landings(cr)],
                    [(cr, self.repo.head)],
                    "the close's cr-merged marker is stored at that sha")

    def test_the_repost_cr_close_names_after_a_branch_name_close_is_stored_after_the_branch_moved(self):
        cr = "BRANCH-CLOSE-3"
        axi = self._close_at_the_branch_with_the_marker_post_failing(cr)
        remedy = [step for step in (shlex.split(s) for s in axi.get("help") or [])
                  if step[:1] == ["milestone"]]
        self.assertEqual(len(remedy), 1, f"one remedy step: {axi.get('help')!r}")
        self._move_the_branch_on()

        code, posted, err = drive_verb(
            self.client_path, "python", self.project_dir, self.toon, *remedy[0])

        self.assertEqual(code, 0, f"axi={posted!r} stderr={err!r}")
        self.assertIs(posted.get("ok"), True, f"{posted!r}")
        self.assertEqual(self._landings(cr), [(cr, self.repo.merge, MERGE_COMMITTED_AT)])

    def test_after_a_branch_name_close_a_marker_at_another_commit_is_refused_and_nothing_is_stored(self):
        cr = "BRANCH-CLOSE-4"
        self._close_at_the_branch_with_the_marker_post_failing(cr)

        code, posted, err = drive_milestone(
            self.client_path, "python", self.project_dir, self.toon,
            "--type", MERGED_TYPE, "--cr", cr, "--label", cr,
            "--commit", self.repo.head)

        self.assertEqual(code, 1, f"axi={posted!r} stderr={err!r}")
        self.assertIs(posted.get("ok"), False, f"{posted!r}")
        error = str(posted.get("error"))
        self.assertIn("409", error, f"{posted!r}")
        self.assertIn(f"already holds the landing of {cr}", error, f"{posted!r}")
        self.assertEqual(self._landings(cr), [])


if __name__ == "__main__":
    unittest.main()
