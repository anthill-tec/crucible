"""A `release-gate` files its record on the board as it goes, on every
client.

    release-gate --release X.Y.Z --agent <id>

posts a `release-gate` milestone under the release, each a full snapshot of
the gate run, after each answer of the no-mistakes run it drives, after its
`release-checks` stage, as its `verification` stage starts, and at the end:

- one gate run (one invocation) carries one `gateRun` on every snapshot; a
  second invocation mints a new one, naming the same no-mistakes run;
- `outcome` is `running` until the last snapshot, then `passed` or
  `stopped`;
- the stages are listed in order, only those reached, no-mistakes' push, pr
  and ci never; no-mistakes' stages keep its `duration_ms` as `durationMs`,
  and the gate times its own two;
- the snapshot states the base, its tag, the no-mistakes run, the fixes and
  the stopping findings as the envelope does.

INTEGRATION: the project is a scratch git-flow repository built by a real
local `git`; the `no-mistakes` on PATH is a recording double playing runs in
the shapes no-mistakes v1.106.1 gave; the declared release check is a real
command; the board is the scripted fake of `urllib.request.urlopen`, which
records every filing. Each client is driven in process through its real
`main()`, with a stand-in for the full verification that notes what had been
filed when it started.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.fleet.integration.test_a_release_gate_files_its_record_as_it_goes
"""

import unittest

from tests.client.a_release_gate_answers_its_status_helpers import (
    PROJECT_MILESTONES_PATH,
    gate_milestone,
    milestones_answer,
)
from tests.client.a_release_gate_files_its_record_helpers import (
    BASE,
    BASE_TAG,
    OWN_RUN_DURATIONS,
    OWN_RUN_ID,
    PASSED,
    PIPELINE_STAGES,
    RELEASE_CHECKS,
    RUNNING,
    SCRIPTED_STEP_DURATION,
    STAGE_SECONDS,
    STOPPED,
    VERIFICATION,
    RecordFilingCase,
    failing_check,
    filing_board,
    passed_pipeline,
    sleeping_check,
    stage_entry,
    stage_rows,
)
from tests.client.a_release_gate_reviews_the_release_helpers import (
    FIX_SUBJECT,
    FULL_WAIT_SECONDS,
    RELEASE,
    RUN_ID,
    answer,
    declare_release_gate_wait,
    elapsed,
    elapsed_text,
    failed_status_text,
    flag_values,
    is_recover,
    is_run,
    status_stages,
    stopping,
)

CODE_FINDING = ("nameerror-nam", "error", "greet.py", "auto-fix",
                "greet.py renames `greet` to `hello`, but the body still calls `greet(name)`.")
DOC_FINDING = ("readme-stale-greet", "error", "README.md", "auto-fix",
               "README.md still says \"Call `greet(name)`\", but the function is now `hello`.")

#: A run parked at its review gate: intent and rebase done, review reached,
#: the rest pending.
PARKED_AT_REVIEW = [("intent", PASSED), ("rebase", PASSED), ("review", RUNNING)]


class APassingGateFilesAtEachMomentTest(RecordFilingCase):
    """No-mistakes' own run passes on its one answer, the declared check
    passes, and so does the verification: four snapshots, the last passed."""

    verification_seconds = STAGE_SECONDS

    def setUp(self):
        super().setUp()
        self.declare_check(sleeping_check())

    def drive_passing(self, client):
        code, axi, err = self.drive_against(client, filing_board())
        where = f"[{client}] code={code} axi={axi!r} stderr={err!r}"
        self.assertIs(axi.get("ok"), True, where)
        return code, axi, where

    def test_it_files_after_the_run_after_the_checks_as_verification_starts_and_at_the_end(self):
        for client in self.clients:
            with self.subTest(client=client):
                _code, _axi, where = self.drive_passing(client)
                snapshots = self.snapshots()
                where = f"{where} snapshots={snapshots!r}"
                self.assertEqual([stage_rows(s) for s in snapshots], [
                    passed_pipeline(),
                    [*passed_pipeline(), (RELEASE_CHECKS, PASSED)],
                    [*passed_pipeline(), (RELEASE_CHECKS, PASSED), (VERIFICATION, RUNNING)],
                    [*passed_pipeline(), (RELEASE_CHECKS, PASSED), (VERIFICATION, PASSED)],
                ], where)
                self.assertEqual([s.get("outcome") for s in snapshots],
                                 [RUNNING, RUNNING, RUNNING, PASSED], where)
                for body in self.filings():
                    self.assert_filed_under_the_release(client, body)

    def test_the_snapshot_filed_as_verification_starts_shows_it_running(self):
        for client in self.clients:
            with self.subTest(client=client):
                _code, _axi, where = self.drive_passing(client)
                self.assertIsNotNone(self.filed_at_verification,
                                     f"{where} the verification never started")
                filed = self.filed_at_verification or []
                self.assertEqual(len(filed), 3, f"{where} filed={filed!r}")
                started = filed[-1]
                self.assertEqual(started.get("outcome"), RUNNING, f"{where} {started!r}")
                self.assertEqual(stage_rows(started)[-1], (VERIFICATION, RUNNING),
                                 f"{where} {started!r}")
                self.assertEqual(stage_rows(filed[-2])[-1], (RELEASE_CHECKS, PASSED),
                                 f"{where} the checks' snapshot comes first; {filed!r}")

    def test_every_snapshot_states_one_gate_run_its_base_and_its_no_mistakes_run(self):
        for client in self.clients:
            with self.subTest(client=client):
                _code, axi, where = self.drive_passing(client)
                snapshots = self.snapshots()
                where = f"{where} snapshots={snapshots!r}"
                self.assertEqual(len(snapshots), 4, where)
                runs = {s.get("gateRun") for s in snapshots}
                self.assertEqual(len(runs), 1, where)
                self.assertNotIn(runs.pop(), (None, ""), where)
                for snapshot in snapshots:
                    self.assertEqual(snapshot.get("base"), BASE, where)
                    self.assertEqual(snapshot.get("baseTag"), BASE_TAG, where)
                    self.assertEqual(snapshot.get("noMistakesRun"), OWN_RUN_ID, where)
                self.assertEqual((axi.get("base"), axi.get("baseTag"), axi.get("run")),
                                 (BASE, BASE_TAG, OWN_RUN_ID), where)

    def test_no_mistakes_stages_keep_their_durations_and_the_gates_own_are_measured(self):
        for client in self.clients:
            with self.subTest(client=client):
                _code, _axi, where = self.drive_passing(client)
                snapshots = self.snapshots()
                where = f"{where} snapshots={snapshots!r}"
                self.assertEqual(len(snapshots), 4, where)
                for snapshot in snapshots:
                    self.assertEqual(
                        {stage: stage_entry(snapshot, stage).get("durationMs")
                         for stage in PIPELINE_STAGES},
                        OWN_RUN_DURATIONS, where)
                self.assert_measured(client, stage_entry(snapshots[1], RELEASE_CHECKS))
                self.assert_measured(client, stage_entry(snapshots[-1], RELEASE_CHECKS))
                self.assert_measured(client, stage_entry(snapshots[-1], VERIFICATION))

    def test_the_last_snapshot_of_a_passed_gate_holds_no_fix_and_no_stop(self):
        for client in self.clients:
            with self.subTest(client=client):
                _code, axi, where = self.drive_passing(client)
                snapshots = self.snapshots()
                self.assertEqual(len(snapshots), 4, f"{where} {snapshots!r}")
                last = snapshots[-1]
                self.assertEqual(last.get("fixes"), [], f"{where} {last!r}")
                self.assertEqual(last.get("stopped"), [], f"{where} {last!r}")
                self.assertEqual(last.get("outcome"), PASSED, f"{where} {last!r}")


class AGateStoppedByAReviewFindingFilesItsStopTest(RecordFilingCase):
    """The run parks at review with a code finding and a doc finding, then at
    the doc fix's review, then ends with the fix preserved: a snapshot after
    each of the three answers and one at the end, which is stopped and holds
    the fix and the finding."""

    def drive_stopped(self, client):
        code, axi, err = self.drive_against(client, filing_board(), [
            answer(self.parked("review", "awaiting_approval", [CODE_FINDING, DOC_FINDING])),
            answer(self.parked("review", "fix_review", [CODE_FINDING])),
            answer(self.ended("passed-with-override", preserved=True), ended=True,
                   preserves=True),
        ])
        where = f"[{client}] code={code} axi={axi!r} stderr={err!r}"
        self.assertIs(axi.get("ok"), False, where)
        return axi, f"{where} snapshots={self.snapshots()!r}"

    def test_it_files_after_each_answer_and_at_the_end(self):
        for client in self.clients:
            with self.subTest(client=client):
                _axi, where = self.drive_stopped(client)
                snapshots = self.snapshots()
                self.assertEqual([stage_rows(s) for s in snapshots], [
                    PARKED_AT_REVIEW,
                    PARKED_AT_REVIEW,
                    passed_pipeline(),
                    passed_pipeline(),
                ], where)
                self.assertEqual([s.get("outcome") for s in snapshots],
                                 [RUNNING, RUNNING, RUNNING, STOPPED], where)
                self.assertIsNone(self.filed_at_verification, where)
                for body in self.filings():
                    self.assert_filed_under_the_release(client, body)

    def test_every_reached_stage_keeps_no_mistakes_duration(self):
        for client in self.clients:
            with self.subTest(client=client):
                _axi, where = self.drive_stopped(client)
                snapshots = self.snapshots()
                self.assertEqual(len(snapshots), 4, where)
                for snapshot in snapshots:
                    self.assertEqual(
                        [s.get("durationMs") for s in snapshot.get("stages") or []],
                        [SCRIPTED_STEP_DURATION] * len(stage_rows(snapshot)), where)
                    self.assertEqual(snapshot.get("noMistakesRun"), RUN_ID, where)

    def test_the_last_snapshot_holds_the_fix_and_the_stopping_finding(self):
        for client in self.clients:
            with self.subTest(client=client):
                axi, where = self.drive_stopped(client)
                snapshots = self.snapshots()
                self.assertEqual(len(snapshots), 4, where)
                last = snapshots[-1]
                self.assertEqual(last.get("fixes"),
                                 [{"sha": self.fix_sha, "subject": FIX_SUBJECT}], where)
                self.assertEqual(last.get("stopped"), [stopping("review", CODE_FINDING)], where)
                self.assertEqual(last.get("fixes"), axi.get("fixes"), where)
                self.assertEqual((last.get("base"), last.get("baseTag")), (BASE, BASE_TAG), where)


class AGateStoppedByItsReleaseChecksTest(RecordFilingCase):
    """No-mistakes' run passes but the declared check fails: a snapshot
    after the run, one after the checks, one at the end, and no
    verification."""

    def setUp(self):
        super().setUp()
        self.declare_check(failing_check())

    def test_it_lists_the_stages_up_to_the_failed_checks_and_ends_stopped(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_against(client, filing_board())
                snapshots = self.snapshots()
                where = (f"[{client}] code={code} axi={axi!r} stderr={err!r} "
                         f"snapshots={snapshots!r}")
                self.assertIs(axi.get("ok"), False, where)
                self.assertEqual([stage_rows(s) for s in snapshots], [
                    passed_pipeline(),
                    [*passed_pipeline(), (RELEASE_CHECKS, "failed")],
                    [*passed_pipeline(), (RELEASE_CHECKS, "failed")],
                ], where)
                self.assertEqual([s.get("outcome") for s in snapshots],
                                 [RUNNING, RUNNING, STOPPED], where)
                self.assertIsNone(self.filed_at_verification, where)
                envelope_checks = next((s for s in axi.get("steps") or []
                                        if s.get("step") == RELEASE_CHECKS), {})
                checks = stage_entry(snapshots[-1], RELEASE_CHECKS)
                self.assertEqual(checks.get("detail"), envelope_checks.get("detail"), where)
                self.assertIn("exited 3", checks.get("detail") or "", where)
                duration = checks.get("durationMs")
                self.assertIsInstance(duration, int, where)
                self.assertNotIsInstance(duration, bool, where)
                self.assertGreaterEqual(int(duration or 0), 0, where)


class AResumedGateIsANewGateRunOnTheSameNoMistakesRunTest(RecordFilingCase):
    """A first invocation stops on a review finding; a second reattaches to
    the run parked at review: each invocation has its own gate run, and both
    name the same no-mistakes run."""

    def test_a_second_invocation_mints_a_new_gate_run_naming_the_same_no_mistakes_run(self):
        for client in self.clients:
            with self.subTest(client=client):
                parked = self.parked("review", "awaiting_approval", [CODE_FINDING])
                drive = [answer(parked), answer(self.ended("passed"), ended=True)]
                self.drive_against(client, filing_board(), drive)
                first = self.snapshots()
                self.drive_against(client, filing_board(), drive, status=parked, active=True)
                second = self.snapshots()
                where = f"[{client}] first={first!r} second={second!r}"
                self.assertTrue(first and second, where)
                first_runs = {s.get("gateRun") for s in first}
                second_runs = {s.get("gateRun") for s in second}
                self.assertEqual(len(first_runs), 1, where)
                self.assertEqual(len(second_runs), 1, where)
                self.assertNotEqual(first_runs, second_runs, where)
                self.assertNotIn(None, first_runs | second_runs, where)
                self.assertEqual({s.get("noMistakesRun") for s in first + second}, {RUN_ID},
                                 where)
                self.assertEqual(second[-1].get("outcome"), STOPPED, where)
                self.assertEqual(second[-1].get("stopped"), [stopping("review", CODE_FINDING)],
                                 where)


class AReattachingGateKeepsTheFindingsFiledForItsRunTest(RecordFilingCase):
    """The project's `release_gate_wait_ms` is one minute. A first gate
    records a review finding, approves past it, and its wait runs out with
    the run still going. A second gate reads the release's records,
    reattaches the same run and sees it pass: the release still stops, on
    that finding."""

    def setUp(self):
        super().setUp()
        declare_release_gate_wait(self.tmpdir, 60_000)

    def board_holding(self, snapshots):
        """A filing board whose records read serves `snapshots` (in the
        order filed) newest first, as the board does."""
        board = filing_board()
        board.answers[("GET", PROJECT_MILESTONES_PATH)] = milestones_answer(
            [gate_milestone(4000 + i, 1797000000 + i, snapshot)
             for i, snapshot in reversed(list(enumerate(snapshots)))])
        return board

    def test_a_finding_filed_before_the_budget_ran_out_still_stops_the_release(self):
        for client in self.clients:
            with self.subTest(client=client):
                parked = self.parked("review", "awaiting_approval", [CODE_FINDING])
                self.drive_against(client, filing_board(), [answer(parked), self.elapsed(59)])
                first = self.snapshots()
                board = self.board_holding(first)
                code, axi, err = self.drive_against(
                    client, board, [answer(self.ended("passed"), ended=True)],
                    status=self.running_status(), active=True)
                second = self.snapshots()
                where = (f"[{client}] code={code} axi={axi!r} stderr={err!r} first={first!r} "
                         f"second={second!r} calls={self.calls()!r}")
                finding = stopping("review", CODE_FINDING)
                self.assertEqual(first[-1].get("outcome"), RUNNING, where)
                self.assertEqual(first[-1].get("stopped"), [finding], where)
                runs = [c["argv"] for c in self.calls() if is_run(c)]
                self.assertEqual(len(runs), 1, where)
                self.assertEqual(flag_values(runs[0], "--intent-file"), [], where)
                self.assertIs(axi.get("ok"), False, where)
                self.assertEqual(code, 1, where)
                self.assertEqual(axi.get("outcome"), PASSED, where)
                self.assert_stopped(client, axi, [finding])
                self.assertNotIn(RELEASE_CHECKS, [s.get("step") for s in axi.get("steps") or []],
                                 where)
                self.assertEqual(second[-1].get("outcome"), STOPPED, where)
                self.assertEqual(second[-1].get("stopped"), [finding], where)
                self.assertEqual(second[-1].get("noMistakesRun"), RUN_ID, where)

    def test_a_records_read_the_board_refuses_refuses_the_gate_before_it_reattaches(self):
        for client in self.clients:
            with self.subTest(client=client):
                board = filing_board()
                board.answers[("GET", PROJECT_MILESTONES_PATH)] = (
                    500, {"ok": False, "error": "database is locked"})
                code, axi, err = self.drive_against(
                    client, board, [answer(self.ended("passed"), ended=True)],
                    status=self.running_status(), active=True)
                where = (f"[{client}] code={code} axi={axi!r} stderr={err!r} "
                         f"calls={self.calls()!r}")
                self.assertIs(axi.get("ok"), False, where)
                self.assertEqual(code, 1, where)
                self.assertIn("database is locked", str(axi.get("error")), where)
                self.assertEqual([str(h) for h in axi.get("help") or []
                                  if f"release-gate --release {RELEASE} --agent" in str(h)],
                                 [f"release-gate --release {RELEASE} --agent <agentId>"], where)
                self.assertEqual([c["argv"] for c in self.calls() if is_run(c)], [], where)
                self.assertEqual(self.filings(), [], where)


class ABudgetSpentWithTheRunActiveIsFiledRunningTest(RecordFilingCase):
    """The project's `release_gate_wait_ms` is one minute, and the one wait
    runs out with the review step still going. The last snapshot is filed
    `running`, listing the stages `axi status` reports; no snapshot says
    `stopped`."""

    def setUp(self):
        super().setUp()
        declare_release_gate_wait(self.tmpdir, 60_000)

    def test_the_last_snapshot_is_running_with_the_stages_the_status_reports(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_against(client, filing_board(), [self.elapsed(60)])
                snapshots = self.snapshots()
                where = (f"[{client}] code={code} axi={axi!r} stderr={err!r} "
                         f"snapshots={snapshots!r}")
                self.assertTrue(snapshots, where)
                last = snapshots[-1]
                self.assertEqual(last.get("outcome"), RUNNING, where)
                self.assertEqual(last.get("stages"), status_stages(), where)
                self.assertEqual(last.get("noMistakesRun"), RUN_ID, where)
                self.assertEqual(last.get("stopped"), [], where)
                self.assertEqual([s.get("outcome") for s in snapshots if s.get("outcome") == STOPPED],
                                 [], where)
                for body in self.filings():
                    self.assert_filed_under_the_release(client, body)

    def test_the_envelope_answers_running_and_nothing_is_brought_home(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_against(client, filing_board(), [self.elapsed(60)])
                where = f"[{client}] code={code} axi={axi!r} stderr={err!r} calls={self.calls()!r}"
                self.assertIs(axi.get("ok"), False, where)
                self.assertEqual(axi.get("outcome"), RUNNING, where)
                self.assertEqual(code, 1, where)
                self.assertEqual([c["argv"] for c in self.calls() if is_recover(c)], [], where)


class AnElapsedWaitThenAPassingRunIsFiledPassedTest(RecordFilingCase):
    """The first wait runs out with the review step still going; the gate
    reattaches, the run passes, and so do the checks and the verification:
    the gate passes and its last snapshot is `passed`."""

    def setUp(self):
        super().setUp()
        self.declare_check(sleeping_check())

    def test_the_gate_passes_and_no_snapshot_says_stopped(self):
        for client in self.clients:
            with self.subTest(client=client):
                drive = [self.elapsed(FULL_WAIT_SECONDS), answer(self.ended("passed"), ended=True)]
                code, axi, err = self.drive_against(client, filing_board(), drive)
                snapshots = self.snapshots()
                where = (f"[{client}] code={code} axi={axi!r} stderr={err!r} "
                         f"snapshots={snapshots!r} calls={self.calls()!r}")
                self.assertIs(axi.get("ok"), True, where)
                self.assertEqual(axi.get("outcome"), PASSED, where)
                self.assertEqual(code, 0, where)
                self.assertEqual(snapshots[-1].get("outcome"), PASSED, where)
                self.assertEqual(stage_rows(snapshots[-1]),
                                 [*passed_pipeline(), (RELEASE_CHECKS, PASSED),
                                  (VERIFICATION, PASSED)], where)
                self.assertEqual([s for s in snapshots if s.get("outcome") == STOPPED], [], where)


class ARunThatEndedFailedBehindARefusalIsFiledStoppedTest(RecordFilingCase):
    """The wait answers its elapsed error, but by then `axi status` shows the
    run ended failed. The gate does not reattach: it files the run `stopped`
    and answers `ok: false`, as a failed run always has."""

    def test_a_failed_run_is_filed_stopped_and_never_reattached(self):
        for client in self.clients:
            with self.subTest(client=client):
                failed = failed_status_text(self.release_branch, self.release_head)
                drive = [elapsed(elapsed_text(FULL_WAIT_SECONDS), failed, active=False)]
                code, axi, err = self.drive_against(client, filing_board(), drive)
                snapshots = self.snapshots()
                where = (f"[{client}] code={code} axi={axi!r} stderr={err!r} "
                         f"snapshots={snapshots!r} calls={self.calls()!r}")
                self.assertEqual(len([c for c in self.calls() if is_run(c)]), 1, where)
                self.assertIs(axi.get("ok"), False, where)
                self.assertEqual(code, 1, where)
                self.assertEqual(snapshots[-1].get("outcome"), STOPPED, where)


class ARefusalWhoseStatusKnowsTheRunListsItsStagesTest(RecordFilingCase):
    """The wait answers its elapsed error, and `axi status` then shows the
    run ended failed at its review step. Every snapshot filed after the
    refusal lists the stages that status reports, and names its run."""

    def test_the_refusals_record_lists_the_stages_the_status_reports(self):
        for client in self.clients:
            with self.subTest(client=client):
                failed = failed_status_text(self.release_branch, self.release_head)
                drive = [elapsed(elapsed_text(FULL_WAIT_SECONDS), failed, active=False)]
                code, axi, err = self.drive_against(client, filing_board(), drive)
                snapshots = self.snapshots()
                where = (f"[{client}] code={code} axi={axi!r} stderr={err!r} "
                         f"snapshots={snapshots!r}")
                self.assertTrue(snapshots, where)
                for snapshot in snapshots:
                    self.assertEqual(snapshot.get("stages"), [
                        {"stage": "intent", "status": PASSED, "durationMs": SCRIPTED_STEP_DURATION},
                        {"stage": "rebase", "status": PASSED, "durationMs": SCRIPTED_STEP_DURATION},
                        {"stage": "review", "status": "failed",
                         "durationMs": SCRIPTED_STEP_DURATION},
                    ], where)
                    self.assertEqual(snapshot.get("noMistakesRun"), RUN_ID, where)
                self.assertEqual(snapshots[-1].get("outcome"), STOPPED, where)


if __name__ == "__main__":
    unittest.main()
