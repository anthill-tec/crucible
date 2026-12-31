# CR-CRU-349 — the indices say how long a CR took to design and to build

**Status:** FILED 2026-12-29 · asked for by Model B (Sandesh #3406 to #3412) · approved for 1.2.0 by the user, by Genesis's register Q05 (#3513)
**Type:** feature
**Depends on:** CR-CRU-328, CR-CRU-343
**Release:** 1.2.0, wave 14
**Points:** 3, an estimate, to be scored at its gap analysis
**Design reference:** `docs/research/DN-crucible-agent-activity.md` §6 (the indices); storyboard F33, to be drawn for the two rows and approved before the page is built

## Context

The board holds when a CR's work began and ended, and no index says how long it took. Model B would read it from git instead. Compared on 273 closed CRs (2026-12-29), the board's own figure, from the first cycle's start to the close, has a median of 3.64 h, git's 3.40 h, typically ten
minutes apart.

## Scope

- **Build time:** from the start of a CR's first cycle to its close, over all its plans. A CR not closed has none.
- **Design time, elapsed:** from the start of its gap analysis to the explicit approval of its spec. A later check for drift doesn't count (Genesis, #3482). The start is an orchestrator's event or the first session on the CR before its plan; the approval is an event, or else the moment its
  criteria were declared (`cr-plan --acs`), which is on record and shown nowhere today.
- **Design time, active:** the time of the sessions on the CR before its plan, less what they reported as blocked, for as long as those reports are kept.
- **What wasn't reported reads unknown,** and is left out of a median by name, as with every index.
- **For a CR, a wave and a release:** the figure, or the median with how many it rests on, in `activity` and on the Indices page.

## Acceptance criteria

- **AC1:** each of the three is right for a CR, a wave and a release, over CRs with one plan and with an aborted one, still open, and voided;
- **AC2:** a CR without a start, an approval or a session is named among those left out, and never counts as 0;
- **AC3:** `activity` on all seven clients and the Indices page give the same figures;
- **AC4:** elapsed and active are told apart, and nights and waits are in elapsed time: the page says so.

## Non-goals

A target, a colour or a ranking; time by agent or by model; estimating a CR's time beforehand; working days.
