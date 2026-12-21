"""The user answers a parked release gate through `release-gate`, on every
client, and the answer settles what it answers.

    release-gate --release X.Y.Z --respond approve|fix|skip [--findings <ids>]
        [--ignore <ids>] [--instructions <text>] --agent <id>
    release-gate --release X.Y.Z --answer <question-id> --text <answer> --agent <id>

- `--respond` goes to the parked run as one `axi respond`, `--answer` as one
  `axi answer`. The gate then drives the run on under its own rules, to the
  next handover or the end, and never starts a run.
- Each answer no-mistakes takes is recorded as a gate decision under the
  caller; an `--answer` with the question's id in `findings` and the text in
  `instructions`.
- With no run parked, or with an answer that is not whole, nothing is sent. An
  answer no-mistakes refuses leaves the run parked, with no-mistakes' error.
- A finding the user approved or skipped does not stop the release, whether
  the run then ends `passed` or `passed-with-override`.

INTEGRATION: a scratch git-flow repository built by a real local `git`; the
`no-mistakes` on PATH is a recording double playing a run in the shapes
no-mistakes v1.106.1 gave. The board is a scripted fake of
`urllib.request.urlopen`. Each client is driven in process through its real
`main()`, with a stand-in for the full verification.
"""

import unittest

from tests.client.a_release_gate_files_its_record_helpers import (
    GATE_DECISIONS_PATH,
    GATES_PATH,
    RELEASE_CHECKS,
    STOPPED,
    HandoverCase,
    answering_board,
    holding_records,
)
from tests.client.a_release_gate_reviews_the_release_helpers import (
    AGENT,
    FINDINGS_LEFT_OUT_ERROR,
    FULL_WAIT_SECONDS,
    NO_SUCH_QUESTION_ERROR,
    QUESTION_OPEN_ERROR,
    RUN_ID,
    answer,
    declare_release_gate_wait,
    flag_values,
    is_recover,
    listed_ids,
    pipeline_steps,
    wait_flag,
)

DOC_FINDING = ("readme-stale-greet", "error", "README.md", "auto-fix",
               "README.md still says \"Call `greet(name)`\", but the function is now `hello`.")
CODE_FINDING = ("nameerror-nam", "error", "greet.py", "auto-fix",
                "greet.py renames `greet` to `hello`, but the body still calls `greet(name)`.")
SECOND_FINDING = ("unused-import", "warning", "greet.py", "auto-fix",
                  "greet.py imports `os` and never uses it.")
THIRD_FINDING = ("scope-of-setup", "warning", "setup.cfg", "ask-user",
                 "setup.cfg changes the package's name; is that part of the release?")
TEST_FINDING = ("hello-untested", "error", "greet.py", "ask-user",
                "No test calls `hello`; the suite only calls `greet`.")
QUESTION = ("question-rename-scope", "warning", "greet.py", "ask-user",
            "Should `greet` stay as an alias? Options: keep it, or drop it.")
OTHER_QUESTION = ("question-python-floor", "warning", "setup.cfg", "ask-user",
                  "Which Python does the release support? Options: 3.11, or 3.12.")

INSTRUCTIONS = "Keep `greet` as an alias, and say so in its docstring"
TEXT = "Drop it: nothing calls `greet`, inside or out"

LINT_RUNNING = pipeline_steps(intent="completed", rebase="completed", review="completed",
                              test="completed", document="completed", lint="running")


class ARespondAnswersTheParkedRunTest(HandoverCase):
    """The run is parked when the user's respond comes."""

    def test_an_approval_or_a_skip_is_sent_once_and_settles_the_finding(self):
        for client in self.clients:
            for action in ("approve", "skip"):
                with self.subTest(client=client, action=action):
                    self.play(answer(self.ended("passed"), ended=True),
                              parked=self.parked("review", "awaiting_approval", [CODE_FINDING]))
                    code, axi, where = self.gate(client, "--respond", action)
                    responds = [c["argv"] for c in self.respond_calls()]
                    self.assertEqual([flag_values(r, "--action") for r in responds], [[action]],
                                     where)
                    self.assertEqual(flag_values(responds[0], "--wait"),
                                     [wait_flag(FULL_WAIT_SECONDS)], where)
                    self.assertEqual(self.runs_started(), [], where)
                    self.assert_passed(client, code, axi, where)
                    self.assertNotIn("inFlight", self.posted(GATES_PATH)[-1]["gate"], where)

    def test_a_respond_is_recorded_as_a_decision_of_the_caller_at_the_step(self):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(answer(self.ended("passed"), ended=True),
                          parked=self.parked("test", "awaiting_approval", [TEST_FINDING]))
                _code, _axi, where = self.gate(client, "--respond", "approve")
                self.assertEqual([body.get("agentId") for body in self.posted(GATE_DECISIONS_PATH)],
                                 [AGENT], where)
                decision = self.decisions()[0]
                self.assertEqual({k: decision.get(k) for k in ("runId", "action", "step")},
                                 {"runId": RUN_ID, "action": "approve", "step": "test"},
                                 f"{where} decision={decision!r}")

    def test_a_fix_carries_the_users_findings_ignores_and_instructions(self):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(answer(self.parked("review", "fix_review", [THIRD_FINDING])),
                          answer(self.ended("passed"), ended=True),
                          parked=self.parked("review", "awaiting_approval",
                                             [CODE_FINDING, SECOND_FINDING, THIRD_FINDING]))
                code, axi, where = self.gate(
                    client, "--respond", "fix",
                    "--findings", f"{CODE_FINDING[0]},{SECOND_FINDING[0]}",
                    "--ignore", THIRD_FINDING[0], "--instructions", INSTRUCTIONS)
                responds = [c["argv"] for c in self.respond_calls()]
                self.assertEqual(len(responds), 1, where)
                self.assertEqual(flag_values(responds[0], "--action"), ["fix"], where)
                self.assertEqual(listed_ids(responds[0], "--findings"),
                                 {CODE_FINDING[0], SECOND_FINDING[0]}, where)
                self.assertEqual(listed_ids(responds[0], "--ignore"), {THIRD_FINDING[0]}, where)
                self.assertEqual(flag_values(responds[0], "--instructions"), [INSTRUCTIONS],
                                 where)
                self.assertEqual(self.decisions(), [
                    {"runId": RUN_ID, "action": "fix", "step": "review",
                     "findings": [CODE_FINDING[0], SECOND_FINDING[0]],
                     "instructions": INSTRUCTIONS}], where)
                self.assert_handed_over(client, code, axi, [THIRD_FINDING], where)
                self.assert_left_parked_on_the_board([THIRD_FINDING], where)

    def test_past_the_users_answer_the_gate_still_fixes_documentation_itself(self):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(answer(self.parked("document", "awaiting_approval", [DOC_FINDING])),
                          answer(self.ended("passed"), ended=True),
                          parked=self.parked("review", "awaiting_approval", [CODE_FINDING]))
                code, axi, where = self.gate(client, "--respond", "approve")
                self.assertEqual([(flag_values(c["argv"], "--action"),
                                   listed_ids(c["argv"], "--findings"))
                                  for c in self.respond_calls()],
                                 [(["approve"], set()), (["fix"], {DOC_FINDING[0]})], where)
                self.assertEqual([(d.get("action"), d.get("step")) for d in self.decisions()],
                                 [("approve", "review"), ("fix", "document")], where)
                self.assert_passed(client, code, axi, where)


class AnAnswerAnswersTheParkedQuestionTest(HandoverCase):
    """The run is parked at a review question when the user's answer comes."""

    def test_the_last_questions_answer_is_sent_once_recorded_and_drives_the_run_on(self):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(answer(self.ended("passed"), ended=True),
                          parked=self.parked("review", "awaiting_approval", [QUESTION]))
                code, axi, where = self.gate(client, "--answer", QUESTION[0], "--text", TEXT)
                answers = [c["argv"] for c in self.answer_calls()]
                self.assertEqual([(flag_values(a, "--question"), flag_values(a, "--answer"),
                                   flag_values(a, "--wait")) for a in answers],
                                 [([QUESTION[0]], [TEXT], [wait_flag(FULL_WAIT_SECONDS)])], where)
                self.assertEqual([c["argv"] for c in self.respond_calls()], [], where)
                self.assertEqual(self.runs_started(), [], where)
                self.assertEqual([body.get("agentId") for body in self.posted(GATE_DECISIONS_PATH)],
                                 [AGENT], where)
                self.assertEqual(self.decisions(), [
                    {"runId": RUN_ID, "action": "answer", "step": "review",
                     "findings": [QUESTION[0]], "instructions": TEXT}], where)
                self.assert_passed(client, code, axi, where)

    def test_a_question_still_open_is_handed_over_again(self):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(answer(self.parked("review", "awaiting_approval", [OTHER_QUESTION])),
                          parked=self.parked("review", "awaiting_approval",
                                             [QUESTION, OTHER_QUESTION]))
                code, axi, where = self.gate(client, "--answer", QUESTION[0], "--text", TEXT)
                self.assertEqual(len(self.answer_calls()), 1, where)
                self.assertEqual([d.get("findings") for d in self.decisions()], [[QUESTION[0]]],
                                 where)
                self.assert_handed_over(client, code, axi, [OTHER_QUESTION], where)


class AnAnswerWithNothingToAnswerIsRefusedTest(HandoverCase):
    """No run is parked: the branch has none yet, or its run is going, or it
    has ended. The same command is sent once the run is parked."""

    def assert_refused_with_nothing_sent(self, finding, *argv):
        runs = {"none": {},
                "going": {"status": self.running_status(), "active": True},
                "ended": {"status": self.ended("passed")}}
        for client in self.clients:
            for name, state in runs.items():
                with self.subTest(client=client, run=name):
                    self.play(answer(self.ended("passed"), ended=True), **state)
                    code, axi, where = self.gate(client, *argv)
                    self.assertIs(axi.get("ok"), False, where)
                    self.assertNotEqual(code, 0, where)
                    self.assertEqual([c["argv"] for c in self.drive_calls()], [], where)
                    self.assertEqual([c["argv"] for c in self.calls() if is_recover(c)], [], where)
                    self.assertEqual(self.decisions(), [], where)
                    self.play(answer(self.ended("passed"), ended=True),
                              parked=self.parked("review", "awaiting_approval", [finding]))
                    _code, _axi, where = self.gate(client, *argv)
                    self.assertEqual(len(self.respond_calls()) + len(self.answer_calls()), 1,
                                     where)

    def test_a_respond_is_refused(self):
        self.assert_refused_with_nothing_sent(CODE_FINDING, "--respond", "approve")

    def test_an_answer_is_refused(self):
        self.assert_refused_with_nothing_sent(QUESTION, "--answer", QUESTION[0], "--text", TEXT)


class AnAnswerThatIsNotWholeIsRefusedTest(HandoverCase):
    """The run is parked at a question. The refused command sends nothing,
    and the whole one, given next, is sent."""

    def assert_refused_until_whole(self, *argv):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(answer(self.ended("passed"), ended=True),
                          parked=self.parked("review", "awaiting_approval", [QUESTION]))
                self.current_board = answering_board()
                code, out, err = self.drive_raw(client, self.current_board, *argv)
                where = f"[{client}] code={code} stdout={out!r} stderr={err!r}"
                self.assertNotEqual(code, 0, where)
                self.assertEqual([c["argv"] for c in self.drive_calls()]
                                 if self.calls() else [], [], where)
                self.assertEqual(self.decisions(), [], where)
                _code, _axi, where = self.gate(client, "--answer", QUESTION[0], "--text", TEXT)
                self.assertEqual(len(self.answer_calls()), 1, where)

    def test_an_answer_without_its_text_sends_nothing(self):
        self.assert_refused_until_whole("--answer", QUESTION[0])

    def test_a_respond_together_with_an_answer_sends_nothing(self):
        self.assert_refused_until_whole("--respond", "approve", "--answer", QUESTION[0],
                                        "--text", TEXT)


class AnAnswerNoMistakesRefusesLeavesTheRunParkedTest(HandoverCase):
    """no-mistakes refuses the user's answer: its error comes back, nothing
    is recorded, and the next gate hands the same findings over."""

    def assert_refused_by_no_mistakes(self, findings, argv, error):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(answer(self.ended("passed"), ended=True),
                          parked=self.parked("review", "awaiting_approval", findings))
                code, axi, where = self.gate(client, *argv)
                self.assertIs(axi.get("ok"), False, where)
                self.assertNotEqual(code, 0, where)
                self.assertIn(error, str(axi.get("error")), where)
                self.assertEqual(len(self.respond_calls()) + len(self.answer_calls()), 1, where)
                self.assertEqual(self.decisions(), [], where)
                self.assertEqual([c["argv"] for c in self.calls() if is_recover(c)], [], where)
                self.assertEqual([g for g in self.posted(GATES_PATH)
                                  if g["gate"].get("inFlight") is not True], [], where)
                self.assertNotIn(STOPPED, [s.get("outcome") for s in self.snapshots()], where)
                self.assert_never_aborted(client)
                code, axi, where = self.gate(client)
                self.assert_handed_over(client, code, axi, findings, where)

    def test_a_fix_that_leaves_a_finding_out(self):
        self.assert_refused_by_no_mistakes(
            [CODE_FINDING, SECOND_FINDING],
            ["--respond", "fix", "--findings", CODE_FINDING[0]], FINDINGS_LEFT_OUT_ERROR)

    def test_a_respond_while_a_question_is_open(self):
        self.assert_refused_by_no_mistakes(
            [QUESTION], ["--respond", "approve"], QUESTION_OPEN_ERROR)

    def test_an_answer_to_a_question_the_run_did_not_ask(self):
        self.assert_refused_by_no_mistakes(
            [QUESTION], ["--answer", OTHER_QUESTION[0], "--text", TEXT], NO_SUCH_QUESTION_ERROR)


class AnOverrideTheUserMadePassesTheGateTest(HandoverCase):
    """The user approves a finding of the test step, so the run ends
    `passed-with-override`."""

    def test_an_override_behind_the_users_approval_passes(self):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(answer(self.ended("passed-with-override"), ended=True),
                          parked=self.parked("test", "awaiting_approval", [TEST_FINDING]))
                code, axi, where = self.gate(client, "--respond", "approve")
                self.assert_passed(client, code, axi, where)

    def test_an_override_a_later_gate_sees_passes_too(self):
        declare_release_gate_wait(self.tmpdir, 60_000)
        for client in self.clients:
            with self.subTest(client=client):
                self.play(self.elapsed(60, self.running_status(steps=LINT_RUNNING)),
                          answer(self.ended("passed-with-override"), ended=True),
                          parked=self.parked("test", "awaiting_approval", [TEST_FINDING]))
                _code, axi, where = self.gate(client, "--respond", "approve")
                self.assertEqual(axi.get("outcome"), "running", where)
                self.assertIn(flag_values(self.respond_calls()[0]["argv"], "--wait"),
                              ([wait_flag(60)], [wait_flag(59)]), where)
                self.assertEqual([d.get("action") for d in self.decisions()], ["approve"], where)
                board = holding_records(answering_board(), self.snapshots())
                code, axi, where = self.gate(client, board=board)
                self.assertEqual(self.runs_started(), [], where)
                self.assertEqual([c["argv"] for c in self.respond_calls()], [], where)
                self.assert_passed(client, code, axi, where)

    def test_an_override_after_only_the_gates_own_fix_is_refused(self):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(answer(self.parked("review", "awaiting_approval", [DOC_FINDING])),
                          answer(self.ended("passed-with-override"), ended=True))
                code, axi, where = self.gate(client)
                self.assertIs(axi.get("ok"), False, where)
                self.assertEqual(code, 1, where)
                self.assertEqual(self.envelope_list(client, axi, "stopped"), [], where)
                self.assertNotIn(RELEASE_CHECKS, [s.get("step") for s in axi.get("steps") or []],
                                 where)


if __name__ == "__main__":
    unittest.main()
