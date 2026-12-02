"""A deck whose ngspice exits non-zero fails its `runs` case with ngspice's
stderr, stripped and capped at 20 lines.

- A 25-line stderr gives exactly its first 20 lines, in order; the 21st to
  the 25th are not in the message.
- Leading and trailing blank lines are stripped BEFORE the cap counts, so a
  stderr that opens with blank lines still gives 20 lines of text.
- A stderr of 3, or of exactly 20, lines gives all of them; one of 21 gives
  its first 20.
- Every declared measurement of the deck is `<name> was not measured`.

The recorded ngspice captures hold only one non-zero exit, with three stderr
lines, so the cap is proven here, in-process: the seam is eda's own
`_deck_cases`, loaded by file path, handed a deck and the exit, stdout and
stderr of one ngspice run. No process is spawned and no board is touched.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \\
        tests.client.unit.test_an_eda_ngspice_decks_failing_runs_case_carries_at_most_twenty_lines_of_stderr
"""

import unittest

from tests.client.declaration_schema_harness import client

CAP = 20
#: The deck as it is declared, every case's suite.
DECLARED = "sim/rc.cir"


def stderr_lines(count):
    """`count` distinct lines of an ngspice-like stderr."""
    return [f"Error on line {index} : r{index} 1 2 bogus" for index in range(1, count + 1)]


class ARunsCaseCarriesAtMostTwentyLinesOfStderrTest(unittest.TestCase):

    def setUp(self):
        self.eda = client("eda")
        self.deck = self.eda.NgspiceDeck(
            DECLARED, f"/scratch/{DECLARED}",
            (self.eda.NgspiceBound("vmax", 4.9, 5.0), self.eda.NgspiceBound("tcross", None, 1)))

    def cases(self, exit_code, stderr, stdout=""):
        return self.eda._deck_cases(self.deck, exit_code, stdout, stderr)

    def runs_message(self, cases):
        self.assertEqual(cases[0][0], "runs", f"`runs` is the first case; {cases!r}")
        return cases[0][1]

    def test_a_twenty_five_line_stderr_fails_runs_with_exactly_its_first_twenty_lines(self):
        lines = stderr_lines(25)
        message = self.runs_message(self.cases(1, "\n".join(lines) + "\n"))
        self.assertEqual(message, "\n".join(lines[:CAP]), repr(message))
        self.assertEqual(len(message.splitlines()), CAP, repr(message))
        for dropped in lines[CAP:]:
            with self.subTest(line=dropped):
                self.assertNotIn(dropped, message)

    def test_leading_and_trailing_blank_lines_are_stripped_before_the_cap_counts(self):
        lines = stderr_lines(25)
        stderr = "\n   \n\n" + "\n".join(lines) + "\n\n  \n"
        message = self.runs_message(self.cases(1, stderr))
        self.assertEqual(message, "\n".join(lines[:CAP]),
                         f"20 lines of text, no blank line counted; {message!r}")

    def test_a_stderr_of_three_lines_or_of_exactly_twenty_gives_all_of_them(self):
        for count in (3, CAP):
            with self.subTest(lines=count):
                lines = stderr_lines(count)
                message = self.runs_message(self.cases(1, "\n".join(lines) + "\n"))
                self.assertEqual(message, "\n".join(lines), repr(message))

    def test_a_stderr_of_twenty_one_lines_drops_only_the_last(self):
        lines = stderr_lines(CAP + 1)
        message = self.runs_message(self.cases(1, "\n".join(lines) + "\n"))
        self.assertEqual(message, "\n".join(lines[:CAP]), repr(message))
        self.assertNotIn(lines[CAP], message)

    def test_a_capped_runs_case_leaves_every_declared_measurement_not_measured(self):
        cases = self.cases(2, "\n".join(stderr_lines(25)) + "\n",
                           stdout="vmax                =  4.96629e+00 at=  5.00000e-03\n")
        self.assertEqual([name for name, _message in cases], ["runs", "vmax", "tcross"], repr(cases))
        self.assertEqual(cases[1:], [("vmax", "vmax was not measured"),
                                     ("tcross", "tcross was not measured")], repr(cases))


if __name__ == "__main__":
    unittest.main()
