# CR-CRU-338 — the timeline shows who handed work to whom, and opens each moment

**Status:** COMPLETED 2027-01-01 · 11 of 11 criteria met; the first review's three faults, four that the real records showed, and the second review's three mended in the fix cycle. Left as they are: a start's arrow lies over part of the report before it, for the mouse; an address in the future opens an empty chart; an agent's id and an event's words aren't isolated from the page's own; one turn of the wheel lost on a very busy machine, perhaps mended with the cards · approved 2026-12-31 (user, at its gap analysis) · FILED 2026-12-28 · split from CR-CRU-329 (user, 2026-12-28)
**Type:** feature
**Depends on:** CR-CRU-329
**Release:** 1.1.0, wave 13
**Points:** 8 (user, 2026-12-31; first 5)
**Pre-review:** none — the user's ruling, 2026-12-16
**Design reference:** storyboard F45 (APPROVED 2026-12-28), points 5, 13, 14, 18 and 19; `docs/research/DN-crucible-agent-activity.md` §7

## Context

CR-CRU-329 draws what each role did along one timeline. This CR adds how the work moved between the lanes, and what each moment holds. The user expects
the messages with other projects to be what is most worth looking at.

## Scope

- **First, a gap left by CR-CRU-329** (its AC4; the user, 2026-12-28, chose to merge it and to mend it here). On a tab that stays open and follows now, an agent that is lost ends at its last report by itself, but the scope's end stays at that report, so the word *abandoned* has no room and the
  summary's length stops growing until the next report of any agent. When the page ends a lost session, the scope's end goes on to now while a session of it is open. It costs one read for each loss at most, and none at a tick. The review: `cr329-1323-verify3-report.md`, S1c.
- **Three faults of the Timeline as it stands** (the user, 2026-12-28):
  - far out, a CR of which no session is on record (332, 337 and 323 on this board) is drawn as the other CRs there are, by the CR's own extent, never run by run; and a lane is never named an orchestrator's with *no session shown* when nothing of it is on show;
  - opening the list of releases never squeezes, moves or covers the summary beside the scope chips;
  - a state's mark never lies over a word, at any zoom.
- **Two more switches,** *agent links*, off at first, and *other projects*, on at first. Neither is offered, nor is any link drawn, at the release's
  level: while any CR on show is drawn as one shape. They come back as they were set as soon as none is.
- **Every link is an arrow that points at who received it.** Its colour and line say its kind: an agent started, solid; its report back to whoever
  started it, dashed; a message, dotted. A key names the kinds on show.
  - **One arrow for each party at the other end from this project,** so a message to two projects is two arrows. A message this project only had in copy is drawn too, and its card says so. Nothing is drawn between two other projects.
  - **Arrows too close to tell apart,** between the same two lanes and of the same kind, are one arrow with their number on it (user, 2026-12-31). Where some went out and some came back, it has a head at each end, each with its own number (user, 2027-01-01, storyboard F45 *links as built*, B). Its card lists what they are, and a click zooms in until they part.
  - **A start is drawn only where a session names who started it,** and a report back only where the session ended with one. A dispatcher that reported no session of its own has its lane, its spend unknown.
- **Other projects.** Each orchestrator of another project that wrote or was written to has a lane, named by its address. A message is an arrow to it, and
  its answer an arrow back. There may be several, each on its own lane.
  - **More than two fold into one lane,** *3 other projects*, at first (user, 2026-12-31): it carries all their arrows. A click, or Enter, opens a lane for each and folds them again; this browser remembers it.
  - **On this board:** the lane's name is a link, marked as one, to that project's Timeline at the same time. A project is known by the Sandesh project and address it has registered here.
  - **Only in Sandesh:** no project here has that address. The name is no link and carries another icon.
  - The mouse on the name, and the keyboard's focus, says which project it is, whether it can be opened, and if not why.
- **Agent links** are the starts and the reports of sessions that name their dispatcher, and the messages between this project's own orchestrators. One whose address isn't the project's registered one (a track's) has a lane named by that address, which is no link; CR-CRU-340 brings it into its track.
- **The time indicator,** the orange line, stands at every level: a CR, a wave, a release, five minutes. It follows the pointer over the chart, and stays where its handle is dragged, or where the keys or its row put it, until Escape or a click on the handle lets it follow the pointer again (user, 2026-12-31); the handle's tooltip says so. Its
  label says the time and the spend in all by then, and what fits the level: for a CR, who was working and on what, what they had spent, what the others were doing; for a wave or a
  release, how many CRs were at work, and which roles, or which tracks, on which.
- **A row under the chart says where the line stands, and moves it.** The two always agree: while the line is dragged the row's day, hour and minute change with it, not only when it is let go.
  Day, hour and minute each have a back and an on arrow, which move the line at once by one of their own. The day is
  a pop-up calendar, the browser's own: a day picked moves the line at once, at the same hour and minute, and no day before the first record or after today can be picked. A
  number typed takes effect on Enter or on leaving its box. A moment off the screen brings the view to it, at the same zoom. Days and hours are the project's time zone's; of an hour that comes twice the line takes the first, and of one that doesn't come, the next that does.
- **A tick of a drag, and of the left and right keys,** is the smallest round step the screen can show at that zoom: 1 second at five minutes, 10 seconds at a CR of 40 minutes, 1 minute
  at a wave of five hours, 15 minutes at a release of nine days, 1 hour at one of a month.
- **A card under the cursor,** and under the keyboard's focus, on a message (its subject, who it went to, when, when it was answered), a run, an event, a
  session and a link (what it was, whose, when, how it ended). It never claims a message's text, which the board isn't given. Under the pointer the card shows and the line's label gives way.
  The timeline's read gives with each message the one it answers and when it was first answered, whether or not that lies in the stretch.
- **Events are icons on one line** (the user, 2027-01-01, from the live page, where the rulings' words stood some 40 lines high). Above an orchestrator's lane its rulings, gates and other events stand on a single line, each as an icon alone, with no words beside it. **Each kind has its own icon** (the user, 2027-01-01, storyboard F45 *links as built*): gate failed, question asked, ruling, decision, gate passed, note, and one for any other word, since a type is the reporter's own; its shape tells it
  without its colour, and the key names those on show. Those too close to tell apart are one icon with their number, the first among them in that order. A click on an icon, or Enter, opens its card with the words whole, and it stays until Escape, a click elsewhere or another icon; the pointer and the focus show the same card for as long as they are there. This replaces the words beside the
  flags in F45's picture.
- **Every card looks as the orange line's label does** (the user, 2027-01-01): dark ground, a thin orange border, the first line orange, the rest dim.
- **A click on a run** opens it in Runs with its cycle, and one on a cycle's name opens it in Workflow. *← timeline*, and the browser's Back, return to
  the same time, zoom, switches and open groups. A click on a message of a project this board holds offers that project's Timeline.
  Such an address holds the stretch on show, so it opens at the same time there, with no scope lit, and can be kept or sent on.
- **Text from outside,** a subject or an address, is drawn as text, however odd or long.
- **A message's subject** (the user, Genesis's register Q12, 2026-12-29): the one Sandesh delivered is stored and is what is shown; nothing is looked up by a message's id, and its text is never kept.
- **The project panel folds by itself** when the Timeline opens (F45 *The whole screen*; approved by the user, 2026-12-28), and stands on every other tab as the reader left it there. Opened while on the Timeline, it stays open there, the next time
  too. The two choices are kept apart on this browser. The phone's foot strip is as it was.
- **Completeness.** Sandesh reports without retry, so the view never claims to show every message.

## Acceptance criteria

- **AC1:** each start, report and message of the stretch is an arrow of its kind for each party it links with this project, between the right lanes, at the right times and in the right direction, or is counted in the number on a joined arrow; no two arrows that can't be told apart are drawn apart;
- **AC2:** messages with other projects show from the start, on lanes of their own, and the release's level shows no link of any kind;
- **AC3:** at every level the time indicator's label agrees with the records at that moment; by its handle, by the keys and by its row it lands on the moment asked for, and the row and the line never disagree, during a drag included;
- **AC4:** each mark and link gives its card, and a run and a cycle open and return to the very spot left;
- **AC5:** CR-CRU-329's bar for a busy release still holds;
- **AC6:** with several other projects, each has its lane, once more than two are unfolded, and the choice is kept; the name of one on this board opens its Timeline at the same time, and one known only through Sandesh is no link and says why;
- **AC7:** the project panel is folded on the Timeline and as the reader left it on every other tab, and a choice made on one never changes the other;
- **AC8:** on a tab left open with nothing else reported, a lost agent's lane reads *abandoned* from its last report to now, as wide as on a tab opened fresh at that moment, and the summary says the same length;
- **AC9:** with the mouse or the keyboard's focus on a message, its card gives the subject as Sandesh delivered it and as the board stored it, whole, however odd or long. The board asks Sandesh for nothing. No read and no page holds a message's text;
- **AC10:** far out, a CR without sessions is drawn by its extent like its neighbours, no lane stands for nothing, the open release list leaves the summary as it was, and no state's mark covers a word at any zoom;
- **AC11:** with events on, at every zoom and however many there are, each orchestrator's lane is one line of icons higher than with them off and no more; no event is lost from the count; and a click or Enter on an icon gives each event's kind and words whole.

## Non-goals

- replay (CR-CRU-339); a group for each track (CR-CRU-340); message bodies; the phone and tablet bands.
