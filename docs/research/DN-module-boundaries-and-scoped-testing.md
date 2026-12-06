# DN — Module boundaries and scoped testing

**Author:** Antony John
**Co-author:** claude (orchestrator — crucible)
**Date:** 2026-12-04
**Status:** PROPOSED. Captures the intent agreed with the user on 2026-12-04. The 0.5.0 part (stack-tooling
scoping) is to become one CR in wave 9 after the orchestrator's gap analysis. The DDD part is a proposed design
approach for the next major release, not 0.5.0.
**Related:** `DN-testing-tiers-in-crucible-projects.md` (tiers, the gate contract and its composition), Model B
CR-MDB-115 (the scoped gate, VERIFY per CR, full-regression cadence).

## Why

Every CR's pre-merge gate runs Crucible's whole regression. That takes about 29 minutes per CR, and the time keeps
growing.

- **Where it goes** (`test-reports/work/gate-study/gate-timings.md`, 24 gates, CR-209 to CR-291): bun's suite holds
  at about 4m45s, python's unit tier at about 35 s, and python's integration tier grew from 1,133 s to 1,396 s, about
  81% of the suite time.
- **Overhead:** about 37% of python integration's wall time is outside any test, in process start-up and fixtures
  (`py-integ-per-file-<cycle>.md`, 8 gates).
- **The cost:** deep regressions on every CR slow delivery and spend tokens without adding quality for code the CR
  never touched.

The aim is a practical strategy:

- a CR's pre-merge gate runs the tests its change can affect;
- full regressions run at chosen points: wave close, pre-release, and every push to develop in CI;
- quality holds, with no escaped defect the full run would have caught.

## The two layers

### 1. Scoping with what each stack's tooling already provides (0.5.0)

Each language has a natural unit its test tooling can select by. Scoping a CR's gate means mapping the changed
paths to those units and running the unit and integration tiers of the units affected.

| Stack | Natural scoping unit |
|---|---|
| rust | crates (`cargo nextest -p <crate>`; workspace dependency graph) |
| Maven | reactor modules (`-pl <module> -am` / `-amd`) |
| go | packages (`go test ./pkg/...`; `go list -deps`) |
| python | packages and the import graph |
| bun / TypeScript | the import graph |
| arduino | per native-test module (deferred, below) |
| eda | per declared entry (deferred, below) |

**Principles:**

- **The tiers stay as the tiers DN defines them.** Scoping narrows which units' unit and integration tests a CR's
  gate runs; it never changes what a tier means. e2e stays out of the per-CR gate, as today.
- **Full runs happen at defined points.** Wave close, pre-release, and CI on every develop push for a public project
  like Crucible. A change to shared code (server core, `clients/_crucible_*.py`, test harnesses, dependencies, CI,
  config) gets a full gate, per CR-MDB-115's rulings (2026-11-27).
- **The gate says what it ran.** The envelope states whether the gate was scoped or full, and which suites ran. A
  scoped gate measures no coverage.
- **The gate stays one workflow step.** The orchestrator runs it for every CR, attached to the last open cycle. Only
  what it selects changes.
- **Evidence first.** Before a scoped gate is trusted, the history is replayed: each past CR's diff goes through the
  map. It must still catch every red gate, FIX cycle and CI failure that happened. The pass bar from CR-MDB-115 is a
  median gate at least 25% faster, with at most one escape, and that escape caught by the next full run.

**What tooling cannot fix alone:** a shared module that most changes touch selects most tests. In Crucible that is
`src/store.ts` (9,237 lines), `src/v2.ts` (6,409) and `clients/_crucible_axi.py` (9,316). The replay study measures
how much this limits scoping today.

**Deferred: eda and arduino.** Their code and test volume are small next to a software project's, so their
modularisation and scoping strategy waits.

### 2. Domain-Driven Design as the precondition for better boundaries (next major release, proposed)

Tooling can only scope along the boundaries the code has. Better boundaries come from design, and DDD's strategic
layer is a stack-independent way to set them.

- **Bounded contexts.** Each is an explicit boundary inside which one model and one language hold consistently, so
  meanings do not leak between parts of the system. Each stack then carries a context in its own unit: a crate, a
  reactor module, a package, or a directory with a public entry point.
- **The context map.** It says how contexts relate:
  - a small **shared kernel**;
  - **customer/supplier** or **conformist**;
  - an **open host service** with a **published language**;
  - an **anti-corruption layer**, where a foreign or unstable model must not leak in;
  - **separate ways**.

  Test scope follows the dependency direction on that map.
- **Tests along the map:**
  - unit tests within a context;
  - integration tests at a context's edges;
  - contract tests between contexts.

  Contract tests are what let a CR's gate skip a neighbour's whole suite.
- **Boundaries must be checked to hold.** An import-boundary lint, crate visibility, or Maven module dependencies,
  run in the gate. Otherwise they erode within a few CRs.
- **Crucible already has these patterns, unnamed:**
  - the codecs are anti-corruption layers over each runner's output format;
  - each client's runner adapter is an anti-corruption layer over its toolchain;
  - the v2 API is an open host service whose envelope is the published language;
  - `_crucible_axi.py` is a shared kernel grown far past "small".
- **Plan.** A DDD design exercise and refactor, perhaps for the next major release. Its experience is shared with
  Model B, so the approach can become part of how an orchestrator and the user design a project from the start. It
  is not the orchestrator's alone, and not 0.5.0.

## Scoping matures with the code

(User, 2026-12-04.) A dependency graph cannot be drawn from day one: it needs a certain amount of code before its
structure means anything. Until then there is nothing to scope by, and coupling is not yet visible. Scoping becomes
useful in one of two ways:

- **The graph matures:** once the codebase has a meaningful dependency graph, the stack's tooling can select along
  it;
- **The project starts module by module:** with a domain-driven design from the start, the contexts give the
  boundaries before the code does.

The concept has to crystallise over time, so the feature has to as well:

- **Crucible offers the API; the orchestrator decides.** (User, 2026-12-04.) The gate runs in full by default.
  Scoping happens only when the orchestrator asks for it on that gate's invocation. When to start scoping, and for
  which CR, is the orchestrator's call, from its own review and analysis. Crucible holds no project-level switch and
  makes no decision of its own.
- **A young project runs full gates,** as today, simply by not asking for scoping.
- **A full gate reports what a scoped gate would have selected** for the change, and why, as evidence for the
  orchestrator's review. It switches nothing on.
- **The declared map grows with the code,** and stack-tooling derivation follows the graph as it forms. Neither is
  expected to be right early.
- **When to start** is a project-design question: an orchestrator and the user should decide it by evidence. It
  belongs in Model B's project-design guidance.

## Decisions (user, 2026-12-04)

1. **0.5.0:** scoping with the stack's own tooling, without DDD, as **one additional CR in wave 9**. Its gap
   analysis is the orchestrator's: the replay study over wave 8–9 on Crucible's bun and python stacks, and the
   feasibility of each stack's selection mechanism.
2. **DDD:** a proposed design approach for the next major release, not 0.5.0.
3. **eda and arduino:** their modularisation is deferred.
4. **Model B:** the concepts go to Model B, because they shape how an orchestrator and the user design a project
   from the start, and each stack's scoping technique. They travel in the 0.5.0 release notes.

## Data and pre-studies

All in `test-reports/work/gate-study/`, never `/tmp`:

- **Captured:** `gate-timings.md` (per-suite times, 24 gates) and `py-integ-per-file-<cycle>.md` (python integration
  file by file, 8 gates). The board holds every gate's stored runs with per-test durations.
- **Not yet run:**
  - (1) the replay study;
  - (2) a coverage-map check (can coverage see the python clients run as subprocesses, and `public/app.js`?);
  - (3) planted bugs in a throwaway clone.

## Open questions

- **The map's form:** declared per stack in `crucible.toml` (path → suites), derived from the tooling (dependency
  graph, imports), or both?
- **The integration tier:** python integration tests drive the clients as subprocesses, so they do not import what
  they test. What maps a client file to the integration tests that exercise it?
- **Over-scoping:** how much the shared modules over-scope today, and whether a 0.5.0-sized carve-out is worth it
  before the DDD exercise.
