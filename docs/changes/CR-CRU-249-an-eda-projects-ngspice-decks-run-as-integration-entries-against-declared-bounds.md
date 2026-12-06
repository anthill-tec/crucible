# CR-CRU-249 — an EDA project's ngspice decks run as integration entries against declared bounds

**Status:** COMPLETED (shipped 2026-12-03 on develop) · revived by the user on 2026-12-02 ("Revive, re-cut on traits") after its 2026-12-01 deferral, and
re-cut onto CR-CRU-278's capability declaration · Pre-review: done. The first gap analysis is
`test-reports/work/cr249-gap-report.md`; the revival's gap analysis is `test-reports/work/reports/cr249-gap2-report.md`,
ruled by the user on 2026-12-02 (all recommendations accepted).
**Type:** feature
**Priority:** low. P1 has no simulations yet. 0.5.0 is unreleased, so the shape lands with the rest of the EDA set and
needs no migration.
**Points:** 8
**Depends on:** CR-CRU-278 (the capability map and tool tables), CR-CRU-279 (`env` on a tool table), CR-CRU-248 (the
precedent for a tool that needs no interpreter)
**Labels:** clients, eda, schema
**Phase:** design
**Design reference:** CR-CRU-278 (no capability, no step and no warning; a tool table named by its trait;
`[[eda.perfboard.boards]]` as tier entries keyed `module/layout/<stem>`); CR-CRU-279 (`_declared_env`); CR-CRU-248
(`drc` needs no interpreter; `ngspice` is looked up like `kicad-cli`); CR-CRU-244 (a streamed eda run that relays its
own crucible-events); `docs/research/PRD-crucible-v2.md` §4.4

## Context

A circuit is simulated with ngspice: a SPICE deck (`.cir`) runs in batch mode (`ngspice -b deck.cir`) and its `.meas`
lines print measured values, such as a peak voltage or a rise time. A project wants each measurement held inside bounds,
and wants a broken deck or a measurement outside its bounds to fail its tests on the board.

Today an EDA project can only do that by writing an `eda-gate` script that runs ngspice, reads its output and calls
`crucible_gate.check` per bound. This CR makes a deck a declared thing: the project names the deck and its bounds in
`crucible.toml`, and the eda client runs it, reads it and files it.

CR-CRU-278 put the EDA declaration on capabilities: `[eda.traits]` maps each capability to the one tool the client
honours, and each tool has its own table. This CR adds the capability `sim`, honoured by `ngspice`, with an
`[eda.ngspice]` table.

**Measured on ngspice-47 (2026-12-02), every capture run with a scratch `HOME` and an empty environment
(`test-reports/work/cr249-captures/`: `cr249-capture.sh`, its decks, and each run's stdout, stderr and exit code).**
The re-capture with a scratch `HOME` printed every measurement identically to the first capture under the real `HOME`;
only the timing and memory lines differ.

| # | Deck | Exit | What it shows |
|---|---|---|---|
| C1 | `rc.cir` (`.meas tran vmax MAX v(out)`) | 0 | stdout: `vmax                =  4.96629e+00 at=  5.00000e-03`, under a `Measurements for Transient Analysis` header. The name is padded to 20 columns; the value is in exponent form with a 6-digit mantissa; a tail follows. |
| C2 | `broken.cir` (title and `.end` only) | 1 | stdout holds only the banner and `Circuit:`. stderr: `Error: incomplete or empty netlist` / `or no ".plot", ".print", or ".fourier" lines in batch mode;` / `no simulations run!` |
| C3 | `failed-meas.cir` (`WHEN v(out)=10`, never reached; plus `vmax`) | 0 | `tcross` is ABSENT from stdout; `vmax` is printed. stderr: `Error: measure  tcross  when(WHEN) : out of interval` and the line `.meas tran tcross when v(out)=10 failed!` (indented one space) |
| C4 | `trig-targ.cir` | 0 | `trise               =  2.19721e-03 targ=  2.30307e-03 trig=  1.05862e-04` |
| C5 | `mixed-case.cir` (`.meas tran VMax …`) | 0 | the name is printed lowercased: `vmax                =  4.96629e+00 …` |
| C6 | `find-avg.cir` | 0 | `vat2m               =  4.32299e+00` (FIND…AT has no tail); `vavg                =  4.41855e+00 from=… to=…` |
| C7 | `control.cir` (a `.control` block with `meas` and `print vmax`) | 0 | no `Measurements for` header; the measurement line `vmax                =  4.96629e+00 at=…`, then the `print` line `vmax = 4.966295e+00` at a different precision |
| C8 | `ngspice --version` | 0 | `** ngspice-47 : Circuit level simulation program` |

A batch deck's stdout ends with memory statistics, including `Stack = 0 bytes.`: a label, `=` and a bare integer.

## Specification

### §S1 — The declaration

```toml
[eda.traits]
sim = "ngspice"

[eda.ngspice]
env = { SPICE_LIB_DIR = "lib" }        # optional, CR-CRU-279's form

[[eda.ngspice.decks]]
deck = "sim/rc.cir"                    # required
[eda.ngspice.decks.meas]               # optional; TOML attaches it to the deck above
vmax  = { min = 3.5, max = 3.8 }
trise = { max = 2.5e-3 }               # one side may be open
```

1. **The capability.** `sim` joins the vocabulary, honoured only by `ngspice`. Every refusal that lists the vocabulary
   names `sim (ngspice)` after `drc (kicad)`.
2. **Agreement.** `sim = "ngspice"` with no `[eda.ngspice]` table is refused, naming the table; an `[eda.ngspice]` table
   with no `sim` trait is refused, naming the trait. `[eda.ngspice]` with no deck, or `decks = []`, is refused naming
   `[[eda.ngspice.decks]]`.
3. **Closed tables.** `[eda.ngspice]` holds only `decks` and `env`. A deck holds only `deck` and `meas`. A bound holds
   only `min` and `max`.
4. **`deck`.** Required. A path to an existing file ending in `.cir`, relative to the project directory or absolute.
   Any other suffix, a missing file or a directory is refused naming `[[eda.ngspice.decks]] deck`.
5. **`meas`.** Optional. Each key is a measurement name; each value is a bound. With no `meas`, or an empty one, the deck
   is checked only for running.
6. **A bound.** At least one of `min` and `max`. Each is a finite number of any sign (an integer or a float; not a
   boolean, not `nan`, not `inf`). When both are present, `min` ≤ `max`.
7. **A measurement name.** Refused if it is `runs` in any case, contains whitespace or `=`, or equals another name of
   the same deck once both are lowercased (ngspice prints names lowercased, C5).
8. **`env`.** CR-CRU-279's form, through the same validator: literal values, the declared value wins, protected names
   are refused. It is applied to ngspice's runs and to no other child.
9. **Entries.** Each deck is a tier entry keyed `integration/sim/<deck stem>`, with framework `eda-ngspice`. Two decks
   whose files share a stem are refused naming both. A deck key equal to a `[targets]` key is refused naming both.
10. **The schema.** The declaration schema goes to version 12: `traits.map` gains `sim: ["ngspice"]`, and a
    `tables.ngspice` is named by `sim = "ngspice"` with its array `decks`. The harness gains the forms this needs: a
    path with the `.cir` suffix (as today), a finite number of any sign, a mapping whose values are bounds tables with
    `min` ≤ `max`, and a sub-table inside an array element. The schema and its harness agree, as every table's do.

### §S2 — Where a deck runs

There is no `sim` verb. A deck is an `integration` entry, so it runs wherever entries run, with no further wiring:

- the `integration` tier verb, and `integration --entry integration/sim/<stem>`;
- `regression`, where each deck files its own run beside the pytest run;
- the pre-merge gate, where each deck is a suite under `integration`, and `--suites` scopes it.

A deck is its own dispatch class. It is neither a pytest entry nor a gate script:

- it never joins the pytest selection, so `regression` never drops it silently;
- it never probes `crucible_gate` or launches through the gate-script path.

### §S3 — The interpreter and `ngspice`

1. **No interpreter for decks.** CR-CRU-278's rule that "Required is the verb's" is refined: the tier verbs,
   `regression` and the gate require a declared `[eda] python` only when an entry they run spawns one. A run whose
   entries are all decks needs none, as CR-CRU-248's `drc` needs none. A tier that mixes pytest entries and decks still
   refuses with no interpreter, as today.
2. **Board health without the helper.** A deck run still checks the board's health and reads its body limit; it does
   not probe `crucible_gate` or the Perfboard wheel. A run with only decks carries no `gateHelper` in its envelope.
3. **`ngspice`.** It is found on the child's `PATH`, which is venv-first when an interpreter is declared, exactly as
   `drc` finds `kicad-cli`. It is checked once per invocation, only when a deck is among the entries, before any run
   opens. Missing, the verb refuses naming `ngspice` with a hint to install it or put it in the venv's `bin/`, and posts
   nothing.
4. **The gate's order.** In the gate, the `ngspice` refusal comes where today's interpreter refusals come: after the
   check and drc stages.

### §S4 — One deck's run

1. The client opens a run (framework `eda-ngspice`, tier `integration`) and writes its `run-start` total:
   1 + the number of declared measurements.
2. It runs `ngspice -b <deck file name>` in the deck's directory, inside the hermetic wrap when `--hermetic` is on,
   with `[eda.ngspice] env` applied before the wrap. ngspice's **stdout goes to a file** under the run's reports
   directory; its stderr is echoed and logged as any child's is.
3. After ngspice exits, the client reads the stdout file (§S5) and writes one case per name, then the run's end. The
   suite of every case is the declared `deck` path.
   - **`runs`:** passes when ngspice exits 0. On a non-zero exit it fails, and its message is ngspice's stderr,
     stripped and capped at 20 lines.
   - **Each declared measurement:** passes when its value lies within its bounds, inclusive. Otherwise it fails with
     `<name> = <value> outside [<min>, <max>]`, where `<value>` is the value's text exactly as ngspice printed it
     (`4.96629e+00`, `2.19721e-03`), an open side written `-inf` or `inf`; or with `<name> was not measured`
     (§S5).
4. While each case is written, one summary line per case is printed to stderr, in place of ngspice's console.
5. The run closes with `runnerExit` = ngspice's exit code. Its `raw` is ngspice's **stderr**: empty for a clean deck,
   the netlist error for a broken one, the `failed!` lines for a failed measurement. **No passing measured value is
   ever posted to the board**; a value appears only in a failing case's message.
6. **SIGTERM.** A SIGTERM while ngspice runs kills ngspice's process group and aborts the run, which holds its
   `run-start` total and no case.

### §S5 — The reading rule

1. **Only stdout** is read, from the file of §S4.2.
2. **Anywhere in it.** The read is not confined to the `Measurements for … Analysis` block, because a `.control` deck
   prints none (C7).
3. **A measurement line** is a line matching `^\s*(?P<name>\S+)\s*=\s*(?P<value>[-+]?\d+(?:\.\d*)?[eE][-+]?\d+)(?=\s|$)`:
   - the name is compared lowercased with the declared name lowercased;
   - the value must be in exponent form, which excludes `Stack = 0 bytes.`; a value not in exponent form, `nan` and
     `inf` included, does not count, and the measurement is not measured;
   - anything after the value (`at=`, `targ=`/`trig=`, `from=`/`to=`) is ignored.
4. **The first matching line wins.** In C7 that is the measurement line (`4.96629e+00`), not the `print` line.
5. **Not measured.** With no matching line the message is `<name> was not measured`. When a stderr line matches
   `^\s*\.meas\S*\s+\S+\s+<name>\s.*failed!` (case-insensitive), ngspice's `Error: measure  <name> …` line is appended:
   `tcross was not measured: Error: measure  tcross  when(WHEN) : out of interval` (C3).
6. **A non-zero exit** fails `runs` and leaves every declared measurement not measured (C2).
7. **Exit 0** passes `runs` even when a measurement failed (C3).
8. **Precision.** Values are compared as ngspice prints them, to 6 significant digits; a bound with `min` = `max` passes
   only at the printed value.

### §S6 — Docs

README and RUNBOOK state: the trait and the table; the bounds rule; the `runs` case; the key `integration/sim/<stem>`;
the reading rule (first exponent-form line, names lowercased, not confined to the block); that no passing value reaches
the board and that `raw` is ngspice's stderr; that a deck-only project needs no interpreter; and that `--hermetic` gives
ngspice a scratch `HOME`, so a user `~/.spiceinit` is not read under it. The CHANGELOG's `[Unreleased]` gains the entry.

The vocabulary strings that list `netlist (skidl), layout (perfboard), drc (kicad)` add `sim (ngspice)`
(README, RUNBOOK, CHANGELOG). The stale words are corrected: the eda client's docstring and the schema harness's
docstring, which omit `drc`, and the PRD §4.4's "declaration schema (version 8)" and "KiCad and ngspice join the
vocabulary in their own CRs".

## Acceptance criteria

- **AC1 — The declaration is read or refused.** A project declaring `sim = "ngspice"` with one deck and two bounds is
  read, and its deck is an entry keyed `integration/sim/<stem>`. Each refusal of §S1 is proven by its own case, posts
  nothing and names what it refuses: the trait without the table and the table without the trait; no deck and
  `decks = []`; an unknown key in each of the three closed tables; a deck that is missing, a directory, or not `.cir`;
  a bound with neither side, with a boolean, `nan` or `inf`, and with `min` > `max`; a measurement named `runs` or `RUNS`,
  one with whitespace or `=`, and two names equal once lowercased; two decks sharing a stem; a deck key equal to a
  `[targets]` key; and a protected `env` name. A deck with no `meas` is read. Every refusal that lists the vocabulary
  names `sim (ngspice)`.
- **AC2 — In bounds and out of bounds.** Against C1's recorded output, a deck bounding `vmax` within `[4.9, 5.0]` files
  a passing run of 2 cases, `runs` and `vmax`. Bounded to `[3.5, 3.6]`, `vmax` fails with
  `vmax = 4.96629e+00 outside [3.5, 3.6]` (the value as ngspice printed it), `runs` passes, and the run fails. A bound
  with only `max` writes its open side
  `-inf`; with only `min`, `inf`.
- **AC3 — The reading rule.** Against the recorded outputs: C4's `trise` and C6's `vat2m` and `vavg` are read past their
  tails; C5's `VMax` is read when declared as `VMax`; C7's `vmax` is read as `4.96629`, the measurement line, not the
  `print` line; a declared measurement named `stack` in a batch deck is not measured, not `0`.
- **AC4 — Not measured and broken.** Against C3, `tcross` fails with
  `tcross was not measured: Error: measure  tcross  when(WHEN) : out of interval`, while `runs` and `vmax` pass. Against
  C2, `runs` fails with stderr's three lines, every declared measurement fails as not measured, and the run's
  `runnerExit` is 1.
- **AC5 — What reaches the board.** For a passing deck, the stored run's `raw` is empty and no field of the run carries
  the passing value; for C3 the `raw` is the `failed!` stderr. The run's `run-start` total is 1 + its declared
  measurements, and every case's suite is the declared `deck` path.
- **AC6 — Every run path reaches a deck.** One project with a pytest entry and a deck: `integration` runs both, each
  filing its own run; `integration --entry integration/sim/<stem>` runs only the deck; `regression` files the deck's
  run beside the pytest run; the pre-merge gate shows the deck as its own suite under `integration`, and `--suites`
  naming only the deck runs only the deck.
- **AC7 — No interpreter for decks.** A project whose only entries are decks, with no `[eda] python`, runs
  `integration`, `regression` and the gate, and the envelope carries no `gateHelper`. A tier that mixes a pytest entry
  and a deck with no interpreter is refused as today.
- **AC8 — `ngspice` is required, and only for decks.** With no `ngspice` on the child's `PATH`, every run verb that
  would run a deck refuses naming `ngspice`, with the install hint, and posts nothing; in the gate, that refusal comes
  after the check and drc stages. A project with no deck never looks for `ngspice`. With a venv declared, an `ngspice`
  in the venv's `bin/` is the one run.
- **AC9 — `env`, `--hermetic` and SIGTERM.** `[eda.ngspice] env` reaches ngspice's process and no other child's; under
  `--hermetic` ngspice runs inside the wrap with a scratch `HOME` and the declared `env` kept. A SIGTERM while ngspice
  runs aborts the run, which holds its `run-start` total and no case.
- **AC10 — The schema.** The declaration schema is at version 12, states `sim = "ngspice"` and the `ngspice` table with
  its `decks`, `meas` bounds and `env`, and its harness agrees with the client on every case of AC1.
- **AC11 — Docs.** README, RUNBOOK and the CHANGELOG say what §S6 lists; the stale words of §S6 are corrected.
- **AC12 — Invariants.** This CR adds no line to `clients/_crucible_*.py`. No added line under `clients/`, `src/`,
  `public/`, `tests/` or `packages/` carries a CR id or an AC label. The tests that used `sim = "ngspice"` as the example
  of an unknown capability use another word. The tests run no real ngspice: a stub `ngspice` replays the recorded
  captures, copied verbatim into the test fixtures from `test-reports/work/cr249-captures/`.

## Risks

- **Uncaptured output forms.** A name longer than 20 columns, an AC or complex measurement, two analyses' blocks, and a
  name repeated by a `.control` loop were not captured. The first-match rule decides each deterministically.
- **No deck timeout.** A deck that never ends holds the run until it is signalled.
- **A typo looks like a failed measurement.** A declared name that the deck never measures is reported not measured,
  with no stderr detail; the client cannot tell the two apart.

## Non-goals

- A `sim` verb (user, 2026-12-02): a deck is a tier entry, as a Perfboard layout is.
- Recording ngspice's version on the run (user, 2026-12-02), and an ngspice version floor.
- A "not a number" failure (user, 2026-12-02): a value not in exponent form is not measured.
- Deck suffixes other than `.cir` (user, 2026-12-02).
- A per-deck tier: every deck is `integration`.
- PySpice: a pytest entry under CR-CRU-242 covers it.
- Waveform files, a run timeout, and storing measured values on the board.

## Close-out (2026-12-03)

Plan 296. The revival's gap analysis re-cut the deferred form onto CR-CRU-278's capability declaration; the user
accepted every recommendation (no `sim` verb, decks as `integration/sim/<stem>` entries, no interpreter for a deck-only
run), and the fixtures were re-captured from real ngspice-47 with a scratch `HOME`.

- **Cycle 1117 (§S1, schema v12):** RED `a6bdece7` (the declaration's reads and refusals, the schema harness's new forms;
  the tests that used `sim` as the unknown capability now use `thermal`); GREEN `616e8a4b`.
- **Cycle 1118 (§S4, §S5):** RED `f71572fa` (the captures copied verbatim into `tests/fixtures/ngspice/`, a stub
  `ngspice` replaying them); GREEN `fc2792e3`. AC9's `--hermetic` clause moved to 1119: the tier verbs take no
  `--hermetic`, only the gate does.
- **Cycle 1119 (§S2, §S3, §S6):** RED `84f64d36`; GREEN `d1743c3f` (`regression` had dropped a deck silently, and the
  gate ran one without its declared `env`); docs `6798a350`.
- **Cycle 1120, VERIFY:** PASS, no must-fix; it re-ran every suite and ran real ngspice-47 against a throwaway board,
  read the same as the stub.
- **Cycle 1121, FIX (user-chosen):** a failing measurement shows its value as ngspice printed it (§S4.3 and AC2 revised,
  `34678106`); the 20-line stderr cap is proven; stale docstrings (`c2ad60d7`, `75150827`). VERIFY's SHOULD-FIX 2 — a
  gate refused before its suites ran still posts an agent unregister and a gate milestone, pre-existing — became
  CR-CRU-289.
- **Pre-merge gate (cycle 1121):** 16,397 passed, 0 failed, in 28m57s (bun 5,236, python unit 4,211, python integration
  6,950).

## Rulings — 2026-12-02 (revival)

The user accepted every recommendation of the revival's gap analysis: R1 `[[eda.ngspice.decks]]` with `deck` and a
`meas` sub-table; R2 `meas` optional; R3 `.cir` only; R4 no `sim` verb; R5 the fixed tier `integration/sim/<stem>`;
R6 the framework `eda-ngspice`; R7 no "not a number"; R8 the first exponent-form line anywhere in stdout; R9 stdout to a
file and `raw` = stderr; R10 no `sim` field in the envelope; R11 no tool version; R12 SIGTERM holds the total and no
case; N6 the captures re-taken with a scratch `HOME` (done the same day: every measurement printed identically);
B2 no interpreter for a deck-only run.

**After VERIFY (cycle 1120, 2026-12-02):** a failing measurement's message shows the value's text exactly as ngspice
printed it (§S4.3), so AC2's literal is `vmax = 4.96629e+00 outside [3.5, 3.6]`; it was `4.96629`, Python's `g` form,
which showed `2.19721e-03` as `0.00219721`.

## Deferred — 2026-12-01 (superseded by the revival)

The first form declared a deck as a `[targets]` entry with `framework = "eda-sim"` and a `sim` verb. Its gap analysis
found that CR-CRU-278 had retired that per-tool shape, that the capability was reachable through an `eda-gate` script,
that it had no consumer, that it broke the interpreter preflight either way, that its "not a number" case was
unreachable, and that its console `raw` would post every passing value. The user deferred it. The re-cut above answers
each of those findings.
