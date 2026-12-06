# CR-CRU-288 — the plan guard and `next` agree on a CR's lane

**Status:** COMPLETED (shipped 2026-12-03 on develop) · filed from CR-CRU-282's VERIFY (cycle 1115, SF2: D1–D3) by the user, 2026-12-02 · revised after
gap analysis, 2026-12-03 (rulings R1(a), R2(a))
**Type:** feature
**Priority:** medium.
**Depends on:** CR-CRU-282
**Labels:** server, plans, next
**Phase:** design
**Design reference:** CR-CRU-282 (one open CR per lane; its §S4 records this divergence); CR-CRU-098 (`next`, a pure
resolver); CR-CRU-108 (declared tracks); DN-crucible-wave-track-release ("`HOLD` always names a cause", "One lane holds
at most one open CR")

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

### Gap analysis (2026-12-03)

The orchestrator drove a real board through 13 project shapes; the report is
`test-reports/work/reports/cr288-gap-report.md`. Its baseline was bun 162 passed and 0 failed (5 files) and python 46
passed and 0 failed (5 files). All three defects were confirmed:

| shape | `next` | the guard on the second CR's plan |
|---|---|---|
| one track; a trackless holder; `next --track track-1` (D3) | NEXT | 409 `in-flight` |
| multi-track; holder queued on track-1, its plan filed on track-2; `next --track track-2` (D1) | NEXT | 409 `in-flight` |
| multi-track; holder queued on track-2, its plan filed on track-1; `next --track track-2` (D1, the other way) | HOLD `in-flight` | 201, filed |
| multi-track; holder queued on track-1, its plan filed with no track; `next --track track-1` (D1, the other way) | HOLD `in-flight` | 201, filed |
| holder outside the queue (D2) | NEXT | 409 `in-flight` |
| holder in another release; `next --release <the second's>` (D2) | NEXT | 409 `in-flight` |

The two sides use different rules:

- **The guard**, `Store.openLaneHolder(projectKey, cr, track)`, counts every open plan of another CR, by
  `planLane(plan.track, isMultiTrack)`.
- **`next`**, `resolveNext`'s `in-flight` trigger, counts only the queue entries of its own release, wave and queue track
  that read `IN_PROGRESS`.

### Rulings

- **R1 (a):** `next` asks the guard. Its `in-flight` trigger is the guard's lane holder for the lane being asked about;
  a queue entry's `IN_PROGRESS` status no longer holds `next` by itself. The guard is unchanged.
- **R2 (a):** holders only, as filed. In a one-track project, a trackless CR's open plan holds `next --track track-1`.
  Which entries `next` picks as its target is unchanged.

## Scope

### §S1 — `next`'s `in-flight` trigger is the guard's lane holder

- The `next` route reads the open plan holding the lane it was asked about, by the guard's own rule (`openLaneHolder`
  and its `planLane`). The lane asked about is the `--track` value, or no track; a Solo or one-track project has one
  lane.
- `resolveNext` stays pure and is handed that holder. When it would answer `NEXT` or a dependency `HOLD` for a target
  and a holder exists, it answers `HOLD` with trigger `{kind: "in-flight", cr: <the holder's CR>}`. `in-flight` keeps
  its place first in the trigger precedence.
- A queue entry whose derived status is `IN_PROGRESS` no longer produces the `in-flight` trigger on its own. The
  derived queue status, the roadmap, `status` and the wave guard are unchanged.
- Nothing else in `next` changes: its target choice, the DRAINED reasons, its scopes, the multi-track `needs: [track]`
  refusal, and the trigger's shape.

### §S2 — the docs say they agree

- README (the passage "`next` and this refusal can disagree") and RUNBOOK ("Known divergence from `next`") drop the
  divergence. They say that `next`'s `in-flight` names the CR whose open plan holds the lane, by the refusal's own rule.
- DN-crucible-wave-track-release's definition of `in-flight` ("the lane already holds an `IN_PROGRESS` entry") becomes
  "another CR has an open plan on the lane".
- CHANGELOG, under the release in progress.

## Acceptance criteria

- **AC1 — `next` holds exactly when the guard refuses.** Each shape is driven against the real route: a holder's plan is
  filed, `next` is read in the scope given, then the plan for the CR `next` names (or would name) is filed from the
  same lane. In every shape, `next` answers `HOLD` with `in-flight` naming the holder's CR exactly when that filing is
  refused 409 `in-flight`. The shapes:
  - **Solo:** the holder and the second CR in one wave.
  - **One declared track:** the holder is trackless, and `next` is read with no scope and with `--track track-1` (D3).
  - **One declared track:** both are on track-1.
  - **Multi-track:** the holder is queued on one track and its plan filed on another, in both directions (D1).
  - **Multi-track:** the holder's plan is filed with no track (the Mainline lane), and `next --track` names the
    holder's queue track.
  - **Outside the queue:** the holder's CR is not queued (D2).
  - **Another release:** `next` is read with no scope, with `--release`, and with `--release` and `--wave` (D2).
- **AC2 — a free lane answers as before.** With no open plan on the lane asked about, `next`'s answer is unchanged: the
  same `NEXT`, dependency `HOLD` or DRAINED as on develop, its fields included. The existing next-resolver and next-route
  tests stay green, apart from those that built `in-flight` from an `IN_PROGRESS` entry; those are moved to hand in a
  holder.
- **AC3 — a queue entry alone holds nothing.** A queue entry that reads `IN_PROGRESS` while its plan sits on another
  lane does not hold `next` on its queue track. This is the D1 other-way shape: `NEXT`, and the plan is filed.
- **AC4 — precedence and purity.** A target with both a holder and an unmet dependency answers `in-flight`.
  `resolveNext` reads no store; the route hands the holder in. `next` writes nothing.
- **AC5 — the docs.** The README, RUNBOOK and DN text of §S2 say what the code does, and the CHANGELOG records the
  change.

## Estimated size

3 points (confirmed at gap analysis).

## Non-goals

- Changing the one-open-CR-per-lane rule itself, or the guard.
- Which entries `next` picks as its target in a one-track project (R2).
- **Outside this CR, recorded at gap analysis:**
  - The **wave** guard and `next` can also disagree. With a holder open in wave 1 and the second CR in wave 2 on
    another track of a multi-track project, `next` answers NEXT and `plan-file` is refused 400 `already-active`.
  - `next` cannot be asked about the Mainline lane of a multi-track project: `?track=mainline` is refused,
    `needs: [track]`.

## Close-out (2026-12-03)

Plan 301.

- **Gap analysis:** done by the orchestrator against a real board, over 13 shapes
  (`test-reports/work/reports/cr288-gap-report.md`). The user ruled R1(a) and R2(a); the spec was revised in `d7574d7b`.
- **Cycle 1137, red-green (bun):**
  - RED `89d9d1f8`: a new route test covering every shape against the real in-process board, plus resolver tests for
    the holder input `scope.holder`. 16 tests failed for the right reason, and the approved in-flight fixtures were
    moved to hand in a holder.
  - GREEN `ecf92e78`: `next`'s `in-flight` comes from `openLaneHolder` for the lane asked about, and `resolveNext`
    stays pure. README, RUNBOOK and DN updated; CHANGELOG `ee01ce5b`.
- **Cycle 1138, VERIFY:** APPROVE. Its rerun of the probe showed every defect row agreeing with the guard. The user
  picked nits N1–N3.
- **Cycle 1139, FIX:**
  - `3edd6158`: the route reads the holder only for a request it answers (N3), and the oracle replay takes its holder
    from the board (N2).
  - `e7511dd9`: the docs say `next` agrees with the lane refusal and that the wave guard answers first (N1).
- **Pre-merge gate (cycle 1139):** 17,210 passed and 0 failed, in 28m30s (bun 5,404, python unit 4,386, python
  integration 7,420), with no warnings.
