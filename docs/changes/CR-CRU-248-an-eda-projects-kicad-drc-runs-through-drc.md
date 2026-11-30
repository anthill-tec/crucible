# CR-CRU-248 — an EDA project's KiCad DRC and ERC run through drc and reach the board

**Status:** COMPLETED (shipped 2026-11-30 on develop) · revised after gap analysis and user rulings (2026-11-30) · re-cut on CR-CRU-278's capability
declaration (2026-11-30): `[eda] kicad = false` and `drc-checked-nothing` withdrawn
**Type:** feature
**Priority:** low. There is no current consumer: P1 is a perfboard project with no `.kicad_pcb`.
**Depends on:** CR-CRU-245, CR-CRU-278
**Labels:** clients, eda, codecs, schema
**Phase:** design
**Design reference:** CR-CRU-239 §S1 (adding a compile format; a failure is never clean); CR-CRU-245 (eda's `check` verb
and the gate's check stage, which `drc` follows); CR-CRU-278 (the capability map and the tool tables: no capability, no
step and no warning; `drc` maps only to `kicad`); `docs/research/PRD-crucible-v2.md` §4.5 (compile ingest)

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
- **`drc` is the `drc` capability's step.** A project maps `drc = "kicad"` in `[eda.traits]` and lists its KiCad files
  in `[eda.kicad]`. Without the capability there is no `drc` step, no gate stage and no warning (CR-CRU-278).
- **`drc` is a fail-fast gate step after `check`,** on every gate, scoped or not.
- **No shared-module change.** `drc` is eda's own, like `check`: this CR adds no line to `clients/_crucible_*.py`.

### §S1 — the declaration

- **The capability.** CR-CRU-278's vocabulary gains `drc` → `kicad`: `[eda.traits] drc = "kicad"`. Any other `drc` tool
  is refused naming the vocabulary, as every capability's is.
- **The tool table `[eda.kicad]`,** named by `drc = "kicad"`:
  - `pcb`, a list of `.kicad_pcb` paths, and `sch`, a list of `.kicad_sch` paths, each relative to the project dir or
    absolute, each an existing file with that suffix;
  - at least one of the two is a non-empty list (an empty table is the agreement's refusal, naming the keys);
  - closed: any other key is refused, naming `pcb` and `sch`.
  - Every refusal is CR-CRU-278's: raised at the declaration read, before any post, naming the file and the field.
- **The agreement** holds as for the other tools: `drc = "kicad"` with no or an empty `[eda.kicad]`, and `[eda.kicad]`
  with no `drc` trait, are refused, naming what to add.
- **The schema** describes the capability and the table through CR-CRU-278's forms (`map`, `tables`, `named_by`,
  `closed`); its `version` goes up by one. No other stack's reader skip set changes.

### §S2 — the `drc` verb

- **What it runs**, in declared order:
  - for each `[eda.kicad] pcb` file: `kicad-cli pcb drc --format json --severity-error --exit-code-violations -o
    <reports>/<i>-<stem>.drc.json <pcb>`;
  - for each `[eda.kicad] sch` file: `kicad-cli sch erc --format json --severity-error --exit-code-violations -o
    <reports>/<i>-<stem>.erc.json <sch>`.

  `<i>` is the file's 1-based place in its list, so two files with the same stem never share a report. `<reports>` is
  the fleet's reports dir: `test-reports/<agent>`, or `test-reports` without `--agent`.
- **Each run** captures stdout and stderr together, runs in the project dir, and runs inside the hermetic wrap under
  `--hermetic`, as `check`'s scripts do.
- **Without the `drc` capability,** an explicit `drc` is refused (ok:false, before any post), naming
  `[eda.traits] drc`, as `check` without `netlist` is (CR-CRU-278).
- **No interpreter.** `drc` spawns no Python: it needs no `--python`, `$EDA_CRUCIBLE_PYTHON` or `[eda] python`.
- **The `kicad-cli` binary** is found on the `PATH` every eda child gets (CR-CRU-278 §S4): when an interpreter is
  declared and sits in a venv, its `bin/` comes first; otherwise the client's `PATH`. A missing binary is refused before
  anything is posted, naming `kicad-cli`.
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
- **Without the `drc` capability,** the gate runs no drc stage and emits no warning.
- **A project with no eda entry:**
  - mapping `drc` and not `netlist`, the gate runs `drc` alone and its passing envelope names `stage: drc`;
  - mapping both, it runs `check` then `drc`, and its passing envelope names `stage: drc`;
  - when the capabilities and `--skip-check`/`--skip-drc` leave no stage to run, the gate is refused before anything is
    posted, naming the eda entries, `[eda.traits]` and both skip flags.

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
  - With `drc = "kicad"` and no `kicad-cli` on the child `PATH`, `drc` is refused before any POST, naming it; a stub
    in the declared interpreter's venv `bin/` is found ahead of one elsewhere on `PATH`.
  - With no interpreter declared, `drc` still runs (it needs none).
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
  - Without the `drc` capability, an explicit `drc` is refused naming `[eda.traits] drc`, and the gate runs no drc stage
    and emits no warning.
  - A drc-only project gates on `drc` alone; a netlist-and-drc project runs both; with both skipped the gate is refused,
    naming `[eda.traits]` and the flags.
  - A scoped gate (`--suites`) still runs `drc`.
- [ ] **AC9 — the declaration.**
  - The schema's `version` is one more than at the branch's base, its map listing `drc` → `kicad` and its tables
    `[eda.kicad]` (`pcb`, `sch`), named by `drc = "kicad"`, closed.
  - `drc = "perfboard"` (or any tool but `kicad`) is refused naming the vocabulary; `drc = "kicad"` with no or an empty
    `[eda.kicad]`, and `[eda.kicad]` with no `drc` trait, are refused naming what to add; an unknown `[eda.kicad]` key is
    refused naming `pcb` and `sch`.
  - The agreement test drives them, with `.kicad_pcb` and `.kicad_sch` fixture candidates.
  - A missing path, a wrong suffix and a non-list are refused, naming the field.
- [ ] **AC10 — the fleet's censuses.** The cycle-help census drives `drc` red and green, and eda's step-verb list names
  it.
- [ ] **AC11 — docs and invariants (reviewed).**
  - README, RUNBOOK and CHANGELOG name `drc`, `drc = "kicad"` and `[eda.kicad]` (`pcb`, `sch`), the `kicad` format, the
    compile post's `source`, exit 5 and `--skip-drc`.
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
- **This CR's branch carries cycle 1079 from before CR-CRU-278** (the codec and the compile post's `source`); develop was
  merged into it before the declaration cycles.

## Non-goals

- Filing warnings.
- One test case per rule from `.kicad_pro` (reading the report in the client).
- A kicad-cli version floor.
- Exporting Gerbers or a BOM.
- Storing counts on the board.
- Tagging `drc`'s filings with a release.

## Close-out (2026-11-30)

Plan 288. Three-way: the first spec had no objection from Model B (#1748) or P1 (#1747); the re-cut had none from
Model B (#1798). P1 was offline at the re-cut and is sent it when it re-registers.

- **Cycle 1079 (§S3, the `kicad` format and the compile post's `source`, bun):** the fixtures were captured with the real
  kicad-cli 10.0.8 on template copies (RED `eaf7b2d`). The spec's first-line rule gave a JSON report the message `{`; the
  user ruled fixed messages for a JSON report with no error item or a shape fault (spec `a1cbd007`, RED fix `ccecf6fb`).
  kicad-cli wrote no `exclusion` item for the template, so the test derives one. GREEN `db11e0aa`.
- **Mid-flight.** The user's ruling that an EDA project's tools are capabilities made the flat `[eda] kicad_pcb`/
  `kicad_sch`/`kicad = false` declaration wrong. The orchestrator then opened CR-CRU-278 while this CR was still in
  flight, against the one-CR-per-lane rule; the user allowed it as a one-time exception, and CR-CRU-282 makes the board
  refuse a second open plan on a lane. After CR-CRU-278 merged, develop was merged into this branch (`9caeabd9`) and
  the spec was re-cut on the capability map (`f3e54618`): `drc = "kicad"` and `[eda.kicad] pcb`/`sch`;
  `drc-checked-nothing` and `kicad = false` withdrawn.
- **Cycle 1080 (§S1, §S2):** RED `d6ceb311`, GREEN `43ff70f2`: the capability, `[eda.kicad]` and the `drc` verb; schema v9.
- **Cycle 1081 (§S4, the censuses, the docs):** RED `80561e0a`, GREEN `f70db3c9`, docs `4f07ee91`.
- **Cycle 1082, VERIFY:** PASS, no must-fix. It re-captured with the real kicad-cli: the fixtures differ only on `date`.
- **Cycle 1089, FIX (all findings, user-chosen):** a stale report is never filed, the client's Debug filter matches the
  board's, `check` and `drc` share one helper, and the schema states the "at least one of `pcb`/`sch`" rule as
  `requires: {one_of: [pcb, sch]}` (`2146d079`..`6041de8d`).
- **Pre-merge gate (cycle 1089):** 15,243 passed, 0 failed, in 28m08s (bun 5,235, python unit 3,375, python
  integration 6,633).
