# CR-CRU-308 — the shared client module is back under its size ceiling

**Status:** COMPLETED 2026-12-15 · filed 2026-12-11 · on the user's ruling (2026-12-11, wave 11 of 1.0.0)
**Type:** refactor
**Priority:** normal
**Depends on:** none
**Release:** 1.0.0
**Design reference:** CR-CRU-221 (the shared module is split before it outgrows its guard), CR-CRU-261 (the 9,120-line
ceiling)

## Context

CR-CRU-221 split `clients/_crucible_axi.py` into sibling modules, and CR-CRU-261 set its ceiling at 9,120 lines. It
has grown past that ceiling since:

- 9,184 lines (measured 2026-12-01);
- 9,452 (CR-CRU-295);
- 9,455 today (2026-12-11).

No test enforces the ceiling. Every recent CR reported the excess and left it. The module now holds parts that have
their own siblings: the scoped gate's composition, the gate's tier bookkeeping, the usage parser and the run-ingest
helpers.

## Scope

- **§S1 — the split.** Code moves out of `_crucible_axi.py` into sibling modules (new or existing), the way CR-CRU-221
  split it, until the module is at or under 9,120 lines. Every moved name stays reachable where the clients call it
  today.
- **§S2 — the install.** Every new module ships with the others: the installer installs it, and an installed client
  runs.
- **§S3 — no behaviour change.** No client's behaviour, output or envelope changes.
- **§S4 — the contracts** (locked at gap analysis, 2026-12-14; measured at 9,399 lines on develop `a655040d`):
  - **What moves.** The section "THE GATE COVERS EVERY DECLARED SUITE" (`_crucible_axi.py` ~L6998–L7780: the
    sibling-client dispatch, the declared-suite enumeration, `run_gate_suites` and its helpers, and the scoped-gate
    refusals) moves to a new sibling module, `clients/_crucible_gate.py`. That is about 780 lines, leaving the core
    near 8,630.
  - **What stays.** `gate_regression` stays in the core. It sets the core global `_lone_gate_stack`, which
    `_crucible_run.py` reads as `_core._lone_gate_stack`, and the unit test
    `tests/client/unit/test_the_gate_marks_its_lone_run_while_it_runs.py` patches `declared_gate_suites` and
    `run_gate_suites` on the core and reads the mark there. Kept in the core, it reaches the moved names through the
    core's namespace, so those patches keep working.
  - **The core's own state.** `_gate_suite_results` stays a core global, because the core reads it (~L8350).
    `run_gate_suites` sets it today with `global`. After the move it calls a new core function,
    `remember_gate_suite_results(results)`, through `_core`. `forget_gate_suite_results` is unchanged.
  - **How it loads.** Like `_crucible_scope.py`: `_GATE = _load_sibling_module("_crucible_gate.py", "_gate")`, then
    `_reexport_module(_GATE)`, beside the other loads. Every moved name stays reachable as `_axi().<name>`, where the
    clients and tests use it. Inside the new module, every core name it uses is read through `_core.<name>` at call
    time, as the other siblings do. A moved name the core itself uses at import time, if there is any, is bound by
    name after the load, as the scope and board names are.
  - **The install.** `_crucible_gate.py` joins `FLEET_FILES` in `crucible_axi/install.py`, with the comment that names
    each sibling. The wheel already ships `clients/` whole (`pyproject.toml` `only-include`).
  - **Tests.** AC2's proof is a test that installs the fleet into a temporary target with the real installer, then
    runs an installed client verb that loads every module. It may pass today, and it must still pass after the move.
    No existing test is edited, except to follow a moved import path.

## Acceptance criteria

- **AC1:** `clients/_crucible_axi.py` is at most 9,120 lines.
- **AC2:** an installed client (from a test install) runs its verbs, which proves every new module ships.
- **AC3:** the whole client suite passes unchanged, with no test edited except to follow a moved import path.

## Non-goals

- A test that pins the line count (tests test features, never guard).
- Renaming or redesigning anything that moves.

## Estimated size

5 points.

## Close-out (2026-12-15)

Plan 319.

- **Gap analysis:** the contracts were locked in §S4 (`7a0c214c`). The analysis missed the three test fixtures that
  copy the sibling modules from hand-written lists; GREEN found them.
- **Cycle 1206, RED/GREEN:**
  - RED found AC2 already proven by `test_the_hermetic_modules_ship_with_the_fleet.py`, and showed that it fails when
    a sibling is missing. No new test.
  - GREEN and GREEN2 (`c1f5d3bc..b50504f1`): the gate composition moved to `clients/_crucible_gate.py` (814 lines).
    `_crucible_axi.py` went from 9,399 to 8,631 lines. The three scratch-fleet lists gained the new module.
- **Cycle 1207, VERIFY:** APPROVE, with two notes.
- **Cycle 1208, FIX:** N1, a whitespace re-alignment (`c3d5003b`).
- **The full pre-merge gate** passed 17,103/0 in 32m39s, the first over the 8 client-integration area suites.

