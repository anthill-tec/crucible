# CR-CRU-309 — a shipped CR's lost landing can be recorded from its merge

**Status:** COMPLETED 2026-12-17 · filed 2026-12-11 · on the user's ruling (2026-12-11, wave 11 of 1.0.0) · updated at the gap
analysis (2026-12-17)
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

## Settled at the gap analysis (2026-12-17)

- **The surface (user's ruling):** the existing `cr-merged` milestone, guarded. The client takes the landing's date
  from the merge commit in git; the board makes the §S2 refusals. No new verb.
- **The nine merges** are in git as `Merge branch 'feature/CR-CRU-NNN' into develop`: 001 `6560e424`, 002
  `03eae7c6`, 003 `98b6c958`, 004 `13ccbf20`, 005 `9cce51ff`, 006 `73b80f47`, 007 `895fce04`, 010 `c73ab388`, 016
  `b6bba3e4`.

## Non-goals

- Retention (CR-CRU-129 already protects records).

## Estimated size

3 points.

## Close-out (2026-12-17)

Plan 330.

- **Gap analysis:** the nine merges were found in git; the user chose the guarded `cr-merged` milestone.
- **Cycle 1244, RED/GREEN (bun + python):** RED `6f15a69c`, `a1a11e73`; GREEN `a260f393` — a `cr-merged` post
  carrying `mergedAt` is a recovery the board guards; the client resolves the merge in git and sends its date.
- **Cycle 1245, the repair:** the nine landings recorded on the dev board through the client; the release driver's
  provenance no longer reports them evicted (`test-reports/work/reports/cr309-1245-repair-report.md`).
- **Cycle 1246, VERIFY:** CHANGES-NEEDED: `cr-close`'s repost hint broke; plus a blank label, the `landings` verb, and
  the landing's time. The user picked all four.
- **Cycle 1247, FIX:** `d89bf814` (the repost of a CR's own closed-plan merge is stored), `90ec0f32` (no label or a
  malformed `mergedAt` refused 400), `dd9c1bb2` (a recovered landing reads at its merge date), `ca0d052f`
  (`landings` lists recovered landings).
