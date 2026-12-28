# CR-CRU-340 — the timeline groups its lanes by track

**Status:** FILED 2026-12-28 · the release ruled by the user, 2026-12-28
**Type:** feature
**Depends on:** CR-CRU-338
**Release:** 1.1.0, wave 13
**Points:** 5 (to be looked at again at its gap analysis: the user added many CRs at once, 2026-12-28)
**Design reference:** storyboard F45 (APPROVED 2026-12-28), point 15, its last picture, and its picture *When many CRs run at once*

## Context

Projects with several tracks are in production. CR-CRU-329 gives each role one lane, so a wave or a release of such a project draws every track's RED in
one lane, and the reader can't tell the tracks apart. The board already holds each CR's track.

## Scope

- **For a wave or a release in which more than one track worked, each track is a group of lanes** of its own: its orchestrator, then its roles, with the
  CRs it worked named above them, and its spend against its caps in its label.
- **The first group stands open; each other is summed up in one lane,** with one rising shape for each CR, its cost, its runs and how many failed. The arrow
  beside a track opens or closes it by itself, as many at once as the reader likes, and the choice is kept on this browser.
- **Mainline** stands above the groups. Work on a CR of no track stands in a last group that says so.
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
- **AC6:** every CR is found by its own name or in a joined shape, whose figures are the sums of the CRs it joins, and which parts when clicked or zoomed into.

## Non-goals

- a view across projects; ordering or scheduling tracks; the phone and tablet bands.
