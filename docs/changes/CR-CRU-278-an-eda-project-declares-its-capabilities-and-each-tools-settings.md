# CR-CRU-278 — an EDA project declares its capabilities and each tool's settings

**Status:** PENDING · Pre-review: due — 13 points (likely split at gap analysis), user rulings, another project's surface
**Type:** feature
**Priority:** high. It reshapes the `[eda]` declaration before 0.5.0 ships, so no project has to migrate from the
interim shape. CR-CRU-248 (KiCad), CR-CRU-279/280/281 and CR-CRU-249 (ngspice) build on it.
**Depends on:** CR-CRU-245, CR-CRU-277
**Labels:** clients, eda, schema
**Phase:** design
**Design reference:** CR-CRU-243 (the eda vocabulary in the declaration schema); CR-CRU-245 (`[eda] erc`); CR-CRU-277
(`eda-perfboard`); Model B's PRD D7 and CR-MDB-102 (the electronics stack); P1's CR-PFC-010

## Context

0.5.0's eda client grew one declaration field or framework per tool: `[eda] erc` for SKiDL (CR-CRU-245), an
`eda-perfboard` target for Perfboard Studio (CR-CRU-277), and CR-CRU-248 was about to add `[eda] kicad_pcb` and
`kicad_sch`. Every gate then runs or warns about every tool, whether the project uses it or not. A perfboard-only
project such as P1 would carry `drc-checked-nothing` on every gate (P1, #1747).

**The three-way (2026-11-30):**

- **The user (Model B #1754, Model B PRD D7 and CR-MDB-102):** traits name **capabilities**, each mapped to the tool
  that provides it: `netlist = "skidl"`, `layout = "perfboard"`, `drc = "kicad"` or `"perfboard"`, `sim = "ngspice"`.
  A reader refuses a trait it does not know, naming it and the schema's vocabulary. `modelb-axi init` (by detection under
  `--yes`, or by asking) and `modelb-axi migrate`/`agents` write the traits from the installed schema; the table and
  key names are Crucible's.
- **P1 (#1752, #1753):**
  - Tool settings are grouped per tool (`[eda.skidl]`, `[[eda.perfboard.boards]]`, `[eda.kicad]`, `[eda.ngspice]`),
    every path list allowing more than one board.
  - A trait with nothing declared under it is an **error**, naming the missing key; no trait means no step and no
    warning.
  - `[eda] python` is required; every tool resolves from the project's venv before PATH (P1's user also has Perfboard
    Studio as a uv tool, which a gate must never pick up silently); headless by default.
  - P1 uses KiCad's symbol library through SKiDL without being a KiCad project: `drc = "kicad"` means "runs kicad-cli on
    KiCad design files", never "KiCad is installed".
- **The user (2026-11-30): two project families, one simulator.**
  - A **perfboard** project (P1's kind) uses the tools and approach P1 uses: SKiDL for the netlist and its ERC,
    Perfboard Studio for the layout, LVS, DRC, heights and the build guide, its own pytest and gate-script checks.
  - A project targeting a **custom manufactured PCB** uses the KiCad tool set (`kicad-cli` ERC and DRC, KiCad design
    files).
  - Simulation is **ngspice** everywhere.

  This is why the declaration is capability-based (user, 2026-11-30): every project declares the same capabilities, and
  each family maps them to its own tools. A perfboard project maps `netlist = "skidl"`, `layout = "perfboard"`; a PCB
  project maps `drc = "kicad"` and its KiCad tools; either maps `sim = "ngspice"`. The vocabulary grows by adding a
  tool to a capability, never by adding a field per tool.
- **The writer (user, 2026-11-30):** Model B's `init` and `migrate` decide what they write into `crucible.toml` from an
  EDA **stack specialization** (the project's family): a perfboard specialization writes the perfboard family's map
  and tool tables, a PCB specialization the KiCad family's, either adding `sim = "ngspice"`. Crucible owns the
  vocabulary and the schema that describes it; Model B owns which family a project is and the defaults it writes.
- **The reading is Crucible's (user, 2026-11-30).** The eda client is what understands the capabilities: it reads
  `[eda.traits]` and configures itself from it, choosing which verbs and gate steps run, with which tool and which tool
  table, so that neither the project nor Model B's writer encodes client behaviour beyond the map and the tables.
- **User rulings (2026-11-30):**
  - the capability map **and** per-tool tables, the reader refusing any mismatch between them;
  - this restructure is its own CR, before CR-CRU-248;
  - venv-first tool resolution and a required `[eda] python` are folded in;
  - the gate stays fail-fast, as every stack's is (P1's run-every-step request is answered as such).

## Scope (to be settled at gap analysis)

### §S1 — the capability map

- `[eda.traits]` maps a capability to its tool. The vocabulary is the schema's: `netlist` → `skidl`; `layout` →
  `perfboard`; `drc` → `kicad` or `perfboard`; `sim` → `ngspice`.
- An unknown capability, an unknown tool, or a tool its capability does not allow, is refused, naming it and the
  vocabulary.
- **Open:** the exact capability set and each capability's tools for the two families (for example whether a PCB
  project's `netlist` and `layout` map to `kicad`); what `drc = "perfboard"` does when `layout = "perfboard"` already runs Perfboard's DRC check in the layout
  ingest; whether `pytest`/gate scripts need a capability (P1: they work within the `[targets.*]` entries, so likely
  not).

### §S1b — what each capability configures in the client

The client derives its whole EDA behaviour from the map (the table below is the gap analysis's to complete):

| Capability → tool | Client behaviour |
|---|---|
| `netlist = "skidl"` | `check` runs `[eda.skidl] scripts` (SKiDL ERC); the gate's check stage |
| `layout = "perfboard"` | the Perfboard capture and ingest from `[eda.perfboard]`; its checks on their tier |
| `drc = "kicad"` | `drc` runs kicad-cli on `[eda.kicad]` (CR-CRU-248); the gate's drc stage |
| `sim = "ngspice"` | `sim` runs `[eda.ngspice]` decks (CR-CRU-249) |
| no capability | no verb step, no gate stage, no warning |

A verb whose capability is absent answers that the project declares no such capability, naming the trait to add.

### §S2 — the tool tables

- `[eda.skidl] scripts` replaces `[eda] erc`; `check` runs it when `netlist = "skidl"`.
- The Perfboard settings move under the perfboard tool (`[[eda.perfboard.boards]]` with `document`, `results`,
  `height_limit_mm`), or stay an `eda-perfboard` target gated by `layout = "perfboard"`. **Open**, with the tier each
  board's checks file under.
- A trait whose tool table is missing or empty is refused, naming the key; a tool table no trait names is refused,
  naming the trait to add.
- No trait: no step, no warning.

### §S3 — the interpreter and the tools

- `[eda] python` is required whenever an eda verb needs an interpreter; a missing one is refused, never substituted.
  `--python` and `$EDA_CRUCIBLE_PYTHON` keep their precedence. **Open:** whether "required" is the declaration's or the
  verb's.
- A tool (`perfboard-studio-mcp`, `kicad-cli`, `ngspice`) resolves from the interpreter's venv `bin/` first, then PATH.
- Headless (`QT_QPA_PLATFORM=offscreen`, no `DISPLAY`/`WAYLAND_DISPLAY`) stays the default for every eda child.

### §S4 — the schema and the writer

- The declaration schema's version goes up by one, describing `[eda.traits]`, its vocabulary, each tool table and
  the agreement rule, so that Model B's writer can follow it.
- `[eda] erc` and the interim perfboard fields are refused with a message naming their new home (0.5.0 is unreleased,
  so there is no compatibility read).

## Acceptance criteria

To be written at gap analysis. They will cover: the map's vocabulary and refusals; each tool table and the agreement
refusals; `check` and the layout step gated by their traits, with no step and no warning without them; the interim
fields refused naming their new home; `[eda] python` required; venv-first resolution; the schema and its agreement
test; README, RUNBOOK and CHANGELOG.

## Estimated size

13 points as filed: the map and the agreement (3), moving SKiDL and Perfboard under their tools across every eda verb
and the gate (5), python and tool resolution (2), the schema, its harness and the docs (3). Likely split at gap analysis.

## Non-goals

- KiCad (CR-CRU-248), ngspice (CR-CRU-249).
- A tool table's environment under `--hermetic` (CR-CRU-279), netlist freshness (CR-CRU-280), tool versions (CR-CRU-281).
- Running every gate step before failing (the fleet's gate stays fail-fast).
- Model B's writer (`modelb-axi init`/`migrate`), which follows the schema.
