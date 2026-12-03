# CR-CRU-289 — a gate refused before its suites ran records nothing

**Status:** COMPLETED (shipped 2026-12-03 on develop) · from CR-CRU-249's VERIFY (cycle 1120, SHOULD-FIX 2), filed on the user's ruling of
2026-12-02 · revised after gap analysis, 2026-12-03 (ruling R1(a); R2 and R3 no change)
**Type:** fix
**Priority:** low
**Depends on:** none
**Labels:** clients, gate
**Phase:** design
**Design reference:** `clients/_crucible_axi.py`:

- `run_verb`: "A gate that a hard stop refused before its runner started ran nothing, so it records nothing";
- `record_gate_outcome`: the one milestone a finished gate owes;
- `gate_verdict`: cr-close's verdict.

Also CR-CRU-249 AC8; CR-CRU-248 (`_NoKicadCli`); CR-CRU-278 (`_NoInterpreter`).

## Context

A pre-merge gate can be refused after it starts but before any of its suites runs. CR-CRU-249's VERIFY read from the
code that such a gate still posts a `pre-merge-gate` milestone (`outcome: fail`, no counts, no reason) and an agent
unregister.

### Gap analysis (2026-12-03)

The orchestrator drove each client's real gate against a recording board. The report is
`test-reports/work/reports/cr289-gap-report.md`; the baseline was 116 passed and 0 failed over 6 files.

**The premise was wrong for eda's `ngspice`.** That refusal is raised (`DeclarationRefused`) and posts **nothing**.

There are two kinds of refusal before the suites:

- **Raised refusals post nothing**, on every client. `DeclarationRefused` and its subclasses, `TierRunUndeclared`,
  `ScopedGateRefused`, `UnattributedRunRefused`, `HermeticRefused`, `BoardUndeclared` and python's `RunnerRefused` all
  escape to the shared `run_verb`, which returns before `record_gate_outcome`.
- **Returned refusals post a milestone.** Here a client writes its own `ok:false` envelope and **returns** a non-zero
  exit, so `run_verb` goes on to `record_gate_outcome`.
  - **Driven on all 7 clients:** a board whose health lists none of the gate's codecs gives `outcome: fail`,
    `passed: 0`, `failed: 0`, and no reason. eda's milestone also lists its suite as failed.
  - **Read from the code, the same path in eda:** `_refuse` reached by its gate (the interpreter cannot import
    pytest; `crucible_gate` is missing; the perfboard probe fails; the board refuses the gate's or the deck's
    stream).

**The unregister (Q3)** is the milestone post's own identity bookkeeping. `record_gate_outcome` removes an agent its
heartbeat created, and python's `gated_run` bracket does the same. It is posted only when the run created the agent.

**cr-close.** A failed gate with no suites keeps the verdict red, even after an earlier passing gate. With no full
gate at all, nothing is green.

### Rulings

- **R1 (a):** a gate refused before its suites ran records nothing, as the raised refusals already do. A returned
  refusal no longer reaches `record_gate_outcome`: no milestone, and none of the milestone post's heartbeat or
  unregister.
- **R2:** the raised refusals are unchanged. They post nothing, as today.
- **R3:** the unregister is bookkeeping; no rule about it changes.

## Scope

### §S1 — one rule for a refused gate

- A gate stopped by a refusal before any of its suites ran posts no `pre-merge-gate` milestone, whether the refusal
  was raised or returned.
- What counts as a refusal: a refusal envelope written in place of running, such as the board's health refusals, or
  eda's tool and setting refusals in `_refuse`. A fail-fast **step** that ran and failed is not a refusal. That
  covers check, lint, the unit-check stage and an eda check or drc stage, and such a gate keeps its `fail` milestone.
- The rule lives once, in the shared module. Each client marks or raises its refusals through that one mechanism;
  no client carries its own copy of the skip.
- Everything else is unchanged:
  - the gate's envelope and exit code;
  - what each refusal refuses, and where it refuses;
  - a run opened and then aborted before the refusal (bun, mvn, arduino, eda) is still opened and aborted;
  - a raised refusal's path.
- *Amended before GREEN, 2026-12-03 (RED's finding; the user's ruling).* The codec refusal is not at the same point on
  every client:
  - **python, rust and go** refuse before their runner starts, so the rule above applies to them;
  - **bun, mvn, arduino and eda** run the suite first (`bun test exit=0`; eda's run ticks), and the refusal comes when
    the results are sent (the `gate-suite-unreported` warning: the suite "RAN, and was not filed").

  Those four gates ran their suite. They keep their `fail` milestone, which is the non-goal "the milestone of a gate
  that ran its suites". The gap analysis had read their open-then-abort as a refusal before the suite.

### §S2 — the docs

- README and RUNBOOK say that a gate refused before its suites ran records no outcome milestone, so cr-close finds no
  result for it. Today they say this only of eda's missing interpreter (README ~577, RUNBOOK ~789).
- CHANGELOG, under the release in progress.

## Acceptance criteria

- **AC1 — a board that decodes none of the gate's codecs:**
  - **On a client that refuses before its runner starts (python, rust and go)**, `pre-merge-gate` with `--agent`
    exits non-zero with the same `ok:false` envelope as today. It posts no `/api/v2/milestones`, and no heartbeat or
    unregister for one.
  - **On a client whose suite ran first (bun, mvn, arduino and eda)**, the gate still posts its one `fail` milestone,
    as today. *(Amended before GREEN.)*
  - Driven against a recording board, both with the agent pre-registered and with an agent the run's heartbeat
    creates.
  - The clients are read from the fleet table (`client_files()`).
- **AC2 — eda's returned tool refusals in its gate post no milestone.** At least the interpreter that cannot import
  pytest, and the missing `crucible_gate`.
- **AC3 — a gate that ran keeps its milestone:**
  - a passing gate posts `pass`;
  - a gate whose fail-fast step failed (python's check, for one) posts `fail`;
  - a gate whose suite failed posts `fail` with its counts.
  - The existing gate-outcome suites stay green unchanged.
- **AC4 — the raised refusals still post nothing.** The eda `ngspice` gate test is unchanged and green.
- **AC5 — the docs:** README, RUNBOOK and CHANGELOG say what §S2 says.
- **AC6 — every marked refusal is proven** *(added after VERIFY, 2026-12-03; findings B1, S1, S2, N1, N3, the user's
  picks)*:
  - **bun:** the gate's off-template-target refusal (`bun-crucible.py` ~2026–2033), which comes before anything runs,
    records nothing. It is marked like the others (B1).
  - **rust:** the nextest-version and `[targets]` refusals post no milestone. So do go's no-toolchain and no-module
    refusals (S1), and eda's other gate refusals behind the mark: the probe timeout, the wrong `crucible_gate`
    version, the perfboard probe, and the board's gate or deck stream refusal (N1).
  - **The client split:** the group the drive derives as "refused before its runner" is asserted to equal python,
    rust and go (S2).
  - The RUNBOOK line edited by this CR is wrapped at 120 columns (N3).

## Estimated size

3 points (confirmed at gap analysis, under R1(a)).

## Non-goals

- Changing what any refusal refuses.
- The milestone of a gate that ran its suites, or that a failing step stopped.
- **Outside this CR, recorded at gap analysis:**
  - bun, mvn, arduino and eda open a run (`runs/start`) before their codec refusal and then abort it; python, rust
    and go refuse before opening one.
  - eda's missing `kicad-cli` is turned into a failing drc stage, a gate that ran a step, not a refusal.

## Close-out (2026-12-03)

Plan 302.

- **Gap analysis:** done by the orchestrator, driving each client's real gate against a recording board
  (`test-reports/work/reports/cr289-gap-report.md`). The spec's premise (eda's `ngspice` refusal) was found to post
  nothing. The user ruled R1(a): record nothing. Spec revised in `3bf590e7`.
- **Cycle 1140, red-green (python):**
  - RED `0d09d777`. It found that bun, mvn, arduino and eda run their suite before the codec refusal; the user ruled
    that those keep their milestone, and the spec was amended before GREEN (`f7c802a0`).
  - RED2 `4933b64a` split the clients by what each drive shows.
  - GREEN `4d5ee5f6` added one shared mark, `refuse_before_suites`, which `run_verb` checks before
    `record_gate_outcome`. CHANGELOG `0827002e`.
- **Cycle 1141, VERIFY:** REQUEST CHANGES. B1: bun's off-template-target refusal was unmarked. The user ruled to fix
  it here and picked S1, S2, N1 and N3; AC6 was added (`c7a9b99e`).
- **Cycle 1142, FIX:** tests `81e9fd10` (11 drives of the marked refusals, each proven able to fail, and the client
  groups pinned); fix `1e1c1e49` (bun marked, RUNBOOK wrapped); CHANGELOG naming rust's refusals `6e7f9441`.
- **Pre-merge gate (cycle 1142):** 17,283 passed and 0 failed, in 29m20s (bun 5,404, python unit 4,386, python
  integration 7,493), with no warnings.
