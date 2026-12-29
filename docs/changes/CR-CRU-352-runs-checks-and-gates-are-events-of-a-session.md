# CR-CRU-352 — runs, checks and gates are events of a session

**Status:** FILED 2026-12-29 · step 2 of 6 of the event record · in 1.2.0 whole, by the user (Genesis's register Q10, #3523); its technical rulings are Genesis's (#3511)
**Type:** feature
**Depends on:** CR-CRU-351
**Release:** 1.2.0, wave 14
**Points:** 8, a first guess, to be scored at its gap analysis
**Design reference:** `docs/research/DN-crucible-event-layer.md` §4, §5 (runs, checks, gates), and *Ruled by Genesis*; `docs/CONTRACT-dispatcher-and-crucible.md`

## Context

`docs/research/DN-crucible-event-layer.md` says why: what happens in a workflow reaches the board in pieces, by addresses, forms and tables of its own for each, and nothing can be sent twice safely. This is step 2 of six.

## Scope

- **A run, a check and a gate are events,** each with its session where it has one, and its report as today, in any form the board's codecs read.
- **`auto-ingest` and the running commands** take the caller's id for a report and the session's id.
- **An event that comes before its session's start** is kept, and joined when the start comes.
- **One writer for a run stays the rule** of the contract (§4, 9): the record makes a repeat harmless, not a second writer.

## Acceptance criteria

- **AC1:** a run sent again with its id counts once, in the totals, the History and the indices;
- **AC2:** a run names its session, and its lane and cost follow it;
- **AC3:** a run that comes before its session joins it;
- **AC4:** every read of runs, checks and gates gives the same as before, on a copy of a real board;
- **AC5:** the largest report a project has filed takes no longer than before..

## Non-goals

Replaying events; keeping anything longer than today (the user, Q11); another database; a word of a prompt, an answer or a message; acting on anything.
