"""A `cr-close` refusal offers only what a client can run: it never says a
client "cannot run a scoped gate".

Every client passes `cr-close` a declaration surface, so the scoped gate is
always one a client can run; the refusal's path for a client that could not
is gone, with its wording. The shared verdict (`gate_close_verdict`,
clients/_crucible_axi.py) is driven here in process with no declaration
surface at all — the one input that used to reach that path — over a fake
board read, and its emitted refusal is read off the `emit` it was given.

The no-gate-result refusal keeps its text and help order: the scoped gate
first, then the full gate (the release's), then the close with a reason.
A red gate result keeps its error.

Invocation:
    .venv/bin/python clients/python-crucible.py unit --start-dir tests/client/unit \
        --pattern test_a_cr_close_refusal_offers_only_what_a_client_can_run.py
"""

import types
import unittest

from tests.client.live_run_harness import load_client

AXI = load_client("_crucible_axi.py")

CR = "refusal-wording-1"
PROJECT_DIR = "/nonexistent/refusal-wording-project"
PROJECT_KEY = "refusal-wording-key"
CYCLE = 811
REMOVED_WORDING = "cannot run a scoped gate"


def _gate(milestone_id, **fields):
    record = {"id": milestone_id, "type": "pre-merge-gate", "label": CR,
              "timestamp": 1000, "context": {"cr": CR, "cycleId": CYCLE}}
    record.update(fields)
    return record


class _FakeBoard:
    """The ops a verdict reads through: one gate-milestone read answering
    `milestones`, every emit recorded, and nothing else reachable."""

    def __init__(self, milestones):
        self.milestones = milestones
        self.reads = []
        self.emits = []

    def get(self, path):
        self.reads.append(path)
        return {"ok": True, "milestones": list(self.milestones)}

    def emit(self, verb, ok, fields, context, warnings, legacy):
        self.emits.append((verb, ok, fields, context, warnings, legacy))

    def ops(self):
        def unreachable(*_args, **_kwargs):
            raise AssertionError("a verdict reads the gate milestones only")

        return AXI.ClientOps(
            get=self.get, post=unreachable, patch=unreachable, emit=self.emit,
            context=lambda project_dir, **kw: {"projectDir": project_dir, **kw},
            agent_id=unreachable, project_key=lambda project_dir: PROJECT_KEY,
            plans_path=unreachable, open_plans=unreachable,
            resolve_plan=unreachable, post_gate=unreachable,
            post_milestone=unreachable, base_url="http://127.0.0.1:9")


class ACrCloseRefusalOffersOnlyWhatAClientCanRunTest(unittest.TestCase):

    def _refuse(self, milestones):
        board = _FakeBoard(milestones)
        args = types.SimpleNamespace(accept_failing_gate=None, commit="c0ffee01")
        accepted, warnings, refused = AXI.gate_close_verdict(
            args, CR, PROJECT_DIR, board.ops(), surface=None, stack=None)
        self.assertEqual((accepted, warnings, refused), (None, [], 1),
                         f"the close is refused; emits={board.emits!r}")
        self.assertEqual(board.reads,
                         [f"/api/v2/projects/{PROJECT_KEY}/milestones?type=pre-merge-gate"])
        self.assertEqual(len(board.emits), 1, f"one envelope: {board.emits!r}")
        verb, ok, fields, _context, _warnings, legacy = board.emits[0]
        self.assertEqual((verb, ok), ("cr-close", False))
        self.assertEqual(legacy, f"[crucible] ERROR: {fields.get('error')}")
        return fields["error"], fields["help"]

    def assertNoRemovedWording(self, error, help_):
        for text in [error, *help_]:
            self.assertNotIn(REMOVED_WORDING, text,
                             f"the refusal offers only what a client can run; "
                             f"error={error!r} help={help_!r}")

    def test_a_cr_with_no_gate_result_is_offered_the_scoped_gate_then_the_full_one_without_a_surface(self):
        error, help_ = self._refuse([])

        self.assertNoRemovedWording(error, help_)
        self.assertEqual(
            error,
            f"cr-close refused: {CR} has no recorded pre-merge-gate result, so "
            f"nothing says its suites are green; nothing was closed")
        self.assertEqual(help_, [
            f"run the gate scoped by its change: pre-merge-gate --scope "
            f"--agent <agentId> --cycle <id> for {CR}, then re-run cr-close",
            f"or run a full gate, though the full gate is the release's: "
            f"pre-merge-gate --agent <agentId> --cycle <id> for {CR}, then "
            f"re-run cr-close",
            f"or close over it deliberately: cr-close --commit <sha> --cr {CR} "
            f'--accept-failing-gate "<reason>"',
        ])

    def test_a_red_suite_is_never_answered_with_the_removed_wording_without_a_surface(self):
        failing = {"target": "unit", "outcome": "fail", "passed": 3, "failed": 1,
                   "failingTests": ["Fixture > known_failure"]}
        error, help_ = self._refuse([
            _gate("m-1", scope="full", outcome="fail", passed=3, failed=1,
                  suites=[failing], failingTests=["Fixture > known_failure"])])

        self.assertNoRemovedWording(error, help_)
        self.assertEqual(
            error,
            f"cr-close refused: {CR}'s gate result is red \u2014 still red: "
            f"`unit` (fail, 1 failed, 3 passed; failing: Fixture > "
            f"known_failure); nothing was closed")


if __name__ == "__main__":
    unittest.main()
