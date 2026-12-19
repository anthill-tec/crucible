# CR-CRU-330 — a release gate waits out a long step, and a started release shows its start

**Status:** COMPLETED 2026-12-19 · filed 2026-12-19 · a release-fix, found by the 1.0.1 release gate (the user's ruling: roll back the
release start and fix it in wave 12 first)
**Type:** patch
**Depends on:** none
**Release:** 1.0.1, wave 12
**Points:** 5 (re-scored at gap analysis: proposal removal added)
**Design reference:** CR-CRU-310 to 313 (`release-gate`); CR-CRU-312 (the board records a release gate and shows its
stages); CR-CRU-305 (a release shows started once its branch is cut)

## Context

The 1.0.1 release gate (2026-12-19) recorded **"release gate stopped"** with no stages, eight minutes in, while its
no-mistakes run was still running in the review step.

- `release-gate` starts the run with `no-mistakes axi run` and passes **no `--wait`**. No-mistakes' default is 8
  minutes. Only the later `axi respond` calls pass `--wait 30m` (`RELEASE_GATE_WAIT`).
- After 8 minutes, no-mistakes answered `wait of 8m0s elapsed while driving the run`. Its own help says "Elapsed wait
  is not a failed run: inspect with axi status and reattach".
- `release-gate` treated that answer as a refusal (`_answer_error`) and stopped. It never read the run's status, so it
  filed a `stopped` record with no run id and no stages, and answered `ok: false`. Nothing had been found, and the run
  went on.
- The 1.0.0 gate passed only because its no-mistakes steps finished within the first 8 minutes. CR-CRU-310's contracts
  (§S6) never covered the elapsed-wait answer, and its VERIFY drove a scratch project whose run finished sooner.
- On 1.0.1 the review step ran long: the headless pi agent's tools were denied by the user's new permission setting,
  and it retried.

On the board, the release's History row then read "release gate stopped", and its start date was gone. The row shows
"release workflow · started MM-DD" only while nothing is filed under the release (CR-CRU-305). Once the gate files a
record, the row reads "release workflow" with no date, although the record still holds `startedAt`.

## Scope

- **The gate waits out a long step.** Every no-mistakes call that drives the run (`axi run` included) passes the
  gate's wait. When no-mistakes answers that its wait elapsed, `release-gate` reads `axi status` and, while the run is
  still active (running, or parked at a gate), reattaches and waits again. It never records `stopped`, and never answers that the
  run stopped, while the run is active.
- **Its own limit** is a client limit, `release_gate_wait_ms`, in `clients/crucible.toml` beside the others (default 2
  hours), and it bounds the total wait. When that limit is reached with the run still active:
  - the gate answers `ok: false` with outcome `running`;
  - it files a record holding the stages reached so far;
  - its help is to run `release-gate` again, which reattaches the run (as today);
  - it brings no fixes home: `axi sync --recover` runs only once the run has ended, never while it owns the branch.
- **The record lists the stages reached** whenever the run is known, a refusal included.
- **A started release keeps its start date** in its History row once a gate or verification run is filed:
  "release workflow · started MM-DD", in every state but shipped.
- **A started proposal can be removed** (added at gap analysis, the user, 2026-12-19). Rolling back the 1.0.1 start
  needed it, and no verb could do it:
  - the proposals read (`…/release-proposals`) carries each record's `id`;
  - `release-remove --label <v>` lists the label's proposal beside its shipped records, each marked `proposal` or
    `shipped`, and removes a proposal by `--id`, gated as today (deletion allowed, `--user-approved`). The board's
    route already accepts a proposal;
  - the only-shipped-record refusal (CR-CRU-322) is unchanged.

- **Amended during FIX** (VERIFY cycle 1260; the user's picks, 2026-12-19):
  - **A reattaching gate keeps the findings.** A gate that reattaches a run starts from the stopping findings in the
    newest record filed for that same no-mistakes run. So a finding recorded before the budget ran out still stops
    the release.
  - **The budget bounds the total wait,** as the scope says. Every `axi run` and `axi respond` call spends its
    real elapsed time, and a wait that ran out spends its full requested wait.
  - **A refusal's record lists the stages reached,** from the `axi status` the gate read.

## Acceptance criteria

- **AC1:** a no-mistakes step that outlasts no-mistakes' own wait does not stop the gate. The gate goes on, and passes
  when the run passes.
- **AC2:** when the gate's own limit is reached with the run active, it answers `ok: false` with outcome `running`. Its
  record lists the stages reached, never `stopped`, and a second `release-gate` reattaches the same run.
- **AC3:** a run that really fails, or stops at a finding, is recorded as today.
- **AC4:** a started release's History row shows its start date with and without filed gate runs, until it ships.
- **AC5:** the RUNBOOK and the verb's help say the gate waits out long steps, and name its limit.
- **AC6:** `release-remove` lists a label's proposal with its id, and removes it with deletion allowed and approval
  stated. After that, `release-propose` of the same label records a fresh proposal with no start.

## Non-goals

- Showing a release in progress in the Now pane (a design change, for 1.1.0).
- Any change to no-mistakes.

## Close-out (2026-12-19)

Plan 335.

- **Gap analysis.** The cause was traced: `axi run` passed no `--wait`, and no-mistakes defaults to 8 minutes. A
  probe captured the real elapsed answer (`test-reports/work/scratch/nm_wait_probe.out`). Proposal removal was added
  (5 points).
- **Cycle 1259, RED/GREEN.**
  - RED `e943bdc9`.
  - GREEN `83f36036`, docs `6be05b17`: Python 462/462 and bun 67/67 passed.
- **Cycle 1260, VERIFY: CHANGES-NEEDED.** It drove the real no-mistakes on a scratch project and board:
  - every call passed `--wait 60s`;
  - the real elapsed answer was read through `axi status`;
  - the gate answered `running`, with stages and no sync;
  - a second gate reattached the same run and finished.

  Proposal removal also worked end to end. Its findings:
  - S1, blocking: a reattaching gate forgot the earlier findings;
  - S2 and S3: my contracts had narrowed the spec;
  - N1 and N2: wording.
- **Cycle 1261, FIX** (`21f16c20..30fc0517`): all five fixed, 979/979 passed.
- **The full pre-merge gate** ran on cycle 1261, as wave 12's last CR.
