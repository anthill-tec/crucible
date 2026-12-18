# CR-CRU-300 — the declaration schema names bun's stream codec

**Status:** COMPLETED 2026-12-13 · filed 2026-12-09 · on the user's ruling (2026-12-09) answering Model B's Sandesh #1846
**Type:** patch
**Priority:** normal
**Depends on:** none
**Release:** 1.0.0
**Design reference:** CR-CRU-238 (the shipped declaration schema, `board-listed` codec names); `clients/crucible-declaration.schema.json` `stacks.bun.entry.fields.stream`

## Context

The shipped declaration schema (version 13) declares bun's `stream.codec` only as `{"board-listed": "codecs.stream"}`.
It names no value and no default. Its `stream.path` is fixed to `env:CRUCIBLE_STREAM`, the one variable the shipped
vitest and playwright reporters read, and those reporters always write `crucible-events`. Arduino's entry names
`crucible-events` by value.

A writer working offline from the schema alone (Model B's CR-MDB-099) cannot learn that a bun entry streams
`crucible-events`. The board lists three stream codecs (`crucible-events`, `nextest`, `go-test`), and only a live
board says so. Model B holds the value as a constant in its own contract until the schema names it (#1846).

The codec stays open by design: a bun script may stream any codec the board lists.

## Scope

- **§S1 — the schema names the default.** Schema version 14 gives bun's `stream.codec` the default
  `crucible-events`, described as the codec the shipped reporters write. It stays `board-listed` and no longer
  required.
- **§S2 — the client applies it.** `bun-crucible.py` reads a `stream` entry with no `codec` as `crucible-events`.
  A stated codec is checked against the board's `codecs.stream` as today.
- **§S3 — the version.** The schema's version, the clients manifest's `declaration_schema.version` and every place
  that states the version move to 14 together.

## Acceptance criteria

- **AC1:** the shipped schema's `stacks.bun.entry.fields.stream.fields.codec` carries `default: "crucible-events"`
  and `required: false`, and is still `board-listed` under `codecs.stream`.
- **AC2:** a bun entry declaring `stream = { path = "env:CRUCIBLE_STREAM" }` with no codec runs and streams as
  `crucible-events`.
- **AC3:** a bun entry naming a codec the board does not list is refused as today, before the run opens.
- **AC4:** the schema reports version 14, and the installed manifest names the same version.
- **AC5:** the test reads the default from the shipped schema and the codec from the shipped reporters' output,
  not from a value kept in the test.

## Non-goals

- Other stacks' stream codecs.
- Closing bun's codec to one value.
- Model B's contract; Model B drops its constant once this ships.

## Estimated size

2 points.

## Close-out (2026-12-13)

Plan 313.

- **Gap analysis** (orchestrator, `test-reports/work/reports/cr300-gap-report.md`): clean, no ruling needed.
  - O1: a blank codec stays refused.
  - O2: the default is read from the schema.
  - The manifest's version already follows the schema file.
- **Cycle 1186, RED/GREEN:**
  - RED `1f5648a9`. It migrated the old no-codec refusal test to the blank-codec case.
  - GREEN `505a90b7`: schema version 14, and bun's client reads the default from the schema, with a fallback. The
    CHANGELOG is `252566a9`.
- **Cycle 1187, VERIFY:** APPROVE, with one SHOULD FIX item and three notes.
- **Cycle 1188, FIX:** S1, N1 and N2 were fixed (`e0d5bbfc`, `1df5ecbc`):
  - the schema read and its fallback are tested;
  - a null codec is refused like a blank one;
  - a defaulted codec the board does not list is named as the schema's default.
- **The full pre-merge gate** passed 16,935/0 in 32m04s.

