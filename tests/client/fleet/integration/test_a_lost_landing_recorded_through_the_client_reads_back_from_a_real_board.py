"""A shipped CR's lost landing, recorded through the client from its merge
commit, reads back from a real board at the merge's date.

    milestone --type cr-merged --cr <id> --label <id> --commit <abbrev> --agent <id>
    GET /api/v2/projects/<key>/milestones?type=cr-merged&label=<id>

The CR is one a stored release names and the board holds no landing for (no
plan, no `cr-merged` record): the class the board reports as lost. The
client resolves the abbreviated merge sha in the project's git repository and
posts the full sha and the merge commit's committer date; the board stores
the landing, and its landings read answers it once, at that commit and date.

INTEGRATION: a real, throwaway board (`tests/client/real_board.py`: `bun run
src/server.ts` over a scratch store, on a free port, never a live one). No
fake can prove this: the guard that accepts the post and the stored landing
are the board's own. The project is a scratch git-flow repository built by a
real local `git`; the python client is driven in process through its real
`main()`.

The `landings` verb shows such a landing beside the closed plans, at its
merge commit and date, marked recovered from its merge.

A CR closed through `cr-close` whose own `cr-merged` post failed holds a
closed plan and no marker: the remedy `cr-close` names in its `help[]`
(`milestone --type cr-merged ... --commit <merge>`) records that marker on the
real board, from the plan's own merge commit; another commit is refused and
stores nothing. The failed post is the board's real one made to fail: a
`RecordingProxy` in front of the board answers the `cr-merged` post 503 and
forwards everything else.

A release recorded today stores no CR list (a post's `crs` is only a
cross-check), but the releases this repairs were recorded when one was
stored. So the fixture records the release through the route and then sets
that list on the scratch store's own record, as the board-side suites do,
and reads it back off the releases read before anything is asserted.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.fleet.integration.test_a_lost_landing_recorded_through_the_client_reads_back_from_a_real_board
"""

import json
import os
import shlex
import shutil
import sqlite3
import unittest
import urllib.request

from tests.client.a_lost_landing_is_recorded_from_its_merge_helpers import (
    AGENT,
    MERGE_COMMITTED_AT,
    MERGED_TYPE,
    SHIPPED_CR,
    MergeRepository,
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

#: The release that shipped the CR: its tag commit and ship date, both
#: before the landing is recorded and neither the merge's.
RELEASE = "0.5.0"
RELEASE_COMMIT = "5e1ea5ed0c0ffee0123456789abcdef012345678"
RELEASED_AT = 1783000000

#: A second CR the release names, recorded only by the `landings` test.
LISTED_CR = "LOST-LANDING-2"

#: CRs closed through `cr-close` whose `cr-merged` post fails; no release
#: names them.
REMEDIED_CR = "LOST-MARKER-1"
OTHER_COMMIT_CR = "LOST-MARKER-2"
ACCEPT_REASON = "no gate runs in this scratch project"


class ALostLandingReadsBackFromARealBoardTest(unittest.TestCase):

    real_board: RealBoard | None = None

    @classmethod
    def setUpClass(cls):
        cls.toon = load_toon()
        cls.client_path = clients()["python"]
        cls.real_board = None
        bun = shutil.which("bun")
        if bun is None:
            raise unittest.SkipTest(
                "the guard and the stored landing are the real board's: "
                "without `bun` there is no board to record to. A missing "
                "toolchain, not a passing assertion.")
        board = RealBoard(bun, "lost-landing-e2e", proxy=True)
        cls.real_board = board
        try:
            cls._ship_the_release(board)
        except BaseException:
            board.close()
            cls.real_board = None
            raise

    @property
    def board(self) -> RealBoard:
        board = self.real_board
        if board is None:
            raise RuntimeError("the scratch board was never started")
        return board

    @staticmethod
    def _ship_the_release(board):
        registered = board.http("/api/v2/agents/register", {
            "projectKey": board.key, "agentId": AGENT, "role": "ORCHESTRATOR"})
        assert registered.get("ok"), f"registration failed: {registered!r}"
        recorded = board.http("/api/v2/milestones", {
            "projectKey": board.key, "agentId": AGENT, "type": "release",
            "label": RELEASE, "commit": RELEASE_COMMIT, "releasedAt": RELEASED_AT})
        assert recorded.get("ok"), f"release record failed: {recorded!r}"
        db = sqlite3.connect(os.path.join(board.tmpdir, "crucible.db"), timeout=20)
        try:
            with db:
                changed = db.execute(
                    "UPDATE milestones SET payload = json_set(payload, '$.crs', json(?)) "
                    "WHERE id = ?", (json.dumps([SHIPPED_CR, LISTED_CR]),
                                     recorded["event"])).rowcount
        finally:
            db.close()
        assert changed == 1, f"the release record was not found: {recorded!r}"
        releases = board.http(f"/api/v2/projects/{board.key}/releases")
        shipped = [r for r in releases.get("releases") or [] if r.get("version") == RELEASE]
        assert len(shipped) == 1 and SHIPPED_CR in (shipped[0].get("crs") or []), (
            f"the release does not name the CR: {releases!r}")

    @classmethod
    def tearDownClass(cls):
        board, cls.real_board = cls.real_board, None
        if board is not None:
            board.close()

    def setUp(self):
        root, self.project_dir = scratch_project("lost-landing-e2e-")
        self.addCleanup(shutil.rmtree, root, True)
        git_env = git_environment(root)
        git_env.start()
        self.addCleanup(git_env.stop)
        self.repo = MergeRepository(self.project_dir)
        self.board.install(self.project_dir)
        declare_and_require_board(self.project_dir, self.board.url,
                                  "a lost-landing record on a real board")
        self.addCleanup(restore_fleet_context, clear_fleet_context())

    def _landings(self, cr=SHIPPED_CR):
        read = self.board.http(
            f"/api/v2/projects/{self.board.key}/milestones"
            f"?type={MERGED_TYPE}&label={cr}")
        self.assertIs(read.get("ok"), True, f"landings read failed: {read!r}")
        return read.get("milestones") or []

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

    def _close_with_the_marker_post_failing(self, cr):
        """`cr-close` the CR at the abbreviated merge, its `cr-merged` post
        answered 503 by the proxy; the plan closes at the full sha the
        abbreviation names. Answers the close's envelope."""
        self._plan_through_its_cycle(cr)

        def fail_the_marker(method, path, body):
            posted = json.loads(body) if body else {}
            if method == "POST" and path == "/api/v2/milestones" and posted.get("type") == MERGED_TYPE:
                return 503, b'{"ok": false, "error": "the board is unavailable"}'
            return None

        proxy = self.board.proxy
        assert proxy is not None
        proxy.intercept = fail_the_marker
        try:
            code, axi, err = drive_verb(
                self.client_path, "python", self.project_dir, self.toon, "cr-close",
                "--commit", self.repo.abbreviated_merge, "--cr", cr,
                "--accept-failing-gate", ACCEPT_REASON)
        finally:
            proxy.intercept = None
        self.assertEqual(code, 1, f"axi={axi!r} stderr={err!r}")
        self.assertIs(axi.get("ok"), False, f"{axi!r}")
        closed = self.board.http(f"/api/v2/projects/{self.board.key}/plans?cr={cr}")
        self.assertEqual([(p.get("status"), (p.get("merge") or {}).get("commit"))
                          for p in closed.get("plans") or []],
                         [("closed", self.repo.merge)], f"{closed!r}")
        self.assertEqual(self._landings(cr), [], "premise: the marker was not recorded")
        return axi

    def test_cr_closes_own_remedy_records_the_missing_marker_from_the_plans_merge(self):
        axi = self._close_with_the_marker_post_failing(REMEDIED_CR)
        steps = [shlex.split(step) for step in axi.get("help") or []]
        remedy = [step for step in steps if step[:1] == ["milestone"]]
        self.assertEqual(len(remedy), 1, f"one remedy step: {axi.get('help')!r}")

        code, posted, err = drive_verb(
            self.client_path, "python", self.project_dir, self.toon, *remedy[0])

        self.assertEqual(code, 0, f"axi={posted!r} stderr={err!r}")
        self.assertIs(posted.get("ok"), True, f"{posted!r}")
        landings = self._landings(REMEDIED_CR)
        self.assertEqual([(m.get("label"), m.get("commit"), m.get("mergedAt")) for m in landings],
                         [(REMEDIED_CR, self.repo.merge, MERGE_COMMITTED_AT)], f"{landings!r}")

    def test_a_closed_crs_marker_from_another_commit_is_refused_and_nothing_is_stored(self):
        self._close_with_the_marker_post_failing(OTHER_COMMIT_CR)

        code, posted, err = drive_milestone(
            self.client_path, "python", self.project_dir, self.toon,
            "--type", MERGED_TYPE, "--cr", OTHER_COMMIT_CR, "--label", OTHER_COMMIT_CR,
            "--commit", self.repo.head)

        self.assertEqual(code, 1, f"axi={posted!r} stderr={err!r}")
        self.assertIs(posted.get("ok"), False, f"{posted!r}")
        self.assertIn(f"already holds the landing of {OTHER_COMMIT_CR}", str(posted.get("error")))
        self.assertEqual(self._landings(OTHER_COMMIT_CR), [])

    def test_landings_shows_the_recovered_landing_at_its_merge_commit_and_date(self):
        code, posted, err = drive_milestone(
            self.client_path, "python", self.project_dir, self.toon,
            "--type", MERGED_TYPE, "--cr", LISTED_CR, "--label", LISTED_CR,
            "--commit", self.repo.abbreviated_merge)
        self.assertEqual(code, 0, f"axi={posted!r} stderr={err!r}")

        code, axi, err = drive_verb(self.client_path, "python", self.project_dir,
                                    self.toon, "landings", agent=False)

        self.assertEqual(code, 0, f"axi={axi!r} stderr={err!r}")
        rows = [row for row in axi.get("landings") or [] if row.get("cr") == LISTED_CR]
        self.assertEqual(rows, [{"cr": LISTED_CR, "mergeCommit": self.repo.merge,
                                 "mergedAt": MERGE_COMMITTED_AT, "recovered": True}],
                         f"{axi!r}")

    def test_the_recorded_landing_reads_back_at_the_merge_commit_and_date(self):
        self.assertEqual(self._landings(), [], "premise: the board holds no landing for the CR")

        code, axi, err = drive_milestone(
            self.client_path, "python", self.project_dir, self.toon,
            "--type", MERGED_TYPE, "--cr", SHIPPED_CR, "--label", SHIPPED_CR,
            "--commit", self.repo.abbreviated_merge)

        self.assertEqual(code, 0, f"axi={axi!r} stderr={err!r}")
        self.assertIs(axi.get("ok"), True, f"{axi!r}")
        landings = self._landings()
        self.assertEqual(len(landings), 1, f"exactly one landing: {landings!r}")
        landing = landings[0]
        self.assertEqual(landing.get("label"), SHIPPED_CR, f"{landing!r}")
        self.assertEqual(landing.get("commit"), self.repo.merge, f"{landing!r}")
        self.assertEqual(landing.get("mergedAt"), MERGE_COMMITTED_AT, f"{landing!r}")


if __name__ == "__main__":
    unittest.main()
