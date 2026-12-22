# CR-CRU-332 — Now shows the running release gate live, and its findings reach the harness

**Status:** COMPLETED 2026-12-22 · filed 2026-12-19 · a regression fix, found by the user during the 1.0.1 release gate. Filed into the next
release's wave (the user's ruling)
**Type:** patch
**Depends on:** CR-CRU-330, CR-CRU-331
**Release:** 1.1.0, wave 13 (first: a regression is fixed before new features)
**Points:** 8 (widened 2026-12-19, the user's ruling: findings reach the harness, and a fix that changes nothing stops;
re-scored at the gap analysis 2026-12-21)
**Gap analysis:** 2026-12-21 (`test-reports/work/reports/cr332-gap-report.md`); user rulings: review questions are
answered through `release-gate --answer`, and the user's answer settles a finding. Pre-review: none — the user's ruling
2026-12-16
**Design reference:**

- storyboard F22: Now shows "a release's workflow is running → the active no-mistakes run in F21's gate view: run id,
  branch, head, the step ladder live, and the decisions as each respond lands";
- F21: the gate view;
- F13: the step ladder streams live;
- CR-CRU-310 to 313 (`release-gate`).

## Context

During the 1.0.1 release gate, the Workflow tab's Now read **"Nothing running"** while History read "release gate
running · review · running · 26m". no-mistakes itself was already "fixing" at that point.

- **A regression from 1.0.0.** Now's running-gate view (`runningGate()`) reads the no-mistakes gate snapshots (`kind:
  "gate"` events marked in flight) that `gate-run` and `gate-report` post. Before 1.0.0, the release gate was driven
  that way and showed in Now, as F22 draws. `release-gate` (CR-CRU-310 to 313) files only its `release-gate` record,
  so Now never sees it. CR-CRU-312 covered History and the roadmap and missed Now.
- **The views are stale.** `release-gate` files only when no-mistakes answers, which can be up to 30 minutes apart.
- **Findings never reach the user** (found the same night). Through 0.5.0 the orchestrator drove no-mistakes
  itself, and every parked review came back to the harness, which put each finding to the user. `release-gate` answers
  every parked review by its own rule: doc-file findings are fixed, the rest are approved past and recorded. It has no
  case for `ask-user`.
  - On 1.0.1 it answered "fix" to an `ask-user` scope question on a Markdown file.
  - no-mistakes then deleted the 1.1.0 docs (`8de2a578`) and repeated the fix for 47 rounds, each changing nothing.
  - The user never saw the question.

## Scope

- **Now shows the running release gate** as F22 and F21 draw it: the gate view with its run id, branch, head, the step
  ladder live, and the decisions as each respond lands.
  - `release-gate` streams each `axi run` and `axi respond` through the live ladder `gate-run` already uses: in-flight
    gate snapshots for its release, posted as the ladder changes, under the run identity that stream heartbeats.
  - The parked snapshot carries the gate's findings, `{id, severity, file, action, description}`.
  - Every answer `release-gate` gives (the automatic doc fix, `--respond`, `--answer`) is recorded as a gate decision,
    as `gate-respond` records one.
  - Its last snapshot seals the run, so Now clears when the run ends.
  - History keeps its `release-gate` record, unchanged, filed also at each ladder change. A parked run files it
    `running`.
- **The client brings the findings to the harness, and the user answers there** (the user's ruling: no-mistakes runs
  on the client side, so the client controls it).
  - When the review parks with an `ask-user` finding, or a finding the doc-file rule does not cover, `release-gate`
    stops driving and leaves the run parked, never aborted. It answers `ok: false`, outcome `awaiting`, with:
    - each finding in full: its id, severity, file, action and description;
    - in `help`, the respond choices as client commands.
  - The orchestrator puts the findings to the user in the harness and gives the user's answer back through the
    client: `release-gate --release <v> --respond approve|fix|skip [--findings <ids>] [--ignore <ids>]
    [--instructions <text>]`, which calls `axi respond` and goes on driving the run.
  - A review question (`question-<id>`) is answered with `release-gate --release <v> --answer <question-id> --text
    <answer>`, which calls `axi answer` and goes on driving the run.
  - The user's answer settles a finding: one the user approves or skips does not stop the release. `stopped` holds
    only findings still unanswered when the run ends.
    - A run that ends `passed-with-override` passes the gate only when the user's approval at the `test` step is on record
      for that run: given in this call, or recorded on the board as a gate decision by an earlier one. no-mistakes names a
      run so for an approved Test exception (or a CI failure, and the gate skips CI). An approval at another step, one
      given outside the client, or a record that can't be read doesn't count, and the override is refused.
    - Such a run is sealed on the board like any other: `passed` when the gate accepts the override, else `failed`.
  - The gate never approves. A step parked with no findings is handed over too (the user's ruling 2026-12-22), and so is
    a gate that lists fewer findings than its step counts. The envelope carries whatever else the parked gate says, so
    the user sees why it stopped.
  - `--status` with an answer flag is refused, and nothing is read or sent.
  - One finding the gate may not answer hands over the whole gate: every finding at it is listed, and no doc fix is sent
    first. Running `release-gate` again on a parked run hands it over again and answers nothing.
  - `--respond` and `--answer` never start a run. With no parked run they are refused, and an answer no-mistakes refuses
    leaves the run parked, with no-mistakes' own error.
  - The board records an `--answer` as a gate decision with action `answer`, the question's id in `findings` and the text
    in `instructions`. The server accepts that action beside `approve`, `fix` and `skip`.
  - Now shows the parked findings in the gate view, read-only. The answer is given in the harness, never on the board.
  - Plain doc-file findings are still fixed automatically.
- **A fix that changes nothing stops.** A doc fix round that no-mistakes reports applied no change is never repeated.
  Its finding is handed to the harness, as above. The step's newest round (`axi rounds`) says so, so the rule also holds
  for a fix an earlier `release-gate` call sent.
- **Now follows the run live.** The ladder stream polls on its own cadence while `axi run` or `axi respond` waits.
  The wait cap, the budget (`release_gate_wait_ms`) and its accounting are unchanged.

## Acceptance criteria

- **AC1:** while `release-gate` drives its no-mistakes run, or the run is parked for the user, Now shows the gate view
  for that release with the decisions given so far, and it clears when the run ends.
- **AC2:** during a long step, Now's step ladder and History's stages follow the run as its ladder changes.
- **AC3:** History's release gate, the roadmap chip, and `release-gate --status` read as before.
- **AC4:** the `release-gate` help, the RUNBOOK and RELEASING.md say where the running gate shows and how findings
  and questions are answered.
- **AC5:** an `ask-user` finding, a non-doc finding, a review question, or a step parked with no findings is never
  answered by the gate. It answers
  outcome `awaiting` with the findings in full, the run stays parked, Now lists them read-only, and `--respond` or
  `--answer` answers them and drives the run on. A finding the user approved or skipped does not stop the release.
- **AC6:** a doc fix that changes nothing is not repeated, and its finding is handed to the harness.

## Non-goals

- Answering a finding from the board. The answer is given in the harness, through the client.

- Showing the gate's own later stages (the release checks, verification) in Now. F22 draws only the no-mistakes run.
  Verification's runs show on the Runs tab as today.
- Keeping Now's view once the wait budget is spent mid-step: nothing drives the run then, and History reads `running`.
