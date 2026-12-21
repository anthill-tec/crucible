"""A `release-gate` never repeats a documentation fix that changed nothing,
on every client.

    release-gate --release X.Y.Z --agent <id>

A gate holding only plain documentation findings is fixed by the gate itself.
Once the step's newest round is a fix that no-mistakes says applied no change,
the gate is handed to the user instead, whichever `release-gate` call sent
that fix. A fix that did change something may be followed by another. Rounds
that cannot be read after a fix count as no change; the first fix at a step
needs none.

INTEGRATION: a scratch git-flow repository built by a real local `git`; the
`no-mistakes` on PATH is a recording double playing a run in the shapes
no-mistakes v1.106.1 gave, its rounds made by the fixes it was sent. The board
is a scripted fake of `urllib.request.urlopen`. Each client is driven in
process through its real `main()`, with a stand-in for the full verification.
"""

import unittest

from tests.client.a_release_gate_files_its_record_helpers import HandoverCase
from tests.client.a_release_gate_reviews_the_release_helpers import (
    answer,
    declare_release_gate_wait,
    flag_values,
    listed_ids,
    pipeline_steps,
)

DOC_FINDING = ("readme-stale-greet", "error", "README.md", "auto-fix",
               "README.md still says \"Call `greet(name)`\", but the function is now `hello`.")

REVIEW_FIXING = pipeline_steps(intent="completed", rebase="completed", review="fixing")


class NoFixIsRepeatedCase(HandoverCase):

    def first_park(self):
        return answer(self.parked("review", "awaiting_approval", [DOC_FINDING]))

    def after_a_fix(self, *, changed):
        """The run parked again on the finding, past a fix round that
        `changed` something or not."""
        return answer(self.parked("review", "fix_review", [DOC_FINDING]), changed=changed)

    def passed(self):
        return answer(self.ended("passed"), ended=True)

    def assert_fixes_sent(self, count, where):
        self.assertEqual([(flag_values(c["argv"], "--action"),
                           listed_ids(c["argv"], "--findings")) for c in self.respond_calls()],
                         [(["fix"], {DOC_FINDING[0]})] * count, where)


class AFixThatChangedNothingIsHandedOverTest(NoFixIsRepeatedCase):
    """Were the fix sent again, the run would end passed."""

    def test_the_finding_is_handed_over_and_no_second_fix_is_sent(self):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(self.first_park(), self.after_a_fix(changed=False), self.passed())
                code, axi, where = self.gate(client)
                self.assert_fixes_sent(1, where)
                self.assert_handed_over(client, code, axi, [DOC_FINDING], where)
                self.assert_left_parked_on_the_board([DOC_FINDING], where)

    def test_the_newest_round_decides_after_a_fix_that_did_change_something(self):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(self.first_park(), self.after_a_fix(changed=True),
                          self.after_a_fix(changed=False), self.passed())
                code, axi, where = self.gate(client)
                self.assert_fixes_sent(2, where)
                self.assert_handed_over(client, code, axi, [DOC_FINDING], where)

    def test_a_fix_an_earlier_gate_sent_is_not_repeated(self):
        declare_release_gate_wait(self.tmpdir, 60_000)
        for client in self.clients:
            with self.subTest(client=client):
                self.play(self.first_park(),
                          self.elapsed(59, self.running_status(steps=REVIEW_FIXING)),
                          self.after_a_fix(changed=False), self.passed())
                _code, axi, where = self.gate(client)
                self.assertEqual(axi.get("outcome"), "running", where)
                self.assert_fixes_sent(1, where)
                code, axi, where = self.gate(client)
                self.assert_fixes_sent(0, where)
                self.assertEqual(self.runs_started(), [], where)
                self.assert_handed_over(client, code, axi, [DOC_FINDING], where)

    def test_rounds_that_cannot_be_read_after_a_fix_count_as_no_change(self):
        for client in self.clients:
            for name, stdout, code in (("refused", "error: no such run\n", 1),
                                       ("not json", "round 2: changes applied\n", 0)):
                with self.subTest(client=client, rounds=name):
                    self.play(self.first_park(), self.after_a_fix(changed=True), self.passed())
                    self.answer_rounds_with(stdout, code)
                    code, axi, where = self.gate(client)
                    self.assert_fixes_sent(1, where)
                    self.assert_handed_over(client, code, axi, [DOC_FINDING], where)


class AFixThatMayGoAheadTest(NoFixIsRepeatedCase):
    """The plain documentation findings the gate still fixes itself."""

    def test_a_fix_that_changed_something_may_be_followed_by_another(self):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(self.first_park(), self.after_a_fix(changed=True), self.passed())
                code, axi, where = self.gate(client)
                self.assert_fixes_sent(2, where)
                self.assert_passed(client, code, axi, where)

    def test_the_first_fix_at_a_step_goes_ahead_with_no_rounds_to_read(self):
        for client in self.clients:
            with self.subTest(client=client):
                self.play(self.first_park(), self.passed())
                self.answer_rounds_with("error: no such run\n", 1)
                code, axi, where = self.gate(client)
                self.assert_fixes_sent(1, where)
                self.assert_passed(client, code, axi, where)


if __name__ == "__main__":
    unittest.main()
