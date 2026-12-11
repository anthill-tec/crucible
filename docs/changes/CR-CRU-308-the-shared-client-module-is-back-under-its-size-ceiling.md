# CR-CRU-308 — the shared client module is back under its size ceiling

**Status:** FILED 2026-12-11 · on the user's ruling (2026-12-11, wave 11 of 1.0.0)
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

## Acceptance criteria

- **AC1:** `clients/_crucible_axi.py` is at most 9,120 lines.
- **AC2:** an installed client (from a test install) runs its verbs, which proves every new module ships.
- **AC3:** the whole client suite passes unchanged, with no test edited except to follow a moved import path.

## Non-goals

- A test that pins the line count (tests test features, never guard).
- Renaming or redesigning anything that moves.

## Estimated size

5 points.
