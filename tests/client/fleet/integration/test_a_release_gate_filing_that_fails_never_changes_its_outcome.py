"""A `release-gate` whose record the board refuses, or cannot be reached
for, ends exactly as it would against a working board, on every client.

    release-gate --release X.Y.Z --agent <id>

The board records the gate; it never decides it. Whether the board refuses a
filing as ill-formed (400), refuses it for a label it holds no release for
(404), or cannot be reached for it, the gate's exit code, `ok`, `outcome`,
steps, fixes and stopping findings are those of the same gate filed to a
working board; the envelope's `warnings` names the failed `release-gate`
filing, and a working board's draws none.

INTEGRATION: the project is a scratch git-flow repository built by a real
local `git`; the `no-mistakes` on PATH is a recording double playing runs in
the shapes no-mistakes v1.106.1 gave; the board is the scripted fake of
`urllib.request.urlopen`, answering the gate's release reads and the filing
as each case scripts it (no answer is an unreachable board). Each client is
driven in process through its real `main()`.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.fleet.integration.test_a_release_gate_filing_that_fails_never_changes_its_outcome
"""

import unittest

from tests.client.a_release_gate_files_its_record_helpers import (
    REFUSED_ILL_FORMED,
    REFUSED_ILL_FORMED_ERROR,
    REFUSED_UNKNOWN_LABEL,
    REFUSED_UNKNOWN_LABEL_ERROR,
    RELEASE_GATE_TYPE,
    RecordFilingCase,
    filing_board,
    gate_outcome,
)
from tests.client.a_release_gate_reviews_the_release_helpers import answer

CODE_FINDING = ("nameerror-nam", "error", "greet.py", "auto-fix",
                "greet.py renames `greet` to `hello`, but the body still calls `greet(name)`.")
DOC_FINDING = ("readme-stale-greet", "error", "README.md", "auto-fix",
               "README.md still says \"Call `greet(name)`\", but the function is now `hello`.")

#: Each way a filing fails: its name, the board's answer to it (None: no
#: answer, the board unreachable), and the error the warning relays (None:
#: no board answered).
FAILED_FILINGS = (
    ("refused as ill-formed", REFUSED_ILL_FORMED, REFUSED_ILL_FORMED_ERROR),
    ("refused for an unknown label", REFUSED_UNKNOWN_LABEL, REFUSED_UNKNOWN_LABEL_ERROR),
    ("unreachable", None, None),
)


class AFailedFilingCase(RecordFilingCase):
    """Drive one gate against a working board, then against each failing
    one, and compare."""

    def drive_gate(self, client, board):
        """Drive this case's gate against `board`."""
        raise NotImplementedError

    def assert_unchanged_by_each_failed_filing(self, expected_ok):
        for client in self.clients:
            code, axi, err = self.drive_gate(client, filing_board())
            working = gate_outcome(code, axi)
            where = f"[{client}] working board: code={code} axi={axi!r} stderr={err!r}"
            self.assertIs(working["ok"], expected_ok, where)
            self.assertEqual(axi.get("warnings") or [], [], where)
            self.assertTrue(self.filings(), f"{where} the gate filed nothing")
            for name, refusal, error in FAILED_FILINGS:
                with self.subTest(client=client, filing=name):
                    code, axi, err = self.drive_gate(client, filing_board(refusal))
                    where = f"[{client}] {name}: code={code} axi={axi!r} stderr={err!r}"
                    self.assertTrue(self.filings(), f"{where} the gate attempted no filing")
                    self.assertEqual(gate_outcome(code, axi), working, where)
                    warnings = [str(w) for w in axi.get("warnings") or []]
                    naming = [w for w in warnings if RELEASE_GATE_TYPE in w]
                    self.assertTrue(naming, f"{where} warnings={warnings!r}")
                    if error is not None:
                        self.assertTrue([w for w in naming if error in w],
                                        f"{where} a warning relays the board's error "
                                        f"{error!r}; warnings={warnings!r}")


class APassingGateStandsWhenItsFilingFailsTest(AFailedFilingCase):
    """No-mistakes' own run passes, and so do the checks and the
    verification."""

    def drive_gate(self, client, board):
        return self.drive_against(client, board)

    def test_a_passing_gate_passes_the_same_whatever_the_board_does_with_its_record(self):
        self.assert_unchanged_by_each_failed_filing(True)


class AStoppedGateStandsWhenItsFilingFailsTest(AFailedFilingCase):
    """The run fixes a doc finding and is stopped by a code finding at
    review, its fix brought home."""

    def drive_gate(self, client, board):
        return self.drive_against(client, board, [
            answer(self.parked("review", "awaiting_approval", [CODE_FINDING, DOC_FINDING])),
            answer(self.parked("review", "fix_review", [CODE_FINDING])),
            answer(self.ended("passed-with-override", preserved=True), ended=True,
                   preserves=True),
        ])

    def test_a_stopped_gate_stops_the_same_whatever_the_board_does_with_its_record(self):
        self.assert_unchanged_by_each_failed_filing(False)


if __name__ == "__main__":
    unittest.main()
