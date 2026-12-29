# CR-CRU-338 — the timeline shows who handed work to whom, and opens each moment

**Status:** FILED 2026-12-28 · split from CR-CRU-329 (user, 2026-12-28)
**Type:** feature
**Depends on:** CR-CRU-329
**Release:** 1.1.0, wave 13
**Points:** 5 (to be looked at again at its gap analysis: the user added to the time indicator, 2026-12-28)
**Design reference:** storyboard F45 (APPROVED 2026-12-28), points 5, 13, 14, 18 and 19; `docs/research/DN-crucible-agent-activity.md` §7

## Context

CR-CRU-329 draws what each role did along one timeline. This CR adds how the work moved between the lanes, and what each moment holds. The user expects
the messages with other projects to be what is most worth looking at.

## Scope

- **First, a gap left by CR-CRU-329** (its AC4; the user, 2026-12-28, chose to merge it and to mend it here). On a tab that stays open and follows now, an agent that is lost ends at its last report by itself, but the scope's end stays at that report, so the word *abandoned* has no room and the
  summary's length stops growing until the next report of any agent. When the page ends a lost session, the scope's end goes on to now while a session of it is open. It costs one read for each loss at most, and none at a tick. The review: `cr329-1323-verify3-report.md`, S1c.
- **Two more switches,** *agent links*, off at first, and *other projects*, on at first. Neither is offered, nor is any link drawn, at the release's
  level.
- **Every link is an arrow that points at who received it.** Its colour and line say its kind: an agent started, solid; its report back to whoever
  started it, dashed; a message, dotted. A key names the kinds on show.
- **Other projects.** Each orchestrator of another project that wrote or was written to has a lane, named by its address. A message is an arrow to it, and
  its answer an arrow back. There may be several, each on its own lane.
  - **On this board:** the lane's name is a link, marked as one, to that project's Timeline at the same time. A project is known by the Sandesh project and address it has registered here.
  - **Only in Sandesh:** no project here has that address. The name is no link and carries another icon.
  - The mouse on the name, and the keyboard's focus, says which project it is, whether it can be opened, and if not why.
- **Agent links** are the starts and the reports of sessions that name their dispatcher, and the messages between this project's own orchestrators.
- **The time indicator,** the orange line, stands at every level: a CR, a wave, a release, five minutes. It follows the pointer over the chart, and stays where its handle is dragged. Its
  label says the time and the spend in all by then, and what fits the level: for a CR, who was working and on what, what they had spent, what the others were doing; for a wave or a
  release, how many CRs were at work, and which roles, or which tracks, on which.
- **A row under the chart says where the line stands, and moves it.** The two always agree: while the line is dragged the row's day, hour and minute change with it, not only when it is let go.
  Day, hour and minute each have a back and an on arrow, which move the line at once by one of their own. The day is
  a pop-up calendar, the browser's own: a day picked moves the line at once, at the same hour and minute, and no day before the first record or after today can be picked. A
  number typed takes effect on Enter or on leaving its box. A moment off the screen brings the view to it, at the same zoom. Days and hours are the project's time zone's.
- **A tick of a drag, and of the left and right keys,** is the smallest round step the screen can show at that zoom: 1 second at five minutes, 10 seconds at a CR of 40 minutes, 1 minute
  at a wave of five hours, 15 minutes at a release of nine days, 1 hour at one of a month.
- **A card under the cursor,** and under the keyboard's focus, on a message (its subject, who it went to, when, when it was answered), a run, an event, a
  session and a link (what it was, whose, when, how it ended). It never claims a message's text, which the board isn't given.
- **A click on a run** opens it in Runs with its cycle, and one on a cycle's name opens it in Workflow. *← timeline*, and the browser's Back, return to
  the same time, zoom, switches and open groups. A click on a message of a project this board holds offers that project's Timeline.
- **Text from outside,** a subject or an address, is drawn as text, however odd or long.
- **A message's subject** (the user, Genesis's register Q12, 2026-12-29): the one Sandesh delivered is stored and is what is shown; nothing is looked up by a message's id, and its text is never kept.
- **The project panel folds by itself** when the Timeline opens (F45 *The whole screen*; approved by the user, 2026-12-28), and stands on every other tab as the reader left it there. Opened while on the Timeline, it stays open there, the next time
  too. The two choices are kept apart on this browser. The phone's foot strip is as it was.
- **Completeness.** Sandesh reports without retry, so the view never claims to show every message.

## Acceptance criteria

- **AC1:** each start, report and message of the stretch is one arrow of its kind, between the right lanes, at the right times and in the right direction;
- **AC2:** messages with other projects show from the start, on lanes of their own, and the release's level shows no link of any kind;
- **AC3:** at every level the time indicator's label agrees with the records at that moment; by its handle, by the keys and by its row it lands on the moment asked for, and the row and the line never disagree, during a drag included;
- **AC4:** each mark and link gives its card, and a run and a cycle open and return to the very spot left;
- **AC5:** CR-CRU-329's bar for a busy release still holds;
- **AC6:** with several other projects, each has its lane; the name of one on this board opens its Timeline at the same time, and one known only through Sandesh is no link and says why;
- **AC7:** the project panel is folded on the Timeline and as the reader left it on every other tab, and a choice made on one never changes the other;
- **AC8:** on a tab left open with nothing else reported, a lost agent's lane reads *abandoned* from its last report to now, as wide as on a tab opened fresh at that moment, and the summary says the same length;
- **AC9:** with the mouse or the keyboard's focus on a message, its card gives the subject as Sandesh delivered it and as the board stored it, whole, however odd or long. The board asks Sandesh for nothing. A message without a subject says so. No read and no page holds a message's text.

## Non-goals

- replay (CR-CRU-339); a group for each track (CR-CRU-340); message bodies; the phone and tablet bands.
