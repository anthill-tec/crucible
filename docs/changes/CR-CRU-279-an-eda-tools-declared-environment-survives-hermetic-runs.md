# CR-CRU-279 — an EDA tool's runs get the environment its tool table declares

**Status:** COMPLETED (shipped 2026-12-01 on develop) · revised after gap analysis and user rulings (2026-11-30)
**Type:** feature
**Priority:** high. P1's SKiDL ERC needs `KICAD8_SYMBOL_DIR`, which it sets per command and never in its shell.
**Depends on:** CR-CRU-278, CR-CRU-248
**Labels:** clients, eda, schema
**Phase:** design
**Design reference:** CR-CRU-278 (the capability map and the tool tables); CR-CRU-248 (`[eda.kicad]`); CR-CRU-270 (the
hermetic run)

## Context

SKiDL resolves KiCad's standard symbols through `KICAD8_SYMBOL_DIR`. P1 runs its ERC as
`env KICAD8_SYMBOL_DIR=/usr/share/kicad/symbols ../.venv/bin/python board.py` (P1's CR-PFC-010 §S2): the variable is set
on that one command and is in no shell's environment. When the eda client runs the script under `check`, the variable
is absent and the ERC fails for an environment reason, hermetic or not.

**What the hermetic wrap does (measured 2026-11-30).** `build_isolated_env` (`clients/_crucible_hermetic.py`) keeps the
caller's environment and removes only the `XDG_*` variables and the operator-registry names, then sets `HOME` to an
empty directory and `DOCKER_HOST` to a socket that does not exist. A variable the caller sets survives the wrap. So the
need is not to protect a variable from the wrap: it is for a project to **declare** the value its tool runs with. A
pass-through of the caller's variables is what the wrap already does, and would find nothing on P1's host.

**Under `--hermetic` the empty `HOME` hides KiCad's global library tables** (`~/.config/kicad/<ver>/sym-lib-table`,
`fp-lib-table`). A declared symbol directory covers SKiDL's search; project-local tables, beside the `.kicad_pro`, remain
the answer for the tables (Model B, #1748).

**Rulings (2026-11-30):** declared values, no pass-through; `[eda.skidl]` and `[eda.kicad]` carry `env`; it applies to the
declaring tool's runs only; a declared value wins over the same name in the caller's environment; values are literal; a
list of protected names is refused.

## Scope

### §S1 — the declaration

- `[eda.skidl]` and `[eda.kicad]` each accept an optional `env`, a table of names to string values:
  `[eda.skidl] env = { KICAD8_SYMBOL_DIR = "/usr/share/kicad/symbols" }`.
- **A name** matches `[A-Za-z_][A-Za-z0-9_]*`. **A value** is a string, read literally: no `~`, no `$VAR`, and no
  resolution against the project dir (a value is not always a path). An empty string is accepted.
- **Refused, at the declaration read, before any post, naming the file, the table, the key and the reason:**
  - `env` that is not a table, a name that does not match the pattern, a value that is not a string;
  - a protected name, which would behave differently with and without `--hermetic` or break the client: `PATH`, `HOME`,
    `DOCKER_HOST`; `XDG_*`, `LD_*`, `PYTHON*`; `CRUCIBLE_*`, `HERMETIC_*`, `EDA_CRUCIBLE_*`; `QT_QPA_PLATFORM`,
    `DISPLAY`, `WAYLAND_DISPLAY`; and the operator-registry names the wrap removes (`SANDESH_PROJECT`,
    `SANDESH_ADDRESS`, `WORKFLOW_ORCHESTRATOR`, `PROJECT_TOKEN`, `PROJECT_STACKS`, `KNOWLEDGE_CATEGORY`).
- `env` does not count toward `[eda.kicad]`'s "at least one of `pcb`/`sch`": a table holding only `env` is still refused
  naming `pcb` and `sch`. `[eda]` itself, the boards and `[eda.traits]` stay closed to `env`.
- **The schema** gains a value form for a map of names to strings (the name pattern, string values, and the protected
  names as patterns), described in the schema's top-level description like every other form; `env` is listed on the
  `skidl` and `kicad` tables; the version goes from 9 to 10.

### §S2 — the runs

- **SKiDL:** every script `check` and the gate's check stage run gets the client's child environment (CR-CRU-278 §S4)
  with `[eda.skidl] env` set over it.
- **kicad-cli:** every run `drc` and the gate's drc stage make gets the same, with `[eda.kicad] env`.
- **A declared value wins** over the same name in the caller's environment.
- **Hermetic or not, the same:** the declared environment is set before the hermetic wrap, which keeps it.
- **No other child gets it:** `eda-pytest` and `eda-gate` targets, the perfboard ingest and the probes run as today. A
  gate script or test that needs the variable sets it itself (the docs say so).

## Acceptance criteria

The tests use a fixture script, not SKiDL: it prints the variables it was given.

- [ ] **AC1 — the value reaches SKiDL's run.** With `[eda.skidl] env = { KICAD8_SYMBOL_DIR = "<dir>" }`, `check` and the
  gate's check stage run the script with that value, with and without `--hermetic`.
- [ ] **AC2 — and kicad-cli's.** With `[eda.kicad] env`, the stub kicad-cli under `drc` and the gate's drc stage sees the
  value, with and without `--hermetic`.
- [ ] **AC3 — the declared value wins** over the same name set in the client's environment.
- [ ] **AC4 — only the declaring tool's runs.** An `eda-gate` script, an `eda-pytest` run and the perfboard ingest of the
  same project do not see a declared value.
- [ ] **AC5 — values are literal.** A value holding `~`, `$HOME` or a relative path reaches the run unchanged; an empty
  string reaches it as empty.
- [ ] **AC6 — refusals.** `env` not a table; a name not matching the pattern (empty, holding `=`, starting with a
  digit); a value that is not a string (a number, a boolean, a table); each protected name or pattern (one case per
  pattern) — each refused before any post, naming the file, the table and the key. `[eda.kicad]` holding only `env`
  is refused naming `pcb` and `sch`.
- [ ] **AC7 — the schema.** Version 10 describes the new form and lists `env` on both tables; the agreement test drives
  valid and wrong `env` values against the client.
- [ ] **AC8 — docs (reviewed).** README, RUNBOOK (the eda declaration, and the hermetic section: declared tool env is set
  before the wrap; under `--hermetic` the global KiCad tables are hidden and belong beside the `.kicad_pro`; an absolute
  path is host-specific) and CHANGELOG (schema version 10). The help and docstrings that say the hermetic wrap "scrubs"
  the environment, or that a script runs "in the caller's environment", are corrected.

## Estimated size

3 points: the reader, the validator and the two call sites (1), the schema form and its harness (1), the tests and the
docs (1).

## Non-goals

- An `env` for `[targets]` entries, for the perfboard ingest, or for every child of a project.
- `[eda.ngspice] env`: CR-CRU-249 adds it with its table, through the same validator.
- Removing the hermetic wrap's `[hermetic] allow_env` or its toolchain copy-back.
- A command-line override of a declared value.
- Model B's writer: a family specialization does not write `env` (its values are host-specific); a project adds it by
  hand.

## Close-out (2026-12-01)

Plan 290. Three-way: Model B no objection (#1819); P1 was offline at the lock and is sent the revision when it
re-registers. The gap analysis found the first spec's premise wrong (the hermetic wrap keeps the caller's environment;
P1 sets the variable per command), so the spec was rewritten around declared values.

- **Cycle 1090 (§S1, §S2):** RED `b11a4b45`; GREEN `83fa0d54`: one validator for `env` on both tables, the values set
  at the SKiDL and kicad-cli calls only, schema version 10 with the `mapping` form. AC1's hermetic leg runs through the
  gate's check stage (`check` takes no `--hermetic`).
- **Cycle 1091 (docs, and a ruled test change):** GREEN 1090 had made `[eda.kicad]`'s empty refusal say `env names no
  file` to satisfy an agreement test that required every listed field; the user ruled the test requires a table's
  `requires.one_of` fields instead. RED `836b19a3`, GREEN `72367e2a` (the text dropped, the `--hermetic` help corrected),
  docs `c259be81`.
- **Cycle 1092, VERIFY:** PASS, no must-fix.
- **Cycle 1093, FIX (all findings, user-chosen):** the `--hermetic` help states what the wrap keeps; a test that the
  client's protected names and the schema's agree (proven against a mutation); the old-wording assertion replaced;
  declared-wins on the plain gate stages and kicad literals under `--hermetic`; wording (`7b3634d1`, `4f556090`).
- **Pre-merge gate (cycle 1093):** 15,435 passed, 0 failed, in 27m38s (bun 5,235, python unit 3,530, python
  integration 6,670).
