# CR-CRU-356 — every client speaks the record, and agents that talk to each other are seen

**Status:** FILED 2026-12-29 · step 6 of 6 of the event record · in 1.2.0 whole, by the user (Genesis's register Q10, #3523); its technical rulings are Genesis's (#3511)
**Type:** feature
**Depends on:** CR-CRU-352, CR-CRU-353, CR-CRU-355
**Release:** 1.2.0, wave 14
**Points:** 5, a first guess, to be scored at its gap analysis
**Design reference:** `docs/research/DN-crucible-event-layer.md` §5 (agents.exchanged), §11 (6), and *Ruled by Genesis*; `docs/CONTRACT-dispatcher-and-crucible.md`

## Context

`docs/research/DN-crucible-event-layer.md` says why: what happens in a workflow reaches the board in pieces, by addresses, forms and tables of its own for each, and nothing can be sent twice safely. This is step 6 of six.

## Scope

- **Every command that reports** takes an id, a time and a session, and many reports in one call. Their names and meanings stay.
- **One command more** tells that one agent asked another, and what for: never what was said. The Timeline draws it as a link.
- **The contract** is brought from *proposed* to what is built (§3, §7), and its eight cases run with the stand-in dispatcher.

## Acceptance criteria

- **AC1:** case 8 of the contract: a coder asks its reviewer and is answered, and two links stand, one each way, between the right agents;
- **AC2:** the contract's eight cases pass on all seven clients;
- **AC3:** a dispatcher written to the contract of 1.1.0 works without a change;
- **AC4:** the examples are made from real calls..

## Non-goals

Replaying events; keeping anything longer than today (the user, Q11); another database; a word of a prompt, an answer or a message; acting on anything.
