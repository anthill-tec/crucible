# CR-CRU-309 — a shipped CR's lost landing can be recorded from its merge

**Status:** FILED 2026-12-11 · on the user's ruling (2026-12-11, wave 11 of 1.0.0)
**Type:** patch
**Priority:** normal
**Depends on:** none
**Release:** 1.0.0
**Design reference:** CR-CRU-129 (retention evicts only telemetry; the provenance check); `milestone
--repair-provenance`; `cr-close`

## Context

When the 0.5.0 release was recorded on 2026-12-06, the board warned about nine queued CRs: CR-CRU-001 to 007, 010
and 016. Stored release records name them, so they shipped, but no landing record survives for any of them: no
closed plan and no `cr-merged` record. The board calls this data loss. Retention evicted that evidence before
CR-CRU-129 made records unevictable, and that rule now prevents it happening again. What is missing is a way to put
the lost landing back. The merges are still in git history.

## Scope

- **§S1 — recording a lost landing.** The orchestrator can record a shipped CR's landing from its merge commit when
  the board holds no landing for it. The CR must be one a stored release names. Its landing is placed at the merge's
  commit and date.
- **§S2 — guards.** It is refused for a CR whose landing the board already holds, for one no stored release names,
  and for a commit that git cannot resolve. A refusal stores nothing.
- **§S3 — the repair.** The nine CRs are recorded with this verb as part of the CR, and the release record's
  provenance warning no longer lists them.

## Acceptance criteria

- **AC1:** for a shipped CR with no landing, recording it from its merge commit stores a landing that the history
  and landings reads show, at the merge's date.
- **AC2:** each refusal in §S2 is made, and stores nothing.
- **AC3:** after the repair, recording or re-deriving the 0.5.0 release's provenance reports no unplaceable CR.

## Open for the gap analysis

- The surface: `cr-close --commit` accepted for a closed-and-lost CR, or a dedicated verb.
- Where each of the nine merges is (by commit message or the CR's spec close-out).

## Non-goals

- Retention (CR-CRU-129 already protects records).

## Estimated size

3 points.
