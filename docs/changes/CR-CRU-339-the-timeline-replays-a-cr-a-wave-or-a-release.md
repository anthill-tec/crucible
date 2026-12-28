# CR-CRU-339 — the timeline replays a CR, a wave or a release

**Status:** FILED 2026-12-28 · split from CR-CRU-329 (user, 2026-12-28)
**Type:** feature
**Depends on:** CR-CRU-338
**Release:** 1.2.0, wave 14
**Points:** 3
**Design reference:** storyboard F45, point 21 (APPROVED 2026-12-28); `docs/research/DN-crucible-agent-activity.md` §7

## Context

The timeline shows a scope's whole story at once. Replay draws it again from its start, in the order it happened, so that a reader sees where the work
waited, bounced back or overlapped.

## Scope

- **Replay plays the CR, wave or release picked,** from its first record to its last: the lanes, their spend, the marks and the links appear as the
  time indicator passes their time. It redraws records and runs nothing.
- **Speeds** 1×, 4× and 16×. How long 1× takes is settled at this CR's gap analysis (proposed: any scope in a minute).
- **Pause, resume, and move to any moment,** by pointer and by keyboard. Leaving the scope or the tab stops it.
- **A reader who asked their system for reduced motion** gets it only by asking.

## Acceptance criteria

- **AC1:** at any moment of a replay the view shows what the records hold up to that time, and no more;
- **AC2:** it ends at the scope's last record, showing what the still view shows;
- **AC3:** the speeds, pause and moving to a moment work, by pointer and by keyboard.

## Non-goals

- replaying a stretch that is no CR, wave or release; the phone and tablet bands.
