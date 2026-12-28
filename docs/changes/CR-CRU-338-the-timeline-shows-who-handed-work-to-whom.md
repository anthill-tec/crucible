# CR-CRU-338 — the timeline shows who handed work to whom, and opens each moment

**Status:** FILED 2026-12-28 · split from CR-CRU-329 (user, 2026-12-28)
**Type:** feature
**Depends on:** CR-CRU-329
**Release:** 1.1.0, wave 13
**Points:** 5
**Design reference:** storyboard F32 (APPROVED 2026-12-19); `docs/research/DN-crucible-agent-activity.md` §7

## Context

CR-CRU-329 draws what each role did along one timeline. Without the edges between the lanes a reader sees who worked, but not how the work moved.

## Scope

- **Curves between lanes,** coloured by the sender: a dispatch solid, a report dashed, a message dotted.
  - A dispatch and a report are the start and the end of a session that names its dispatcher.
  - A message names no CR: every message of the stretch on show is drawn.
- **An external lane** for each other project's orchestrator that wrote or was written to.
- **The scrub.** Hover moves a line along the axis, and its label says who was doing what at that moment and what had been spent.
- **A click opens the moment's detail:** the session, the run, the event, or the message's subject, ids and Sandesh project. A message of another
  project links to that project's Timeline when this board holds it.
- **Text from outside,** a subject or an address, is drawn as text, however odd or long.
- **By keyboard** the scrub moves and every mark and curve opens.
- **Completeness.** Sandesh reports without retry, so the view never claims to show every message.

## Acceptance criteria

- **AC1:** each dispatch, report and message of the stretch is one curve of its kind between the right lanes at the right times;
- **AC2:** a message to or from another project is drawn to that project's external lane;
- **AC3:** the scrub's label agrees with the records at that moment, by pointer and by keyboard;
- **AC4:** every mark and curve opens its own detail, and a session, a run and a held project can be reached from it;
- **AC5:** CR-CRU-329's bar for a busy release still holds with the curves drawn.

## Non-goals

- replay (CR-CRU-339); message bodies; the phone and tablet bands.
