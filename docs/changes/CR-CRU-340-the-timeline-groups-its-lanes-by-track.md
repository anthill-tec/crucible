# CR-CRU-340 — the timeline groups its lanes by track

**Status:** FILED 2026-12-28 · the release ruled by the user, 2026-12-28
**Type:** feature
**Depends on:** CR-CRU-338
**Release:** 1.1.0, wave 13
**Points:** 5 (to be looked at again at its gap analysis: the user added many CRs at once, and the SCRUM lane, 2026-12-28)
**Design reference:** storyboard F45 (APPROVED 2026-12-28), point 15, its last picture, and its picture *When many CRs run at once*

## Context

Projects with several tracks are in production. CR-CRU-329 gives each role one lane, so a wave or a release of such a project draws every track's RED in
one lane, and the reader can't tell the tracks apart. The board already holds each CR's track.

## Scope

- **For a wave or a release in which more than one track worked, each track is a group of lanes** of its own: its orchestrator, then its roles, with the
  CRs it worked named above them, and its spend against its caps in its label.
- **The first group stands open; each other is summed up in one lane,** with one rising shape for each CR, its cost, its runs and how many failed. The arrow
  beside a track opens or closes it by itself, as many at once as the reader likes, and the choice is kept on this browser.
- **SCRUM, a swim lane at the top** (F45 *SCRUM, a swim lane for design and control*; approved by the user, 2026-12-28): it holds the orchestrators, Mainline first and then a track's own, with the lanes of the other projects they write to. Their
  design and planning, sessions counted against no CR or against a CR before it has a plan, are drawn in slate; their control, sessions of a CR's cycle, in green. It opens and closes as a track does, and summed up it is one line with one shape for
  each wave. The SCRUM chore, its tasks, the person's lane and the waits by kind come in 1.2.0.
  - **For one CR** (F45 *The SCRUM lane when one CR is on show*; approved by the user, 2026-12-28) it is narrowed to that CR: what its orchestrators did for it is filled, and its cost and messages are that CR's alone. A time in which one was busy with
    something else is a dotted box that says *other work* and names it, so that it is not taken for idleness; a click goes there.
- **Mainline** stands in it, above the groups. Work on a CR of no track stands in a last group that says so.
- **For one CR** there are no groups: its track's orchestrator stands beside Mainline.
- **Links** end at the lane they name, or at the summed-up lane of a closed group.
- **Many CRs at once in one lane, at a wave's or a release's level:** up to three each take a row of the lane and a line for their name. More than three at once, or CRs too close to tell
  apart, join into one shape named by their number, *7 CRs*, with their cost, their runs and how many failed added up. A click on it, or zooming in, parts it into its CRs. Each merge
  keeps its own line.
- A project of one orchestrator, or a stretch in which one track worked, looks as it did, but for CRs worked at once.

## Acceptance criteria

- **AC1:** each session, run and event stands in the group of the track that did it, in the right role's lane, and nothing is lost or said twice;
- **AC2:** a group opens and closes by itself, by pointer and by keyboard, says which it is, and stays as it was left;
- **AC3:** a closed group's figures are the sums of the lanes it closes;
- **AC4:** CR-CRU-329's bar holds for a busy release of several tracks;
- **AC5:** a project of one orchestrator reads and looks as it did before this CR, but for CRs worked at once;
- **AC6:** every CR is found by its own name or in a joined shape, whose figures are the sums of the CRs it joins, and which parts when clicked or zoomed into;
- **AC7:** the SCRUM lane holds every orchestrator's work of the stretch once, design and control apart, and their sums agree with the indices; for one CR, only that CR's work is filled, and other work is named as such.

## Non-goals

- a view across projects; ordering or scheduling tracks; the phone and tablet bands.
