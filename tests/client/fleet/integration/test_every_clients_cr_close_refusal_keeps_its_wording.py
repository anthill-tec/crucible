"""Every client's `cr-close` refusal keeps its wording and its help order, and
none says the client "cannot run a scoped gate".

The refusals, as each client's real `cr-close` emits them:

  * no gate result: the scoped gate first, then the full gate (the
    release's), then the close with a reason;
  * a red suite still declared: its scoped re-run (`--suites`) on the gate's
    cycle, then the close with a reason;
  * a base gate judged by its own outcome that did not pass: fix the failing
    test(s) and re-run the gate on its cycle, then the close with a reason;
  * a later gate that failed before it ran any suite: fix what stopped it and
    re-run the gate on that gate's cycle, then the close with a reason.

Every case drives the REAL client's `cr-close` as an OS subprocess against a
recording board (`CloseOnGateResultCase`,
tests/client/a_cr_closes_on_its_gate_result_helpers.py), in a project that is
a scratch git repository, at its merge commit's full sha: the refusal under
test is the gate's, whatever the close does with the commit.

INTEGRATION: each drive spawns the client script and serves its board reads
from a loopback recording board; no in-process fake reaches the client's
argument parsing, its declaration surface and its envelope together.

Invocation:
    .venv/bin/python clients/python-crucible.py integration \
        --start-dir tests/client/fleet/integration \
        --pattern test_every_clients_cr_close_refusal_keeps_its_wording.py
"""

import shutil
import tempfile
import unittest

from tests.client.a_cr_closes_on_its_gate_result_helpers import (
    PLAN_CYCLE,
    CloseOnGateResultCase,
    entry,
    full,
    in_cycle,
    list_gates,
    own_outcome_full_gate,
    suites_rerun,
)
from tests.client.a_lost_landing_is_recorded_from_its_merge_helpers import (
    MergeRepository,
    git_environment,
)
from tests.client.client_fleet_envelope_census_helpers import _append_to_config

REMOVED_WORDING = "cannot run a scoped gate"
#: The cycle a gate that stopped before any suite is posted on.
STOPPED_CYCLE = 702


def accept_step(cr):
    return (f"or close over it deliberately: cr-close --commit <sha> --cr {cr} "
            f'--accept-failing-gate "<reason>" --agent {cr}-closer')


class _EveryClientsRefusalKeepsItsWording(CloseOnGateResultCase):
    """The refusals, through ONE client's `cr-close`."""

    PROJECT_NAME = "refusal-wording"

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.git_root = tempfile.mkdtemp(prefix="refusal-wording-git-")
        cls.git_env = git_environment(cls.git_root)
        cls.git_env.start()
        try:
            cls.repo = MergeRepository(str(cls.project_dir))
        except BaseException:
            cls.git_env.stop()
            shutil.rmtree(cls.git_root, ignore_errors=True)
            super().tearDownClass()
            raise

    @classmethod
    def tearDownClass(cls):
        cls.git_env.stop()
        shutil.rmtree(cls.git_root, ignore_errors=True)
        super().tearDownClass()

    def _gates(self, cr, *gates):
        """This test's board holding `cr`'s open plan and its gates, oldest
        first; returns (plan id, the listed records, oldest first)."""
        plan_id = self._plan(cr)
        records = list_gates(
            self.board, self.key,
            [(self.orchestrator, cr, self._gate_fields(cr, index, gate))
             for index, gate in enumerate(gates)])
        return plan_id, records

    def _refused(self, cr, plan_id):
        result, axi = self._close(cr, self.repo.merge)
        error, help_ = self.assertRefused(cr, plan_id, result, axi)
        for text in [error, *help_]:
            self.assertNotIn(REMOVED_WORDING, text,
                             f"{self.CLIENT}: the refusal offers only what a "
                             f"client can run; error={error!r} help={help_!r}")
        return error, help_

    def test_a_cr_with_no_gate_result_is_offered_the_scoped_gate_then_the_full_gate_then_a_reason(self):
        a, _b = self.gated
        cr = f"wording-no-gate-{self.CLIENT}"
        plan_id, _records = self._gates(cr, suites_rerun(entry(a, "pass")))

        error, help_ = self._refused(cr, plan_id)

        self.assertEqual(
            error,
            f"cr-close refused: {cr} has no recorded pre-merge-gate result, so "
            f"nothing says its suites are green; nothing was closed")
        self.assertEqual(help_, [
            f"run the gate scoped by its change: pre-merge-gate --scope "
            f"--agent {cr}-closer --cycle <id> for {cr}, then re-run cr-close",
            f"or run a full gate, though the full gate is the release's: "
            f"pre-merge-gate --agent {cr}-closer --cycle <id> for {cr}, then "
            f"re-run cr-close",
            accept_step(cr),
        ], f"{self.CLIENT}")

    def test_a_red_declared_suite_is_offered_its_scoped_rerun_then_a_reason(self):
        red, other = self.gated
        cr = f"wording-red-suite-{self.CLIENT}"
        plan_id, _records = self._gates(
            cr, full(entry(red, "fail"), entry(other, "pass")))

        error, help_ = self._refused(cr, plan_id)

        self.assertEqual(
            error,
            f"cr-close refused: {cr}'s gate result is red \u2014 still red: "
            f"`{red}` (fail, 1 failed, 3 passed; failing: GateFixture > "
            f"known_failure_behaviour); nothing was closed")
        self.assertEqual(help_, [
            f"fix the red suite(s), re-run them: pre-merge-gate --suites {red} "
            f"--agent {cr}-closer --cycle {PLAN_CYCLE}, then cr-close",
            accept_step(cr),
        ], f"{self.CLIENT}")

    def test_a_base_gate_that_did_not_pass_is_offered_its_rerun_then_a_reason(self):
        cr = f"wording-own-outcome-{self.CLIENT}"
        plan_id, records = self._gates(cr, own_outcome_full_gate("fail"))

        error, help_ = self._refused(cr, plan_id)

        self.assertEqual(
            error,
            f"cr-close refused: the latest pre-merge-gate for {cr} (milestone "
            f"{records[0]['id']}, cycle {PLAN_CYCLE}) did not pass: outcome "
            f"fail, 1 failed, 4 passed; failing: GateFixture > "
            f"known_failure_behaviour; nothing was closed")
        self.assertEqual(help_, [
            f"fix the 1 failing test(s), re-run pre-merge-gate --agent "
            f"<agentId> --cycle {PLAN_CYCLE}, then cr-close",
            accept_step(cr),
        ], f"{self.CLIENT}")

    def test_a_gate_that_stopped_before_any_suite_is_offered_its_rerun_then_a_reason(self):
        a, b = self.gated
        cr = f"wording-stopped-{self.CLIENT}"
        stopped = in_cycle({"scope": "scoped", "outcome": "fail",
                            "passed": 0, "failed": 0}, cr, STOPPED_CYCLE)
        plan_id, records = self._gates(
            cr, full(entry(a, "pass"), entry(b, "pass")), stopped)

        error, help_ = self._refused(cr, plan_id)

        self.assertEqual(
            error,
            f"cr-close refused: {cr}'s latest pre-merge-gate (milestone "
            f"{records[1]['id']}, cycle {STOPPED_CYCLE}) failed before it ran "
            f"any suite, so its gate result is red; nothing was closed")
        self.assertEqual(help_, [
            f"fix what stopped it, re-run pre-merge-gate --agent <agentId> "
            f"--cycle {STOPPED_CYCLE}, then cr-close",
            accept_step(cr),
        ], f"{self.CLIENT}")


class BunRefusalKeepsItsWordingTest(_EveryClientsRefusalKeepsItsWording):
    CLIENT = "bun"


class PythonRefusalKeepsItsWordingTest(_EveryClientsRefusalKeepsItsWording):
    """A python project declaring its suites as `[targets]` entries, so a
    red one is still declared and a scoped gate can re-run it."""

    CLIENT = "python"
    GATED = ("unit", "integration")

    @classmethod
    def _declare_suites(cls):
        super()._declare_suites()
        for target in cls.GATED:
            (cls.project_dir / "tests" / target).mkdir(parents=True, exist_ok=True)
            _append_to_config(cls.project_dir,
                              f'[targets."{target}"]\nframework = "unittest"\n'
                              f'start_dir = "tests/{target}"\n')

    @property
    def gated(self):
        return self.GATED


class RustRefusalKeepsItsWordingTest(_EveryClientsRefusalKeepsItsWording):
    CLIENT = "rust"


class MvnRefusalKeepsItsWordingTest(_EveryClientsRefusalKeepsItsWording):
    CLIENT = "mvn"


class ArduinoRefusalKeepsItsWordingTest(_EveryClientsRefusalKeepsItsWording):
    CLIENT = "arduino"


class GoRefusalKeepsItsWordingTest(_EveryClientsRefusalKeepsItsWording):
    CLIENT = "go"


class EdaRefusalKeepsItsWordingTest(_EveryClientsRefusalKeepsItsWording):
    CLIENT = "eda"


# The per-client base is a template, not a test class of its own.
del _EveryClientsRefusalKeepsItsWording


if __name__ == "__main__":
    unittest.main()
