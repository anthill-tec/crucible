# CR-CRU-315 — the board derives a release's CRs; the ship call carries only what it cannot know

**Status:** FILED 2026-12-13 · on the user's ruling (2026-12-13) adopting Model B's design proposal in Sandesh #1857
(after the #1855 report)
**Type:** minor
**Priority:** high
**Depends on:** none
**Release:** 1.0.0
**Design reference:** REVERSES CR-CRU-080 §S4's stored `crs` snapshot. A DN or PRD section update lands first, before
this CR's cycles. Also CR-CRU-130 §S2 (one record per release); `history` and `release-notes`, which already derive
the set.

## Context

Today a release's CR list has two sources:

- the board's own records: each CR's release and wave (`cr-plan --release --wave`) and each merge
  (`cr-close --commit`). `history` and `release-notes` derive the set from these;
- a hand-typed copy, `milestone --type release --crs …`, stored on the release record. The Roadmap trusts this copy.

Measured on Model B's production board, 2026-12-13, Crucible 0.5.0:

- 1.0.0 was recorded without `--crs`. The Roadmap showed "0 CRs", while `history` and `release-notes` counted 114.
- The repair meant to fix that inserted a duplicate record (CR-CRU-314).

Two sources of truth diverged. Model B proposed (#1857) that the board alone derives the list, and the user adopted
it.

## Scope

- **§S1 — one derived list.** The board derives a release's CRs from the CRs assigned to that release that were merged
  and closed. Superseded and void CRs assigned to it are shown as such, never counted as shipped. The Roadmap,
  `history` and `release-notes` all read this one list.
- **§S2 — the ship call.** `milestone --type release` carries only what the board cannot know: the tag commit, the
  ship date and the published packages. It closes the release `release-propose` declared.
- **§S3 — `--crs` as a cross-check.** `--crs` stays optional. When given, it is compared with the derived list. Any
  difference is answered as a warning naming the CRs on each side. It is never stored as the list.
- **§S4 — records already stored.** A release record that already carries a stored `crs` is read through the derived
  list too. Where the two differ, the release's reads say so. **Ruling needed at gap analysis:** how a stored snapshot
  that differs from the derived set is shown.
- **§S5 — the repair.** `--repair-provenance` no longer writes `crs`. It corrects the commit-anchored record's date and
  packages only (CR-CRU-314 keeps its refusal when nothing matches).
- **§S6 — docs.** The `milestone` and `release-propose` help, the RUNBOOK's release section and the API docs say where
  a release's CRs come from.

## Acceptance criteria

- **AC1:** a release shipped with no `--crs` shows, on the Roadmap, in `history` and in `release-notes`, the same
  CRs: those assigned to it that were merged and closed.
- **AC2:** a superseded or void CR assigned to the release is shown as such and not counted as shipped.
- **AC3:** `--crs` that matches the derived list answers no warning. One that differs warns, naming the CRs on each
  side, and stores nothing.
- **AC4:** a release record that already stores `crs` reads through the derived list, as ruled at gap analysis.
- **AC5:** `--repair-provenance` writes no `crs`.
- **AC6:** the help, the RUNBOOK and the API docs say what §S6 says.

## Non-goals

- Changing how CRs are assigned to releases (`cr-plan`, `release-propose`).
- Removing stray records (CR-CRU-316).

## Estimated size

5 points.
