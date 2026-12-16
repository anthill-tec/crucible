"""`release-gate --status` answers the release's newest gate run and runs
nothing, on every client.

    release-gate --release X.Y.Z --status [--format json]

It needs no `--agent` and works on any branch. It reads

    GET /api/v2/projects/<key>/milestones?type=release-gate&label=X.Y.Z

(newest first) and answers the newest run's newest snapshot: `ok: true`,
`release`, `gateRun`, `outcome`, `head`, `stoppedAt` (the first `failed`
stage, else the first stopping finding's `step`; absent when there is none)
and `filedAt` (that milestone's timestamp), exit 0 whatever the outcome. No
`no-mistakes` call, no POST, no git write. With no record for the release it
answers `ok: false`, exit 1, its help naming `release-gate --release X.Y.Z
--agent <id>`; a board that refuses or cannot be reached is `ok: false`, exit
1, naming the board. `--format json` prints the same object as JSON, and the
verb's `--help` names `--status`.

INTEGRATION: the project is a scratch git-flow repository built by a real
local `git`, with a recording `no-mistakes` double first on PATH; the board
is the scripted fake of `urllib.request.urlopen`, which records every
request's full URL. Each client is driven in process through its real
`main()`.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.fleet.integration.test_a_release_gate_status_answers_the_newest_run_without_running_anything
"""

import json
import unittest

from tests.client.a_release_gate_answers_its_status_helpers import (
    NEWER_FIRST_HEAD,
    NEWER_LAST_HEAD,
    NEWER_RUN,
    OLDER_HEAD,
    OLDER_RUN,
    PROJECT_MILESTONES_PATH,
    RELEASE_GATE_TYPE,
    REVIEW_FINDING,
    STATUS_FLAG,
    UrlRecordingBoard,
    decode_status,
    gate_milestone,
    milestones_answer,
    names_the_board,
    passed_through,
    run_status,
    snapshot,
    stages,
)
from tests.client.a_release_gate_reviews_the_release_helpers import (
    RELEASE,
    VERB,
    ReleaseGateCase,
    board_answers,
)
from tests.client.a_release_start_is_recorded_through_the_client_helpers import (
    PROJECT_KEY,
    UNREACHABLE_BOARD,
)
from tests.client.plan_file_names_the_release_it_plans_helpers import (
    _load_module_by_path,
    _run_main,
)

#: The board's own refusal of the read, in its shape.
UNKNOWN_PROJECT_ERROR = f"unknown project: {PROJECT_KEY}"
UNKNOWN_PROJECT = (404, {"ok": False, "error": UNKNOWN_PROJECT_ERROR,
                         "help": ["GET /api/v2/projects lists the projects the board holds"]})


def two_runs(newest):
    """The release's records newest first: the newer run's `newest`
    snapshot (filed at 5000), its running one (4000), then an older run that
    passed (3000) and its running one (2000)."""
    return [
        gate_milestone(14, 5000, newest),
        gate_milestone(13, 4000, snapshot(NEWER_RUN, "running", NEWER_FIRST_HEAD,
                                          stages(("intent", "passed"), ("rebase", "passed"),
                                                 ("review", "running")))),
        gate_milestone(12, 3000, snapshot(OLDER_RUN, "passed", OLDER_HEAD,
                                          passed_through(("release-checks", "passed"),
                                                         ("verification", "passed")))),
        gate_milestone(11, 2000, snapshot(OLDER_RUN, "running", OLDER_HEAD,
                                          passed_through())),
    ]


def status_board(milestones):
    """A board answering the milestone read with `milestones`, and the gate's
    other reads as a gate run would find them."""
    answers = board_answers()
    answers[("GET", PROJECT_MILESTONES_PATH)] = milestones_answer(milestones)
    return UrlRecordingBoard(answers)


class StatusCase(ReleaseGateCase):

    def status(self, client, board, *extra):
        code, out, err = run_status(self, client, board, *extra)
        axi = decode_status(self, client, code, out, err)
        return code, axi, f"[{client}] code={code} axi={axi!r} stderr={err!r}"

    def answered(self, client, newest):
        code, axi, where = self.status(client, status_board(two_runs(newest)))
        self.assertEqual(code, 0, where)
        self.assertIs(axi.get("ok"), True, where)
        self.assertEqual(axi.get("release"), RELEASE, where)
        self.assertEqual(axi.get("filedAt"), 5000, where)
        self.assertEqual(axi.get("gateRun"), NEWER_RUN, where)
        return axi, where


class TheStatusAnswersTheNewestRunsNewestSnapshotTest(StatusCase):

    def test_a_stopped_newest_run_answers_its_outcome_head_stop_and_filing_time(self):
        newest = snapshot(NEWER_RUN, "stopped", NEWER_LAST_HEAD, passed_through(),
                          stopped=[REVIEW_FINDING])
        for client in self.clients:
            with self.subTest(client=client):
                axi, where = self.answered(client, newest)
                self.assertEqual(axi.get("outcome"), "stopped", where)
                self.assertEqual(axi.get("head"), NEWER_LAST_HEAD, where)
                self.assertEqual(axi.get("stoppedAt"), "review", where)

    def test_an_older_passed_run_never_stands_in_for_a_newer_stopped_one(self):
        newest = snapshot(NEWER_RUN, "stopped", NEWER_LAST_HEAD, passed_through(),
                          stopped=[REVIEW_FINDING])
        for client in self.clients:
            with self.subTest(client=client):
                axi, where = self.answered(client, newest)
                self.assertNotEqual(axi.get("gateRun"), OLDER_RUN, where)
                self.assertNotEqual(axi.get("head"), OLDER_HEAD, where)
                self.assertNotEqual(axi.get("outcome"), "passed", where)

    def test_a_passed_newest_run_answers_passed_with_no_stop(self):
        newest = snapshot(NEWER_RUN, "passed", NEWER_LAST_HEAD,
                          passed_through(("release-checks", "passed"),
                                         ("verification", "passed")))
        for client in self.clients:
            with self.subTest(client=client):
                axi, where = self.answered(client, newest)
                self.assertEqual(axi.get("outcome"), "passed", where)
                self.assertEqual(axi.get("head"), NEWER_LAST_HEAD, where)
                self.assertNotIn("stoppedAt", axi, where)
                self.assertNotIn("error", axi, where)

    def test_a_run_still_running_answers_running_with_exit_zero(self):
        newest = snapshot(NEWER_RUN, "running", NEWER_FIRST_HEAD,
                          stages(("intent", "passed"), ("rebase", "passed"),
                                 ("review", "passed"), ("test", "running")))
        for client in self.clients:
            with self.subTest(client=client):
                axi, where = self.answered(client, newest)
                self.assertEqual(axi.get("outcome"), "running", where)
                self.assertEqual(axi.get("head"), NEWER_FIRST_HEAD, where)
                self.assertNotIn("stoppedAt", axi, where)

    def test_a_failed_stage_with_no_finding_is_where_it_stopped(self):
        newest = snapshot(NEWER_RUN, "stopped", NEWER_LAST_HEAD,
                          passed_through(("release-checks", "failed")))
        for client in self.clients:
            with self.subTest(client=client):
                axi, where = self.answered(client, newest)
                self.assertEqual(axi.get("outcome"), "stopped", where)
                self.assertEqual(axi.get("stoppedAt"), "release-checks", where)

    def test_the_first_failed_stage_comes_before_a_stopping_finding(self):
        newest = snapshot(NEWER_RUN, "stopped", NEWER_LAST_HEAD,
                          stages(("intent", "passed"), ("rebase", "passed"),
                                 ("review", "passed"), ("test", "failed"),
                                 ("document", "failed")),
                          stopped=[REVIEW_FINDING])
        for client in self.clients:
            with self.subTest(client=client):
                axi, where = self.answered(client, newest)
                self.assertEqual(axi.get("stoppedAt"), "test", where)

    def test_it_reads_the_release_gate_records_of_its_release_only(self):
        newest = snapshot(NEWER_RUN, "passed", NEWER_LAST_HEAD, passed_through())
        for client in self.clients:
            with self.subTest(client=client):
                board = status_board(two_runs(newest))
                code, axi, where = self.status(client, board)
                where = f"{where} urls={board.urls!r}"
                self.assertEqual(code, 0, where)
                self.assertEqual(board.queries("GET", PROJECT_MILESTONES_PATH),
                                 [{"type": [RELEASE_GATE_TYPE], "label": [RELEASE]}], where)


class TheStatusRunsNothingTest(StatusCase):

    def repository_state(self):
        """Everything a git write would change: refs, the worktree, the
        checked-out branch and HEAD, the stash, both remotes."""
        return {
            "refs": self.git("for-each-ref"),
            "worktree": self.git("status", "--porcelain", "--untracked-files=all"),
            "branch": self.git("rev-parse", "--abbrev-ref", "HEAD"),
            "head": self.git("rev-parse", "HEAD"),
            "stash": self.git("stash", "list"),
            "origin": self.origin_refs(),
            "gate": self.run_git(self.scratch, "ls-remote", self.gate_remote),
        }

    def test_it_calls_no_no_mistakes_posts_nothing_and_writes_no_git_state(self):
        newest = snapshot(NEWER_RUN, "stopped", NEWER_LAST_HEAD, passed_through(),
                          stopped=[REVIEW_FINDING])
        for client in self.clients:
            with self.subTest(client=client):
                before = self.repository_state()
                board = status_board(two_runs(newest))
                code, axi, where = self.status(client, board)
                where = f"{where} requests={board.requests!r}"
                self.assertEqual(code, 0, where)
                self.assertIs(axi.get("ok"), True, where)
                self.assertEqual(self.calls(), [], where)
                self.assertEqual([r for r in board.requests if r[0] != "GET"], [], where)
                self.assertEqual(len(board.sent("GET", PROJECT_MILESTONES_PATH)), 1, where)
                self.assertEqual(self.repository_state(), before, where)

    def test_it_answers_the_same_off_the_release_branch(self):
        newest = snapshot(NEWER_RUN, "stopped", NEWER_LAST_HEAD, passed_through(),
                          stopped=[REVIEW_FINDING])
        for branch in ("develop", self.production):
            self.git("checkout", "-q", branch)
            for client in self.clients:
                with self.subTest(client=client, branch=branch):
                    code, axi, where = self.status(client, status_board(two_runs(newest)))
                    self.assertEqual(code, 0, where)
                    self.assertIs(axi.get("ok"), True, where)
                    self.assertEqual((axi.get("gateRun"), axi.get("outcome"), axi.get("head"),
                                      axi.get("stoppedAt")),
                                     (NEWER_RUN, "stopped", NEWER_LAST_HEAD, "review"), where)
                    self.assertEqual(self.calls(), [], where)
                    self.assertEqual(self.git("rev-parse", "--abbrev-ref", "HEAD"), branch,
                                     where)


class TheStatusRefusesWhatItCannotAnswerTest(StatusCase):

    def assert_refused_running_nothing(self, code, axi, board, where):
        self.assertEqual(code, 1, where)
        self.assertIs(axi.get("ok"), False, where)
        self.assertNotIn("outcome", axi, where)
        self.assertEqual(self.calls(), [], where)
        self.assertEqual([r for r in board.requests if r[0] != "GET"], [], where)

    def test_no_record_for_the_release_names_the_gate_to_run(self):
        for client in self.clients:
            with self.subTest(client=client):
                board = status_board([])
                code, axi, where = self.status(client, board)
                self.assert_refused_running_nothing(code, axi, board, where)
                self.assertTrue(
                    any(f"{VERB} --release {RELEASE} --agent " in str(line)
                        for line in axi.get("help") or []), where)

    def test_a_board_that_refuses_the_read_is_named(self):
        for client in self.clients:
            with self.subTest(client=client):
                answers = board_answers()
                answers[("GET", PROJECT_MILESTONES_PATH)] = UNKNOWN_PROJECT
                board = UrlRecordingBoard(answers)
                code, axi, where = self.status(client, board)
                self.assert_refused_running_nothing(code, axi, board, where)
                self.assertIn(UNKNOWN_PROJECT_ERROR, str(axi.get("error") or ""), where)
                self.assertTrue(names_the_board(axi, UNREACHABLE_BOARD), where)

    def test_a_board_that_cannot_be_reached_is_named(self):
        for client in self.clients:
            with self.subTest(client=client):
                board = UrlRecordingBoard({})
                code, axi, where = self.status(client, board)
                self.assert_refused_running_nothing(code, axi, board, where)
                self.assertEqual(len(board.sent("GET", PROJECT_MILESTONES_PATH)), 1, where)
                self.assertTrue(names_the_board(axi, UNREACHABLE_BOARD), where)


class TheStatusSpeaksJsonAndIsDocumentedTest(StatusCase):

    def test_format_json_prints_the_same_object_as_the_toon_envelope(self):
        newest = snapshot(NEWER_RUN, "stopped", NEWER_LAST_HEAD, passed_through(),
                          stopped=[REVIEW_FINDING])
        for client in self.clients:
            with self.subTest(client=client):
                toon_code, toon_axi, where = self.status(client, status_board(two_runs(newest)))
                code, out, err = run_status(self, client, status_board(two_runs(newest)),
                                            "--format", "json")
                where = f"{where} json: code={code} stdout={out!r} stderr={err!r}"
                self.assertEqual(code, 0, where)
                self.assertEqual(toon_code, 0, where)
                self.assertTrue(out.lstrip().startswith("{"), where)
                obj = json.loads(out)
                self.assertIsInstance(obj, dict, where)
                self.assertEqual(obj, toon_axi, where)
                self.assertEqual((obj.get("ok"), obj.get("release"), obj.get("gateRun"),
                                  obj.get("outcome"), obj.get("head"), obj.get("stoppedAt"),
                                  obj.get("filedAt")),
                                 (True, RELEASE, NEWER_RUN, "stopped", NEWER_LAST_HEAD,
                                  "review", 5000), where)

    def test_the_verbs_help_names_the_status_flag(self):
        for client in self.clients:
            with self.subTest(client=client):
                module = _load_module_by_path(
                    self.clients[client],
                    f"release_gate_status_help_{client.replace('-', '_')}")
                code, out, err = _run_main(module, [VERB, "--help"])
                where = f"[{client}] code={code} stdout={out!r} stderr={err!r}"
                self.assertEqual(code, 0, where)
                self.assertIn(STATUS_FLAG, out, where)


if __name__ == "__main__":
    unittest.main()
