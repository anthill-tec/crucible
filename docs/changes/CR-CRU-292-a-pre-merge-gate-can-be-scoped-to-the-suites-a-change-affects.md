# CR-CRU-292 — a pre-merge gate can be scoped to the suites a change affects

**Status:** COMPLETED (shipped 2026-12-05 on develop) · filed 2026-12-04 on the user's rulings (gap analysis
`test-reports/work/reports/scoped-gate-gap-report.md`; design note
`docs/research/DN-module-boundaries-and-scoped-testing.md`)
**Type:** feature
**Priority:** high. Every CR's gate runs the whole regression, now about 29 minutes, and the time keeps growing.
**Depends on:** none
**Blocks:** CR-CRU-293 (stack-tooling derivation)
**Labels:** clients, gate, scoping, python
**Design reference:** DN-module-boundaries-and-scoped-testing; DN-testing-tiers-in-crucible-projects (the gate
contract); CR-CRU-112 (gate composition, `--suites`); Model B CR-MDB-115 (the scoped gate)

## Context

Every CR's pre-merge gate is one workflow step. The orchestrator runs it, attached to the CR's last open cycle. It
composes the project's declared suites (CR-CRU-112, `run_gate_suites`). `--suites` can name suites, but for the
invoking stack's own suites it still runs that stack's whole regression (CR-CRU-112 rule 3, AC4). Python declares its
tiers by invocation, so a python gate has a single suite and cannot be narrowed at all.

The feature is generic, for every project and stack. Crucible is its first user, not its design target. Scoping by the
dependency graph matures with the code, and when to use it is the orchestrator's decision, from its own review. So
Crucible offers the API, and runs the full gate unless asked.

### Gap analysis (2026-12-04)

- **Replay** of 45 CRs (wave 8-9) on a coarse stack-level map: median saving 0%, mean 13%. Python integration (81%
  of the gate's time) is one flat suite, and about 70% of CRs touch client code. Real value needs suites finer than a
  tier, declared by the project: for Crucible, a follow-up.
- **Static import maps over-attribute** through shared test helpers, so a file-level map comes from the project's own
  declaration (this CR) or from stack tooling (CR-CRU-293).

### Rulings (user, 2026-12-04)

- **R1 (c):** a stack-agnostic declared map now. Stack-tooling derivation for rust, Maven and go is CR-CRU-293.
- **R2:** Crucible offers the API. Scoping runs only when the orchestrator asks for it on the invocation; otherwise the
  gate runs in full. A full gate reports what a scoped gate would have selected, and why. There is no project-level
  switch.
- **R3 (a):** python gains a declared-suite surface in this CR.
- **R4 (a):** Crucible's own map and its python suite split are a separate follow-up.
- **Split:** this CR (A) and CR-CRU-293 (B, after A), both in wave 9.

## Scope

### §S1 — the declared map (every client, shared module)

- `crucible.toml` gains a `[gate.scope]` table:
  - **`suites`:** maps each declared suite name to the path globs that affect it. A suite is selected when any changed
    path matches one of its globs.
  - **`full`:** path globs that force the full gate when any changed path matches.
  - **`ignore`:** path globs for paths that affect no suite (for example `docs/**`, `**/*.md`). A changed path they
    match neither selects a suite nor forces the full gate, unless a `full` glob also matches it: a `full` glob wins
    over `ignore`. *(Amended after VERIFY, 2026-12-04, user ruling.)*
  - **`base`:** the git ref the change is measured from, by default `develop`. The changed paths are those between
    the merge base of `base` and `HEAD`, plus the working tree (staged and unstaged), plus untracked files git does
    not ignore.
  - *Amended before GREEN (2026-12-04, user rulings): `ignore` added; untracked files count; a changed path that
    matches no suite and no `ignore` glob forces the full gate.*
- The table is validated like the other declarations. A suite name the project does not declare, a malformed glob or
  an unknown key is refused, naming the table and the entry. Globs are anchored at the repository root; an absolute
  glob (`/src/**`) or one ending in `/` (`docs/`), which could never match a path, is refused as malformed.
  *(Amended after VERIFY, 2026-12-04, user ruling.)*
- The shipped declaration schema documents the table (CR-CRU-238).

### §S2 — asking for scoping (every client's `pre-merge-gate`)

- **The flag:** a `--scope` flag asks the gate to scope itself by the map. Without it the gate runs in full, exactly
  as today. `--suites` keeps working; `--scope` and `--suites` together are refused.
- **What a scoped gate runs:** only the selected suites. A selected suite of the invoking stack runs on its own (its
  declared target), not as the stack's whole regression, and unselected own-stack suites do not run.
- **When it runs in full instead:** when a `full` glob matches; when any changed path matches no suite and no
  `ignore` glob, so nothing changed goes untested; or when the change has no path outside `ignore`. The envelope
  then says it ran in full, and why, naming the unmapped paths.
- **When it is refused:** `--scope` with no `[gate.scope]` table is refused before anything runs or posts, naming
  the table. `--scope` beside `--release` is refused too, because a release gate runs in full. So is `--scope` on a
  board whose `/api/health` does not state that it records a gate's scope, as `--suites` already is, so that a scoped
  gate is never stored as a full one. *(Amended after VERIFY, 2026-12-04, user ruling.)*
- **What the envelope states:**
  - `scope: scoped|full` (top level, a string, as today);
  - `scopeSelection` on a `--scope` gate, whether it ran scoped or fell back to full: an object
    `{scope, reason, base, changedPaths, suites, full, unmapped}`. `reason` is `full-glob`, `unmapped`, or null when
    scoped; `changedPaths` is the count of changed paths; `suites` maps each selected suite to the globs that
    selected it; `full` lists the matched `full` globs; `unmapped` lists the unmapped paths.
  - *Amended before GREEN (2026-12-04, user ruling): the field names.*

  The pre-merge-gate milestone carries the same `scopeSelection` object.
- **The board stores it.** On a pre-merge-gate milestone the board stores `scopeSelection` and `wouldScope`, refusing
  a malformed one as it refuses a malformed `scope` or `suites`. It returns them when the milestone is read, and lists them
  in `/api/health`'s `milestones.gate`. *Amended during cycle 1152 (2026-12-04, user ruling).*
- **A scoped gate measures no coverage.**

### §S3 — what a full gate reports

- When the project declares `[gate.scope]`, a full gate (no `--scope`) also states which suites a scoped gate would
  have selected for this change, and why, as `wouldScope`, an object of the same shape as `scopeSelection`, on the
  envelope and the milestone. It carries no `scopeSelection` and changes nothing it runs.

### §S4 — python's declared suites

- The python client gains a declared-suite surface. Each named suite is a discovery start dir and an optional
  pattern, declared in `crucible.toml` (for example `[targets."integration/fleet"]` with `start_dir` and `pattern`),
  with the same tier vocabulary.
- A python gate composes those suites as the other stacks do, so it can be scoped. A project that declares none
  keeps today's single suite.
- `unit` / `integration --start-dir` keep working unchanged.

## Acceptance criteria

- **AC1 — full by default:** without `--scope`, every client's gate runs exactly what it runs today, project map or
  no map.
- **AC2 — scoped runs only the selection:** with `--scope`, a change that matches one suite's globs runs that suite
  alone, on every client.
  - An own-stack suite runs on its own, and an unselected own-stack suite does not run.
  - Each run is filed as its suite.
- **AC3 — full triggers:** with `--scope`, these run the full gate, and the envelope and milestone name the reason
  (and the unmapped paths):
  - a change matching a `full` glob;
  - a change with any path that matches no suite and no `ignore` glob;
  - a change with no path outside `ignore`.
- **AC3a — what counts as changed:** untracked files git does not ignore count as changed paths, and paths matching
  `ignore` alone select nothing.
- **AC4 — the envelope and milestone state the scope:** the fields in §S2 are present and correct on scoped and full
  gates. The board stores a gate milestone's `scopeSelection` and `wouldScope`, returns them when it is read, refuses a
  malformed one as it refuses a malformed `scope`, and names both in `/api/health`'s `milestones.gate`.
- **AC5 — a full gate reports what it would have scoped:** with a map declared, a full gate states `wouldScope`,
  equal to what `--scope` selects for the same change, and runs everything.
- **AC6 — refusals before anything runs:** refused before any suite runs and before anything is posted:
  - `--scope` with no `[gate.scope]`;
  - `--scope` with `--suites`;
  - an invalid table.
- **AC7 — python suites:** a python project that declares suites gets them composed and scopable by its gate. One that
  declares none keeps its single suite. `unit` / `integration --start-dir` are unchanged.
- **AC8 — no coverage on a scoped gate,** and coverage unchanged on a full one.
- **AC9 — the schema:** the shipped declaration schema documents `[gate.scope]` and python's suites, and a
  declaration that breaks it is refused.

## Non-goals

- Deriving the scope from a stack's dependency graph: that is CR-CRU-293.
- Deciding when to scope: that is the orchestrator's.
- Crucible's own map and its python suite split: a separate follow-up.
- e2e, which stays out of the per-CR gate.
- eda and arduino scoping beyond the generic map.
- A DDD restructuring.
- Advice: the envelope states facts (the selection and its reasons) and carries no advice on when or how to scope.
  That belongs to the orchestrator's rules (Model B). *Amended before GREEN (2026-12-04, user ruling).*

## Estimated size

8 points.

## Close-out (2026-12-05)

Plan 305.

- **Gap analysis:** done by the orchestrator (`test-reports/work/reports/scoped-gate-gap-report.md`). It replayed 45
  wave 8–9 CRs on a stack-level map: median saving 0%, mean 13%. That shows the feature must let a project declare
  suites finer than a tier. Rulings R1 (c), R2 (Crucible offers the API, full by default, `wouldScope` as evidence),
  R3 (a), R4 (a), and the split into this CR and CR-CRU-293.
- **Cycle 1151, the map:**
  - RED `5ecab655`, then RED2 `fae07002` after the amendment `440207f3` (`ignore`; untracked files count; an
    unmapped path forces full; facts, never advice).
  - GREEN stopped because the new `_crucible_scope.py` broke tests that pin the fleet file list. The orchestrator
    ruled to keep the module. GREEN2 committed `8583f602` (fleet lists) and `cebe5541`.
- **Cycle 1152, `--scope`:**
  - RED stopped on unnamed fields; the user named `scopeSelection` / `wouldScope` (`6e3f456c`). RED2 committed
    `8604eaba`.
  - The board half was added on the user's ruling (`ef16f5c7`, `87cd2a96`): RED-BUN `83e67b43`, GREEN-BUN
    `f628afd3`.
  - GREEN `a97eb3b2` and `e985cba3` covered bun and rust. RED3 `dad47cdd` extended the tests to Maven, arduino, go
    and eda, and found a go crash. GREEN3 `3dee1c62` fixed both.
- **Cycle 1153, python's declared suites:**
  - RED `26233ffe`.
  - GREEN and GREEN2 stopped on two older tests that pinned python as unlabelled and suite-less; the orchestrator
    ruled.
  - GREEN3 committed `13fbe158`, `ea177c00` and `28f2d856`.
- **Cycle 1154, VERIFY:** APPROVE, AC1–AC9 met, and a real scoped gate ran end to end. The user picked every finding
  and ruled S1 (a release gate is never scoped) and S3 (unmapped paths still listed). Amended after VERIFY in
  `4ce8694b`.
- **Cycle 1155, FIX:**
  - tests `85d3c704`, including the removal of 20 guard tests this CR had added;
  - fix `8904540e`;
  - CHANGELOG `33349ccb`.
- **Pre-merge gate (cycle 1155):** 17,853 passed and 0 failed, in 30m26s (bun 5,463, python unit 4,560, python
  integration 7,830).
- **Reported, not changed:**
  - The board dropped the orchestrator three times during long agent runs. That gap is recorded for the user.
  - The pins this CR only edited (the fleet file lists, a reader list, a location row, `UNLABELLED_CLIENTS`) go to
    the test-review chore.
  - `_crucible_axi.py` is about 9,350 lines, against a 9,120 ceiling.
