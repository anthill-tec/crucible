# CR-CRU-328 — the indices are rolled up for the SCRUM

**Status:** FILED 2026-12-19 · from `docs/research/DN-crucible-agent-activity.md` (approved 2026-12-19)
**Type:** feature
**Depends on:** CR-CRU-323, CR-CRU-325, CR-CRU-327
**Release:** 1.1.0, wave 13
**Points:** 8
**Design reference:** `docs/research/DN-crucible-agent-activity.md`; storyboard `.lavish/crucible-v2-design.html` §telemetry; Model B #1876, #1878, #1893, #1895; Sandesh #1890

## Context

Model B #1878 and #1895 ask for indices read at the SCRUM as a judgement, never a score. Storyboard F31 and F33 are approved.

## Scope

- **`activity`, a client verb:** the roll-up for a CR, a wave or a release, grouped by role, harness, provider or
  model. It is built from records only.
- **The indices** (DN §6):
  - ACs delivered;
  - first-pass yield;
  - repair rate;
  - spend per accepted AC, split into build, check and rework, with cost per accepted AC beside first-pass yield;
  - rulings per CR;
  - points against ACs;
  - work by goal.

  Each carries its inputs, with no target, threshold, colour or ranking.
- **The Indices tab (F33)** beside Velocity and Burndown, with scope chips for a CR, a wave or a release. This CR
  leaves velocity, burndown and forecast as CR-CRU-337 defines them.
- **The Roadmap's CR table (F31)** gains ACs (met of approved), goal and repairs both ways.

## Acceptance criteria

- **AC1:** `activity` returns each index for each scope and grouping, and its figures match the records;
- **AC2:** an input that is unknown leaves its index reading unknown, never a guess;
- **AC3:** the Indices tab follows its scope chips; the Roadmap table shows the three columns;
- **AC4:** points-based velocity, burndown and forecast read as they did before this CR;
- **AC5:** the help and the RUNBOOK describe `activity` and each index's definition.

## Non-goals

- changing the forecast; any target or alert.
