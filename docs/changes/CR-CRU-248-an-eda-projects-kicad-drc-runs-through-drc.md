# CR-CRU-248 — an EDA project's KiCad DRC and ERC run through drc and reach the board

**Status:** PENDING · revised after gap analysis and user rulings (2026-11-30) · three-way: Model B (#1748) and P1
(#1747) no objection; P1's no-KiCad noise answered by `[eda] kicad = false` (user ruling)
**Type:** feature
**Priority:** low. There is no current consumer: P1 is a perfboard project with no `.kicad_pcb`.
**Depends on:** CR-CRU-245
**Labels:** clients, eda, codecs, schema
**Phase:** design
**Design reference:** CR-CRU-239 §S1 (adding a compile format; a failure is never clean); CR-CRU-245 (eda's `check` verb
and the gate's check stage, which `drc` follows); `docs/research/PRD-crucible-v2.md` §4.5 (compile ingest)

## Context

A KiCad project checks its board with `kicad-cli pcb drc` and its schematic with `kicad-cli sch erc`.
Today an EDA project cannot file either result to the board.

The project's own `.kicad_pro` holds its severity policy. Each rule is set to error, warning or ignore. kicad-cli applies
the `.kicad_pro` that shares the checked file's stem; a file with no sibling `.kicad_pro` gets KiCad's defaults.

**Measured on kicad-cli 10.0.8 (2026-11-30), on scratch copies of the bundled templates (`/usr/share/kicad/template/`):**

- **The JSON report.** `pcb drc --format json -o f.json <pcb>` writes a JSON report.
  - **Its keys:** `$schema`, `coordinate_units` (`mm`), `date`, `ignored_checks[{key, description}]`,
    `included_severities`, `kicad_version`, `schematic_parity[]`, `source`, `unconnected_items[]` and
    `violations[]`. `source` is the checked file's basename.
  - **Each item:** `{type, severity (error|warning|exclusion), description, items[{description, pos{x,y},
    uuid}]}`. An unconnected item's `type` is `unconnected_items`.
  - **The schematic report.** `sch erc` has the same shape, with `sheets[{path, uuid_path, violations[]}]`
    in place of `violations`. The root sheet's `path` is `/`.
- **The policy is applied by kicad-cli.** A rule set to ignore in `.kicad_pro` appears in
  `ignored_checks` and never in `violations`.
- **The exit code.** Under `--severity-error --exit-code-violations`, `pcb drc` and `sch erc` both exit 5 on any error
  item, and `included_severities` is `["error"]`. Error-severity `unconnected_items` alone trigger exit 5: on
  `Arduino_Mega`, `violations` holds no error, and 8 unconnected items fire it. Its `sch erc` exits 5 with 4 error
  `power_pin_not_driven` items on sheet `/`.
- **A clean template.** `EuroCard160mmX100mm`'s `pcb drc` and `sch erc` both exit 0 with empty arrays.
- **Warnings and exclusions** appear only under `--severity-all` (which, without `--exit-code-violations`, exits 0).
- **kicad-cli's own failures.** A missing file and an unparseable `.kicad_pcb` both exit **3**. Every run's combined
  output (stdout and stderr) starts with about a dozen wx lines of the form
  `HH:MM:SS AM IST: Debug: Adding duplicate image handler for '…'`; on an exit 3 those Debug lines are **all** it prints,
  with no `Error:` line.

## Scope

- **A client verb, `drc`, files compile-like.** A DRC or ERC result is a list of defects with no set of
  passing cases, so it is a check, not tests.
- **The verdict is kicad-cli's own exit code.** The client runs kicad-cli with `--severity-error
  --exit-code-violations`:
  - 0 passes;
  - 5 fails;
  - any other code is a kicad-cli failure, and fails.

  The client reads no report: it posts the report's text untouched. The fleet's rule that a client parses no report
  holds.
- **The board decodes the report** through a new `kicad` compile format. Every error-severity item is a
  diagnostic, including `unconnected_items` and `schematic_parity`, so that a run which exited 5 is never
  filed with 0 errors. The format is never clean: a `kicad` text with no error diagnostic is one error.
- **The client names the file.** A compile post gains an optional `source`, the declared project-relative path, which
  the `kicad` format uses as each diagnostic's `file`.
- **The project's policy decides what can fail.** kicad-cli applies `.kicad_pro`. Warnings are not
  requested, and they are not filed.
- **`drc` is a fail-fast gate step after `check`.** It runs when the project declares KiCad files, on every gate,
  scoped or not.
- **No shared-module change.** `drc` is eda's own, like `check`: this CR adds no line to `clients/_crucible_*.py`.

### §S1 — the declaration

- `[eda] kicad_pcb` is a list of `.kicad_pcb` paths, and `[eda] kicad_sch` a list of `.kicad_sch` paths.
  - Each is relative to the project dir or absolute, as `[eda] erc`'s are.
  - Each path must exist as a file with that suffix.
  - The client refuses a value that is not a non-empty list, a non-string item, a path that is not a file, or the wrong
    suffix, naming the field. Like `erc`, the refusal applies on every verb that reads the declaration.
- `[eda] kicad = false` states that the project has no KiCad files. Its only value is `false`. It may not appear beside
  `kicad_pcb` or `kicad_sch`, and the client refuses either case, naming `kicad`.
- The schema's `eda` stack table gains the three fields: `kicad_pcb` and `kicad_sch` as
  `{"path":{"is":"file","suffix":".kicad_pcb"}}` and `{"path":{"is":"file","suffix":".kicad_sch"}}` lists, and `kicad`
  as the exact values `[false]`, excluding the other two. Its `version` goes up by one.
- No other stack's reader skip set changes: these are `[eda]` table fields, not frameworks.

### §S2 — the `drc` verb

- **What it runs**, in declared order:
  - for each `kicad_pcb`: `kicad-cli pcb drc --format json --severity-error --exit-code-violations -o
    <reports>/<i>-<stem>.drc.json <pcb>`;
  - for each `kicad_sch`: `kicad-cli sch erc --format json --severity-error --exit-code-violations -o
    <reports>/<i>-<stem>.erc.json <sch>`.

  `<i>` is the file's 1-based place in its list, so two files with the same stem never share a report. `<reports>` is
  the fleet's reports dir: `test-reports/<agent>`, or `test-reports` without `--agent`.
- **Each run** captures stdout and stderr together, runs in the project dir, and runs inside the hermetic wrap under
  `--hermetic`, as `check`'s scripts do.
- **With neither field declared,** `drc` passes and files nothing, before it looks for kicad-cli. Its envelope carries
  the warning `drc-checked-nothing`, naming `[eda] kicad_pcb`, `[eda] kicad_sch` and `[eda] kicad = false`.
- **With `kicad = false`,** `drc` passes and files nothing, before it looks for kicad-cli, with no warning.
- **The `kicad-cli` binary** is the one on PATH. When files are declared, a missing binary is refused before anything
  is posted, naming `kicad-cli`.
- **Every declared file runs,** even after an earlier one fails.
- **Each file's outcome:**
  - exit 0 passes;
  - exit 5 fails, and with `--agent` the report's text is filed as one compile run of format `kicad`, with `source` the
    declared path;
  - any other exit, or an exit 5 whose report is missing or unreadable, fails. With `--agent` the client files one
    compile run of format `kicad` whose text is the line `kicad-cli <pcb drc|sch erc> exited <n> on <path> (error)`,
    followed by the captured output with its wx `Debug:` lines dropped.
- **The envelope** carries `drc: [{file, command: "pcb drc"|"sch erc", exit}]`, `file` the declared path, and is
  `ok: false` when any file failed.
- **A clean `drc`** files nothing.
- **It takes** `--agent` (optional; without it nothing is filed), `--cycle`, `--project-dir` and `--hermetic`. As with
  `check`, `--cycle` without `--agent` files nothing.
- **Release:** like `check`'s filings, `drc`'s carry no `release`.

### §S3 — the `kicad` compile format

In `src/codecs/compile.ts`, the `kicad` format reads the report as JSON.

- **What becomes a diagnostic:** every item of `violations[]`, `unconnected_items[]`, `schematic_parity[]`
  and each `sheets[].violations[]`.
- **Each diagnostic's fields:**
  - `level`: `error` for an `error` item, `warning` for a `warning` item. An `exclusion` item is not a
    diagnostic.
  - `code`: the item's `type`.
  - `file`: the post's `source`, or the report's `source` when the post has none. For a schematic item on a sheet other
    than `/`, the sheet's `path` follows, after a colon (`board/main.kicad_sch:/power/`).
  - `message`: the item's `description`, then a semicolon and a space, then each `items[].description` with
    `@ (<x>, <y>) <coordinate_units>`, the items joined by `; `.
- **Never clean.** A kicad text always stores at least one error:
  - a text that is not JSON is one message-only error whose message is its first non-blank line that is not a wx
    `Debug:` line, cut to the compile codec's message limit of 1000 characters; when there is none,
    `kicad report holds no error item`;
  - a JSON report that yields no error diagnostic is one message-only error, `kicad report holds no error item`;
  - a JSON text with a shape fault (not an object, none of the arrays, a non-array report array, an item that is not
    an object, a non-array `items`, a missing `pos`) is one message-only error, `kicad report is not in the expected
    shape`.
- **Never throws.** Every shape fault degrades to the message-only error, never to the codec's raw fallback.
- **The hint `kicad`** joins `HINT_ALIASES`. `detectFormat` is unchanged.
- **The compile route** (`POST /api/v2/runs/compile`) takes an optional `source`. Any value other than a non-empty string
  is refused with 400, and nothing is stored. Formats other than `kicad` ignore it.

### §S4 — the gate

`pre-merge-gate` runs `drc` after `check` and before the tier suites, scoped or not:

- **On a failure** it stops there: `stage: drc`, the shared step-abort help naming `--skip-drc`, and the shared
  step-abort warning. A missing `kicad-cli` and kicad-cli's own failures stop it the same way.
- **`--skip-drc`** bypasses it.
- **With no KiCad file declared,** the step passes, and the gate's envelope carries `drc-checked-nothing` once. With
  `kicad = false` it passes with no warning.
- **A project with no eda entry:**
  - declaring KiCad files and no `erc`, the gate runs `drc` alone and its passing envelope names `stage: drc`;
  - declaring both `erc` and KiCad files, it runs `check` then `drc`, and its passing envelope names `stage: drc`;
  - when `--skip-check` and `--skip-drc` leave no stage to run, the gate is refused before anything is posted. The
    refusal names the eda entries, `[eda] erc`, `[eda] kicad_pcb`, `[eda] kicad_sch` and both skip flags.

## Acceptance criteria

Two sets of fixtures:

- the kicad-cli 10.0.8 reports and exit codes, committed as text and captured with the real kicad-cli on copies of the
  KiCad templates:
  - `Arduino_Mega`: `pcb drc` and `sch erc` under `--severity-error --exit-code-violations` (both exit 5), and `pcb drc`
    under `--severity-all` (warnings);
  - `EuroCard160mmX100mm`: `pcb drc` and `sch erc` (both exit 0);
  - an exit-3 run's captured output;
- a stub `kicad-cli` placed on PATH for the client's tests, which replays them and records its argv.

- [ ] **AC1 — unconnected items alone fail and are filed.**
  - The captured PCB report has 0 error `violations` and 8 error `unconnected_items`, with exit 5.
  - `drc --agent <id>` fails, and files one compile run of format `kicad`, with `source` the declared path.
  - Posted to a real board, that report is stored with `errorCount` 8, each diagnostic's `file` the declared path.
- [ ] **AC2 — a clean board.** The EuroCard captures exit 0: `drc` passes and files nothing.
- [ ] **AC3 — the schematic.** The captured `sch erc` report exits 5. It is stored with one error diagnostic per error
  item across `sheets[].violations[]`, each with the declared path as `file`; a non-root sheet's path follows a colon.
- [ ] **AC4 — the codec.** On the captured reports:
  - each diagnostic's `code`, `level`, `file` and `message` follow §S3, and the message carries `@ (x, y) mm`;
  - an `exclusion` item is no diagnostic (the `--severity-all` capture holds none: kicad-cli 10.0.8 wrote none for
    the template, so the test derives one from a captured warning);
  - a non-JSON text, a JSON report with no error item, and a shape fault are each one message-only error, never raw and
    never thrown, with the messages of §S3; a Debug-only text's message is `kicad report holds no error item`;
  - without `source`, `file` is the report's `source`;
  - a compile post whose `source` is not a non-empty string is refused with 400.
- [ ] **AC5 — kicad-cli's failures.**
  - With files declared and no `kicad-cli` on PATH, `drc` is refused before any POST, naming it.
  - A stub that exits 3 printing only the captured Debug lines fails, and is filed as one message-only error whose message
    is `kicad-cli pcb drc exited 3 on <path> (error)`.
  - An exit 5 that leaves no report is filed the same way.
- [ ] **AC6 — every file runs.** With two PCBs of the same stem, where the first fails, both run, each writes its own
  report, the first is filed, and the envelope lists both.
- [ ] **AC7 — the policy is the project's.** The stub's argv holds `--severity-error` and
  `--exit-code-violations`. RUNBOOK states that `.kicad_pro`'s ignore rules never fail `drc`.
- [ ] **AC8 — the gate.**
  - With a failing `drc`, `pre-merge-gate` stops at `stage: drc`, after a passing `check`, and no tier
    run opens; a missing `kicad-cli` stops it the same way.
  - `--skip-drc` runs the tiers.
  - With nothing declared, the step passes and the envelope carries `drc-checked-nothing` once; with `kicad = false`,
    `drc` and the gate's step pass with no warning.
  - A drc-only project gates on `drc` alone; an erc-and-drc project runs both; with both skipped the gate is refused,
    naming the fields and the flags.
  - A scoped gate (`--suites`) still runs `drc`.
- [ ] **AC9 — the declaration.**
  - The schema's `version` is one more than at the branch's base, with `kicad_pcb`, `kicad_sch` and `kicad`.
  - `kicad = true`, and `kicad = false` beside either path field, are refused, naming `kicad`.
  - The agreement test drives them, with `.kicad_pcb` and `.kicad_sch` fixture candidates.
  - A missing path, a wrong suffix and a non-list are refused, naming the field.
- [ ] **AC10 — the fleet's censuses.** The cycle-help census drives `drc` red and green, and eda's step-verb list names
  it.
- [ ] **AC11 — docs and invariants (reviewed).**
  - README, RUNBOOK and CHANGELOG name `drc`, the three fields, the `kicad` format, the compile post's `source`, exit 5,
    `drc-checked-nothing` and `--skip-drc`.
  - RUNBOOK notes: under `--hermetic` the user's global KiCad library tables are absent; `sch erc` on a root sheet
    covers its sub-sheets, so declare root files only; a file with no sibling `.kicad_pro` gets KiCad's defaults.
  - PRD §4.5 lists the `kicad` format (and the missing `go` and `skidl`).
  - This CR adds no line to `clients/_crucible_*.py`, and the code and tests it adds carry no CR id literal.

## Estimated size

8 points: the server format, the route's `source` and their tests (3), the verb with its runs and filing (3), and the
gate step, the schema fields, the censuses and the docs (2).

## Risk

- **A future kicad-cli may change the JSON shape** (there is no published DRC schema). The codec then
  falls to its message-only error, so the run is never clean.
- **A board older than this format** stores a `kicad` post as `raw` and ignores `source`. Raw counts the word `error`:
  an exit-5 report's `"severity": "error"` strings and a failure post's `(error)` line both count, so the run still fails.
- **CR-CRU-249 also bumps the schema version.** Whichever merges second rebases its version number.

## Non-goals

- Filing warnings.
- One test case per rule from `.kicad_pro` (reading the report in the client).
- A kicad-cli version floor.
- Exporting Gerbers or a BOM.
- Storing counts on the board.
- Tagging `drc`'s filings with a release.
