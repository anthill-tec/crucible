# CR-CRU-283 — a Perfboard capture compares the components a netlist names, and a stale gate wheel is named as such

**Status:** PENDING · filed from CR-CRU-280's VERIFY (cycle 1098, notes N3 and N4) by the user, 2026-12-01
**Type:** feature
**Priority:** medium.
**Depends on:** CR-CRU-280
**Labels:** clients, eda, perfboard, gate-helper
**Phase:** design
**Design reference:** CR-CRU-280 (the capture's import compare, format `/2`, the gate-wheel probe)

## Context

CR-CRU-280 proves a Perfboard layout matches its netlist by importing the `.net` into the open, unsaved document and
comparing Perfboard Studio's nets before and after (its ruling F5). VERIFY (cycle 1098) noted two gaps the ruled spec
leaves:

- **N3 — components are not compared.** `_compare_nets` compares nets only. A netlist that changes a part's value, or adds
  a part on no net (the fixture `led_board-changed-circuit.net`), records `matches: true` once re-captured; the import's
  own `missing_components`/`suggested_parts` answer is ignored. LVS then passes against a board that lacks a part the
  design now has, or carries a part of the wrong value.
- **N4 — a stale gate wheel is mis-named.** The client's probe refuses a gate wheel that reads only `/1` when a board
  declares `netlist`. A board without `netlist`, run with such a wheel over a committed `/2` capture, fails with "states
  format /2, not /1; re-capture" — advice that does not fix it; the fix is to upgrade the wheel.

## Scope (to be settled at gap analysis)

- **Components.** The capture also compares the document's components with the netlist's (references, values, and
  whatever the import reports as missing or suggested), records it in `netlist_import.json`, and the ingest fails
  `lvs-matches-schematic` on a component mismatch, naming the parts. **Open:** what Perfboard Studio's import and
  `list_components` expose to compare, and whether a value change is a mismatch.
- **The wheel.** The probe refuses a gate wheel older than the client for every perfboard board, not only one declaring
  `netlist`; or the ingest names the wheel when a capture's format is newer than it reads. **Open:** which.

## Acceptance criteria

To be written at gap analysis.

## Estimated size

3 points, to be confirmed at gap analysis.

## Non-goals

- LVS itself (Perfboard Studio's).
