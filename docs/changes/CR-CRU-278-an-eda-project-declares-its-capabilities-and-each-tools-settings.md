# CR-CRU-278 — an EDA project declares its capabilities and each tool's settings

**Status:** COMPLETED (shipped 2026-11-30 on develop) · revised after gap analysis and user rulings (2026-11-30)
**Type:** feature
**Priority:** high. It reshapes the `[eda]` declaration before 0.5.0 ships, so no project has to migrate from the
interim shape. CR-CRU-248 (KiCad), CR-CRU-279/280/281 and CR-CRU-249 (ngspice) build on it.
**Depends on:** CR-CRU-245, CR-CRU-277
**Labels:** clients, eda, schema
**Phase:** design
**Design reference:** CR-CRU-243 (the eda vocabulary in the declaration schema: the schema describes what the client
accepts, and nothing more); CR-CRU-245 (`[eda] erc`); CR-CRU-277 (`eda-perfboard`); Model B's PRD D7 and CR-MDB-102 (the
electronics stack); P1's CR-PFC-010

## Context

0.5.0's eda client grew one declaration field or framework per tool: `[eda] erc` for SKiDL (CR-CRU-245), an
`eda-perfboard` target for Perfboard Studio (CR-CRU-277), and CR-CRU-248 was about to add `[eda] kicad_pcb` and
`kicad_sch`. Every gate then runs or warns about every tool, whether the project uses it or not. A perfboard-only
project such as P1 would carry `drc-checked-nothing` on every gate (P1, #1747). Today the reader also ignores, silently,
any `[eda]` key other than `python` and `erc`.

**The user's model (2026-11-30).**

- **Two project families, one simulator.**
  - A **perfboard** project (P1's kind) uses SKiDL for the netlist and its ERC, Perfboard Studio for the layout, LVS,
    DRC, heights and the build guide, and its own pytest and gate-script checks.
  - A project targeting a **custom manufactured PCB** uses the KiCad tool set.
  - Simulation is **ngspice** everywhere.
- **That is why the declaration is capability-based.** Every project declares the same capabilities, and each family
  maps them to its own tools. The vocabulary grows by adding a tool to a capability, never by adding a field per tool.
- **The writer is Model B's.** `modelb-axi init` and `migrate` choose a project's family through an EDA stack
  specialization, and write the capability map and the tool tables from Crucible's installed schema (Model B, #1754,
  #1755).
- **The reading is Crucible's.** The eda client understands the capabilities and configures itself from them: which
  verbs and gate stages run, with which tool and which tool table.

**The three-way.** Model B (#1754): traits name capabilities mapped to tools; a reader refuses a trait it does not know.
P1 (#1752, #1753): settings grouped per tool, a list for every path so a project can hold more than one board; a trait
with nothing declared under it is an error; no trait means no step and no warning; `[eda] python` is required and never
substituted; tools come from the project's venv before PATH (P1's user also has Perfboard Studio as a uv tool).

**Rulings (2026-11-30, after the gap analysis):** one CR at 13 points; the capability map and per-tool tables, any
mismatch refused; the vocabulary holds only what the client honours (`netlist` and `layout` here; `drc = "kicad"` comes
with CR-CRU-248 and `sim = "ngspice"` with CR-CRU-249; Perfboard's own DRC and ERC stay inside the layout's checks);
Perfboard boards as `[[eda.perfboard.boards]]`; `eda-perfboard` kept reserved for the other stacks, with a schema form
naming each retired field's new home; "required" is the verb's; venv-first is the children's `PATH`; closed tables; no
`headless` field; pytest and gate scripts need no capability; an explicit `check` without `netlist` is refused, the gate
skipping the stage silently; the gate stays fail-fast, as every stack's is.

## Scope

### §S1 — the capability map

- `[eda.traits]` maps a capability to its tool. This CR's vocabulary:

  | Capability | Tools |
  |---|---|
  | `netlist` | `skidl` |
  | `layout` | `perfboard` |

- An unknown capability, or a tool its capability does not list, is refused before anything is posted, naming it and
  the vocabulary (`netlist (skidl), layout (perfboard)`).
- `[eda.traits]` is optional: a project with no traits runs its `[targets.*]` entries and nothing else.

### §S2 — what each capability configures in the client

| Capability → tool | Tool table | Client behaviour |
|---|---|---|
| `netlist = "skidl"` | `[eda.skidl] scripts` | `check` runs the scripts (SKiDL ERC, as CR-CRU-245 ran `[eda] erc`); the gate's check stage |
| `layout = "perfboard"` | `[[eda.perfboard.boards]]` | one `module/layout/<document stem>` entry per board, run by the tier verbs, `--entry`, `regression`, the gate's per-entry suites and `--suites` exactly as CR-CRU-277 ran an `eda-perfboard` target |
| no capability | — | no verb step, no gate stage, no warning |

- **`check` without `netlist`:** refused, ok:false, naming `[eda.traits] netlist`. The gate skips the check stage with no
  warning (`check-compiled-nothing` is no longer emitted by eda).
- **A project with no traits and no entries:** the gate is refused as today; the refusal names the eda entries,
  `[eda.traits]` and `--skip-check`.
- **A layout entry** is framework `eda-perfboard` on the board, so its run history continues; its key is
  `module/layout/<stem>`, `<stem>` the document's file name without `.perf`.

### §S3 — the tool tables

- **`[eda.skidl]`:** `scripts`, a list (at least one) of `.py` files, relative to the project dir or absolute, as
  `[eda] erc`'s were.
- **`[[eda.perfboard.boards]]`:** each board has `document` (a `.perf` file), `results` (a directory that may not exist
  yet) and the optional `height_limit_mm` (a number above 0), with the meanings CR-CRU-277 gave them.
- **Agreement:** a trait whose tool table is missing or empty is refused, naming the key to declare; a tool table that no
  trait names is refused, naming the trait to add.
- **Two boards** whose documents share a file name, or a board key that equals a `[targets]` key, are refused, naming
  both.
- **Closed:** `[eda]`, `[eda.traits]`, `[eda.skidl]` and each board refuse a key they do not list, naming the keys they
  accept.

### §S4 — the interpreter and the children's tools

- **"Required" is the verb's.** A verb that spawns the project's interpreter (`test`, the tier verbs, `regression`,
  `pre-merge-gate`, `check`) resolves `--python`, then `$EDA_CRUCIBLE_PYTHON`, then `[eda] python`, and is refused when
  none is given, naming the three. The refusal posts nothing: no run, and on `pre-merge-gate` no outcome milestone (a
  hard stop, user ruling 2026-11-30). The `<project>/.venv/bin/python` fallback is removed: an interpreter is never
  substituted.
- **Venv-first:** when the interpreter sits in a venv (its unresolved directory's parent holds `pyvenv.cfg`), every eda
  child (pytest, gate scripts, SKiDL scripts, the perfboard ingest, the probes) runs with that `bin/` first on `PATH`. A
  non-venv interpreter leaves `PATH` as it is. `--hermetic` keeps it.
- **Headless** stays unconditional for every eda child; there is no field for it.

### §S5 — the retired fields and the schema

- **Retired, refused before anything is posted, naming the new home:**
  - `[eda] erc` → `[eda.skidl] scripts`, with `netlist = "skidl"` in `[eda.traits]`;
  - a `[targets.*]` entry of framework `eda-perfboard` → a `[[eda.perfboard.boards]]` table, with
    `layout = "perfboard"` in `[eda.traits]`.

  0.5.0 is unreleased, so there is no compatibility read.
- **The schema's version goes from 7 to 8**, with the forms this declaration needs, each described in the schema's
  description so Model B's writer can follow it:
  - a sub-table (`[eda.skidl]`), and an array of tables (`[[eda.perfboard.boards]]`), each with its own `fields`;
  - a capability map: closed keys, each with its own tool values;
  - the agreement: a tool table is named by a capability → tool pair;
  - retired fields and frameworks, each naming its new home;
  - closed tables.
- `eda-perfboard` stays in `reserved_frameworks.eda`, so the rust, arduino and maven readers keep skipping it.
- The tier-declaration surface's names list the eda frameworks a `[targets.*]` entry may carry (`eda-pytest`,
  `eda-gate`).

## Acceptance criteria

Every refusal is raised at the declaration read, before any post, and names the file and the field.

- [ ] **AC1 — the capability map.** `netlist = "skidl"` and `layout = "perfboard"` are read; an unknown capability
  (`sim`, `drc`, `foo`) and an unknown tool (`netlist = "kicad"`) are refused naming the vocabulary.
- [ ] **AC2 — the agreement.** `netlist = "skidl"` with no or an empty `[eda.skidl]`, and `layout = "perfboard"` with no
  board, are refused naming the key; `[eda.skidl]` or a board with no trait is refused naming the trait to add.
- [ ] **AC3 — SKiDL under `netlist`.**
  - With `netlist = "skidl"`, `check` and the gate's check stage run `[eda.skidl] scripts` with CR-CRU-245's behaviour
    (a failing ERC fails and files as `skidl`; a clean one files nothing).
  - Without it, an explicit `check` is refused naming `[eda.traits] netlist`, and the gate runs no check stage and emits
    no warning.
- [ ] **AC4 — Perfboard under `layout`.**
  - Two boards declare two entries, `module/layout/<stem>` each: `module` opens two runs; `regression` files one run per
    board; the gate has one row per board; `--entry` and `--suites` select one by key.
  - A stale result fails only its own board's row; CR-CRU-277's seven checks and freshness rules hold through a board
    table.
  - Duplicate document file names, and a board key equal to a `[targets]` key, are refused naming both.
- [ ] **AC5 — closed tables.** An unknown key in `[eda]`, `[eda.traits]`, `[eda.skidl]` or a board is refused naming the
  accepted keys (P1's planned `headless`, `env` and `netlists` among the cases).
- [ ] **AC6 — retired fields.** `[eda] erc`, and a `[targets.*]` entry of framework `eda-perfboard`, are refused naming
  their new home and the trait to add; the rust, arduino and maven readers still skip an `eda-perfboard` entry.
- [ ] **AC7 — the interpreter.** With no `--python`, no `$EDA_CRUCIBLE_PYTHON` and no `[eda] python`, a verb that runs the
  interpreter is refused naming the three, posting nothing (on `pre-merge-gate`, no outcome milestone), even when
  `<project>/.venv/bin/python` exists; `--python` and the variable keep their precedence.
- [ ] **AC8 — venv-first children.** A gate script that resolves a tool present both in the interpreter's venv `bin/` and
  elsewhere on `PATH` gets the venv's; with a non-venv interpreter, `PATH` is unchanged; both hold under `--hermetic`.
- [ ] **AC9 — the schema.** Version 8 describes every form of §S5; the agreement test drives `[eda.traits]`, both tool
  tables, the agreement, the retired fields and the closed tables against the client.
- [ ] **AC10 — the censuses.** The cycle-help census and the step-verb census drive `check` through a declaration with
  `netlist = "skidl"`.
- [ ] **AC11 — docs (reviewed).**
  - README, RUNBOOK and CHANGELOG `[Unreleased]` describe the final declaration: the capability map, the two tool
    tables, the agreement, the closed tables, the interpreter rule and the venv `PATH`. The eda "Added" prose is
    rewritten to the final shape, with no interim `erc` or `eda-perfboard` target left in it.
  - The PRD gains a short paragraph on capability-based stack declarations (the two families, the map, the writer and
    the reader).
  - The code and tests this CR adds carry no CR id literal.

## Estimated size

13 points: the map, the agreement and the closed tables (3), SKiDL and Perfboard under their capabilities across every
eda verb and the gate (5), the interpreter and the venv `PATH` (2), the schema forms, their harness drivers and the docs
(3). The gap analysis judged this tight (15 as three parts); the user ruled one CR.

## Risk

- **The schema forms are new.** Their harness drivers are the largest single cost; a form the harness cannot drive is
  a form the agreement test does not check.
- **Every eda integration test that declares `[eda] erc`, an `eda-perfboard` target or relies on the `.venv` fallback is
  rewritten.**

## Non-goals

- KiCad (`drc = "kicad"`, CR-CRU-248) and ngspice (`sim = "ngspice"`, CR-CRU-249).
- A tool table's environment under `--hermetic` (CR-CRU-279), netlist freshness (CR-CRU-280), tool versions
  (CR-CRU-281).
- Running every gate step before failing (the fleet's gate stays fail-fast).
- Model B's writer (`modelb-axi init`/`migrate`) and each family's defaults, which are Model B's.
- A capability for pytest or gate scripts.

## Close-out (2026-11-30)

Plan 289. Three-way: Model B (#1758) and P1 (#1759) no objection.

- **Process note.** The orchestrator opened this CR while CR-CRU-248's plan 288 was still in flight, against the
  one-CR-per-lane rule and the board's `HOLD`. The first RED 1083 was stopped and its edits discarded, the branch was
  deleted and recreated, and the user allowed the CR to restart as a one-time exception. CR-CRU-282 makes the board
  refuse a second open plan on a lane; Model B's CR-MDB-109 carries the rules into its orchestrator definition.
- **Cycle 1083 (the map, `[eda.skidl]`, `check` under `netlist`, schema v8):** RED `2d554932`; a RED fix `89b80897`
  changed one assertion that matched the word `python` inside a faulty value; GREEN `eeab3d76`, committed by a fresh
  agent after the first escalated.
- **Cycle 1084 (Perfboard boards under `layout`):** RED `54d55623`, GREEN `dbf2ff40`.
- **Cycle 1085 (the interpreter and venv-first `PATH`):** RED `f0fa251a`; the first GREEN escalated that the gate still
  posted its outcome milestone on a missing interpreter; the user ruled the refusal a hard stop that posts nothing
  (spec `681ce632`); GREEN `57f7463a`.
- **Cycle 1086 (censuses and docs):** the RED audit found AC10 already met (no commit); docs `1064d057`.
- **Cycle 1087, VERIFY:** PASS, no must-fix.
- **Cycle 1088, FIX (all findings, user-chosen):** `[eda.perfboard]`'s closure test, a gate-with-`netlist` interpreter
  test, the unreachable refusal branches and `_resolve_python`'s unused parameter removed, the schema's wording for
  `[eda] python`, the board collisions and `[eda.perfboard]`'s closure (`f6629cc2`, `a87754e5`).
- **Pre-merge gate (cycle 1088):** 15,032 passed, 0 failed, in 27m28s (bun 5,198, python unit 3,279, python
  integration 6,555).
- **Not taken:** the gate's other refusals (cannot import pytest) still record their outcome milestone; no census drives a
  perfboard board (beyond AC10).
