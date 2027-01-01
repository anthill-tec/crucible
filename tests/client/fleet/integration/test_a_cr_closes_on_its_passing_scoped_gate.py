"""A CR closes on its passing scoped gate: `cr-close` takes a gate scoped by
its change (`pre-merge-gate --scope`) as a base, as it takes a full one, and
names no full-gate requirement when it refuses.

The verdict, read from the CR's `pre-merge-gate` milestones in time order:

  * a BASE gate is a full gate, or a `--scope` gate (scope `scoped` with a
    `scopeSelection`). A `--suites` re-run (scope `scoped`, no
    `scopeSelection`) is never a base; with no base the CR is not green;
  * counting starts at the FIRST base gate: from it on, every suite any gate
    ran counts its latest result, and a suite a later gate did not run keeps
    its earlier result;
  * the refusal points at the LATEST base gate (its cycle);
  * with no base gate the refusal reads `cr-close refused: <cr> has no
    recorded pre-merge-gate result, so nothing says its suites are green;
    nothing was closed`, and its help names `pre-merge-gate --scope --agent
    <agentId> --cycle <id>` first, then the full form, then
    `--accept-failing-gate`;
  * a base judged by its own outcome that did not pass is refused as "the
    latest pre-merge-gate for <cr> … did not pass", with no "full".

Every case drives the REAL client's `cr-close` against a recording board
(`CloseOnGateResultCase`, tests/client/a_cr_closes_on_its_gate_result_helpers.py).
The verdict is one shared function every client calls, but the close's
defining cases — a green `--scope` gate alone closes, its red suite re-run
green closes, a `--suites` re-run alone is refused — run through each of the
seven clients; the rest of the rule runs through bun.
"""

import unittest

from tests.client.a_cr_closes_on_its_gate_result_helpers import (
    ACCEPT_FLAG,
    PLAN_CYCLE,
    CloseOnGateResultCase,
    entry,
    full,
    in_cycle,
    own_outcome_full_gate,
    scope_gate,
    suites_rerun,
)

#: The cycle a later gate of a history is posted on, to tell which gate a
#: refusal points at.
LATER_CYCLE = 702

def scoped_gate_form(cr):
    """The scoped gate a refusal offers, under the closer's own `--agent`."""
    return f"pre-merge-gate --scope --agent {cr}-closer --cycle <id>"


def full_gate_form(cr):
    """The full gate a refusal offers, under the closer's own `--agent`."""
    return f"pre-merge-gate --agent {cr}-closer --cycle <id>"


def no_gate_result_error(cr):
    return (f"cr-close refused: {cr} has no recorded pre-merge-gate result, so "
            f"nothing says its suites are green; nothing was closed")


class _NoGateResultRefusal(CloseOnGateResultCase):
    """The refusal of a CR with no base gate."""

    def assertRefusedForNoGateResult(self, cr, plan_id, result, axi):
        error, help_ = self.assertRefused(cr, plan_id, result, axi)
        self.assertEqual(error, no_gate_result_error(cr),
                         f"{self.CLIENT}: the no-gate-result refusal")
        self.assertNotIn("full", error.lower(),
                         f"{self.CLIENT}: the refusal names no full-gate "
                         f"requirement; error={error!r}")
        self.assertIn(scoped_gate_form(cr), help_[0] if help_ else "",
                      f"{self.CLIENT}: the help names the scoped gate first; "
                      f"help={help_!r}")
        full_at = [i for i, line in enumerate(help_) if full_gate_form(cr) in line]
        accept_at = [i for i, line in enumerate(help_) if ACCEPT_FLAG in line]
        self.assertEqual(len(full_at), 1,
                         f"{self.CLIENT}: the help names the full gate once; "
                         f"help={help_!r}")
        self.assertEqual(len(accept_at), 1,
                         f"{self.CLIENT}: the help names {ACCEPT_FLAG} once; "
                         f"help={help_!r}")
        self.assertLess(0, full_at[0],
                        f"{self.CLIENT}: the full gate comes after the scoped "
                        f"one; help={help_!r}")
        self.assertIn("the release's", help_[full_at[0]],
                      f"{self.CLIENT}: the help says the full gate it offers "
                      f"is the release's; help={help_!r}")
        self.assertLess(full_at[0], accept_at[0],
                        f"{self.CLIENT}: {ACCEPT_FLAG} comes after the full "
                        f"gate; help={help_!r}")


class _EveryClientClosesOnItsScopedGate(_NoGateResultRefusal):
    """The close's defining cases, through ONE client's `cr-close`."""

    def test_a_green_scope_gate_alone_closes(self):
        a, b = self.gated
        cr = f"close-scope-alone-{self.CLIENT}"
        plan_id = self._history(cr, scope_gate(entry(a, "pass"), entry(b, "pass")))
        result, axi = self._close(cr, "feedc0de0101")
        self.assertClosed(cr, plan_id, "feedc0de0101", result, axi)

    def test_a_scope_gate_whose_red_suite_is_rerun_green_closes_without_an_accepted_reason(self):
        red, other = self.gated
        cr = f"close-scope-rerun-green-{self.CLIENT}"
        plan_id = self._history(
            cr,
            scope_gate(entry(red, "fail"), entry(other, "pass")),
            suites_rerun(entry(red, "pass")))
        result, axi = self._close(cr, "feedc0de0102")
        self.assertClosed(cr, plan_id, "feedc0de0102", result, axi)

    def test_a_green_suites_rerun_alone_is_refused_for_having_no_gate_result(self):
        a, _b = self.gated
        cr = f"close-suites-alone-{self.CLIENT}"
        plan_id = self._history(cr, suites_rerun(entry(a, "pass")))
        result, axi = self._close(cr, "feedc0de0103")
        self.assertRefusedForNoGateResult(cr, plan_id, result, axi)


class BunClosesOnItsScopedGateTest(_EveryClientClosesOnItsScopedGate):
    CLIENT = "bun"


class PythonClosesOnItsScopedGateTest(_EveryClientClosesOnItsScopedGate):
    CLIENT = "python"


class RustClosesOnItsScopedGateTest(_EveryClientClosesOnItsScopedGate):
    CLIENT = "rust"


class MvnClosesOnItsScopedGateTest(_EveryClientClosesOnItsScopedGate):
    CLIENT = "mvn"


class ArduinoClosesOnItsScopedGateTest(_EveryClientClosesOnItsScopedGate):
    CLIENT = "arduino"


class GoClosesOnItsScopedGateTest(_EveryClientClosesOnItsScopedGate):
    CLIENT = "go"


class EdaClosesOnItsScopedGateTest(_EveryClientClosesOnItsScopedGate):
    CLIENT = "eda"


class TheScopedGateVerdictTest(_NoGateResultRefusal):
    """The rest of the rule, through bun's `cr-close`."""

    CLIENT = "bun"

    def setUp(self):
        super().setUp()
        self.a, self.b = self.gated

    # ── no base ─────────────────────────────────────────────────────────────

    def test_a_cr_with_no_gate_at_all_is_refused_for_having_no_gate_result(self):
        cr = "close-no-gate"
        plan_id = self._history(cr)
        result, axi = self._close(cr, "feedc0de0110")
        self.assertRefusedForNoGateResult(cr, plan_id, result, axi)

    # ── counting starts at the first base ───────────────────────────────────

    def test_a_red_suites_rerun_before_the_first_scope_gate_is_not_counted(self):
        cr = "close-rerun-before-base"
        plan_id = self._history(
            cr,
            suites_rerun(entry(self.b, "fail")),
            scope_gate(entry(self.a, "pass")))
        result, axi = self._close(cr, "feedc0de0111")
        self.assertClosed(cr, plan_id, "feedc0de0111", result, axi)

    def test_a_red_scope_gate_alone_is_refused_naming_only_its_red_suite(self):
        cr = "close-red-scope-alone"
        plan_id = self._history(
            cr, scope_gate(entry(self.a, "fail"), entry(self.b, "pass")))
        result, axi = self._close(cr, "feedc0de0112")
        error, help_ = self.assertRefused(cr, plan_id, result, axi)
        self.assertNamesRedSuites(error, [self.a])
        self.assertNamesNoSuite(error, [self.b])
        self.assertNotIn("full", error.lower(), f"error={error!r}")
        self.assertHelpRerunsExactly(help_, [self.a])

    def test_a_later_scope_gate_that_did_not_run_a_red_suite_keeps_it_red(self):
        cr = "close-later-scope-skips-red"
        plan_id = self._history(
            cr,
            scope_gate(entry(self.a, "fail"), entry(self.b, "pass")),
            scope_gate(entry(self.b, "pass")))
        result, axi = self._close(cr, "feedc0de0113")
        error, help_ = self.assertRefused(cr, plan_id, result, axi)
        self.assertNamesRedSuites(error, [self.a])
        self.assertNamesNoSuite(error, [self.b])
        self.assertNotIn("full", error.lower(), f"error={error!r}")
        self.assertHelpRerunsExactly(help_, [self.a])

    def test_a_later_rerun_that_ran_a_suite_red_is_refused_naming_it(self):
        cr = "close-later-rerun-red"
        plan_id = self._history(
            cr,
            scope_gate(entry(self.a, "pass")),
            suites_rerun(entry(self.b, "fail")))
        result, axi = self._close(cr, "feedc0de0114")
        error, help_ = self.assertRefused(cr, plan_id, result, axi)
        self.assertNamesRedSuites(error, [self.b])
        self.assertNamesNoSuite(error, [self.a])
        self.assertNotIn("full", error.lower(), f"error={error!r}")
        self.assertHelpRerunsExactly(help_, [self.b])

    def test_an_earlier_red_entry_stays_red_after_a_passing_base_that_recorded_no_suites(self):
        cr = "close-red-entry-then-legacy-base"
        legacy_base = {"outcome": "pass", "passed": 5, "failed": 0}
        plan_id = self._history(
            cr,
            full(entry(self.a, "fail")),
            legacy_base)
        result, axi = self._close(cr, "feedc0de0117")
        error, help_ = self.assertRefused(cr, plan_id, result, axi)
        self.assertNamesRedSuites(error, [self.a])
        self.assertNamesNoSuite(error, [self.b])
        self.assertHelpRerunsExactly(help_, [self.a])

    # ── the refusal points at the latest base ───────────────────────────────

    def test_a_red_suite_refusal_points_at_the_latest_base_gates_cycle(self):
        cr = "close-red-latest-base"
        plan_id = self._history(
            cr,
            full(entry(self.a, "pass"), entry(self.b, "pass")),
            in_cycle(scope_gate(entry(self.a, "fail")), cr, LATER_CYCLE))
        result, axi = self._close(cr, "feedc0de0115")
        error, help_ = self.assertRefused(cr, plan_id, result, axi)
        self.assertNamesRedSuites(error, [self.a])
        self.assertNamesNoSuite(error, [self.b])
        self.assertHelpRerunsExactly(help_, [self.a], cycle=LATER_CYCLE)

    def test_a_base_judged_by_its_own_outcome_that_failed_is_refused_as_the_latest_gate(self):
        cr = "close-own-outcome-red"
        plan_id = self._history(
            cr,
            own_outcome_full_gate("pass"),
            in_cycle(own_outcome_full_gate("fail"), cr, LATER_CYCLE))
        result, axi = self._close(cr, "feedc0de0116")
        error, help_ = self.assertRefused(cr, plan_id, result, axi)
        self.assertIn(f"the latest pre-merge-gate for {cr} ", error,
                      f"error={error!r}")
        self.assertIn(f"cycle {LATER_CYCLE})", error,
                      f"the refusal points at the latest base gate; "
                      f"error={error!r}")
        self.assertNotIn(f"cycle {PLAN_CYCLE}", error, f"error={error!r}")
        self.assertIn("did not pass", error, f"error={error!r}")
        self.assertNotIn("full", error.lower(), f"error={error!r}")
        self.assertTrue(
            any(f"pre-merge-gate --agent <agentId> --cycle {LATER_CYCLE}" in line
                for line in help_),
            f"the help re-runs the gate on the latest base's cycle; "
            f"help={help_!r}")


# The per-client bases are templates, not test classes of their own.
del _NoGateResultRefusal
del _EveryClientClosesOnItsScopedGate


if __name__ == "__main__":
    unittest.main()
