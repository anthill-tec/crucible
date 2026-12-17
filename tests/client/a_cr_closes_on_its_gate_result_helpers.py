"""The gate histories a CR's `cr-close` is judged on, the board fixtures a
close drive reads them from, and a test case that drives one client's real
`cr-close` over each.

A gate milestone takes one of three shapes, as the clients post them:

  * a full gate (`full`): scope `full` and its suites;
  * a gate scoped by its change (`scope_gate`, `pre-merge-gate --scope`):
    scope `scoped`, its suites, and the `scopeSelection` that says what the
    change selected;
  * a re-run of named suites (`suites_rerun`, `pre-merge-gate --suites`):
    scope `scoped` and its suites, with no `scopeSelection`.

A close drive's board (`close_board`) lists the project's plans — each an
open plan whose one cycle is done (`open_plan`) — and its gate milestones,
newest first as the server lists them (`list_gates`). What the close did —
the plan PATCH (`plan_record`), the `cr-merged` post (`milestones_sent`) —
is read off the board's request log; `drive_close` drives the client's real
`cr-close` against it.

`CloseOnGateResultCase` holds one client's declared project; each test gets
its own recording board (`RecordingBoard`) holding one open plan for its CR
and that CR's gate history, and drives the client's `cr-close` as an OS
subprocess steered only by the project's own `[client] url` (`drive_verb`).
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
#: The route every milestone is posted on.
MILESTONES_PATH = "/api/v2/milestones"
#: The cycle every gate of a history belongs to unless it names its own.
PLAN_CYCLE = 701

#: A `--suites` invocation in a help line: the flag and the targets it names
#: (comma-separated). A placeholder (`<targets>`) or a bare mention ("without
#: --suites") names no target and does not match.
_SUITES_INVOCATION = re.compile(
    r"--suites[ =]`?([^\s,`'\"()<>]+(?:,[^\s,`'\"()<>]+)*)")


def entry(target, outcome):
    """One suite entry as a gate posts it. A failing entry's failing test is
    named WITHOUT the target, so a refusal that names the target names the
    suite, not merely the failing test the milestone carried."""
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


# ── the board a close drive reads ───────────────────────────────────────────

def open_plan(plan_id, project_key, cr, orchestrator, cycle_id):
    """One open plan for `cr` whose one cycle is already `done` — `cr-close`
    refuses any plan carrying a non-terminal cycle, unconditionally of gate
    state, so a fixture plan is past that guard before the gate verdict is
    exercised."""
    return {"planId": plan_id, "projectKey": project_key, "cr": cr,
            "status": "open", "orchestrator": orchestrator,
            "cycles": [{"id": cycle_id, "label": "solo",
                        "kind": "red-green", "status": "done"}]}


def close_board(test, project_key, plans):
    """A close drive's board, closed when `test` ends: a posted milestone
    answered 201, and the project's `plans` listed."""
    board = RecordingBoard()
    test.addCleanup(board.close)
    board.answer("POST", MILESTONES_PATH,
                 milestone_posted(board.mint_event_id()),
                 status=MILESTONE_POSTED_STATUS)
    board.answer("GET", f"/api/v2/projects/{project_key}/plans",
                 {**PLANS_ANSWER, "filed": len(plans), "plans": plans},
                 prefix=True)
    return board


def list_gates(board, project_key, gates):
    """`gates` — the `(agentId, label, fields)` of each `pre-merge-gate`
    milestone, oldest first — listed on `board` as the server lists them:
    each record stamped and minted (`milestone_record`) a second after the
    last, newest first. Returns the records, oldest first."""
    start = int(time.time() * 1000)
    records = [board.milestone_record(project_key, agent, GATE_TYPE, label,
                                      at_ms=start + 1000 * index, **fields)
               for index, (agent, label, fields) in enumerate(gates)]
    board.answer(
        "GET", f"/api/v2/projects/{project_key}/milestones?type={GATE_TYPE}",
        {"ok": True, "milestones": list(reversed(records)),
         "totalCount": len(records)})
    return records


def milestones_sent(posts, mtype, cr):
    """Every `mtype` milestone labelled `cr` among `posts`, as sent."""
    return [b for p, b in posts
            if p == MILESTONES_PATH and isinstance(b, dict)
            and b.get("type") == mtype and b.get("label") == cr]


def plan_record(test, board, project_key, plan_id, who=""):
    """The plan as the close left it on `board`: `closed`, with the merge it
    sent, when the client PATCHed it closed; `open` otherwise. Asserts on
    `test` that the plan is written only with a PATCH, and closed at most
    once; `who` prefixes the messages."""
    plan_path = f"/api/v2/projects/{project_key}/plans/{plan_id}"
    writes = [b for p, b in board.posts() if p == plan_path]
    patched = [b for p, b in board.patches() if p == plan_path]
    test.assertEqual(writes, patched,
                     f"{who}the plan is closed with a PATCH, never a POST; "
                     f"every write to it: {writes!r}, of them PATCHes: "
                     f"{patched!r}")
    closes = [b for b in patched
              if isinstance(b, dict) and b.get("status") == "closed"]
    test.assertLessEqual(len(closes), 1,
                         f"the plan is closed at most once; got {closes!r}")
    if not closes:
        return {"planId": plan_id, "status": "open"}
    return {"planId": plan_id, "status": "closed",
            "merge": closes[0].get("merge")}


def drive_close(test, client, project_dir, board, toon, agent, commit, cr,
                extra_argv=()):
    """Drive `client`'s real `cr-close` of `cr` at `commit` as `agent`, in
    `project_dir`, against `board`, through a fake tool dir removed when
    `test` ends. Returns `(result, emits, axi)`."""
    script = CLIENT_FILES[client]
    verbs = enumerate_verbs(client, script)
    argv = (build_argv(CLOSE_VERB, verbs[CLOSE_VERB], project_dir)
            + ["--agent", agent, "--commit", commit, "--cr", cr]
            + list(extra_argv))
    bin_dir = _build_fake_bin_dir()
    test.addCleanup(shutil.rmtree, bin_dir, True)
    result = drive_verb(script, argv, project_dir, bin_dir,
                        timeout=60, board=board.url)
    emits, axi = classify_envelope(result.stdout, toon)
    return result, emits, axi or {}


class CloseOnGateResultCase(unittest.TestCase):
    """The declared project for ONE client (`CLIENT`); each test has its own
    board and drives that client's `cr-close`."""

    CLIENT = ""
    #: The project's name, before the client's key.
    PROJECT_NAME = "close-on-gate"
    #: Keeps two classes of one client on projects of their own.
    PROJECT_SUFFIX = ""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.toon = _load_toon_module()
        name = f"{cls.PROJECT_NAME}-{cls.CLIENT}{cls.PROJECT_SUFFIX}"
        cls.key = f"{name}-key"
        cls.orchestrator = f"{name}-orchestrator"
        cls.project_dir = _make_project_dir(cls.CLIENT)
        env_lines = [f"CRUCIBLE_PROJECT_KEY={cls.key}\n"]
        if cls.CLIENT == "arduino":
            env_lines.append(f"CRUCIBLE_PROJECT_NAME={cls.PROJECT_NAME}\n")
        (cls.project_dir / ".env").write_text("".join(env_lines))
        cls._declare_suites()

    @classmethod
    def _declare_suites(cls):
        """Declare the project's suites: the fixture's gated targets."""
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
        """This test's board, holding one open plan for `cr` whose one cycle
        is done, so the close meets no non-terminal cycle. Returns the plan
        id."""
        plan_id = 1
        self.board = close_board(
            self, self.key,
            [open_plan(plan_id, self.key, cr, self.orchestrator, PLAN_CYCLE)])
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
        records = list_gates(
            self.board, self.key,
            [(self.orchestrator, cr, self._gate_fields(cr, index, gate))
             for index, gate in enumerate(gates)])
        stamps = [int(r["timestamp"]) for r in records]
        self.assertEqual(stamps, sorted(set(stamps)),
                         f"fixture: {cr}'s gates carry strictly increasing "
                         f"timestamps in posting order; got {stamps!r}")
        return plan_id

    def _milestones(self, mtype, cr):
        """Every `mtype` milestone labelled `cr` the client posted."""
        return milestones_sent(self.board.posts(), mtype, cr)

    def _plan_record(self, plan_id):
        return plan_record(self, self.board, self.key, plan_id,
                           who=f"{self.CLIENT}: ")

    # ── the close ───────────────────────────────────────────────────────────

    def _close(self, cr, commit, extra_argv=()):
        result, _emits, axi = drive_close(
            self, self.CLIENT, self.project_dir, self.board, self.toon,
            f"{cr}-closer", commit, cr, extra_argv)
        return result, axi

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
        self.assertNotIn("acceptedFailingGateReason", merge,
                         f"{self.CLIENT}: a close on a green verdict records no "
                         f"accepted-failing-gate reason; plan={plan!r}")
        self.assertNotIn("acceptedFailingGateReason", axi,
                         f"{self.CLIENT}: axi={axi!r}")
        merged = self._milestones("cr-merged", cr)
        self.assertEqual(len(merged), 1,
                         f"{self.CLIENT}: exactly one cr-merged; got {merged!r}")
        self.assertNotIn("acceptedFailingGateReason", merged[0],
                         f"{self.CLIENT}: cr-merged={merged[0]!r}")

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
