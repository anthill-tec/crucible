# CR-CRU-315 — the board derives a release's CRs; the ship call carries only what it cannot know

**Status:** COMPLETED 2026-12-14 · filed 2026-12-13 · on the user's ruling (2026-12-13) adopting Model B's design proposal in Sandesh #1857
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
  list too. Where the two differ, the release's reads say so. *Ruled 2026-12-14 (design A, the DN): a stored list
  contributes only its CRs that have no merged plan, and it is shown as `storedCrs` when it differs (§S7).*
- **§S5 — the repair.** `--repair-provenance` no longer writes `crs`. It corrects the commit-anchored record's date and
  packages only (CR-CRU-314 keeps its refusal when nothing matches).
- **§S6 — docs.** The `milestone` and `release-propose` help, the RUNBOOK's release section and the API docs say where
  a release's CRs come from.
- **§S7 — the contracts** (locked at gap analysis, 2026-12-14; the design is
  `docs/research/DN-crucible-a-releases-crs-are-derived.md`, approved):
  - **The derived list `crs(R)`,** for release label `R`, is built once in the store and read by every surface below:
    1. every CR whose queue entry's `release` is `R`, whose status is neither superseded nor void, and which has a
       closed plan with a merge commit, in queue order: by wave in `compareVersionLabels`-style numeric order, then by
       `seq`;
    2. then every CR named in a stored `crs` of any of `R`'s records that has no plan with a merge commit anywhere, in
       its stored order, without duplicates.
  - **`superseded(R)` and `void(R)`:** the CRs whose queue entry's `release` is `R` with that status, in queue order.
  - **`GET …/releases`:** each delivered record carries:
    - `crs: crs(R)`, always present, possibly `[]`;
    - `superseded` and `void`, each absent when empty;
    - `storedCrs`, the record's own stored list verbatim, present only when the record stores a list whose set
      differs from `crs(R)`'s set.

    Every record of one label carries the same `crs`. A proposal (an undelivered record) is unchanged.
  - **`GET …/history`:** for a shipped release, its CRs are the CRs assigned to it, with superseded and void ones
    excluded as today, plus the plan-less CRs of its stored lists. Its completed set is `crs(R)`; the others count as
    pending. It no longer reads a record's `crs` directly.
  - **The Roadmap** reads the shipped record's `crs` from `/releases`, as it does today, so its count and table follow
    with no change of its own. `release-notes` reads `/history`, so it follows too.
  - **`POST /api/v2/milestones`, type `release`:** a `crs` in the body is never stored.
    - When given, it is compared with `crs(R)` as sets, after the write.
    - A difference is answered with `ok: true` and a warning `{code: "crs-differ", detail}`. The `detail` reads
      `release <R>: --crs differs from the board's list — only in the call: <a, b>; only on the board: <c>`. An empty
      side reads `none`. The body also carries `crsDiffer: {onlyInCall: […], onlyOnBoard: […]}`.
    - No difference, or no `crs`, answers no such warning.
    - The lossy-replay refusal (CR-CRU-129) never fires, because no post writes `crs`. Its check is removed.
  - **The repair** writes `releasedAt` and `packages` only. A `crs` on a repair is the same cross-check.
  - **The client** (`milestone`) relays the board's `crs-differ` warning in its envelope's `warnings` and on stderr as
    `milestone: warning — <detail>`, and exits 0. *Amended before cycle 1200:* the client's relay of the lossy-replay
    refusal (`refuse_replay`, `replay_refusal_detail`) is removed with the board's refusal, which it can no longer
    receive.
  - *Amended during FIX (cycle 1202, VERIFY 1201's picks):*
    - **The client's repair guard** counts only what a repair writes. A repair carrying neither `--released-at` nor a
      non-empty `--packages` is refused before the wire, as having nothing to write. `--crs`, empty or not, never
      blocks a repair and never makes one postable.
    - **The cross-check sends what the caller gave.** The client posts `--crs` as given, de-duplicated, without
      intersecting it with the queue. An id the board does not hold then shows in `onlyInCall`.
    - **The milestone envelope** names the call's list `crsChecked`, not `crs`.
    - **The cut-release hint** names the stored list it fires on: `… a shipped release's recorded list names it`.
  - **The board's own help** (`src/hints.ts`): the milestone hints say `crs` is an optional cross-check that is never
    stored. The cut-release refusal's hint names the release's derived list (`GET …/releases` `crs`), not "its
    crs".
  - **`release.sh`** keeps passing its tag-range `--crs`, now as the cross-check, so a ceremony shows any difference.
    Its help says that the board derives the list.
  - **Unchanged:** the four evidence uses in the DN's D4 keep reading stored lists.
  - *Amended before GREEN (cycle 1199), on three cases RED found undefined:*
    - **Assigned means "by the declaration journal".** A CR is assigned to `R` when the queue's declaration journal
      ever declared it into `R` (the membership the burndown reads, `releaseMembers`), not only when its live entry
      says so. Clearing or re-filing the live roadmap does not empty a shipped release's list. The live entry decides
      only `superseded` and `void`.
    - **A repair writes what it carries.** It writes the `releasedAt` and `packages` it carries. Its `crs`, empty or
      not, is only the cross-check, and never counts as something to write or something that blocks. A repair that
      carries neither `releasedAt` nor `packages` is refused as having nothing to write, as today.
    - **History's orphans stay.** `/history`'s placement of a merged CR that no release holds
      (`placeUnnamedCrs`, by timeline) is unchanged. A merged orphan placed in a shipped row counts as completed
      there, as today. `crs(R)` is unaffected: it lists only assigned and stored plan-less CRs.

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

8 points (re-scored at gap analysis from 5: the derived list feeds three reads, the ship call, the client, `release.sh`
and the docs).

## Close-out (2026-12-14)

Plan 317.

- **The design:** design A, recorded in `docs/research/DN-crucible-a-releases-crs-are-derived.md` (approved,
  `a6469525`).
- **Gap analysis:** the contracts were locked in §S7 (`9b582830`), and the CR was re-scored from 5 to 8.
- **Amendments:**
  - before GREEN (`0243da09`): journal membership, a repair writes what it carries, and history keeps its orphans;
  - before cycle 1200 (`e18906b6`): the replay relay was dropped, and the hints say `crs` is a cross-check;
  - during FIX (`10b723a6`): the repair guard, the cross-check sending what was given, `crsChecked`, and the hint.
- **Cycle 1199, RED/GREEN, board:**
  - RED `d440f4db`, RED2 `51…` (the rulings, and the breakers outside the named suites), and RED4 `c40dcc6a` (the
    evidence fixtures, through one shared helper).
  - GREEN `0e617cf3`, docs `2ce5b1a4`.
- **Cycle 1200, RED/GREEN, client and docs:** RED `d480f60d`, GREEN `1f9defdf`, docs `497971b1` and `d4d9587b`.
- **Cycle 1201, VERIFY:** CHANGES-NEEDED. One MUST FIX: the client's repair guard still counted `--crs`.
- **Cycle 1202, FIX:** findings 1, 2, 3 and N5–N8 were fixed (`10b723a6..d42ba0c5`).
- **The full pre-merge gate** passed 17,009/0 in 31m40s.

