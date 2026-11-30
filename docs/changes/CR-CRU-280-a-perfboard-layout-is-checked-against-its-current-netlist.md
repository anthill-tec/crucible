# CR-CRU-280 — a Perfboard layout is checked against its current netlist

**Status:** PENDING · Pre-review: due — 8 points, user rulings, another project's surface
**Type:** feature
**Priority:** high. Without it, P1's LVS can pass against a circuit the project no longer has.
**Depends on:** CR-CRU-278
**Labels:** clients, eda, perfboard, gate-helper
**Phase:** design
**Design reference:** CR-CRU-246 (the capture and its provenance); CR-CRU-277 (the ingest and its freshness); CR-CRU-245
(`check`)

## Context

P1 (#1753 §5b): the `.perf` imports the netlist, and `run_lvs` compares the board with the nets **stored inside the
`.perf`**. If the SKiDL script changes and its `.net` is regenerated but never re-imported, LVS still passes against
the old circuit, and the capture's document hash still matches the unchanged `.perf`. Nothing in the chain notices that
the layout no longer matches the design.

## Scope (to be settled at gap analysis)

- **The netlist is fresh.** For each SKiDL script that declares its netlist (`[eda.skidl] netlists`), `check` confirms
  that the script regenerates the committed `.net` byte for byte (SKiDL output is deterministic with `tag=`); a stale
  committed `.net` fails `check`, naming the file. **Open:** how the regeneration is kept from overwriting the committed
  file (a scratch copy, or a comparison after the run).
- **The layout matches the netlist.** A Perfboard board declares its `netlist`. The capture records the netlist's
  sha256 in its provenance; the ingest fails every check that reads the board's results when the committed `.net` no
  longer matches it, naming the re-import and the re-capture.
- The result format and the schema change accordingly (versions go up by one).

## Acceptance criteria

To be written at gap analysis, with real SKiDL and Perfboard Studio captures: a regenerated-but-not-committed netlist
fails `check`; a netlist changed after the capture fails the layout checks with a message naming the re-import and the
re-capture; a matching netlist passes; the docs.

## Estimated size

8 points.

## Non-goals

- Re-importing the netlist into the `.perf` (a design step, done through Perfboard Studio's MCP).
