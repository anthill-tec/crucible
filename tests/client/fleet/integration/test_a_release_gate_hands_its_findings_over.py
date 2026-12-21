"""A `release-gate` hands a parked run over to the user when it holds a
finding the gate may not answer, on every client.

    release-gate --release X.Y.Z --agent <id>

The gate answers one kind of gate by itself: one holding only documentation
findings no-mistakes may fix. Any other finding hands the whole gate over: one
marked `ask-user` (a documentation file included), one outside the
documentation or on no file, and a review question (`question-<id>`).

- The run is left parked: no answer is sent, nothing is brought home, and
  neither the release checks nor the verification runs.
- The envelope answers `ok: false`, exit 1, `outcome: awaiting`, every finding
  at the gate under `findings`, and the commands that answer it in `help`.
- Now keeps the parked gate with its findings, and History a running record.
- Running the gate again hands the same run over again.

INTEGRATION: a scratch git-flow repository built by a real local `git`; the
`no-mistakes` on PATH is a recording double playing a run in the shapes
no-mistakes v1.106.1 gave. The board is a scripted fake of
`urllib.request.urlopen`. Each client is driven in process through its real
`main()`, with a stand-in for the full verification.
"""

import unittest

from tests.client.a_release_gate_files_its_record_helpers import (
    HandoverCase,
    without_severity_and_description,
)
from tests.client.a_release_gate_reviews_the_release_helpers import answer

DOC_FINDING = ("readme-stale-greet", "error", "README.md", "auto-fix",
               "README.md still says \"Call `greet(name)`\", but the function is now `hello`.")
ASK_USER_ON_A_DOC = ("unrequired-plan-changes", "warning", "docs/research/plan.md", "ask-user",
                     "The branch also edits the plan of the next release; is that intended?")
CODE_FINDING = ("nameerror-nam", "error", "greet.py", "auto-fix",
                "greet.py renames `greet` to `hello`, but the body still calls `greet(name)`.")
NO_FILE_FINDING = ("test-no-coverage", "warning", "", "auto-fix",
                   "No test covers the renamed function.")
QUESTION = ("question-rename-scope", "warning", "greet.py", "ask-user",
            "Should `greet` stay as an alias? Options: keep it, or drop it.")


class AGateTheUserMustAnswerIsHandedOverTest(HandoverCase):
    """Each run parks once. Were the gate to answer it, the run would end
    passed."""

    def assert_a_park_is_handed_over(self, step, findings):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(answer(self.parked(step, "awaiting_approval", findings)),
                          answer(self.ended("passed"), ended=True))
                code, axi, where = self.gate(client)
                self.assertEqual([c["argv"] for c in self.respond_calls()], [], where)
                self.assertEqual([c["argv"] for c in self.answer_calls()], [], where)
                self.assert_handed_over(client, code, axi, findings, where)
                self.assertEqual(self.decisions(), [], where)

    def test_an_ask_user_finding_on_a_documentation_file_is_handed_over(self):
        self.assert_a_park_is_handed_over("review", [ASK_USER_ON_A_DOC])

    def test_a_finding_on_a_code_file_is_handed_over(self):
        self.assert_a_park_is_handed_over("review", [CODE_FINDING])

    def test_a_finding_on_no_file_at_a_later_step_is_handed_over(self):
        self.assert_a_park_is_handed_over("test", [NO_FILE_FINDING])

    def test_a_review_question_is_handed_over(self):
        self.assert_a_park_is_handed_over("review", [QUESTION])

    def test_a_gate_mixing_documentation_and_other_findings_is_handed_over_whole(self):
        self.assert_a_park_is_handed_over("review", [DOC_FINDING, CODE_FINDING,
                                                     ASK_USER_ON_A_DOC])


class AFindingGivenWithoutEveryFieldIsHandedOverTest(HandoverCase):
    """no-mistakes gives the finding no severity and no description."""

    def test_the_missing_fields_are_empty_and_every_filing_is_accepted(self):
        fid, _severity, file, action, _text = CODE_FINDING
        bare = (fid, "", file, action, "")
        for client in self.clients:
            with self.subTest(client=client):
                self.play(answer(without_severity_and_description(
                              self.parked("review", "awaiting_approval", [CODE_FINDING]),
                              CODE_FINDING)),
                          answer(self.ended("passed"), ended=True))
                code, axi, where = self.gate(client)
                self.assert_handed_over(client, code, axi, [bare], where)
                self.assert_left_parked_on_the_board([bare], where)
                self.assertEqual(axi.get("warnings") or [], [], where)


class AHandoverOffersTheAnswersTest(HandoverCase):
    """The help of a handover offers the gate's own commands."""

    def test_findings_are_offered_the_three_responds(self):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(parked=self.parked("review", "awaiting_approval", [CODE_FINDING]))
                _code, axi, where = self.gate(client)
                offered = " ".join(self.offered(axi, "--respond"))
                for action in ("approve", "fix", "skip"):
                    self.assertIn(action, offered, where)
                self.assertEqual(self.offered(axi, "--answer"), [], where)

    def test_a_question_is_offered_an_answer_and_its_text(self):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(parked=self.parked("review", "awaiting_approval", [QUESTION]))
                _code, axi, where = self.gate(client)
                self.assertIn("--text", " ".join(self.offered(axi, "--answer")), where)
                self.assertEqual(self.offered(axi, "--respond"), [],
                                 f"{where} no-mistakes takes no respond while a question is open")


class AHandedOverRunStaysOnTheBoardTest(HandoverCase):
    """What Now and History are left with, by a first gate and by one run
    again on the run it left parked."""

    FINDINGS = (CODE_FINDING, DOC_FINDING)

    def test_now_keeps_the_parked_gate_with_its_findings_and_history_a_running_record(self):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(answer(self.parked("review", "awaiting_approval", self.FINDINGS)),
                          answer(self.ended("passed"), ended=True))
                _code, _axi, where = self.gate(client)
                self.assert_left_parked_on_the_board(self.FINDINGS, where)

    def test_running_the_gate_again_hands_the_same_run_over_and_answers_nothing(self):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(answer(self.parked("review", "awaiting_approval", self.FINDINGS)),
                          answer(self.ended("passed"), ended=True))
                self.gate(client)
                code, axi, where = self.gate(client)
                self.assertEqual([c["argv"] for c in self.respond_calls()], [], where)
                self.assertEqual([c["argv"] for c in self.answer_calls()], [], where)
                self.assertEqual(self.runs_started(), [], where)
                self.assert_handed_over(client, code, axi, self.FINDINGS, where)
                self.assert_left_parked_on_the_board(self.FINDINGS, where)


if __name__ == "__main__":
    unittest.main()
