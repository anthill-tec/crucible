# CR-CRU-332 — Now shows the running release gate live, and its findings reach the harness

**Status:** FILED 2026-12-19 · a regression fix, found by the user during the 1.0.1 release gate. Filed into the next
release's wave (the user's ruling)
**Type:** patch
**Depends on:** CR-CRU-330, CR-CRU-331
**Release:** 1.1.0, wave 13 (first: a regression is fixed before new features)
**Points:** 5 (widened 2026-12-19, the user's ruling: findings reach the harness, and a fix that changes nothing stops)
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
  - `release-gate` posts the same in-flight no-mistakes gate snapshots that `gate-run` and `gate-report` post, for its
    release.
  - Its last snapshot seals the run, so Now clears when the run ends.
  - History keeps its `release-gate` record, unchanged.
- **The client brings the findings to the harness, and the user answers there** (the user's ruling: no-mistakes runs
  on the client side, so the client controls it).
  - When the review parks with an `ask-user` finding, or a finding the doc-file rule does not cover, `release-gate`
    stops driving and leaves the run parked, never aborted. It answers `ok: false`, outcome `awaiting`, with:
    - each finding in full: its id, severity, file, action and description;
    - in `help`, the respond choices as client commands.
  - The orchestrator puts the findings to the user in the harness and gives the user's answer back through the
    client: `release-gate --release <v> --respond approve|fix|skip [--findings <ids>] [--ignore <ids>]
    [--instructions <text>]`, which calls `axi respond` and goes on driving the run.
  - Now shows the parked findings in the gate view, read-only. The answer is given in the harness, never on the board.
  - Plain doc-file findings are still fixed automatically.
- **A fix that changes nothing stops.** A doc fix round that applies no change is never repeated. Its finding is
  handed to the harness, as above.
- **The client checks often.** While the run goes on, `release-gate` asks no-mistakes for short waits (at most 60
  seconds). After each, it reads `axi status` and posts a fresh snapshot and record, so Now and History are never more
  than about a minute behind. The budget (`release_gate_wait_ms`) and its accounting are unchanged.

## Acceptance criteria

- **AC1:** while `release-gate` drives its no-mistakes run, Now shows the gate view for that release, and it clears
  when the run ends.
- **AC2:** during a long step, Now's step ladder and History's stages follow the run within about a minute.
- **AC3:** History's release gate, the roadmap chip, and `release-gate --status` read as before.
- **AC4:** the RUNBOOK says where the running gate shows.
- **AC5:** an `ask-user` finding, or a non-doc finding, is never answered by the gate. It answers outcome `awaiting`
  with the findings in full, the run stays parked, and `--respond` answers it and drives the run on.
- **AC6:** a doc fix that changes nothing is not repeated, and its finding is handed to the harness.

## Non-goals

- Answering a finding from the board. The answer is given in the harness, through the client.

- Showing the gate's own later stages (the release checks, verification) in Now. F22 draws only the no-mistakes run.
  Verification's runs show on the Runs tab as today.
