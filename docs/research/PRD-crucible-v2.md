# PRD — Crucible v2: Agentic-TDD Test Dashboard

**Author:** Antony John
**Co-author:** claude (orchestrator — crucible)
**Date:** 2026-07-14
**Status:** DRAFT — kickoff design contract
**Design inputs:** [DN-crucible-api-reconstruction.md](DN-crucible-api-reconstruction.md) · [DN-model-b-language.md](DN-model-b-language.md) (the locked Model-B ontology, rounds 10–30) · [DN-crucible-analytics.md](DN-crucible-analytics.md) (progress/velocity/estimation model, locked 2026-07-16)

## 1 Why

**Crucible is a tracking system that works with the Model-B code-development
workflow** (definition locked 2026-07-15, design-iteration round 30) — the
test-observability hub of the agentic-TDD platform (MDX: CodeForge, Crucible,
Velocity). It tracks the workflow's actors (agents carrying roles — mainline
orchestrator, track orchestrators, RED/GREEN/VERIFY/FIX) and their actions
(registrations, runs, cycle plans, confirms, CR closes, milestones, gates),
front-ending the whole execution without ever being an actor in it.

**Amendment (2026-12-19, the user, DN-crucible-agent-activity):** the scope widens beyond tests.
Crucible also records each agent's session (its harness, model, state and spend), the interactions between actors,
and the orchestrators' own events. It rolls them up into the indices the SCRUM reads. It still never acts: it stops
no agent, enforces no budget, and judges no model.

**Amendment (2026-12-20, the user, DN-crucible-chores):** the board also records **maintenance work** as chores:
ordered tasks on develop, a release branch or a hotfix branch, that never change how what ships behaves. A chore
is never scored: it has no points and counts in no velocity, burndown or forecast. Where a chore touches a declared
deliverable path, the board flags it and never refuses it.

**Amendment (2026-12-23 and 2026-12-28, the user, DN-crucible-agent-activity, `docs/architecture.md`):** a CR says **why** it is
done and **what it mends**. It names one of the project's goals, which the project registers with their meaning, and the earlier
CRs it repairs. The indices give the work by goal and the repair rate. What nobody declared reads as not declared, never as none.

**Amendment (2026-12-28, the user, DN-crucible-timeline):** the board draws **who did what, when, at what cost and for whom** along
one timeline, from a whole release down to five minutes, on a desktop, an iPad and a phone.

**Amendment (2026-12-28, the user, DN-crucible-chores):** design, gap analysis, planning and review are work too. They are recorded
as each wave's **SCRUM chore**, and their cost is part of the release's cost and of no CR's.

**Amendment (2026-12-28, the user, DN-crucible-event-layer; proposed for 1.2.0):** agents need not know Crucible. A **dispatcher**,
which is Model B's, starts them, hears them inside each harness and reports for them through Crucible's client. A project tells
Crucible its own roles and who answers to whom; none is built in.

Every RED/GREEN/VERIFY/FIX agent across every stack (Rust, Java/
Quarkus, Python, Bun/TS, VS Code ext, Arduino) registers with Crucible, heartbeats its
progress, and ingests every test cycle it runs — including compile failures, because in
TDD "the test doesn't compile yet" is itself a reportable RED state. Orchestrators and
the human watch one dashboard to see which agents are live, what they're running, and
whether the RED→GREEN transition actually happened.

Crucible v1 (Bun/TypeScript backend, VanJS/VanX UI, port 3849) was lost to an accidental
folder deletion. The client fleet survived intact. v2 rebuilds the server and dashboard
around two commitments:

1. **Wire compatibility** — every surviving client works unmodified, day one.
2. **A more usable UI** — v1's dashboard grew organically; v2 designs it deliberately.

## 2 System context

```
 rust-crucible.py ─┐
 mvn-crucible.py  ─┤   JSON/HTTP :3849            ┌─ Dashboard SPA (VanJS + VanX)
 python-crucible.py├──▶  Crucible server (Bun/TS) ─┤   served from /, live via SSE
 bun-crucible.py  ─┤   /api/*                     └─ REST consumers (orchestrators,
 arduino-crucible ─┘                                   status-report skill, curl)
 + crucible-report-* skills, heartbeat.sh
```

- Single-user, localhost developer tool. No auth, no TLS, no multi-tenant (non-goals §7).
  The server binds loopback (`127.0.0.1`) by default, and `[server] host` in its own
  `crucible.toml` opts into wider exposure (the API is unauthenticated and `dataPath`
  ingest reads server-side files). CR-CRU-139 retired `$CRUCIBLE_HOST`: the bind address
  is configuration an operator EDITS, not an export a shell carries.
- Server: Bun + TypeScript, zero runtime framework (Bun.serve router). Tests: `bun test`
  (this project eats its own dog food: it ingests its own runs via `bun-crucible.py`).
- **API strategy (decided 2026-07-14, kickoff review):** the primary contract is a
  **clean v2 API at `/api/v2/*`** designed with the reconstructed v1 API as reference
  (not as a frozen byte-contract). A **thin v1 shim** answers the original `/api/*`
  paths (translating onto the v2 core) so the legacy fleet keeps reporting during
  migration; the `*-crucible.py` scripts and `crucible-report-*` skills are upgraded
  to v2 + AXI idioms, and the shim retires once the fleet is migrated. A gh-axi-style
  **`crucible-axi` npx CLI** wraps the v2 API for agents.
- **UI stack (decided 2026-07-14):** hybrid — **VanJS 1.5 + VanX 0.6** drive the
  reactive DOM; the dashboard's **own stylesheet**, beside **Tailwind 4's generated theme and base reset as a static vendored stylesheet**, styles it
  (all vendored, no CDN/build step — the same environment lavish-axi uses, verified
  from its source via opensrc). The forge palette is the dashboard's own.
  **Amended 2026-12-29, by the user:** DaisyUI 5 is dropped, since the page used none of its components and took only
  the root's text colour and the scrollbar colour from it, which the dashboard's stylesheet now declares.
  Single page, served by the same process. Dashboard backbone: **A + B hybrid** —
  Mission Control home (project rail + cross-project timeline + agent rail) with
  per-project workspace drill-in (tabs: Runs / Coverage / Compile / BDD — Agents tab
  dropped 2026-07-15: agents nest under their project everywhere, §4.11);
  every run card opens a drill-in showing the suite→test tree and, for failures,
  the assertion message + stack trace.
- **TOON (decided 2026-07-14; the SERVER path REMOVED 2026-09-14):** the original decision
  was agent-facing reads first (`GET /api/v2` orientation, events, status, agents) via
  `?fmt=toon` / `Accept`, JSON default everywhere — token economy for a reader that pays for
  every byte of JSON punctuation. **CR-CRU-132 deleted the server's TOON rendering on
  2026-09-14 as spec creep.** Superseded, not erased: the reason was real, but the consumer
  it was built for never arrived. Measured 2026-09-14 — no `fmt=toon` and no `Accept: …toon`
  anywhere in the five stack clients under `clients/` (all consume JSON), nothing in
  `public/` (the board's own SPA fetches JSON), and the only exercisers were six test files.
  Every v2 GET now answers JSON, and `?fmt=toon` / `Accept: text/toon` are INERT rather than
  refused, because a 406 would be a new refusal for a shape that used to work. **Client-side
  TOON is untouched** — `clients/toon.py` still renders the fleet's stdout AXI envelopes
  (CR-CRU-030, CR-CRU-046).
- **Persistence (decided 2026-07-14): embedded SQLite via Bun's built-in
  `bun:sqlite`** (WAL mode; one machine-scoped db file resolved in order — an explicit
  `startServer` path, then `CRUCIBLE_DB`, then an already-existing `./data/crucible.db`
  adopted but never created, then `$XDG_DATA_HOME/crucible/crucible.db` falling back to
  `~/.local/share/crucible/crucible.db`) — no DB server (§7 holds), zero deps,
  transactional crash-safety, and real queries (per-project timelines, coverage
  trends, agent history) that a rewrite-the-file JSON snapshot cannot do. Decisive
  for the **skill-bundle deployment target** (client scripts + server + skill,
  installable on any machine with Bun): the DB ships inside the runtime; the user's
  existing MongoDB is NOT a dependency (a portable bundle cannot assume a running
  mongod, and a single-user localhost dashboard gains nothing from it). The Store
  sits behind a storage interface — a mongo driver stays possible if Crucible ever
  goes hosted/multi-user. The walking skeleton may boot on a JSON snapshot
  (`data/state.json`) behind the same interface; the SQLite swap is a contained
  early CR.

## 3 Domain model

### 3.1 Project
| Field | Type | Notes |
|---|---|---|
| `key` | UUID string | primary id; clients keep it in the SUT's `.env` as `CRUCIBLE_PROJECT_KEY` |
| `name` | string | display name |
| `type` | `"backend"` \| `"frontend"` | v2 (default `backend`). Backend = TDD only (unit/module/e2e/regression tiers). Frontend adds the BDD axis (Playwright/Vitest) later. |
| `sutRoot` | string | absolute path of the SUT repo (wire field: `sut_root`) |
| `createdAt` | epoch ms | |

### 3.2 Agent
Keyed by (`projectKey`, `agentId`). Fields: `agentId`, `projectKey`, `status`
(`online|busy`), `message` (current progress), `identity` (`displayName`, `source`,
`repoPath` — set once, preserved across heartbeats), `firstSeen`, `lastSeen`.

**Liveness state machine** (computed from `lastSeen` at read time):
`online` (< T1) → `stale` (T1–T2) → `tombstoned` (T2–T3) → pruned (> T3).
Thresholds T1/T2/T3 are configurable — server-wide defaults 60 s / 300 s / 1 h
(the v1 values from the agent-protocol skill), overridable per project.
**Every authenticated agent API call is an implicit heartbeat** (kickoff-review
decision 2026-07-14): ingesting a run, querying status — anything carrying an
`agentId` bumps `lastSeen`. An agent actively posting runs never needs a dedicated
ping; explicit heartbeats exist to fill silent stretches and to update `status`/
`message`. Explicit `/api/agents/remove` (clean unregister) deletes immediately.
An agent that fails to unregister is NOT silently dropped: it is shown
**tombstoned** (greyed, last message + time-of-death preserved) so a crashed agent
stays diagnosable, then pruned. Any activity at any point resurrects it.

### 3.3 Run event
One ingest call = one immutable event on the project's timeline.

| Field | Type | Notes |
|---|---|---|
| `id` | `evt-<epoch-ms>-<seq>` | v1 format preserved |
| `projectKey`, `agentId` | | who ran it |
| `kind` | `"test"` \| `"compile"` \| `"lifecycle"` | strict panel routing (§4.6); `lifecycle` (CR-CRU-011) records a registration or unregistration and contributes nothing to rollups. **These three are the whole of `events` (revised 2026-09-13, CR-CRU-129): `milestone` and `gate` were moved OUT to their own tables — see §3.5.** |
| `timestamp` | epoch ms | |
| `summary` | `{total, passed, failed, pending, duration_ms}` | test events |
| `tree` | suite→test nodes (`name`, `status: pass|fail|pending`, `duration_ms`); failed leaves additionally carry `failure: {message, type?, trace?}` (v2 — v1 stored no failure detail; codecs preserve the tool's assertion message + stack trace for the UI run drill-in) | test events |
| `tier` | `"unit"` \| `"module"` \| `"integration"` \| `"e2e"` \| `"regression"` \| `"bdd"` | v2 — sent by upgraded clients so the UI represents them differently: unit/module/integration share tools per stack; e2e is a different approach; `bdd` only on frontend projects. Legacy default `unit`. |
| `stack` | `"rust"` \| `"java"` \| `"python"` \| `"ts"` \| `"arduino"` \| … | v2 — which stack produced the run |
| `framework` | string? — `"bun-test"` \| `"vitest"` \| `"playwright"` \| `"playwright-bdd"` for bun; `"pytest"` \| `"unittest"` for python, its runner; `"nextest"`, `"surefire"`, `"go-test"`, `"arduino-native"` reserved for the other stacks | CR-CRU-225 (migration v23) — which test framework ran it, as the run's target declares (§4.4); stored beside `stack` on the event and the run. The python client states its runner, `pytest` or `unittest`, on every run it files. The runs filed through the retired codec carry `playwright-bdd` (migration v25). The framework decides the `junit` readings and the specification view (§4.4). The board takes any non-empty string; a close that states none inherits its start's. A run stored before v23, or sent by a client that states none, has none |
| `codec` | `"junit"` \| `"crucible-events"` \| `"rustc"` \| `"javac"` \| `"python"` \| `"tsc"` \| `"gcc"` \| … | v2 — which codec normalized it (the set follows the supported stacks, §4.4). A run stored through the retired Playwright JSON codec keeps that codec as the record of how it was filed; no run is filed with it now |
| `coverage` | `{lines, functions?, branches?}` each `{total, covered, percent}` | only on fully-green runs — server discards otherwise (v1 safety net). A run filed with a coverage report also keeps the report's per-file list (`coverageFiles`: each file's name, `lines` and optional `functions`), least covered first; it is read on its own, through the events API, and is never part of this field |
| `compile` | `{format, errorCount, warningCount, errors: [{file?, line?, col?, code?, message, level}], raw}` | compile events |
| `name` | string? | optional run label |
| `context` | `{git?: {branch, commit}, wave?: string, orchestrator?: "mainline" \| "track-N"}` | v2 (decided 2026-07-14) — ties runs to the exact commit and, in Model-B projects, distinguishes a track's check-run from Mainline's regression on the same timeline. **Every field optional — graceful degradation is a hard requirement**: lightweight projects send no context and the API/UI must never require or fabricate it. |

**A streamed run (CR-CRU-200).** An open run may take its test stream instead of one report: batches of `crucible-events`
lines (the JSON-lines codec, one `run-start`, a `test-end` per test, one `run-end`) are posted to
`POST /api/v2/runs/<runId>/stream`, and the board holds them, filling the run's live state as each batch lands. The run's
close (`POST /api/v2/runs` with `runId`, `codec: "crucible-events"` and no report) decodes the whole held stream into this
one event, as a report would be decoded. An abort or the sweep decodes only a RECORD stream: a held `crucible-events`
stream is decoded into its aborted event, and a run holding a view stream (CR-CRU-201, `bun-console`) is aborted as a run
with no stream, with no tree, no summary and no `incomplete`. Either way the held batches and the live state are then
deleted.

### 3.4 Ingest state
Per (`projectKey`, `type ∈ unit|bdd`): pointer to the latest test event + latest compile
event — what `/api/ingest/status` reports and `/api/ingest/clear` resets.

### 3.5 Milestone — a dated goal (added 2026-09-13; CR-CRU-129, CR-CRU-130)

**A milestone is a RECORD, not an event.** A test run is an event: numerous, disposable,
and exactly what a capped buffer is for. A milestone is a fact that happened once and
stays true, so it lives in its own table (`milestones`, beside `gates`) and no ingest
volume can evict it. §4.7 records what happened when it did not.

**A milestone is a goal with a DATE** — what is intended, when it is due, and when it
actually landed:

| Field | Type | Notes |
|---|---|---|
| `type` | project-declared string | see below; `release`, `cr-merged` and `pre-merge-gate` are reserved |
| `label` | string | the version, the CR id, or the project's own name for the goal |
| `targetAt` | epoch seconds? | when it is DUE. Absent = undated, a legitimate state |
| `deliveredAt` | epoch seconds? | when it was MET. Absent = outstanding |
| `commit`, `crs`, `packages` | | a release's provenance — what shipped, and the CRs it bundled |
| `outcome`, `passed`, `failed`, `failingTests`, `scope`, `suites` | | a `pre-merge-gate`'s verdict, counts and failing tests; `scope` (`full`/`scoped`) and `suites`, one entry per suite it ran — target, outcome, counts, failing tests (CR-CRU-210) |
| `retired_at` | epoch ms? | "no longer the live record" — a superseded predecessor, or a gate its release retired |

The two dates are what make a milestone answerable: what is due, what is outstanding,
what slipped and by how long. Absence is never zero — an undated milestone that read as
due-at-epoch would be permanently overdue.

**The TYPE is definable (CR-CRU-130).** A project declares the milestone types it
records, as project configuration. Three are RESERVED because the SERVER derives behaviour from
them and a project redefining them would be redefining the server: `release` (the releases/proposals
reads, `crs` membership → the queue's `COMPLETED_UNTRACKED`, provenance repair, the roadmap strip),
`cr-merged` (the landing evidence the release ceremony's provenance reads) and `pre-merge-gate` (the
gate verdict `cr-close` judges, suite by suite). Everything else is the project's own vocabulary,
stored under its own name, queryable by type, and rendered as itself. An UNDECLARED type is refused
and the refusal says how to declare it — open is not unvalidated: a typo must not become a category.

**Release is the KEY type**, and it is three things at once, per
`DN-crucible-wave-track-release.md`: a dated goal, a CONTAINER of the CRs that
contributed to what shipped, and a WORKFLOW (propose a target → plan waves into it →
ship → tag), distinct from the CR-centred plan flow and from the roadmap. It is ONE
record before and after delivery: a proposed release is a `release` with a `targetAt` and
no `deliveredAt`; shipping updates that same record in place. `release-proposal` was a
separate type until 2026-09-13 and is retired — `listReleaseProposals` is now the
undelivered releases and `listReleases` the delivered ones, derived from delivery rather
than from two type names.

A release that carries a ship's EVIDENCE — a commit, a non-empty `crs` or `packages` —
has shipped whether or not anyone could date it, and `deliveredAt` stays honestly absent
in that case. Deriving settlement from the date alone would leave a shipped label
plannable whenever the ceremony cannot resolve its tag, which is reachable from any
shallow clone.

## 4 Functional requirements

### 4.1 v1 API surface (DECIDED 2026-07-14: reference, served by a thin shim)
The endpoint catalog in the DN is the **reference** for the clean v2 API and the
**contract for the transition shim**: the original `/api/*` paths keep answering with
v1 shapes (translated onto the v2 core) until the client fleet is migrated to
`/api/v2/*`, then the shim retires. Shim-served quirks (top-level `displayName`
ignored, 400-on-duplicate `projects/add`, `sut_root` snake_case) are NOT carried into
the v2 shapes.
All 13 endpoints, payloads, response shapes, and behavioral invariants cataloged in
[DN-crucible-api-reconstruction.md](DN-crucible-api-reconstruction.md) §2–§3 are
requirements verbatim. Highlights that are easy to get wrong:

- `projectKey` must be a valid UUID → HTTP 400 `{ok:false, error}` otherwise.
- `POST /api/projects/add` with an existing key → HTTP 400. A project is registered by
  an explicit act: the board's "+ Add project" form, `POST /api/v2/projects`, or a
  client's `project-create` verb. A client never registers a project on meeting an
  unknown key, and `project-create` is the one client verb that creates one. Every
  client, arduino included, reads only `CRUCIBLE_PROJECT_KEY` from the project's `.env`, and only
  `project-create --write-env` writes it.
- Heartbeat `identity` is optional and preserved when omitted; **top-level `displayName`/
  `source` are tolerated but ignored**.
- `/api/ingest` `dataPath` accepts a file OR a directory (all `TEST-*.xml` inside).
- Coverage arriving with `summary.failed > 0` is discarded server-side.
- `/api/ingest/compile` `format` is optional (`rustc|java|python|typescript|gcc`, absent ⇒
  auto-detect, fall back to raw).
- Every mutating response is `{ok:true,…}`; every error carries an actionable `error`
  string (clients print it).

### 4.2 Project registration
- `POST /api/projects/add` — v1 fields + optional `type` (§3.1); key optional in v2
  (server generates UUIDv7 and returns it) for dashboard-driven creation.
- Dashboard can create, rename, and re-type projects.
- `GET /api/projects` returns `{ok, projects:[…]}` with per-project rollups (agent count, last run —
  the newest test run or compile result, latest green coverage) so the dashboard renders from one call.
- The rollup's `lastEvent` is the newest run, a lint record included (§4.5.1). Beside it, `lastEventNotLint` is the
  brief of the newest run that is not a lint record, or null. The project's status line reads `lastEventNotLint`
  when `lastEvent` is a lint record, so a lint run never sets its `✓ compiled` / `✗ N errors` verdict. A project
  whose runs are all lint records shows the lint record's own wording: `✗ N lint errors` or `lint clean`.

### 4.3 Agent lifecycle
- Heartbeat upserts the agent, bumps `lastSeen`, applies §3.2 identity semantics.
- Liveness computed per §3.2; pruning is lazy (on read) — no background timer needed.
- `GET /api/agents?projectKey=` returns computed `liveness` alongside stored fields.

### 4.4 Test ingest — codec translation layer (design revision 2026-07-14, from kickoff review)
v1's ingest was JUnit-spined; tools without JUnit output were shoehorned in awkwardly and
the BDD/Playwright runtime was never fully realized. v2 replaces "parsers" with a **codec
registry** translating each tool's native output into one **canonical RunSchema**
(summary + suite/case tree + coverage + compile diagnostics, tool-agnostic):

- `junit` reads every supported stack's report by one rule (CR-CRU-152): failure/error → fail, skipped
  → pending, `time` → rounded ms, any nesting, a list of reports or a `dataPath` directory; a pytest
  report is grouped by class for a run of framework `pytest`, and bun's console detail read for a run of framework
  `bun-test`, whatever the stack (below). Also `rustc`, `javac`, `python`, `tsc`.
- Compile codecs added since: `gcc` (GCC/g++ diagnostics and link errors, as the arduino stack's
  `arduino-cli compile` reports them).
- Adding a stack = adding a codec; no core changes. The `playwright` codec, which read Playwright's JSON
  reporter, is retired (below).
- **Codecs follow the supported stacks' reporting strategies** (corrected 2026-09-24, codec audit).
  The five stacks (bun, python, maven, rust, arduino) all report test results as JUnit XML (bun
  `--reporter=junit`, `xmlrunner`, surefire, `cargo nextest`, the native g++ harness), so `junit`
  serves them all (python unittest has streamed `crucible-events` instead since CR-CRU-224, below); frontend e2e streams `crucible-events` through the shipped Playwright reporter. `vitest` and `tap` codecs,
  listed here before, are **not needed**: no supported stack emits those formats. nextest's own libtest JSON stream is
  decoded by the `nextest` record stream codec (CR-CRU-202, below). A codec is added when a supported stack's report needs one. Measured gaps against this
  section are filed as CR-CRU-151 (stack stamp), CR-CRU-152 (per-stack reports decoded on the server)
  and CR-CRU-153 (the arduino stack's g++ compile output).
- Every event is stamped with `stack` + `codec` so the UI renders stack-aware views (§4.11); a tool
  version is not stamped. Coverage codecs: `lcov`, `jacoco` and `go-coverprofile`, rounded as the
  clients' Python `round`. `go-coverprofile` (CR-CRU-239) stores Go's statement coverage on `lines`:
  covered statements over all statements, a block listed more than once counted once, and no
  `functions` axis, which is why `functions` is optional on the run. Each coverage codec also reads
  the report file by file, and the board keeps the files with the run: for `lcov` a file is one
  `SF:` record, named as the report writes it; for `jacoco` it is one CSV row, a class named
  `PACKAGE.CLASS`, since the CSV names no source file; for `go-coverprofile` it is one file of the
  profile's blocks, with lines and no functions. A name stated more than once is one file, so the
  files' counters sum to the run's totals.
- A coverage file whose name climbs out of the run's tree is not kept. A name climbs out when it is
  relative and, read with `/` and `\` both as separators, empty and `.` segments dropped and each
  `<name>/..` pair cancelled, its first segment is `..`. A name that starts with `/`, or with a drive
  letter and `:`, is absolute and kept: the board does not know the project's root. The decoder
  judges each file once its texts are joined, and the run's `lines` and `functions` totals are the
  sums the report states, less the counters of the files left out, each percent taken from what
  remains; `branches` is unchanged. A block whose every file climbs out keeps no coverage and is
  dropped with one `coverage-dropped` warning; a block that keeps a file says nothing of the files
  it left out.
- Parsed path (`/runs/parsed`): the route older clients post to — summary/tree/coverage taken as-is.
- Both paths record a `kind:"test"` event and answer `{ok, run}`; `/runs` adds `files` and `coverage`,
  and, when the run kept coverage files, `coverageFileCount` (how many) and `coverageFiles` (the
  first 10, least covered first). `/runs/parsed` keeps coverage totals only.
- Record stream codecs (CR-CRU-200): `crucible-events` decodes a JSON-lines test stream by JUnit's own failure and
  suite-status rules. An open run's batches go to `POST /api/v2/runs/<runId>/stream`, which holds them byte-offset by
  byte-offset and fills the run's live state; the close on `/runs` (`runId`, `codec: "crucible-events"`, no report)
  decodes the whole held stream into the run's one event.
- **View codecs (CR-CRU-201)** live in a registry of their own, beside the report codecs, and health lists them as
  `codecs.view`. A view codec fills an open run's live state from its held stream and is never the run's record: it
  has no `parse`, so every report and close route refuses it as an unknown codec. `bun-console` is the first: it reads
  bun's console (both wire forms) into the live state, its failures married to their detail by the rule the JUnit
  raw-output reading uses. The stream route takes a view stream under the record stream's rules; a run holding one
  closes through its report as a run with no stream does, and its batches and live state are deleted at settle.
- **The run start's total (CR-CRU-201).** `POST /api/v2/runs/start` takes an optional `total`, an integer of 0 or more
  (any other value is a 400, nothing started), the client's own count of the tests it is about to run, stored as
  `runs.total`. The live read answers the stream's own `run-start` total first, else the start's, never below the
  completed count, and 0 as no total.
- **Python unittest streams its record (CR-CRU-224).** The python client's own unittest runner
  (`clients/subtest_runner.py`) writes the `crucible-events` stream to the file `CRUCIBLE_STREAM` names,
  the shared relay (`StreamRelay`) sends it to the open run while the suite works, and the run is closed
  with `codec: "crucible-events"`. A python unittest run writes no JUnit and xmlrunner left the client;
  a pytest run and `auto-ingest` keep their JUnit record.
- **The run's framework and the `crucible.targets` table (CR-CRU-225).** A run carries the test framework that ran it:
  - **The vocabulary** *(P1)*: `bun-test`, `vitest`, `playwright` and `playwright-bdd` for bun; `pytest` and
    `unittest` for python, whose client states its runner as the framework of every run it files, the gate's tiers
    included; `nextest`, `surefire`, `go-test` and `arduino-native` are reserved for the other stacks, which adopt it in
    their own CRs. The bun client refuses a framework outside the bun four; the board stays string-only.
  - **The run's `framework`.** `POST /api/v2/runs/start`, `/runs`, `/runs/parsed` and `/runs/compile` take an optional
    `framework`, a non-empty string (any other value is a 400, nothing stored). A close states its start's framework or
    none, and one stating none inherits the start's. It is stored beside `stack` (§3.3) and answered wherever `stack` is.
  - **The table.** A bun project declares, per `package.json` script, one entry in `crucible.targets.<script>`: its
    `framework` (required), its record (a `stream: {codec, path}` or a `junit` report, `flag` or `env:<VAR>`), and
    optionally a `console` view codec and a `coverage` codec. A script with no entry keeps today's behaviour as
    `bun-test`. A codec the table declares that the board's health does not list is refused before the run opens.
  - **`codecs.stream`.** Health lists the record stream codecs (`crucible-events`) under `codecs.stream`, so a client
    checks a declared `stream` codec before the run opens; `codecs.test` is unchanged.
  - **The Vitest reporter.** `clients/reporters/vitest-crucible.ts` ships inside the client install and writes the
    `crucible-events` shape to the file `CRUCIBLE_STREAM` names. The client hands the runner its install's
    `reporters/` as `CRUCIBLE_REPORTERS`, and a project's Vitest config adds the reporter from it when it is set, so
    the config names no machine path. Its `run-start` states no total *(P9)*. A stream target's run is relayed by the
    shared `StreamRelay` and closed by the shared streamed-run close, as python unittest's is.
- **The Playwright reporter: a BDD run's test is the scenario (CR-CRU-228).** `clients/reporters/playwright-crucible.ts`
  ships beside the Vitest reporter, is handed in the same way through `CRUCIBLE_REPORTERS`, and writes the
  `crucible-events` shape to the file `CRUCIBLE_STREAM` names, one whole line as each test ends:
  - **Scenario-as-test.** Each scenario is one test per Playwright project, streamed once from its last attempt, its
    status following `test.outcome()`, so a run's counts match its JUnit report. Its `run-start` states `onBegin`'s
    total, every test in every project.
  - **`test-end` takes two optional keys:** `browser`, the project, a non-empty string; and `steps`, the scenario's
    Gherkin steps in order, each `{name, status, duration_ms?, failure?}`: the `test.step` children of the
    `Background` hook first, then the top-level `test.step`s. A hook's own step and a fixture are not steps, so a
    Before-hook failure is the scenario's failure with no failing step.
  - **The board** groups a run's test-ends into suites by (`suite`, `browser`), stores a test's steps under it
    (`run_case_steps`), and counts tests, never steps. The run detail opens a `playwright-bdd` run as feature →
    scenario → step.
  - **The live state holds no steps:** an open run's live view is its counts, current file and failures, and each live
    failure answers its `browser`, so one scenario failing under two projects reads as two failures. The steps are in
    the stored run.
  - **A stream it cannot write** gives one error line naming the path, and the reporter writes nothing more; the run
    completes.
- **The bun declaration's clean break, the `test` marker and the gate's per-framework suites (CR-CRU-226).**
  - **The clean break.** A `package.json` declaring `crucible.reportPath`, `crucible.rawReport` or
    `crucible.testScript`, with or without `crucible.targets`, is refused by `test`, `regression`, every tier verb and
    `pre-merge-gate` before anything is posted (the gate before its tsc step). The refusal (`declaration-refused`)
    names each key beside what replaced it in `crucible.targets` (an entry's `junit`, its `stream`, the entry marked
    `"test": true`), exits non-zero and files nothing. The client keeps no reader of the old keys.
  - **The `test` marker.** The entry marked `"test": true` is the script `test` runs, with the files and the name
    filter as its passthrough; the run carries the entry's framework, and the filter flag follows it (`-t` for
    `bun-test` and `vitest`, `--grep` for `playwright` and `playwright-bdd`). `test` with no files runs the whole
    script under the verb `test`, with no tier. Two marked entries, a marker that is not `true` (`false` included),
    and a marked script missing from `scripts` or with an empty body are refused before anything is posted. Only
    `test` reads the marker; with none, `test` runs `bun test`.
  - **The gate runs every declared framework.** The shared `GateSuite` carries a `framework`, and `gate_regression`
    a fourth rule: an own-stack suite whose framework is not the whole-suite run's runs in process through the
    client's own run, filed under the tier its name names, else `regression`, its row carrying its own counts,
    outcome and `client`, its counts added to the totals. The bun gate sets it from each `test:` script's entry
    (`bun-test` when it has none); the other stacks set none, so their gates are unchanged, though the python gate's
    tier runs state their runner, `pytest` or `unittest`, as the run's framework. When every own-stack
    suite is of another framework the whole-suite run is skipped and the envelope's `wholeSuite` says so. `--suites`
    naming a non-`bun-test` target runs only it; naming a `bun-test` target runs the whole suite. A non-`bun-test`
    suite measures no coverage and adds no `coverage-not-measured` warning. A non-`bun-test` entry whose key is not a
    `test:` script, or is a `test:` key with no script of that name in `scripts`, is refused by the gate before
    anything runs. `e2e` stays outside the gate, whatever its framework. A gate composed of several runs states
    `coverageRuns` beside `suites`: one row per run whose envelope carried a `coverage` block, in the order the runs
    ran, absent when none did, with no total across the runs. A row is `suite` (the whole-suite label, or the suite's
    target), `stack`, then the block's own keys: `lines` and `functions`, the run's percents, then, when the run's
    answer carries its files, `event`, `fileCount`, `moreFiles` and `files`. A row of `files` is `file`,
    `linesPercent`, `linesCovered`, `linesTotal`, `functionsPercent`, `functionsCovered` and `functionsTotal`. A gate
    that is one run alone prints that run's envelope, with its `coverage`. `run <event-id> --files <n>|all` lists a
    stored run's files in the same block, 10 by default.
  - **Left to CR-CRU-229** (split 2026-11-04, user ruling): the `playwright` codec's retirement with Playwright's JSON
    report (`STREAM_KEPT_REPORTS`), the migration of the runs stored through it, and the `junit` readings keyed by
    framework rather than stack.
- **The `playwright` codec retires; the `junit` readings follow the framework.**
  - **Retired.** The codec registry holds `crucible-events` and `junit` for test runs, and health lists `codecs.test`
    as those two. A post naming `codec: "playwright"` is refused with 400 `unknown codec: playwright`, and nothing is
    stored. Neither Playwright config writes a `json` reporter, and the bun client points only the JUnit report
    (`PLAYWRIGHT_JUNIT_OUTPUT_NAME`) into a stream run's reports dir.
  - **The stored runs migrate (schema v25).** Each run filed through the codec moves to framework `playwright-bdd` in
    the shape the stream stores (a suite per feature and browser, a case per scenario, its steps in
    `run_case_steps`), recounted by scenario; its `codec` stays as the record of how it was filed. A suite's
    `feature` is its name on a `playwright-bdd` run and NULL on any other. The rollups keep what they folded, so a day
    folded from codec runs keeps its step counts.
  - **The specification view** is a test run of framework `playwright-bdd`, whatever its codec.
  - **The readings.** The decode is told the run's effective framework (the close's, else its start's):
    `parseJunit` groups cases by classname for framework `pytest` when the report holds one suite named `pytest`, and
    `readJunitRawOutput` reads bun's console for framework `bun-test`, whatever the stack. A run that states no
    framework gets neither.
  - **The python client states its runner** as the framework on every run it files. `auto-ingest`, which runs
    nothing, states the runner `[python] runner` declares, else `unittest`, and refuses any other value before
    anything is posted.
- **A rust run's nextest stream is its record (CR-CRU-202).** The board's `nextest` record stream codec decodes
  nextest's `libtest-json-plus` stream (message-format version 0.1, which nextest marks experimental); health lists
  `nextest` in `codecs.test` and `codecs.stream`, beside `crucible-events` and `junit`. Record stream codecs share one
  line reader, so the live fill, an aborted run's record and the close read a stream through its run's codec.
  - **No runner totals.** nextest's stream states no run total and no run-end. An open run takes nextest's own test
    list (`cargo nextest list --message-format json`, as nextest wrote it) through `POST /api/v2/runs/<runId>/tests`;
    the board takes the run's total (the tests the list `matches`) and each test's binary id from it, and checks the
    stored record against that total.
  - **The rust client streams on every verb** (CR-CRU-233): the stream rides stdout, the list is posted once cargo has
    built, and the JUnit path goes once the stored record is shown equal to JUnit's.
- **Capability-based stack declarations: the eda stack (CR-CRU-278).** An electronics project belongs to one of two
  families: a **perfboard** project uses SKiDL for its netlist and its ERC and Perfboard Studio for its layout, and a
  **custom manufactured PCB** project uses the KiCad tool set; simulation is ngspice in both. So the eda declaration
  is built on capabilities, not on a field per tool. `[eda.traits]` maps each capability the project uses to the tool
  that provides it (`netlist = "skidl"`, `layout = "perfboard"`; KiCad and ngspice have since joined the vocabulary as
  `drc = "kicad"` (CR-CRU-248) and `sim = "ngspice"` (CR-CRU-249)), and each tool's settings live in its own table
  (`[eda.skidl] scripts`, one `[[eda.perfboard.boards]]` table per board, `[eda.kicad]`, one `[[eda.ngspice.decks]]`
  table per deck). A trait and its table are declared together, the tables are closed, and a capability the project does
  not map adds no step, no gate stage and no warning. The installed declaration schema (version 12) states these
  forms. Model B's `init` and `migrate` are the writer: they choose the project's EDA family and write its capability
  map and tool tables from the installed schema. The eda client is the reader: it reads the map and the tables and
  configures itself from them, deciding which verbs and gate stages run, with which tool and which settings.

### 4.5 Compile ingest
- Structured parsers per format: `rustc` (`error[EXXXX]` + `--> file:line:col`), java/
  maven (`[ERROR] /File.java:[line,col] msg`), `python` (traceback / SyntaxError),
  `typescript` (`file.ts(line,col): error TSxxxx`), `gcc` (`file:line:col: error|warning: msg`
  and `undefined reference to …` link errors; a report with no error falls back to raw),
  `go` (`file:line[:col]: msg`, a tab-indented line continuing the one before; a report with
  no positioned diagnostic is one message-only error), `skidl` (each `ERC ERROR:` line an
  error and each `ERC WARNING:` line a warning, a crashed script's traceback decoded as
  `python` decodes it; a report with no error is one error) and `kicad` (a kicad-cli
  `pcb drc` or `sch erc` JSON report: its violations, unconnected items and schematic-parity
  items, a sub-sheet's filed under `<file>:<sheet path>`; text that is not JSON, or a report
  not in that shape, is one message-only error, and a report with no error gains one, so it
  is never clean). A compile post may name the checked file in `source`, a non-empty string
  (anything else is refused with a 400, nothing stored); a `kicad` report files each
  diagnostic under it.
  Unknown/absent format → best-effort detect → raw fallback (never reject).
- Two lint decoders: `ruff` (`file:line:col: CODE message`, the fixable `[*]` mark dropped, the summary lines never a
  finding) and `clippy` (rustc's shape, each lint coded `clippy::<name>` from its help URL, rustc lints coded by
  name, the `could not compile` trailer never a finding). The hint aliases are `ruff`, `clippy`, `go vet` → `go`
  and `clang-tidy` → `gcc`, so a clang-tidy warning decodes with its `[check-name]` as its code.
- The lint exception: on a lint post that states the linter's exit (`runnerExit`), gcc's no-error fallback to raw
  is off, so a clang-tidy run holding only warnings is decoded, not stored raw; a compile post keeps the fallback.
- Records a `kind:"compile"` event; response `summary.failed` = errors, `.pending` =
  warnings (v1 client convention).

#### 4.5.1 Lint records

`lint` is a client verb, in every client. The gate runs it after `check` where a gate has one, fail-fast, and a
project declares its linter in a `[lint]` table of its `crucible.toml`:

```toml
[lint]
command = ["ruff", "check", "--output-format", "concise", "."]
format = "ruff"
```

- `command` is a non-empty list of non-empty strings. It runs in the project directory (bun: its package
  directory). A first word holding no `/` is looked up on PATH; one holding a `/` resolves against that directory.
  A command that is not found is refused, naming it, and nothing is posted.
- `format` is optional: the board's decoder for the output. Without it the client posts none, and the board
  detects the format.
- `name` is optional, a non-empty string. The marker posted as `lint` is `name`, else `format`, else the basename
  of the command's first word.
- A malformed table is refused, naming its file, before any linter starts.

The table resolves as `[gate]` does: the project's own file first, then the install's, the first file that parses
winning. A project with no file of its own inherits an install-wide `[lint]`, whatever its stack, and it replaces
that stack's default.

The defaults, when nothing is declared: rust runs `cargo clippy --workspace --all-targets --all-features -- -D
warnings` with format `clippy` and its `CARGO_BUILD_JOBS`; go runs `go vet ./...` in each module, with format
`go vet`, joined into one post whose exit is the first non-zero one. python, bun, maven and arduino have none. A
declared `command` replaces the default. With nothing declared and no default, `lint` answers `ok: true` with
`skipped: not-declared` and posts nothing, and a gate goes on with a `lint-not-declared` warning.

Each client's `pre-merge-gate` runs lint in its own order. A failing lint stops the gate at `stage: lint` with
`lint-gate-abort`; `--skip-lint` skips the stage, and `--skip-check` never does.

| Client | Gate order |
|---|---|
| python, bun | `check` → **lint** → tests |
| arduino | `compile` → **lint** → tests |
| rust | **lint** (formerly its clippy step) → regression → coverage |
| go | **lint** → `gate_regression` |
| maven | **lint** → docker-up → … (a lint failure starts no container) |

A lint run reaches the board on the compile route, and its findings are marked compile records:
the event's `kind` stays `compile` and its payload carries `lint: "<tool>"`, the linter's name. There is no new
event kind, route or column. `check` never lints, and a compile record never carries the marker.

`POST /api/v2/runs/compile` takes two optional body fields for this. `lint` is the linter's name, a non-empty
string (anything else is refused with a 400 naming `lint`). `runnerExit` is the linter's exit code, validated as
`/runs` validates it, and read on a lint post only.

The linter's exit is the verdict. A lint post with `runnerExit: 0` and empty `errors` is filed as a clean record
with zero findings. A non-zero exit whose output decodes to no error gains one synthetic error naming the exit, so
a failing linter is never shown clean. A lint record answers `LINT FAILED — N errors, M warnings` or
`LINT OK — M warnings`, and the posting agent's last outcome reads `lint · N errors · ingested` or
`lint · clean · ingested`.

On the dashboard, the Compile tab draws compile records and lint records in two groups, `Compile · N` and
`Lint · N`. A lint card names its tool, carries the broom glyph and reads `N lint errors` or `lint clean`; its
drill-in shows each finding's rule code within its file, or `clean lint — no findings`. Ingest status keeps the
two apart: `lastCompile` never holds a lint record, and `lastLint` holds the newest one.

### 4.6 Panel routing (invariant)
Compile events and test events are separate streams in the UI — a compile failure never
renders as "0/N tests" and an all-fail test run never renders as a compile error. (This
discipline is hammered into every skill; the server enforces it by `kind`.)

### 4.7 Events API + retention
As v1 (list newest-first/limit 50, delete-one, clear-project). Growth is bounded by a
**per-project retention policy**: older runs roll up into aggregates (pass/fail counts,
duration, coverage) that feed trend views — **per wave** when `context.wave` is present
(a wave's cycle history stays reconstructable), daily buckets otherwise; raw trees are
pruned with the rollup. Events indexed on `(projectKey, timestamp)`. One Bun process is
the single writer — matching SQLite/WAL's concurrency model by construction.

**A run's coverage files are read on their own.** `GET /api/v2/events/<id>?depth=coverage` answers
the event without its tree and without its raw output, and its `event` carries `coverageFileCount`,
`coverageFiles` (the files in their stored order: lowest lines percent first, then most uncovered
lines, then name) and `coverageRoot` (the leading directories every file name of the run shares,
empty when they share none). `&files=<n>` answers only the first `n` files; the count and the root
stay the whole run's. A run with no files answers 0, an empty list and an empty root.
`?depth=suites` carries `coverageFileCount` when the run has files. The files are removed with
the run, by retention and by every other path that removes a run's detail.

**Retention reaches TELEMETRY ONLY (revised 2026-09-13, CR-CRU-129).** The cap may evict
`test`, `compile` and `lifecycle` events and nothing else. It may NOT reach a structural
record — see §3.5: milestones and gates live in their own tables and are outside the cap
by construction, not by exemption.

This was learned the hard way. Until 2026-09-13 a release was a milestone event in the
same capped buffer as test telemetry, and one day's ordinary TDD work — the RED, GREEN,
VERIFY and FIX ingests of a single CR — evicted the oldest 165 events, taking the release
records for 0.1.0 through 0.1.3, four `cr-merged` records and a `release-proposal` with
them. `GET …/releases` answered `[]`, 52 landed queue rows lost their membership, and the
recovery from git tags was lossy: 0.1.0 came back with 51 CRs against the 60 it held. The
rule that replaced it is the one above, and the reason it is a rule rather than an
exemption is that exemptions are what failed — a live gate and a live proposal were both
exempt, and the release they exist to serve was not.

**The cap is CONFIGURATION and has no literal default (revised 2026-09-13, CR-CRU-129;
extended by CR-CRU-131).** A per-project `retention` wins; otherwise the fleet default
resolves from configuration; if nothing is configured there is NO cap and the server SAYS
SO at boot, naming the uncapped projects and the setting that would bound them. The
previous "last 100 runs" default was deleted, because a literal nobody configured is a cap
nobody was told about. See §4.13 for where limits live.

### 4.8 Live updates
`GET /api/stream` — SSE channel broadcasting `{type: "projects"|"agents"|"events", projectKey}`
change hints; the SPA refetches affected slices. Poll fallback every 5 s when SSE drops.

### 4.9 Ingest status (v2 defined shape)
`GET /api/ingest/status?projectKey&type=` →
`{ok, status: {hasData, lastTest: <event summary+id+ts>|null, lastCompile: …|null, lastLint: …|null}}`.
Omitted `type` ⇒ `unit`. `lastCompile` is the newest compile record that is not a lint record, and `lastLint` the
newest lint record, or null (§4.5.1).

### 4.10 Service health (v1 parity — the backend is monitored too)
`GET /api/health` → `{ok, status:"healthy", version, uptime_s, counts:{projects, agents,
events}}`. The SSE channel emits keep-alive frames every
15 s. The dashboard pins a server-health pill (healthy / unreachable) and visibly greys
all live data when keep-alives stop and a health probe fails — the frontend must never
present stale data as live. Orchestrators may gate wave dispatch on `/api/health`.
Pill fidelity (user-locked 2026-07-15): the pill is the same server-liveness badge on
every surface (home + workspace top bars) — green dot + `server healthy · live / up Xm`,
red dot + `server unreachable · retrying…`; it never shows version or event counts.

### 4.11 Dashboard (v2 UX)
- **Mission Control home (final form — round 7, 2026-07-15, user-locked via review
  board)** — title bar: logo + one-liner slogan + the Health Pill. Below it, the
  **projects row**: a second-row header pane, **flow (wrapping) layout** scaling to
  any project count, one badge per registered project in the canonical format
  (**name + type badge**), ordered **most-recently-active first, inactive last**;
  badge display state is binary **active / inactive** — active while the project
  has ≥1 live agent (agent inactive rules apply); inactive once the system-wide
  configurable project-inactive timeout (`project_inactive_ms` in the server's
  `crucible.toml`, §4.13; default 1 h) elapses after its last activity (locked
  round 13; v2 projects listing carries additive `active`+`lastActivity`). The
  row also carries a **⚙ manage chip** opening the **Projects manager**
  (`/manage` slide-over, CR-CRU-012):
  add project + edit name/type/sutRoot/per-project liveness overrides/retention;
  the project key is immutable (additive `PATCH /api/v2/projects/<key>`).
  Projects are **archivable** (round 14, in 0.1.0): archived projects vanish
  from the projects list and their records are excluded from every internal
  query while retained; agent calls → 404 with an archived hint (no
  auto-resurrect); explicit unarchive restores everything intact.
  **Clicking a badge drills down** to `/p/<key>` — never filters. The
  home body is the **collective all-projects timeline** (newest-first, each
  project contributing up to its retention limit) whose **filter pulldown lives in
  the timeline pane header** (default "All projects", filters only the timeline,
  in place). No Projects pane and no agent rows on home. Three levels with a
  consistent `←` back chip: home → workspace (`← projects`) → run drill-in
  (`← timeline`); the back chip behaves exactly like Esc / scrim / browser back.
- **Agents — nested under their project, workspace-only (final form — round 6,
  2026-07-15)** — agents are NEVER a flat standalone section. They render in exactly
  one place: the workspace's right-side **Project pane** — project card (name + type
  badge, agent rollup, coverage meters) with the project's live agents and tombstones
  as `⌁`-marked (heat-amber) indented sub-rows beneath it, then the Vitals cards.
  Each sub-row: liveness dot (🟢 online / 🟡 stale / ⚪ offline), display name, current
  `message`, relative last-seen. The home shows no agents — project chips carry the
  liveness dot. The workspace **Agents tab is dropped**. Agent sub-row click filters
  the visible timeline to that agent (in place). Implementation lands in CR-CRU-007.
- **Run timeline** — newest-first event cards: agent, tier, pass ratio (`34/34` green /
  `3 failed of 5` red / pending count), duration, expandable suite→test tree with per-test
  status; compile cards show error/warning counts and per-file structured errors.
- **RED→GREEN transition marker (= Cycle; terminology locked 2026-07-15)** — when
  an agent's failing run is followed by its passing run, the timeline surfaces the
  transition explicitly (the core TDD story v1 told). A RED→GREEN pair is a
  **Cycle** — one step in a CR's execution; **CR groups cycles, Wave groups CRs**.
  The marker labels the Cycle from `context.cycle` (optional additive RunContext
  string carrying the orchestrator todo's description) with the agent stem as
  identifier. Cycles are DECLARED, not only inferred (locked round 15): the
  orchestrator **files the cycle plan** (`POST /api/v2/projects/<key>/plans`,
  server-assigned numeric cycle ids), activates cycles, and closes them —
  **a cycle's span completes when the orchestrator confirms the GREEN; the CR
  closes on feature merge** (a GREEN run alone never closes anything).
  **Attachment is a registration binding, not a client guess (locked
  2026-08-01):** agents **register bound to a cycle** — the TDD phases
  (`RED | GREEN | FIX | VERIFY`) MUST declare their cycle at registration,
  while ORCHESTRATOR and report agents may register unbound — and the **server
  validates that binding and stamps the attachment** onto every ingest from the
  bound agent; no client ever resolves "the active cycle", and an invalid
  binding (unknown / pending / done cycle, closed plan) is refused with a 409
  naming the actual state. Unregistered callers are refused (409) on the
  workflow verbs and on ingest alike — the server never materialises an agent
  it was never told about. The timeline renders the plan inline (active cycle =
  open event span); the Wave → CR → Cycle **workflow lens** consumes the plan
  first with inferred pairing as fallback; planless projects degrade gracefully.
  Cycles are not only RED→GREEN: **VERIFY and FIX steps are cycles under
  identical rules** (optional `kind: red-green|verify|fix`; locked round 16) —
  `done` = GREEN-confirm / report-acceptance / fix-batch-green respectively.
  **Tracks (locked round 17): a CR is always executed within a track.** Model-B
  track operators register `track` with the CR's plan (clients auto-attach it
  from `WORKFLOW_ROLE`); single-orchestrator projects omit it and work
  seamlessly — the lens renders a Track level only when a wave spans >1 track.
  **Roles vs the tool (corrected round 25):** MAINLINE ORCHESTRATOR and
  ORCHESTRATOR are workflow ROLES; **Crucible is a front-end tool and tracking
  system** — never a workflow actor, never lending its name to workflow
  concepts. Workflow-state env vars are `WORKFLOW_ROLE` (mainline | track-n),
  `WORKFLOW_WAVE`, `WORKFLOW_CYCLE`, and nothing else; the `CRUCIBLE_*`
  prefix is reserved for Crucible's own configuration.
  **Model B in one sentence (locked round 29):** a flow of ACTIONS triggered by
  ACTORS with specific ROLES. Multi-track (parallel) and single-track
  (sequential) execution differ only in which actor roles are present and how
  the actions are scheduled — the model itself is uniform, which is why Crucible
  needs exactly one data model for both shapes: actors = agents carrying roles;
  actions = registrations, runs, plan verbs, cycle confirms, CR closes,
  milestones, gates. Everything Crucible tracks is an actor acting.
  **Role hierarchy (locked round 27):** roles nest by scope — MAINLINE
  ORCHESTRATOR (widest: the project workflow — allocates lanes, launches waves,
  gates boundaries) → ORCHESTRATOR (track scope: one lane's CR queue) →
  **RED / GREEN / VERIFY / FIX (agentic roles at the narrowest scope: one phase
  of one cycle)**. Every level is an agent to Crucible; role determines scope
  and authority (file plans / confirm cycles / close CRs / gate waves), and the
  tool observes the hierarchy without being part of it.
  **Containment hierarchy (locked round 18):** Project → mainline orchestrator →
  (spawns) track orchestrators in multi-orchestrator Model B; single-orchestrator
  projects have mainline only (alias **vidushi**). An orchestrator is a **special
  agent** — coordinator/manager of the workflow — and is an agent in every
  respect (registration, heartbeats, runtime, tombstone); its special role is
  filing and driving the cycle plan. Both project shapes are first-class.
  **The highway model (locked round 19):** tracks are numbered lanes — Track 1,
  2, 3… (wire format `track-<n>`) — where **CRs are the vehicles**; the mainline
  allocates CRs to lanes from their depends-on graph (independent CRs run in
  parallel lanes, dependents queue). Track orchestrators enforce the workflow
  rules and verify agents deliver their work accurately within their lane.
  **Wave boundary (locked round 20):** the wave is the synchronization boundary —
  all lanes pause when their individual queues complete; the next wave launches
  after design reviews/corrections. Tracks get NO dedicated UI surface (they are
  transient lanes within a wave): the lens's conditional Track level + badges is
  their whole representation, and the wave group header carries per-lane
  completion chips plus an inferred wave state — `running` → `lanes complete ·
  awaiting review` (the boundary pause) → superseded when the next wave opens.
  No wave-control API; state is inferred from plan states + gate events.
  **Gate events + Workflow tab (locked rounds 21–22):** no-mistakes pipeline runs
  at wave boundaries are ingested as first-class `gate` events (codec
  `no-mistakes`: intent, outcome, step ladder with findings/fix rounds, fixes
  table, pushed commit/PR — a no-mistakes push is categorically distinct from an
  ordinary push, which never reaches Crucible). The timeline renders a full-width
  wave-boundary card; the drill-in mirrors the axi structure. The workspace gains
  a dedicated **Workflow tab** (Runs · Workflow · Coverage · Compile · BDD) in two
  panes, each its own scroll (storyboard F22): **Now** above — what is running,
  and only that: the open plan as a **per-CR todo view** (active cycle expanded
  with its live runs), the running no-mistakes gate in F21's gate view (plan first
  when both run; a parked run also lists its findings there, read-only, since
  the answer is given in the harness, never on the board), or the single line `Nothing running → Roadmap` — and the **History**
  pane below, the Wave → [Track] → CR → Cycle history lens. On a phone the
  two panes are sub-tabs, Now selected on entry. Wave states: `running → lanes
  complete · awaiting review → gated → superseded`. (CR-CRU-011 + CR-CRU-013;
  Now and History, CR-CRU-172.)
  **Milestones (locked round 24):** gap-analysis / design-review / stage-flip
  entries are workflow events on the **project workspace timeline ONLY** — the
  home collective feed stays a cross-project run feed (a compact gate entry is
  the one exception). **Execution roadmap (locked round 24):** the Wave → CR
  sequence table with depends-on and DERIVED statuses (PENDING = no plan,
  IN_PROGRESS = open plan, COMPLETED = closed + merge) ships in **0.2.0**
  (CR-CRU-014, schema designed now — storyboard F14); binding forward-compat on
  0.1.0: `plans.cr` is the verbatim stable join key, the queue table is purely
  additive. **Placement (user-locked 2026-07-16; tab ORDER corrected to match
  CR-CRU-076, and the Project-pane chip RETIRED by user ruling 2026-09-12 —
  supersedes the round-25 slide-over):** the Roadmap is a **first-class workspace
  tab** — order `Roadmap · Workflow · Runs · Coverage · Compile · BDD` (Roadmap was
  added by CR-CRU-014 into the post-CR-021 order and made the FIRST tab by
  CR-CRU-076; the round-21–22 enumeration earlier in this section predates the
  Roadmap tab and is left as the historical lock it is);
  `/p/<key>/roadmap` deep-links to the tab; **the Project pane carries NO roadmap
  chip.** The 2026-07-16 lock gave it a 🗺 shortcut as a second door to the same
  route; once CR-CRU-076 made Roadmap the leftmost tab, a second door two inches
  away stopped earning its space and the user retired it (ruling 2026-09-12, *"it
  is not useful"*; implemented by CR-CRU-123 §S2, which re-points CR-CRU-079's
  pathname/pushState assertions at the surviving tab-strip door rather than
  deleting them). The empty state carries the
  queue-registration imperative (the roadmap is required by Model-B tracking). **Analytics (user-locked 2026-07-16):** the
  progress/velocity/estimation model is a full design contract —
  [DN-crucible-analytics.md](DN-crucible-analytics.md) (two-clock model,
  weighted burndown with queue snapshots, confidence-gated Monte Carlo P50/P80
  bands, schedule health; zero new agent reporting) — implemented by
  CR-CRU-022 on the Roadmap tab.
  **Velocity leads with the project's week** (the user, 2026-12-22, F40 to F43; CR-CRU-337): the points merged since
  Monday, then the points in progress, then the release's pace beside the pace it needs. A release's clock runs from its
  first cycle to its ship, on local days. Points count only at the merge.
  All in v0.1.0: plan API + lens in CR-CRU-011, fleet plan verbs
  (plan-file / cycle-activate / cycle-done / cr-close) in
  CR-CRU-008.
- **Coverage** — line/function/branch meters on green regression events; latest-green
  coverage shown at project level. The Coverage tab lists the files of the latest green
  coverage run in one table beneath its totals: a heading `Files · N`, then a row per file with
  its name, lines, a meter, the lines percent and its functions. The table opens on the first 50
  files, with one `show all N` control for the rest, and has no sort and no filter.
- **Coverage files on a run's page** — a test run that kept coverage shows one line above its
  test tree (its lines percent, its functions percent when it has one, and its file count),
  folded when the page opens; a click unfolds the same file table, reading the files then. A run
  with coverage and no files shows its totals and `no per-file coverage for this run` on both
  surfaces. A file's name is shown without the directories every file of the run shares; a name
  too long for its cell is cut on the left, and on touch media it is shown whole and wrapped.
  On the phone band a row's functions sit beneath its name.
- Localhost tool aesthetics: fast, dense, dark-friendly, zero build step.
- **Design consistency (user-locked during CR-007):** one design vocabulary
  everywhere. Status chips/badges are deliberate HIGHLIGHT elements (the F4½
  chips row, ratio pills, type badges) and may be boxed; tree rows and inline
  content convey status by TEXT COLOR alone (pass green · fail red · pending
  yellow — the universal palette). The same components, palette, and navigation
  patterns (`←` back chips, drill-down vs filter semantics, pane headers)
  repeat identically across every surface; VERIFY's fidelity sweep checks
  cross-surface consistency, not just per-frame compliance.

**Navigation model (decided 2026-07-14):** two routed pages + one overlay. Mission
Control home (`/`), project workspace (`/p/<key>`), and the run drill-in as a
slide-over overlay (`…/run/<eventId>` suffix) that opens over whichever surface is
active and closes back to its exact state (Esc / scrim / browser back, and the
consistent `←` back chip at every level — round 6). Top-bar project chips drill down
to the workspace; the filter-by pulldown filters the collective home timeline in
place; project cards/names also navigate; workspace agent sub-rows filter the
visible timeline to that agent; run cards open the
drill-in with a codec-aware body (suite tree for tests, per-file diagnostics for
compile); transition markers open the GREEN run with the paired RED one hop away;
coverage trend points open their producing regression run; the health pill never
navigates. All states deep-linkable; SSE keeps every surface live.

**Drill-in density (decided 2026-07-14; tier-default revision 2026-07-15 round
10):** one drill-in surface whose **default mode is contextual by tier** —
`regression`/`e2e` (broad, orchestrator-fired sweeps) open in **Density**; all
other tiers (the focused RED/GREEN/VERIFY/FIX cycle runs) open in **Detail**. The
header **Detail ↔ Density switch is the manual override**, remembered per tier
group — never decided by test count. Compile drill-ins carry no mode switch
(diagnostics-by-file is their single form). Density mode applies:
failures-float/green-folds, heat-strip minimap (1 cell = 1 test, click-to-jump,
any run size), failure digest (identical assertion messages grouped). Always-on in
both modes: virtualized tree, progressive payload paging (suite summaries first,
leaves on expand). Independent: the comfortable/compact/ultra density toggle.
Deferred post-0.1.0: the filter bar (status chips + free-text + module facet).
Compile reporting is agent-agnostic — any agent may post compile/reference
failures; RED agents are the default reporters (TDD).

### 4.12 BDD harness for frontend projects (later wave — approved 2026-07-14)
BDD-style UI testing applies only to `type:"frontend"` projects — and for those,
Crucible is not just a sink: it can **harness and execute the BDD suite on the agent's
behalf** using Playwright (agent asks `POST /api/v2/projects/{key}/bdd/run`; Crucible
runs the suite against the project's `sutRoot`, ingests the result through the
shipped Playwright reporter's `crucible-events` stream, and returns the event id). This closes the v1 gap where the
BDD/Playwright runtime was never fully realized. Scoped to a post-skeleton wave.

### 4.13 Configuration — a limit is configuration, never a constant (added 2026-09-14; CR-CRU-129, CR-CRU-131)

**A limit is CONFIGURATION.** No numeric limit that governs what an operator or an agent
SEES, or how long the server WAITS, is compiled into source. A standing rule, not a
preference, and it was earned: `DEFAULT_RETENTION = 100` was a number one author chose,
reachable by nobody, and it evicted every release this project had ever shipped (§4.7).

The corollaries are as load-bearing as the rule:

- **A bounded window over unbounded content cannot be fixed by choosing a larger bound.**
  Delete the window and query for what you need. `QUEUE_EVENTS_LIMIT = 5000` scanned the
  newest 5,000 EVENTS to find `cr-merged` milestones, with a comment claiming 5,000 was
  "far above any real project's milestone count" — it was measuring the wrong population,
  since 97% of those rows were test telemetry. Raising it would have been the same defect
  with a bigger number.
- **The default is configuration too.** Unconfigured resolves to a shipped, EDITABLE,
  documented default — not to a number hidden in source, and not to unbounded. The one
  exception is retention, where unbounded IS the honest answer (keeping more events costs
  disk) and the server therefore DISCLOSES it at boot.
- **A stated bound must be ENFORCED, from the same data that documents it.** A range
  declared in prose and checked nowhere is the "stated budget, unbounded content" defect
  this project keeps finding. The validator reads the bound from the table the operator
  edits, so the documented bound and the enforced bound cannot drift.
- **Tests inherit the rule.** A test configures a limit through the real surface and
  derives its expectation from what it reads back; one that hardcodes the limit it checks
  freezes the same defect from the other side.

**Where it lives (CR-CRU-131):** `crucible.toml`, a `[limits.<name>]` table per limit
DOCUMENTING four things — `description`, `recommended`, `min`, `max` — in
TOML-conventional bare lower `snake_case`, with the operator's own setting as a separate
optional `value` so an override never destroys the recommendation it departs from. TOML because both stacks already read it: Bun parses it natively
and Python uses stdlib `tomllib`. Values are read at the POINT OF USE rather than
imported, so an operator's edit takes effect without a restart. `docs/RUNBOOK.md` carries
the same set as prose, with its figures CHECKED against the table rather than transcribed
from it.

**A limit is owned by the process that ENFORCES it**, because the server and the clients
are not necessarily on the same machine: a client resolves a project directory and posts
over HTTP, while the server may be installed anywhere. So the server's five (run-abandon
deadline, project-inactive window, retention, `ingest_body_bytes`, `raw_output_chars`) live
in a `crucible.toml` beside the server's own configuration, and the clients' three (field truncation,
error-detail truncation, roadmap list length) live in a `crucible.toml` in the PROJECT
directory beside the `.env` the clients already read. Neither process reads the other's
file. One schema, one loader shape, two locations — one source per enforcer, not one file
for two machines.

**The defaults SHIP with the package; the editable file is INSTALLED.** The two install
artifacts are separate by design — `crucible-axi` on PyPI (driven by `uv`) is an install
orchestrator that lays the client fleet down on the agent's machine, and
`@anthill-tec/crucible-server` on npm carries the server — so a file in a git checkout
reaches neither. Each distribution therefore carries its own `crucible.toml` as PACKAGE
DATA (the client fleet is already force-included the same way), which is what makes "no
literal in source" reachable: the last resort is a data file in the distribution, not a
number in a resolver. The operator's editable copy is laid down by the installer,
commented, at the path they will edit, declared in the install manifest, and not silently
deleted by `uninstall` once edited. Because each side's limits live in its own package,
client and server can be at different versions on different hosts without either reading
a file the other wrote.

**There is no environment-variable layer for a limit.** An authoritative, editable,
documented file does not need a second way to say the same thing, and a second way is a
second place to look when a value is not what you expected, so
`$CRUCIBLE_DEFAULT_RETENTION`, `$CRUCIBLE_RUN_ABANDON_MS` and
`$CRUCIBLE_PROJECT_INACTIVE_MS` are retired as overrides.
The variables that are NOT limits and cannot move into a file are `CRUCIBLE_DB` and
`CRUCIBLE_PROJECT_KEY`: they answer *where am I and who am I*, which must be answerable
before any file can be found. CR-CRU-139 retired `$CRUCIBLE_PORT`, `$CRUCIBLE_HOST`,
`$CRUCIBLE_URL` and `$CRUCIBLE_BASE` — a connection is configuration too, and neither
side needs its own address to FIND its configuration: the server resolves its store
first and reads the file beside it, and a client resolves its file from the project
directory it was given. The `CRUCIBLE_*` prefix is reserved for Crucible's own
configuration (§4.11). Precedence is therefore two layers, and only retention has both:
the file, then a per-project value in the store.

**A stream is bounded by the same limit (CR-CRU-200).** `ingest_body_bytes` bounds one request body and a
stream's total: the bytes an open run's test stream may hold across all its batches. A batch that would take the
stream past it is refused with a 413 naming the limit, and the stream is marked cut. A stream has no size limit
of its own (user ruling 2026-10-30).

**The one cadence compiled into source (user ruling 2026-10-30).** `LIVE_FRAME_MS` (2000, a named constant in
`src/store.ts`) paces the live frames: a batch that changes a run's live state emits its project's `events` change at
most once per window, and a change inside the window is deferred to the window's end. It governs how often the screen
repaints, not what anyone sees or how long the server waits, so it is not a limit: the server's limits stay five, and
the cadence is not configurable.

## 5 Quality requirements
- **E2E POV (user directive 2026-07-15): the design storyboard is the E2E acceptance
  contract.** Once the server + SPA are alive (Wave 3), a browser-driven E2E suite
  (Playwright headless against the real `bun run start` instance) derives its
  scenarios from the storyboard frames — F1 empty state, F2 agent rail, F3 RED card,
  F4/F4½ drill-in + density, F5 compile card, F6 transition marker, F7 coverage,
  F8 workspace, F9 tombstone decay, F10 backend-down grey-out — asserting the
  developed UI matches the storyboarded behavior. Wave-3 UI CRs carry frame-mapped
  E2E ACs; E2E runs ingest into Crucible itself with `tier: "e2e"`.
- Full TDD via the project's own tooling: `bun test`, JUnit reporter, lcov coverage,
  ingested to Crucible itself via `bun-crucible.py` / `crucible-report-bun`.
- Server start < 1 s; ingest of a 1000-case JUnit directory < 500 ms.
- State survives restart (SQLite db reload); a corrupt db file must not prevent boot
  (rename aside, start fresh, log loudly).
- No external network at runtime; all UI assets vendored.

## 6 Rollout (re-decided 2026-07-14: CR-first, no pre-built skeleton)
Implementation proceeds through the CR queue (held on the Crucible board) with
RED/GREEN/VERIFY dispatch per the orchestration flow from the first line of production
code. Wave shape is proposed at wave-open; expected coverage: v1-shim contract tests
(derived line-by-line from the DN), storage (bun:sqlite), codec layer, clean v2
API + AXI, dashboard shell, then depth (drill-in, transitions, coverage trends), then
client-fleet upgrade, then the BDD harness (§4.12). Crucible ingests its own runs
(via `bun-crucible.py` → later `crucible-axi`) as soon as ingest lands.

## 7 Non-goals (v2.0)
- Auth/multi-user/remote hosting; Crucible stays a localhost single-developer tool.
- A database server — embedded `bun:sqlite` only (§2), no external daemon.
- Historical analytics beyond the capped per-project event log (trend charts over
  retained events are in scope; unbounded history is not).
- CodeForge/Velocity integration beyond sharing the agent-protocol conventions.

## 8 Open questions
- (none — storyboard review closed all design questions 2026-07-14)

(Resolved 2026-07-14: upgraded clients send `tier` explicitly — §3.3; BDD used a
dedicated codec with trace links (since retired: BDD streams `crucible-events`
through the shipped Playwright reporter, §4.4), and Crucible can harness the run —
§4.12; run `context` {git, wave, orchestrator} decided as all-optional — §3.3;
retention: wave-aware rollups — §4.7, whose "100 full-fidelity runs" default was
DELETED 2026-09-13 by CR-CRU-129 and is now configuration with no literal fallback;
TOON: reversed
2026-07-28 — official TOON libraries on both stacks and the spec is the contract;
the Crucible subset was retired by CR-CRU-046 — and narrowed again 2026-09-14, when
CR-CRU-132 deleted the SERVER's TOON rendering outright as spec creep (measured that
day: no `fmt=toon` in any client, none in `public/`, six test files the only
exercisers), leaving official TOON as the contract for the CLIENT-side AXI envelopes
only — §65.)
