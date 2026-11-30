# CR-CRU-279 — an EDA tool's declared environment survives a hermetic run

**Status:** PENDING · Pre-review: due — user ruling, another project's surface
**Type:** feature
**Priority:** high. P1's SKiDL ERC needs it under `--hermetic`.
**Depends on:** CR-CRU-278
**Labels:** clients, eda, hermetic
**Phase:** design
**Design reference:** CR-CRU-270 (a run can be hermetic behind a tripwire); CR-CRU-278 (the tool tables)

## Context

SKiDL resolves KiCad's standard symbols only through `KICAD8_SYMBOL_DIR` (P1, #1753 §5a: `env
KICAD8_SYMBOL_DIR=/usr/share/kicad/symbols ../.venv/bin/python board.py`). The hermetic wrap gives a run an empty
`$HOME` and scrubs `XDG_*` and the rest of the caller's environment, so under `pre-merge-gate --hermetic` P1's ERC
would fail for an environment reason, not a design one. KiCad's own library tables are affected the same way (Model B,
#1748), which Model B answers by telling KiCad projects to keep their tables project-local.

## Scope (to be settled at gap analysis)

- A tool table declares the environment its tool runs with, for example
  `[eda.skidl] env = { KICAD8_SYMBOL_DIR = "/usr/share/kicad/symbols" }`. **Open:** declared values, or a passthrough
  list of names copied from the caller.
- The declared environment is set on the tool's runs, hermetic or not, and the hermetic wrap keeps it.
- The schema describes the field; its version goes up by one.
- **Open:** whether a protected name (`PATH`, `HOME`, `LD_*`, `PYTHON*`, `CRUCIBLE_*`) is refused.

## Acceptance criteria

To be written at gap analysis: the declared environment reaches the tool's run with and without `--hermetic`; the
rest of the caller's environment stays scrubbed; a protected name is refused (if ruled); the schema and the docs.

## Estimated size

3 points.

## Non-goals

- A general environment field for every stack.
