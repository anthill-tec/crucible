# CR-CRU-303 — a client says what a change would select, without running it

**Status:** FILED 2026-12-11 · on the user's ruling (2026-12-11, wave 11 of 1.0.0)
**Type:** feature
**Priority:** normal
**Depends on:** none (builds on CR-CRU-292, 293, 296)
**Release:** 1.0.0
**Design reference:** CR-CRU-292 §S1–§S2 (`[gate.scope]`, `scopeSelection`); CR-CRU-293 (graph narrowing);
`docs/research/DN-module-boundaries-and-scoped-testing.md`

## Context

A scoped gate's `scopeSelection` says which suites, and for the graph stacks which units, a change selects. Today
the only way to see it is to run a gate:

- `pre-merge-gate --scope` runs the selected suites;
- a full gate states `wouldScope` after running everything.

For one narrow change, the 2026-12-06 scoping rehearsal took between 76 s and 32 min per probe. The user's rule for
agents (2026-12-06) is that RED, GREEN and FIX test only what their change touches. To follow it, an agent first needs
a cheap answer to "what does my change select?". Model B's scope-probing tool (CR-MDB-119) needs the same answer for
its full-reason probes, which today cost a whole gate.

The orchestrator confirmed on 0.5.0 (2026-12-11) that no client verb or flag answers this without running tests.

## Scope

- **§S1 — the answer, with nothing run.** Every client answers the selection a `--scope` gate would make for the
  current change, through one verb or flag the gap analysis settles. That answer:
  - runs no test, lint, check or unit-check;
  - opens no run;
  - files no run, milestone or gate.
  It reads the same `[gate.scope]` table and the same dependency graph a `--scope` gate reads, and measures the
  change the same way (base, working tree, untracked files).
- **§S2 — the same statement.** The envelope carries the same `scopeSelection` a `--scope` gate over that change
  would state: the same `scope`, `reason`, `suites`, `units`, `upstream` and `unmapped`. A suite that would run whole
  because the narrowed units hold no test of its kind is stated as such, decided the same way the gate decides it.
- **§S3 — the same refusals.** It is refused, with the same help, wherever a `--scope` gate is refused before it
  runs: an invalid table, a stack with no way to scope, an unreadable graph.
- **§S4 — the help.** The help says it runs nothing and files nothing.

## Acceptance criteria

- **AC1:** on a map-based and on a graph-based project, the answer for a change equals the `scopeSelection` that a
  real `pre-merge-gate --scope` over the same change states. The test compares the two, and pins neither.
- **AC2:** answering runs no test runner, linter or checker, and the board receives no request that stores anything.
- **AC3:** a change whose paths are all ignored answers `full` with reason `all-ignored`; an unmapped path answers
  `full` with reason `unmapped`, naming the path.
- **AC4:** every refusal a `--scope` gate makes before running is made here too.

## Open for the gap analysis

- The surface: a new verb (e.g. `scope`) or a flag on `pre-merge-gate` (e.g. `--scope --dry-run`).
- Whether the suite-runs-whole check (which lists tests with the stack's own tool, e.g. `nextest list`) is in or out
  of "runs nothing".

## Non-goals

- Changing what a scoped gate selects.
- Model B's tool; it adopts the answer when this ships.

## Estimated size

5 points.
