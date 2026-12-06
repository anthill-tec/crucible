# CR-CRU-287 — the behaviour the deleted fleet censuses described is proven by running it

**Status:** COMPLETED (shipped 2026-12-03 on develop) · filed from CR-CRU-247's VERIFY (cycle 1110, finding N2) by the user's standing rule, 2026-12-01 ·
revised after gap analysis and the user's rulings, 2026-12-03
**Type:** test + fix
**Priority:** medium. Four contracts that a source scan used to claim for the whole fleet are now asserted for one
client, or for none. Running the fleet showed two of them are false today.
**Depends on:** CR-CRU-247 (shipped), CR-CRU-286 (shipped: the printed-help test and the by-path parser capture this
CR extends)
**Labels:** tests, census, fleet, clients, help
**Design reference:** CR-CRU-247 (§S3, ruling R2) and its VERIFY report; this CR's gap analysis
(`test-reports/work/reports/cr287-gap-report.md`)

## Context

CR-CRU-247 deleted the suite's source-reading fleet censuses, under the user's standing rulings of 2026-11-18 ("no
tests that test the tests") and 2026-11-22 (a test's subject is production code that runs). A scan asserts that a line
of source exists, never that the behaviour happens. Still, each scan described a contract, and CR-247's VERIFY found
four where the behavioural coverage that survives is partial.

The gap analysis measured all four by running the fleet. It drove every run-filing verb of all seven clients
(**77 verbs**) through the events census's drive (`test_every_run_names_the_board_events_it_filed.py`). Each drive is
a real client subprocess against `RecordingBoard`, and each verb was run in three board modes. It also read each
client's `status` help off its built parser.

| contract | measured | coverage today |
|---|---|---|
| a filing verb's envelope echoes the cycle the **board** attached its run to | every test-filing verb echoes it. **13 do not:** `lint` on bun, rust, mvn, python, arduino and go; eda's `pre-merge-gate`; and six compile-record verbs (rust `clippy` and `workspace-clippy`, mvn `compile`, go `check`, eda `check` and `drc`) | bun only (`test_bun_crucible_toon_envelope.py:602`) |
| a gated run never removes an identity it did not create | holds for all 77: told the agent already existed, no verb unregistered it | the shared unit tests and bun's lifecycle test |
| a gated run removes the identity it created | the six gated clients do; eda's seven run verbs and rust's `docker-e2e-gate` open no gated identity by design | same as above |
| the `status`/`plans` help | all 7 name the open plans, `filed` and `--format`, but print **3 different texts** | none |
| a client never registers a project | against a board answering "unknown project" everywhere, no verb of any client posted `/api/v2/projects` | arduino only, against a known key (`clients-python-arduino-crucible.test.ts:1162`) |

The defects:

- **`lint`.** The shared `run_lint` emits its envelope with `ops.context(project_dir, agent_id=…)`
  (`clients/_crucible_lint.py:259-263`) and never reads the cycle the board answered. A lint filed under a cycle
  therefore states none.
- **eda's gate.** It hands `gate_regression` a fixed `_axi_context(project_dir, agent_id=agent)`
  (`clients/eda-crucible.py:2990`). Every other client's gate states the cycle the board answered.
- **Six compile-record verbs.** rust `clippy` and `workspace-clippy`, mvn `compile`, go `check`, eda `check` and
  `drc` each post one `/api/v2/runs/compile` ingest. The board answers it with the cycle, and the envelope states
  none, on both a passing and a failing drive.

*Amended before GREEN, 2026-12-03.* The gap analysis counted 7 echo defects, because it judged a verb to have filed
by the envelope's `events` list. RED's test judges it by the board's ingest log, which is AC1's wording, and found the
six compile-record verbs above as well (their `events` is `[]`). The gap probe's own rows show the same thing. The user
ruled all 13 are in AC1.

The `status` help comes in three texts:

| clients | help |
|---|---|
| bun, python, rust | "Read the open plans, the work in flight (GET …/plans?status=open), as a TOON-AXI table + lastClosedCr (the last CR to close) and filed (the project's plan count). Read-only; \`plans\` is an alias of \`status\`; --format json writes one JSON object." |
| mvn, arduino | the same, without "Read-only; \`plans\` is an alias of \`status\`" |
| go, eda | the same as bun's, without the route "(GET …/plans?status=open)" |

## User rulings (2026-12-03)

- **R1 — the echo:** tested over all 77 filing verbs, folded into the events census's existing drives (no new drive).
  The defects are fixed in this CR: `lint` in the shared module, and eda's gate. *Amended before GREEN:* the six
  compile-record verbs RED found are fixed too (the user's ruling, 2026-12-03).
- **R2 — ownership:**
  - **Safety:** tested over all 77, folded into the census's existing drives. Those drives already tell the client
    its agent is registered; the board's heartbeat answer now agrees.
  - **Cleanup:** one drive per gated client, with eda and rust's `docker-e2e-gate` exempt by design.
  - eda's leftover agent row is filed separately (CR-CRU-291).
- **R3 — the status help:** one shared `STATUS_HELP`, in the bun, python and rust wording, composed by all seven
  clients and pinned in CR-286's printed-help test. The deleted docstring check is not re-proven: a docstring is not
  behaviour.
- **R4 — no self-registration:** a small guard, one unknown-key `test` drive per client.

## Specification

### §S1 — a filing verb's envelope states the cycle the board answered

Every envelope of a verb that filed something states, as `context.cycleId`, the cycle id the board's answer to its
ingest carried. A verb that filed nothing states no `cycleId`.

- `lint` and every gate's lint stage read it off the lint ingest's answer, through the shared `echoed_cycle_id`, in
  `_crucible_lint.py`.
- eda's `pre-merge-gate` states the cycle its filed runs were answered with, as the other six clients' gates do.

**Test.** The events census scripts every ingest answer with a `context.cycleId` the client was never given. It then
asserts, for every filing verb of every client the fleet table yields, on both the passing and the failing drive:

- a drive that filed something states exactly that id;
- a drive that filed nothing states none.

*Amended after VERIFY, 2026-12-03 (finding B1, the user's ruling (a); findings S1, S3 and N1 picked).* VERIFY found the
rule unmet where a compile **fails**:

- bun, python and rust `check` (`bun-crucible.py:1987-1993`, `python-crucible.py:1565-1571`,
  `rust-crucible.py:1709-1716`), rust's test-compile close (`:1020-1026`), and arduino's `check` and `compile`
  (`arduino-crucible.py:1294-1297`, `:1318-1322`) file a compile record and state no cycle. The failure was proven
  against a real board for python.
- The census missed it: its failing drive fails the tests, never the compile, so these drives filed nothing.
- The `test`-class verbs' compile closes were never driven: python's no-report close (`python-crucible.py:1065`,
  `:1262`) and bun's TS0000 close (`bun-crucible.py:1440`).

The rule above covers all of these. The census gains a **compile-failing** drive outcome for every verb that compiles,
and a drive that reaches each `test`-class compile close. One composed (declared-suite) gate drive on a client other
than eda asserts the echo through the shared `run_gate_suites`, which until now was reached only through eda.

A gate whose filings were all dispatched to a sibling client still states no cycle. That is noted, not changed.

*Amended during FIX 1136 (the user's ruling).* The compile-failing drive over every filing verb found the same defect
beyond VERIFY's list. All of these state the cycle too:

- the pre-merge-gate check-stage stop of bun, python, arduino, rust and mvn;
- python's streamed unittest compile close (`test`, every tier verb, `regression`);
- rust's test-compile close on every rust run verb (the tiers, `regression`, `smoke-test`, `workspace-regression`,
  `regression-ingest` and `docker-e2e-gate`);
- mvn `check`, and mvn's compile fallback on its tier verbs and `regression`.

mvn `test` whose tests do not compile filed the compile record and printed **no envelope at all**. It now prints the
same no-report envelope bun's compile close prints, stating the cycle.

### §S2 — a gated run never removes an identity it did not create

The census drive already answers the agent list with the drive's agent registered. The board now also answers every
heartbeat as `changed: false` (the agent already exists).

**Test.** Over every filing verb of every client, on both drives, no `/api/v2/agents/unregister` is posted.

### §S3 — a gated run removes the identity it created

The census's other drives are untouched. A new drive runs each gated client's `test` verb with `--agent` against a
board that answers every heartbeat as `changed: true` (this run created the agent).

**Test.** The run posts exactly one silent unregister of that agent, after its ingest. The test states, beside the eda
exemption, why rust's `docker-e2e-gate` is not driven: it opens no gated identity (amended after VERIFY, N1).

**Exempt by design:** eda, and rust's `docker-e2e-gate`, which open no gated identity. The exemption states that
reason through `client_files(exempt=…)`.

### §S4 — one shared status help

`STATUS_HELP` is defined once in `clients/_crucible_axi.py`, beside `cmd_status`. Its text is, word for word, the
bun/python/rust help in the table above. All seven clients pass it, as the constant itself, for `status` and its
`plans` alias.

**Test.** CR-286's printed-help unit test gains `STATUS_HELP` in its pinned table. It reads it off every client's real
parser for both `status` and `plans`.

### §S5 — a client never registers a project

**Test.** For each client the fleet table yields, its `test` verb runs against a board that answers every route 404
`unknown project`. The drive posts no `/api/v2/projects`, and the envelope is `ok: false`.

### §S6 — the board's compile answer states the cycle it attached the record to

*Amended after GREEN, 2026-12-03 (the user's ruling).*

GREEN's own `lint --cycle 1134`, run against the dev board, came back with no cycle. The board's run-ingest, gate
and gate-decision answers echo the cycle the stored event was attached to (`attachEcho`, `src/v2.ts:1406`). Its
compile-ingest answer (`handleRunsCompile`, `src/v2.ts:2217-2228`) does not.

So against a real board, the client fix of §S1 is inert for the twelve verbs that file a compile record: `lint` ×6,
rust `clippy` and `workspace-clippy`, mvn `compile`, go `check`, eda `check` and `drc`. The gap analysis drove only the
fake board, which echoes on every route, and missed it.

The compile answer now carries the same echo as the run answer, off the stored event: `context.cycleId` when the record
was attached to a cycle, and no `context` key when it was not.

**Test.** A bun route test, beside the run-answer echo tests in `tests/unit/ingest-binding-attach.test.ts`, covers:

- a bound agent's compile and lint posts;
- an unbound agent's post with an explicit valid cycle;
- a cycle-less post.

## Acceptance criteria

- **AC1:** for every filing verb of every client, a drive that filed states the board-answered cycle id as
  `context.cycleId`, and a drive that filed nothing states none. This includes `lint` on all six clients that have
  it, eda's `pre-merge-gate`, and rust `clippy` and `workspace-clippy`, mvn `compile`, go `check`, eda `check` and
  `drc`. *Amended after VERIFY:* a failing compile on bun, python and rust `check`, arduino's `check` and `compile`
  and rust's test-compile close, and the `test`-class compile closes of python and bun, state it too. A composed gate
  on a client other than eda states it. *Amended during FIX:* so do the gate check-stage stops, python's streamed
  compile close, rust's test-compile close on every run verb, and mvn `check` and its compile fallback. mvn `test`
  over tests that do not compile prints an envelope stating the cycle. (§S1)
- **AC2:** for every filing verb of every client, told its agent already exists, no drive posts
  `/api/v2/agents/unregister`. (§S2)
- **AC3:** for every gated client, a `test` run whose heartbeat created the agent posts exactly one silent unregister
  of it, after its ingest. eda and rust's `docker-e2e-gate` are exempted, with their reason. (§S3)
- **AC4:** all seven clients print `STATUS_HELP`, word for word the bun/python/rust text, for `status` and `plans`.
  bun, python and rust print byte-identical help to before. (§S4)
- **AC5:** no client's `test`, run against an unknown project, posts `/api/v2/projects`, and each ends `ok: false`.
  (§S5)
- **AC6:**
  - Every test runs the clients; none reads source.
  - Every client list comes from the fleet table.
  - No test this CR adds or rewrites names a CR id or an AC label.
- **AC7:** the CHANGELOG records that `lint` and eda's gate now state the cycle the board attached their run to, and
  that every client prints one `status` help.
- **AC8:** the board's answer to `POST /api/v2/runs/compile`, for a compile or a lint record, carries
  `context.cycleId` equal to the stored event's cycle, and no `context` key for a cycle-less record. The CHANGELOG
  records it. (§S6, amended after GREEN)

## Estimated size

3 points:

- the census additions (§S1 and §S2) ride its existing drives;
- §S3 and §S5 add 6 and 7 short drives;
- the fixes are small: a context line each in the shared lint module, eda's gate and the six compile-record verbs;
- the shared help repeats CR-286's pattern.

`_crucible_axi.py` grows by about 6 lines against its recorded size debt (GREEN: +10). §S6 adds one board line
and its route test, and `src/` changes, so the dev board restarts after the merge.

## Non-goals

- Re-introducing any source-reading test, in any form, including the deleted `cmd_status` docstring check.
- eda's leftover agent row. An eda run under an unregistered `--agent` is registered implicitly by its first progress
  heartbeat and leaves the row behind. That is CR-CRU-291.
- The compile-record verbs that end `ok: true` with an `ingest-failed` warning when the board refuses their filing.
  This is deliberate: "the verdict is the linter's exit either way".
- arduino's `status --agent`, a flag no other client's `status` takes.
- The `all_five` test names outside CR-247's tables, and `HarnessIsolationTest`'s glob. These are separate cleanups.

## Close-out (2026-12-03)

Plan 300. The orchestrator's gap analysis (`test-reports/work/reports/cr287-gap-report.md`) drove the census's drive
over all 77 filing verbs in three board modes, and read every client's `status` help. The user ruled R1–R4 and filed
CR-CRU-291 for eda's leftover agent row.

- **Cycle 1134, red-green:**
  - RED `eddbce03`: the census's echo and safety assertions, the cleanup and unknown-key drives, and `STATUS_HELP`
    in the printed-help test. RED found six compile-record verbs beyond the gap analysis's seven; the spec was amended
    before GREEN to 13 (`c3f2f13b`).
  - GREEN `9d060973` (CHANGELOG `fc2ac6c0`). GREEN's own lint against the dev board came back with no cycle, because
    the board's compile answer never echoed it. The user added §S6 and AC8 (`9397881a`).
  - bun RED2 `8b6565ed`, GREEN2 `e79622bb` (one line, `attachEcho` on the compile answer), CHANGELOG `414db7b1`.
- **Cycle 1135, VERIFY:** REQUEST CHANGES. B1: a failing compile filed a record and stated no cycle on four
  clients. The user ruled B1(a) and picked S1, S2, S3 and N1 (`f261f63c`).
- **Cycle 1136, FIX:** test `8ca2f325`, fix `7074d856`, CHANGELOG `f568912c`.
  - The census gained a compile-failing outcome over every filing verb. It found the same defect at more sites; the
    user ruled them all in, plus mvn `test`'s missing envelope (`ef6f39d6`).
  - Reported and not fixed, outside the ruling:
    - eda's no-report and gate compile closes state no cycle;
    - mvn `auto-ingest` with no reports prints no envelope;
    - no drive reaches bun's stream-target compile close.
- **Pre-merge gate (cycle 1136):** 17,183 passed and 0 failed, in 29m02s (bun 5,377, python unit 4,386, python
  integration 7,420), with no warnings. The gate's own envelope stated `cycleId: 1136`.
