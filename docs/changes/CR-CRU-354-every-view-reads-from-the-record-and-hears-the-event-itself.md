# CR-CRU-354 — every view reads from the record, and hears the event itself

**Status:** FILED 2026-12-29 · step 4 of 6 of the event record · in 1.2.0 whole, by the user (Genesis's register Q10, #3523); its technical rulings are Genesis's (#3511)
**Type:** feature
**Depends on:** CR-CRU-353
**Release:** 1.2.0, wave 14
**Points:** 8, a first guess, to be scored at its gap analysis
**Design reference:** `docs/research/DN-crucible-event-layer.md` §3 (views), §7, §9, and *Ruled by Genesis*; `docs/CONTRACT-dispatcher-and-crucible.md`

## Context

`docs/research/DN-crucible-event-layer.md` says why: what happens in a workflow reaches the board in pieces, by addresses, forms and tables of its own for each, and nothing can be sent twice safely. This is step 4 of six.

## Scope

- **The Timeline, the agent card, Workflow, the Indices and the home page** read what is built from the record.
- **The live stream carries the event,** so that a page adds it without reading everything again. A page that was away asks for what came after the last one it has.
- **What nothing reads any longer goes,** after the views have been shown to be equal.

## Acceptance criteria

- **AC1:** every page looks and counts as before, on a copy of a real board and on the busy release;
- **AC2:** an event on the board is on every open page with no full read;
- **AC3:** a page that was away for a minute, an hour and a day shows what one opened fresh shows;
- **AC4:** the busy release holds the 250 ms;
- **AC5:** each figure has one source, and none is worked out in two places..

## Non-goals

Replaying events; keeping anything longer than today (the user, Q11); another database; a word of a prompt, an answer or a message; acting on anything.
