# CR-CRU-338 — the timeline shows who handed work to whom, and opens each moment

**Status:** FILED 2026-12-28 · split from CR-CRU-329 (user, 2026-12-28)
**Type:** feature
**Depends on:** CR-CRU-329
**Release:** 1.1.0, wave 13
**Points:** 5
**Design reference:** storyboard F45 (APPROVED 2026-12-28), points 5, 13, 14, 18 and 19; `docs/research/DN-crucible-agent-activity.md` §7

## Context

CR-CRU-329 draws what each role did along one timeline. This CR adds how the work moved between the lanes, and what each moment holds. The user expects
the messages with other projects to be what is most worth looking at.

## Scope

- **Two more switches,** *agent links*, off at first, and *other projects*, on at first. Neither is offered, nor is any link drawn, at the release's
  level.
- **Every link is an arrow that points at who received it.** Its colour and line say its kind: an agent started, solid; its report back to whoever
  started it, dashed; a message, dotted. A key names the kinds on show.
- **Other projects.** Each orchestrator of another project that wrote or was written to has a lane, named by its address. A message is an arrow to it, and
  its answer an arrow back.
- **Agent links** are the starts and the reports of sessions that name their dispatcher, and the messages between this project's own orchestrators.
- **The time indicator** follows the pointer over the chart, and stays where its handle is dragged. Its label says the time, who was working and on what,
  what they had spent by then, what the others were doing, and the spend in all.
- **A card under the cursor,** and under the keyboard's focus, on a message (its subject, who it went to, when, when it was answered), a run, an event, a
  session and a link (what it was, whose, when, how it ended). It never claims a message's text, which the board isn't given.
- **A click on a run** opens it in Runs with its cycle, and one on a cycle's name opens it in Workflow. *← timeline*, and the browser's Back, return to
  the same time, zoom, switches and open groups. A click on a message of a project this board holds offers that project's Timeline.
- **Text from outside,** a subject or an address, is drawn as text, however odd or long.
- **Completeness.** Sandesh reports without retry, so the view never claims to show every message.

## Acceptance criteria

- **AC1:** each start, report and message of the stretch is one arrow of its kind, between the right lanes, at the right times and in the right direction;
- **AC2:** messages with other projects show from the start, on lanes of their own, and the release's level shows no link of any kind;
- **AC3:** the time indicator's label agrees with the records at that moment, by pointer and by keyboard;
- **AC4:** each mark and link gives its card, and a run and a cycle open and return to the very spot left;
- **AC5:** CR-CRU-329's bar for a busy release still holds.

## Non-goals

- replay (CR-CRU-339); a group for each track (CR-CRU-340); message bodies; the phone and tablet bands.
