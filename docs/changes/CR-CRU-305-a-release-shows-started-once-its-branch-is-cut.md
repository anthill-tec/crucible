# CR-CRU-305 — a release shows started once its branch is cut

**Status:** COMPLETED 2026-12-15 · filed 2026-12-11 · on the user's ruling (2026-12-11, wave 11 of 1.0.0)
**Type:** feature
**Priority:** normal
**Depends on:** none
**Release:** 1.0.0
**Design reference:** the Workflow tab's History (`public/app.js`, `HistoryReleaseWorkflow`); `release-propose`;
`scripts/release.sh`

## Context

The board shows a release's workflow as started only once something is filed under it:

- a gate run;
- a verification run (`--release`);
- its packages;
- or its ship record.

Until then it reads "release workflow · not started — it runs after the last wave". At the 0.5.0 release on
2026-12-06, the release branch was cut and the version and CHANGELOG were committed, but the board still said "not
started" until the first `--release` run. Nothing in Crucible records that a release has begun: `git flow release
start` posts nothing, and no client verb records it.

## Scope

- **§S1 — the start record.** When a release's branch is cut, the board records that the release has started. It
  holds the label and the branch's commit, filed by the orchestrator through a client verb.
- **§S2 — what the board shows.** A started release with nothing filed yet reads as started, with the time it
  started, on the Workflow tab's History and on the roadmap. It never reads "not started".
- **§S3 — the release driver.** `scripts/release.sh` (or the step that cuts the branch) records the start, so a
  release cut by the driver needs no separate call.
- **§S4 — guards.** A start is refused for a release the board does not hold as proposed, or one already shipped. A
  second start of the same release answers the existing one and does not double it.

## Acceptance criteria

- **AC1:** after the start is recorded, a release with no runs reads as started, in the History and on the roadmap,
  and the History names when it started.
- **AC2:** a release that was never started reads as today.
- **AC3:** starting an unproposed or shipped release is refused, and nothing is stored.
- **AC4:** starting the same release twice stores one start.

## Rulings and contracts (gap analysis, 2026-12-15)

- **The surface (the user's ruling):** a client verb, `release-start`, whose start is written on the release's own
  record. There is no new milestone type, which keeps CR-CRU-130's one record per release.
- **The driver (the user's ruling):** `scripts/release.sh start X.Y.Z` runs `git flow release start` and then records
  the start.
- **§S5, the contracts.** They are traced to `Store.recordReleaseProposal` and `listReleaseProposals`, to
  `RELEASE_IS_A_PLAN` (`src/store.ts`), to the `release-proposals` routes (`src/v2.ts` ~L6399), to
  `HistoryReleaseWorkflow` and `RoadmapGate` (`public/app.js`), and to `release.sh`'s subcommand switch.
  - **The record:** the release's live proposal record gains two payload fields:
    - `startedAt`, in epoch seconds, set by the board when the start arrives;
    - `startCommit`, the commit given.

    The field is deliberately not `commit`: `RELEASE_IS_A_PLAN` reads `commit` as evidence of a ship, so a started
    release stays a proposal. A re-proposal (a new target) carries both fields forward onto the record it writes. The
    ship, which updates the same record, keeps them.
  - **The route:** `POST /api/v2/projects/<key>/release-proposals/<label>/start`, with the body `{agentId, commit}`.
    - **The first start** answers 200 `{ok: true, changed: true, release: {label, startedAt, startCommit}}`.
    - **A repeat start**, with any commit, answers 200 `changed: false` with the existing start, and stores nothing.
    - **A label with a delivered record** answers 409 with `error` `release <label> has shipped; a shipped release
      does not start`.
    - **A label with no live proposal** answers 404 with `error` `release <label> is not proposed; release-propose it
      first`, and `help` `["release-propose --label <label> --target <YYYY-MM-DD>"]`.
    - Nothing is stored on a refusal. The shipped check runs first.
  - **The reads:**
    - `GET …/release-proposals` and `GET …/history` (each release row) carry `startedAt` and `startCommit` when set.
      They are absent otherwise.
  - **The UI:**
    - **History:** a release row with `startedAt` and nothing filed reads `release workflow · started <MM-DD>` in
      the `history-release-workflow` element, with the day the board's `formatReleaseDate` gives. It never reads "not
      started". A row with runs reads as today.
    - **The roadmap:** a proposed release's gate (`roadmap-gate`) with `startedAt` carries `data-started="<YYYY-MM-DD>"`
      and a `roadmap-gate-started` span reading `started <MM-DD>`.
    - A release never started reads as today in both.
    - *Amended during FIX (cycle 1216, VERIFY 1215 MF1):* "nothing filed" is read from the row's workflows alone:
      no gate runs, no verification runs and no packages. A row with `startedAt` and nothing filed reads
      `release workflow · started <MM-DD>` in every state except `shipped`, including `ship not recorded`, which is
      the usual state when a branch is cut.
  - **The client verb:** `release-start --label <X> [--commit <sha>] --agent <id>`, on every client.
    - `--commit` defaults to the project's `git rev-parse HEAD`.
    - On success it answers the board's `release` and exits 0.
    - A refusal is relayed `ok: false`, with the board's `error` and `help`, and exits 1.
  - **The driver:** `release.sh start X.Y.Z`:
    1. runs `git flow release start X.Y.Z`;
    2. records the start through the client, with `--commit` set to the new branch's HEAD.

    If git flow fails, nothing is recorded and the driver exits non-zero. If the record is refused, the branch stays
    and the driver prints the refusal and exits non-zero. RELEASING.md's "Cutting a release" uses `release.sh start`.

## Non-goals

- Any change to how a release is proposed, finished or recorded as shipped.

## Estimated size

5 points (re-scored at gap analysis from 3: a route, two reads, two UI surfaces, a verb on every client, and the
driver).

## Close-out (2026-12-15)

Plan 321.

- **Gap analysis:** the user ruled a `release-start` verb that writes on the release's own record, and
  `release.sh start`. The contracts were locked in §S5 (`9b98c91b`), and the CR was re-scored from 3 to 5.
- **Cycle 1213, RED/GREEN, the board, client and driver:**
  - RED `6037517b`.
  - GREEN `e73f3a07`: the start route, `startedAt` and `startCommit` on the proposal record, `release-start` on every
    client, and `release.sh start`. Docs `6d52be05`.
- **Cycle 1214, RED/GREEN, the UI:**
  - RED `10886a84`.
  - GREEN `63af9266`: History and the roadmap gate read "started MM-DD". CHANGELOG `d4e1c317`.
- **Cycle 1215, VERIFY:** CHANGES-NEEDED. MF1: History missed the start in the "ship not recorded" state, a gap in the
  spec's trace.
- **Cycle 1216, FIX:** MF1, SF1 and N1–N3 were fixed (`a3cc4164..86d6b64e`).
- **The full pre-merge gate** passed 17,400/0 in 33m32s.

