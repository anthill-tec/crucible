# CR-CRU-246 — an EDA project's Perfboard Studio layout is captured once into committed results

**Status:** COMPLETED (shipped 2026-11-29 on develop); split, with CR-CRU-277
**Type:** feature
**Priority:** high. P1's CR-PFC-010 gates its layout through it (with CR-CRU-277).
**Depends on:** CR-CRU-276
**Labels:** eda, packaging
**Phase:** design
**Design reference:** CR-CRU-244 (the `crucible-gate` package, stdlib-only, Python ≥ 3.12); CR-CRU-242 (headless children)

## Context

P1 lays out its board in Perfboard Studio 0.23.0, through the Perfboard Studio MCP server
(`perfboard-studio-mcp`). There is no layout script: the board designer places parts through MCP calls and commits the
`.perf`. The layout's checks are Perfboard Studio's own tools — `run_lvs`, `run_drc`, `run_erc`, `check_heights` — and
nothing turns their results into board-visible test results today.

**Two constraints shape the design.**

- **A gate must be reproducible from the committed files.** It cannot depend on a session open on a desk.
- **An agent cannot write a tool's JSON exactly.** An MCP response comes back into the agent's context, and copying it
  to a file means re-typing it.

So one command captures the tools' responses into committed result files, and a gate reads them. The gap analysis
re-scored the original CR at about 16 points; it was split at that seam (user ruling, 2026-11-29): **this CR is the
capture**, and CR-CRU-277 is the gate that ingests the results.

**Read from Perfboard Studio 0.23.0's MCP server source** (`perfboard_studio/mcp/session.py`, installed here as a uv tool
with the `mcp` SDK 1.30.0):

- `run_lvs` returns `{ok, matches_schematic, matched_nets, schematic_nets, opens, shorts, physical_nets, issues[{kind,
  message, nets, pins}]}`; a floating conductor is an `issues[]` entry with `kind: "floating-conductor"`.
- `run_drc` returns `{ok, errors, warnings, violations[{rule, severity, message, holes, components?, conductor_ids?}]}`.
- `run_erc` returns `{ok, errors, warnings, findings[{rule, severity, message, parts, pins, nets}]}`.
- `check_heights` returns `{height_limit_mm, tallest_mm, tallest_ref, over_limit[], parts[], unknown_footprints}`, with
  no pass/fail field of its own.
- `ok: true` means only that the call ran.

## Scope

- **One capture command writes the results; nothing else does.**
  - The capture is a step an agent runs: the board designer (GREEN) and FIX run it after any layout change, and commit
    the results with the change. VERIFY never re-captures.
  - No client verb captures.
- **The capture speaks MCP itself, with the standard library** (user ruling): `crucible_gate.perfboard` holds a small
  stdio JSON-RPC client for MCP's `initialize` handshake and `tools/call`, so `crucible-gate` stays stdlib-only and
  portable to a bare Python 3.12 (CR-CRU-244), and its tests run offline against a stub server. It pins the MCP
  protocol version it sends and accepts the server's answer, failing clearly on an incompatible one.
- **The capture writes each tool's response verbatim,** so agents never re-type a tool's JSON.
- **The results are committed beside the `.perf`,** so a gate on a clean checkout has them.
- **`API_VERSION` stays 1.** A client that runs a perfboard entry (CR-CRU-277) probes `crucible_gate.perfboard`
  separately.

### §S1 — the result file

- **Path:** `<results dir>/<tool>.json`, where `<tool>` is one of `open_document`, `run_lvs`, `run_drc`, `run_erc` and
  `check_heights`.
- **Shape:** a JSON object with these keys:
  - `format`: `"crucible-perfboard-result/1"`;
  - `tool`;
  - `arguments`: the call's arguments, for example `{"path": …}` or the height limit, with any path recorded relative to
    the project dir (never the capturer's absolute path);
  - `perfboard_studio_version`: from the server's `initialize` answer (its `serverInfo.version`), or `open_document`'s
    status when it states one;
  - `document`: the `.perf`, relative to the project dir;
  - `document_sha256`: the hex digest of the `.perf`'s bytes, read once before the calls;
  - `captured_at`: ISO-8601 UTC;
  - `captured_by`: `--agent`, or `$CRUCIBLE_AGENT_ID`, or `null`;
  - `result`: the tool's response, verbatim.
- **Formatting:** sorted keys and a trailing newline, so a re-capture of an unchanged board differs only in
  `captured_at` and `captured_by`.

### §S2 — the capture command

`python -m crucible_gate.perfboard capture <document> <results dir> [--height-limit-mm N] [--agent ID]
[--project-dir DIR]` runs in the project venv. `--project-dir` defaults to the working directory; `<document>` and
`<results dir>` are taken relative to it unless absolute, and `document` in the files is relative to it. In order, it:

1. hashes `<document>`. A missing or unreadable file exits 2, naming it;
2. starts `perfboard-studio-mcp` (resolved beside the venv interpreter, then on `PATH`) over stdio, headless:
   `QT_QPA_PLATFORM=offscreen`, with `DISPLAY` and `WAYLAND_DISPLAY` removed;
3. runs MCP's `initialize` handshake, then calls `open_document(path)`. A response with `ok` not true exits 3, naming
   its message, and writes no file;
4. calls `run_lvs`, `run_drc` and `run_erc`, then `check_heights` with the height limit when one is given (through
   `set_height_limit` first, if the server needs it set that way; a `set_height_limit` answering `ok` not true exits 5,
   naming it);
5. writes all five files to a temporary directory, then replaces `<results dir>`, so a failed capture never leaves a
   mixed set;
6. prints one line per tool, then the results dir, and exits 0. The server is shut down in every case.

**What makes it exit non-zero:** a missing document (2); `open_document` not ok (3); a server that cannot be found or
started, an incompatible protocol answer, a tool call that errors, a server that exits mid-call, or a results dir that
cannot be written (5, naming the tool or the path). The replace of `<results dir>` moves the old set aside before the
new one takes its place, so no moment leaves it missing.

### §S3 — the package and its wheel

- `crucible_gate.perfboard` is a module of the `crucible-gate` package, stdlib-only, parsing under Python 3.12.
- The install's wheel builder (CR-CRU-244 §S2) packs it beside `crucible_gate/__init__.py`; the crucible-axi wheel and
  sdist carry it; the packaging content pins move by exactly that file.
- `python -m crucible_gate.perfboard ingest …` is CR-CRU-277's; this CR's module offers `capture` only, and a
  sub-command it does not know is refused (exit 2) naming the ones it has.

## Acceptance criteria

The fixtures: a stub `perfboard-studio-mcp` (an executable speaking MCP stdio JSON-RPC, answering each tool with fixed
JSON and recording its calls and environment); and a small `.perf` made once with the real server and committed.

- [ ] **AC1 — capture writes five exact files.** Against the stub on `PATH`,
  `capture <fixture.perf> <dir> --height-limit-mm 21.6 --agent A` writes five files; each `result` equals the stub's
  response after JSON load; `document_sha256` equals the fixture's digest; `check_heights`' `arguments` hold 21.6;
  `captured_by` is `A`; the stub records `initialize`, then `open_document`, `run_lvs`, `run_drc`, `run_erc`,
  `check_heights`; a re-capture of the unchanged document differs only in `captured_at`/`captured_by`.
- [ ] **AC2 — headless and all-or-nothing.** The stub records `QT_QPA_PLATFORM=offscreen`, no `DISPLAY`, no
  `WAYLAND_DISPLAY`. With `run_drc` made to error: exit 5, naming `run_drc`, and an earlier results dir is left
  unchanged. With `open_document` returning `ok: false`: exit 3, no file written. A missing document: exit 2. No server
  found: exit 5, naming it. An incompatible protocol answer: exit 5.
- [ ] **AC3 — the real server.** Against the installed `perfboard-studio-mcp` 0.23.0, where present and otherwise
  skipped naming why, capture on the fixture writes five files whose `result`s carry the §Context keys, and opens no
  window (the headless environment of AC2).
- [ ] **AC4 — the wheel.** The wheel the install builds carries `crucible_gate/perfboard.py`; installed into a bare
  Python 3.12 venv it runs `python -m crucible_gate.perfboard capture` against the stub; the packaging pins hold the new
  file.
- [ ] **AC5 — docs** (reviewed): README, RUNBOOK and CHANGELOG `[Unreleased]` name the capture command, who runs it
  (GREEN and FIX, never VERIFY), the result format, where the results are committed, and that CR-CRU-277 gates them.

### Reviewed, not tested

- `crucible_gate/perfboard.py` imports only the standard library and parses under Python 3.12.
- No CR id or AC label in any added line under `crucible_axi/`, `packages/`, `clients/` or `tests/`.

## Estimated size

8 points: the stdlib MCP stdio client with its handshake and error paths (3), the capture's files, hashing and atomic
write (2), the stub server and the real-server test (2), packaging and docs (1).

## Risk

- **The MCP protocol may move.** The client pins the version it sends and fails clearly on an answer it cannot accept;
  `perfboard_studio_version` in each file shows what a capture ran.
- **The 0.23.0 result shapes may change upstream.** The capture writes them verbatim; CR-CRU-277 reads only named keys.

## Non-goals

- Reading the results into board-visible checks, the `eda-perfboard` entry and the schema (CR-CRU-277).
- A live or attach mode against an open Perfboard Studio session.
- KiCad (CR-CRU-248).
- Capturing from any client verb.
- Rendering (`render_*` tools).

## Close-out (2026-11-29)

Plan 286.

- **Gap analysis:** a read-only fact pass found 17 spec defects, four blocking, and re-scored the CR at about 16 points.
  The orchestrator read Perfboard Studio 0.23.0's MCP server and P1's CR-PFC-010 itself, because the agent could not read
  outside the repo. The user ruled:
  - split here (this CR, the capture; CR-CRU-277, the gate);
  - a stdlib MCP stdio client, so `crucible-gate` stays stdlib-only and portable;
  - `API_VERSION` stays 1.
  The specs were locked while Model B and P1 were offline; their findings are owed.
- **Cycle 1070 (§S1, §S2):** RED wrote a stub server modelled on the installed MCP SDK 1.30.0; GREEN wrote
  `crucible_gate.perfboard` with a reader thread and a per-call timeout.
- **Cycle 1071 (§S3):** a fixture `.perf` made once with the real server, the real-server test (skipped by presence),
  the gate wheel carrying the module, bare-3.12 portability, and the docs.
- **Cycle 1072, VERIFY:** PASS, with no must-fix finding.
- **Cycle 1073, FIX (user-chosen notes):**
  - project-relative paths;
  - a refused height limit and an unwritable results dir exit 5;
  - the untested client paths tested;
  - server pings answered;
  - a replace that moves the old set aside;
  - a `close()` that cannot hang;
  - the docs naming CR-CRU-277.
- **Pre-merge gate (cycle 1073):** 14,713 passed and 0 failed in 26m24s. By suite: bun 5,198, python unit 3,103,
  python integration 6,412.
- **Noted for CR-CRU-277:** `run_drc` runs before `set_height_limit`, so DRC judges heights against the document's own
  limit.
