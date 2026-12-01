# CR-CRU-281 — an EDA capture and run record their tool versions

**Status:** COMPLETED (shipped 2026-12-01 on develop) · rulings taken from the user, 2026-12-01 (gap analysis `test-reports/work/cr281-gap-report.md`, read-only on `develop` @ `fd3044e0`)
**Type:** feature
**Priority:** medium. A newer Perfboard Studio may judge LVS differently from the one that captured the results.
**Depends on:** CR-CRU-278, CR-CRU-280
**Labels:** clients, eda, perfboard, gate-helper
**Phase:** design
**Design reference:** CR-CRU-246 (the capture's provenance); CR-CRU-277 (the ingest)

## Context

P1 (#1753 §5c): the capture records the document's hash, but not the Perfboard Studio or SKiDL version that produced
the results. If the venv's Perfboard Studio is upgraded, the committed results still pass, though the new version's
LVS or DRC may judge the same board differently.

Gap analysis settled what is already built and what is left (F1–F10):

- **Already built.** CR-CRU-246's capture writes `perfboard_studio_version` (from `initialize().serverInfo.version`)
  into every result file, and all 17 committed `/2` fixtures carry `"0.23.0"`. **Nothing reads it back** — `_load_record`
  checks only `format`, `document_sha256` and `result`. So the spec's first scope bullet is MET; what is left is the
  comparison, the SKiDL record, the envelope, and one defect.
- **The defect (N1).** CR-CRU-246 ruled that the capture falls back to `open_document`'s status when `serverInfo`
  states no version. The code reads a top-level `opened.get("version")`, but Perfboard Studio 0.23.0 puts it at
  `result.status.version`, so the fallback never fires and such a server records `null`.
- **No format bump is needed.** `/2` already carries the version field and `_load_record` ignores extra keys, so an
  optional new key costs no bump; `/3` would re-capture 17 fixtures and walk every netlist-less board into
  CR-CRU-283's N4.

## Scope — the user's rulings, 2026-12-01

- **R-F2 — the installed version (F2 option a + the capture-side check from b).** The ingest reads
  `importlib.metadata.version("perfboard-studio")` — stdlib only, so `crucible_gate` keeps its no-dependency rule —
  and compares it with the capture's recorded value as **plain strings**. There is no PEP 440 parser available and
  the CR declares no minimum version, so the comparison never speaks of newer or older. `PackageNotFoundError` is the
  normal CI case and is **silent**: never a failure, never a step. In addition the **capture** checks the running
  server's `serverInfo.version` against the capture interpreter's own metadata and says so when they differ — the
  split that let the committed fixtures be captured by a uv-tool server on `PATH` rather than the venv's.
- **R-F4 — a difference is a passing step (F4 option a1).** It is attached to `lvs-matches-schematic`, following the
  established "DRC warnings are passing steps of `drc-no-errors`" precedent, and **not** to `drc-no-errors` (whose
  one-step-per-warning assertion would break). No eighth check: the seven-check contract and the `crucible-events`
  codec are untouched, and no check is ever skipped.
- **R-F3 + R-F6 — SKiDL, recorded only, still `/2`.** With `--netlist` the capture records the `.net` header's tool
  string **verbatim** as an optional `netlist_tool` key (`"SKiDL (3.0.0)"`, `null` otherwise), read with a separate
  helper over `_sexp`, which also covers KiCad/Eeschema netlists. It is **never** added to `canonical_netlist` (that
  would change every digest and stale every `/2` capture) and never warned on: the circuit digest already proves the
  circuit, and SKiDL plays no part in Perfboard Studio's LVS/DRC verdict. The result format **stays `/2`**; the stub's
  "the result format's version goes up by one" is withdrawn.
- **R-F5 — the envelope, not the board (F5).** No `src/` change. The versions reach the board's run through the
  R-F4 step when they differ, and the client envelope gains `tools: {perfboardStudio, skidl}` (installed versions,
  `null` when absent) through the existing `_PERFBOARD_PROBE`, in the shape `gateHelper {apiVersion, version}` already
  set. A structured run field would need a new column, a schema bump and UI, and is a separate CR.
- **N1 is fixed in this CR.** The fallback reads `result.status.version`.

## Acceptance criteria

1. **A matching version is silent.** When the capture's `perfboard_studio_version` equals the installed
   distribution's, the ingest attaches no step and emits no warning, and the seven checks report exactly what they
   report today.
2. **A difference attaches one passing step to `lvs-matches-schematic`**, naming the captured version, the installed
   version and the re-capture command. The step **passes**: the check's own verdict and every other check's verdict
   are unchanged by it, and the run still reports seven checks.
3. **Direction is never claimed.** An upgrade and a downgrade produce the same wording; no "newer", "older" or
   ordering appears in the message or the code.
4. **`drc-no-errors` is untouched** — the version step never attaches there, and the one-step-per-DRC-warning
   assertion keeps passing.
5. **An absent distribution is silent about the COMPARISON.** With no `perfboard-studio` installed (the CI gate
   venv, every scratch venv), the ingest attaches no comparison step, emits no warning and fails nothing; the gate is
   runnable without the app. This silence is about a comparison that cannot be made — it does not suppress AC6.
6. **A capture that records no version is reported, not failed.** When `perfboard_studio_version` is `null`, a passing
   step on `lvs-matches-schematic` says so and names the re-capture; no check fails. **User ruling, 2026-12-01:** this
   holds EVEN WHEN no distribution is installed — a capture recording no version is a fact about the committed
   artifact, true whatever is installed, so AC6 governs the overlap and the step names no installed version.
7. **N1 — the fallback reads the right key.** When `initialize()` states no `serverInfo.version`, the capture records
   `open_document`'s `result.status.version`; a server stating neither records `null` (AC6's case). Covered by a stub
   that omits `serverInfo.version`.
8. **The capture flags a server/venv split.** When the running server's `serverInfo.version` differs from the capture
   interpreter's `perfboard-studio` metadata, the capture says so, naming both; an absent distribution is silent.
9. **`netlist_tool` is recorded verbatim and only with `--netlist`.** The value is the `.net` header's tool string as
   written; without `--netlist` the key is `null`. A netlist naming KiCad/Eeschema is recorded the same way.
10. **The digests do not move.** `canonical_netlist` and `netlist_digest` are byte-identical before and after this CR
    for all five `tests/fixtures/skidl-netlists/*.net`, and no committed `/2` capture goes stale.
11. **The format stays `/2`.** `RESULT_FORMAT` and `_PERFBOARD_RESULT_FORMAT` are unchanged, and a `/2` capture
    written before this CR (no `netlist_tool`) ingests with the key read as `null` and gates exactly as it does today.
12. **A SKiDL difference is never a step and never a warning**, including the write-back case where the committed
    header names an older SKiDL than the one installed.
13. **The envelope carries `tools`.** Every perfboard run's envelope holds `tools: {perfboardStudio, skidl}` with the
    installed versions, each `null` when its distribution is absent, sourced from the existing probe. No file under
    `src/` changes in this CR.
14. **The docs state it once.** `tests/fixtures/perfboard/README.md`, `docs/RUNBOOK.md`, the CHANGELOG's
    `[Unreleased]` and the result-format docstring in `perfboard.py` describe the comparison, the step, `netlist_tool`
    and the unchanged `/2`; no `/3` upgrade note is added, and no CR id enters `packages/crucible-gate`.

## Decided in implementation

Records of what the code does where the criteria were silent; no new requirement, no behaviour change.

- A result file with no `perfboard_studio_version` key is treated the same as `null`.
- A `""` or non-string captured version is compared as given, never as `null`, so `23` always differs.
- Only `run_lvs.json`'s version is compared; the other five files' versions are not read.
- The version step is attached only when `run_lvs.json` loads cleanly: a check failing for a missing or stale file
  carries no version step.
- The AC8 split check uses `serverInfo.version` only; a server stating only `status.version` is never compared with
  the venv.
- A netlist header stating no tool records `netlist_tool: null`, indistinguishable from a capture made without
  `--netlist`.
- "Verbatim" means after `_sexp` unescaping.
- The version step appears in the event stream only, never in the stdout `PASS` lines.
- The AC8 notice goes to stderr.

## Estimated size

3 points (gap analysis F9: ~2 points for the comparison, step, `netlist_tool`, N1 and docs, plus the envelope `tools`
field).

## Non-goals

- A minimum tool version, or any ordering of versions.
- Recording tool versions on the board as structured run data (`src/` change — its own CR, F5).
- Bumping the result format to `/3` (F6).
- Running SKiDL at capture time, or warning on SKiDL at all (F3).

## Close-out (2026-12-01)

Plan 292, four cycles. The gap analysis found the spec's first scope bullet ALREADY BUILT (CR-CRU-246's capture
writes `perfboard_studio_version`, and all 17 committed `/2` fixtures carry `"0.23.0"`) and nothing reading it back,
so the CR became the comparison, the SKiDL record, the envelope and one defect. The spec's assumed format bump was
withdrawn: `/2` already carries the version field and `_load_record` ignores extra keys.

- **User rulings (2026-12-01):** the installed version from `importlib.metadata`, silent when absent, plus a
  capture-side server/venv check; a difference as a passing step of `lvs-matches-schematic`; `netlist_tool` optional
  and record-only with the format staying `/2`; the versions in the ENVELOPE, not the board, so no `src/` change.
  Mid-cycle, the user ruled the AC5/AC6 overlap (`4e0306c0`): a null captured version is reported WHATEVER is
  installed, and AC5's silence is about a comparison that cannot be made.
- **Cycle 1100 (AC1-AC6, the ingest):** RED `c52f9c78`; RED2 `4a3d86a6` (the ruled overlap case); GREEN `47b538bb`.
  The RED pin `test_the_perfboard_module_names_no_direction_and_no_version_parser` passes from the start and goes red
  the day the comparison is written as an ordering.
- **Cycle 1101 (AC7-AC14, the capture and the envelope):** RED `9bd0f7b2` (four files, 1,128 lines; the five netlist
  digests pinned as LITERALS in both readers); GREEN `35444a1c`. N1 is fixed here: the fallback reads
  `result.status.version`, not the top-level `version` that never existed.
- **Cycle 1102, VERIFY:** PASS, no blockers. It recomputed the digest literals from the pre-CR code at `41d84119`
  and diffed normalised event streams over all three fixture dirs × 6 flag combinations: with 0.24.0 installed the
  only difference anywhere is the one passing step.
- **Cycle 1103, FIX (user-chosen):** the CHANGELOG restated to match the AC5/AC6 ruling, the fixtures README
  corrected (the ingest never reads `netlist_tool`), `tools` scoped to perfboard runs, `_judge` keeping
  `_lvs_matches`'s steps slot, two cosmetics, and this spec's `Decided in implementation` section
  (`ee3cbe39`, `0d36a476`, `4d05b132`, `8b7668c9`, `afa7b67b`).
- **Pre-merge gate (cycle 1103):** 15,818 passed, 0 failed, 5 suites, in 27m08s.
- **Carried to CR-CRU-283:** this CR renamed `_perfboard_module_missing` to `_perfboard_probe` and made the probe's
  output JSON, and its AC3 source pin rejects the word "newer" anywhere in `perfboard.py` — which CR-283's N4 option
  would trip. CR-283's gap analysis is refreshed against `35444a1c` before its RED.
- **Known gaps, accepted at sign-off:** the `tools` scoping (FIX item 3) carries no test, since test files were
  off-limits to the FIX agent; and the server/venv split notice is proven against the stub only, the venv having no
  `perfboard-studio` installed.

## Sequencing

CR-CRU-283 touches the same `_PERFBOARD_PROBE`/`_perfboard_module_missing` and `perfboard.py` capture surface. With no
format bump the two are independent apart from merge conflicts, so they run one after the other, never side by side on
the same track (F8). The `netlist_tool` helper must stay out of the canonical form so CR-CRU-283's component
comparison keeps working on `canonical_netlist`.
