# CR-CRU-286 — the go and eda clients' project-meta help says the map is openly readable

**Status:** PENDING · filed from CR-CRU-247's cycle 1 (RED) by the user's standing rule, 2026-12-01
**Type:** fix
**Priority:** medium. A user of the go or eda client is not told that the metadata map is readable by anything that reaches the board, so a secret could be written into it.
**Depends on:** —
**Labels:** clients, go, eda, help
**Design reference:** CR-CRU-247 gap analysis and its cycle-1 RED findings; the shared implementation in `clients/_crucible_project.py`

## Context

`project-meta` reads and writes a project's metadata map, which the board stores and serves. Five clients state the
consequence in their verb help, in one shared sentence:

> "A project's metadata map (a copy of its .env facts). **Readable by anything that reaches the board: non-secret
> facts only.** No flags reads it; `--set KEY=VALUE` / `--unset KEY` write it (requires `--agent`)."

Measured 2026-12-01 on `develop`:

| client | states "Readable by anything … non-secret facts only" |
|---|---|
| bun (`bun-crucible.py:3255-3257`) | yes |
| python (`python-crucible.py:2509-2510`) | yes |
| rust (`rust-crucible.py:3586-3587`) | yes |
| mvn (`mvn-crucible.py:3162-3163`) | yes |
| arduino (`arduino-crucible.py:2246-2248`) | yes |
| **go** | **no** — "A project's metadata map. No flags reads it; --set …" |
| **eda** | **no** — the same shortened form |

The omitted sentence is the only place the user is warned that what they write is **openly readable**. Its absence is
a safety gap, not a wording difference: a user told merely that the map holds "a project's metadata" may reasonably
put a token in it.

Found while CR-CRU-247 widened the suite's closed five-client lists to go and eda — the second real client gap that
widening exposed (the first is CR-CRU-285, go's coverage help). CR-CRU-247 changes no client by its own scope rule,
so this is its own CR, and CR-247's tests exempt go and eda from the affected check with a stated reason until this
ships.

## Scope

- The go and eda clients' `project-meta` help states the openly-readable, non-secret-facts-only sentence, as the
  other five do.
- **Open, for gap analysis:** whether the sentence should come from ONE shared constant in `_crucible_axi.py` or
  `_crucible_project.py` that all seven clients compose, rather than being repeated verbatim in five places. The
  repetition is why two clients could drift; the coverage help (CR-CRU-285) has the same shape of problem, which
  suggests one fix for both.
- **Also for gap analysis:** whether go's and eda's `cmd_status` delegator docstrings have drifted the same way (CR-247's
  RED found them to be one-liners where the other five carry the full form), and whether any other delegated verb
  help has.

## Acceptance criteria

To be written at gap analysis. At minimum: `go-crucible.py` and `eda-crucible.py` state the sentence; the five that
have it keep it unchanged; and CR-CRU-247's exemption for those two clients can be removed.

## Estimated size

1 point, to be confirmed at gap analysis — 2 if the shared-constant refactor is ruled in.

## Non-goals

- Changing what `project-meta` DOES, or what the board stores.
- CR-CRU-247's list widening, which uncovered this.
- CR-CRU-285's coverage help, unless gap analysis rules one shared fix for both.
