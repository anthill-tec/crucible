# CR-CRU-325 — a CR declares its goal, its repairs and its criteria

**Status:** COMPLETED 2026-12-23 · filed 2026-12-19 · from `docs/research/DN-crucible-agent-activity.md` (approved 2026-12-19)
**Type:** feature
**Depends on:** none
**Release:** 1.1.0, wave 13
**Points:** 5
**Gap analysis:** 2026-12-23 (`test-reports/work/reports/cr325-gap-report.md`). Pre-review: none — the user's ruling
2026-12-16
**Design reference:** `docs/research/DN-crucible-agent-activity.md`; storyboard `.lavish/crucible-v2-design.html` §telemetry; Model B #1876, #1878, #1893, #1895; Sandesh #1890

## Context

The indices need facts the board does not hold: the goal a CR serves, the CRs it corrects, its acceptance criteria and how many VERIFY found met, and spec edits after the branch was cut.

## Scope

- **`cr-plan --goal <id>` and `--corrects <cr>[,…]`**, at filing. Both are journalled like points. A goal id is
  the project's own and opaque to Crucible.
- **`cr-plan --acs <n>`**, when the user approves the spec at gap analysis. A later change is journalled like a
  re-point.
- **As with points, a declaration not given again stays as it was,** and one can be withdrawn
  (`cr-plan --withdraw goal,corrects,acs`, any of the three), which is journalled too. A CR can't correct itself. A corrected CR the board doesn't hold is accepted with a warning. None of the three moves the burndown.
- **A CR already filed is declared on by its name alone** (the user, 2026-12-23): `cr-plan --cr <cr>` with any of the goal, the
  corrections, the ACs, a withdrawal or the points, and no release, wave or title, changes those and leaves the rest as held. A CR
  not filed still needs its release, wave and title.
- **A CR of a shipped release** takes a goal, corrections and ACs, and nothing else: its release, wave, title and points stand as
  they shipped.
- **ACs met** come from the CR's VERIFY session end (CR-CRU-323): the latest to end that reported a count.
  - The count belongs to the plan the VERIFY worked on, so an aborted or earlier plan keeps its own. A CR reads its latest plan's.
  - A VERIFY that names only the CR belongs to the plan open when it ended, else to the CR's latest plan, else to the CR alone.
- **`cr-close --late-spec-edits <n>`**, a git count the orchestrator reports at close-out: the commits
  that changed the CR's spec after its branch was cut, the close-out's own COMPLETED edit left out. Not given, it reads
  unknown; 0 means none.
- **The queue, plan and history reads** carry these facts. A CR without a goal reads *no goal declared*, and one
  without ACs reads its ACs as not yet approved.

## Acceptance criteria

- **AC1:** goal, corrects and ACs are declared, read back, and each change is journalled with its author and time;
- **AC2:** a CR's ACs met follow its latest VERIFY session's report;
- **AC3:** `cr-close` records late spec edits on the plan;
- **AC4:** the help and the RUNBOOK describe the new flags.

## Non-goals

- defining goals (the project's architecture document does); the indices themselves (CR-CRU-328).
