# CR-CRU-282 — a second CR is refused while one is open on its track

**Status:** PENDING · Pre-review: due — user ruling
**Type:** feature
**Priority:** high. The board accepted a plan it should have refused, and showed its own state as `undefined`.
**Depends on:** —
**Labels:** server, plans, roadmap
**Phase:** design
**Design reference:** the wave-scope guard on plan creation (`waveScopeRefusal`, `src/store.ts`; the `already-active` and
`out-of-order` codes); CR-CRU-275 (a multi-track project's waves always show their track); the `next` verb's in-flight
`HOLD`

## Context

On 2026-11-30 the orchestrator of this Solo project filed a plan for CR-CRU-278 while CR-CRU-248's plan was still open.
The board's own `next` answered `HOLD cr=CR-CRU-278 trigger=in-flight`, but `POST /api/v2/plans` accepted the plan:
its wave-scope guard refuses work opened in a **different** wave while one holds open work, and nothing refuses a second
open plan in the **same** wave. The project then held two open plans, and the roadmap's lane for each in-progress CR
read `undefined ▶` (`roadmapLaneText`, `public/app.js`, printing `plan.track` for plans that have none).

**The rule (user, 2026-11-30):** in a Solo project, or on the same track, two CRs cannot be open at the same time, and
Crucible must refuse a request that would open a second one.

## Scope (to be settled at gap analysis)

### §S1 — the refusal

- Creating a plan for a CR is refused when another CR's plan is open in the same project on the same track. A plan with
  no track is the project's single (Solo) lane; plans with no track are on the same track as each other.
- The refusal is a 409, carries a code (name settled at gap analysis), names the open CR and its plan id, and stores
  nothing. It is checked beside the wave-scope guard, and in the same precedence.
- **Open:** whether re-filing a plan for the **same** CR (its open plan still open) is refused the same way or handled
  by the existing rules; whether any other route opens a plan (`plan-backfill`) and needs the same guard.

### §S2 — the clients

- Every client's `plan-file` surfaces the refusal as an `ok: false` envelope naming the open CR and its plan, with help
  pointing at finishing or aborting that plan. Nothing is filed.

### §S3 — the roadmap lane

- The roadmap never prints `undefined` for a plan without a track. **Open:** what the lane shows for a trackless plan
  (nothing before `▶`, or the project's Solo label).

## Acceptance criteria

To be written at gap analysis. They will cover: a second plan refused in a Solo project while one is open, naming it,
nothing stored; the same on one track of a multi-track project, while a plan on another track is still accepted; a plan
accepted once the first is closed or aborted; the clients' envelope; the roadmap lane for a trackless plan; the docs.

## Estimated size

5 points: the guard and its route tests (2), the clients' envelope (1), the roadmap lane (1), the docs (1).

## Non-goals

- Unwinding the two plans open on this board today (an orchestrator decision through the board's own verbs).
- Tracks themselves (CR-CRU-275).
