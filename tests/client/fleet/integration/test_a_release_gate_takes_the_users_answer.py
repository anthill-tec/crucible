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
- A run ending `passed-with-override` passes the gate only on the user's
  approval at the `test` step: given in this call, or recorded on the board as
  a gate decision for that run by an earlier one. An approval at another step,
  one the board holds for another run, none on record, or a board that cannot
  be read refuses it. Either way the run is sealed: `passed` when the gate
  accepts the override, `failed` when it refuses it.
- `--status` with an answer flag is refused: nothing is sent or read.

INTEGRATION: a scratch git-flow repository built by a real local `git`; the
`no-mistakes` on PATH is a recording double playing a run in the shapes
no-mistakes v1.106.1 gave. The board is a scripted fake of
`urllib.request.urlopen`. Each client is driven in process through its real
`main()`, with a stand-in for the full verification.
"""

import json
import unittest

from tests.client.a_release_gate_files_its_record_helpers import (
    GATE_DECISIONS_PATH,
    GATES_PATH,
    RELEASE_CHECKS,
    STOPPED,
    HandoverCase,
    answering_board,
    holding_decisions,
    holding_records,
    record_stopping_on,
)
from tests.client.a_release_gate_reviews_the_release_helpers import (
    AGENT,
    FINDINGS_LEFT_OUT_ERROR,
    FULL_WAIT_SECONDS,
    NEW_RUN_ID,
    NO_SUCH_QUESTION_ERROR,
    QUESTION_OPEN_ERROR,
    RELEASE,
    RUN_ID,
    answer,
    declare_release_gate_wait,
    flag_values,
    is_recover,
    listed_ids,
    pipeline_steps,
    stopping,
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

OVERRIDE = "passed-with-override"

#: What `axi rounds` answers when it cannot read a run's rounds.
ROUNDS_UNREAD = "error: no rounds could be read for this run\n"


def gate_runs(gates):
    """The run each posted gate body names."""
    return [(body.get("gate", {}).get("run") or {}).get("id") for body in gates]


def rounds_left_at(step, finding):
    """An `axi rounds --json` answer for `step` of the run, whose one round
    still lists `finding`: the step was approved past it."""
    fid, severity, file, action, text = finding
    return json.dumps({"schema_version": 1, "run_id": RUN_ID, "step": step, "rounds": [
        {"round": 1, "trigger": "initial", "selected_finding_ids": None, "fix_summary": None,
         "findings": [{"id": fid, "severity": severity, "file": file, "action": action,
                       "description": text, "line": 1}]}]}) + "\n"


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
        """The later gate reads the approval from the board alone: the run's
        rounds cannot be read in that call."""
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
                self.assertIn(RUN_ID, gate_runs(self.posted(GATES_PATH)), where)
                board = holding_decisions(holding_records(answering_board(), self.snapshots()),
                                          self.posted(GATES_PATH),
                                          self.posted(GATE_DECISIONS_PATH))
                self.answer_rounds_with(ROUNDS_UNREAD, 1)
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


class AnOverrideWithoutTheUsersApprovalAtTestIsRefusedTest(HandoverCase):
    """The run ends `passed-with-override`, but no approval of the user's at
    its `test` step is on record for it."""

    def assert_refused(self, client, code, axi, where):
        self.assertEqual(axi.get("outcome"), OVERRIDE, where)
        self.assertIs(axi.get("ok"), False, where)
        self.assertEqual(code, 1, where)
        self.assertNotIn(RELEASE_CHECKS, [s.get("step") for s in axi.get("steps") or []], where)
        self.assertIsNone(self.filed_at_verification, where)

    def approve_and_run_out(self, client, step, finding):
        """A first gate gives the user's approval at `step`, parked on
        `finding`; the run then goes on past the gate's wait, so the gate
        leaves it running. Answers the bodies of the gates and the decisions
        it posted."""
        self.play(self.elapsed(60, self.running_status(steps=LINT_RUNNING)),
                  answer(self.ended(OVERRIDE), ended=True),
                  parked=self.parked(step, "awaiting_approval", [finding]))
        _code, axi, where = self.gate(client, "--respond", "approve")
        self.assertEqual(axi.get("outcome"), "running", where)
        self.assertEqual([(d.get("action"), d.get("step")) for d in self.decisions()],
                         [("approve", step)], where)
        self.assertIn(RUN_ID, gate_runs(self.posted(GATES_PATH)), where)
        return self.posted(GATES_PATH), self.posted(GATE_DECISIONS_PATH)

    def test_an_approval_at_another_step_in_this_call_is_refused(self):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(answer(self.ended(OVERRIDE), ended=True),
                          parked=self.parked("review", "awaiting_approval", [CODE_FINDING]))
                code, axi, where = self.gate(client, "--respond", "approve")
                self.assertEqual(len(self.respond_calls()), 1, where)
                self.assert_refused(client, code, axi, where)

    def test_an_approval_at_another_step_on_the_board_is_refused(self):
        declare_release_gate_wait(self.tmpdir, 60_000)
        for client in self.clients:
            with self.subTest(client=client):
                gates, decisions = self.approve_and_run_out(client, "review", CODE_FINDING)
                board = holding_decisions(holding_records(answering_board(), self.snapshots()),
                                          gates, decisions)
                code, axi, where = self.gate(client, board=board)
                self.assertEqual([c["argv"] for c in self.respond_calls()], [], where)
                self.assert_refused(client, code, axi, where)

    def test_an_approval_the_board_holds_for_another_run_is_refused(self):
        declare_release_gate_wait(self.tmpdir, 60_000)
        for client in self.clients:
            with self.subTest(client=client):
                gates, decisions = self.approve_and_run_out(client, "test", TEST_FINDING)
                gates, decisions = (json.loads(json.dumps(posted).replace(RUN_ID, NEW_RUN_ID))
                                    for posted in (gates, decisions))
                board = holding_decisions(holding_records(answering_board(), self.snapshots()),
                                          gates, decisions)
                code, axi, where = self.gate(client, board=board)
                self.assert_refused(client, code, axi, where)

    def test_an_approval_with_none_on_record_is_refused(self):
        """The run was handed over at its test step, then approved outside
        the client: its rounds show the step approved past its finding, and
        the board holds the gate's snapshots of the run and no decision."""
        for client in self.clients:
            with self.subTest(client=client):
                self.play(answer(self.parked("test", "awaiting_approval", [TEST_FINDING])),
                          answer(self.ended(OVERRIDE), ended=True))
                _code, axi, where = self.gate(client)
                self.assertEqual(axi.get("outcome"), "awaiting", where)
                gates = self.posted(GATES_PATH)
                self.script_run([answer(self.ended(OVERRIDE), ended=True)],
                                status=self.running_status(steps=LINT_RUNNING), active=True)
                self.answer_rounds_with(rounds_left_at("test", TEST_FINDING), 0)
                board = holding_decisions(holding_records(answering_board(), self.snapshots()),
                                          gates, [])
                code, axi, where = self.gate(client, board=board)
                self.assertEqual([c["argv"] for c in self.respond_calls()], [], where)
                self.assert_refused(client, code, axi, where)

    def test_an_approval_on_a_board_that_cannot_be_read_is_refused(self):
        declare_release_gate_wait(self.tmpdir, 60_000)
        for client in self.clients:
            with self.subTest(client=client):
                self.approve_and_run_out(client, "test", TEST_FINDING)
                board = holding_records(answering_board(), self.snapshots())
                code, axi, where = self.gate(client, board=board)
                self.assertEqual([c["argv"] for c in self.respond_calls()], [], where)
                self.assert_refused(client, code, axi, where)


class AnOverriddenRunIsSealedTest(HandoverCase):
    """A run ending `passed-with-override` is sealed on the board like any
    other, so Now clears."""

    def assert_sealed(self, outcome, where):
        gates = self.posted(GATES_PATH)
        requests = [(path, (body or {}).get("agentId"))
                    for method, path, body in getattr(self.current_board, "requests", [])
                    if method == "POST"]
        where = f"{where} gates={gates!r} posts={requests!r}"
        self.assertNotEqual(gates, [], where)
        seal = gates[-1]
        self.assertNotIn("inFlight", seal["gate"], where)
        self.assertEqual(seal["gate"].get("outcome"), outcome, where)
        self.assertEqual((seal["gate"].get("run") or {}).get("id"), RUN_ID, where)
        self.assertEqual(seal.get("version"), RELEASE, where)
        self.assertEqual([g for g in gates[:-1] if "inFlight" not in g["gate"]], [], where)
        last_gate = max(i for i, (path, _) in enumerate(requests) if path == GATES_PATH)
        self.assertIn(("/api/v2/agents/unregister", seal.get("agentId")),
                      requests[last_gate + 1:], where)

    def test_an_override_the_gate_accepts_is_sealed_passed(self):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(answer(self.ended(OVERRIDE), ended=True),
                          parked=self.parked("test", "awaiting_approval", [TEST_FINDING]))
                code, axi, where = self.gate(client, "--respond", "approve")
                self.assert_passed(client, code, axi, where)
                self.assert_sealed("passed", where)

    def test_an_override_the_gate_refuses_is_sealed_failed(self):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(answer(self.parked("review", "awaiting_approval", [DOC_FINDING])),
                          answer(self.ended(OVERRIDE), ended=True))
                code, axi, where = self.gate(client)
                self.assertIs(axi.get("ok"), False, where)
                self.assertEqual(code, 1, where)
                self.assert_sealed("failed", where)


class AStatusReadWithAnAnswerIsRefusedTest(HandoverCase):
    """`--status` is given with an answer flag, the run parked and the
    board holding a record of it."""

    ANSWER_FLAGS = (("--respond", "approve"), ("--answer", QUESTION[0]),
                    ("--findings", CODE_FINDING[0]), ("--ignore", CODE_FINDING[0]),
                    ("--instructions", INSTRUCTIONS), ("--text", TEXT))

    def test_each_answer_flag_is_refused_with_nothing_sent_or_read(self):
        for client in self.clients:
            for flag, value in self.ANSWER_FLAGS:
                with self.subTest(client=client, flag=flag):
                    self.play(answer(self.ended("passed"), ended=True),
                              parked=self.parked("review", "awaiting_approval", [CODE_FINDING]))
                    board = holding_records(answering_board(),
                                            [record_stopping_on(stopping("review",
                                                                         CODE_FINDING))])
                    code, axi, where = self.gate(client, "--status", flag, value, board=board)
                    self.assertIs(axi.get("ok"), False, where)
                    self.assertNotEqual(code, 0, where)
                    self.assertEqual([c["argv"] for c in self.calls()], [], where)
                    self.assertEqual([(m, p) for m, p, _b in board.requests if m == "GET"], [],
                                     where)
                    self.assertEqual(self.decisions(), [], where)


class AnAcceptedAnswerClearsTheStopFiledForItTest(HandoverCase):
    """An earlier gate filed stops for the run: the finding the parked
    review lists, the same id at the test step, and another review finding
    the gate no longer lists. The user approves the review."""

    def test_only_the_stop_for_the_answered_finding_at_its_step_is_cleared(self):
        kept = [stopping("test", CODE_FINDING), stopping("review", SECOND_FINDING)]
        for client in self.clients:
            with self.subTest(client=client):
                self.play(answer(self.ended("passed"), ended=True),
                          parked=self.parked("review", "awaiting_approval", [CODE_FINDING]))
                board = holding_records(answering_board(), [record_stopping_on(
                    stopping("review", CODE_FINDING), *kept)])
                code, axi, where = self.gate(client, "--respond", "approve", board=board)
                self.assertEqual(len(self.respond_calls()), 1, where)
                self.assert_stopped(client, axi, kept)
                self.assertIs(axi.get("ok"), False, where)
                self.assertEqual(code, 1, where)
                self.assertNotIn(RELEASE_CHECKS, [s.get("step") for s in axi.get("steps") or []],
                                 where)


if __name__ == "__main__":
    unittest.main()
