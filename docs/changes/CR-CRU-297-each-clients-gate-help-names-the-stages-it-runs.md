# CR-CRU-297 — each client's gate help names the stages it runs

**Status:** COMPLETED 2026-12-06 · filed 2026-12-06 on the user's ruling, before the 0.5.0 release branch is cut (doc review finding 22,
`test-reports/work/reports/rel050-doc-review-report.md`)
**Type:** patch
**Priority:** high (blocks the 0.5.0 tag)
**Depends on:** CR-CRU-274 (the unit-check stage), CR-CRU-292 (declared and scoped suites)
**Release:** 0.5.0, wave 9; a normal CR on `feature/CR-CRU-297`, landed before the release branch is cut (user ruling 2026-12-06)

## Context

The 0.5.0 doc review found that the python client's `pre-merge-gate --help` lists stages the gate no longer runs as
written. The orchestrator checked every client on `release/0.5.0`, and the same staleness is fleet-wide. Each help
describes the gate as it was before:
- **the unit-check stage:** six clients offer `--skip-unit-check`, but none of their stage lists names that stage;
- **composed suites:** since CR-CRU-292, a project that declares suites has them run one by one, and `--scope` runs
  only the selected ones. The bun, python, rust, Maven and arduino lists still describe one regression with
  coverage. The go list is closer.

An agent reads the help to know what a gate ran. Today it learns the wrong thing.

## Scope

- **§S1 — what the help says.** Each client's `pre-merge-gate` help names, in order, the stages that client's gate
  runs:
  - its check stage, where it has one;
  - lint;
  - unit-check, where the client offers it;
  - the declared suites, each its own run, narrowed by `--scope` when asked;
  - the client's whole-suite regression when no suite is declared.

  The stage list is built once in the shared module from what the gate runs, and each client supplies only its own
  stack's terms (its check tool, its regression form). No client keeps its own hand-written list.
- **§S2 — the eda client.** If it offers no stage description today, it gets one on the same terms.

## Acceptance criteria

- **AC1:** for every client, each stage that client's gate actually runs is named in its `pre-merge-gate` help.
  The test learns the stages from a real gate's run, not from a list in the test. A stage the client never runs is
  not named.
- **AC2:** the stage list's order matches the order the gate runs its stages in.
- **AC3:** `--skip-check`, `--skip-lint` and `--skip-unit-check` each name the stage they skip, as today.

## Non-goals

- Any change to what a gate runs.
- Other verbs' help.

## Estimated size

2 points.

## Close-out (2026-12-06)

Plan 310.

- **Filed** from finding 22 of the 0.5.0 doc review. First filed as a release fix; then, on the user's ruling, run
  as a normal CR off develop before the release branch is cut.
- **Cycle 1174, RED/GREEN:**
  - RED `e7c2cb71`. RED learns each client's stages from a real gate and pins no wording.
  - GREEN `3eeefb84`: `gate_stages_help` in `_crucible_lint.py`. CHANGELOG `0381b53c`.
- **Cycle 1175, VERIFY:** APPROVE, limited to the ACs, with no whole tier run (user rule, 2026-12-06).
- **Cycle 1176, FIX:** S1–S4, N1 and N3 (`b5866fa5`, `5662f553`).
- **Pre-merge gate on cycle 1176:** run with `--scope`, the first scoped CR gate. It selected bun integration and both
  client suites and passed 13,717/0 in 31m49s.

