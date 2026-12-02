# CR-CRU-288 — the plan guard and `next` agree on a CR's lane

**Status:** PENDING · filed from CR-CRU-282's VERIFY (cycle 1115, SF2: D1–D3) by the user, 2026-12-02
**Type:** feature
**Priority:** medium.
**Depends on:** CR-CRU-282
**Labels:** server, plans, next
**Phase:** design
**Design reference:** CR-CRU-282 (one open CR per lane; its §S4 records this divergence); CR-CRU-275 (tracks); the `next`
verb (`src/next.ts`)

## Context

CR-CRU-282 refuses a second CR's plan while another CR's plan is open on its lane (409 `in-flight`). VERIFY found three
ways `next` can still answer `NEXT` for a CR the guard then refuses:

- **D1 — two notions of a track.** The guard places a plan by its own track (`plans.track`, from `$WORKFLOW_ROLE`); `next`
  places a CR by its queue entry's track. In a multi-track project they can differ in both directions.
- **D2 — plans `next` cannot see.** `next` reads only the queue's current release and wave; an open plan outside the queue,
  or in another release, holds the guard's lane but not `next`.
- **D3 — `next --track` skips trackless CRs.** In a project with one declared track, a trackless CR's open plan holds the
  guard but not `next --track track-1`.

A `NEXT` that the board then refuses is the contradiction CR-CRU-282 was filed to remove.

## Scope (to be settled at gap analysis)

- One notion of a CR's lane, used by both the guard and `next`. **Open:** key both on the queue track (with the plan's
  track only for a CR outside the queue), or normalise `plans.track` at write time and have `next` read it.
- `next` holds on every open plan the guard counts (D2), and on trackless CRs where the guard does (D3).

## Acceptance criteria

To be written at gap analysis: for every project shape (Solo; one declared track; multi-track; a CR outside the queue;
a plan in another release), `next` answers `HOLD … in-flight` exactly when the guard would refuse.

## Estimated size

3 points, to be confirmed at gap analysis.

## Non-goals

- Changing the one-open-CR-per-lane rule itself.
