# CR-CRU-328 — the indices are rolled up for the SCRUM

**Status:** COMPLETED 2026-12-28 · filed 2026-12-19 · from `docs/research/DN-crucible-agent-activity.md` (approved 2026-12-19)
**Type:** feature
**Depends on:** CR-CRU-323, CR-CRU-325, CR-CRU-327
**Release:** 1.1.0, wave 13
**Points:** 8
**Design reference:** `docs/research/DN-crucible-agent-activity.md`; storyboard `.lavish/crucible-v2-design.html` §telemetry; Model B #1876, #1878, #1893, #1895; Sandesh #1890

## Context

Model B #1878 and #1895 ask for indices read at the SCRUM as a judgement, never a score. Storyboard F31 and F33 are approved.

## Scope

- **The indices** (DN §6), for a CR, a wave or a release, from records only. Each carries its inputs, and says how many of the scope's CRs it
  rests on, with no target, threshold, colour or ranking.
  - **ACs delivered:** met by merged CRs, of those approved.
  - **First-pass yield:** merged CRs with no fix cycle worked and no late spec edit. A CR whose late edits nobody reported is unknown.
  - **Repair rate:** CRs that a later CR declares it corrects.
  - **Spend per accepted AC:** tokens and cost, split into build, check, rework and work outside any cycle; cost per accepted AC reads beside
    first-pass yield, and cost per point beside it. Check is VERIFY's: no record says what a gate cost.
  - **Events per CR:** the orchestrator's events, counted by the type they were reported with.
  - **Points against ACs,** CR by CR.
  - **Work by goal,** the CRs without one counted as such.
- **Spend by role, harness, provider or model:** sessions, tokens and cost of all the scope's work; each per accepted AC counts, as the headline
  does, only the work of the merged CRs whose accepted ACs it divides by. A cost says how many of its sessions are unpriced.
- **What work costs is one rule on every read,** the queue's included: the board's own price; without one, the figure the harness reported,
  said to be the harness's; notional and billed never added together; what has neither is counted as unknown.
- **`activity`, a client verb,** returns them for `--cr`, `--wave` with `--release`, or `--release`, and `--by role|harness|provider|model`.
- **The Indices tab (F33)** beside Velocity and Burndown, with scope chips for a CR, a wave or a release, opening on the release in focus. The CR
  chip offers the CRs neither voided nor superseded, filtered by number or title. This
  CR leaves velocity, burndown and forecast as CR-CRU-337 defines them.
- **The Roadmap's CR table (F31)** gains ACs (met of approved), goal and repairs both ways. On a narrow page it scrolls in its own box.

## Acceptance criteria

- **AC1:** `activity` returns each index for each scope, and the scope's spend by each grouping, and its figures match the records;
- **AC2:** an input that is unknown leaves its index reading unknown, never a guess, and each index says how many CRs it rests on;
- **AC3:** the Indices tab follows its scope chips; the Roadmap table shows the three columns;
- **AC4:** points-based velocity, burndown and forecast read as they did before this CR;
- **AC5:** the same work costs the same on the agent's card, its cycle, its CR and the indices;
- **AC6:** the help and the RUNBOOK describe `activity` and each index's definition (reviewed, not tested).

## Non-goals

- changing the forecast; any target or alert; a scope by date; a gate's own spend; what an event's type means.
