# CR-CRU-277 — an EDA project's Perfboard Studio layout is gated from its committed results

**Status:** COMPLETED (shipped 2026-11-30 on develop) · split from CR-CRU-246 at its gap analysis (2026-11-29)
**Type:** feature
**Priority:** high. P1's CR-PFC-010 gates its layout through it.
**Depends on:** CR-CRU-246
**Labels:** clients, eda, schema
**Phase:** design
**Design reference:** CR-CRU-246 (the capture and the result file); CR-CRU-276 (the gate-script run path); CR-CRU-242
(verdicts, skips and the gate's suites); CR-CRU-238 (the declaration and the writer rule)

## Context

CR-CRU-246 captures Perfboard Studio's `run_lvs`, `run_drc`, `run_erc` and `check_heights` responses into committed
result files beside a `.perf`. This CR reads them: a declared `eda-perfboard` entry runs an ingest that emits one
`crucible-events` check per rule, through CR-CRU-276's run path, so a layout's checks reach the board reproducibly from
a clean checkout, with no MCP at gate time.

## Scope

- **The ingest runs no MCP client.** It reads the result files and emits one check per rule through `crucible_gate`.
- **Freshness is strict on a declared entry.** A result whose document hash differs from the committed `.perf` fails; a
  missing results dir or result file fails. Each failure names the capture command. A declared layout that was never
  captured is undone, not unrunnable, so it is never SKIP.
- **Design work and project checks are not this CR's** (P1's stock board, refs placed, bus-wire power nets and the 14 mm
  keep-out zone stay in P1's own gate scripts).
- **No board field is added.** Verdicts and counts live in each check's result and failure message.

### §S1 — the declaration

- **The entry:** `[targets."<tier>"]` or `[targets."<tier>/<label>"]` with `framework = "eda-perfboard"`, holding:
  - `document`: a `.perf` file, relative to the project dir or absolute, which must exist;
  - `results`: a directory path, relative to the project dir or absolute, which may not exist yet;
  - `height_limit_mm`: an optional positive number.
- **Refused:** a missing `document` or `results`; a `document` that is not an existing `.perf` file; a non-positive or
  non-numeric `height_limit_mm`; and `paths`, `stream`, `script`, `junit`, `console` or `coverage` on an `eda-perfboard`
  entry; `document`, `results` or `height_limit_mm` on an `eda-pytest` or `eda-gate` entry. Each refused with
  `DeclarationRefused`, naming the table, the field and the file.
- **The schema goes to version 7,** with new vocabulary for "a directory path that may not exist" and "a positive
  number" (user ruling); `eda-perfboard` joins `stacks.eda`'s frameworks and `reserved_frameworks.eda`; the CHANGELOG
  lists it under "Stack declaration changes". The agreement harness drives it.
- **The other stacks:** `eda-perfboard` joins the other-stack skip sets of rust, arduino and maven.

### §S2 — the ingest and its checks

For an `eda-perfboard` entry the client runs, in the project dir with absolute arguments,
`<interpreter> -m crucible_gate.perfboard ingest --document <document> --results <results> [--height-limit-mm N]`
through CR-CRU-276's run path: the `crucible_gate` probe, plus a second probe that `crucible_gate.perfboard` imports
(absent → refused with the same install help); the stream-codec check; one run under the entry's tier with framework
`eda-perfboard`; `CRUCIBLE_STREAM` set by the client; a headless child; the shared relay and close with the signal
held.

The ingest reads the four check files and emits these checks, in this order:

| Check | Source | Passes when | The failure names |
| --- | --- | --- | --- |
| `lvs-matches-schematic` | `run_lvs` | `matches_schematic` is true | `matched_nets`/`schematic_nets`, and the first 10 `issues[]` |
| `lvs-no-opens` | `run_lvs` | `opens == 0` | the count, and the open `issues[]` |
| `lvs-no-shorts` | `run_lvs` | `shorts == 0` | the count, and the short `issues[]` |
| `lvs-no-floating-copper` | `run_lvs` | no `issues[].kind == "floating-conductor"` | each floating conductor |
| `drc-no-errors` | `run_drc` | `errors == 0` | each error violation's rule, message and holes |
| `erc-no-errors` | `run_erc` | `errors == 0` | each error finding |
| `heights-under-limit` | `check_heights` | `over_limit` is empty, `unknown_footprints` is empty, and `tallest_mm` ≤ the declared `height_limit_mm` when one is declared | each over-limit ref and its height, each unknown footprint |

**DRC warnings** never fail. They are recorded as passing steps of `drc-no-errors` (user ruling), one per warning, named
by its rule and message.

**The height limit:** when the entry declares `height_limit_mm`, the capture must have been made with the same limit
(`check_heights`' `arguments`); a capture without one, or with another, fails `heights-under-limit`, naming both.

**Freshness is checked before any check**, and each fault fails every check that reads the file:

- **No results dir:** every check fails with "no captured results; run `python -m crucible_gate.perfboard capture
  <document> <results>`".
- **A missing `<tool>.json`:** the checks that read it fail, naming the file and the same command.
- **A `document_sha256` that differs from the committed `.perf`:** that file's checks fail with "stale: captured for
  sha256 `<captured>`, the document is `<current>`; re-capture with …".
- **A `format` other than `crucible-perfboard-result/1`,** or a file that does not parse, or a missing key: that file's
  checks fail, naming the file (and the key).

A declared entry never yields SKIP. The exit and envelope follow CR-CRU-276: `verdict`, `skipped[]` and the
`tier-skipped` warning.

### §S3 — tiers, `regression` and the gate

- **The tier verbs, `--entry` and the gate's per-entry suites** take `eda-perfboard` entries as they take the other eda
  frameworks; each entry is one run and one gate row. The client's three dispatch sites (tier verbs, `regression`, the
  gate) switch on the framework.
- **`regression`** files one run per `eda-perfboard` entry under `regression`, alongside the other frameworks' runs.
- **No verb captures.**

## Acceptance criteria

The fixture: CR-CRU-246's committed `.perf` and its five result files, made by CR-CRU-246's capture command.

- [ ] **AC1 — a clean board passes every check.** `module --agent <id>` on `[targets."module/layout"]` over the fixture
  opens one run under `module` with framework `eda-perfboard`, files 7 checks, all passing, exits 0 with `verdict:
  pass`, and records a DRC warning of the results as a passing step of `drc-no-errors` (a results copy holding one).
- [ ] **AC2 — each check fails on its own fault.** For each check, a results copy edited to break only it
  (`matches_schematic: false`; `opens: 2`; `shorts: 1`; a `floating-conductor` issue; DRC `errors: 1`; ERC `errors: 1`;
  an `over_limit` entry, a `tallest_mm` above the declared limit, or an unknown footprint): that check alone fails, its
  message names the offender, `verdict` is `fail`, exit 1.
- [ ] **AC3 — stale and missing results fail, never SKIP.** A one-byte change to the `.perf` fails all 7 as stale,
  naming both digests and the capture command; deleting the results dir fails all 7; deleting `run_drc.json` fails
  only `drc-no-errors`; a wrong `format`, a file that does not parse, or a missing key fail that file's checks; a declared
  limit of 20 against a captured 21.6, or a declared limit against a capture with none, fails `heights-under-limit`,
  naming both. No test is `pending` in any of these.
- [ ] **AC4 — the declaration.** Each refusal of §S1 is refused before anything is posted, naming the table and field;
  the schema's `version` is 7 and lists `eda-perfboard`; the agreement test drives it; rust, arduino and maven skip an
  `eda-perfboard` entry.
- [ ] **AC5 — tiers, `regression` and the gate.** With `module/layout` and an `eda-gate` `module/board-check` declared,
  `module` opens two runs; `regression` files one run per entry; `pre-merge-gate` has one row per entry, each with
  `client: eda-crucible.py`; a stale result fails only the `module/layout` row.
- [ ] **AC6 — no MCP at gate time.** The ingest on the fixture passes with no `perfboard-studio-mcp` reachable.
- [ ] **AC7 — the perfboard probe.** An interpreter whose `crucible-gate` lacks `crucible_gate.perfboard` is refused
  before any POST, naming the install commands.
- [ ] **AC8 — docs** (reviewed): README, RUNBOOK and CHANGELOG (`[Unreleased]` "Added" and "Stack declaration changes":
  v7) name the entry, the 7 checks, the DRC-warning steps, the height-limit rule, and that a declared entry with missing
  or stale results fails.

### Reviewed, not tested

- The ingest's code path imports no MCP client and spawns no server.
- No CR id or AC label in any added line under `clients/`, `packages/` or `tests/`.

## Estimated size

8 points: the ingest's 7 checks and freshness rules (3), the declaration with schema v7 vocabulary and the agreement
harness (2), the client's dispatch, probe, `regression` and gate (2), docs (1).

## Risk

- **The 0.23.0 result shapes may change upstream.** The ingest reads only the keys above, and a missing key fails its
  check, naming the key.

## Non-goals

- The capture (CR-CRU-246).
- A standard keep-out-zone check (P1 keeps its 14 mm zone as a project check).
- KiCad (CR-CRU-248).
- Any new board field.

## Close-out (2026-11-30)

Plan 287.

- **Spec:** it came out of CR-CRU-246's gap analysis. The user ruled schema v7 with two new forms, DRC warnings as
  passing steps, a strict height-limit rule, and a second probe instead of an `API_VERSION` bump. It was locked while
  Model B and P1 were offline, so their findings are owed.
- **Cycle 1074 (§S1):**
  - schema v7 (`{"path": {"is": "directory", "exists": "optional"}}` and `{"number": {"above": 0}}`);
  - `eda-perfboard` in `stacks.eda` and in the rust, arduino and maven skip sets;
  - the reader.

  A harness defect (absolute paths judged by relative names only) was fixed by a RED fix. The first GREEN agent stopped
  before committing, and a fresh one reviewed and committed its work.
- **Cycle 1075 (§S2):**
  - the fixture's five result files were captured from the real Perfboard Studio 0.23.0 server with CR-CRU-246's
    command, not hand-written;
  - `crucible_gate.perfboard ingest` emits the 7 checks;
  - the client runs it on a tier verb through CR-CRU-276's run path, generalised.
- **Cycle 1076 (§S3):** `regression` and the gate run `eda-perfboard` entries; the docs.
- **Cycle 1077, VERIFY:** PASS, with no must-fix finding.
- **Cycle 1078, FIX (user-chosen notes):**
  - `unrouted-net` issues counted among the opens;
  - `results` must name a directory;
  - the harness judges every path form by one rule;
  - wrong value types and a non-finite limit refused;
  - the CHANGELOG and message wording.
- **Pre-merge gate (cycle 1078):** 14,924 passed and 0 failed in 27m32s. By suite: bun 5,198, python unit 3,216,
  python integration 6,510.
