# CR-CRU-303 — a client says what a change would select, without running it

**Status:** COMPLETED 2026-12-15 · filed 2026-12-11 · on the user's ruling (2026-12-11, wave 11 of 1.0.0)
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

## Rulings and contracts (gap analysis, 2026-12-14)

- **The surface (the user's ruling):** a new verb, `scope`, on every client.
- **"Runs nothing" (the user's ruling):** reading the dependency graph (`cargo metadata`, `go list`, the maven
  reactor) and the stack's own test listing count as reading, not running. No test executes, and nothing is filed.
- **§S5, the contracts** (locked at gap analysis; traced to `clients/_crucible_scope.py` `resolve_gate_scope`,
  `_scope_statement`, `gate_scope_ran_whole`, and each client's `refuse_unrunnable_scoped_gate` call):
  - **The verb:** `<stack>-crucible.py scope [--project-dir DIR]`. It takes no `--agent`, needs no cycle and sends no
    request to the board.
    - It answers through the same `_scope_statement` path a `--scope` gate takes, with the same `declared`, `graph`,
      `stack` and `upstream` the client's `pre-merge-gate` passes.
    - The shared code lives in a sibling module (`_crucible_scope.py` or `_crucible_gate.py`), not in
      `_crucible_axi.py`. Each client only registers the verb and hands over its gate's arguments.
  - **The envelope:** verb `scope`, `ok: true`, exit 0. It carries `scopeSelection` with exactly the fields the
    gate's `scopeSelection` carries for that change: `scope`, `reason`, `base`, `changedPaths`, `suites`, `full`,
    `unmapped`, and `units`, `upstream` and `ranWhole` where the stack states them. Its `help` names
    `pre-merge-gate --scope`, to run the selection.
  - **`ranWhole`** is decided by the same listing the gate uses:
    - go: the `go list` check in `_narrowed_gate_plan`;
    - rust: the `cargo nextest list` check;
    - each check is factored so the gate and `scope` call one function.

    Maven decides it only by running the narrowed suite (`_NarrowedSelectionEmpty`), so maven's `scope` states no
    `ranWhole`. For every narrowed suite it adds one warning, `{code: "ran-whole-undecided", detail}`, where
    `detail` names the suite and says that maven decides whether a narrowed suite runs whole only by running it. A
    map-only stack (bun, python, arduino, eda) has no `units` and no `ranWhole`.
  - **The refusals:** every refusal `resolve_gate_scope` makes for an asked `--scope` (no table and no graph, an
    invalid table, a map naming a suite the project cannot run, an unreadable graph) is made by `scope` with the same
    `error` and `help`, `ok: false`, exit 1. The gate's refusals that exist only for filing (`--suites`, `--release`,
    no cycle, a board that cannot record a scope) do not apply.
  - **The help** says that `scope` runs no test and files nothing, and that on rust and go it may compile to list
    tests.
  - **AC1's comparison** excludes maven's `ranWhole`; the warning above states the difference.
  - *Amended during FIX (cycle 1212, VERIFY 1211's picks):*
    - **A client's `scope` takes the flags its gate uses to locate the project.** Maven's takes `--maven-dir`, and
      bun's takes `--package-dir`, registered through the gate's own `_add_package_dir_arg`, so `scope` reads the same
      declared suites the gate reads.
    - **The shared help names maven's `ran-whole-undecided` warning,** and says that maven reads its reactor.

## Non-goals

- Changing what a scoped gate selects.
- Model B's tool; it adopts the answer when this ships.

## Estimated size

8 points (re-scored at gap analysis from 5: a verb on all seven clients, plus the listing checks factored out of the
go and rust gates).

## Close-out (2026-12-15)

Plan 320.

- **Gap analysis:** the user ruled a new `scope` verb, and that graph reads and test listing count as reading. The
  contracts were locked in §S5 (`44c1d520`), and the CR was re-scored from 5 to 8.
- **Cycle 1209, RED/GREEN, the map-based clients:**
  - RED `fabd9077`.
  - GREEN `75b3c75f`: `asked_gate_scope_statement`, shared by the gate and `scope`. Docs `540a266c`.
- **Cycle 1210, RED/GREEN, the graph clients:**
  - RED `2466c492`.
  - GREEN `c5343148`: go's and rust's listing checks are each shared by the gate and `scope`, and maven warns
    `ran-whole-undecided`. Docs `ce7c5286`.
- **Cycle 1211, VERIFY:** APPROVE, with four notes.
- **Cycle 1212, FIX:** N1 (bun `--package-dir`), N2 and N3 (`9547b628..d9253542`).
- **The full pre-merge gate** passed 17,317/0 in 33m26s.

