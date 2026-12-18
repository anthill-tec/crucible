"""Every snapshot a `release-gate` files names the commit it was filed on,
on every client.

    release-gate --release X.Y.Z --agent <id>

Each `release-gate` milestone's `releaseGate` carries `head`: the project's
`git rev-parse HEAD` at the moment that snapshot is filed. A run that
brought fixes home files its last snapshot after them, so its last `head` is
the fix commit while its first is the release head the gate started on.

INTEGRATION: the project is a scratch git-flow repository built by a real
local `git`; the `no-mistakes` on PATH is a recording double playing runs in
the shapes no-mistakes v1.106.1 gave, and its recover fast-forwards the
project onto the fix commit the run preserved; the board is the scripted
fake of `urllib.request.urlopen`, which notes the project's HEAD as each
snapshot is posted. Each client is driven in process through its real
`main()`, with a stand-in for the full verification.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.fleet.integration.test_a_release_gate_record_names_the_commit_it_was_filed_on
"""

import unittest

from tests.client.a_release_gate_answers_its_status_helpers import HeadAtFilingBoard
from tests.client.a_release_gate_files_its_record_helpers import (
    PASSED,
    STOPPED,
    RecordFilingCase,
    filing_board,
)
from tests.client.a_release_gate_reviews_the_release_helpers import answer

CODE_FINDING = ("nameerror-nam", "error", "greet.py", "auto-fix",
                "greet.py renames `greet` to `hello`, but the body still calls `greet(name)`.")
DOC_FINDING = ("readme-stale-greet", "error", "README.md", "auto-fix",
               "README.md still says \"Call `greet(name)`\", but the function is now `hello`.")


class ASnapshotNamesTheCommitItWasFiledOnTest(RecordFilingCase):
    """Each snapshot's `head` is the project's HEAD as the board received
    it."""

    def head_board(self):
        return HeadAtFilingBoard(filing_board().answers, self.tmpdir)

    def test_a_passing_gate_names_the_release_head_on_every_snapshot(self):
        for client in self.clients:
            with self.subTest(client=client):
                board = self.head_board()
                code, axi, err = self.drive_against(client, board)
                snapshots = self.snapshots()
                where = (f"[{client}] code={code} axi={axi!r} stderr={err!r} "
                         f"snapshots={snapshots!r} heads={board.heads!r}")
                self.assertIs(axi.get("ok"), True, where)
                self.assertEqual(len(snapshots), 4, where)
                self.assertEqual(board.heads, [self.release_head] * 4, where)
                self.assertEqual([s.get("head") for s in snapshots],
                                 [self.release_head] * 4, where)
                self.assertEqual(snapshots[-1].get("outcome"), PASSED, where)

    def test_a_gate_that_brought_fixes_home_names_the_fix_commit_on_its_last_snapshot(self):
        for client in self.clients:
            with self.subTest(client=client):
                board = self.head_board()
                code, axi, err = self.drive_against(client, board, [
                    answer(self.parked("review", "awaiting_approval",
                                       [CODE_FINDING, DOC_FINDING])),
                    answer(self.parked("review", "fix_review", [CODE_FINDING])),
                    answer(self.ended("passed-with-override", preserved=True), ended=True,
                           preserves=True),
                ])
                snapshots = self.snapshots()
                where = (f"[{client}] code={code} axi={axi!r} stderr={err!r} "
                         f"snapshots={snapshots!r} heads={board.heads!r}")
                self.assertIs(axi.get("ok"), False, where)
                self.assertEqual(len(snapshots), 4, where)
                self.assertEqual(board.heads, [self.release_head] * 3 + [self.fix_sha], where)
                self.assertEqual([s.get("head") for s in snapshots], board.heads, where)
                self.assertEqual(snapshots[0].get("head"), self.release_head, where)
                self.assertEqual(snapshots[-1].get("head"), self.fix_sha, where)
                self.assertNotEqual(snapshots[0].get("head"), snapshots[-1].get("head"), where)
                self.assertEqual(snapshots[-1].get("outcome"), STOPPED, where)
                self.assertEqual(snapshots[-1].get("fixes"),
                                 axi.get("fixes"), where)


if __name__ == "__main__":
    unittest.main()
