# CR-CRU-245 — an EDA project's SKiDL ERC is its check, and a failing ERC reaches the board

**Status:** COMPLETED (shipped 2026-11-29 on develop)
**Type:** feature
**Priority:** high. P1's CR-PFC-010 gates its netlist's ERC through it.
**Depends on:** CR-CRU-243
**Labels:** clients, eda, codecs, schema
**Phase:** design
**Design reference:** CR-CRU-239 §S1 (adding a compile format; a failure is never clean); CR-CRU-204 (a client's one narrow reading of its runner's output); `docs/research/PRD-crucible-v2.md` (compile ingest)

## Context

An EDA project's L0 is SKiDL netlist generation with its ERC. The fleet's `check` is each stack's compile
analogue: it runs before the tests, a failing one files a compile run, and a clean one files nothing. The eda client
has no `check` today; the fleet's censuses record it as having no compile verb.

**SKiDL 3.0.0 (read from its source, `skidl/logger.py`, and the spec's earlier measurement on Python 3.13):**

- **`ERC()` exits 0 even with ERC errors.** Only a Python exception (a bad pin name) exits non-zero, with a traceback.
- **ERC writes its findings line by line** to stderr and to `<script>.erc`:
  - `ERC ERROR: <text>`;
  - `ERC WARNING: <text>`;
  - `ERC INFO: <N> warnings found while running ERC.`;
  - `ERC INFO: <N> errors found while running ERC.`;
  - when ERC finds nothing at all: `ERC INFO: No errors or warnings found while running ERC.`
- **The ERC lines name the net, the pins and the parts.** They carry no file or line.
- **The netlist step adds noise:** `INFO:` and `WARNING:` lines. So does every unset `KICAD*_SYMBOL_DIR`.

**The board has no SKiDL format.** In `raw`, `rawCounts` counts the word "error" case-insensitively. A traceback's
`NameError:` does not match, so a crashed script could be stored as `COMPILE OK`; the `python` format, likewise, has no
never-clean guard.

## Scope

- **`check` is SKiDL ERC.**
- **The verdict reads the ERC summary, not only the exit code** (the client's one narrow reading of its runner's output,
  as CR-CRU-204 allowed for its testcase count). A script fails when any of these holds:
  - it exits non-zero;
  - its `ERC INFO: <N> errors found while running ERC.` line states N > 0;
  - it prints neither that line nor `ERC INFO: No errors or warnings found while running ERC.` Then ERC did not run,
    and the check is never shown clean.

  Warnings never fail it. The `No errors or warnings` line is a summary of 0 errors and 0 warnings. A script that runs
  ERC more than once prints one summary per run: it fails when any count line states N > 0, its counts are the sums of
  its count lines, and the `No errors or warnings` line counts as 0/0 only when no count line is present.
- **The server decodes a new `skidl` compile format, which is never clean.** Every failing script is filed in it,
  whether ERC found errors or the script crashed.
- **No board field carries the counts.** The envelope states them.

### §S1 — the declaration

- `[eda] erc` in the project's `crucible.toml` is a non-empty list of SKiDL script paths (`.py` files, relative to the
  project dir or absolute). Each path must exist.
- **Worked example:** P1's project dir is `hardware/`, and its one ERC entry is `controller-board/board.py`, which
  writes `controller-board.net` and its ERC log:

  ```toml
  [eda]
  erc = ["controller-board/board.py"]
  ```

- The schema's `eda` stack table gains `erc`: `{"list": {"min": 1, "items": {"path": {"is": "file", "suffix":
  ".py"}}}}`, default none, not required — existing v5 forms. The schema's `version` goes to **6**; the CHANGELOG lists
  it under "Stack declaration changes". The agreement harness drives it.
- A missing path, a non-`.py` path, an empty list or a non-list is refused, naming `[eda] erc` and the file.

### §S2 — the `check` verb

- **It runs each declared script** as `<interpreter> <script>`, with the script's directory as the working directory.
  The interpreter is CR-CRU-242's resolver, **without** the pytest probe. The child is headless (CR-CRU-242's rule) and
  otherwise inherits the caller's environment, so a caller that sets `KICAD8_SYMBOL_DIR` passes it on; the client
  injects nothing from `.env`.
- **Every script runs,** even after an earlier one fails.
- **It reads the ERC summary lines** from the captured stderr and decides each script's verdict as this Scope states.
- **The envelope** carries `erc: [{script, exit, errors, warnings}]`, with `null` where no summary line was found. It is
  `ok: false`, exit 1, when any script failed.
- **`--agent` is optional,** as on every fleet `check`. With it, `check` files one compile run per failing script, in
  the `skidl` format, carrying the stderr. A clean check files nothing.
- **With no `[eda] erc` declared,** `check` passes, files nothing, and carries `check-compiled-nothing`, naming
  `[eda] erc`.
- **It takes** `--agent`, `--cycle`, `--project-dir` and `--python`. Its help is eda's own (no `lint` step), and
  `--python`'s help no longer says the interpreter must import pytest for every verb.

### §S3 — the `skidl` compile format

In `src/codecs/compile.ts`:

- **Diagnostics:**
  - a line `ERC ERROR: <text>` is one `error` diagnostic, with message `<text>`;
  - a line `ERC WARNING: <text>` is one `warning` diagnostic;
  - neither has `file`, `line` or `code`;
  - no other line is a diagnostic: not `ERC INFO:`, the netlist `INFO:` and `WARNING:` lines, the symbol-dir warnings,
    or the `SyntaxWarning`s.
- **A report holding a Python traceback** (a script that crashed) has its traceback decoded as the `python` format
  decodes one, beside any `ERC ERROR:`/`ERC WARNING:` diagnostics it also holds.
- **Never clean:** a report that yields no error diagnostic is stored as one message-only error. Its message is the
  report's `ERC INFO:` lines, or its last non-blank line, so its error count is at least 1.
- **The hint `skidl`** joins `HINT_ALIASES`. `detectFormat` is unchanged, because the client always sends the hint.

### §S4 — the gate

`pre-merge-gate` runs `check` first, on every gate (scoped by `--suites` or not), and stops there on a failure:

- `stage: check`;
- the shared step-abort help and warning;
- `--skip-check` bypasses it;
- with no `[eda] erc`, the gate goes on carrying `check-compiled-nothing`.

The tier suites then run as CR-CRU-242 and CR-CRU-276 compose them. **A project with `[eda] erc` and no `[targets]`
entry gates on its check alone** (no longer refused as having no eda entry).

## Acceptance criteria

The fixtures are SKiDL 3.0.0 stderr captures, committed as text — produced by running SKiDL in a sandbox where possible,
otherwise written from the lines above — replayed by stub interpreters with their exit codes.

- [ ] **AC1 — the outcomes.**
  - 1 error and 17 warnings, exit 0: `check` fails, with `erc[0].errors == 1` and `warnings == 17`;
  - 0 errors and 3 warnings, exit 0: it passes and files nothing;
  - `No errors or warnings found`, exit 0: it passes, `errors == 0`, `warnings == 0`, files nothing;
  - a bad pin name, exit 1: it fails;
  - exit 0 with no summary line: it fails, naming the missing summary.
- [ ] **AC2 — filing (client).** With `--agent`, each failing case of AC1 files one compile run, format `skidl`,
  carrying its stderr; a passing case files nothing; without `--agent` nothing is filed and the envelope is the same.
- [ ] **AC3 — the codec (server).** On the committed captures:
  - every `ERC ERROR:` line is one error diagnostic, and every `ERC WARNING:` line one warning;
  - no `ERC INFO:`, netlist `INFO:` or `WARNING:` line, symbol-dir `WARNING`, or `SyntaxWarning` is a diagnostic;
  - the 1-error capture stores 1 error, 17 warnings;
  - the traceback capture stores at least one error naming the exception;
  - a report with no error line (no summary, or `sys.exit(1)` with no traceback) stores exactly one message-only error.
- [ ] **AC4 — every script runs.** With two declared scripts, where the first fails, both run, the first is filed, and
  the envelope lists both.
- [ ] **AC5 — the gate.** A failing ERC stops `pre-merge-gate` at `stage: check`, and no tier run opens; `--skip-check`
  runs the tiers; a `--suites`-scoped gate also runs check; a project with `[eda] erc` and no `[targets]` gates on its
  check alone; no `[eda] erc` carries `check-compiled-nothing`.
- [ ] **AC6 — the declaration.** The schema's `version` is 6 and holds `[eda] erc`; the agreement test drives it; each
  refused shape is refused naming `[eda] erc`.
- [ ] **AC7 — headless, own directory.** A script recording its working directory and `QT_QPA_PLATFORM`, `DISPLAY` and
  `WAYLAND_DISPLAY` reads its own directory, `offscreen`, unset, unset; a variable the caller set (e.g.
  `KICAD8_SYMBOL_DIR`) reaches it.
- [ ] **AC8 — the census.** Each fleet list that recorded eda as having no compile verb counts `check` now (the
  every-verb-that-runs-a-runner classification, the cycle-flag census, the help-text census), with counts moved.
- [ ] **AC9 — docs** (reviewed): the CHANGELOG states that SKiDL `ERC()` exits 0 on errors, that `check` reads the
  summary line (including the `No errors or warnings` form), names the `skidl` format and schema v6; README and RUNBOOK
  name `check` and `[eda] erc`, and say a caller's environment may carry `KICAD8_SYMBOL_DIR` (or the script sets it
  before importing `skidl`).

### Reviewed, not tested

- No CR id or AC label in any added line under `clients/`, `src/` or `tests/`.

## Estimated size

13 points (re-scored from 8 at the gap analysis): the server format with its never-clean rule and tests (3), the verb
with its verdict, filing and headless run (3), the gate step and the check-only gate (2), the schema field and agreement
(2), the census for a new verb (2), and the docs (1).

## Risk

- **A board older than this format** stores a `skidl` report as `raw`. That is accepted, as in CR-CRU-239, because the
  failing check still exits non-zero on the agent's side.
- **A SKiDL release could change the summary wording.** Then the missing-summary rule fails the check. That is loud,
  never silent.
- **The client reads its runner's output** (the summary lines), which the fleet otherwise avoids; the exception is named
  here and is as narrow as CR-CRU-204's.

## Non-goals

- Perfboard Studio's own `run_erc` (a gate in a tier).
- KiCad's `sch erc` (CR-CRU-248).
- The netlist content checks, SKiDL's runtime `ERROR:` lines, and its `N errors found while generating netlist` line.
- Storing the ERC counts on the board.
- Listing compile formats in health.
- Loading the project's `.env` into a child.

## Close-out (2026-11-29)

Plan 285.

- **Gap analysis:** a read-only fact pass found two blocking defects. A clean SKiDL ERC prints `No errors or warnings
  found`, which the spec read as a missing summary; and a crashed script filed as `python` could be stored clean. The
  user ruled one never-clean `skidl` format for every failing script, optional `--agent`, a headless child that
  inherits the caller's environment, a check-only gate, schema v6, and 13 points. The spec was locked while Model B and
  P1 were offline; their findings are owed when they re-register.
- **Cycle 1064 (§S3):** the board's `skidl` format (bun), on SKiDL 3.0.0 captures written from SKiDL's source.
- **Cycle 1065 (§S1):** `[eda] erc` in schema v6; the eda client reads or refuses it.
- **Cycle 1066 (§S2):** the eda `check` verb.
- **Cycle 1067 (§S4):** the gate's check stage, `--skip-check`, the check-only gate; the census counts `eda check`;
  the docs.
- **Cycle 1068, VERIFY:** FAIL on one must-fix: a script running ERC twice could hide an earlier error behind a later
  clean summary.
- **Cycle 1069, FIX (the must-fix and user-chosen notes):**
  - every ERC summary counts;
  - the gate's check stage runs inside the hermetic wrap and dies with the client;
  - the erc-only gate's milestone is pinned;
  - ERC findings are kept beside a traceback;
  - help text and README wording.
- **Pre-merge gate (cycle 1069):** 14,577 passed and 0 failed in 25m40s. By suite: bun 5,198, python unit 3,102,
  python integration 6,277.
