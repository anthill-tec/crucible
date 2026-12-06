# CR-CRU-293 — a scoped gate narrows by the stack's own dependency graph

**Status:** COMPLETED 2026-12-05 · filed 2026-12-04 on the user's rulings (gap analysis
`test-reports/work/reports/scoped-gate-gap-report.md`; design note
`docs/research/DN-module-boundaries-and-scoped-testing.md`) · revised after gap analysis, 2026-12-05 (rulings R1(a),
R2(a); `test-reports/work/reports/cr293-gap-report.md`)
**Type:** feature
**Priority:** medium
**Depends on:** CR-CRU-292
**Labels:** clients, gate, scoping, rust, mvn, go
**Design reference:** DN-module-boundaries-and-scoped-testing (each stack's natural scoping unit); CR-CRU-292

## Context

CR-CRU-292 lets a gate be scoped to declared suites by a project's own map. Some stacks' tooling already knows the
project's dependency graph and can select tests along it, with no map to keep up to date:

- **rust:** nextest's filterset `rdeps(<crate>)` selects the tests of every crate that depends on a changed crate.
  The client already builds `-E` filters.
- **Maven:** the reactor's `-pl <changed modules> -amd` runs the changed modules and every module that depends on
  them.
- **go:** `go list -json ./...` gives the package graph. The gate runs the changed packages and their reverse
  dependencies.

Python and bun/TypeScript have no such native mechanism: an import graph over-attributes through shared helpers, as
measured. They keep CR-CRU-292's declared map. eda and arduino are deferred.

The graph matures with the code, and whether to scope is still the orchestrator's choice (`--scope`).

### Gap analysis (2026-12-05)

The orchestrator ran real toolchains on scratch workspaces (`test-reports/work/reports/cr293-gap-report.md`). Each
had three units, one depending on another:

- **rust** (cargo 1.97.1, nextest 0.9.130): `-P unit -E 'rdeps(core-lib)'` selects the tests of `core-lib` and its
  dependent, and not the third crate. The profile's default filter and `-E` intersect. `cargo metadata` maps a path
  to its crate.
- **Maven** (3.9.9): `-pl core -amd` runs `core` and its dependent, and not the third module.
- **go** (1.27): `go list` gives the import graph, and a path maps to its package by directory.

These stacks' build files already declare the units and their dependency edges, and the build enforces them. So no
separate map is needed to find the affected tests. The graph sees only what the compiler checks, though: a test that
spawns another unit's binary, `build.rs`, `go:embed`, Maven resources, and config or CI files are all invisible to
it.

### Rulings (user, 2026-12-05)

- **R1 (a):** for rust, Maven and go, `--scope` scopes by the graph alone when the project declares no `[gate.scope]`
  table. A declared map, when present, still selects the suites first, and supplies `full` and `ignore` globs for
  couplings the graph cannot see.
- **R2 (a):** a changed path the graph cannot place in any crate, module or package forces the full gate, unless
  `[gate.scope]` `ignore` matches it. This is the same rule as CR-CRU-292's unmapped paths.

## Scope

### §S1 — derivation per stack

With `--scope`, the rust, Maven and go clients narrow their own stack's suites to the units the change affects.
Which suites are narrowed depends on the declaration:

- with no `[gate.scope]` table, every own-stack suite (R1), and CR-CRU-292's refusal of `--scope` without the table
  no longer applies to these three stacks;
- with a table, the suites it selects.

The units, per stack:

- **rust:** the crates owning the changed paths, and their reverse dependencies (`rdeps`), added to the suite's
  filterset;
- **Maven:** the modules owning the changed paths, with `-am -amd`. The modules they depend on are built and tested too, so the reactor builds offline. This over-selects upstream modules but never misses a dependent. *(Amended during cycle 1161, 2026-12-05, user ruling.)*
  *Amended after VERIFY (2026-12-05, user ruling):* the client computes the closure from the reactor graph it reads. It runs `-pl <changed modules ∪ their transitive dependents> -am`, without `-amd`, so every module in the closure has all its upstream modules built, and none is built against a stale published copy.
- **go:** the packages owning the changed paths, and the packages that import them.
  A go package is the files of exactly one directory. A changed path maps to the package whose directory is the path's own directory, or holds it under `testdata/`. `go.mod` and `go.sum` are never placed, even when the module root is a package. Any other file in a package's own directory maps to that package. *(Orchestrator's ruling during cycle 1162, recorded after VERIFY.)*
- **A rust workspace whose root is also a package:** the root crate holds only its own sources: `src/`, `tests/`, `benches/`, `examples/` and `build.rs`. The root `Cargo.toml`, `Cargo.lock`, `.cargo/`, toolchain files, READMEs and CI files are unplaced. *(Amended after VERIFY, 2026-12-05.)*

**When the graph cannot place a path:** a changed path that belongs to no crate, module or package forces the full
gate, unless `ignore` matches it (R2). Examples are a workspace manifest, `Cargo.lock`, the root `pom.xml`, `go.mod`
/ `go.sum`, a README, and CI files. The envelope names the path, as `unmapped`, with reason `unmapped`, as in
CR-CRU-292. A `full` glob still wins.

**When narrowing reaches no test of the suite's kind:** if the units a change reaches hold no test the suite would
run (nextest's "no tests to run"), that suite runs whole instead, and the envelope says why. *(Amended during GREEN,
2026-12-05, user ruling.)*

**The base with no table** stays `develop`, as CR-CRU-292 defines it. A project whose main line is another branch
declares `[gate.scope] base`. *(Amended during GREEN, 2026-12-05, user ruling.)*

### §S2 — stated, and reported on full gates

- **On a scoped gate:** the envelope's and milestone's `scopeSelection` gains `units`, which maps each narrowed suite
  to its derived units, each naming the changed paths that led to it. The board stores `units`, and a suite's run-whole reason (`ranWhole`), on the milestone and returns them when it is read. *(Amended after VERIFY, 2026-12-05.)*
- **On a full gate:** a full gate's `wouldScope` (CR-CRU-292) includes the derived units.

## Acceptance criteria

- **AC1 — rust:** with `--scope`, a change in one crate runs the tests of that crate and of its reverse dependencies
  only. A change to the workspace root `Cargo.toml` or to `Cargo.lock` runs the full gate.
- **AC2 — Maven:** with `--scope`, a change in one module runs that module, the modules it depends on, and its dependents (`-am -amd`), and no other module. A change
  to the root `pom.xml` runs the full gate.
- **AC3 — go:** with `--scope`, a change in one package runs that package and its importers only. A change to
  `go.mod` or `go.sum` runs the full gate.
- **AC4 — stated:** the envelope and milestone name the derived units and their reasons, and a full gate's
  `wouldScope` carries them.
- **AC5 — full by default:** without `--scope`, nothing changes on any of the three stacks. A full gate reads the graph and states `wouldScope` only when the project declares a `[gate.scope]` table. *(Amended after VERIFY, 2026-12-05, user ruling.)*
- **AC7 — no map needed:** on each of the three stacks, `--scope` with no `[gate.scope]` table scopes by the graph
  and is not refused. With a table, the table's suites are narrowed, and its `full` and `ignore` globs apply. A path
  the graph cannot place forces the full gate unless `ignore` matches it.
- **AC6 — real toolchains:** each derivation is proven against a real workspace (cargo and nextest, Maven, go)
  fixture, not only a fake.

## Non-goals

- python, bun/TypeScript, eda and arduino derivation.
- Choosing when to scope.

## Estimated size

5 points.

## Close-out (2026-12-05)

Plan 307.

- **Gap analysis:** done by the orchestrator on real cargo/nextest, Maven and go projects
  (`test-reports/work/reports/cr293-gap-report.md`). The user ruled R1 (a): the graph scopes with no map on rust,
  Maven and go. The user ruled R2 (a): an unplaced path forces the full gate unless `ignore` matches it.
- **Cycle 1160, rust:**
  - RED `b4495ffc`, with the fixture `tests/fixtures/nextest/graph`.
  - Amended during GREEN (`4aecc077`): a narrowed suite that reaches no test runs whole, and with no table the base
    stays `develop`.
  - RED2 `c941cf25`, GREEN `6620e574`, CHANGELOG `68c408dd`.
- **Cycle 1161, Maven:**
  - RED `511e12fb`, with the fixture `tests/fixtures/reactor-live-project`.
  - Amended during GREEN (`14426d2a`): narrowing with `-am -amd`.
  - RED2 `3ffad819`, GREEN `6b7659c9`, CHANGELOG `4f3fbe0e`.
- **Cycle 1162, go:**
  - RED `c5161832`, with the fixture `tests/fixtures/go-client/package-graph`.
  - The orchestrator ruled go's package rule during GREEN. It was recorded in the spec after VERIFY.
  - GREEN `94cba9f9`, CHANGELOG `a1d90ad7`.
- **Cycle 1163, VERIFY:** REQUEST CHANGES, with B1, B2, S1–S5 and N1–N6
  (`test-reports/work/reports/cr293-1163-verify-report.md`).
  - The user ruled S1 (a): Maven computes its closure from the graph with `-pl … -am`.
  - The user ruled S4 (a): `wouldScope` is stated only with a table.
  - The user picked S2, S3, S5, N1, N3 and N6 to fix.
  - Spec amended after VERIFY in `55ccfa9b`.
- **Cycle 1164, FIX:**
  - B1, the board (`20b53d18`, `84a1c89e`): it keeps `units` and `ranWhole`.
  - The clients (`c063a3ad..305c17b3`): B2 (a root rust crate holds only its own sources); S1 with N1 (the closure,
    plus `upstream` beside `units`); S4; S2 (go root-package tests); S5 (reason `no-narrowable-suite`); S3 (help);
    N3 (`_crucible_axi.py` back to 9,419 lines); N6 (the CHANGELOG split per stack).
  - The board accepts `upstream` and `no-narrowable-suite` (`322784f4`, `ec61af12`).
- **Pre-merge gate on cycle 1164:** 18,035 passed, 0 failed, in 31m43s (bun 5,549, client unit 4,560, client
  integration 7,926).
- **Not done:** N2 (go reaches importers through test imports, which over-selects but is safe), N4 (the cost of
  `go list` per gate) and N5 (Maven's run-whole decision comes from an aborted narrowed run).

