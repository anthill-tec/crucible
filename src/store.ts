// CR-CRU-001 §S2 — SQLite store on bun:sqlite (C1: projects + agents, C3: events + retention)

import { Database } from "bun:sqlite";
import { renameSync } from "node:fs";
import { releaseMembers } from "./analytics.ts";
import { configuredRetention, resolveLimit } from "./limits.ts";
import { createSqliteTimeline } from "./timeline-sqlite.ts";
import type { TimelineData } from "./timeline.ts";
import { resolvePrices, withDerivedCost } from "./prices.ts";
import type { CompileReport } from "./codecs/compile.ts";
import { coveragePercent } from "./codecs/coverage.ts";
import { suiteStatus } from "./codecs/junit.ts";
import {
  abortedStreamRecord,
  appendRunStream,
  createRunStreamTables,
  createRunTestListTable,
  deleteProjectRunStreams,
  deleteRunStream,
  heldStreamOf,
  LIVE_FAILURE_BROWSER_DDL,
  liveStateToken,
  projectHasStreamingRun,
  RUN_STREAM_TABLES,
  runLiveOf,
  storeRunTestList,
} from "./run-stream.ts";
import type { HeldStream, StreamBatch, StreamBatchOutcome } from "./run-stream.ts";
import {
  addSessionStateColumns,
  countHeldTelemetry,
  createAgentSessionsTable,
  createOpenSessionsIndex,
  createSessionCrIndex,
  createSessionEndedIndex,
  createSessionSelectionIndexes,
  createSessionTelemetryTable,
  createSpendMovedIndex,
  createVerifyCountsIndex,
  SESSION_DISPATCHER_DDL,
  SESSION_PLAN_DDL,
  SESSION_QUOTA_COLUMNS,
  SESSION_CR_INDEX,
  SESSION_ENDED_INDEX,
  SESSION_SELECTION_INDEXES,
  createTelemetryCountsTable,
  sessionActivityFacts,
  deleteProjectSessions,
  insertSession,
  listSessions,
  openSessionHolders,
  holdsAsOrchestrator,
  isOrchestrators,
  openSessionIdOf,
  recordTelemetry,
  seeOpenSessions,
  seeSession,
  sessionById,
  sessionCostFacts,
  sessionHolder,
  SESSION_STATE_COLUMNS,
  telemetryPage,
  writeEnd,
  writeSpend,
  writeState,
} from "./agent-sessions.ts";
import {
  createOrchestratorEventsTable,
  createSandeshMessagesTables,
  createSandeshReplyIndex,
  SANDESH_REPLY_INDEX,
  deleteProjectInteractions,
  eventCountsByCr,
  insertOrchestratorEvent,
  insertSandeshMessage,
  orchestratorEventsPage,
  projectsNamed,
  sandeshMapping,
  sandeshMessagesPage,
} from "./interactions.ts";
import type {
  OrchestratorEventFilter,
  OrchestratorEventReport,
  OrchestratorEventsPage,
  SandeshMessageReport,
  SandeshMessagesPage,
  TimeWindow,
} from "./interactions.ts";
import { QUOTA_INDEXES, QUOTA_TABLES, createQuotaTables, readQuotaPlans, writeQuotaReport } from "./plan-quota.ts";
import type { QuotaPlanRead, QuotaReport } from "./plan-quota.ts";
import { budgetRows, createWaveBudgetsTable, deleteProjectWaveBudgets, writeBudget } from "./wave-budgets.ts";
import type { StoredBudgetRow } from "./wave-budgets.ts";
import {
  GOALS_INDEXES,
  GOALS_TABLES,
  createGoalsTables,
  deleteProjectGoals,
  goalJournal,
  goalRow,
  goalRows,
  writeGoal,
} from "./goals.ts";
import type { Goal, GoalJournalRow, GoalWrite, GoalWriteOutcome } from "./goals.ts";
import type {
  AgentSession,
  SessionCostFacts,
  EndOutcome,
  OpenSessionHolding,
  SessionEnd,
  SessionFilter,
  SessionSpend,
  SessionStart,
  SessionStateReport,
  StatusReading,
  TelemetryPage,
} from "./agent-sessions.ts";
import { DEFAULT_LIVENESS, isDeadCr } from "./types.ts";
import type { ActivityEventCount, ActivityPlan, ActivitySession } from "./activity.ts";
import type {
  Agent,
  AgentIdentity,
  AgentRole,
  ChangeCause,
  ChangeRecord,
  CommitBoundary,
  Coverage,
  CoverageFile,
  CycleChangeKind,
  CycleKind,
  CrFacts,
  CycleStatus,
  GateDecision,
  GateDecisionAction,
  GateMilestoneFields,
  GateScopeSelection,
  GateSuiteEntry,
  LeakRecord,
  LivenessConfig,
  PackageRef,
  Plan,
  PlanCycle,
  PlanMerge,
  Project,
  QueueEntry,
  QueueLifecycle,
  QueueStatus,
  ReleaseGateRecord,
  RunContext,
  RunEvent,
  RunLive,
  RunSchema,
  SuiteNode,
  TestLeaf,
  Tier,
} from "./types.ts";

export type Liveness = "online" | "stale" | "tombstoned" | "pruned";

/** Agent as surfaced by listAgents — pruned rows are deleted, never returned. */
export type LiveAgent = Agent & { liveness: Exclude<Liveness, "pruned"> };

/** CR-CRU-012 §S1 — the editable-parameter subset updateProject accepts. */
export interface ProjectPatch {
  name?: string;
  type?: Project["type"];
  sutRoot?: string;
  liveness?: Partial<LivenessConfig>;
  /**
   * CR-CRU-131 §S2 — this project's OWN cap, in three distinguishable states.
   * A number (including `0`, a declared cap of zero) SETS it; `null` CLEARS
   * it, so the project falls back on the fleet default the server's
   * `crucible.toml` resolves; ABSENT leaves whatever the project already had.
   * The three are separated by key PRESENCE, never by truthiness — `0`,
   * `null` and absent are all falsy and mean three different things.
   */
  retention?: number | null;
  /** CR-CRU-008 §S4 — guarded run deletion config gate. */
  allowRunDeletion?: boolean;
  /**
   * CR-CRU-130 §S4 — the milestone vocabulary this project DECLARES, replaced
   * WHOLE by each patch (a declaration is a statement of the project's words,
   * never an append). The reserved pair is the server's and is refused at the
   * route boundary, so it never reaches here.
   */
  milestoneTypes?: string[];
}

/**
 * CR-CRU-052 §S1 — per-table row counts removed by deleteProjectCascade.
 * camelCase `planCycles` for the `plan_cycles` table, matching the wire
 * convention (the response returns this object verbatim).
 */
export interface ProjectDeleteCounts {
  events: number;
  agents: number;
  plans: number;
  planCycles: number;
  rollups: number;
}

interface ProjectRow {
  key: string;
  name: string;
  type: string;
  sut_root: string;
  created_at: number;
  liveness: string | null;
  retention: number | null;
  // CR-CRU-012 §S1b — archive timestamp; NULL = live (never deleted).
  archived_at: number | null;
  // CR-CRU-008 §S4 — guarded run deletion config gate; NULL = never set.
  allow_run_deletion: number | null;
  // CR-CRU-130 §S4 — this project's DECLARED milestone vocabulary, joined in
  // from `project_milestone_types`; NULL = declared nothing.
  milestone_types?: string | null;
  // §S1 — the project's metadata map as JSON object text, joined in from
  // `project_metadata` (`{}` when the project holds none).
  metadata_json?: string | null;
}

interface AgentRow {
  project_key: string;
  agent_id: string;
  status: string;
  message: string;
  identity: string;
  first_seen: number;
  last_seen: number;
  // CR-CRU-044 §S1 — NULL for pre-CR-044 rows (retrofitted column).
  role: string | null;
  // CR-CRU-056 §S1 — NULL for unbound / pre-CR-056 rows (retrofitted column).
  bound_cycle_id: number | null;
  // The last run's outcome and its time, written by the ingest routes only;
  // NULL on a row that has had none (retrofitted columns, schema 36).
  last_outcome?: string | null;
  last_outcome_at?: number | null;
}

export interface TouchAgentOpts {
  status?: Agent["status"];
  message?: string;
  identity?: AgentIdentity;
  /**
   * CR-CRU-044 §S1(b) — OPTIONAL here on purpose: touchAgent is the ingest
   * path (recordTestEvent et al call it with no options), so the *required*
   * role lives at the register route boundary, never in the store.
   */
  role?: AgentRole;
  /**
   * CR-CRU-056 §S1 — OPTIONAL for the same reason as `role`: validation
   * (cycle exists / plan open / cycle active) lives at the register route
   * boundary; the store only persists an already-validated binding. Omitting
   * it PRESERVES a stored binding (the CR-CRU-044 "touch never blanks"
   * contract, applied to bindings).
   */
  boundCycleId?: number;
  /**
   * The outcome of a run an ingest route recorded or refused: written as the
   * agent's `message` AND kept, with this touch's time, as its last outcome.
   * Only the ingest routes pass it; no heartbeat, state or message does.
   */
  outcome?: string;
}

interface EventRow {
  id: string;
  project_key: string;
  agent_id: string;
  kind: string;
  tier: string;
  stack: string | null;
  // The framework the run ran under, beside its stack. NULL when none stated.
  framework: string | null;
  codec: string | null;
  timestamp: number;
  name: string | null;
  total: number | null;
  passed: number | null;
  failed: number | null;
  pending: number | null;
  duration_ms: number | null;
  tree: string | null;
  coverage: string | null;
  compile: string | null;
  context: string | null;
  // CR-CRU-011 §S1 — lifecycle events only (NULL on test/compile rows).
  action: string | null;
  first_seen: number | null;
  // CR-CRU-013 §S1+§S4b — generic JSON blob for gate/milestone kind-specific
  // fields (the gate object; milestone type/label/commit). NULL otherwise.
  payload: string | null;
  // CR-CRU-057 §S1 — the posting agent's declared role, stamped at write time
  // (retrofitted column; NULL on pre-057 rows and on undeclared writes).
  role: string | null;
  // CR-CRU-057 §S1 — 0 = declared, 1 = §S4 backfill-inferred. NULL when role is.
  role_inferred: number | null;
  // CR-CRU-017 §S0 — RUN lifecycle (never a plan's): the open run's start
  // instant, the SERVER-computed wall-clock runtime, and the run's exceptional
  // terminal state ('aborted'). All three NULL on a single-shot ingest and on
  // every pre-017 row (the §S0 chain step never retrofits history).
  started_at: number | null;
  runtime_ms: number | null;
  status: string | null;
  // CR-CRU-073 §S1 — the release-retirement marker (epoch ms). NULL = a live
  // gate (and NULL on every non-gate row); non-NULL once its release ships.
  retired_at: number | null;
  // CR-CRU-094 §S1 — the plan cycle this run was bound to at ingest, DERIVED
  // at insert from `context.cycleId`. NULL on an unbound run and on every
  // pre-094 row (the retrofit reconstructs nothing).
  cycle_id: number | null;
  // The release this run verifies, stamped at ingest from the request's own
  // top-level `release`. NULL on a cycle's run and on every row stored before
  // the column existed (the retrofit invents no release for history). A
  // record table carries none: its projection serves NULL.
  release: string | null;
}

/** CR-CRU-017 §S1 — one issued run: `runs` is the OPEN-run store, on disk. */
interface RunRow {
  run_id: string;
  project_key: string;
  agent_id: string;
  started_at: number;
  tier: string | null;
  stack: string | null;
  framework: string | null;
  context: string | null;
  run_state: string;
  settled_at: number | null;
  abort_reason: string | null;
  event_id: string | null;
  // The release the run was opened under, so an aborted run is filed under
  // it too. NULL when it was opened under none.
  release: string | null;
}

/**
 * CR-CRU-017 §S1 — a run's own lifecycle state. Named for the RUN entity: it
 * is NOT `Plan.status`, whose `"aborted"` means a user-discarded workflow
 * (CR-CRU-024 §S6). A run's `"aborted"` means it ended for non-test reasons.
 */
export type RunState = "open" | "ended" | "aborted";

/** CR-CRU-017 §S1 — an issued run as served by startRun / getRun. */
export interface RunRecord {
  runId: string;
  projectKey: string;
  agentId: string;
  startedAt: number;
  state: RunState;
  tier?: Tier;
  stack?: string;
  /** The framework the run ran under; absent when it stated none. */
  framework?: string;
  context?: RunContext;
  settledAt?: number;
  abortReason?: string;
  /** The event that settled this run (end or abort); absent while open. */
  eventId?: string;
  /** The release this run verifies; absent when it was opened under none. */
  release?: string;
}

interface RollupRow {
  project_key: string;
  bucket: string;
  runs: number;
  passed: number;
  failed: number;
  duration_ms: number;
  last_coverage: string | null;
}

/** §S4 — folded aggregate of expired raw events, one row per (project, bucket). */
export interface Rollup {
  projectKey: string;
  bucket: string;
  runs: number;
  passed: number;
  failed: number;
  duration_ms: number;
  lastCoverage?: Coverage;
}

interface PlanRow {
  plan_id: number;
  project_key: string;
  cr: string;
  title: string | null;
  orchestrator: string | null;
  wave: string | null;
  track: string | null;
  status: string;
  merge_commit: string | null;
  closed_at: number | null;
  // CR-CRU-165 S2b - an abort's record (NULL on every plan aborted before it).
  abort_reason?: string | null;
  abort_cause?: string | null;
  abort_spec_ref?: string | null;
  // The commit boundary stamped at close (NULL until a merged close).
  boundary_branch?: string | null;
  boundary_first_commit?: string | null;
  boundary_last_commit?: string | null;
  // The late spec edits its close was given (NULL when none was given).
  late_spec_edits?: number | null;
}

interface PlanCycleRow {
  project_key: string;
  cycle_id: number;
  plan_id: number;
  label: string;
  kind: string;
  status: string;
  // CR-CRU-011 §S0b — transition timestamps (nullable until stamped).
  activated_at: number | null;
  done_at: number | null;
  // CR-CRU-023 §S3 (a) — accumulated active-attention ms, checkpointed at
  // transition writes (0 on activation; sealed on leaving active).
  active_ms_accumulated: number | null;
  // CR-CRU-024 §S3.1 — display-order key (REAL so insert-before can land a
  // cycle strictly between two siblings via a fractional midpoint). Governs
  // cycles[] order AND the §S1 out-of-order guard — cycle_id no longer orders.
  seq: number;
  // CR-CRU-165 S1/S2 - a recorded plan change (NULL on every untouched cycle).
  change_reason: string | null;
  change_cause: string | null;
  change_spec_ref: string | null;
  change_kind: string | null;
}

/** CR-CRU-165 S1/S2 - the record carried into a cycle write. */
interface CycleChange extends ChangeRecord {
  kind: CycleChangeKind;
}

/** CR-CRU-165 S1/S2 - a cycle's change record as published (absent when unrecorded). */
function changeFieldsOf(row: PlanCycleRow): Pick<PlanCycle, "reason" | "cause" | "specRef" | "changeKind"> {
  return {
    ...(row.change_reason !== null ? { reason: row.change_reason } : {}),
    ...(row.change_cause !== null ? { cause: row.change_cause as ChangeCause } : {}),
    ...(row.change_spec_ref !== null ? { specRef: row.change_spec_ref } : {}),
    ...(row.change_kind !== null ? { changeKind: row.change_kind as CycleChangeKind } : {}),
  };
}

/** CR-CRU-014 §S1 — one stored queue_entries row. */
interface QueueEntryRow {
  project_key: string;
  cr: string;
  title: string | null;
  wave: string;
  depends_on_json: string;
  size: string | null;
  filed_at: number;
  seq: number;
  // CR-CRU-091 §S2 — the three declaration columns; NULL when undeclared
  // (never a fabricated default: an absent declaration is a fact).
  release: string | null;
  track: string | null;
  lifecycle_json: string | null;
}

/** CR-CRU-014 §S1 — a validated queue entry as accepted by replaceQueue. */
export interface QueueEntryInput {
  cr: string;
  title?: string;
  wave: string;
  dependsOn: string[];
  size?: string;
  /**
   * CR-CRU-091 §S2 — the DECLARED half. Each field is optional and each is
   * independently authoritative: a value present here OVERRIDES what the store
   * already holds for this cr, and a value ABSENT here leaves the stored one
   * alone (`replaceQueue`'s carry-forward), because a bulk queue post (the
   * retired `queue-file` verb's shape) that carries no declaration must not
   * erase one.
   */
  release?: string;
  /** Any accepted spelling — `2`, `track-2`, `Track 2`; normalised on write. */
  track?: string;
  seq?: number;
  lifecycle?: QueueLifecycle;
}

/**
 * CR-CRU-091 §S2/AC23 — what a queue write left on a DIFFERENT SCALE from a
 * sibling; widened by CR-CRU-095 §S2 from the same wave to the same wave OR
 * the same release.
 *
 * `defaultedSeq` names every cr whose written `seq` sits on one scale while a
 * sibling in the same wave or release holds one on the OTHER — the bulk post's
 * wave-block slot (CR-CRU-095 §S3) or `cr-plan`'s wave-block offset beside a
 * carried positional `10, 20, 30`, or a positional seq a `cr-plan` PRESERVED
 * beside a release sibling authored in its own block. A scale is derived from
 * the wave's block (`waveSeqBase`, `WAVE_SEQ_STRIDE`), never stored, and a
 * mixture is a difference of scale — not "this write chose the value". That mix is
 * deterministic but not authored (the two scales interleave in an order nobody
 * chose), so the route turns it into a warning naming those crs with
 * `wave-sequence` as the remedy. It is the §S3 severity ladder's
 * warn-and-write rung: the write is never refused, because a backlog edit must
 * not require re-authoring an order — but silence would let a position from
 * another scale read as an authored one. A position that agrees with every
 * sibling's scale is the ORDINARY case and is silent; a row without a release
 * is compared on the wave axis only.
 */
export interface QueueSeqReport {
  defaultedSeq: string[];
  /**
   * CR-CRU-119 §S1 — the SUBSET of `defaultedSeq` whose position this write did
   * NOT invent: the entry kept the seq it already held (`upsertQueueEntry`'s
   * `moved ? nextFreeSlot(…) : held!.seq` took the second branch) and only that
   * held value's SCALE collides with a sibling. `defaultedSeq` keeps naming
   * every cr the finding is about — the trigger set is untouched (§S2) — and
   * this list says which of them the word "defaulted" would be false about, so
   * the route can build the two causes' sentences and the machine-readable
   * discriminator beside them. Always empty from `replaceQueue`: that writer
   * names a row ONLY when neither a declared nor a held-in-wave seq existed, so
   * every cr it reports is one whose position it chose.
   */
  preservedSeq: string[];
}

/** CR-CRU-091 §S3/§S8 — one `cr-plan` upsert: the declaration, nothing else. */
export interface QueuePlanInput {
  cr: string;
  release: string;
  wave: string;
  title: string;
  /**
   * CR-CRU-022 §S1 — the cr's story points. ABSENT leaves the declared points
   * alone (never a default); PRESENT is journalled when it moves them. The
   * Fibonacci scale is refused at the route (`STORY_POINT_SCALE`).
   */
  points?: number;
  /**
   * The CR's declarations (`CrFacts`), each kept like `points`: ABSENT leaves
   * the held value alone, `null` withdraws it, a value declares it. The route
   * has validated each, and refused an empty `corrects`.
   */
  goal?: string | null;
  corrects?: string[] | null;
  acs?: number | null;
}

/**
 * CR-CRU-022 §S1 — the planning-poker Fibonacci scale, the ONLY values
 * `cr-plan --points` accepts (DN-crucible-analytics §4).
 */
export const STORY_POINT_SCALE: readonly number[] = [1, 2, 3, 5, 8, 13];

/**
 * CR-CRU-022 §S1 — the per-CR verbs whose writes move a release's scope, and
 * therefore the only verbs a declaration-journal row may name.
 */
export type DeclarationVerb = "cr-plan" | "cr-void" | "cr-supersede";

/** CR-CRU-091 §S4/§S8 — one `wave-sequence` call: the WHOLE ordered list. */
export interface WaveSequenceInput {
  release: string;
  wave: string;
  /** The authored order — array position IS `seq`. */
  crs: string[];
  /** Already normalised to `track-<n>`; absent leaves each stored track alone. */
  track?: string;
}

/**
 * CR-CRU-091 §S2 — normalise a declared track to the PRD's locked wire format
 * `track-<n>` (PRD round 19: "tracks are numbered lanes — Track 1, 2, 3…").
 * Returns `null` when the value carries NO integer, so a route can refuse it
 * naming the field rather than storing a lane that is not a lane.
 *
 * Load-bearing rather than cosmetic: CR-CRU-092 matches `--track` against the
 * live tracks list BY VALUE and CR-CRU-085 draws one lane per distinct
 * reported track, so two clients writing `2` and `track-2` would otherwise
 * produce two lanes for one track. Normalising at the single write path is
 * what makes that impossible — no client can decide differently.
 */
export function normalizeTrack(value: string): string | null {
  const lane = /\d+/.exec(value);
  return lane === null ? null : `track-${Number(lane[0])}`;
}

/**
 * CR-CRU-104 §S1 — the lane rule itself, as ONE string. Every refusal of a
 * value `normalizeTrack` rejects cites it: `replaceQueue`'s pre-transaction
 * guard below, the bulk post's indexed refusal and `wave-sequence`'s
 * field refusal (`src/v2.ts`). The three PREFIXES differ because each route
 * keeps its own shape; the rule they cite may not fork.
 */
export const TRACK_LANE_RULE =
  `tracks are numbered lanes (wire format track-<n>), so declare e.g. 2, track-2 or "Track 2"`;

/**
 * CR-CRU-108 §S1/AC1 — the DECLARED tracks over a set of queue entries: the
 * sorted distinct non-blank `track` values, and the ONE place that rule is
 * spelled. It lives beside `normalizeTrack` because it is the same lane
 * identity read backwards: the normaliser decides what a lane is CALLED on
 * write, this decides which stored values COUNT as a lane on read, and a
 * second copy of either would let two surfaces answer "how many tracks?"
 * differently — the divergence CR-CRU-108 removes.
 *
 * Excluded: `null`, an absent key, `""` and whitespace-only. Identity is the
 * TRIMMED value and the trimmed value is what is published, so a stored
 * `" track-2 "` collapses with `"track-2"` into ONE lane (preserving the
 * padding would draw the second lane `normalizeTrack` exists to prevent).
 * Never RE-SPELLED beyond that: a legacy `"2"` publishes as `"2"`. Pure
 * derivation — it reads entries and rewrites no stored row.
 */
export function declaredTracks(entries: ReadonlyArray<{ track?: string | null }>): string[] {
  const lanes = new Set<string>();
  for (const entry of entries) {
    const lane = String(entry.track ?? "").trim();
    if (lane !== "") lanes.add(lane);
  }
  return [...lanes].sort();
}

/**
 * A plan's LANE — the place one open CR at a time may hold. A Solo project
 * (its queue declares at most one track, `declaredTracks`) has one lane, so
 * every plan is on it. In a multi-track project the lane is the plan's
 * `normalizeTrack`ed track; a plan with no track, a blank one or the
 * `mainline` role as its track (no integer, so `normalizeTrack` gives `null`)
 * is on the Mainline lane. `null` names the Solo and the Mainline lane.
 */
function planLane(track: string | null | undefined, multiTrack: boolean): string | null {
  return multiTrack ? normalizeTrack(track ?? "") : null;
}

/**
 * CR-CRU-091 §S1 — order two release labels by VERSION: numeric-component
 * compare, so `0.10.0` sorts AFTER `0.3.0` (a plain string compare puts it
 * before, which is the bug this exists to avoid).
 *
 * A non-semver label must order DETERMINISTICALLY rather than throw (spec
 * Risk), so: every run of digits in the label is a component; with equal
 * leading components the shorter list sorts first (`0.2` before `0.2.1`); and
 * labels that are numerically indistinguishable — `nightly` vs `main`, both
 * componentless — fall back to a plain codepoint compare. Nothing here can
 * throw and nothing depends on the labels being versions at all.
 *
 * CR-CRU-091 §S5 — exported because the route layer orders CONTAINERS with
 * it too: `release/wave` → `release/wave` is only "backwards" once the two
 * releases are ordered, and a second comparator would order them differently.
 */
export function compareVersionLabels(a: string, b: string): number {
  const left = (a.match(/\d+/g) ?? []).map(Number);
  const right = (b.match(/\d+/g) ?? []).map(Number);
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    if (left[index] !== right[index]) return left[index]! - right[index]!;
  }
  if (left.length !== right.length) return left.length - right.length;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * CR-CRU-091 §S4 — the seq BLOCK a wave owns.
 *
 * §S4 asks for three things at once: a wave's seq values are dense and
 * strictly increasing; a wave's block sits AFTER every earlier wave of the
 * same release; and re-sequencing (including INSERTING a cr) touches no other
 * wave (AC8). Those are only simultaneously satisfiable if each wave owns a
 * disjoint range with headroom to grow into — a compacted global numbering
 * would have to renumber every later wave the moment one wave gains a member.
 *
 * So a wave's block starts at its own number times this stride, and the
 * authored position is the offset within it. The stride bounds a wave at
 * `WAVE_SEQ_STRIDE - 1` crs — three orders of magnitude past the largest real
 * wave — and rather than let the thousandth member silently take the NEXT
 * wave's base, `wave-sequence` REFUSES a wave that would reach the stride,
 * naming the limit and the count.
 *
 * The same arithmetic assumes a wave belongs to exactly ONE release, which is
 * how the queue has numbered its lanes since CR-CRU-014 ("Wave 5 (0.2.0)").
 * Two releases sharing a wave NUMBER therefore share one block and can hold
 * the same seq VALUE — tolerated and not refused (§S8), because the ordering
 * anomaly is confined to a comparison across releases that no read makes.
 * What is NOT tolerated is one release's call MUTATING the other's row: every
 * write here is scoped to `(release, wave)` (AC8).
 */
export const WAVE_SEQ_STRIDE = 1000;

/**
 * §S4 / CR-CRU-095 §S1 — the leading integer of a wave cell. `wave` is TEXT
 * (the queue has always stored the cell verbatim), so this is the lane number
 * the whole codebase reads out of it (`numericLabelCompare` in
 * `public/app-logic.mjs`); a cell
 * carrying no integer is lane 0. The ONE digit read: `waveSeqBase` and the
 * queue's sort key both rest on it, so a wave's seq block and its position in
 * the published order cannot disagree about which lane it is.
 */
export function waveNumber(wave: string): number {
  const digits = /\d+/.exec(wave);
  return digits === null ? 0 : Number(digits[0]);
}

/** §S4 — the first seq of a wave's block; a wave without an integer takes block 0. */
export function waveSeqBase(wave: string): number {
  return waveNumber(wave) * WAVE_SEQ_STRIDE;
}

/**
 * §S4 / CR-CRU-095 §S3 — the ONE wording for a wave whose next seq would
 * leave its block. `wave-sequence`, the bulk post and `cr-plan` all refuse the
 * same condition with this same message, so there is one limit in one
 * wording. `seq` is the value that would leave the block — never a row count,
 * which is false the moment a declared seq near the block's end trips the
 * refusal early (AC12h).
 */
export function waveOverflowMessage(wave: string, seq: number): string {
  return (
    `wave ${wave} would reach seq ${seq}, outside its block — a wave's seq block is ` +
    `${WAVE_SEQ_STRIDE} positions wide, so it carries at most ${WAVE_SEQ_STRIDE - 1}; ` +
    `nothing was written`
  );
}

/**
 * CR-CRU-095 §S3/AC12c, AC12f — a write whose slot would leave a wave's
 * block. `nextFreeSlot` throws it BEFORE anything is written; the bulk and
 * cr-plan routes answer it as a 400 carrying the message and `wave-sequence`'s
 * `help[]`, never as a spill into the next wave's base. `release` is the
 * offending row's, when it holds one, so the route can name its container.
 */
export class QueueWaveOverflowError extends Error {
  constructor(
    readonly wave: string,
    /** The seq that would leave the block. */
    readonly seq: number,
    readonly release?: string,
  ) {
    super(waveOverflowMessage(wave, seq));
  }
}

/**
 * A provenance repair that matched no delivered record of its label: the
 * repair names the release it corrects by that release's exact commit, and one
 * that names none of them — or no commit at all — is a correction of nothing.
 * `recordMilestoneEvent` throws it BEFORE anything is written, so it can never
 * fall through to an ordinary insert beside the release it meant to correct.
 * `heldCommits` are the stored commits of the label's delivered records, in
 * record order; records storing no commit are left out. `delivered` counts
 * the label's delivered records, with or without a commit, so a label whose
 * records all lack one is never described as holding none. A repair with no
 * label names no recorded release at all: `label` is then undefined and
 * `heldCommits` empty.
 */
export class UnmatchedRepairError extends Error {
  constructor(
    readonly label: string | undefined,
    readonly commit: string | undefined,
    readonly heldCommits: string[],
    readonly delivered: number,
  ) {
    super(unmatchedRepairMessage(label, commit, heldCommits, delivered));
  }
}

/** The sentence an `UnmatchedRepairError` refuses with. */
function unmatchedRepairMessage(
  label: string | undefined,
  commit: string | undefined,
  heldCommits: string[],
  delivered: number,
): string {
  if (label === undefined) return "release repair refused: no label was given, so it names no recorded release";
  const named = commit !== undefined ? `has commit ${commit}` : "has the commit it names (none was given)";
  let holds = "it holds no delivered release";
  if (heldCommits.length > 0) holds = `it holds ${heldCommits.join(", ")}`;
  else if (delivered > 0) holds = `it holds ${delivered} delivered release(s), none with a commit`;
  return `release ${label} repair refused: no recorded release of ${label} ${named}; ${holds}`;
}

/**
 * CR-CRU-095 §S2 — a seq's SCALE, derived, never stored: `true` when it sits
 * inside its own wave's block (an authored or wave-block position), `false`
 * when it is a positional value from the bulk post's array index or an
 * explicit `seq: 10`. Two rows on different scales interleave in an order
 * nobody authored — that difference IS the `defaulted-seq` mixture.
 */
export function inWaveBlock(seq: number, wave: string): boolean {
  const base = waveSeqBase(wave);
  return seq > base && seq < base + WAVE_SEQ_STRIDE;
}

/**
 * CR-CRU-095 §S3 — THE next free slot in a wave's block, for both writers that
 * choose a seq (`replaceQueue`, `upsertQueueEntry`): `max(seq held or assigned
 * in that wave AND inside its block) + 1`, or `waveSeqBase(wave) + 1` when the
 * block is empty. `waveSeqs` is every seq the wave holds on any scale; a value
 * OUTSIDE the block does not count (a wave holding legacy positional `62` gets
 * `6001`, not `63`). Throws `QueueWaveOverflowError` when the slot would leave
 * the block — the one limit `wave-sequence` refuses with, in its wording.
 */
function nextFreeSlot(wave: string, waveSeqs: Iterable<number>, release?: string): number {
  const base = waveSeqBase(wave);
  let top = base;
  for (const seq of waveSeqs) if (seq > top && inWaveBlock(seq, wave)) top = seq;
  const slot = top + 1;
  if (slot >= base + WAVE_SEQ_STRIDE) throw new QueueWaveOverflowError(wave, slot, release);
  return slot;
}

/**
 * CR-CRU-095 §S1 — the CONTAINER half of the queue's sort key: `(wave number,
 * release)`, with an UNDECLARED release sorting LAST within its wave. This is
 * the write path's container verdict too (`dependencyWarnings`): `0` means one
 * container, so an inversion there is `out-of-order` and `seq`'s business, not
 * this key's; `<0` means the first container precedes the second.
 *
 * Wave leads: the queue has numbered its waves monotonically across releases
 * since CR-CRU-014 ("Wave 5 (0.2.0)" after 0.1.0's waves 1–4), which is the
 * premise `waveSeqBase`'s block arithmetic already rests on, so it is the one
 * cross-release axis a row still has when it declares no release. Release then
 * breaks the tie between two releases sharing a wave number (AC4), by VERSION
 * — the same compare the proposal strip uses; a second one would order them
 * differently. Undeclared sorts last WITHIN its wave, not globally: declared
 * work is scheduled and undeclared is not, but shipped undeclared history
 * (waves 1–4, which §S6 refuses to plan) must still precede the active release
 * or every 0.2.0 row depending on it reads as "backwards" (15 false warnings
 * on the live board, AC1b) — while a dependency on deferred undeclared wave-6
 * work still is backwards (AC1c).
 */
export function compareContainers(
  a: Pick<QueueEntry, "wave" | "release">,
  b: Pick<QueueEntry, "wave" | "release">,
): number {
  const wave = waveNumber(a.wave) - waveNumber(b.wave);
  if (wave !== 0) return wave;
  if (a.release === b.release) return 0;
  if (a.release === undefined) return 1;
  if (b.release === undefined) return -1;
  return compareVersionLabels(a.release, b.release);
}

/**
 * CR-CRU-095 §S1 — THE canonical queue order, the one sort key every read
 * publishes and no reader re-derives: `(wave number, release — undeclared
 * last within its wave, seq)`. A KEY, not a pairwise rule: each component is
 * a total order and they are consulted in a fixed position, so the result is
 * total and independent of insertion order (AC1d) — the pairwise rule this
 * replaced ("release when both declare, else wave") was intransitive. Within
 * one container the authored `seq` decides, exactly (AC3).
 */
export function compareQueueOrder(
  a: Pick<QueueEntry, "wave" | "release" | "seq">,
  b: Pick<QueueEntry, "wave" | "release" | "seq">,
): number {
  return compareContainers(a, b) || a.seq - b.seq;
}

/**
 * CR-CRU-011 §S0 — plan mutation failure. `notFound` distinguishes the 404
 * path (missing plan/cycle) from plain 400 validation; `openCycleIds` carries
 * the non-terminal cycles blocking a close.
 */
export interface PlanOpError {
  error: string;
  notFound?: boolean;
  openCycleIds?: number[];
  /**
   * CR-CRU-048 §S2 — the same blocking cycles as `openCycleIds`, carried with
   * their LABELS so the refusal tells an orchestrator WHAT it forgot, not just
   * a bare numeric id. Additive: `openCycleIds` stays the id-only contract.
   */
  openCycleRefs?: { id: number; label: string }[];
  /**
   * CR-CRU-024 §S4 — discriminator so the route attaches the matching help[]:
   * cross-cycle activation refusals ("out-of-order" / "already-active") and the
   * per-cycle illegal transition. `cycleRef` carries the sibling cycle the help
   * names (the earlier-pending cycle, or the already-active one).
   */
  code?:
    | "out-of-order"
    | "already-active"
    | "illegal-transition"
    | "locked"
    | "immutable-history"
    | "insert-before-active"
    // CR-CRU-165 §S1/§S2 — the plan-change refusals: an unrecorded fix
    // append before VERIFY is done, a skip of a cycle a run was filed against,
    // a skip of the plan's last unskipped cycle, and a change carrying no record.
    | "verify-not-done"
    | "run-filed"
    | "last-unskipped"
    | "change-record-required";
  cycleRef?: number;
}

/**
 * CR-CRU-116 §S1/§S2 — a WAVE-scope refusal: `PlanOpError`'s shape one
 * container up, narrowed to the two codes the cycle-scope refusal already
 * declares (`PlanOpError`'s `code` union). No third code string exists in
 * this scope. `waveRef`
 * and `crRef` carry what the refusal NAMES — both read off the queue entry,
 * never off `plan.wave` — so the route builds its help[] without re-deriving
 * anything.
 */
export interface WaveScopeError {
  error: string;
  code: "already-active" | "out-of-order";
  waveRef: string;
  crRef: string;
}

/** CR-CRU-116 §S1 — the two queue columns the wave question reads, plus the
 *  declared-dead axis and the position that orders a blocker. */
interface WaveScopeRow {
  cr: string;
  wave: string;
  seq: number;
  lifecycle_json: string | null;
}

/** CR-CRU-116 §S1 — the only plan facts `queueStatusOf` reads. */
interface PlanStatusFacts {
  planId: number;
  status: string;
  merge?: unknown;
}

/**
 * CR-CRU-126 §S1 — the ONLY event columns a commit boundary is derived from.
 * `context` carries the answer, `timestamp`/`row_id` carry the order; the wide
 * columns `SELECT *` used to marshal (37 MB per scan) are read by nobody here.
 * `context` is non-null by construction: the query filters on it.
 */
interface BoundaryEventRow {
  timestamp: number;
  /**
   * CR-CRU-129 §S1 — the id, not the rowid: the boundary now merges rows from
   * `events` AND the two record tables, and a per-table rowid is not
   * comparable across them. The store's own insert sequence — the tail of the
   * id it mints — is, and it is the same order a single table's rowid gave.
   */
  id: string;
  context: string;
}

/**
 * A plan's stored commit-boundary columns: NULL where no linked run carried
 * git context, and on every plan not closed with a merge.
 */
interface BoundaryColumns {
  boundary_branch: string | null;
  boundary_first_commit: string | null;
  boundary_last_commit: string | null;
}

/**
 * The plan's commit boundary, derived ONCE: branch + the earliest/latest linked
 * commits from the `context.git` of every event, gate and milestone filed
 * against one of `cycleIds` (in display order). Called only where a closed,
 * merged plan's boundary is stamped onto its row — `Store.closePlan` and the
 * migration step that backfills plans closed before the columns existed.
 */
function deriveBoundaryColumns(db: Database, projectKey: string, cycleIds: readonly number[]): BoundaryColumns {
  // CR-CRU-126 §S1 — one INDEXED seek per cycle, projecting the three
  // columns the answer needs, replacing the `SELECT *` scan of every event
  // in the project. The wide columns (`tree`/`coverage`/`compile`/`payload`)
  // were the dominant cost — ~37 MB marshalled per scan to read two strings.
  //
  // Equality on `cycle_id`, one cycle at a time, rather than one `IN (…)`
  // over the plan's cycles: MEASURED 2026-09-12, with no ANALYZE stats (and
  // this store runs none), the `IN` form makes SQLite fall back to
  // `idx_events_project_timestamp` — a full project scan again — because the
  // sort-free ordering outbids a multi-seek it has no statistics for. The
  // equality form plans to `idx_events_project_cycle` unconditionally, and
  // sort-free, since the index carries `timestamp` third.
  //
  // The membership test is the `cycle_id` COLUMN, which CR-CRU-094 §S1
  // derives at the one row-insert seam from `context.cycleId`, so the two
  // cannot disagree; `context IS NOT NULL` still excludes the lifecycle rows
  // (§S2) that carry a cycle binding but no run context.
  //
  // CR-CRU-129 §S1 — over the record tables too: a gate carries a cycle
  // binding and a run context (CR-CRU-056 gates parity), so it contributed
  // to this boundary before the move and must keep contributing after it.
  // Their seeks are equality on `cycle_id` like the one above, over tables
  // holding a project's records rather than its telemetry. A table an older
  // store being migrated does not hold yet has nothing to contribute.
  const rows: BoundaryEventRow[] = [];
  for (const table of ["events", "milestones", "gates"] as const) {
    if (!tableExists(db, table)) continue;
    for (const cycleId of cycleIds) {
      for (const row of db
        .query<BoundaryEventRow, [string, number]>(
          `SELECT timestamp, id, context FROM ${table}
           WHERE project_key = ? AND cycle_id = ? AND context IS NOT NULL
           ORDER BY timestamp ASC, rowid ASC`,
        )
        .all(projectKey, cycleId)) {
        rows.push(row);
      }
    }
  }
  // A multi-cycle plan's runs INTERLEAVE in time, and first/last are the
  // earliest and latest across the whole plan — so the per-cycle, per-table
  // seeks are merged back into the one insertion order the single scan had.
  rows.sort((left, right) =>
    left.timestamp !== right.timestamp
      ? left.timestamp - right.timestamp
      : insertOrdinal(left.id) - insertOrdinal(right.id),
  );
  let branch: string | null = null;
  let first: string | null = null;
  let last: string | null = null;
  for (const row of rows) {
    const context = JSON.parse(row.context) as RunContext;
    if (context.git === undefined) {
      continue;
    }
    branch ??= context.git.branch;
    first ??= context.git.commit;
    last = context.git.commit;
  }
  return { boundary_branch: branch, boundary_first_commit: first, boundary_last_commit: last };
}

/**
 * CR-CRU-129 §S1 — newest-first across the THREE tables an event can now
 * live in, reproducing the `ORDER BY timestamp DESC, rowid DESC` each table
 * is read in: within one millisecond the later-inserted row still comes
 * first. The tiebreak is the store's own monotonic insert sequence, which is
 * the tail of the id it mints (`evt-<ms>-<seq>`); an id from anywhere else
 * ranks 0 and keeps the timestamp order it arrived in.
 */
function insertOrdinal(id: string): number {
  const tail = Number(id.slice(id.lastIndexOf("-") + 1));
  return Number.isFinite(tail) ? tail : 0;
}

/** CR-CRU-002 §S1 — recordTestEvent's run param adopts the canonical RunSchema. */
export type TestRun = RunSchema;

export interface RecordEventMeta {
  tier?: Tier;
  stack?: string;
  framework?: string;
  codec?: string;
  name?: string;
  context?: RunContext;
  /**
   * CR-CRU-057 §S1 — the posting agent's DECLARED role, resolved at the route
   * boundary from the agent row CR-CRU-056's ingest seam already fetched. The
   * store never looks a role up and never derives one: passing it stamps
   * `role` + `role_inferred = 0`; omitting it leaves both NULL.
   */
  role?: AgentRole;
  /**
   * CR-CRU-017 §S1 — the RUN lifecycle this event CLOSES: the open run's start
   * instant and the server-computed wall-clock runtime. Present only when the
   * ingest carried a `runId`; omitting it stores NULL in both columns, which is
   * the graceful-degradation path (a single-shot ingest is unchanged).
   */
  lifecycle?: { startedAt: number; runtimeMs: number };
  /**
   * The release this run verifies, already checked at the route boundary
   * (declared, and never beside a cycle). Omitting it stores NULL.
   */
  release?: string;
  /**
   * CR-CRU-200 §S3 — why a streamed run's record cannot be trusted, stored on
   * its event as `incomplete`. Omitting it stores none: a complete run carries
   * no such key.
   */
  incomplete?: string;
  /**
   * The linter a compile record was posted by, stored on its event as `lint`.
   * Omitting it stores a compile record exactly as before.
   */
  lint?: string;
  /**
   * Outbound connection leaks caught by a hermetic run's tripwire. Omitting or
   * passing an empty array stores no `leaks` key on the event.
   */
  leaks?: LeakRecord[];
}

export type ChangeKind = "projects" | "agents" | "events" | "quota" | "sessions";
export type ChangeListener = (kind: ChangeKind, projectKey?: string) => void;

/**
 * CR-CRU-129 §S2 — the ONLY kinds retention may ever evict.
 *
 * Telemetry: numerous, reproducible, and exactly what a capped ring buffer is
 * for. Everything else the store writes is a RECORD — something that happened
 * once and stays true, with no external source to rebuild it from — and lives
 * in a table of its own (`milestones`, `gates`), which is why the sweep below
 * cannot reach it by construction rather than by an exemption predicate.
 *
 * EXPORTED on purpose: a private constant is a promise the store makes to
 * itself, and this one has to be checkable from outside
 * (tests/unit/retention-disposable-kinds.test.ts). Adding a structural kind here is
 * how this project lost every release it had ever shipped on 2026-09-13.
 */
export const RETENTION_DISPOSABLE_KINDS: ReadonlySet<string> = new Set([
  "test",
  "compile",
  "lifecycle",
]);

/** The `IN (?, ?, …)` half of the sweep's predicate, derived from the set above. */
const DISPOSABLE_KIND_PARAMS: readonly string[] = [...RETENTION_DISPOSABLE_KINDS];
const DISPOSABLE_KIND_PLACEHOLDERS = DISPOSABLE_KIND_PARAMS.map(() => "?").join(", ");

/**
 * CR-CRU-129 §S2 — the cap a project that declares none falls back on.
 *
 * A limit is CONFIGURATION, never a constant in source (user ruling,
 * 2026-09-13): the per-project value already is (`projects.retention`,
 * `ProjectPatch.retention`) and the fallback resolves from the same kind of
 * place. CR-CRU-131 §S1 makes that place a FILE — the server's own
 * `crucible.toml` — read PER SWEEP, not cached, so a long-lived board sees an
 * operator's change without a restart.
 *
 * `undefined` means NO CAP, and retention is the DOCUMENTED exception to §S1b
 * (see {@link configuredRetention}): an absent or malformed file is an
 * operator who configured NOTHING, and keeping more events costs only disk, so
 * unbounded is the honest answer — disclosed at boot by name rather than grown
 * quietly. An out-of-range `value` is a different fact and is refused onto
 * `recommended`. A project's OWN `retention: 0` still wins (`??`, never
 * `||`): zero is a declared cap, not an absent one.
 */
export function defaultRetention(): number | undefined {
  return configuredRetention();
}

// ── CR-CRU-130 §S4/§S5 — the milestone vocabulary, defined in ONE place ────
//
// A milestone type is a project's own word for a dated goal, so it belongs in
// the same seam as the cap above: configuration, resolved here, read
// everywhere. The validator, the refusal's help[], the clients' `--type` help
// and the board all READ this definition rather than holding a copy of it —
// which is what §S5's constructional scan asserts, and why the seed lives
// here and not in the route file.

/**
 * §S4 — the two types the SERVER derives behaviour from, and the ONLY
 * declaration of that pair in the codebase.
 *
 * `release` carries the releases and release-proposals reads, the `crs`
 * membership the queue's COMPLETED_UNTRACKED status derives from, `packages`
 * and provenance repair; `cr-merged` carries the landing evidence a release's
 * own `crs` is measured against. A project may neither declare, shadow nor
 * remove either — its narration would land in `listReleases` and re-break the
 * membership derivation CR-CRU-129 repaired.
 */
export const RESERVED_MILESTONE_TYPES = ["release", "cr-merged", "pre-merge-gate", "release-gate"] as const;

export type ReservedMilestoneType = (typeof RESERVED_MILESTONE_TYPES)[number];

/**
 * §S4 — what each reserved name PROTECTS, so a refusal can say why the name is
 * taken instead of leaving the caller to guess that its value was malformed.
 * Keyed by the pair above, so a name cannot be reserved without a reason.
 */
const RESERVED_MILESTONE_TYPE_DERIVATIONS: Record<ReservedMilestoneType, string> = {
  release:
    "the releases and proposals reads, the crs membership the queue's COMPLETED_UNTRACKED " +
    "status derives from, its packages and its provenance repair",
  "cr-merged":
    "the landing evidence a release's own crs is measured against — the provenance the " +
    "release ceremony reads",
  "pre-merge-gate":
    "the gate outcome cr-close reads before it closes a CR — a red one refuses the close",
  "release-gate": "the History's and the roadmap's release gate",
};

/**
 * §S4 — the vocabulary a project that has declared NOTHING still records.
 *
 * These were server constants until this CR; they were always this project's
 * own words, so they are seeded from configuration — the declaration a project
 * starts with rather than a list the server owns. Seeded, not reserved: a
 * project is free to declare over them, and nothing recording them today
 * breaks.
 */
export const SEEDED_MILESTONE_TYPES: readonly string[] = [
  "gap-analysis",
  "design-review",
  "stage-flip",
  "custom",
];

/**
 * §S4 — the accepted set, resolved ONCE: what the project DECLARED, the seed
 * it starts from, and the reserved pair the server keeps for itself. Order is
 * the reading order of the refusal that publishes it; duplicates collapse, so
 * a project re-declaring a seeded name changes nothing.
 */
export function milestoneVocabulary(declared: readonly string[]): string[] {
  return [...new Set([...SEEDED_MILESTONE_TYPES, ...declared, ...RESERVED_MILESTONE_TYPES])];
}

/**
 * §S4 — the first reserved name a declaration tries to take, with what that
 * name protects. `null` when the declaration takes none. A declaration is
 * judged WHOLE: one reserved name refuses the list it arrived in, so a
 * legitimate type smuggled in beside a reserved one is never left declared.
 */
export function reservedMilestoneTypeConflict(
  types: readonly string[],
): { type: string; derives: string } | null {
  for (const type of types) {
    const derives = RESERVED_MILESTONE_TYPE_DERIVATIONS[type as ReservedMilestoneType];
    if (derives !== undefined) return { type, derives };
  }
  return null;
}

/**
 * CR-CRU-017 §S1 — how long an OPEN run may live before the sweep abandons it.
 * Read per sweep, not cached: the deadline is operational configuration, and a
 * long-lived process must see a change without a restart.
 *
 * CR-CRU-131 §S1 — the fallback is no longer a literal. This function was the
 * pattern CR-CRU-129 held up as the one to copy while its own default was
 * `DEFAULT_RUN_ABANDON_MS = 30 * 60_000`, a number nobody could reach; it now
 * resolves from the server's `crucible.toml` like every other limit.
 */
function runAbandonAfterMs(): number {
  return resolveLimit("run_abandon_ms");
}

/**
 * The most captured runner output a run stores, in characters:
 * `raw_output_chars`, resolved from the server's own `crucible.toml` at the
 * point of use. Read per ingest, not cached, so an operator's edit holds on the
 * next ingest without a restart.
 */
function rawOutputChars(): number {
  return resolveLimit("raw_output_chars");
}

/** CR-CRU-002 §S4 — project keys are UUIDs; ingest routes validate against this. */
export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ===========================================================================
// 🚨 THE ONLY AGENT-ID PARSE IN THE CODEBASE — MIGRATION ONLY, NEVER RUNTIME
// ===========================================================================
// CR-CRU-057 §S4 — this is a ONE-TIME MIGRATION parse, and the ONLY place in
// Crucible that may ever derive meaning from the SHAPE of an agent id.
//
// §S3 DELETED render-time parsing outright (the retired CR-CRU-007 name-role
// helper and every caller are gone from src/, public/ and cli/ — an AC greps
// for its name, which is why it is not spelled out here). Role is
// DECLARED data: agents declare it at registration and every new event stamps
// the declared value with `role_inferred = 0`. Nothing downstream is allowed
// to guess a role from a name, ever.
//
// This function exists solely to give pre-057 history — rows the §S1 ALTER
// created with a NULL role, written before the declaration existed — a
// best-effort, VISIBLY LABELED (`role_inferred = 1`) classification. It runs
// inside `migrate()` against `role IS NULL` rows and nowhere else.
//
// DO NOT: export it, call it from a request/ingest/render path, reuse it to
// "fix up" a row whose declaration is missing, or lift it into public/. If a
// new caller seems to need it, the answer is a DECLARED role, not a parse.
//
// The rules mirror the retired CR-CRU-007 name-role helper's suffix contract
// exactly: a trailing `-RED`/`-GREEN`/`-FIX`/`-VERIFY`, case-insensitive.
// Its documented negative cases stay negative — `redteam-agent`,
// `greenhouse-bot`, `fixture-agent`, `unverified-agent`, `verifying-agent`,
// `plain-agent-1` and `claude-sandesh` all parse to null (the token must be a
// trailing suffix, never a mid-word substring), so they keep a NULL role and
// render unclassified rather than carrying a fabricated guess.
const MIGRATION_ONLY_ROLE_SUFFIX_RE = /-(red|green|fix|verify)$/i;

function migrationOnlyRoleFromAgentIdSuffix(agentId: string): AgentRole | null {
  const match = MIGRATION_ONLY_ROLE_SUFFIX_RE.exec(agentId);
  if (match === null) return null;
  return match[1]!.toUpperCase() as AgentRole;
}

// ===========================================================================
// CR-CRU-071 §S1 — the VERSIONED migration chain
// ===========================================================================
// Every retrofit the pre-071 boot fired ad hoc now lives in one NUMBERED,
// TRANSACTED step, and `PRAGMA user_version` is stamped by the very
// transaction that earns it — so a store is never left at a version whose
// structure is absent (AC1), and this build can REFUSE a store written by a
// newer one (AC5) instead of writing to a schema it does not understand.
//
// 🚨 THE ORDER OF THIS ARRAY IS LOAD-BEARING, and so is the order INSIDE each
// step. `ALTER TABLE events RENAME COLUMN phase TO role` MUST run before the
// additive `ADD COLUMN role`: swap them and the rename is skipped, a fresh
// empty column shadows CR-CRU-057's backfilled values, and the §S4 backfill
// then re-derives them from the agent-id suffix — exactly the orphaning
// CR-CRU-059 §S0 forbids.
//
// ONE STEP PER TABLE BLOCK, in the pre-071 pass's own order: each block was a
// single `PRAGMA table_info` snapshot that the pass MUTATED mid-pass as its
// renames landed (`eventCols.delete("phase"); eventCols.add("role")`), and
// each step below keeps that snapshot and that mutation verbatim. A block is
// also the right atomic unit: a retrofit that throws rolls back its whole
// block instead of leaving half a table and a version that lies about it
// (AC7).

export interface MigrationStep {
  /** Version this step upgrades FROM ... */
  readonly from: number;
  /** ... and TO (always `from + 1`). */
  readonly to: number;
  readonly description?: string;
  /** Runs inside ONE transaction that also stamps `to` into user_version. */
  apply(db: Database): void;
  /**
   * AC2 — "is this retrofit already in the file?". Used ONLY to baseline a
   * pre-071 store (user_version = 0), which carries no version to trust. A
   * step WITHOUT this probe is never assumed applied, so an injected chain
   * always runs from the beginning.
   */
  satisfiedBy?(db: Database): boolean;
  /**
   * The step frees much of the file (it moves data out of a column), so the
   * store is compacted with ONE `VACUUM` once the whole chain has committed:
   * VACUUM cannot run inside the step's transaction.
   */
  readonly compactsAfter?: boolean;
}

/** CR-CRU-071 §S1 — what one boot actually migrated. */
export interface StoreMigration {
  from: number;
  to: number;
  /** The `<path>.pre-upgrade-<epoch>` recovery point; null for `:memory:`. */
  backupPath: string | null;
}

export interface StoreOpenOpts {
  /**
   * CR-CRU-071 §S1 — REPLACES the default `MIGRATIONS` chain for this open.
   * The failure-injection seam (AC7): production callers, the server boot
   * included, always use the one-argument form.
   */
  migrations?: readonly MigrationStep[];
  /**
   * CR-CRU-200 §S4 — the clock and the timer the live frames' window is
   * measured and armed on. A test seam, not configuration: production callers
   * omit it, and the Store uses the real clock and timers.
   */
  scheduler?: LiveFrameScheduler;
}

/**
 * CR-CRU-200 §S4 — the window of the live frames: a batch that changes a live
 * state emits its project's `events` change at most once per window, and a
 * change inside the window is deferred to its end. The one cadence compiled
 * into source (user ruling 2026-10-30) — not a server limit.
 */
export const LIVE_FRAME_MS = 2000;

/**
 * CR-CRU-200 §S4 — the Store's clock and timer. `setTimeout` answers an
 * opaque handle the Store only ever hands back to `clearTimeout`.
 */
export interface LiveFrameScheduler {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** The real clock and timers; the timer is `unref`'d, so a pending frame never holds the process open. */
const REAL_SCHEDULER: LiveFrameScheduler = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const timer = setTimeout(fn, ms);
    timer.unref();
    return timer;
  },
  clearTimeout: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

/**
 * CR-CRU-071 AC5 — the store is from the future. A NARROW, deliberate
 * exception to §S5's "boot must never fail because of a bad file": this file
 * is not bad, it is NEWER, and quarantining it would rename the user's live
 * data aside and boot empty. `Store.open` rethrows this instead.
 */
export class StoreVersionTooNewError extends Error {}

/** CR-CRU-071 AC7 — a migration step threw; its transaction was rolled back. */
export class StoreMigrationFailedError extends Error {}

function tableExists(db: Database, table: string): boolean {
  const row = db
    .query<{ n: number }, [string]>(
      `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?`,
    )
    .get(table);
  return (row?.n ?? 0) > 0;
}

function indexExists(db: Database, index: string): boolean {
  const row = db
    .query<{ n: number }, [string]>(
      `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'index' AND name = ?`,
    )
    .get(index);
  return (row?.n ?? 0) > 0;
}

/** The pre-071 pass's per-block `PRAGMA table_info` snapshot, verbatim. */
function columnsOf(db: Database, table: string): Set<string> {
  return new Set(
    db
      .query<{ name: string }, []>(`PRAGMA table_info(${table})`)
      .all()
      .map((col) => col.name),
  );
}

/** True for a file that holds no schema at all — a brand-new or `:memory:` db. */
function hasSchemaObjects(db: Database): boolean {
  const row = db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM sqlite_master`).get();
  return (row?.n ?? 0) > 0;
}

function readUserVersion(db: Database): number {
  return db.query<{ user_version: number }, []>(`PRAGMA user_version`).get()?.user_version ?? 0;
}

/** Interpolated, not bound: sqlite never parameterizes a PRAGMA value. */
function stampUserVersion(db: Database, version: number): void {
  db.exec(`PRAGMA user_version = ${Math.trunc(version)}`);
}

/**
 * How long a write waits for the store while another process holds it:
 * `store_lock_wait_ms`, read at the point of use. Interpolated, not bound, for
 * the reason `stampUserVersion` gives.
 */
function applyLockWait(db: Database): void {
  db.exec(`PRAGMA busy_timeout = ${Math.trunc(resolveLimit("store_lock_wait_ms"))}`);
}

/**
 * A write transaction that takes the store's write lock at its start
 * (`BEGIN IMMEDIATE`), waiting up to `store_lock_wait_ms` for another process
 * that holds it. A deferred one that reads first would meet a lock taken
 * meanwhile with a stale snapshot, which SQLite refuses at once, waiting for
 * nothing. Inside another transaction it is a savepoint of that one.
 */
function writeTransaction<A extends unknown[], T>(db: Database, fn: (...args: A) => T): (...args: A) => T {
  const run = db.transaction(fn).immediate;
  return (...args: A): T => {
    if (!db.inTransaction) applyLockWait(db);
    return run(...args);
  };
}

/**
 * The rows CR-CRU-057 §S4's backfill still has work for: `role IS NULL` AND an
 * agent id whose suffix parses. Empty means the backfill is DONE — which is
 * also how a pre-071 store proves that retrofit is already applied (AC2), so
 * baselining the live store never re-derives a single role.
 */
function pendingInferredEventRoles(db: Database): { id: string; role: AgentRole }[] {
  return db
    .query<{ id: string; agent_id: string }, []>(
      `SELECT id, agent_id FROM events WHERE role IS NULL`,
    )
    .all()
    .flatMap((row) => {
      const role = migrationOnlyRoleFromAgentIdSuffix(row.agent_id);
      // Unparseable ids stay NULL — no guessing, ever (§S4).
      return role === null ? [] : [{ id: row.id, role }];
    });
}

/**
 * CR-CRU-057 §S4 — the ONE-TIME LABELED backfill of `events.role` for
 * pre-057 history (user-decided 2026-08-01). CR-CRU-071 §S1 keeps it in the
 * SAME VERSION as the §S1 ALTER it populates, inside that step's transaction,
 * so a store can never stop between the column and the data. It runs nowhere
 * else, and never opens a transaction of its own.
 *
 * ADDITIVE: the `role IS NULL` predicate is the whole safety story. A row
 * whose agent DECLARED a role was written with a non-NULL `role` and
 * `role_inferred = 0` (the single event write path, `insertEvent`, always
 * writes the two columns together), so a declared row is invisible to this
 * UPDATE and can never be re-derived or flipped from its id's shape.
 *
 * IDEMPOTENT BY CONSTRUCTION: every row it touches leaves with a non-NULL
 * `role`, so a later scan no longer sees it — no "has it run" flag needed, and
 * `role_inferred` is SET to 1, never incremented. Rows whose id does not parse
 * are left NULL in BOTH columns (never 0 — that would read as "declared
 * nothing" rather than "never classified") and render unclassified, which is
 * also why re-running is harmless: they are simply re-examined and re-skipped.
 *
 * 🚨 The id parse it uses is migration-only — see the banner on
 * `migrationOnlyRoleFromAgentIdSuffix`. It must never reach a runtime path.
 */
function backfillInferredEventRoles(db: Database): void {
  const pending = pendingInferredEventRoles(db);
  if (pending.length === 0) return;
  const update = db.query<never, [string, string]>(
    `UPDATE events SET role = ?, role_inferred = 1 WHERE id = ? AND role IS NULL`,
  );
  for (const row of pending) {
    update.run(row.role, row.id);
  }
}

// ===========================================================================
// CR-CRU-129 §S1 — a milestone is a RECORD, not an event
// ===========================================================================
//
// `events` is a capped ring buffer, and on 2026-09-13 one CR's worth of TDD
// ingests evicted the `release` records for every version this project had
// ever shipped. A test run is numerous, reproducible and exactly what a cap is
// for; a milestone or a gate is a record of something that happened once and
// stays true. Records therefore live in tables of their own, which retention
// cannot reach.
//
// Each table carries the EVENT IDENTITY every read already serves (`id`,
// `project_key`, `agent_id`, `tier`, `codec`, `timestamp`, `role`,
// `role_inferred`, `cycle_id`) plus the record's own fields. `type`/`label`
// (milestone) and `version` (gate) get real COLUMNS because they are what the
// reads FILTER on — `listReleases`, `listReleaseProposals`, the proposal
// consumption and the gate retirement each used to re-parse every row's blob
// to find them. They are DERIVED at the one row-insert seam from the payload,
// exactly as `cycle_id` is derived from `context`, so the two representations
// cannot disagree.
//
// CR-CRU-130 §S1 joins `target_at`/`delivered_at` to that list for the same
// reason: "what is outstanding, and what slipped" are FILTERS, and a filter
// over a blob is a table scan that re-parses every row. Everything else a
// record carries — `releasedAt`, `crs`, `packages`, the gate object — stays in
// the generic `payload` blob it has always ridden in, so a record round-trips
// byte-identically and nothing is re-derived by the move.

/** The two record tables, in their CURRENT shape. Idempotent, like every DDL here. */
function createRecordTables(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS milestones (
      id TEXT PRIMARY KEY,
      project_key TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      tier TEXT NOT NULL,
      codec TEXT,
      timestamp INTEGER NOT NULL,
      -- The filtered fields, derived from the payload at the insert seam.
      type TEXT,
      label TEXT,
      -- CR-CRU-130 §S1 — a milestone is a dated GOAL, so the two dates that say
      -- what it is FOR are filtered here too, on the same terms and at the same
      -- seam: when it is DUE and when it was MET. NULL is the real state
      -- "undated"/"outstanding", never 0 and never the row's timestamp.
      target_at INTEGER,
      delivered_at INTEGER,
      -- releasedAt / crs / packages ride here, verbatim.
      payload TEXT,
      context TEXT,
      role TEXT,
      role_inferred INTEGER,
      -- CR-CRU-073 §S1 / CR-CRU-091 §S1 — no longer live, still auditable.
      retired_at INTEGER,
      cycle_id INTEGER
    );

    CREATE INDEX IF NOT EXISTS idx_milestones_project_type
      ON milestones (project_key, type);

    CREATE TABLE IF NOT EXISTS gates (
      id TEXT PRIMARY KEY,
      project_key TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      tier TEXT NOT NULL,
      codec TEXT,
      timestamp INTEGER NOT NULL,
      -- The release this gate gated, derived from the payload at the insert
      -- seam; NULL on a versionless gate.
      version TEXT,
      -- The gate object itself rides here, verbatim.
      payload TEXT,
      context TEXT,
      role TEXT,
      role_inferred INTEGER,
      retired_at INTEGER,
      cycle_id INTEGER
    );

    CREATE INDEX IF NOT EXISTS idx_gates_project_version
      ON gates (project_key, version);
  `);
}

/**
 * CR-CRU-162 §G4 — the gate-decision record table, in its CURRENT shape. One DDL,
 * shared by the base pass and the v15 migration step, so a fresh store and a
 * migrated one hold the same table. A decision joins its gate through
 * `run_id` (the no-mistakes run id); `rowid` is its posting order.
 */
function createGateDecisionsTable(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS gate_decisions (
      id TEXT PRIMARY KEY,
      project_key TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      step TEXT,
      action TEXT NOT NULL,
      -- JSON array of the selected finding ids; NULL when none were sent.
      findings TEXT,
      -- The ONE added finding, a JSON object; NULL when none was sent.
      added_finding TEXT,
      instructions TEXT,
      reason TEXT,
      timestamp INTEGER NOT NULL,
      context TEXT,
      role TEXT,
      cycle_id INTEGER
    );

    CREATE INDEX IF NOT EXISTS idx_gate_decisions_project_run
      ON gate_decisions (project_key, run_id);
  `);
}

/**
 * The tables a test or compile run's detail lives in, children before the row
 * they hang off. Every path that removes a run removes its rows here first.
 */
const RUN_DETAIL_TABLES = [
  "run_coverage_files",
  "run_case_steps",
  "run_cases",
  "run_suites",
  "run_diagnostics",
  "run_compiles",
  "run_details",
] as const;

/**
 * A run's detail as native rows, in its CURRENT shape — shared by the base
 * pass and the migration step, so a fresh store and a migrated one agree.
 *
 * - `run_details`: one row per run that carries a tree (`has_tree`, so an
 *   empty tree reads back as `[]` and an absent one stays absent) or raw
 *   runner output (`raw`, plain text, never inside `events.payload`).
 * - `run_suites`: a `SuiteNode` per row, at its `position` in the tree, with
 *   its leaf counts and, for a `playwright-bdd` run, its whole name as its `feature`.
 * - `run_cases`: a `TestLeaf` per row, at its `position` within the suite at
 *   `suite_position`; a failure's message, type and trace are each optional.
 * - `run_case_steps`: a `TestStep` per row, at its `position` within the case
 *   at (`suite_position`, `case_position`), in `run_cases`' own columns.
 * - `run_compiles` / `run_diagnostics`: a `CompileReport`'s header and its
 *   diagnostics, each diagnostic at its `position`.
 * - `run_coverage_files`: a `CoverageFile` per row, at the `position`
 *   `positionCoverageFiles` gave it; its functions counters are NULL when it
 *   has no functions axis. No percent is stored.
 *
 * `run_suites` and `run_cases` are WITHOUT ROWID: a store holds hundreds of
 * thousands of them, and a rowid table would store each composite key a
 * second time in its own index (measured on the dev store: 66 MB of the
 * migrated file).
 */
function createRunDetailTables(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS run_details (
      event_id TEXT PRIMARY KEY,
      has_tree INTEGER NOT NULL,
      raw TEXT
    );

    CREATE TABLE IF NOT EXISTS run_suites (
      event_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      name TEXT NOT NULL,
      status TEXT NOT NULL,
      browser TEXT,
      feature TEXT,
      total INTEGER NOT NULL,
      passed INTEGER NOT NULL,
      failed INTEGER NOT NULL,
      pending INTEGER NOT NULL,
      PRIMARY KEY (event_id, position)
    ) WITHOUT ROWID;

    -- One suite of a run by name (and browser); the first in position order.
    CREATE INDEX IF NOT EXISTS idx_run_suites_name
      ON run_suites (event_id, name, browser, position);

    -- The scenarios of one BDD feature of a run.
    CREATE INDEX IF NOT EXISTS idx_run_suites_feature
      ON run_suites (event_id, feature, position);

    CREATE TABLE IF NOT EXISTS run_cases (
      event_id TEXT NOT NULL,
      suite_position INTEGER NOT NULL,
      position INTEGER NOT NULL,
      name TEXT NOT NULL,
      status TEXT NOT NULL,
      duration_ms INTEGER NOT NULL,
      has_failure INTEGER NOT NULL,
      failure_message TEXT,
      failure_type TEXT,
      failure_trace TEXT,
      PRIMARY KEY (event_id, suite_position, position)
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS run_case_steps (
      event_id TEXT NOT NULL,
      suite_position INTEGER NOT NULL,
      case_position INTEGER NOT NULL,
      position INTEGER NOT NULL,
      name TEXT NOT NULL,
      status TEXT NOT NULL,
      duration_ms INTEGER NOT NULL,
      has_failure INTEGER NOT NULL,
      failure_message TEXT,
      failure_type TEXT,
      failure_trace TEXT,
      PRIMARY KEY (event_id, suite_position, case_position, position)
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS run_compiles (
      event_id TEXT PRIMARY KEY,
      format TEXT NOT NULL,
      error_count INTEGER NOT NULL,
      warning_count INTEGER NOT NULL,
      raw TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS run_diagnostics (
      event_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      file TEXT,
      line INTEGER,
      col INTEGER,
      code TEXT,
      message TEXT NOT NULL,
      level TEXT NOT NULL,
      PRIMARY KEY (event_id, position)
    );

    CREATE TABLE IF NOT EXISTS run_coverage_files (
      event_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      path TEXT NOT NULL,
      lines_total INTEGER NOT NULL,
      lines_covered INTEGER NOT NULL,
      functions_total INTEGER,
      functions_covered INTEGER,
      PRIMARY KEY (event_id, position)
    ) WITHOUT ROWID;
  `);
}

/**
 * A run's files in the order they are kept, each file's index its position:
 * lowest lines percent first (the percent as `coveragePercent` rounds it),
 * then most uncovered lines first, then by name ascending in code-unit order
 * (SQLite's `BINARY`). A file with no lines comes after every file that has
 * lines. The ONE place the order is decided: the stored positions and the
 * ingest answer both take it from here.
 */
function positionCoverageFiles(files: readonly CoverageFile[]): CoverageFile[] {
  const uncovered = (file: CoverageFile): number => file.lines.total - file.lines.covered;
  return [...files].sort((a, b) => {
    const aEmpty = a.lines.total === 0;
    const bEmpty = b.lines.total === 0;
    if (aEmpty !== bEmpty) return aEmpty ? 1 : -1;
    return (
      a.lines.percent - b.lines.percent ||
      uncovered(b) - uncovered(a) ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    );
  });
}

interface RunCoverageFileRow {
  path: string;
  lines_total: number;
  lines_covered: number;
  functions_total: number | null;
  functions_covered: number | null;
}

/**
 * A `run_coverage_files` row as the `CoverageFile` it was filed from, each
 * axis's percent computed by `coveragePercent`; no `functions` when the row
 * stores none. The ONE place a stored file is read back.
 */
function coverageFileOf(row: RunCoverageFileRow): CoverageFile {
  const axis = (covered: number, total: number): CoverageFile["lines"] => ({
    total,
    covered,
    percent: coveragePercent(covered, total),
  });
  return {
    path: row.path,
    lines: axis(row.lines_covered, row.lines_total),
    ...(row.functions_total !== null && row.functions_covered !== null
      ? { functions: axis(row.functions_covered, row.functions_total) }
      : {}),
  };
}

/**
 * The leading directories two names share: their longest common prefix, cut
 * back to end at a `/`; the empty string when they share no directory. The
 * prefix is compared character by character, never by code unit, so the cut
 * cannot land inside a character.
 */
function sharedDirectory(a: string, b: string): string {
  const second = Array.from(b);
  let prefix = "";
  let index = 0;
  for (const char of a) {
    if (second[index] !== char) break;
    prefix += char;
    index += 1;
  }
  return prefix.slice(0, prefix.lastIndexOf("/") + 1);
}

/** One run's files as `?depth=coverage` serves them. */
export interface EventCoverageFiles {
  /** How many files the run has; 0 when it has none. */
  coverageFileCount: number;
  /** The files in their kept order: all of them, or the first few asked for. */
  coverageFiles: CoverageFile[];
  /** The leading directories every file name of the run shares; `""` when none. */
  coverageRoot: string;
}

/** The framework whose suites are features, each stored under its own whole name; any other run's suites have none. */
const FEATURE_SUITE_FRAMEWORK = "playwright-bdd";

const TEST_STATUSES: ReadonlySet<string> = new Set(["pass", "fail", "pending"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

function isOptionalNumber(value: unknown): boolean {
  return value === undefined || (typeof value === "number" && Number.isFinite(value));
}

/** How a refusal names a node: its path in the tree, and its name when it has one. */
function nodeLabel(path: string, node: unknown): string {
  const name = isPlainObject(node) ? node.name : undefined;
  return typeof name === "string" ? `${path} "${name}"` : path;
}

function invalidLeaf(leaf: unknown, path: string, step = false): string | null {
  if (!isPlainObject(leaf)) return `${path} is not a ${step ? "step" : "test leaf"} object`;
  const label = nodeLabel(path, leaf);
  if (typeof leaf.name !== "string") return `${label}: name must be a string`;
  if (typeof leaf.status !== "string" || !TEST_STATUSES.has(leaf.status)) {
    return `${label}: status must be one of pass, fail, pending`;
  }
  if (typeof leaf.duration_ms !== "number" || !Number.isFinite(leaf.duration_ms)) {
    return `${label}: duration_ms must be a number`;
  }
  if (leaf.failure !== undefined) {
    const failure = leaf.failure;
    if (!isPlainObject(failure)) return `${label}: failure must be an object`;
    for (const key of ["message", "type", "trace"] as const) {
      if (!isOptionalString(failure[key])) return `${label}: failure.${key} must be a string`;
    }
  }
  if (leaf.steps !== undefined) {
    // A step follows a leaf's own rules, and holds no steps of its own.
    if (step || !Array.isArray(leaf.steps)) return `${label}: steps must be an array of steps`;
    for (let k = 0; k < leaf.steps.length; k++) {
      const refusal = invalidLeaf(leaf.steps[k], `${label} steps[${k}]`, true);
      if (refusal !== null) return refusal;
    }
  }
  return null;
}

/**
 * The first node of `tree` that is not a `SuiteNode` (or one of its leaves not
 * a `TestLeaf`), described by its path and name; null when every node fits.
 * The parsed-run route refuses on it, and the store refuses to write a tree
 * that has one.
 */
export function invalidSuiteTreeNode(tree: unknown): string | null {
  if (!Array.isArray(tree)) return "tree must be an array of suites";
  for (let i = 0; i < tree.length; i++) {
    const suite: unknown = tree[i];
    const path = `tree[${i}]`;
    if (!isPlainObject(suite)) return `${path} is not a suite object`;
    const label = nodeLabel(path, suite);
    if (typeof suite.name !== "string") return `${label}: name must be a string`;
    if (typeof suite.status !== "string" || !TEST_STATUSES.has(suite.status)) {
      return `${label}: status must be one of pass, fail, pending`;
    }
    if (!isOptionalString(suite.browser)) return `${label}: browser must be a string`;
    if (!Array.isArray(suite.children)) return `${label}: children must be an array of test leaves`;
    for (let j = 0; j < suite.children.length; j++) {
      const refusal = invalidLeaf(suite.children[j], `${label} children[${j}]`);
      if (refusal !== null) return refusal;
    }
  }
  return null;
}

/** The first part of `report` that does not fit `CompileReport`; null when it fits. */
function invalidCompileReport(report: unknown): string | null {
  if (!isPlainObject(report)) return "compile report must be an object";
  if (typeof report.format !== "string") return "compile report: format must be a string";
  if (typeof report.errorCount !== "number" || typeof report.warningCount !== "number") {
    return "compile report: errorCount and warningCount must be numbers";
  }
  if (typeof report.raw !== "string") return "compile report: raw must be a string";
  if (!Array.isArray(report.diagnostics)) return "compile report: diagnostics must be an array";
  for (let i = 0; i < report.diagnostics.length; i++) {
    const d: unknown = report.diagnostics[i];
    const path = `compile report: diagnostics[${i}]`;
    if (!isPlainObject(d)) return `${path} is not an object`;
    if (typeof d.message !== "string") return `${path}: message must be a string`;
    if (d.level !== "error" && d.level !== "warning") return `${path}: level must be error or warning`;
    if (!isOptionalString(d.file) || !isOptionalString(d.code)) {
      return `${path}: file and code must be strings`;
    }
    if (!isOptionalNumber(d.line) || !isOptionalNumber(d.col)) {
      return `${path}: line and col must be numbers`;
    }
  }
  return null;
}

/**
 * A run's raw output as it is stored: whole when it holds at most `limit`
 * Unicode code points, otherwise its first `floor(limit/2)` code points, the
 * marker `"\n" + "\u2026 <k> characters cut \u2026" + "\n"` naming the `k`
 * code points removed, then its last `ceil(limit/2)` code points. Counted in
 * code points, never UTF-16 units, so an astral character is kept or cut
 * whole; the marker does not count against the limit.
 */
function capRawOutput(text: string, limit: number): string {
  // Each code point is one or two UTF-16 units, so a text no longer than the
  // limit in units is within it in code points.
  if (text.length <= limit) return text;
  let count = 0;
  for (let i = 0; i < text.length; i += unitsAt(text, i)) count++;
  if (count <= limit) return text;
  const head = Math.floor(limit / 2);
  const tail = Math.ceil(limit / 2);
  const cut = count - head - tail;
  let headEnd = 0;
  for (let seen = 0; seen < head; seen++) headEnd += unitsAt(text, headEnd);
  let tailStart = headEnd;
  for (let seen = 0; seen < cut; seen++) tailStart += unitsAt(text, tailStart);
  return `${text.slice(0, headEnd)}\n\u2026 ${cut} characters cut \u2026\n${text.slice(tailStart)}`;
}

/** The UTF-16 units of the code point at `index`: two for a whole surrogate pair, else one. */
function unitsAt(text: string, index: number): number {
  const cp = text.codePointAt(index);
  return cp !== undefined && cp > 0xffff ? 2 : 1;
}

/** A run's detail in the shape `writeRunDetailRows` files it from. */
interface RunDetailSource {
  id: string;
  kind: string;
  framework?: string;
  tree?: SuiteNode[];
  raw?: string;
  compile?: unknown;
  /** The run's coverage files, already in their kept order. */
  coverageFiles?: readonly CoverageFile[];
}

/**
 * Write a run's detail as native rows: its tree as suites and cases in
 * decoded order (each suite's counts from its own leaves, its feature its
 * whole name for a `playwright-bdd` run), its raw output as plain text, a compile
 * report as its header and diagnostics, and its coverage files each at its
 * index in the kept order. The ONE mapping, used by ingest and by
 * the migration that moves a legacy row, so the two store a run identically.
 * Its callers have already refused a tree or report that does not fit the
 * codecs' types.
 */
function writeRunDetailRows(db: Database, run: RunDetailSource): void {
  const tree = run.tree;
  if (tree !== undefined || run.raw !== undefined) {
    db.query(`INSERT INTO run_details (event_id, has_tree, raw) VALUES (?, ?, ?)`).run(
      run.id,
      tree !== undefined ? 1 : 0,
      run.raw ?? null,
    );
  }
  if (tree !== undefined) writeRunTreeRows(db, run.id, tree, run.framework);
  if (run.coverageFiles !== undefined && run.coverageFiles.length > 0) {
    const insertFile = db.query(
      `INSERT INTO run_coverage_files (event_id, position, path, lines_total, lines_covered,
         functions_total, functions_covered)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    run.coverageFiles.forEach((file, position) => {
      insertFile.run(
        run.id,
        position,
        file.path,
        file.lines.total,
        file.lines.covered,
        file.functions?.total ?? null,
        file.functions?.covered ?? null,
      );
    });
  }
  if (run.kind === "compile" && run.compile !== undefined) {
    const report = run.compile as CompileReport;
    db.query(
      `INSERT INTO run_compiles (event_id, format, error_count, warning_count, raw)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(run.id, report.format, report.errorCount, report.warningCount, report.raw);
    const insertDiagnostic = db.query(
      `INSERT INTO run_diagnostics (event_id, position, file, line, col, code, message, level)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    report.diagnostics.forEach((d, position) => {
      insertDiagnostic.run(
        run.id,
        position,
        d.file ?? null,
        d.line ?? null,
        d.col ?? null,
        d.code ?? null,
        d.message,
        d.level,
      );
    });
  }
}

/**
 * A run's tree as its suites, cases and steps, in decoded order: each suite's
 * counts from its own leaves, its `feature` its whole name for a
 * `playwright-bdd` run and NULL for any other.
 * Shared by `writeRunDetailRows` and the v25 reshape of a codec run.
 */
function writeRunTreeRows(db: Database, id: string, tree: readonly SuiteNode[], framework?: string): void {
  const insertSuite = db.query(
    `INSERT INTO run_suites (event_id, position, name, status, browser, feature,
       total, passed, failed, pending)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertCase = db.query(
    `INSERT INTO run_cases (event_id, suite_position, position, name, status, duration_ms,
       has_failure, failure_message, failure_type, failure_trace)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertStep = db.query(
    `INSERT INTO run_case_steps (event_id, suite_position, case_position, position, name, status,
       duration_ms, has_failure, failure_message, failure_type, failure_trace)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const ownFeature = framework === FEATURE_SUITE_FRAMEWORK;
  tree.forEach((suite, suitePosition) => {
    const count = (status: string): number =>
      suite.children.filter((leaf) => leaf.status === status).length;
    insertSuite.run(
      id,
      suitePosition,
      suite.name,
      suite.status,
      suite.browser ?? null,
      ownFeature ? suite.name : null,
      suite.children.length,
      count("pass"),
      count("fail"),
      count("pending"),
    );
    suite.children.forEach((leaf, position) => {
      insertCase.run(
        id,
        suitePosition,
        position,
        leaf.name,
        leaf.status,
        leaf.duration_ms,
        leaf.failure !== undefined ? 1 : 0,
        leaf.failure?.message ?? null,
        leaf.failure?.type ?? null,
        leaf.failure?.trace ?? null,
      );
      leaf.steps?.forEach((step, stepPosition) => {
        insertStep.run(
          id,
          suitePosition,
          position,
          stepPosition,
          step.name,
          step.status,
          step.duration_ms,
          step.failure !== undefined ? 1 : 0,
          step.failure?.message ?? null,
          step.failure?.type ?? null,
          step.failure?.trace ?? null,
        );
      });
    });
  });
}

/** An `events` row that still holds a run's detail in a legacy column. */
const HOLDS_LEGACY_RUN_DETAIL =
  `tree IS NOT NULL OR compile IS NOT NULL OR json_type(payload, '$.raw') IS NOT NULL`;

interface LegacyRunDetailRow {
  id: string;
  kind: string;
  tree: string | null;
  compile: string | null;
  /** `json_type` of the payload's `raw` key; null when it has none. */
  raw_type: string | null;
}

/**
 * The data half of the run-detail move. Every `events` row still holding its
 * tree (`events.tree`), compile report (`events.compile`) or raw output
 * (`payload.raw`) gets them as detail rows, and those legacy columns are
 * emptied: `tree` and `compile` to NULL, `raw` removed from the payload, and a
 * payload left as `{}` stored as NULL, which every payload reader already
 * reads alike.
 *
 * The tree and compile report go through `writeRunDetailRows`, the mapping
 * ingest uses, so a migrated run and a newly filed one are stored alike; they
 * are streamed one row at a time (`iterate`), so memory is bounded by the
 * largest single run, never by the store. The raw output is moved by SQL
 * alone (`json_extract` into its detail row, `json_remove` out of the
 * payload), so it never becomes a JS string at all.
 *
 * A legacy value the detail tables cannot hold is REFUSED (the step throws,
 * its transaction rolls back and the boot names the backup), never dropped.
 */
function moveLegacyRunDetail(db: Database): void {
  const legacyRows = db.query<LegacyRunDetailRow, []>(
    `SELECT id, kind, tree, compile, json_type(payload, '$.raw') AS raw_type
       FROM events WHERE ${HOLDS_LEGACY_RUN_DETAIL}`,
  );
  for (const row of legacyRows.iterate()) {
    const refuse = (reason: string): never => {
      throw new Error(`run ${row.id} (${row.kind}): its legacy detail cannot be stored as rows: ${reason}`);
    };
    if (row.kind !== "test" && row.kind !== "compile") refuse("only a test or compile run carries detail");
    if (row.raw_type !== null && row.raw_type !== "text") refuse("payload.raw is not text");
    const tree: unknown = row.tree !== null ? JSON.parse(row.tree) : undefined;
    if (tree !== undefined) {
      const refusal = invalidSuiteTreeNode(tree);
      if (refusal !== null) refuse(refusal);
    }
    const compile: unknown = row.compile !== null ? JSON.parse(row.compile) : undefined;
    if (compile !== undefined) {
      if (row.kind !== "compile") refuse("only a compile run carries a compile report");
      const refusal = invalidCompileReport(compile);
      if (refusal !== null) refuse(refusal);
    }
    writeRunDetailRows(db, {
      id: row.id,
      kind: row.kind,
      ...(tree !== undefined ? { tree: tree as SuiteNode[] } : {}),
      ...(compile !== undefined ? { compile } : {}),
    });
  }
  // The raw output, onto the run's detail row (which a run with a tree
  // already has) or a new one, exactly as `writeRunDetailRows` would file it.
  db.exec(
    `INSERT INTO run_details (event_id, has_tree, raw)
       SELECT id, 0, json_extract(payload, '$.raw') FROM events
        WHERE json_type(payload, '$.raw') = 'text'
     ON CONFLICT (event_id) DO UPDATE SET raw = excluded.raw`,
  );
  db.exec(
    `UPDATE events
        SET payload = CASE WHEN json_remove(payload, '$.raw') = '{}' THEN NULL
                           ELSE json_remove(payload, '$.raw') END
      WHERE json_type(payload, '$.raw') IS NOT NULL`,
  );
  db.exec(`UPDATE events SET tree = NULL, compile = NULL WHERE tree IS NOT NULL OR compile IS NOT NULL`);
}

/**
 * Compact the store once a migration that freed much of it has committed, so
 * the file does not keep the space. In WAL mode VACUUM's rewrite lands in the
 * log, so the log is checkpointed and truncated to shrink the file itself.
 *
 * The migration is already committed and the store is consistent, so a
 * failure here must not fail the boot (an `open` that throws would quarantine
 * the live file as corrupt): it is reported, and the store stays uncompacted.
 */
function compactStore(db: Database, path: string): void {
  try {
    db.exec("VACUUM");
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } catch (error) {
    console.error(
      `[crucible] the migrated store at ${path} could not be compacted (VACUUM failed); it is ` +
        `intact but keeps its freed space until the next successful VACUUM. Cause: ${String(error)}`,
    );
  }
}

/** A run's detail as the rows hold it, rebuilt into the codecs' own shapes. */
interface RunDetail {
  tree?: SuiteNode[];
  raw?: string;
  compile?: CompileReport;
}

interface RunDetailsRow {
  event_id: string;
  has_tree: number;
  raw: string | null;
}

interface RunSuiteRow {
  event_id: string;
  position: number;
  name: string;
  status: string;
  browser: string | null;
}

interface RunCaseRow {
  event_id: string;
  suite_position: number;
  name: string;
  status: string;
  duration_ms: number;
  has_failure: number;
  failure_message: string | null;
  failure_type: string | null;
  failure_trace: string | null;
}

/** A `run_case_steps` row: a case's own columns, at its case's position. */
interface RunStepRow extends RunCaseRow {
  case_position: number;
}

/** The columns a step is read back from, in `run_case_steps`. */
const STEP_READ = `SELECT event_id, suite_position, case_position, name, status, duration_ms, has_failure,
         failure_message, failure_type, failure_trace FROM run_case_steps`;

/** A step row onto its read-back test, read as the case it shares columns with. */
function addStep(leaf: TestLeaf | undefined, row: RunStepRow): void {
  if (leaf !== undefined) (leaf.steps ??= []).push(testLeafOf(row));
}

interface RunCompileRow {
  event_id: string;
  format: string;
  error_count: number;
  warning_count: number;
  raw: string;
}

interface RunDiagnosticRow {
  event_id: string;
  file: string | null;
  line: number | null;
  col: number | null;
  code: string | null;
  message: string;
  level: string;
}

/** Ids per bulk read: well under SQLite's bound-parameter limit. */
const RUN_DETAIL_CHUNK = 500;

/** A `run_suites` row as the `SuiteNode` it was filed from, its leaves still to come. */
function suiteNodeOf(row: RunSuiteRow): SuiteNode {
  return {
    name: row.name,
    status: row.status as SuiteNode["status"],
    children: [],
    ...(row.browser !== null ? { browser: row.browser } : {}),
  };
}

/** A `run_cases` row as the `TestLeaf` it was filed from; each failure field only when stored. */
function testLeafOf(row: RunCaseRow): TestLeaf {
  return {
    name: row.name,
    status: row.status as TestLeaf["status"],
    duration_ms: row.duration_ms,
    ...(row.has_failure === 1
      ? {
          failure: {
            ...(row.failure_message !== null ? { message: row.failure_message } : {}),
            ...(row.failure_type !== null ? { type: row.failure_type } : {}),
            ...(row.failure_trace !== null ? { trace: row.failure_trace } : {}),
          },
        }
      : {}),
  };
}

/** One suite of a run as `?depth=suites` serves it: its stored counts, no leaves. */
export interface SuiteSummary {
  name: string;
  status: SuiteNode["status"];
  counts: { passed: number; failed: number; pending: number };
  browser?: string;
}

interface RunSuiteCountsRow {
  name: string;
  status: string;
  browser: string | null;
  passed: number;
  failed: number;
  pending: number;
}

/**
 * CR-CRU-162 §G5 — the no-mistakes run id a posted gate object carries at
 * `run.id` (the shape of no-mistakes' own axi snapshot), or nothing. Only a
 * non-empty string counts: a gate with no run, or a run with no id, has no
 * run id, and none is invented for it.
 */
function gateRunId(gate: unknown): string | undefined {
  if (typeof gate !== "object" || gate === null) return undefined;
  const run = (gate as { run?: unknown }).run;
  if (typeof run !== "object" || run === null) return undefined;
  const id = (run as { id?: unknown }).id;
  return typeof id === "string" && id.length > 0 ? id : undefined;
}

/** CR-CRU-162 §G4 — a `gate_decisions` row as SQLite returns it. */
interface GateDecisionRow {
  id: string;
  project_key: string;
  agent_id: string;
  run_id: string;
  step: string | null;
  action: string;
  findings: string | null;
  added_finding: string | null;
  instructions: string | null;
  reason: string | null;
  timestamp: number;
  context: string | null;
  role: string | null;
  cycle_id: number | null;
}

/** A `gate_decisions` row as the `GateDecision` the API serves. */
function toGateDecision(row: GateDecisionRow): GateDecision {
  return {
    id: row.id,
    projectKey: row.project_key,
    agentId: row.agent_id,
    runId: row.run_id,
    ...(row.step !== null ? { step: row.step } : {}),
    action: row.action as GateDecisionAction,
    ...(row.findings !== null ? { findings: JSON.parse(row.findings) as string[] } : {}),
    ...(row.added_finding !== null
      ? { addedFinding: JSON.parse(row.added_finding) as Record<string, unknown> }
      : {}),
    ...(row.instructions !== null ? { instructions: row.instructions } : {}),
    ...(row.reason !== null ? { reason: row.reason } : {}),
    timestamp: row.timestamp,
    ...(row.context !== null ? { context: JSON.parse(row.context) as RunContext } : {}),
    ...(row.role !== null ? { role: row.role as AgentRole } : {}),
    ...(row.cycle_id !== null ? { cycleId: row.cycle_id } : {}),
  };
}

/** The key `Store.listGateDecisionsForRuns` groups one project's run under. */
export function gateDecisionRunKey(projectKey: string, runId: string): string {
  return JSON.stringify([projectKey, runId]);
}

/**
 * CR-CRU-130 §S1 — WHEN a milestone was met, from whichever spelling the
 * record carries.
 *
 * `releasedAt` is not a second date beside `deliveredAt`: it is the same date
 * under the release-only name it was born with, so a `release` written before
 * this CR — and every row the migration below reads — answers "delivered"
 * without its payload being rewritten. ONE rule, used at the insert seam, at
 * the read mapper and by the migration step, so no two of them can disagree
 * about what a row means. `null` rather than `undefined`: the callers are a
 * SQL bind and a column comparison, and NULL is what "outstanding" is stored
 * as.
 */
function deliveredAtOf(record: { deliveredAt?: number; releasedAt?: number }): number | null {
  return record.deliveredAt ?? record.releasedAt ?? null;
}

/**
 * CR-CRU-130 §S1 — the questions the two dates exist to answer, as a filter on
 * the record read `listMilestonesByType` already is: what is OUTSTANDING, and
 * what is due before or after a given instant (epoch SECONDS, the unit the
 * dates themselves use).
 *
 * Each field is OPTIONAL and independently combinable, with the type filter
 * included: "what is outstanding" is a question across types, while "which of
 * this type is outstanding" is a narrowing within one. An omitted field
 * constrains nothing — never a default, which would silently answer a
 * different question than the one asked.
 */
export interface MilestoneDateFilter {
  /** `false` → not yet met; `true` → met. Omitted → both. */
  delivered?: boolean;
  /** Due strictly BEFORE this instant. Undated records are due at no time. */
  targetBefore?: number;
  /** Due strictly AFTER this instant. Undated records are due at no time. */
  targetAfter?: number;
}

/**
 * A record table projected into the `EventRow` shape, so ONE mapper
 * (`Store.toEvent`) serves all three tables and a union stays column-
 * compatible. The run-only columns a record never carries are NULL by
 * construction rather than absent: `toEvent` distinguishes a stored NULL from
 * a missing key, and a record has no name, no summary, no tree and no run
 * lifecycle to serve.
 */
function recordProjection(
  table: "milestones" | "gates",
  kind: "milestone" | "gate",
  time = "timestamp",
): string {
  return `SELECT id, project_key, agent_id, '${kind}' AS kind, tier, NULL AS stack, NULL AS framework, codec,
                 ${time} AS timestamp, NULL AS name, NULL AS total, NULL AS passed, NULL AS failed,
                 NULL AS pending, NULL AS duration_ms, NULL AS tree, NULL AS coverage,
                 NULL AS compile, context, NULL AS action, NULL AS first_seen, payload,
                 role, role_inferred, NULL AS started_at, NULL AS runtime_ms, NULL AS status,
                 retired_at, cycle_id, NULL AS release
          FROM ${table}`;
}

/**
 * A milestone row's time, in epoch MILLISECONDS like `timestamp`: a
 * `cr-merged` landing recorded from its merge reads at its merge date
 * (`mergedAt`, epoch seconds, in the payload), every other row at the instant
 * it was stored. Read here rather than rewritten, so a landing recorded before
 * the read took it reads at its merge date without being re-recorded. Every
 * read of `MILESTONE_ROWS` orders by this projected column (SQLite resolves an
 * `ORDER BY timestamp` to the output alias); a WHERE clause names the stored
 * column, so a read that compares times there uses this expression itself.
 */
const MILESTONE_TIME = `(CASE WHEN type = 'cr-merged' AND json_type(payload, '$.mergedAt') = 'integer'
                              THEN json_extract(payload, '$.mergedAt') * 1000
                              ELSE timestamp END)`;

const MILESTONE_ROWS = recordProjection("milestones", "milestone", MILESTONE_TIME);
const GATE_ROWS = recordProjection("gates", "gate");

/**
 * CR-CRU-130 §S2 — WHEN A RELEASE RECORD IS STILL A PLAN, as a column
 * predicate, written ONCE because three reads must draw the line identically:
 * the proposals read publishes exactly these, `listReleases` publishes exactly
 * the rest, and a ship delivers exactly one of these in place. Two copies of
 * this line would drift, and the drift would be a label in both reads or in
 * neither.
 *
 * A plan is a release that DECLARED A DATE IT AIMS AT and has neither been
 * delivered nor left any evidence of shipping. All three halves are
 * load-bearing:
 *
 *   `delivered_at IS NULL` — the obvious half, and the one §S2 names: a
 *     shipped release is settled history, said by the date directly instead of
 *     by a second type name.
 *   `target_at IS NOT NULL` — the half a naive reading omits, and §S0 forbids
 *     omitting. A release recorded with NO dates at all is the pre-CR-CRU-080
 *     shape, which this project really holds and `listReleases`' own doc
 *     already accounts for: "a release recorded before §S4 carries none, so
 *     its ingest instant stands in for its ship instant". It is settled
 *     history whose ship date was never captured — NOT a plan, because nothing
 *     ever aimed it anywhere. Splitting on delivery alone would silently drop
 *     every such release out of `GET …/releases`, which is a wire change §S0
 *     forbids and a repair path (CR-CRU-081 §S3) would then be unable to find
 *     the record it exists to correct.
 *   NO PROVENANCE — "derived from delivery OR ITS EVIDENCE", and the reason
 *     the two columns are not enough. THE ABSENCE OF A DATE IS NOT THE ABSENCE
 *     OF A SHIP. A dateless ship is reachable in production, measured
 *     2026-09-13 at three layers: `emit_release_milestone` in
 *     `scripts/release.sh` then added `--released-at` only
 *     `if [ -n "$ship_date" ]` (it now refuses a dateless ship instead), and
 *     `release_ship_date` prints nothing and exits 0 whenever git cannot
 *     resolve the sha
 *     (shallow clone, unfetched tag object); all five clients declare
 *     `--released-at` optional; and the route carries `releasedAt` only when
 *     well-formed, because CR-CRU-080 §S4 deliberately left a dateless release
 *     legitimate. Were plan-hood decided by the date alone, such a ship would
 *     leave its label LIVE: `GET …/release-proposals` would keep publishing a
 *     release that has already shipped and CR-CRU-118's gate would keep
 *     admitting new CRs into it. So the EVIDENCE ends plan-hood too — a
 *     `commit`, a NON-EMPTY `crs` set or a NON-EMPTY `packages` list are facts
 *     about a shipment that happened, and none of them can be true of
 *     something still planned.
 *
 *     NON-EMPTY is load-bearing, and the array LENGTH is what is read rather
 *     than the key's presence: an EMPTY `crs` or `packages` is the ABSENCE of
 *     a shipment fact, not a quiet one, so `{targetAt, crs: []}` stays a PLAN
 *     instead of inverting into settled history on a key that says nothing.
 *     `json_array_length(payload, '$.x')` is the two-argument form on purpose
 *     — it answers 0 for an absent key, a null and a non-array alike, so a
 *     malformed payload degrades to "no evidence" rather than raising.
 *
 *     The write side (`ships`, in `recordMilestoneEvent`) is deliberately NOT
 *     spelled the same way, and that was measured rather than assumed: see it
 *     for why a literal mirror forks one record into two. What the two halves
 *     share is the OUTCOME — an empty-handed write merges onto the plan and
 *     the row this predicate still calls a plan stays one.
 *     `deliveredAt` stays honestly ABSENT in that case rather than being
 *     invented from the ingest instant: the record then says "it shipped, and
 *     when is unknown", which is exactly what is true of it.
 *
 * THE ASYMMETRY THIS LEAVES, ruled 2026-09-13 and deliberate: such a record —
 * and the pre-080 legacy release beside it — answers SETTLED to `listReleases`
 * and UNDELIVERED to `listMilestonesByType`'s `delivered` filter, which asks a
 * different question and answers it on the column alone (see that read, which
 * names this one). "Is it still a plannable plan?" and "does it carry a
 * delivered date?" are both true of it in those two senses. That is ambiguous
 * DATA, not an inconsistent model, and it is pinned in
 * `tests/unit/release-before-and-after-delivery.test.ts` so it cannot invert in
 * silence.
 *
 * Retirement is deliberately NOT part of it: a superseded plan is neither a
 * live plan nor settled history, so each read states its own `retired_at` rule
 * beside this one rather than having it decided here.
 */
const RELEASE_IS_A_PLAN =
  `delivered_at IS NULL AND target_at IS NOT NULL
   AND json_extract(payload, '$.commit') IS NULL
   AND IFNULL(json_array_length(payload, '$.crs'), 0) = 0
   AND IFNULL(json_array_length(payload, '$.packages'), 0) = 0`;

/** One record the migration looked at, and what became of it. */
export interface MilestoneRecordMigrationEntry {
  /** The event id it came from — a record KEEPS its identity across the move. */
  readonly id: string;
  readonly kind: "milestone" | "gate";
  /** The milestone type; absent for a gate. */
  readonly type?: string;
  readonly result: "moved" | "already-present";
}

/** A record this migration can PROVE is missing, and why it can prove it. */
export interface MilestoneRecordLoss {
  /** The record kind that is gone, e.g. `cr-merged`. */
  readonly what: string;
  /** The cr id / label that is gone. */
  readonly id: string;
  /** The SURVIVING evidence that names it — what makes this a loss, not a guess. */
  readonly reason: string;
}

export interface MilestoneRecordMigrationReport {
  readonly entries: readonly MilestoneRecordMigrationEntry[];
  readonly tally: { moved: number; alreadyPresent: number; unrecoverable: number };
  readonly unrecoverable: readonly MilestoneRecordLoss[];
}

/** A pre-129 milestone/gate row, as history left it in `events`. */
interface LegacyRecordRow {
  id: string;
  project_key: string;
  agent_id: string;
  kind: string;
  tier: string;
  timestamp: number;
  payload: string | null;
  codec?: string | null;
  context?: string | null;
  role?: string | null;
  role_inferred?: number | null;
  retired_at?: number | null;
  cycle_id?: number | null;
}

function payloadField(payload: string | null, key: string): string | null {
  if (payload === null) return null;
  const parsed = JSON.parse(payload) as Record<string, unknown>;
  const value = parsed[key];
  return typeof value === "string" ? value : null;
}

/**
 * CR-CRU-129 §S1 — MOVE every milestone and gate row out of `events` into the
 * table it should always have had, and report what became of each one.
 *
 * A separate exported function rather than the chain step's body, because a
 * step's `apply(db): void` can report neither a per-record result nor a tally,
 * and the AC requires both.
 *
 * MOVE, never copy: a moved row is DELETEd from `events` in the same
 * transaction that inserts it, so nothing is left behind to be evicted later
 * or read twice. IDEMPOTENT: a second run finds no candidates, writes nothing
 * and reports `moved: 0`; a row already present at the destination (a half-
 * applied first run) is reported `already-present` and still leaves `events`.
 *
 * What is already EVICTED cannot be recovered — the CR says so. What this
 * refuses to do is report success over the survivors: a surviving `release`
 * names the crs it shipped, and a named cr with no surviving `cr-merged`
 * record is landing evidence that was evicted. That is MEASURED from the data
 * in hand, so a complete store reports nothing at all.
 */
export function migrateMilestoneRecords(db: Database): MilestoneRecordMigrationReport {
  createRecordTables(db);
  const entries: MilestoneRecordMigrationEntry[] = [];
  let moved = 0;
  let alreadyPresent = 0;

  if (tableExists(db, "events")) {
    const rows = db
      .query<LegacyRecordRow, []>(
        `SELECT * FROM events WHERE kind IN ('milestone', 'gate')
          ORDER BY timestamp ASC, rowid ASC`,
      )
      .all();
    const heldMilestone = db.query<{ n: number }, [string]>(
      `SELECT COUNT(*) AS n FROM milestones WHERE id = ?`,
    );
    const heldGate = db.query<{ n: number }, [string]>(
      `SELECT COUNT(*) AS n FROM gates WHERE id = ?`,
    );
    const insertMilestone = db.query(
      `INSERT INTO milestones (id, project_key, agent_id, tier, codec, timestamp, type, label,
         payload, context, role, role_inferred, retired_at, cycle_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertGate = db.query(
      `INSERT INTO gates (id, project_key, agent_id, tier, codec, timestamp, version,
         payload, context, role, role_inferred, retired_at, cycle_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const drop = db.query(`DELETE FROM events WHERE id = ?`);
    // A moved row leaves no run detail behind. The tables exist only once the
    // store reaches the version that creates them, which is after this step.
    const dropDetail = RUN_DETAIL_TABLES.filter((table) => tableExists(db, table)).map((table) =>
      db.query(`DELETE FROM ${table} WHERE event_id = ?`),
    );

    writeTransaction(db, () => {
      for (const row of rows) {
        const isGate = row.kind === "gate";
        const held = (isGate ? heldGate : heldMilestone).get(row.id)!.n > 0;
        const type = isGate ? null : payloadField(row.payload, "type");
        if (!held) {
          if (isGate) {
            insertGate.run(
              row.id,
              row.project_key,
              row.agent_id,
              row.tier,
              row.codec ?? null,
              row.timestamp,
              payloadField(row.payload, "version"),
              row.payload,
              row.context ?? null,
              row.role ?? null,
              row.role_inferred ?? null,
              row.retired_at ?? null,
              row.cycle_id ?? null,
            );
          } else {
            insertMilestone.run(
              row.id,
              row.project_key,
              row.agent_id,
              row.tier,
              row.codec ?? null,
              row.timestamp,
              type,
              payloadField(row.payload, "label"),
              row.payload,
              row.context ?? null,
              row.role ?? null,
              row.role_inferred ?? null,
              row.retired_at ?? null,
              row.cycle_id ?? null,
            );
          }
        }
        for (const statement of dropDetail) statement.run(row.id);
        drop.run(row.id);
        if (held) alreadyPresent += 1;
        else moved += 1;
        entries.push({
          id: row.id,
          kind: isGate ? "gate" : "milestone",
          ...(type !== null ? { type } : {}),
          result: held ? "already-present" : "moved",
        });
      }
    })();
  }

  const unrecoverable = measureEvictedMergeEvidence(db);
  if (unrecoverable.length > 0) {
    console.error(
      `[crucible] CR-CRU-129 migration: ${unrecoverable.length} cr-merged record(s) named by a ` +
        `surviving release are NOT in this store — their landing evidence was evicted before the ` +
        `move and cannot be recovered from it: ${unrecoverable.map((loss) => loss.id).join(", ")}`,
    );
  }
  return {
    entries,
    tally: { moved, alreadyPresent, unrecoverable: unrecoverable.length },
    unrecoverable,
  };
}

/**
 * The evidence-driven half of the report: every cr a surviving `release`
 * record names that has NO surviving `cr-merged` record. Read from the
 * DESTINATION, so it covers rows a previous run already moved, and reported
 * once per cr (the first release that names it is the one that proves it).
 *
 * PER PROJECT, like every other read in this store. A board holds many
 * projects, and unscoped these two scans answer across all of them: another
 * project's `cr-merged` record would mask a genuine loss, and a loss's
 * `reason` could name a release the project never shipped. So the surviving
 * evidence is keyed by project and a release is only ever measured against
 * its OWN, and `seen` is keyed the same way — the same cr id in two projects
 * is two records, not one already reported.
 */
function measureEvictedMergeEvidence(db: Database): MilestoneRecordLoss[] {
  const merged = new Map<string, Set<string>>();
  for (const row of db
    .query<{ project_key: string; label: string | null }, []>(
      `SELECT project_key, label FROM milestones WHERE type = 'cr-merged'`,
    )
    .all()) {
    if (row.label === null) continue;
    let held = merged.get(row.project_key);
    if (held === undefined) merged.set(row.project_key, (held = new Set<string>()));
    held.add(row.label);
  }
  const losses: MilestoneRecordLoss[] = [];
  const seen = new Set<string>();
  for (const row of db
    .query<
      { id: string; project_key: string; label: string | null; payload: string | null },
      []
    >(
      `SELECT id, project_key, label, payload FROM milestones WHERE type = 'release'
        ORDER BY timestamp ASC, rowid ASC`,
    )
    .all()) {
    if (row.payload === null) continue;
    const crs = (JSON.parse(row.payload) as { crs?: unknown }).crs;
    if (!Array.isArray(crs)) continue;
    const mergedHere = merged.get(row.project_key);
    for (const cr of crs) {
      if (typeof cr !== "string" || mergedHere?.has(cr) === true) continue;
      const key = `${row.project_key}\u0000${cr}`;
      if (seen.has(key)) continue;
      seen.add(key);
      losses.push({
        what: "cr-merged",
        id: cr,
        reason:
          `release ${row.label ?? "(unlabelled)"} (${row.id}) still names it in its own crs, ` +
          `so it landed — but no cr-merged record for it survives in this store, which means ` +
          `that record was EVICTED rather than never written`,
      });
    }
  }
  return losses;
}

/**
 * CR-CRU-130 §S2 — collapse the two-type release model into ONE record per
 * (project, label): the body of the 12→13 step below.
 *
 * THE RULE, and it invents nothing:
 *
 *   DELIVERED is whatever the `release` row already said — the `delivered_at`
 *     §S1's step derived from `deliveredAt`/`releasedAt`. A label with no
 *     release row is OUTSTANDING and stays so.
 *   THE TARGET is the LIVE proposal's; failing that the NEWEST superseded or
 *     consumed one's; failing that whatever the release itself declared. A
 *     label that never declared a target keeps none — a 0 here would read as
 *     "due in 1970" on every surface that renders a date.
 *
 * WHY THE RULE IS WRITTEN THIS WAY, measured on the live store 2026-09-13: it
 * holds `0.2.0`/`0.3.0` as proposals matching NO release, and `0.1.0`-`0.1.3`
 * as releases with no proposal left. So the two shapes a careless step would
 * assume — "every proposal has a release" and "every release once had a
 * proposal" — are the two shapes this project's own data does NOT have. A join
 * drops the first pair; an assumed proposal fabricates a target for the four.
 *
 * WHAT IS DELETED, and why that is not a loss. A proposal a release CONSUMED,
 * or one a REVISION superseded, is not a second milestone: it is an earlier
 * point in the surviving record's life, and §S2 says a label holds ONE. Its
 * one irreplaceable fact — the target it declared — is carried onto the
 * survivor by the rule above BEFORE its row goes, which is what makes the
 * collapse lossless. Leaving the rows standing would republish the ghost pair
 * this CR exists to remove.
 *
 * IDEMPOTENT by its own subject: it reads the rows still carrying the retired
 * type, and after one pass there are none, so a re-run writes nothing at all.
 */
function unifyReleaseRecords(db: Database): void {
  // Both representations are matched, because a board may hold either: the
  // `type` COLUMN CR-CRU-129 derived, and the payload blob it derived it from.
  const KIND = `COALESCE(type, json_extract(payload, '$.type'))`;
  const proposals = db
    .query<ProposalRow, []>(
      `SELECT id, project_key, label, retired_at,
              json_extract(payload, '$.targetAt') AS target_at
         FROM milestones WHERE ${KIND} = 'release-proposal' AND label IS NOT NULL
        ORDER BY timestamp DESC, rowid DESC`,
    )
    .all();
  if (proposals.length === 0) return;
  const byLabel = new Map<string, ProposalRow[]>();
  for (const row of proposals) {
    const groupKey = `${row.project_key}\u0000${row.label ?? ""}`;
    byLabel.set(groupKey, [...(byLabel.get(groupKey) ?? []), row]);
  }
  // The release the label already has, if any: the OLDEST, which is the record
  // its history belongs to. A label holding two release rows is a pre-existing
  // duplicate this step must not resolve by guessing — it carries the target
  // onto one and leaves both standing, so the duplication stays visible
  // instead of being silently halved.
  const releaseFor = db.query<{ id: string }, [string, string]>(
    `SELECT id FROM milestones
      WHERE project_key = ? AND label = ? AND ${KIND} = 'release'
      ORDER BY timestamp ASC, rowid ASC LIMIT 1`,
  );
  const carryTarget = db.query(
    `UPDATE milestones SET target_at = ?, payload = json_set(payload, '$.targetAt', ?)
      WHERE id = ?`,
  );
  const promote = db.query(
    `UPDATE milestones
        SET type = 'release', payload = json_set(payload, '$.type', 'release'),
            retired_at = NULL, target_at = ?
      WHERE id = ?`,
  );
  const drop = db.query(`DELETE FROM milestones WHERE id = ?`);
  writeTransaction(db, () => {
    for (const [groupKey, members] of byLabel) {
      const [projectKey, label] = groupKey.split("\u0000") as [string, string];
      // The LIVE proposal's target, else the newest one's — the rows arrive
      // newest-first, so the first of each is the one the rule names.
      const survivor = members.find((row) => row.retired_at === null) ?? members[0]!;
      const release = releaseFor.get(projectKey, label);
      if (release === null) {
        // OUTSTANDING: the plan becomes the undelivered release it always was.
        promote.run(survivor.target_at, survivor.id);
      } else if (survivor.target_at !== null) {
        // CONSUMED: the release keeps everything it holds and gains the target
        // the plan declared. A plan that declared none leaves the release's
        // own target, or its absence, exactly as it stands.
        carryTarget.run(survivor.target_at, survivor.target_at, release.id);
      }
      for (const row of members) {
        if (release !== null || row.id !== survivor.id) drop.run(row.id);
      }
    }
  })();
}

/** One `release-proposal` row as CR-CRU-130 §S2's step reads it. */
interface ProposalRow {
  id: string;
  project_key: string;
  label: string | null;
  retired_at: number | null;
  target_at: number | null;
}

type MigrationBody = Omit<MigrationStep, "from" | "to">;

/**
 * CR-CRU-165 §G6 — the columns a recorded plan change and an abort are stored
 * in, each with its literal additive DDL (an allowlist: nothing is
 * interpolated into SQL). The base DDL in `createBaseTables` carries the same
 * columns for a store created fresh.
 */
const CHANGE_RECORD_COLUMNS: ReadonlyArray<{ table: string; column: string; ddl: string }> = [
  { table: "plan_cycles", column: "change_reason", ddl: "ALTER TABLE plan_cycles ADD COLUMN change_reason TEXT" },
  { table: "plan_cycles", column: "change_cause", ddl: "ALTER TABLE plan_cycles ADD COLUMN change_cause TEXT" },
  { table: "plan_cycles", column: "change_spec_ref", ddl: "ALTER TABLE plan_cycles ADD COLUMN change_spec_ref TEXT" },
  { table: "plan_cycles", column: "change_kind", ddl: "ALTER TABLE plan_cycles ADD COLUMN change_kind TEXT" },
  { table: "plans", column: "abort_reason", ddl: "ALTER TABLE plans ADD COLUMN abort_reason TEXT" },
  { table: "plans", column: "abort_cause", ddl: "ALTER TABLE plans ADD COLUMN abort_cause TEXT" },
  { table: "plans", column: "abort_spec_ref", ddl: "ALTER TABLE plans ADD COLUMN abort_spec_ref TEXT" },
];

// A step whose table does not exist yet has NOTHING to retrofit: the base
// `CREATE TABLE IF NOT EXISTS` pass writes every table in its CURRENT shape,
// which is precisely why the pre-071 retrofits only ever fired for tables an
// older binary had already created.
const MIGRATION_BODIES: readonly MigrationBody[] = [
  {
    description:
      "events: CR-011 action/first_seen, CR-013 payload, CR-059 phase->role RENAME, CR-057 role columns + §S4 labeled backfill",
    apply(db) {
      if (!tableExists(db, "events")) return;
      // CR-CRU-011 §S1 — additive columns for lifecycle events; pre-011 db
      // files lack them (CREATE TABLE IF NOT EXISTS never retrofits columns).
      const eventCols = columnsOf(db, "events");
      if (!eventCols.has("action")) {
        db.exec(`ALTER TABLE events ADD COLUMN action TEXT`);
      }
      if (!eventCols.has("first_seen")) {
        db.exec(`ALTER TABLE events ADD COLUMN first_seen INTEGER`);
      }
      // CR-CRU-013 §S1+§S4b — additive generic payload column for gate/milestone
      // kind-specific fields; pre-013 db files lack it (same PRAGMA-checked
      // retrofit pattern as action/first_seen above).
      if (!eventCols.has("payload")) {
        db.exec(`ALTER TABLE events ADD COLUMN payload TEXT`);
      }
      // CR-CRU-059 §S0 — RENAME, never re-create. Every db written before that
      // CR carries the declared-role classification under the OLD column names
      // `phase`/`phase_inferred` — including CR-CRU-057's backfill (299 of 338
      // events on the live dog-food db). Adding fresh `role` columns and
      // leaving the old ones behind would silently orphan all of it, so the
      // columns are RENAMED IN PLACE (sqlite 3.25+), which moves every value
      // untouched. 🚨 BEFORE the additive add below, and the snapshot is
      // mutated so that add sees the renamed column, not a stale absence.
      if (eventCols.has("phase") && !eventCols.has("role")) {
        db.exec(`ALTER TABLE events RENAME COLUMN phase TO role`);
        eventCols.delete("phase");
        eventCols.add("role");
      }
      if (eventCols.has("phase_inferred") && !eventCols.has("role_inferred")) {
        db.exec(`ALTER TABLE events RENAME COLUMN phase_inferred TO role_inferred`);
        eventCols.delete("phase_inferred");
        eventCols.add("role_inferred");
      }
      // CR-CRU-057 §S1 — additive declared-role columns; pre-057 db files lack
      // them. The ALTER itself back-fills nothing — every historical row starts
      // NULL; §S4's labeled backfill below then classifies the subset whose id
      // suffix parses.
      if (!eventCols.has("role")) {
        db.exec(`ALTER TABLE events ADD COLUMN role TEXT`);
      }
      if (!eventCols.has("role_inferred")) {
        db.exec(`ALTER TABLE events ADD COLUMN role_inferred INTEGER`);
      }
      backfillInferredEventRoles(db);
    },
    satisfiedBy(db) {
      if (!tableExists(db, "events")) return true;
      const cols = columnsOf(db, "events");
      return (
        cols.has("action") &&
        cols.has("first_seen") &&
        cols.has("payload") &&
        cols.has("role") &&
        cols.has("role_inferred") &&
        !cols.has("phase") &&
        !cols.has("phase_inferred") &&
        // The §S4 data half of this version, not just its columns.
        pendingInferredEventRoles(db).length === 0
      );
    },
  },
  {
    description:
      "plan_cycles: CR-011 activated_at/done_at, CR-023 active_ms_accumulated, CR-024 seq + order-preserving backfill",
    apply(db) {
      if (!tableExists(db, "plan_cycles")) return;
      // CR-CRU-011 §S0b — additive cycle-timestamp columns; pre-C4 db files
      // lack them (same PRAGMA-checked retrofit pattern as events above).
      const cycleCols = columnsOf(db, "plan_cycles");
      if (!cycleCols.has("activated_at")) {
        db.exec(`ALTER TABLE plan_cycles ADD COLUMN activated_at INTEGER`);
      }
      if (!cycleCols.has("done_at")) {
        db.exec(`ALTER TABLE plan_cycles ADD COLUMN done_at INTEGER`);
      }
      // CR-CRU-023 §S3 (a) — additive accumulated-attention column; pre-023
      // db files lack it (same PRAGMA-checked retrofit pattern as above).
      if (!cycleCols.has("active_ms_accumulated")) {
        db.exec(`ALTER TABLE plan_cycles ADD COLUMN active_ms_accumulated INTEGER`);
      }
      // CR-CRU-024 §S3.1 — additive display-order column; pre-024 db files lack
      // it. Order-preserving backfill: seq = cycle_id for existing rows so
      // pre-insert-before plans keep their historical (cycle_id-ascending)
      // display order unchanged. Same version as the ALTER, so no store can
      // stop between the column and the values it needs.
      if (!cycleCols.has("seq")) {
        db.exec(`ALTER TABLE plan_cycles ADD COLUMN seq REAL`);
        db.exec(`UPDATE plan_cycles SET seq = cycle_id WHERE seq IS NULL`);
      }
    },
    satisfiedBy(db) {
      if (!tableExists(db, "plan_cycles")) return true;
      const cols = columnsOf(db, "plan_cycles");
      return (
        cols.has("activated_at") &&
        cols.has("done_at") &&
        cols.has("active_ms_accumulated") &&
        cols.has("seq")
      );
    },
  },
  {
    description: "plans: CR-021 §S6.11 title, CR-021 §S6 re-baseline orchestrator",
    apply(db) {
      if (!tableExists(db, "plans")) return;
      // CR-CRU-021 §S6.11 — additive plan title column; pre-021 db files lack
      // it (same PRAGMA-checked retrofit pattern as events/plan_cycles above).
      const planCols = columnsOf(db, "plans");
      if (!planCols.has("title")) {
        db.exec(`ALTER TABLE plans ADD COLUMN title TEXT`);
      }
      // CR-CRU-021 §S6 re-baseline (cycle 19) — additive plan orchestrator
      // column; pre-cycle-19 db files lack it (same PRAGMA-checked pattern).
      if (!planCols.has("orchestrator")) {
        db.exec(`ALTER TABLE plans ADD COLUMN orchestrator TEXT`);
      }
    },
    satisfiedBy(db) {
      if (!tableExists(db, "plans")) return true;
      const cols = columnsOf(db, "plans");
      return cols.has("title") && cols.has("orchestrator");
    },
  },
  {
    description: "projects: CR-012 §S1b archived_at, CR-008 §S4 allow_run_deletion",
    apply(db) {
      if (!tableExists(db, "projects")) return;
      // CR-CRU-012 §S1b — additive archive-timestamp column; pre-012 db files
      // lack it (same PRAGMA-checked retrofit pattern as above).
      const projectCols = columnsOf(db, "projects");
      if (!projectCols.has("archived_at")) {
        db.exec(`ALTER TABLE projects ADD COLUMN archived_at INTEGER`);
      }
      // CR-CRU-008 §S4 — additive guarded-deletion config column; pre-008 db
      // files lack it (same PRAGMA-checked retrofit pattern as above).
      if (!projectCols.has("allow_run_deletion")) {
        db.exec(`ALTER TABLE projects ADD COLUMN allow_run_deletion INTEGER`);
      }
    },
    satisfiedBy(db) {
      if (!tableExists(db, "projects")) return true;
      const cols = columnsOf(db, "projects");
      return cols.has("archived_at") && cols.has("allow_run_deletion");
    },
  },
  {
    description: "agents: CR-059 phase->role RENAME, CR-044 role, CR-056 bound_cycle_id",
    apply(db) {
      if (!tableExists(db, "agents")) return;
      const agentCols = columnsOf(db, "agents");
      // CR-CRU-059 §S0 — same RENAME-don't-re-create rule as events above: a
      // pre-059 db stores the declared role under `agents.phase`, and that
      // value is the agent's live classification. Rename it in place, then the
      // additive guard below sees `role` and does nothing.
      if (agentCols.has("phase") && !agentCols.has("role")) {
        db.exec(`ALTER TABLE agents RENAME COLUMN phase TO role`);
        agentCols.delete("phase");
        agentCols.add("role");
      }
      // CR-CRU-044 §S1(d) — additive declared-role column; pre-044 db files
      // lack it. No back-fill: historical rows keep a NULL role and read back
      // as absent.
      if (!agentCols.has("role")) {
        db.exec(`ALTER TABLE agents ADD COLUMN role TEXT`);
      }
      // CR-CRU-056 §S1 — additive cycle-binding column; pre-056 db files lack
      // it. No back-fill: historical rows keep a NULL binding.
      if (!agentCols.has("bound_cycle_id")) {
        db.exec(`ALTER TABLE agents ADD COLUMN bound_cycle_id INTEGER`);
      }
    },
    satisfiedBy(db) {
      if (!tableExists(db, "agents")) return true;
      const cols = columnsOf(db, "agents");
      return cols.has("role") && cols.has("bound_cycle_id") && !cols.has("phase");
    },
  },
  {
    description:
      "events: CR-017 §S0 run lifecycle — started_at / runtime_ms / status (RUN status, not a plan's)",
    apply(db) {
      if (!tableExists(db, "events")) return;
      // CR-CRU-017 §S0 — additive RUN-lifecycle columns; pre-017 db files lack
      // them. Purely structural: history is NOT retrofitted (the CR's non-goal),
      // so every existing row reads NULL for all three and keeps its
      // tool-reported duration_ms untouched.
      const eventCols = columnsOf(db, "events");
      if (!eventCols.has("started_at")) {
        db.exec(`ALTER TABLE events ADD COLUMN started_at INTEGER`);
      }
      if (!eventCols.has("runtime_ms")) {
        db.exec(`ALTER TABLE events ADD COLUMN runtime_ms INTEGER`);
      }
      if (!eventCols.has("status")) {
        db.exec(`ALTER TABLE events ADD COLUMN status TEXT`);
      }
    },
    satisfiedBy(db) {
      if (!tableExists(db, "events")) return true;
      const cols = columnsOf(db, "events");
      return cols.has("started_at") && cols.has("runtime_ms") && cols.has("status");
    },
  },
  {
    description:
      "events: CR-073 §S1 retired_at — release-retirement marker + one-time stamp of pre-column gates",
    apply(db) {
      if (!tableExists(db, "events")) return;
      // CR-CRU-073 §S1 — additive nullable marker; pre-073 db files lack it
      // (same PRAGMA-checked retrofit pattern as the columns above).
      const eventCols = columnsOf(db, "events");
      if (!eventCols.has("retired_at")) {
        db.exec(`ALTER TABLE events ADD COLUMN retired_at INTEGER`);
      }
      // The SAME step retires every gate that predates the column (the
      // versionless strays): a gate written before the marker existed can
      // never gain one from a future release (its version was never stored),
      // so it is stamped once here. Idempotent (only NULL rows) and lossless
      // (an UPDATE, never an insert/delete).
      db.query(`UPDATE events SET retired_at = ? WHERE kind = 'gate' AND retired_at IS NULL`).run(
        Date.now(),
      );
    },
    satisfiedBy(db) {
      if (!tableExists(db, "events")) return true;
      const cols = columnsOf(db, "events");
      if (!cols.has("retired_at")) return false;
      // The data half: no pre-column (live) gate may remain once this step ran.
      const pending = db
        .query<{ n: number }, []>(
          `SELECT COUNT(*) AS n FROM events WHERE kind = 'gate' AND retired_at IS NULL`,
        )
        .get()!.n;
      return pending === 0;
    },
  },
  {
    description:
      "queue_entries: CR-091 §S2 declared roadmap registration — release / track / lifecycle_json",
    apply(db) {
      if (!tableExists(db, "queue_entries")) return;
      // CR-CRU-091 §S2 — three additive NULLABLE columns; a db written by a
      // pre-091 build lacks them (same PRAGMA-checked retrofit pattern as
      // every additive step above). Purely structural: an existing row keeps
      // every value it had and declares NOTHING, which is the truth — nothing
      // is back-filled or guessed from the wave it happens to sit in.
      const queueCols = columnsOf(db, "queue_entries");
      if (!queueCols.has("release")) {
        db.exec(`ALTER TABLE queue_entries ADD COLUMN release TEXT`);
      }
      if (!queueCols.has("track")) {
        db.exec(`ALTER TABLE queue_entries ADD COLUMN track TEXT`);
      }
      if (!queueCols.has("lifecycle_json")) {
        db.exec(`ALTER TABLE queue_entries ADD COLUMN lifecycle_json TEXT`);
      }
    },
    satisfiedBy(db) {
      if (!tableExists(db, "queue_entries")) return true;
      const cols = columnsOf(db, "queue_entries");
      return cols.has("release") && cols.has("track") && cols.has("lifecycle_json");
    },
  },
  {
    description: "events: CR-094 §S1 cycle_id — the run's cycle binding, as a column",
    apply(db) {
      if (!tableExists(db, "events")) return;
      // CR-CRU-094 §S1 — ONE additive NULLABLE column, same PRAGMA-checked
      // retrofit pattern as every step above, so a re-run is a no-op. An
      // ALTER on purpose: it rewrites no row, so every table's count is
      // identical before and after (AC2). History is left NULL — a pre-094
      // row has no binding to recover and inventing one fabricates a record
      // (spec Non-goals), and `context.cycleId` stays exactly as written for
      // the four consumers that read it (AC3).
      const eventCols = columnsOf(db, "events");
      if (!eventCols.has("cycle_id")) {
        db.exec(`ALTER TABLE events ADD COLUMN cycle_id INTEGER`);
      }
    },
    satisfiedBy(db) {
      if (!tableExists(db, "events")) return true;
      return columnsOf(db, "events").has("cycle_id");
    },
  },
  {
    description:
      "events: CR-126 §S1b cycle_id backfill — history's binding, derived from context.cycleId",
    apply(db) {
      if (!tableExists(db, "events")) return;
      const eventCols = columnsOf(db, "events");
      if (!eventCols.has("cycle_id") || !eventCols.has("context")) return;
      // CR-CRU-126 §S1b — CR-CRU-094 added the column and left history NULL, so
      // §S1's indexed `cycle_id` filter silently drops those rows out of their
      // own plan's commit boundary. This is not fabrication: it is the rule
      // `insertEvent` already applies (`context?.cycleId ?? cycleId ?? null`),
      // applied retroactively to the rows that predate it.
      //
      // An UPDATE, never an insert/delete/rebuild, so every table's count and
      // every event id is identical before and after. IDEMPOTENT by the
      // `cycle_id IS NULL` predicate alone: a row a previous pass bound is no
      // longer NULL, so a re-run cannot re-derive it (the CR-073 step above
      // backfills on exactly this shape).
      //
      // NO CAST, on purpose. `json_extract` preserves the JSON type, so a
      // non-numeric `cycleId` comes back as TEXT, and SQLite's INTEGER affinity
      // converts text only when it is a well-formed integer literal — anything
      // else is stored as it stands. `CAST(... AS INTEGER)` would instead turn
      // such a row into cycle 0 and hand it to whichever plan owns cycle 0.
      db.exec(
        `UPDATE events SET cycle_id = json_extract(context, '$.cycleId') WHERE cycle_id IS NULL`,
      );
    },
    satisfiedBy(db) {
      if (!tableExists(db, "events")) return true;
      const cols = columnsOf(db, "events");
      if (!cols.has("cycle_id") || !cols.has("context")) return false;
      // The data half, as CR-073's step does it: no row may still be owed a
      // binding its own blob already carries.
      const owed = db
        .query<{ n: number }, []>(
          `SELECT COUNT(*) AS n FROM events
            WHERE cycle_id IS NULL AND json_extract(context, '$.cycleId') IS NOT NULL`,
        )
        .get()!.n;
      return owed === 0;
    },
  },
  {
    description:
      "milestones + gates: CR-129 §S1 — milestone and gate rows MOVE out of the capped `events` buffer into record tables of their own",
    apply(db) {
      // The move happens on an ORDINARY BOOT: every existing board is carrying
      // its records in the ring buffer right now, and a reporting function
      // nothing calls would leave them there. The report is discarded here
      // because a step returns nothing — `migrateMilestoneRecords` is exported
      // for the caller that wants it, and names any evicted merge evidence on
      // stderr either way.
      migrateMilestoneRecords(db);
    },
    satisfiedBy(db) {
      if (!tableExists(db, "milestones") || !tableExists(db, "gates")) return false;
      if (!tableExists(db, "events")) return true;
      // The data half, as the CR-073 and CR-126 steps do it: no record may
      // still be sitting in the buffer this step exists to empty.
      const pending = db
        .query<{ n: number }, []>(
          `SELECT COUNT(*) AS n FROM events WHERE kind IN ('milestone', 'gate')`,
        )
        .get()!.n;
      return pending === 0;
    },
  },
  {
    description:
      "milestones: CR-130 §S1 — a milestone's dates become columns, DERIVED from the payload it already carries: `targetAt` when it is due, `deliveredAt` (or `releasedAt`, the same date under its old name) when it was met",
    apply(db) {
      if (!tableExists(db, "milestones")) return;
      // The columns first — a board whose record table predates this CR has
      // neither, while one whose table was CREATED by the step above already
      // has both from the current DDL. Either way the DERIVATION below runs:
      // adding a column leaves every existing row NULL, which is the state
      // this step exists to correct.
      const present = columnsOf(db, "milestones");
      if (!present.has("target_at")) db.exec(`ALTER TABLE milestones ADD COLUMN target_at INTEGER`);
      if (!present.has("delivered_at")) {
        db.exec(`ALTER TABLE milestones ADD COLUMN delivered_at INTEGER`);
      }
      // DERIVED, never invented: the two UPDATEs read the row's own payload
      // and write nothing where it says nothing, so a release aimed at no
      // declared target and a `cr-merged` row keep NULL in both columns rather
      // than a 0 that would read as "due in 1970" on every surface.
      //
      // An UPDATE of two columns and nothing else — no insert, no delete, no
      // table rebuild — so every row's id, timestamp, identity columns and
      // payload BLOB are byte-identical afterwards. That is the only form of
      // "nothing was lost" that can be asserted rather than eyeballed, and the
      // CR's Risk section demands it: this history was already lost once.
      //
      // IDEMPOTENT by the `IS NULL` predicate alone, exactly as the CR-073 and
      // CR-126 backfills above: a row a previous pass derived is no longer
      // NULL, so a re-run cannot re-derive it.
      //
      // NO CAST, for the reason the CR-126 step states: `json_extract`
      // preserves the JSON type, and SQLite's INTEGER affinity converts text
      // only when it is a well-formed integer literal, where `CAST` would turn
      // anything else into 0 — the one value these columns must never hold.
      db.exec(
        `UPDATE milestones SET target_at = json_extract(payload, '$.targetAt')
          WHERE target_at IS NULL AND json_extract(payload, '$.targetAt') IS NOT NULL`,
      );
      db.exec(
        `UPDATE milestones
            SET delivered_at = COALESCE(json_extract(payload, '$.deliveredAt'),
                                        json_extract(payload, '$.releasedAt'))
          WHERE delivered_at IS NULL
            AND COALESCE(json_extract(payload, '$.deliveredAt'),
                         json_extract(payload, '$.releasedAt')) IS NOT NULL`,
      );
    },
    satisfiedBy(db) {
      if (!tableExists(db, "milestones")) return false;
      const cols = columnsOf(db, "milestones");
      if (!cols.has("target_at") || !cols.has("delivered_at")) return false;
      // The data half, as the CR-073, CR-126 and CR-129 steps do it: no record
      // may still be owed a date its own blob already carries.
      const owed = db
        .query<{ n: number }, []>(
          `SELECT COUNT(*) AS n FROM milestones
            WHERE (target_at IS NULL AND json_extract(payload, '$.targetAt') IS NOT NULL)
               OR (delivered_at IS NULL
                   AND COALESCE(json_extract(payload, '$.deliveredAt'),
                                json_extract(payload, '$.releasedAt')) IS NOT NULL)`,
        )
        .get()!.n;
      return owed === 0;
    },
  },
  {
    description:
      "milestones: CR-130 §S2 — a release is ONE record before and after delivery: every `release-proposal` becomes the UNDELIVERED half of the `release` it names, and one a shipped release already consumed becomes that release's declared target rather than a second row",
    apply(db) {
      if (!tableExists(db, "milestones")) return;
      const cols = columnsOf(db, "milestones");
      if (!cols.has("target_at") || !cols.has("delivered_at")) return;
      unifyReleaseRecords(db);
    },
    satisfiedBy(db) {
      if (!tableExists(db, "milestones")) return false;
      // The data half, as every backfill above states it: the retired type may
      // survive in NEITHER representation — not the `type` column CR-CRU-129
      // derived, and not the payload blob it was derived FROM. A step that
      // rewrote only the column would leave the board's own record saying
      // `release-proposal` to anything that reads the blob.
      const owed = db
        .query<{ n: number }, []>(
          `SELECT COUNT(*) AS n FROM milestones
            WHERE type = 'release-proposal'
               OR json_extract(payload, '$.type') = 'release-proposal'`,
        )
        .get()!.n;
      return owed === 0;
    },
  },
  {
    description:
      "plan_cycles + plans: CR-165 §S1/§S2/§S2b — a recorded plan change (insert, rename, non-fix append, skip) carries its reason, cause and spec reference and its kind on the cycle; an abort carries its reason, cause and spec reference on the plan. History is never back-filled",
    apply(db) {
      // Additive columns only, NULL on every row already stored: the skips and
      // aborts made before this CR recorded no reason, and §S3 shows them as
      // unrecorded rather than inventing one. No UPDATE, so every existing
      // row's original fields are byte-identical afterwards.
      for (const { table, column, ddl } of CHANGE_RECORD_COLUMNS) {
        if (tableExists(db, table) && !columnsOf(db, table).has(column)) db.exec(ddl);
      }
    },
    satisfiedBy(db) {
      // A table the store never had is created later in its CURRENT shape.
      return CHANGE_RECORD_COLUMNS.every(
        ({ table, column }) => !tableExists(db, table) || columnsOf(db, table).has(column),
      );
    },
  },
  {
    description:
      "gate_decisions: CR-162 §G4 — a gate decision is its own record, keyed by the no-mistakes run id. A new table only: no gate decided before this CR is back-filled",
    apply(db) {
      // A CREATE and nothing else: the decisions taken before this CR were
      // never seen by the board, so there is nothing to derive and every
      // existing row is byte-identical afterwards.
      createGateDecisionsTable(db);
    },
    satisfiedBy(db) {
      return tableExists(db, "gate_decisions");
    },
  },
  {
    description:
      "run detail as native rows: a run's suites, cases, raw output, compile report and diagnostics get tables of their own. A CREATE only: existing rows keep their legacy columns until they are moved",
    apply(db) {
      // Storage only. A row already stored keeps its tree, compile and raw in
      // the legacy columns, and every read falls back to them, so nothing is
      // moved or rewritten here and every existing row is byte-identical.
      createRunDetailTables(db);
    },
    satisfiedBy(db) {
      // The tables this step created, named here: a detail table added since
      // is the base pass's, and its absence leaves this step done.
      return [
        "run_case_steps",
        "run_cases",
        "run_suites",
        "run_diagnostics",
        "run_compiles",
        "run_details",
      ].every((table) => tableExists(db, table));
    },
  },
  {
    description:
      "run detail as native rows: every run's tree, raw output and compile report moves out of the legacy events.tree / payload.raw / events.compile columns into the detail tables, and those columns are emptied. The store is compacted afterwards",
    apply(db) {
      // A store with no events table has no run to move; the table is created
      // later in its CURRENT shape.
      if (!tableExists(db, "events")) return;
      moveLegacyRunDetail(db);
    },
    satisfiedBy(db) {
      return (
        !tableExists(db, "events") ||
        db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM events WHERE ${HOLDS_LEGACY_RUN_DETAIL}`).get()!
          .n === 0
      );
    },
    compactsAfter: true,
  },
  {
    description:
      "events + runs: a release's verification run is filed under the release — a nullable `release` column on the run's event and on its open run row, and an index on (project_key, release, timestamp). Existing rows carry no release",
    apply(db) {
      // Additive ALTERs and nothing else, so every existing row is kept and
      // reads NULL: no release is invented for a run that never declared one.
      // A table the store never had is created later in its CURRENT shape.
      for (const table of RELEASE_COLUMN_TABLES) {
        if (tableExists(db, table) && !columnsOf(db, table).has("release")) {
          db.exec(`ALTER TABLE ${table} ADD COLUMN release TEXT`);
        }
      }
      if (tableExists(db, "events")) db.exec(EVENTS_RELEASE_INDEX_DDL);
    },
    satisfiedBy(db) {
      return RELEASE_COLUMN_TABLES.every(
        (table) => !tableExists(db, table) || columnsOf(db, table).has("release"),
      );
    },
  },
  {
    description:
      "plans: a closed plan's commit boundary is stored when it closes — nullable `boundary_branch`, `boundary_first_commit` and `boundary_last_commit` columns, backfilled for every plan already closed with a merge exactly as it was derived on read; every other plan stores none",
    apply(db) {
      // A store with no plans table has no plan to backfill; the table is
      // created later in its CURRENT shape.
      if (!tableExists(db, "plans")) return;
      for (const { column, ddl } of BOUNDARY_COLUMNS) {
        if (!columnsOf(db, "plans").has(column)) db.exec(ddl);
      }
      backfillCommitBoundaries(db);
    },
    satisfiedBy(db) {
      // A store already carrying the columns was written by a build that
      // stamps the boundary at close, so it owes no backfill. A table the
      // store never had is created later in its CURRENT shape.
      if (!tableExists(db, "plans")) return true;
      const cols = columnsOf(db, "plans");
      return BOUNDARY_COLUMNS.every(({ column }) => cols.has(column));
    },
  },
  {
    description:
      "gates: a run's in-flight snapshots that carry no release and that a LATER gate in the same project superseded are retired — a sealed run leaves no running snapshot behind. Their retirement stamp is the only column written; nothing is deleted",
    apply(db) {
      // A store with no gates table has no snapshot to retire; the table is
      // created later in its CURRENT shape.
      if (!tableExists(db, "gates")) return;
      // An UPDATE of one column and nothing else, so every row's id, payload
      // and version are byte-identical afterwards. IDEMPOTENT by the
      // `retired_at IS NULL` predicate: a row a previous pass retired is no
      // longer a candidate.
      db.query(
        `UPDATE gates SET retired_at = ?
          WHERE rowid IN (SELECT rowid FROM gates AS g WHERE ${SUPERSEDED_ORPHAN_SNAPSHOT})`,
      ).run(Date.now());
    },
    satisfiedBy(db) {
      if (!tableExists(db, "gates")) return true;
      // The data half, as every backfill above states it: no superseded
      // version-less snapshot may still be live.
      return (
        db
          .query<{ n: number }, []>(
            `SELECT COUNT(*) AS n FROM gates AS g WHERE ${SUPERSEDED_ORPHAN_SNAPSHOT}`,
          )
          .get()!.n === 0
      );
    },
  },
  {
    description:
      "run streams: CR-CRU-200 §S2/§S4 — an open run's test stream is held in batches, and its live state and failures in tables of their own. A CREATE only: no run streamed before this CR",
    apply(db) {
      createRunStreamTables(db);
    },
    satisfiedBy(db) {
      return RUN_STREAM_TABLES.every((table) => tableExists(db, table));
    },
  },
  {
    description:
      "runs + run_live: a run start's own total is stored on its run (nullable `runs.total`), and a view stream's reader state between batches on its live row (nullable `run_live.reader_state`). Additive ALTERs: existing rows read NULL",
    apply(db) {
      // A table the store never had is created later in its CURRENT shape.
      if (tableExists(db, "runs") && !columnsOf(db, "runs").has("total")) {
        db.exec(`ALTER TABLE runs ADD COLUMN total INTEGER`);
      }
      if (tableExists(db, "run_live") && !columnsOf(db, "run_live").has("reader_state")) {
        db.exec(`ALTER TABLE run_live ADD COLUMN reader_state TEXT`);
      }
    },
    satisfiedBy(db) {
      return (
        (!tableExists(db, "runs") || columnsOf(db, "runs").has("total")) &&
        (!tableExists(db, "run_live") || columnsOf(db, "run_live").has("reader_state"))
      );
    },
  },
  {
    description:
      "events + runs: the framework a run ran under is stored beside its stack (nullable `framework`). Additive ALTERs, each only where the column is missing: existing rows read NULL",
    apply(db) {
      for (const { table, ddl } of FRAMEWORK_COLUMNS) {
        if (tableExists(db, table) && !columnsOf(db, table).has("framework")) db.exec(ddl);
      }
    },
    satisfiedBy(db) {
      return FRAMEWORK_COLUMNS.every(
        ({ table }) => !tableExists(db, table) || columnsOf(db, table).has("framework"),
      );
    },
  },
  {
    description:
      "run_case_steps + run_live_failures: a test's steps are stored under it (a CREATE), and a live failure's browser beside it (nullable `browser`, an additive ALTER only where missing). Runs stored before it read unchanged, with no steps and no browser",
    apply(db) {
      createRunDetailTables(db);
      if (tableExists(db, "run_live_failures") && !columnsOf(db, "run_live_failures").has("browser")) {
        db.exec(LIVE_FAILURE_BROWSER_DDL);
      }
    },
    satisfiedBy(db) {
      return (
        tableExists(db, "run_case_steps") &&
        (!tableExists(db, "run_live_failures") || columnsOf(db, "run_live_failures").has("browser"))
      );
    },
  },
  {
    description:
      "events + runs + run detail: every run the retired `playwright` codec filed reads framework `playwright-bdd` and is reshaped to the scenario shape, recounted by scenario (`codec` and `duration_ms` kept); every suite of a run of another framework reads `feature` NULL. The rollups are left as folded",
    apply(db) {
      // A store with no events table has no run; it is created later in its CURRENT shape.
      if (!tableExists(db, "events")) return;
      for (const { id } of db.query<{ id: string }, []>(`SELECT id FROM events WHERE ${CODEC_RUN}`).all()) {
        reshapeCodecRun(db, id);
      }
      db.exec(`UPDATE run_suites SET feature = NULL WHERE ${NON_BDD_FEATURE}`);
    },
    satisfiedBy(db) {
      if (!tableExists(db, "events")) return true;
      const none = (sql: string): boolean => db.query<{ n: number }, []>(sql).get()!.n === 0;
      return (
        none(`SELECT COUNT(*) AS n FROM events WHERE ${CODEC_RUN} AND framework IS NOT '${FEATURE_SUITE_FRAMEWORK}'`) &&
        (!tableExists(db, "run_suites") || none(`SELECT COUNT(*) AS n FROM run_suites WHERE ${NON_BDD_FEATURE}`))
      );
    },
  },
  {
    description:
      "agents: a binding stored before a finished cycle freed its agents is cleared — one to a cycle that is done, or whose plan is closed or aborted. A binding to a failed cycle of an open plan is kept; only the binding column is written",
    apply(db) {
      // A store missing any of the three tables holds no binding to clear;
      // a missing table is created later in its CURRENT shape.
      if (!FINISHED_BINDING_TABLES.every((table) => tableExists(db, table))) return;
      // IDEMPOTENT by its own predicate: a cleared row no longer matches.
      db.exec(`UPDATE agents SET bound_cycle_id = NULL WHERE ${BOUND_TO_A_FINISHED_CYCLE}`);
    },
    satisfiedBy(db) {
      if (!FINISHED_BINDING_TABLES.every((table) => tableExists(db, table))) return true;
      return (
        db
          .query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM agents WHERE ${BOUND_TO_A_FINISHED_CYCLE}`)
          .get()!.n === 0
      );
    },
  },
  {
    description:
      "agent_sessions: an agent's session is its own record, from its start to its end. A new table only: no session is derived from the agents or events held before it",
    apply(db) {
      createAgentSessionsTable(db);
    },
    satisfiedBy(db) {
      return tableExists(db, "agent_sessions");
    },
  },
  {
    description:
      "agent_sessions + session_telemetry: a session holds its latest state and its last sign of life (nullable columns, additive ALTERs only where missing), and its state and spend reports are kept as telemetry (a CREATE). An open session's last sign of life starts at the later of its start and its agent's last sight; an ended one's at its start",
    apply(db) {
      // A store with no session table gains it later, in its CURRENT shape.
      if (tableExists(db, "agent_sessions")) {
        addSessionStateColumns(db, columnsOf(db, "agent_sessions"));
        if (!tableExists(db, "agents")) {
          db.exec(`UPDATE agent_sessions SET last_seen = started_at WHERE last_seen IS NULL`);
        } else {
          db.exec(
            `UPDATE agent_sessions SET last_seen = MAX(started_at, COALESCE((
               SELECT a.last_seen FROM agents a
                WHERE a.project_key = agent_sessions.project_key AND a.agent_id = agent_sessions.agent_id
                  AND agent_sessions.end_state IS NULL), started_at))
              WHERE last_seen IS NULL`,
          );
        }
      }
      createSessionTelemetryTable(db);
    },
    satisfiedBy(db) {
      return (
        tableExists(db, "session_telemetry") &&
        (!tableExists(db, "agent_sessions") ||
          SESSION_STATE_COLUMNS.every(({ column }) => columnsOf(db, "agent_sessions").has(column)))
      );
    },
  },
  {
    description:
      "session_telemetry_counts + idx_agent_sessions_open_agent: each project's telemetry count is kept (a CREATE, counted once from the reports held), so a report at the cap evicts without counting; and an agent's open sessions are indexed apart from its ended ones (a partial index)",
    apply(db) {
      // A store lacking either table gains it later, in its CURRENT shape.
      if (tableExists(db, "session_telemetry")) {
        createTelemetryCountsTable(db);
        countHeldTelemetry(db);
      }
      if (tableExists(db, "agent_sessions")) createOpenSessionsIndex(db);
    },
    satisfiedBy(db) {
      return (
        (!tableExists(db, "session_telemetry") || tableExists(db, "session_telemetry_counts")) &&
        (!tableExists(db, "agent_sessions") || indexExists(db, "idx_agent_sessions_open_agent"))
      );
    },
  },
  {
    description:
      "plans + agent_sessions + idx_agent_sessions_verify_counts: a plan keeps the late spec edits its close was given (nullable `late_spec_edits`, an additive ALTER only where missing; every plan held reads none); a session keeps the plan its end belongs to (nullable `plan_id`, an additive ALTER only where missing; each ended session bound to a cycle reads its cycle's plan; each ended session naming only a CR reads the plan of its project and CR that was open when it ended, else the CR's latest plan opened by then, else none, a plan reading open from its first cycle's activation until its close, or for an aborted plan until its last cycle's end; every session not ended reads none); and the ended VERIFY sessions that reported a count are indexed by CR, plan and end time (a partial index), so each plan's criteria met are read from the sessions already held",
    apply(db) {
      // A table the store never had is created later in its CURRENT shape.
      if (tableExists(db, "plans") && !columnsOf(db, "plans").has("late_spec_edits")) {
        db.exec(LATE_SPEC_EDITS_DDL);
      }
      if (!tableExists(db, "agent_sessions")) return;
      if (!columnsOf(db, "agent_sessions").has("plan_id")) {
        db.exec(SESSION_PLAN_DDL);
        if (tableExists(db, "plan_cycles")) {
          db.exec(`
            UPDATE agent_sessions SET plan_id = (
              SELECT c.plan_id FROM plan_cycles AS c
               WHERE c.project_key = agent_sessions.project_key AND c.cycle_id = agent_sessions.cycle_id)
             WHERE cycle_id IS NOT NULL AND end_state IS NOT NULL;
          `);
          if (tableExists(db, "plans")) fillCrOnlySessionPlans(db);
        }
      }
      // The index keyed without the plan gives way to the one keyed by it.
      db.exec("DROP INDEX IF EXISTS idx_agent_sessions_verify_counts");
      createVerifyCountsIndex(db);
    },
    satisfiedBy(db) {
      return (
        (!tableExists(db, "plans") || columnsOf(db, "plans").has("late_spec_edits")) &&
        (!tableExists(db, "agent_sessions") ||
          (columnsOf(db, "agent_sessions").has("plan_id") &&
            indexExists(db, "idx_agent_sessions_verify_counts")))
      );
    },
  },
  {
    description:
      "agent_sessions + orchestrator_events: a session keeps who dispatched it (nullable `dispatched_by`, an additive ALTER only where missing; every session held reads none); a project's orchestrator events are kept as records (a CREATE, with its indexes by time, by cycle and by CR); and Sandesh's messages are kept as records (a CREATE, with its index by the projects each names, in time order)",
    apply(db) {
      // A store with no session table gains it later, in its CURRENT shape.
      if (tableExists(db, "agent_sessions") && !columnsOf(db, "agent_sessions").has("dispatched_by")) {
        db.exec(SESSION_DISPATCHER_DDL);
      }
      createOrchestratorEventsTable(db);
      createSandeshMessagesTables(db);
    },
    satisfiedBy(db) {
      return (
        tableExists(db, "orchestrator_events") &&
        tableExists(db, "sandesh_messages") &&
        tableExists(db, "sandesh_message_projects") &&
        (!tableExists(db, "agent_sessions") || columnsOf(db, "agent_sessions").has("dispatched_by"))
      );
    },
  },
  {
    description:
      "wave_budgets + quota + agent_sessions: a wave's budget is journalled, each declaration and withdrawal with its author and time (a CREATE, with its index by project, release and wave); a provider plan's quota reports are kept as records, with their windows and the sessions' spend each weighs its shares by (CREATEs, with their indexes); and a session keeps the provider plan its start named and when its spend last moved (nullable `provider_plan` and `spend_moved_at`, additive ALTERs only where missing, with a partial index by provider; every session held reads no plan, and one holding spend reads it moved at its last sign of life)",
    apply(db) {
      createWaveBudgetsTable(db);
      createQuotaTables(db);
      // A store with no session table gains it later, in its CURRENT shape.
      if (!tableExists(db, "agent_sessions")) return;
      const present = columnsOf(db, "agent_sessions");
      for (const { column, ddl } of SESSION_QUOTA_COLUMNS) {
        if (!present.has(column)) db.exec(ddl);
      }
      if (!present.has("spend_moved_at")) {
        db.exec(`
          UPDATE agent_sessions SET spend_moved_at = COALESCE(last_seen, started_at)
           WHERE tokens_input IS NOT NULL OR tokens_output IS NOT NULL
              OR tokens_cache_read IS NOT NULL OR tokens_cache_creation IS NOT NULL;
        `);
      }
      createSpendMovedIndex(db);
    },
    satisfiedBy(db) {
      return (
        tableExists(db, "wave_budgets") &&
        indexExists(db, "idx_wave_budgets_project_wave") &&
        QUOTA_TABLES.every((table) => tableExists(db, table)) &&
        QUOTA_INDEXES.every((index) => indexExists(db, index)) &&
        (!tableExists(db, "agent_sessions") ||
          (SESSION_QUOTA_COLUMNS.every(({ column }) => columnsOf(db, "agent_sessions").has(column)) &&
            indexExists(db, "idx_agent_sessions_spend_moved")))
      );
    },
  },
  {
    description:
      "idx_agent_sessions_agent_started + idx_agent_sessions_attribution: a page's reads of only the sessions it shows each seek what they answer, an agent's newest session by its start, and a cycle's sessions or a CR's that name no cycle by their attribution (CREATE INDEXes only, no row changes)",
    apply(db) {
      // A store with no session table gains it later, in its CURRENT shape.
      if (tableExists(db, "agent_sessions")) createSessionSelectionIndexes(db);
    },
    satisfiedBy(db) {
      return (
        !tableExists(db, "agent_sessions") || SESSION_SELECTION_INDEXES.every((index) => indexExists(db, index))
      );
    },
  },
  {
    description:
      "idx_agent_sessions_project_cr + idx_plan_cycles_project_plan: the indices' read seeks only its scope's CRs, each CR's sessions by the CR and each plan's cycles by the plan (CREATE INDEXes only, no row changes)",
    apply(db) {
      // A store with no session table gains it later, in its CURRENT shape.
      if (tableExists(db, "agent_sessions")) createSessionCrIndex(db);
      if (tableExists(db, "plan_cycles")) db.exec(PLAN_CYCLES_PLAN_INDEX_DDL);
    },
    satisfiedBy(db) {
      return (
        (!tableExists(db, "agent_sessions") || indexExists(db, SESSION_CR_INDEX)) &&
        (!tableExists(db, "plan_cycles") || indexExists(db, "idx_plan_cycles_project_plan"))
      );
    },
  },
  {
    description:
      "idx_agent_sessions_project_ended: the timeline's read of a stretch of time seeks the sessions that reach into it from before it, those that ended after its start and those still open (a CREATE INDEX only, no row changes)",
    apply(db) {
      // A store with no session table gains it later, in its CURRENT shape.
      if (tableExists(db, "agent_sessions")) createSessionEndedIndex(db);
    },
    satisfiedBy(db) {
      return !tableExists(db, "agent_sessions") || indexExists(db, SESSION_ENDED_INDEX);
    },
  },
  {
    description:
      "agents: an agent's row keeps its last run's outcome and that outcome's time apart from what it says (nullable `last_outcome` and `last_outcome_at`, additive ALTERs only where missing; every agent held reads none until its next run)",
    apply(db) {
      // A store with no agent table gains it later, in its CURRENT shape.
      if (!tableExists(db, "agents")) return;
      const present = columnsOf(db, "agents");
      for (const { column, ddl } of AGENT_OUTCOME_COLUMNS) {
        if (!present.has(column)) db.exec(ddl);
      }
    },
    satisfiedBy(db) {
      if (!tableExists(db, "agents")) return true;
      const present = columnsOf(db, "agents");
      return AGENT_OUTCOME_COLUMNS.every(({ column }) => present.has(column));
    },
  },
  {
    description:
      "idx_sandesh_messages_store_reply: the timeline's read finds the answers to each message of a stretch, those of its own store that name it (a CREATE INDEX only, no row changes)",
    apply(db) {
      // A store with no messages table gains it later, in its CURRENT shape.
      if (tableExists(db, "sandesh_messages")) createSandeshReplyIndex(db);
    },
    satisfiedBy(db) {
      return !tableExists(db, "sandesh_messages") || indexExists(db, SANDESH_REPLY_INDEX);
    },
  },
  {
    description:
      "project_goals + project_goal_journal: a project's goals, each with its promise and what belongs under it, as they stand and every change to them, whole, with its author and time (CREATEs, with their indexes by project and goal; no row changes)",
    apply(db) {
      createGoalsTables(db);
    },
    satisfiedBy(db) {
      return GOALS_TABLES.every((table) => tableExists(db, table)) && GOALS_INDEXES.every((index) => indexExists(db, index));
    },
  },
];

/** A plan's cycles, found by the plan. */
const PLAN_CYCLES_PLAN_INDEX_DDL = `CREATE INDEX IF NOT EXISTS idx_plan_cycles_project_plan
  ON plan_cycles (project_key, plan_id)`;

/** The tables a binding to a finished cycle is read across. */
const FINISHED_BINDING_TABLES = ["agents", "plan_cycles", "plans"] as const;

/**
 * An `agents` row bound to a cycle that is done, or whose plan is closed or
 * aborted: the bindings a finished cycle frees as it finishes.
 */
const BOUND_TO_A_FINISHED_CYCLE = `bound_cycle_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM plan_cycles AS c JOIN plans AS p ON p.plan_id = c.plan_id
   WHERE c.project_key = agents.project_key AND c.cycle_id = agents.bound_cycle_id
     AND (c.status = 'done' OR p.status IN ('closed', 'aborted')))`;

/** An `events` row the retired `playwright` codec filed. */
const CODEC_RUN = "codec = 'playwright'";

/** A `run_suites` row holding a `feature` though its run's framework is not `playwright-bdd`. */
const NON_BDD_FEATURE = `feature IS NOT NULL AND event_id IN
  (SELECT id FROM events WHERE framework IS NOT '${FEATURE_SUITE_FRAMEWORK}')`;

/** What joined a scenario to its feature in a codec run's suite name ("<Feature> › <Scenario>"). */
const CODEC_SCENARIO_SEPARATOR = " › ";

/**
 * The scenario shape of a codec run's stored tree, where each suite is one
 * scenario and its cases are its steps: one suite per distinct (feature,
 * browser) in first-seen order, named by the feature; one leaf per scenario
 * with its old status, its steps' summed duration, its steps, and — when it
 * failed — its first failing step's failure, else an empty one.
 */
function scenarioShapeOf(codecTree: readonly SuiteNode[]): SuiteNode[] {
  const features = new Map<string, { name: string; browser?: string; children: TestLeaf[] }>();
  for (const scenario of codecTree) {
    const at = scenario.name.indexOf(CODEC_SCENARIO_SEPARATOR);
    const feature = at >= 0 ? scenario.name.slice(0, at) : scenario.name;
    const name = at >= 0 ? scenario.name.slice(at + CODEC_SCENARIO_SEPARATOR.length) : scenario.name;
    const steps = scenario.children;
    const leaf: TestLeaf = {
      name,
      status: scenario.status,
      duration_ms: steps.reduce((sum, step) => sum + step.duration_ms, 0),
      steps,
    };
    if (scenario.status === "fail") leaf.failure = steps.find((step) => step.status === "fail")?.failure ?? {};
    const key = JSON.stringify([feature, scenario.browser ?? null]);
    const suite = features.get(key);
    if (suite === undefined) {
      features.set(key, {
        name: feature,
        ...(scenario.browser !== undefined ? { browser: scenario.browser } : {}),
        children: [leaf],
      });
    } else suite.children.push(leaf);
  }
  return [...features.values()].map(({ name, browser, children }) => ({
    name,
    status: suiteStatus(children),
    ...(browser !== undefined ? { browser } : {}),
    children,
  }));
}

/**
 * Migrate one codec run: framework `playwright-bdd` on its event and its
 * `runs` row; its suites and cases rewritten through `writeRunTreeRows` in the
 * scenario shape, and its counts recounted by scenario. A run with no suite
 * gets the framework alone.
 */
function reshapeCodecRun(db: Database, id: string): void {
  db.query(`UPDATE events SET framework = ? WHERE id = ?`).run(FEATURE_SUITE_FRAMEWORK, id);
  if (tableExists(db, "runs")) {
    db.query(`UPDATE runs SET framework = ? WHERE event_id = ?`).run(FEATURE_SUITE_FRAMEWORK, id);
  }
  const suites = db
    .query<RunSuiteRow, [string]>(
      `SELECT event_id, position, name, status, browser FROM run_suites WHERE event_id = ? ORDER BY position`,
    )
    .all(id);
  if (suites.length === 0) return;
  const codecTree = suites.map(suiteNodeOf);
  const cases = db
    .query<RunCaseRow, [string]>(
      `SELECT event_id, suite_position, name, status, duration_ms, has_failure,
              failure_message, failure_type, failure_trace
         FROM run_cases WHERE event_id = ? ORDER BY suite_position, position`,
    )
    .all(id);
  const byPosition = new Map(suites.map((row, index) => [row.position, codecTree[index]!]));
  for (const row of cases) byPosition.get(row.suite_position)?.children.push(testLeafOf(row));
  const tree = scenarioShapeOf(codecTree);
  for (const table of ["run_case_steps", "run_cases", "run_suites"] as const) {
    db.query(`DELETE FROM ${table} WHERE event_id = ?`).run(id);
  }
  writeRunTreeRows(db, id, tree, FEATURE_SUITE_FRAMEWORK);
  const scenarios = tree.flatMap((suite) => suite.children);
  const count = (status: string): number => scenarios.filter((leaf) => leaf.status === status).length;
  db.query(`UPDATE events SET total = ?, passed = ?, failed = ?, pending = ? WHERE id = ?`).run(
    scenarios.length,
    count("pass"),
    count("fail"),
    count("pending"),
    id,
  );
}

/** The two tables a run's framework is stored on, beside its stack, each with its literal additive DDL. */
const FRAMEWORK_COLUMNS: ReadonlyArray<{ table: "events" | "runs"; ddl: string }> = [
  { table: "events", ddl: "ALTER TABLE events ADD COLUMN framework TEXT" },
  { table: "runs", ddl: "ALTER TABLE runs ADD COLUMN framework TEXT" },
];

/**
 * A LIVE gate row `g` that is marked in flight, names no release (neither the
 * `version` column nor the payload's own `version`), and has a LATER gate in
 * the same project — by timestamp, then rowid — retired or not. A snapshot a
 * later gate superseded is not a run in progress; one with no later gate is.
 */
const SUPERSEDED_ORPHAN_SNAPSHOT = `g.retired_at IS NULL
  AND g.version IS NULL
  AND json_valid(g.payload)
  AND json_extract(g.payload, '$.gate.inFlight') = 1
  AND json_extract(g.payload, '$.version') IS NULL
  AND EXISTS (SELECT 1 FROM gates AS later
               WHERE later.project_key = g.project_key
                 AND (later.timestamp > g.timestamp
                      OR (later.timestamp = g.timestamp AND later.rowid > g.rowid)))`;

/** A plan's late spec edits: the additive DDL; the base `plans` DDL carries the same column. */
const LATE_SPEC_EDITS_DDL = "ALTER TABLE plans ADD COLUMN late_spec_edits INTEGER";

/**
 * Give each ended session that names only a CR the plan its end belongs to,
 * from the times the store holds; a plan stores no filed time. A plan was open
 * at an instant when one of its cycles had been activated by then and it had
 * not yet closed (`closed_at`) or, aborted, its last cycle had not yet ended
 * (`done_at`, which the abort stamps on its active and pending cycles). The
 * session reads the plan of its project and CR open when it ended, else the
 * CR's latest plan opened by then, else none. A tie goes to the later plan.
 *
 * One pass over `plan_cycles`, grouped by plan, joined to `plans` by its key,
 * fills a temporary table keyed by plan; one pass over `agent_sessions` then
 * seeks each CR's plans through `idx_plans_project_cr` and their spans by
 * that key. The temporary table is dropped before the step ends.
 */
function fillCrOnlySessionPlans(db: Database): void {
  db.exec(`
    CREATE TEMP TABLE session_plan_spans (
      plan_id INTEGER PRIMARY KEY,
      opened_at INTEGER NOT NULL,
      still_open INTEGER NOT NULL,
      shut_at INTEGER
    );
    INSERT INTO temp.session_plan_spans (plan_id, opened_at, still_open, shut_at)
      SELECT p.plan_id, s.opened_at, p.status = 'open',
             CASE p.status WHEN 'closed' THEN p.closed_at WHEN 'aborted' THEN s.last_done_at END
        FROM (SELECT project_key, plan_id, MIN(activated_at) AS opened_at, MAX(done_at) AS last_done_at
                FROM plan_cycles GROUP BY project_key, plan_id) AS s
        CROSS JOIN plans AS p ON p.plan_id = s.plan_id AND p.project_key = s.project_key
       WHERE s.opened_at IS NOT NULL;
    UPDATE agent_sessions SET plan_id = (
      SELECT p.plan_id FROM plans AS p
        CROSS JOIN temp.session_plan_spans AS s ON s.plan_id = p.plan_id
       WHERE p.project_key = agent_sessions.project_key AND p.cr = agent_sessions.cr
         AND s.opened_at <= agent_sessions.ended_at
       ORDER BY COALESCE(s.still_open OR s.shut_at > agent_sessions.ended_at, 0) DESC, p.plan_id DESC
       LIMIT 1)
     WHERE cycle_id IS NULL AND cr IS NOT NULL AND end_state IS NOT NULL;
    DROP TABLE temp.session_plan_spans;
  `);
}

/** The stored commit-boundary columns, each with its literal additive DDL. */
const BOUNDARY_COLUMNS: ReadonlyArray<{ column: keyof BoundaryColumns; ddl: string }> = [
  { column: "boundary_branch", ddl: "ALTER TABLE plans ADD COLUMN boundary_branch TEXT" },
  { column: "boundary_first_commit", ddl: "ALTER TABLE plans ADD COLUMN boundary_first_commit TEXT" },
  { column: "boundary_last_commit", ddl: "ALTER TABLE plans ADD COLUMN boundary_last_commit TEXT" },
];

/**
 * Stamp the boundary of every plan closed with a merge before the columns
 * existed, through the one derivation `Store.closePlan` uses, over the plan's
 * cycles in display order. Open, aborted and unmerged plans keep NULL.
 */
function backfillCommitBoundaries(db: Database): void {
  const closed = db
    .query<{ plan_id: number; project_key: string }, []>(
      `SELECT plan_id, project_key FROM plans
        WHERE status = 'closed' AND merge_commit IS NOT NULL AND closed_at IS NOT NULL
        ORDER BY plan_id ASC`,
    )
    .all();
  const hasCycles = tableExists(db, "plan_cycles");
  const stamp = db.query(
    `UPDATE plans SET boundary_branch = ?, boundary_first_commit = ?, boundary_last_commit = ?
      WHERE plan_id = ?`,
  );
  for (const plan of closed) {
    const cycleIds = hasCycles
      ? db
          .query<{ cycle_id: number }, [string, number]>(
            `SELECT cycle_id FROM plan_cycles WHERE project_key = ? AND plan_id = ?
              ORDER BY seq ASC, cycle_id ASC`,
          )
          .all(plan.project_key, plan.plan_id)
          .map((cycle) => cycle.cycle_id)
      : [];
    const boundary = deriveBoundaryColumns(db, plan.project_key, cycleIds);
    stamp.run(
      boundary.boundary_branch,
      boundary.boundary_first_commit,
      boundary.boundary_last_commit,
      plan.plan_id,
    );
  }
}

/** The two tables a run's release is stored on: its event and its open run row. */
const RELEASE_COLUMN_TABLES = ["events", "runs"] as const;

/**
 * The by-release read's seek, composite on the `idx_events_project_cycle`
 * terms: the filter's equality columns, then the `timestamp` it orders by.
 */
const EVENTS_RELEASE_INDEX_DDL = `CREATE INDEX IF NOT EXISTS idx_events_project_release
  ON events (project_key, release, timestamp)`;

/** The agent row's last-outcome columns, each with its literal additive DDL. */
const AGENT_OUTCOME_COLUMNS: ReadonlyArray<{ column: string; ddl: string }> = [
  { column: "last_outcome", ddl: "ALTER TABLE agents ADD COLUMN last_outcome TEXT" },
  { column: "last_outcome_at", ddl: "ALTER TABLE agents ADD COLUMN last_outcome_at INTEGER" },
];

/** CR-CRU-071 §S1 — the ordered chain; positions ARE the version numbers. */
export const MIGRATIONS: readonly MigrationStep[] = MIGRATION_BODIES.map((body, index) => ({
  ...body,
  from: index,
  to: index + 1,
}));

/** The schema version THIS build writes — the end of the chain, by construction. */
export const SCHEMA_VERSION = MIGRATIONS.length;

/**
 * CR-CRU-071 AC2 — a store at user_version 0 predates versioning entirely (the
 * live 9.2 MB dog-food db included), so its version cannot be read; it is
 * INSPECTED ONCE and matched to the schema it actually has. Every leading step
 * whose retrofit is demonstrably already in the file is skipped, so baselining
 * moves no data and re-runs no applied retrofit — it only stamps the truth.
 */
function baselineVersion(db: Database, chain: readonly MigrationStep[], from: number): number {
  let at = from;
  for (const step of chain) {
    if (step.from !== at) break;
    if (step.satisfiedBy?.(db) !== true) break;
    at = step.to;
  }
  return at;
}

/**
 * CR-CRU-071 AC4 — the recovery point, `<path>.pre-upgrade-<epoch>`, extending
 * §S5's `<path>.<kind>-<epoch>` convention (`<path>.corrupt-<epoch>`).
 *
 * VACUUM INTO, never a file copy: the store runs in WAL mode, so copying the
 * main file alone can land torn or stale (the committed tail lives in `-wal`).
 * VACUUM INTO reads ONE consistent snapshot through the pager and preserves
 * `user_version`, so the copy restores as the exact pre-migration store.
 */
function writePreUpgradeBackup(db: Database, dbPath: string): string {
  const backupPath = `${dbPath}.pre-upgrade-${Date.now()}`;
  db.exec(`VACUUM INTO '${backupPath.replaceAll("'", "''")}'`);
  return backupPath;
}

/**
 * CR-CRU-121 §S1 — `filePlan` refuses by RETURNING, and a returned value
 * cannot roll a transaction back. The composed write therefore carries its
 * refusal out on a throw and hands the caller the identical `PlanOpError` the
 * standalone call would have returned. Private to this module: it never
 * crosses the route boundary.
 */
class PlanRegistrationRefused extends Error {
  constructor(readonly refusal: PlanOpError) {
    super(refusal.error);
  }
}

/**
 * §S2/G4 — the outcome of an ACCEPTED test ingest, composed by the server at
 * ingest and written onto the agent's `message` (`recordTestEvent`), in the
 * board's tally form: `2936 ✓ 0 ✗ · ingested`.
 */
function ingestOutcome(summary: RunSchema["summary"]): string {
  return `${summary.passed} ✓ ${summary.failed} ✗ · ingested`;
}

/**
 * The outcome of an ACCEPTED compile ingest, in `ingestOutcome`'s style and
 * written onto the agent's `message` the same way (`recordCompileEvent`):
 * `compile · 2 errors · ingested` (`1 error` singular). A payload carrying no
 * error count reads as none counted. A lint record says lint instead:
 * `lint · 2 errors · ingested`, or `lint · clean · ingested` with no error.
 */
function compileOutcome(compile: unknown, lint?: string): string {
  const errorCount =
    typeof compile === "object" && compile !== null
      ? (compile as { errorCount?: unknown }).errorCount
      : undefined;
  const count = typeof errorCount === "number" ? errorCount : 0;
  const errors = `${count} ${count === 1 ? "error" : "errors"}`;
  if (lint !== undefined) return `lint · ${count === 0 ? "clean" : errors} · ingested`;
  return `compile · ${errors} · ingested`;
}

export class Store {
  private readonly db: Database;
  /**
   * CR-CRU-071 §S1 — `PRAGMA user_version` as this open left it: the schema
   * version this store IS, not the one the code hopes for.
   */
  readonly schemaVersion: number;
  /** CR-CRU-071 §S1 — what THIS open migrated; null when nothing did. */
  readonly migration: StoreMigration | null;
  /** Monotonic per-store sequence for event ids. */
  private seq = 0;
  private readonly listeners = new Set<ChangeListener>();
  /**
   * The changes a page has yet to hear of, while `atomically` holds a
   * request's writes in one transaction; null outside one.
   */
  private heldChanges: Array<[ChangeKind, string | undefined]> | null = null;
  /**
   * CR-CRU-023 §S3 (a) — per-Store boot anchor: the live attention epoch of
   * an active cycle starts at max(activatedAt, bootedAt), so time the
   * service spent DOWN is never counted as attention.
   */
  private readonly bootedAt: number;
  /**
   * CR-CRU-023 §S3 (a) — durable mid-epoch checkpoints: a hard crash while a
   * cycle is ACTIVE may lose at most one <=60s window of attention time, so
   * `active_ms_accumulated` is checkpointed on cycle reads (toPlan) whenever
   * the live epoch exceeds this cadence — not only on the transition out of
   * `active`.
   */
  private static readonly ACTIVE_MS_CHECKPOINT_CADENCE_MS = 60_000;
  /**
   * In-memory epoch re-anchor per active cycle (keyed `${projectKey}:${cycleId}`):
   * a checkpoint write folds the live epoch into the persisted accumulated
   * value and moves the epoch start to the persist moment, so later reads and
   * the terminal transition never double-count. Deliberately NOT persisted —
   * on restart `bootedAt` re-anchors the epoch, which is what excludes
   * downtime.
   */
  private readonly epochCheckpointAt = new Map<string, number>();
  /** CR-CRU-200 §S4 — the clock and timer the live frames' window runs on. */
  private readonly scheduler: LiveFrameScheduler;
  /** CR-CRU-200 §S4 — per project, when its last live frame went out. */
  private readonly lastLiveFrameAt = new Map<string, number>();
  /** CR-CRU-200 §S4 — per project, the timer armed for its window's end. */
  private readonly pendingLiveFrame = new Map<string, unknown>();

  constructor(path: string, opts?: StoreOpenOpts) {
    this.scheduler = opts?.scheduler ?? REAL_SCHEDULER;
    this.bootedAt = Date.now();
    this.db = new Database(path, { create: true });
    // §S5 — bun:sqlite may defer an open failure past `new Database`; force it
    // NOW, before anything is written, so a genuinely unreadable file still
    // reaches open()'s quarantine path.
    this.db.query("PRAGMA schema_version").get();
    // Every write, its own transaction or not, waits for a store another
    // process holds, up to `store_lock_wait_ms`.
    applyLockWait(this.db);
    const chain = opts?.migrations ?? MIGRATIONS;
    const found = readUserVersion(this.db);
    // CR-CRU-071 AC5 — AFTER the corruption probe, BEFORE the chain and before
    // ANY write: a store from the future is REFUSED, untouched. The db is left
    // open on purpose — closing the last connection to a WAL store would
    // checkpoint it and mutate the very file we promised not to touch.
    if (found > SCHEMA_VERSION) {
      throw new StoreVersionTooNewError(
        `[crucible] REFUSING TO OPEN ${path}: the store is at schema version ${found}, but this ` +
          `build only understands version ${SCHEMA_VERSION} — a newer Crucible wrote it. Nothing ` +
          `was touched: no quarantine, no fresh db, no write. Remedy: upgrade this Crucible to ` +
          `the build that speaks version ${found}, or restore that build's ` +
          `<store>.pre-upgrade-<epoch> backup and re-run this one.`,
      );
    }
    const target = chain.length === 0 ? found : chain[chain.length - 1]!.to;
    if (!hasSchemaObjects(this.db)) {
      if (path !== ":memory:") {
        // WAL is adopted when Crucible CREATES the store. A store it did NOT
        // create keeps the journal mode its writer chose: switching that needs
        // exclusive access to a db someone else may be reading, it rewrites the
        // file header, and CR-CRU-071's refusal (AC5) and failure (AC7) paths
        // promise a byte-identical file.
        this.db.exec("PRAGMA journal_mode = WAL;");
      }
      // A brand-new store (or `:memory:`): the base schema IS `target`, so it
      // is created and stamped in ONE transaction (AC1). Nothing was migrated
      // and there is nothing to recover, so no backup and no report.
      const create = writeTransaction(this.db, () => {
        this.createBaseTables();
        stampUserVersion(this.db, target);
      });
      create();
      this.migration = null;
    } else {
      this.migration = found < target ? this.migrateTo(path, chain, found, target) : null;
      // AFTER the chain, never before: a step that throws must leave the file
      // byte-identical (AC7). Tables a legacy store never had are written here
      // in their CURRENT shape, which is exactly why no retrofit fires for
      // them — and it always runs, so a crash between the last step and here
      // self-heals on the next open.
      this.createBaseTables();
    }
    this.schemaVersion = readUserVersion(this.db);
  }

  /**
   * §S5 boot safety — open a store at `path`, surviving a corrupt/unreadable db.
   * A bad file is renamed aside to `<path>.corrupt-<epoch>` and a fresh db is
   * opened at the original path. Boot must never fail because of a bad file.
   *
   * CR-CRU-071 §S1 — `opts.migrations` REPLACES the default chain for this open
   * (the AC7 failure-injection seam); production callers omit it.
   */
  static open(path: string, opts?: StoreOpenOpts): Store {
    try {
      return new Store(path, opts);
    } catch (error) {
      // CR-CRU-071 AC5/AC7 — a READABLE store this build must not write is a
      // REFUSAL, not a corruption: quarantining it would rename the user's live
      // data aside and boot empty. Only an unreadable file takes the §S5 path.
      if (error instanceof StoreVersionTooNewError || error instanceof StoreMigrationFailedError) {
        throw error;
      }
      const corruptPath = `${path}.corrupt-${Date.now()}`;
      console.error(
        `[crucible] CORRUPT DATABASE at ${path} — moving it aside to ${corruptPath} and starting with a fresh db (${String(error)})`,
      );
      renameSync(path, corruptPath);
      return new Store(path);
    }
  }

  /**
   * CR-CRU-071 §S1 — run the chain, one transaction per version, each stamping
   * the version it earned (AC1). A recovery point is written BEFORE the first
   * migrating write (AC4); a step that throws rolls its own transaction back,
   * leaves user_version at the last committed value, and aborts the boot with
   * an error naming that recovery point (AC7).
   */
  private migrateTo(
    path: string,
    chain: readonly MigrationStep[],
    found: number,
    target: number,
  ): StoreMigration {
    // `resume` is where the CHAIN restarts: for an unstamped store that is
    // already structurally current, that is its baselined version, so no
    // applied retrofit re-runs (AC2).
    const resume = found === 0 ? baselineVersion(this.db, chain, found) : found;
    const backupPath = path === ":memory:" ? null : writePreUpgradeBackup(this.db, path);
    let compact = false;
    for (const step of chain) {
      if (step.from < resume) continue;
      const run = writeTransaction(this.db, () => {
        step.apply(this.db);
        stampUserVersion(this.db, step.to);
      });
      try {
        run();
      } catch (error) {
        throw new StoreMigrationFailedError(
          `[crucible] MIGRATION FAILED on ${path}: step ${step.from} -> ${step.to}` +
            `${step.description === undefined ? "" : ` (${step.description})`} threw, so its ` +
            `transaction was rolled back and the store still reads schema version ` +
            `${readUserVersion(this.db)}. It was NOT quarantined and NOT left half-migrated. ` +
            (backupPath === null
              ? `(in-memory store: no backup was needed.) `
              : `Restore the pre-upgrade backup at ${backupPath} if this store looks wrong. `) +
            `Cause: ${String(error)}`,
        );
      }
      compact ||= step.compactsAfter === true;
    }
    if (readUserVersion(this.db) !== target) {
      // A baseline with nothing left to apply still has to be STAMPED (AC2).
      const stamp = writeTransaction(this.db, () => {
        stampUserVersion(this.db, target);
      });
      stamp();
    }
    if (compact) compactStore(this.db, path);
    // `from` is the version the store REPORTED before this open, not where the
    // chain resumed. A baseline moved user_version 0 -> target, so reporting
    // `resume` here printed the nonsense "migrated store schema v5 -> v5";
    // reporting the previous stamp keeps `from < to` true for every migrating
    // open and makes the disclosure (AC6) honest.
    return { from: found, to: target, backupPath };
  }

  /**
   * The base schema in its CURRENT shape. Every table here is created whole —
   * the numbered retrofits in `MIGRATIONS` exist only for tables an OLDER
   * binary already created, which is why this pass may safely run after them.
   */
  private createBaseTables(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        key TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        sut_root TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        liveness TEXT,
        retention INTEGER,
        archived_at INTEGER,
        allow_run_deletion INTEGER
      );

      CREATE TABLE IF NOT EXISTS agents (
        project_key TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        status TEXT NOT NULL,
        message TEXT NOT NULL,
        identity TEXT NOT NULL,
        first_seen INTEGER NOT NULL,
        last_seen INTEGER NOT NULL,
        role TEXT,
        bound_cycle_id INTEGER,
        last_outcome TEXT,
        last_outcome_at INTEGER,
        PRIMARY KEY (project_key, agent_id)
      );

      CREATE TABLE IF NOT EXISTS events (
        -- CR-CRU-140 §S2 — WHAT THIS TABLE HOLDS: every INGESTED result. A
        -- test run filed through POST /api/v2/runs is a row HERE, with
        -- kind='test'; so are compile reports, gates and milestones. This is
        -- the table to read when the question is "what did this agent file",
        -- and GET /api/v2/events?project=<key>&cycleId=<id> is the route that
        -- answers it without a SQL prompt.
        --
        -- The \`runs\` table is NOT where an ingest lands, despite its name: it
        -- holds only the OPEN, in-flight row of a run that was started and
        -- has not yet settled.
        id TEXT PRIMARY KEY,
        project_key TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        tier TEXT NOT NULL,
        stack TEXT,
        codec TEXT,
        timestamp INTEGER NOT NULL,
        name TEXT,
        total INTEGER,
        passed INTEGER,
        failed INTEGER,
        pending INTEGER,
        duration_ms INTEGER,
        tree TEXT,
        coverage TEXT,
        compile TEXT,
        context TEXT,
        action TEXT,
        first_seen INTEGER,
        payload TEXT,
        role TEXT,
        role_inferred INTEGER,
        -- CR-CRU-017 §S0 — the RUN-lifecycle trio, in the base schema so a
        -- brand-new store and the end of the chain agree.
        started_at INTEGER,
        runtime_ms INTEGER,
        status TEXT,
        -- CR-CRU-073 §S1 — the release-retirement marker, in the base schema
        -- so a brand-new store and the end of the chain agree.
        retired_at INTEGER,
        -- CR-CRU-094 §S1 — the run's cycle binding, in the base schema so a
        -- brand-new store and the end of the chain agree (the retrofit never
        -- runs on a store this build created).
        cycle_id INTEGER,
        -- The release this run verifies, in the base schema so a brand-new
        -- store and the end of the chain agree.
        release TEXT,
        -- The framework the run ran under, beside its stack (NULL: none
        -- stated); last, where the v23 step's ALTER puts it.
        framework TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_events_project_timestamp
        ON events (project_key, timestamp);

      -- CR-CRU-126 §S1 — the cycle-scoped seek deriveBoundaryColumns issues,
      -- which without it re-scanned every event in the project once per closed
      -- plan. COMPOSITE on purpose, and timestamp is the third column for a
      -- measured reason: the derivation orders by it, and an index carrying
      -- only (project_key, cycle_id) leaves the planner preferring the
      -- timestamp index above (it makes the ORDER BY sort-free) — so the seek
      -- never happens and the scan survives the fix. With timestamp here the
      -- one index serves BOTH the equality filter and the ordering.
      CREATE INDEX IF NOT EXISTS idx_events_project_cycle
        ON events (project_key, cycle_id, timestamp);

      ${EVENTS_RELEASE_INDEX_DDL};

      -- CR-CRU-017 §S1 — OPEN and settled RUNS. A new table, never a retrofit:
      -- the base pass creates it whole for every store, old or new (which is
      -- why the §S0 chain step only touches the events table).
      --
      -- One row per issued runId, kept AFTER the run settles (run_state
      -- 'open' -> 'ended' | 'aborted') so the server can tell an unknown runId
      -- (400) from a re-close of a settled one (409) — the CR's end/end and
      -- end-after-abort race. run_state is spelled for the RUN entity: it is
      -- not, and never maps onto, plans.status.
      CREATE TABLE IF NOT EXISTS runs (
        -- CR-CRU-140 §S2 — WHAT THIS TABLE HOLDS, despite its name: the OPEN,
        -- in-flight row of a run started through POST /api/v2/runs/start and
        -- not yet settled (kept after it settles only so a re-close can be
        -- told from an unknown runId).
        --
        -- An INGESTED result is NOT here. Filed test runs, compile reports,
        -- gates and milestones are all rows in \`events\` (a test run has
        -- kind='test'), which is the table to read when the question is "what
        -- did this agent file" — or, better than any SQL, the route
        -- GET /api/v2/events?project=<key>&cycleId=<id>.
        run_id TEXT PRIMARY KEY,
        project_key TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        tier TEXT,
        stack TEXT,
        context TEXT,
        run_state TEXT NOT NULL,
        settled_at INTEGER,
        abort_reason TEXT,
        event_id TEXT,
        -- The release the run was opened under (NULL: none), so an aborted
        -- verification run is still filed under its release.
        release TEXT,
        -- The run start's own count of the tests it is about to run (NULL:
        -- none stated), the live read's total when the stream states none.
        total INTEGER,
        -- The framework the run ran under (NULL: none stated), its event's too.
        framework TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_runs_open
        ON runs (run_state, started_at);

      CREATE TABLE IF NOT EXISTS rollups (
        project_key TEXT NOT NULL,
        bucket TEXT NOT NULL,
        runs INTEGER NOT NULL,
        passed INTEGER NOT NULL,
        failed INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL,
        last_coverage TEXT,
        PRIMARY KEY (project_key, bucket)
      );

      CREATE TABLE IF NOT EXISTS plans (
        plan_id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_key TEXT NOT NULL,
        cr TEXT NOT NULL,
        title TEXT,
        orchestrator TEXT,
        wave TEXT,
        track TEXT,
        status TEXT NOT NULL,
        merge_commit TEXT,
        closed_at INTEGER,
        abort_reason TEXT,
        abort_cause TEXT,
        abort_spec_ref TEXT,
        boundary_branch TEXT,
        boundary_first_commit TEXT,
        boundary_last_commit TEXT,
        late_spec_edits INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_plans_project_cr
        ON plans (project_key, cr);

      CREATE TABLE IF NOT EXISTS plan_cycles (
        project_key TEXT NOT NULL,
        cycle_id INTEGER NOT NULL,
        plan_id INTEGER NOT NULL,
        label TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        activated_at INTEGER,
        done_at INTEGER,
        active_ms_accumulated INTEGER,
        seq REAL,
        change_reason TEXT,
        change_cause TEXT,
        change_spec_ref TEXT,
        change_kind TEXT,
        PRIMARY KEY (project_key, cycle_id)
      );

      -- CR-CRU-130 §S4 — the milestone vocabulary a project DECLARES, one row
      -- per project holding the declaration verbatim. A new TABLE, never a
      -- retrofitted column: the base pass creates it whole for every store,
      -- old or new (the queue_entries / runs precedent), so an open vocabulary
      -- costs no chain step and no schema version.
      CREATE TABLE IF NOT EXISTS project_milestone_types (
        project_key TEXT PRIMARY KEY,
        types_json TEXT NOT NULL
      );

      -- §S1 — a project's metadata: one row per (project, key), so a set
      -- is an upsert and an unset a delete. A new TABLE in the base pass, on
      -- the project_milestone_types precedent above: no chain step, no schema
      -- version.
      CREATE TABLE IF NOT EXISTS project_metadata (
        project_key TEXT NOT NULL,
        meta_key TEXT NOT NULL,
        meta_value TEXT NOT NULL,
        PRIMARY KEY (project_key, meta_key)
      );

      -- A plan that closed over a pre-merge gate that was not green: the
      -- reason its closer gave, one row per such plan. Every other plan has
      -- no row. A new TABLE in the base pass, on the project_metadata
      -- precedent above: no chain step, no schema version.
      CREATE TABLE IF NOT EXISTS plan_gate_acceptances (
        plan_id INTEGER PRIMARY KEY,
        project_key TEXT NOT NULL,
        reason TEXT NOT NULL
      );

      -- CR-CRU-014 §S1 — the CR execution queue (project roadmap). The table
      -- itself arrived ADDITIVELY (CREATE TABLE IF NOT EXISTS, no chain step):
      -- a full-replace POST rewrites a project's rows wholesale, so
      -- (project_key, cr) is the natural key; seq preserves post order for a
      -- stable read; depends_on_json holds the verbatim CR-id string list.
      --
      -- CR-CRU-091 §S2 — the three DECLARATION columns are here in their
      -- current shape so a brand-new store never runs the retrofit, and the
      -- appended chain step exists only for tables an older binary created.
      CREATE TABLE IF NOT EXISTS queue_entries (
        project_key TEXT NOT NULL,
        cr TEXT NOT NULL,
        title TEXT,
        wave TEXT NOT NULL,
        depends_on_json TEXT NOT NULL,
        size TEXT,
        filed_at INTEGER NOT NULL,
        seq INTEGER NOT NULL,
        release TEXT,
        track TEXT,
        lifecycle_json TEXT,
        PRIMARY KEY (project_key, cr)
      );

      -- CR-CRU-022 §S1 — the DECLARATION JOURNAL: one APPEND-ONLY row per
      -- per-CR write that moves a release's scope — cr-plan (planning a cr into
      -- a release, changing its release, setting or changing its points),
      -- cr-void and cr-supersede. A row is never updated and never deleted.
      -- A new TABLE, never a retrofitted column (the CR-CRU-130 §4
      -- precedent above), so it costs no chain step and no schema version.
      --
      -- It is also the SINGLE source of a cr's story points: the queue read
      -- publishes the points of the cr's LATEST row whose points is not NULL,
      -- so no second copy exists to drift from the history. points is the
      -- value THIS row declared (NULL when the row declares none, e.g. a
      -- void); change_json is the verbatim {field: {from, to}} move; author is
      -- the registered caller the route authenticated (NULL only for a direct
      -- store write, which has no caller); at is epoch MILLISECONDS, the unit
      -- of filed_at and lifecycle.at.
      CREATE TABLE IF NOT EXISTS queue_declarations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_key TEXT NOT NULL,
        cr TEXT NOT NULL,
        verb TEXT NOT NULL,
        change_json TEXT NOT NULL,
        points INTEGER,
        author TEXT,
        at INTEGER NOT NULL
      );

      -- The latest-points seek: (project_key, cr) equality, newest id first,
      -- so a cr's current points is one index probe, never a scan per row.
      CREATE INDEX IF NOT EXISTS idx_queue_declarations_cr
        ON queue_declarations (project_key, cr, id);
    `);
    // CR-CRU-129 §S1 — the two RECORD tables, written by the same base pass
    // for every store, old or new, so a brand-new store and the end of the
    // chain agree and the chain step only ever has rows to MOVE.
    createRecordTables(this.db);
    // CR-CRU-162 §G4 — the decision record, by the same base pass for the
    // same reason: a brand-new store and the end of the chain agree.
    createGateDecisionsTable(this.db);
    // A run's detail rows, by the same base pass for the same reason.
    createRunDetailTables(this.db);
    // CR-CRU-200 §S2/§S4 — a run's held stream and live state, likewise.
    createRunStreamTables(this.db);
    // An open run's test list: a table no older store had, so the base pass
    // alone writes it, in its current shape.
    createRunTestListTable(this.db);
    // The agents' sessions and their telemetry, by the same base pass as the
    // migration steps'.
    createAgentSessionsTable(this.db);
    createSessionTelemetryTable(this.db);
    // The project's interactions, and Sandesh's messages, by the same base
    // pass as the migration step's.
    createOrchestratorEventsTable(this.db);
    createSandeshMessagesTables(this.db);
    // The waves' budget journal and the plans' quota reports, by the same
    // base pass as the migration step's.
    createWaveBudgetsTable(this.db);
    createQuotaTables(this.db);
    // A project's goals and their journal, by the same base pass as the
    // migration step's.
    createGoalsTables(this.db);
    // A plan's cycles by the plan, by the same base pass as the migration step's.
    this.db.exec(PLAN_CYCLES_PLAN_INDEX_DDL);
  }

  /**
   * CR-CRU-012 §S1b — the archived-project exclusion every hot listing query
   * appends: rows belonging to an archived project (archived_at IS NOT NULL)
   * are filtered out; the rows themselves are never deleted.
   */
  private static readonly NOT_ARCHIVED_SUBQUERY =
    `project_key NOT IN (SELECT key FROM projects WHERE archived_at IS NOT NULL)`;

  // ── Projects ──────────────────────────────────────────────────────────

  addProject(project: Omit<Project, "createdAt">): Project {
    const stored: Project = {
      key: project.key,
      name: project.name,
      type: project.type ?? "backend",
      sutRoot: project.sutRoot,
      createdAt: Date.now(),
      ...(project.liveness !== undefined ? { liveness: project.liveness } : {}),
      ...(project.retention !== undefined ? { retention: project.retention } : {}),
    };
    this.db
      .query(
        `INSERT INTO projects (key, name, type, sut_root, created_at, liveness, retention)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        stored.key,
        stored.name,
        stored.type,
        stored.sutRoot,
        stored.createdAt,
        stored.liveness !== undefined ? JSON.stringify(stored.liveness) : null,
        stored.retention ?? null,
      );
    this.emit("projects", stored.key);
    return stored;
  }

  /**
   * CR-CRU-130 §S4 — the declared vocabulary, joined in wherever a project is
   * read, so `Project.milestoneTypes` is served by the same projection that
   * serves every other configured field.
   */
  private static readonly PROJECT_SELECT =
    `SELECT projects.*,
            (SELECT types_json FROM project_milestone_types
              WHERE project_key = projects.key) AS milestone_types,
            (SELECT json_group_object(meta_key, meta_value)
               FROM (SELECT meta_key, meta_value FROM project_metadata
                      WHERE project_key = projects.key ORDER BY meta_key)) AS metadata_json
       FROM projects`;

  getProject(key: string): Project | null {
    const row = this.db
      .query<ProjectRow, [string]>(`${Store.PROJECT_SELECT} WHERE key = ?`)
      .get(key);
    return row ? Store.toProject(row) : null;
  }

  /**
   * CR-CRU-012 §S1b — the DEFAULT listing excludes archived projects;
   * `archived: true` is the manager-only view listing ONLY archived ones.
   */
  listProjects(archived = false): Project[] {
    const rows = this.db
      .query<ProjectRow, []>(
        `${Store.PROJECT_SELECT}
         WHERE archived_at IS ${archived ? "NOT NULL" : "NULL"}
         ORDER BY created_at ASC, rowid ASC`,
      )
      .all();
    return rows.map(Store.toProject);
  }

  /**
   * CR-CRU-130 §S4 — the milestone types this project may record: what it
   * DECLARED, over the seed it starts from, plus the reserved pair. The ONE
   * read every caller uses — the validator, the refusal that publishes the set
   * and the help[] the refusal hands back.
   */
  acceptedMilestoneTypes(key: string): string[] {
    return milestoneVocabulary(this.getProject(key)?.milestoneTypes ?? []);
  }

  /**
   * §S1 — a project's metadata map (`{}` when it holds none), keys sorted.
   */
  getProjectMetadata(key: string): Record<string, string> {
    const rows = this.db
      .query<{ meta_key: string; meta_value: string }, [string]>(
        `SELECT meta_key, meta_value FROM project_metadata WHERE project_key = ? ORDER BY meta_key`,
      )
      .all(key);
    const metadata: Record<string, string> = {};
    for (const row of rows) metadata[row.meta_key] = row.meta_value;
    return metadata;
  }

  /**
   * §S2 — apply a metadata write in ONE transaction: each `set` key is
   * upserted (last write wins), each `unset` key deleted (absent is a no-op).
   * Validation lives at the route boundary, so reaching here means the write
   * is authorised and well-formed. Answers the whole map after the write and
   * whether any row actually changed; a change notifies the `projects` stream
   * after the transaction commits, as every project write does.
   */
  applyProjectMetadata(
    key: string,
    change: { set: Record<string, string>; unset: string[] },
  ): { metadata: Record<string, string>; changed: boolean } {
    let changed = false;
    writeTransaction(this.db, () => {
      for (const [metaKey, value] of Object.entries(change.set)) {
        const result = this.db
          .query(
            `INSERT INTO project_metadata (project_key, meta_key, meta_value) VALUES (?, ?, ?)
             ON CONFLICT(project_key, meta_key) DO UPDATE SET meta_value = excluded.meta_value
             WHERE meta_value IS NOT excluded.meta_value`,
          )
          .run(key, metaKey, value);
        if (result.changes > 0) changed = true;
      }
      for (const metaKey of change.unset) {
        const result = this.db
          .query(`DELETE FROM project_metadata WHERE project_key = ? AND meta_key = ?`)
          .run(key, metaKey);
        if (result.changes > 0) changed = true;
      }
    })();
    if (changed) this.emit("projects", key);
    return { metadata: this.getProjectMetadata(key), changed };
  }

  /** CR-CRU-012 §S1b — is the project currently archived? (false if unknown). */
  isArchived(key: string): boolean {
    const row = this.db
      .query<{ archived_at: number | null }, [string]>(
        `SELECT archived_at FROM projects WHERE key = ?`,
      )
      .get(key);
    return row !== null && row.archived_at !== null;
  }

  /**
   * CR-CRU-012 §S1b — archive a project (sets archived_at; records are never
   * deleted). Idempotent: returns whether the state actually changed.
   */
  archiveProject(key: string): boolean {
    const result = this.db
      .query(`UPDATE projects SET archived_at = ? WHERE key = ? AND archived_at IS NULL`)
      .run(Date.now(), key);
    if (result.changes > 0) {
      this.emit("projects", key);
      return true;
    }
    return false;
  }

  /**
   * CR-CRU-012 §S1 — apply a PATCH of editable project parameters in ONE
   * UPDATE. `liveness` is a PARTIAL override MERGED over any existing stored
   * partial (a t1-only patch never blows away a stored t2/t3 override, and
   * unspecified thresholds keep falling through to DEFAULT_LIVENESS in
   * livenessConfig). Returns whether anything actually changed — an identical
   * patch is a no-op with no row churn and no SSE emit. Retention is
   * non-retroactive by design: enforcement runs on the NEXT ingest
   * (recordTestEvent → enforceRetention), never here.
   */
  updateProject(key: string, patch: ProjectPatch): boolean {
    const existing = this.getProject(key);
    if (existing === null) return false;
    const nextLiveness =
      patch.liveness !== undefined
        ? { ...existing.liveness, ...patch.liveness }
        : existing.liveness;
    const existingAllow =
      existing.allowRunDeletion !== undefined ? (existing.allowRunDeletion ? 1 : 0) : null;
    // CR-CRU-130 §S4 — the declaration is replaced WHOLE or left alone; it
    // lives in its own table, so it is compared as the text that table holds.
    const existingTypesJson =
      existing.milestoneTypes !== undefined ? JSON.stringify(existing.milestoneTypes) : null;
    const nextTypesJson =
      patch.milestoneTypes !== undefined ? JSON.stringify(patch.milestoneTypes) : existingTypesJson;
    const next = {
      name: patch.name ?? existing.name,
      type: patch.type ?? existing.type,
      sutRoot: patch.sutRoot ?? existing.sutRoot,
      livenessJson: nextLiveness !== undefined ? JSON.stringify(nextLiveness) : null,
      // CR-CRU-131 §S2 — PRESENCE decides, not truthiness: a patch that names
      // `retention` writes exactly what it named (`null` CLEARS the override,
      // `0` is a cap of zero), and one that does not name it leaves the stored
      // cap alone — including a stored zero, which `??` on the patched value
      // would have silently wiped.
      retention:
        patch.retention !== undefined ? patch.retention : (existing.retention ?? null),
      // CR-CRU-008 §S4 — guarded-deletion config gate (1/0; NULL = never set).
      allowRunDeletion:
        patch.allowRunDeletion !== undefined ? (patch.allowRunDeletion ? 1 : 0) : existingAllow,
    };
    const unchanged =
      next.name === existing.name &&
      next.type === existing.type &&
      next.sutRoot === existing.sutRoot &&
      next.livenessJson ===
        (existing.liveness !== undefined ? JSON.stringify(existing.liveness) : null) &&
      next.retention === (existing.retention ?? null) &&
      next.allowRunDeletion === existingAllow &&
      nextTypesJson === existingTypesJson;
    if (unchanged) return false;
    if (patch.milestoneTypes !== undefined && nextTypesJson !== existingTypesJson) {
      this.db
        .query(
          `INSERT INTO project_milestone_types (project_key, types_json) VALUES (?, ?)
           ON CONFLICT(project_key) DO UPDATE SET types_json = excluded.types_json`,
        )
        .run(key, JSON.stringify(patch.milestoneTypes));
    }
    this.db
      .query(
        `UPDATE projects SET name = ?, type = ?, sut_root = ?, liveness = ?, retention = ?,
                             allow_run_deletion = ?
         WHERE key = ?`,
      )
      .run(
        next.name,
        next.type,
        next.sutRoot,
        next.livenessJson,
        next.retention,
        next.allowRunDeletion,
        key,
      );
    this.emit("projects", key);
    return true;
  }

  /** CR-CRU-012 §S1b — unarchive: restores full visibility. Idempotent. */
  unarchiveProject(key: string): boolean {
    const result = this.db
      .query(`UPDATE projects SET archived_at = NULL WHERE key = ? AND archived_at IS NOT NULL`)
      .run(key);
    if (result.changes > 0) {
      this.emit("projects", key);
      return true;
    }
    return false;
  }

  /**
   * CR-CRU-052 §S1 — irreversible project teardown: remove the project row
   * and EVERY row keyed to it (events, agents, plans, plan_cycles, rollups)
   * in ONE transaction, so a mid-cascade failure leaves NOTHING partially
   * removed (same fold+delete atomicity guarantee as enforceRetention). Both
   * §S1 gates — archived-first and userApproved — live at the route boundary;
   * reaching this method means the deletion is already authorized.
   *
   * One `DELETE FROM <table> WHERE project_key = ?` per dependent table, the
   * established style (clearEvents / enforceRetention), dependents before the
   * parent row. Returns the per-table deleted counts so a caller can ASSERT
   * the cascade rather than assume it.
   */
  deleteProjectCascade(key: string): ProjectDeleteCounts {
    const counts: ProjectDeleteCounts = {
      events: 0,
      agents: 0,
      plans: 0,
      planCycles: 0,
      rollups: 0,
    };
    writeTransaction(this.db, () => {
      // CR-CRU-129 §S1 — the project's records die with it too. Folded into
      // the SAME `events` count: `ProjectDeleteCounts` is the CR-CRU-052 wire
      // shape and stays it, and the number still means "every event row this
      // project had" wherever the row was stored.
      // Its runs' detail rows go first, while the runs that name them remain.
      this.deleteProjectRunDetail(key);
      counts.events = ["events", "milestones", "gates"].reduce(
        (total, table) =>
          total + this.db.query(`DELETE FROM ${table} WHERE project_key = ?`).run(key).changes,
        0,
      );
      counts.agents = this.db.query(`DELETE FROM agents WHERE project_key = ?`).run(key).changes;
      counts.plans = this.db.query(`DELETE FROM plans WHERE project_key = ?`).run(key).changes;
      counts.planCycles = this.db
        .query(`DELETE FROM plan_cycles WHERE project_key = ?`)
        .run(key).changes;
      counts.rollups = this.db.query(`DELETE FROM rollups WHERE project_key = ?`).run(key).changes;
      // CR-CRU-200 §S2 — its runs' held streams and live state go first,
      // while the runs that name them remain.
      deleteProjectRunStreams(this.db, key);
      // CR-CRU-017 §S1 — issued runs die with their project. Not a reported
      // count: `ProjectDeleteCounts` is the CR-CRU-052 wire shape and stays it.
      this.db.query(`DELETE FROM runs WHERE project_key = ?`).run(key);
      // CR-CRU-162 §G4 — and so do its gate decisions: not a reported count.
      this.db.query(`DELETE FROM gate_decisions WHERE project_key = ?`).run(key);
      // CR-CRU-130 §S4 — and so does the vocabulary it declared, for the same
      // reason and on the same terms: not a reported count.
      this.db.query(`DELETE FROM project_milestone_types WHERE project_key = ?`).run(key);
      // §S1 — its metadata dies with it, on the same terms: not a reported count.
      this.db.query(`DELETE FROM project_metadata WHERE project_key = ?`).run(key);
      // And the reasons its plans closed over a red gate, with those plans.
      this.db.query(`DELETE FROM plan_gate_acceptances WHERE project_key = ?`).run(key);
      // Its queue and the declaration journal that holds each CR's points and
      // facts: not a reported count.
      this.db.query(`DELETE FROM queue_declarations WHERE project_key = ?`).run(key);
      this.db.query(`DELETE FROM queue_entries WHERE project_key = ?`).run(key);
      // Its agents' sessions: records, which only the project's deletion removes.
      deleteProjectSessions(this.db, key);
      // Its interactions: records, which only the project's deletion removes.
      deleteProjectInteractions(this.db, key);
      // Its waves' budget journal: not a reported count.
      deleteProjectWaveBudgets(this.db, key);
      // Its goals and their journal: not a reported count.
      deleteProjectGoals(this.db, key);
      this.db.query(`DELETE FROM projects WHERE key = ?`).run(key);
    })();
    // Emitted only after the transaction COMMITS — a rolled-back teardown
    // must never tell the dashboard something changed.
    this.emit("projects", key);
    this.emit("agents", key);
    this.emit("events", key);
    return counts;
  }

  // ── Agent sessions (records: retention never reaches them) ─────────────

  /**
   * Start a session and upsert its agent's live row as a registration does:
   * its role, and its cycle when the session has one; a session with no cycle
   * binds the row to none, and leaves in place a cycle the agent registered
   * with. An earlier session the agent holds open is ended as `unknown`. The
   * route has validated every fact and the binding.
   */
  startAgentSession(projectKey: string, start: SessionStart): string {
    const startedAt = start.startedAt ?? Date.now();
    const id = writeTransaction(this.db, () => {
      const sessionId = insertSession(this.db, projectKey, { ...start, startedAt }, this.statusReading(projectKey));
      if (start.spend !== undefined) this.keepSpendTelemetry(projectKey, sessionId, start.spend);
      this.touchAgent(projectKey, start.agentId, {
        role: start.role,
        ...(start.cycleId !== undefined ? { boundCycleId: start.cycleId } : {}),
      });
      return sessionId;
    })();
    this.emit("sessions", projectKey);
    return id;
  }

  // ── Orchestrator events (records: retention never reaches them) ────────

  /**
   * Record an orchestrator's event, timed now when it gives no time. Its
   * reporter is not an agent row: none is made or touched. The route has
   * validated every fact and resolved its CR. Answers the event's id.
   */
  recordOrchestratorEvent(projectKey: string, report: OrchestratorEventReport): number {
    const id = insertOrchestratorEvent(this.db, projectKey, { ...report, at: report.at ?? Date.now() });
    this.emit("events", projectKey);
    return id;
  }

  /** One page of the project's orchestrator events under `filter`, newest first. */
  orchestratorEvents(
    projectKey: string,
    filter: OrchestratorEventFilter,
    page: { before: number | null; limit: number },
  ): OrchestratorEventsPage {
    return orchestratorEventsPage(this.db, projectKey, filter, page);
  }

  // ── Sandesh's messages (board-level records: retention and a project's
  //    deletion never reach them) ─────────────────────────────────────────

  /**
   * File a Sandesh message in one transaction, whole or not at all; a repeat
   * of its `(store, id)` adds nothing. A new one is announced on `events` to
   * each board project its metadata maps to a Sandesh project the message
   * names, once each. Answers whether it was filed. The route has validated
   * every field.
   */
  recordSandeshMessage(message: SandeshMessageReport): boolean {
    const filed = writeTransaction(this.db, () => insertSandeshMessage(this.db, message))();
    if (!filed) return false;
    const concerned = new Set<string>();
    for (const mapped of sandeshMapping(this.db, projectsNamed(message)).values()) {
      for (const project of mapped) concerned.add(project.key);
    }
    for (const key of concerned) this.emit("events", key);
    return true;
  }

  /** One page of the messages the project's `SANDESH_PROJECT` names, newest first. */
  sandeshMessages(
    projectKey: string,
    window: TimeWindow,
    page: { before: number | null; limit: number },
  ): SandeshMessagesPage {
    return sandeshMessagesPage(this.db, projectKey, window, page);
  }

  /** One session of the project by its id, with its telemetry, or null. */
  getAgentSession(projectKey: string, sessionId: string): AgentSession | null {
    const session = sessionById(this.db, projectKey, sessionId, this.statusReading(projectKey));
    return session === null ? null : withDerivedCost(session, resolvePrices());
  }

  /**
   * One page of a session's state and spend reports: those older than the
   * cursor `before` (the newest when null), at most `limit`, newest first.
   */
  agentSessionTelemetry(
    projectKey: string,
    sessionId: string,
    page: { before: number | null; limit: number },
  ): TelemetryPage {
    return telemetryPage(this.db, projectKey, sessionId, page);
  }

  /** The agent a session of the project is for, whether it has ended, and its start; null when the project holds no such session. */
  agentSessionHolder(
    projectKey: string,
    sessionId: string,
  ): { agentId: string; ended: boolean; startedAt: number } | null {
    return sessionHolder(this.db, projectKey, sessionId);
  }

  /** The id of the agent's open session in the project, or null. */
  openAgentSessionId(projectKey: string, agentId: string): string | null {
    return openSessionIdOf(this.db, projectKey, agentId);
  }

  /** The timeline's data layer over this store's connection (src/timeline-sqlite.ts). */
  timelineData(): TimelineData {
    return createSqliteTimeline(this.db, { telemetryCap: () => resolveLimit("telemetry_retention") });
  }

  /** Every session of the project that names a CR, as what its cost and cap are read from: one statement. */
  listSessionCostFacts(projectKey: string): SessionCostFacts[] {
    return sessionCostFacts(this.db, projectKey);
  }

  /**
   * What the indices of the CRs named are read from, each part seeking those
   * CRs alone: their plans (whether each merged, and the fix cycles worked on
   * it, an aborted plan's included, a skipped one not), their sessions, and
   * their orchestrator events counted by type. Three statements.
   */
  listActivityRows(
    projectKey: string,
    crs: readonly string[],
  ): { plans: ActivityPlan[]; sessions: ActivitySession[]; events: ActivityEventCount[] } {
    const plans = this.db
      .query<{ cr: string; merged: number; fixes: number }, [string, string]>(
        `SELECT p.cr,
                (p.status = 'closed' AND p.merge_commit IS NOT NULL) AS merged,
                (SELECT COUNT(*) FROM plan_cycles c
                  WHERE c.project_key = p.project_key AND c.plan_id = p.plan_id
                    AND c.kind = 'fix' AND c.status IN ('active', 'done', 'failed')) AS fixes
           FROM plans p
          WHERE p.project_key = ? AND p.cr IN (SELECT value FROM json_each(?))`,
      )
      .all(projectKey, JSON.stringify(crs))
      .map((row) => ({ cr: row.cr, merged: row.merged === 1, fixCyclesWorked: row.fixes }));
    return {
      plans,
      sessions: sessionActivityFacts(this.db, projectKey, crs),
      events: eventCountsByCr(this.db, projectKey, crs),
    };
  }

  /** Every wave budget row of the project, declarations and withdrawals, oldest first: one statement. */
  listWaveBudgetRows(projectKey: string): StoredBudgetRow[] {
    return budgetRows(this.db, projectKey);
  }

  /**
   * Declare a wave's budget, or withdraw it with `usd` null, journalled with
   * its author and the time now. Answers whether it changed what stands.
   */
  declareWaveBudget(
    projectKey: string,
    budget: { release: string; wave: string; usd: number | null; author: string },
  ): boolean {
    return writeTransaction(this.db, () => writeBudget(this.db, projectKey, { ...budget, at: Date.now() }))();
  }

  // ── A project's goals (records: only the project's deletion removes them) ──

  /** Every goal of the project, withdrawn ones too, in the order first registered. */
  listGoals(projectKey: string): Goal[] {
    return goalRows(this.db, projectKey);
  }

  /** One goal of the project with its journal, newest last; undefined when never registered. */
  getGoal(projectKey: string, id: string): { goal: Goal; journal: GoalJournalRow[] } | undefined {
    const goal = goalRow(this.db, projectKey, id);
    return goal === undefined ? undefined : { goal, journal: goalJournal(this.db, projectKey, id) };
  }

  /**
   * Register, change or withdraw a goal, journalled with its author and the
   * time now, in one transaction. A change is told on the live feed as the
   * queue's is, once it commits.
   */
  writeGoal(projectKey: string, write: GoalWrite, author: string): GoalWriteOutcome {
    const outcome = writeTransaction(this.db, () => writeGoal(this.db, projectKey, write, author, Date.now()))();
    if ("changed" in outcome && outcome.changed) this.emit("events", projectKey);
    return outcome;
  }

  // ── Plan quota (records: board-wide; a project's deletion keeps them) ──

  /**
   * Keep a quota report from a project's agent, stamped with the board's
   * clock, and announce it to every live page, whichever project it shows.
   * The route has validated every fact and the project.
   */
  reportQuota(projectKey: string, report: QuotaReport): void {
    writeTransaction(this.db, () => writeQuotaReport(this.db, projectKey, report, Date.now()))();
    this.emit("quota");
  }

  /** Every plan the board holds, with its windows and their shares by project, priced now. */
  readQuota(): QuotaPlanRead[] {
    return readQuotaPlans(this.db, resolvePrices(), Date.now());
  }

  /** The project's sessions under `filter`, newest start first. */
  listAgentSessions(projectKey: string, filter: SessionFilter = {}): AgentSession[] {
    const prices = resolvePrices();
    return listSessions(this.db, projectKey, filter, this.statusReading(projectKey)).map((session) =>
      withDerivedCost(session, prices),
    );
  }

  /**
   * A spend report on a session of the project: the latest totals win, and a
   * report that moves them is kept as telemetry. On an open session it is a
   * sign of life; spend after an end reaches that session's totals alone, and
   * its last sign of life stands. Answers whether any figure moved.
   */
  reportAgentSessionSpend(projectKey: string, sessionId: string, spend: SessionSpend): boolean {
    const ended = sessionHolder(this.db, projectKey, sessionId)?.ended ?? false;
    const changed = writeTransaction(this.db, () => {
      const moved = writeSpend(this.db, projectKey, sessionId, spend);
      if (moved) this.keepSpendTelemetry(projectKey, sessionId, spend);
      return moved;
    })();
    if (!ended) this.signOfLife(projectKey, sessionId);
    if (changed) this.emit("sessions", projectKey);
    return changed;
  }

  /**
   * A state report on an open session of the project: its latest state, kept
   * as telemetry when it moved, and shown on the live agent as its message. A
   * repeat is still a sign of life. An ended session takes none: `ended`.
   */
  reportAgentSessionState(
    projectKey: string,
    sessionId: string,
    report: SessionStateReport,
  ): { ended: true } | { ended: false; changed: boolean } {
    const holder = sessionHolder(this.db, projectKey, sessionId);
    if (holder === null) throw new Error(`session ${sessionId} is not held by project ${projectKey}`);
    if (holder.ended) return { ended: true };
    const at = Date.now();
    const changed = writeTransaction(this.db, () => {
      const moved = writeState(this.db, projectKey, sessionId, report, at);
      if (moved) {
        recordTelemetry(
          this.db,
          projectKey,
          sessionId,
          { kind: "state", ...report, at },
          resolveLimit("telemetry_retention"),
        );
      }
      return moved;
    })();
    const message = report.message === undefined ? report.state : `${report.state}: ${report.message}`;
    this.signOfLife(projectKey, sessionId, message);
    if (changed) this.emit("sessions", projectKey);
    return { ended: false, changed };
  }

  /** A spend report kept as telemetry, as reported, under the project's telemetry cap. */
  private keepSpendTelemetry(projectKey: string, sessionId: string, spend: SessionSpend): void {
    recordTelemetry(
      this.db,
      projectKey,
      sessionId,
      { kind: "spend", spend, at: Date.now() },
      resolveLimit("telemetry_retention"),
    );
  }

  /** What the project's sessions' status is read against now. */
  private statusReading(projectKey: string): StatusReading {
    return { now: Date.now(), tombstoneAfterMs: this.livenessConfig(projectKey).tombstoneAfterMs };
  }

  /**
   * End a session of the project. An end given no time ends now, or at the
   * session's start when that is later. An end's spend is written as a spend
   * report; a refused end writes nothing. Answers the end's outcome and
   * whether the session changed.
   */
  endAgentSession(
    projectKey: string,
    sessionId: string,
    end: SessionEnd,
  ): { outcome: EndOutcome; changed: boolean } {
    const result = writeTransaction(this.db, () => {
      const holder = sessionHolder(this.db, projectKey, sessionId);
      if (holder === null) throw new Error(`session ${sessionId} is not held by project ${projectKey}`);
      const outcome = writeEnd(
        this.db,
        projectKey,
        sessionId,
        { ...end, endedAt: end.endedAt ?? Math.max(Date.now(), holder.startedAt) },
        { endedAt: end.endedAt !== undefined },
      );
      if (outcome.kind === "differs") return { outcome, changed: false };
      if (outcome.kind === "ended") this.recordSessionPlan(projectKey, sessionId);
      const spent = end.spend !== undefined && writeSpend(this.db, projectKey, sessionId, end.spend);
      if (spent) this.keepSpendTelemetry(projectKey, sessionId, end.spend!);
      return { outcome, changed: outcome.kind === "ended" || spent };
    })();
    // A repeat of a stored end comes after the end: the session's last sign of life stands.
    if (result.outcome.kind === "ended") this.signOfLife(projectKey, sessionId);
    if (result.changed) this.emit("sessions", projectKey);
    return result;
  }

  /**
   * The plan a session's end belongs to, kept on the session as its end is
   * recorded: its cycle's plan; for a session naming only its CR, the CR's
   * open plan, else its latest; else none. A plan filed after the end never
   * takes it.
   */
  private recordSessionPlan(projectKey: string, sessionId: string): void {
    this.db
      .query(
        `UPDATE agent_sessions SET plan_id = CASE
            WHEN cycle_id IS NOT NULL THEN (
              SELECT c.plan_id FROM plan_cycles AS c
               WHERE c.project_key = agent_sessions.project_key AND c.cycle_id = agent_sessions.cycle_id)
            WHEN cr IS NOT NULL THEN (
              SELECT p.plan_id FROM plans AS p
               WHERE p.project_key = agent_sessions.project_key AND p.cr = agent_sessions.cr
               ORDER BY p.status = 'open' DESC, p.plan_id DESC LIMIT 1)
          END
          WHERE project_key = ? AND id = ?`,
      )
      .run(projectKey, sessionId);
  }

  /**
   * A report on a session that had not ended before it is its sign of life: it
   * refreshes its agent's live row, and with it the agent's open sessions, when
   * that row still stands; else the session alone. A report after the end is
   * none.
   */
  private signOfLife(projectKey: string, sessionId: string, message?: string): void {
    const holder = sessionHolder(this.db, projectKey, sessionId);
    if (holder === null) return;
    if (this.hasAgent(projectKey, holder.agentId)) {
      this.touchAgent(projectKey, holder.agentId, message !== undefined ? { message } : undefined);
    } else {
      seeSession(this.db, projectKey, sessionId, Date.now());
    }
  }

  private static toProject(row: ProjectRow): Project {
    return {
      key: row.key,
      name: row.name,
      type: row.type === "frontend" ? "frontend" : "backend",
      sutRoot: row.sut_root,
      createdAt: row.created_at,
      ...(row.liveness !== null ? { liveness: JSON.parse(row.liveness) } : {}),
      ...(row.retention !== null ? { retention: row.retention } : {}),
      // CR-CRU-008 §S4 — key ABSENT when never set (fresh projects stay
      // absent/false on the wire, matching the AC).
      ...(row.allow_run_deletion !== null
        ? { allowRunDeletion: row.allow_run_deletion === 1 }
        : {}),
      // CR-CRU-130 §S4 — key ABSENT until the project declares a vocabulary of
      // its own; the seeded words it starts with are not its declaration.
      ...(row.milestone_types !== null && row.milestone_types !== undefined
        ? { milestoneTypes: JSON.parse(row.milestone_types) as string[] }
        : {}),
      // §S3 — key ABSENT when the project holds no metadata, as
      // `milestoneTypes` is.
      ...(row.metadata_json !== null &&
      row.metadata_json !== undefined &&
      row.metadata_json !== "{}"
        ? { metadata: JSON.parse(row.metadata_json) as Record<string, string> }
        : {}),
    };
  }

  // ── Agents ────────────────────────────────────────────────────────────

  touchAgent(projectKey: string, agentId: string, opts?: TouchAgentOpts): Agent {
    const now = Date.now();
    // Every touch is the agent's sign of life, and so its open sessions' too.
    seeOpenSessions(this.db, projectKey, agentId, now);
    const existing = this.db
      .query<AgentRow, [string, string]>(
        `SELECT * FROM agents WHERE project_key = ? AND agent_id = ?`,
      )
      .get(projectKey, agentId);

    if (existing === null) {
      const agent: Agent = {
        agentId,
        projectKey,
        status: opts?.status ?? "online",
        message: opts?.outcome ?? opts?.message ?? "",
        identity: opts?.identity ?? {},
        firstSeen: now,
        lastSeen: now,
        // CR-CRU-044 §S1 — key ABSENT when never declared (a role-less
        // ingest that creates the row must not fabricate one).
        ...(opts?.role !== undefined ? { role: opts.role } : {}),
        // CR-CRU-056 §S1 — same contract for the cycle binding: ABSENT when
        // the creating touch declared none.
        ...(opts?.boundCycleId !== undefined ? { boundCycleId: opts.boundCycleId } : {}),
        ...(opts?.outcome !== undefined ? { lastOutcome: opts.outcome, lastOutcomeAt: now } : {}),
      };
      this.db
        .query(
          `INSERT INTO agents (project_key, agent_id, status, message, identity, first_seen, last_seen, role, bound_cycle_id,
             last_outcome, last_outcome_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          agent.projectKey,
          agent.agentId,
          agent.status,
          agent.message,
          JSON.stringify(agent.identity),
          agent.firstSeen,
          agent.lastSeen,
          agent.role ?? null,
          agent.boundCycleId ?? null,
          agent.lastOutcome ?? null,
          agent.lastOutcomeAt ?? null,
        );
      this.emit("agents", projectKey);
      return agent;
    }

    const storedIdentity = JSON.parse(existing.identity) as AgentIdentity;
    const agent: Agent = {
      agentId,
      projectKey,
      status: opts?.status ?? (existing.status === "busy" ? "busy" : "online"),
      message: opts?.outcome ?? opts?.message ?? existing.message,
      identity: opts?.identity !== undefined ? { ...storedIdentity, ...opts.identity } : storedIdentity,
      firstSeen: existing.first_seen,
      lastSeen: now,
      // CR-CRU-044 §S1(c) — PRESERVE on update (same precedent as identity
      // above): a role-less touch (every ingest, every heartbeat) must never
      // blank the role the agent declared at registration.
      ...(opts?.role !== undefined
        ? { role: opts.role }
        : existing.role !== null && existing.role !== undefined
          ? { role: existing.role as AgentRole }
          : {}),
      // CR-CRU-056 §S1 — PRESERVE on update (same contract as role above):
      // a binding-less touch (every ingest, every heartbeat) must never blank
      // the cycle the agent bound at registration.
      ...(opts?.boundCycleId !== undefined
        ? { boundCycleId: opts.boundCycleId }
        : existing.bound_cycle_id !== null && existing.bound_cycle_id !== undefined
          ? { boundCycleId: existing.bound_cycle_id }
          : {}),
      // Only an ingest route's outcome moves the last outcome; any other touch keeps it.
      ...(opts?.outcome !== undefined
        ? { lastOutcome: opts.outcome, lastOutcomeAt: now }
        : Store.outcomeOf(existing)),
    };
    this.db
      .query(
        `UPDATE agents SET status = ?, message = ?, identity = ?, last_seen = ?, role = ?, bound_cycle_id = ?,
           last_outcome = ?, last_outcome_at = ?
         WHERE project_key = ? AND agent_id = ?`,
      )
      .run(
        agent.status,
        agent.message,
        JSON.stringify(agent.identity),
        agent.lastSeen,
        agent.role ?? null,
        agent.boundCycleId ?? null,
        agent.lastOutcome ?? null,
        agent.lastOutcomeAt ?? null,
        projectKey,
        agentId,
      );
    this.emit("agents", projectKey);
    return agent;
  }

  removeAgent(projectKey: string | undefined, agentId: string): void {
    const result =
      projectKey === undefined
        ? this.db.query(`DELETE FROM agents WHERE agent_id = ?`).run(agentId)
        : this.db
            .query(`DELETE FROM agents WHERE project_key = ? AND agent_id = ?`)
            .run(projectKey, agentId);
    // CR-CRU-003 §7 — emit only when the DELETE actually removed ≥ 1 row.
    if (result.changes > 0) {
      this.emit("agents", projectKey);
    }
  }

  /**
   * Single-row lookup with the same lazy-prune semantics as listAgents:
   * a row past its prune window is deleted and reported absent (null).
   * CR-CRU-011 §S1 — lets the unregister handler snapshot firstSeen
   * BEFORE removeAgent hard-deletes the row.
   */
  getAgent(projectKey: string, agentId: string, now: number = Date.now()): Agent | null {
    const row = this.db
      .query<AgentRow, [string, string]>(
        `SELECT * FROM agents WHERE project_key = ? AND agent_id = ?`,
      )
      .get(projectKey, agentId);
    if (row === null) return null;
    const agent = Store.toAgent(row);
    // Its open sessions are read only for a row silent past its prune window:
    // an orchestrator's open session keeps it.
    const holding = (): OpenSessionHolding | undefined =>
      openSessionHolders(this.db, projectKey, agentId).get(`${projectKey}\u0000${agentId}`);
    if (this.livenessOf(agent, now) === "pruned" && this.livenessOf(agent, now, holding()) === "pruned") {
      this.removeAgent(projectKey, agentId);
      return null;
    }
    return agent;
  }

  /**
   * Single-row existence check with the same lazy-prune semantics as
   * listAgents: a row past its prune window is deleted and reported absent.
   */
  hasAgent(projectKey: string, agentId: string, now: number = Date.now()): boolean {
    return this.getAgent(projectKey, agentId, now) !== null;
  }

  listAgents(projectKey?: string, now: number = Date.now()): LiveAgent[] {
    // CR-CRU-012 §S1b — archived projects' agents are excluded (not deleted).
    const rows =
      projectKey === undefined
        ? this.db
            .query<AgentRow, []>(
              `SELECT * FROM agents WHERE ${Store.NOT_ARCHIVED_SUBQUERY}
               ORDER BY last_seen DESC, rowid DESC`,
            )
            .all()
        : this.db
            .query<AgentRow, [string]>(
              `SELECT * FROM agents WHERE project_key = ? AND ${Store.NOT_ARCHIVED_SUBQUERY}
               ORDER BY last_seen DESC, rowid DESC`,
            )
            .all(projectKey);

    // Every open session's holder, read once for the whole list.
    const holders = openSessionHolders(this.db, projectKey);
    const live: LiveAgent[] = [];
    for (const row of rows) {
      const agent = Store.toAgent(row);
      const liveness = this.livenessOf(agent, now, holders.get(`${agent.projectKey}\u0000${agent.agentId}`));
      if (liveness === "pruned") {
        // §S3 lazy prune — physically delete the row, exclude from results.
        this.removeAgent(agent.projectKey, agent.agentId);
        continue;
      }
      live.push({ ...agent, liveness });
    }
    return live;
  }

  // ── Events (§S2) ──────────────────────────────────────────

  recordTestEvent(
    projectKey: string,
    agentId: string,
    run: TestRun,
    meta?: RecordEventMeta,
  ): RunEvent {
    // A tree is stored as rows of the codecs' own types; one that does not fit
    // them is refused before anything is written, the agent row included.
    const refusal = invalidSuiteTreeNode(run.tree);
    if (refusal !== null) throw new Error(`run NOT stored: ${refusal}`);
    // §S3 implicit heartbeat — creates the agent row if new, bumps lastSeen.
    // §S2/G4 — and the SERVER, which recorded the ingest, writes its outcome
    // onto the agent: the client's last heartbeat (`ingesting…`) never
    // outlives the run it narrated.
    this.touchAgent(projectKey, agentId, { outcome: ingestOutcome(run.summary) });
    // Discard-on-fail: coverage from a failing run is meaningless, and its
    // files go with it.
    const keepsCoverage = run.coverage !== undefined && run.summary.failed === 0;
    const event: RunEvent = {
      id: this.nextEventId(),
      projectKey,
      agentId,
      kind: "test",
      tier: meta?.tier ?? "unit",
      timestamp: Date.now(),
      summary: run.summary,
      tree: run.tree,
      ...(keepsCoverage ? { coverage: run.coverage } : {}),
      ...(keepsCoverage && run.coverageFiles !== undefined
        ? { coverageFiles: positionCoverageFiles(run.coverageFiles) }
        : {}),
      // CR-CRU-038 §S2b — run-level raw output; UNLIKE coverage, retained even
      // on a failing ingest (failure diagnostics matter most on red runs).
      ...(run.raw !== undefined ? { raw: run.raw } : {}),
      ...(meta?.stack !== undefined ? { stack: meta.stack } : {}),
      ...(meta?.framework !== undefined ? { framework: meta.framework } : {}),
      ...(meta?.codec !== undefined ? { codec: meta.codec } : {}),
      ...(meta?.name !== undefined ? { name: meta.name } : {}),
      ...(meta?.release !== undefined ? { release: meta.release } : {}),
      ...(meta?.context !== undefined ? { context: meta.context } : {}),
      // CR-CRU-057 §S1 — a stamped role is DECLARED data by construction.
      ...(meta?.role !== undefined ? { role: meta.role, roleInferred: false } : {}),
      // CR-CRU-017 §S1 — the closed run's lifecycle; absent on a single-shot.
      ...(meta?.lifecycle !== undefined
        ? { startedAt: meta.lifecycle.startedAt, runtimeMs: meta.lifecycle.runtimeMs }
        : {}),
      ...(meta?.incomplete !== undefined ? { incomplete: meta.incomplete } : {}),
      ...(meta?.leaks && meta.leaks.length > 0 ? { leaks: meta.leaks } : {}),
    };
    this.insertEvent(event);
    return event;
  }

  recordCompileEvent(
    projectKey: string,
    agentId: string,
    compile: CompileReport,
    meta?: Pick<
      RecordEventMeta,
      "tier" | "stack" | "framework" | "context" | "codec" | "role" | "lifecycle" | "release" | "lint"
    >,
  ): RunEvent {
    // A compile report is stored as rows; a value that is not one is refused
    // before anything is written, the agent row included.
    const refusal = invalidCompileReport(compile);
    if (refusal !== null) throw new Error(`compile NOT stored: ${refusal}`);
    // §S3 implicit heartbeat — creates the agent row if new, bumps lastSeen;
    // and, as a test ingest does, the server writes the compile outcome onto
    // the agent, so a run that ended in a compile ingest never reads
    // `ingesting…`.
    this.touchAgent(projectKey, agentId, { outcome: compileOutcome(compile, meta?.lint) });
    const event: RunEvent = {
      id: this.nextEventId(),
      projectKey,
      agentId,
      kind: "compile",
      tier: meta?.tier ?? "unit",
      timestamp: Date.now(),
      compile,
      ...(meta?.lint !== undefined ? { lint: meta.lint } : {}),
      ...(meta?.codec !== undefined ? { codec: meta.codec } : {}),
      ...(meta?.release !== undefined ? { release: meta.release } : {}),
      ...(meta?.stack !== undefined ? { stack: meta.stack } : {}),
      ...(meta?.framework !== undefined ? { framework: meta.framework } : {}),
      ...(meta?.context !== undefined ? { context: meta.context } : {}),
      // CR-CRU-057 §S1 — a stamped role is DECLARED data by construction.
      ...(meta?.role !== undefined ? { role: meta.role, roleInferred: false } : {}),
      // CR-CRU-017 §S1 — the closed run's lifecycle; absent on a single-shot.
      ...(meta?.lifecycle !== undefined
        ? { startedAt: meta.lifecycle.startedAt, runtimeMs: meta.lifecycle.runtimeMs }
        : {}),
    };
    this.insertEvent(event);
    return event;
  }

  /**
   * CR-CRU-011 §S1 — append a lifecycle event (real registration or
   * unregistration; never heartbeats-on-existing). Flows through retention
   * like any event; foldIntoRollup skips it (contributes zero runs).
   */
  recordLifecycleEvent(
    projectKey: string,
    agentId: string,
    action: "registered" | "unregistered",
    firstSeen?: number,
    role?: AgentRole,
    cycleId?: number,
  ): RunEvent {
    const event: RunEvent = {
      id: this.nextEventId(),
      projectKey,
      agentId,
      kind: "lifecycle",
      tier: "unit",
      timestamp: Date.now(),
      action,
      ...(firstSeen !== undefined ? { firstSeen } : {}),
      // CR-CRU-094 §S2 — the cycle the agent was bound to, captured by the
      // route from the binding the row still held, so the register/unregister
      // pair records who worked WHICH CYCLE in which role after the row is
      // gone (deleted, or pruned for silence) and for an agent that ingested
      // nothing. TOP-LEVEL, never a `context`: a cycle's RUNS are selected
      // through `context.cycleId` (`listEventsForCycle`, and the frontend's
      // `linkedRunsFor`/`runningRunsFor`), so a lifecycle event carrying no
      // `context` can never be counted as a run of the cycle it names.
      ...(cycleId !== undefined ? { cycleId } : {}),
      // CR-CRU-057 §S1 — the declared role, captured by the route BEFORE the
      // agents row is deleted (the same survives-deletion contract firstSeen
      // has carried since CR-CRU-011 §S1). Declared, so never inferred.
      ...(role !== undefined ? { role, roleInferred: false } : {}),
    };
    this.insertEvent(event);
    return event;
  }

  /**
   * CR-CRU-013 §S1 — append a gate event (a no-mistakes gate outcome). The
   * full gate object is stored verbatim in the generic payload column; codec
   * is fixed to "no-mistakes". Flows through retention like any event;
   * foldIntoRollup skips it (gate is not a rollup-eligible kind).
   *
   * CR-CRU-073 §S1 — `version` (the release the gate gated) is stored
   * first-class on the event, never parsed back out of the free-text intent.
   * A gate arriving for an ALREADY-released version is retired on insert
   * (the release stamp already ran; this closes the late-arrival window).
   */
  recordGateEvent(
    projectKey: string,
    agentId: string,
    gate: unknown,
    meta?: { context?: RunContext; role?: AgentRole; version?: string },
  ): RunEvent {
    this.touchAgent(projectKey, agentId);
    const runId = gateRunId(gate);
    // A snapshot posted without a release keeps the one its run already
    // carries: the latest earlier snapshot of the same run, in this project.
    const version =
      meta?.version ?? (runId !== undefined ? this.latestGateRunVersion(projectKey, runId) : undefined);
    const alreadyReleased =
      version !== undefined && this.listReleases(projectKey).some((r) => r.label === version);
    const event: RunEvent = {
      id: this.nextEventId(),
      projectKey,
      agentId,
      kind: "gate",
      tier: "unit",
      codec: "no-mistakes",
      timestamp: Date.now(),
      gate,
      ...(version !== undefined ? { version } : {}),
      // CR-CRU-162 §G5 — the run id, lifted from the gate's own `run.id`.
      ...(runId !== undefined ? { runId } : {}),
      ...(alreadyReleased ? { retiredAt: Date.now() } : {}),
      ...(meta?.context !== undefined ? { context: meta.context } : {}),
      // CR-CRU-057 §S1 — a stamped role is DECLARED data by construction.
      ...(meta?.role !== undefined ? { role: meta.role, roleInferred: false } : {}),
    };
    this.insertEvent(event);
    return event;
  }

  /**
   * The release the latest stored snapshot of a run carries, within one
   * project; nothing when the run has no snapshot or that snapshot names no
   * release. Order is posting order: timestamp, then rowid.
   */
  private latestGateRunVersion(projectKey: string, runId: string): string | undefined {
    const row = this.db
      .query<{ version: string | null }, [string, string]>(
        `SELECT version FROM gates
          WHERE project_key = ?
            AND json_valid(payload)
            AND json_extract(payload, '$.runId') = ?
          ORDER BY timestamp DESC, rowid DESC
          LIMIT 1`,
      )
      .get(projectKey, runId);
    return row?.version ?? undefined;
  }

  /**
   * CR-CRU-162 §G4 — record one gate DECISION as its own row (never riding a
   * gate snapshot, which retention may drop). The caller has validated the
   * fields; the cycle binding arrives in `meta.context`, stamped by the route
   * through the same seam a gate snapshot uses, and `cycle_id` is derived from
   * it here exactly as the record tables derive theirs.
   */
  recordGateDecision(
    projectKey: string,
    agentId: string,
    decision: {
      runId: string;
      action: GateDecisionAction;
      step?: string;
      findings?: string[];
      addedFinding?: Record<string, unknown>;
      instructions?: string;
      reason?: string;
    },
    meta?: { context?: RunContext; role?: AgentRole },
  ): GateDecision {
    this.touchAgent(projectKey, agentId);
    const cycleId = meta?.context?.cycleId;
    const recorded: GateDecision = {
      id: `dec-${Date.now()}-${++this.seq}`,
      projectKey,
      agentId,
      runId: decision.runId,
      ...(decision.step !== undefined ? { step: decision.step } : {}),
      action: decision.action,
      ...(decision.findings !== undefined ? { findings: decision.findings } : {}),
      ...(decision.addedFinding !== undefined ? { addedFinding: decision.addedFinding } : {}),
      ...(decision.instructions !== undefined ? { instructions: decision.instructions } : {}),
      ...(decision.reason !== undefined ? { reason: decision.reason } : {}),
      timestamp: Date.now(),
      ...(meta?.context !== undefined ? { context: meta.context } : {}),
      ...(meta?.role !== undefined ? { role: meta.role } : {}),
      ...(typeof cycleId === "number" ? { cycleId } : {}),
    };
    this.db
      .query(
        `INSERT INTO gate_decisions (id, project_key, agent_id, run_id, step, action, findings,
           added_finding, instructions, reason, timestamp, context, role, cycle_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        recorded.id,
        projectKey,
        agentId,
        recorded.runId,
        recorded.step ?? null,
        recorded.action,
        recorded.findings !== undefined ? JSON.stringify(recorded.findings) : null,
        recorded.addedFinding !== undefined ? JSON.stringify(recorded.addedFinding) : null,
        recorded.instructions ?? null,
        recorded.reason ?? null,
        recorded.timestamp,
        recorded.context !== undefined ? JSON.stringify(recorded.context) : null,
        recorded.role ?? null,
        recorded.cycleId ?? null,
      );
    this.emit("events", projectKey);
    return recorded;
  }

  /**
   * CR-CRU-162 §G5 — one run's decisions, in the order they were POSTED
   * (`rowid`, never re-sorted by action or timestamp, which can tie).
   */
  listGateDecisions(projectKey: string, runId: string): GateDecision[] {
    return this.db
      .query<GateDecisionRow, [string, string]>(
        `SELECT * FROM gate_decisions WHERE project_key = ? AND run_id = ? ORDER BY rowid ASC`,
      )
      .all(projectKey, runId)
      .map(toGateDecision);
  }

  /**
   * The decisions of SEVERAL runs of one project, in ONE grouped read: the run
   * ids travel as a single JSON array parameter, so the statement is the same
   * whatever the number of runs on the page. Grouped by run id, each group in
   * posting order (`rowid`); a run with no decision has no entry.
   */
  listGateDecisionsForRuns(
    runs: { projectKey: string; runId: string }[],
  ): Map<string, GateDecision[]> {
    const grouped = new Map<string, GateDecision[]>();
    if (runs.length === 0) return grouped;
    const pairs = JSON.stringify(runs.map((r) => [r.projectKey, r.runId]));
    const rows = this.db
      .query<GateDecisionRow, [string]>(
        `SELECT * FROM gate_decisions
          WHERE (project_key, run_id) IN (
            SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?)
          )
          ORDER BY rowid ASC`,
      )
      .all(pairs);
    for (const row of rows) {
      const key = gateDecisionRunKey(row.project_key, row.run_id);
      const group = grouped.get(key);
      if (group === undefined) grouped.set(key, [toGateDecision(row)]);
      else group.push(toGateDecision(row));
    }
    return grouped;
  }

  /**
   * CR-CRU-013 §S4b/§S4c — append a milestone event. The flat type/label/
   * commit fields live in the generic payload column; context round-trips
   * verbatim. Rollup-excluded (not a rollup-eligible kind).
   *
   * CR-CRU-073 §S1 — a `release` milestone RETIRES its gates: in the SAME
   * transaction that inserts the release, every gate whose `version` equals
   * the release's `label` is stamped `retired_at`. A release with no matching
   * gate still records; a gate arriving afterwards is retired on insert.
   *
   * CR-CRU-080 §S3 — a release is IDENTIFIED by (type, label, commit), so a
   * repeat of one already held is a replay, not a second release: the held
   * event is returned with `changed:false` and nothing is inserted. Recording
   * a release is therefore idempotent for EVERY caller, which is the point of
   * putting it here rather than in the one ceremony that noticed — replaying
   * `release.sh backfill-releases` used to duplicate every release. The
   * caller is still touched on the agent rail: it did report, truthfully. A
   * replay keeps the provenance the FIRST recording captured, since nothing
   * is re-computed or overwritten.
   *
   * CR-CRU-080 §S4 — a release also records WHEN it shipped (`releasedAt`,
   * the tag's commit date) and WHAT it shipped (`crs`). Both ride the generic
   * payload column, so there is no column and no migration.
   *
   * CR-CRU-081 §S3 — the ONE correction path through that immutability, and
   * it is opt-in: `repairProvenance` must be asked for EXPLICITLY, in the
   * call itself. With it, a held release keeps its identity — the same row,
   * id, ingest timestamp, `label` and `commit` — and only the provenance
   * fields the caller actually re-derived are written over. Without it the
   * dedup replay is untouched, so no ordinary re-post can rewrite a release.
   *
   * CR-CRU-130 §S2 — a PROPOSED release is not a record kind of its own: it is
   * a `release` carrying a `targetAt` and no delivery, which SUPERSEDES
   * CR-CRU-091 §S1's `release-proposal` type and the consumption that went
   * with it. So a ship for a label already held outstanding UPDATES that
   * record — same id, same label, same declared target, now carrying the date
   * it was met and the commit, `crs` and `packages` that met it — instead of
   * inserting a second row and retiring the first.
   */
  recordMilestoneEvent(
    projectKey: string,
    agentId: string,
    type: string,
    meta?: {
      label?: string;
      commit?: string;
      context?: RunContext;
      releasedAt?: number;
      crs?: string[];
      packages?: PackageRef[];
      /**
       * CR-CRU-130 §S1 — when this milestone is DUE, epoch SECONDS. Carried
       * for EVERY type; absent means undated.
       */
      targetAt?: number;
      /**
       * CR-CRU-130 §S1 — when this milestone was MET, epoch SECONDS. Carried
       * for every type; absent means outstanding. A `release` that states only
       * `releasedAt` states this date under its old name, and the seam below
       * reads it as such.
       */
      deliveredAt?: number;
      repairProvenance?: boolean;
      /**
       * The call carried a `crs` (only to cross-check the board's derived
       * list, so it is not in `crs`): a release call that says what it
       * shipped is a ship, and lands on the label's outstanding record.
       */
      carriesCrs?: boolean;
      /**
       * A `pre-merge-gate` milestone's verdict, counts and failing tests, and
       * the gate's scope, suites and scope selections when it posted them.
       */
      gate?: GateMilestoneFields;
      /** A `cr-merged` milestone's reason for closing over a gate that was not green. */
      acceptedFailingGateReason?: string;
      /** A `cr-merged` milestone's merge date, epoch SECONDS, when recorded from its merge. */
      mergedAt?: number;
      /** A `release-gate` milestone's snapshot of its gate run. */
      releaseGate?: ReleaseGateRecord;
    },
  ): { event: RunEvent; changed: boolean } {
    this.touchAgent(projectKey, agentId);
    // A repair names the release it corrects by its label: with none it names
    // no recorded release, and is refused before anything is written.
    if (type === "release" && meta?.repairProvenance === true && meta.label === undefined) {
      throw new UnmatchedRepairError(undefined, meta.commit, [], 0);
    }
    if (type === "release" && meta?.label !== undefined) {
      // The DELIVERED records for the label, which is what `listReleases`
      // answers. The rule below is about settled history — a replay of a
      // release already held — so an outstanding record is rightly invisible
      // to it: it has shipped nothing yet.
      const forLabel = this.listReleases(projectKey).filter((r) => r.label === meta.label);
      const held =
        meta.commit !== undefined ? forLabel.find((r) => r.commit === meta.commit) : undefined;
      if (held !== undefined) {
        // CR-CRU-081 §S3 — the ONE way a held release changes: the caller
        // asked for it, in this call, on purpose. Everything else replays.
        return meta.repairProvenance === true
          ? this.repairReleaseProvenance(held, meta.releasedAt, meta.packages)
          : { event: held, changed: false };
      }
      // A repair corrects a release the board holds, or nothing: matching no
      // delivered record of its label, it is refused here, never recorded.
      if (meta.repairProvenance === true) {
        const heldCommits = forLabel.flatMap((r) => (r.commit !== undefined ? [r.commit] : []));
        throw new UnmatchedRepairError(meta.label, meta.commit, heldCommits, forLabel.length);
      }
    }
    // Provenance belongs to a release and nothing else. Its
    // date is a fact about a repo the server cannot see, so it is carried and
    // stored verbatim. A release's CRs are not: the board derives them from
    // its own records (`derivedReleaseCrs`), and the milestone route never
    // hands a call's `crs` down here — it only cross-checks it, marking the
    // call `carriesCrs`. A `crs` in `meta` writes a stored list, which the
    // derived list reads as evidence for CRs that have no merged plan.
    //
    // CR-CRU-084 §S1 — `packages` rides along on exactly the same terms: what
    // the ceremony's publish jobs delivered is a fact about a world the server
    // cannot see, so it is stored verbatim and never checked against a
    // registry (spec Non-goals).
    const releasedAt = type === "release" ? meta?.releasedAt : undefined;
    const crs = type === "release" ? meta?.crs : undefined;
    const packages = type === "release" ? meta?.packages : undefined;
    // CR-CRU-130 §S1 — NOT the mirror of the three lines above, any more.
    //
    // CR-CRU-091 §S1 recorded the narrower stance here, and enforced it with
    // `type === "release-proposal" ? meta?.targetAt : undefined`, which
    // silently DISCARDED a target sent for any other type. The user's
    // 2026-09-13 ruling supersedes it: a milestone is a dated GOAL, so what it
    // was aimed at and when it landed are both facts about it whatever its
    // type, and the distance between the two is the only thing that can tell
    // anyone a deliverable slipped. The gate went with the claim that
    // justified it, because a comment left asserting the opposite of shipped
    // behaviour is the defect CR-CRU-128 spent a FIX round deleting.
    //
    // `releasedAt` above is NOT a fourth provenance field beside this one: it
    // is THIS date under its old, release-only name, so a release stating only
    // when it shipped states when it was delivered. Both spellings are carried
    // — the old one verbatim, so every wire shape a client reads stays
    // byte-identical (§S0), the new one because it is the one every type
    // shares.
    const targetAt = meta?.targetAt;
    const deliveredAt = meta?.deliveredAt ?? releasedAt;
    const version = type === "release" ? meta?.label : undefined;
    // A gate's verdict belongs to a `pre-merge-gate` record and nothing else,
    // and a closer's reason for overriding one to a `cr-merged` record: the
    // release-provenance rule above, applied to the two types cr-close reads
    // and writes.
    const gate = type === "pre-merge-gate" ? meta?.gate : undefined;
    const acceptedFailingGateReason =
      type === "cr-merged" ? meta?.acceptedFailingGateReason : undefined;
    const mergedAt = type === "cr-merged" ? meta?.mergedAt : undefined;
    const releaseGate = type === "release-gate" ? meta?.releaseGate : undefined;
    // CR-CRU-130 §S2 — ONE RECORD, TWO POINTS IN ITS LIFE.
    //
    // A release that is already held OUTSTANDING for this label — proposed, or
    // written straight through this door with a target and no delivery — is
    // the record this ship DELIVERS, not a row to insert beside. `retired_at`
    // used to stand in for the delivery a record had no column for; now that
    // `deliveredAt` says it, the pair is one row that gains a date, so its id,
    // its label and the target it declared all survive the ship. That distance
    // between target and delivery is the only thing that can say a deliverable
    // slipped, and a second row destroys it.
    //
    // A SHIP IS A DELIVERY DATE OR THE EVIDENCE OF ONE — the same rule
    // `RELEASE_IS_A_PLAN` draws the line with, applied to the incoming write
    // rather than to the stored row. A dateless ship is reachable in
    // production (measured; see that predicate), and it must deliver the plan
    // it fulfils rather than insert a second row beside it — leaving the
    // record saying "it shipped, and when is unknown" instead of leaving the
    // label live.
    //
    // Scoped to a ship on purpose: a write carrying neither a date nor any
    // provenance is a PLAN, and the one-live-plan rule belongs to
    // `recordReleaseProposal`, which is the door that owns it.
    //
    // AND NOT THE READ PREDICATE'S LITERAL MIRROR, ruled 2026-09-13 after it
    // was measured. `RELEASE_IS_A_PLAN` reads an EMPTY `crs`/`packages` as no
    // evidence; the presence test here is deliberately kept wider, because the
    // alternative to delivering is not doing nothing — it is INSERTING A
    // SECOND ROW. Narrowing this to the array LENGTH turns a raw
    // `{label, packages: []}` beside a live plan from one record into two, and
    // puts that one label in `GET …/releases` AND `GET …/release-proposals` at
    // the same time (measured: 2 records / proposals [0.9.0] / releases
    // [0.9.0], against 1 / [0.9.0] / [] as it stands). Left wide, the empty
    // write MERGES onto the plan and the row stays a plan, because the READ
    // still refuses to call an empty set evidence. The two halves have to
    // agree on the OUTCOME — one record, correctly classified — not on the
    // spelling of their predicates.
    const ships =
      deliveredAt !== undefined ||
      meta?.commit !== undefined ||
      crs !== undefined ||
      meta?.carriesCrs === true ||
      packages !== undefined;
    if (version !== undefined && ships) {
      const outstanding = this.liveUndeliveredRelease(projectKey, version);
      if (outstanding !== undefined) {
        return {
          event: this.deliverRelease(outstanding, version, {
            ...(deliveredAt !== undefined ? { deliveredAt } : {}),
            ...(meta?.commit !== undefined ? { commit: meta.commit } : {}),
            ...(releasedAt !== undefined ? { releasedAt } : {}),
            ...(crs !== undefined ? { crs } : {}),
            ...(packages !== undefined ? { packages } : {}),
            ...(targetAt !== undefined ? { targetAt } : {}),
            ...(meta?.context !== undefined ? { context: meta.context } : {}),
          }),
          changed: true,
        };
      }
    }
    const event: RunEvent = {
      id: this.nextEventId(),
      projectKey,
      agentId,
      kind: "milestone",
      tier: "unit",
      // A landing recorded from its merge is stored at its merge date, the
      // time `MILESTONE_TIME` reads it at.
      timestamp: mergedAt !== undefined ? mergedAt * 1000 : Date.now(),
      type,
      ...(meta?.label !== undefined ? { label: meta.label } : {}),
      ...(meta?.commit !== undefined ? { commit: meta.commit } : {}),
      ...(releasedAt !== undefined ? { releasedAt } : {}),
      ...(crs !== undefined ? { crs } : {}),
      ...(packages !== undefined ? { packages } : {}),
      ...(targetAt !== undefined ? { targetAt } : {}),
      ...(deliveredAt !== undefined ? { deliveredAt } : {}),
      ...(gate !== undefined
        ? {
            outcome: gate.outcome,
            passed: gate.passed,
            failed: gate.failed,
            ...(gate.failingTests !== undefined ? { failingTests: gate.failingTests } : {}),
            ...(gate.scope !== undefined ? { scope: gate.scope } : {}),
            ...(gate.suites !== undefined ? { suites: gate.suites } : {}),
            ...(gate.scopeSelection !== undefined ? { scopeSelection: gate.scopeSelection } : {}),
            ...(gate.wouldScope !== undefined ? { wouldScope: gate.wouldScope } : {}),
          }
        : {}),
      ...(acceptedFailingGateReason !== undefined ? { acceptedFailingGateReason } : {}),
      ...(mergedAt !== undefined ? { mergedAt } : {}),
      ...(releaseGate !== undefined ? { releaseGate } : {}),
      ...(meta?.context !== undefined ? { context: meta.context } : {}),
    };
    if (version !== undefined) {
      const at = Date.now();
      writeTransaction(this.db, () => {
        this.insertEvent(event);
        this.stampGatesRetired(projectKey, version, at);
        // CR-CRU-130 §S2 — and NOTHING is retired for the label itself. The
        // second statement that used to stand here consumed the proposal this
        // release fulfilled, because the pair was two rows of two types; the
        // pair is one row now, and delivery is the date it carries.
      })();
    } else {
      this.insertEvent(event);
    }
    return { event, changed: true };
  }

  /**
   * CR-CRU-091 §S1/§S7/AC21 — `release-propose`: record or REVISE the live
   * proposal for one label.
   *
   * CR-CRU-130 §S2 — what it writes is an UNDELIVERED `release` record, not a
   * kind of its own, so the ship that follows updates THIS row rather than
   * inserting beside it.
   *
   * Beside `recordMilestoneEvent` rather than inside it, because it adds the
   * one rule a generic milestone write must not have: at most one LIVE
   * proposal per label. A revision therefore stamps the predecessor's
   * `retired_at` and inserts the new record in ONE transaction — never an
   * in-place payload edit, which would destroy the fact that the target
   * MOVED, precisely the signal a slipping plan needs to leave behind. The
   * retirement is stamped BEFORE the insert so the new row is the survivor.
   *
   * Converged (§S7) when a live proposal with the same `label` AND the same
   * `targetAt` is already held: nothing is written and the held event is
   * returned, so a re-run of a whole generation script mutates nothing (AC12).
   *
   * CR-CRU-118 §S4 — `targetAt` is REQUIRED here, not optional: every release
   * proposal declares the date it aims at. The requiredness is the METHOD's,
   * deliberately — `recordMilestoneEvent(…, "release", …)` still writes an
   * undelivered record without one, because §S4 mandates this door rather
   * than the row shape, and widening it to the kind would refuse callers no
   * criterion named. It is also what makes the convergence comparison below
   * honest: with absence impossible, `live.targetAt === meta.targetAt` only
   * ever weighs two numbers, where an omitted target used to compare against
   * a held one, MISS convergence, and take the revision branch — retiring a
   * declared date on behalf of a call that mentioned no date.
   */
  recordReleaseProposal(
    projectKey: string,
    agentId: string,
    meta: { label: string; targetAt: number; context?: RunContext },
  ): { event: RunEvent; changed: boolean } {
    const live = this.listReleaseProposals(projectKey).find((p) => p.label === meta.label);
    if (live !== undefined && live.targetAt === meta.targetAt) {
      return { event: live, changed: false };
    }
    this.touchAgent(projectKey, agentId);
    const event: RunEvent = {
      id: this.nextEventId(),
      projectKey,
      agentId,
      kind: "milestone",
      tier: "unit",
      timestamp: Date.now(),
      // CR-CRU-130 §S2 — a PROPOSED release IS a release: the same type, a
      // declared `targetAt`, and no `deliveredAt` until it ships. The record
      // this writes is the very one the ship UPDATES, which is what makes the
      // two points one record.
      type: "release",
      label: meta.label,
      targetAt: meta.targetAt,
      // A re-proposal carries the release's start forward: a new target does
      // not un-start a release whose branch is already cut.
      ...(live?.startedAt !== undefined ? { startedAt: live.startedAt } : {}),
      ...(live?.startCommit !== undefined ? { startCommit: live.startCommit } : {}),
      ...(meta.context !== undefined ? { context: meta.context } : {}),
    };
    if (live === undefined) {
      this.insertEvent(event);
    } else {
      writeTransaction(this.db, () => {
        this.stampProposalRetired(projectKey, meta.label, Date.now());
        this.insertEvent(event);
      })();
    }
    return { event, changed: true };
  }

  /**
   * Record that a release has STARTED — its branch was cut at `commit` — on
   * the release's own live proposal record, IN PLACE: the record keeps its
   * id, and no new record or type is written.
   *
   * The start is two payload fields, `startedAt` (epoch SECONDS, set here)
   * and `startCommit`. It is never `commit`, which `RELEASE_IS_A_PLAN` reads
   * as a ship, so a started release stays a proposal.
   *
   * Refused, storing nothing, for a label the board holds as shipped —
   * checked first — and for one with no live proposal. A repeat start, with
   * any commit, answers the start already held and writes nothing.
   */
  recordReleaseStart(
    projectKey: string,
    agentId: string,
    meta: { label: string; commit: string },
  ): { event: RunEvent; changed: boolean } | { refused: "shipped" | "not-proposed" } {
    if (this.listReleases(projectKey).some((release) => release.label === meta.label)) {
      return { refused: "shipped" };
    }
    const live = this.listReleaseProposals(projectKey).find((p) => p.label === meta.label);
    if (live === undefined) return { refused: "not-proposed" };
    if (live.startedAt !== undefined) return { event: live, changed: false };
    this.touchAgent(projectKey, agentId);
    const started: RunEvent = {
      ...live,
      startedAt: Math.floor(Date.now() / 1000),
      startCommit: meta.commit,
    };
    this.db
      .query(`UPDATE milestones SET payload = ? WHERE id = ?`)
      .run(Store.payloadColumn(started), live.id);
    this.emit("events", projectKey);
    return { event: started, changed: true };
  }

  /**
   * Correct a HELD release's ship date and packages IN PLACE.
   *
   * A correction, never a second recording: the row is UPDATEd, so the
   * release keeps its id, its ingest timestamp, its `label` and its `commit`,
   * and no tag ever gains a second release row. It writes the `releasedAt` and
   * `packages` it carries and nothing else: a release's CRs are derived by the
   * board, so a repair writes no `crs`, and a stored list stays as it is.
   *
   * An absent field leaves the stored value alone. An EMPTY `packages` is no
   * answer rather than "delivered nothing": the repair tried and found none,
   * so the release is left ENTIRELY alone, `releasedAt` included, because a
   * date is only as trustworthy as the derivation that arrived with it.
   *
   * Idempotent by construction: the repaired payload is built through the
   * SAME projection the insert uses, so an unchanged answer is byte-identical
   * to the stored one and the repair writes nothing and reports
   * `changed:false`.
   *
   * Gates are deliberately untouched: the release already exists, so its
   * gates were retired when it was first recorded, and a gate arriving later
   * is retired on insert.
   */
  private repairReleaseProvenance(
    held: RunEvent,
    releasedAt: number | undefined,
    packages: PackageRef[] | undefined,
  ): { event: RunEvent; changed: boolean } {
    if (packages?.length === 0) return { event: held, changed: false };
    const repaired: RunEvent = {
      ...held,
      // The ship date IS the delivered date, so a corrected `releasedAt`
      // moves BOTH spellings; moving one alone would leave the record
      // disagreeing with itself about when it landed.
      ...(releasedAt !== undefined ? { releasedAt, deliveredAt: releasedAt } : {}),
      ...(packages !== undefined ? { packages } : {}),
    };
    const payload = Store.payloadColumn(repaired);
    if (payload === Store.payloadColumn(held)) return { event: held, changed: false };
    // The repair edits the record where it lives, and `delivered_at` travels
    // WITH the payload it is derived from, in the one statement.
    this.db
      .query(`UPDATE milestones SET payload = ?, delivered_at = ? WHERE id = ?`)
      .run(payload, deliveredAtOf(repaired), held.id);
    return { event: repaired, changed: true };
  }

  /**
   * CR-CRU-130 §S2 — the record a ship DELIVERS: the LIVE, UNDELIVERED
   * `release` held for this label, or `undefined` when the label was never
   * planned and the ship is the first thing said about it.
   *
   * The same predicate `listReleaseProposals` publishes, deliberately narrowed
   * to one label in SQL rather than filtered out of that read in JS: the ship
   * asks about one label and the project may hold many, and the two answers
   * must be the same record — a ship that delivered a row the proposals read
   * does not publish would leave the plan standing beside its own delivery.
   * Newest first, so a label that somehow holds two live plans is delivered at
   * the one a reader sees, never at an older one behind it.
   */
  private liveUndeliveredRelease(projectKey: string, label: string): RunEvent | undefined {
    const row = this.db
      .query<EventRow, [string, string]>(
        `${MILESTONE_ROWS} WHERE project_key = ? AND type = 'release' AND label = ?
         AND ${RELEASE_IS_A_PLAN} AND retired_at IS NULL AND ${Store.NOT_ARCHIVED_SUBQUERY}
         ORDER BY timestamp DESC, rowid DESC LIMIT 1`,
      )
      .get(projectKey, label);
    return row === null ? undefined : Store.toEvent(row);
  }

  /**
   * CR-CRU-130 §S2 — write the DELIVERY onto the record that was outstanding:
   * the date it was met, and the provenance of the thing that met it.
   *
   * An UPDATE of one row, never an insert — `repairReleaseProvenance`'s idiom
   * and for the same reason, so the record's id, its ingest timestamp, its
   * label and the `targetAt` it declared are all the ones it already had. That
   * is what "one record, two points in its life" means when it is asserted
   * rather than described: the shipped event a caller gets back carries the
   * proposal's id.
   *
   * `delivered_at` travels WITH the payload it is derived from, in the one
   * statement, so the column and the blob cannot disagree (CR-CRU-129's rule
   * at the insert seam, applied to the one write that edits a record after
   * it). `context` travels too — a ship declares its own cycle, and dropping
   * it here would lose a binding the pre-§S2 insert kept.
   *
   * The gates the release retires are stamped in the SAME transaction the
   * insert path stamps them in (CR-CRU-073 §S1): either the delivery and the
   * gate retirement are both true, or neither is.
   */
  private deliverRelease(
    held: RunEvent,
    version: string,
    delivery: {
      /** ABSENT when the ship stated no date — never invented (§S2). */
      deliveredAt?: number;
      commit?: string;
      releasedAt?: number;
      crs?: string[];
      packages?: PackageRef[];
      targetAt?: number;
      context?: RunContext;
    },
  ): RunEvent {
    const delivered: RunEvent = { ...held, ...delivery };
    const at = Date.now();
    writeTransaction(this.db, () => {
      this.db
        .query(
          `UPDATE milestones SET payload = ?, target_at = ?, delivered_at = ?, context = ?,
             cycle_id = ? WHERE id = ?`,
        )
        .run(
          Store.payloadColumn(delivered),
          delivered.targetAt ?? null,
          deliveredAtOf(delivered),
          delivered.context !== undefined ? JSON.stringify(delivered.context) : null,
          delivered.context?.cycleId ?? delivered.cycleId ?? null,
          held.id,
        );
      this.stampGatesRetired(held.projectKey, version, at);
    })();
    this.emit("events", held.projectKey);
    return delivered;
  }

  /**
   * CR-CRU-073 §S1 — stamp `retired_at` on every LIVE gate whose stored
   * `version` equals `version`.
   *
   * CR-CRU-129 §S1 — ONE statement against the `gates` record table: `version`
   * is a real column there, derived at the insert seam from the same field the
   * payload carries, so the scan-and-JS-parse this replaced is gone.
   */
  private stampGatesRetired(projectKey: string, version: string, at: number): void {
    this.db
      .query(
        `UPDATE gates SET retired_at = ?
          WHERE project_key = ? AND version = ? AND retired_at IS NULL`,
      )
      .run(at, projectKey, version);
  }

  /**
   * CR-CRU-091 §S1 — stamp `retired_at` on the LIVE, UNDELIVERED release for
   * `label`, i.e. supersede the plan a REVISION replaces. Called inside the
   * revision's own transaction, immediately before the successor's insert.
   *
   * No new column: `retired_at` (CR-CRU-073) already means *no longer THE LIVE
   * RECORD, still auditable*, and `listEvents`' filter on it is UNSCOPED, so a
   * superseded plan leaves the live feed while `getEvent` still serves it.
   *
   * CR-CRU-130 §S2 — ONE call site now, not two. Shipping no longer stamps
   * this column: delivery is `deliveredAt`, said by the date directly, on the
   * SAME record. What is left is the column's own meaning, unchanged — a
   * predecessor a revision has replaced, exactly as a gate is retired by its
   * release. The predicate follows the unified model: the rows a label may
   * hold live are its UNDELIVERED `release` records, and a delivered one is
   * history that no revision may retire out from under `listReleases`.
   *
   * CR-CRU-129 §S1 — ONE statement against the `milestones` record table,
   * scoped by the `type` and `label` COLUMNS derived at the insert seam; a
   * record for any other label is untouched.
   */
  private stampProposalRetired(projectKey: string, label: string, at: number): void {
    this.db
      .query(
        `UPDATE milestones SET retired_at = ?
          WHERE project_key = ? AND type = 'release' AND label = ?
            AND delivered_at IS NULL AND retired_at IS NULL`,
      )
      .run(at, projectKey, label);
  }

  /**
   * CR-CRU-011 §S2 — the newest run (test/compile) timestamp for an agent;
   * lifecycle events excluded. Seals a tombstoned agent's runtime.
   */
  lastRunTimestamp(projectKey: string, agentId: string): number | null {
    const row = this.db
      .query<{ timestamp: number }, [string, string]>(
        `SELECT timestamp FROM events
         WHERE project_key = ? AND agent_id = ? AND kind != 'lifecycle'
         ORDER BY timestamp DESC, rowid DESC LIMIT 1`,
      )
      .get(projectKey, agentId);
    return row?.timestamp ?? null;
  }

  // ── Runs (CR-CRU-017 §S1 — the run LIFECYCLE) ─────────────────────────

  /**
   * §S1 — open a run and PERSIST it (SQLite, never a module-level Map: the CR's
   * Risk section requires an open run to survive a server restart). Implicit
   * heartbeat, like every other ingest surface. No event is stored: a start is
   * not an end, so nothing lands on the timeline as a run yet.
   */
  startRun(
    projectKey: string,
    agentId: string,
    opts?: {
      tier?: Tier;
      stack?: string;
      framework?: string;
      context?: RunContext;
      release?: string;
      total?: number;
    },
  ): RunRecord {
    this.touchAgent(projectKey, agentId);
    const run: RunRecord = {
      runId: `run-${crypto.randomUUID()}`,
      projectKey,
      agentId,
      startedAt: Date.now(),
      state: "open",
      ...(opts?.tier !== undefined ? { tier: opts.tier } : {}),
      ...(opts?.stack !== undefined ? { stack: opts.stack } : {}),
      ...(opts?.framework !== undefined ? { framework: opts.framework } : {}),
      ...(opts?.context !== undefined ? { context: opts.context } : {}),
      ...(opts?.release !== undefined ? { release: opts.release } : {}),
    };
    this.db
      .query(
        `INSERT INTO runs (run_id, project_key, agent_id, started_at, tier, stack, framework, context,
           run_state, settled_at, abort_reason, event_id, release, total)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, NULL, NULL, ?, ?)`,
      )
      .run(
        run.runId,
        run.projectKey,
        run.agentId,
        run.startedAt,
        run.tier ?? null,
        run.stack ?? null,
        run.framework ?? null,
        run.context !== undefined ? JSON.stringify(run.context) : null,
        run.release ?? null,
        opts?.total ?? null,
      );
    // The dashboard's live "running…" card is driven off the same feed the
    // events stream already refreshes.
    this.emit("events", projectKey);
    return run;
  }

  /** §S1 — the issued run behind a runId, settled or not; null when never issued. */
  getRun(runId: string): RunRecord | null {
    const row = this.db
      .query<RunRow, [string]>(`SELECT * FROM runs WHERE run_id = ?`)
      .get(runId);
    return row === null ? null : Store.toRun(row);
  }

  /**
   * CR-CRU-223 §S1 / CR-CRU-200 §S4 — the live state the board holds for an
   * OPEN run, filled from its test stream batch by batch, or null when it
   * holds none.
   */
  runLive(runId: string): RunLive | null {
    return runLiveOf(this.db, runId);
  }

  /**
   * CR-CRU-200 §S2 — one batch of an open run's test stream, in ONE
   * transaction that re-reads the run's open state inside it (as
   * `abortOpenRun` does): appended at the byte offset it states, the live
   * state filled, and the agent's `lastSeen` touched quietly — no `agents`
   * frame. A run that settled meanwhile is answered `settled`, nothing stored.
   */
  appendRunStream(
    runId: string,
    batch: StreamBatch,
  ): StreamBatchOutcome | { ok: false; refused: "settled"; run: RunRecord | null } {
    let changed: string | null = null;
    const answer = writeTransaction(this.db, () => {
      const run = this.getRun(runId);
      if (run === null || run.state !== "open") return { ok: false as const, refused: "settled" as const, run };
      const before = liveStateToken(this.db, runId);
      const outcome = appendRunStream(this.db, runId, batch);
      if (outcome.ok) {
        this.db
          .query(`UPDATE agents SET last_seen = ? WHERE project_key = ? AND agent_id = ?`)
          .run(Date.now(), run.projectKey, run.agentId);
        if (liveStateToken(this.db, runId) !== before) changed = run.projectKey;
      }
      return outcome;
    })();
    // After the commit: a frame never announces a batch that rolled back.
    if (changed !== null) this.liveFrame(changed);
    return answer;
  }

  /**
   * CR-CRU-200 §S4 — a live state of the project changed: its `events` change
   * goes out at once when no live frame went out in the last `LIVE_FRAME_MS`,
   * else it is deferred to that window's end (one timer per project), so the
   * last batch is always shown.
   */
  private liveFrame(projectKey: string): void {
    if (this.pendingLiveFrame.has(projectKey)) return;
    const now = this.scheduler.now();
    const last = this.lastLiveFrameAt.get(projectKey);
    if (last === undefined || now - last >= LIVE_FRAME_MS) {
      this.lastLiveFrameAt.set(projectKey, now);
      this.emit("events", projectKey);
      return;
    }
    const handle = this.scheduler.setTimeout(() => {
      this.pendingLiveFrame.delete(projectKey);
      this.lastLiveFrameAt.set(projectKey, this.scheduler.now());
      this.emit("events", projectKey);
    }, last + LIVE_FRAME_MS - now);
    this.pendingLiveFrame.set(projectKey, handle);
  }

  /**
   * CR-CRU-200 §S4 — a run of the project settled: when no open run of it
   * still streams, its deferred live frame is disarmed (the settling emits its
   * own `events` change) and its window forgotten.
   */
  private settleLiveFrames(projectKey: string): void {
    if (projectHasStreamingRun(this.db, projectKey)) return;
    const handle = this.pendingLiveFrame.get(projectKey);
    if (handle !== undefined) this.scheduler.clearTimeout(handle);
    this.pendingLiveFrame.delete(projectKey);
    this.lastLiveFrameAt.delete(projectKey);
  }

  /** CR-CRU-200 §S4 — disarm every deferred live frame, so none fires after it. Safe with none pending. */
  dispose(): void {
    for (const handle of this.pendingLiveFrame.values()) this.scheduler.clearTimeout(handle);
    this.pendingLiveFrame.clear();
  }

  /**
   * CR-CRU-200 §S3 — the close of a streamed run, in ONE transaction that
   * re-reads the run's open state inside it: `close` is handed the run's held
   * stream (null when it streamed nothing) and does the decode,
   * `recordTestEvent` and `endRun` (which deletes the batches and live state).
   * A racing batch, abort or sweep lands before it or is refused after it.
   * Null when the run is no longer open; a throw from `close` rolls everything
   * back.
   */
  closeStreamedRun<T>(runId: string, close: (held: HeldStream | null) => T): T | null {
    return writeTransaction(this.db, (): T | null => {
      const run = this.getRun(runId);
      if (run === null || run.state !== "open") return null;
      return close(heldStreamOf(this.db, runId));
    })();
  }

  /** CR-CRU-200 §S3 — the stream codec an open run's first batch fixed, or null when it streamed nothing. */
  runStreamCodec(runId: string): string | null {
    return heldStreamOf(this.db, runId)?.codec ?? null;
  }

  /**
   * An open run's test list, as nextest wrote it, and its listed total,
   * stored once, in ONE transaction that re-reads the run's open state inside
   * it (as `appendRunStream` does); the list is read here, once, into the form
   * each batch and the close resolve from (`storeRunTestList`). A run that
   * settled meanwhile is answered `settled` with its record, or with null when
   * it is gone; one already holding a list `held`; either stores nothing. A
   * list that changes the run's live state sends its live frame.
   */
  takeRunTestList(
    runId: string,
    text: string,
    total: number,
  ): { ok: true } | { ok: false; refused: "held" } | { ok: false; refused: "settled"; run: RunRecord | null } {
    let changed: string | null = null;
    const answer = writeTransaction(this.db, () => {
      const run = this.getRun(runId);
      if (run === null || run.state !== "open") return { ok: false as const, refused: "settled" as const, run };
      const before = liveStateToken(this.db, runId);
      if (!storeRunTestList(this.db, runId, text, total)) return { ok: false as const, refused: "held" as const };
      if (liveStateToken(this.db, runId) !== before) changed = run.projectKey;
      return { ok: true as const };
    })();
    // After the commit: a frame never announces a list that rolled back.
    if (changed !== null) this.liveFrame(changed);
    return answer;
  }

  /**
   * CR-CRU-017 §S1/§S3 — the OPEN runs a dashboard must paint as "running…",
   * newest first, optionally scoped to one project. Read-only: the caller
   * sweeps (`sweepOpenRuns`) BEFORE reading, so a dead run is already settled
   * and never served here as still-running. Archived projects are excluded on
   * the same grounds `listEvents` excludes them (CR-CRU-012 §S1b): an archived
   * project contributes nothing to any live surface.
   */
  listOpenRuns(projectKey?: string): RunRecord[] {
    const rows =
      projectKey === undefined
        ? this.db
            .query<RunRow, []>(
              `SELECT * FROM runs WHERE run_state = 'open' AND ${Store.NOT_ARCHIVED_SUBQUERY}
               ORDER BY started_at DESC, rowid DESC`,
            )
            .all()
        : this.db
            .query<RunRow, [string]>(
              `SELECT * FROM runs
               WHERE run_state = 'open' AND project_key = ? AND ${Store.NOT_ARCHIVED_SUBQUERY}
               ORDER BY started_at DESC, rowid DESC`,
            )
            .all(projectKey);
    return rows.map((row) => Store.toRun(row));
  }

  /**
   * §S1 — mark an OPEN run ENDED by the event that closed it. Guarded on
   * `run_state = 'open'`, so a lost end/end race changes nothing (the caller
   * has already refused the second close with a 409).
   */
  endRun(runId: string, eventId: string, endedAt: number): boolean {
    return writeTransaction(this.db, (): boolean => {
      const { changes } = this.db
        .query(
          `UPDATE runs SET run_state = 'ended', settled_at = ?, event_id = ?
           WHERE run_id = ? AND run_state = 'open'`,
        )
        .run(endedAt, eventId, runId);
      // CR-CRU-200 §S2 — a settled run holds no stream and no live state.
      if (changes > 0) {
        deleteRunStream(this.db, runId);
        const projectKey = this.getRun(runId)?.projectKey;
        if (projectKey !== undefined) this.settleLiveFrames(projectKey);
      }
      return changes > 0;
    })();
  }

  /**
   * §S1 — the auto-abort sweep, riding CR-CRU-011's liveness machinery rather
   * than a second staleness clock: an open run whose agent has TOMBSTONED (or
   * whose agent row is gone) is aborted `agent died`; one that has outlived
   * the `run_abandon_ms` limit is aborted `abandoned`. Idempotent — an aborted
   * run leaves `run_state = 'aborted'` and is never swept again.
   */
  sweepOpenRuns(now: number = Date.now()): RunEvent[] {
    const abandonAfterMs = runAbandonAfterMs();
    const open = this.db
      .query<RunRow, []>(`SELECT * FROM runs WHERE run_state = 'open' ORDER BY started_at ASC, rowid ASC`)
      .all();
    const aborted: RunEvent[] = [];
    for (const row of open) {
      const run = Store.toRun(row);
      const agent = this.getAgent(run.projectKey, run.agentId, now);
      // A pruned/deleted agent row is a dead agent too — CR-011 already
      // reports it as gone, and a run cannot outlive its runner.
      const reason =
        agent === null || ["tombstoned", "pruned"].includes(this.livenessOf(agent, now))
          ? "agent died"
          : now - run.startedAt >= abandonAfterMs
            ? "abandoned"
            : null;
      if (reason === null) continue;
      aborted.push(this.abortRun(run, reason, now, agent?.role));
    }
    return aborted;
  }

  /**
   * The client's own abort of an open run (POST /api/v2/runs/<runId>/abort):
   * settled by the SAME path the sweep uses (`abortRun`), role off the agent
   * row as the sweep reads it. The open state is re-read INSIDE the
   * transaction, so a run that settled meanwhile (filed, swept, or aborted by
   * a racing request) is left untouched and no second event is written —
   * null then, and the caller answers 409.
   */
  abortOpenRun(runId: string, reason: string, now: number = Date.now()): RunEvent | null {
    return writeTransaction(this.db, (): RunEvent | null => {
      const run = this.getRun(runId);
      if (run === null || run.state !== "open") return null;
      const agent = this.getAgent(run.projectKey, run.agentId, now);
      return this.abortRun(run, reason, now, agent?.role);
    })();
  }

  /**
   * §S1 — settle an open run as ABORTED and store the event that records it,
   * in ONE transaction: the run row and its event can never disagree, and a
   * second sweep can never emit a duplicate abort.
   *
   * The event stays `kind: "test"` — an aborted run is still a run; its
   * readers skip `status: "aborted"` (§S2's rollup guard, `foldIntoRollup`).
   *
   * CR-CRU-200 §S3 — a run that streamed keeps what it streamed: its held
   * stream, read inside the same transaction, is decoded by its run's record
   * stream codec (`abortedStreamRecord`), and the event carries the
   * tree, the counts and `incomplete`. A run that streamed nothing, or that
   * holds a VIEW stream (never its record), is aborted exactly as before. The
   * batches and live state are deleted with it.
   */
  private abortRun(
    run: RunRecord,
    reason: string,
    at: number,
    role?: AgentRole,
  ): RunEvent {
    return writeTransaction(this.db, (): RunEvent => {
      const held = heldStreamOf(this.db, run.runId);
      // Only a RECORD stream is decoded; a view stream's run keeps nothing of it.
      const kept = held !== null ? abortedStreamRecord(held) : null;
      const event: RunEvent = {
        id: this.nextEventId(),
        projectKey: run.projectKey,
        agentId: run.agentId,
        kind: "test",
        tier: run.tier ?? "unit",
        timestamp: at,
        startedAt: run.startedAt,
        runtimeMs: at - run.startedAt,
        status: "aborted",
        abortReason: reason,
        ...(kept !== null ? { summary: kept.summary, tree: kept.tree, incomplete: kept.incomplete } : {}),
        ...(run.stack !== undefined ? { stack: run.stack } : {}),
        // An aborted run's event keeps the framework its start stated.
        ...(run.framework !== undefined ? { framework: run.framework } : {}),
        ...(run.context !== undefined ? { context: run.context } : {}),
        // An aborted verification run stays filed under its release.
        ...(run.release !== undefined ? { release: run.release } : {}),
        // CR-CRU-057 §S1 — the declared role off the agent row, when it survives.
        ...(role !== undefined ? { role, roleInferred: false } : {}),
      };
      this.db
        .query(
          `UPDATE runs SET run_state = 'aborted', settled_at = ?, abort_reason = ?, event_id = ?
           WHERE run_id = ? AND run_state = 'open'`,
        )
        .run(at, reason, event.id, run.runId);
      this.insertEvent(event);
      // CR-CRU-200 §S2 — a settled run holds no stream and no live state.
      deleteRunStream(this.db, run.runId);
      this.settleLiveFrames(run.projectKey);
      return event;
    })();
  }

  private static toRun(row: RunRow): RunRecord {
    return {
      runId: row.run_id,
      projectKey: row.project_key,
      agentId: row.agent_id,
      startedAt: row.started_at,
      state: row.run_state === "ended" || row.run_state === "aborted" ? row.run_state : "open",
      ...(row.tier !== null ? { tier: row.tier as Tier } : {}),
      ...(row.stack !== null ? { stack: row.stack } : {}),
      ...((row.framework ?? null) !== null ? { framework: row.framework! } : {}),
      ...(row.context !== null ? { context: JSON.parse(row.context) as RunContext } : {}),
      ...(row.settled_at !== null ? { settledAt: row.settled_at } : {}),
      ...(row.abort_reason !== null ? { abortReason: row.abort_reason } : {}),
      ...(row.event_id !== null ? { eventId: row.event_id } : {}),
      ...((row.release ?? null) !== null ? { release: row.release! } : {}),
    };
  }

  private static newestFirst(
    a: Pick<EventRow, "id" | "timestamp">,
    b: Pick<EventRow, "id" | "timestamp">,
  ): number {
    return b.timestamp - a.timestamp || insertOrdinal(b.id) - insertOrdinal(a.id);
  }

  /**
   * CR-CRU-129 §S1 — the pane/timeline feed, unchanged on the wire: it still
   * carries milestones and gates, which now come from their own tables rather
   * than from the capped buffer. Each table is read newest-first up to `limit`
   * and the three are merged, so the answer is the same `limit` newest rows it
   * has always been.
   */
  listEvents(projectKey?: string, limit = 50): RunEvent[] {
    // CR-CRU-012 §S1b — archived projects' events are excluded (not deleted).
    // CR-CRU-073 §S1 — the pane/timeline feed EXCLUDES retired gates
    // (retired_at IS NOT NULL); getEvent still serves them for audit.
    const scope = projectKey === undefined ? "" : "project_key = ? AND ";
    const args: (string | number)[] = projectKey === undefined ? [limit] : [projectKey, limit];
    const newest = (source: string): EventRow[] =>
      this.db
        .query<EventRow, (string | number)[]>(
          `${source} WHERE ${scope}${Store.NOT_ARCHIVED_SUBQUERY} AND retired_at IS NULL
           ORDER BY timestamp DESC, rowid DESC LIMIT ?`,
        )
        .all(...args);
    return this.toEvents(
      [...newest(`SELECT * FROM events`), ...newest(MILESTONE_ROWS), ...newest(GATE_ROWS)]
        .sort(Store.newestFirst)
        .slice(0, limit),
      false,
    );
  }

  /**
   * A project's newest feed row — the first of `listEvents(projectKey, ∞)` —
   * read without the history behind it: from each of the three tables only
   * the rows at that table's newest instant, merged the way `listEvents`
   * merges them, so a same-instant tie resolves exactly as it does there.
   */
  newestEvent(projectKey: string): RunEvent | undefined {
    // A table's time is compared in WHERE, where `timestamp` names the stored
    // column: the milestones pass the expression their rows read at.
    const atNewest = (source: string, table: string, time = "timestamp"): EventRow[] =>
      this.db
        .query<EventRow, [string, string]>(
          `${source} WHERE project_key = ? AND ${Store.NOT_ARCHIVED_SUBQUERY} AND retired_at IS NULL
             AND ${time} = (SELECT MAX(${time}) FROM ${table}
                              WHERE project_key = ? AND retired_at IS NULL)
           ORDER BY timestamp DESC, rowid DESC`,
        )
        .all(projectKey, projectKey);
    const row = [
      ...atNewest(`SELECT * FROM events`, "events"),
      ...atNewest(MILESTONE_ROWS, "milestones", MILESTONE_TIME),
      ...atNewest(GATE_ROWS, "gates"),
    ].sort(Store.newestFirst)[0];
    return row === undefined ? undefined : this.toEvents([row], false)[0];
  }

  /**
   * A project's newest run — its newest test run (an aborted one included)
   * or compile result — read as one row, never the history behind it.
   * Registrations and unregistrations are never a run; milestones and gates
   * live in their own tables and are never read here. Same scope as
   * `newestEvent`: not archived, not retired.
   */
  newestRun(projectKey: string, skipLint = false): RunEvent | undefined {
    // A lint record carries its linter in the payload blob; skipping lint
    // reads the newest run as if no lint record existed.
    const notLint = skipLint ? "AND json_extract(payload, '$.lint') IS NULL" : "";
    const row = this.db
      .query<EventRow, [string]>(
        `SELECT * FROM events WHERE project_key = ? AND ${Store.NOT_ARCHIVED_SUBQUERY}
           AND retired_at IS NULL AND kind != 'lifecycle' ${notLint}
         ORDER BY timestamp DESC, rowid DESC LIMIT 1`,
      )
      .get(projectKey);
    return row === null ? undefined : this.toEvents([row], false)[0];
  }

  /**
   * A project's per-UTC-day coverage: for each day a coverage-bearing run
   * of the feed fell on, that day's newest such run (in `listEvents`' order),
   * newest day first. Only runs carry coverage — a record's projection never
   * does — and only each day's newest instant is read, never the runs
   * between.
   */
  listCoverageDays(projectKey: string): Array<{ id: string; timestamp: number; coverage: Coverage }> {
    const rows = this.db
      .query<{ id: string; timestamp: number; coverage: string }, [string]>(
        `SELECT id, timestamp, coverage FROM (
           SELECT id, timestamp, coverage, rowid AS seq,
                  RANK() OVER (
                    PARTITION BY strftime('%Y-%m-%d', timestamp / 1000, 'unixepoch')
                    ORDER BY timestamp DESC
                  ) AS place
           FROM events
           WHERE project_key = ? AND coverage IS NOT NULL
             AND ${Store.NOT_ARCHIVED_SUBQUERY} AND retired_at IS NULL)
         WHERE place = 1
         ORDER BY timestamp DESC, seq DESC`,
      )
      .all(projectKey)
      .sort(Store.newestFirst);
    const days = new Set<string>();
    const newest: Array<{ id: string; timestamp: number; coverage: Coverage }> = [];
    for (const row of rows) {
      const day = new Date(row.timestamp).toISOString().slice(0, 10);
      if (days.has(day)) continue;
      days.add(day);
      newest.push({ id: row.id, timestamp: row.timestamp, coverage: JSON.parse(row.coverage) as Coverage });
    }
    return newest;
  }

  /**
   * CR-CRU-032 §S1 — anchored fetch: exactly the runs linked to one cycle,
   * i.e. whose parsed `context.cycleId` equals `cycleId`. Newest-first, like
   * listEvents; archived projects excluded. Unlinked runs (no context) and
   * other cycles' runs are filtered out. `context` is JSON in the column, so
   * the match is done on the parsed value (same pattern as
   * deriveBoundaryColumns).
   *
   * CR-CRU-129 §S1 — over all three tables: a gate carries a cycle binding
   * (CR-CRU-056 gates parity) and belongs in its cycle's fetch wherever the
   * row is stored.
   */
  listEventsForCycle(projectKey: string, cycleId: number): RunEvent[] {
    const linked = (source: string): EventRow[] =>
      this.db
        .query<EventRow, [string]>(
          `${source} WHERE project_key = ? AND context IS NOT NULL
           AND ${Store.NOT_ARCHIVED_SUBQUERY}
           ORDER BY timestamp DESC, rowid DESC`,
        )
        .all(projectKey);
    return this.toEvents(
      [...linked(`SELECT * FROM events`), ...linked(MILESTONE_ROWS), ...linked(GATE_ROWS)]
        .filter((row) => {
          const context = JSON.parse(row.context!) as RunContext;
          return context.cycleId === cycleId;
        })
        .sort(Store.newestFirst),
      false,
    );
  }

  /**
   * The runs filed under one release, newest first, aborted ones included —
   * the `listEventsForCycle` anchor's counterpart, read off the `release`
   * column through its `(project_key, release, timestamp)` index. Only the
   * events table carries the column, so no record table is read. An unknown
   * label answers an empty list; archived projects are excluded.
   */
  listEventsForRelease(projectKey: string, release: string): RunEvent[] {
    const rows = this.db
      .query<EventRow, [string, string]>(
        `SELECT * FROM events WHERE project_key = ? AND release = ?
           AND ${Store.NOT_ARCHIVED_SUBQUERY}
         ORDER BY timestamp DESC, rowid DESC`,
      )
      .all(projectKey, release);
    return this.toEvents(rows.sort(Store.newestFirst), false);
  }

  /**
   * How many runs are filed under each release, in ONE grouped read off the
   * `release` column, aborted runs included: the count `listEventsForRelease`
   * would answer per label, for every label at once. A release with no run filed under it has
   * no entry; archived projects are excluded.
   */
  countRunsByRelease(projectKey: string): Map<string, number> {
    const rows = this.db
      .query<{ release: string; n: number }, [string]>(
        `SELECT release, COUNT(*) AS n FROM events
          WHERE project_key = ? AND release IS NOT NULL
            AND ${Store.NOT_ARCHIVED_SUBQUERY}
          GROUP BY release`,
      )
      .all(projectKey);
    return new Map(rows.map((row) => [row.release, row.n]));
  }

  /**
   * Every gate snapshot of a project, oldest first, RETIRED ONES INCLUDED:
   * the history read's source, and the one read that returns a retired gate
   * beside the live ones (the feed leaves them out; `getEvent` serves one at
   * a time). One statement over the gate table, whatever the number of
   * releases it is later grouped under; archived projects are excluded.
   */
  listGatesWithRetired(projectKey: string): RunEvent[] {
    const rows = this.db
      .query<EventRow, [string]>(
        `${GATE_ROWS} WHERE project_key = ? AND ${Store.NOT_ARCHIVED_SUBQUERY}
         ORDER BY timestamp ASC, rowid ASC`,
      )
      .all(projectKey);
    return rows
      .sort((a, b) => Store.newestFirst(b, a))
      .map((row) => Store.toEvent(row));
  }

  /**
   * Every release label the project's roadmap has declared: the release a
   * queued CR is planned into, a live release proposal, and a recorded
   * release. Deduplicated and in version order. A run may be filed only
   * under one of these.
   */
  declaredReleaseLabels(projectKey: string): string[] {
    const queued = this.db
      .query<{ release: string }, [string]>(
        `SELECT DISTINCT release FROM queue_entries
          WHERE project_key = ? AND release IS NOT NULL`,
      )
      .all(projectKey)
      .map((row) => row.release);
    const recorded = [...this.listReleaseProposals(projectKey), ...this.listReleases(projectKey)]
      .map((event) => event.label)
      .filter((label): label is string => label !== undefined);
    return [...new Set([...queued, ...recorded])].sort(compareVersionLabels);
  }

  /**
   * The CRs each delivered release label holds, derived from the board's own
   * records rather than read off a list a caller typed
   * (docs/research/DN-crucible-a-releases-crs-are-derived.md). Built once per
   * call over every label `listReleases` answers, so every read of a release's
   * CRs reads the same lists.
   *
   * - `crs`: every CR assigned to the label — its live queue entry names it,
   *   or the declaration journal ever declared it in (`releaseMembers`, the
   *   burndown's membership), so clearing the live roadmap empties no shipped
   *   release — that is neither superseded nor void and has a closed plan with
   *   a merge commit, in queue order (a CR with no live entry follows, in
   *   journal order); then every CR a stored `crs` of the label's records
   *   names that has no plan with a merge commit anywhere, in stored order,
   *   once.
   * - `superseded` and `void`: the assigned CRs whose live entry carries that
   *   lifecycle, in queue order.
   * - `assigned`: every assigned CR that is neither, merged or not, in queue
   *   order — the work a release row counts, completed or pending.
   */
  derivedReleaseCrs(projectKey: string): Map<string, DerivedReleaseCrs> {
    const derived = new Map<string, DerivedReleaseCrs>();
    const records = this.listReleases(projectKey);
    const labels = new Set(records.flatMap((record) => (record.label !== undefined ? [record.label] : [])));
    if (labels.size === 0) return derived;
    const entries = this.listQueue(projectKey);
    const journal = this.listQueueDeclarations(projectKey);
    const plans = this.listPlans(projectKey);
    const merged = new Set(
      plans.filter((plan) => plan.status === "closed" && plan.merge !== undefined).map((plan) => plan.cr),
    );
    const everMerged = new Set(plans.filter((plan) => plan.merge !== undefined).map((plan) => plan.cr));
    const live = new Map(entries.map((entry) => [entry.cr, entry]));
    // Queue order for a live CR; a CR the live queue no longer holds follows,
    // in the order the journal first names it.
    const order = new Map<string, number>();
    for (const entry of entries) order.set(entry.cr, order.size);
    for (const row of journal) if (!order.has(row.cr)) order.set(row.cr, order.size);
    for (const label of labels) {
      const members = [...releaseMembers(label, entries, journal)].sort(
        (a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0),
      );
      const crs: string[] = [];
      const superseded: string[] = [];
      const voided: string[] = [];
      const assigned: string[] = [];
      for (const cr of members) {
        const state = live.get(cr)?.lifecycle?.state;
        if (state === "SUPERSEDED") superseded.push(cr);
        else if (state === "VOID") voided.push(cr);
        else {
          assigned.push(cr);
          if (merged.has(cr)) crs.push(cr);
        }
      }
      const listed = new Set(crs);
      for (const record of records) {
        if (record.label !== label) continue;
        for (const cr of record.crs ?? []) {
          if (everMerged.has(cr) || listed.has(cr)) continue;
          listed.add(cr);
          crs.push(cr);
        }
      }
      derived.set(label, { crs, superseded, void: voided, assigned });
    }
    return derived;
  }

  /**
   * CR-CRU-074 §S3 — the releases a project has recorded, newest-first: the
   * milestone events of type `release`, whose `label` carries the version and
   * `commit` the tagged sha. Archived projects are excluded through the same
   * subquery `listAgents`/`listEvents`/`listOpenRuns` use (CR-CRU-012 §S1b) —
   * an archived project contributes nothing to any live surface, and nothing
   * is deleted, so unarchiving restores its history. `type` is JSON in the
   * payload column, so the match is done on the parsed value (same pattern as
   * listEventsForCycle above); no other milestone type can leak in.
   *
   * CR-CRU-080 §S4/AC9 — "newest-first" means newest SHIPPED, not newest
   * ingested: the order is by `releasedAt` (the tag's own date), which the
   * backfill's ingest minute could never reproduce. A release recorded before
   * §S4 carries none, so its ingest instant stands in for its ship instant —
   * that keeps the pre-§S4 rows in exactly the newest-ingest-first order they
   * have always had, instead of sinking them behind an invented zero. The SQL
   * order is the tiebreaker: `Array#sort` is stable.
   */
  listReleases(projectKey: string): RunEvent[] {
    // CR-CRU-129 §S1 — a QUERY BY TYPE against the record table, not a scan of
    // every milestone re-parsing its blob: `type` is a real column, derived at
    // the insert seam from the same field the payload carries.
    //
    // CR-CRU-130 §S2 — and settled history is now everything that is NOT a
    // plan, which is the half of the pair a second type name used to say.
    // `RELEASE_IS_A_PLAN` is the one place that line is drawn (see it for why
    // an undelivered release with NO target is history rather than a plan);
    // both halves are column predicates, so this is still an indexed read and
    // not a re-parse of the blob.
    const rows = this.db
      .query<EventRow, [string]>(
        `${MILESTONE_ROWS} WHERE project_key = ? AND type = 'release'
         AND NOT (${RELEASE_IS_A_PLAN})
         AND ${Store.NOT_ARCHIVED_SUBQUERY}
         ORDER BY timestamp DESC, rowid DESC`,
      )
      .all(projectKey);
    return rows
      .map((row) => Store.toEvent(row))
      .sort((a, b) => {
        // `releasedAt` is epoch SECONDS (git's `%ct`); the ingest `timestamp`
        // is epoch MS and stands in for a release that carries no ship date.
        const shippedA = a.releasedAt !== undefined ? a.releasedAt * 1000 : a.timestamp;
        const shippedB = b.releasedAt !== undefined ? b.releasedAt * 1000 : b.timestamp;
        return shippedB - shippedA;
      });
  }

  /**
   * CR-CRU-091 §S1 — the LIVE release proposals, ordered by VERSION.
   *
   * CR-CRU-130 §S2 — a PROPOSED release is no longer a record kind of its own:
   * it is a `release` milestone carrying a `targetAt` and no `deliveredAt`, so
   * this read is the UNDELIVERED half of the very rows `listReleases` answers
   * the delivered half of. Beside that read and never inside it, for the
   * reason §S1 gave and this CR keeps: settled history and a plan are
   * different answers, and one query returning both would render the pair.
   * Same archived-project exclusion.
   *
   * LIVE means `retired_at IS NULL`: a record a REVISION has superseded is no
   * longer the live one for its label, and returning it here would render two
   * plans for one label. It stays auditable through `getEvent`. Delivery is no
   * longer said by that column — it is said by `delivered_at`, directly.
   *
   * ORDER IS VERSION, ASCENDING (AC1: proposing `0.3.0` then `0.2.1` yields
   * `0.2.1`, `0.3.0`) — deliberately NOT the declared target and NOT arrival
   * order. Version orders the strip; a target is a plan and can slip, so a
   * target contradicting version order is a planning conflict to surface, not
   * a reason to re-sort. Equal versions keep the SQL order (`Array#sort` is
   * stable), which is what makes a repeated label deterministic rather than
   * arbitrary.
   */
  listReleaseProposals(projectKey: string): RunEvent[] {
    const rows = this.db
      .query<EventRow, [string]>(
        `${MILESTONE_ROWS} WHERE project_key = ? AND type = 'release'
         AND ${RELEASE_IS_A_PLAN}
         AND retired_at IS NULL AND ${Store.NOT_ARCHIVED_SUBQUERY}
         ORDER BY timestamp DESC, rowid DESC`,
      )
      .all(projectKey);
    return rows
      .map((row) => Store.toEvent(row))
      .sort((a, b) => compareVersionLabels(a.label ?? "", b.label ?? ""));
  }

  /**
   * CR-CRU-129 §S3 — the records of ONE milestone type, newest-first.
   *
   * The general form of `listReleases`/`listReleaseProposals`, which each
   * answer one hardcoded type: this one takes the type as an ARGUMENT and
   * therefore serves a vocabulary nobody compiled in. C1 stored `type` as
   * unconstrained TEXT with no CHECK, so the STORE is already open on those
   * terms, and CR-CRU-130 makes the vocabulary project-definable — a read that
   * validated its argument against today's six types would have to be edited
   * again the first time a project names a seventh. There is no known-type
   * lookup here and there must not be one: an unrecorded type is an EMPTY
   * answer, not an error.
   *
   * WHOLE, not windowed (§S3). The answer is every matching record, because
   * the question it replaces — `cr_merged_crs` scanning the newest N events —
   * was wrong precisely in being bounded: a window over a table that also
   * holds telemetry drops records silently as the telemetry grows. Nothing
   * here is paged, and the `(project_key, type)` index means the query touches
   * the rows it returns rather than the table they sit in.
   *
   * RETIREMENT IS NOT FILTERED, deliberately. `listReleaseProposals` excludes
   * retired rows because a consumed proposal is no longer a plan — that is a
   * judgement about ONE type, and a type-agnostic read cannot make it for a
   * type it has never heard of. `retiredAt` rides on the row (`toEvent`), so
   * the caller that knows what retirement means for its type decides.
   *
   * Archived projects are excluded through the same subquery every other
   * project-scoped read uses: nothing is deleted, and unarchiving restores it.
   *
   * CR-CRU-130 §S1 — the SAME read answers "what is outstanding" and "what is
   * due before/after", through `dates`. EXTENDED rather than joined by a
   * second record read, because a second read would have to be kept unwindowed
   * and projection-free in parallel with this one and would drift the first
   * time only one of them was corrected. `type` becomes OPTIONAL (`null`) for
   * exactly the same reason the route above makes it so: what is outstanding
   * is a question ACROSS types, including types this build has never heard of.
   * The filters are COLUMN predicates, so the answer is still the rows the
   * `(project_key, type)` index leads to rather than a scan that re-parses
   * every blob.
   *
   * `label`, when given, narrows the answer to the records filed under that
   * one label — a release's own records, rather than every release's for the
   * caller to sift. It is a column predicate like the others and, unlike the
   * dates, says nothing about retirement: it narrows the audit read, it does
   * not change the question.
   */
  listMilestonesByType(
    projectKey: string,
    type: string | null,
    dates?: MilestoneDateFilter,
    label?: string,
  ): RunEvent[] {
    const where: string[] = ["project_key = ?"];
    const args: (string | number)[] = [projectKey];
    if (type !== null) {
      where.push("type = ?");
      args.push(type);
    }
    if (label !== undefined) {
      where.push("label = ?");
      args.push(label);
    }
    // CR-CRU-130 §S2 — A DATE QUESTION IS A QUESTION ABOUT LIVE RECORDS, and
    // that is the ONE thing the dates add to the read's retirement rule above.
    //
    // THE PRESENCE OF A DATE FILTER IS WHAT LICENSES THE JUDGEMENT, which is
    // why the clause appears here and nowhere else — a reader finding
    // `retired_at IS NULL` only under a filter would otherwise read it as a
    // bug. The doc above declines to filter retirement because a type-agnostic
    // read cannot know what retirement MEANS for a type it has never heard of.
    // That reasoning is untouched and still decides the unfiltered read, which
    // stays the AUDIT read. But a caller asking `delivered`/`targetBefore`/
    // `targetAfter` has said which question it is asking, and every one of
    // them is about goals the project still holds: what is outstanding, what
    // is due, what slipped. A superseded record holds none of them — it is
    // history, not something pending — and that is true whatever its type, so
    // the read CAN make the judgement here where it could not above.
    //
    // §S2 makes it concrete: a revised release proposal used to leave a
    // `release-proposal` row behind, invisible to a `release` read; it now
    // leaves an undelivered `release`, which without this clause would answer
    // "outstanding" for a target nobody aims at any more — two live plans for
    // one label, the very thing `retired_at` is stamped to prevent. Both
    // halves are pinned together in
    // `tests/unit/undelivered-release-is-the-plannable-target.test.ts` consumer 5:
    // the dated read answers the live record alone, the unfiltered one answers
    // the predecessor too, still carrying the target it declared.
    if (dates !== undefined && Object.keys(dates).length > 0) {
      where.push("retired_at IS NULL");
    }
    if (dates?.delivered !== undefined) {
      // ABSENCE is the signal, so the test is NULL-ness rather than a
      // comparison with a sentinel: a record has been delivered exactly when
      // it holds a date saying so.
      //
      // THE COLUMN ALONE, deliberately — this filter asks "does it carry a
      // delivered date?", which is a different question from the one
      // `RELEASE_IS_A_PLAN` answers ("is this release still a plannable
      // plan?"). A release that shipped without stating a date, and the
      // pre-CR-CRU-080 legacy release beside it, answer SETTLED there and
      // UNDELIVERED here, and both are true of them. See that predicate for
      // the ruling; the asymmetry is pinned by a test so it cannot invert.
      where.push(dates.delivered ? "delivered_at IS NOT NULL" : "delivered_at IS NULL");
    }
    if (dates?.targetBefore !== undefined) {
      // `target_at IS NOT NULL` is stated rather than relied on: SQLite would
      // exclude a NULL from `< ?` anyway, but an UNDATED milestone is due at
      // no time at all, and saying so keeps the intent readable next to the
      // rule the `delivered` clause above states in the other direction.
      where.push("target_at IS NOT NULL AND target_at < ?");
      args.push(dates.targetBefore);
    }
    if (dates?.targetAfter !== undefined) {
      where.push("target_at IS NOT NULL AND target_at > ?");
      args.push(dates.targetAfter);
    }
    return this.db
      .query<EventRow, (string | number)[]>(
        `${MILESTONE_ROWS} WHERE ${where.join(" AND ")}
         AND ${Store.NOT_ARCHIVED_SUBQUERY}
         ORDER BY timestamp DESC, rowid DESC`,
      )
      .all(...args)
      .map((row) => Store.toEvent(row));
  }

  /**
   * Cheap SQL count of raw (non-rolled-up) events, optionally scoped to a
   * project. CR-CRU-129 §S1 — across the three tables an event now lives in,
   * so the number still means everything not yet folded away.
   */
  countEvents(projectKey?: string): number {
    const count = (table: string): number =>
      projectKey === undefined
        ? this.db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n
        : this.db
            .query<{ n: number }, [string]>(
              `SELECT COUNT(*) AS n FROM ${table} WHERE project_key = ?`,
            )
            .get(projectKey)!.n;
    return count("events") + count("milestones") + count("gates");
  }

  /**
   * The by-id audit read. CR-CRU-129 §S1 — it MUST keep answering for a moved
   * record: a RETIRED gate and a CONSUMED proposal are served by no live list,
   * and the store's own contract already promises they stay auditable here.
   */
  getEvent(id: string): RunEvent | null {
    const row = this.eventRowById(id);
    return row === null ? null : this.toEvents([row])[0]!;
  }

  /** The row behind `getEvent`: the events table first, then each record table. */
  private eventRowById(id: string): EventRow | null {
    for (const source of [`SELECT * FROM events`, MILESTONE_ROWS, GATE_ROWS]) {
      const row = this.db.query<EventRow, [string]>(`${source} WHERE id = ?`).get(id);
      if (row !== null) return row;
    }
    return null;
  }

  /**
   * `getEvent` without a run's tree or raw output: every other field it
   * serves, a compile report included. Reads no suite, case or raw row.
   */
  private getEventHead(id: string): RunEvent | null {
    const row = this.eventRowById(id);
    if (row === null) return null;
    const ids = row.kind === "test" || row.kind === "compile" ? [row.id] : [];
    return Store.toEvent(row, this.loadRunDetails(ids, false).get(row.id));
  }

  /**
   * The `?depth=suites` read: run `id` without its tree or raw output, and its
   * suites in tree order with their STORED counts (never recounted from leaves).
   * Reads no case row. `suites` is absent when the run has no tree; null when
   * no event has the id. `rawBytes` is the raw output's UTF-8 byte length,
   * counted in SQL so the raw text is never read; absent when the run has none.
   * `coverageFileCount` is how many coverage files the run has, counted by one
   * aggregate so no file row is read; absent when the run has none.
   */
  getEventSuites(
    id: string,
  ): {
    event: RunEvent;
    suites?: SuiteSummary[];
    rawBytes?: number;
    coverageFileCount?: number;
  } | null {
    const event = this.getEventHead(id);
    if (event === null) return null;
    const fileCount = this.db
      .query<{ n: number }, [string]>(
        `SELECT COUNT(*) AS n FROM run_coverage_files WHERE event_id = ?`,
      )
      .get(id)!.n;
    const files = fileCount > 0 ? { coverageFileCount: fileCount } : {};
    const run = this.db
      .query<{ has_tree: number; raw_bytes: number | null }, [string]>(
        `SELECT has_tree, LENGTH(CAST(raw AS BLOB)) AS raw_bytes FROM run_details WHERE event_id = ?`,
      )
      .get(id);
    const rawBytes = run?.raw_bytes ?? null;
    const raw = { ...(rawBytes !== null ? { rawBytes } : {}), ...files };
    if (run?.has_tree !== 1) return { event, ...raw };
    const suites = this.db
      .query<RunSuiteCountsRow, [string]>(
        `SELECT name, status, browser, passed, failed, pending FROM run_suites
          WHERE event_id = ? ORDER BY position`,
      )
      .all(id)
      .map((row) => ({
        name: row.name,
        status: row.status as SuiteNode["status"],
        counts: { passed: row.passed, failed: row.failed, pending: row.pending },
        ...(row.browser !== null ? { browser: row.browser } : {}),
      }));
    return { event, suites, ...raw };
  }

  /**
   * The `?suite=` read: run `id` without its tree or raw output, and the FIRST
   * of its suites named `name` (under `browser`, when one is given), fully
   * expanded. Reads that one suite's case rows and no other's. `suite` is
   * absent when none matches; null when no event has the id. `rawBytes` as
   * for `getEventSuites`.
   */
  getEventSuite(
    id: string,
    name: string,
    browser: string | null,
  ): { event: RunEvent; suite?: SuiteNode; rawBytes?: number } | null {
    const event = this.getEventHead(id);
    if (event === null) return null;
    const rawBytes = this.rawBytesOf(id);
    const raw = rawBytes !== null ? { rawBytes } : {};
    const columns = `SELECT event_id, position, name, status, browser FROM run_suites`;
    const row =
      browser === null
        ? this.db
            .query<RunSuiteRow, [string, string]>(
              `${columns} WHERE event_id = ? AND name = ? ORDER BY position LIMIT 1`,
            )
            .get(id, name)
        : this.db
            .query<RunSuiteRow, [string, string, string]>(
              `${columns} WHERE event_id = ? AND name = ? AND browser = ? ORDER BY position LIMIT 1`,
            )
            .get(id, name, browser);
    if (row === null) return { event, ...raw };
    const suite = suiteNodeOf(row);
    const caseRows = this.db
      .query<RunCaseRow, [string, number]>(
        `SELECT event_id, suite_position, name, status, duration_ms, has_failure,
                failure_message, failure_type, failure_trace
           FROM run_cases WHERE event_id = ? AND suite_position = ? ORDER BY position`,
      )
      .all(id, row.position);
    for (const caseRow of caseRows) suite.children.push(testLeafOf(caseRow));
    const stepRows = this.db
      .query<RunStepRow, [string, number]>(
        `${STEP_READ} WHERE event_id = ? AND suite_position = ? ORDER BY case_position, position`,
      )
      .all(id, row.position);
    for (const stepRow of stepRows) addStep(suite.children[stepRow.case_position], stepRow);
    return { event, suite, ...raw };
  }

  /**
   * The `?depth=coverage` read: event `id` without a run's tree or raw output,
   * and its coverage files in their kept order — all of them, or the first
   * `limit` when one is given. The count and the root are the whole run's
   * however few files are answered, read by one aggregate (the count, and the
   * least and greatest names, whose shared directory is every name's), so no
   * more file rows are read than are answered. An event with no files answers
   * the count 0, no file and the root `""`; null when no event has the id.
   * Reads no suite, case, step or raw row.
   */
  getEventCoverage(id: string, limit?: number): ({ event: RunEvent } & EventCoverageFiles) | null {
    const event = this.getEventHead(id);
    if (event === null) return null;
    const whole = this.db
      .query<{ n: number; least: string | null; greatest: string | null }, [string]>(
        `SELECT COUNT(*) AS n, MIN(path) AS least, MAX(path) AS greatest
           FROM run_coverage_files WHERE event_id = ?`,
      )
      .get(id)!;
    if (whole.n === 0 || whole.least === null || whole.greatest === null) {
      return { event, coverageFileCount: 0, coverageFiles: [], coverageRoot: "" };
    }
    const columns = `SELECT path, lines_total, lines_covered, functions_total, functions_covered
           FROM run_coverage_files WHERE event_id = ? ORDER BY position`;
    const rows =
      limit === undefined
        ? this.db.query<RunCoverageFileRow, [string]>(columns).all(id)
        : this.db
            .query<RunCoverageFileRow, [string, number]>(`${columns} LIMIT ?`)
            // A limit above the run's count answers every file: the count bounds it.
            .all(id, Math.min(limit, whole.n));
    return {
      event,
      coverageFileCount: whole.n,
      coverageFiles: rows.map(coverageFileOf),
      coverageRoot: sharedDirectory(whole.least, whole.greatest),
    };
  }

  /** Run `id`'s raw output's UTF-8 byte length, counted without reading the
   *  text; null when the run has no raw output. */
  private rawBytesOf(id: string): number | null {
    return (
      this.db
        .query<{ raw_bytes: number | null }, [string]>(
          `SELECT LENGTH(CAST(raw AS BLOB)) AS raw_bytes FROM run_details WHERE event_id = ?`,
        )
        .get(id)?.raw_bytes ?? null
    );
  }

  deleteEvent(id: string, projectKey: string): boolean {
    for (const table of ["events", "milestones", "gates"]) {
      const row = this.db
        .query<{ project_key: string }, [string]>(
          `SELECT project_key FROM ${table} WHERE id = ?`,
        )
        .get(id);
      if (row === null) continue;
      if (row.project_key !== projectKey) return false;
      writeTransaction(this.db, () => {
        // A run's detail rows go with it.
        if (table === "events") this.deleteRunDetail(id);
        this.db.query(`DELETE FROM ${table} WHERE id = ?`).run(id);
      })();
      this.emit("events", projectKey);
      return true;
    }
    return false;
  }

  clearEvents(projectKey: string): number {
    let changes = 0;
    writeTransaction(this.db, () => {
      // Every cleared run's detail rows go with it.
      this.deleteProjectRunDetail(projectKey);
      for (const table of ["events", "milestones", "gates"]) {
        changes += this.db.query(`DELETE FROM ${table} WHERE project_key = ?`).run(projectKey)
          .changes;
      }
    })();
    this.emit("events", projectKey);
    return changes;
  }

  /** Remove one run's detail rows (its suites, cases, raw output, compile report, coverage files). */
  private deleteRunDetail(eventId: string): void {
    for (const table of RUN_DETAIL_TABLES) {
      this.db.query(`DELETE FROM ${table} WHERE event_id = ?`).run(eventId);
    }
  }

  /** Remove the detail rows of every run a project holds, before the runs themselves. */
  private deleteProjectRunDetail(projectKey: string): void {
    for (const table of RUN_DETAIL_TABLES) {
      this.db
        .query(
          `DELETE FROM ${table} WHERE event_id IN (SELECT id FROM events WHERE project_key = ?)`,
        )
        .run(projectKey);
    }
  }

  private nextEventId(): string {
    return `evt-${Date.now()}-${++this.seq}`;
  }

  /**
   * CR-CRU-013 §S1+§S4b — the kind-specific carrying fields an event stores in
   * the ONE generic payload column (NULL when it carries none).
   *
   * CR-CRU-081 §S3 — a single projection, shared by the INSERT below and by
   * the in-place provenance repair, so a repaired row's payload is identical
   * in shape and key order to a freshly inserted one (which is what lets the
   * repair decide "nothing changed" by comparing the two strings).
   */
  private static payloadColumn(event: RunEvent): string | null {
    const payloadObj: Record<string, unknown> = {
      ...(event.gate !== undefined ? { gate: event.gate } : {}),
      ...(event.type !== undefined ? { type: event.type } : {}),
      ...(event.label !== undefined ? { label: event.label } : {}),
      ...(event.commit !== undefined ? { commit: event.commit } : {}),
      // CR-CRU-017 §S1 — the RUN-abort reason rides the generic payload blob
      // (no fourth column: §S0 pins exactly three).
      ...(event.abortReason !== undefined ? { abortReason: event.abortReason } : {}),
      // CR-CRU-200 §S3 — an untrusted stream's reason rides the same blob.
      ...(event.incomplete !== undefined ? { incomplete: event.incomplete } : {}),
      // A lint record's linter rides the same blob: no column, no migration.
      ...(event.lint !== undefined ? { lint: event.lint } : {}),
      // Tripwire leak records ride the same blob: no column, no migration.
      ...(event.leaks !== undefined && event.leaks.length > 0 ? { leaks: event.leaks } : {}),
      // CR-CRU-038 §S2b — run-level raw output rides the generic payload blob.
      ...(event.raw !== undefined ? { raw: event.raw } : {}),
      // CR-CRU-073 §S1 — the gated release version rides the generic payload
      // blob (first-class on the event, never inside the gate object).
      ...(event.version !== undefined ? { version: event.version } : {}),
      // CR-CRU-162 §G5 — a gate's no-mistakes run id rides the same blob.
      ...(event.runId !== undefined ? { runId: event.runId } : {}),
      // CR-CRU-080 §S4 — release provenance (the tag's ship date and the CR
      // ids the release shipped) rides the SAME generic payload blob, which is
      // why §S4 needs no column and no migration (SCHEMA_VERSION stays 7).
      ...(event.releasedAt !== undefined ? { releasedAt: event.releasedAt } : {}),
      ...(event.crs !== undefined ? { crs: event.crs } : {}),
      // CR-CRU-084 §S1/AC6 — and the packages the release delivered, in the
      // SAME blob for the SAME reason: no column, no migration.
      ...(event.packages !== undefined ? { packages: event.packages } : {}),
      // CR-CRU-091 §S1 / CR-CRU-130 §S1 — a milestone's two dates ride the
      // same blob as everything else it carries; the COLUMNS beside it are
      // DERIVED from exactly these two keys at `insertRecord` below, which is
      // what stops the two representations disagreeing.
      ...(event.targetAt !== undefined ? { targetAt: event.targetAt } : {}),
      ...(event.deliveredAt !== undefined ? { deliveredAt: event.deliveredAt } : {}),
      // A release's start rides the same blob. Only a record stores
      // `startedAt` here: a run's start has its own column.
      ...(event.kind === "milestone" && event.startedAt !== undefined
        ? { startedAt: event.startedAt }
        : {}),
      ...(event.startCommit !== undefined ? { startCommit: event.startCommit } : {}),
      // A gate's verdict, and a closer's reason for overriding one, ride the
      // same blob: no column, no migration.
      ...(event.outcome !== undefined ? { outcome: event.outcome } : {}),
      ...(event.passed !== undefined ? { passed: event.passed } : {}),
      ...(event.failed !== undefined ? { failed: event.failed } : {}),
      ...(event.failingTests !== undefined ? { failingTests: event.failingTests } : {}),
      ...(event.scope !== undefined ? { scope: event.scope } : {}),
      ...(event.suites !== undefined ? { suites: event.suites } : {}),
      ...(event.scopeSelection !== undefined ? { scopeSelection: event.scopeSelection } : {}),
      ...(event.wouldScope !== undefined ? { wouldScope: event.wouldScope } : {}),
      ...(event.acceptedFailingGateReason !== undefined
        ? { acceptedFailingGateReason: event.acceptedFailingGateReason }
        : {}),
      ...(event.mergedAt !== undefined ? { mergedAt: event.mergedAt } : {}),
      // A release gate's snapshot rides the same blob.
      ...(event.releaseGate !== undefined ? { releaseGate: event.releaseGate } : {}),
    };
    return Object.keys(payloadObj).length > 0 ? JSON.stringify(payloadObj) : null;
  }

  /**
   * CR-CRU-129 §S1 — a RECORD is written to its own table, never to the capped
   * buffer, and therefore never triggers a retention sweep of its own. The
   * change-notification is unchanged (`events`): the pane feed the listener
   * drives still carries records, so the affected consumer surface is the same
   * one it has always been.
   *
   * The filtered columns (`type`/`label`, `version`) are DERIVED here, at the
   * one row-insert seam, from the very fields `payloadColumn` serialises — the
   * `cycle_id` precedent below — so no caller can set one representation
   * without the other and the column can never disagree with the blob.
   */
  private insertRecord(event: RunEvent): void {
    const payload = Store.payloadColumn(event);
    if (event.kind === "milestone") {
      this.db
        .query(
          `INSERT INTO milestones (id, project_key, agent_id, tier, codec, timestamp, type,
             label, target_at, delivered_at, payload, context, role, role_inferred, retired_at,
             cycle_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          event.id,
          event.projectKey,
          event.agentId,
          event.tier,
          event.codec ?? null,
          event.timestamp,
          event.type ?? null,
          event.label ?? null,
          // CR-CRU-130 §S1 — the two dates, derived HERE from the very fields
          // `payloadColumn` serialised, on the `type`/`label` terms above.
          event.targetAt ?? null,
          deliveredAtOf(event),
          payload,
          event.context !== undefined ? JSON.stringify(event.context) : null,
          event.role ?? null,
          event.role !== undefined ? (event.roleInferred === true ? 1 : 0) : null,
          event.retiredAt ?? null,
          event.context?.cycleId ?? event.cycleId ?? null,
        );
    } else {
      this.db
        .query(
          `INSERT INTO gates (id, project_key, agent_id, tier, codec, timestamp, version,
             payload, context, role, role_inferred, retired_at, cycle_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          event.id,
          event.projectKey,
          event.agentId,
          event.tier,
          event.codec ?? null,
          event.timestamp,
          event.version ?? null,
          payload,
          event.context !== undefined ? JSON.stringify(event.context) : null,
          event.role ?? null,
          event.role !== undefined ? (event.roleInferred === true ? 1 : 0) : null,
          event.retiredAt ?? null,
          event.context?.cycleId ?? event.cycleId ?? null,
        );
    }
    this.emit("events", event.projectKey);
  }

  private insertEvent(event: RunEvent): void {
    // CR-CRU-129 §S1 — records take the other door; only telemetry lands in
    // the capped table and only telemetry sweeps it.
    if (event.kind === "milestone" || event.kind === "gate") {
      this.insertRecord(event);
      return;
    }
    // A run's raw output is stored as a detail row, never inside `payload`.
    const payload = Store.payloadColumn({ ...event, raw: undefined });
    // The event row and its detail rows land together or not at all.
    writeTransaction(this.db, () => {
      this.db
        .query(
          `INSERT INTO events (id, project_key, agent_id, kind, tier, stack, codec,
             timestamp, name, total, passed, failed, pending, duration_ms,
             tree, coverage, compile, context, action, first_seen, payload,
             role, role_inferred, started_at, runtime_ms, status, retired_at,
             cycle_id, release, framework)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          event.id,
          event.projectKey,
          event.agentId,
          event.kind,
          event.tier,
          event.stack ?? null,
          event.codec ?? null,
          event.timestamp,
          event.name ?? null,
          event.summary?.total ?? null,
          event.summary?.passed ?? null,
          event.summary?.failed ?? null,
          event.summary?.pending ?? null,
          event.summary?.duration_ms ?? null,
          // The tree, compile report and raw output are detail rows
          // (`writeRunDetailRows`); these legacy columns stay NULL.
          null,
          event.coverage !== undefined ? JSON.stringify(event.coverage) : null,
          null,
          event.context !== undefined ? JSON.stringify(event.context) : null,
          event.action ?? null,
          event.firstSeen ?? null,
          payload,
          // CR-CRU-057 §S1 — role and its provenance move together: an event
          // with no declared role stores NULL in BOTH columns (never a 0 that
          // would read as "declared nothing").
          event.role ?? null,
          event.role !== undefined ? (event.roleInferred === true ? 1 : 0) : null,
          // CR-CRU-017 §S1 — the RUN lifecycle, NULL on every single-shot ingest
          // (graceful degradation: no runId, no lifecycle).
          event.startedAt ?? null,
          event.runtimeMs ?? null,
          event.status ?? null,
          // CR-CRU-073 §S1 — the release-retirement marker; NULL for a live gate
          // and for every non-gate row.
          event.retiredAt ?? null,
          // CR-CRU-094 §S1 — the column is DERIVED here, at the ONE row-insert
          // seam, from the context the ONE ingest seam (`resolveIngestAttach`)
          // stamped. Every surface that stores an event — the run routes and
          // the gates route alike — gets it for free, and no caller can set one
          // representation without the other, so the column can never disagree
          // with `context.cycleId`. NULL (never 0) when the run carries none.
          //
          // CR-CRU-094 §S2 — the second source is the LIFECYCLE record, which
          // has no `context` of its own to derive from (giving it one would
          // enrol a register/unregister event in the cycle's RUN lists). Only
          // `recordLifecycleEvent` sets the top-level field; every run-bearing
          // constructor still stamps `context` alone, so the two
          // representations remain incapable of disagreeing.
          event.context?.cycleId ?? event.cycleId ?? null,
          // The release this run verifies, as the route stamped it; NULL when
          // the run declared none.
          event.release ?? null,
          // The framework the run ran under, beside its stack; NULL when none.
          event.framework ?? null,
        );
      // The run's raw output is capped here, the one place both run routes
      // store it, after any codec has read the whole text; the limit is
      // resolved live, so an operator's edit holds on the next ingest.
      writeRunDetailRows(
        this.db,
        event.raw === undefined
          ? event
          : { ...event, raw: capRawOutput(event.raw, rawOutputChars()) },
      );
    })();
    this.enforceRetention(event.projectKey);
    this.emit("events", event.projectKey);
  }

  /**
   * Rows of `events` (or of the record tables) as events, each run's detail
   * rebuilt from its rows. The detail of every run among `rows` is read in
   * bulk — a fixed handful of queries per chunk of ids, never one per row.
   * Without `treeAndRaw` no run's tree or raw output is read (a compile
   * report still is): the reads answered with briefs only.
   */
  private toEvents(rows: EventRow[], treeAndRaw = true): RunEvent[] {
    const ids = rows
      .filter((row) => row.kind === "test" || row.kind === "compile")
      .map((row) => row.id);
    const details = this.loadRunDetails(ids, treeAndRaw);
    return rows.map((row) => Store.toEvent(row, details.get(row.id)));
  }

  private loadRunDetails(ids: string[], treeAndRaw = true): Map<string, RunDetail> {
    const details = new Map<string, RunDetail>();
    for (let start = 0; start < ids.length; start += RUN_DETAIL_CHUNK) {
      const chunk = ids.slice(start, start + RUN_DETAIL_CHUNK);
      const among = `event_id IN (${chunk.map(() => "?").join(", ")})`;
      const detailOf = (id: string): RunDetail => {
        let detail = details.get(id);
        if (detail === undefined) {
          detail = {};
          details.set(id, detail);
        }
        return detail;
      };

      const runRows = treeAndRaw
        ? this.db
            .query<RunDetailsRow, string[]>(`SELECT event_id, has_tree, raw FROM run_details WHERE ${among}`)
            .all(...chunk)
        : [];
      const treeIds = new Set<string>();
      for (const row of runRows) {
        const detail = detailOf(row.event_id);
        if (row.raw !== null) detail.raw = row.raw;
        if (row.has_tree === 1) {
          detail.tree = [];
          treeIds.add(row.event_id);
        }
      }
      if (treeIds.size > 0) {
        const suites = new Map<string, Map<number, SuiteNode>>();
        const suiteRows = this.db
          .query<RunSuiteRow, string[]>(
            `SELECT event_id, position, name, status, browser FROM run_suites
              WHERE ${among} ORDER BY event_id, position`,
          )
          .all(...chunk);
        for (const row of suiteRows) {
          const suite = suiteNodeOf(row);
          detailOf(row.event_id).tree!.push(suite);
          let byPosition = suites.get(row.event_id);
          if (byPosition === undefined) {
            byPosition = new Map();
            suites.set(row.event_id, byPosition);
          }
          byPosition.set(row.position, suite);
        }
        const caseRows = this.db
          .query<RunCaseRow, string[]>(
            `SELECT event_id, suite_position, name, status, duration_ms, has_failure,
                    failure_message, failure_type, failure_trace
               FROM run_cases WHERE ${among} ORDER BY event_id, suite_position, position`,
          )
          .all(...chunk);
        for (const row of caseRows) {
          const suite = suites.get(row.event_id)?.get(row.suite_position);
          if (suite === undefined) continue;
          suite.children.push(testLeafOf(row));
        }
        const stepRows = this.db
          .query<RunStepRow, string[]>(
            `${STEP_READ} WHERE ${among} ORDER BY event_id, suite_position, case_position, position`,
          )
          .all(...chunk);
        for (const row of stepRows) {
          addStep(suites.get(row.event_id)?.get(row.suite_position)?.children[row.case_position], row);
        }
      }

      const compileRows = this.db
        .query<RunCompileRow, string[]>(
          `SELECT event_id, format, error_count, warning_count, raw FROM run_compiles WHERE ${among}`,
        )
        .all(...chunk);
      if (compileRows.length > 0) {
        for (const row of compileRows) {
          detailOf(row.event_id).compile = {
            format: row.format,
            errorCount: row.error_count,
            warningCount: row.warning_count,
            diagnostics: [],
            raw: row.raw,
          };
        }
        const diagnosticRows = this.db
          .query<RunDiagnosticRow, string[]>(
            `SELECT event_id, file, line, col, code, message, level FROM run_diagnostics
              WHERE ${among} ORDER BY event_id, position`,
          )
          .all(...chunk);
        for (const row of diagnosticRows) {
          details.get(row.event_id)?.compile?.diagnostics.push({
            ...(row.file !== null ? { file: row.file } : {}),
            ...(row.line !== null ? { line: row.line } : {}),
            ...(row.col !== null ? { col: row.col } : {}),
            ...(row.code !== null ? { code: row.code } : {}),
            message: row.message,
            level: row.level === "error" ? "error" : "warning",
          });
        }
      }
    }
    return details;
  }

  private static toEvent(row: EventRow, detail?: RunDetail): RunEvent {
    // CR-CRU-013 §S1+§S4b — pass the kind through for the whole known family
    // (no longer collapse gate/milestone to "test"); hydrate their fields
    // from the generic payload column.
    const kind: RunEvent["kind"] =
      row.kind === "compile" ||
      row.kind === "lifecycle" ||
      row.kind === "gate" ||
      row.kind === "milestone"
        ? row.kind
        : "test";
    const payload =
      row.payload !== null ? (JSON.parse(row.payload) as Record<string, unknown>) : {};
    const deliveredAt = deliveredAtOf({
      ...(typeof payload.deliveredAt === "number" ? { deliveredAt: payload.deliveredAt } : {}),
      ...(typeof payload.releasedAt === "number" ? { releasedAt: payload.releasedAt } : {}),
    });
    return {
      id: row.id,
      projectKey: row.project_key,
      agentId: row.agent_id,
      kind,
      tier: row.tier as Tier,
      timestamp: row.timestamp,
      ...(payload.gate !== undefined ? { gate: payload.gate } : {}),
      ...(typeof payload.type === "string" ? { type: payload.type } : {}),
      ...(typeof payload.label === "string" ? { label: payload.label } : {}),
      ...(typeof payload.commit === "string" ? { commit: payload.commit } : {}),
      // CR-CRU-080 §S4 — release provenance, served from the payload blob it
      // was stored in; a pre-§S4 release row simply has neither key.
      ...(typeof payload.releasedAt === "number" ? { releasedAt: payload.releasedAt } : {}),
      ...(Array.isArray(payload.crs) ? { crs: payload.crs as string[] } : {}),
      // CR-CRU-091 §S1 / CR-CRU-130 §S1 — the milestone's two dates, from the
      // same blob. `deliveredAt` reads through `deliveredAtOf`, so a record
      // that says only `releasedAt` — every release written before this CR —
      // answers when it was met without its payload being rewritten. Each key
      // is ABSENT when the record holds no such date: outstanding and undated
      // are real states, and a fabricated 0 would read as delivered in 1970.
      ...(typeof payload.targetAt === "number" ? { targetAt: payload.targetAt } : {}),
      ...(deliveredAt !== null ? { deliveredAt } : {}),
      // CR-CRU-084 §S1 — the delivered packages, read back from the same blob;
      // a release recorded before this CR simply has no key (AC4).
      ...(Array.isArray(payload.packages) ? { packages: payload.packages as PackageRef[] } : {}),
      // A gate's verdict and a closer's override reason, from the same blob;
      // each ABSENT on every record that never carried it.
      ...(payload.outcome === "pass" || payload.outcome === "fail"
        ? { outcome: payload.outcome }
        : {}),
      ...(typeof payload.passed === "number" ? { passed: payload.passed } : {}),
      ...(typeof payload.failed === "number" ? { failed: payload.failed } : {}),
      ...(Array.isArray(payload.failingTests)
        ? { failingTests: payload.failingTests as string[] }
        : {}),
      // A gate's scope and suites, from the same blob; ABSENT on every record
      // whose gate did not post them.
      ...(payload.scope === "full" || payload.scope === "scoped" ? { scope: payload.scope } : {}),
      ...(Array.isArray(payload.suites) ? { suites: payload.suites as GateSuiteEntry[] } : {}),
      // A gate's scope selections, from the same blob; ABSENT when not posted.
      ...(isPlainObject(payload.scopeSelection)
        ? { scopeSelection: payload.scopeSelection as unknown as GateScopeSelection }
        : {}),
      ...(isPlainObject(payload.wouldScope)
        ? { wouldScope: payload.wouldScope as unknown as GateScopeSelection }
        : {}),
      ...(typeof payload.acceptedFailingGateReason === "string"
        ? { acceptedFailingGateReason: payload.acceptedFailingGateReason }
        : {}),
      ...(typeof payload.mergedAt === "number" ? { mergedAt: payload.mergedAt } : {}),
      ...(isPlainObject(payload.releaseGate)
        ? { releaseGate: payload.releaseGate as unknown as ReleaseGateRecord }
        : {}),
      // CR-CRU-038 §S2b — run-level raw output, from its detail row.
      ...(detail?.raw !== undefined ? { raw: detail.raw } : {}),
      ...(row.action !== null ? { action: row.action as "registered" | "unregistered" } : {}),
      ...(row.first_seen !== null ? { firstSeen: row.first_seen } : {}),
      ...(row.stack !== null ? { stack: row.stack } : {}),
      // ABSENT on a run that stated none, on every record and on every older row.
      ...((row.framework ?? null) !== null ? { framework: row.framework! } : {}),
      ...(row.codec !== null ? { codec: row.codec } : {}),
      ...(row.name !== null ? { name: row.name } : {}),
      ...(row.total !== null
        ? {
            summary: {
              total: row.total,
              passed: row.passed ?? 0,
              failed: row.failed ?? 0,
              pending: row.pending ?? 0,
              duration_ms: row.duration_ms ?? 0,
            },
          }
        : {}),
      // The tree and compile report, rebuilt from their detail rows.
      ...(detail?.tree !== undefined ? { tree: detail.tree } : {}),
      ...(row.coverage !== null ? { coverage: JSON.parse(row.coverage) as Coverage } : {}),
      ...(detail?.compile !== undefined ? { compile: detail.compile } : {}),
      ...(row.context !== null ? { context: JSON.parse(row.context) as RunContext } : {}),
      // CR-CRU-057 §S1 — the stamped role and its provenance; BOTH keys are
      // absent on a role-less row (never fabricated into a null or a guess).
      ...(row.role !== null
        ? { role: row.role as AgentRole, roleInferred: row.role_inferred === 1 }
        : {}),
      // CR-CRU-017 §S1 — the RUN lifecycle: present exactly when the run was
      // opened through /runs/start. A single-shot ingest's row is NULL in all
      // three columns and therefore serves NONE of these keys (absence, never
      // a fabricated null). `status` is the RUN's terminal state — unrelated to
      // `Plan.status`, which lives on a different entity.
      ...((row.started_at ?? null) !== null
        ? { startedAt: row.started_at! }
        : typeof payload.startedAt === "number"
          ? { startedAt: payload.startedAt }
          : {}),
      // A release's start commit, from the same blob; absent on a release
      // never started.
      ...(typeof payload.startCommit === "string" ? { startCommit: payload.startCommit } : {}),
      ...((row.runtime_ms ?? null) !== null ? { runtimeMs: row.runtime_ms! } : {}),
      ...((row.status ?? null) !== null ? { status: row.status as RunEvent["status"] } : {}),
      ...(typeof payload.abortReason === "string"
        ? { abortReason: payload.abortReason }
        : {}),
      // CR-CRU-200 §S3 — ABSENT on a complete run (never null).
      ...(typeof payload.incomplete === "string" ? { incomplete: payload.incomplete } : {}),
      // A lint record's linter; ABSENT on every record posted without one.
      ...(typeof payload.lint === "string" ? { lint: payload.lint } : {}),
      // Tripwire leak records; ABSENT when none were recorded.
      ...(Array.isArray(payload.leaks) && payload.leaks.length > 0
        ? { leaks: payload.leaks as LeakRecord[] }
        : {}),
      // CR-CRU-073 §S1 — the gated version (payload) and the retirement marker
      // (column); each ABSENT when its stored value is (never fabricated).
      ...(typeof payload.version === "string" ? { version: payload.version } : {}),
      // CR-CRU-162 §G5 — the gate's run id; ABSENT when it named none.
      ...(typeof payload.runId === "string" ? { runId: payload.runId } : {}),
      ...((row.retired_at ?? null) !== null ? { retiredAt: row.retired_at! } : {}),
      // CR-CRU-094 §S1 — the cycle binding, served from its own COLUMN (not
      // re-derived from the blob, so the projection proves the stored fact).
      // ABSENT on an unbound run and on every pre-094 row.
      ...((row.cycle_id ?? null) !== null ? { cycleId: row.cycle_id! } : {}),
      // The release a run verifies, served from its own column. ABSENT on a
      // run filed under none, on every record and on every older row.
      ...((row.release ?? null) !== null ? { release: row.release! } : {}),
    };
  }

  // ── Retention + rollup (§S4) ──────────────────────────────

  listRollups(projectKey: string): Rollup[] {
    const rows = this.db
      .query<RollupRow, [string]>(
        // CR-CRU-012 §S1b — archived projects' rollups are excluded (not deleted).
        `SELECT * FROM rollups WHERE project_key = ? AND ${Store.NOT_ARCHIVED_SUBQUERY}
         ORDER BY rowid ASC`,
      )
      .all(projectKey);
    return rows.map((row) => ({
      projectKey: row.project_key,
      bucket: row.bucket,
      runs: row.runs,
      passed: row.passed,
      failed: row.failed,
      duration_ms: row.duration_ms,
      ...(row.last_coverage !== null
        ? { lastCoverage: JSON.parse(row.last_coverage) as Coverage }
        : {}),
    }));
  }

  // CR-CRU-013 §S1 — the ONLY kinds whose expired events fold into test-run
  // rollups; `lifecycle` (the third disposable kind) is excluded.
  private static readonly ROLLUP_ELIGIBLE_KINDS: ReadonlySet<string> = new Set([
    "test",
    "compile",
  ]);

  /**
   * §S4 — trim a project's DISPOSABLE events to its cap, oldest first.
   *
   * CR-CRU-129 §S2 — the sweep reaches `RETENTION_DISPOSABLE_KINDS` and
   * NOTHING else. The two exemption predicates this replaced (`LIVE_GATE`,
   * `LIVE_PROPOSAL`) are gone: a record is protected because retention cannot
   * see it, not because a predicate happened to match it — which is why a
   * VERSIONLESS gate, a RETIRED gate and a CONSUMED proposal, none of which
   * either predicate covered, now survive too. The cap counts and evicts the
   * same set, so telemetry alone decides when telemetry is over its cap.
   */
  private enforceRetention(projectKey: string): void {
    const cap = this.getProject(projectKey)?.retention ?? defaultRetention();
    // No cap is configured anywhere — nothing is evicted (see defaultRetention).
    if (cap === undefined) return;
    const disposable = `kind IN (${DISPOSABLE_KIND_PLACEHOLDERS})`;
    const count = this.db
      .query<{ n: number }, [string, ...string[]]>(
        `SELECT COUNT(*) AS n FROM events WHERE project_key = ? AND ${disposable}`,
      )
      .get(projectKey, ...DISPOSABLE_KIND_PARAMS)!.n;
    const overflow = count - cap;
    if (overflow <= 0) {
      return;
    }
    const expired = this.db
      .query<EventRow, [string, ...(string | number)[]]>(
        `SELECT * FROM events WHERE project_key = ? AND ${disposable}
         ORDER BY timestamp ASC, rowid ASC LIMIT ?`,
      )
      .all(projectKey, ...DISPOSABLE_KIND_PARAMS, overflow);
    // Fold + delete atomically so a crash can never leave an expired event
    // both counted in rollups and still present for a later re-fold.
    writeTransaction(this.db, () => {
      for (const row of expired) {
        // CR-CRU-013 §S1 — an evicted test/compile row still folds into its
        // day rollup before it goes; `lifecycle` contributes nothing.
        if (Store.ROLLUP_ELIGIBLE_KINDS.has(row.kind)) {
          this.foldIntoRollup(row);
        }
        // An evicted run's detail rows go with it.
        this.deleteRunDetail(row.id);
        this.db.query(`DELETE FROM events WHERE id = ?`).run(row.id);
      }
    })();
  }

  private foldIntoRollup(row: EventRow): void {
    // CR-CRU-200 §S3 — an aborted run's counts are not a verdict: it folds
    // into no rollup or trend.
    if (row.status === "aborted") return;
    // Bucket key: ALWAYS the event's UTC day (CR-033 §S1 / DN §6 — the wave key
    // served no consumer and broke date bucketing).
    const bucket = new Date(row.timestamp).toISOString().slice(0, 10);
    this.db
      .query(
        `INSERT INTO rollups (project_key, bucket, runs, passed, failed, duration_ms, last_coverage)
         VALUES (?, ?, 1, ?, ?, ?, ?)
         ON CONFLICT (project_key, bucket) DO UPDATE SET
           runs = runs + 1,
           passed = passed + excluded.passed,
           failed = failed + excluded.failed,
           duration_ms = duration_ms + excluded.duration_ms,
           last_coverage = COALESCE(excluded.last_coverage, last_coverage)`,
      )
      .run(
        row.project_key,
        bucket,
        row.passed ?? 0,
        row.failed ?? 0,
        row.duration_ms ?? 0,
        row.coverage,
      );
  }

  // ── Change notifications (§S2 onChange) ───────────────────

  // ── CR-CRU-011 §S0 — cycle plans (NOT events: no event rows, no rollups) ──
  //
  // Plan mutations notify through the SAME onChange listener path SSE
  // consumes, under the existing "events" kind: §S0b renders plan state
  // (markers/spans) inline on the events timeline, so the events surface IS
  // the affected consumer surface. (A dedicated "plans" ChangeKind would
  // widen the union pinned by tests/integration/events.test.ts — deferred to a
  // sanctioned re-target if a later cycle needs kind-discriminated pushes.)

  /** Terminal cycle statuses — a plan closes only when every cycle is here. */
  private static readonly CYCLE_TERMINAL: ReadonlySet<string> = new Set([
    "done",
    "skipped",
    "failed",
  ]);

  /**
   * §S0 legal transition table: pending→active, active→done|failed, plus the
   * ONE shortcut pending→skipped (a never-started cycle can be cancelled
   * outright). CR-CRU-165 R2 — `active → skipped` left the table: an active
   * cycle ends `done` or `failed`. Everything else rejects naming both states.
   */
  private static readonly CYCLE_TRANSITIONS: Readonly<Record<string, ReadonlySet<string>>> = {
    pending: new Set(["active", "skipped"]),
    active: new Set(["done", "failed"]),
  };

  /** §S0 — cycle ids are unique per PROJECT, not per plan. */
  private nextCycleId(projectKey: string): number {
    const row = this.db
      .query<{ n: number }, [string]>(
        `SELECT COALESCE(MAX(cycle_id), 0) AS n FROM plan_cycles WHERE project_key = ?`,
      )
      .get(projectKey)!;
    return row.n + 1;
  }

  private getPlanRow(projectKey: string, planId: number): PlanRow | null {
    return this.db
      .query<PlanRow, [string, number]>(
        `SELECT * FROM plans WHERE project_key = ? AND plan_id = ?`,
      )
      .get(projectKey, planId);
  }

  /**
   * §S4 (N1) — the CR a plan belongs to, so a write against a
   * named plan can echo it without the caller reading the plan board.
   */
  planCr(projectKey: string, planId: number): string | null {
    return this.getPlanRow(projectKey, planId)?.cr ?? null;
  }

  private listCycleRows(projectKey: string, planId: number): PlanCycleRow[] {
    // CR-CRU-024 §S3.1 — display order is `seq`, not `cycle_id`; the cycle_id
    // tiebreaker keeps a stable order for any legacy rows sharing a seq.
    return this.db
      .query<PlanCycleRow, [string, number]>(
        `SELECT * FROM plan_cycles WHERE project_key = ? AND plan_id = ?
         ORDER BY seq ASC, cycle_id ASC`,
      )
      .all(projectKey, planId);
  }

  /** CR-CRU-024 §S3.1 — next append `seq` for a plan: MAX(seq)+1 (lands last). */
  private nextSeq(projectKey: string, planId: number): number {
    const row = this.db
      .query<{ n: number }, [string, number]>(
        `SELECT COALESCE(MAX(seq), 0) AS n FROM plan_cycles
         WHERE project_key = ? AND plan_id = ?`,
      )
      .get(projectKey, planId)!;
    return row.n + 1;
  }

  private insertCycle(
    projectKey: string,
    planId: number,
    label: string,
    kind: CycleKind,
    seq: number,
    change?: CycleChange,
  ): PlanCycle {
    const id = this.nextCycleId(projectKey);
    this.db
      .query(
        `INSERT INTO plan_cycles (project_key, cycle_id, plan_id, label, kind, status, seq,
           change_reason, change_cause, change_spec_ref, change_kind)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`,
      )
      .run(
        projectKey,
        id,
        planId,
        label,
        kind,
        seq,
        change?.reason ?? null,
        change?.cause ?? null,
        change?.specRef ?? null,
        change?.kind ?? null,
      );
    return {
      id,
      label,
      kind,
      status: "pending",
      ...(change !== undefined
        ? { reason: change.reason, cause: change.cause, specRef: change.specRef, changeKind: change.kind }
        : {}),
    };
  }

  /** §S0 — file the orchestrator's cycle plan. ONE open plan per cr. */
  filePlan(
    projectKey: string,
    input: {
      cr: string;
      title?: string;
      orchestrator?: string;
      wave?: string;
      track?: string;
      cycles: Array<{ label: string; kind: CycleKind }>;
    },
  ): Plan | PlanOpError {
    const open = this.db
      .query<PlanRow, [string, string]>(
        `SELECT * FROM plans WHERE project_key = ? AND cr = ? AND status = 'open'`,
      )
      .get(projectKey, input.cr);
    if (open !== null) {
      return { error: `an open plan already exists for cr: ${input.cr}` };
    }
    const inserted = this.db
      .query(
        `INSERT INTO plans (project_key, cr, title, orchestrator, wave, track, status)
         VALUES (?, ?, ?, ?, ?, ?, 'open')`,
      )
      .run(
        projectKey,
        input.cr,
        input.title ?? null,
        input.orchestrator ?? null,
        input.wave ?? null,
        input.track ?? null,
      );
    const planId = Number(inserted.lastInsertRowid);
    const cycles = input.cycles.map((cycle) =>
      this.insertCycle(
        projectKey,
        planId,
        cycle.label,
        cycle.kind,
        this.nextSeq(projectKey, planId),
      ),
    );
    this.emit("events", projectKey);
    return {
      planId,
      projectKey,
      cr: input.cr,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.orchestrator !== undefined ? { orchestrator: input.orchestrator } : {}),
      ...(input.wave !== undefined ? { wave: input.wave } : {}),
      ...(input.track !== undefined ? { track: input.track } : {}),
      status: "open",
      cycles,
    };
  }

  /**
   * CR-CRU-121 §S1 — file a plan and REGISTER its cr in the queue as ONE
   * write: `plan-file --release` composes `cr-plan`'s declaration, and the two
   * tables may never disagree about whether that declaration happened.
   *
   * Both halves already guard themselves BEFORE they write (`filePlan` returns
   * the duplicate-open-plan refusal, `upsertQueueEntry` throws
   * `QueueWaveOverflowError` out of `nextFreeSlot`), so each is safe ALONE.
   * What is not safe is the pair: whichever runs second can still refuse after
   * the first committed, leaving a queue row for a plan nobody filed — or a
   * plan the roadmap never heard of. One transaction closes both directions,
   * so a refusal the caller reads is also the state the board holds.
   *
   * The inner `emit`s may still fire for an attempt that rolled back; a change
   * notification is a prompt to RE-READ, and the re-read sees the truth.
   */
  filePlanRegistering(
    projectKey: string,
    entry: QueuePlanInput,
    plan: {
      cr: string;
      title?: string;
      orchestrator?: string;
      wave?: string;
      track?: string;
      cycles: Array<{ label: string; kind: CycleKind }>;
    },
    author?: string,
  ): { plan: Plan; report: QueueSeqReport & { changed: boolean } } | PlanOpError {
    const compose = writeTransaction(this.db, () => {
      const report = this.upsertQueueEntry(projectKey, entry, author);
      const filed = this.filePlan(projectKey, plan);
      if ("error" in filed) throw new PlanRegistrationRefused(filed);
      return { plan: filed, report };
    });
    try {
      return compose();
    } catch (error) {
      if (error instanceof PlanRegistrationRefused) return error.refusal;
      throw error;
    }
  }

  /**
   * §S0 — append a cycle to an OPEN plan; returns the new project-unique id.
   * CR-CRU-024 §S3.1 — with `before`, INSERT the new cycle immediately before
   * that sibling in `seq` order (fractional midpoint). The insertion point must
   * sit AFTER the active cycle: targeting the active cycle or any seq-earlier
   * sibling would land a pending cycle ahead of the active one (violating the
   * §S1/§S2 order invariant) → refused, naming the active cycle.
   */
  appendCycle(
    projectKey: string,
    planId: number,
    cycle: { label: string; kind: CycleKind },
    before?: number,
    change?: ChangeRecord,
  ): PlanCycle | PlanOpError {
    const plan = this.getPlanRow(projectKey, planId);
    if (plan === null) {
      return { error: `plan not found: ${planId}`, notFound: true };
    }
    if (plan.status !== "open") {
      return { error: `plan ${planId} is closed — cannot append cycles` };
    }
    // CR-CRU-165 §S1 — a filed plan grows unrecorded ONLY by a FIX cycle
    // appended after a done VERIFY; an insert-before and an append of any
    // other kind are recorded plan changes and carry their record.
    if (change === undefined && (before !== undefined || cycle.kind !== "fix")) {
      return {
        error:
          `${before !== undefined ? "inserting a cycle" : `appending a ${cycle.kind} cycle`} changes ` +
          `filed plan ${planId}: a plan grows only by FIX cycles — any other change needs ` +
          `reason, cause and specRef`,
        code: "change-record-required",
      };
    }
    if (before !== undefined) {
      const siblings = this.listCycleRows(projectKey, planId); // seq-ordered
      const target = siblings.find((c) => c.cycle_id === before);
      if (target === undefined) {
        return { error: `cycle not found in plan ${planId}: ${before}`, notFound: true };
      }
      const active = siblings.find((c) => c.status === "active");
      if (active !== undefined && target.seq <= active.seq) {
        return {
          error: `cannot insert before cycle ${before}: cycle ${active.cycle_id} is active — new cycles must land after the active cycle`,
          code: "insert-before-active",
          cycleRef: active.cycle_id,
        };
      }
      // Predecessor = the seq-immediately-before sibling (siblings are
      // seq-ordered, so the last one below target). Midpoint keeps the new
      // cycle strictly between predecessor and target in display order.
      const earlier = siblings.filter((c) => c.seq < target.seq);
      const pred = earlier.length > 0 ? earlier[earlier.length - 1] : undefined;
      const newSeq = pred !== undefined ? (pred.seq + target.seq) / 2 : target.seq - 1;
      const inserted = this.insertCycle(projectKey, planId, cycle.label, cycle.kind, newSeq, {
        ...change!,
        kind: "insert",
      });
      this.emit("events", projectKey);
      return inserted;
    }
    if (cycle.kind === "fix") {
      // The unrecorded FIX append: only once the plan's VERIFY cycle is done.
      // A plain fix append carries no change record (the route builds one only
      // for an insert or a non-fix kind), so there is no recorded fix append.
      const verifyDone = this.listCycleRows(projectKey, planId).some(
        (c) => c.kind === "verify" && c.status === "done",
      );
      if (!verifyDone) {
        return {
          error:
            `cannot append a fix cycle to plan ${planId}: its VERIFY cycle is not done — ` +
            `a FIX cycle follows a done VERIFY whose findings need fixes`,
          code: "verify-not-done",
        };
      }
    }
    const appended = this.insertCycle(
      projectKey,
      planId,
      cycle.label,
      cycle.kind,
      this.nextSeq(projectKey, planId),
      cycle.kind === "fix" ? undefined : { ...change!, kind: "append" },
    );
    this.emit("events", projectKey);
    return appended;
  }

  private epochKey(projectKey: string, cycleId: number): string {
    return `${projectKey}:${cycleId}`;
  }

  /**
   * CR-CRU-023 §S3 (a) — the live attention epoch of an ACTIVE cycle starts
   * at max(activatedAt, bootedAt, last checkpoint), so downtime is excluded
   * and a mid-epoch checkpoint is never counted twice.
   */
  private epochStart(projectKey: string, cycleId: number, activatedAt: number): number {
    const checkpointAt = this.epochCheckpointAt.get(this.epochKey(projectKey, cycleId)) ?? 0;
    return Math.max(activatedAt, this.bootedAt, checkpointAt);
  }

  /** §S0 — transition a cycle per the legal table; illegal moves name both states. */
  transitionCycle(
    projectKey: string,
    planId: number,
    cycleId: number,
    to: CycleStatus,
    change?: ChangeRecord,
  ): PlanCycle | PlanOpError {
    const row = this.db
      .query<PlanCycleRow, [string, number, number]>(
        `SELECT * FROM plan_cycles WHERE project_key = ? AND plan_id = ? AND cycle_id = ?`,
      )
      .get(projectKey, planId, cycleId);
    if (row === null) {
      return { error: `cycle not found in plan ${planId}: ${cycleId}`, notFound: true };
    }
    if (!(Store.CYCLE_TRANSITIONS[row.status]?.has(to) ?? false)) {
      return {
        error: `illegal cycle transition: ${row.status} -> ${to}`,
        code: "illegal-transition",
      };
    }
    // CR-CRU-165 §S2 — cycle-skip's guards (the table above already confines
    // a skip to a PENDING cycle). A skip is a recorded plan change.
    if (to === "skipped") {
      const refusal = this.skipRefusal(projectKey, planId, cycleId, change);
      if (refusal !== undefined) return refusal;
    }
    // CR-CRU-024 §S1+§S2 — cross-cycle activation guards. CYCLE_TRANSITIONS is
    // per-cycle only, so activating a cycle while a sibling blocks it currently
    // succeeds silently. Guard both invalid shapes on the pending→active edge.
    if (to === "active") {
      const siblings = this.listCycleRows(projectKey, planId);
      // §S2 single-active: another cycle in this plan is already active.
      const active = siblings.find(
        (c) => c.cycle_id !== cycleId && c.status === "active",
      );
      if (active !== undefined) {
        return {
          error: `cycle ${active.cycle_id} is already active`,
          code: "already-active",
          cycleRef: active.cycle_id,
        };
      }
      // §S1 out-of-order: an EARLIER sibling (lower `seq`, i.e. earlier in
      // display order) is still pending. CR-CRU-024 §S3.1 — keyed off `seq`,
      // NOT cycle_id: after an insert-before, a seq-earlier pending sibling can
      // carry a HIGHER cycle_id yet must still block this activation.
      const earlier = siblings.find(
        (c) => c.seq < row.seq && c.status === "pending",
      );
      if (earlier !== undefined) {
        return {
          error: `out-of-order activation: cycle ${earlier.cycle_id} is still pending`,
          code: "out-of-order",
          cycleRef: earlier.cycle_id,
        };
      }
    }
    // §S0b — stamp the transition timestamps (mirrors Plan.closedAt):
    // pending→active stamps activated_at; reaching a terminal state stamps
    // done_at. The timeline's declared marker derives active→done from them.
    const now = Date.now();
    const activatedAt = to === "active" ? now : row.activated_at;
    const doneAt = Store.CYCLE_TERMINAL.has(to) ? now : row.done_at;
    // CR-CRU-023 §S3 (a) — attention-epoch checkpoints at transition writes:
    // activation opens an epoch with an explicit 0 checkpoint; leaving
    // `active` (the terminal transition) seals the open epoch — accumulated
    // += now − max(activatedAt, bootedAt) — so restarts resume from the
    // persisted setpoint, excluding downtime.
    let activeMsAccumulated = row.active_ms_accumulated;
    if (to === "active") {
      activeMsAccumulated = 0;
      this.epochCheckpointAt.delete(this.epochKey(projectKey, cycleId));
    } else if (row.status === "active" && row.activated_at !== null) {
      const epochStart = this.epochStart(projectKey, cycleId, row.activated_at);
      activeMsAccumulated =
        (row.active_ms_accumulated ?? 0) + Math.max(0, now - epochStart);
      this.epochCheckpointAt.delete(this.epochKey(projectKey, cycleId));
    }
    this.db
      .query(
        `UPDATE plan_cycles SET status = ?, activated_at = ?, done_at = ?,
           active_ms_accumulated = ?
         WHERE project_key = ? AND cycle_id = ?`,
      )
      .run(to, activatedAt, doneAt, activeMsAccumulated, projectKey, cycleId);
    // A cycle that becomes done frees every agent bound to it. A failed or
    // skipped cycle keeps its bindings until its plan is closed or aborted.
    if (to === "done") this.clearBindingsTo(projectKey, [cycleId]);
    const skip: CycleChange | undefined =
      to === "skipped" && change !== undefined ? { ...change, kind: "skip" } : undefined;
    if (skip !== undefined) this.recordCycleChange(projectKey, cycleId, skip);
    this.emit("events", projectKey);
    return {
      id: row.cycle_id,
      label: row.label,
      kind: row.kind as CycleKind,
      status: to,
      ...(activatedAt !== null ? { activatedAt } : {}),
      ...(doneAt !== null ? { doneAt } : {}),
      ...changeFieldsOf(
        skip !== undefined
          ? {
              ...row,
              change_reason: skip.reason,
              change_cause: skip.cause,
              change_spec_ref: skip.specRef,
              change_kind: skip.kind,
            }
          : row,
      ),
    };
  }

  /**
   * CR-CRU-165 §S2 — why a PENDING cycle may not be skipped, or undefined when
   * it may: the skip carries no record, a run was filed against the cycle, or
   * it is the plan's last cycle that is not skipped. Each refusal names its rule.
   */
  private skipRefusal(
    projectKey: string,
    planId: number,
    cycleId: number,
    change: ChangeRecord | undefined,
  ): PlanOpError | undefined {
    if (change === undefined) {
      return {
        error: `skipping cycle ${cycleId} changes filed plan ${planId}: a skip needs reason, cause and specRef`,
        code: "change-record-required",
      };
    }
    const runs = this.db
      .query<{ n: number }, [string, number]>(
        `SELECT COUNT(*) AS n FROM events
          WHERE project_key = ? AND cycle_id = ? AND kind IN ('test', 'compile')`,
      )
      .get(projectKey, cycleId)!.n;
    if (runs > 0) {
      return {
        error: `cannot skip cycle ${cycleId}: a run is filed against it — only a cycle no run was filed against can be skipped`,
        code: "run-filed",
        cycleRef: cycleId,
      };
    }
    const unskippedOthers = this.listCycleRows(projectKey, planId).filter(
      (c) => c.cycle_id !== cycleId && c.status !== "skipped",
    );
    if (unskippedOthers.length === 0) {
      return {
        error: `cannot skip cycle ${cycleId}: it is the last cycle of plan ${planId} that is not skipped — a plan keeps at least one`,
        code: "last-unskipped",
        cycleRef: cycleId,
      };
    }
    return undefined;
  }

  /** CR-CRU-165 §S1/§S2 — write a recorded change onto its cycle. */
  private recordCycleChange(projectKey: string, cycleId: number, change: CycleChange): void {
    this.db
      .query(
        `UPDATE plan_cycles SET change_reason = ?, change_cause = ?, change_spec_ref = ?, change_kind = ?
         WHERE project_key = ? AND cycle_id = ?`,
      )
      .run(change.reason, change.cause, change.specRef, change.kind, projectKey, cycleId);
  }

  /**
   * CR-CRU-116 §S1/§S2 — the WAVE-scope refusals, the same pair
   * `transitionCycle` answers one container down (its activation refusals)
 * and in the SAME
   * order: `already-active` before `out-of-order`. A wave is a container of
   * crs exactly as a plan is a container of cycles, so opening work in one
   * while another holds open work, or ahead of an unfinished earlier wave, is
   * refused with the codes that scope already declares.
   *
   * Activeness is DERIVED, never stored: a wave is active while it holds a cr
   * `queueStatusOf` reads as `IN_PROGRESS` — the ONE in-flight rule, shared
   * verbatim with `listQueue`, so `aborted` (which is not `open`)
   * confers nothing. Every wave read here is the QUEUE's, never `plan.wave`:
   * the two disagree in live data and a mislabelled plan must not be able to
   * move the constraint.
   *
   * Two reads per call — the queue's rows and the project's plan rows — never
   * a query per cr, because the wave question needs `wave` and `status` only
   * (no cycles, no commit boundary).
   */
  waveScopeRefusal(projectKey: string, cr: string): WaveScopeError | undefined {
    const rows = this.db
      .query<WaveScopeRow, [string]>(
        `SELECT cr, wave, seq, lifecycle_json FROM queue_entries WHERE project_key = ?`,
      )
      .all(projectKey);
    const target = rows.find((row) => row.cr === cr);
    // §S1 — OUTSIDE the constraint entirely: a cr the queue does not hold, and
    // one whose `wave` is empty (the wire's way of declaring none). Neither is
    // blocked, neither blocks, neither confers activeness on any wave.
    if (target === undefined || target.wave === "") return undefined;
    const targetWave = waveNumber(target.wave);
    const statuses = this.queueStatuses(projectKey, rows);
    // §S2 — the ONE ordering rule: `waveNumber`, which `waveSeqBase` and the
    // queue's sort key already rest on. Position inside a wave breaks the tie.
    const earlierThan = (a: WaveScopeRow, b: WaveScopeRow): boolean =>
      waveNumber(a.wave) !== waveNumber(b.wave)
        ? waveNumber(a.wave) < waveNumber(b.wave)
        : a.seq < b.seq;
    let active: WaveScopeRow | undefined;
    let blocker: WaveScopeRow | undefined;
    for (const row of rows) {
      if (row.wave === "") continue;
      const status = statuses.get(row.cr);
      if (status === "IN_PROGRESS") {
        if (
          waveNumber(row.wave) !== targetWave &&
          (active === undefined || earlierThan(row, active))
        ) {
          active = row;
        }
        continue;
      }
      // §S2 — UNFINISHED is neither landed nor declared dead, so a wave whose
      // remainder is VOID/SUPERSEDED does not block its successor.
      if (waveNumber(row.wave) >= targetWave) continue;
      if (row.lifecycle_json !== null) continue;
      if (status === "COMPLETED" || status === "COMPLETED_UNTRACKED") continue;
      if (blocker === undefined || earlierThan(row, blocker)) blocker = row;
    }
    if (active !== undefined) {
      return {
        error:
          `wave ${active.wave} is already active: ${active.cr} has an open plan — ` +
          `only one wave holds open work at a time`,
        code: "already-active",
        waveRef: active.wave,
        crRef: active.cr,
      };
    }
    if (blocker !== undefined) {
      return {
        error:
          `out-of-order wave: ${blocker.cr} in wave ${blocker.wave} is still unfinished, ` +
          `so wave ${target.wave} does not open yet`,
        code: "out-of-order",
        waveRef: blocker.wave,
        crRef: blocker.cr,
      };
    }
    return undefined;
  }

  /**
   * CR-CRU-116 §S1 — every queued cr's derived status from ONE plans read.
   * The rows are grouped once (`planStatusFactsByCr`) and handed to the same
   * `queueStatusOf` the read path uses. No second in-flight rule is written
   * here.
   */
  private queueStatuses(
    projectKey: string,
    rows: readonly WaveScopeRow[],
  ): Map<string, QueueStatus> {
    const byCr = this.planStatusFactsByCr(projectKey);
    const shipped = new Set<string>();
    for (const release of this.listReleases(projectKey)) {
      for (const shippedCr of release.crs ?? []) {
        shipped.add(shippedCr);
      }
    }
    const statuses = new Map<string, QueueStatus>();
    for (const row of rows) {
      if (statuses.has(row.cr)) continue;
      statuses.set(
        row.cr,
        Store.queueStatusOf(row.cr, byCr.get(row.cr) ?? [], shipped).status,
      );
    }
    return statuses;
  }

  /**
   * CR-CRU-024 §S3.2 — edit a cycle's label. Legal ONLY while the cycle is
   * `pending`: the active cycle is LOCKED and terminal cycles are immutable
   * HISTORY. Mirrors transitionCycle's row-lookup + guard structure; returns
   * distinct codes so the route maps the matching help[]. No partial state —
   * a refusal leaves the label untouched.
   */
  editCycleLabel(
    projectKey: string,
    planId: number,
    cycleId: number,
    label: string,
    change: ChangeRecord,
  ): PlanCycle | PlanOpError {
    const row = this.db
      .query<PlanCycleRow, [string, number, number]>(
        `SELECT * FROM plan_cycles WHERE project_key = ? AND plan_id = ? AND cycle_id = ?`,
      )
      .get(projectKey, planId, cycleId);
    if (row === null) {
      return { error: `cycle not found in plan ${planId}: ${cycleId}`, notFound: true };
    }
    if (row.status === "active") {
      return {
        error: "the active cycle is locked — confirm or fail it first",
        code: "locked",
      };
    }
    if (row.status !== "pending") {
      return {
        error: "done/skipped/failed cycles are immutable history",
        code: "immutable-history",
      };
    }
    this.db
      .query(
        `UPDATE plan_cycles SET label = ? WHERE project_key = ? AND plan_id = ? AND cycle_id = ?`,
      )
      .run(label, projectKey, planId, cycleId);
    // CR-CRU-165 §S1 — a rename is a recorded plan change.
    const rename: CycleChange = { ...change, kind: "rename" };
    this.recordCycleChange(projectKey, cycleId, rename);
    this.emit("events", projectKey);
    return {
      id: row.cycle_id,
      label,
      kind: row.kind as CycleKind,
      status: row.status as CycleStatus,
      ...(row.activated_at !== null ? { activatedAt: row.activated_at } : {}),
      ...(row.done_at !== null ? { doneAt: row.done_at } : {}),
      reason: rename.reason,
      cause: rename.cause,
      specRef: rename.specRef,
      changeKind: rename.kind,
    };
  }

  /**
   * §S0 — the CR close (feature merge). Rejects while any cycle is non-terminal.
   * `lateSpecEdits`, when given, is kept on the plan in the same write.
   */
  closePlan(
    projectKey: string,
    planId: number,
    merge?: PlanMerge,
    lateSpecEdits?: number,
  ): Plan | PlanOpError {
    const row = this.getPlanRow(projectKey, planId);
    if (row === null) {
      return { error: `plan not found: ${planId}`, notFound: true };
    }
    if (row.status === "closed") {
      return { error: `plan ${planId} is already closed` };
    }
    // CR-CRU-048 §S2 — the filtering (CYCLE_TERMINAL = done|skipped|failed) is
    // unchanged; only the REPORTING gains each blocking cycle's label.
    const cycleRows = this.listCycleRows(projectKey, planId);
    const openCycleRefs = cycleRows
      .filter((cycle) => !Store.CYCLE_TERMINAL.has(cycle.status))
      .map((cycle) => ({ id: cycle.cycle_id, label: cycle.label }));
    if (openCycleRefs.length > 0) {
      const named = openCycleRefs.map((c) => `${c.id} ("${c.label}")`).join(", ");
      return {
        error: `cannot close plan ${planId}: non-terminal cycles: ${named}`,
        openCycleIds: openCycleRefs.map((c) => c.id),
        openCycleRefs,
      };
    }
    const closedAt = Date.now();
    const mergeCommit = merge?.commit ?? null;
    const edits = lateSpecEdits ?? null;
    // The boundary is derived ONCE, here, and stored: a later run, gate or
    // milestone, or retention evicting one, never moves a closed plan's record.
    const close = writeTransaction(this.db, (): BoundaryColumns => {
      const boundary =
        mergeCommit === null
          ? { boundary_branch: null, boundary_first_commit: null, boundary_last_commit: null }
          : deriveBoundaryColumns(
              this.db,
              projectKey,
              cycleRows.map((cycle) => cycle.cycle_id),
            );
      this.db
        .query(
          `UPDATE plans SET status = 'closed', merge_commit = ?, closed_at = ?,
             boundary_branch = ?, boundary_first_commit = ?, boundary_last_commit = ?,
             late_spec_edits = ?
           WHERE plan_id = ?`,
        )
        .run(
          mergeCommit,
          closedAt,
          boundary.boundary_branch,
          boundary.boundary_first_commit,
          boundary.boundary_last_commit,
          edits,
          planId,
        );
      // A close over a gate that was not green stores the closer's reason in
      // the same transaction, so the plan is never closed without it.
      if (mergeCommit !== null && merge?.acceptedFailingGateReason !== undefined) {
        this.db
          .query(
            `INSERT OR REPLACE INTO plan_gate_acceptances (plan_id, project_key, reason)
             VALUES (?, ?, ?)`,
          )
          .run(planId, projectKey, merge.acceptedFailingGateReason);
      }
      this.clearBindingsTo(
        projectKey,
        cycleRows.map((cycle) => cycle.cycle_id),
      );
      return boundary;
    });
    const boundary = close();
    this.emit("events", projectKey);
    return this.toPlan({
      ...row,
      status: "closed",
      merge_commit: mergeCommit,
      closed_at: closedAt,
      late_spec_edits: edits,
      ...boundary,
    });
  }

  /**
   * Unbind every agent of the project bound to one of `cycleIds`. Only the
   * binding column is written: registration, role and last-seen are untouched.
   */
  private clearBindingsTo(projectKey: string, cycleIds: readonly number[]): void {
    if (cycleIds.length === 0) return;
    const placeholders = cycleIds.map(() => "?").join(", ");
    const result = this.db
      .query(
        `UPDATE agents SET bound_cycle_id = NULL
         WHERE project_key = ? AND bound_cycle_id IN (${placeholders})`,
      )
      .run(projectKey, ...cycleIds);
    if (result.changes > 0) this.emit("agents", projectKey);
  }

  /**
   * CR-CRU-024 §S6 — abort an OPEN plan (user-approved at the route). The
   * ACTIVE cycle → `failed` with its timer SEALED honestly (the same epoch-fold
   * transitionCycle applies on leaving `active`: accumulated += now −
   * max(activatedAt, bootedAt, lastCheckpoint), then the epoch checkpoint is
   * dropped so a store-reopen resumes the sealed value exactly, never drifting
   * with downtime); every PENDING cycle → `skipped`; the plan status →
   * `aborted`. Closed/aborted/unknown plans reject (only an open plan aborts).
   */
  abortPlan(projectKey: string, planId: number, record: ChangeRecord): Plan | PlanOpError {
    const row = this.getPlanRow(projectKey, planId);
    if (row === null) {
      return { error: `plan not found: ${planId}`, notFound: true };
    }
    if (row.status !== "open") {
      return { error: `plan ${planId} is ${row.status} — only an open plan can be aborted` };
    }
    const now = Date.now();
    for (const cycle of this.listCycleRows(projectKey, planId)) {
      if (cycle.status === "active") {
        // Seal the timer: fold the live epoch into accumulated (like
        // transitionCycle on leaving active) and stamp done_at NOW, so the
        // sealed activatedAt/doneAt span stays honest across a restart.
        const epochStart = this.epochStart(projectKey, cycle.cycle_id, cycle.activated_at ?? now);
        const activeMsAccumulated =
          (cycle.active_ms_accumulated ?? 0) + Math.max(0, now - epochStart);
        this.epochCheckpointAt.delete(this.epochKey(projectKey, cycle.cycle_id));
        this.db
          .query(
            `UPDATE plan_cycles SET status = 'failed', done_at = ?, active_ms_accumulated = ?
             WHERE project_key = ? AND cycle_id = ?`,
          )
          .run(now, activeMsAccumulated, projectKey, cycle.cycle_id);
      } else if (cycle.status === "pending") {
        // CR-CRU-165 §S2b — every cycle the abort skips shows the abort's record.
        this.db
          .query(
            `UPDATE plan_cycles SET status = 'skipped', done_at = ?
             WHERE project_key = ? AND cycle_id = ?`,
          )
          .run(now, projectKey, cycle.cycle_id);
        this.recordCycleChange(projectKey, cycle.cycle_id, { ...record, kind: "abort" });
      }
    }
    this.db
      .query(
        `UPDATE plans SET status = 'aborted', abort_reason = ?, abort_cause = ?, abort_spec_ref = ?
         WHERE plan_id = ?`,
      )
      .run(record.reason, record.cause, record.specRef, planId);
    this.clearBindingsTo(
      projectKey,
      this.listCycleRows(projectKey, planId).map((cycle) => cycle.cycle_id),
    );
    this.emit("events", projectKey);
    return this.toPlan({
      ...row,
      status: "aborted",
      abort_reason: record.reason,
      abort_cause: record.cause,
      abort_spec_ref: record.specRef,
    });
  }

  /**
   * §S6 re-baseline (cycle 19) — one-field orchestrator backfill on an OPEN
   * plan (stamping the executing plan); closed plans reject.
   */
  stampOrchestrator(
    projectKey: string,
    planId: number,
    orchestrator: string,
  ): Plan | PlanOpError {
    const row = this.getPlanRow(projectKey, planId);
    if (row === null) {
      return { error: `plan not found: ${planId}`, notFound: true };
    }
    if (row.status !== "open") {
      return { error: `plan ${planId} is closed — orchestrator backfill applies to open plans only` };
    }
    this.db
      .query(`UPDATE plans SET orchestrator = ? WHERE plan_id = ?`)
      .run(orchestrator, planId);
    this.emit("events", projectKey);
    return this.toPlan({ ...row, orchestrator });
  }

  /**
   * CR-CRU-031 §S1 — one-field `wave` backfill. Unlike stampOrchestrator this
   * stamps OPEN and CLOSED plans alike (waves are assigned retroactively). No
   * events/rollup change beyond the plans-list refresh. Caller coerces the
   * value to its decimal string, matching the POST /plans path.
   */
  stampWave(projectKey: string, planId: number, wave: string): Plan | PlanOpError {
    const row = this.getPlanRow(projectKey, planId);
    if (row === null) {
      return { error: `plan not found: ${planId}`, notFound: true };
    }
    this.db.query(`UPDATE plans SET wave = ? WHERE plan_id = ?`).run(wave, planId);
    this.emit("events", projectKey);
    return this.toPlan({ ...row, wave });
  }

  /**
   * CR-CRU-024 §S7 — resolve a run ingest's context.cycleId against stored plan
   * state (Crucible is the source of truth, not the client). Scans EVERY plan of
   * THIS project — scoping is strictly per-project, so a cycle id minted in
   * another project never resolves here. Returns the cycle's status and a
   * `terminal` flag (done/skipped/failed), or null when no plan carries the id.
   */
  findCycle(
    projectKey: string,
    cycleId: number,
  ): { cycleId: number; planId: number; status: string; terminal: boolean } | null {
    const row = this.db
      .query<PlanCycleRow, [string, number]>(
        `SELECT * FROM plan_cycles WHERE project_key = ? AND cycle_id = ?`,
      )
      .get(projectKey, cycleId);
    if (row === null) return null;
    return {
      cycleId: row.cycle_id,
      planId: row.plan_id,
      status: row.status,
      terminal: Store.CYCLE_TERMINAL.has(row.status),
    };
  }

  /**
   * CR-CRU-032 §S1 — resolve a cycle's declared boundary as a full PlanCycle
   * (`{id, label, kind, status, activatedAt?, doneAt?}`), shaped exactly like
   * the entries `toPlan` returns to clients. Reuses findCycle's row lookup;
   * returns null for an unknown cycleId so the route can OMIT the field.
   */
  findCyclePlanEntry(projectKey: string, cycleId: number): PlanCycle | null {
    const row = this.db
      .query<PlanCycleRow, [string, number]>(
        `SELECT * FROM plan_cycles WHERE project_key = ? AND cycle_id = ?`,
      )
      .get(projectKey, cycleId);
    if (row === null) return null;
    return {
      id: row.cycle_id,
      label: row.label,
      kind: row.kind as CycleKind,
      status: row.status as CycleStatus,
      ...(row.activated_at !== null ? { activatedAt: row.activated_at } : {}),
      ...(row.done_at !== null ? { doneAt: row.done_at } : {}),
      ...changeFieldsOf(row),
    };
  }

  /**
   * CR-CRU-024 §S7 — summarize the project's open plan for the unknown-cycle
   * help[]: the cr and its known cycle ids so a mis-set explicit context.cycleId
   * can be corrected to a real one — or the caller re-registered bound to that
   * cycle (CR-CRU-056). Returns null when the project has no open plan.
   */
  openPlanCycleSummary(projectKey: string): { cr: string; planId: number; cycleIds: number[] } | null {
    const row = this.db
      .query<PlanRow, [string]>(
        `SELECT * FROM plans WHERE project_key = ? AND status = 'open' ORDER BY plan_id ASC`,
      )
      .get(projectKey);
    if (row === null) return null;
    const cycleIds = this.listCycleRows(projectKey, row.plan_id).map((c) => c.cycle_id);
    return { cr: row.cr, planId: row.plan_id, cycleIds };
  }

  /**
   * Whether the project is multi-track: its queue declares more than one
   * track (`declaredTracks`). At most one is Solo — one lane (`planLane`).
   * Reads only the queue's distinct stored tracks, over the same rows
   * `listQueue` publishes, so no entry's status is derived to count them.
   */
  isMultiTrack(projectKey: string): boolean {
    const tracks = this.db
      .query<{ track: string | null }, [string]>(
        `SELECT DISTINCT track FROM queue_entries
         WHERE project_key = ? AND track IS NOT NULL AND ${Store.NOT_ARCHIVED_SUBQUERY}`,
      )
      .all(projectKey);
    return declaredTracks(tracks).length > 1;
  }

  /**
   * The open plan holding the lane a new plan for `cr` on `track` would take:
   * an open plan of ANOTHER cr on the same `planLane`, in any wave, queued or
   * not, the lowest plan id first. `undefined` when the lane is free. The
   * requested cr's own open plan never counts, so a re-file is left to
   * `filePlan`'s refusal. With no `cr`, every open plan on the lane counts:
   * the `next` route asks before it knows its target.
   */
  openLaneHolder(
    projectKey: string,
    cr: string | undefined,
    track: string | undefined,
  ): { cr: string; planId: number; lane: string | null } | undefined {
    const multiTrack = this.isMultiTrack(projectKey);
    const lane = planLane(track, multiTrack);
    const holder = this.db
      .query<{ cr: string; plan_id: number; track: string | null }, [string]>(
        `SELECT cr, plan_id, track FROM plans
         WHERE project_key = ? AND status = 'open' ORDER BY plan_id ASC`,
      )
      .all(projectKey)
      .find((row) => row.cr !== cr && planLane(row.track, multiTrack) === lane);
    return holder === undefined ? undefined : { cr: holder.cr, planId: holder.plan_id, lane };
  }

  /**
   * §S0 — list a project's plans, optionally filtered by cr / track /
   * status (§S1). The filter runs over the stored ROWS before toPlan(), so a
   * filtered-out plan is never built and its commitBoundary never derived.
   */
  listPlans(
    projectKey: string,
    filter?: { cr?: string; track?: string; status?: string },
  ): Plan[] {
    const rows = this.db
      .query<PlanRow, [string]>(
        `SELECT * FROM plans WHERE project_key = ? ORDER BY plan_id ASC`,
      )
      .all(projectKey);
    const kept = rows.filter(
      (row) =>
        (filter?.cr === undefined || row.cr === filter.cr) &&
        (filter?.track === undefined || row.track === filter.track) &&
        (filter?.status === undefined || Store.planStatusOf(row.status) === filter.status),
    );
    // One read of every cycle the project holds, grouped by plan in memory —
    // never one cycle query per plan — so a plan read runs the same two
    // statements however many plans the project has. Each plan's cycles keep
    // listCycleRows' `seq, cycle_id` order.
    const cyclesByPlan = new Map<number, PlanCycleRow[]>();
    const cycleRows = this.db
      .query<PlanCycleRow, [string]>(
        `SELECT * FROM plan_cycles WHERE project_key = ?
         ORDER BY plan_id ASC, seq ASC, cycle_id ASC`,
      )
      .all(projectKey);
    for (const cycle of cycleRows) {
      const group = cyclesByPlan.get(cycle.plan_id);
      if (group === undefined) cyclesByPlan.set(cycle.plan_id, [cycle]);
      else group.push(cycle);
    }
    // And one read of every reason a plan of the project closed over a red
    // gate, for the same reason: never one statement per plan.
    const accepted = new Map(
      this.db
        .query<{ plan_id: number; reason: string }, [string]>(
          `SELECT plan_id, reason FROM plan_gate_acceptances WHERE project_key = ?`,
        )
        .all(projectKey)
        .map((row) => [row.plan_id, row.reason] as const),
    );
    return kept.map((row) =>
      this.toPlan(row, cyclesByPlan.get(row.plan_id) ?? [], accepted),
    );
  }

  /**
   * §S2 — two project-wide plan facts, independent of any list filter:
   * `filed` (every plan the project has ever filed, whatever its status) and
   * `lastClosedCr` (the cr of the plan with the latest closed_at, or null).
   * Aborted plans carry no closed_at, so they never count as closed. Two
   * cheap SQL reads — no plan is built.
   */
  planFacts(projectKey: string): { filed: number; lastClosedCr: string | null } {
    const counted = this.db
      .query<{ n: number }, [string]>(`SELECT COUNT(*) AS n FROM plans WHERE project_key = ?`)
      .get(projectKey);
    const latest = this.db
      .query<{ cr: string }, [string]>(
        `SELECT cr FROM plans WHERE project_key = ? AND closed_at IS NOT NULL
         ORDER BY closed_at DESC, plan_id DESC LIMIT 1`,
      )
      .get(projectKey);
    return { filed: counted?.n ?? 0, lastClosedCr: latest?.cr ?? null };
  }

  // ── CR-CRU-014 §S1 — the CR execution queue ─────────────────────────────

  /**
   * CR-CRU-014 §S1 — FULL-REPLACE a project's queue in one transaction: the
   * prior rows are deleted and the posted set inserted wholesale, so absent
   * entries vanish, re-posted entries carry no duplicates, and an edited wave
   * takes effect. Notifies through the SAME onChange path SSE consumes (the
   * existing "events" kind — the roadmap renders on that surface).
   *
   * CR-CRU-091 §S2 — and it must not destroy a declaration it was never
   * handed. A bulk bootstrap post (the retired `queue-file` verb's) carries no
   * `release`, no `track` and no `lifecycle`, and the per-CR verbs carry no
   * dependency table — so a DELETE-then-INSERT that only knew the post would
   * erase the whole roadmap on the next bootstrap. Inside the SAME
   * transaction, BEFORE the DELETE, each existing row's four declared values
   * are snapshotted and carried forward for any cr present in BOTH sets; a
   * posted entry that DECLARES a value overrides its snapshot, field by
   * field. A cr absent from the posted set is still dropped — with its
   * declaration, because the row itself is gone.
   *
   * CR-CRU-095 §S3 — an entry whose `seq` comes from neither the post nor the
   * snapshot takes the NEXT FREE SLOT of its own wave block: rows are
   * processed in post order, and the slot is one past the highest IN-BLOCK
   * seq the wave will hold after this post (declared, held, or assigned to an
   * earlier defaulted row), or `waveSeqBase(wave) + 1` when the block is
   * empty — `wave-sequence`'s own arithmetic extended to a partly-filled
   * block, so a fresh import is `base + position` and a row added beside an
   * authored block is APPENDED after it. A held value OUTSIDE the block
   * (legacy positional `62`) is carried forward but does not count toward the
   * slot: §S3 exists to stop generating positional values, so the next row
   * lands at `6001`, not `63`. A default that would leave the block is
   * REFUSED with `wave-sequence`'s own message before anything is written
   * (AC12c) — never spilled into the next wave's base.
   *
   * §S2/AC23 — the ONE thing it does not do silently: a defaulted row whose
   * in-block slot sits beside a sibling in the SAME WAVE OR THE SAME RELEASE
   * holding a seq OUTSIDE the block is on a different scale from it — a
   * mixture is a DIFFERENCE OF SCALE, never "this write chose the value"
   * (CR-CRU-095 §S2). Those crs come back in `defaultedSeq` for the route to
   * warn about — the write still lands. A fresh import (every row in-block)
   * and a re-post that carries every value forward name nobody.
   *
   * CR-CRU-099 §S1/AC7 — the RELEASE axis is compared HERE too, not only in
   * `upsertQueueEntry`. CR-CRU-095 §S2 scoped it to that one writer because a
   * row this route defaulted was "always new and release-less"; §S1 forwards
   * the caller's `release`, so a bulk-defaulted row can now be a member of a
   * release whose other wave carries positional seq — the shape §S2 declared
   * unreachable. A release on two scales is a property of the RELEASE, not of
   * the writer that got there, so both writers answer it identically. An
   * UNDECLARED release is still never compared on that axis (CR-CRU-095 AC9a),
   * and this write still names only ITS OWN defaulted rows (AC11a).
   */
  replaceQueue(projectKey: string, entries: QueueEntryInput[]): QueueSeqReport {
    const now = Date.now();
    // §S2 — normalise (and REFUSE) before the transaction opens, so a bad
    // track can never leave a half-replaced queue behind.
    const tracks = new Map<string, string>();
    for (const entry of entries) {
      if (entry.track === undefined) continue;
      const normalized = normalizeTrack(entry.track);
      if (normalized === null) {
        throw new Error(
          `queue entry ${entry.cr}: track "${entry.track}" carries no lane number — ` +
            TRACK_LANE_RULE,
        );
      }
      tracks.set(entry.cr, normalized);
    }
    const replace = writeTransaction(this.db, () => {
      const held = new Map<string, QueueEntryRow>();
      for (const row of this.db
        .query<QueueEntryRow, [string]>(`SELECT * FROM queue_entries WHERE project_key = ?`)
        .all(projectKey)) {
        held.set(row.cr, row);
      }
      // §S3 — every seq is resolved BEFORE the delete, so an overflow refuses
      // the whole post with nothing written. Precedence is unchanged: a
      // declared seq wins, a held one survives a bootstrap that never knew
      // the wave's authored sequence, and only a row with NEITHER is
      // defaulted. "Held" means held IN THAT WAVE (AC12g): a row the README
      // moved to another wave has no valid seq there and is re-slotted into
      // the new wave's block, as `cr-plan` re-slots on a wave move. The first
      // pass gathers every seq the post carries per wave (a later row's held
      // `5002` must count for an earlier defaulted one) and which waves hold
      // a value outside their block.
      const seqs: Array<number | undefined> = entries.map((entry) => {
        if (entry.seq !== undefined) return entry.seq;
        const snapshot = held.get(entry.cr);
        return snapshot?.wave === entry.wave ? snapshot.seq : undefined;
      });
      const byWave = new Map<string, number[]>();
      const waveSeqsOf = (wave: string): number[] => {
        let list = byWave.get(wave);
        if (list === undefined) {
          list = [];
          byWave.set(wave, list);
        }
        return list;
      };
      // CR-CRU-099 §S1/AC7 — the two axes `defaultedSeq` compares on, gathered
      // in one pass: the WAVE holding an out-of-block seq (CR-CRU-091 AC23) and
      // the RELEASE holding one (CR-CRU-095 §S2). The release half was
      // implemented in `upsertQueueEntry` alone because a row this route
      // defaulted was "always new and release-less" — §S1 forwards `release`,
      // so that premise is gone and the same comparison belongs here. A row's
      // release is the one this write will STORE (`entry.release ??
      // snapshot?.release` — the same expression this method's INSERT binds to
      // the `release` column), and an UNDECLARED one is never compared —
      // the in-memory twin of `release = ?` being false for NULL, which is
      // what keeps the live board's release-less history naming nobody
      // (CR-CRU-095 AC9a).
      const positional = new Set<string>();
      const positionalReleases = new Set<string>();
      const releaseOf = (entry: QueueEntryInput): string | undefined =>
        entry.release ?? held.get(entry.cr)?.release ?? undefined;
      entries.forEach((entry, index) => {
        const seq = seqs[index];
        if (seq === undefined) return;
        waveSeqsOf(entry.wave).push(seq);
        if (inWaveBlock(seq, entry.wave)) return;
        positional.add(entry.wave);
        const release = releaseOf(entry);
        if (release !== undefined) positionalReleases.add(release);
      });
      const defaultedSeq: string[] = [];
      entries.forEach((entry, index) => {
        if (seqs[index] !== undefined) return;
        const waveSeqs = waveSeqsOf(entry.wave);
        const release = releaseOf(entry);
        const seq = nextFreeSlot(entry.wave, waveSeqs, release);
        seqs[index] = seq;
        waveSeqs.push(seq);
        // A slot from `nextFreeSlot` is IN-BLOCK by construction, so the
        // mixture test `upsertQueueEntry` makes — a sibling in the same wave
        // or release whose scale DIFFERS — reduces to "that wave, or that
        // release, holds an out-of-block value". The row named is ITS OWN: a
        // position this write invented, never a mixture that pre-existed it,
        // which the positional row's own write named (CR-CRU-095 AC11a).
        if (
          positional.has(entry.wave) ||
          (release !== undefined && positionalReleases.has(release))
        ) {
          defaultedSeq.push(entry.cr);
        }
      });
      this.db.query(`DELETE FROM queue_entries WHERE project_key = ?`).run(projectKey);
      entries.forEach((entry, index) => {
        const snapshot = held.get(entry.cr);
        const lifecycle =
          entry.lifecycle !== undefined
            ? JSON.stringify(entry.lifecycle)
            : snapshot?.lifecycle_json ?? null;
        this.db
          .query(
            `INSERT INTO queue_entries
               (project_key, cr, title, wave, depends_on_json, size, filed_at, seq,
                release, track, lifecycle_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            projectKey,
            entry.cr,
            entry.title ?? null,
            entry.wave,
            JSON.stringify(entry.dependsOn),
            entry.size ?? null,
            now,
            seqs[index]!,
            entry.release ?? snapshot?.release ?? null,
            tracks.get(entry.cr) ?? snapshot?.track ?? null,
            lifecycle,
          );
      });
      // CR-CRU-119 §S1 — `preservedSeq` is empty by construction here: this
      // writer names a row only when it had NEITHER a declared nor a
      // held-in-wave seq, so every cr it reports is one whose position it
      // chose. A held value that survives the post is never named at all.
      return { defaultedSeq, preservedSeq: [] };
    });
    const report = replace();
    this.emit("events", projectKey);
    return report;
  }

  /**
   * CR-CRU-014 §S1 / CR-CRU-083 §S2 — the project's queue with each entry's
   * DERIVED status (never stored), in precedence order: IN_PROGRESS when an
   * open plan exists for the cr, COMPLETED when a plan is closed WITH a merge
   * commit, COMPLETED_UNTRACKED when the cr has no plan that is EVIDENCE OF
   * WORK (no plan at all, or only abandoned ones) and some release's `crs`
   * names it, PENDING otherwise. `planId` is the linked plan's id, present
   * only when a plan exists AND it is the one that decided the status — a
   * COMPLETED_UNTRACKED entry has no plan to link and so omits the key
   * entirely (§S3/AC5: nothing is synthesised to fill it).
   *
   * Release membership is read ONCE per call, not per row: `listReleases`
   * re-queries and re-JSON-parses the whole milestone table, and this maps
   * over every queue row (85 on the live board), so the cr-id set is built
   * here and handed to the derivation — and skipped altogether when there is
   * no row to derive for, since that whole read would then buy nothing.
   *
   * Archived projects are excluded via the shared NOT_ARCHIVED subquery
   * (rows survive; unarchive restores them) — the listReleases precedent.
   *
   * CR-CRU-091 §S2 — the DECLARED half is published beside the derived one:
   * `seq` on EVERY entry (the stored integer, verbatim — never re-derived from
   * a response index, AC18) and `release`/`track`/`lifecycle` only where
   * declared, through the same null-omits-the-key idiom the fields above use.
   * `lifecycle` is a SECOND AXIS and is never folded into `status`: a
   * SUPERSEDED cr whose plan is open still reads IN_PROGRESS, because that is
   * what happened to the work.
   */
  listQueue(projectKey: string): QueueEntry[] {
    const rows = this.db
      .query<QueueEntryRow, [string]>(
        `SELECT * FROM queue_entries WHERE project_key = ? AND ${Store.NOT_ARCHIVED_SUBQUERY}`,
      )
      .all(projectKey);
    // Nothing to derive for — the membership read below is pure cost here.
    if (rows.length === 0) return [];
    const shipped = new Set<string>();
    for (const release of this.listReleases(projectKey)) {
      for (const cr of release.crs ?? []) {
        shipped.add(cr);
      }
    }
    // CR-CRU-022 §S1 — every cr's CURRENT points, read once for the project
    // off the declaration journal (its latest points-bearing row).
    const points = this.latestPointsByCr(projectKey);
    const facts = this.crFacts(projectKey);
    // Every CR's plans as their status facts, from one read for the project.
    const plans = this.planStatusFactsByCr(projectKey);
    // CR-CRU-095 §S1 — published in the canonical order, and ONLY here: every
    // reader (the routes, the roadmap, the clients) consumes this verbatim.
    return rows
      .map((row): QueueEntry => {
        const derived = Store.queueStatusOf(row.cr, plans.get(row.cr) ?? [], shipped);
        const declared = points.get(row.cr);
        return {
          cr: row.cr,
          ...(row.title !== null ? { title: row.title } : {}),
          wave: row.wave,
          dependsOn: JSON.parse(row.depends_on_json) as string[],
          ...(row.size !== null ? { size: row.size } : {}),
          status: derived.status,
          ...(derived.planId !== undefined ? { planId: derived.planId } : {}),
          seq: row.seq,
          ...(row.release !== null ? { release: row.release } : {}),
          ...(row.track !== null ? { track: row.track } : {}),
          ...(row.lifecycle_json !== null
            ? { lifecycle: JSON.parse(row.lifecycle_json) as QueueLifecycle }
            : {}),
          // CR-CRU-022 §S1 — absent when never pointed: never defaulted.
          ...(declared !== undefined ? { points: declared } : {}),
          ...facts.get(row.cr),
        };
      })
      .sort(compareQueueOrder);
  }

  /**
   * CR-CRU-022 §S1 — each cr's CURRENT story points: the value its LATEST
   * points-bearing journal row declared. One grouped read over the project's
   * rows (`idx_queue_declarations_cr`); SQLite takes the bare `points` column
   * from the row that supplied `MAX(id)`. A cr with no such row is absent.
   */
  private latestPointsByCr(projectKey: string): Map<string, number> {
    const rows = this.db
      .query<{ cr: string; points: number; id: number }, [string]>(
        `SELECT cr, points, MAX(id) AS id FROM queue_declarations
          WHERE project_key = ? AND points IS NOT NULL
          GROUP BY cr`,
      )
      .all(projectKey);
    return new Map(rows.map((row) => [row.cr, row.points]));
  }

  /**
   * Every CR's facts (`CrFacts`), keyed by CR; a CR with none is absent. The
   * ONE reader of them: the queue, the plans lists and the history all read
   * this. One statement over the project's declaration journal: each CR's
   * latest `goal`, `corrects` and `acs` declarations replayed in append order,
   * beside the CR's own lifecycle. `correctedBy` names the CRs whose
   * `corrects` names this one, a voided or superseded corrector left out.
   * Then one statement each for the close-out facts: `acsMet`, the count of
   * the CR's latest plan (`latestVerifyCounts`), else, for a CR with no plan,
   * the count of the VERIFY that named the CR alone; and `lateSpecEdits`, its
   * latest closed plan's.
   */
  crFacts(projectKey: string): Map<string, CrFacts> {
    return this.factsHeld(projectKey).crs;
  }

  /**
   * Every CR's facts (`crFacts`), and each plan's own criteria met, keyed by
   * plan id: a plan with no count is absent. Both are read from the one
   * lookup of the project's VERIFY counts, so the plans lists read their
   * plans' counts and their CRs' facts in one pass.
   */
  factsHeld(projectKey: string): { crs: Map<string, CrFacts>; acsMetOfPlan: Map<number, number> } {
    const rows = this.db
      .query<{ cr: string; change_json: string; lifecycle_json: string | null }, [string]>(
        `SELECT d.cr, d.change_json, q.lifecycle_json FROM queue_declarations d
           LEFT JOIN queue_entries q ON q.project_key = d.project_key AND q.cr = d.cr
          WHERE d.project_key = ? AND d.verb = 'cr-plan'
            AND (json_type(d.change_json, '$.goal') IS NOT NULL
              OR json_type(d.change_json, '$.corrects') IS NOT NULL
              OR json_type(d.change_json, '$.acs') IS NOT NULL)
          ORDER BY d.id ASC`,
      )
      .all(projectKey);
    const facts = new Map<string, CrFacts>();
    const dead = new Set<string>();
    for (const row of rows) {
      const change = JSON.parse(row.change_json) as Record<string, { to: unknown }>;
      const held: CrFacts = facts.get(row.cr) ?? {};
      if (change.goal !== undefined) {
        if (typeof change.goal.to === "string") held.goal = change.goal.to;
        else delete held.goal;
      }
      if (change.corrects !== undefined) {
        if (Array.isArray(change.corrects.to)) held.corrects = change.corrects.to as string[];
        else delete held.corrects;
      }
      if (change.acs !== undefined) {
        if (typeof change.acs.to === "number") held.acs = change.acs.to;
        else delete held.acs;
      }
      facts.set(row.cr, held);
      const lifecycle =
        row.lifecycle_json !== null ? (JSON.parse(row.lifecycle_json) as QueueLifecycle) : null;
      if (isDeadCr({ lifecycle })) dead.add(row.cr);
    }
    const acsMetOfPlan = new Map<number, number>();
    for (const row of this.latestVerifyCounts(projectKey)) {
      if (row.plan_id !== null) acsMetOfPlan.set(row.plan_id, row.acs_met);
      // A CR reads its latest plan's count; a CR with no plan, its own.
      if (row.plan_id === row.latest_plan_id) {
        facts.set(row.cr, { ...facts.get(row.cr), acsMet: row.acs_met });
      }
    }
    for (const row of this.latestClosedPlanEdits(projectKey)) {
      if (row.late_spec_edits !== null) {
        facts.set(row.cr, { ...facts.get(row.cr), lateSpecEdits: row.late_spec_edits });
      }
    }
    for (const [cr, held] of [...facts]) {
      if (dead.has(cr)) continue;
      for (const corrected of held.corrects ?? []) {
        const target: CrFacts = facts.get(corrected) ?? {};
        target.correctedBy = [...(target.correctedBy ?? []), cr];
        facts.set(corrected, target);
      }
    }
    for (const [cr, held] of facts) if (Object.keys(held).length === 0) facts.delete(cr);
    return { crs: facts, acsMetOfPlan };
  }

  /**
   * Each plan's latest criteria-met count, and each CR's own for the VERIFYs
   * that belong to no plan (`plan_id` NULL): the count of the VERIFY session
   * that ended last, and of two ending at the same instant the one recorded
   * last (`rowid`). A VERIFY that reported no count is not among them, so it
   * leaves the earlier count standing. Each row carries its CR's latest plan
   * (NULL when it has none). One seek on the partial index
   * `idx_agent_sessions_verify_counts`, whose predicate this repeats, read in
   * the index's order: the last row of each (CR, plan) is the one with no row
   * after it.
   */
  private latestVerifyCounts(
    projectKey: string,
  ): Array<{ cr: string; plan_id: number | null; acs_met: number; latest_plan_id: number | null }> {
    return this.db
      .query<{ cr: string; plan_id: number | null; acs_met: number; latest_plan_id: number | null }, [string]>(
        `SELECT v.cr, v.plan_id, v.acs_met,
                (SELECT MAX(p.plan_id) FROM plans AS p
                  WHERE p.project_key = ?1 AND p.cr = v.cr) AS latest_plan_id
           FROM (SELECT cr, plan_id, acs_met,
                        LEAD(1) OVER (PARTITION BY cr, plan_id ORDER BY ended_at, rowid) IS NULL AS last
                   FROM agent_sessions
                  WHERE project_key = ?1
                    AND role = 'VERIFY' AND acs_met IS NOT NULL AND ended_at IS NOT NULL AND cr IS NOT NULL) AS v
          WHERE v.last`,
      )
      .all(projectKey);
  }

  /**
   * Each CR's latest closed plan and the late spec edits its close was given
   * (NULL when none). One grouped read on `idx_plans_project_cr`; SQLite takes
   * the bare `late_spec_edits` from the row that supplied `MAX(plan_id)`.
   */
  private latestClosedPlanEdits(
    projectKey: string,
  ): Array<{ cr: string; late_spec_edits: number | null }> {
    return this.db
      .query<{ cr: string; late_spec_edits: number | null; plan_id: number }, [string]>(
        `SELECT cr, late_spec_edits, MAX(plan_id) AS plan_id FROM plans
          WHERE project_key = ? AND status = 'closed'
          GROUP BY cr`,
      )
      .all(projectKey);
  }

  /** CR-CRU-022 §S1 — one cr's CURRENT story points, or undefined when never pointed. */
  private latestPoints(projectKey: string, cr: string): number | undefined {
    const row = this.db
      .query<{ points: number }, [string, string]>(
        `SELECT points FROM queue_declarations
          WHERE project_key = ? AND cr = ? AND points IS NOT NULL
          ORDER BY id DESC LIMIT 1`,
      )
      .get(projectKey, cr);
    return row === null ? undefined : row.points;
  }

  /**
   * CR-CRU-022 §S1 — APPEND one declaration-journal row. The journal's only
   * writer, and an INSERT only: no path updates or deletes a row. Called
   * inside the caller's own write transaction, so a row exists exactly when
   * the scope move it records was committed.
   */
  private appendDeclaration(
    projectKey: string,
    row: {
      cr: string;
      verb: DeclarationVerb;
      change: Record<string, { from: unknown; to: unknown }>;
      points: number | null;
      author: string | undefined;
      at: number;
    },
  ): void {
    this.db
      .query(
        `INSERT INTO queue_declarations (project_key, cr, verb, change_json, points, author, at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        projectKey,
        row.cr,
        row.verb,
        JSON.stringify(row.change),
        row.points,
        row.author ?? null,
        row.at,
      );
  }

  /**
   * CR-CRU-091 §S3/§S7 — `cr-plan`: the PER-CR upsert of one declaration.
   *
   * Writes exactly `release`, `wave` and `title` on one row, creating it when
   * the cr has never been queued. Re-running with different values is a
   * legitimate RE-PLAN, never an error.
   *
   * Converged (§S7) when the held row already carries all three: then NOTHING
   * is written, `filed_at` included, which is what makes a whole generation
   * script re-runnable byte-for-byte (AC12). `filed_at` also survives a real
   * re-plan — it records when the cr was FILED, not when it last moved.
   *
   * §S3/§S4 — the SEQ CONTAINER is the WAVE: a wave belongs to exactly one
   * release (`Wave 5 (0.2.0)` — the queue has numbered its lanes globally
   * since CR-CRU-014), so one block per wave is what keeps every cr's
   * position unique. Declaring a release on a cr that stays in its wave
   * therefore moves nothing. Moving a cr to ANOTHER wave closes the gap
   * behind it — the source wave's survivors are renumbered dense from their
   * block base — and appends it after the target wave's block, at the same
   * `nextFreeSlot` the bulk post uses (CR-CRU-095 §S3/AC12e), refused by the
   * same overflow when the block is full (AC12f). Only those two waves are
   * touched.
   */
  upsertQueueEntry(
    projectKey: string,
    input: QueuePlanInput,
    author?: string,
  ): QueueSeqReport & { changed: boolean } {
    const held = this.db
      .query<QueueEntryRow, [string, string]>(
        `SELECT * FROM queue_entries WHERE project_key = ? AND cr = ?`,
      )
      .get(projectKey, input.cr);
    // CR-CRU-022 §S1 — an ABSENT `points` leaves the declared value alone; a
    // present one moves it only when it differs from the journal's latest.
    const heldPoints = this.latestPoints(projectKey, input.cr);
    const pointsMoved = input.points !== undefined && input.points !== heldPoints;
    // The declarations move like points: absent leaves the held value, and
    // `corrects` compares as a set.
    const heldFacts = this.crFacts(projectKey).get(input.cr) ?? {};
    const declared: Record<string, { from: unknown; to: unknown }> = {};
    if (input.goal !== undefined && input.goal !== (heldFacts.goal ?? null)) {
      declared.goal = { from: heldFacts.goal ?? null, to: input.goal };
    }
    if (input.corrects !== undefined) {
      const to = input.corrects === null ? null : [...new Set(input.corrects)];
      const from = heldFacts.corrects ?? null;
      const same =
        to === null || from === null
          ? to === from
          : to.length === new Set(from).size && to.every((cr) => from.includes(cr));
      if (!same) declared.corrects = { from, to };
    }
    if (input.acs !== undefined && input.acs !== (heldFacts.acs ?? null)) {
      declared.acs = { from: heldFacts.acs ?? null, to: input.acs };
    }
    const factsMoved = Object.keys(declared).length > 0;
    if (
      held !== null &&
      held.release === input.release &&
      held.wave === input.wave &&
      held.title === input.title &&
      !pointsMoved &&
      !factsMoved
    ) {
      return { changed: false, defaultedSeq: [], preservedSeq: [] };
    }
    const moved = held === null || held.wave !== input.wave;
    const seq = moved
      ? nextFreeSlot(
          input.wave,
          this.db
            .query<QueueEntryRow, [string, string]>(
              `SELECT * FROM queue_entries WHERE project_key = ? AND wave = ?`,
            )
            .all(projectKey, input.wave)
            .filter((row) => row.cr !== input.cr)
            .map((row) => row.seq),
          input.release,
        )
      : held!.seq;
    const now = Date.now();
    writeTransaction(this.db, () => {
      if (held === null) {
        this.db
          .query(
            `INSERT INTO queue_entries
               (project_key, cr, title, wave, depends_on_json, size, filed_at, seq,
                release, track, lifecycle_json)
             VALUES (?, ?, ?, ?, '[]', NULL, ?, ?, ?, NULL, NULL)`,
          )
          .run(projectKey, input.cr, input.title, input.wave, now, seq, input.release);
      } else {
        this.db
          .query(
            `UPDATE queue_entries SET title = ?, wave = ?, release = ?, seq = ?
             WHERE project_key = ? AND cr = ?`,
          )
          .run(input.title, input.wave, input.release, seq, projectKey, input.cr);
        if (moved) this.densifyWave(projectKey, held.wave, input.cr);
      }
      // CR-CRU-022 §S1 — journalled only when the write MOVES scope: the cr is
      // planned into a release (first plan, pointed or not), its release
      // changes, or its points are set or changed. A retitle or a wave move
      // inside the same release moves no scope and appends nothing.
      const heldRelease = held === null ? null : held.release;
      const change: Record<string, { from: unknown; to: unknown }> = {};
      if (held === null || heldRelease !== input.release) {
        change.release = { from: heldRelease, to: input.release };
      }
      if (pointsMoved) change.points = { from: heldPoints ?? null, to: input.points };
      Object.assign(change, declared);
      if (Object.keys(change).length > 0) {
        this.appendDeclaration(projectKey, {
          cr: input.cr,
          verb: "cr-plan",
          change,
          points: pointsMoved ? (input.points ?? null) : null,
          author,
          at: now,
        });
      }
    })();
    this.emit("events", projectKey);
    // §S2/AC23, widened by CR-CRU-095 §S2 — a mixture is a DIFFERENCE OF
    // SCALE: the row's seq (a wave-block slot when it moved, the held value
    // when it stayed) is compared with every sibling in the SAME WAVE or the
    // SAME RELEASE, read AFTER the write so the source wave's densified
    // survivors are seen as they now stand. An in-block slot beside a
    // positional sibling — an explicit `seq: 10`, an index that rode the bulk
    // post — or a preserved positional seq beside a release sibling authored
    // in its own block: either interleaves in an order nobody authored. A
    // write names ITS OWN ROW, and only when this write chose the seq (moved)
    // or the held seq is itself the out-of-block one (AC11a, VERIFY ruling
    // cycle 308): a retitle that preserves an authored in-block seq beside a
    // positional sibling is silent — that mixture pre-exists, and the
    // positional row's own write named it. A release-less row is never
    // matched on the release axis (`release = ?` is false for NULL), so the
    // live board's deferred history names nobody.
    const scale = inWaveBlock(seq, input.wave);
    const mixed =
      (moved || !scale) &&
      this.db
        .query<QueueEntryRow, [string, string, string, string]>(
          `SELECT * FROM queue_entries
           WHERE project_key = ? AND cr != ? AND (wave = ? OR release = ?)`,
        )
        .all(projectKey, input.cr, input.wave, input.release)
        .some((row) => inWaveBlock(row.seq, row.wave) !== scale);
    // CR-CRU-119 §S1 — the trigger is one boolean, but it fires on TWO facts,
    // and only one of them is a defaulting. `moved` is the write that CHOSE
    // this position; `!scale` alone is a position the row already HELD, handed
    // back by the seq resolution above untouched. Which of the two happened is
    // read off `moved` here rather than re-derived downstream, because the
    // route sees neither the held row nor the resolved seq.
    return {
      changed: true,
      defaultedSeq: mixed ? [input.cr] : [],
      preservedSeq: mixed && !moved ? [input.cr] : [],
    };
  }

  /**
   * §S3 — renumber a wave's survivors dense from its block base, so the gap a
   * departing cr left closes and nothing outside that wave moves.
   */
  private densifyWave(projectKey: string, wave: string, excluded: string): void {
    const survivors = this.db
      .query<QueueEntryRow, [string, string]>(
        `SELECT * FROM queue_entries WHERE project_key = ? AND wave = ? ORDER BY seq ASC`,
      )
      .all(projectKey, wave)
      .filter((row) => row.cr !== excluded);
    const base = waveSeqBase(wave);
    const update = this.db.query(
      `UPDATE queue_entries SET seq = ? WHERE project_key = ? AND cr = ?`,
    );
    survivors.forEach((row, index) => {
      const seq = base + index + 1;
      if (row.seq !== seq) update.run(seq, projectKey, row.cr);
    });
  }

  /**
   * CR-CRU-091 §S4/§S7 — `wave-sequence`: the WHOLE ordered list, in one call.
   *
   * The array position of `crs` becomes `seq`, offset from the wave's own
   * block (`waveSeqBase`) so the block sits after every earlier wave of the
   * same release and re-sequencing touches no other wave (AC8).
   *
   * `omitted` names members of the SAME (release, wave) the list did not
   * carry: they keep their relative order and are appended AFTER the authored
   * block, and the route warns — Crucible never invents a position and never
   * silently leaves one interleaved with authored ones. A row of another
   * release that happens to share the wave NUMBER is not a member of this
   * container at all: it shares the seq block (§S8, documented at
   * `WAVE_SEQ_STRIDE`) and is never read, renumbered or re-tracked here (AC8).
   *
   * `track` lands on exactly the crs `crs` NAMES (§S4: "every cr in the
   * list"). An omitted member is re-positioned but keeps the track it holds —
   * a lane is a declaration about the crs the caller listed.
   *
   * Converged (§S7) when the stored order and, where declared, the track of
   * the LISTED crs already equal the posted list. An ABSENT `track` is
   * undeclared, so it is neither compared nor written (§S2's
   * absent-leaves-it-alone rule).
   */
  sequenceQueueWave(
    projectKey: string,
    input: WaveSequenceInput,
  ): { changed: boolean; omitted: string[] } {
    const members = this.db
      .query<QueueEntryRow, [string, string, string]>(
        `SELECT * FROM queue_entries
         WHERE project_key = ? AND release = ? AND wave = ? ORDER BY seq ASC`,
      )
      .all(projectKey, input.release, input.wave);
    const omitted = members.map((row) => row.cr).filter((cr) => !input.crs.includes(cr));
    // The authored list, then the wave's omitted members: an index below
    // `input.crs.length` IS the test for "the caller named this cr".
    const order = [...input.crs, ...omitted];
    const base = waveSeqBase(input.wave);
    const held = new Map(members.map((row) => [row.cr, row]));
    const converged = order.every((cr, index) => {
      const row = held.get(cr)!;
      if (row.seq !== base + index + 1) return false;
      // An omitted member's track is never WRITTEN, so it is never compared.
      return input.track === undefined || index >= input.crs.length || row.track === input.track;
    });
    if (converged) return { changed: false, omitted };
    writeTransaction(this.db, () => {
      const reposition = this.db.query(
        `UPDATE queue_entries SET seq = ? WHERE project_key = ? AND cr = ?`,
      );
      const repositionAndTrack = this.db.query(
        `UPDATE queue_entries SET seq = ?, track = ? WHERE project_key = ? AND cr = ?`,
      );
      order.forEach((cr, index) => {
        if (input.track !== undefined && index < input.crs.length) {
          repositionAndTrack.run(base + index + 1, input.track, projectKey, cr);
        } else {
          reposition.run(base + index + 1, projectKey, cr);
        }
      });
    })();
    this.emit("events", projectKey);
    return { changed: true, omitted };
  }

  /**
   * CR-CRU-091 §S3/§S7 — `cr-supersede` / `cr-void`: the SECOND AXIS write.
   *
   * Writes `lifecycle_json` on one held row and NEVER deletes it — the cr
   * stays visible carrying its declaration, because "the work is not
   * happening" is a fact about the roadmap, not an absence from it. Returns
   * `null` when the cr was never registered: a lifecycle disposition belongs
   * to a queued cr, and inventing a row to carry one would register a CR
   * nobody planned.
   *
   * Converged (§S7) when the same state AND the same reference are already
   * stored — the stamped `at` is then left exactly as it was, so a re-run
   * changes no byte (AC12).
   */
  setQueueLifecycle(
    projectKey: string,
    cr: string,
    lifecycle: Omit<QueueLifecycle, "at">,
    author?: string,
  ): { changed: boolean } | null {
    const held = this.db
      .query<QueueEntryRow, [string, string]>(
        `SELECT * FROM queue_entries WHERE project_key = ? AND cr = ?`,
      )
      .get(projectKey, cr);
    if (held === null) return null;
    if (held.lifecycle_json !== null) {
      const stored = JSON.parse(held.lifecycle_json) as QueueLifecycle;
      if (
        stored.state === lifecycle.state &&
        stored.by === lifecycle.by &&
        stored.reason === lifecycle.reason
      ) {
        return { changed: false };
      }
    }
    const stamped: QueueLifecycle = {
      ...lifecycle,
      at: Date.now(),
      // The lifecycle carries who (ruling 6): the same author the journal
      // row below records, absent when the write carries none.
      ...(author !== undefined ? { author } : {}),
    };
    const previous =
      held.lifecycle_json === null ? null : (JSON.parse(held.lifecycle_json) as QueueLifecycle);
    writeTransaction(this.db, () => {
      this.db
        .query(`UPDATE queue_entries SET lifecycle_json = ? WHERE project_key = ? AND cr = ?`)
        .run(JSON.stringify(stamped), projectKey, cr);
      // CR-CRU-022 §S1 — a void or a supersede takes the cr's points out of
      // its release's scope, so it is journalled, in the same transaction and
      // at the same instant the lifecycle carries.
      this.appendDeclaration(projectKey, {
        cr,
        verb: lifecycle.state === "VOID" ? "cr-void" : "cr-supersede",
        change: { lifecycle: { from: previous, to: lifecycle } },
        points: null,
        author,
        at: stamped.at,
      });
    })();
    this.emit("events", projectKey);
    return { changed: true };
  }

  /**
   * CR-CRU-106 §S2a — `cr-depends`: the PER-CR write of ONE dependency set.
   *
   * The only writer of `depends_on_json` besides `replaceQueue`, and that is
   * the hole this CR fills: `upsertQueueEntry` hardcodes `'[]'` on INSERT and
   * never touches the column again, so before this writer existed the whole
   * approved API could not declare a dependency at all — every one of the
   * board's dependency rows arrived through the migration door.
   *
   * Returns `null` when the cr was never registered, exactly as
   * `setQueueLifecycle` above does and for the same reason: a dependency
   * belongs to a queued cr, and built on upsert semantics this verb would
   * conjure a row with no release and no title and hang dependencies off it.
   * The route turns that `null` into the refusal (AC10).
   *
   * Converged (§S7) when the stored JSON already IS the list this call would
   * write — the ORDER included, because the column holds the caller's
   * verbatim id list and `listQueue` publishes it unchanged, so a reorder is
   * a real re-declaration rather than a no-op. `filed_at`, `seq` and every
   * other column are then left untouched, which is what keeps a whole
   * generation script re-runnable byte-for-byte. Deliberately NOT
   * `upsertQueueEntry`'s rule: that writer compares release, wave and title,
   * the three axes it owns, and this one owns exactly one other.
   */
  declareQueueDependencies(
    projectKey: string,
    cr: string,
    dependsOn: string[],
  ): { changed: boolean } | null {
    const held = this.db
      .query<QueueEntryRow, [string, string]>(
        `SELECT * FROM queue_entries WHERE project_key = ? AND cr = ?`,
      )
      .get(projectKey, cr);
    if (held === null) return null;
    const declared = JSON.stringify(dependsOn);
    if (held.depends_on_json === declared) return { changed: false };
    this.db
      .query(`UPDATE queue_entries SET depends_on_json = ? WHERE project_key = ? AND cr = ?`)
      .run(declared, projectKey, cr);
    this.emit("events", projectKey);
    return { changed: true };
  }

  /**
   * Every cr's plan rows as the status facts alone, keyed by cr, from ONE
   * read of the project's plans in plan_id order: the read path (`listQueue`)
   * and the write path (`queueStatuses`) both derive through it and through
   * `queueStatusOf`, so the queue read costs one plans query whatever the
   * number of crs, and the two paths cannot drift.
   */
  private planStatusFactsByCr(projectKey: string): Map<string, PlanStatusFacts[]> {
    const byCr = new Map<string, PlanStatusFacts[]>();
    for (const row of this.db
      .query<PlanRow, [string]>(
        `SELECT plan_id, cr, status, merge_commit FROM plans
         WHERE project_key = ? ORDER BY plan_id ASC`,
      )
      .all(projectKey)) {
      const facts = Store.statusFactsOf(row);
      const held = byCr.get(row.cr);
      if (held === undefined) byCr.set(row.cr, [facts]);
      else held.push(facts);
    }
    return byCr;
  }

  /** CR-CRU-126 §S1 — one plan row reduced to what `queueStatusOf` reads. */
  private static statusFactsOf(row: PlanRow): PlanStatusFacts {
    return {
      planId: row.plan_id,
      status: Store.planStatusOf(row.status),
      ...(row.merge_commit !== null ? { merge: { commit: row.merge_commit } } : {}),
    };
  }

  /**
   * CR-CRU-116 §S1 — the derivation ABOVE over the plan facts alone, so the
   * in-flight rule (`a plan of status open exists`) is written ONCE and read
   * by both callers: `listQueue` on the read path and `queueStatuses` on the
   * plans-write path, each over `planStatusFactsByCr`. Neither restates it.
   */
  private static queueStatusOf(
    cr: string,
    plans: readonly PlanStatusFacts[],
    shipped: ReadonlySet<string>,
  ): { status: QueueStatus; planId?: number } {
    if (plans.length === 0) {
      // No plan to link, and none is invented (AC5) — the key is omitted.
      return shipped.has(cr) ? { status: "COMPLETED_UNTRACKED" } : { status: "PENDING" };
    }
    const open = plans.find((plan) => plan.status === "open");
    if (open !== undefined) {
      return { status: "IN_PROGRESS", planId: open.planId };
    }
    const completed = plans.find(
      (plan) => plan.status === "closed" && plan.merge !== undefined,
    );
    if (completed !== undefined) {
      return { status: "COMPLETED", planId: completed.planId };
    }
    return shipped.has(cr)
      ? { status: "COMPLETED_UNTRACKED" }
      : { status: "PENDING", planId: plans[plans.length - 1]!.planId };
  }

  /**
   * CR-CRU-023 §S3 (a) — derive an ACTIVE cycle's accumulated attention time
   * and, when the live epoch has run >=60s past the last durable write, fold
   * it into `active_ms_accumulated` synchronously (one UPDATE) and re-anchor
   * the epoch at the persist moment. The cadence bounds write frequency under
   * constant UI polling; no change event is emitted (the value is derived on
   * every read anyway). Restart resumes from the persisted setpoint, losing
   * at most one <=60s window — never the full epoch, never scaled to downtime.
   */
  private deriveAndCheckpointActiveMs(cycle: PlanCycleRow, activatedAt: number): number {
    const now = Date.now();
    const epochStart = this.epochStart(cycle.project_key, cycle.cycle_id, activatedAt);
    const liveEpochMs = Math.max(0, now - epochStart);
    const activeMs = (cycle.active_ms_accumulated ?? 0) + liveEpochMs;
    if (liveEpochMs >= Store.ACTIVE_MS_CHECKPOINT_CADENCE_MS) {
      this.db
        .query(
          `UPDATE plan_cycles SET active_ms_accumulated = ?
           WHERE project_key = ? AND cycle_id = ?`,
        )
        .run(activeMs, cycle.project_key, cycle.cycle_id);
      this.epochCheckpointAt.set(this.epochKey(cycle.project_key, cycle.cycle_id), now);
    }
    return activeMs;
  }

  /**
   * CR-CRU-024 §S5.1 — force-fold an ACTIVE cycle row's live epoch into the
   * persisted `active_ms_accumulated` and re-anchor the epoch at NOW. Mirrors
   * deriveAndCheckpointActiveMs's epoch math WITHOUT the >=60s cadence gate —
   * the fold fires synchronously — so a store-reopen resumes the checkpointed
   * value EXACTLY (bootedAt re-anchoring on restart excludes downtime, and the
   * re-anchored checkpoint means the folded window is never counted twice).
   */
  private foldActiveEpoch(cycle: PlanCycleRow): void {
    const now = Date.now();
    const epochStart = this.epochStart(cycle.project_key, cycle.cycle_id, cycle.activated_at ?? 0);
    const activeMs = (cycle.active_ms_accumulated ?? 0) + Math.max(0, now - epochStart);
    this.db
      .query(
        `UPDATE plan_cycles SET active_ms_accumulated = ?
         WHERE project_key = ? AND cycle_id = ?`,
      )
      .run(activeMs, cycle.project_key, cycle.cycle_id);
    this.epochCheckpointAt.set(this.epochKey(cycle.project_key, cycle.cycle_id), now);
  }

  /**
   * CR-CRU-024 §S5.1 — the plan checkpoint verb: fold the plan's ACTIVE
   * cycle's epoch NOW (one durable write) and re-anchor. A no-op when no cycle
   * is active (`changed:false`); an unknown plan is a notFound error the route
   * maps to 404.
   */
  checkpointPlan(projectKey: string, planId: number): { changed: boolean } | PlanOpError {
    if (this.getPlanRow(projectKey, planId) === null) {
      return { error: `plan not found: ${planId}`, notFound: true };
    }
    const active = this.listCycleRows(projectKey, planId).find((c) => c.status === "active");
    if (active === undefined) {
      return { changed: false };
    }
    this.foldActiveEpoch(active);
    this.emit("events", projectKey);
    return { changed: true };
  }

  /**
   * CR-CRU-024 §S5.2 — store-wide graceful-stop fold: checkpoint EVERY active
   * cycle across ALL plans and ALL projects in one call and return the count.
   * This is the exact call the server's SIGTERM/SIGINT handler makes before
   * exit so an orderly stop never loses timer state.
   */
  checkpointAllActive(): number {
    const active = this.db
      .query<PlanCycleRow, []>(`SELECT * FROM plan_cycles WHERE status = 'active'`)
      .all();
    for (const cycle of active) {
      this.foldActiveEpoch(cycle);
    }
    return active.length;
  }

  /**
   * CR-CRU-024 §S5.3 — project stop: checkpoint every active cycle across the
   * project's OPEN plans (the §S5.1 fold, project-wide) and return the count.
   * Distinct from archive — it only folds timers, never changes plan status.
   */
  stopProject(projectKey: string): number {
    const active = this.db
      .query<PlanCycleRow, [string]>(
        `SELECT c.* FROM plan_cycles c
         JOIN plans p ON p.project_key = c.project_key AND p.plan_id = c.plan_id
         WHERE c.project_key = ? AND c.status = 'active' AND p.status = 'open'`,
      )
      .all(projectKey);
    for (const cycle of active) {
      this.foldActiveEpoch(cycle);
    }
    if (active.length > 0) {
      this.emit("events", projectKey);
    }
    return active.length;
  }

  /**
   * CR-CRU-024 §S6 / CR-CRU-116 §S1 — the stored plan status, read the ONE
   * way: `closed` and `aborted` verbatim, anything else `open`. `toPlan`
   * publishes it and `queueStatuses` derives over it, so the two cannot
   * disagree about what an aborted plan is.
   */
  private static planStatusOf(stored: string): Plan["status"] {
    return stored === "closed" ? "closed" : stored === "aborted" ? "aborted" : "open";
  }

  /**
   * Build a plan from its row and its cycle rows. A single-plan caller reads
   * the cycles here; `listPlans` passes the rows it read for the whole
   * project in one statement.
   */
  private toPlan(
    row: PlanRow,
    cycleRows: PlanCycleRow[] = this.listCycleRows(row.project_key, row.plan_id),
    accepted?: ReadonlyMap<number, string>,
  ): Plan {
    const cycles: PlanCycle[] = cycleRows.map(
      (cycle) => ({
        id: cycle.cycle_id,
        label: cycle.label,
        kind: cycle.kind as CycleKind,
        status: cycle.status as CycleStatus,
        // §S0b — transition timestamps surface on plan reads (omitted, not
        // null, until stamped — same convention as Plan.closedAt).
        ...(cycle.activated_at !== null ? { activatedAt: cycle.activated_at } : {}),
        ...(cycle.done_at !== null ? { doneAt: cycle.done_at } : {}),
        // CR-CRU-023 §S3 (a) — ACTIVE cycles carry the derived accumulated
        // attention time: persisted checkpoint + the live epoch anchored at
        // max(activatedAt, bootedAt, last checkpoint). Deriving it also
        // checkpoints it durably at a <=60s cadence (the designed read-path
        // piggyback — a crash loses at most one checkpoint window, never the
        // whole epoch). Sealed/pending rows are untouched.
        ...(cycle.status === "active" && cycle.activated_at !== null
          ? { activeMs: this.deriveAndCheckpointActiveMs(cycle, cycle.activated_at) }
          : {}),
        // CR-CRU-165 §S1/§S2 — a recorded plan change rides its cycle.
        ...changeFieldsOf(cycle),
      }),
    );
    const plan: Plan = {
      planId: row.plan_id,
      projectKey: row.project_key,
      cr: row.cr,
      ...(row.title !== null ? { title: row.title } : {}),
      ...(row.orchestrator !== null ? { orchestrator: row.orchestrator } : {}),
      ...(row.wave !== null ? { wave: row.wave } : {}),
      ...(row.track !== null ? { track: row.track } : {}),
      // CR-CRU-024 §S6 — preserve the real terminal status. The prior collapse
      // (`row.status === "closed" ? "closed" : "open"`) mapped ANY non-closed
      // status (including the new "aborted") to "open", which hid aborted plans
      // from the history lens and let the one-open-plan-per-cr rule mis-see
      // them as open. "open"/"closed" behaviour is unchanged.
      status: Store.planStatusOf(row.status),
      cycles,
      ...(row.merge_commit !== null ? { merge: this.planMergeOf(row.plan_id, row.merge_commit, accepted) } : {}),
      ...(row.closed_at !== null ? { closedAt: row.closed_at } : {}),
      // CR-CRU-165 §S2b — an abort's record (absent on unrecorded aborts).
      ...(typeof row.abort_reason === "string" ? { reason: row.abort_reason } : {}),
      ...(typeof row.abort_cause === "string" ? { cause: row.abort_cause as ChangeCause } : {}),
      ...(typeof row.abort_spec_ref === "string" ? { specRef: row.abort_spec_ref } : {}),
      ...(typeof row.late_spec_edits === "number" ? { lateSpecEdits: row.late_spec_edits } : {}),
    };
    // The boundary a closed, merged plan stored when it closed: READ, never
    // derived (the merge commit and close time are its own columns).
    if (plan.status !== "closed" || plan.merge === undefined || plan.closedAt === undefined) {
      return plan;
    }
    const commitBoundary: CommitBoundary = {
      mergeCommit: plan.merge.commit,
      ...(typeof row.boundary_branch === "string" ? { branch: row.boundary_branch } : {}),
      ...(typeof row.boundary_first_commit === "string" ? { firstRunCommit: row.boundary_first_commit } : {}),
      ...(typeof row.boundary_last_commit === "string" ? { lastRunCommit: row.boundary_last_commit } : {}),
      closedAt: plan.closedAt,
    };
    return { ...plan, commitBoundary };
  }

  /**
   * A merged plan's `merge`: its commit, and the reason its closer gave when
   * the CR closed over a pre-merge gate that was not green (absent otherwise).
   * A list read hands in the project's reasons, read once; a single-plan read
   * looks its own up.
   */
  private planMergeOf(
    planId: number,
    commit: string,
    accepted?: ReadonlyMap<number, string>,
  ): PlanMerge {
    const reason =
      accepted !== undefined
        ? accepted.get(planId)
        : this.db
            .query<{ reason: string }, [number]>(
              `SELECT reason FROM plan_gate_acceptances WHERE plan_id = ?`,
            )
            .get(planId)?.reason;
    return { commit, ...(reason !== undefined ? { acceptedFailingGateReason: reason } : {}) };
  }

  onChange(fn: ChangeListener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  /** CR-CRU-004 §S3 — current onChange subscriber count (leak detection). */
  listenerCount(): number {
    return this.listeners.size;
  }

  /**
   * One request's writes as one: `fn` runs in a single write transaction, so
   * they are all stored or none is, and what a page hears of them goes out
   * after the commit, in the order it was made, and never when they roll
   * back. The write lock is taken at the start (`writeTransaction`), so a
   * wait for another process that runs out finds nothing stored, whatever the
   * request goes on to write; and since `fn` is synchronous, the lock is
   * never held across an `await`. A throw from `fn` rolls everything back,
   * the attention anchors a cycle read may have moved included, and is
   * rethrown. Inside another `atomically`, it is a part of that one.
   */
  atomically<T>(fn: () => T): T {
    const outer = this.heldChanges;
    const held: Array<[ChangeKind, string | undefined]> = [];
    const anchors = new Map(this.epochCheckpointAt);
    this.heldChanges = held;
    let answer: T;
    try {
      answer = writeTransaction(this.db, () => {
        const result = fn();
        if (typeof (result as { then?: unknown } | null)?.then === "function") {
          throw new Error("atomically: its work must be synchronous; a promise would outlive the transaction");
        }
        return result;
      })();
    } catch (error) {
      this.heldChanges = outer;
      this.epochCheckpointAt.clear();
      for (const [key, at] of anchors) this.epochCheckpointAt.set(key, at);
      throw error;
    }
    this.heldChanges = outer;
    if (outer !== null) outer.push(...held);
    else for (const [kind, projectKey] of held) this.announce(kind, projectKey);
    return answer;
  }

  private emit(kind: ChangeKind, projectKey?: string): void {
    if (this.heldChanges !== null) {
      this.heldChanges.push([kind, projectKey]);
      return;
    }
    this.announce(kind, projectKey);
  }

  private announce(kind: ChangeKind, projectKey?: string): void {
    for (const listener of this.listeners) {
      listener(kind, projectKey);
    }
  }

  // ── Liveness (§S3 — computed, never stored) ───────────────────────────

  livenessConfig(projectKey: string): LivenessConfig {
    const project = this.getProject(projectKey);
    return { ...DEFAULT_LIVENESS, ...project?.liveness };
  }

  /**
   * The agent's liveness by its silence. `holding` is its entry in
   * `openSessionHolders`, absent when it holds no open session. An agent that
   * is an orchestrator holding an open session (`holdsAsOrchestrator`: by its
   * role or by that session's), as its session is never abandoned for silence,
   * reads `stale` however long it is silent, never `tombstoned`, and is never
   * pruned. Read without it (the sweep of open runs), it goes by silence alone.
   */
  livenessOf(agent: Agent, now: number = Date.now(), holding?: OpenSessionHolding): Liveness {
    const { staleAfterMs, tombstoneAfterMs, pruneAfterMs } = this.livenessConfig(
      agent.projectKey,
    );
    const silence = now - agent.lastSeen;
    const quietOrchestrator = holdsAsOrchestrator(agent.role, holding);
    // An orchestrator by its role is never pruned for silence: it stays
    // registered until it unregisters, and past the prune window it reads
    // tombstoned. Both lazy prune sites (getAgent, listAgents) delete only on
    // "pruned".
    if (silence >= pruneAfterMs && !isOrchestrators({ role: agent.role }) && !quietOrchestrator) {
      return "pruned";
    }
    if (silence >= tombstoneAfterMs) return quietOrchestrator ? "stale" : "tombstoned";
    if (silence >= staleAfterMs) return "stale";
    return "online";
  }

  private static toAgent(row: AgentRow): Agent {
    return {
      agentId: row.agent_id,
      projectKey: row.project_key,
      status: row.status === "busy" ? "busy" : "online",
      message: row.message,
      identity: JSON.parse(row.identity) as AgentIdentity,
      firstSeen: row.first_seen,
      lastSeen: row.last_seen,
      // CR-CRU-044 §S1(d) — absent for historical rows (NULL column), never
      // back-filled or fabricated.
      ...(row.role !== null && row.role !== undefined
        ? { role: row.role as AgentRole }
        : {}),
      // CR-CRU-056 §S1 — absent for unbound / historical rows (NULL column).
      ...(row.bound_cycle_id !== null && row.bound_cycle_id !== undefined
        ? { boundCycleId: row.bound_cycle_id }
        : {}),
      ...Store.outcomeOf(row),
    };
  }

  /** The row's last outcome and its time, both or neither. */
  private static outcomeOf(row: AgentRow): Pick<Agent, "lastOutcome" | "lastOutcomeAt"> {
    return row.last_outcome !== null &&
      row.last_outcome !== undefined &&
      row.last_outcome_at !== null &&
      row.last_outcome_at !== undefined
      ? { lastOutcome: row.last_outcome, lastOutcomeAt: row.last_outcome_at }
      : {};
  }

  // ── CR-CRU-022 §S2–§S4 — the analytics reads ────────────────────────────

  /**
   * CR-CRU-022 §S3 — the declaration journal read back, oldest first (`id`
   * order is append order). The journal's only reader; it never writes.
   */
  listQueueDeclarations(projectKey: string): QueueDeclaration[] {
    return this.db
      .query<
        {
          id: number;
          cr: string;
          verb: DeclarationVerb;
          change_json: string;
          points: number | null;
          author: string | null;
          at: number;
        },
        [string]
      >(
        `SELECT id, cr, verb, change_json, points, author, at FROM queue_declarations
          WHERE project_key = ? ORDER BY id ASC`,
      )
      .all(projectKey)
      .map((row) => ({
        id: row.id,
        cr: row.cr,
        verb: row.verb,
        change: JSON.parse(row.change_json) as QueueDeclaration["change"],
        ...(row.points !== null ? { points: row.points } : {}),
        ...(row.author !== null ? { author: row.author } : {}),
        at: row.at,
      }));
  }

  /**
   * CR-CRU-022 §S3 — each queued cr's INTERNAL `filed_at` (epoch ms). Never
   * published on the queue read; the burndown derives a release's start from
   * it server-side.
   */
  queueFiledAt(projectKey: string): Map<string, number> {
    const rows = this.db
      .query<{ cr: string; filed_at: number }, [string]>(
        `SELECT cr, filed_at FROM queue_entries WHERE project_key = ?`,
      )
      .all(projectKey);
    return new Map(rows.map((row) => [row.cr, row.filed_at]));
  }

  /**
   * CR-CRU-022 §S2 / DN-crucible-analytics §3 — `exec(c)` per cycle: Σ
   * `duration_ms` of every cycle-linked test and compile run. No tier filter,
   * so a BDD e2e run bound to the cycle counts, as §3's 2026-09-24 amendment
   * rules.
   */
  cycleExecMs(projectKey: string): Map<number, number> {
    const rows = this.db
      .query<{ cycle_id: number; exec_ms: number }, [string]>(
        `SELECT cycle_id, SUM(COALESCE(duration_ms, 0)) AS exec_ms FROM events
          WHERE project_key = ? AND cycle_id IS NOT NULL AND kind IN ('test', 'compile')
          GROUP BY cycle_id`,
      )
      .all(projectKey);
    return new Map(rows.map((row) => [row.cycle_id, row.exec_ms]));
  }
}

/**
 * CR-CRU-022 §S1/§S3 — one declaration-journal row as the analytics read it
 * back: the cr, the verb that moved scope, the `{field: {from, to}}` change,
 * the points the row declared (absent when it declared none), its author (the
 * registered caller; absent on an unattributed store write) and `at` (epoch ms).
 */
/**
 * A delivered release label's CRs as the board derives them
 * (`Store.derivedReleaseCrs`): what it shipped, and the assigned CRs that were
 * superseded or voided instead.
 */
export interface DerivedReleaseCrs {
  crs: string[];
  superseded: string[];
  void: string[];
  assigned: string[];
}

export interface QueueDeclaration {
  id: number;
  cr: string;
  verb: DeclarationVerb;
  change: Record<string, { from: unknown; to: unknown }>;
  points?: number;
  author?: string;
  at: number;
}
