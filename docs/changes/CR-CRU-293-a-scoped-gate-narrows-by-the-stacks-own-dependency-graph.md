# CR-CRU-293 — a scoped gate narrows by the stack's own dependency graph

**Status:** PENDING · filed 2026-12-04 on the user's rulings (gap analysis
`test-reports/work/reports/scoped-gate-gap-report.md`; design note
`docs/research/DN-module-boundaries-and-scoped-testing.md`)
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

## Scope

### §S1 — derivation per stack

With `--scope`, the rust, Maven and go clients narrow each selected suite of their own stack to the units the change
affects:

- **rust:** the crates owning the changed paths, and their reverse dependencies (`rdeps`), added to the suite's
  filterset;
- **Maven:** the modules owning the changed paths, with `-amd`;
- **go:** the packages owning the changed paths, and the packages that import them.

**When there is nothing to narrow by:** a changed path that belongs to no crate, module or package (a workspace
manifest, `Cargo.lock`, the root `pom.xml`, `go.mod` / `go.sum`) runs that suite whole, and the envelope says why.

### §S2 — stated, and reported on full gates

- **On a scoped gate:** the envelope and milestone state, per narrowed suite, the units derived and the changed paths
  that led to them.
- **On a full gate:** a full gate's `wouldScope` (CR-CRU-292) includes the derived units.

## Acceptance criteria

- **AC1 — rust:** with `--scope`, a change in one crate runs the tests of that crate and of its reverse dependencies
  only. A change to `Cargo.toml` at the workspace root or to `Cargo.lock` runs the suite whole.
- **AC2 — Maven:** with `--scope`, a change in one module runs that module and its dependents (`-amd`) only. A change
  to the root `pom.xml` runs the suite whole.
- **AC3 — go:** with `--scope`, a change in one package runs that package and its importers only. A change to
  `go.mod` or `go.sum` runs the suite whole.
- **AC4 — stated:** the envelope and milestone name the derived units and their reasons, and a full gate's
  `wouldScope` carries them.
- **AC5 — full by default:** without `--scope`, nothing changes on any of the three stacks.
- **AC6 — real toolchains:** each derivation is proven against a real workspace (cargo and nextest, Maven, go)
  fixture, not only a fake.

## Non-goals

- python, bun/TypeScript, eda and arduino derivation.
- Choosing when to scope.

## Estimated size

5 points.
