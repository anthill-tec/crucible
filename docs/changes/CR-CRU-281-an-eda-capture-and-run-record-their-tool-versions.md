# CR-CRU-281 — an EDA capture and run record their tool versions

**Status:** PENDING · Pre-review: due — user ruling
**Type:** feature
**Priority:** medium. A newer Perfboard Studio may judge LVS differently from the one that captured the results.
**Depends on:** CR-CRU-278, CR-CRU-280
**Labels:** clients, eda, perfboard, gate-helper
**Phase:** design
**Design reference:** CR-CRU-246 (the capture's provenance); CR-CRU-277 (the ingest)

## Context

P1 (#1753 §5c): the capture records the document's hash, but not the Perfboard Studio or SKiDL version that produced
the results. If the venv's Perfboard Studio is upgraded, the committed results still pass, though the new version's
LVS or DRC may judge the same board differently.

## Scope (to be settled at gap analysis)

- The capture records the Perfboard Studio version (from the MCP server's `initialize` result or the venv's package
  metadata) and, where declared, the SKiDL version.
- The ingest compares the recorded version with the venv's; on a difference it warns, naming both versions and the
  re-capture. **Open:** warning or failure, and whether a run records the versions too.
- The result format's version goes up by one.

## Acceptance criteria

To be written at gap analysis: the versions are recorded; a matching version is silent; a different one warns (or
fails, as ruled), naming both and the re-capture; the docs.

## Estimated size

3 points.

## Non-goals

- A minimum tool version.
