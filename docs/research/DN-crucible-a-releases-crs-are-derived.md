# DN — a release's CRs are derived by the board

**Status:** APPROVED 2026-12-14 (the user). Design A, ruled 2026-12-14, for CR-CRU-315.
**Reverses:** CR-CRU-080 §S4, under which a release's `crs` is a snapshot the ship call hands in and the board stores
verbatim.
**Origin:** Model B's report #1855 and its proposal #1857.

## The problem

Today a release's CR list has two sources.

- **The board's own records.** Each CR's release and wave (`cr-plan`), and each merge (`cr-close`).
- **A hand-typed copy.** `milestone --type release --crs …` is stored on the release record, and the Roadmap trusts
  it.

The two diverged on Model B's board. A release recorded without `--crs` showed 0 CRs, while `history` counted 114.

## The design

### D1. One derived list

For a release `R`, the board derives:

```text
crs(R) = { CR assigned to R (its queue entry's release is R) whose plan is closed with a merge commit }
       ∪ { CR named in a stored `crs` of R's records that has no merged plan anywhere }
```

- **The first set** is the live rule. It is how every release from now on gets its list.
- **The second set** keeps pre-board history. These are CRs merged before the board tracked plans, which only a
  backfilled release record names (0.1.0's 58 CRs, for example). Such a CR has no plan, so it cannot be derived.
- **A CR named in a stored list that does have a merged plan** follows its plan's release. It is not listed under
  `R` unless it is assigned to `R`.
- **A superseded or void CR assigned to `R`** is not counted as shipped. It is listed separately (D2).

### D2. What the reads answer

`GET …/releases` (each delivered record) and `GET …/history` (each release row) carry:

- `crs`: the derived list from D1, in queue order. The field name is kept, so every reader switches with no change of
  its own.
- `superseded` and `void`: the CRs assigned to `R` with those statuses. Each is absent when empty.
- `storedCrs`: the record's stored list, verbatim, only when the record stores one and it differs from `crs`. It shows
  a reader where the old snapshot and the board disagree.

The Roadmap's release table, `history` and `release-notes` all read `crs`. None of them reads a stored list directly.

### D3. The ship call

- `milestone --type release` carries the tag commit, the ship date and the packages. A new record stores no `crs`.
- `--crs` stays optional, as a cross-check only. It is compared with the derived list, and any difference is answered
  as a warning, `crs-differ`, naming `onlyInCall` and `onlyOnBoard`. Nothing is stored and nothing is refused.
- `release.sh` stops computing the list from the tag range for the ship call. It may still pass it as the cross-check.

### D4. What still reads a stored list

These read a stored list as evidence about the past, not as the release's list, and they keep reading it:

- **The queue's `shipped` status** for a CR with no merged plan (`listQueue`, `statusFacts`).
- **The record migration's plan-versus-ship test** (`RELEASE_IS_A_PLAN`).
- **Lost-landing detection:** a stored list names a CR with no merge.
- **The cut-release refusal in `cr-plan`:** a CR a shipped release names cannot be moved.

Each of these sees only stored lists, which no new record writes, so they shrink to legacy evidence over time.

### D5. The repair and the replay

- `--repair-provenance` corrects only `releasedAt` and `packages`. It writes no `crs` (CR-CRU-315 §S5).
- The lossy-replay refusal (CR-CRU-129) guarded a stored list against shrinking. A new post stores no list, so a
  replay's `crs` is the D3 cross-check and is never refused. The refusal stays only for a post that would rewrite an
  existing stored list, which no client sends any more.

## Consequences

- Model B's 1.0.0 shows its CRs from the queue, with no list needed from the caller.
- 0.1.0-era backfilled releases keep their plan-less CRs.
- The Roadmap, `history` and `release-notes` agree by construction.
- A CR that missed `cr-close` (merged, never closed) is not counted until it is closed. CR-CRU-309 (wave 11, recording
  lost landings) is the path to close it.

## Open for the gap analysis (contracts, not design)

These are settled in CR-CRU-315's spec, not here:

- the exact `crs-differ` wording;
- the queue order rule for `crs`;
- which client verbs print `storedCrs`.
