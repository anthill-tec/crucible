"""A run with no verdict is never sealed green; a real verdict still seals (§S3).

The sealing decision, driven straight through the shared `gate_from_axi` on
captured `no-mistakes axi status` snapshots: a nine-row ladder with no
top-level `outcome` seals neither `passed` nor `checks-passed`, whatever state
its unrun steps are in; a resolved `passed`, `checks-passed` or `cancelled`
seals verbatim, and a failed step seals `failed`.

Pure: the shared module is loaded and called on decoded snapshots. The whole
`gate-run`, which spawns a stand-in `no-mistakes`, is
`tests/client/bun/integration/test_a_run_still_going_is_never_sealed.py`.
"""

import importlib.util
import unittest

from tests.client import TEST_INSTALL_CLIENTS
from tests.client.a_run_still_going_is_never_sealed_helpers import (
    _FAILED_STEP_SNAPSHOT,
    _resolved_as,
    _snapshot_with_unrun_steps_at,
)

AXI_MODULE_PATH = TEST_INSTALL_CLIENTS / "_crucible_axi.py"
INTENT = "seal the release run"


def _load_module(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


_AXI = _load_module(AXI_MODULE_PATH, "axi_under_test_never_sealed_unit")


class _SealingTestBase(unittest.TestCase):

    def seal(self, snapshot):
        """Decode a snapshot the way the proxy does and take the SEALING gate
        from it. The decode and the row count are asserted first: a fixture
        that stopped parsing, or a ladder that lost rows, would fail these
        tests for a reason that is not the defect under test."""
        decoded = _AXI._decode_axi_snapshot(snapshot)
        self.assertIsInstance(
            decoded, dict,
            "harness: the captured snapshot must decode through the client's "
            "own TOON reader before anything can be asserted about the seal "
            "it produces; got " + repr(decoded))
        gate, nsteps = _AXI.gate_from_axi(decoded, INTENT, final=True)
        self.assertEqual(
            nsteps, 9,
            "harness: the real tool always emits NINE rows and the whole "
            "defect lives in what is inferred from them; got " + repr(nsteps))
        return gate


class ARunWithNoResolvedOutcomeIsNeverSealedPassedTest(_SealingTestBase):
    """§S3 — a snapshot with NO `outcome` key seals nothing green, in every
    state an unfinished step can be in.

    Four states, four TESTS rather than four assertions in one method: a
    partial fix — one that special-cases `awaiting_approval` and leaves
    `pending` inferring green, say — then shows as two reds beside two greens
    instead of hiding behind the first assertion to fire.

    The bound is `passed` OR `checks-passed`, not `passed` alone: the
    renderer's `workflowLens` flips a wave to `gated` on either, from a set
    nothing ever removes from, so both are a false green and only the absence
    of a verdict is honest."""

    FALSE_GREENS = ("passed", "checks-passed")

    def outcome_with_unrun_steps_at(self, state):
        return self.seal(_snapshot_with_unrun_steps_at(state)).get("outcome")

    def test_a_run_whose_unrun_steps_are_pending_is_not_sealed_green(self):
        outcome = self.outcome_with_unrun_steps_at("pending")
        self.assertNotIn(
            outcome, self.FALSE_GREENS,
            "PENDING: a run whose steps have not been reached has not passed — "
            "the absence of a failure is not a verdict, and this is the exact "
            "state the nine-row ladder sits in while a run is still going; "
            "got " + repr(outcome))

    def test_a_run_whose_unrun_steps_are_running_is_not_sealed_green(self):
        outcome = self.outcome_with_unrun_steps_at("running")
        self.assertNotIn(
            outcome, self.FALSE_GREENS,
            "RUNNING: a step still executing cannot have produced a verdict; "
            "sealing here claims an outcome the run has not reached; "
            "got " + repr(outcome))

    def test_a_run_whose_unrun_steps_are_fixing_is_not_sealed_green(self):
        outcome = self.outcome_with_unrun_steps_at("fixing")
        self.assertNotIn(
            outcome, self.FALSE_GREENS,
            "FIXING: a run repairing its own findings is mid-flight by "
            "definition, and its findings are precisely what a green seal "
            "would hide; got " + repr(outcome))

    def test_a_run_whose_unrun_steps_are_awaiting_approval_is_not_sealed_green(self):
        outcome = self.outcome_with_unrun_steps_at("awaiting_approval")
        self.assertNotIn(
            outcome, self.FALSE_GREENS,
            "AWAITING_APPROVAL: the state the 2026-09-09 run was really in — "
            "held at review with four findings — when it was sealed green. "
            "A run waiting on a human decision has not decided; "
            "got " + repr(outcome))


class ARealVerdictStillSealsTest(_SealingTestBase):
    """PASS-SIDE — every test here passes BEFORE the fix and must pass after
    it. They are the measurement behind "the fix narrows the fallback without
    changing a real verdict": remove the green inference and these four are
    what must be left standing."""

    def test_a_resolved_passed_snapshot_still_seals_passed(self):
        self.assertEqual(
            self.seal(_resolved_as("passed")).get("outcome"), "passed",
            "a run that resolved `passed` seals `passed`: the run's OWN "
            "outcome is the verdict, and narrowing the fallback must not "
            "touch it")

    def test_a_failed_step_still_seals_failed(self):
        self.assertEqual(
            self.seal(_FAILED_STEP_SNAPSHOT).get("outcome"), "failed",
            "a FAILED step is a resolved fact, not a hold: a run that broke "
            "seals `failed` even though this snapshot carries no top-level "
            "outcome. Only the GREEN half of the fallback is the defect")

    def test_checks_passed_still_seals_verbatim(self):
        self.assertEqual(
            self.seal(_resolved_as("checks-passed")).get("outcome"),
            "checks-passed",
            "`checks-passed` is one of the four values the server accepts; a "
            "resolved one travels verbatim rather than being re-derived")

    def test_cancelled_still_seals_verbatim(self):
        self.assertEqual(
            self.seal(_resolved_as("cancelled")).get("outcome"), "cancelled",
            "`cancelled` is the fourth legal value, and the one a fallback "
            "keyed on failure would most easily lose: a cancelled run has no "
            "failed step, so the green inference would have called it passed")


if __name__ == "__main__":
    unittest.main()
