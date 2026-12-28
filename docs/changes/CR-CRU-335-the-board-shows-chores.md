# CR-CRU-335 — The board shows chores

**Status:** FILED 2026-12-20
**Type:** minor
**Depends on:** CR-CRU-333, CR-CRU-334, CR-CRU-340
**Release:** 1.2.0, wave 14
**Points:** 5 (to be looked at again at its gap analysis: the user added the Timeline, 2026-12-28)
**Design reference:** storyboard F36 (roadmap), F37 (Now), F38 (History), all APPROVED 2026-12-20;
DN-crucible-chores §9.

## Context

The roadmap, Now and History draw only CRs. A chore filed and followed through CR-CRU-333 and closed through
CR-CRU-334 is recorded but never seen.

## Scope

- **Roadmap (F36):** a planned chore is a row in its wave, in seq order, marked *chore*, showing tasks done out of
  tasks listed where a CR shows points. Each release with unplanned chores has an **Unplanned** row under its waves.
  A wave's points total leaves chores out.
- **Now (F37):** an open chore is its lane's card: title, reason, branch, and its task list with the active task
  live, each done task's commits and each skip's reason. Agents, runs and sessions show under a task as under a cycle.
  Now never reads "Nothing running" while a chore is open.
- **History (F38):** each release has a **Maintenance** group listing all its chores, planned and unplanned, each
  expanding to its tasks, commits and skip reasons, and carrying the deliverables flag with its paths when flagged.
- **Timeline (F45, *A chore and its tasks*; approved by the user, 2026-12-28):** a chore is drawn as a CR is, in slate, with its tasks named across the lanes where a CR has its cycles, a skipped task faint with its reason under
  the cursor, a dot where a task's commit was made, and *chore closed* where a CR has its merge. Its summary gives tasks done out of tasks listed. On a wave or a release it stands among the CRs at its own time, tagged *chore*,
  its shapes saying their cost and its tasks; an unplanned one shows at the release's level only.
- **A chore names no goal** (the user, 2026-12-28): a goal is a promise about what the project delivers, and a chore looks after the project itself: its tools, its settings and its
  documents. *Work by goal* leaves chores out.

## Acceptance criteria

- **AC1:** the roadmap shows a planned chore in its wave with its task progress and no points, and a release's
  unplanned chores in its Unplanned row.
- **AC2:** Now shows an open chore as its lane's card with the active task live.
- **AC3:** History shows a release's chores in its Maintenance group, with the flag on a flagged chore, and its CR
  count leaves them out.
- **AC4:** a project with no chores shows the roadmap, Now, History and the Timeline as before.
- **AC5:** the Timeline draws a chore's tasks, commits and end at their own times, on the lanes of those who worked on it, for the chore alone and among the CRs of its wave and release.

## Non-goals

- Phone and tablet frames beyond the existing bands.
- Acting on a chore from the board.
