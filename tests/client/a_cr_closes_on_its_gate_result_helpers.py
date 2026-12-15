"""The gate histories a CR's `cr-close` is judged on, and a test case that
drives one client's real `cr-close` over each.

A gate milestone takes one of three shapes, as the clients post them:

  * a full gate (`full`): scope `full` and its suites;
  * a gate scoped by its change (`scope_gate`, `pre-merge-gate --scope`):
    scope `scoped`, its suites, and the `scopeSelection` that says what the
    change selected;
  * a re-run of named suites (`suites_rerun`, `pre-merge-gate --suites`):
    scope `scoped` and its suites, with no `scopeSelection`.

`CloseOnGateResultCase` holds one client's declared project; each test gets
its own recording board (`RecordingBoard`) holding one open plan for its CR
and that CR's gate history, listed newest first as the server lists it, and
drives the client's `cr-close` as an OS subprocess steered only by the
project's own `[client] url` (`drive_verb`). What the close did — the plan
PATCH, the `cr-merged` post — is read off the board's request log.
"""

import re
import shutil
import time
import unittest

from tests.client.a_scoped_gate_refuses_what_it_cannot_run_helpers import (
    TARGETS,
    _declare,
    _named,
)
from tests.client.client_fleet_envelope_census_helpers import (
    CLIENT_FILES,
    _build_fake_bin_dir,
    _load_toon_module,
    _make_project_dir,
    build_argv,
    classify_envelope,
    drive_verb,
    enumerate_verbs,
)
from tests.client.live_run_harness import (
    MILESTONE_POSTED_STATUS,
    PLANS_ANSWER,
    RecordingBoard,
    milestone_posted,
)

GATE_TYPE = "pre-merge-gate"
CLOSE_VERB = "cr-close"
ACCEPT_FLAG = "--accept-failing-gate"
#: The cycle every gate of a history belongs to unless it names its own.
PLAN_CYCLE = 701

#: A `--suites` invocation in a help line: the flag and the targets it names.
_SUITES_INVOCATION = re.compile(
    r"--suites[ =]`?([^\s,`'\"()<>]+(?:,[^\s,`'\"()<>]+)*)")


def entry(target, outcome):
    """One suite entry as a gate posts it. A failing entry's failing test is
    named WITHOUT the target, so a refusal that names the target names the
    suite."""
    if outcome == "pass":
        return {"target": target, "outcome": "pass", "passed": 4, "failed": 0}
    return {"target": target, "outcome": "fail", "passed": 3, "failed": 1,
            "failingTests": ["GateFixture > known_failure_behaviour"]}


def full(*entries):
    """A full gate's milestone."""
    return {"scope": "full", "suites": list(entries)}


def scope_gate(*entries):
    """A `pre-merge-gate --scope` milestone: scope `scoped`, the suites it
    ran, and the well-formed `scopeSelection` that selected them."""
    return {"scope": "scoped", "suites": list(entries),
            "scopeSelection": {
                "scope": "scoped", "reason": None, "base": "develop",
                "changedPaths": 2,
                "suites": {e["target"]: ["src/**"] for e in entries},
                "full": [], "unmapped": []}}


def suites_rerun(*entries):
    """A `pre-merge-gate --suites` re-run's milestone: scope `scoped`, its
    suites, and no `scopeSelection`."""
    return {"scope": "scoped", "suites": list(entries)}


def own_outcome_full_gate(outcome):
    """A full gate that recorded no suites, judged by its own outcome."""
    gate = {"scope": "full", "outcome": outcome,
            "passed": 5 if outcome == "pass" else 4,
            "failed": 0 if outcome == "pass" else 1}
    if outcome == "fail":
        gate["failingTests"] = ["GateFixture > known_failure_behaviour"]
    return gate


def in_cycle(gate, cr, cycle_id):
    """`gate`, posted on cycle `cycle_id` of `cr` instead of the plan's."""
    return {**gate, "context": {"cr": cr, "cycleId": cycle_id}}


class CloseOnGateResultCase(unittest.TestCase):
    """The declared project for ONE client (`CLIENT`); each test has its own
    board and drives that client's `cr-close`."""

    CLIENT = ""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.toon = _load_toon_module()
        name = f"close-on-gate-{cls.CLIENT}"
        cls.key = f"{name}-key"
        cls.orchestrator = f"{name}-orchestrator"
        cls.project_dir = _make_project_dir(cls.CLIENT)
        env_lines = [f"CRUCIBLE_PROJECT_KEY={cls.key}\n"]
        if cls.CLIENT == "arduino":
            env_lines.append("CRUCIBLE_PROJECT_NAME=close-on-gate\n")
        (cls.project_dir / ".env").write_text("".join(env_lines))
        _declare(cls.CLIENT, cls.project_dir)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(getattr(cls, "project_dir", ""), ignore_errors=True)
        super().tearDownClass()

    @property
    def gated(self):
        """The fixture's two declared gated targets."""
        return TARGETS[self.CLIENT]["gated"]

    # ── the board ───────────────────────────────────────────────────────────

    def _plan(self, cr):
        self.board = RecordingBoard()
        self.addCleanup(self.board.close)
        self.board.answer("POST", "/api/v2/milestones",
                          milestone_posted(self.board.mint_event_id()),
                          status=MILESTONE_POSTED_STATUS)
        plan_id = 1
        self.board.answer(
            "GET", f"/api/v2/projects/{self.key}/plans",
            {**PLANS_ANSWER, "filed": 1, "plans": [
                {"planId": plan_id, "projectKey": self.key, "cr": cr,
                 "status": "open", "orchestrator": self.orchestrator,
                 "cycles": [{"id": PLAN_CYCLE, "label": "solo",
                             "kind": "red-green", "status": "done"}]}]},
            prefix=True)
        return plan_id

    def _gate_fields(self, cr, index, gate):
        """A gate milestone's fields as a gate posts them. A gate given with
        suites and no explicit outcome takes its verdict and counts from its
        entries."""
        body = {"commit": f"c0ffee{index:034x}",
                "context": {"cr": cr, "cycleId": PLAN_CYCLE}}
        suites = gate.get("suites")
        if "outcome" not in gate and suites:
            failing = [t for e in suites for t in e.get("failingTests", [])]
            body.update({
                "outcome": "fail" if any(e["outcome"] == "fail" for e in suites)
                else "pass",
                "passed": sum(e.get("passed", 0) for e in suites),
                "failed": sum(e.get("failed", 0) for e in suites)})
            if failing:
                body["failingTests"] = failing
        body.update(gate)
        return body

    def _history(self, cr, *gates):
        """This test's board holding `cr`'s open plan and its gate history,
        given oldest first, a second apart, listed newest first. Returns the
        plan id."""
        plan_id = self._plan(cr)
        start = int(time.time() * 1000)
        records = [self.board.milestone_record(
            self.key, self.orchestrator, GATE_TYPE, cr,
            at_ms=start + 1000 * index, **self._gate_fields(cr, index, gate))
            for index, gate in enumerate(gates)]
        self.board.answer(
            "GET", f"/api/v2/projects/{self.key}/milestones?type={GATE_TYPE}",
            {"ok": True, "milestones": list(reversed(records)),
             "totalCount": len(records)})
        return plan_id

    def _milestones(self, mtype, cr):
        return [b for p, b in self.board.posts()
                if p == "/api/v2/milestones" and isinstance(b, dict)
                and b.get("type") == mtype and b.get("label") == cr]

    def _plan_record(self, plan_id):
        plan_path = f"/api/v2/projects/{self.key}/plans/{plan_id}"
        closes = [b for p, b in self.board.patches()
                  if p == plan_path and isinstance(b, dict)
                  and b.get("status") == "closed"]
        self.assertLessEqual(len(closes), 1,
                             f"the plan is closed at most once; got {closes!r}")
        if not closes:
            return {"planId": plan_id, "status": "open"}
        return {"planId": plan_id, "status": "closed",
                "merge": closes[0].get("merge")}

    # ── the close ───────────────────────────────────────────────────────────

    def _close(self, cr, commit, extra_argv=()):
        script = CLIENT_FILES[self.CLIENT]
        verbs = enumerate_verbs(self.CLIENT, script)
        argv = (build_argv(CLOSE_VERB, verbs[CLOSE_VERB], self.project_dir)
                + ["--agent", f"{cr}-closer", "--commit", commit, "--cr", cr]
                + list(extra_argv))
        bin_dir = _build_fake_bin_dir()
        self.addCleanup(shutil.rmtree, bin_dir, True)
        result = drive_verb(script, argv, self.project_dir, bin_dir,
                            timeout=60, board=self.board.url)
        _emits, axi = classify_envelope(result.stdout, self.toon)
        return result, axi or {}

    @staticmethod
    def _transcript(result):
        return (f"exit={result.returncode} "
                f"stdout={(result.stdout or '')[:1500]!r} "
                f"stderr={(result.stderr or '')[-1500:]!r}")

    def assertClosed(self, cr, plan_id, commit, result, axi):
        """Closed on a green gate result: exit 0, `ok:true`, the plan closed
        at the commit with no accepted-failing-gate reason, and exactly one
        `cr-merged` that carries none either."""
        self.assertEqual(
            (result.returncode, axi.get("verb"), axi.get("ok")),
            (0, CLOSE_VERB, True),
            f"{self.CLIENT}: {cr} closes on its gate result; "
            f"{self._transcript(result)}")
        plan = self._plan_record(plan_id)
        self.assertEqual(plan.get("status"), "closed", f"plan={plan!r}")
        merge = plan.get("merge") or {}
        self.assertEqual(merge.get("commit"), commit, f"plan={plan!r}")
        self.assertNotIn("acceptedFailingGateReason", merge, f"plan={plan!r}")
        self.assertNotIn("acceptedFailingGateReason", axi, f"axi={axi!r}")
        merged = self._milestones("cr-merged", cr)
        self.assertEqual(len(merged), 1,
                         f"{self.CLIENT}: exactly one cr-merged; got {merged!r}")
        self.assertNotIn("acceptedFailingGateReason", merged[0],
                         f"cr-merged={merged[0]!r}")

    def assertRefused(self, cr, plan_id, result, axi):
        """Refused: non-zero exit, an `ok:false` cr-close envelope with an
        error and help, the plan still open, no cr-merged. Returns
        `(error, help)`."""
        self.assertEqual(
            (axi.get("verb"), axi.get("ok")), (CLOSE_VERB, False),
            f"{self.CLIENT}: {cr} is refused on its gate result; "
            f"{self._transcript(result)}")
        self.assertNotEqual(result.returncode, 0, self._transcript(result))
        plan = self._plan_record(plan_id)
        self.assertEqual(plan.get("status"), "open",
                         f"{self.CLIENT}: a refused close closes nothing; "
                         f"plan={plan!r}")
        self.assertEqual(self._milestones("cr-merged", cr), [],
                         f"{self.CLIENT}: a refused close posts no cr-merged")
        error = axi.get("error")
        self.assertIsInstance(error, str, f"axi={axi!r}")
        help_ = axi.get("help")
        self.assertIsInstance(help_, list, f"axi={axi!r}")
        return str(error), [str(h) for h in help_]

    def assertNamesRedSuites(self, error, red):
        for target in red:
            self.assertTrue(_named(error, target),
                            f"{self.CLIENT}: the refusal names the suite still "
                            f"red, {target!r}; error={error!r}")

    def assertNamesNoSuite(self, error, targets):
        for target in targets:
            self.assertFalse(_named(error, target),
                             f"{self.CLIENT}: the refusal names only the suites "
                             f"still red, not {target!r}; error={error!r}")

    @staticmethod
    def scoped_reruns(help_):
        """`(targets, line)` of every `pre-merge-gate … --suites <targets>`
        line in the help."""
        reruns = []
        for line in help_:
            if GATE_TYPE not in line:
                continue
            for match in _SUITES_INVOCATION.finditer(line):
                reruns.append((frozenset(match.group(1).split(",")), line))
        return reruns

    def assertHelpRerunsExactly(self, help_, red, cycle=PLAN_CYCLE):
        """The help names `pre-merge-gate --suites <red>` on `cycle`."""
        lines = [line for targets, line in self.scoped_reruns(help_)
                 if targets == frozenset(red)]
        self.assertEqual(
            len(lines), 1,
            f"{self.CLIENT}: the help names one `pre-merge-gate --suites "
            f"{','.join(red)}` — the suites still red, and only them; "
            f"help={help_!r}")
        self.assertIn(f"--cycle {cycle}", lines[0],
                      f"{self.CLIENT}: the re-run is on cycle {cycle}; "
                      f"help={help_!r}")
