"""A `--scope` gate over a change whose every path its map ignores runs in
full, and says so: its `scopeSelection.reason` is `all-ignored`, never
`unmapped`, and it names no path unmapped. The same change under a full gate
with a map states `wouldScope.reason` `all-ignored`. A change with a path no
suite and no `ignore` glob maps still runs in full with reason `unmapped`,
naming that path.

Each statement is read from the envelope the gate prints and from the gate
milestone it posts.

Driven through the real bun client, as an OS subprocess, over a scratch git
project whose gate composes a bun suite and a python suite (see
`tests/client/a_gate_states_its_scope_and_tiers_helpers.py`), against a
recording board. The reason is decided in the shared scope module every
client loads, so one client stands for them all here; the other stacks' own
scoped-gate tests state it for theirs.

Invocation:
    .venv/bin/python clients/python-crucible.py integration \
        --start-dir tests/client/fleet/integration \
        --pattern 'test_a_scoped_gate_says_why_it_ran_in_full.py'
"""

import unittest

from tests.client.a_gate_states_its_scope_and_tiers_helpers import (
    BUN_UNIT_SUITE,
    PYTHON_SUITE,
    UNMAPPED_PATH,
    GateBoard,
    drive_bun_gate,
    gate_milestones,
    python_suite_runs,
    suite_rows,
    transcript,
    whole_bun_suite_runs,
)


class AScopedGateSaysWhyItRanInFullTest(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.board = GateBoard("gate-says-why-full")
        try:
            cls.all_ignored = drive_bun_gate(cls.board, "all-ignored", scope=True)
            cls.all_ignored_unasked = drive_bun_gate(cls.board, "all-ignored",
                                                     scope=False)
            cls.unmapped = drive_bun_gate(cls.board, "unmapped", scope=True)
        except BaseException:
            cls.board.close()
            raise

    @classmethod
    def tearDownClass(cls):
        cls.board.close()
        super().tearDownClass()

    def envelope(self, drive):
        envelope = drive["envelope"]
        self.assertIsInstance(envelope, dict,
                              f"the gate prints its envelope; {transcript(drive)}")
        return envelope or {}

    def milestone(self, drive):
        mine = gate_milestones(drive)
        self.assertEqual(len(mine), 1,
                         f"the gate posts exactly one gate milestone; got {mine!r}; "
                         f"{transcript(drive)}")
        return mine[0] if mine else {}

    def assertRanInFull(self, drive):
        envelope = self.envelope(drive)
        self.assertEqual((drive["result"].returncode, envelope.get("ok"),
                          envelope.get("scope")), (0, True, "full"),
                         transcript(drive))
        self.assertEqual(len(whole_bun_suite_runs(drive)), 1,
                         f"the whole bun suite runs once; ran={drive['ran']!r}")
        self.assertEqual(len(python_suite_runs(drive)), 1,
                         f"the python suite runs once; ran={drive['ran']!r}")
        rows = suite_rows(envelope)
        self.assertEqual({name: (rows.get(name) or {}).get("outcome")
                          for name in (BUN_UNIT_SUITE, PYTHON_SUITE)},
                         {BUN_UNIT_SUITE: "pass", PYTHON_SUITE: "pass"},
                         f"both suites ran and passed; suites={envelope.get('suites')!r}")

    def assertReason(self, statement, reason, unmapped, where):
        self.assertIsInstance(statement, dict, f"{where} is stated")
        statement = statement or {}
        self.assertEqual((statement.get("scope"), statement.get("reason"),
                          statement.get("unmapped"), statement.get("full")),
                         ("full", reason, unmapped, []), f"{where}={statement!r}")

    # ── a change whose every path is ignored ────────────────────────────────

    def test_a_scoped_gate_over_a_wholly_ignored_change_runs_in_full(self):
        self.assertRanInFull(self.all_ignored)

    def test_a_scoped_gate_over_a_wholly_ignored_change_states_all_ignored(self):
        self.assertReason(self.envelope(self.all_ignored).get("scopeSelection"),
                          "all-ignored", [], "scopeSelection")

    def test_its_milestone_carries_the_all_ignored_reason(self):
        self.assertReason(self.milestone(self.all_ignored).get("scopeSelection"),
                          "all-ignored", [], "milestone scopeSelection")

    def test_a_full_gate_with_a_map_states_it_would_not_scope_a_wholly_ignored_change(self):
        envelope = self.envelope(self.all_ignored_unasked)
        self.assertNotIn("scopeSelection", envelope,
                         f"a gate not asked to scope states no selection; "
                         f"envelope={envelope!r}")
        self.assertReason(envelope.get("wouldScope"), "all-ignored", [], "wouldScope")
        self.assertReason(self.milestone(self.all_ignored_unasked).get("wouldScope"),
                          "all-ignored", [], "milestone wouldScope")

    # ── a change with an unmapped path ──────────────────────────────────────

    def test_a_change_with_an_unmapped_path_still_states_unmapped_naming_it(self):
        self.assertRanInFull(self.unmapped)
        self.assertReason(self.envelope(self.unmapped).get("scopeSelection"),
                          "unmapped", [UNMAPPED_PATH], "scopeSelection")
        self.assertReason(self.milestone(self.unmapped).get("scopeSelection"),
                          "unmapped", [UNMAPPED_PATH], "milestone scopeSelection")


if __name__ == "__main__":
    unittest.main()
