# CR-CRU-314 — a provenance repair that matches no release is refused

**Status:** COMPLETED 2026-12-14 · filed 2026-12-13 · on the user's ruling (2026-12-13) answering Model B's report in Sandesh #1855
**Type:** patch
**Priority:** high
**Depends on:** none
**Release:** 1.0.0
**Design reference:** CR-CRU-081 §S3 (the repair path); CR-CRU-130 §S2 (one record per release)

## Context

`milestone --type release --repair-provenance` corrects a release the board already holds. The store
(`recordMilestoneEvent`, `src/store.ts`) finds that release only by an exact match of the posted `commit`.

Measured on Model B's production board, 2026-12-13, Crucible 0.5.0:

- A repair for `1.0.0` posted with no `--commit` matched nothing.
- It then went through as an ordinary release post, and inserted a SECOND `1.0.0` record with the CRs, no commit and
  no packages.
- The original record (commit, packages, target) stayed beside it.
- The Roadmap drew two `1.0.0` diamonds, and `history` lost the release's target.

The verb's help says the repair re-derives an already-recorded release's provenance, and that "the release's version,
commit and row are never touched". The behaviour contradicts the help.

## Scope

- **§S1 — no match, no write.** A post carrying `repairProvenance` for a release label that matches no held release
  is refused, and nothing is written. This covers a post with no commit and a post whose commit matches none of the
  label's records. The board answers not ok, with:
  - the label;
  - the commits it holds for that label;
  - the command form that names one, `--commit <sha>`.
- **§S2 — the client says the same.** Every client's `milestone --repair-provenance` reports that refusal as the
  refused repair it already reports for an empty derivation and a lossy replay (`refuse_repair`, `refuse_replay`):
  nothing is recorded, the refusal is named on both channels, and the client exits with the refused-repair status that
  `release.sh` buckets as "REFUSED (nothing written)". (Amended at gap analysis from "`ok: false` … exits
  non-zero", to match the existing refusal path.)
- **§S3 — no commit given.** When a label holds exactly one delivered release and the repair names no commit, the
  repair is refused, never guessed. The refusal names that release's commit so the caller can re-run with it.
- **§S4 — docs.** The `--repair-provenance` help and the RUNBOOK state that a repair names the release's commit, and
  that a repair matching none is refused.
- **§S5 — the contracts** (locked at gap analysis, 2026-12-14):
  - **Matching.** A repair matches only a DELIVERED record of its label whose stored `commit` equals the posted
    `commit`, exactly. A post with no `commit` matches nothing, including a record that stores no commit.
  - **The board's refusal.** `POST /api/v2/milestones` answers HTTP 409 and writes nothing:
    - `error`: `release <label> repair refused: no recorded release of <label> has commit <commit>`. With no commit
      posted, it reads `has the commit it names (none was given)`. It then continues `; it holds <c1>, <c2>` (the held
      commits in record order), or `; it holds no delivered release` when the label has none.
    - `heldCommits`: the stored commits of the label's delivered records, in record order. Records without a commit
      are left out, and the list may be empty.
    - `help`: `["milestone --type release --label <label> --repair-provenance --commit <sha> …"]`.
    - *Amended during FIX (cycle 1198, VERIFY F1 and F3).*
      - **No label.** A repair posted with no `label` is refused the same way: 409, nothing written, with the `error`
        `release repair refused: no label was given, so it names no recorded release`, `heldCommits: []`, and the
        same `help` with `<label>` left as written.
      - **No held commit.** When the label holds delivered records but none of them stores a commit, the `error`
        continues `; it holds <n> delivered release(s), none with a commit`, not "no delivered release". The
        client's `detail` says the same.
  - **The client's refusal**, through the existing refused-repair path:
    - one stderr line: `milestone: REFUSED to repair type=release label=<label> — <detail>`;
    - an envelope carrying `refused: true` and `recorded: false`, a warning `{code: "repair-unmatched", detail}`
      where `detail` names the label and the held commits, and a `help` holding the `--commit <sha>` form;
    - the refused-repair exit status (`EXIT_REPAIR_REFUSED`).
  - **The help, on every client:** `--repair-provenance` says that the repair names the release it corrects by
    `--commit`, and that a repair matching no recorded release is refused with nothing written. It no longer says the
    row is "never touched" without that condition.
  - **The RUNBOOK** gains a short paragraph on correcting a recorded release, in its release section: what
    `--repair-provenance` changes, that it needs `--commit`, and the refusal.

## Acceptance criteria

- **AC1:** a repair with no `--commit` for a label the board holds is refused. It writes nothing, and its `error` and
  `heldCommits` name the held commits. Its `help` is §S5's fixed form, with `<label>` filled in and `<sha>` left
  as written.
- **AC2:** a repair whose `--commit` matches none of the label's records is refused, and nothing is written.
- **AC3:** a repair whose `--commit` matches a held record corrects that record exactly as today.
- **AC4:** an ordinary (non-repair) release post behaves exactly as today.
- **AC5:** the help and the RUNBOOK say what §S4 says. This is checked by VERIFY's review of the docs and `--help`,
  not by a test.

## Non-goals

- Removing records already duplicated (CR-CRU-316).
- Changing what a matched repair writes.

## Estimated size

2 points.

## Close-out (2026-12-14)

Plan 316.

- **Gap analysis** (orchestrator, `test-reports/work/reports/cr314-gap-report.md`): the contracts were locked in §S5
  (`8666835b`). §S2 now rides the existing refused-repair path.
- **Amendments:** before RED (`6c44986e`): AC1's naming, and AC5 is reviewed by VERIFY. During FIX (`d6359dcd`): the
  label-less repair, and the wording when no held record has a commit.
- **Cycle 1196, RED/GREEN, both stacks:**
  - RED2 `1aa323d2`.
  - GREEN `5d83e4d7`: the board answers 409 with `heldCommits`, the client refuses with exit 3, and the help on all 7
    clients is updated.
  - Docs `f96ed391`.
- **Cycle 1197, VERIFY:** CHANGES-NEEDED. F1 (MUST FIX): a label-less repair was still inserted.
- **Cycle 1198, FIX:** F1, F2 and F3 were fixed (`d6359dcd..44729f71`).
- **The full pre-merge gate** passed 16,977/0 in 32m29s.

