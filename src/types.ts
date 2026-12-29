// CR-CRU-001 §S1 — Domain types (PRD-crucible-v2 §3)

export interface LivenessConfig {
  staleAfterMs: number;
  tombstoneAfterMs: number;
  pruneAfterMs: number;
}

export const DEFAULT_LIVENESS: LivenessConfig = {
  staleAfterMs: 60_000,
  tombstoneAfterMs: 300_000,
  pruneAfterMs: 3_600_000,
};

export interface Project {
  key: string;
  name: string;
  type: "backend" | "frontend";
  sutRoot: string;
  createdAt: number;
  liveness?: Partial<LivenessConfig>;
  /** §S4 — this project's OWN raw-event retention cap, in events per kind.
   * CR-CRU-129 §S2 — THERE IS NO DEFAULT LITERAL. Absent, the sweep falls
   * back on `defaultRetention()` (`src/store.ts`), which reads the
   * `[limits.retention]` table of the server's own `crucible.toml` PER SWEEP
   * and yields `undefined` — NO CAP, nothing evicted — when that file is
   * absent or does not parse. Nothing sits in front of that file and nothing
   * beneath it: the environment override that once did is retired.
   * Unconfigured therefore means UNBOUNDED, and the boot banner discloses it
   * by project name. The `default 100` this comment used to claim was
   * `DEFAULT_RETENTION`, deleted by that section: on 2026-09-13 the literal
   * silently evicted every release this project had shipped. A cap is
   * configuration; re-introducing a constant here re-introduces the defect.
   * `retention: 0` is a DECLARED cap and still wins over the fallback
   * (`??`, never `||`). */
  retention?: number;
  /** CR-CRU-008 §S4 — guarded run deletion config gate (default false:
   * the run journal is an immutable audit log unless a human enables this). */
  allowRunDeletion?: boolean;
  /** CR-CRU-130 §S4 — the milestone vocabulary this project DECLARED, and only
   * that: the seeded words every project starts with are not its declaration,
   * and the reserved pair is the server's, so neither appears here. ABSENT
   * until the project declares one (`PATCH /api/v2/projects/<key>`). What a
   * milestone POST is actually validated against — declared, seeded and
   * reserved together — is `Store.acceptedMilestoneTypes`, resolved from the
   * single definition in `src/store.ts`. */
  milestoneTypes?: string[];
  /** §S1/§S3 — the project's own flat map of non-secret string facts, keyed
   * by environment-variable-shaped names. ABSENT when the project has none,
   * as `milestoneTypes` is; written only through
   * `PATCH /api/v2/projects/<key>/metadata`. */
  metadata?: Record<string, string>;
}

/**
 * CR-CRU-059 §S1 — the enumeration an agent registration may declare its
 * identity SOURCE from (mirroring `AGENT_ROLES`, and the clients' own
 * `--source {claude-md,package-json,git-repo,manual}` argparse choices).
 * Typed as a union so the type stops lying: `source?: string` is what let
 * CR-CRU-054's hardcoded out-of-enum `"openclaw"` ship undetected.
 */
export const IDENTITY_SOURCES = ["claude-md", "package-json", "git-repo", "manual"] as const;

export type IdentitySource = (typeof IDENTITY_SOURCES)[number];

export interface AgentIdentity {
  displayName?: string;
  /** CR-CRU-059 §S1 — OPTIONAL (absent stays legal), but when present it must
   * be an `IDENTITY_SOURCES` member; validated at the route boundary. */
  source?: IdentitySource;
  repoPath?: string;
}

/**
 * CR-CRU-044 §S1 — the enumeration an agent registration must declare. Role
 * is WHAT the agent is doing (identity stays WHO it is), so it is its own
 * first-class field rather than a guess from the agentId's shape.
 */
export const AGENT_ROLES = ["RED", "GREEN", "FIX", "VERIFY", "ORCHESTRATOR", "report"] as const;

export type AgentRole = (typeof AGENT_ROLES)[number];

export interface Agent {
  agentId: string;
  projectKey: string;
  status: "online" | "busy";
  message: string;
  identity: AgentIdentity;
  firstSeen: number;
  lastSeen: number;
  /**
   * CR-CRU-044 §S1 — declared at registration. ABSENT for historical
   * (pre-CR-044) rows: no back-fill, never fabricated.
   */
  role?: AgentRole;
  /**
   * CR-CRU-056 §S1 — the cycle this agent registered bound to, validated at
   * the register route (exists, open plan, active). ABSENT when the agent
   * registered unbound: no back-fill, never fabricated.
   */
  boundCycleId?: number;
  /**
   * The outcome of the agent's last run, as an ingest route wrote it (a test
   * run's tally, a compile or lint record, a refusal), and when. Kept apart
   * from `message`: nothing the agent says touches them. ABSENT on a row that
   * has had no outcome since it was made.
   */
  lastOutcome?: string;
  lastOutcomeAt?: number;
}

export interface RunSummary {
  total: number;
  passed: number;
  failed: number;
  pending: number;
  duration_ms: number;
}

export interface TestLeaf {
  name: string;
  status: "pass" | "fail" | "pending";
  duration_ms: number;
  failure?: {
    // Each part is optional: a runner may record a failure by its type alone.
    message?: string;
    type?: string;
    trace?: string;
  };
  // A scenario's steps, in order; absent when the test has none.
  steps?: TestStep[];
}

/** One step of a test (a BDD scenario's Gherkin step): a leaf's own shape, without steps. */
export type TestStep = Omit<TestLeaf, "steps">;

export interface SuiteNode {
  name: string;
  status: "pass" | "fail" | "pending";
  children: TestLeaf[];
  // The Playwright project (browser) a scenario ran under, from the
  // `browser` of its crucible-events `test-end`. Optional: absent when none stated.
  browser?: string;
}

export interface CoverageAxis {
  total: number;
  covered: number;
  percent: number;
}

export interface Coverage {
  lines: CoverageAxis;
  functions?: CoverageAxis;
  branches?: CoverageAxis;
}

/**
 * One file of a run's coverage, under the name its report writes: its lines,
 * and its functions when it has any. Each axis's percent is `coveragePercent`'s.
 */
export interface CoverageFile {
  path: string;
  lines: CoverageAxis;
  functions?: CoverageAxis;
}

/** CR-CRU-002 §S1 — canonical normalized-run shape produced by every codec. */
export interface RunSchema {
  summary: RunSummary;
  tree: SuiteNode[];
  coverage?: Coverage;
  /**
   * The files `coverage` was decoded from, in no fixed order: set whenever
   * `coverage` comes from a coverage block (empty when the block states no
   * file), absent on any other run.
   */
  coverageFiles?: CoverageFile[];
  // CR-CRU-038 §S2b — run-level captured runner output (stdout/stderr),
  // threaded codec→ingest→event so the frontend raw-toggle has real data.
  raw?: string;
}

/**
 * CR-CRU-223 §S1 — one failure an OPEN run has reported so far, as its live
 * state holds it: the test's id, name, suite and file, and the first thing that
 * explains it — its message, or its type when it gave none.
 */
export interface RunLiveFailure {
  id: string;
  name: string;
  suite: string;
  file: string;
  // The browser (Playwright project) the test failed under; absent when none stated.
  browser?: string;
  message?: string;
  type?: string;
}

/**
 * CR-CRU-223 §S1 — the live state of an OPEN run: the tests finished so far by
 * status, the runner's own total (absent when it gave none), the file of the
 * last finished test, and every failure so far, oldest first. Read through
 * `Store#runLive`; CR-CRU-200 fills it from the run's test stream.
 */
export interface RunLive {
  completed: number;
  total?: number;
  passed: number;
  failed: number;
  pending: number;
  currentFile?: string;
  failures: RunLiveFailure[];
}

export interface RunContext {
  git?: {
    branch: string;
    commit: string;
  };
  wave?: string;
  orchestrator?: string;
  // CR-CRU-007 §S2 (round 10, additive) — the orchestrator todo's description
  // labelling the RED→GREEN cycle this run belongs to.
  cycle?: string;
  // CR-CRU-011 §S0 (additive) — declared-plan linkage: the numeric id of the
  // plan cycle this run belongs to. CR-CRU-024 §S7 — VALIDATED on ingest against
  // stored plan state (Crucible is the source of truth): an id matching no cycle
  // in any of the project's plans is REFUSED (400, never stored); a terminal
  // (done/skipped/failed) cycle is accepted but flagged as a stale reference; an
  // active/pending cycle links silently.
  cycleId?: number;
}

export type Tier = "unit" | "module" | "integration" | "e2e" | "regression" | "bdd";

/**
 * CR-CRU-084 §S1 — ONE artifact a `release` delivered: the registry it was
 * published to, the package NAME it carries there (which is registry-specific
 * and NOT the project name), and the version. Crucible never verifies that the
 * publish happened or that the package is reachable (spec Non-goals): this is
 * what the release ceremony DECLARED it shipped.
 */
export interface PackageRef {
  registry: string;
  name: string;
  version: string;
}

export interface LeakRecord {
  endpoint: string;
  port: number;
  test?: string;
  pid?: string;
  cmd?: string;
  request?: string;
}

export interface RunEvent {
  id: string;
  projectKey: string;
  agentId: string;
  // CR-CRU-013 §S1+§S4b — gate/milestone join the event-kind family.
  kind: "test" | "compile" | "lifecycle" | "gate" | "milestone";
  tier: Tier;
  stack?: string;
  /** The framework the run ran under, beside its stack; absent when none was stated. */
  framework?: string;
  codec?: string;
  context?: RunContext;
  /**
   * CR-CRU-094 §S1 — the plan cycle this run is bound to, served from the
   * `events.cycle_id` COLUMN so a reader can tell a bound run from an unbound
   * one without unpacking `context`. The column is DERIVED at the single
   * row-insert seam (`insertEvent`), which PREFERS `context.cycleId` — itself
   * stamped at the one ingest seam, `resolveIngestAttach`. §S2 — the field is
   * set directly by exactly ONE constructor, `recordLifecycleEvent`, whose
   * event carries no `context` of its own (giving it one would enrol a
   * register/unregister event in the cycle's RUN lists); every run-bearing
   * constructor stamps `context` alone. The two representations are therefore
   * disjoint per event kind and cannot disagree. ABSENT — never null,
   * never 0 — on an unbound run and on every pre-094 row, which the retrofit
   * leaves NULL rather than reconstructing a binding that was never recorded.
   */
  cycleId?: number;
  /**
   * The release this run verifies, served from its own column. Set only by
   * a run filed with a declared release and never beside a cycle; ABSENT on
   * every other event, never null.
   */
  release?: string;
  timestamp: number;
  // CR-CRU-011 §S1 (additive) — lifecycle events only: which transition this
  // event records, and (on "unregistered") the firstSeen snapshot taken
  // BEFORE the agents-row deletion so the final runtime survives it.
  action?: "registered" | "unregistered";
  firstSeen?: number;
  name?: string;
  summary?: RunSummary;
  tree?: SuiteNode[];
  coverage?: Coverage;
  /**
   * The files a run's coverage came from, in the order they are positioned at
   * ingest. Carried only by the event `recordTestEvent` returns, and only when
   * it kept the run's coverage: the files are stored as `run_coverage_files`
   * rows, never in an `events` column, and no stored event is read back with them.
   */
  coverageFiles?: CoverageFile[];
  // CR-CRU-038 §S2b — run-level captured runner output; persisted and served
  // verbatim, and (unlike coverage) retained even on a failing ingest.
  raw?: string;
  compile?: unknown;
  // CR-CRU-013 §S1 (gate) — the full no-mistakes gate object, stored verbatim
  // (forward-tolerant: fields outside the ladder round-trip untouched).
  gate?: unknown;
  /**
   * CR-CRU-073 §S1 — the release VERSION this gate gated (a bare SemVer),
   * stored first-class on the event, never parsed back out of the free-text
   * intent. ABSENT on a versionless gate and on every non-gate kind.
   */
  version?: string;
  /**
   * CR-CRU-162 §G5 — the no-mistakes run id this gate snapshot belongs to,
   * lifted from the posted gate's own `run.id` when it carries one. It is what
   * ties a gate to its recorded decisions. ABSENT when the gate names no run
   * (never fabricated) and on every non-gate kind.
   */
  runId?: string;
  /**
   * CR-CRU-073 §S1 — the release-retirement marker (epoch ms). Stamped when
   * the gate's release ships (or on insert for an already-released version);
   * a live gate has NO marker. ABSENT until retired.
   */
  retiredAt?: number;
  /**
   * CR-CRU-057 §S1 — the posting agent's DECLARED role (CR-CRU-044), stamped
   * server-side at write time through CR-CRU-056's `resolveIngestAttach` seam
   * so classification survives the agent row's deletion at unregister. ABSENT
   * when no role was declared: no back-fill, never fabricated, and NEVER
   * derived from the agentId's shape.
   */
  role?: AgentRole;
  /**
   * CR-CRU-057 §S1 — provenance of `role`: `false` = declared by the agent at
   * registration (every write-time stamp); `true` is reserved for the §S4
   * one-time labeled backfill. Present exactly when `role` is.
   */
  roleInferred?: boolean;
  // CR-CRU-013 §S4b/§S4c (milestone) — flat carrying fields.
  type?: string;
  label?: string;
  commit?: string;
  /**
   * CR-CRU-080 §S4 — a `release` milestone's SHIP instant: the tag's own
   * commit date in epoch SECONDS (`git log -1 --format=%ct <tag>`), computed
   * by the ceremony — the only actor standing in the repo with git. Distinct
   * from `timestamp`, which is when the release was RECORDED. ABSENT on a
   * release recorded before §S4 and on every non-release event.
   */
  releasedAt?: number;
  /**
   * CR-CRU-091 §S1 / CR-CRU-130 §S1 — a milestone's DECLARED target date: when
   * it is DUE, in epoch SECONDS — deliberately the SAME unit as `releasedAt`
   * above, so one formatter serves both and neither surface renders 1970.
   * Optional and revisable: a milestone with no declared target is undated,
   * which is a legitimate state for a record of something that simply
   * happened. CR-CRU-091 confined this to a `release-proposal`; CR-CRU-130 §S1
   * carries it on EVERY type, because what a goal was aimed at is a fact about
   * that goal whatever kind of goal it is.
   */
  targetAt?: number;
  /**
   * CR-CRU-130 §S1 — when the milestone was MET, in epoch SECONDS. Absent
   * means OUTSTANDING, and the absence is the whole signal: a milestone
   * defaulted to 0 or to its row's timestamp would read as delivered at the
   * dawn of time. `releasedAt` above is this same date under its old,
   * release-only name; both are carried so every wire shape a client already
   * reads stays byte-identical (§S0), and a record holding only the old
   * spelling still answers the new question.
   */
  deliveredAt?: number;
  /**
   * CR-CRU-080 §S4 — the CR ids a `release` shipped: the ceremony's tag-range
   * scan INTERSECTED with the project's registered queue at record time.
   * ABSENT on a pre-§S4 release; EMPTY when the queue knew none of the scanned
   * ids (a truthful "nothing registered", never a fallback to the raw scan).
   */
  crs?: string[];
  /**
   * CR-CRU-084 §S1 — the packages a `release` DELIVERED, in the order the
   * ceremony declared them. AC2: each entry's `version` IS the release tag's,
   * because the tag is what the publish jobs build from. ABSENT on a release
   * recorded before this CR and on every non-release event; EMPTY when the
   * ceremony looked and delivered none — a meaningful fact (§S3), and a
   * DIFFERENT one from absent (AC4), so the two are never collapsed.
   */
  packages?: PackageRef[];
  /**
   * A `pre-merge-gate` milestone's verdict: `pass` when the gate exited
   * green, `fail` otherwise (a failing suite, or a step that aborted it).
   * ABSENT on every other milestone type and every other event kind.
   */
  outcome?: GateOutcome;
  /**
   * A `pre-merge-gate` milestone's counts, named as `RunSummary` names them.
   * Top-level, not a `summary`: a milestone is a record, not a run.
   */
  passed?: number;
  failed?: number;
  /**
   * A `pre-merge-gate` milestone's failing tests, each named `suite > test`.
   * PRESENT only when `failed > 0` — a green gate carries no such key at all.
   */
  failingTests?: string[];
  /**
   * A `pre-merge-gate` milestone's scope (`full` or `scoped`) and the suites
   * the gate ran, one entry each. ABSENT when the gate did not post them.
   */
  scope?: GateScope;
  suites?: GateSuiteEntry[];
  /**
   * A `pre-merge-gate` milestone's scope selection: what a gate asked to
   * scope itself selected (`scopeSelection`), and what a full gate would have
   * selected (`wouldScope`). ABSENT when the gate did not post them.
   */
  scopeSelection?: GateScopeSelection;
  wouldScope?: GateScopeSelection;
  /**
   * A `cr-merged` milestone's record that the CR closed over a gate that was
   * not green, and the reason its closer gave. ABSENT on an ordinary close.
   */
  acceptedFailingGateReason?: string;
  /**
   * A `cr-merged` milestone recorded from its merge commit: the merge's
   * committer date, epoch SECONDS (the unit `releasedAt` uses). ABSENT on the
   * marker a close posts.
   */
  mergedAt?: number;
  /**
   * A `release-gate` milestone's snapshot of one gate run, stored as posted.
   * ABSENT on every other milestone type and every other event kind.
   */
  releaseGate?: ReleaseGateRecord;
  /**
   * CR-CRU-017 §S1 — the RUN's start instant, carried from the open run onto
   * the event that CLOSED it. Absent on a single-shot ingest (no `runId`, no
   * lifecycle) and on every pre-017 row.
   *
   * On a `release` record it is instead when the release STARTED — its branch
   * was cut — in epoch SECONDS, set by the board. It rides the record's
   * payload, and is absent on a release never started.
   */
  startedAt?: number;
  /**
   * The commit a `release` record's branch was cut at, given with its start.
   * Deliberately not `commit`, which reads the record as shipped. Absent on a
   * release never started.
   */
  startCommit?: string;
  /**
   * CR-CRU-017 §S1 — the SERVER-computed wall-clock runtime of the run
   * (`endedAt - startedAt`), which includes queue, spawn and teardown time the
   * tool-reported `summary.duration_ms` cannot see. The two are distinct
   * values and both are kept.
   */
  runtimeMs?: number;
  /**
   * CR-CRU-017 §S1/§S2 — the RUN's exceptional terminal state: `"aborted"`
   * means this run ended for NON-TEST reasons (timeout, kill, dead agent).
   * It is a property of a RUN and has nothing to do with `Plan.status`'s
   * `"aborted"` (a user-discarded workflow, CR-CRU-024 §S6) — nothing may
   * treat one as the other. Absent on a normally-ended run.
   */
  status?: "aborted";
  /** CR-CRU-017 §S1 — why the RUN was aborted; present exactly when `status` is. */
  abortReason?: string;
  /**
   * CR-CRU-200 §S3 — why a streamed run's record cannot be trusted (its
   * stream had no `run-end`, disagreed with it, held undecodable lines, was
   * cut, or the run was aborted). ABSENT — never null — on a complete run.
   */
  incomplete?: string;
  /**
   * The linter a compile-kind record was posted by, which makes it a lint
   * record. ABSENT — never null — on every compile record and every other kind.
   */
  lint?: string;
  /**
   * Outbound connection leaks caught by a hermetic run's tripwire. ABSENT —
   * never empty or null — when the run recorded no leaks.
   */
  leaks?: LeakRecord[];
}

/**
 * A gate decision's action: the three answers `no-mistakes axi respond`
 * accepts, and `answer`, a review question answered through `axi answer`.
 */
export type GateDecisionAction = "approve" | "fix" | "skip" | "answer";

/**
 * CR-CRU-162 §G4 — a gate DECISION, its own record rather than a gate
 * snapshot: what was answered at a gate of one no-mistakes run, by whom, under
 * which cycle binding and when. Every optional field is ABSENT when the
 * decision did not carry it (never an empty value fabricated in its place).
 */
export interface GateDecision {
  id: string;
  projectKey: string;
  agentId: string;
  /** The no-mistakes run id — the key a gate event's `runId` joins on. */
  runId: string;
  step?: string;
  action: GateDecisionAction;
  /** The finding ids the decision selected, verbatim and in order. */
  findings?: string[];
  /** The ONE finding the decision added, a JSON object, verbatim. */
  addedFinding?: Record<string, unknown>;
  instructions?: string;
  reason?: string;
  timestamp: number;
  context?: RunContext;
  role?: AgentRole;
  cycleId?: number;
}

// ── CR-CRU-011 §S0 — cycle plans (the orchestrator's declared todo list) ─────

export type CycleKind = "red-green" | "verify" | "fix";

export type CycleStatus = "pending" | "active" | "done" | "skipped" | "failed";

export interface PlanCycle {
  /** Unique numeric id per PROJECT (not per plan). */
  id: number;
  label: string;
  kind: CycleKind;
  status: CycleStatus;
  // CR-CRU-011 §S0b (additive, mirrors Plan.closedAt) — transition
  // timestamps: stamped on pending→active and on reaching a terminal
  // state; the timeline's declared marker derives its active→done
  // duration from these. Absent (never null) until the transition lands.
  activatedAt?: number;
  doneAt?: number;
  // CR-CRU-023 §S3 (a) (additive) — accumulated attention time in ms:
  // active-in-server-up epochs only (restart resumes, downtime excluded).
  // Present on ACTIVE cycles; sealed rows keep `doneAt − activatedAt`.
  activeMs?: number;
  // CR-CRU-165 (additive) - the record a plan change carries: why the filed
  // plan changed, what fell short (cause), the spec point (specRef) and the
  // kind of change. Absent (never null) on a cycle no recorded change touched,
  // including every skip made before this CR (never back-filled).
  reason?: string;
  cause?: ChangeCause;
  specRef?: string;
  changeKind?: CycleChangeKind;
}

/** CR-CRU-165 - what a recorded plan change says fell short. */
export type ChangeCause = "spec-design" | "gap-analysis";

/**
 * CR-CRU-165 - the kind of recorded change a cycle carries. `abort` marks a
 * cycle an abort skipped, so it stays distinguishable from a cycle-skip (G3).
 */
export type CycleChangeKind = "insert" | "rename" | "append" | "skip" | "abort";

/** CR-CRU-165 - the three fields every recorded plan change and abort carries. */
export interface ChangeRecord {
  reason: string;
  cause: ChangeCause;
  specRef: string;
}

/**
 * §S0 — derived read-only boundary on closed plans: merge commit + the
 * earliest/latest linked-run commits and branch from `context.git`.
 * Absent fields are OMITTED, never null.
 */
export interface CommitBoundary {
  mergeCommit: string;
  branch?: string;
  firstRunCommit?: string;
  lastRunCommit?: string;
  closedAt: number;
}

/** A `pre-merge-gate` milestone's verdict. */
export type GateOutcome = "pass" | "fail";

/** The stages a release gate runs, in the order it runs them. */
export const RELEASE_GATE_STAGES = [
  "intent",
  "rebase",
  "review",
  "test",
  "document",
  "lint",
  "release-checks",
  "verification",
] as const;

export type ReleaseGateStageName = (typeof RELEASE_GATE_STAGES)[number];

/** One stage a release gate reached, with its status and, when timed, its duration. */
export interface ReleaseGateStage {
  stage: ReleaseGateStageName;
  status: "passed" | "failed" | "skipped" | "running";
  durationMs?: number;
  detail?: string;
}

/** A finding that stopped a release gate; `file` may be empty. */
export interface ReleaseGateFinding {
  id: string;
  step: string;
  severity: string;
  file: string;
  description: string;
}

/** One snapshot of a release gate run, as the client files it. */
export interface ReleaseGateRecord {
  gateRun: string;
  base: string;
  baseTag?: string;
  noMistakesRun?: string;
  /** The commit the gate ran on, when the client names it. */
  head?: string;
  outcome: "running" | "passed" | "stopped";
  stages: ReleaseGateStage[];
  fixes: { sha: string; subject: string }[];
  stopped: ReleaseGateFinding[];
}

/** What a `pre-merge-gate` milestone records about the gate that posted it. */
export interface GateMilestoneFields {
  outcome: GateOutcome;
  passed: number;
  failed: number;
  /** Present only when `failed > 0`. */
  failingTests?: string[];
  /** Present only when the gate posted it. */
  scope?: GateScope;
  /** Present only when the gate posted it; never an empty list. */
  suites?: GateSuiteEntry[];
  /** Present only when the gate posted it. */
  scopeSelection?: GateScopeSelection;
  /** Present only when the gate posted it. */
  wouldScope?: GateScopeSelection;
}

/**
 * The suites a gate's scope map selects for a change, and why: `reason` is
 * null when the gate ran scoped, else why it ran in full (`all-ignored` when
 * every changed path matched an `ignore` glob, `no-narrowable-suite`
 * when a stack's graph scoped it but the project declares no suite of that
 * stack to narrow); `suites` maps each selected suite to the globs that
 * selected it.
 */
export interface GateScopeSelection {
  scope: GateScope;
  reason: "full-glob" | "unmapped" | "all-ignored" | "no-narrowable-suite" | null;
  base: string;
  changedPaths: number;
  suites: Record<string, string[]>;
  full: string[];
  unmapped: string[];
  /**
   * Present only when the gate posted it: each suite a stack's dependency
   * graph narrowed, mapped to the units the change reaches, each unit to the
   * changed paths that led to it.
   */
  units?: Record<string, Record<string, string[]>>;
  /**
   * Present only when the gate posted it, in the shape of `units`: each
   * narrowed suite mapped to the units its build also ran because the reached
   * units depend on them, each to the changed paths that led to it.
   */
  upstream?: Record<string, Record<string, string[]>>;
  /**
   * Present only when the gate posted it: each suite that ran whole though
   * the change narrowed it, mapped to why.
   */
  ranWhole?: Record<string, string>;
}

/** Whether a gate ran every declared suite or only the ones it was named. */
export type GateScope = "full" | "scoped";

/**
 * One suite a gate ran: its declared target, its outcome, and its counts and
 * failing tests. The counts are both present or both absent — absent only on a
 * `fail` whose suite could not run, be dispatched or report.
 */
export interface GateSuiteEntry {
  target: string;
  outcome: GateOutcome;
  passed?: number;
  failed?: number;
  failingTests?: string[];
}

/**
 * A closed plan's merge: the commit it landed as, and (only when the CR
 * closed over a gate that was not green) the reason its closer gave.
 */
export interface PlanMerge {
  commit: string;
  acceptedFailingGateReason?: string;
}

export interface Plan {
  planId: number;
  projectKey: string;
  /** Stored VERBATIM — the stable join key (round 24, binding). */
  cr: string;
  // CR-CRU-021 §S6.11 (additive, optional) — the CR's human title, captured
  // at plan filing; the Workflow CR-root renders `<cr> · <title>`. Absent
  // (never null) when the plan was filed without one.
  title?: string;
  // CR-CRU-021 §S6 re-baseline (2026-07-17, additive, optional) — the
  // confirming orchestrator's identity; the Workflow CR-root renders
  // `<cr> · <title> — <orchestrator>`. Accepted at filing (POST) or as a
  // one-field PATCH backfill on an OPEN plan. Absent (never null) when
  // unstamped.
  orchestrator?: string;
  wave?: string;
  track?: string;
  // CR-CRU-024 §S6 — `aborted` is an additive terminal plan state alongside
  // open|closed: a declared workflow explicitly discarded (user-approved). The
  // one-open-plan-per-cr rule treats it as not-open, so the cr can refile.
  status: "open" | "closed" | "aborted";
  cycles: PlanCycle[];
  merge?: PlanMerge;
  closedAt?: number;
  commitBoundary?: CommitBoundary;
  // The commits that changed the CR's spec after its branch was cut, as given
  // at the close; absent (never 0) when the close gave none.
  lateSpecEdits?: number;
  // CR-CRU-165 S2b (additive) - an abort's record; absent on every plan
  // aborted before this CR (never back-filled).
  reason?: string;
  cause?: ChangeCause;
  specRef?: string;
}

// ── CR-CRU-014 §S1 — the CR execution queue (project roadmap registration) ──

/**
 * CR-CRU-014 §S1 / CR-CRU-083 §S2 — a queued CR's derived lifecycle. Three of
 * the four values come from the cr's plans; `COMPLETED_UNTRACKED` is the
 * fourth, and the only one derived from release membership — a cr some release
 * SHIPPED but no plan ever tracked, which `PENDING` used to misreport as
 * "never started".
 */
export type QueueStatus =
  | "PENDING"
  | "IN_PROGRESS"
  | "COMPLETED"
  | "COMPLETED_UNTRACKED";

/**
 * CR-CRU-091 §S2 — the SECOND AXIS: whether the declared work is still wanted.
 * `QueueStatus` above answers *what happened to the work* and stays derived
 * from plans and release membership; this one is AUTHORED and stored, and the
 * two are never collapsed — a `SUPERSEDED` cr whose plan is open still reads
 * `IN_PROGRESS`, because that is true. `SUPERSEDED` carries `by` (the
 * successor cr — the work still happens, elsewhere); `VOID` carries `reason`
 * (the work is not happening). `at` is epoch MILLISECONDS, the unit every
 * other stored server-side instant uses (`filed_at`, `retired_at`) —
 * `RunEvent.releasedAt`/`targetAt` are seconds because they are git's, not
 * ours. Neither axis is defaulted when absent.
 */
export interface QueueLifecycle {
  state: "SUPERSEDED" | "VOID";
  /** The successor cr. Present for SUPERSEDED. */
  by?: string;
  /** Why the work is not happening. Present for VOID. */
  reason?: string;
  at: number;
  /** Who wrote the disposition (ruling 6): the same value the declaration
   *  journal records for that write. Absent on a lifecycle written before
   *  the ruling, and never defaulted. */
  author?: string;
}

/**
 * CR-CRU-014 §S1 — one registered queue entry as served by GET …/queue. The
 * caller supplies {cr, title?, wave, dependsOn, size?}; `status` and `planId`
 * are DERIVED on read from the cr's plan (never stored), in this PRECEDENCE
 * order (CR-CRU-083 §S2): IN_PROGRESS = an open plan; COMPLETED = a plan
 * closed with a merge commit; COMPLETED_UNTRACKED = NO plan at all and the cr
 * named in some release's `crs`; PENDING = otherwise. `planId` is present only
 * when a plan exists, so a COMPLETED_UNTRACKED entry never carries one — the
 * key is omitted, and §S3/AC5 forbid inventing a plan to fill it.
 * `dependsOn` is a string[] of CR ids, stored and returned verbatim.
 *
 * CR-CRU-091 §S2 — the caller may also DECLARE `release`, `track`, `seq` and
 * `lifecycle` (see `QueueEntryInput`); those are stored, never derived, and
 * published back here — `seq` always, the other three only where declared.
 */
export interface QueueEntry {
  cr: string;
  title?: string;
  wave: string;
  dependsOn: string[];
  size?: string;
  status: QueueStatus;
  planId?: number;
  /**
   * CR-CRU-091 §S2 — the STORED sequence within its container, published on
   * EVERY entry and read verbatim from the column. CR-CRU-095 §S1 — `listQueue`
   * publishes rows sorted by `compareQueueOrder` (wave, release with undeclared
   * last, seq), and that published order is the ONLY order: a reader consumes
   * it verbatim and never re-derives it from `seq` or from array index (AC18).
   */
  seq: number;
  /** §S2 — the declared target release label. Absent when undeclared. */
  release?: string;
  /**
   * §S2 — the declared track in the PRD's locked wire format `track-<n>`
   * (`normalizeTrack`). Absent when undeclared.
   */
  track?: string;
  /** §S2 — the second axis, parsed from `lifecycle_json`. Absent when none. */
  lifecycle?: QueueLifecycle;
  /**
   * CR-CRU-022 §S1 — the cr's story points, DERIVED on read from its latest
   * points declaration in the append-only declaration journal
   * (`queue_declarations`). Absent when the cr was never pointed — never
   * defaulted, and never counted as 1.
   */
  points?: number;
  /** The CR's facts (`CrFacts`), each absent when undeclared. */
  goal?: string;
  corrects?: string[];
  correctedBy?: string[];
  acs?: number;
}

/**
 * What a CR declares about itself on `cr-plan`, read back from its latest
 * declarations in the declaration journal: the goal it serves (opaque text),
 * the CRs it corrects and its acceptance-criteria count. `correctedBy` is the
 * other direction: the live CRs whose `corrects` names it. `acsMet` is its
 * latest plan's criteria met, else, with no plan, the count of the latest
 * VERIFY that named the CR alone; `lateSpecEdits` is its latest closed plan's. Each is absent when undeclared or unreported — never
 * "", [] or 0.
 */
export interface CrFacts {
  goal?: string;
  corrects?: string[];
  correctedBy?: string[];
  acs?: number;
  acsMet?: number;
  lateSpecEdits?: number;
}

/**
 * CR-CRU-022 §S3 / CR-CRU-147 §S1 — THE dead-CR predicate: a CR whose
 * `lifecycle.state` is VOID or SUPERSEDED is not live work. It keeps its row
 * (a void is not a deletion) but contributes nothing to any remaining total
 * or live-work count. Written ONCE, here beside `QueueLifecycle`, so every
 * reader — the analytics routes today, `next` and the wave card under
 * CR-CRU-147 — draws the line identically. Takes anything carrying an
 * optional lifecycle, so a queue entry and a journalled lifecycle `to` value
 * are judged by the same rule.
 */
export function isDeadCr(entry: { lifecycle?: Pick<QueueLifecycle, "state"> | null }): boolean {
  const state = entry.lifecycle?.state;
  return state === "VOID" || state === "SUPERSEDED";
}
