# CR-CRU-283 — a Perfboard capture compares the components a netlist names, and a stale gate wheel is named as such

**Status:** COMPLETED (shipped 2026-12-01 on develop) · rulings taken from the user, 2026-12-01 (gap analysis `test-reports/work/cr283-gap-report.md`, read-only on `develop` @ `571cac8e`)
**Type:** feature
**Priority:** medium. LVS can pass against a board that lacks a part the design has, or carries a part of the wrong value.
**Depends on:** CR-CRU-280, CR-CRU-281
**Labels:** clients, eda, perfboard, gate-helper
**Phase:** design
**Design reference:** CR-CRU-280 (the capture's import compare, format `/2`, the gate-wheel probe); CR-CRU-281 (the version step, `_perfboard_probe`, the unmoved digests)

## Context

Filed from CR-CRU-280's VERIFY (cycle 1098, notes N3 and N4). Gap analysis narrowed both.

**N3 — components are not compared.** `_compare_nets` compares nets only; the import's own
`missing_components`/`suggested_parts` answer is thrown away (the capture keeps `ok`). But the hole is **narrower than
the stub says**: `canonical_netlist` already includes each part's value, so a changed value or an added part moves the
netlist digest and fails all seven checks as STALE. The real gap is what happens **after a re-capture of a board
nobody fixed**: the digest matches again and every check passes, with the document still missing the part or carrying
the wrong value. An existing real-server test asserts that passing result as correct
(`test_a_perfboard_capture_runs_against_the_real_perfboard_studio_server.py:415-446`).

**N4 — a stale gate wheel is mis-named.** A board **without** `netlist`, run with a `/1`-reading wheel over a
committed `/2` capture, fails with "states format /2, not /1; re-capture" — advice that cannot fix it. The gap
analysis showed **the stub's own proposed fix cannot work**: that message is printed by the already-installed stale
wheel's code, which this CR cannot change. Only the client's probe, which runs before the wheel does, can stop it.

**`crucible-gate` has never been released.** It and both result formats sit under `[Unreleased]`, so no released user
can hold a stale wheel or a `/1` capture. That cuts the cost of N4's fix to nothing a user will feel.

## Scope — the user's rulings, 2026-12-01

- **R1 — the comparison runs at the GATE, over the committed files.** The `.perf` is plain JSON holding each part's
  `ref`, `value` and placement, and the ingest already reads those bytes for their checksum. It is compared with
  `canonical_netlist(...)["components"]`. No new Perfboard Studio call, no capture change, no re-capture, no format
  bump — and **every capture already committed gets the check at once**. The capture-side design was rejected: it
  rests on three unmeasured server behaviours (whether `missing_components` names a part on no net, whether a
  listing call exists, whether a re-import updates values) and would break two committed test files that can only be
  re-run where the real server is installed.
- **R2 — a differing VALUE fails**, compared as PLAIN TEXT, naming the part and both values. No unit normalisation:
  `2k2` and `2200` are different strings and that is the rule, consistent with CR-281's no-parsing ruling.
- **R3 — an EXTRA part on the board is NOTED, never failed.** A part the netlist does not name is reported as a
  passing step naming it: mounting hardware, test points and hand-added parts are legitimate on a perfboard. A part
  the netlist names but the document lacks still FAILS. An **unplaced** part (present in the `.perf`, no placement)
  counts as MISSING and fails — the gap analysis's recommendation, adopted here and open to the user's objection at
  approval.
- **R5 — N4 option A.** A gate wheel whose result format is not the client's is refused for **every** perfboard
  board, not only one declaring a netlist: drop the `netlist and` condition (`eda-crucible.py:1852`) and the then-unused
  `netlist` parameter of `_perfboard_probe`/`_gate_preflight`. Since CR-281 the probe already reads the format on
  every perfboard run, so the probe itself does not change. **Client-only, so `perfboard.py` is untouched and
  CR-281's source pin is never in question.** Option B was rejected: it cannot fix the reported case, and its wording
  would force either an ordering in the code, a narrowed pin (the skill's Rule 16 forbids it) or reversing a ruling
  the user made the same day.
- **R6 — the result format stays `/2`.** A `/3` would re-capture 17 fixtures, touch ~12 files, and bring N4's wrong
  advice back for every board.
- **R7 — one CR.** 3 points; nothing forces a split.

## Prerequisite, before RED — DONE

A real fixture was required, because fixtures are never hand-written or edited and no committed capture covered
"re-captured against changed components, document not fixed". The orchestrator captured it on 2026-12-01 against the
PATH-installed Perfboard Studio 0.23.0:
`tests/fixtures/perfboard/led_board_from_netlist-results-changed-components/` (6 files), from
`led_board_from_netlist.perf` with `--netlist led_board-changed-circuit.net`, by the command the fixtures README
states. It exited 0, its `netlist_digest` is `80d27946…7905e` (so it is FRESH, not stale), and **all seven checks pass
over it today** with `netlist_import.json` reporting `{"matches": true, "missing": [], "extra": [], "changed": []}` —
the N3 defect, captured. The netlist names `D1` red, `R1` `2k2`, `R2` `470`; the document holds `D1` red and `R1` `1k`,
so it carries BOTH a value difference and a part missing on no net.

**No second capture is needed.** The extra-part case (AC4) and the unplaced-part case (AC5) are exercised as UNIT
tests over the comparator, which is a pure function of (the document's `components` list, `canonical_netlist`'s
`components`): synthetic inputs to a pure function are not fixtures, so the "real captures only" rule is not bent.
The end-to-end proof of N3 uses the real capture above.

One correction the capture produced: the gap analysis said the document's parts could be read from `open_document`'s
status. They cannot — `status.components` is a COUNT. The parts are read from the `.perf` document itself, whose
bytes the ingest already loads for `document_sha256`. Its shape is `{"formatVersion": 1, "components": [{"ref",
"value", "anchor", "footprintId", "id", "locked", "mirrored", "rotation"}, …], "nets", "board", "conductors",
"cuts", "meta"}`.

## Acceptance criteria

1. **A part the netlist names and the document lacks fails `lvs-matches-schematic`**, naming the part — including
   when that part sits on NO net, which passes today (the N3 case).
2. **A part missing AND on a net reports both faults in one message**; the check fails once, not twice.
3. **A differing value fails**, naming the part and both values, compared as plain strings. `1k` vs `2k2` fails;
   nothing normalises units; no "newer"/"older"/ordering wording anywhere.
4. **An extra part the netlist does not name is a PASSING step naming it** — no check fails because of it.
5. **A part present but unplaced counts as missing** and fails, naming it.
6. **The component list is capped** at `ISSUE_LIMIT` (10) with a "… and N more" remainder, exactly as `_lvs_matches`
   caps its issues. No unbounded list reaches a message.
7. **A `.perf` whose shape cannot be read fails `lvs-matches-schematic`, naming the document** — never skipped. The
   reader checks the SHAPE (a `components` list of objects with a string `ref`), never `formatVersion ==` a number, so
   a Perfboard Studio upgrade that adds fields does not fail healthy boards. The parts are read from the `.perf`
   document, NOT from `open_document.json`, whose `status.components` is a count.
8. **A component fault fails `lvs-matches-schematic` alone.** The other six verdicts are unchanged, the run still
   reports seven checks, and the fault replaces CR-281's version step exactly as a net fault already does.
9. **A board declaring no netlist gets no component check** and gates exactly as it does today.
10. **A capture whose netlist digest differs is still all-seven STALE**; the component check is not reached.
11. **Nothing already committed moves.** `canonical_netlist` and all five `tests/fixtures/skidl-netlists/*.net`
    digests are byte-identical (CR-281 AC10 stays green), `RESULT_FORMAT` and `_PERFBOARD_RESULT_FORMAT` stay
    `crucible-perfboard-result/2`, and every pre-283 `/2` capture gets the new check with no re-capture.
12. **N4: a gate wheel whose result format is not the client's is refused for EVERY perfboard board**, before any
    POST, and the stale wheel's ingest never runs — so its wrong advice is never printed. The refusal no longer says
    "so it cannot check a board's netlist" (false for a netlist-less board) and names the install help's upgrade
    lines. Its wording claims no direction between formats.
13. **A probe answer that cannot be read, or a wheel stating no `RESULT_FORMAT`, is refused with a reason that names
    what was unreadable** — now reached by every perfboard board, not just one with a netlist.
14. **The docs state the new rule once**, at each place that states the old one: `CHANGELOG.md:27-28` and `:114`,
    `docs/RUNBOOK.md:1124-1127` (which quotes the refusal verbatim), and the client module docstring
    (`eda-crucible.py:93-95`). CR-280 §S4 is a historical record and is NOT edited. Docs are reviewed, never tested.
15. **The boundaries hold**: `crucible_gate` stays standard-library only (`json` suffices), the gate starts no MCP
    server, and no CR id enters `packages/crucible-gate`.

## Decided in implementation

Records of what the code does where the criteria were silent. The first is new behaviour, added in the FIX cycle
after VERIFY; the rest record behaviour as built.

- **A `ref` the document holds more than once fails `lvs-matches-schematic`, naming it** — whether or not the netlist
  names it, and even when every copy matches. No copy is picked to compare, so a good copy never hides an unplaced or
  wrong-valued one. (NEW in the FIX cycle.)
- The comparison reads the board's parts only through the `.perf` document; `run_lvs.json` is not read for them, and
  `open_document.json`'s `status.components` is a count and is never read.
- An extra part is a passing step even when the native LVS verdict fails; a component fault suppresses all steps,
  the extras' and CR-281's version step alike.
- Values compare as plain strings after no normalisation, so `1k` and `1000` differ.
- Footprints, `lib` and `part` are not compared: the KiCad and Perfboard footprint ids are different namespaces.
- A document with no `components` key at all fails, naming the document.
- A component fault names the edit to make in Perfboard Studio — add and place the part, set its value to the
  netlist's, delete a duplicate's extra copies — then the re-capture. It does not offer a re-import: R1 records that
  nobody measured whether a re-import adds a part on no net or sets a value. A net fault keeps its re-import advice.
- A net fault and a component fault reported together state each piece of advice once: the re-capture command is
  named by the net fault, and the parts' edit is to be made before that re-capture.
- The probe refusal tells its two unreadable cases apart: a module stating no `RESULT_FORMAT` "states no result
  format"; an answer that cannot be read is named as such, the format it reads being unknown.

## Tests to migrate

- `AFormatOneGateWheelStillRunsABoardWithoutANetlistTest` — INVERTED: the board is now refused before any POST and the
  ingest never runs.
- `AFormatOneGateWheelIsRefusedForABoardWithANetlistTest` — unchanged.
- `test_an_eda_perfboard_board_is_gated_against_its_declared_netlist.py:4, 24-26, 435-472` pins the netlist-only rule
  and is revised with it.
- The format-one interpreter fixture `eda_gate_interpreter.format_one_perfboard_gate_python` already exists and is
  reused.

## Estimated size

3 points.

## Non-goals

- Bumping the result format to `/3` (R6).
- Comparing footprints, `lib` or `part`: the KiCad and Perfboard footprint ids are different namespaces, and the
  `.perf` carries no `lib` or `part`.
- Any capture-side change, any new MCP call, and any Perfboard Studio call at gate time (R1).
- N4 option B (R5).
- LVS itself (Perfboard Studio's).

## Close-out (2026-12-01)

Plan 293, four cycles. Filed from CR-CRU-280's VERIFY (N3, N4); the gap analysis narrowed BOTH and killed the stub's
own designs for each.

- **What the gap analysis changed.** N3's hole is narrower than the stub said: `canonical_netlist` already carries
  each part's value, so a changed value or an added part fails all seven as STALE. The real gap is a board
  **re-captured without being fixed**, which passed. N4's proposed fix **could not work**: the misleading
  "re-capture" advice is printed by the already-installed stale wheel, which this CR cannot change. The capture-side
  component design was rejected for resting on three unmeasured server behaviours and for breaking two committed
  real-server tests; the ruled design reads the `.perf` the ingest already loads, so EVERY committed capture gained
  the check with no re-capture and no format bump.
- **The fixture (prerequisite).** `led_board_from_netlist-results-changed-components/` was captured by the
  orchestrator against the PATH-installed real 0.23.0 server. It passed all seven checks when captured — the defect,
  recorded — and the gate now fails `lvs-matches-schematic` over it. Capturing it corrected the gap analysis: the
  document's parts are NOT in `open_document.json` (`status.components` is a COUNT) but in the `.perf` itself.
- **Cycle 1104 (N3, AC1-AC11):** RED `ffa82fdc`; GREEN `9183d542` (`_compare_components`, `_document_parts`,
  `_with_parts`). The orchestrator ruled the comparator's contract (`(ok, detail, steps)`, matching `_lvs_matches`),
  that a fault carries no steps, and that extra-part steps are uncapped while the detail caps at `ISSUE_LIMIT`.
- **Cycle 1105 (N4, AC12-AC15):** RED `d3691503` (four stale-wheel variants, built by rewriting a scratch venv's
  `perfboard.py`); GREEN `8825db9e` (client-only: the `netlist` condition and parameter dropped, the refusal
  reworded). Client-only is why CR-281's source pin was never in question.
- **Cycle 1106, VERIFY:** PASS, no blockers. 369 methods / 770 records re-run independently; it reconciled RED's 60
  against GREEN's 54 methods / 65 records (subtests counted singly; RED's count differed because an assertion failed
  before its subtest loop ran).
- **Cycle 1107, FIX (orchestrator-scoped from VERIFY):** the README's surviving netlist-only rule, a component fault
  that advised a re-import R1 records as UNMEASURED, a silently-ignored duplicated `ref`, the two unreadable-probe
  cases sharing one wrong message, the fixtures README's now-false line, the gate docstring, and doubled advice
  (`0611267d`, `2e87722b`, `5c62a30c`, `7366a6fd`, `7723e9cb`, `42740676`, `734b79ff`, `1c21d90c`).
- **Pre-merge gate (cycle 1107):** 16,018 passed, 0 failed, 5 suites, in 28m21s.
- **Rulings the user gave:** R1 at the gate over committed files; R2 values fail, plain strings; R3 an extra part is
  noted not failed, an unplaced part counts as missing; R5 option A; R6 no format bump; R7 one CR.
- **Known gaps, accepted at sign-off:** FIX items 2, 3 and 7 carry no new tests (only item 4's were approved), so the
  exact new advice wording is not pinned; and the duplicated-`ref` failure is behaviour beyond the original ACs,
  recorded in `Decided in implementation`.
