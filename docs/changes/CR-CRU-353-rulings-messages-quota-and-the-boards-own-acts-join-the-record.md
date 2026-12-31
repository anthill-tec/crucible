# CR-CRU-353 — rulings, messages, quota and the board's own acts join the record

**Status:** FILED 2026-12-29 · step 3 of 6 of the event record · in 1.2.0 whole, by the user (Genesis's register Q10, #3523); its technical rulings are Genesis's (#3511)
**Type:** feature
**Depends on:** CR-CRU-352
**Release:** 1.2.0, wave 14
**Points:** 5, a first guess, to be scored at its gap analysis
**Design reference:** `docs/research/DN-crucible-event-layer.md` §3, §5, and *Ruled by Genesis*; `docs/CONTRACT-dispatcher-and-crucible.md`

## Context

`docs/research/DN-crucible-event-layer.md` says why: what happens in a workflow reaches the board in pieces, by addresses, forms and tables of its own for each, and nothing can be sent twice safely. This is step 3 of six.

## Scope

- **An orchestrator's words, Sandesh's messages and a plan's quota** are written as events by the addresses they have. Sandesh changes nothing.
- **What the board does itself is an event too:** a cycle started or ended, a CR merged, a release shipped.
- **What an agent waits for, when it is blocked:** a person, by the name the project's setup registers for the one its orchestrator answers to; another agent; a gate; a provider's limit. Approved by the user on 2026-12-28 (storyboard F45, *Waiting for a person*;
  DN-crucible-timeline, ruling 13). That a person isn't shown as an owner (2026-12-29) is about the monitoring command alone.
- **What changed since a number:** each object as it is now, once. A cursor names its board. Where it can't be used (a removal's note was cleared, a backup was restored, another board) the answer says why, gives nothing, and gives the number to begin from.

## Acceptance criteria

- **AC1:** a reader that takes the number, reads the overview and asks from the number misses nothing;
- **AC2:** ten changes to one CR come back as one, as it is now;
- **AC3:** each case in which a cursor can't be used is told apart;
- **AC4:** a wait names what it waits for, a person by the registered name, or reads unknown; where no person is registered it says *a person*;
- **AC5:** no message's text and no word of a prompt or an answer is stored.

## Non-goals

Replaying events; keeping anything longer than today (the user, Q11); another database; a word of a prompt, an answer or a message; acting on anything.
