# CR-CRU-282 — a second CR is refused while one is open on its lane

**Status:** COMPLETED (shipped 2026-12-02 on develop) · revised after gap analysis and user rulings (2026-12-02)
**Type:** feature
**Priority:** high. The board accepted a plan it should have refused, and showed its own state as `undefined`.
**Depends on:** —
**Supersedes:** CR-CRU-116 §S1's acceptance criterion "with an open plan for a CR in wave 6, a plans POST for a second CR
in wave 6 SUCCEEDS — the constraint is one active WAVE, never one open plan".
**Labels:** server, plans, roadmap, clients
**Phase:** design
**Design reference:** CR-CRU-116 (one active wave: `waveScopeRefusal`, `already-active`, `out-of-order`); CR-CRU-275 (a
project is multi-track when its queue declares more than one track; `no track` falls to Mainline);
`docs/research/DN-crucible-wave-track-release.md` §D1 (TRACK = scheduling); `docs/research/DN-model-b-language.md` §4; the
`next` verb's `HOLD … trigger=in-flight` (`src/next.ts`)

## Context

On 2026-11-30 the orchestrator of this Solo project filed a plan for CR-CRU-278 while CR-CRU-248's plan was still open.
The board's own `next` answered `HOLD cr=CR-CRU-278 trigger=in-flight`, yet `POST /api/v2/plans` accepted the plan. The
project then held two open plans, and the roadmap's lane for each in-progress CR read `undefined ▶`.

**Measured (gap analysis, 2026-12-02):**

- `handlePlanFile` (`src/v2.ts`) is the only path that creates a plan, and no route reopens one.
- Its guards today: the registered caller (409), the declaration (400), the dependency loop (409), the wave scope
  (`waveScopeRefusal`: 400 `already-active` when **another wave** holds open work, 400 `out-of-order` when an earlier
  wave is unfinished), then `filePlan`'s refusal of a second open plan for the **same** CR (400, no code). Nothing
  refuses a second CR's plan in the **same** wave — CR-CRU-116 shipped that on purpose, and a test pins it.
- A plan's track is stored raw (`plans.track`: `mainline`, `track-2`, `2` or none, from `$WORKFLOW_ROLE`); a queue
  entry's is normalised (`track-<n>`) and absent for a CR registered through `plan-file --release`. A project is Solo or
  multi-track only by what its queue declares (CR-CRU-275: more than one declared track is multi-track).
- The roadmap prints `${plan.track} ▶` (`roadmapLaneText`, `public/app.js`), and shows the lane badge whenever more than
  one plan is open.

**The rule (user, 2026-11-30):** in a Solo project, or on the same track, two CRs cannot be open at the same time, and
Crucible refuses the request.

**Rulings (2026-12-02):** a Solo project (queue declares at most one track) refuses any other CR's open plan; a
multi-track project compares lanes by the normalised plan track, a plan with no track being the Mainline lane; every
open plan counts, in any wave, in or out of the queue; this CR supersedes CR-CRU-116's AC and inverts its test; HTTP 409
with code `in-flight`, the word `next` already uses; the wave-scope hint stops recommending what the new rule refuses;
re-filing the same CR keeps `filePlan`'s refusal; a trackless plan's lane reads `no track ▶`.

## Scope

### §S1 — the lane and the guard

- **A plan's lane:**
  - in a **Solo** project — its queue declares at most one track (`declaredTracks`, CR-CRU-275) — every plan is on the
    one lane;
  - in a **multi-track** project, a plan's lane is `normalizeTrack(plan.track)`; a plan with no track, or with the
    `mainline` role as its track, is on the Mainline lane.
- **Open** is `plans.status = 'open'`, the fact `queueStatusOf` already reads; the cycles do not matter.
- **The guard:** `POST /api/v2/plans` for a CR is refused when another CR has an open plan on the requested plan's lane,
  in any wave, whether either CR is in the queue or not. It runs after the wave-scope guard (so CR-CRU-116's
  `already-active` and `out-of-order` answers keep their precedence) and before the plan is stored, and nothing is
  stored.
- **Re-filing the same CR** while its own plan is open is not this guard's: `filePlan`'s refusal (400) answers it, as
  today.

### §S2 — the refusal

- **HTTP 409** with `code: "in-flight"`, the word `next`'s `HOLD trigger=in-flight` uses (its constant is unchanged).
- The body names the CR that holds the lane, its plan id and the lane (`openCr`, `openPlanId`, `lane`: the normalised
  track, or `null` for the Solo or Mainline lane). Where a board already holds more than one open plan on the lane, it
  names the one with the lowest plan id.
- `help` names the two ways to free the lane: close that CR's plan (`cr-close --cr <open> --commit <sha>`) or abort it
  (`abort --cr <open> --user-approved …`), and `next` to see what the board holds.

### §S3 — the clients

- Every client's `plan-file` (the shared `cmd_plan_file`) answers `ok: false` with the refusal's `code`, `openCr`,
  `openPlanId`, `lane` and `help` in its envelope, leaving `cr` as the requested CR. Nothing is filed.

### §S4 — the wave-scope hint

- `already-active`'s help no longer tells a Solo caller to "file this plan for a cr in wave X, the active wave". In a
  multi-track project it says to file a plan for a CR of the active wave on a free track (the requested CR is in another
  wave, so it is refused on every track; user ruling 2026-12-02, from VERIFY).
- **Known divergence from `next`** (VERIFY, 2026-12-02; documented, a follow-up CR aligns it): the guard places a plan by
  its own track (`$WORKFLOW_ROLE`) and sees every open plan; `next` places a CR by its queue track and sees only the
  queue's current release and wave, and `next --track` skips trackless CRs. So `next` can answer `NEXT` where the guard
  then refuses 409 `in-flight`; the refusal names the plan that holds the lane.

### §S5 — the roadmap lane

- A trackless plan's lane reads `no track ▶ …`, CR-CRU-275's words; a plan with a track reads its track as today. The
  roadmap never prints `undefined`.

## Acceptance criteria

- [ ] **AC1 — Solo.** In a project whose queue declares no track, with CR A's plan open, a plan for CR B (same wave, other
  wave in the queue order the wave guard allows, or outside the queue) is refused 409 `in-flight`, naming A, its plan id
  and lane `null`; nothing is stored. A plan stored with track `mainline` and one with none are on the same lane.
- [ ] **AC2 — freed.** With A's plan closed, or aborted, B's plan is accepted.
- [ ] **AC3 — multi-track.** In a project whose queue declares `track-1` and `track-2`: with A open on `track-1`, B on
  `track-1` (given as `track-1`, `1` or `Track 1`) is refused naming lane `track-1`; B on `track-2` is accepted in the
  same wave; B with no track is on the Mainline lane — refused when a trackless plan is open, accepted otherwise. A plan on
  another track in **another** wave is still refused by the wave guard (400 `already-active`), unchanged.
- [ ] **AC4 — precedence and the same CR.** A Solo POST for a CR in another wave while a wave holds open work still
  answers 400 `already-active`; re-filing A while A's plan is open still answers `filePlan`'s 400.
- [ ] **AC5 — CR-CRU-116's AC, inverted.** `tests/unit/wave-single-active.test.ts`'s "second CR in wave 6 SUCCEEDS" becomes
  "is refused 409 `in-flight`"; the tests that opened two plans on one lane to set up something else close or abort the
  first, or give the plans separate tracks, keeping what they prove.
- [ ] **AC6 — the clients.** `plan-file`'s envelope carries `ok: false`, `code: in-flight`, `openCr`, `openPlanId`, `lane` and
  the help, with `cr` the requested CR, through a transport-level stub (as `test_plan_file_wave_refusal.py` does) and once
  against a real board.
- [ ] **AC7 — the wave hint.** `already-active`'s help in a Solo project names no other CR of the active wave; in a
  multi-track project it says to file a plan for a CR of the active wave on a free track, never this plan on another
  track.
- [ ] **AC8 — the roadmap.** A trackless plan's lane badge reads `no track ▶ …`; a tracked one reads its track; no badge
  reads `undefined`.
- [ ] **AC9 — docs (reviewed).** CHANGELOG `[Unreleased]` (an "Upgrading" note: a plan the board accepted before is now
  refused; Model B's orchestrators act on `code: in-flight`), README and RUNBOOK where plans are filed, and the DNs:
  `DN-crucible-wave-track-release.md` §D1 gains "one lane holds at most one open CR"; `DN-model-b-language.md` §4 notes it.

## Estimated size

5 points: the guard, its route tests and the fixture repairs (2), the clients (1), the roadmap lane and the wave hint (1),
the docs (1).

## Non-goals

- Tracks themselves (CR-CRU-275), and basing the roadmap's multi-track badge rule on the project's tracks.
- A code for re-filing the same CR (a possible follow-up).
- Normalising `plans.track` at write time.
- Unwinding plans already open on a board (none on this one).

## Close-out (2026-12-02)

Plan 295. The gap analysis found the rule reverses CR-CRU-116's shipped AC; the user ruled this CR supersedes it, the
lane by the queue's declared tracks then the normalised plan track, and 409 `in-flight`.

- **Cycle 1112 (§S1, §S2, §S4):** RED `4cb9e222` (19 new route tests; CR-CRU-116's test inverted; 9 bun files and 2 e2e
  features repaired to free the lane between plans); RED2 `f90dd6d3` (the reordered cursor scenario opens the Workflow
  tab); GREEN `c11298c0`, committed by a fresh agent after the first escalated on that scenario.
- **Cycle 1113 (§S3):** RED `918bd4f8` — it found the guard also broke a python client integration test cycle 1112's
  GREEN never ran; four python integration modules were repaired to close their plans; GREEN `a6600347`.
- **Cycle 1114 (§S5, docs):** RED `9b14aafa`, GREEN `157c8b98`, docs `9a1bc978`.
- **Cycle 1115, VERIFY:** PASS, no must-fix; it re-ran every tier and the two reordered e2e features (13/13).
- **Cycle 1116, FIX (user-chosen):** the multi-track hint names a CR of the active wave on a free track (spec §S4/AC7
  amended, `329dde66`); README and RUNBOOK record where `next` and the guard still disagree; `roadmapLaneText`
  re-indented; `isMultiTrack` reads the queue's tracks only (`cc5ff2bc`, `0b0a571f`, `7508f916`). VERIFY's D1–D3 (the
  guard and `next` disagreeing) became CR-CRU-288.
- **Pre-merge gate (cycle 1116):** 16,063 passed, 0 failed, in 27m18s (bun 5,236, python unit 3,992, python integration
  6,835).
