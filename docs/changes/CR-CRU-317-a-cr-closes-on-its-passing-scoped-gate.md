# CR-CRU-317 — a CR closes on its passing scoped gate

**Status:** COMPLETED 2026-12-15 · filed 2026-12-15 · on the user's ruling (2026-12-15): every CR's gate is scoped, and the full gate is the
release's
**Type:** patch
**Priority:** high (every CR after it closes through it)
**Depends on:** none
**Release:** 1.0.0
**Design reference:** CR-CRU-292 (scoped gates and the cr-close gate verdict); CR-CRU-296 (a scoped gate states its
tiers); `docs/research/DN-module-boundaries-and-scoped-testing.md`

## Context

Scoping was built so that a CR's pre-merge gate runs only the suites its change selects. The full gate and full
regression run at the release, through `regression --release` and `pre-merge-gate --release`, and in CI.

`cr-close` still refuses a CR whose only gate result is a scoped one. The refusal reads: "`<cr>` has no recorded full
pre-merge-gate result (a scoped gate counts only after a full one)". The check is in the gate verdict
`clients/_crucible_axi.py` reads before closing (~L4500–L4560). Every CR therefore still pays for a full gate of about
32 minutes, which is what scoping was meant to remove.

## Scope

- **§S1 — a scoped gate is a CR's gate.** `cr-close` accepts the CR's latest gate result when it is a passing gate,
  scoped or full. A passing `--scope` gate on the CR's cycle closes it.
- **§S2 — what still refuses.**
  - A CR with no gate result at all is refused.
  - So is a CR whose latest gate, scoped or full, did not pass. The refusal names the red suites.
  - `--accept-failing-gate` keeps its meaning: closing over a red gate, with a reason.
- **§S3 — re-runs.** A scoped re-run that names only the suites a red gate failed (`--suites`) still counts, as it does
  today after a full gate.
- **§S4 — docs.** The `cr-close` help, the refusal's help and the RUNBOOK say that a CR closes on its passing scoped
  gate, and that the full gate is the release's.

- **§S5 — the contracts** (locked at gap analysis, 2026-12-15). They are traced to `judge_gate_history`,
  `_is_full_gate` and `_gate_refusal_text` (`clients/_crucible_axi.py` ~L4460–L4560), and to the tests that pin them
  today (`tests/client/fleet/integration/test_the_close_judges_each_suite_by_its_latest_gate_result.py`, and the two
  eda `…_gate_records_its_outcome_milestone` modules).
  - **A base gate** is a full gate (scope `full`, or the legacy shape with neither scope nor suites) or a `--scope`
    gate: scope `scoped` WITH a `scopeSelection`. A `--suites` re-run also records scope `scoped`, but carries no
    `scopeSelection`; it is never a base, and nor is the legacy shape with suites and no scope (gap analysis DRIFT-1).
    With no base gate, the CR is not green.
  - **Which base.** Counting starts at the FIRST base gate. `base` in the verdict is the LATEST base gate: the gate
    the refusal points at (its cycle id, its outcome). (DRIFT-3)
  - **What counts.** From the first base gate on, every suite any gate ran counts its latest result. A suite a later
    scoped gate did not select keeps its earlier result, so a red suite is never forgotten by a later gate that did not
    run it.
  - **Unchanged:**
    - a base with no suite entries, and no later gate with entries, is judged by its own outcome;
    - a later gate that failed before composing any suite keeps the verdict red until a later gate runs past it;
    - green means every counted result passes;
    - `--accept-failing-gate` keeps its meaning.
  - **The refusal.**
    - With no base gate it reads `cr-close refused: <cr> has no recorded pre-merge-gate result, so nothing says its
      suites are green; nothing was closed`.
    - Its help names `pre-merge-gate --scope --agent <agentId> --cycle <id>` first, then the full form, then
      `--accept-failing-gate`. A client that cannot run a scoped gate (`scopable` false) names the full form only,
      saying why, as its red-suite help already does. (DRIFT-4)
    - A base judged by its own outcome that did not pass reads "the latest pre-merge-gate for <cr> … did not pass":
      no "full". (DRIFT-3)
    - The red-suite refusal's help keeps offering the scoped re-run of the red suites.
  - **The migration** (corrected at gap analysis, DRIFT-2; `test-reports/work/reports/cr317-gap-report.md`), in
    `tests/client/fleet/integration/test_the_close_judges_each_suite_by_its_latest_gate_result.py`:
    - `test_a_green_scoped_gate_with_no_full_gate_before_it_is_refused` uses the `--suites` re-run shape, so it stays a
      refusal, renamed for what it is (a green `--suites` gate alone is refused).
    - A new case: a green `--scope` gate (carrying `scopeSelection`) alone closes (AC1).
    - `test_a_scoped_entry_for_a_target_the_base_never_ran_is_ignored` migrates to a refusal naming the red suite the
      later gate ran.
    - Any assertion on the old "no recorded full pre-merge-gate" wording moves to the new wording.
    - The two eda modules stand unchanged (`base` is still the latest base gate).
- **Amended during FIX** (VERIFY 1222's F1, F2 and N1; F1's option b by the user's ruling, 2026-12-15):
  - **The own-outcome rule, exactly.** A latest base that failed with no failing entry of its own is red. When no gate
    from the first base on recorded any entry, the latest base's own outcome decides. Otherwise the counted entries
    decide: an earlier base's red entry stays red after a later base that recorded no suites (F2).
  - **A red suite no longer declared.** No gate can re-run it, so its red result cannot be cleared by a gate. The
    red-suite refusal's help then names each such suite as no longer declared and offers
    `cr-close --commit <sha> --cr <cr> --accept-failing-gate "<reason>"`. It no longer offers a full gate re-run. When
    other red suites are still declared, it first offers their `--suites` re-run (F1).
  - **A red suite a full gate records but `--suites` cannot name** is the whole-suite entry a gate records under
    `whole_suite_label(<stack>)` ("the whole `<stack>` suite this gate ran"). It is not "no longer declared": a full
    gate runs and records it again. Its help offers the full gate re-run
    (`pre-merge-gate --agent <agentId> --cycle <id>`), as before this CR, never the close with a reason. The name comes
    from the shared `whole_suite_label` and the client's `stack`. (FIX 1223, FIX2 report option B)
  - **Go's `untagged`** is declared only while the project declares a tier. A red `untagged` outside the declaration is
    therefore a suite the project removed, and a full gate on a project with no tier records no suites, so it cannot
    clear it. It keeps the "no longer declared … close over it with a reason" help. The line's wording must stay true
    for it: no gate records it now.
  - **The no-base help** says the full gate is the release's, beside offering it (N1, §S4).

## Acceptance criteria

- **AC1:** a CR whose only gate is a passing `--scope` gate closes.
- **AC2:** a CR with no gate, or whose latest gate is red, is refused as today. The refusal names no "full gate"
  requirement.
- **AC3:** a CR closes after a scoped re-run of its red suites passes.
- **AC4:** the help and the RUNBOOK say what §S4 says.

## Non-goals

- What a scoped gate selects.
- The release's full gates.

## Estimated size

3 points (re-scored from 2 at gap analysis).

## Close-out (2026-12-15)

Plan 324.

- **Gap analysis** (`test-reports/work/reports/cr317-gap-report.md`): DRIFT-1 to DRIFT-4, locked in §S5.
  - A `--scope` base is told apart by its `scopeSelection`, because a `--suites` re-run also records `scope: scoped`.
  - Counting starts at the first base, and `base` is the latest base.
  - The unreachable `scopable=False` path gets no test.
- **Cycle 1221, RED/GREEN:**
  - RED `933f56d9`.
  - GREEN `d4135a24`: `_is_base_gate`, `judge_gate_history` counting from the first base, the refusal wording, and
    the `cr-close` help.
  - CHANGELOG `781f346f`.
- **Cycle 1222, VERIFY:** APPROVE, with real wiring on a scratch board.
  - F1: a red suite no longer declared. The user ruled option (b): close over it with a reason.
  - F2: the own-outcome rule pinned exactly.
  - N1: the no-base help names the release's full gate.
- **Cycle 1223, FIX:**
  - FIX `f07abc98..1192fe3c`: F1, F2 and N1.
  - FIX2 escalated, correctly: a whole gate on a no-tier go project records no suites, so a full re-run could not
    clear its red `untagged`. Mainline ruled option B.
  - FIX3 `c2a6f0be..a8dc11ce`: the whole-suite entry (`whole_suite_label`) is offered the full gate re-run; any other
    undeclared suite is closed over with a reason.
- **The full pre-merge gate** passed 17,738/0 in 34m00s on cycle 1223. It was full because `cr-close` refused a
  scoped-only gate until this CR merged.
- **Merged** `b8169a6c`. `cr-close` succeeded, and CI run 49570478105 is green.
