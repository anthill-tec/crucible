"""A `pre-merge-gate` envelope states the tier of what it ran: a full gate
`regression`; a scoped gate the tier every suite it ran shares, else
`regression`; and every row of its `suites` table its own suite's tier.

The gate's tier never comes from its own compile step while a suite ran, nor
from whichever run it happened to ingest last: a suite run through another
stack's client counts with the tier that run was filed under.

Driven through the real clients, as OS subprocesses, against a recording
board (see `tests/client/a_gate_states_its_scope_and_tiers_helpers.py`):

  * the bun client's composed gate, over a scratch git project whose bun
    suite `test:unit` is `unit` and whose python suite runs through the
    python client's `integration` verb, scoped by a change selecting the bun
    suite, the python suite, or both, and in full;
  * the python client's gate, in full, over a project declaring a `unit`, an
    `integration` and an `e2e` suite, each its own run;
  * the go client's gate, in full, through the real `go`, over a module whose
    suites are its untagged tests and its `integration` build tag;
  * the eda client's gate, in full, over a project declaring one `unit`
    entry.

A gate counts only the runs that happened. A suite that fails still ran,
and counts with the tier it was filed under. A run that never started, or
printed no envelope, filed nothing: a gate none of whose suites ran states
the tier it states with no run at all -- `none` when this process filed
nothing itself -- whether it was scoped or full.

Invocation:
    .venv/bin/python clients/python-crucible.py integration \
        --start-dir tests/client/fleet/integration \
        --pattern 'test_a_gate_states_the_tier_its_suites_ran.py'
"""

import shutil
import unittest

from tests.client.a_gate_states_its_scope_and_tiers_helpers import (
    BUN_UNIT_SUITE,
    E2E_SUITE,
    MISSING_RUNNER,
    PY_E2E,
    PY_INTEGRATION,
    PY_UNIT,
    PYTHON_SUITE,
    GateBoard,
    bun_unit_suite_runs,
    drive_bun_gate,
    drive_eda_gate,
    drive_go_gate,
    drive_python_gate,
    python_suite_runs,
    suite_rows,
    transcript,
    whole_bun_suite_runs,
)
from tests.client.go_client_harness import go_toolchain_gap

#: The tier an envelope states when its process filed no run.
NO_RUN_TIER = "none"


class _GateTierCase(unittest.TestCase):

    def envelope(self, drive):
        envelope = drive["envelope"]
        self.assertIsInstance(envelope, dict,
                              f"the gate prints its envelope; {transcript(drive)}")
        envelope = envelope or {}
        self.assertEqual((drive["result"].returncode, envelope.get("ok")), (0, True),
                         f"the gate passed; {transcript(drive)}")
        return envelope

    def assertGateTier(self, drive, tier):
        envelope = self.envelope(drive)
        self.assertEqual(envelope.get("tier"), tier,
                         f"the gate's tier; envelope={envelope!r}")

    def assertFailedGateTier(self, drive, tier):
        """The gate printed its envelope, failed, and states `tier`."""
        envelope = drive["envelope"]
        self.assertIsInstance(envelope, dict,
                              f"the gate prints its envelope; {transcript(drive)}")
        envelope = envelope or {}
        self.assertNotEqual(drive["result"].returncode, 0,
                            f"the gate failed; {transcript(drive)}")
        self.assertIs(envelope.get("ok"), False, f"the gate failed; envelope={envelope!r}")
        self.assertEqual(envelope.get("tier"), tier,
                         f"the gate's tier; envelope={envelope!r}")

    def assertRowTiers(self, drive, expected):
        """Each row named in `expected` states that tier, and every row of
        the table states one."""
        envelope = self.envelope(drive)
        rows = suite_rows(envelope)
        self.assertEqual(sorted(rows), sorted(expected),
                         f"one row per suite; suites={envelope.get('suites')!r}")
        self.assertEqual({name: (rows.get(name) or {}).get("tier") for name in expected},
                         expected, f"suites={envelope.get('suites')!r}")


class ABunComposedGateStatesTheTierItsSuitesRanTest(_GateTierCase):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.board = GateBoard("gate-states-tier-bun")
        try:
            cls.bun_only = drive_bun_gate(cls.board, "bun-only", scope=True)
            cls.python_only = drive_bun_gate(cls.board, "python-only", scope=True)
            cls.both = drive_bun_gate(cls.board, "both", scope=True)
            cls.full = drive_bun_gate(cls.board, "both", scope=False)
        except BaseException:
            cls.board.close()
            raise

    @classmethod
    def tearDownClass(cls):
        cls.board.close()
        super().tearDownClass()

    # ── a full gate ─────────────────────────────────────────────────────────

    def test_a_full_gate_states_regression(self):
        self.assertEqual(len(whole_bun_suite_runs(self.full)), 1,
                         f"the full gate runs the whole bun suite; ran={self.full['ran']!r}")
        self.assertGateTier(self.full, "regression")

    def test_a_full_gates_every_row_states_its_suites_tier(self):
        self.assertRowTiers(self.full, {BUN_UNIT_SUITE: "unit",
                                        PYTHON_SUITE: "integration",
                                        E2E_SUITE: "e2e"})

    # ── a scoped gate ───────────────────────────────────────────────────────

    def test_a_scoped_gate_that_ran_only_the_bun_unit_suite_states_unit(self):
        self.assertEqual((len(bun_unit_suite_runs(self.bun_only)),
                          len(python_suite_runs(self.bun_only))), (1, 0),
                         f"only the bun suite ran; ran={self.bun_only['ran']!r}")
        self.assertGateTier(self.bun_only, "unit")

    def test_a_scoped_gate_whose_only_suite_ran_through_the_python_client_states_its_tier(self):
        """Never the gate's own type check's `compile`: the one suite that
        ran was filed by the python client under `integration`."""
        self.assertEqual((len(bun_unit_suite_runs(self.python_only)),
                          len(python_suite_runs(self.python_only))), (0, 1),
                         f"only the python suite ran; ran={self.python_only['ran']!r}")
        self.assertGateTier(self.python_only, "integration")

    def test_a_scoped_gate_whose_suites_ran_under_different_tiers_states_regression(self):
        self.assertEqual((len(bun_unit_suite_runs(self.both)),
                          len(python_suite_runs(self.both))), (1, 1),
                         f"both suites ran; ran={self.both['ran']!r}")
        self.assertGateTier(self.both, "regression")

    def test_a_scoped_gates_rows_state_each_suites_tier(self):
        self.assertRowTiers(self.both, {BUN_UNIT_SUITE: "unit",
                                        PYTHON_SUITE: "integration"})

    def test_a_scoped_gates_one_dispatched_row_states_the_tier_its_client_ran(self):
        self.assertRowTiers(self.python_only, {PYTHON_SUITE: "integration"})


class APythonGateOfDeclaredSuitesStatesTheTierItRanTest(_GateTierCase):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.board = GateBoard("gate-states-tier-python")
        try:
            cls.full = drive_python_gate(cls.board)
        except BaseException:
            cls.board.close()
            raise

    @classmethod
    def tearDownClass(cls):
        cls.board.close()
        for directory in cls.full["dirs"]:
            shutil.rmtree(directory, ignore_errors=True)
        super().tearDownClass()

    def test_a_full_gate_of_suites_of_two_tiers_states_regression(self):
        self.assertGateTier(self.full, "regression")

    def test_every_row_states_its_suites_tier(self):
        self.assertRowTiers(self.full, {PY_UNIT: "unit",
                                        PY_INTEGRATION: "integration",
                                        PY_E2E: "e2e"})

class ABunGateCountsOnlyTheRunsThatHappenedTest(_GateTierCase):
    """A failing suite still states its tier; a suite that never started
    states none, so a gate none of whose suites ran keeps the tier it states
    with no run."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.board = GateBoard("gate-states-tier-bun-runs")
        try:
            cls.failing = drive_bun_gate(
                cls.board, "python-only", scope=True, label="failing",
                extra_env={"FAKE_PYTHON_FAIL": "1"})
            cls.never_started = drive_bun_gate(
                cls.board, "python-only", scope=True, label="never-started",
                interpreter=MISSING_RUNNER)
            cls.full_never_started = drive_bun_gate(
                cls.board, "both", scope=False, label="never-started",
                interpreter=MISSING_RUNNER,
                args=("--skip-check", "--bun", MISSING_RUNNER))
        except BaseException:
            cls.board.close()
            raise

    @classmethod
    def tearDownClass(cls):
        cls.board.close()
        super().tearDownClass()

    def test_a_scoped_gate_whose_only_suite_failed_states_the_tier_it_ran(self):
        self.assertEqual(len(python_suite_runs(self.failing)), 1,
                         f"the python suite ran; ran={self.failing['ran']!r}")
        self.assertFailedGateTier(self.failing, "integration")

    def test_a_scoped_gate_whose_only_suite_never_started_keeps_its_tier(self):
        """Never `null`: the one suite filed nothing, so the gate states
        what it states with no run."""
        self.assertEqual(python_suite_runs(self.never_started), [],
                         f"the python suite never ran; ran={self.never_started['ran']!r}")
        self.assertFailedGateTier(self.never_started, NO_RUN_TIER)

    def test_a_full_gate_none_of_whose_runs_started_does_not_state_regression(self):
        self.assertEqual((whole_bun_suite_runs(self.full_never_started),
                          python_suite_runs(self.full_never_started)), ([], []),
                         f"no suite ran; ran={self.full_never_started['ran']!r}")
        self.assertFailedGateTier(self.full_never_started, NO_RUN_TIER)

class AGoAndAnEdaFullGateStateRegressionTest(_GateTierCase):
    """A full gate states `regression` on every stack, whatever tier the
    last run it drove was filed under."""

    def test_a_full_go_gate_states_regression(self):
        gap = go_toolchain_gap()
        if gap:
            self.fail(f"the real-go gate needs: {gap}")
        drive = drive_go_gate(self)
        self.assertGreater(len(drive["run_tiers"]), 1,
                           f"the gate ran its suites; {transcript(drive)}")
        self.assertGateTier(drive, "regression")

    def test_a_full_eda_gate_of_one_unit_entry_states_regression(self):
        drive = drive_eda_gate(self)
        self.assertEqual(drive["run_tiers"], ["unit"],
                         f"the gate ran its one entry; {transcript(drive)}")
        self.assertGateTier(drive, "regression")


if __name__ == "__main__":
    unittest.main()
