# CR-CRU-280 — a Perfboard layout is checked against its current netlist

**Status:** COMPLETED (shipped 2026-12-01 on develop) · revised after gap analysis and user rulings (2026-12-01)
**Type:** feature
**Priority:** high. Without it, P1's LVS can pass against a circuit the project no longer has.
**Depends on:** CR-CRU-278, CR-CRU-279
**Labels:** clients, eda, perfboard, gate-helper, schema
**Phase:** design
**Design reference:** CR-CRU-246 (the capture and its provenance); CR-CRU-277 (the ingest, its seven checks and their
freshness); CR-CRU-245 and CR-CRU-278 (`check` and `[eda.skidl]`)

## Context

P1 (#1753 §5b): the `.perf` imports the netlist, and `run_lvs` compares the board with the nets **stored inside the
`.perf`**. If the SKiDL script changes and its `.net` is regenerated but never re-imported, LVS still passes against the
old circuit, and the capture's document hash still matches the unchanged `.perf`.

**Measured by the orchestrator (2026-12-01):**

- **SKiDL 3.0.0's netlist is not stable byte for byte.** Its header holds `(date "MM/DD/YYYY HH:MM AM")` at minute
  resolution; each component carries `(field (name "SKiDL Line") "board.py:6")`, which an unrelated edit moves; `source`
  names the script. Two runs in the same minute are identical; `tstamps` are stable when parts carry `tag=`.
- **`check` already rewrites the committed `.net`.** It runs each script in its own directory, and P1's script writes its
  `.net` (and `.erc`, `.log`) beside itself.
- **Perfboard Studio 0.23.0:** `import_netlist(path)` is an MCP tool. It replaces the open document's nets wholesale,
  leaving placement and routing alone, and renumbers some parts' pins to the part's own numbering (KiCad's LED, a generic
  EBC transistor). The `.perf` keeps the nets, never their source file. `get_nets()` answers the document's nets as
  `{name, pins: ["REF.PIN", …], …}`. Nets can also be drawn by hand, with no `.net`.

**What this means:** a sha256 of the raw `.net` would fail a healthy board after any `check` run (the date line), and a
digest alone still misses "regenerated, not re-imported, then re-captured" (the digest matches the new `.net`; the
`.perf` still holds the old nets).

**Rulings (2026-12-01):** one CR at 13 points; netlists are compared semantically, never as bytes; `check` reads the
committed netlist, runs in place, and restores it when equal; the capture proves the `.perf`'s nets match the `.net` by
importing it into the open, unsaved document and comparing Perfboard Studio's own nets before and after; a changed digest
fails all seven checks, and a net mismatch fails `lvs-matches-schematic`; result format `/2`, and every `/1` capture is
re-captured; a board's `netlist` is optional; a targeted probe refuses an older `crucible_gate`.

## Scope

### §S1 — the canonical netlist

- A stdlib reader of a KiCad netlist (the s-expression `export`) reduces it to its **canonical form**:
  - components: `ref`, `value`, `footprint`, and `libsource` lib/part;
  - nets: name → the set of `REF.PIN`.
  - `date`, `source`, `tool`, fields (`SKiDL Line` among them), `tstamps` and `sheet` are ignored.
- **The digest** is the sha256 of the canonical form, serialised in a fixed order.
- The reader lives once in `crucible_gate` (for the capture and the ingest) and once in the eda client (for `check`, which
  must not depend on the gate wheel); a test holds the two to the same canonical form and digest on every fixture
  netlist.
- A text the reader cannot parse is reported as such, naming the file.

### §S2 — `check` confirms each declared netlist is fresh

- `[eda.skidl] netlists` (optional) lists the `.net` files the project's scripts write: a non-empty list of existing
  `.net` files, relative to the project dir or absolute.
- `check` (and the gate's check stage) reads each declared netlist's bytes before running the scripts, runs every script
  in place as today, then compares each declared netlist's canonical form with the one it read:
  - **equal:** it writes the read bytes back, so a `check` leaves no date-only change in the working tree;
  - **different:** it fails, naming the netlist and saying the script now produces a different circuit than the one
    committed; the regenerated file stays, as the change to commit;
  - **not rewritten by any script** (its modification time and inode unchanged): it fails, naming the netlist and
    `[eda.skidl] scripts`.
- A failing netlist is filed with the ERC's compile run as a `skidl` message-only error naming the file (no new format).
- Under `--hermetic` (the gate's check stage) the same holds.

### §S3 — the capture proves the layout matches the netlist

- A board in `[[eda.perfboard.boards]]` gains an optional `netlist`, an existing `.net` file. A board without one (nets
  drawn by hand) keeps today's checks only.
- `python -m crucible_gate.perfboard capture <document> <results> [--netlist <net>]`: with `--netlist`, after the five
  results are captured, the capture:
  1. calls `get_nets()` (the document's nets);
  2. calls `import_netlist(<net>)` on the open document;
  3. calls `get_nets()` again;
  4. compares the two answers as sets of (net name → set of `REF.PIN`);
  5. never saves the document.

  It writes the comparison as a sixth file, `netlist_import.json` (`{"matches": bool, "missing": […], "extra": […],
  "changed": […]}` in the result format), and records `netlist` (the project-relative path) and `netlist_digest` (§S1)
  in every file's provenance.
- Because DRC, ERC and the heights are captured first, the import cannot change their inputs (hand-set net classes,
  current, voltage). Perfboard Studio renumbers pins itself, so the comparison is pin for pin.
- **Result format** `crucible-perfboard-result/2`: `netlist` and `netlist_digest` are always present (`null` without a
  netlist).

### §S4 — the ingest

- A board's entry runs `ingest … [--netlist <net>]` when the board declares `netlist`.
- **A changed netlist:** when the committed `.net`'s digest differs from the recorded `netlist_digest` (or the board's
  declared `netlist` differs from the recorded one), every one of the seven checks fails as stale, naming the netlist and
  both fixes: re-import it into the document through Perfboard Studio and save, then re-capture with
  `python -m crucible_gate.perfboard capture <document> <results> --netlist <net>`.
- **An import mismatch:** when `netlist_import.json` records `matches: false`, `lvs-matches-schematic` fails, naming the
  nets that differ and the re-import. The count stays at seven checks.
- **A `/1` capture** fails every check as stale, as any other format does today, naming the re-capture.
- **Older gate wheel:** when a board declares `netlist`, the client's perfboard probe also confirms the installed
  `crucible_gate.perfboard` reads format `/2`; an older one is refused before any post, naming the wheel upgrade.

### §S5 — the declaration and the schema

- `[eda.skidl]` accepts `netlists`; a board accepts `netlist`; both use the existing `path` form with suffix `.net`.
  `eda-pytest` and `eda-gate` targets keep refusing the board fields, `netlist` among them.
- A board's `netlist` need not be listed in `[eda.skidl] netlists` (a `.net` can come from elsewhere); two boards may
  share one.
- The schema's version goes from 10 to 11.

## Acceptance criteria

Fixtures captured with the real tools and committed (CI runs neither SKiDL nor Perfboard Studio):

- SKiDL 3.0.0 `.net` files: two runs a minute apart; a run after a comment-only edit (a moved `SKiDL Line`); a run with a
  changed circuit; a circuit with an LED;
- a `.perf` made by the real `import_netlist` of one of them, and its `/2` captures — one matching, one after the circuit
  changed without a re-import;
- the existing `led_board-results` re-captured as `/2`.

- [ ] **AC1 — the canonical form.** The two runs a minute apart, and the comment-only edit, have one digest; the changed
  circuit has another; the client's and `crucible_gate`'s readers agree on every fixture; an unparseable text is reported.
- [ ] **AC2 — `check`, fresh.** A script that rewrites its declared netlist with only a new date passes, and the committed
  bytes are back afterwards.
- [ ] **AC3 — `check`, stale.** A script that now writes a different circuit fails, naming the netlist; the regenerated
  file is left in place; a declared netlist no script rewrote fails, naming `[eda.skidl] scripts`; both hold under the
  gate's check stage, hermetic too.
- [ ] **AC4 — the capture.** With `--netlist`, it writes `netlist_import.json` and records `netlist` and
  `netlist_digest`; the document is not saved (its bytes are unchanged); DRC, ERC and heights are captured before the
  import (a stub server records the call order).
- [ ] **AC5 — the ingest, changed netlist.** A `.net` whose digest differs from the capture's fails all seven checks,
  naming the re-import and the re-capture command with `--netlist`; a comment-only change to the `.net` passes.
- [ ] **AC6 — the ingest, not re-imported.** The real "changed without a re-import" capture fails `lvs-matches-schematic`,
  naming the differing nets; the matching capture passes all seven.
- [ ] **AC7 — older captures and wheels.** A `/1` capture fails all seven, naming the re-capture; with a board declaring
  `netlist`, an older `crucible_gate` is refused before any post, naming the upgrade.
- [ ] **AC8 — the declaration.** `netlists` and a board's `netlist` read; a missing file, a wrong suffix, a non-list
  refused naming the field; the targets still refuse `netlist`; schema version 11 and the agreement test drive both.
- [ ] **AC9 — docs (reviewed).** README, RUNBOOK and CHANGELOG: `netlists`, a board's `netlist`, the capture's
  `--netlist` and `netlist_import.json`, format `/2` and the one-time re-capture of every board, the gate wheel upgrade,
  `check` restoring an unchanged netlist, and that a board without a netlist gets no netlist check.

## Estimated size

13 points: the canonical reader in two places and its fixtures (3), `check`'s compare and restore (3), the capture's
import compare and format `/2` with real captures (4), the ingest, the probe, the schema and the docs (3).

## Risk

- **A capture imports into the server's open document.** It never saves; a crash mid-capture leaves the file on disk
  untouched. Perfboard Studio's autosave is a GUI feature, not the MCP server's.
- **Every board is re-captured once** after the upgrade.

## Non-goals

- Re-importing the netlist into the `.perf` and saving it (a design step, the user's, through Perfboard Studio).
- Comparing what the board's copper joins (LVS does that).
- Model B's writer, which follows the schema.

## Close-out (2026-12-01)

Plan 291. The user retired the pre-lock three-way with Model B and P1 at this CR's lock; EDA changes reach them in the
0.5.0 release notes. The gap analysis found P1's byte/sha256 design both failing healthy boards (SKiDL's `date` line)
and missing the "re-captured without a re-import" case; the user ruled the semantic compare and the capture's import
compare, one CR at 13 points.

- **Fixtures:** the SKiDL 3.0.0 netlists were captured by the orchestrator with the real SKiDL (KiCad 10's symbols);
  RED 1095 found the first "changed circuit" netlist kept the same nets, so a rewired netlist was captured for the
  mismatch case. The `.perf` and every `/2` result are the real Perfboard Studio 0.23.0 server's output.
- **Cycle 1094 (§S1, §S2):** RED `b85a2239`; RED2 `af38cd22` (two schema pins the spec moved); GREEN `a7e867d0`
  (committed by a fresh agent; it made the s-expression parser linear).
- **Cycle 1095 (§S3):** RED `3b5e07e4`; RED2 `602a93b7` (the wrong-format fault now uses `/1`); GREEN `5ac6816e`; the
  led board re-captured as `/2` `cfd41c1f`.
- **Cycle 1096 (§S4, §S5):** RED `b4a0b761`; RED2 `a19eadc8` (two refused-field lists); GREEN `95c6a4fc`.
- **Cycle 1097 (docs):** `c40fbdc1`.
- **Cycle 1098, VERIFY:** PASS, no must-fix.
- **Cycle 1099, FIX (user-chosen):** a refused `import_netlist` fails the capture; a netlist written by rename is tested;
  a netlist gone before `check` reads it fails the check; a RUNBOOK line (`a0cf378b`, `6ce25e2f`, `1ebf36cc`). VERIFY's
  N3 (components not compared) and N4 (a stale gate wheel mis-named) became CR-CRU-283.
- **Pre-merge gate (cycle 1099):** 15,641 passed, 0 failed, in 28m08s (bun 5,235, python unit 3,638, python
  integration 6,768).
