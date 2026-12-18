# CR-CRU-321 — the board is the only workflow state

**Status:** COMPLETED 2026-12-17 · filed 2026-12-17 · on the user's ruling (2026-12-17)
**Type:** patch
**Priority:** normal
**Depends on:** none
**Release:** 1.0.0

## Rationale

The user ruled on 2026-12-17 that the workflow's state lives on the Crucible board only: "We have moved to the Board
… to keep the state. Always use the board for state information regarding the workflow!" The board already holds the
queue, waves, sequence, dependencies, plans, cycles and each CR's status (`cr-plan`, `cr-depends`, `wave-sequence`,
`cr-close`). `docs/changes/README.md` is a second, hand-kept copy of that state, and the user asked for it to be
deleted.

## Override of earlier CRs (the user's consent: 2026-12-17)

- **CR-CRU-014 §S2:** `queue-file` registers the queue by parsing `<project>/docs/changes/README.md` by default. This CR
  ends that.
- **CR-CRU-092 / CR-CRU-098:** a board refusal's help tells the user to "re-point the dependsOn … in
  docs/changes/README.md and re-run queue-file". This CR points it at the board instead.

## Scope

- **§S1:** no shipped code, help, hint or doc tells the user to keep workflow state in `docs/changes/README.md`, or
  reads it as the queue. The help that pointed there names the board verbs that do the same.
- **§S2:** Crucible's own `docs/changes/README.md` is deleted, and no test depends on it.

## Settled at the gap analysis (user, 2026-12-17)

- **`queue-file` is retired** from every client (a further override of CR-CRU-014). The workflow already retired it
  ("never run: it replaces the whole board", the `crucible` skill); this removes the verb itself.
- **The PRD line** (`docs/research/PRD-crucible-v2.md` §6, which names `docs/changes/README.md` as the CR queue) is
  changed to name the Crucible board.

## Acceptance criteria

- **AC1:** no client verb, board hint or shipped doc names `docs/changes/README.md` as the queue or as where state is
  kept.
- **AC2:** the file is gone from the repository, and every suite passes without it.

## Estimated size

3 points.

## Close-out (2026-12-17)

Plan 332. The overrides of CR-CRU-014 §S2 and CR-CRU-092/098 were made with the user's consent, as recorded above.

- **Cycle 1250, RED/GREEN:** RED `8f528d3b` (new tests; 40 test methods of the retired verb removed, and one fixture
  frozen from the README for the roadmap test); GREEN `6c277f3d` (`queue-file` retired on every client, the hold's
  help names `cr-depends` and `wave-sequence`, `docs/changes/README.md` deleted, the PRD names the board).
- **Cycle 1251, VERIFY:** APPROVE, one SHOULD FIX and three notes, all picked by the user.
- **Cycle 1252, FIX:** `83790c94` (the next oracle's generator reproduces its JSON), `08a26ef4` (stale test
  comments), `fc4298b2` (the workflow flowchart). The local scope map's README entry was removed by the orchestrator.
