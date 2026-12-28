# CR-CRU-342 — the agent card says what is unknown, and cuts no word

**Status:** FILED 2026-12-28 · from the user's reading of the board, 2026-12-28 · the release ruled by the user, 2026-12-28
**Type:** fix
**Depends on:** CR-CRU-326
**Release:** 1.1.0, wave 13
**Points:** 3
**Design reference:** storyboard F27 (APPROVED 2026-12-19); how the card reads after this CR is drawn and approved before it is built

## Context

The user asked what "unknown" on the orchestrator's card meant. It stood there twice, once for its state and once for its spend, and neither said which. The first was cut to
"unkno…". The same card said the orchestrator had died seven minutes before, while it was at work.

## Scope

- **What is unknown is named:** *state unknown*, *spend unknown*, on the card, in its opened form, and wherever else a bare *unknown* stands for a figure or a state.
- **No word is cut.** On the compact card a word is whole or isn't there, and what gives way first is what matters least. What was left out is in the opened card.
- **An orchestrator with an open session is never shown as died,** however long it is quiet, as its session already isn't abandoned for silence. The card says when it was last heard.
- **A quiet worker** still reads as it does: the board can't tell it from a lost one until something reports for it. Its card says *not heard for 7m* beside *abandoned*, so that the reader
  knows why.

## Acceptance criteria

- **AC1:** no card shows a bare *unknown*;
- **AC2:** at the narrowest pane and at the widest, with the longest ids, roles and models in use, no word on a card is cut;
- **AC3:** an orchestrator with an open session reads as at work or quiet, never as died, on the card, in the count of agents online and in the agents' read;
- **AC4:** the card's order, colours and opened form are otherwise as they were.

## Non-goals

- telling a quiet worker from a lost one (the dispatcher, 1.2.0); the thresholds of liveness; the phone band.
