"""A `release-gate` hands a parked run over to the user when it holds a
finding the gate may not answer, on every client.

    release-gate --release X.Y.Z --agent <id>

The gate answers one kind of gate by itself: one holding only documentation
findings no-mistakes may fix. Any other finding hands the whole gate over: one
marked `ask-user` (a documentation file included), one outside the
documentation or on no file, and a review question (`question-<id>`). The gate
never approves: a step parked with no findings is handed over too, and so is a
gate listing fewer findings than its step counts (a cut list).

- The envelope carries what the parked gate says beyond its findings, as
  no-mistakes gave it, so the user sees why it stopped.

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
    GATE_DECISIONS_PATH,
    HandoverCase,
    without_severity_and_description,
)
from tests.client.a_release_gate_reviews_the_release_helpers import (
    RUN_ID,
    answer,
    flag_values,
    listed_ids,
)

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
USAGE_FINDING = ("doc-usage", "warning", "docs/usage.txt", "auto-fix",
                 "docs/usage.txt names `greet`.")

#: What a parked gate says beyond its findings, on its `note:` line: the
#: review gate's own note, as the gate payload probe recorded it, and the note
#: of a test step parked with no findings.
REVIEW_NOTE = ("Review auto-fix is disabled by default (`auto_fix.review: 0`; a repo or "
               "global `auto_fix.review > 0` override re-enables it), so blocking and "
               "ask-user review findings park for your decision rather than being "
               "silently self-fixed.")
REFUSAL_NOTE = ("The test step changed .github/workflows/ci.yml, a protected path; "
                "the step is parked until it is answered.")


def said_beyond_findings(value, key=None):
    """Every text an envelope holds outside its `findings`, joined."""
    if key == "findings":
        return ""
    if isinstance(value, dict):
        return " ".join(said_beyond_findings(v, k) for k, v in value.items())
    if isinstance(value, list):
        return " ".join(said_beyond_findings(v) for v in value)
    return str(value) if isinstance(value, str) else ""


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


class AStepParkedWithNoFindingsIsHandedOverTest(HandoverCase):
    """The test step parks with no findings (as a protected-path refusal
    does). Were the gate to approve it, the run would end passed."""

    def park_with_nothing_listed(self, *drive):
        self.play(*drive, parked=self.parked("test", "awaiting_approval", [],
                                             note=REFUSAL_NOTE))

    def test_the_gate_sends_no_answer_and_leaves_the_run_parked_in_now(self):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(answer(self.parked("test", "awaiting_approval", [],
                                             note=REFUSAL_NOTE)),
                          answer(self.ended("passed"), ended=True))
                code, axi, where = self.gate(client)
                self.assertEqual([c["argv"] for c in self.respond_calls()], [], where)
                self.assertEqual([c["argv"] for c in self.answer_calls()], [], where)
                self.assert_handed_over(client, code, axi, [], where)
                self.assert_left_parked_on_the_board([], where)
                self.assertEqual(self.decisions(), [], where)

    def test_running_the_gate_again_hands_it_over_again(self):
        for client in self.clients:
            with self.subTest(client=client):
                self.park_with_nothing_listed(answer(self.ended("passed"), ended=True))
                self.gate(client)
                code, axi, where = self.gate(client)
                self.assertEqual([c["argv"] for c in self.respond_calls()], [], where)
                self.assertEqual(self.runs_started(), [], where)
                self.assert_handed_over(client, code, axi, [], where)

    def test_the_help_offers_a_fix_that_names_no_findings(self):
        for client in self.clients:
            with self.subTest(client=client):
                self.park_with_nothing_listed()
                _code, axi, where = self.gate(client)
                fixes = [args for args in self.offered(axi, "--respond")
                         if args.split()[:1] == ["fix"]]
                self.assertNotEqual(fixes, [], where)
                self.assertEqual([args for args in fixes if "--findings" in args], [], where)
                self.assertEqual([c["argv"] for c in self.respond_calls()], [], where)

    def test_the_users_fix_is_sent_once_recorded_and_drives_the_run_on(self):
        for client in self.clients:
            with self.subTest(client=client):
                self.park_with_nothing_listed(answer(self.ended("passed"), ended=True))
                code, axi, where = self.gate(client, "--respond", "fix")
                responds = [c["argv"] for c in self.respond_calls()]
                self.assertEqual([flag_values(r, "--action") for r in responds], [["fix"]],
                                 where)
                self.assertEqual(listed_ids(responds[0], "--findings"), set(), where)
                self.assertEqual(self.runs_started(), [], where)
                self.assertEqual(len(self.posted(GATE_DECISIONS_PATH)), 1, where)
                self.assertEqual(self.decisions(),
                                 [{"runId": RUN_ID, "action": "fix", "step": "test"}], where)
                self.assert_passed(client, code, axi, where)


class AGateWhoseListIsCutIsHandedOverTest(HandoverCase):
    """The review gate lists documentation findings only, but its step holds
    one more that the list leaves out: the step's row counts it. Were the gate
    to fix the ones it lists, the run would end passed."""

    def test_the_listed_documentation_is_not_fixed_and_the_gate_is_handed_over(self):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(answer(self.parked("review", "awaiting_approval", [DOC_FINDING]),
                                 cut=[USAGE_FINDING]),
                          answer(self.ended("passed"), ended=True))
                code, axi, where = self.gate(client)
                self.assertEqual([c["argv"] for c in self.respond_calls()], [], where)
                self.assert_handed_over(client, code, axi, [DOC_FINDING], where)
                self.assert_left_parked_on_the_board([DOC_FINDING], where)
                self.assertEqual(self.decisions(), [], where)

    def test_a_list_holding_every_finding_its_step_counts_is_still_fixed(self):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(answer(self.parked("review", "awaiting_approval",
                                             [DOC_FINDING, USAGE_FINDING])),
                          answer(self.ended("passed"), ended=True))
                code, axi, where = self.gate(client)
                self.assertEqual([(flag_values(c["argv"], "--action"),
                                   listed_ids(c["argv"], "--findings"))
                                  for c in self.respond_calls()],
                                 [(["fix"], {DOC_FINDING[0], USAGE_FINDING[0]})], where)
                self.assert_passed(client, code, axi, where)


class AHandoverSaysWhyTheGateStoppedTest(HandoverCase):
    """The parked gate says more than its findings on its `note:` line."""

    def assert_the_note_is_carried(self, step, findings, note):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(answer(self.parked(step, "awaiting_approval", findings, note=note)),
                          answer(self.ended("passed"), ended=True))
                code, axi, where = self.gate(client)
                self.assert_handed_over(client, code, axi, findings, where)
                self.assertIn(note, said_beyond_findings(axi), where)

    def test_a_gate_with_findings_carries_its_note(self):
        self.assert_the_note_is_carried("review", [ASK_USER_ON_A_DOC], REVIEW_NOTE)

    def test_a_step_parked_with_no_findings_carries_its_note(self):
        self.assert_the_note_is_carried("test", [], REFUSAL_NOTE)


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
