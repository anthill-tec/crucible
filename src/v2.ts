// CR-CRU-004 §S1+§S5 — clean v2 API surface: orientation, health parity,
// project rollups (PRD §4.2), agent lifecycle verbs (PRD §4.3). Every write
// response carries `changed: true|false` (§S5). Shares the ONE store instance
// with the v1 shim — src/server.ts wires handleV2 into its dispatcher.
import { codecs, isRecordStreamCodec, parseRunBody, parseStreamBody, viewCodecs } from "./codecs/index.ts";
import type { Codec, IngestWarning } from "./codecs/index.ts";
import { parseCompile } from "./codecs/compile.ts";
import type { CompileGuards } from "./codecs/compile.ts";
import { parseNextestList } from "./codecs/nextest.ts";
import type { CompileReport } from "./codecs/compile.ts";
import { resolveLimit } from "./limits.ts";
import { resolveTimeZone } from "./time-zone.ts";
import { burndown, forecast, planChanges, seededRandom, velocity } from "./analytics.ts";
import { ACTIVITY_GROUPINGS, activityRead, scopeCrs } from "./activity.ts";
import type { ActivityEntry, ActivityGrouping, ActivityScope } from "./activity.ts";
import { IN_FLIGHT, resolveNext } from "./next.ts";
import { releaseGateRecord, releaseGateRuns } from "./release-gate.ts";
import type { ReleaseGateRun } from "./release-gate.ts";
import {
  authHints,
  hints,
  cycleHints,
  identityHints,
  laneHints,
  milestoneHints,
  planChangeHints,
  projectDeleteHints,
  projectMetadataHints,
  goalHints,
  roadmapHints,
  orchestratorEventHints,
  messageHints,
  sessionHints,
  shellOption,
  waveHints,
} from "./hints.ts";
import {
  parseSessionEnd,
  parseSessionSpend,
  parseSessionStart,
  parseSessionState,
  SESSION_TELEMETRY_READ,
} from "./agent-sessions.ts";
import type { SessionFilter } from "./agent-sessions.ts";
import { parseOrchestratorEvent, parseSandeshMessage } from "./interactions.ts";
import type { OrchestratorEventFilter, TimeWindow } from "./interactions.ts";
import { got } from "./report-fields.ts";
import { resolvePrices } from "./prices.ts";
import { isBudget, queueSpend } from "./wave-budgets.ts";
import { parseGoalWrite } from "./goals.ts";
import { parseQuotaReport } from "./plan-quota.ts";
import { TIMELINE_MOST_MS, scopedCrs, statusReadingOf, timelineRead } from "./timeline.ts";
import type { TimelineData, TimelineScope } from "./timeline.ts";
import {
  compareContainers,
  compareVersionLabels,
  declaredTracks,
  gateDecisionRunKey,
  invalidSuiteTreeNode,
  normalizeTrack,
  QueueWaveOverflowError,
  reservedMilestoneTypeConflict,
  Store,
  STORY_POINT_SCALE,
  TRACK_LANE_RULE,
  UnmatchedRepairError,
  UUID_RE,
  WAVE_SEQ_STRIDE,
  waveNumber,
  waveOverflowMessage,
  waveSeqBase,
} from "./store.ts";
import { AGENT_ROLES, IDENTITY_SOURCES, isDeadCr } from "./types.ts";
import type {
  DerivedReleaseCrs,
  LiveAgent,
  MilestoneDateFilter,
  PlanOpError,
  ProjectPatch,
  QueueEntryInput,
  QueuePlanInput,
  QueueSeqReport,
  RecordEventMeta,
  RunRecord,
  TouchAgentOpts,
} from "./store.ts";
import type {
  AgentIdentity,
  AgentRole,
  ChangeRecord,
  Coverage,
  CrFacts,
  CycleKind,
  CycleStatus,
  GateDecision,
  GateDecisionAction,
  GateMilestoneFields,
  GateScope,
  GateScopeSelection,
  GateSuiteEntry,
  LeakRecord,
  LivenessConfig,
  PackageRef,
  Plan,
  PlanMerge,
  Project,
  QueueEntry,
  QueueLifecycle,
  RunContext,
  RunEvent,
  RunLive,
  RunSchema,
  RunSummary,
  SuiteNode,
  Tier,
} from "./types.ts";

// The runtime's own web classes, captured as this module loads, so every v2
// answer is a native Response even while another library's globals are
// installed (see the matching capture in src/server.ts).
const { Request, Response } = globalThis;

export interface V2Deps {
  version: string;
  /** Builds the exact same payload as GET /api/health (same store instance). */
  healthPayload: () => unknown;
  /** The timeline's data layer; the store's own SQLite one when not given. */
  timeline?: TimelineData;
}

interface V2Body {
  key?: unknown;
  name?: unknown;
  type?: unknown;
  sutRoot?: unknown;
  projectKey?: unknown;
  agentId?: unknown;
  /** CR-CRU-044 §S1 — declared role (required on register). */
  role?: unknown;
  // `cr-plan`'s declarations: the CR's goal, the CRs it corrects, its AC count
  goal?: unknown;
  corrects?: unknown;
  acs?: unknown;
  /** CR-CRU-056 §S1 — optional explicit cycle binding on register. */
  cycleId?: unknown;
  status?: unknown;
  message?: unknown;
  identity?: unknown;
  // §S1 runs endpoints
  codec?: unknown;
  data?: unknown;
  dataPath?: unknown;
  summary?: unknown;
  tree?: unknown;
  coverage?: unknown;
  // CR-CRU-038 §S2b — optional run-level captured raw output.
  raw?: unknown;
  errors?: unknown;
  format?: unknown;
  // §S2 run context (graceful)
  tier?: unknown;
  stack?: unknown;
  // the framework the run ran under, stored beside its stack
  framework?: unknown;
  context?: unknown;
  // the exit code of the runner that produced a run ingest
  runnerExit?: unknown;
  // outbound connection leaks caught by a hermetic run's tripwire
  leaks?: unknown;
  // the linter a compile post names, which makes it a lint record
  lint?: unknown;
  // the project-relative path a compile post's report was checked from
  source?: unknown;
  // CR-CRU-011 §S0 — cycle-plan routes
  cr?: unknown;
  // CR-CRU-021 §S6.11 — optional CR title captured at plan filing
  title?: unknown;
  // CR-CRU-021 §S6 re-baseline (cycle 19) — optional orchestrator identity
  orchestrator?: unknown;
  wave?: unknown;
  track?: unknown;
  cycles?: unknown;
  label?: unknown;
  kind?: unknown;
  merge?: unknown;
  // A plan close's count of the spec's edits after the CR's branch was cut.
  lateSpecEdits?: unknown;
  // CR-CRU-013 §S1 (gate object) + §S4b/§S4c (milestone commit)
  gate?: unknown;
  // CR-CRU-162 §G4 — the gate decision a POST /api/v2/gate-decisions records.
  decision?: unknown;
  // CR-CRU-073 §S1 — optional top-level release version the gate gated.
  version?: unknown;
  commit?: unknown;
  // CR-CRU-080 §S4 — a release milestone's provenance, computed by the
  // ceremony: the tag's commit date (epoch seconds) and the CR ids it shipped.
  releasedAt?: unknown;
  // A `cr-merged` milestone recorded from its merge: the merge's committer
  // date (epoch seconds), which makes the post a lost-landing recovery.
  mergedAt?: unknown;
  crs?: unknown;
  // `wave-sequence`: the wave's budget in US dollars, or null to withdraw it.
  budget?: unknown;
  // CR-CRU-084 §S1 — the packages that release delivered, declared by the
  // ceremony (registry + name + version per artifact).
  packages?: unknown;
  // CR-CRU-081 §S3 — the opt-in that lets a re-post CORRECT an already-held
  // release's provenance instead of replaying it.
  repairProvenance?: unknown;
  // A `pre-merge-gate` milestone's verdict, counts and failing tests, and a
  // `cr-merged` milestone's reason for closing over a gate that was not green.
  outcome?: unknown;
  passed?: unknown;
  failed?: unknown;
  failingTests?: unknown;
  scope?: unknown;
  suites?: unknown;
  scopeSelection?: unknown;
  wouldScope?: unknown;
  acceptedFailingGateReason?: unknown;
  // A `release-gate` milestone's snapshot of its gate run.
  releaseGate?: unknown;
  // CR-CRU-008 §S4 — silent unregister + guarded run deletion
  silent?: unknown;
  userApproved?: unknown;
  // CR-CRU-017 §S1 — the OPEN run this ingest closes (optional: no runId is
  // the unchanged single-shot path).
  runId?: unknown;
  // CR-CRU-200 §S2 — the UTF-8 byte offset a stream batch starts at.
  from?: unknown;
  // CR-CRU-014 §S1 — the queue full-replace payload.
  entries?: unknown;
  // CR-CRU-091 §S8 — the roadmap-registration verb bodies. `cr`, `title`,
  // `wave`, `track`, `label` and `crs` are already declared above; these are
  // the four fields only the new routes read.
  release?: unknown;
  targetAt?: unknown;
  /** CR-CRU-130 §S1 — when the milestone was MET, epoch seconds. */
  deliveredAt?: unknown;
  by?: unknown;
  reason?: unknown;
  // CR-CRU-106 §S1 — `cr-depends`' whole payload: the complete dependency
  // set. `cr` is already declared above.
  dependsOn?: unknown;
  /** CR-CRU-022 §S1 — `cr-plan --points`: story points on the Fibonacci scale. */
  points?: unknown;
  /** A run start's own count of the tests it is about to run. */
  total?: unknown;
}

// §S3 — all help[] wording lives in src/hints.ts (one reviewable module).

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json;charset=utf-8" },
  });
}

// ── §S2 (CR-CRU-005) — the shared response gate ─────────────────────────────
//
// CR-CRU-132 §S1 (2026-09-14) DELETED the server's TOON rendering: the
// content-negotiation branch, its 64 KB truncation helper, the JSON-variant
// pointer, the byte ceiling and the `src/toon.ts` adapter are all gone.
// Measured before the deletion: no client and nothing in `public/` ever
// negotiated the alternative encoding — only the tests that asserted it
// existed did.

/**
 * §S2 — the shared response gate every v2 GET routes through: JSON, always,
 * exactly as every write already answered. A GET still carrying the retired
 * `?fmt=toon` parameter, or an Accept header naming the retired media type,
 * is INERT rather than refused — it gets this same JSON body, which was
 * always the untruncated variant and is now the only one. `?fmt=json` keeps
 * working for callers who wrote it down.
 *
 * `req` and `url` are DELIBERATELY RETAINED though nothing reads them today:
 * every one of the 16 call sites keeps one uniform shape, and the next
 * negotiation-shaped concern (or anything else that must look at the request
 * or its query string before a body goes out) has one obvious place to read
 * them from. This is not forgotten cleanup — dropping them would mean editing
 * all 16 call sites for no behavioural gain, and it is precisely this
 * signature's sameness that makes "no payload moved" trivially checkable.
 */
function reply(_req: Request, _url: URL, payload: Record<string, unknown>, status = 200): Response {
  return json(payload, status);
}

function fail(status: number, error: string, extra?: Record<string, unknown>): Response {
  return json({ ok: false, error, ...extra }, status);
}

async function readBody(req: Request): Promise<V2Body | null> {
  try {
    const parsed: unknown = await req.json();
    if (typeof parsed !== "object" || parsed === null) return null;
    return parsed as V2Body;
  } catch {
    return null;
  }
}

/**
 * The largest ingest body the server reads, in bytes: `ingest_body_bytes`,
 * resolved from the server's own `crucible.toml` at the point of use. Read per
 * request, not cached, so an operator's edit holds on the next ingest without a
 * restart.
 */
function ingestBodyBytes(): number {
  return resolveLimit("ingest_body_bytes");
}

/**
 * The body of an ingest route — `/runs`, `/runs/parsed`, `/runs/compile` —
 * read under `ingest_body_bytes`, resolved live on every request. A body past
 * it, known by its `Content-Length` or counted as it is read when it arrives
 * with none, is read to its end and discarded: answering before the client
 * finishes writing would leave it writing into a socket the board has closed,
 * and it would see a broken pipe instead of this refusal. The refusal is a
 * JSON 413 naming the limit and its value. A body within it parses exactly as
 * `readBody` parses any other.
 */
async function readIngestBody(req: Request): Promise<V2Body | null | Response> {
  const limit = ingestBodyBytes();
  const refusal = (): Response =>
    fail(413, `request body exceeds ingest_body_bytes (${limit} bytes)`);
  if (req.body === null) return readBody(req);
  const reader = req.body.getReader();
  const declared = Number(req.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(declared) && declared > limit) {
    await drain(reader);
    return refusal();
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      chunks.length = 0;
      await drain(reader);
      return refusal();
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return readBody(new Request(req.url, { method: "POST", body }));
}

/** Read a body stream to its end, keeping nothing. */
async function drain(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
  for (;;) {
    const { done } = await reader.read();
    if (done) return;
  }
}

/**
 * §S1 — projectKey validation: UUID shape (400) then existence (404 + help).
 * CR-CRU-012 §S1b — an ARCHIVED project also 404s (help[] names the archived
 * state); the rejected call must never mutate, so registration/ingest can
 * never resurrect an archived project.
 */
function requireProject(store: Store, key: unknown): { key: string } | { fail: Response } {
  if (typeof key !== "string" || !UUID_RE.test(key)) {
    return { fail: fail(400, "projectKey must be a UUID", { help: hints.unknownProject }) };
  }
  if (store.getProject(key) === null) {
    return { fail: fail(404, `unknown project: ${key}`, { help: hints.unknownProject }) };
  }
  if (store.isArchived(key)) {
    return { fail: fail(404, `project is archived: ${key}`, { help: hints.archivedProject }) };
  }
  return { key };
}

/**
 * CR-CRU-056 §S2b/§S3b — the single caller-auth seam. Every mutating
 * workflow verb and every ingest surface routes its posted `agentId` through
 * here: the caller must be a LIVE registered agent (lazy-prune semantics —
 * a row past its prune window, or one removed by unregister, is absent).
 * Returns the authenticated agentId, or the shared 409 refusal (ok:false,
 * state-derived help[] naming registration as the next step) — the caller
 * returns it BEFORE mutating or storing anything.
 */
function requireRegisteredCaller(
  store: Store,
  projectKey: string,
  body: V2Body,
): { agentId: string } | { fail: Response } {
  const agentId =
    typeof body.agentId === "string" && body.agentId.length > 0 ? body.agentId : undefined;
  if (agentId !== undefined && store.hasAgent(projectKey, agentId)) {
    return { agentId };
  }
  const error =
    agentId === undefined
      ? "a registered caller is required — this request carried no agentId"
      : `agent ${agentId} is not registered with this project — refused`;
  return { fail: fail(409, error, { help: authHints.unregisteredCaller(agentId) }) };
}

/**
 * CR-CRU-022 §S1 — the AUTHOR every HTTP route writes on a declaration-journal
 * row: the caller `requireRegisteredCaller` / `requireOrchestrator` already
 * authenticated, and nothing else. The store accepts a missing author only
 * because a direct store write has no caller; a ROUTE never passes one, and
 * this seam refuses to hand an empty identity to the journal rather than let
 * an unauthored row through.
 */
function declarationAuthor(caller: { agentId: string }): string {
  if (caller.agentId.length === 0) {
    throw new Error("declaration journal: a route must journal its registered caller as author");
  }
  return caller.agentId;
}

// CR-CRU-091 §S3 — the role roadmap registration requires. There is no
// MAINLINE role in AGENT_ROLES and a track orchestrator registers as
// ORCHESTRATOR exactly as the mainline one does, so this gate stops
// RED/GREEN/FIX/VERIFY/report and unregistered callers, and that is the whole
// of its reach. "Only mainline re-plans the roadmap" stays a workflow
// convention; enforcing it needs a new stored role and is a separate CR.
const ROADMAP_ROLE: AgentRole = "ORCHESTRATOR";

/**
 * §S6 — what an orchestrator-only route calls its own work in a refusal: the
 * error's subject and the help[] naming its verbs. The roadmap wording is the
 * default, so every roadmap route's refusal is unchanged.
 */
type OrchestratorRefusal = {
  work: string;
  help: (agentId: string, role: string | undefined, required: string) => string[];
};

const ROADMAP_REFUSAL: OrchestratorRefusal = {
  work: "roadmap registration",
  help: roadmapHints.notOrchestrator,
};

const PROJECT_METADATA_REFUSAL: OrchestratorRefusal = {
  work: "a project metadata write",
  help: projectMetadataHints.notOrchestrator,
};

/** A goal's registration, change and withdrawal are orchestrator work. */
const GOAL_REFUSAL: OrchestratorRefusal = {
  work: "a goal's registration, change or withdrawal",
  help: goalHints.notOrchestrator,
};

/** CR-CRU-165 §S1/§S2 — a plan change is orchestrator work. */
const PLAN_CHANGE_REFUSAL: OrchestratorRefusal = {
  work: "a plan change (cycle-skip, insert-before, rename, non-fix append)",
  help: planChangeHints.notOrchestrator,
};

/** CR-CRU-165 §S1 — the two causes a recorded plan change can name. */
const CHANGE_CAUSES: ReadonlySet<string> = new Set(["spec-design", "gap-analysis"]);

/**
 * CR-CRU-165 §S1/§S2/§S2b — the warning every recorded plan change and
 * every abort carries. Structured like `QueueWarning`: `message` is the line
 * the clients print.
 */
const PROCESS_FAILURE_WARNING = {
  code: "process-failure",
  message:
    "this change to a filed plan records a process failure: a spec that changes mid-implementation " +
    "shows that the spec's design or its gap analysis fell short — it is counted for the retrospective",
} as const;

/**
 * CR-CRU-165 §S1/§S2/§S2b — read `reason`, `cause` and `specRef` off a
 * body. Every refusal names the rule and the field, and is a 400 with the
 * record's help[]; nothing is read for the write before it passes.
 */
function parseChangeRecord(
  body: V2Body,
  change: string,
  rule: string = "a plan grows only by FIX cycles; any other change needs reason, cause and specRef",
  help: string[] = planChangeHints.recordRequired,
): ChangeRecord | { fail: Response } {
  const { reason, cause, specRef } = body as { reason?: unknown; cause?: unknown; specRef?: unknown };
  const missing = [
    ...(typeof reason === "string" && reason.trim().length > 0 ? [] : ["reason"]),
    ...(cause === undefined ? ["cause"] : []),
    ...(typeof specRef === "string" && specRef.trim().length > 0 ? [] : ["specRef"]),
  ];
  if (missing.length > 0) {
    return {
      fail: fail(
        400,
        `${change} must be recorded: missing ${missing.join(", ")} — ${rule}`,
        { help },
      ),
    };
  }
  if (typeof cause !== "string" || !CHANGE_CAUSES.has(cause)) {
    return {
      fail: fail(400, `invalid cause: ${JSON.stringify(cause)} (expected spec-design | gap-analysis)`, {
        help: planChangeHints.invalidCause,
      }),
    };
  }
  return {
    reason: reason as string,
    cause: cause as ChangeRecord["cause"],
    specRef: specRef as string,
  };
}

/**
 * CR-CRU-165 §S1/§S2 — the gate every plan change passes: an ORCHESTRATOR
 * caller (409 otherwise, before anything is read for the write), then a
 * complete record (400 naming the rule).
 */
function requirePlanChange(
  store: Store,
  projectKey: string,
  body: V2Body,
  change: string,
): ChangeRecord | { fail: Response } {
  const caller = requireOrchestrator(store, projectKey, body, PLAN_CHANGE_REFUSAL);
  if ("fail" in caller) return caller;
  return parseChangeRecord(body, change);
}

/** CR-CRU-165 §S2 — the help[] matching a store's plan-change refusal. */
function planChangeHelp(planId: number, cycle: PlanOpError): string[] | undefined {
  switch (cycle.code) {
    case "change-record-required":
      return planChangeHints.recordRequired;
    case "verify-not-done":
      return planChangeHints.verifyNotDone;
    case "run-filed":
      return planChangeHints.runFiled(cycle.cycleRef!);
    case "last-unskipped":
      return planChangeHints.lastUnskipped(planId);
    default:
      return undefined;
  }
}

/**
 * CR-CRU-091 §S3 — the caller-auth seam, plus the role the five roadmap verbs
 * require. `requireRegisteredCaller` first (its 409 and its state-derived
 * help[] are unchanged), then the stored `Agent.role`.
 *
 * A row carrying NO role is REFUSED, never assumed: pre-CR-044 rows carry
 * none and a role is never fabricated (the `role` doc on `Agent` in
 * `src/types.ts`), so treating an
 * absent declaration as an orchestrator would hand the roadmap to whatever
 * registered before roles existed. Both refusals return BEFORE anything is
 * read for the write, so nothing is stored on either.
 */
function requireOrchestrator(
  store: Store,
  projectKey: string,
  body: V2Body,
  refusal: OrchestratorRefusal = ROADMAP_REFUSAL,
): { agentId: string } | { fail: Response } {
  const caller = requireRegisteredCaller(store, projectKey, body);
  if ("fail" in caller) return caller;
  const role = store.getAgent(projectKey, caller.agentId)?.role;
  if (role === ROADMAP_ROLE) return caller;
  const found = role === undefined ? "no declared role" : `role ${role}`;
  return {
    fail: fail(
      409,
      `agent ${caller.agentId} carries ${found} — ${refusal.work} requires ${ROADMAP_ROLE}`,
      { help: refusal.help(caller.agentId, role, ROADMAP_ROLE) },
    ),
  };
}

function handleOrientation(store: Store, deps: V2Deps, req: Request, url: URL): Response {
  return reply(req, url, {
    ok: true,
    service: "crucible",
    version: deps.version,
    projects: store.listProjects(),
    help: hints.orientation,
  });
}

async function handleProjectCreate(store: Store, req: Request): Promise<Response> {
  const body = await readBody(req);
  if (body === null) return fail(400, "malformed JSON body");

  let key: string;
  if (body.key !== undefined) {
    if (typeof body.key !== "string" || !UUID_RE.test(body.key)) {
      return fail(400, "key must be a UUID");
    }
    key = body.key;
    const existing = store.getProject(key);
    if (existing !== null) {
      // §S1 — duplicate key → 200 {ok:true, changed:false} (NOT 400, unlike the shim).
      return json({ ok: true, changed: false, project: existing });
    }
  } else {
    key = Bun.randomUUIDv7();
  }

  if (typeof body.name !== "string" || body.name.length === 0) {
    return fail(400, "name is required");
  }
  const type: Project["type"] = body.type === "frontend" ? "frontend" : "backend";
  const sutRoot = typeof body.sutRoot === "string" ? body.sutRoot : "";
  const project = store.addProject({ key, name: body.name, type, sutRoot });
  return json({ ok: true, changed: true, project });
}

/**
 * CR-CRU-007 §S5.1 — the system-wide project-inactive timeout (ms).
 *
 * CR-CRU-131 §S1 — resolved from the server's own `crucible.toml` at the point
 * of use rather than from `DEFAULT_PROJECT_INACTIVE_MS`, a literal no operator
 * could reach. Read per request, not cached, so widening the window re-decides
 * the next read without a restart.
 */
function projectInactiveMs(): number {
  return resolveLimit("project_inactive_ms");
}

/**
 * PRD §4.2 — project rollups.
 * CR-CRU-012 §S1b — the default listing excludes archived projects;
 * `?archived=true` is the manager-only view listing ONLY archived ones.
 */
function handleProjectsList(store: Store, req: Request, url: URL): Response {
  const archived = url.searchParams.get("archived") === "true";
  const inactiveMs = projectInactiveMs();
  const now = Date.now();
  const projects = store.listProjects(archived).map((project) => {
    const agents = store.listAgents(project.key);
    // Bounded reads, never the project's whole event history: the newest
    // feed row (activity), the newest test run or compile result (the last
    // event shown), and each UTC day's newest coverage-bearing run.
    const last = store.newestEvent(project.key);
    const lastRun = store.newestRun(project.key);
    // The status line reads as if lint records did not exist, so the rollup
    // also carries the newest run that is not a lint record.
    const lastRunNotLint = lastRun?.lint !== undefined ? store.newestRun(project.key, true) : lastRun;
    const coverageDays = store.listCoverageDays(project.key);
    // §S4 (CR-CRU-001) discards coverage on failed runs, so any stored
    // coverage belongs to a green run — newest one wins.
    const greenCovered = coverageDays[0];
    // CR-CRU-033 §S2 (DN-crucible-coverage-trend.md §6) — date-keyed
    // coverage-trend series: a MERGE, per UTC day, of the DURABLE rollup
    // buckets (old days that survived retention pruning) PLUS the
    // within-retention coverage-bearing events (recent days). Legacy
    // wave-keyed rollup buckets (non-`YYYY-MM-DD`) contribute nothing; a
    // day present in both halves yields ONE point with the LIVE value
    // (last-of-day event) winning over the rollup's older value. Failing
    // runs never contribute: recordTestEvent discards coverage on failed
    // runs (§S4), so no rollup lastCoverage — and no live coverage — can
    // come from one.
    const byDay = new Map<string, number>();
    // Rollup day-points (durable): only YYYY-MM-DD buckets carrying coverage.
    for (const r of store.listRollups(project.key)) {
      if (r.lastCoverage !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(r.bucket)) {
        byDay.set(r.bucket, r.lastCoverage.lines.percent);
      }
    }
    // Live day-points (within retention): each UTC day's last-of-day
    // coverage-bearing run (`coverageDays` holds exactly one per day); live
    // overwrites any rollup.
    for (const e of coverageDays) {
      byDay.set(new Date(e.timestamp).toISOString().slice(0, 10), e.coverage.lines.percent);
    }
    const coverageTrend = Array.from(byDay.entries())
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([day, percent]) => ({ day, percent }));
    // §S5.1 (CR-CRU-007) activity rule (user-locked round 13): active while
    // ≥1 live (online/stale) agent; with none left, inactive once
    // now − lastActivity EXCEEDS the timeout. lastActivity = max(last event
    // timestamp, agents' last-seen).
    const lastActivity = Math.max(
      last?.timestamp ?? 0,
      ...agents.map((a) => a.lastSeen),
      0,
    );
    // Age is second-floored: `lastActivity` and `now` come from different
    // Date.now() calls, and sub-second scheduling jitter must never flip a
    // project sitting exactly AT its timeout — only EXCEEDING it flips.
    // Any live (online/stale) agent's last-seen feeds lastActivity above,
    // so liveness keeps a project active throughout the grace window.
    const ageMs = Math.floor((now - lastActivity) / 1000) * 1000;
    const active = ageMs <= inactiveMs;
    return {
      ...project,
      agentsOnline: agents.filter((a) => a.liveness !== "tombstoned").length,
      agentsTotal: agents.length,
      // §S0 (CR-CRU-006) — same flattened brief shape as the events list.
      lastEvent: lastRun !== undefined ? eventBrief(lastRun) : null,
      lastEventNotLint: lastRunNotLint !== undefined ? eventBrief(lastRunNotLint) : null,
      latestGreenCoverage: greenCovered?.coverage ?? null,
      // CR-CRU-007 integration AC (§nav table) — the id of that SAME green
      // coverage event, so the client's coverage meter can open its drill-in.
      // Key ABSENT (not null) when no green-coverage run exists.
      ...(greenCovered !== undefined ? { latestCoverageEventId: greenCovered.id } : {}),
      // CR-CRU-033 §S2 (DN §6) — date-keyed coverage-trend series
      // ({ day, percent }[], oldest→newest) merged from durable day-rollups
      // + within-retention coverage-bearing events (live wins on same-day
      // overlap). Key ABSENT (not null/empty) when no day carries coverage
      // — mirrors the latestCoverageEventId convention above.
      ...(coverageTrend.length > 0 ? { coverageTrend } : {}),
      // §S5.1 (CR-CRU-007) — additive activity fields.
      active,
      lastActivity,
    };
  });
  // §S5.1 ordering — most-recently-active first, inactive last.
  projects.sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    return b.lastActivity - a.lastActivity;
  });
  return reply(req, url, { ok: true, projects });
}

/**
 * §S1 — register and heartbeat share these semantics (upsert via touchAgent),
 * differing in ONE respect: CR-CRU-044 §S1(a) makes `role` REQUIRED on
 * register (`requireRole`) but leaves it optional on heartbeat, which stays
 * the idle-time liveness ping hints.ts documents — never a re-declaration of
 * something the agent already declared when it registered.
 */
/**
 * CR-CRU-056 §S1 — validate an explicit register-time cycle binding against
 * stored plan state BEFORE any agent write. The binding is legal only when
 * the cycle exists in THIS project's plans, its plan is OPEN, and the cycle
 * is ACTIVE. Every refusal is a 409 definitive error naming the ACTUAL state
 * found (unknown / closed-plan / pending / done…), with state-derived help[]
 * (CR-CRU-024 help-quality convention). Returns `{}` on the happy path.
 */
function validateCycleBinding(
  store: Store,
  projectKey: string,
  cycleId: number,
): { fail?: Response } {
  const found = store.findCycle(projectKey, cycleId);
  if (found === null) {
    const summary = store.openPlanCycleSummary(projectKey);
    const help =
      summary !== null
        ? cycleHints.unknownCycle(summary.cr, summary.cycleIds)
        : hints.unknownCycleNoPlan;
    return {
      fail: fail(409, `unknown cycleId: ${cycleId} — no such cycle in this project's plans`, {
        help,
      }),
    };
  }
  const plan = store.listPlans(projectKey).find((p) => p.planId === found.planId);
  if (plan !== undefined && plan.status !== "open") {
    return {
      fail: fail(
        409,
        `cycle ${cycleId} belongs to plan ${plan.cr} (id ${plan.planId}), which is ${plan.status} — bindings require an OPEN plan`,
        { help: cycleHints.bindClosedPlan(plan.cr, plan.planId, plan.status) },
      ),
    };
  }
  if (found.status !== "active") {
    const help =
      found.status === "pending"
        ? cycleHints.bindPendingCycle(cycleId, found.planId)
        : cycleHints.bindTerminalCycle(cycleId, found.status);
    return {
      fail: fail(
        409,
        `cycle ${cycleId} is ${found.status} — bindings require an ACTIVE cycle`,
        { help },
      ),
    };
  }
  return {};
}

/** CR-CRU-056 §S2 — the roles that MUST register bound (ORCHESTRATOR/report are exempt). */
const TDD_ROLES: ReadonlySet<string> = new Set(["RED", "GREEN", "FIX", "VERIFY"]);

/**
 * CR-CRU-056 §S2 — every ACTIVE cycle across the project's OPEN plans, so an
 * unbound-registration refusal can name the concrete binding(s) available.
 */
function activeCycleIds(store: Store, projectKey: string): number[] {
  return store
    .listPlans(projectKey)
    .filter((plan) => plan.status === "open")
    .flatMap((plan) => plan.cycles.filter((c) => c.status === "active").map((c) => c.id));
}

async function handleAgentTouch(
  store: Store,
  req: Request,
  requireRole: boolean,
): Promise<Response> {
  const body = await readBody(req);
  if (body === null) return fail(400, "malformed JSON body");
  const pk = requireProject(store, body.projectKey);
  if ("fail" in pk) return pk.fail;
  const agentId = body.agentId;
  if (typeof agentId !== "string" || agentId.length === 0) {
    return fail(400, "agentId is required");
  }
  // CR-CRU-044 §S1(b) — validated at the ROUTE boundary, before any write, so
  // a rejected registration never leaves a partial agent row behind.
  const role = body.role;
  const roleValid = typeof role === "string" && (AGENT_ROLES as readonly string[]).includes(role);
  if (requireRole && !roleValid) {
    return fail(
      400,
      `role is required and must be one of ${AGENT_ROLES.join(" | ")} (got ${
        role === undefined ? "no role field" : JSON.stringify(role)
      })`,
      { help: hints.roleRequired },
    );
  }
  // CR-CRU-056 §S2 — TDD roles MUST register bound: a RED/GREEN/FIX/VERIFY
  // registration with no `cycleId` is refused at the ROUTE boundary, before
  // any write (an implementation agent with no workflow home). The refusal
  // help is STATE-derived: it names this project's actual ACTIVE cycle id(s)
  // when any exist. ORCHESTRATOR/report stay exempt; the heartbeat path
  // (`requireRole === false`) is untouched.
  if (
    requireRole &&
    typeof role === "string" &&
    TDD_ROLES.has(role) &&
    body.cycleId === undefined
  ) {
    return fail(
      409,
      `role ${role} requires a cycle binding — register with --cycle <cycleId>`,
      { help: cycleHints.unboundTddRole(role, activeCycleIds(store, pk.key)) },
    );
  }

  // CR-CRU-059 §S1 — `identity.source` is validated at the SAME route boundary
  // as `role`, before any write, on BOTH paths (register AND heartbeat — they
  // share this seam): a DECLARED value outside IDENTITY_SOURCES is refused with
  // a 409 and nothing is stored, so a rejected heartbeat never clobbers the
  // previously stored value. An ABSENT source stays legal — this rejects wrong
  // values, it does not make the field required. `displayName`/`repoPath` are
  // untouched by the check.
  const identity =
    typeof body.identity === "object" && body.identity !== null
      ? (body.identity as Record<string, unknown>)
      : undefined;
  if (identity !== undefined && identity.source !== undefined) {
    const source = identity.source;
    if (typeof source !== "string" || !(IDENTITY_SOURCES as readonly string[]).includes(source)) {
      return fail(
        409,
        `identity.source must be one of ${IDENTITY_SOURCES.join(" | ")} (got ${JSON.stringify(source)})`,
        { help: identityHints.invalidSource(source, IDENTITY_SOURCES) },
      );
    }
  }

  const opts: TouchAgentOpts = {};
  if (body.status === "busy" || body.status === "online") {
    opts.status = body.status;
  }
  if (typeof body.message === "string") {
    opts.message = body.message;
  }
  if (identity !== undefined) {
    opts.identity = identity as AgentIdentity;
  }
  // CR-CRU-044 §S1(c) — only a declared role is passed through; omitting the
  // option is what makes the store PRESERVE the stored value.
  if (roleValid) {
    opts.role = role as AgentRole;
  }
  // CR-CRU-056 §S1 — an explicit cycle binding is VALIDATED before any write:
  // a refused binding returns 409 with no agent row created and no stored
  // binding mutated. Omitting the field entirely leaves a stored binding
  // untouched (the touch-never-blanks contract) — the heartbeat path flows
  // through here unchanged.
  if (body.cycleId !== undefined) {
    if (typeof body.cycleId !== "number" || !Number.isInteger(body.cycleId)) {
      return fail(400, `cycleId must be an integer cycle id (got ${JSON.stringify(body.cycleId)})`);
    }
    const binding = validateCycleBinding(store, pk.key, body.cycleId);
    if (binding.fail !== undefined) return binding.fail;
    opts.boundCycleId = body.cycleId;
  }
  // The touch and the registration it may be are stored as one, or not at all.
  const existed = store.atomically(() => {
    const held = store.hasAgent(pk.key, agentId);
    store.touchAgent(pk.key, agentId, opts);
    // A REAL registration (row created) appends a lifecycle event; a heartbeat
    // on an existing agent never does. The journal entry carries the DECLARED
    // role (the very value just validated at this boundary), so a finished
    // agent's registration stays classifiable after its row is deleted.
    if (!held) {
      // And the cycle binding validated above, so an agent that registers bound is attributable from its registration
      // alone — before any run, and after its row is pruned for silence.
      store.recordLifecycleEvent(
        pk.key,
        agentId,
        "registered",
        undefined,
        opts.role,
        opts.boundCycleId,
      );
    }
    return held;
  });
  return json({ ok: true, changed: !existed, help: hints.registered });
}

// ── Agent sessions ─────────────────────────────────────────────────────────
//
// The dispatcher is the caller: no route here needs a registered agent. A
// start's cycle is held to the registration's own rule (`validateCycleBinding`),
// though a role agent may start with no cycle at all.

/**
 * POST /api/v2/sessions/start: a new session, answered by its id. Every fact
 * is checked before anything is stored; the agent's live row is upserted.
 */
async function handleSessionStart(store: Store, req: Request): Promise<Response> {
  const body = await readBody(req);
  if (body === null) return fail(400, "malformed JSON body");
  const pk = requireProject(store, body.projectKey);
  if ("fail" in pk) return pk.fail;
  const parsed = parseSessionStart(body as Record<string, unknown>);
  if (!parsed.ok) return fail(400, parsed.error, { help: sessionHints.startFields });
  const start = parsed.value;
  if (start.cycleId !== undefined) {
    const binding = validateCycleBinding(store, pk.key, start.cycleId);
    if (binding.fail !== undefined) return binding.fail;
    // The binding found the cycle, so its CR resolves.
    const resolved = cycleCr(store, pk.key, start.cycleId, start.cr)!;
    if ("fail" in resolved) return resolved.fail;
    start.cr = resolved.cr;
  }
  const id = store.startAgentSession(pk.key, start);
  return json({ ok: true, changed: true, session: id, help: sessionHints.afterReport(id) }, 201);
}

// ── Plan quota ─────────────────────────────────────────────────────────────
//
// A project's dispatcher reports a provider plan's windows; no registration is
// needed, as for a session. The plans are read board-wide.

/** POST /api/v2/quota: a plan's windows as reported, kept and announced. */
async function handleQuotaReport(store: Store, req: Request): Promise<Response> {
  const body = await readBody(req);
  if (body === null) return fail(400, "malformed JSON body");
  const pk = requireProject(store, body.projectKey);
  if ("fail" in pk) return pk.fail;
  const parsed = parseQuotaReport(body as Record<string, unknown>);
  if (!parsed.ok) return fail(400, parsed.error);
  store.reportQuota(pk.key, parsed.value);
  return json({ ok: true, changed: true }, 201);
}

/** GET /api/v2/quota: every plan the board holds, with its windows and their shares by project. */
function handleQuotaRead(store: Store): Response {
  return json({ ok: true, plans: store.readQuota() });
}

/**
 * The CR of a cycle the project holds: its plan's. A CR given beside the cycle
 * must be that one, else the 409 naming both; null when no plan holds it.
 */
function cycleCr(
  store: Store,
  projectKey: string,
  cycleId: number,
  given: string | undefined,
): { cr: string } | { fail: Response } | null {
  const found = store.findCycle(projectKey, cycleId);
  if (found === null) return null;
  const cr = store.listPlans(projectKey).find((plan) => plan.planId === found.planId)!.cr;
  if (given !== undefined && given !== cr) {
    return {
      fail: fail(409, `cr ${given} is not the CR of cycle ${cycleId}, which is ${cr}`, {
        help: sessionHints.crMismatch(cycleId, cr),
      }),
    };
  }
  return { cr };
}

/**
 * The session a report names: its `session` id, or its `agentId` meaning that
 * agent's open session. Refused with a 404 naming an unknown id, a 409 naming
 * both when the report names a session and an agent that is not its own, or a
 * 409 when the agent holds no open session.
 */
function resolveReportedSession(
  store: Store,
  projectKey: string,
  body: V2Body,
): { sessionId: string } | { fail: Response } {
  const named = (body as Record<string, unknown>).session;
  if (named !== undefined) {
    if (typeof named !== "string" || named.length === 0) {
      return { fail: fail(400, `session must be a session id (got ${got(named)})`, { help: sessionHints.noTarget }) };
    }
    const holder = store.agentSessionHolder(projectKey, named);
    if (holder === null) {
      return { fail: fail(404, `unknown session: ${named}`, { help: sessionHints.unknownSession(named) }) };
    }
    const given = body.agentId;
    if (given !== undefined && given !== holder.agentId) {
      return {
        fail: fail(409, `session ${named} is agent ${holder.agentId}'s, not agent ${got(given)}'s`, {
          help: sessionHints.notTheAgentsSession(named, holder.agentId),
        }),
      };
    }
    return { sessionId: named };
  }
  const agentId = body.agentId;
  if (typeof agentId !== "string" || agentId.length === 0) {
    return { fail: fail(400, "session or agentId is required", { help: sessionHints.noTarget }) };
  }
  const open = store.openAgentSessionId(projectKey, agentId);
  if (open === null) {
    return {
      fail: fail(409, `agent ${agentId} has no open session in this project`, {
        help: sessionHints.noOpenSession(agentId),
      }),
    };
  }
  return { sessionId: open };
}

/** POST /api/v2/sessions/spend: the session's running totals; the latest report wins. */
async function handleSessionSpend(store: Store, req: Request): Promise<Response> {
  const body = await readBody(req);
  if (body === null) return fail(400, "malformed JSON body");
  const pk = requireProject(store, body.projectKey);
  if ("fail" in pk) return pk.fail;
  const spend = parseSessionSpend(body as Record<string, unknown>);
  if (!spend.ok) return fail(400, spend.error, { help: sessionHints.spendFields });
  const target = resolveReportedSession(store, pk.key, body);
  if ("fail" in target) return target.fail;
  const changed = store.atomically(() => store.reportAgentSessionSpend(pk.key, target.sessionId, spend.value));
  return json({ ok: true, changed, session: target.sessionId, help: sessionHints.afterReport(target.sessionId) });
}

/**
 * POST /api/v2/sessions/state: the session's latest state (working, blocked or
 * done) and its message. Done is a state, not an end; an ended session takes
 * no state.
 */
async function handleSessionState(store: Store, req: Request): Promise<Response> {
  const body = await readBody(req);
  if (body === null) return fail(400, "malformed JSON body");
  const pk = requireProject(store, body.projectKey);
  if ("fail" in pk) return pk.fail;
  const report = parseSessionState(body as Record<string, unknown>);
  if (!report.ok) return fail(400, report.error, { help: sessionHints.stateFields });
  const target = resolveReportedSession(store, pk.key, body);
  if ("fail" in target) return target.fail;
  const outcome = store.atomically(() => store.reportAgentSessionState(pk.key, target.sessionId, report.value));
  if (outcome.ended) {
    return fail(409, `session ${target.sessionId} has ended; an ended session takes no state`, {
      help: sessionHints.stateAfterEnd(target.sessionId),
    });
  }
  return json({
    ok: true,
    changed: outcome.changed,
    session: target.sessionId,
    help: sessionHints.afterReport(target.sessionId),
  });
}

/** POST /api/v2/sessions/end: the session's end, final once stored. */
async function handleSessionEnd(store: Store, req: Request): Promise<Response> {
  const body = await readBody(req);
  if (body === null) return fail(400, "malformed JSON body");
  const pk = requireProject(store, body.projectKey);
  if ("fail" in pk) return pk.fail;
  const end = parseSessionEnd(body as Record<string, unknown>);
  if (!end.ok) return fail(400, end.error, { help: sessionHints.endFields });
  const target = resolveReportedSession(store, pk.key, body);
  if ("fail" in target) return target.fail;
  const startedAt = store.getAgentSession(pk.key, target.sessionId)!.startedAt;
  if (end.value.endedAt !== undefined && end.value.endedAt < startedAt) {
    return fail(400, `endedAt ${end.value.endedAt} is before the session's start, ${startedAt}`, {
      help: sessionHints.endFields,
    });
  }
  const { outcome, changed } = store.atomically(() => store.endAgentSession(pk.key, target.sessionId, end.value));
  if (outcome.kind === "differs") {
    return fail(
      409,
      `session ${target.sessionId} has ended already; this end differs in ${outcome.fields.join(", ")}`,
      { help: sessionHints.ended(target.sessionId, outcome.fields) },
    );
  }
  return json({ ok: true, changed, session: target.sessionId, help: sessionHints.afterReport(target.sessionId) });
}

/**
 * GET /api/v2/projects/<key>/sessions?cycleId=&cr=&agentId=: the project's
 * sessions, newest first, the filters combined. An archived project still
 * answers. Given any of the repeatable selections `newestOf=<agentId>`,
 * `ofCycle=<cycleId>` and `ofCr=<cr>`, it answers their union alone: each
 * agent's newest session, each cycle's sessions, and each CR's sessions that
 * name no cycle, each session once.
 */
function handleSessionsList(store: Store, key: string, req: Request, url: URL): Response {
  const missing = requireHeldProject(store, key);
  if (missing !== null) return missing;
  const filter: SessionFilter = {};
  const cycleId = integerParam(url, "cycleId", "cycle id");
  if ("fail" in cycleId) return cycleId.fail;
  if (cycleId.value !== undefined) filter.cycleId = cycleId.value;
  const cr = url.searchParams.get("cr");
  if (cr !== null && cr.length > 0) filter.cr = cr;
  const agentId = url.searchParams.get("agentId");
  if (agentId !== null && agentId.length > 0) filter.agentId = agentId;
  const ofCycle: number[] = [];
  for (const raw of url.searchParams.getAll("ofCycle")) {
    if (!/^-?\d+$/.test(raw)) return fail(400, `ofCycle must be an integer cycle id (got ${JSON.stringify(raw)})`);
    ofCycle.push(Number(raw));
  }
  const nonEmpty = (name: string): string[] => url.searchParams.getAll(name).filter((value) => value.length > 0);
  filter.newestOf = nonEmpty("newestOf");
  filter.ofCycle = ofCycle;
  filter.ofCr = nonEmpty("ofCr");
  const sessions = store.listAgentSessions(key, filter);
  return reply(req, url, { ok: true, sessions, totalCount: sessions.length });
}

/** GET /api/v2/projects/<key>/sessions/<id>: one session; 404 when the project holds no such id. */
function handleSessionGet(store: Store, key: string, sessionId: string, req: Request, url: URL): Response {
  const missing = requireHeldProject(store, key);
  if (missing !== null) return missing;
  const session = store.getAgentSession(key, sessionId);
  if (session === null) {
    return fail(404, `unknown session: ${sessionId}`, { help: sessionHints.unknownSession(sessionId) });
  }
  return reply(req, url, { ok: true, session });
}

/** The most reports one page of a session's telemetry gives. */
const TELEMETRY_PAGE_MAX = 1_000;

/**
 * GET /api/v2/projects/<key>/sessions/<id>/telemetry?before=&limit=: one page
 * of the session's state and spend reports, newest first: those older than
 * the cursor `before` (the newest when it is not given), at most `limit`.
 * Answers `totalCount`, every report the session holds now, and `next`, the
 * cursor of the page after, absent on the last page.
 */
function handleSessionTelemetry(store: Store, key: string, sessionId: string, req: Request, url: URL): Response {
  const missing = requireHeldProject(store, key);
  if (missing !== null) return missing;
  if (store.agentSessionHolder(key, sessionId) === null) {
    return fail(404, `unknown session: ${sessionId}`, { help: sessionHints.unknownSession(sessionId) });
  }
  const asked = pageAsked(url, sessionHints.telemetryPage(sessionId));
  if ("fail" in asked) return asked.fail;
  const page = store.agentSessionTelemetry(key, sessionId, asked.page);
  return reply(req, url, { ok: true, ...page });
}

/** An optional integer query parameter, `what` naming it in a refusal. */
function integerParam(url: URL, name: string, what: string): { value: number | undefined } | { fail: Response } {
  const raw = url.searchParams.get(name);
  if (raw === null) return { value: undefined };
  if (!/^-?\d+$/.test(raw)) {
    return { fail: fail(400, `${name} must be an integer ${what} (got ${JSON.stringify(raw)})`) };
  }
  return { value: Number(raw) };
}

/**
 * The page a paged read asks for: `before`, a cursor a page answered as
 * `next` (the newest when not given), and `limit`, by default the newest
 * hundred and at most a thousand. A malformed cursor is refused with `help`.
 */
function pageAsked(
  url: URL,
  help: string[],
): { page: { before: number | null; limit: number } } | { fail: Response } {
  const rawBefore = url.searchParams.get("before");
  if (rawBefore !== null && !/^\d+$/.test(rawBefore)) {
    return {
      fail: fail(400, `before must be a cursor a page answered as next (got ${JSON.stringify(rawBefore)})`, { help }),
    };
  }
  const rawLimit = Number(url.searchParams.get("limit") ?? "");
  const limit =
    Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, TELEMETRY_PAGE_MAX) : SESSION_TELEMETRY_READ;
  return { page: { before: rawBefore === null ? null : Number(rawBefore), limit } };
}

// ── Orchestrator events ────────────────────────────────────────────────────
//
// A record the orchestrator reports of its own work. Its reporter is the
// caller, needing no registration, as a session's dispatcher needs none.

/**
 * POST /api/v2/orchestrator-events: an event, answered by its id. Every fact
 * is checked before anything is stored; its cycle must be the project's, in
 * any state, and a CR given beside it must be the cycle's.
 */
async function handleOrchestratorEventPost(store: Store, req: Request): Promise<Response> {
  const body = await readBody(req);
  if (body === null) return fail(400, "malformed JSON body");
  const pk = requireProject(store, body.projectKey);
  if ("fail" in pk) return pk.fail;
  const parsed = parseOrchestratorEvent(body as Record<string, unknown>);
  if (!parsed.ok) return fail(400, parsed.error, { help: orchestratorEventHints.fields });
  const report = parsed.value;
  if (report.cycleId !== undefined) {
    const resolved = cycleCr(store, pk.key, report.cycleId, report.cr);
    if (resolved === null) {
      return fail(400, `unknown cycleId: ${report.cycleId} — no such cycle in this project's plans`, {
        help: orchestratorEventHints.fields,
      });
    }
    if ("fail" in resolved) return resolved.fail;
    report.cr = resolved.cr;
  }
  const id = store.recordOrchestratorEvent(pk.key, report);
  return json({ ok: true, changed: true, id, help: orchestratorEventHints.afterRecord }, 201);
}

/**
 * GET /api/v2/projects/<key>/orchestrator-events?cycleId=&cr=&since=&until=&before=&limit=:
 * one page of the project's events, newest first, the filters combined;
 * `totalCount` counts every event they match. An archived project still answers.
 */
function handleOrchestratorEventsRead(store: Store, key: string, req: Request, url: URL): Response {
  const missing = requireHeldProject(store, key);
  if (missing !== null) return missing;
  const filter: OrchestratorEventFilter = {};
  const cycleId = integerParam(url, "cycleId", "cycle id");
  if ("fail" in cycleId) return cycleId.fail;
  if (cycleId.value !== undefined) filter.cycleId = cycleId.value;
  const cr = url.searchParams.get("cr");
  if (cr !== null && cr.length > 0) filter.cr = cr;
  const window = windowAsked(url);
  if ("fail" in window) return window.fail;
  Object.assign(filter, window.window);
  const asked = pageAsked(url, orchestratorEventHints.page);
  if ("fail" in asked) return asked.fail;
  return reply(req, url, { ok: true, ...store.orchestratorEvents(key, filter, asked.page) });
}

/** The window a read asks for: `since` inclusive and `until` exclusive, each epoch milliseconds. */
function windowAsked(url: URL): { window: TimeWindow } | { fail: Response } {
  const window: TimeWindow = {};
  for (const bound of ["since", "until"] as const) {
    const instant = integerParam(url, bound, "instant in epoch milliseconds");
    if ("fail" in instant) return instant;
    if (instant.value !== undefined) window[bound] = instant.value;
  }
  return { window };
}

// ── Sandesh's messages ─────────────────────────────────────────────────────────
//
// A record Sandesh reports of each message it carries: board-level, needing
// no project key and no registered caller. Filed, then answered.

/**
 * POST /api/v2/messages: a message, 201 when filed, 200 `changed: false` for
 * a repeat of its `(store, id)`, the first standing whole. Every field the
 * contract names is checked before anything is stored.
 */
async function handleSandeshMessagePost(store: Store, req: Request): Promise<Response> {
  const body = await readBody(req);
  if (body === null || Array.isArray(body)) {
    return fail(400, "malformed JSON body: a message is one JSON object", { help: messageHints.fields });
  }
  const parsed = parseSandeshMessage(body as Record<string, unknown>);
  if (!parsed.ok) return fail(400, parsed.error, { help: messageHints.fields });
  const changed = store.recordSandeshMessage(parsed.value);
  return json({ ok: true, changed, help: messageHints.afterRecord }, changed ? 201 : 200);
}

/**
 * GET /api/v2/projects/<key>/messages?since=&until=&before=&limit=: one page
 * of the messages the project's `SANDESH_PROJECT` names, newest first;
 * `totalCount` counts every one the window matches. An archived project still answers.
 */
function handleSandeshMessagesRead(store: Store, key: string, req: Request, url: URL): Response {
  const missing = requireHeldProject(store, key);
  if (missing !== null) return missing;
  const window = windowAsked(url);
  if ("fail" in window) return window.fail;
  const asked = pageAsked(url, messageHints.page);
  if ("fail" in asked) return asked.fail;
  return reply(req, url, { ok: true, ...store.sandeshMessages(key, window.window, asked.page) });
}

async function handleAgentUnregister(store: Store, req: Request): Promise<Response> {
  const body = await readBody(req);
  if (body === null) return fail(400, "malformed JSON body");
  const pk = requireProject(store, body.projectKey);
  if ("fail" in pk) return pk.fail;
  const agentId = body.agentId;
  if (typeof agentId !== "string" || agentId.length === 0) {
    return fail(400, "agentId is required");
  }
  // The removal and its journal entry are stored as one, or not at all.
  const agent = store.atomically(() => {
    // firstSeen is snapshot BEFORE removeAgent hard-deletes the row: the final
    // runtime must survive deletion.
    const held = store.getAgent(pk.key, agentId);
    store.removeAgent(pk.key, agentId);
    // {silent:true} removes the agent WITHOUT journaling the lifecycle event
    // (the clients' anti-ghost cleanup path); any other value journals it.
    // Role joins firstSeen in the pre-deletion snapshot above: the final
    // journal entry names the role the agent actually declared, read from the
    // row while it still existed.
    if (held !== null && body.silent !== true) {
      // The cycle binding joins firstSeen and role in that SAME pre-deletion snapshot: the closing entry names the cycle the agent was
      // bound to while the row still said so.
      store.recordLifecycleEvent(
        pk.key,
        agentId,
        "unregistered",
        held.firstSeen,
        held.role,
        held.boundCycleId,
      );
    }
    return held;
  });
  return json({ ok: true, changed: agent !== null });
}

/**
 * §S1 — each agent carries computed liveness; `?project=` filters.
 * CR-CRU-011 §S2 — plus a server-computed `runtime_ms`: still live →
 * `now − firstSeen` (ticking); tombstoned (never unregistered) →
 * `lastRunTimestamp − firstSeen` (sealed; lastSeen fallback when the agent
 * never ingested a run). Unregistered agents live on the lifecycle event.
 * `firstSeen` is the agent's latest registration, so a run from before it is
 * not the agent's last run: the sealed runtime falls back to lastSeen then,
 * and is never below 0.
 */
function handleAgentsList(store: Store, req: Request, url: URL): Response {
  const project = url.searchParams.get("project") ?? undefined;
  const now = Date.now();
  // CR-CRU-017 §S1 — the auto-abort sweep rides CR-011's liveness, so it runs
  // exactly where liveness is computed: an open run whose agent has tombstoned
  // (or which has outlived the `run_abandon_ms` limit) is aborted here, before the
  // dashboard reads a dead agent with a run still "running".
  store.sweepOpenRuns(now);
  // §S3/R1 — computed once per read (after the sweep, so a run it just aborted
  // no longer counts as open): which agents still have a run in flight.
  const running = new Set(
    store.listOpenRuns(project).map((run) => `${run.projectKey}\u0000${run.agentId}`),
  );
  const listed = store.listAgents(project, now);
  // The plan lookup — each project's cycle id → the plan holding it, closed
  // and aborted plans included — built once per read, never once per agent.
  const planOfCycleByProject = new Map<string, Map<number, Plan>>();
  for (const projectKey of new Set(listed.map((agent) => agent.projectKey))) {
    const planOfCycle = new Map<number, Plan>();
    for (const plan of store.listPlans(projectKey)) {
      for (const cycle of plan.cycles) planOfCycle.set(cycle.id, plan);
    }
    planOfCycleByProject.set(projectKey, planOfCycle);
  }
  const agents = listed.map((agent) => {
    const tombstoned = agent.liveness === "tombstoned";
    const idle = !tombstoned && !running.has(`${agent.projectKey}\u0000${agent.agentId}`);
    return {
      ...agent,
      runtime_ms: tombstoned ? sealedRuntime(store, agent) : now - agent.firstSeen,
      ...(idle
        ? {
            // The line names the last run by its outcome, kept on the row
            // apart from what the agent said, and that outcome's own time.
            idleLine: idleLine(
              { ...agent, message: agent.lastOutcome ?? agent.message },
              agent.lastOutcomeAt ?? null,
              now,
              planOfCycleByProject.get(agent.projectKey) ?? new Map<number, Plan>(),
            ),
          }
        : {}),
    };
  });
  return reply(req, url, { ok: true, agents });
}

/**
 * A tombstoned agent's sealed running time: to its last run when that run
 * came after its latest registration, else to when it was last seen.
 */
function sealedRuntime(store: Store, agent: LiveAgent): number {
  const lastRunAt = store.lastRunTimestamp(agent.projectKey, agent.agentId);
  const sealedAt = lastRunAt !== null && lastRunAt >= agent.firstSeen ? lastRunAt : agent.lastSeen;
  return Math.max(0, sealedAt - agent.firstSeen);
}

/**
 * §S3/R1 — idle is the board's word: an agent with no open run reads
 * `idle · <role> · <CR> · cycle <n>/<m> · last run <message>, <age>` — `<CR>`
 * the bound cycle's plan's CR, `n` the cycle's 1-based place in that plan's
 * cycle order whatever its status, `m` the plan's cycle count; `cycle #<id>`
 * when `planOfCycle` holds no plan for the cycle; `no cycle bound` in place
 * of the cycle when it holds no binding — composed here at read time
 * from its binding and its last run's outcome: the caller hands the outcome
 * or refusal the ingest routes kept on the row as `agent.message`, and its
 * time as `lastRunAt` — never what the agent said since. An agent with no
 * outcome says when it was last seen instead. Served as an ADDITIVE `idleLine` — absent while a
 * run is open or the agent is tombstoned — so the raw `message` is untouched.
 */
export function idleLine(
  agent: LiveAgent,
  lastRunAt: number | null,
  now: number,
  planOfCycle: ReadonlyMap<number, Plan>,
): string {
  const segments = ["idle"];
  if (agent.role !== undefined) segments.push(agent.role);
  const cycleId = agent.boundCycleId;
  if (cycleId === undefined) {
    segments.push("no cycle bound");
  } else {
    const plan = planOfCycle.get(cycleId);
    const place = plan === undefined ? -1 : plan.cycles.findIndex((c) => c.id === cycleId);
    if (plan === undefined || place < 0) {
      segments.push(`cycle #${cycleId}`);
    } else {
      segments.push(plan.cr, `cycle ${place + 1}/${plan.cycles.length}`);
    }
  }
  segments.push(
    lastRunAt !== null
      ? `last run ${agent.message}, ${relativeAge(lastRunAt, now)}`
      : `seen ${relativeAge(agent.lastSeen, now)}`,
  );
  return segments.join(" · ");
}

/**
 * The board's one relative-age convention, mirrored server-side so a
 * server-composed line reads exactly like the card's own ages (`relativeTime`
 * in the SPA's app logic): "just now" under 10s, else `Ns/Nm/Nh/Nd ago`.
 */
function relativeAge(ts: number, now: number): string {
  const s = Math.max(0, Math.floor((now - ts) / 1000));
  if (s < 10) return "just now";
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

// ── §S1+§S2 — runs: raw codec ingest, parsed ingest, compile ingest ─────────

export const TIERS: ReadonlySet<string> = new Set<Tier>([
  "unit",
  "module",
  "integration",
  "e2e",
  "regression",
  "bdd",
]);

/** §S2 — pull the optional {tier, stack, framework, context} verbatim, never fabricated. */
function runMeta(body: V2Body): Pick<RecordEventMeta, "tier" | "stack" | "framework" | "context"> {
  return {
    ...(typeof body.tier === "string" && TIERS.has(body.tier) ? { tier: body.tier as Tier } : {}),
    ...(typeof body.stack === "string" ? { stack: body.stack } : {}),
    ...(typeof body.framework === "string" ? { framework: body.framework } : {}),
    ...(typeof body.context === "object" && body.context !== null
      ? { context: body.context as RunContext }
      : {}),
  };
}

/**
 * A `stack` or `framework` a run start or ingest states must be a non-empty
 * string; anything else is refused (400) before anything is stored. Absent is
 * fine. The board checks no vocabulary: any non-empty framework is stored.
 */
function refuseBadStack(body: V2Body, outcome = "run NOT stored"): Response | null {
  for (const field of ["stack", "framework"] as const) {
    const value = body[field];
    if (value === undefined) continue;
    if (typeof value === "string" && value.length > 0) continue;
    return fail(400, `${field} must be a non-empty string when present — ${outcome}`);
  }
  return null;
}

/**
 * A `runnerExit` a run ingest states must be an integer ≥ 0; anything else is
 * refused (400) before anything is stored. Absent is fine.
 */
function refuseBadRunnerExit(body: V2Body): Response | null {
  const exit = body.runnerExit;
  if (exit === undefined) return null;
  if (typeof exit === "number" && Number.isInteger(exit) && exit >= 0) return null;
  return fail(400, "runnerExit must be a non-negative integer — run NOT stored");
}

/**
 * A runner that exited non-zero over a run that records no failure is never
 * filed as green: the run gains a failing suite `runner` holding one failing
 * case `exit <n>`, counted in its total and failed. A zero or absent exit, or
 * a run that already records a failure, leaves the run exactly as posted.
 * Applied before the run is stored and before its hints are computed, so the
 * verdict, the stored counts, the coverage discard and the hints all follow.
 */
function fileRunnerExit(run: RunSchema, runnerExit: unknown): RunSchema {
  if (typeof runnerExit !== "number" || runnerExit === 0) return run;
  if (run.summary.failed > 0) return run;
  const runner: SuiteNode = {
    name: "runner",
    status: "fail",
    children: [
      {
        name: `exit ${runnerExit}`,
        status: "fail",
        duration_ms: 0,
        failure: { message: `the runner exited ${runnerExit} but its report records no failure` },
      },
    ],
  };
  return {
    ...run,
    summary: { ...run.summary, total: run.summary.total + 1, failed: run.summary.failed + 1 },
    tree: [...run.tree, runner],
  };
}

const OPTIONAL_LEAK_FIELDS = ["test", "pid", "cmd", "request"] as const;

function parseLeakItem(item: unknown, index: number): { leak?: LeakRecord; error?: string } {
  if (typeof item !== "object" || item === null || Array.isArray(item)) {
    return { error: `leaks[${index}] must be an object — run NOT stored` };
  }
  const rec = item as Record<string, unknown>;
  if (typeof rec.endpoint !== "string" || rec.endpoint.trim().length === 0) {
    return { error: `leaks[${index}].endpoint must be a non-empty string — run NOT stored` };
  }
  if (
    typeof rec.port !== "number" ||
    !Number.isInteger(rec.port) ||
    rec.port < 1 ||
    rec.port > 65535
  ) {
    return { error: `leaks[${index}].port must be an integer in 1..65535 — run NOT stored` };
  }
  const leak: LeakRecord = { endpoint: rec.endpoint, port: rec.port };
  for (const field of OPTIONAL_LEAK_FIELDS) {
    const value = rec[field];
    if (value !== undefined) {
      if (typeof value !== "string") {
        return { error: `leaks[${index}].${field} must be a string — run NOT stored` };
      }
      leak[field] = value;
    }
  }
  return { leak };
}

/**
 * Validate optional `leaks` on a run ingest before any store write.
 * Absent or empty `leaks` returns `{}`; a malformed payload returns a 400
 * naming `leaks` and `run NOT stored`.
 */
function parseLeaks(body: V2Body): { leaks?: LeakRecord[]; fail?: Response } {
  const raw = body.leaks;
  if (raw === undefined) return {};
  if (!Array.isArray(raw)) {
    return { fail: fail(400, "leaks must be an array of { endpoint, port, ... } — run NOT stored") };
  }
  if (raw.length === 0) return {};
  const leaks: LeakRecord[] = [];
  for (let i = 0; i < raw.length; i++) {
    const parsed = parseLeakItem(raw[i], i);
    if (parsed.error !== undefined) return { fail: fail(400, parsed.error) };
    leaks.push(parsed.leak!);
  }
  return { leaks };
}

/**
 * When a hermetic run recorded tripwire leaks, append one failing `tripwire`
 * suite holding one failing case per leak and increment total/failed counts.
 * Applied before `fileRunnerExit` so a tripwire hit turns the run red first
 * without triggering a redundant `runner` suite on a non-zero exit.
 */
function fileTripwireLeaks(run: RunSchema, leaks: LeakRecord[] | undefined): RunSchema {
  if (!leaks || leaks.length === 0) return run;
  const suite: SuiteNode = {
    name: "tripwire",
    status: "fail",
    children: leaks.map((leak) => {
      const parts = [`outbound connection to ${leak.endpoint}`];
      if (leak.test) parts.push(`test: ${leak.test}`);
      else if (leak.cmd) parts.push(`cmd: ${leak.cmd}`);
      if (leak.request) parts.push(`request: ${leak.request}`);
      return {
        name: leak.test ? `${leak.endpoint} — ${leak.test}` : leak.endpoint,
        status: "fail" as const,
        duration_ms: 0,
        failure: { message: parts.join(" · ") },
      };
    }),
  };
  return {
    ...run,
    summary: {
      ...run.summary,
      total: run.summary.total + leaks.length,
      failed: run.summary.failed + leaks.length,
    },
    tree: [...run.tree, suite],
  };
}

/**
 * CR-CRU-024 §S7 — validate a run ingest's `context.cycleId` against stored
 * plan state (Crucible is the source of truth, not the client). Returns:
 *  - `{ fail }` when the id matches NO cycle in any of the project's plans —
 *    a 400 whose error names the unknown id and help[] lists the open plan's
 *    cycle ids; the caller returns it and stores NOTHING;
 *  - `{ staleHelp }` when the id references a TERMINAL cycle — the ingest is
 *    accepted (late ingests are legal) but flagged as a stale reference;
 *  - `{}` when there is no `context.cycleId`, or it references an
 *    active/pending cycle (happy path — no added help).
 * `context.cycle` (the free-form label) is never validated.
 */
function validateCycleRef(
  store: Store,
  projectKey: string,
  body: V2Body,
): { fail?: Response; staleHelp?: string[] } {
  const context = body.context;
  if (typeof context !== "object" || context === null) return {};
  const cycleId = (context as { cycleId?: unknown }).cycleId;
  if (typeof cycleId !== "number") return {};
  const found = store.findCycle(projectKey, cycleId);
  if (found === null) {
    const summary = store.openPlanCycleSummary(projectKey);
    const help =
      summary !== null
        ? cycleHints.unknownCycle(summary.cr, summary.cycleIds)
        : hints.unknownCycleNoPlan;
    return {
      fail: fail(400, `unknown cycleId: ${cycleId} — no such cycle in this project's plans`, {
        help,
      }),
    };
  }
  if (found.terminal) {
    return { staleHelp: cycleHints.staleCycle(cycleId) };
  }
  return {};
}

/**
 * CR-CRU-056 §S3 — the ONE attach/validation seam every stamped ingest
 * surface routes through, sitting exactly where CR-CRU-024 §S7 validation
 * ran. Resolves the POSTING agent's stored binding:
 *  - BOUND, no explicit context.cycleId → re-validate the binding LIVE and
 *    STAMP it into the stored context (the client sends no resolved cycle);
 *  - BOUND, explicit id equal to the binding → belt-and-braces, accepted;
 *  - BOUND, explicit id differing → 409 naming BOTH ids, nothing stored;
 *  - BOUND by a binding that outlived its cycle (one that failed in an open
 *    plan, or a row stored before the upgrade) → 409, nothing stored — a
 *    stale binding never spills into a sibling cycle;
 *  - UNBOUND (or unknown poster) → behavior unchanged: §S7 explicit-context
 *    validation where the surface already ran it (`validateUnbound: true` —
 *    the run routes), verbatim pass-through otherwise (gates).
 *
 * CR-CRU-057 §S1 — the SAME seam (and the SAME single `getAgent` read) also
 * carries the poster's DECLARED role out to the caller, so every stamped
 * surface persists it onto the event row and classification survives the
 * agents-row deletion at unregister. It is read straight off the registration
 * row — never derived from the agentId's shape — and CR-CRU-056 §S3b makes
 * that row's existence structural (an unregistered ingest never reaches here).
 */
function resolveIngestAttach(
  store: Store,
  projectKey: string,
  agentId: string,
  body: V2Body,
  validateUnbound: boolean,
): {
  fail?: Response;
  staleHelp?: string[];
  context?: RunContext;
  role?: AgentRole;
  refusal?: string;
} {
  const agent = store.getAgent(projectKey, agentId);
  const roleAttach: { role?: AgentRole } =
    agent?.role !== undefined ? { role: agent.role } : {};
  const bound = agent?.boundCycleId;
  if (bound === undefined) {
    return {
      ...roleAttach,
      ...(validateUnbound ? validateCycleRef(store, projectKey, body) : {}),
    };
  }
  const context =
    typeof body.context === "object" && body.context !== null ? (body.context as RunContext) : {};
  const explicit = (context as { cycleId?: unknown }).cycleId;
  if (typeof explicit === "number" && explicit !== bound) {
    return {
      fail: fail(
        409,
        `context.cycleId ${explicit} conflicts with agent ${agentId}'s registered binding to cycle ${bound} — run NOT stored`,
        { help: cycleHints.bindingConflict(bound, explicit) },
      ),
    };
  }
  // Re-validated LIVE: the binding was active at registration, but the cycle
  // may since have transitioned or its plan closed.
  const found = store.findCycle(projectKey, bound);
  const plan =
    found === null ? undefined : store.listPlans(projectKey).find((p) => p.planId === found.planId);
  const planClosed = plan !== undefined && plan.status !== "open";
  if (found === null || found.status !== "active" || planClosed) {
    const state =
      found === null
        ? "unknown"
        : planClosed
          ? `in ${plan.status} plan ${plan.cr}`
          : found.status;
    return {
      fail: fail(409, `bound cycle ${bound} is ${state} — ingest refused, run NOT stored`, {
        help: cycleHints.staleBinding(bound, state),
      }),
      // §S2/G4 — the refusal in the card's words; a run-ingest route writes
      // it onto the agent (`refuseIngest`) so a refused ingest never leaves a
      // stale count behind.
      refusal: `ingest refused — cycle ${bound} is ${state}`,
    };
  }
  return { ...roleAttach, context: { ...context, cycleId: bound } };
}

/**
 * The release a run is filed under — checked on every run route (the start
 * and the three ingests) BEFORE any write or `touchAgent`, beside
 * `resolveIngestAttach` and independent of its `validateUnbound`:
 *  - no `release` → `{}`, the route is unchanged;
 *  - not a non-empty string → 400;
 *  - beside a cycle — an explicit `context.cycleId`, or a poster BOUND to a
 *    cycle → 400: a cycle's runs are its CR's evidence, a release's runs are
 *    its verification, and one run is never both;
 *  - a label the roadmap has not declared (`Store#declaredReleaseLabels`) →
 *    400 naming every label it has;
 *  - otherwise the label, for the route to stamp on the run row and event.
 * `outcome` ends every refusal: what did NOT happen on the calling route.
 */
function resolveRunRelease(
  store: Store,
  projectKey: string,
  agentId: string,
  body: V2Body,
  outcome = "run NOT stored",
): { fail?: Response; release?: string } {
  const release = body.release;
  if (release === undefined || release === null) return {};
  if (typeof release !== "string" || release.length === 0) {
    return { fail: fail(400, `release must be a non-empty string — ${outcome}`) };
  }
  const context = body.context;
  const explicitCycle =
    typeof context === "object" && context !== null
      ? (context as { cycleId?: unknown }).cycleId
      : undefined;
  if (explicitCycle !== undefined && explicitCycle !== null) {
    return {
      fail: fail(
        400,
        `release ${release} cannot be filed beside context.cycleId ${String(explicitCycle)} — a run is a cycle's or a release's, never both; ${outcome}`,
      ),
    };
  }
  const bound = store.getAgent(projectKey, agentId)?.boundCycleId;
  if (bound !== undefined) {
    return {
      fail: fail(
        400,
        `release ${release} cannot be filed by agent ${agentId}, which is bound to cycle ${bound} — a run is a cycle's or a release's, never both; ${outcome}`,
      ),
    };
  }
  const declared = store.declaredReleaseLabels(projectKey);
  if (!declared.includes(release)) {
    const named = declared.length > 0 ? declared.join(", ") : "none";
    return {
      fail: fail(
        400,
        `release ${release} is not declared on this project's roadmap (declared: ${named}) — ${outcome}`,
      ),
    };
  }
  return { release };
}

/**
 * §S2/G4 — a run ingest the attach seam refused: the server, which refused
 * it, writes the refusal onto the agent's `message` (when the seam composed
 * one) before answering with the refusal itself.
 */
function refuseIngest(
  store: Store,
  projectKey: string,
  agentId: string,
  attach: { fail: Response; refusal?: string },
): Response {
  if (attach.refusal !== undefined) {
    store.atomically(() => store.touchAgent(projectKey, agentId, { outcome: attach.refusal }));
  }
  return attach.fail;
}

/** §S1 — one-line run verdict: RED when failed>0, GREEN otherwise. */
function runVerdict(summary: RunSummary): string {
  return summary.failed > 0
    ? `RED — ${summary.failed} failing of ${summary.total}`
    : `GREEN — ${summary.passed}/${summary.total} passed`;
}

/**
 * CR-CRU-056 §S3 (C5) — ECHO the attachment the server actually applied, read
 * straight back off the STORED event so the response can never disagree with
 * what landed in the feed. Since C2 moved cycle attachment server-side, the
 * poster no longer knows which cycle absorbed its evidence; without this echo
 * an agent has to issue a second `GET /api/v2/events` to find out (an
 * observability regression against the pre-CR client-resolved echo).
 *
 * Shape: `context: { cycleId }` — the SAME path the read side already serves
 * (`eventBrief.context.cycleId` on GET /api/v2/events), so the echo is a
 * drop-in for the follow-up GET rather than a second vocabulary, and it maps
 * 1:1 onto the clients' envelope `context` block. Additive: existing consumers
 * read `ok`/`event`/`run`/`verdict`/`help` unchanged.
 *
 * A cycle-less event yields NO `context` key at all — absence is never
 * fabricated into a null or a guess (the `runMeta`/`axi_context` convention).
 *
 * CR-CRU-057 §S1 — the same read-back also reports the ROLE the server
 * stamped, so an agent sees how its own evidence was classified without a
 * follow-up GET. `role` sits top-level alongside `context`, mirroring the
 * Agent shape (where role is a sibling of the run context, not part of it);
 * a role-less event yields no `role` key, same absence rule as above.
 */
function attachEcho(
  event: Pick<RunEvent, "context" | "role">,
): { context?: { cycleId: number }; role?: AgentRole } {
  const cycleId = event.context?.cycleId;
  return {
    ...(typeof cycleId === "number" ? { context: { cycleId } } : {}),
    ...(event.role !== undefined ? { role: event.role } : {}),
  };
}

/**
 * CR-CRU-140 §S1 — the ONE place a reply carrying `event: <id>` is built.
 *
 * Five routes hand a filer an id — /runs, /runs/parsed, /runs/compile, /gates
 * and /milestones — and before this CR none of them said what to DO with it.
 * The hint therefore hangs HERE rather than at each route: it is owed by the
 * ACT of returning an id, not by any one route's circumstances, so it cannot
 * be attached to four and forgotten on the fifth, and it cannot be made
 * conditional on a failure (the measured hole: /gates and /milestones carried
 * no help at all, and a clean /runs/parsed ingest carried none either — which
 * is exactly the reader who has an id and no idea where it went).
 */
function evidenceResponse(
  body: Record<string, unknown>,
  options: { help?: string[]; status?: number } = {},
): Response {
  return json({ ...body, help: [...(options.help ?? []), ...hints.readEvidence] }, options.status);
}

/** How many of a run's least covered files an ingest answers. */
const ANSWERED_COVERAGE_FILES = 10;

/**
 * An ingest's answer. `files` (the run's distinct-file count) joins the `run`
 * block when the route computed one; it is never stored. `coverage` joins it
 * when the route answers the coverage the run kept. A run that kept files
 * answers how many (`coverageFileCount`) and the first
 * `ANSWERED_COVERAGE_FILES` of them in their kept order (`coverageFiles`); a
 * run that kept none has neither key.
 */
function runResponse(
  event: RunEvent,
  summary: RunSummary,
  help?: string[],
  warnings?: IngestWarning[],
  files?: number,
  coverage?: Coverage,
): Response {
  const kept = event.coverageFiles ?? [];
  return evidenceResponse(
    {
      ok: true,
      changed: true,
      event: event.id,
      run:
        files !== undefined || coverage !== undefined || kept.length > 0
          ? {
              ...summary,
              ...(files !== undefined ? { files } : {}),
              ...(coverage !== undefined ? { coverage } : {}),
              ...(kept.length > 0
                ? {
                    coverageFileCount: kept.length,
                    coverageFiles: kept.slice(0, ANSWERED_COVERAGE_FILES),
                  }
                : {}),
            }
          : summary,
      verdict: runVerdict(summary),
      ...attachEcho(event),
      ...(event.leaks && event.leaks.length > 0 ? { leaks: event.leaks } : {}),
      ...(warnings !== undefined ? { warnings } : {}),
    },
    { help },
  );
}

/**
 * CR-CRU-017 §S1 — POST /api/v2/runs/start: open a run and answer 202
 * {runId, startedAt}. No run event is stored — a start is not an end — and the
 * open run is PERSISTED in SQLite (the CR's Risk: it must survive a restart).
 * Same caller/attach boundary as every ingest: an unregistered poster is
 * refused, and a bound agent's cycle is resolved server-side once, here, so
 * the run carries the attachment it was opened under.
 */
async function handleRunStart(store: Store, req: Request): Promise<Response> {
  const body = await readBody(req);
  if (body === null) return fail(400, "malformed JSON body");
  const pk = requireProject(store, body.projectKey);
  if ("fail" in pk) return pk.fail;
  const badStack = refuseBadStack(body, "run NOT started");
  if (badStack !== null) return badStack;
  const { total } = body;
  if (total !== undefined && (typeof total !== "number" || !Number.isInteger(total) || total < 0)) {
    return fail(400, "total must be an integer of 0 or more when present — run NOT started");
  }
  const caller = requireRegisteredCaller(store, pk.key, body);
  if ("fail" in caller) return caller.fail;
  const { agentId } = caller;
  const releaseRef = resolveRunRelease(store, pk.key, agentId, body, "run NOT started");
  if (releaseRef.fail !== undefined) return releaseRef.fail;
  const attach = resolveIngestAttach(store, pk.key, agentId, body, true);
  if (attach.fail !== undefined) return attach.fail;

  const run = store.atomically(() =>
    store.startRun(pk.key, agentId, {
      ...runMeta(body),
      ...(attach.context !== undefined ? { context: attach.context } : {}),
      ...(releaseRef.release !== undefined ? { release: releaseRef.release } : {}),
      ...(typeof total === "number" ? { total } : {}),
    }),
  );
  return json(
    {
      ok: true,
      changed: true,
      runId: run.runId,
      startedAt: run.startedAt,
      ...(attach.staleHelp !== undefined ? { help: attach.staleHelp } : {}),
    },
    202,
  );
}

/**
 * POST /api/v2/runs/<runId>/abort {projectKey, agentId, reason}: the agent
 * that opened a run closes it at once, when it knows nothing will file it.
 * The same caller boundary as `handleRunStart`, the same ownership/state
 * refusals as `resolveRunClose` (400 unknown or another agent's/project's
 * run; 409 a run already settled), and a reason is required (400). The
 * settled-run 409 keeps its body bare: CR-CRU-200 §S3's `state` and `eventId`
 * ride only the close and stream routes' refusals, never an abort's. Settled
 * by `Store#abortOpenRun` — the sweep's own store path, one run row and one
 * `status: "aborted"` event — so the timeline and live stream see it as they
 * see a run the server aborted itself.
 */
/** The one parameterised run route: `/api/v2/runs/<runId>/abort`. */
const RUN_ABORT_RE = /^\/api\/v2\/runs\/([^/]+)\/abort$/;

async function handleRunAbort(store: Store, runId: string, req: Request): Promise<Response> {
  const body = await readBody(req);
  if (body === null) return fail(400, "malformed JSON body");
  const pk = requireProject(store, body.projectKey);
  if ("fail" in pk) return pk.fail;
  const caller = requireRegisteredCaller(store, pk.key, body);
  if ("fail" in caller) return caller.fail;
  const reason = body.reason;
  if (typeof reason !== "string" || reason.trim().length === 0) {
    return fail(400, "reason must be a non-empty string — run NOT aborted");
  }
  // Only the runId is passed: an abort states no stack or tier to compare.
  const close = resolveRunClose(store, pk.key, caller.agentId, { runId }, "run NOT aborted");
  if (close.fail !== undefined) return close.fail;
  if (store.abortOpenRun(runId, reason) === null) {
    return fail(409, `run ${runId} settled before it could be aborted — run NOT aborted`);
  }
  return json({ ok: true, changed: true, runId, status: "aborted", reason });
}

/** CR-CRU-223 §S1 — the open run's live read: `/api/v2/runs/<runId>/live`. */
const RUN_LIVE_RE = /^\/api\/v2\/runs\/([^/]+)\/live$/;

/** CR-CRU-200 §S2 — an open run's test stream: `/api/v2/runs/<runId>/stream`. */
const RUN_STREAM_RE = /^\/api\/v2\/runs\/([^/]+)\/stream$/;

/** What every refusal of the stream route ends with. */
const STREAM_REFUSED = "nothing stored";

/** The stream codec a batch naming none is read under. */
const STREAM_CODEC = "crucible-events";

/**
 * A UTF-16 surrogate standing alone: text no UTF-8 stream can hold. Under the
 * `u` flag a paired surrogate reads as one astral code point, so only a lone
 * one is a code point of category Cs.
 */
const LONE_SURROGATE = /\p{Cs}/u;

/**
 * CR-CRU-200 §S2 — POST /api/v2/runs/<runId>/stream {projectKey, agentId,
 * codec, from, data}: one batch of an open run's test stream, appended at the
 * UTF-8 byte offset `from` states, answered `200 {ok, runId, held}`.
 *  - the caller rules of every ingest: `readIngestBody` (413),
 *    `requireProject` (404), `requireRegisteredCaller` (409);
 *  - the run rules of `resolveRunClose`: an unknown run or another project's
 *    or agent's is a 400, a settled one a 409 carrying `state` and `eventId`;
 *  - the shape: `from` a non-negative integer, `data` a string with no lone
 *    surrogate, `codec` a stream codec (400);
 *  - the batch (`Store#appendRunStream`): a codec differing from the run's
 *    first is a 400, a gap or a differing overlap a 409 carrying `held`, a
 *    total past `ingest_body_bytes` a 413 carrying `held`.
 * Every refusal stores nothing.
 */
async function handleRunStream(store: Store, runId: string, req: Request): Promise<Response> {
  const body = await readIngestBody(req);
  if (body instanceof Response) return body;
  if (body === null) return fail(400, `malformed JSON body — ${STREAM_REFUSED}`);
  const pk = requireProject(store, body.projectKey);
  if ("fail" in pk) return pk.fail;
  const caller = requireRegisteredCaller(store, pk.key, body);
  if ("fail" in caller) return caller.fail;
  const close = resolveRunClose(store, pk.key, caller.agentId, { runId }, STREAM_REFUSED);
  if (close.settled !== undefined) return settledStreamRefusal(runId, close.settled);
  if (close.fail !== undefined) return close.fail;
  const { from, data } = body;
  // An absent codec is the stream codec, as an absent one is `junit` on `/runs`.
  const codec = body.codec === undefined ? STREAM_CODEC : body.codec;
  if (typeof from !== "number" || !Number.isInteger(from) || from < 0) {
    return fail(400, `from must be a non-negative integer byte offset — ${STREAM_REFUSED}`);
  }
  if (typeof data !== "string") return fail(400, `data must be the stream's text — ${STREAM_REFUSED}`);
  if (LONE_SURROGATE.test(data)) {
    return fail(400, `data holds a lone surrogate, which is no UTF-8 text — ${STREAM_REFUSED}`);
  }
  // A record stream codec, or a view codec: the batch rules are one and the same.
  if (typeof codec !== "string" || (!isRecordStreamCodec(codec) && !viewCodecs.has(codec))) {
    return fail(400, `codec ${String(codec)} is not a stream codec — ${STREAM_REFUSED}`);
  }
  const limit = ingestBodyBytes();
  const outcome = store.appendRunStream(runId, { codec, from, data, limit });
  if (outcome.ok) return json({ ok: true, runId, held: outcome.held });
  switch (outcome.refused) {
    case "settled":
      return settledStreamRefusal(runId, outcome.run ?? { state: "ended" });
    case "codec":
      return fail(
        400,
        `codec ${codec} differs from the stream codec ${outcome.codec} this run's first batch fixed — ${STREAM_REFUSED}`,
      );
    case "gap":
      return fail(409, `a batch from ${from} leaves a gap after the ${outcome.held} bytes held — ${STREAM_REFUSED}`, {
        held: outcome.held,
      });
    case "overlap":
      return fail(409, `a batch from ${from} differs from the bytes held across its overlap — ${STREAM_REFUSED}`, {
        held: outcome.held,
      });
    case "size":
      return fail(
        413,
        `the stream would pass ingest_body_bytes (${limit} bytes) — batch not stored; the run's stream is marked cut`,
        { held: outcome.held },
      );
  }
}

/** A batch for a run already settled: a 409 carrying its state and the event that settled it. */
function settledStreamRefusal(runId: string, settled: Pick<RunRecord, "state" | "eventId">): Response {
  return fail(409, `run ${runId} is already ${settled.state} — a settled run takes no stream; ${STREAM_REFUSED}`, {
    state: settled.state,
    ...(settled.eventId !== undefined ? { eventId: settled.eventId } : {}),
  });
}

/** An open run's test list: `/api/v2/runs/<runId>/tests`. */
const RUN_TESTS_RE = /^\/api\/v2\/runs\/([^/]+)\/tests$/;

/** The codec a test list is posted under: nextest's own list, as `cargo nextest list --message-format json` writes it. */
const TEST_LIST_CODEC = "nextest-list";

/**
 * POST /api/v2/runs/<runId>/tests {projectKey, agentId, codec: "nextest-list",
 * data}: an open run's test list, as nextest wrote it, taken once and
 * answered `200 {ok, runId, total}` — the listed total, the tests whose
 * `filter-match` is `matches`, which replaces the run start's total.
 *  - the caller and run rules are the stream route's: `readIngestBody` (413),
 *    `requireProject` (404), `requireRegisteredCaller` (409), and
 *    `resolveRunClose` (an unknown run or another agent's a 400, a settled
 *    one a 409);
 *  - `codec` other than `nextest-list`, or `data` that is not nextest's test
 *    list, is a 400;
 *  - a second list is a 409.
 * Every refusal stores nothing.
 */
async function handleRunTests(store: Store, runId: string, req: Request): Promise<Response> {
  const body = await readIngestBody(req);
  if (body instanceof Response) return body;
  if (body === null) return fail(400, `malformed JSON body — ${STREAM_REFUSED}`);
  const pk = requireProject(store, body.projectKey);
  if ("fail" in pk) return pk.fail;
  const caller = requireRegisteredCaller(store, pk.key, body);
  if ("fail" in caller) return caller.fail;
  const close = resolveRunClose(store, pk.key, caller.agentId, { runId }, STREAM_REFUSED);
  if (close.settled !== undefined) return settledListRefusal(runId, close.settled);
  if (close.fail !== undefined) return close.fail;
  if (body.codec !== TEST_LIST_CODEC) {
    return fail(400, `codec ${String(body.codec)} is not ${TEST_LIST_CODEC} — ${STREAM_REFUSED}`);
  }
  const { data } = body;
  if (typeof data !== "string") return fail(400, `data must be nextest's test list as its JSON text — ${STREAM_REFUSED}`);
  let total: number;
  try {
    total = parseNextestList(data).total;
  } catch (cause) {
    return fail(400, `${cause instanceof Error ? cause.message : String(cause)} — ${STREAM_REFUSED}`);
  }
  const outcome = store.takeRunTestList(runId, data, total);
  if (outcome.ok) return json({ ok: true, runId, total });
  if (outcome.refused === "held") {
    return fail(409, `run ${runId} already holds its test list — a run takes one; ${STREAM_REFUSED}`);
  }
  // A run gone meanwhile (its project deleted) is unknown, never settled.
  if (outcome.run === null) return fail(400, `unknown runId: ${runId} — the run is gone; ${STREAM_REFUSED}`);
  return settledListRefusal(runId, outcome.run);
}

/** A list for a run already settled: a 409 carrying its state and the event that settled it. */
function settledListRefusal(runId: string, settled: Pick<RunRecord, "state" | "eventId">): Response {
  return fail(409, `run ${runId} is already ${settled.state} — a settled run takes no test list; ${STREAM_REFUSED}`, {
    state: settled.state,
    ...(settled.eventId !== undefined ? { eventId: settled.eventId } : {}),
  });
}

/**
 * CR-CRU-223 §S1 — GET /api/v2/runs/<runId>/live[?from=<n>]: what the live
 * drill-in reads.
 *  - a settled run → `{state: "ended" | "aborted", eventId}`, whatever live
 *    state is still held, so the view moves to the settled run's detail;
 *  - an open run with a live state → `{state: "open", live, failures,
 *    failuresFrom}`, `failures` from index `from` (default 0), oldest first;
 *  - an open run with no live state, or a run never issued → 404.
 */
function handleRunLive(store: Store, runId: string, url: URL): Response {
  const run = store.getRun(runId);
  if (run === null) return fail(404, `unknown runId: ${runId}`);
  if (run.state !== "open") {
    return json({ ok: true, state: run.state, eventId: run.eventId });
  }
  const live = store.runLive(runId);
  if (live === null) return fail(404, `no live state held for open run ${runId}`);
  const rawFrom = Number(url.searchParams.get("from") ?? "0");
  const from = Number.isInteger(rawFrom) && rawFrom > 0 ? rawFrom : 0;
  return json({
    ok: true,
    state: "open",
    live: liveCounts(live),
    failures: live.failures.slice(from),
    failuresFrom: from,
  });
}

/** The outcome of a close's refusal: what the closing ingest routes did NOT do. */
const CLOSE_REFUSED = "run NOT stored";

/**
 * CR-CRU-017 §S1 — the OPTIONAL `runId` seam every ingest route shares.
 *
 * No `runId` → `{}`: the single-shot path is untouched, stores no lifecycle
 * field and writes NULL in all three §S0 columns (graceful degradation).
 * With one, the run is resolved and the server's own clock closes it:
 *  - never issued / another project's / another agent's → 400, nothing stored;
 *  - already ended or aborted → 409, nothing stored (the CR's end/end and
 *    end-after-abort races);
 *  - open → the lifecycle stamp for the ONE event about to be written, plus
 *    the stack, tier and framework the start stated (`started`), which the event carries
 *    when the ingest states none; an ingest stating a different one is refused
 *    (400), nothing stored and the run left open.
 *
 * `outcome` ends every refusal — what did NOT happen on the calling route
 * (the ingest routes store nothing; `handleRunAbort` aborts nothing).
 */
function resolveRunClose(
  store: Store,
  projectKey: string,
  agentId: string,
  body: V2Body,
  outcome = CLOSE_REFUSED,
): {
  fail?: Response;
  /** The settled run a 409 refused, for a caller that answers its state. */
  settled?: Pick<RunRecord, "state" | "eventId">;
  runId?: string;
  lifecycle?: { startedAt: number; runtimeMs: number };
  started?: Pick<RecordEventMeta, "stack" | "tier" | "framework">;
} {
  if (body.runId === undefined || body.runId === null) return {};
  if (typeof body.runId !== "string" || body.runId.length === 0) {
    return { fail: fail(400, `runId must be a non-empty string — ${outcome}`) };
  }
  const runId = body.runId;
  const run = store.getRun(runId);
  if (run === null) {
    return {
      fail: fail(
        400,
        `unknown runId: ${runId} — no run was started under it (POST /api/v2/runs/start first); ${outcome}`,
      ),
    };
  }
  if (run.projectKey !== projectKey || run.agentId !== agentId) {
    return {
      fail: fail(
        400,
        `runId ${runId} belongs to agent ${run.agentId} in another run context — ${outcome}`,
      ),
    };
  }
  if (run.state !== "open") {
    // CR-CRU-200 §S3 — a resent close's 409 carries the run's state and the
    // event that settled it, so a client tells its own lost answer from a
    // refusal. Only a close's: the abort route's 409 keeps its pre-CR body,
    // and the stream route answers `settled` with its own refusal.
    const settled = { state: run.state, ...(run.eventId !== undefined ? { eventId: run.eventId } : {}) };
    return {
      fail: fail(
        409,
        `run ${runId} is already ${run.state} — a settled run cannot be closed twice; ${outcome}`,
        outcome === CLOSE_REFUSED ? settled : undefined,
      ),
      settled,
    };
  }
  const stated = runMeta(body);
  for (const field of ["stack", "tier", "framework"] as const) {
    const started = run[field];
    const ingested = stated[field];
    if (started !== undefined && ingested !== undefined && started !== ingested) {
      return {
        fail: fail(
          400,
          `the run started with ${field} '${started}' and this ingest states '${ingested}' — a run cannot change its ${field}; ${outcome}`,
        ),
      };
    }
  }
  const endedAt = Date.now();
  return {
    runId,
    lifecycle: { startedAt: run.startedAt, runtimeMs: endedAt - run.startedAt },
    started: {
      ...(run.stack !== undefined ? { stack: run.stack } : {}),
      ...(run.tier !== undefined ? { tier: run.tier } : {}),
      ...(run.framework !== undefined ? { framework: run.framework } : {}),
    },
  };
}

async function handleRuns(store: Store, req: Request): Promise<Response> {
  const body = await readIngestBody(req);
  if (body instanceof Response) return body;
  if (body === null) return fail(400, "malformed JSON body");
  const pk = requireProject(store, body.projectKey);
  if ("fail" in pk) return pk.fail;

  const codecName = typeof body.codec === "string" ? body.codec : "junit";
  const codec = codecs.get(codecName);
  if (codec === undefined) return fail(400, `unknown codec: ${codecName}`);

  const badStack = refuseBadStack(body);
  if (badStack !== null) return badStack;
  const badExit = refuseBadRunnerExit(body);
  if (badExit !== null) return badExit;
  const parsedLeaks = parseLeaks(body);
  if (parsedLeaks.fail !== undefined) return parsedLeaks.fail;
  const badStreamUse = refuseStreamCodecUse(codec, codecName, body);
  if (badStreamUse !== null) return badStreamUse;

  // The run's effective framework (the ingest's, else its start's) is told to
  // the codec before it decodes; the run's stack is never a reading's key.
  const framework = effectiveFramework(store, body);
  // CR-CRU-200 §S3 — a stream codec closing a run decodes the run's held
  // stream, at the close and inside its transaction; every other ingest
  // decodes its body here.
  const streamed = codec.stream === true;
  const parsed = streamed ? null : await parseRunBody(codec, body, codecName, framework);
  if (parsed !== null && "error" in parsed) return fail(400, parsed.error);

  // CR-CRU-056 §S3b — ingest ONLY from a live registered caller (refused
  // BEFORE any touchAgent/record — no agent row is created or resurrected);
  // §S3 — then the single attach/validation seam: a BOUND agent's run
  // is server-stamped from its row (or refused, 409, nothing stored); an
  // UNBOUND agent keeps CR-CRU-024 §S7's explicit-context validation.
  const caller = requireRegisteredCaller(store, pk.key, body);
  if ("fail" in caller) return caller.fail;
  const { agentId } = caller;
  const releaseRef = resolveRunRelease(store, pk.key, agentId, body);
  if (releaseRef.fail !== undefined) return releaseRef.fail;
  const attach = resolveIngestAttach(store, pk.key, agentId, body, true);
  if (attach.fail !== undefined) {
    return refuseIngest(store, pk.key, agentId, { ...attach, fail: attach.fail });
  }
  // CR-CRU-017 §S1 — the optional run this ingest CLOSES, resolved before any
  // write so a refused close (400/409) stores nothing.
  const close = resolveRunClose(store, pk.key, agentId, body);
  if (close.fail !== undefined) return close.fail;

  const fileRun = (decoded: { run: RunSchema; warnings: IngestWarning[]; files: number }, incomplete?: string) => {
    const run = fileRunnerExit(fileTripwireLeaks(decoded.run, parsedLeaks.leaks), body.runnerExit);
    const event = store.recordTestEvent(pk.key, agentId, run, {
      codec: codecName,
      // The ingest's stack/tier when stated, else the start's.
      ...close.started,
      ...runMeta(body),
      ...(attach.context !== undefined ? { context: attach.context } : {}),
      // CR-CRU-057 §S1 — the declared role off the same seam read.
      ...(attach.role !== undefined ? { role: attach.role } : {}),
      ...(close.lifecycle !== undefined ? { lifecycle: close.lifecycle } : {}),
      ...(releaseRef.release !== undefined ? { release: releaseRef.release } : {}),
      ...(incomplete !== undefined ? { incomplete } : {}),
      ...(parsedLeaks.leaks !== undefined ? { leaks: parsedLeaks.leaks } : {}),
    });
    // The run is settled by the event that closed it — recorded after the write,
    // so a failed ingest leaves the run OPEN (and sweepable) rather than lost.
    if (close.runId !== undefined && close.lifecycle !== undefined) {
      store.endRun(close.runId, event.id, close.lifecycle.startedAt + close.lifecycle.runtimeMs);
    }
    return { run, event, warnings: decoded.warnings, files: decoded.files };
  };
  let filed: ReturnType<typeof fileRun>;
  if (parsed !== null) {
    // CR-CRU-200 §S3 — a run that streams its record closes only with its
    // stream codec.
    const streamedRun = refuseStreamedRunClose(store, close.runId);
    if (streamedRun !== null) return streamedRun;
    // The run's touch, its event, retention and its end are stored as one.
    filed = store.atomically(() => fileRun(parsed));
  } else {
    // CR-CRU-200 §S3 — the decode, the event, `endRun` and the deletion of the
    // batches and live state are one transaction that re-reads the run's open
    // state inside it.
    const runId = close.runId ?? String(body.runId);
    const closed = store.atomically(() =>
      store.closeStreamedRun(runId, (held) => {
        if (held === null) {
          return {
            error: `run ${runId} holds no stream — codec ${codecName} closes a run's held stream; run NOT stored`,
          };
        }
        // The close names the stream codec the run's first batch fixed.
        if (held.codec !== codecName) {
          return {
            error: `run ${runId} streams its record with codec \`${held.codec}\`; close it with that codec, not ${codecName} — run NOT stored`,
          };
        }
        const decoded = parseStreamBody(codec, held, body, codecName, framework);
        if ("error" in decoded) return decoded;
        const incomplete = streamIncompleteness(decoded, body.runnerExit, runId);
        if (typeof incomplete === "object") return incomplete;
        if (incomplete !== undefined) {
          decoded.warnings.push({
            code: "stream-incomplete",
            detail: `the stream cannot be trusted: ${incomplete} — the run is stored flagged incomplete`,
          });
        }
        return fileRun(decoded, incomplete);
      }),
    );
    if (closed === null) {
      const settled = store.getRun(runId);
      return fail(409, `run ${runId} settled before it could be closed — run NOT stored`, {
        ...(settled !== null ? { state: settled.state } : {}),
        ...(settled?.eventId !== undefined ? { eventId: settled.eventId } : {}),
      });
    }
    if ("error" in closed) return fail(400, closed.error);
    filed = closed;
  }
  const { run, event, warnings, files } = filed;
  // §S3 — a RED ingest carries the transition hint; §S7 adds the stale note.
  // Decoded coverage the store discarded (a failing run) says so in help too,
  // as on the parsed route.
  const dropped = run.coverage !== undefined && event.coverage === undefined;
  const help = [
    ...(run.summary.failed > 0 ? hints.afterRed : []),
    ...(dropped ? hints.coverageDropped : []),
    ...(attach.staleHelp ?? []),
  ];
  return runResponse(
    event,
    run.summary,
    help.length > 0 ? help : undefined,
    warnings.length > 0 ? warnings : undefined,
    files,
    event.coverage,
  );
}

/**
 * CR-CRU-200 §S1/§S3 — a stream codec is never a report: sent with `data` or
 * `dataPath` it is refused, and with no `runId` there is no held stream for
 * it to close (400, nothing stored).
 */
function refuseStreamCodecUse(codec: Codec, codecName: string, body: V2Body): Response | null {
  if (codec.stream !== true) return null;
  if (body.data !== undefined || body.dataPath !== undefined) {
    return fail(
      400,
      `codec ${codecName} is a stream codec — it closes a run's held stream and is never sent as a report; send no data or dataPath; run NOT stored`,
    );
  }
  if (typeof body.runId !== "string" || body.runId.length === 0) {
    return fail(400, `codec ${codecName} is a stream codec — it closes an open run's held stream; send its runId; run NOT stored`);
  }
  return null;
}

/**
 * CR-CRU-200 §S3 — a run holding a stream is closed only with its stream
 * codec: `/runs` naming another codec, `/runs/parsed` and `/runs/compile`
 * are refused (400), nothing stored and the run left open. Only a RECORD
 * stream is held to this: a run holding a view stream closes through its
 * report as a run with no stream does.
 */
function refuseStreamedRunClose(store: Store, runId: string | undefined): Response | null {
  if (runId === undefined) return null;
  const codec = store.runStreamCodec(runId);
  if (codec === null || !isRecordStreamCodec(codec)) return null;
  return fail(400, `run ${runId} streams its record; close it with codec \`${codec}\` — run NOT stored`);
}

/** Why a streamed run that held no test is flagged, when its codec states no reason of its own. */
const NO_TEST_HELD = "no test held";

/**
 * CR-CRU-200 §S3 — what a stream close stores as `incomplete`: the codec's
 * reasons. A stream that held no test is filed red, flagged, when the runner
 * exited above 0 (`fileRunnerExit` files it), and refused otherwise (400,
 * the run left open for the sweep or the client's abort).
 */
function streamIncompleteness(
  decoded: { run: RunSchema; incomplete?: string },
  runnerExit: unknown,
  runId: string,
): string | undefined | { error: string } {
  if (decoded.run.summary.total > 0) return decoded.incomplete;
  if (typeof runnerExit === "number" && runnerExit > 0) return decoded.incomplete ?? NO_TEST_HELD;
  return {
    error: `run ${runId} holds no test in its stream and states no runnerExit above 0 — run NOT stored; the run stays open`,
  };
}

/**
 * The framework a run ingest decodes under: the one it states, else the one
 * the run it closes was started with. A read only: the close itself is
 * resolved (and refused) later, before anything is written.
 */
function effectiveFramework(store: Store, body: V2Body): string | undefined {
  const stated = runMeta(body).framework;
  if (stated !== undefined) return stated;
  if (typeof body.runId !== "string" || body.runId.length === 0) return undefined;
  return store.getRun(body.runId)?.framework;
}

async function handleRunsParsed(store: Store, req: Request): Promise<Response> {
  const body = await readIngestBody(req);
  if (body instanceof Response) return body;
  if (body === null) return fail(400, "malformed JSON body");
  const pk = requireProject(store, body.projectKey);
  if ("fail" in pk) return pk.fail;

  const badStack = refuseBadStack(body);
  if (badStack !== null) return badStack;
  const badExit = refuseBadRunnerExit(body);
  if (badExit !== null) return badExit;
  const parsedLeaks = parseLeaks(body);
  if (parsedLeaks.fail !== undefined) return parsedLeaks.fail;

  if (typeof body.summary !== "object" || body.summary === null) {
    return fail(400, "summary is required");
  }
  if (!Array.isArray(body.tree)) {
    return fail(400, "tree is required");
  }
  // Every node must be a SuiteNode and every leaf a TestLeaf — the shapes the
  // store keeps as rows — or the run is refused naming the first that is not.
  const treeRefusal = invalidSuiteTreeNode(body.tree);
  if (treeRefusal !== null) return fail(400, `${treeRefusal} — run NOT stored`);

  const hasCoverage = typeof body.coverage === "object" && body.coverage !== null;
  const run = fileRunnerExit(
    fileTripwireLeaks(
      {
        summary: body.summary as RunSummary,
        tree: body.tree as SuiteNode[],
        // Discard-on-fail is applied by the store; pass coverage through.
        ...(hasCoverage ? { coverage: body.coverage as Coverage } : {}),
        // Run-level raw output; retained even on a failing ingest.
        ...(typeof body.raw === "string" ? { raw: body.raw } : {}),
      },
      parsedLeaks.leaks,
    ),
    body.runnerExit,
  );
  const summary = run.summary;

  // CR-CRU-056 §S3b — ingest ONLY from a live registered caller (refused
  // BEFORE any touchAgent/record — no agent row is created or resurrected);
  // §S3 — then the single attach/validation seam: a BOUND agent's run
  // is server-stamped from its row (or refused, 409, nothing stored); an
  // UNBOUND agent keeps CR-CRU-024 §S7's explicit-context validation.
  const caller = requireRegisteredCaller(store, pk.key, body);
  if ("fail" in caller) return caller.fail;
  const { agentId } = caller;
  const releaseRef = resolveRunRelease(store, pk.key, agentId, body);
  if (releaseRef.fail !== undefined) return releaseRef.fail;
  const attach = resolveIngestAttach(store, pk.key, agentId, body, true);
  if (attach.fail !== undefined) {
    return refuseIngest(store, pk.key, agentId, { ...attach, fail: attach.fail });
  }
  // CR-CRU-017 §S1 — the optional run this ingest CLOSES, resolved before any
  // write so a refused close (400/409) stores nothing.
  const close = resolveRunClose(store, pk.key, agentId, body);
  if (close.fail !== undefined) return close.fail;
  // CR-CRU-200 §S3 — a run that streams its record closes only with its stream codec.
  const streamedRun = refuseStreamedRunClose(store, close.runId);
  if (streamedRun !== null) return streamedRun;

  // The run's touch, its event, retention and its end are stored as one.
  const event = store.atomically(() => {
    const filed = store.recordTestEvent(pk.key, agentId, run, {
      codec: "parsed",
      ...(typeof body.name === "string" ? { name: body.name } : {}),
      ...close.started,
      ...runMeta(body),
      ...(attach.context !== undefined ? { context: attach.context } : {}),
      // The declared role off the same seam read.
      ...(attach.role !== undefined ? { role: attach.role } : {}),
      ...(close.lifecycle !== undefined ? { lifecycle: close.lifecycle } : {}),
      ...(releaseRef.release !== undefined ? { release: releaseRef.release } : {}),
      ...(parsedLeaks.leaks !== undefined ? { leaks: parsedLeaks.leaks } : {}),
    });
    if (close.runId !== undefined && close.lifecycle !== undefined) {
      store.endRun(close.runId, filed.id, close.lifecycle.startedAt + close.lifecycle.runtimeMs);
    }
    return filed;
  });
  // §S3 — RED transition hint; coverage arrived but the store dropped it
  // (failing run) — say so in help too. §S7 adds the stale-cycle note.
  const dropped = hasCoverage && event.coverage === undefined;
  const help = [
    ...(summary.failed > 0 ? hints.afterRed : []),
    ...(dropped ? hints.coverageDropped : []),
    ...(attach.staleHelp ?? []),
  ];
  return runResponse(event, summary, help.length > 0 ? help : undefined);
}

async function handleRunsCompile(store: Store, req: Request): Promise<Response> {
  const body = await readIngestBody(req);
  if (body instanceof Response) return body;
  if (body === null) return fail(400, "malformed JSON body");
  const pk = requireProject(store, body.projectKey);
  if ("fail" in pk) return pk.fail;

  const badStack = refuseBadStack(body);
  if (badStack !== null) return badStack;

  // A post naming its linter in `lint` files a lint record; any other value
  // than a non-empty string is refused before anything is stored.
  const lint = body.lint;
  if (lint !== undefined && (typeof lint !== "string" || lint.length === 0)) {
    return fail(400, "lint must be a non-empty string when present — compile NOT stored");
  }
  // The linter's exit is read on a lint post only; a compile post's
  // `runnerExit` is neither validated nor used.
  let lintExit: number | undefined;
  if (lint !== undefined) {
    const badExit = refuseBadRunnerExit(body);
    if (badExit !== null) return badExit;
    if (typeof body.runnerExit === "number") lintExit = body.runnerExit;
  }

  // A lint post that states its exit may be empty: the linter printed nothing.
  if (typeof body.errors !== "string" || (body.errors.length === 0 && lintExit === undefined)) {
    return fail(400, "errors must be a non-empty string");
  }

  // A post naming the checked file in `source` files its diagnostics under it;
  // any other value than a non-empty string is refused before anything is stored.
  const source = body.source;
  if (source !== undefined && (typeof source !== "string" || source.length === 0)) {
    return fail(400, "source must be a non-empty string when present — compile NOT stored");
  }

  const format = typeof body.format === "string" ? body.format : undefined;
  const guards = { ...lintGuards(lintExit), ...(source !== undefined ? { source } : {}) };
  const report = fileLinterExit(parseCompile(body.errors, format, guards), lintExit);
  // CR-CRU-056 §S3b — ingest ONLY from a live registered caller (refused
  // BEFORE recordCompileEvent's touchAgent — no row created or resurrected).
  const caller = requireRegisteredCaller(store, pk.key, body);
  if ("fail" in caller) return caller.fail;
  const { agentId } = caller;
  // The release is checked here whatever `validateUnbound` says below: an
  // explicit cycle beside a release is refused on this route too.
  const releaseRef = resolveRunRelease(store, pk.key, agentId, body);
  if (releaseRef.fail !== undefined) return releaseRef.fail;
  // CR-CRU-057 §S1 — compile evidence is stamped on the SAME footing as run and
  // gate evidence: the one CR-CRU-056 attach seam resolves the poster's row
  // once and yields both its declared role and its bound cycle (gates parity —
  // this route never ran §S7 explicit-context validation either, so
  // validateUnbound stays false).
  const attach = resolveIngestAttach(store, pk.key, agentId, body, false);
  if (attach.fail !== undefined) {
    return refuseIngest(store, pk.key, agentId, { ...attach, fail: attach.fail });
  }
  // CR-CRU-017 §S1 — the optional run this compile ingest CLOSES.
  const close = resolveRunClose(store, pk.key, agentId, body);
  if (close.fail !== undefined) return close.fail;
  // CR-CRU-200 §S3 — a run that streams its record closes only with its stream codec.
  const streamedRun = refuseStreamedRunClose(store, close.runId);
  if (streamedRun !== null) return streamedRun;
  // The run's touch, its event, retention and its end are stored as one.
  const event = store.atomically(() => {
    const filed = store.recordCompileEvent(pk.key, agentId, report, {
      codec: report.format,
      ...close.started,
      ...runMeta(body),
      ...(attach.context !== undefined ? { context: attach.context } : {}),
      ...(attach.role !== undefined ? { role: attach.role } : {}),
      ...(close.lifecycle !== undefined ? { lifecycle: close.lifecycle } : {}),
      ...(releaseRef.release !== undefined ? { release: releaseRef.release } : {}),
      ...(lint !== undefined ? { lint } : {}),
    });
    if (close.runId !== undefined && close.lifecycle !== undefined) {
      store.endRun(close.runId, filed.id, close.lifecycle.startedAt + close.lifecycle.runtimeMs);
    }
    return filed;
  });
  const noun = lint !== undefined ? "LINT" : "COMPILE";
  const verdict =
    report.errorCount > 0
      ? `${noun} FAILED — ${report.errorCount} errors, ${report.warningCount} warnings`
      : `${noun} OK — ${report.warningCount} warnings`;
  return evidenceResponse(
    {
      ok: true,
      changed: true,
      event: event.id,
      errors: report.errorCount,
      warnings: report.warningCount,
      verdict,
      ...attachEcho(event),
    },
    // §S3 — panel-routing reminder after a compile ingest.
    // A lint record's reminder names the Lint group instead.
    { help: lint !== undefined ? hints.afterLint : hints.afterCompile },
  );
}

/**
 * The decoders' never-clean guards a lint post turns off. `lintExit` is set
 * only on a lint post that states its linter's exit. Such a post is never
 * filed clean by mistake (a non-zero exit with no error gains the synthetic
 * error), so gcc's no-error→raw fallback is off and a warnings-only run keeps
 * its findings; go's message-only error is off only when the linter exited 0.
 * A compile post, or a lint post with no stated exit, keeps every guard.
 */
function lintGuards(lintExit: number | undefined): CompileGuards {
  if (lintExit === undefined) return {};
  return lintExit === 0 ? { gccNoErrorToRaw: false, goMessageOnly: false } : { gccNoErrorToRaw: false };
}

/**
 * A linter that exited non-zero over output that records no error is never
 * filed as clean: the report gains one error naming the exit, with no file and
 * no code, counted in its error count. A zero or absent exit, or a report that
 * already holds an error, leaves the report as decoded.
 */
function fileLinterExit(report: CompileReport, lintExit: number | undefined): CompileReport {
  if (lintExit === undefined || lintExit === 0 || report.errorCount > 0) return report;
  return {
    ...report,
    errorCount: report.errorCount + 1,
    diagnostics: [
      ...report.diagnostics,
      { level: "error", message: `the linter exited ${lintExit} but its output records no error` },
    ],
  };
}

// ── CR-CRU-013 §S1+§S4b — gate/milestone event routes ───────────────────────

/** §S1 — accepted no-mistakes gate outcomes (TIERS precedent). */
const GATE_OUTCOMES: ReadonlySet<string> = new Set([
  "checks-passed",
  "passed",
  "failed",
  "cancelled",
]);

// CR-CRU-130 §S4/§S5 — the accepted milestone types are NOT a literal here any
// more. Two are reserved because the server derives behaviour from them and
// every other one is a project's own configuration, so this route RESOLVES the
// set per project (`store.acceptedMilestoneTypes`) from the single definition
// in `src/store.ts`. A copy here would be a second vocabulary, which is how
// the hint beside this refusal came to name a different set from the refusal.

/** §S2 — the optional graceful context, cast verbatim (runMeta convention). */
function eventContext(body: V2Body): { context?: RunContext } {
  return typeof body.context === "object" && body.context !== null
    ? { context: body.context as RunContext }
    : {};
}

/** §S1 — POST /api/v2/gates: a no-mistakes gate outcome → a gate event. */
async function handleGates(store: Store, req: Request): Promise<Response> {
  const body = await readBody(req);
  if (body === null) return fail(400, "malformed JSON body");
  const pk = requireProject(store, body.projectKey);
  if ("fail" in pk) return pk.fail;

  const gate = body.gate;
  if (typeof gate !== "object" || gate === null) {
    return fail(400, "gate is required", { help: hints.gateFields });
  }
  const g = gate as Record<string, unknown>;
  if (typeof g.intent !== "string" || g.intent.length === 0) {
    return fail(400, "gate.intent is required", { help: hints.gateFields });
  }
  if (typeof g.outcome !== "string" || g.outcome.length === 0) {
    return fail(400, "gate.outcome is required", { help: hints.gateOutcomes });
  }
  if (!Array.isArray(g.steps)) {
    return fail(400, "gate.steps is required", { help: hints.gateFields });
  }
  if (!GATE_OUTCOMES.has(g.outcome)) {
    return fail(400, `gate.outcome must be one of: ${[...GATE_OUTCOMES].join(", ")}`, {
      help: hints.gateOutcomes,
    });
  }
  // CR-CRU-056 §S2b/§S3b — gates are BOTH a workflow verb and an ingest
  // surface: a live registered caller is required (refused BEFORE any
  // touchAgent/record — no row created or resurrected).
  const caller = requireRegisteredCaller(store, pk.key, body);
  if ("fail" in caller) return caller.fail;
  const { agentId } = caller;
  // CR-CRU-056 §S3 — gate snapshots are the second stamped surface: a BOUND
  // agent's gate is server-stamped from its row (or refused, 409, nothing
  // stored); an UNBOUND poster keeps today's verbatim context pass-through
  // (this route never ran §S7 validation — validateUnbound stays false).
  const attach = resolveIngestAttach(store, pk.key, agentId, body, false);
  if (attach.fail !== undefined) return attach.fail;
  // CR-CRU-073 §S1 — an optional top-level `version` (SIBLING of `gate`, not
  // inside the gate object) names the release this gate gated; stored
  // first-class on the event. Ignored unless it is a non-empty string.
  const version =
    typeof body.version === "string" && body.version.length > 0 ? body.version : undefined;
  // The caller's touch and the gate are stored as one.
  const event = store.atomically(() =>
    store.recordGateEvent(pk.key, agentId, gate, {
      ...(attach.context !== undefined ? { context: attach.context } : eventContext(body)),
      // The declared role off the same seam read.
      ...(attach.role !== undefined ? { role: attach.role } : {}),
      ...(version !== undefined ? { version } : {}),
    }),
  );
  // CR-CRU-056 §S3 (C5) — the second stamped surface echoes its attachment on
  // exactly the same `context.cycleId` path as the run-ingest response.
  return evidenceResponse(
    { ok: true, changed: true, event: event.id, ...attachEcho(event) },
    { status: 201 },
  );
}

/**
 * The gate decisions the board records: the answers `no-mistakes axi respond
 * --action` accepts (approve, fix, skip), and `answer`, a review question
 * answered through `no-mistakes axi answer`.
 */
const GATE_DECISION_ACTIONS: ReadonlySet<string> = new Set(["approve", "fix", "skip", "answer"]);

/** An optional decision field: absent (or null), or a string. */
function optionalString(value: unknown): { ok: true; value?: string } | { ok: false } {
  if (value === undefined || value === null) return { ok: true };
  return typeof value === "string" ? { ok: true, value } : { ok: false };
}

/**
 * CR-CRU-162 §G4 — POST /api/v2/gate-decisions: one `axi respond` decision → its
 * own record, keyed by the no-mistakes run id. Refused with a 400 naming the
 * field before anything is stored; the caller and cycle-stamping rules are
 * `handleGates`' own (a registered caller, then the one attach seam).
 */
async function handleGateDecisions(store: Store, req: Request): Promise<Response> {
  const body = await readBody(req);
  if (body === null) return fail(400, "malformed JSON body");
  const pk = requireProject(store, body.projectKey);
  if ("fail" in pk) return pk.fail;

  const raw = body.decision;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return fail(400, "decision is required", { help: hints.gateDecisionFields });
  }
  const d = raw as Record<string, unknown>;
  if (typeof d.runId !== "string" || d.runId.length === 0) {
    return fail(400, "decision.runId is required — the no-mistakes run id", {
      help: hints.gateDecisionFields,
    });
  }
  if (typeof d.action !== "string" || !GATE_DECISION_ACTIONS.has(d.action)) {
    return fail(
      400,
      `decision.action is required, one of: ${[...GATE_DECISION_ACTIONS].join(", ")}`,
      { help: hints.gateDecisionFields },
    );
  }
  const findings = d.findings;
  if (
    findings !== undefined &&
    findings !== null &&
    !(Array.isArray(findings) && findings.every((id) => typeof id === "string"))
  ) {
    return fail(400, "decision.findings must be an array of finding ids", {
      help: hints.gateDecisionFields,
    });
  }
  const addedFinding = d.addedFinding;
  if (
    addedFinding !== undefined &&
    addedFinding !== null &&
    (typeof addedFinding !== "object" || Array.isArray(addedFinding))
  ) {
    return fail(400, "decision.addedFinding must be ONE JSON finding object", {
      help: hints.gateDecisionFields,
    });
  }
  const text: Record<"step" | "instructions" | "reason", string | undefined> = {
    step: undefined,
    instructions: undefined,
    reason: undefined,
  };
  for (const field of ["step", "instructions", "reason"] as const) {
    const parsed = optionalString(d[field]);
    if (!parsed.ok) {
      return fail(400, `decision.${field} must be a string`, { help: hints.gateDecisionFields });
    }
    text[field] = parsed.value;
  }
  // The same caller seam as /gates: refused BEFORE any touchAgent/record.
  const caller = requireRegisteredCaller(store, pk.key, body);
  if ("fail" in caller) return caller.fail;
  const { agentId } = caller;
  // ...and the same attach seam: a BOUND agent's decision is stamped from its
  // binding (validateUnbound stays false, exactly as a gate snapshot's).
  const attach = resolveIngestAttach(store, pk.key, agentId, body, false);
  if (attach.fail !== undefined) return attach.fail;
  // The caller's touch and the decision are stored as one.
  const decision = store.atomically(() =>
    store.recordGateDecision(
      pk.key,
      agentId,
      {
        runId: d.runId as string,
        action: d.action as GateDecisionAction,
        ...(text.step !== undefined ? { step: text.step } : {}),
        ...(Array.isArray(findings) ? { findings: findings as string[] } : {}),
        ...(typeof addedFinding === "object" && addedFinding !== null
          ? { addedFinding: addedFinding as Record<string, unknown> }
          : {}),
        ...(text.instructions !== undefined ? { instructions: text.instructions } : {}),
        ...(text.reason !== undefined ? { reason: text.reason } : {}),
      },
      {
        ...(attach.context !== undefined ? { context: attach.context } : eventContext(body)),
        ...(attach.role !== undefined ? { role: attach.role } : {}),
      },
    ),
  );
  // A decision is not an event: its id is answered as `decision`, and the
  // reply names the one read that shows it (the gate's), never the cycle's.
  return json(
    {
      ok: true,
      changed: true,
      decision: decision.id,
      ...attachEcho(decision),
      help: hints.afterGateDecision,
    },
    201,
  );
}

/**
 * CR-CRU-080 §S4 / CR-CRU-130 §S1 — a stated instant in epoch SECONDS, or
 * nothing. The CR-CRU-073 §S1 never-coerce rule, in one place now that three
 * fields (`releasedAt`, `targetAt`, `deliveredAt`) are held to it: a finite
 * positive number is carried verbatim, and anything else — a string, a zero, a
 * NaN — drops the FIELD rather than being coerced into a date nobody stated.
 */
function epochSeconds(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * A `cr-merged` landing's `mergedAt`: undefined when the post carries none
 * (the close's own marker), the merge date when it is a non-negative integer
 * of epoch seconds, else the refusal's reason. Unlike `epochSeconds` a
 * malformed value is never dropped: dropped, the post would be stored as an
 * unguarded marker instead of the guarded landing it asked to record.
 */
function landingMergedAt(value: unknown): number | string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
  return "`mergedAt` must be the merge's committer date in epoch seconds, a non-negative integer; nothing was recorded";
}

/**
 * CR-CRU-130 §S1 — the same instant, stated as a query parameter. An absent
 * parameter and an unreadable one are the same answer — no bound — so a
 * malformed `?targetBefore=soon` narrows nothing rather than silently
 * answering as if the caller had asked for everything before 1970.
 */
function epochParam(url: URL, name: string): number | undefined {
  const raw = url.searchParams.get(name);
  return raw === null ? undefined : epochSeconds(Number(raw));
}

/**
 * CR-CRU-084 §S1 — a well-formed `packages` MEMBER: an object whose `registry`,
 * `name` and `version` are all non-empty strings. The same bar a `crs` member
 * has to clear (`typeof === "string" && length > 0`), applied to each of the
 * three coordinates, because a half-identified artifact identifies nothing.
 */
/** A non-empty string, or nothing: the never-coerce rule for a free-text field. */
function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** A count: a finite non-negative integer, or nothing. */
function countOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/**
 * The fields a `pre-merge-gate` milestone records about the gate beyond its
 * verdict, counts and failing tests. Health states this list, so a client can
 * tell a board that keeps them before it posts them.
 */
export const GATE_MILESTONE_RECORD_FIELDS = ["scope", "suites", "scopeSelection", "wouldScope"] as const;

/** A gate's scope, suites and scope selections, each present only when posted and well-formed. */
interface GateScopeAndSuites {
  scope?: GateScope;
  suites?: GateSuiteEntry[];
  scopeSelection?: GateScopeSelection;
  wouldScope?: GateScopeSelection;
}

/** Whether a value is a list whose every member is a string. */
function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((t: unknown) => typeof t === "string");
}

/**
 * A gate's scope selection, keeping only its own keys, or the reason it is
 * ill-formed: `scope` is `full` or `scoped`; `reason` is `full-glob`,
 * `unmapped`, `all-ignored`, `no-narrowable-suite` or null; `base` a non-empty string;
 * `changedPaths` a count; `suites` maps each suite to a list of strings;
 * `full` and `unmapped` are lists of strings; `units`, `upstream` and
 * `ranWhole` are optional (see `gateScopeGraphFacts`). Nothing is coerced or
 * filtered: it reads back as posted.
 */
function gateScopeSelection(value: unknown, field: string): GateScopeSelection | string {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return `${field} must be an object {scope, reason, base, changedPaths, suites, full, unmapped}`;
  }
  const sel = value as Record<string, unknown>;
  if (sel.scope !== "full" && sel.scope !== "scoped") return `${field}.scope must be "full" or "scoped"`;
  if (
    sel.reason !== null &&
    sel.reason !== "full-glob" &&
    sel.reason !== "unmapped" &&
    sel.reason !== "all-ignored" &&
    sel.reason !== "no-narrowable-suite"
  ) {
    return `${field}.reason must be "full-glob", "unmapped", "all-ignored", "no-narrowable-suite" or null`;
  }
  const base = nonEmptyString(sel.base);
  if (base === undefined) return `${field}.base must be a non-empty string`;
  const changedPaths = countOf(sel.changedPaths);
  if (changedPaths === undefined) return `${field}.changedPaths must be a non-negative integer`;
  const suites = sel.suites;
  if (typeof suites !== "object" || suites === null || Array.isArray(suites)) {
    return `${field}.suites must be a map of suite name to a list of globs`;
  }
  for (const [name, globs] of Object.entries(suites)) {
    if (!isStringList(globs)) return `${field}.suites["${name}"] must be a list of strings`;
  }
  if (!isStringList(sel.full)) return `${field}.full must be a list of strings`;
  if (!isStringList(sel.unmapped)) return `${field}.unmapped must be a list of strings`;
  const derived = gateScopeGraphFacts(sel, field);
  if (typeof derived === "string") return derived;
  return {
    scope: sel.scope,
    reason: sel.reason,
    base,
    changedPaths,
    suites: suites as Record<string, string[]>,
    full: sel.full,
    unmapped: sel.unmapped,
    ...derived,
  };
}

/**
 * A map of each suite to a map of unit name to a list of strings (the changed
 * paths that led to the unit), or the reason it is ill-formed, naming `at`.
 */
function gateScopeUnitMap(value: unknown, at: string): Record<string, Record<string, string[]>> | string {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return `${at} must be a map of suite name to a map of units`;
  }
  for (const [suite, byUnit] of Object.entries(value)) {
    if (typeof byUnit !== "object" || byUnit === null || Array.isArray(byUnit)) {
      return `${at}["${suite}"] must be a map of unit name to a list of paths`;
    }
    for (const [unit, paths] of Object.entries(byUnit)) {
      if (!isStringList(paths)) return `${at}["${suite}"]["${unit}"] must be a list of strings`;
    }
  }
  return value as Record<string, Record<string, string[]>>;
}

/**
 * A scope selection's optional `units`, `upstream` and `ranWhole`, each
 * present only when posted, or the reason one is ill-formed: `units` maps
 * each suite to the units the change reaches, and `upstream` each suite to
 * the units its build also ran because the reached ones depend on them, both
 * as a `gateScopeUnitMap`; `ranWhole` maps each suite to a non-empty string
 * (why it ran whole). A `null` for any is ill-formed, not absent.
 */
function gateScopeGraphFacts(
  sel: Record<string, unknown>,
  field: string,
): Pick<GateScopeSelection, "units" | "upstream" | "ranWhole"> | string {
  const out: Pick<GateScopeSelection, "units" | "upstream" | "ranWhole"> = {};
  for (const key of ["units", "upstream"] as const) {
    if (sel[key] === undefined) continue;
    const map = gateScopeUnitMap(sel[key], `${field}.${key}`);
    if (typeof map === "string") return map;
    out[key] = map;
  }
  const ranWhole = sel.ranWhole;
  if (ranWhole !== undefined) {
    if (typeof ranWhole !== "object" || ranWhole === null || Array.isArray(ranWhole)) {
      return `${field}.ranWhole must be a map of suite name to a reason`;
    }
    for (const [suite, why] of Object.entries(ranWhole)) {
      if (nonEmptyString(why) === undefined) return `${field}.ranWhole["${suite}"] must be a non-empty string`;
    }
    out.ranWhole = ranWhole as Record<string, string>;
  }
  return out;
}

/** The non-empty strings of a list, or nothing when any member is not a string. */
function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  if (!value.every((t: unknown) => typeof t === "string")) return undefined;
  return value.filter((t: string) => t.length > 0);
}

/**
 * One suite entry, keeping only its own keys, or the reason it is ill-formed:
 * a non-empty `target`, an `outcome` of `pass`/`fail`, `passed` and `failed`
 * both counts or both absent (absent only on `fail`), and an optional
 * `failingTests` list of strings whose non-empty members are kept.
 */
function gateSuiteEntry(value: unknown, index: number): GateSuiteEntry | string {
  const at = `suites[${index}]`;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return `${at} must be an object`;
  }
  const entry = value as Record<string, unknown>;
  const target = nonEmptyString(entry.target);
  if (target === undefined) return `${at}.target must be a non-empty string`;
  if (entry.outcome !== "pass" && entry.outcome !== "fail") {
    return `${at}.outcome must be "pass" or "fail"`;
  }
  const countsAbsent = entry.passed === undefined && entry.failed === undefined;
  const passed = countOf(entry.passed);
  const failed = countOf(entry.failed);
  if (countsAbsent) {
    if (entry.outcome !== "fail") return `${at} must state passed and failed when its outcome is "pass"`;
  } else if (passed === undefined || failed === undefined) {
    return `${at}.passed and ${at}.failed must both be non-negative integers, or both absent`;
  }
  let failingTests: string[] | undefined;
  if (entry.failingTests !== undefined) {
    failingTests = stringList(entry.failingTests);
    if (failingTests === undefined) return `${at}.failingTests must be a list of strings`;
  }
  return {
    target,
    outcome: entry.outcome,
    ...(passed !== undefined && failed !== undefined ? { passed, failed } : {}),
    ...(failingTests !== undefined ? { failingTests } : {}),
  };
}

/**
 * A gate's `scope` and `suites`, or the reason either is ill-formed. Each is
 * optional, but a posted one is never coerced: `scope` is `full` or `scoped`,
 * and `suites` is a non-empty list of well-formed entries. A `null` for either
 * is ill-formed, not absent. `scopeSelection` and `wouldScope` are held to
 * the same rule.
 */
function gateScopeAndSuites(body: V2Body): GateScopeAndSuites | string {
  const out: GateScopeAndSuites = {};
  if (body.scope !== undefined) {
    if (body.scope !== "full" && body.scope !== "scoped") return `scope must be "full" or "scoped"`;
    out.scope = body.scope;
  }
  if (body.suites !== undefined) {
    if (!Array.isArray(body.suites) || body.suites.length === 0) {
      return "suites must be a non-empty list of suite entries";
    }
    const suites: GateSuiteEntry[] = [];
    for (const [index, value] of body.suites.entries()) {
      const entry = gateSuiteEntry(value, index);
      if (typeof entry === "string") return entry;
      suites.push(entry);
    }
    out.suites = suites;
  }
  for (const field of ["scopeSelection", "wouldScope"] as const) {
    if (body[field] === undefined) continue;
    const selection = gateScopeSelection(body[field], field);
    if (typeof selection === "string") return selection;
    out[field] = selection;
  }
  return out;
}

/**
 * Whether two commit names are the same commit as far as the board can tell
 * without git: equal, or one an abbreviation (a prefix of at least git's
 * minimum four characters) of the other, compared case-insensitively. A
 * closed plan holds its merge as `cr-close` was given it, often abbreviated,
 * while a landing recorded from its merge carries the full sha git resolved.
 */
function sameCommit(held: string, posted: string): boolean {
  const a = held.trim().toLowerCase();
  const b = posted.trim().toLowerCase();
  if (a.length === 0 || b.length === 0) return false;
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 4) return false;
  return a.startsWith(b) || b.startsWith(a);
}

/**
 * The refusal a lost-landing recording earns, or undefined when it may be
 * stored: the board must hold no landing for the CR (no closed plan with a
 * merge, no `cr-merged` record), and a stored release must name it.
 *
 * One landing the board holds is THIS one: a CR closed through `cr-close`
 * whose own `cr-merged` post failed holds a closed plan with a merge and no
 * record, and the marker it is missing is posted from that same merge commit
 * (`cr-close`'s remedy). That post is the closed plan's marker, so it is
 * stored, whether or not a release names the CR yet; any other commit for a
 * CR whose landing the board holds is still refused.
 */
function refuseLostLanding(
  store: Store,
  projectKey: string,
  cr: string,
  commit: string | undefined,
): Response | undefined {
  const closedWithMerge = store
    .listPlans(projectKey, { cr })
    .filter((plan) => plan.status === "closed" && plan.merge !== undefined);
  const heldByPlan = closedWithMerge.length > 0;
  const heldByRecord = store.listMilestonesByType(projectKey, "cr-merged", undefined, cr).length > 0;
  if (
    heldByPlan &&
    !heldByRecord &&
    commit !== undefined &&
    closedWithMerge.some((plan) => sameCommit(plan.merge!.commit, commit))
  ) {
    return undefined;
  }
  if (heldByPlan || heldByRecord) {
    // A record is named first: with one held, any further post is refused
    // for it, whatever plan the CR closed with.
    const held = heldByRecord ? "a cr-merged record" : "a closed plan with a merge";
    return fail(409, `the board already holds the landing of ${cr} (${held}) — nothing was recorded`, {
      help: milestoneHints.landingHeld(cr),
    });
  }
  const named = store.listReleases(projectKey).some((release) => release.crs?.includes(cr) === true);
  if (!named) {
    return fail(409, `no stored release names ${cr}, so it has no lost landing to record — nothing was recorded`, {
      help: milestoneHints.landingUnshipped(cr),
    });
  }
  return undefined;
}

/**
 * A `pre-merge-gate` milestone's verdict, counts and failing tests, carried
 * only when the verdict is a literal `pass`/`fail` and both counts are
 * well-formed: a half-stated verdict states nothing. `failingTests` keeps its
 * non-empty string members and is carried only when something failed. The
 * gate's already-validated scope and suites ride beside the verdict, and are
 * dropped with it.
 */
function gateMilestoneFields(body: V2Body, scoped: GateScopeAndSuites): GateMilestoneFields | undefined {
  const passed = countOf(body.passed);
  const failed = countOf(body.failed);
  if ((body.outcome !== "pass" && body.outcome !== "fail") || passed === undefined || failed === undefined) {
    return undefined;
  }
  const failingTests = Array.isArray(body.failingTests)
    ? body.failingTests.filter((t: unknown): t is string => typeof t === "string" && t.length > 0)
    : undefined;
  return {
    outcome: body.outcome,
    passed,
    failed,
    ...(failed > 0 && failingTests !== undefined ? { failingTests } : {}),
    ...(scoped.scope !== undefined ? { scope: scoped.scope } : {}),
    ...(scoped.suites !== undefined ? { suites: scoped.suites } : {}),
    ...(scoped.scopeSelection !== undefined ? { scopeSelection: scoped.scopeSelection } : {}),
    ...(scoped.wouldScope !== undefined ? { wouldScope: scoped.wouldScope } : {}),
  };
}

function isPackageRef(entry: unknown): entry is PackageRef {
  if (typeof entry !== "object" || entry === null) return false;
  const { registry, name, version } = entry as Record<string, unknown>;
  return (
    typeof registry === "string" &&
    registry.length > 0 &&
    typeof name === "string" &&
    name.length > 0 &&
    typeof version === "string" &&
    version.length > 0
  );
}

/** §S4b/§S4c — POST /api/v2/milestones: a workflow marker → a milestone event. */
async function handleMilestones(store: Store, req: Request): Promise<Response> {
  const body = await readBody(req);
  if (body === null) return fail(400, "malformed JSON body");
  const pk = requireProject(store, body.projectKey);
  if ("fail" in pk) return pk.fail;

  // CR-CRU-130 §S4 — what THIS project may record: the words it declared, the
  // seed it started from and the reserved pair, resolved once and used for
  // both the membership test and the refusal that publishes the set.
  const accepted = store.acceptedMilestoneTypes(pk.key);
  if (typeof body.type !== "string" || body.type.length === 0) {
    return fail(400, "type is required", { help: milestoneHints.types(accepted) });
  }
  if (!accepted.includes(body.type)) {
    return fail(400, `type must be one of: ${accepted.join(", ")}`, {
      help: milestoneHints.types(accepted),
    });
  }
  // CR-CRU-056 §S2b — milestones are a workflow verb: a live registered
  // caller is required (refused BEFORE the event is recorded).
  const caller = requireRegisteredCaller(store, pk.key, body);
  if ("fail" in caller) return caller.fail;
  const { agentId } = caller;
  // CR-CRU-140 §S3 — milestones are the THIRD stamped surface, and were the
  // one that never asked: this route read `eventContext(body)` alone, so a
  // milestone filed by a registered, cycle-BOUND agent was stored with no
  // cycle and was ABSENT from the cycle-evidence read its own §S1 help[]
  // advertises — a hint that lies, which this CR's Risk calls worse than no
  // hint. Nothing new is introduced here: it is the SAME CR-CRU-056 §S3 seam
  // `/gates` and `/runs/compile` call, on the same terms. `validateUnbound`
  // stays FALSE because this route never ran CR-CRU-024 §S7's
  // explicit-context validation either, so an UNBOUND poster's context still
  // passes through verbatim.
  const attach = resolveIngestAttach(store, pk.key, agentId, body, false);
  if (attach.fail !== undefined) return attach.fail;
  // The provenance field only the ceremony can compute (it stands in the repo
  // with git): `releasedAt`, the tag's own commit date in epoch SECONDS,
  // carried verbatim. `crs`, the CR ids the reporter says its tag range
  // merged, is read only to cross-check the board's derived list and is never
  // stored. Both are carried only when well-formed, never coerced — a finite
  // positive number, and the non-empty strings of an array. An EMPTY array is
  // meaningful and kept: it says the reporter found none, which differs from a
  // board that holds some.
  const releasedAt = epochSeconds(body.releasedAt);
  // CR-CRU-130 §S1 — a milestone is a dated GOAL, so the route carries what it
  // is due (`targetAt`) and when it was met (`deliveredAt`) for EVERY type it
  // accepts, on exactly the same never-coerce terms as `releasedAt` above.
  // Carried, not derived: an absent date stays absent all the way to the
  // column, because "undated" and "outstanding" are the states these fields
  // exist to express.
  const targetAt = epochSeconds(body.targetAt);
  const deliveredAt = epochSeconds(body.deliveredAt);
  const crs = Array.isArray(body.crs)
    ? body.crs.filter((cr: unknown): cr is string => typeof cr === "string" && cr.length > 0)
    : undefined;
  // CR-CRU-084 §S1 — and the packages the release DELIVERED, carried the same
  // way and for the same reason: only the ceremony knows what its publish jobs
  // put on a registry, and Crucible never verifies that a publish happened
  // (spec Non-goals) — so the route stores what it was given, verbatim.
  //
  // Never-coerce at BOTH granularities `crs` uses above: a value that is not
  // an ARRAY drops the whole FIELD (the record carries no key, never the empty
  // array AC4 makes mean "delivered nothing"), while an array drops its
  // ill-formed MEMBERS and keeps the well-formed ones — an entry being
  // well-formed exactly when `registry`, `name` and `version` are all
  // non-empty strings. Nothing is ever stringified or filled in, and nothing
  // is fatal: a published release must not be blocked by a reporting gap.
  const packages = Array.isArray(body.packages)
    ? body.packages.filter(isPackageRef)
    : undefined;
  // CR-CRU-080 §S3 — a replayed release (identical type/label/commit) is the
  // store's idempotent no-op, echoed as the codebase's uniform "nothing
  // changed" answer with the event already held, never a second row. Its
  // provenance is the FIRST recording's: a replay re-computes nothing.
  //
  // CR-CRU-081 §S3 — unless the caller asks, in this request, for the held
  // record's provenance to be RE-DERIVED. The opt-in is a literal `true` and
  // nothing else (the CR-CRU-073 §S1 never-coerce rule): a missing, absent or
  // merely truthy field is an ordinary post, so the replay is what an
  // accident gets. The route carries the flag; deciding what a repair means
  // stays in the store, next to the dedup it is the exception to.
  const repairProvenance = body.repairProvenance === true;
  // A gate's scope and suites are refused whole when either is ill-formed,
  // before anything is recorded: a verdict-bearing field half-stated states
  // nothing, and storing the rest would read as a different gate.
  const scoped = gateScopeAndSuites(body);
  if (typeof scoped === "string") return fail(400, scoped, { help: milestoneHints.gateShape() });
  const gate = gateMilestoneFields(body, scoped);
  // A release gate's snapshot is refused whole when any field is ill-formed,
  // and filed only under a release the board holds, proposed or shipped.
  const releaseGate = body.type === "release-gate" ? releaseGateRecord(body.releaseGate) : undefined;
  if (typeof releaseGate === "string") return fail(400, releaseGate, { help: milestoneHints.releaseGateShape() });
  if (releaseGate !== undefined) {
    const label = typeof body.label === "string" ? body.label : "";
    const held = [...store.listReleases(pk.key), ...store.listReleaseProposals(pk.key)];
    if (!held.some((record) => record.label === label)) {
      return fail(404, `no release ${label} in project ${pk.key}`, { help: milestoneHints.releaseGateLabel(label) });
    }
  }
  const acceptedFailingGateReason = nonEmptyString(body.acceptedFailingGateReason);
  // A `cr-merged` post carrying its merge date records a shipped CR's lost
  // landing; the close's own marker carries none and is not guarded here.
  // A `mergedAt` that is present but not a non-negative integer (epoch
  // seconds) is refused whole rather than dropped: dropped, the post would be
  // stored as the close's unguarded marker. A landing names its CR in
  // `label`, so one without it is refused too, before any guard reads it.
  const mergedAt = body.type === "cr-merged" ? landingMergedAt(body.mergedAt) : undefined;
  if (typeof mergedAt === "string") return fail(400, mergedAt, { help: milestoneHints.landingShape() });
  if (mergedAt !== undefined) {
    if (typeof body.label !== "string" || body.label.trim().length === 0) {
      return fail(
        400,
        "`label` is required on a cr-merged landing recorded from its merge — the CR id it lands; nothing was recorded",
        { help: milestoneHints.landingShape() },
      );
    }
    const commit = typeof body.commit === "string" ? body.commit : undefined;
    const refused = refuseLostLanding(store, pk.key, body.label, commit);
    if (refused !== undefined) return refused;
  }
  let written: ReturnType<Store["recordMilestoneEvent"]>;
  try {
    // The caller's touch and the milestone are stored as one.
    const type = body.type;
    written = store.atomically(() => store.recordMilestoneEvent(pk.key, agentId, type, {
      ...(gate !== undefined ? { gate } : {}),
      ...(acceptedFailingGateReason !== undefined ? { acceptedFailingGateReason } : {}),
      ...(mergedAt !== undefined ? { mergedAt } : {}),
      ...(releaseGate !== undefined ? { releaseGate } : {}),
      ...(typeof body.label === "string" ? { label: body.label } : {}),
      ...(typeof body.commit === "string" ? { commit: body.commit } : {}),
      ...(releasedAt !== undefined ? { releasedAt } : {}),
      ...(targetAt !== undefined ? { targetAt } : {}),
      ...(deliveredAt !== undefined ? { deliveredAt } : {}),
      ...(packages !== undefined ? { packages } : {}),
      ...(crs !== undefined ? { carriesCrs: true } : {}),
      ...(repairProvenance ? { repairProvenance } : {}),
      // CR-CRU-140 §S3 — the resolved attachment, on exactly the `/gates`
      // terms: the binding is the FALLBACK, so a caller who stated a context
      // keeps it (the seam merges the bound cycle into what was stated, and
      // refuses outright when the two name different cycles), and an unbound
      // poster's body context is carried verbatim as before.
      ...(attach.context !== undefined ? { context: attach.context } : eventContext(body)),
    }));
  } catch (error) {
    // A repair that matched no delivered record of its label wrote nothing:
    // the answer names the commits the label holds, so the caller can re-run
    // naming the one it meant. A repair with no label leaves `<label>` for
    // the caller to fill in.
    if (error instanceof UnmatchedRepairError) {
      return fail(409, error.message, {
        heldCommits: error.heldCommits,
        help: milestoneHints.unmatchedRepair(error.label ?? "<label>"),
      });
    }
    throw error;
  }
  // A release's CRs are derived by the board, so a `crs` in the body is never
  // stored: it is a cross-check against the derived list, read after the
  // write, and a difference is a warning naming each side — never a refusal.
  const { event, changed } = written;
  const differ =
    body.type === "release" && typeof body.label === "string" && crs !== undefined
      ? crsDifference(body.label, crs, store.derivedReleaseCrs(pk.key).get(body.label)?.crs ?? [])
      : undefined;
  return evidenceResponse(
    {
      ok: true,
      changed,
      event: event.id,
      ...(differ !== undefined ? { warnings: [differ.warning], crsDiffer: differ.sides } : {}),
    },
    { status: changed ? 201 : 200 },
  );
}

/**
 * A release post's `crs` compared with the board's derived list, as sets:
 * undefined when they hold the same CRs, else the `crs-differ` warning and
 * the CRs only on each side.
 */
function crsDifference(
  label: string,
  call: string[],
  board: string[],
): { warning: { code: string; detail: string }; sides: { onlyInCall: string[]; onlyOnBoard: string[] } } | undefined {
  const onBoard = new Set(board);
  const inCall = new Set(call);
  const onlyInCall = [...inCall].filter((cr) => !onBoard.has(cr));
  const onlyOnBoard = [...onBoard].filter((cr) => !inCall.has(cr));
  if (onlyInCall.length === 0 && onlyOnBoard.length === 0) return undefined;
  const side = (crs: string[]): string => (crs.length > 0 ? crs.join(", ") : "none");
  return {
    warning: {
      code: "crs-differ",
      detail:
        `release ${label}: --crs differs from the board's list — only in the call: ` +
        `${side(onlyInCall)}; only on the board: ${side(onlyOnBoard)}`,
    },
    sides: { onlyInCall, onlyOnBoard },
  };
}

// ── CR-CRU-011 §S0 — cycle-plan routes (plans are NOT events) ───────────────

const CYCLE_KINDS: ReadonlySet<string> = new Set<CycleKind>(["red-green", "verify", "fix"]);

const CYCLE_STATUSES: ReadonlySet<string> = new Set<CycleStatus>([
  "pending",
  "active",
  "done",
  "skipped",
  "failed",
]);

/** Plan/cycle path ids are numeric; anything else can never exist → 404 path. */
function numericId(raw: string): number | null {
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

interface CycleInput {
  label: string;
  kind: CycleKind;
}

/** §S0 — one {label, kind?} cycle body; the error names the offending field. */
function parseCycleInput(raw: unknown): CycleInput | { error: string } {
  if (typeof raw !== "object" || raw === null) {
    return { error: "cycles entries must be objects with a label" };
  }
  const { label, kind } = raw as { label?: unknown; kind?: unknown };
  if (typeof label !== "string" || label.length === 0) {
    return { error: "label is required" };
  }
  if (kind === undefined) {
    // §S0 — omitted kind defaults to red-green.
    return { label, kind: "red-green" };
  }
  if (typeof kind !== "string" || !CYCLE_KINDS.has(kind)) {
    return { error: `invalid kind: ${String(kind)} (expected red-green | verify | fix)` };
  }
  return { label, kind: kind as CycleKind };
}

/** POST …/plans — file the cycle plan. 201; one OPEN plan per cr → 400. */
async function handlePlanFile(store: Store, key: string, req: Request): Promise<Response> {
  const pk = requireProject(store, key);
  if ("fail" in pk) return pk.fail;
  const body = await readBody(req);
  if (body === null) return fail(400, "malformed JSON body", { help: hints.malformedBody });
  // CR-CRU-056 §S2b — workflow verbs require a live registered caller.
  const caller = requireRegisteredCaller(store, pk.key, body);
  if ("fail" in caller) return caller.fail;
  if (typeof body.cr !== "string" || body.cr.length === 0) {
    return fail(400, "cr is required", { help: hints.planFileInput });
  }
  if (!Array.isArray(body.cycles) || body.cycles.length === 0) {
    return fail(400, "cycles must be a non-empty array", { help: hints.planFileInput });
  }
  const cycles: CycleInput[] = [];
  for (const raw of body.cycles) {
    const parsed = parseCycleInput(raw);
    if ("error" in parsed) return fail(400, parsed.error, { help: hints.cycleInput });
    cycles.push(parsed);
  }
  // CR-CRU-021 §S6.11 — additive optional title: stored verbatim when a
  // string, 400 naming the field on any other present type.
  if (body.title !== undefined && typeof body.title !== "string") {
    return fail(400, "title must be a string", { help: hints.planFileInput });
  }
  const title = typeof body.title === "string" ? body.title : undefined;
  // §S6 re-baseline (cycle 19) — additive optional orchestrator identity:
  // stored verbatim when a string, 400 naming the field on any other
  // present type (same contract as title).
  if (body.orchestrator !== undefined && typeof body.orchestrator !== "string") {
    return fail(400, "orchestrator must be a string", { help: hints.planFileInput });
  }
  const orchestrator =
    typeof body.orchestrator === "string" ? body.orchestrator : undefined;
  // Cycle 13 gap 3 — a numeric wave is coerced to its decimal string; any
  // other non-string present type → 400 naming the field.
  if (body.wave !== undefined && typeof body.wave !== "string" && typeof body.wave !== "number") {
    return fail(400, "wave must be a string", { help: hints.planFileInput });
  }
  const wave =
    typeof body.wave === "string"
      ? body.wave
      : typeof body.wave === "number"
        ? String(body.wave)
        : undefined;
  const track = typeof body.track === "string" ? body.track : undefined;
  // CR-CRU-121 §S1 — the optional `release` that makes filing a plan a ROADMAP
  // declaration too. ABSENT, nothing below happens and this route is what it
  // was before this CR: no queue read beyond the wave scope, no queue write,
  // no new response keys (D4's "a CR can be born mid-release" stays possible).
  //
  // PRESENT, the request IS `cr-plan`'s declaration, so it is answered by
  // `cr-plan`'s OWN functions, in `cr-plan`'s order — the requiredness of a
  // wave and a title, then membership, then the dependency ring — and a second
  // wording of any of them is exactly the drift this CR exists to prevent.
  // Each check refuses the WHOLE request, all of them before any write.
  const release = body.release ?? undefined;
  let entry: QueuePlanInput | undefined;
  if (release !== undefined) {
    if (typeof release !== "string" || release.length === 0) {
      return fail(400, RELEASE_REQUIRED);
    }
    if (wave === undefined || wave.length === 0) {
      return fail(400, "`wave` is required — the wave within the release");
    }
    if (title === undefined || title.length === 0) {
      return fail(400, "`title` is required — the CR's brief");
    }
    const membership = declareMembership(
      liveProposalLabels(store, pk.key),
      { release, cr: body.cr },
      undefined,
      recordedReleaseClaiming(store, pk.key),
    );
    if ("fail" in membership) return membership.fail;
    const cycle = refuseDependencyCycle(store.listQueue(pk.key), [body.cr]);
    if (cycle !== null) return cycle;
    entry = { cr: body.cr, release, wave, title };
  }
  // CR-CRU-116 §S1/§S2/§S3 — the WAVE scope, asked BEFORE the write so a
  // refusal leaves nothing behind: one wave holds open work, and waves open in
  // ascending order. `already-active` before `out-of-order`, both read off the
  // QUEUE entry (never `body.wave`, which is the caller's snapshot), answered
  // in this route's existing 400 shape with the code the cycle scope declares.
  const waveScope = store.waveScopeRefusal(pk.key, body.cr);
  if (waveScope !== undefined) {
    return fail(400, waveScope.error, {
      code: waveScope.code,
      help:
        waveScope.code === "already-active"
          ? waveHints.alreadyActive(waveScope.waveRef, waveScope.crRef, store.isMultiTrack(pk.key))
          : waveHints.outOfOrder(waveScope.waveRef, waveScope.crRef),
    });
  }
  // One lane holds one open CR: after the wave scope (its answers keep their
  // precedence) and before any write, so a refusal stores nothing — neither
  // the plan nor a release's queue row. The requested cr's own open plan is
  // not counted; `filePlan` answers a re-file.
  const holder = store.openLaneHolder(pk.key, body.cr, track);
  if (holder !== undefined) {
    return fail(
      409,
      `${holder.cr} has an open plan (plan ${holder.planId}) on ${holder.lane === null ? "this plan's lane" : `lane ${holder.lane}`} — ` +
        `one lane holds one open CR at a time`,
      {
        code: IN_FLIGHT,
        openCr: holder.cr,
        openPlanId: holder.planId,
        lane: holder.lane,
        help: laneHints.inFlight(holder.cr),
      },
    );
  }
  const planInput = {
    cr: body.cr,
    ...(title !== undefined ? { title } : {}),
    ...(orchestrator !== undefined ? { orchestrator } : {}),
    ...(wave !== undefined ? { wave } : {}),
    ...(track !== undefined ? { track } : {}),
    cycles,
  };
  // CR-CRU-121 §S1 — when a release was declared, the queue row and the plan
  // land in ONE transaction: a refusal from EITHER half (and `filePlan`'s
  // duplicate-open-plan refusal is the reachable one) leaves NEITHER behind,
  // so the board never holds a registration for a plan that was refused.
  let registration: QueueSeqReport & { changed: boolean } | undefined;
  let plan: Plan | PlanOpError;
  if (entry === undefined) {
    // The plan and its cycles are stored as one.
    plan = store.atomically(() => store.filePlan(pk.key, planInput));
  } else {
    // `cr-plan`'s own catch: a wave whose seq block is full refuses in
    // `wave-sequence`'s envelope, with nothing written.
    let written: ReturnType<Store["filePlanRegistering"]>;
    try {
      written = store.filePlanRegistering(pk.key, entry, planInput, declarationAuthor(caller));
    } catch (error) {
      if (error instanceof QueueWaveOverflowError) return waveOverflow(error);
      throw error;
    }
    if ("error" in written) {
      plan = written;
    } else {
      registration = written.report;
      plan = written.plan;
    }
  }
  if ("error" in plan) return fail(400, plan.error, { help: hints.duplicateOpenPlan });
  return json(
    {
      ok: true,
      changed: true,
      planId: plan.planId,
      cr: plan.cr,
      status: plan.status,
      ...(plan.title !== undefined ? { title: plan.title } : {}),
      ...(plan.orchestrator !== undefined ? { orchestrator: plan.orchestrator } : {}),
      ...(plan.wave !== undefined ? { wave: plan.wave } : {}),
      ...(plan.track !== undefined ? { track: plan.track } : {}),
      cycles: plan.cycles,
      // CR-CRU-121 §S1 — the union of both routes' answers, present EXACTLY
      // when a release was declared: `converged` is `cr-plan`'s word for "this
      // call wrote nothing new" (§S7), and `entry` is the queue row the board
      // now holds, read back rather than echoed.
      ...(registration !== undefined
        ? {
            converged: !registration.changed,
            entry: queueRead(store, pk.key).entries.find((row) => row.cr === plan.cr),
          }
        : {}),
    },
    201,
  );
}

/** POST …/plans/<planId>/cycles — append a cycle to an OPEN plan. */
async function handleCycleAppend(
  store: Store,
  key: string,
  planIdRaw: string,
  req: Request,
): Promise<Response> {
  const pk = requireProject(store, key);
  if ("fail" in pk) return pk.fail;
  const planId = numericId(planIdRaw);
  if (planId === null) {
    return fail(404, `plan not found: ${planIdRaw}`, { help: hints.planCycleNotFound });
  }
  const body = await readBody(req);
  if (body === null) return fail(400, "malformed JSON body", { help: hints.malformedBody });
  // CR-CRU-056 §S2b — workflow verbs require a live registered caller.
  const caller = requireRegisteredCaller(store, pk.key, body);
  if ("fail" in caller) return caller.fail;
  const parsed = parseCycleInput(body);
  if ("error" in parsed) return fail(400, parsed.error, { help: hints.cycleInput });
  // CR-CRU-024 §S3.1 — optional `before: <cycleId>` inserts the new cycle
  // immediately before that sibling; omitted → plain append (unchanged).
  const beforeRaw = (body as { before?: unknown }).before;
  let before: number | undefined;
  if (beforeRaw !== undefined) {
    if (typeof beforeRaw !== "number" || !Number.isInteger(beforeRaw)) {
      return fail(400, `invalid before: ${String(beforeRaw)} (expected a cycle id)`, {
        help: hints.cycleInput,
      });
    }
    before = beforeRaw;
  }
  // CR-CRU-165 §S1 — a FIX append after a done VERIFY needs nothing more (the
  // store holds the VERIFY rule); an insert-before or an append of any other
  // kind is a recorded plan change: orchestrator-only, with its record.
  let change: ChangeRecord | undefined;
  if (before !== undefined || parsed.kind !== "fix") {
    const record = requirePlanChange(
      store,
      pk.key,
      body,
      before !== undefined ? "inserting a cycle" : `appending a ${parsed.kind} cycle`,
    );
    if ("fail" in record) return record.fail;
    change = record;
  }
  const cycle = store.atomically(() => store.appendCycle(pk.key, planId, parsed, before, change));
  if ("error" in cycle) {
    const help =
      cycle.code === "insert-before-active"
        ? cycleHints.insertBeforeActive(cycle.cycleRef!)
        : cycle.notFound === true
          ? hints.planCycleNotFound
          : (planChangeHelp(planId, cycle) ?? hints.closedPlan);
    return fail(cycle.notFound === true ? 404 : 400, cycle.error, { help });
  }
  return json(
    {
      ok: true,
      changed: true,
      ...cycle,
      // §S4 (N1) — the plan's own CR, so a client that named the
      // plan directly can label its envelope without reading the board.
      cr: store.planCr(pk.key, planId),
      ...(change !== undefined ? { warnings: [PROCESS_FAILURE_WARNING] } : {}),
    },
    201,
  );
}

/** PATCH …/plans/<planId>/cycles/<id> — §S0 transitions (legal table in the store). */
async function handleCycleTransition(
  store: Store,
  key: string,
  planIdRaw: string,
  cycleIdRaw: string,
  req: Request,
): Promise<Response> {
  const pk = requireProject(store, key);
  if ("fail" in pk) return pk.fail;
  const planId = numericId(planIdRaw);
  if (planId === null) {
    return fail(404, `plan not found: ${planIdRaw}`, { help: hints.planCycleNotFound });
  }
  const cycleId = numericId(cycleIdRaw);
  if (cycleId === null) {
    return fail(404, `cycle not found: ${cycleIdRaw}`, { help: hints.planCycleNotFound });
  }
  const body = await readBody(req);
  if (body === null) return fail(400, "malformed JSON body", { help: hints.malformedBody });
  // CR-CRU-056 §S2b — workflow verbs require a live registered caller.
  const caller = requireRegisteredCaller(store, pk.key, body);
  if ("fail" in caller) return caller.fail;
  // CR-CRU-024 §S3.2 — the PATCH carries EITHER {status} (transition) or {label}
  // (rename), never both: one mutation per call.
  const hasStatus = body.status !== undefined;
  const hasLabel = body.label !== undefined;
  if (hasStatus && hasLabel) {
    return fail(400, "one mutation per call: send either {status} or {label}, not both", {
      help: hints.cycleOneMutation,
    });
  }
  if (hasLabel) {
    if (typeof body.label !== "string" || body.label.length === 0) {
      return fail(400, "label must be a non-empty string", { help: hints.cycleInput });
    }
    // CR-CRU-165 §S1 — a rename is a recorded plan change.
    const record = requirePlanChange(store, pk.key, body, `renaming cycle ${cycleId}`);
    if ("fail" in record) return record.fail;
    const label = body.label;
    const edited = store.atomically(() => store.editCycleLabel(pk.key, planId, cycleId, label, record));
    if ("error" in edited) {
      const help =
        edited.code === "locked"
          ? hints.cycleLocked
          : edited.code === "immutable-history"
            ? hints.cycleImmutable
            : hints.planCycleNotFound;
      return fail(edited.notFound === true ? 404 : 400, edited.error, { help });
    }
    return json({ ok: true, changed: true, cycle: edited, warnings: [PROCESS_FAILURE_WARNING] });
  }
  if (typeof body.status !== "string" || !CYCLE_STATUSES.has(body.status)) {
    return fail(
      400,
      `invalid status: ${String(body.status)} (expected pending | active | done | skipped | failed)`,
      { help: hints.cycleStatus },
    );
  }
  // CR-CRU-165 §S2 — the route half of cycle-skip: the same guards as the
  // verb, so the route cannot be used to get round it.
  let change: ChangeRecord | undefined;
  if (body.status === "skipped") {
    const record = requirePlanChange(store, pk.key, body, `skipping cycle ${cycleId}`);
    if ("fail" in record) return record.fail;
    change = record;
  }
  const status = body.status as CycleStatus;
  const cycle = store.atomically(() => store.transitionCycle(pk.key, planId, cycleId, status, change));
  if ("error" in cycle) {
    // CR-CRU-024 §S4 — attach the help[] matching the store's refusal code.
    const help =
      cycle.code === "out-of-order"
        ? cycleHints.outOfOrder(cycle.cycleRef!)
        : cycle.code === "already-active"
          ? cycleHints.alreadyActive(cycle.cycleRef!)
          : cycle.code === "illegal-transition"
            ? hints.illegalCycleTransition
            : (planChangeHelp(planId, cycle) ?? hints.planCycleNotFound);
    return fail(cycle.notFound === true ? 404 : 400, cycle.error, { help });
  }
  return json({
    ok: true,
    changed: true,
    cycle,
    ...(change !== undefined ? { warnings: [PROCESS_FAILURE_WARNING] } : {}),
  });
}

/** PATCH …/plans/<planId> — the CR close (feature merge). */
async function handlePlanClose(
  store: Store,
  key: string,
  planIdRaw: string,
  req: Request,
): Promise<Response> {
  const pk = requireProject(store, key);
  if ("fail" in pk) return pk.fail;
  const planId = numericId(planIdRaw);
  if (planId === null) {
    return fail(404, `plan not found: ${planIdRaw}`, { help: hints.planCycleNotFound });
  }
  const body = await readBody(req);
  if (body === null) return fail(400, "malformed JSON body", { help: hints.malformedBody });
  // CR-CRU-056 §S2b — close AND backfill require a live registered caller.
  const caller = requireRegisteredCaller(store, pk.key, body);
  if ("fail" in caller) return caller.fail;
  // §S6 re-baseline (cycle 19) — one-field orchestrator backfill: a PATCH
  // body carrying `orchestrator` with NO `status` stamps an OPEN plan (the
  // executing plan); closed plans → 400, mirroring the close validation.
  if (body.status === undefined && body.orchestrator !== undefined) {
    if (typeof body.orchestrator !== "string") {
      return fail(400, "orchestrator must be a string", { help: hints.planFileInput });
    }
    const orchestrator = body.orchestrator;
    const stamped = store.atomically(() => store.stampOrchestrator(pk.key, planId, orchestrator));
    if ("error" in stamped) {
      return fail(stamped.notFound === true ? 404 : 400, stamped.error, {
        help: stamped.notFound === true ? hints.planCycleNotFound : hints.closedPlan,
      });
    }
    return json({ ok: true, changed: true, plan: stamped });
  }
  // CR-CRU-031 §S1 — one-field `wave` backfill: a PATCH body carrying `wave`
  // with NO `status` stamps the wave on OPEN and CLOSED plans alike (waves are
  // assigned retroactively). A numeric wave coerces to its decimal string,
  // matching the POST /plans path; a non-string-non-number → 400 naming wave.
  if (body.status === undefined && body.wave !== undefined) {
    if (typeof body.wave !== "string" && typeof body.wave !== "number") {
      return fail(400, "wave must be a string", { help: hints.planFileInput });
    }
    const wave = typeof body.wave === "string" ? body.wave : String(body.wave);
    const stamped = store.atomically(() => store.stampWave(pk.key, planId, wave));
    if ("error" in stamped) {
      return fail(stamped.notFound === true ? 404 : 400, stamped.error, {
        help: hints.planCycleNotFound,
      });
    }
    return json({ ok: true, changed: true, plan: stamped });
  }
  if (body.status !== "closed") {
    return fail(400, `status must be "closed" to close a plan`, { help: hints.closedPlan });
  }
  let merge: PlanMerge | undefined;
  if (body.merge !== undefined) {
    const stated =
      typeof body.merge === "object" && body.merge !== null
        ? (body.merge as { commit?: unknown; acceptedFailingGateReason?: unknown })
        : {};
    const commit = stated.commit;
    if (typeof commit !== "string" || commit.length === 0) {
      return fail(400, "merge.commit must be a non-empty string", { help: hints.closedPlan });
    }
    // The reason a CR closes over a pre-merge gate that was not green: OPTIONAL,
    // and when stated it must say something: an empty reason is no reason.
    const reason = stated.acceptedFailingGateReason;
    if (reason !== undefined && (typeof reason !== "string" || reason.length === 0)) {
      return fail(400, "merge.acceptedFailingGateReason must be a non-empty string", {
        help: hints.closedPlan,
      });
    }
    merge = { commit, ...(reason !== undefined ? { acceptedFailingGateReason: reason } : {}) };
  }
  // OPTIONAL; when given, a whole number of 0 or more, refused before any write.
  const lateSpecEdits = body.lateSpecEdits;
  if (
    lateSpecEdits !== undefined &&
    (typeof lateSpecEdits !== "number" || !Number.isInteger(lateSpecEdits) || lateSpecEdits < 0)
  ) {
    return fail(
      400,
      `lateSpecEdits must be a whole number of 0 or more (got ${JSON.stringify(lateSpecEdits)})`,
      { help: hints.closedPlan },
    );
  }
  const plan = store.atomically(() => store.closePlan(pk.key, planId, merge, lateSpecEdits));
  if ("error" in plan) {
    return fail(
      plan.notFound === true ? 404 : 400,
      plan.error,
      plan.notFound === true
        ? { help: hints.planCycleNotFound }
        : plan.openCycleIds !== undefined
          ? {
              openCycles: plan.openCycleIds,
              // CR-CRU-048 §S2 — additive labelled form; `openCycles` stays the
              // id-only list existing callers read.
              blockingCycles: plan.openCycleRefs ?? [],
              help: hints.nonTerminalCycles,
            }
          : { help: hints.closedPlan },
    );
  }
  return json({ ok: true, changed: true, plan });
}

/**
 * CR-CRU-024 §S5.1 — POST …/plans/<planId>/checkpoint — fold the plan's
 * ACTIVE cycle's epoch NOW (one durable write, no cadence-window loss) and
 * re-anchor. 200 {ok:true, changed:true} with an active cycle, {changed:false}
 * with none; an unknown plan → 404 + help[].
 */
async function handlePlanCheckpoint(
  store: Store,
  key: string,
  planIdRaw: string,
  req: Request,
): Promise<Response> {
  const pk = requireProject(store, key);
  if ("fail" in pk) return pk.fail;
  // CR-CRU-056 §S2b — checkpoint requires a live registered caller (any
  // role — a bound TDD agent checkpoints its own plan too, not just the
  // orchestrator). An absent/unparseable body carries no agentId → refused.
  const body = (await readBody(req)) ?? {};
  const caller = requireRegisteredCaller(store, pk.key, body);
  if ("fail" in caller) return caller.fail;
  const planId = numericId(planIdRaw);
  if (planId === null) {
    return fail(404, `plan not found: ${planIdRaw}`, { help: hints.planCycleNotFound });
  }
  const result = store.checkpointPlan(pk.key, planId);
  if ("error" in result) {
    return fail(404, result.error, { help: hints.planCycleNotFound });
  }
  return json({ ok: true, changed: result.changed });
}

/**
 * CR-CRU-024 §S6 — POST …/plans/<planId>/abort — user-approval-gated workflow
 * abort. The approval gate is the FIRST refusal on this route (checked BEFORE
 * plan existence): a body without `userApproved: true` → 409 + discouraging
 * help[], even for an unknown plan (an unapproved abort never leaks past the
 * gate as a 404/500). WITH `userApproved: true` the abort executes: the active
 * cycle → failed (timer sealed), pending cycles → skipped, plan → aborted; an
 * unknown plan then → 404 + help[] (approval alone doesn't skip existence).
 */
async function handlePlanAbort(
  store: Store,
  key: string,
  planIdRaw: string,
  req: Request,
): Promise<Response> {
  const pk = requireProject(store, key);
  if ("fail" in pk) return pk.fail;
  const body = (await readBody(req)) ?? {};
  // CR-CRU-056 §S2b — caller auth precedes even the approval gate: an
  // unregistered caller is refused with the registration help[] regardless
  // of userApproved (no anonymous verbs, approved or not).
  const caller = requireRegisteredCaller(store, pk.key, body);
  if ("fail" in caller) return caller.fail;
  // Approval gate next — mirrors the guarded-run-deletion 409 convention
  // (still checked BEFORE plan existence).
  if (body.userApproved !== true) {
    return fail(
      409,
      "aborting discards a declared workflow — explicit user approval is required; refused",
      { help: hints.abortNeedsApproval },
    );
  }
  // CR-CRU-165 §S2b — an abort is a recorded failure too: its reason, cause
  // and spec reference are required, after approval and before existence.
  const record = parseChangeRecord(
    body,
    "aborting a plan",
    "an abort is a recorded failure of the spec or of its gap analysis and needs reason, cause and specRef",
    planChangeHints.abortRecordRequired,
  );
  if ("fail" in record) return record.fail;
  const planId = numericId(planIdRaw);
  if (planId === null) {
    return fail(404, `plan not found: ${planIdRaw}`, { help: hints.planCycleNotFound });
  }
  const plan = store.atomically(() => store.abortPlan(pk.key, planId, record));
  if ("error" in plan) {
    return fail(plan.notFound === true ? 404 : 400, plan.error, {
      help: plan.notFound === true ? hints.planCycleNotFound : hints.closedPlan,
    });
  }
  return json({ ok: true, changed: true, plan, warnings: [PROCESS_FAILURE_WARNING] });
}

/**
 * CR-CRU-024 §S5.3 — POST …/projects/<key>/stop — checkpoint every active
 * cycle's timer across the project's open plans. Returns {ok, checkpointed}.
 */
async function handleProjectStop(store: Store, key: string, req: Request): Promise<Response> {
  const pk = requireProject(store, key);
  if ("fail" in pk) return pk.fail;
  // CR-CRU-056 §S2b — project stop requires a live registered caller.
  const body = (await readBody(req)) ?? {};
  const caller = requireRegisteredCaller(store, pk.key, body);
  if ("fail" in caller) return caller.fail;
  const checkpointed = store.atomically(() => store.stopProject(pk.key));
  return json({ ok: true, checkpointed });
}

/** §S1 — the plan statuses GET …/plans?status= accepts. */
const PLAN_LIST_STATUSES: ReadonlySet<string> = new Set(["open", "closed", "aborted"]);

/**
 * GET …/plans (+?cr=&track=&status=) — closed plans carry the derived
 * commitBoundary. §S1: an optional `status` (open | closed | aborted) filters
 * the rows before any plan is built; any other value, the empty string
 * included, is refused 400. §S2: every response also carries the project-wide
 * `lastClosedCr` and `filed`, computed over ALL plans regardless of filters.
 */
function handlePlansList(store: Store, key: string, req: Request, url: URL): Response {
  const pk = requireProject(store, key);
  if ("fail" in pk) return pk.fail;
  const cr = url.searchParams.get("cr") ?? undefined;
  const track = url.searchParams.get("track") ?? undefined;
  const status = url.searchParams.get("status") ?? undefined;
  if (status !== undefined && !PLAN_LIST_STATUSES.has(status)) {
    return fail(400, `invalid status: ${JSON.stringify(status)} (expected open | closed | aborted)`, {
      help: hints.plansStatusFilter,
    });
  }
  const plans = store.listPlans(pk.key, {
    ...(cr !== undefined ? { cr } : {}),
    ...(track !== undefined ? { track } : {}),
    ...(status !== undefined ? { status } : {}),
  });
  const { lastClosedCr, filed } = store.planFacts(pk.key);
  // The closed-plans read also answers the landings held with no closed plan:
  // a shipped CR's lost landing recorded from its merge. A track names no
  // such landing, so a track-filtered read carries none.
  const recovered =
    status === "closed" && track === undefined ? recoveredLandings(store, pk.key, plans, cr) : undefined;
  return reply(req, url, {
    ok: true,
    plans: withCrFacts(plans, store.factsHeld(pk.key)),
    lastClosedCr,
    filed,
    ...(recovered !== undefined ? { recoveredLandings: recovered } : {}),
  });
}

/** A landing recovered from its merge: its CR, merge commit and merge date. */
interface RecoveredLanding {
  cr: string;
  commit: string | null;
  mergedAt: number;
  event: string;
}

/**
 * The `cr-merged` landings recorded from their merge (they carry `mergedAt`)
 * for CRs no closed plan with a merge holds, oldest merge first: what
 * `landings` shows beside the closed plans. A closed CR's reposted marker
 * carries `mergedAt` too, but its plan already answers for it.
 */
function recoveredLandings(
  store: Store,
  projectKey: string,
  closed: readonly Plan[],
  cr: string | undefined,
): RecoveredLanding[] {
  const landed = new Set(closed.filter((plan) => plan.merge !== undefined).map((plan) => plan.cr));
  return store
    .listMilestonesByType(projectKey, "cr-merged", undefined, cr)
    .filter((record) => record.mergedAt !== undefined && record.label !== undefined && !landed.has(record.label))
    .map((record) => ({
      cr: record.label!,
      commit: record.commit ?? null,
      mergedAt: record.mergedAt!,
      event: record.id,
    }))
    .sort((a, b) => a.mergedAt - b.mergedAt || a.cr.localeCompare(b.cr));
}

/**
 * CR-CRU-026 §S3.2 — GET /api/v2/plans: ALL non-archived projects' plans in
 * one additive global read (the home timeline's plan feed). Item shape is
 * IDENTICAL to the project-scoped list — both derive from store.listPlans()
 * (toPlan() already stamps projectKey) — and both route through the same
 * reply() JSON gate. GET-only: any other method falls through handleV2
 * to the server's generic 404 catch-all. store.listProjects() excludes
 * archived projects by default, which IS the exclusion rule here.
 */
function handlePlansGlobalList(store: Store, req: Request, url: URL): Response {
  // CR-CRU-165 N2 — `cr` and `status` are HONOURED with the project route's
  // own validation; a filtered query never answers with the unfiltered list.
  const cr = url.searchParams.get("cr") ?? undefined;
  const status = url.searchParams.get("status") ?? undefined;
  if (status !== undefined && !PLAN_LIST_STATUSES.has(status)) {
    return fail(400, `invalid status: ${JSON.stringify(status)} (expected open | closed | aborted)`, {
      help: hints.plansStatusFilter,
    });
  }
  const filter = {
    ...(cr !== undefined ? { cr } : {}),
    ...(status !== undefined ? { status } : {}),
  };
  const plans = store.listProjects().flatMap((project) => {
    const own = store.listPlans(project.key, filter);
    return own.length === 0 ? [] : withCrFacts(own, store.factsHeld(project.key));
  });
  return reply(req, url, { ok: true, plans });
}

/**
 * Each plan with its CR's facts (`Store.factsHeld`) as top-level keys, absent
 * when undeclared. `lateSpecEdits` and `acsMet` are the plan's own, never its
 * CR's.
 */
function withCrFacts(plans: Plan[], held: ReturnType<Store["factsHeld"]>): Array<Plan & CrFacts> {
  return plans.map((plan) => {
    const { lateSpecEdits: _edits, acsMet: _met, ...crFacts } = held.crs.get(plan.cr) ?? {};
    const acsMet = held.acsMetOfPlan.get(plan.planId);
    return { ...plan, ...crFacts, ...(acsMet !== undefined ? { acsMet } : {}) };
  });
}

/**
 * CR-CRU-012 §S1b — POST …/projects/<key>/archive | /unarchive. Validates
 * UUID shape + existence ONLY (an archived project must stay addressable so
 * unarchive can restore it — requireProject's archived gate does not apply
 * here). Idempotent: repeats → 200 {ok:true, changed:false}, matching the
 * codebase's changed:boolean write convention.
 */
function handleProjectArchive(store: Store, key: string, archive: boolean): Response {
  if (!UUID_RE.test(key)) {
    return fail(400, "projectKey must be a UUID", { help: hints.unknownProject });
  }
  if (store.getProject(key) === null) {
    return fail(404, `unknown project: ${key}`, { help: hints.unknownProject });
  }
  const changed = archive ? store.archiveProject(key) : store.unarchiveProject(key);
  return json({ ok: true, changed });
}

/**
 * CR-CRU-074 §S3 — the wire shape of a recorded release: the version (the
 * milestone's `label`), the sha its tag points at, and when it was recorded.
 * Deliberately NOT an event brief (openRunBrief's precedent): a release is a
 * shipped VERSION, not a run, and these keys are exactly what CR-CRU-014's
 * boundary rows and CR-CRU-022's forecast band read. Each carrying field is
 * spread only when the stored event has it — a release whose version or commit
 * was never recorded is reported as missing, never as an invented value (AC6).
 *
 * CR-CRU-080 §S4/AC9 — plus the provenance the ceremony computed: `releasedAt`
 * (the tag's own commit date, epoch SECONDS — when the release actually
 * SHIPPED, as opposed to `timestamp`, which is when it was RECORDED), absent
 * on a release recorded before ship dates were, rather than invented. `crs` is
 * always present: the board's derived list for the label (`derivedReleaseCrs`),
 * empty when nothing is derived, with `superseded`/`void` beside it when any
 * assigned CR carries that lifecycle and `storedCrs` when the record's own
 * stored list holds a different set.
 *
 * CR-CRU-084 §S2 — and `packages`, the artifacts the release DELIVERED, on the
 * same absence rule for the same reason: a release recorded before CR-CRU-084
 * carries no key at all, which is a different fact from the EMPTY array a
 * ceremony that looked and delivered none records (AC4), so the two must stay
 * distinguishable here on the wire.
 */
function releaseBrief(event: RunEvent, derived: Map<string, DerivedReleaseCrs>) {
  // The release's CRs are the board's derived list, never the record's own
  // stored copy; a stored copy whose set differs is shown beside it.
  const lists = event.label !== undefined ? derived.get(event.label) : undefined;
  const crs = lists?.crs ?? [];
  const stored = event.crs;
  const storedDiffers = stored !== undefined && !sameMembers(stored, crs);
  return {
    id: event.id,
    ...(event.label !== undefined ? { version: event.label } : {}),
    ...(event.commit !== undefined ? { commit: event.commit } : {}),
    ...(event.releasedAt !== undefined ? { releasedAt: event.releasedAt } : {}),
    crs,
    ...(lists !== undefined && lists.superseded.length > 0 ? { superseded: lists.superseded } : {}),
    ...(lists !== undefined && lists.void.length > 0 ? { void: lists.void } : {}),
    ...(storedDiffers ? { storedCrs: stored } : {}),
    ...(event.packages !== undefined ? { packages: event.packages } : {}),
    timestamp: event.timestamp,
  };
}

/** Whether two CR lists hold the same set, whatever their order or repeats. */
function sameMembers(a: string[], b: string[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((cr) => right.has(cr));
}

/**
 * CR-CRU-074 §S3 — GET …/projects/<key>/releases. Existence is validated the
 * way handleProjectArchive validates it (UUID shape, then the row) and NOT
 * through requireProject: an archived project still exists and must answer,
 * and the archived exclusion belongs to the store's NOT_ARCHIVED subquery,
 * which yields an empty list rather than an error. A project with no releases
 * is a 200 with an empty array — "none yet" is an answer, not a missing
 * resource.
 */
function handleProjectReleases(store: Store, key: string, req: Request, url: URL): Response {
  if (!UUID_RE.test(key)) {
    return fail(400, "projectKey must be a UUID", { help: hints.unknownProject });
  }
  if (store.getProject(key) === null) {
    return fail(404, `unknown project: ${key}`, { help: hints.unknownProject });
  }
  const derived = store.derivedReleaseCrs(key);
  return reply(req, url, {
    ok: true,
    releases: store.listReleases(key).map((event) => releaseBrief(event, derived)),
  });
}

/**
 * DELETE …/projects/<key>/releases/<id> — remove one stray release record,
 * gated exactly as run deletion is. The checks run in order and nothing is
 * removed unless every one passes: the project (as every project route), the
 * project's `allowRunDeletion` (403), the body's `userApproved: true` (409),
 * then that `<id>` is one of the project's release records — a delivered
 * release or a live proposal (404). A run, a gate, another milestone type and
 * another project's release are all refused alike. Last, a delivered release
 * that is its label's only shipped record is refused (409
 * `only-shipped-record`): only a duplicate can be removed. A proposal and a
 * record that carries no label are removed as before. The answer names the
 * removed record as the release read gives it, an absent field absent.
 */
async function handleProjectReleaseDelete(
  store: Store,
  key: string,
  id: string,
  req: Request,
): Promise<Response> {
  const pk = requireProject(store, key);
  if ("fail" in pk) return pk.fail;
  if (store.getProject(pk.key)?.allowRunDeletion !== true) {
    return fail(403, `run deletion is disabled for project ${pk.key}`, {
      help: hints.deletionDisabled,
    });
  }
  const body = (await readBody(req)) ?? {};
  if (body.userApproved !== true) {
    return fail(409, "explicit user approval is required to remove a release record — refused", {
      help: hints.deletionNeedsApproval,
    });
  }
  const shipped = store.listReleases(pk.key);
  const record = [...shipped, ...store.listReleaseProposals(pk.key)].find(
    (event) => event.id === id,
  );
  if (record === undefined) {
    return fail(404, `no release record ${id} in project ${pk.key}`);
  }
  const label = record.label;
  if (
    label !== undefined &&
    shipped.some((event) => event.id === id) &&
    !shipped.some((event) => event.id !== id && event.label === label)
  ) {
    return fail(
      409,
      `record ${id} is release ${label}'s only shipped record — only a duplicate can be removed; refused`,
      { code: "only-shipped-record", help: hints.onlyShippedRecord },
    );
  }
  if (!store.deleteEvent(id, pk.key)) {
    return fail(404, `no release record ${id} in project ${pk.key}`);
  }
  return json({
    ok: true,
    removed: {
      id: record.id,
      ...(record.label !== undefined ? { version: record.label } : {}),
      ...(record.commit !== undefined ? { commit: record.commit } : {}),
      ...(record.releasedAt !== undefined ? { releasedAt: record.releasedAt } : {}),
      ...(record.packages !== undefined ? { packages: record.packages } : {}),
      timestamp: record.timestamp,
    },
  });
}

/** One no-mistakes run of a release's gate, derived from its snapshots. */
interface HistoryGateRun {
  runId?: string;
  outcome: string;
  stopStep?: string;
  fixRounds: number;
  durationMs: number;
  pushedCommit?: string;
  eventId: string;
  retired: boolean;
  decisionSummary?: DecisionSummary;
}

/** One release label's workflow: its gate runs, its verification, what it shipped. */
interface HistoryWorkflow {
  label: string;
  gateRuns: HistoryGateRun[];
  /** The release gate's runs, newest first, each as its newest snapshot; absent when none was filed. */
  releaseGate?: ReleaseGateRun[];
  verificationRuns: number;
  packages?: PackageRef[];
}

/** One history row: one release, its single label and its single workflow. */
interface HistoryRelease {
  labels: string[];
  state: "shipped" | "in progress" | "ship not recorded";
  shippedAt?: number;
  tag?: string;
  commit?: string;
  targetAt?: number;
  /** When the release started (its branch was cut), epoch SECONDS; absent if never started. */
  startedAt?: number;
  /** The commit the release's branch was cut at; absent if never started. */
  startCommit?: string;
  /** The release's completed CRs; `pendingCount` the rest of its CRs. */
  crCount: number;
  pendingCount: number;
  /** Each wave's completed CRs, and how many of its CRs are not completed yet. */
  waves: { wave: string; crs: string[]; pendingCount: number }[];
  workflows: HistoryWorkflow[];
  /** The facts (`Store.crFacts`) of each of the release's CRs that has one; absent when none has. */
  crFacts?: Record<string, CrFacts>;
}

/** A release record as the history read holds it while composing the rows. */
interface HistoryLabel {
  label: string;
  /** Absent for a release only the queue names. */
  record?: RunEvent;
  /** Epoch SECONDS; present exactly when the release shipped. */
  shippedAt?: number;
  crs: string[];
  /** A shipped release's completed CRs: its derived list, plus any orphan placed in it that merged. */
  completed?: Set<string>;
}

/**
 * GET …/projects/<key>/history — the project's history told by release.
 * Existence is validated the `handleProjectReleases` way. Every source is ONE
 * statement — the release records, the queue, the plans, every gate snapshot
 * (retired ones included: this is the one read that returns them), the gate
 * decisions of the runs found, and the run count per release — grouped here
 * in memory, never re-read per release.
 *
 * Which releases: only what is past — a release that shipped, or one at
 * least one of whose CRs is completed (merged: a closed plan with a merge
 * commit, or named by a shipped release record). A shipped release's CRs are
 * its derived list (`derivedReleaseCrs`); an unshipped one's are the queue
 * entries declaring it.
 * Work no release names falls in the release that succeeds it on the
 * timeline. A row lists its completed CRs and counts the rest as pending. One
 * row per release — releases shipped the same day are separate rows — newest
 * version first.
 */
function handleProjectHistory(store: Store, key: string, req: Request, url: URL): Response {
  if (!UUID_RE.test(key)) {
    return fail(400, "projectKey must be a UUID", { help: hints.unknownProject });
  }
  if (store.getProject(key) === null) {
    return fail(404, `unknown project: ${key}`, { help: hints.unknownProject });
  }
  return reply(req, url, {
    ok: true,
    releases: projectHistory(store, key),
    acceptedFailingGates: acceptedFailingGates(store.listPlans(key)),
  });
}

/** A CR that closed over a pre-merge gate that was not green, and why. */
interface HistoryAcceptedFailingGate {
  cr: string;
  planId: number;
  commit: string;
  reason: string;
  closedAt?: number;
}

/**
 * Every CR the project closed over a red pre-merge gate, oldest close first,
 * with the reason its closer gave. Project-wide rather than per release row: a
 * CR no release holds yet closed over its gate all the same.
 */
function acceptedFailingGates(plans: Plan[]): HistoryAcceptedFailingGate[] {
  return plans
    .filter((plan) => plan.status === "closed" && plan.merge?.acceptedFailingGateReason !== undefined)
    .map((plan) => ({
      cr: plan.cr,
      planId: plan.planId,
      commit: plan.merge!.commit,
      reason: plan.merge!.acceptedFailingGateReason!,
      ...(plan.closedAt !== undefined ? { closedAt: plan.closedAt } : {}),
    }))
    .sort((a, b) => (a.closedAt ?? 0) - (b.closedAt ?? 0));
}

function projectHistory(store: Store, key: string): HistoryRelease[] {
  const queue = store.listQueue(key);
  const facts = store.crFacts(key);
  const plans = store.listPlans(key);
  // A CR's wave: its queue entry's, else its plan's (a wave-less plan is the
  // "" wave the page bands it under).
  const waveOfCr = new Map<string, string>(plans.map((plan) => [plan.cr, plan.wave ?? ""]));
  for (const entry of queue) waveOfCr.set(entry.cr, entry.wave);
  const planned = new Set(plans.map((plan) => plan.cr));
  // A queued CR declared VOID or SUPERSEDED that no plan ever took up is no
  // work of its own: it belongs to no release, wherever the queue files it.
  const queuedWork = queue.filter((entry) => !isDeadCr(entry) || planned.has(entry.cr));
  const queuedUnder = new Map<string, string[]>();
  for (const entry of queuedWork) {
    if (entry.release === undefined) continue;
    queuedUnder.set(entry.release, [...(queuedUnder.get(entry.release) ?? []), entry.cr]);
  }

  // The release records, settled ones first; within each read the first
  // (newest) record of a label wins. A release SHIPPED when its record carries
  // the date it shipped: a settled record holding no date is a ship that was
  // never recorded, told as unshipped rather than dated by its ingest instant.
  //
  // A shipped release's CRs are the board's derived lists: its assigned work
  // that was neither superseded nor voided, plus the plan-less CRs its stored
  // lists name, and only its derived `crs` count as completed there. Its
  // superseded and voided CRs are held by it too, so no timeline places them.
  const derived = store.derivedReleaseCrs(key);
  const deadHeld = new Set<string>();
  const labels = new Map<string, HistoryLabel>();
  for (const record of [...store.listReleases(key), ...store.listReleaseProposals(key)]) {
    if (record.label === undefined || labels.has(record.label)) continue;
    const shippedAt = record.deliveredAt ?? record.releasedAt;
    const lists = shippedAt !== undefined ? derived.get(record.label) : undefined;
    if (lists !== undefined) {
      for (const cr of [...lists.superseded, ...lists.void]) deadHeld.add(cr);
    }
    const crs = lists !== undefined ? [...lists.assigned, ...lists.crs] : queuedUnder.get(record.label);
    labels.set(record.label, {
      label: record.label,
      record,
      ...(shippedAt !== undefined ? { shippedAt } : {}),
      crs: [...new Set(crs ?? [])],
      ...(lists !== undefined ? { completed: new Set(lists.crs) } : {}),
    });
  }
  // A release only the queue names holds that work all the same.
  for (const [label, crs] of queuedUnder) {
    if (!labels.has(label)) labels.set(label, { label, crs: [...new Set(crs)] });
  }

  // A CR is completed once merged — a closed plan with a merge commit — or
  // once a shipped release record names it.
  const completed = new Set(
    plans.filter((plan) => plan.status === "closed" && plan.merge !== undefined).map((plan) => plan.cr),
  );
  for (const entry of labels.values()) {
    if (entry.shippedAt === undefined) continue;
    for (const cr of entry.record?.crs ?? []) completed.add(cr);
  }

  placeUnnamedCrs(
    labels,
    [...new Set([...queuedWork.map((entry) => entry.cr), ...planned])].filter((cr) => !deadHeld.has(cr)),
    plans,
    completed,
  );

  const gateRuns = historyGateRuns(store, key, labels, waveOfCr);
  const releaseGates = releaseGateRuns(store.listMilestonesByType(key, "release-gate"));
  const verification = store.countRunsByRelease(key);

  const past = [...labels.values()].filter(
    (entry) => entry.shippedAt !== undefined || entry.crs.some((cr) => completed.has(cr)),
  );

  return past
    .sort((a, b) => compareVersionLabels(b.label, a.label))
    .map((entry) => {
      const row = historyRow(entry, waveOfCr, completed, gateRuns, verification, releaseGates);
      const crFacts = Object.fromEntries(
        entry.crs.flatMap((cr) => (facts.has(cr) ? [[cr, facts.get(cr)!] as const] : [])),
      );
      return Object.keys(crFacts).length > 0 ? { ...row, crFacts } : row;
    });
}

/**
 * Every CR no release holds falls in the release that succeeds it on the
 * timeline — by its plan's close time, else the first time its work ran (a
 * cycle activated) — and a CR whose work has no time yet in the lowest
 * unshipped release.
 */
function placeUnnamedCrs(
  labels: Map<string, HistoryLabel>,
  crs: string[],
  plans: Plan[],
  completed: Set<string>,
): void {
  const held = new Set([...labels.values()].flatMap((entry) => entry.crs));
  const timeline = [...labels.values()].sort(compareShipOrder);
  for (const cr of crs) {
    if (held.has(cr)) continue;
    const own = plans.filter((plan) => plan.cr === cr);
    const closedAt = own
      .filter((plan) => plan.status === "closed" && plan.closedAt !== undefined)
      .map((plan) => plan.closedAt!);
    const activatedAt = own.flatMap((plan) =>
      plan.cycles.map((cycle) => cycle.activatedAt).filter((at): at is number => at !== undefined),
    );
    const at = closedAt.length > 0 ? Math.max(...closedAt) : activatedAt.length > 0 ? Math.min(...activatedAt) : undefined;
    const entry = timelineRelease(timeline, at);
    if (entry === undefined) continue;
    entry.crs.push(cr);
    // A merged orphan placed in a shipped row counts as completed there.
    if (completed.has(cr)) entry.completed?.add(cr);
  }
}

/**
 * The release that succeeds a moment (epoch MILLISECONDS) on the timeline:
 * the first that shipped at or after it, else the lowest unshipped one. A
 * moment not known yet falls in the lowest unshipped release. `timeline` is in
 * ship order (`compareShipOrder`).
 */
function timelineRelease(timeline: HistoryLabel[], at: number | undefined): HistoryLabel | undefined {
  return timeline.find(
    (entry) => entry.shippedAt === undefined || (at !== undefined && entry.shippedAt * 1000 >= at),
  );
}

/**
 * One release's row of the history: its completed CRs, by wave, and a count
 * of the rest. A wave with no completed CR is not listed.
 */
function historyRow(
  entry: HistoryLabel,
  waveOfCr: Map<string, string>,
  completed: Set<string>,
  gateRuns: Map<string, HistoryGateRun[]>,
  verification: Map<string, number>,
  releaseGates: Map<string, ReleaseGateRun[]>,
): HistoryRelease {
  const crs = entry.crs;
  const isDone = (cr: string): boolean => (entry.completed ?? completed).has(cr);
  const done = crs.filter(isDone);
  const waves = new Map<string, { crs: string[]; pendingCount: number }>();
  for (const cr of crs) {
    const wave = waveOfCr.get(cr);
    if (wave === undefined) continue;
    const held = waves.get(wave) ?? { crs: [], pendingCount: 0 };
    if (isDone(cr)) held.crs.push(cr);
    else held.pendingCount += 1;
    waves.set(wave, held);
  }
  const shipped = entry.shippedAt !== undefined;
  const runs = gateRuns.get(entry.label) ?? [];
  const state: HistoryRelease["state"] = shipped
    ? "shipped"
    : crs.length > 0 && done.length === crs.length
      ? "ship not recorded"
      : "in progress";
  const record = entry.record;
  return {
    labels: [entry.label],
    state,
    ...(shipped ? { shippedAt: entry.shippedAt, tag: `v${entry.label}` } : {}),
    ...(shipped && record?.commit !== undefined ? { commit: record.commit } : {}),
    ...(record?.targetAt !== undefined ? { targetAt: record.targetAt } : {}),
    ...(record?.startedAt !== undefined ? { startedAt: record.startedAt } : {}),
    ...(record?.startCommit !== undefined ? { startCommit: record.startCommit } : {}),
    crCount: done.length,
    pendingCount: crs.length - done.length,
    waves: [...waves.entries()]
      .filter(([, held]) => held.crs.length > 0)
      .sort(([a], [b]) => compareVersionLabels(b, a))
      .map(([wave, held]) => ({ wave, crs: held.crs, pendingCount: held.pendingCount })),
    workflows: [
      {
        label: entry.label,
        gateRuns: runs,
        ...(releaseGates.has(entry.label) ? { releaseGate: releaseGates.get(entry.label) } : {}),
        verificationRuns: verification.get(entry.label) ?? 0,
        ...(record?.packages !== undefined ? { packages: record.packages } : {}),
      },
    ],
  };
}

/**
 * Every gate run of the project, keyed by the release label it belongs to,
 * newest run first. Snapshots carrying a `runId` group by it; the rest are
 * seal-bounded — each run is the snapshots up to and including the next one
 * not in flight. A run belongs to the release its snapshots name; one naming
 * none belongs to the release of the wave it gated; one naming neither
 * belongs to the next release to ship.
 */
function historyGateRuns(
  store: Store,
  key: string,
  labels: Map<string, HistoryLabel>,
  waveOfCr: Map<string, string>,
): Map<string, HistoryGateRun[]> {
  const byRunId = new Map<string, RunEvent[]>();
  const groups: RunEvent[][] = [];
  let open: RunEvent[] = [];
  for (const snapshot of store.listGatesWithRetired(key)) {
    if (snapshot.runId !== undefined) {
      const group = byRunId.get(snapshot.runId);
      if (group === undefined) {
        const created = [snapshot];
        byRunId.set(snapshot.runId, created);
        groups.push(created);
      } else {
        group.push(snapshot);
      }
      continue;
    }
    open.push(snapshot);
    if (isSealedGate(snapshot)) {
      groups.push(open);
      open = [];
    }
  }
  if (open.length > 0) groups.push(open);

  const decisions = store.listGateDecisionsForRuns(
    [...byRunId.keys()].map((runId) => ({ projectKey: key, runId })),
  );
  const releaseOfWave = waveReleases(labels, waveOfCr);

  const runs = new Map<string, { at: number; run: HistoryGateRun }[]>();
  for (const group of groups) {
    const seal = [...group].reverse().find(isSealedGate) ?? group[group.length - 1]!;
    const label = gateRunRelease(group, seal, labels, releaseOfWave);
    if (label === undefined) continue;
    const newest = group[group.length - 1]!;
    const runId = group[0]!.runId;
    const runDecisions =
      runId !== undefined && isSealedGate(seal) ? decisions.get(gateDecisionRunKey(key, runId)) : undefined;
    const stopStep = gateStepStates(seal.gate).find(
      (step) => step.status !== "passed" && step.status !== "skipped",
    )?.name;
    const pushedCommit = gatePushedCommit(seal.gate);
    const outcome = (seal.gate as { outcome?: unknown } | null | undefined)?.outcome;
    const run: HistoryGateRun = {
      ...(runId !== undefined ? { runId } : {}),
      outcome: typeof outcome === "string" ? outcome : "unknown",
      ...(stopStep !== undefined ? { stopStep } : {}),
      fixRounds: gateFixRounds(group),
      durationMs: seal.timestamp - group[0]!.timestamp,
      ...(pushedCommit !== undefined ? { pushedCommit } : {}),
      eventId: newest.id,
      retired: seal.retiredAt !== undefined,
      ...(runDecisions !== undefined && runDecisions.length > 0
        ? { decisionSummary: decisionSummary(seal.gate, runDecisions) }
        : {}),
    };
    runs.set(label, [...(runs.get(label) ?? []), { at: newest.timestamp, run }]);
  }
  return new Map(
    [...runs.entries()].map(([label, list]) => [
      label,
      list.sort((a, b) => b.at - a.at).map((entry) => entry.run),
    ]),
  );
}

/**
 * The release a gate run belongs to: the newest version its snapshots name;
 * else, by the wave its snapshots name, the first of that wave's releases
 * still to ship when the run sealed (shipped ones in ship order, then the
 * unshipped in version order), falling back to the last of them; else,
 * gating a wave no release holds or naming neither, the first release that
 * shipped at or after the run sealed, or the lowest unshipped release.
 */
function gateRunRelease(
  group: RunEvent[],
  seal: RunEvent,
  labels: Map<string, HistoryLabel>,
  releaseOfWave: Map<string, HistoryLabel[]>,
): string | undefined {
  const newestFirst = [...group].reverse();
  const version = newestFirst.find((snapshot) => snapshot.version !== undefined)?.version;
  if (version !== undefined && labels.has(version)) return version;
  const wave = newestFirst.find((snapshot) => snapshot.context?.wave !== undefined)?.context?.wave;
  const candidates = wave !== undefined ? (releaseOfWave.get(wave) ?? []) : [];
  if (candidates.length > 0) {
    const stillToShip = (entry: HistoryLabel): boolean =>
      entry.shippedAt === undefined || entry.shippedAt * 1000 >= seal.timestamp;
    return (candidates.find(stillToShip) ?? candidates[candidates.length - 1])!.label;
  }
  return timelineRelease([...labels.values()].sort(compareShipOrder), seal.timestamp)?.label;
}

/** Shipped releases in ship order, then the unshipped ones by version. */
function compareShipOrder(a: HistoryLabel, b: HistoryLabel): number {
  if (a.shippedAt !== undefined && b.shippedAt !== undefined) return a.shippedAt - b.shippedAt;
  if (a.shippedAt !== undefined) return -1;
  if (b.shippedAt !== undefined) return 1;
  return compareVersionLabels(a.label, b.label);
}

/** Each wave's releases: shipped ones in ship order, then the unshipped by version. */
function waveReleases(
  labels: Map<string, HistoryLabel>,
  waveOfCr: Map<string, string>,
): Map<string, HistoryLabel[]> {
  const byWave = new Map<string, HistoryLabel[]>();
  for (const entry of labels.values()) {
    const waves = new Set(
      entry.crs.map((cr) => waveOfCr.get(cr)).filter((wave): wave is string => wave !== undefined),
    );
    for (const wave of waves) byWave.set(wave, [...(byWave.get(wave) ?? []), entry]);
  }
  for (const list of byWave.values()) list.sort(compareShipOrder);
  return byWave;
}

/** A gate object's steps with their names and statuses. */
function gateStepStates(gate: unknown): { name: string; status?: unknown }[] {
  return gateSteps(gate) as { name: string; status?: unknown }[];
}

/** The times a step ENTERED `fixing` across a run's snapshots, in order. */
function gateFixRounds(group: RunEvent[]): number {
  let rounds = 0;
  let previous = new Map<string, unknown>();
  for (const snapshot of group) {
    const current = new Map<string, unknown>();
    for (const step of gateStepStates(snapshot.gate)) {
      if (step.status === "fixing" && previous.get(step.name) !== "fixing") rounds += 1;
      current.set(step.name, step.status);
    }
    previous = current;
  }
  return rounds;
}

/** The commit a gate pushed (`push.commit`), when it names one. */
function gatePushedCommit(gate: unknown): string | undefined {
  if (typeof gate !== "object" || gate === null) return undefined;
  const push = (gate as { push?: unknown }).push;
  if (typeof push !== "object" || push === null) return undefined;
  const commit = (push as { commit?: unknown }).commit;
  return typeof commit === "string" && commit.length > 0 ? commit : undefined;
}

/**
 * CR-CRU-129 §S3 — GET …/projects/<key>/milestones?type=<type>: the project's
 * milestone RECORDS of one type, newest-first.
 *
 * Declared exactly as `releases`, `queue` and `release-proposals` are —
 * `segments.length === 2` plus the collection name, existence validated the
 * handleProjectReleases way (UUID shape, then the row), an archived project
 * answering 200 with an empty list through the store's NOT_ARCHIVED exclusion.
 * `milestones` is the collection these rows now live in, so that is what they
 * are served under.
 *
 * CR-CRU-130 §S1 — and by DATE: `?delivered=true|false`, `?targetBefore=<epoch
 * s>`, `?targetAfter=<epoch s>`, each combinable with `?type=`. The same read,
 * extended, rather than a second one beside it: a parallel record read would
 * have to be kept unwindowed and projection-free in step with this one, and
 * would drift the first time only one of them was corrected.
 *
 * And by LABEL: `?label=<label>` answers only the records filed under that
 * label (a release's own `release-gate` snapshots, say), combinable with every
 * filter above. It narrows; it never stands in for `type`, and an empty
 * `label` is ignored as an empty `type` is.
 *
 * THE TYPE IS A PARAMETER, NOT A PATH SEGMENT AND NOT A CLOSED LIST. It is
 * required — this route answers "the records of THIS type", and a call that
 * names none is asking a different question (the whole timeline), which is
 * what `GET /api/v2/events` is for — UNLESS the call names a date filter,
 * because "what is outstanding" is a question across types by its nature and
 * the answer has to include a project-defined one. It is never checked against
 * the types the server happens to know: the store's `type` column is
 * unconstrained TEXT and CR-CRU-130 makes the vocabulary project-definable, so
 * a type this build has never heard of must answer with its records rather
 * than a refusal, and a type nobody has recorded is an EMPTY answer rather
 * than a 404 — "none yet" is an answer, not a missing resource (the `releases`
 * precedent).
 *
 * WHOLE, NOT WINDOWED. There is no `limit` here and there must not be one.
 * This route exists because `cr_merged_crs` had to scan the newest N events
 * and filter client-side, and a bound is what made that read lose records
 * silently as telemetry grew; a bounded answer here would reintroduce the
 * defect one layer down.
 *
 * The rows are served as `getEvent` serves them — no per-type brief. A brief
 * would have to enumerate the payload fields of every type that exists
 * (`crs`, `releasedAt`, `targetAt`, …) and would therefore be lossy for the
 * first type it did not anticipate, which is precisely the type this route
 * promises to serve.
 */
function handleProjectMilestones(store: Store, key: string, req: Request, url: URL): Response {
  if (!UUID_RE.test(key)) {
    return fail(400, "projectKey must be a UUID", { help: hints.unknownProject });
  }
  if (store.getProject(key) === null) {
    return fail(404, `unknown project: ${key}`, { help: hints.unknownProject });
  }
  const type = url.searchParams.get("type");
  // CR-CRU-130 §S1 — the two dates are FILTERS on this same read. `delivered`
  // is a literal `true`/`false` and nothing else (the never-coerce rule a
  // truthy string would otherwise turn into "everything is delivered"); the
  // two bounds are epoch SECONDS, the unit the dates themselves use.
  const delivered = url.searchParams.get("delivered");
  const targetBefore = epochParam(url, "targetBefore");
  const targetAfter = epochParam(url, "targetAfter");
  const dates: MilestoneDateFilter = {
    ...(delivered === "true" ? { delivered: true } : {}),
    ...(delivered === "false" ? { delivered: false } : {}),
    ...(targetBefore !== undefined ? { targetBefore } : {}),
    ...(targetAfter !== undefined ? { targetAfter } : {}),
  };
  const dated = Object.keys(dates).length > 0;
  if ((type === null || type.length === 0) && !dated) {
    // `type` stops being required exactly when a DATE filter is present: "what
    // is outstanding" is a question ACROSS types, and the answer has to include
    // a type this build has never heard of. A request naming NO parameter at
    // all is still the whole-timeline question, which `GET /api/v2/events`
    // answers — so the refusal CR-CRU-129 §S3 wrote stands, unchanged.
    return fail(
      400,
      "`type` is required — the milestone type to read, e.g. `cr-merged` — unless the request " +
        "names a date filter (`delivered`, `targetBefore`, `targetAfter`)",
    );
  }
  const label = url.searchParams.get("label");
  const milestones = store.listMilestonesByType(
    key,
    type === null || type.length === 0 ? null : type,
    dates,
    label === null || label.length === 0 ? undefined : label,
  );
  return reply(req, url, { ok: true, milestones, totalCount: milestones.length });
}

/**
 * CR-CRU-014 §S1 — GET …/projects/<key>/queue. Existence is validated the
 * handleProjectReleases way (UUID shape, then the row); an archived project
 * still answers 200 but the store's NOT_ARCHIVED exclusion yields an empty
 * list. Each entry carries its DERIVED status + plan link.
 *
 * CR-CRU-108 §S1/AC1 — the reply also STATES the project's declared tracks
 * beside its entries, by `declaredTracks` (`src/store.ts`) — the store's own
 * lane rule, never a second copy of it here. Derived from the entries this
 * read returned, so it is always present (a trackless queue states `[]`) and
 * always consistent with them, and no row is rewritten to produce it.
 */
function handleQueueGet(store: Store, key: string, req: Request, url: URL): Response {
  if (!UUID_RE.test(key)) {
    return fail(400, "projectKey must be a UUID", { help: hints.unknownProject });
  }
  if (store.getProject(key) === null) {
    return fail(404, `unknown project: ${key}`, { help: hints.unknownProject });
  }
  const { entries, waves } = queueRead(store, key);
  return reply(req, url, { ok: true, entries, tracks: declaredTracks(entries), waves });
}

/**
 * The queue as its read gives it: each entry with its CR's spend, and each
 * wave with its budget and spend. Every answer that gives a queue row takes it
 * from here. Every session and every budget row is read once, and the price
 * table resolved once, whatever the number of crs, waves and sessions.
 */
function queueRead(store: Store, key: string): ReturnType<typeof queueSpend<QueueEntry>> {
  return queueSpend(
    store.listQueue(key),
    store.listSessionCostFacts(key),
    store.listWaveBudgetRows(key),
    resolvePrices(),
  );
}

/**
 * CR-CRU-098 §S2 — GET …/projects/<key>/next[?track=&release=&wave=]: the plan
 * pointer, published WHOLE (`help[]` and `warnings[]` included). The key is
 * validated like every other project read; the inputs are the two facts the
 * queue read publishes — `listQueue`'s entries in their published order and
 * `declaredTracks` over them — and the answer is `resolveNext`'s, verbatim.
 * The `in-flight` holder is the plan guard's own: the open plan holding the
 * lane asked about (`openLaneHolder`, by `planLane`), handed in. It is read
 * only for a request `resolveNext` answers: the first resolve, without it,
 * decides the multi-track refusal; a held lane is then resolved with it.
 * Derived and read-only: nothing is stored and nothing cached.
 */
function handleNextGet(store: Store, key: string, req: Request, url: URL): Response {
  const missing = requireHeldProject(store, key);
  if (missing !== null) return missing;
  const entries = store.listQueue(key);
  const tracks = declaredTracks(entries);
  const param = (name: string): string | undefined => url.searchParams.get(name) ?? undefined;
  const scope = { track: param("track"), release: param("release"), wave: param("wave") };
  let result = resolveNext(entries, tracks, scope);
  if (result.ok) {
    const holder = store.openLaneHolder(key, undefined, scope.track);
    if (holder !== undefined) result = resolveNext(entries, tracks, { ...scope, holder });
  }
  if (!result.ok) {
    return fail(
      400,
      "`track` is required — this project declares more than one lane, and next never picks one",
      result.fields,
    );
  }
  return reply(req, url, { ok: true, ...result.fields, warnings: result.warnings });
}

/**
 * CR-CRU-014 §S1 — POST …/projects/<key>/queue: FULL-REPLACE the queue.
 * Validation 400s name the offending field AND index. Unknown dependsOn
 * targets (forward refs to CRs not in the posted set) are ACCEPTED and
 * flagged in `unknownDependencies`, never rejected.
 *
 * CR-CRU-099 §S3/AC9 — the caller gate is FIELD-CONDITIONAL. A post that
 * declares `release`, `track` or `lifecycle` is roadmap registration and
 * takes the same `requireOrchestrator` the five roadmap verbs take
 * (`handleCrPlan`, `handleWaveSequence`, `handleCrLifecycle` and their
 * siblings) — one authorization rule, one refusal wording. A post declaring
 * none of them is queue BOOTSTRAP and stays open: its one caller was the
 * `queue-file` client verb, now retired from every client, whose payload was
 * `{"entries": …}` with no `agentId` at all, so a route-wide gate would have
 * refused the orchestrator's own roadmap import.
 *
 * CR-CRU-104 §S1 — this route is the MIGRATION door, not a co-equal declaring
 * path: the approved API declares membership per-CR through `cr-plan`
 * (`.lavish/crucible-workflow-flowchart.html` §12), and this one exists to
 * move an existing README-table roadmap onto the board. It must therefore
 * answer a membership declaration exactly as `cr-plan` does — a migration
 * that stores membership the per-CR verb would have refused is a migration
 * that corrupts the board — which it does by passing every declared
 * `release`/`track` through `declareMembership`, the ONE decision both routes
 * reach. The one deliberate asymmetry that STAYS: a dependency CYCLE is
 * accepted here (`src/hints.ts`'s cycle help names re-posting the queue as
 * the remedy, so this door is the documented escape hatch) and refused by
 * `cr-plan`/`wave-sequence`, pending a user ruling.
 *
 * CR-CRU-118 §S3 — and the door is DEPRECATED. It is transitional and will be
 * REMOVED, so it says so itself: every answer it gives carries the
 * `deprecated-route` `QueueWarning` (`DEPRECATED_ROUTE_NOTICE`) — on the
 * SUCCESS path beside `defaulted-seq`/`inherited-release-less`, on its own
 * refusals through the local `refuse` helper, and on the refusals shared
 * helpers built, through `deprecateRefusal`. The notice names the three verbs
 * that replace it: `cr-plan` (membership), `cr-depends` (dependencies) and
 * `wave-sequence` (order). DEPRECATED IS NOT REMOVED — this route still
 * writes and today's whole table still bootstraps through it — but nothing
 * new should be built on it.
 */
async function handleQueuePost(store: Store, key: string, req: Request): Promise<Response> {
  // CR-CRU-118 §S3 — EVERY answer this door gives says that the door is
  // deprecated, so its own refusals are built through one local helper rather
  // than ten hand-spread `warnings` fields. `fail`'s signature exactly, so the
  // wordings and help[] below are untouched by the notice riding beside them.
  const refuse = (status: number, error: string, extra?: Record<string, unknown>): Response =>
    fail(status, error, { ...extra, warnings: DEPRECATED_ROUTE_NOTICE });
  if (!UUID_RE.test(key)) {
    return refuse(400, "projectKey must be a UUID", { help: hints.unknownProject });
  }
  if (store.getProject(key) === null) {
    return refuse(404, `unknown project: ${key}`, { help: hints.unknownProject });
  }
  const body = (await readBody(req)) ?? {};
  const rawEntries = body.entries;
  if (!Array.isArray(rawEntries)) {
    return refuse(400, "queue body must carry an `entries` array");
  }
  // §S3/AC9 — "declares" means exactly what the forwarding spreads below
  // treat as declared: a value that is neither absent nor null. A post whose
  // membership fields would write nothing declares nothing, so it is
  // bootstrap and stays open. The scan reads the POSTED entries and lives
  // here in the handler, before any per-entry validation, so authorization
  // precedes body shape exactly as it does on the five roadmap routes.
  const declaresMembership = rawEntries.some((entry: unknown) => {
    if (entry === null || typeof entry !== "object") return false;
    const posted = entry as Record<string, unknown>;
    return (
      (posted.release ?? null) !== null ||
      (posted.track ?? null) !== null ||
      (posted.lifecycle ?? null) !== null
    );
  });
  if (declaresMembership) {
    const caller = requireOrchestrator(store, key, body);
    if ("fail" in caller) return deprecateRefusal(caller.fail);
  }
  // CR-CRU-104 §S1 — the live proposals every DECLARED release below is
  // measured against, read ONCE: a hundred-row migration must not re-scan the
  // project's milestones a hundred times. A post that declares nothing is
  // asked nothing, so it reads nothing either.
  const proposed = declaresMembership
    ? liveProposalLabels(store, key)
    : new Set<string>();
  // …and SETTLED HISTORY, read once on the same terms: the derivation is one
  // scan of the milestone table, never one per entry. BOTH rungs this route
  // owns ask it — the membership gate below (CR-CRU-118 §S3a: a declared label
  // naming the RECORDED release that shipped this cr) and the insert rung
  // further down (§S2: a release-less row settled history already accounts
  // for) — so it is resolved here, above them both, and there is exactly one
  // of it.
  const claimingRelease = recordedReleaseClaiming(store, key);
  const entries: QueueEntryInput[] = [];
  for (let index = 0; index < rawEntries.length; index++) {
    const raw: unknown = rawEntries[index];
    if (raw === null || typeof raw !== "object") {
      return refuse(400, `entry at index ${index} is not an object`);
    }
    // Narrowed to a plain object at the JSON boundary; each field is validated
    // individually below before use.
    const fields = raw as Record<string, unknown>;
    if (typeof fields.cr !== "string" || fields.cr.length === 0) {
      return refuse(400, `entry at index ${index} is missing required field \`cr\``);
    }
    if (fields.wave === undefined || fields.wave === null) {
      return refuse(400, `entry at index ${index} is missing required field \`wave\``);
    }
    if (fields.dependsOn !== undefined && !Array.isArray(fields.dependsOn)) {
      return refuse(400, `entry at index ${index} has a non-array \`dependsOn\``);
    }
    const dependsOn = Array.isArray(fields.dependsOn)
      ? fields.dependsOn.map((dep) => String(dep))
      : [];
    // CR-CRU-091 §S2 — an EXPLICIT seq may ride the bulk post: `replaceQueue`
    // has carried one since C1, and an authored order must survive the
    // bootstrap that re-posts the table it came from. Never coerced: a
    // non-integer is refused by name and index rather than rounded into a
    // position nobody chose.
    if (fields.seq !== undefined && fields.seq !== null && !Number.isInteger(fields.seq)) {
      return refuse(400, `entry at index ${index} has a non-integer \`seq\``);
    }
    // CR-CRU-104 §S1 — the membership this entry DECLARES, AS RECEIVED, put
    // through the ONE membership decision `cr-plan` and `wave-sequence` also
    // pass through: the SHAPE of a declared label or lane, the live-proposal
    // requirement — the rule this route did not have, so a migration could
    // store membership in a release nobody proposed — and the lane refusal
    // CR-CRU-099 §S1/AC4a added here because `replaceQueue`'s own
    // `normalizeTrack` guard throws a plain `Error` this handler does not
    // catch, which would answer authored input 500. Refused by field name AND
    // index, this route's own shape.
    //
    // Nothing is COERCED on the way in. This route used to hand the gate
    // `String(fields.release)`, which turned a JSON number into the label
    // `"2"` and stored it while `cr-plan` type-refused the same input: a
    // migration storing membership the per-CR verb would have refused, which
    // is this CR's own thesis one field lower down. What the gate returns is
    // what may be stored — the declared label, and the NORMALISED lane.
    const membership = declareMembership(
      proposed,
      { release: fields.release, track: fields.track, cr: fields.cr },
      index,
      claimingRelease,
    );
    if ("fail" in membership) return deprecateRefusal(membership.fail);
    const release = membership.release;
    const track = membership.track;
    // §S1 — `lifecycle` is the one declared field that is a STRUCTURE, so its
    // SHAPE is refused by name and index exactly as a non-array `dependsOn`
    // is. `replaceQueue` stringifies it verbatim into `lifecycle_json` (its
    // INSERT's `lifecycle` binding) and `listQueue` publishes it back as a
    // `QueueLifecycle` (its `JSON.parse(row.lifecycle_json)` projection), so
    // anything else is a value no reader of that type can trust. What is
    // asserted is exactly what `QueueLifecycle` declares (`src/types.ts`) — no
    // further rule about the disposition itself, which is
    // `handleCrLifecycle`'s business (`cr-supersede` / `cr-void`).
    const declared =
      typeof fields.lifecycle === "object" &&
      fields.lifecycle !== null &&
      !Array.isArray(fields.lifecycle)
        ? (fields.lifecycle as Record<string, unknown>)
        : undefined;
    const state = declared?.state;
    const at = declared?.at;
    let lifecycle: QueueLifecycle | undefined;
    if (fields.lifecycle !== undefined && fields.lifecycle !== null) {
      if ((state !== "SUPERSEDED" && state !== "VOID") || typeof at !== "number") {
        return refuse(
          400,
          `entry at index ${index} has a \`lifecycle\` that is not one: a lifecycle carries ` +
            `{state: "SUPERSEDED" | "VOID", by?, reason?, at: epoch ms}`,
        );
      }
      lifecycle = {
        state,
        ...(typeof declared?.by === "string" ? { by: declared.by } : {}),
        ...(typeof declared?.reason === "string" ? { reason: declared.reason } : {}),
        at,
      };
    }
    entries.push({
      cr: fields.cr,
      ...(fields.title !== undefined && fields.title !== null
        ? { title: String(fields.title) }
        : {}),
      wave: String(fields.wave),
      dependsOn,
      ...(fields.size !== undefined && fields.size !== null
        ? { size: String(fields.size) }
        : {}),
      ...(typeof fields.seq === "number" ? { seq: fields.seq } : {}),
      // CR-CRU-099 §S1 — the three fields the `QueueEntryInput` interface
      // DECLARES, on the same footing as the six above: read
      // when the caller sends one, ABSENT when undeclared — never defaulted,
      // because an absent declaration is a fact — and left to `replaceQueue`'s
      // carry-forward, which already depends on all three. Until this CR the
      // route accepted them and read none, so a declared release was answered
      // `200` and stored as nothing (CR-CRU-091 §S8's five-verb boundary,
      // moved here because CR-CRU-078's e2e scenario declares through THIS
      // route). `release` and `track` are the values the membership gate
      // VETTED and returned; a property one literal deeper than these would
      // store nothing under its name at all.
      ...(release !== undefined ? { release } : {}),
      ...(track !== undefined ? { track } : {}),
      ...(lifecycle !== undefined ? { lifecycle } : {}),
    });
  }
  // CR-CRU-118 §S2 — the membership split, and it runs on the WHOLE batch
  // before a single row is written: this route is a full replace, so a
  // refusal raised half way through a write would leave a board nobody
  // authored. What the write would INVENT is refused; what it INHERITS is
  // warned about.
  //
  // The board AS HELD, read once — the same snapshot `replaceQueue`'s
  // carry-forward reads, so "the release this write will store" is decided
  // here exactly as it is decided there (`entry.release ?? snapshot.release`).
  // Nothing below re-implements the carry-forward; it only ASKS what the
  // carry-forward will leave.
  const held = new Map(store.listQueue(key).map((entry) => [entry.cr, entry]));
  // Settled history is `claimingRelease`, resolved once above the entry loop
  // because the membership gate reads the very same derivation (§S3a).
  const inheritedReleaseLess: string[] = [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]!;
    if (entry.release !== undefined) continue;
    const snapshot = held.get(entry.cr);
    if (snapshot === undefined) {
      // INVENTED: a cr the board has never seen, arriving with no membership
      // — the CR-CRU-117 incident, and the only thing this route refuses that
      // it used to accept. Refused by field, cr AND index (this route's own
      // shape), carrying the ONE requiredness sentence rather than a third
      // wording of it, and the help[] §S5 requires.
      //
      // UNLESS a recorded release's own `crs` set already NAMES it (user
      // ruling, 2026-09-10): then the write is not inventing membership, it is
      // carrying a row settled history already accounts for. On an EMPTY board
      // every entry is an insert, so without this rung a wiped-board restore —
      // which has actually happened here, 2026-08-29 — was refused at its
      // first landed row, one row per attempt. The question asked is a
      // property of the ROW and never of the board's size, so clearing the
      // board buys nothing: a shipped release cannot claim a CR that did not
      // exist when it shipped.
      if (claimingRelease(entry.cr) === undefined) {
        return refuse(
          400,
          `entry at index ${index} (${entry.cr}): ${RELEASE_REQUIRED}`,
          { help: roadmapHints.missingRelease },
        );
      }
      // Admitted — and named, because it IS a release-less row this write
      // carried, which is exactly what the warning below reports.
      inheritedReleaseLess.push(entry.cr);
      continue;
    }
    // INHERITED. A row the carry-forward will hand its held release back to
    // is not release-less at all, and LANDED work is history whose provenance
    // lives on a release record's own `crs` set (§S3a) — neither belongs on a
    // migration list. Everything else does, INCLUDING a disposed row: a VOID
    // cr carries no release either, which is why this set is larger than
    // §S1's live census and must not be reconciled with it.
    if (snapshot.release !== undefined) continue;
    if (snapshot.status === "COMPLETED" || snapshot.status === "COMPLETED_UNTRACKED") continue;
    inheritedReleaseLess.push(entry.cr);
  }
  // CR-CRU-095 §S3/AC12c, AC12i — a post whose defaults would leave a wave's
  // block is refused in `wave-sequence`'s own envelope (message AND help[]);
  // the store wrote nothing.
  let report: QueueSeqReport;
  try {
    report = store.replaceQueue(key, entries);
  } catch (error) {
    if (error instanceof QueueWaveOverflowError) return deprecateRefusal(waveOverflow(error));
    throw error;
  }
  const known = new Set(entries.map((entry) => entry.cr));
  const unknownDependencies = [
    ...new Set(
      entries.flatMap((entry) => entry.dependsOn).filter((dep) => !known.has(dep)),
    ),
  ];
  return json({
    ok: true,
    entries: queueRead(store, key).entries,
    unknownDependencies,
    // CR-CRU-091 §S2/AC23 — warn-and-write: the post landed, and the crs whose
    // position this write invented are named rather than left to read as
    // authored ones. CR-CRU-118 §S2 adds the membership half of the same rung,
    // ADDITIVELY: a post can invent a position and inherit a release-less row
    // in the same call, so both findings arrive.
    // CR-CRU-118 §S3 — the route-level notice leads, because it is a finding
    // about the DOOR rather than about any row this call carried, and the
    // per-row findings follow it unchanged.
    warnings: [
      ...DEPRECATED_ROUTE_NOTICE,
      ...seqScaleWarnings(report),
      ...inheritedReleaseLessWarnings(inheritedReleaseLess),
    ],
  });
}

// ── CR-CRU-091 §S3-§S8 — roadmap registration: the five verbs ──────────────

/**
 * §S5 — one non-fatal finding on a declaration. STRUCTURED rather than prose
 * because five clients RENDER these (§S9: the client holds no business rule),
 * and a client parsing an English sentence to find the crs would be deciding
 * something. `message` is the ready-to-print line; `crs` / `containers` carry
 * the same facts machine-readably.
 */
interface QueueWarning {
  code:
    | "out-of-order"
    | "cross-wave-backwards"
    | "defaulted-seq"
    | "unsequenced-members"
    | "inherited-release-less"
    | "deprecated-route"
    | "unknown-corrected";
  message: string;
  crs?: string[];
  containers?: string[];
  /** CR-CRU-118 §S3 — the machine half of the deprecation notice: the per-CR
   *  verbs that replace the door that raised it, beside `crs`/`containers` and
   *  for the same reason. A client that had to regex an English sentence for
   *  them would be deciding something (§S9). */
  verbs?: string[];
  /** CR-CRU-119 §S1 — the machine half of the seq finding's CAUSE, on
   *  `defaulted-seq` alone: `invented` is a position this write chose (a new
   *  entry, or one whose wave moved), `preserved` is one the entry already held
   *  whose scale collides with a sibling's. The two read identically on `crs`,
   *  so without this field a client would have to regex the prose to tell a
   *  defaulting from a collision — deciding something (§S9). */
  seqCause?: "invented" | "preserved";
}

/**
 * §S2/AC23 — the warn-and-write rung, shared by the queue post and cr-plan.
 *
 * CR-CRU-119 §S1 — ONE trigger, TWO causes, and the single sentence this used
 * to build was FALSE for one of them. A cr whose position the write INVENTED
 * (a new entry, or one whose wave moved) keeps that sentence to the byte,
 * because for that cause it was always correct. A cr that KEPT the position it
 * already held gets one that says what actually happened: nothing was
 * defaulted, and the held value's scale collides with a sibling's. `seqCause`
 * carries the same split machine-readably (§S9 — the fleet renders findings
 * and decides nothing, so telling the causes apart may not require parsing
 * prose), and the `code` stays ONE: the cause is a property OF this finding,
 * not a second finding, and the published vocabulary five clients render does
 * not grow a member for it.
 *
 * The trigger set is untouched (§S2): every cr the store names still earns a
 * finding, in the same call, naming the same crs.
 */
function seqScaleWarnings({ defaultedSeq, preservedSeq }: QueueSeqReport): QueueWarning[] {
  const held = new Set(preservedSeq);
  const invented = defaultedSeq.filter((cr) => !held.has(cr));
  const preserved = defaultedSeq.filter((cr) => held.has(cr));
  const warnings: QueueWarning[] = [];
  if (invented.length > 0) {
    warnings.push({
      code: "defaulted-seq",
      message:
        `seq was defaulted for ${invented.join(", ")} while a sibling in the same wave or release carries ` +
        `one on a DIFFERENT SCALE — the two interleave in an order nobody authored; run ` +
        `wave-sequence --release <v> --wave <n> --crs <the whole ordered list> to author it`,
      crs: invented,
      seqCause: "invented",
    });
  }
  if (preserved.length > 0) {
    warnings.push({
      code: "defaulted-seq",
      message:
        `${preserved.join(", ")} kept the seq it already holds, and that position sits on a ` +
        `DIFFERENT SCALE from a sibling in the same wave or release — this write chose nothing, ` +
        `and the two scales interleave in an order nobody authored; run ` +
        `wave-sequence --release <v> --wave <n> --crs <the whole ordered list> to author it`,
      crs: preserved,
      seqCause: "preserved",
    });
  }
  return warnings;
}

/**
 * CR-CRU-118 §S2 — the warn half of the bulk route's split: the crs the write
 * INHERITED release-less. Shaped like `defaultedSeq` because it is the same
 * rung — the post LANDED, and the rows it could not give a membership are
 * named rather than left to read as authored ones. `crs` is the migration
 * list, and it shrinks to zero as those crs are planned into a release; the
 * `message` is the ready-to-print line, so no client parses prose (§S9).
 */
function inheritedReleaseLessWarnings(crs: string[]): QueueWarning[] {
  if (crs.length === 0) return [];
  return [
    {
      code: "inherited-release-less",
      message:
        `${crs.join(", ")} were kept as they stand and still name no release — this post inherited ` +
        `them release-less and invented nothing, but every live CR names the release it targets; ` +
        `run cr-plan --cr <cr> --release <v> --wave <n> --title <brief> for each to empty this list`,
      crs,
    },
  ];
}

/**
 * CR-CRU-118 §S3 — the per-CR verbs that replace the bulk door, in the CR's
 * own order. The bulk door's client verb, `queue-file`, is retired (DN D4's
 * fallout §1): it posted the whole README table, dropped the release qualifier
 * that table printed, and was the route both measured membership incidents
 * arrived through. Rather than teach it to parse membership — which would make
 * a corpse comfortable instead of forcing its replacement to exist — the route
 * SAYS what it is.
 */
const QUEUE_ROUTE_REPLACEMENT_VERBS = ["cr-plan", "cr-depends", "wave-sequence"];

/**
 * §S3 — the notice itself, raised on EVERY answer the bulk door gives.
 *
 * CONSTANT, so it is built once and shared: it carries no per-call fact, and
 * a fresh object per request would allocate for nothing.
 *
 * ADDITIVE and never a replacement — it rides BESIDE `defaulted-seq` and
 * `inherited-release-less` on the same call, because a notice that displaced
 * another finding would HIDE it, which is strictly worse than no notice. On a
 * SUCCEEDING call as well as a refused one: a warning only the failure path
 * emits is invisible exactly when the route is being used as intended. And
 * DEPRECATED IS NOT REMOVED — the route still writes, and today's whole table
 * still bootstraps.
 *
 * `message` is the ready-to-print line the five clients render; `verbs` is the
 * same fact machine-readably, so no client parses prose to find it (§S9).
 */
const DEPRECATED_ROUTE_NOTICE: readonly QueueWarning[] = [
  {
    code: "deprecated-route",
    message:
      `the bulk queue post is DEPRECATED and will be removed: declare membership per CR with ` +
      `${QUEUE_ROUTE_REPLACEMENT_VERBS[0]}, dependencies with ${QUEUE_ROUTE_REPLACEMENT_VERBS[1]}, ` +
      `and order with ${QUEUE_ROUTE_REPLACEMENT_VERBS[2]}`,
    verbs: QUEUE_ROUTE_REPLACEMENT_VERBS,
  },
];

/**
 * §S3 — the notice riding a refusal a SHARED helper built: the membership
 * gate's 400/404, the wave-overflow envelope, the caller-auth seam's 409. By
 * the time this route sees those they are already Responses, and inventing a
 * second wording of each refusal here is exactly what CR-CRU-104 §S1 forbids —
 * so the finding is merged into the answer instead, ahead of whatever that
 * answer already raised. Refusals only: the success path builds its own
 * `warnings` array and pays no round trip.
 */
async function deprecateRefusal(res: Response): Promise<Response> {
  const body = (await res.json()) as Record<string, unknown>;
  const raised = Array.isArray(body.warnings) ? (body.warnings as QueueWarning[]) : [];
  return json({ ...body, warnings: [...DEPRECATED_ROUTE_NOTICE, ...raised] }, res.status);
}

/** §S5 — a cr's container, as the warnings name it: `release/wave`. */
function containerLabel(entry: Pick<QueueEntry, "release" | "wave">): string {
  return `${entry.release ?? "-"}/${entry.wave}`;
}

/**
 * CR-CRU-095 §S3/AC12f, AC12i — the ONE overflow envelope, as the bulk post
 * and `cr-plan` answer the store's refusal: `wave-sequence`'s message (already
 * on the error) and `wave-sequence`'s `help[]`, for the offending row's
 * container and the seq that would leave the block.
 */
function waveOverflow(error: QueueWaveOverflowError): Response {
  return fail(400, error.message, {
    help: roadmapHints.waveOverflow(containerLabel(error), error.seq),
  });
}

/**
 * §S5 — the ONE finding that refuses: a dependency cycle THROUGH `start`.
 * Returns the members in order, `start` closing the ring, or null. Scoped to
 * the crs the call names, so an unrelated cycle elsewhere in the backlog does
 * not block a declaration that has nothing to do with it.
 */
function findDependencyCycle(graph: Map<string, string[]>, start: string): string[] | null {
  const path: string[] = [];
  const explored = new Set<string>([start]);
  const walk = (node: string): boolean => {
    path.push(node);
    for (const dep of graph.get(node) ?? []) {
      if (dep === start) {
        path.push(start);
        return true;
      }
      if (explored.has(dep)) continue;
      explored.add(dep);
      if (walk(dep)) return true;
    }
    path.pop();
    return false;
  };
  return walk(start) ? path : null;
}

/**
 * §S5 — the cycle check every write verb runs BEFORE writing: refusing here
 * means nothing was written, which is the whole point.
 *
 * `entries` is the graph the write would LEAVE BEHIND, and the CALLER owes
 * that. CR-CRU-106 §S2 — this used to read "neither verb edits `dependsOn`,
 * so the stored graph IS that graph", and that precondition is gone:
 * `cr-depends` edits exactly that column, so for it the stored rows are
 * precisely not the post-write graph and it hands the PROSPECTIVE ones — the
 * stored rows with the subject's set replaced by the declared one. Every ring
 * a declaration could close is invisible to a stored-graph read, because the
 * closing edge is still in the request body; a guard reading `listQueue` for
 * that verb would pass the cycle and then write it.
 */
function refuseDependencyCycle(entries: QueueEntry[], touched: string[]): Response | null {
  const known = new Set(entries.map((entry) => entry.cr));
  const graph = new Map(
    entries.map((entry) => [entry.cr, entry.dependsOn.filter((dep) => known.has(dep))]),
  );
  for (const cr of touched) {
    const cycle = findDependencyCycle(graph, cr);
    if (cycle !== null) {
      return fail(409, `dependency cycle refused: ${cycle.join(" → ")} — nothing was written`, {
        help: roadmapHints.dependencyCycle(cycle),
      });
    }
  }
  return null;
}

/**
 * §S5 — the two findings that WARN. The sequence stands exactly as authored;
 * Crucible never substitutes an order of its own. Scoped to the crs the call
 * touched, as dependant or as dependency, so a verb reports what it affected
 * rather than the whole backlog's history.
 */
function dependencyWarnings(entries: QueueEntry[], touched: Set<string>): QueueWarning[] {
  const byCr = new Map(entries.map((entry) => [entry.cr, entry]));
  const warnings: QueueWarning[] = [];
  for (const entry of entries) {
    for (const dep of entry.dependsOn) {
      const dependency = byCr.get(dep);
      if (dependency === undefined) continue;
      if (!touched.has(entry.cr) && !touched.has(dep)) continue;
      const order = compareContainers(entry, dependency);
      if (order === 0) {
        if (entry.seq < dependency.seq) {
          warnings.push({
            code: "out-of-order",
            message: `${entry.cr} precedes its own dependency ${dep} — stored as authored`,
            crs: [entry.cr, dep],
          });
        }
      } else if (order < 0) {
        const containers = [containerLabel(entry), containerLabel(dependency)];
        warnings.push({
          code: "cross-wave-backwards",
          message: `${containers[0]!} depends backwards on ${containers[1]!} — stored as authored`,
          containers,
        });
      }
    }
  }
  return warnings;
}

/** §S5 — deps naming no known cr: FLAGGED, never rejected (AC9). */
function unknownDependencies(entries: QueueEntry[], touched: Set<string>): string[] {
  const known = new Set(entries.map((entry) => entry.cr));
  return [
    ...new Set(
      entries
        .filter((entry) => touched.has(entry.cr))
        .flatMap((entry) => entry.dependsOn)
        .filter((dep) => !known.has(dep)),
    ),
  ];
}

/** CR-CRU-104 §S1 — what a caller DECLARES about a cr's release membership,
 *  AS RECEIVED. Each field is `unknown` because the SHAPE of a declaration is
 *  itself one of the rules the gate below owns: the migration door coerced a
 *  non-string with `String()` and stored the label the coercion produced —
 *  membership `cr-plan` type-refuses — so a parameter typed `string` would put
 *  the type check outside the one decision and let the two doors part again. A
 *  field is UNDECLARED when it is absent or null, which is a fact and never a
 *  default (CR-CRU-099 §S1). */
interface MembershipDeclaration {
  release?: unknown;
  track?: unknown;
  /** CR-CRU-118 §S3a — the cr whose SETTLED HISTORY may admit a label holding
   *  no live proposal. A declaration that names no cr (`wave-sequence` carries
   *  a whole ordered list, not one row) reaches only the live-proposal door,
   *  which is exactly today's rule. */
  cr?: string;
}

/**
 * CR-CRU-091 §S8's TYPE refusal of a declared release, as `cr-plan` has
 * answered it since that CR shipped, hoisted to ONE string in CR-CRU-104's
 * VERIFY round: the migration door now answers the same meaning for the same
 * input (a non-string or empty label) in its own field+index shape, and a
 * second wording of it is exactly what §S1 forbids. `handleCrPlan` states the
 * REQUIREDNESS — its whole declaration is a release — and the gate states the
 * SHAPE; both cite this sentence.
 */
const RELEASE_REQUIRED = "`release` is required — the release this cr targets";

/**
 * CR-CRU-104 §S1 — the LIVE proposals a declaration may target, resolved ONCE
 * per request. The bulk post asks per entry, so the labels are read here
 * rather than inside the gate: a 100-row migration must not re-scan the
 * project's milestones 100 times.
 */
function liveProposalLabels(store: Store, key: string): ReadonlySet<string> {
  return new Set(
    store
      .listReleaseProposals(key)
      .flatMap((proposal) => (proposal.label !== undefined ? [proposal.label] : [])),
  );
}

/**
 * CR-CRU-118 §S2 — THE derivation, and the ONE place it is written: does
 * settled history already claim this cr? It answers with the RECORDED release
 * whose own `crs` set names it, or `undefined` when none does.
 *
 * A derivation from settled fact, and self-checking: it cannot admit a
 * genuinely new CR, because a shipped release cannot claim one, and it cannot
 * add scope to a closed release, because the release must already name the cr
 * itself. It is emphatically NOT a test of whether the board is empty — that
 * would be a licence ("clear the board, then post anything"); what makes a row
 * admissible is a property of the ROW.
 *
 * Two doors read it. The bulk post's insert rung (§S2) asks it for the 62
 * landed 0.1.x rows a wiped-board restore carries, which name no release
 * because none was tracked when they shipped; `cr-plan --release 0.1.0` (§S3a)
 * asks it for the same rows when their history is given back to them. Two
 * independent copies of this rule would drift, and the drift would be silent.
 *
 * Resolved ONCE per request and returned as a lookup, the `liveProposalLabels`
 * precedent: `listReleases` re-queries and re-JSON-parses the whole milestone
 * table, and the bulk route asks per entry — a 115-row restore must not scan
 * settled history 115 times. A release recorded without a label still CLAIMS,
 * so it answers in the wording `handleCrLifecycle` already uses for one.
 */
function recordedReleaseClaiming(store: Store, key: string): (cr: string) => string | undefined {
  const claiming = new Map<string, string>();
  for (const release of store.listReleases(key)) {
    const label = release.label ?? "an unlabelled release";
    for (const cr of release.crs ?? []) {
      if (!claiming.has(cr)) claiming.set(cr, label);
    }
  }
  return (cr) => claiming.get(cr);
}

/**
 * The shipped release that holds each CR: the label whose derived list
 * (`Store.derivedReleaseCrs`) names it, the first to, or `undefined`. A ship
 * stores no list of its own, so a merged CR is held by the release it shipped
 * in through this list alone. `cr-plan` alone reads it, beside
 * `recordedReleaseClaiming`: such a CR may be declared on in its shipped
 * release, and `shippedFieldsChanged` keeps everything but its declarations as
 * it shipped.
 */
function shippedReleaseHolding(store: Store, key: string): (cr: string) => string | undefined {
  const holding = new Map<string, string>();
  for (const [label, derived] of store.derivedReleaseCrs(key)) {
    for (const cr of derived.crs) {
      if (!holding.has(cr)) holding.set(cr, label);
    }
  }
  return (cr) => holding.get(cr);
}

/**
 * The fields a `cr-plan` call would change on a CR whose entry stands in a
 * shipped release (the one that holds it, or, declared on by its name alone,
 * the one it was left unmerged in), in the order release, wave, title, points;
 * none when the CR's entry does not sit in that release. Such a CR takes a
 * goal, corrections and ACs, and nothing else: its release, wave, title and
 * points stand as held. Points not given change nothing.
 */
function shippedFieldsChanged(
  entry: QueueEntry | undefined,
  holder: string | undefined,
  given: { release: string; wave: string; title: string; points: number | undefined },
): string[] {
  if (entry === undefined || holder === undefined || entry.release !== holder) return [];
  return [
    ...(given.release !== entry.release ? ["release"] : []),
    ...(given.wave !== entry.wave ? ["wave"] : []),
    ...(given.title !== entry.title ? ["title"] : []),
    ...(given.points !== undefined && given.points !== entry.points ? ["points"] : []),
  ];
}

/**
 * CR-CRU-104 §S1 — the ONE membership-declaration decision, and the only
 * place the rules of declaring release membership are written: the
 * live-proposal requirement (CR-CRU-091 §S1/§S3 — the super container exists
 * before a CR can target it, and a label whose proposal a real release has
 * CONSUMED is settled history) and track normalisation with its refusal
 * (CR-CRU-091 §S2/AC17, CR-CRU-099 §S1/AC4a). The slot/scale rules that
 * decide `seq` and whether a `defaulted-seq` warning is earned are the other
 * half, and are already one rule reached from both writers — `nextFreeSlot` /
 * `inWaveBlock` in the store, rendered by `seqScaleWarnings` here.
 *
 * Reached from EVERY route that declares membership: the bulk `POST …/queue`
 * (the MIGRATION door, per entry), `cr-plan` and `wave-sequence`. Until this
 * CR the live-proposal requirement lived on the per-CR verbs alone, so a
 * migration could store membership in a release nobody proposed — the write
 * `cr-plan` answers 404 for. A migration that stores membership the per-CR
 * verb would have refused is a migration that corrupts the board.
 *
 * `at` is the offending `entries[]` INDEX, and is the one thing that differs
 * between the two shapes: the bulk post refuses by field name AND index, the
 * per-CR verbs by field. The ANSWER — status, meaning, `help[]` — is the same
 * either way. Returns the values that may be STORED: the validated release and
 * the NORMALISED track.
 */
function declareMembership(
  proposed: ReadonlySet<string>,
  declared: MembershipDeclaration,
  at?: number,
  claimingRelease?: (cr: string) => string | undefined,
): { release: string | undefined; track: string | undefined } | { fail: Response } {
  // CR-CRU-104 §S1 — the SHAPE of a declaration, refused before its meaning
  // is judged: you cannot ask whether a label holds a live proposal, or which
  // lane a value names, until it is a label at all. The migration door used
  // to coerce here (`String(fields.release)`), which stored `2` as `"2"` and
  // `cr-plan` type-refuses the same input — the divergence this CR is about,
  // one field lower down. `cr-plan`'s own sentence is answered rather than a
  // second wording of it; on the bulk door it answers a value that WAS
  // declared and carries no label, in that route's field+index shape.
  if (
    declared.release !== undefined &&
    declared.release !== null &&
    (typeof declared.release !== "string" || declared.release.length === 0)
  ) {
    return {
      fail: fail(
        400,
        at === undefined ? RELEASE_REQUIRED : `entry at index ${at}: ${RELEASE_REQUIRED}`,
      ),
    };
  }
  if (
    declared.track !== undefined &&
    declared.track !== null &&
    typeof declared.track !== "string"
  ) {
    const sentence = `\`track\` must be declared as a string — ${TRACK_LANE_RULE}`;
    return {
      fail: fail(400, at === undefined ? sentence : `entry at index ${at}: ${sentence}`),
    };
  }
  const release = typeof declared.release === "string" ? declared.release : undefined;
  let track: string | undefined;
  if (typeof declared.track === "string") {
    const normalized = normalizeTrack(declared.track);
    if (normalized === null) {
      // The two SHIPPED wordings, verbatim — one names the field and the
      // index, the other the field. The lane rule they cite is one string.
      return {
        fail: fail(
          400,
          at === undefined
            ? `\`track\` "${declared.track}" carries no lane number — ${TRACK_LANE_RULE}`
            : `entry at index ${at} has a \`track\` carrying no lane number: ` +
              `"${declared.track}" — ${TRACK_LANE_RULE}`,
        ),
      };
    }
    track = normalized;
  }
  if (release !== undefined && !proposed.has(release)) {
    // CR-CRU-118 §S3a — the SECOND door, and the only one this CR opens: a
    // label naming a RECORDED release is accepted where `claimingRelease`
    // answers that label for the cr. The bulk post and plan-file hand in
    // `recordedReleaseClaiming`, the release's own stored `crs`; `cr-plan`
    // hands in that and `shippedReleaseHolding`, the release's derived list,
    // and keeps a CR it holds as it shipped (`shippedFieldsChanged`). Either
    // way the release must already hold the cr, so no door adds scope to a
    // closed release or admits a CR it never held.
    //
    // ORDER IS THE RULE. A LIVE proposal wins above and asks for no `crs`
    // membership at all — an in-flight release has shipped nothing yet — and a
    // recorded release admits only what IT claims, so being historical buys a
    // cr no label but its own. Anything else keeps CR-CRU-091 §S8's refusal
    // VERBATIM, message and help alike: this CR adds a door and widens none.
    //
    // ONE derivation, read through `recordedReleaseClaiming` — the same lookup
    // §S2's bulk-insert rung asks. A second copy of this rule would drift, and
    // the drift would be silent: a restore admitting a row the backfill
    // refused, or the reverse.
    const claimedBy =
      declared.cr === undefined ? undefined : claimingRelease?.(declared.cr);
    if (claimedBy !== release) {
      const sentence = `release ${release} has no live proposal — it is not a plannable target`;
      return {
        fail: fail(404, at === undefined ? sentence : `entry at index ${at}: ${sentence}`, {
          help: roadmapHints.unproposedRelease(release),
        }),
      };
    }
  }
  return { release, track };
}

/**
 * §S8 — the wire shape of one proposal: the candidate list §S6 asks from.
 * Its `id` is the event id `DELETE …/releases/<id>` removes it by.
 */
function proposalBrief(event: RunEvent, queue: QueueEntry[]) {
  const label = event.label ?? "";
  return {
    id: event.id,
    label,
    ...(event.targetAt !== undefined ? { targetAt: event.targetAt } : {}),
    ...(event.startedAt !== undefined ? { startedAt: event.startedAt } : {}),
    ...(event.startCommit !== undefined ? { startCommit: event.startCommit } : {}),
    timestamp: event.timestamp,
    // §S6 P7 — the waves already planned against this release. Joined HERE so
    // five clients cannot each join it differently; the ASKING stays theirs.
    waves: [
      ...new Set(queue.filter((entry) => entry.release === label).map((entry) => entry.wave)),
    ].sort((a, b) => waveNumber(a) - waveNumber(b)),
  };
}

/**
 * CR-CRU-091 §S8 — GET …/projects/<key>/release-proposals: the LIVE proposals,
 * ascending by version. `listReleases` is NOT repurposed (§S1): settled
 * history and a plan are different kinds, and one query returning both would
 * render the pair §S1 forbids. Existence is validated the handleQueueGet way
 * (UUID shape, then the row) — an archived project answers 200 with an empty
 * list through the store's NOT_ARCHIVED exclusion.
 */
function handleReleaseProposalsGet(
  store: Store,
  key: string,
  req: Request,
  url: URL,
): Response {
  if (!UUID_RE.test(key)) {
    return fail(400, "projectKey must be a UUID", { help: hints.unknownProject });
  }
  if (store.getProject(key) === null) {
    return fail(404, `unknown project: ${key}`, { help: hints.unknownProject });
  }
  const queue = store.listQueue(key);
  const proposals = store.listReleaseProposals(key).map((event) => proposalBrief(event, queue));
  return reply(req, url, { ok: true, proposals, totalCount: proposals.length });
}

/**
 * CR-CRU-091 §S8 — POST …/projects/<key>/release-proposals: `release-propose`.
 * Records or REVISES the live proposal for one label (§S1/AC21 — a revision
 * retires its predecessor in one transaction, never an in-place edit).
 */
async function handleReleasePropose(store: Store, key: string, req: Request): Promise<Response> {
  const pk = requireProject(store, key);
  if ("fail" in pk) return pk.fail;
  const body = (await readBody(req)) ?? {};
  const caller = requireOrchestrator(store, pk.key, body);
  if ("fail" in caller) return caller.fail;
  if (typeof body.label !== "string" || body.label.length === 0) {
    return fail(400, "`label` is required — the version this release proposes to ship");
  }
  // §S1 — `targetAt` is epoch SECONDS, the unit `releasedAt` uses. Refused
  // rather than dropped when malformed: a declared target that silently
  // vanished would read back as "no target was ever declared".
  //
  // CR-CRU-118 §S4 — and ABSENCE is refused too, HERE, at the door: the rule
  // lives server-side rather than only in the five clients' argparse, because
  // a rule that lives only in a flag is one any other caller walks past.
  //
  // THE ORDER MATTERS, AND THIS IS THE ORDER. Absence is decided before
  // `recordReleaseProposal` is reached — therefore before its convergence
  // check `live.targetAt === meta.targetAt` is ever consulted. A re-proposal
  // that DROPS the target would otherwise compare a held number against
  // `undefined`, MISS convergence, fall through to the revision branch, and
  // retire the live row in favour of one carrying no target at all: a
  // declared date destroyed by a call that mentioned no date. Refused at the
  // door, the held target survives untouched, and downstream the comparison
  // only ever weighs two numbers.
  //
  // The two findings keep SEPARATE sentences: a caller who typed nothing and
  // a caller who typed "yesterday" need different next moves, so absence is
  // not collapsed into the shape complaint below.
  if (body.targetAt === undefined || body.targetAt === null) {
    return fail(
      400,
      "`targetAt` is required — the date this release is aiming at, in epoch SECONDS",
      { help: roadmapHints.missingTarget },
    );
  }
  if (typeof body.targetAt !== "number" || !Number.isFinite(body.targetAt) || body.targetAt <= 0) {
    return fail(400, "`targetAt` must be a positive number of epoch SECONDS");
  }
  const targetAt: number = body.targetAt;
  const label: string = body.label;
  const { event, changed } = store.atomically(() =>
    store.recordReleaseProposal(pk.key, caller.agentId, {
      label,
      targetAt,
      ...eventContext(body),
    }),
  );
  return json({
    ok: true,
    converged: !changed,
    proposal: {
      label: event.label ?? body.label,
      ...(event.targetAt !== undefined ? { targetAt: event.targetAt } : {}),
    },
  });
}

/**
 * POST …/projects/<key>/release-proposals/<label>/start: `release-start`.
 * Records that the release has started — its branch was cut at `commit` — on
 * the release's own live proposal record. A shipped label answers 409 (checked
 * first), an unproposed one 404, and a repeat start the start already held.
 */
async function handleReleaseStart(
  store: Store,
  key: string,
  label: string,
  req: Request,
): Promise<Response> {
  const pk = requireProject(store, key);
  if ("fail" in pk) return pk.fail;
  const body = (await readBody(req)) ?? {};
  const caller = requireOrchestrator(store, pk.key, body);
  if ("fail" in caller) return caller.fail;
  if (typeof body.commit !== "string" || body.commit.length === 0) {
    return fail(400, "`commit` is required — the commit the release's branch was cut at");
  }
  const commit: string = body.commit;
  const result = store.atomically(() => store.recordReleaseStart(pk.key, caller.agentId, { label, commit }));
  if ("refused" in result) {
    return result.refused === "shipped"
      ? fail(409, `release ${label} has shipped; a shipped release does not start`)
      : fail(404, `release ${label} is not proposed; release-propose it first`, {
          help: [`release-propose ${shellOption("--label", label)} --target <YYYY-MM-DD>`],
        });
  }
  const { event, changed } = result;
  return json({
    ok: true,
    changed,
    release: { label, startedAt: event.startedAt, startCommit: event.startCommit },
  });
}

/**
 * CR-CRU-091 §S8 — POST …/projects/<key>/queue/plan: `cr-plan`. The per-CR
 * upsert of one declaration; re-running with different values is a legitimate
 * re-plan (§S3), and re-running with the SAME values writes nothing (§S7).
 */
async function handleCrPlan(store: Store, key: string, req: Request): Promise<Response> {
  const pk = requireProject(store, key);
  if ("fail" in pk) return pk.fail;
  const body = (await readBody(req)) ?? {};
  const caller = requireOrchestrator(store, pk.key, body);
  if ("fail" in caller) return caller.fail;
  if (typeof body.cr !== "string" || body.cr.length === 0) {
    return fail(400, "`cr` is required — the CR this plan declares");
  }
  // A CR the board holds is declared on by its name alone: a call giving none
  // of its release, wave and title, and any of its goal, corrects, acs or
  // points, keeps the three as held. A CR the board does not hold needs all
  // three, and a call giving only some of them is refused below.
  const held = store.listQueue(pk.key).find((entry) => entry.cr === body.cr);
  const byName =
    [body.release, body.wave, body.title].every((given) => given === undefined || given === null) &&
    (body.goal !== undefined ||
      body.corrects !== undefined ||
      body.acs !== undefined ||
      (body.points ?? undefined) !== undefined);
  if (byName && held === undefined) {
    return fail(
      400,
      `${body.cr} is not on the board: a CR not filed needs its release, wave and title`,
      { help: roadmapHints.unfiledCr(body.cr) },
    );
  }
  const placed: { release: unknown; wave: unknown; title: unknown } =
    byName && held !== undefined
      ? { release: held.release, wave: held.wave, title: held.title }
      : { release: body.release, wave: body.wave, title: body.title };
  // The REQUIREDNESS is this verb's own — its whole declaration is a release
  // — and the sentence is the one the gate answers for a declared value that
  // carries no label, so the two doors cannot fork it.
  //
  // CR-CRU-118 §S1/§S5 — ABSENCE carries the move that fixes it. The two
  // branches answer ONE sentence and differ only in `help[]`, deliberately: a
  // field that was never sent is answered with the route that lists the live
  // proposals (the sibling refusal one field lower names the same route), while
  // a value that WAS declared and carries no label is a SHAPE complaint whose
  // remedy is the caller's own input — and whose help-less envelope is pinned
  // as parity with the bulk door's identical refusal
  // (tests/unit/queue-membership-one-rule.test.ts, CR-CRU-104 §S2/AC3).
  if (placed.release === undefined || placed.release === null) {
    return fail(400, RELEASE_REQUIRED, { help: roadmapHints.missingRelease });
  }
  if (typeof placed.release !== "string" || placed.release.length === 0) {
    return fail(400, RELEASE_REQUIRED);
  }
  if (placed.wave === undefined || placed.wave === null || String(placed.wave).length === 0) {
    return fail(400, "`wave` is required — the wave within the release");
  }
  if (typeof placed.title !== "string" || placed.title.length === 0) {
    return fail(400, "`title` is required — the CR's brief");
  }
  const release = placed.release;
  const wave = String(placed.wave);
  const title = placed.title;
  // CR-CRU-022 §S1 — story points are optional; when sent they must sit on
  // the planning-poker Fibonacci scale, refused BEFORE anything is written.
  const points = body.points ?? undefined;
  if (
    points !== undefined &&
    (typeof points !== "number" || !STORY_POINT_SCALE.includes(points))
  ) {
    return fail(
      400,
      `\`points\` must be on the planning-poker Fibonacci scale ` +
        `${STORY_POINT_SCALE.join(", ")} — got ${JSON.stringify(points)}`,
    );
  }
  // The CR's declarations, each refused by name before anything is written.
  const declared = parseCrDeclarations(body, body.cr);
  if ("fail" in declared) return declared.fail;
  // A CR its shipped release holds keeps its release, wave, title and points;
  // a call that would change any of them is refused, naming each, and writes
  // nothing.
  const shippedIn = shippedReleaseHolding(store, pk.key);
  const holder = shippedIn(body.cr);
  const live = liveProposalLabels(store, pk.key);
  // A filed CR whose entry sits in a shipped release it did not ship in,
  // declared on by its name alone, stays there as held: it takes a goal,
  // corrections and ACs, and its points stand until it is planned into a live
  // release.
  const leftIn =
    byName && !live.has(release) && store.listReleases(pk.key).some((shipped) => shipped.label === release)
      ? release
      : undefined;
  const standsIn = holder !== undefined && held?.release === holder ? holder : leftIn;
  const shippedChanges = shippedFieldsChanged(held, standsIn, { release, wave, title, points });
  if (shippedChanges.length > 0 && standsIn !== holder) {
    return fail(
      409,
      `${body.cr} is left unmerged in release ${standsIn}, which has shipped: its release, wave, title and ` +
        `points stand as held until it is planned into a live release, and this call would change its ` +
        shippedChanges.join(", "),
      { help: roadmapHints.unmergedInShippedRelease(body.cr) },
    );
  }
  if (shippedChanges.length > 0) {
    return fail(
      409,
      `${body.cr} shipped in release ${holder}, and its release, wave, title and points stand as ` +
        `they shipped: this call would change its ${shippedChanges.join(", ")}`,
      { help: roadmapHints.shippedCrStands(body.cr) },
    );
  }
  // CR-CRU-104 §S1 — the ONE membership rule, the same decision the migration
  // door passes through. `cr-plan` declares no track, so `release` is its
  // whole declaration.
  //
  // CR-CRU-118 §S3a — and the cr it declares for, because a label holding no
  // live proposal is still admissible where the RECORDED release that shipped
  // that cr already names it. The derivation is handed in rather than re-asked
  // inside the gate, the `liveProposalLabels` precedent: one scan of settled
  // history per request, and the same one §S2's insert rung reads.
  const recorded = recordedReleaseClaiming(store, pk.key);
  const membership = declareMembership(
    live,
    { release, cr: body.cr },
    undefined,
    (cr) => (cr === body.cr && leftIn !== undefined ? leftIn : (recorded(cr) ?? shippedIn(cr))),
  );
  if ("fail" in membership) return membership.fail;
  // §S5 — the cycle refusal runs BEFORE the write. THIS verb edits no
  // `dependsOn`, so the stored graph already is the graph the write leaves
  // (CR-CRU-106 §S2 — a verb that does edit it owes the prospective graph
  // instead, and `handleCrDepends` builds one).
  const cycle = refuseDependencyCycle(store.listQueue(pk.key), [body.cr]);
  if (cycle !== null) return cycle;

  // CR-CRU-095 §S3/AC12f — a full block refuses the plan, in `wave-sequence`'s
  // envelope, and nothing is written.
  let report: QueueSeqReport & { changed: boolean };
  try {
    report = store.upsertQueueEntry(
      pk.key,
      {
        cr: body.cr,
        release,
        wave,
        title,
        ...(points !== undefined ? { points } : {}),
        ...declared.facts,
      },
      declarationAuthor(caller),
    );
  } catch (error) {
    if (error instanceof QueueWaveOverflowError) return waveOverflow(error);
    throw error;
  }
  const { changed } = report;
  const { entries } = queueRead(store, pk.key);
  const touched = new Set([body.cr]);
  return json({
    ok: true,
    converged: !changed,
    entry: entries.find((entry) => entry.cr === body.cr),
    // §S7 — a converged call emits no warning it did not earn.
    warnings: changed
      ? [
          ...dependencyWarnings(entries, touched),
          ...seqScaleWarnings(report),
          ...unknownCorrectedWarnings(entries, declared.facts.corrects),
        ]
      : [],
    unknownDependencies: unknownDependencies(entries, touched),
  });
}

/** The declarations a `cr-plan` call gives, as the store takes them. */
interface CrDeclarations {
  goal?: string | null;
  corrects?: string[] | null;
  acs?: number | null;
}

/**
 * `cr-plan`'s `goal`, `corrects` and `acs`, validated. Absent leaves the held
 * value alone and `null` withdraws it. A goal is any non-empty text, kept as
 * given; `corrects` is a list of one or more CR names, none blank, that never
 * names the CR itself, and an empty one is refused; `acs` is a whole number, 0
 * included.
 */
function parseCrDeclarations(
  body: Pick<V2Body, "goal" | "corrects" | "acs">,
  cr: string,
): { facts: CrDeclarations } | { fail: Response } {
  const facts: CrDeclarations = {};
  if (body.goal !== undefined) {
    if (body.goal !== null && (typeof body.goal !== "string" || body.goal.length === 0)) {
      return { fail: fail(400, `\`goal\` must be non-empty text — got ${JSON.stringify(body.goal)}`) };
    }
    facts.goal = body.goal;
  }
  if (body.corrects !== undefined) {
    const corrects: unknown = body.corrects;
    if (corrects !== null) {
      if (
        !Array.isArray(corrects) ||
        corrects.length === 0 ||
        corrects.some((name) => typeof name !== "string" || name.trim().length === 0)
      ) {
        return {
          fail: fail(
            400,
            `\`corrects\` must be a list of one or more CR names — got ${JSON.stringify(corrects)}; ` +
              `null withdraws it`,
          ),
        };
      }
      if (corrects.includes(cr)) {
        return { fail: fail(400, `\`corrects\` names ${cr} itself — a CR cannot correct itself`) };
      }
    }
    facts.corrects = corrects === null ? null : (corrects as string[]);
  }
  if (body.acs !== undefined) {
    if (body.acs !== null && (typeof body.acs !== "number" || !Number.isInteger(body.acs) || body.acs < 0)) {
      return {
        fail: fail(400, `\`acs\` must be a whole number of acceptance criteria — got ${JSON.stringify(body.acs)}`),
      };
    }
    facts.acs = body.acs;
  }
  return { facts };
}

/** A corrected CR the board does not hold: accepted and stored, and named here. */
function unknownCorrectedWarnings(
  entries: QueueEntry[],
  corrects: string[] | null | undefined,
): QueueWarning[] {
  const known = new Set(entries.map((entry) => entry.cr));
  const unknown = [...new Set(corrects ?? [])].filter((cr) => !known.has(cr));
  if (unknown.length === 0) return [];
  return [
    {
      code: "unknown-corrected",
      message: `corrects names ${unknown.join(", ")}, which the board does not hold — stored as declared`,
      crs: unknown,
    },
  ];
}

/**
 * CR-CRU-091 §S8 — POST …/projects/<key>/queue/sequence: `wave-sequence`. ONE
 * call carrying the WHOLE ordered list, because the order IS the payload
 * (§S4) — sending crs one at a time would make their sequence an accident of
 * arrival. Insert and reorder are the same call: re-send the list.
 */
async function handleWaveSequence(store: Store, key: string, req: Request): Promise<Response> {
  const pk = requireProject(store, key);
  if ("fail" in pk) return pk.fail;
  const body = (await readBody(req)) ?? {};
  const caller = requireOrchestrator(store, pk.key, body);
  if ("fail" in caller) return caller.fail;
  if (typeof body.release !== "string" || body.release.length === 0) {
    return fail(400, "`release` is required — the release whose wave is being sequenced");
  }
  if (body.wave === undefined || body.wave === null || String(body.wave).length === 0) {
    return fail(400, "`wave` is required — the wave whose order this call authors");
  }
  // The wave's budget, in US dollars: a number of 0 or more, `null` to
  // withdraw it, absent to leave it as it is. Refused before anything is
  // written, so a bad budget beside `crs` applies the order neither.
  const budget = body.budget;
  if (budget !== undefined && budget !== null && !isBudget(budget)) {
    return fail(400, `\`budget\` must be a number of US dollars, 0 or more, or null to withdraw it (got ${got(budget)})`);
  }
  const budgetOnly = body.crs === undefined && budget !== undefined;
  if (!budgetOnly && (!Array.isArray(body.crs) || body.crs.length === 0)) {
    return fail(400, "`crs` is required — the whole ordered list of the wave's crs");
  }
  // handleQueuePost's precedent: the offending field AND its index.
  const crs: string[] = [];
  const posted: unknown[] = Array.isArray(body.crs) ? body.crs : [];
  for (let index = 0; index < posted.length; index++) {
    const cr: unknown = posted[index];
    if (typeof cr !== "string" || cr.length === 0) {
      return fail(400, `\`crs\` entry at index ${index} is not a non-empty cr id`);
    }
    if (crs.includes(cr)) {
      return fail(400, `\`crs\` names ${cr} twice — at index ${index}; one cr, one position`);
    }
    crs.push(cr);
  }
  // CR-CRU-104 §S1 — the ONE membership rule: a declared lane is a string
  // (nothing is coerced here either) and is normalised — a value carrying no
  // lane number refused BY NAME, §S2/AC17 — before anything is stored, and
  // the release must hold a live proposal: the same decision, in the same
  // order, the migration door passes through.
  const membership = declareMembership(liveProposalLabels(store, pk.key), {
    release: body.release,
    track: body.track,
  });
  if ("fail" in membership) return membership.fail;
  const { track } = membership;
  const wave = String(body.wave);
  const declareBudget = (): boolean =>
    budget === undefined
      ? false
      : store.declareWaveBudget(pk.key, { release: body.release as string, wave, usd: budget, author: caller.agentId });
  // A budget alone takes a wave of a proposed release whether it holds a cr
  // yet or not, and leaves the wave's order as it is.
  if (budgetOnly) {
    return json({ ok: true, converged: !declareBudget(), entries: [], warnings: [], unknownDependencies: [] });
  }

  // §S4 — sequencing never PLANS: every named cr must already hold a row in
  // exactly this container, and one that does not refuses the whole call.
  const container = `${body.release}/${wave}`;
  const entries = store.listQueue(pk.key);
  const byCr = new Map(entries.map((entry) => [entry.cr, entry]));
  // §S4 — the wave's seq block is `WAVE_SEQ_STRIDE` positions wide, so the
  // thousandth member would take the NEXT wave's base. Refused BY NAME rather
  // than written as a silent collision, and refused before the per-cr lookups
  // because it is a property of the call, not of any one cr.
  const members = new Set([
    ...crs,
    ...entries
      .filter((entry) => entry.release === body.release && entry.wave === wave)
      .map((entry) => entry.cr),
  ]);
  if (members.size >= WAVE_SEQ_STRIDE) {
    // The seq the thousandth member would take: the next wave's base.
    const overflowing = waveSeqBase(wave) + members.size;
    return fail(400, waveOverflowMessage(wave, overflowing), {
      help: roadmapHints.waveOverflow(container, overflowing),
    });
  }
  for (const cr of crs) {
    const held = byCr.get(cr);
    if (held === undefined) {
      return fail(404, `cr ${cr} has no queue row — ${container} does not hold it`, {
        help: roadmapHints.unsequenceableCr(cr, undefined, container),
      });
    }
    if (held.release !== body.release || held.wave !== wave) {
      const planned = containerLabel(held);
      return fail(404, `cr ${cr} is planned into ${planned}, not ${container}`, {
        help: roadmapHints.unsequenceableCr(cr, planned, container),
      });
    }
  }
  // §S5 — the same rule, same reason: THIS verb writes `seq` and `track`, not
  // `dependsOn`, so the rows it already read ARE the post-write graph
  // (CR-CRU-106 §S2 corrected the guard's own precondition; this call is
  // unaffected because the premise still holds here).
  const cycle = refuseDependencyCycle(entries, crs);
  if (cycle !== null) return cycle;

  // The wave's order and its budget are stored as one.
  const release: string = body.release;
  const { changed, omitted, budgetChanged } = store.atomically(() => ({
    ...store.sequenceQueueWave(pk.key, {
      release,
      wave,
      crs,
      ...(track !== undefined ? { track } : {}),
    }),
    budgetChanged: declareBudget(),
  }));
  const sequenced = queueRead(store, pk.key).entries;
  const touched = new Set([...crs, ...omitted]);
  const warnings = changed ? dependencyWarnings(sequenced, touched) : [];
  if (changed && omitted.length > 0) {
    // The list is the wave's WHOLE order; a member it left out keeps its
    // relative position after the authored block, and says so.
    warnings.push({
      code: "unsequenced-members",
      message:
        `${omitted.join(", ")} sits in wave ${wave} but the posted list did not carry it — ` +
        `appended after the authored block; re-send --crs with the whole order`,
      crs: omitted,
    });
  }
  return json({
    ok: true,
    converged: !changed && !budgetChanged,
    entries: sequenced.filter((entry) => touched.has(entry.cr)),
    warnings,
    unknownDependencies: unknownDependencies(sequenced, touched),
  });
}

/**
 * CR-CRU-106 §S1/§S2/§S2a — POST …/projects/<key>/queue/depends:
 * `cr-depends`. The DEPENDENCY axis, declared by its own verb.
 *
 * The WHOLE set is the payload and re-sending REPLACES it — the design's own
 * step-3 argument ("the order is the payload") applied to a second axis: a
 * dependency dropped from a re-sent set is a declaration, not an accident of
 * arrival. An EMPTY array is therefore a legitimate declaration that a cr
 * depends on nothing, never a missing field.
 *
 * §S3's asymmetry, stated rather than inherited: an unknown TARGET is
 * ACCEPTED and flagged in `unknownDependencies`, matching the migration
 * door's CR-CRU-014 §S1 behaviour, while `cr-plan` REFUSES an unproposed
 * release. The two precedents disagree on purpose, and AC5 rules this one —
 * the cycle check already filters to known crs so an unknown target cannot
 * hide a ring, and refusing would make declaration ORDER-DEPENDENT.
 */
async function handleCrDepends(store: Store, key: string, req: Request): Promise<Response> {
  const pk = requireProject(store, key);
  if ("fail" in pk) return pk.fail;
  const body = (await readBody(req)) ?? {};
  const caller = requireOrchestrator(store, pk.key, body);
  if ("fail" in caller) return caller.fail;
  if (typeof body.cr !== "string" || body.cr.length === 0) {
    return fail(400, "`cr` is required — the cr whose dependency set this declares");
  }
  // An ABSENT `dependsOn` is a malformed call and an EMPTY one is a
  // declaration, so the two cannot collapse into a falsiness test.
  if (!Array.isArray(body.dependsOn)) {
    return fail(400, "`dependsOn` is required — the WHOLE set; `[]` declares that this cr depends on nothing");
  }
  // handleQueuePost's precedent: the offending field AND its index.
  const dependsOn: string[] = [];
  for (let index = 0; index < body.dependsOn.length; index++) {
    const dep: unknown = body.dependsOn[index];
    if (typeof dep !== "string" || dep.length === 0) {
      return fail(400, `\`dependsOn\` entry at index ${index} is not a non-empty cr id`);
    }
    if (dependsOn.includes(dep)) {
      return fail(400, `\`dependsOn\` names ${dep} twice — at index ${index}; one dependency, one declaration`);
    }
    dependsOn.push(dep);
  }
  // §S2 — the cycle refusal runs over the PROSPECTIVE graph: the stored rows
  // with the SUBJECT's set replaced by the declared one. Handing the stored
  // rows here would refuse only a ring the board already holds, and accept —
  // then write — every ring a declaration closes, because the closing edge is
  // the one still in this body. Measured: with `store.listQueue(pk.key)` in
  // this call, `1 → 2 → 3` plus a declaration of `3 → 1` answers
  // `ok:true` and the store comes back holding the ring.
  //
  // A subject holding NO row contributes no node, so this can never fire
  // ahead of the §S2a refusal below; the order of the two is a matter of
  // which fact is worth reading first, not of reachability.
  const cycle = refuseDependencyCycle(
    store
      .listQueue(pk.key)
      .map((entry) => (entry.cr === body.cr ? { ...entry, dependsOn } : entry)),
    [body.cr],
  );
  if (cycle !== null) return cycle;

  // §S2a — the writer's own read of the row is the registration fact, so the
  // route asks the question once: `null` is "this cr holds no queue row", and
  // nothing was written on the way to the refusal.
  const written = store.declareQueueDependencies(pk.key, body.cr, dependsOn);
  if (written === null) {
    return fail(404, `cr ${body.cr} is not registered in this project's queue`, {
      help: roadmapHints.unregisteredCr(body.cr),
    });
  }
  const declared = queueRead(store, pk.key).entries;
  // AC9 — the same reporting envelope `cr-plan` answers with, scoped to the
  // ONE cr this call touched: `dependencyWarnings` names a pair only when it
  // involves a touched cr, so a verb that forgot to name its subject here
  // would go silent on the very finding it just created. §S7 — a converged
  // call wrote nothing and earns no warning, even while the finding stands.
  const touched = new Set([body.cr]);
  return json({
    ok: true,
    converged: !written.changed,
    entry: declared.find((entry) => entry.cr === body.cr),
    warnings: written.changed ? dependencyWarnings(declared, touched) : [],
    unknownDependencies: unknownDependencies(declared, touched),
  });
}

/**
 * CR-CRU-091 §S8 — POST …/projects/<key>/queue/<cr>/supersede and /void: the
 * SECOND AXIS write. Neither deletes a row — the cr stays visible carrying its
 * declaration — and both are refused, naming the release, when a cut release
 * already shipped the cr (AC14: settled fact is immutable).
 *
 * AC15 — the two answers are deliberately different, never one "removed"
 * response: supersede reports the dependants RESOLVING through the successor
 * (the work still happens, elsewhere), void reports them BROKEN (it does not).
 */
async function handleCrLifecycle(
  store: Store,
  key: string,
  cr: string,
  verb: "supersede" | "void",
  req: Request,
): Promise<Response> {
  const pk = requireProject(store, key);
  if ("fail" in pk) return pk.fail;
  const body = (await readBody(req)) ?? {};
  const caller = requireOrchestrator(store, pk.key, body);
  if ("fail" in caller) return caller.fail;
  const by = verb === "supersede" && typeof body.by === "string" ? body.by : undefined;
  const reason = verb === "void" && typeof body.reason === "string" ? body.reason : undefined;
  if (verb === "supersede" && (by === undefined || by.length === 0)) {
    return fail(400, "`by` is required — the successor cr the work moves to");
  }
  if (verb === "void" && (reason === undefined || reason.length === 0)) {
    return fail(400, "`reason` is required — why the work is not happening");
  }
  const entries = store.listQueue(pk.key);
  if (!entries.some((entry) => entry.cr === cr)) {
    return fail(404, `cr ${cr} is not registered in this project's queue`, {
      help: roadmapHints.unregisteredCr(cr),
    });
  }
  const shipped = store.listReleases(pk.key).find((release) => (release.crs ?? []).includes(cr));
  if (shipped !== undefined) {
    const label = shipped.label ?? "an unlabelled release";
    return fail(409, `cr ${cr} was shipped by release ${label} — settled fact is immutable`, {
      help: roadmapHints.shippedCr(cr, label),
    });
  }
  const result = store.setQueueLifecycle(
    pk.key,
    cr,
    {
      state: verb === "supersede" ? "SUPERSEDED" : "VOID",
      ...(by !== undefined ? { by } : {}),
      ...(reason !== undefined ? { reason } : {}),
    },
    declarationAuthor(caller),
  );
  if (result === null) {
    return fail(404, `cr ${cr} is not registered in this project's queue`, {
      help: roadmapHints.unregisteredCr(cr),
    });
  }
  const dependants = entries
    .filter((entry) => entry.dependsOn.includes(cr))
    .map((entry) => entry.cr);
  return json({
    ok: true,
    converged: !result.changed,
    entry: queueRead(store, pk.key).entries.find((entry) => entry.cr === cr),
    ...(verb === "supersede"
      ? { resolvedDependants: dependants }
      : { brokenDependants: dependants }),
  });
}

/**
 * CR-CRU-052 §S1 — DELETE …/projects/<key>: the project row plus every row
 * keyed to it, in one transaction. The most destructive route in the system,
 * so it carries the SAME double gate as CR-CRU-032's lesser single-event
 * delete (handleEventDelete), in this order:
 * 1. existence — an unknown key is a definitive 404 (`unknown project: …`,
 *    handleProjectArchive's wording), checked FIRST so a missing key can
 *    never be reported as a gate refusal. It cannot route through
 *    requireProject, which 404s ARCHIVED projects — and archived is exactly
 *    the state this route requires;
 * 2. state gate — the project must be ARCHIVED (CR-CRU-012 §S1b's existing
 *    state, no new flag) → else 403;
 * 3. approval gate — `userApproved: true` on the body → else 409, mirroring
 *    CR-032's field name so the fleet learns ONE confirmation idiom.
 * Both refusals leave the project and every cascaded row untouched. A throw
 * from the cascade is rolled back whole by the store's transaction; it is
 * reported as a 500 naming the failure rather than a partial success.
 */
async function handleProjectDelete(store: Store, key: string, req: Request): Promise<Response> {
  const project = store.getProject(key);
  if (project === null) {
    return fail(404, `unknown project: ${key}`, { help: hints.unknownProject });
  }
  if (!store.isArchived(key)) {
    return fail(403, `project is not archived — deletion refused: ${key}`, {
      help: projectDeleteHints.notArchived(key, project.name),
    });
  }
  const body = (await readBody(req)) ?? {};
  if (body.userApproved !== true) {
    return fail(409, `explicit user approval is required to delete a project — refused: ${key}`, {
      help: projectDeleteHints.needsApproval(key, project.name),
    });
  }
  let deleted;
  try {
    deleted = store.deleteProjectCascade(key);
  } catch (error) {
    return fail(500, `project deletion failed and was rolled back whole: ${String(error)}`);
  }
  return json({ ok: true, changed: true, deleted });
}

/** The goals CRs of the project's queue name, once each, in the queue's order. */
function namedGoals(store: Store, projectKey: string): string[] {
  const named: string[] = [];
  for (const entry of store.listQueue(projectKey)) {
    if (entry.goal !== undefined && !named.includes(entry.goal)) named.push(entry.goal);
  }
  return named;
}

/**
 * GET …/projects/<key>/goals: every goal of the project, withdrawn ones too,
 * in the order first registered, and apart the ids its CRs name that nobody
 * registered. Open to any reader.
 */
function handleGoalsGet(store: Store, key: string, req: Request, url: URL): Response {
  const pk = requireProject(store, key);
  if ("fail" in pk) return pk.fail;
  const goals = store.listGoals(pk.key);
  const registered = new Set(goals.map((goal) => goal.id));
  const undescribed = namedGoals(store, pk.key).filter((id) => !registered.has(id));
  return reply(req, url, { ok: true, goals, undescribed });
}

/**
 * GET …/projects/<key>/goals/<id>: one goal with its journal, newest last. A
 * goal only a CR names answers its id alone and an empty journal; any other
 * is 404. Open to any reader.
 */
function handleGoalGet(store: Store, key: string, segment: string, req: Request, url: URL): Response {
  const pk = requireProject(store, key);
  if ("fail" in pk) return pk.fail;
  let id: string;
  try {
    id = decodeURIComponent(segment);
  } catch {
    return fail(400, `the goal's id in the path is not valid percent-encoding: ${segment}`, { help: goalHints.input });
  }
  const held = store.getGoal(pk.key, id);
  if (held !== undefined) return reply(req, url, { ok: true, ...held });
  if (namedGoals(store, pk.key).includes(id)) return reply(req, url, { ok: true, goal: { id }, journal: [] });
  return fail(404, `unknown goal: ${id} — neither registered nor named by a CR of this project`, {
    help: goalHints.unknownGoal(id),
  });
}

/**
 * POST …/projects/<key>/goals {agentId, goal, promise?, under?} registers or
 * changes a goal; {agentId, goal, withdraw: true} withdraws one. Order: the
 * project, the caller by `cr-plan`'s one rule, every field, and only then the
 * store's one-transaction write. A CR's goal is never read or changed here.
 */
async function handleGoalPost(store: Store, key: string, req: Request): Promise<Response> {
  const pk = requireProject(store, key);
  if ("fail" in pk) return pk.fail;
  const body = await readBody(req);
  if (body === null) return fail(400, "malformed JSON body", { help: hints.malformedBody });
  const caller = requireOrchestrator(store, pk.key, body, GOAL_REFUSAL);
  if ("fail" in caller) return caller.fail;
  const write = parseGoalWrite(body as Record<string, unknown>);
  if ("field" in write) return fail(400, write.error, { help: goalHints.input });
  const outcome = store.writeGoal(pk.key, write, caller.agentId);
  if ("refused" in outcome) {
    return outcome.refused === "not-registered"
      ? fail(404, `goal ${write.goal} is not registered — only a registered goal can be withdrawn`, {
          help: goalHints.unknownGoal(write.goal),
        })
      : fail(400, `\`promise\` is required the first time goal ${write.goal} is registered`, {
          help: goalHints.input,
        });
  }
  return json({ ok: true, changed: outcome.changed, goal: outcome.goal });
}

// §S2 — a metadata key is an environment-variable name.
const METADATA_KEY_RE = /^[A-Z][A-Z0-9_]*$/;
// §S2 — the project's identity stays local: never a metadata key.
const METADATA_RESERVED_KEY = "CRUCIBLE_PROJECT_KEY";

/**
 * §S3 — GET …/projects/<key>/metadata: the project's map, `{}` when it holds
 * none. Open to any reader; an unknown project answers `requireProject`'s
 * refusal.
 */
function handleProjectMetadataGet(store: Store, key: string, req: Request, url: URL): Response {
  const pk = requireProject(store, key);
  if ("fail" in pk) return pk.fail;
  return reply(req, url, { ok: true, metadata: store.getProjectMetadata(pk.key) });
}

/**
 * §S2 — PATCH …/projects/<key>/metadata {agentId, set?, unset?}. Order: the
 * project, the body, then `requireOrchestrator` (both 409 refusals return
 * before anything is read for the write), then every shape rule, and only
 * then the store's one-transaction apply. A change notifies the `projects`
 * stream from inside the store, as `updateProject` does.
 */
async function handleProjectMetadataPatch(
  store: Store,
  key: string,
  req: Request,
): Promise<Response> {
  const pk = requireProject(store, key);
  if ("fail" in pk) return pk.fail;
  const body = await readBody(req);
  if (body === null) return fail(400, "malformed JSON body", { help: hints.malformedBody });
  const caller = requireOrchestrator(store, pk.key, body, PROJECT_METADATA_REFUSAL);
  if ("fail" in caller) return caller.fail;

  const change = parseMetadataChange(body as Record<string, unknown>);
  if ("error" in change) {
    return fail(400, change.error, { help: hints.projectMetadataInput });
  }
  const { metadata, changed } = store.applyProjectMetadata(pk.key, change);
  return json({ ok: true, metadata, changed });
}

/**
 * §S2 — every shape rule a metadata write must pass, checked in full before
 * anything is written: a non-empty `set` or `unset`, environment-variable
 * keys, string values, no key in both, and never the reserved identity key.
 */
function parseMetadataChange(
  raw: Record<string, unknown>,
): { set: Record<string, string>; unset: string[] } | { error: string } {
  const rawSet = raw.set ?? {};
  const rawUnset = raw.unset ?? [];
  if (typeof rawSet !== "object" || rawSet === null || Array.isArray(rawSet)) {
    return { error: "set must be an object of {KEY: \"value\"}" };
  }
  if (!Array.isArray(rawUnset)) return { error: "unset must be an array of keys" };
  const setEntries = Object.entries(rawSet as Record<string, unknown>);
  if (setEntries.length === 0 && rawUnset.length === 0) {
    return { error: "a metadata write must name at least one key in a non-empty set or unset" };
  }
  const set: Record<string, string> = {};
  for (const [metaKey, value] of setEntries) {
    if (!METADATA_KEY_RE.test(metaKey)) {
      return { error: `set key ${JSON.stringify(metaKey)} is not an environment-variable name` };
    }
    if (typeof value !== "string") return { error: `set value for ${metaKey} must be a string` };
    set[metaKey] = value;
  }
  const unset: string[] = [];
  for (const metaKey of rawUnset as unknown[]) {
    if (typeof metaKey !== "string" || !METADATA_KEY_RE.test(metaKey)) {
      return { error: `unset key ${JSON.stringify(metaKey)} is not an environment-variable name` };
    }
    if (Object.hasOwn(set, metaKey)) return { error: `key ${metaKey} is named in both set and unset` };
    unset.push(metaKey);
  }
  if (Object.hasOwn(set, METADATA_RESERVED_KEY) || unset.includes(METADATA_RESERVED_KEY)) {
    return { error: `${METADATA_RESERVED_KEY} is refused — a project's identity stays local` };
  }
  return { set, unset };
}

// CR-CRU-012 §S1 — the PATCHable field set; anything else 400s by name.
const PATCHABLE_FIELDS = new Set([
  "name",
  "type",
  "sutRoot",
  "liveness",
  "retention",
  "allowRunDeletion",
  // CR-CRU-130 §S4 — the project's own milestone vocabulary. A declared type
  // is CONFIGURATION, so it is declared where every other project parameter
  // is, and this set is what tells a refused caller the surface exists.
  "milestoneTypes",
]);

// CR-CRU-012 §S1 — wire liveness fields (spec's T1/T2/T3 thresholds, ms) →
// the store's internal Partial<LivenessConfig> keys.
const LIVENESS_WIRE_KEYS = {
  t1_ms: "staleAfterMs",
  t2_ms: "tombstoneAfterMs",
  t3_ms: "pruneAfterMs",
} as const;

/**
 * The liveness ladder's order rule: stale < tombstoned < removed, strictly.
 * Returns the refusal naming the first pair out of order, or null when the
 * effective thresholds climb.
 */
function refuseLivenessOrder(effective: LivenessConfig): string | null {
  const rungs = [
    { name: "stale", wire: "t1_ms", ms: effective.staleAfterMs },
    { name: "tombstoned", wire: "t2_ms", ms: effective.tombstoneAfterMs },
    { name: "removed", wire: "t3_ms", ms: effective.pruneAfterMs },
  ];
  for (let i = 1; i < rungs.length; i++) {
    const before = rungs[i - 1]!;
    const after = rungs[i]!;
    if (before.ms >= after.ms) {
      return (
        "liveness thresholds must climb: stale (t1_ms) < tombstoned (t2_ms) < removed (t3_ms) — " +
        `${before.name} after ${before.ms}ms is not shorter than ${after.name} after ${after.ms}ms ` +
        "once merged with the project's override and the board defaults"
      );
    }
  }
  return null;
}

/**
 * CR-CRU-012 §S1 — PATCH …/projects/<key>. Editable: name, type
 * (backend|frontend), sutRoot (camelCase, matching POST's wire contract),
 * liveness {t1_ms,t2_ms,t3_ms} (translated to the store's partial override
 * and MERGED with any existing one — updateProject owns the merge), and
 * retention (takes effect on the NEXT ingest, never retroactively; CR-CRU-131
 * §S2 — a number sets the project's own cap, `0` included, and `null` clears
 * it back to the fleet default).
 * projectKey is immutable → 400; unknown fields → 400 naming the field, and
 * EVERYTHING validates before anything writes (no partial apply). An empty
 * body is the codebase's standard 200 {ok:true, changed:false} no-op.
 * Unknown/archived keys → 404 via requireProject (archived hint included).
 * A real change emits the projects SSE frame (via store.updateProject).
 */
async function handleProjectPatch(store: Store, key: string, req: Request): Promise<Response> {
  const pk = requireProject(store, key);
  if ("fail" in pk) return pk.fail;
  const body = await readBody(req);
  if (body === null) return fail(400, "malformed JSON body");
  const raw = body as Record<string, unknown>;

  if (raw.projectKey !== undefined) {
    return fail(400, "projectKey is immutable");
  }
  for (const field of Object.keys(raw)) {
    if (!PATCHABLE_FIELDS.has(field)) {
      return fail(400, `unknown field: ${field}`);
    }
  }

  const patch: ProjectPatch = {};
  if (raw.name !== undefined) {
    if (typeof raw.name !== "string" || raw.name.length === 0) {
      return fail(400, "name must be a non-empty string");
    }
    patch.name = raw.name;
  }
  if (raw.type !== undefined) {
    if (raw.type !== "backend" && raw.type !== "frontend") {
      return fail(400, `type must be "backend" or "frontend"`);
    }
    patch.type = raw.type;
  }
  if (raw.sutRoot !== undefined) {
    if (typeof raw.sutRoot !== "string") {
      return fail(400, "sutRoot must be a string");
    }
    patch.sutRoot = raw.sutRoot;
  }
  if (raw.liveness !== undefined) {
    if (typeof raw.liveness !== "object" || raw.liveness === null || Array.isArray(raw.liveness)) {
      return fail(400, "liveness must be an object of {t1_ms, t2_ms, t3_ms}");
    }
    const liveness: Partial<LivenessConfig> = {};
    for (const [wire, value] of Object.entries(raw.liveness)) {
      const internal = LIVENESS_WIRE_KEYS[wire as keyof typeof LIVENESS_WIRE_KEYS];
      if (internal === undefined) {
        return fail(400, `unknown liveness field: ${wire}`);
      }
      if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
        return fail(400, `liveness.${wire} must be a positive number of milliseconds`);
      }
      liveness[internal] = value;
    }
    if (Object.keys(liveness).length > 0) {
      // The thresholds are an agent's silence ladder — stale, then tombstoned,
      // then removed — so the EFFECTIVE ladder (defaults ⟵ the project's
      // existing override ⟵ this patch, the order `livenessConfig` and
      // `updateProject` merge in) must climb strictly, checked before any write.
      const effective = { ...store.livenessConfig(pk.key), ...liveness };
      const order = refuseLivenessOrder(effective);
      if (order !== null) return fail(400, order);
      patch.liveness = liveness;
    }
  }
  if ("retention" in raw) {
    // CR-CRU-131 §S2 — the cap's only door, and it now expresses everything the
    // model allows. `null` CLEARS the override (the project falls back on the
    // fleet default resolved from the server's own crucible.toml); `0` is a
    // DECLARED cap of zero, which the store has always enforced
    // (`enforceRetention` resolves with `??`, never `||`). Membership — not
    // `!== undefined` and never truthiness — is what asks the question, because
    // `0`, `null` and ABSENT are three different intents and all three are
    // falsy: a patch that does not name retention must leave a stored zero at
    // zero. What stays refused is what is not a cap, and each refusal names the
    // forms that exist so an operator who sent one learns the others.
    const value = raw.retention;
    const accepted =
      "retention must be a non-negative integer (0 caps at zero) or null to clear " +
      "the override and inherit the fleet default";
    if (value === null) {
      patch.retention = null;
    } else if (typeof value !== "number") {
      return fail(400, `${accepted} — received a ${typeof value}`);
    } else if (!Number.isInteger(value)) {
      return fail(400, `${accepted} — ${value} is not a whole number of events`);
    } else if (value < 0) {
      return fail(400, `${accepted} — ${value} is negative`);
    } else {
      patch.retention = value;
    }
  }
  if (raw.allowRunDeletion !== undefined) {
    // CR-CRU-008 §S4 — the guarded-deletion config gate is a plain boolean.
    if (typeof raw.allowRunDeletion !== "boolean") {
      return fail(400, "allowRunDeletion must be a boolean");
    }
    patch.allowRunDeletion = raw.allowRunDeletion;
  }
  if (raw.milestoneTypes !== undefined) {
    // CR-CRU-130 §S4 — a DECLARATION of this project's own milestone
    // vocabulary, replacing whatever it declared before. Judged WHOLE, like
    // every other field on this route: a reserved name anywhere in the list
    // refuses the list it arrived in, so a legitimate type beside it is never
    // left declared by a request the caller was told was refused.
    if (
      !Array.isArray(raw.milestoneTypes) ||
      !raw.milestoneTypes.every((type) => typeof type === "string" && type.length > 0)
    ) {
      return fail(400, "milestoneTypes must be an array of non-empty strings");
    }
    const declared = raw.milestoneTypes as string[];
    const conflict = reservedMilestoneTypeConflict(declared);
    if (conflict !== null) {
      return fail(
        400,
        `milestoneTypes: "${conflict.type}" is a RESERVED milestone type and cannot be ` +
          `declared, shadowed or removed — the server derives ${conflict.derives} from it`,
        { help: milestoneHints.reservedType(conflict.type, conflict.derives) },
      );
    }
    patch.milestoneTypes = [...new Set(declared)];
  }

  if (Object.keys(patch).length === 0) {
    // Empty body names no field to reject and changes nothing — the
    // codebase's uniform "nothing changed" answer, not a 400.
    return json({ ok: true, changed: false });
  }
  const changed = store.atomically(() => store.updateProject(pk.key, patch));
  return json({ ok: true, changed });
}

/**
 * Dispatch …/projects/<key>/plans[…] paths; null when the shape/method is
 * not a plans route (caller falls through to its catch-all).
 */
function handlePlansRoute(
  store: Store,
  segments: string[],
  req: Request,
  url: URL,
): Promise<Response> | Response | null {
  const key = segments[0]!;
  if (segments.length === 2) {
    if (req.method === "POST") return handlePlanFile(store, key, req);
    if (req.method === "GET") return handlePlansList(store, key, req, url);
    return null;
  }
  if (segments.length === 3 && req.method === "PATCH") {
    return handlePlanClose(store, key, segments[2]!, req);
  }
  if (segments.length === 4 && segments[3] === "checkpoint" && req.method === "POST") {
    return handlePlanCheckpoint(store, key, segments[2]!, req);
  }
  if (segments.length === 4 && segments[3] === "abort" && req.method === "POST") {
    return handlePlanAbort(store, key, segments[2]!, req);
  }
  if (segments.length === 4 && segments[3] === "cycles" && req.method === "POST") {
    return handleCycleAppend(store, key, segments[2]!, req);
  }
  if (segments.length === 5 && segments[3] === "cycles" && req.method === "PATCH") {
    return handleCycleTransition(store, key, segments[2]!, segments[4]!, req);
  }
  return null;
}

// ── §S1 — events list/get/delete + status ───────────────────────────────────

/**
 * Brief of an event for lists, status, and rollups (full detail via
 * /events/:id). §S0 (CR-CRU-006) — run numbers hoisted to top-level scalars,
 * NO nested `summary`; compile events carry uniform numeric 0s so every brief
 * shares one all-scalar shape (TOON's uniform-table form applies).
 * CR-CRU-007 §S1 (additive) — optional `context` passthrough (verbatim when
 * stored, key ABSENT when not) + compile-event `errors`/`warnings` counts
 * (test-event briefs carry neither key). The event's stored `stack` rides
 * along when it has one (key ABSENT otherwise).
 */
function eventBrief(event: RunEvent) {
  const compile = event.kind === "compile" ? (event.compile as CompileReport | undefined) : undefined;
  return {
    id: event.id,
    projectKey: event.projectKey,
    agentId: event.agentId,
    kind: event.kind,
    tier: event.tier,
    codec: event.codec,
    timestamp: event.timestamp,
    total: event.summary?.total ?? 0,
    passed: event.summary?.passed ?? 0,
    failed: event.summary?.failed ?? 0,
    pending: event.summary?.pending ?? 0,
    duration_ms: event.summary?.duration_ms ?? 0,
    hasCoverage: !!event.coverage,
    // CR-CRU-007 §S5.2 (F8 vitals, additive) — optional `coverageLines`
    // (the stored coverage's lines percent) on coverage-bearing events, so
    // the workspace coverage-trend card derives its bars from the
    // already-loaded timeline slice. Key ABSENT on events with no coverage.
    ...(typeof (event.coverage as Coverage | undefined)?.lines?.percent === "number"
      ? { coverageLines: (event.coverage as Coverage).lines.percent }
      : {}),
    // CR-CRU-011 §S1 (additive) — lifecycle-event fields, keys ABSENT on
    // test/compile briefs.
    ...(event.action !== undefined ? { action: event.action } : {}),
    ...(event.firstSeen !== undefined ? { firstSeen: event.firstSeen } : {}),
    ...(event.context !== undefined ? { context: event.context } : {}),
    // CR-CRU-094 §S1 (additive) — the run's cycle binding, top-level, so a
    // reader tells a bound run from an unbound one without unpacking the
    // blob. Key ABSENT (never null, never 0) when the run carries no cycle;
    // `context` is untouched beside it — §S1 keeps it authoritative for the
    // frontend consumers that already read `context.cycleId`.
    ...(event.cycleId !== undefined ? { cycleId: event.cycleId } : {}),
    // The release a run verifies, top-level beside `cycleId`; key ABSENT on
    // every event filed under none.
    ...(event.release !== undefined ? { release: event.release } : {}),
    // The stack the run was made on, as stored; key ABSENT on every event
    // never told one.
    ...(event.stack !== undefined ? { stack: event.stack } : {}),
    // The framework the run ran under, beside its stack; key ABSENT on every
    // event that states none (milestones and gates among them).
    ...(event.framework !== undefined ? { framework: event.framework } : {}),
    // CR-CRU-057 §S1 (additive) — the stamped declared role and its
    // provenance; both keys ABSENT on events that carry no stored role, so
    // history renders unclassified rather than guessed.
    ...(event.role !== undefined
      ? { role: event.role, roleInferred: event.roleInferred === true }
      : {}),
    // CR-CRU-013 §S1+§S4b (additive) — gate/milestone carrying fields, keys
    // ABSENT on every other kind.
    ...(event.gate !== undefined ? { gate: event.gate } : {}),
    // CR-CRU-073 §S1 (additive) — the gated release version (first-class on
    // the event, never inside the gate object) and the retirement marker;
    // both keys ABSENT when unset.
    ...(event.version !== undefined ? { version: event.version } : {}),
    ...(event.retiredAt !== undefined ? { retiredAt: event.retiredAt } : {}),
    ...(event.type !== undefined ? { type: event.type } : {}),
    ...(event.label !== undefined ? { label: event.label } : {}),
    ...(event.commit !== undefined ? { commit: event.commit } : {}),
    // A lint record's linter; key ABSENT on every record posted without one.
    ...(event.lint !== undefined ? { lint: event.lint } : {}),
    ...(compile !== undefined
      ? {
          errors: compile.errorCount,
          warnings: compile.warningCount,
          // CR-CRU-007 §S1 (F5) — the first 2 diagnostics, exactly what the
          // compile card's inline preview renders; test briefs unaffected.
          diagnostics: compile.diagnostics.slice(0, 2),
        }
      : {}),
    // CR-CRU-017 §S1/§S3 (additive) — the RUN lifecycle, FORWARDED from the
    // stored row exactly as `toEvent` served it, never recomputed here (one
    // source of truth for runtime_ms). Each key is ABSENT — not null — on an
    // event ingested without a runId, which is the §S1 graceful-degradation
    // guard the brief must not weaken. `status` is the RUN's terminal state
    // (`"aborted"` = ended for non-test reasons), unrelated to `Plan.status`.
    ...(event.startedAt !== undefined ? { startedAt: event.startedAt } : {}),
    ...(event.runtimeMs !== undefined ? { runtime_ms: event.runtimeMs } : {}),
    ...(event.status !== undefined ? { status: event.status } : {}),
    ...(event.abortReason !== undefined ? { abortReason: event.abortReason } : {}),
    // CR-CRU-200 §S3 — an untrusted stream's reason; key ABSENT on a complete run.
    ...(event.incomplete !== undefined ? { incomplete: event.incomplete } : {}),
  };
}

/**
 * CR-CRU-017 §S3 — the wire shape of an OPEN run: identity, who is running it,
 * and the `startedAt` the dashboard's elapsed timer counts from. Deliberately
 * NOT an event brief — an open run has no counts, no duration and no id in the
 * events table, and fabricating those keys is exactly what would let a running
 * card be mistaken for a finished one. `state` is omitted for the same reason
 * it cannot vary: everything here is open by construction. CR-CRU-223
 * §S1 adds `live`, the run's counts so far, nested and never top-level.
 */
function openRunBrief(store: Store, run: RunRecord) {
  // CR-CRU-223 §S1 — `live`, the run's counts so far, only when the board
  // holds a live state for it; never its failures (the drill-in reads those).
  const live = store.runLive(run.runId);
  return {
    runId: run.runId,
    projectKey: run.projectKey,
    agentId: run.agentId,
    startedAt: run.startedAt,
    ...(run.tier !== undefined ? { tier: run.tier } : {}),
    ...(run.stack !== undefined ? { stack: run.stack } : {}),
    ...(run.framework !== undefined ? { framework: run.framework } : {}),
    ...(run.context !== undefined ? { context: run.context } : {}),
    ...(live !== null ? { live: liveCounts(live) } : {}),
  };
}

/** CR-CRU-223 §S1 — the wire counts of a live state: its six keys, `total`
 *  absent when the runner gave none or gave 0, `currentFile` absent with none. */
function liveCounts(live: RunLive): LiveCountsWire {
  return {
    completed: live.completed,
    ...(live.total !== undefined && live.total > 0 ? { total: live.total } : {}),
    passed: live.passed,
    failed: live.failed,
    pending: live.pending,
    ...(live.currentFile !== undefined ? { currentFile: live.currentFile } : {}),
  };
}

type LiveCountsWire = Omit<RunLive, "failures">;

function handleEventsList(store: Store, req: Request, url: URL): Response {
  const project = url.searchParams.get("project") ?? undefined;
  // CR-CRU-017 §S1 — settle dead open runs before the timeline is served, so a
  // hung run resolves into its aborted card instead of pulsing forever.
  store.sweepOpenRuns();
  // CR-CRU-032 §S1 — anchored fetch: when a cycleId is supplied, return exactly
  // that cycle's linked runs plus its declared "Cycle done" boundary as an
  // additive top-level `cycle` field. Additive: the recent-N feed below is
  // byte-unchanged when no cycleId is present.
  const rawCycleId = url.searchParams.get("cycleId");
  if (rawCycleId !== null && project !== undefined) {
    const cycleId = Number(rawCycleId);
    if (Number.isFinite(cycleId)) {
      const events = withDecisionSummaries(store, store.listEventsForCycle(project, cycleId));
      const cycle = store.findCyclePlanEntry(project, cycleId);
      // Unknown cycleId → 200 with an empty set and NO `cycle` field.
      return reply(req, url, {
        ok: true,
        events,
        ...(cycle !== null ? { cycle } : {}),
      });
    }
  }
  // The by-release anchor, parallel to the cycleId one: exactly the runs filed
  // under that release, newest first, aborted ones included, in the list's own
  // brief shape. An unknown label is 200 with an empty set.
  const release = url.searchParams.get("release");
  if (release !== null && project !== undefined) {
    return reply(req, url, {
      ok: true,
      events: withDecisionSummaries(store, store.listEventsForRelease(project, release)),
    });
  }
  const rawLimit = Number(url.searchParams.get("limit") ?? "");
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 50;
  // store.listEvents is newest-first already.
  //
  // CR-CRU-017 §S3 (additive) — `openRuns`: the runs opened through
  // /runs/start that have not yet settled, so the timeline can paint each as a
  // live "running…" card. Additive and never a replacement: `events` is
  // untouched (an open run has NO event yet — a start is not an end), so every
  // existing consumer reads the same feed it always did, and a caller that
  // ignores `openRuns` simply sees the pre-017 timeline. Served AFTER the
  // sweep above, so a dead run is already aborted and appears as its aborted
  // EVENT rather than as a run still pulsing here. The anchored `cycleId`
  // branch above stays byte-unchanged: it answers "which runs does this cycle
  // own", a settled-history question.
  return reply(req, url, {
    ok: true,
    events: withDecisionSummaries(store, store.listEvents(project, limit)),
    openRuns: store.listOpenRuns(project).map((run) => openRunBrief(store, run)),
  });
}

/** The counts a sealed gate's decisions reduce to on the events list. */
interface DecisionSummary {
  decisions: number;
  fixed: number;
  added: number;
  declined: number;
  approvedWithReason: number;
}

/**
 * Event briefs for a list page. Each SEALED gate naming a run with at least
 * one recorded decision also carries `decisionSummary`; the decisions of
 * every such run on the page come from ONE grouped read
 * (`Store.listGateDecisionsForRuns`), never one read per gate. The key is
 * ABSENT on an in-flight gate, a gate naming no run, a run with no decision,
 * and every other kind.
 */
function withDecisionSummaries(store: Store, events: RunEvent[]) {
  const sealed = events.filter(
    (e): e is RunEvent & { runId: string } => e.runId !== undefined && isSealedGate(e),
  );
  const grouped = store.listGateDecisionsForRuns(
    sealed.map((e) => ({ projectKey: e.projectKey, runId: e.runId })),
  );
  return events.map((event) => {
    const brief = eventBrief(event);
    if (event.runId === undefined || !isSealedGate(event)) return brief;
    const decisions = grouped.get(gateDecisionRunKey(event.projectKey, event.runId));
    if (decisions === undefined || decisions.length === 0) return brief;
    return { ...brief, decisionSummary: decisionSummary(event.gate, decisions) };
  });
}

/** A gate event whose gate object is not marked `inFlight: true`. */
function isSealedGate(event: RunEvent): boolean {
  if (event.kind !== "gate") return false;
  const gate = event.gate;
  return !(typeof gate === "object" && gate !== null && (gate as { inFlight?: unknown }).inFlight === true);
}

/**
 * The Counting rules: `fixed` = the distinct finding ids selected by `fix`
 * decisions; `added` = the decisions carrying an added finding; `declined` =
 * each APPROVED step's own `findings` count minus the distinct ids fixed at
 * that step, summed over approved steps; `approvedWithReason` = the `approve`
 * decisions carrying a reason.
 */
function decisionSummary(gate: unknown, decisions: GateDecision[]): DecisionSummary {
  const fixed = new Set<string>();
  const fixedAtStep = new Map<string, Set<string>>();
  const approvedSteps = new Set<string>();
  let added = 0;
  let approvedWithReason = 0;
  for (const d of decisions) {
    if (d.addedFinding !== undefined) added += 1;
    if (d.action === "fix") {
      for (const id of d.findings ?? []) {
        fixed.add(id);
        if (d.step !== undefined) {
          const atStep = fixedAtStep.get(d.step) ?? new Set<string>();
          atStep.add(id);
          fixedAtStep.set(d.step, atStep);
        }
      }
    }
    if (d.action === "approve") {
      if (d.reason !== undefined) approvedWithReason += 1;
      if (d.step !== undefined) approvedSteps.add(d.step);
    }
  }
  let declined = 0;
  for (const step of gateSteps(gate)) {
    if (!approvedSteps.has(step.name) || typeof step.findings !== "number") continue;
    declined += Math.max(0, step.findings - (fixedAtStep.get(step.name)?.size ?? 0));
  }
  return { decisions: decisions.length, fixed: fixed.size, added, declined, approvedWithReason };
}

/** A gate object's steps, each with its name and its own findings count. */
function gateSteps(gate: unknown): { name: string; findings?: unknown }[] {
  if (typeof gate !== "object" || gate === null) return [];
  const steps = (gate as { steps?: unknown }).steps;
  if (!Array.isArray(steps)) return [];
  return steps.filter(
    (s): s is { name: string; findings?: unknown } =>
      typeof s === "object" && s !== null && typeof (s as { name?: unknown }).name === "string",
  );
}

/** §S1 — event-specific 404 (distinct from the server's route catch-all). */
/** §S4 — progressive detail: ?depth=suites (counts, no children) | ?suite=<name>[&browser=<b>].
 *  A scenario run under two browsers is two same-named nodes; `browser` picks
 *  that browser's own node. Omitted, the first same-named node answers.
 *  Each progressive read asks the store for only what it serves — the suites
 *  rows alone, or one suite's leaves — and neither carries the run's raw
 *  output, which only the full read does; each carries `rawBytes`, its byte
 *  length, when the run has raw output. `?depth=suites` also carries
 *  `coverageFileCount` when the run has coverage files.
 *  ?depth=coverage[&files=<n>] reads an event's coverage files on their own:
 *  the full read's answer without the tree and the raw output (and without
 *  `rawBytes`), plus `coverageFileCount`, `coverageFiles` (all in the kept
 *  order, or the first `n`) and `coverageRoot` — the count and the root the
 *  whole run's. `files` is ASCII digits with a value of at least 1, the first
 *  when given twice; anything else is refused with 400 before the store is
 *  read. `?suite=` takes precedence over `depth`, and `files` is ignored on
 *  every other read. */
function handleEventGet(store: Store, id: string, req: Request, url: URL): Response {
  const notFound = (): Response => fail(404, `event not found: ${id}`);
  const suite = url.searchParams.get("suite");
  if (suite !== null) {
    const read = store.getEventSuite(id, suite, url.searchParams.get("browser"));
    if (read === null) return notFound();
    if (read.suite === undefined) {
      return fail(404, `suite not found in event ${id}: ${suite}`);
    }
    // Approved contract: tree becomes a single-element array — just the
    // requested suite, fully expanded (leaves incl. failure detail).
    return reply(req, url, { ok: true, event: { ...read.event, tree: [read.suite], ...rawBytesOf(read) } });
  }
  if (url.searchParams.get("depth") === "suites") {
    const read = store.getEventSuites(id);
    if (read === null) return notFound();
    if (read.suites !== undefined) {
      return reply(req, url, {
        ok: true,
        event: { ...read.event, tree: read.suites, ...rawBytesOf(read), ...coverageFileCountOf(read) },
      });
    }
    // A run with no tree has no suites to summarise: the full read's answer,
    // still without the raw output.
    return reply(req, url, {
      ok: true,
      event: { ...withGateDecisions(store, read.event), ...rawBytesOf(read), ...coverageFileCountOf(read) },
    });
  }
  if (url.searchParams.get("depth") === "coverage") {
    // Of a `files` given twice the first value counts; it is checked before
    // the store is read, so a refused one answers 400 whatever the id.
    const given = url.searchParams.get("files");
    const limit = given === null ? undefined : coverageFilesLimit(given);
    if (limit === null) {
      return fail(400, `files must be a whole number of at least 1 (got ${JSON.stringify(given)})`);
    }
    const read = store.getEventCoverage(id, limit);
    if (read === null) return notFound();
    const { event: head, ...files } = read;
    return reply(req, url, { ok: true, event: { ...withGateDecisions(store, head), ...files } });
  }
  const event = store.getEvent(id);
  if (event === null) return notFound();
  return reply(req, url, { ok: true, event: withGateDecisions(store, event) });
}

/** The `coverageFileCount` key of the `?depth=suites` answer — absent when the run has no coverage files. */
function coverageFileCountOf(read: { coverageFileCount?: number }): { coverageFileCount?: number } {
  return read.coverageFileCount !== undefined ? { coverageFileCount: read.coverageFileCount } : {};
}

/** Digits beyond which a `files` value is no longer an exact number; every such value is above any run's count. */
const EXACT_DIGITS = 15;

/**
 * The `files` parameter of the `?depth=coverage` read as a row limit: ASCII
 * digits alone with a value of at least 1 (`03` is 3), null for anything
 * else. A value of more digits than a number holds exactly is answered as the
 * greatest exact integer, so it is never rounded into a smaller limit.
 */
function coverageFilesLimit(text: string): number | null {
  if (!/^[0-9]+$/.test(text)) return null;
  const digits = text.replace(/^0+/, "");
  if (digits.length === 0) return null;
  return digits.length > EXACT_DIGITS ? Number.MAX_SAFE_INTEGER : Number(digits);
}

/** The `rawBytes` key of a progressive read's answer — absent when the run has no raw output. */
function rawBytesOf(read: { rawBytes?: number }): { rawBytes?: number } {
  return read.rawBytes !== undefined ? { rawBytes: read.rawBytes } : {};
}

/**
 * CR-CRU-162 §G5 — the gate read carries its run's decisions, in posting order,
 * on this single-event detail read only (the brief list does no per-event
 * join). The key is ABSENT when there is nothing to show: a gate that named no
 * run has nothing to join, and a run with no recorded decision has none.
 */
function withGateDecisions(store: Store, event: RunEvent): RunEvent & { decisions?: unknown[] } {
  if (event.kind !== "gate" || event.runId === undefined) return event;
  const decisions = store.listGateDecisions(event.projectKey, event.runId);
  return decisions.length > 0 ? { ...event, decisions } : event;
}

/**
 * CR-CRU-008 §S4 — DOUBLE-GATED single-run deletion (no bulk clear; the run
 * journal is an immutable audit log by default):
 * 1. config gate — the project's `allowRunDeletion` must be true (403 + help
 *    naming the manager setting otherwise);
 * 2. approval gate — the body must carry `userApproved: true` (409 + the
 *    CR-024 §S6-style discouraging help otherwise).
 * Only with BOTH gates open does the existing delete run (the deleted event
 * never folds into later retention-prune rollups — store semantics).
 */
async function handleEventDelete(
  store: Store,
  id: string,
  req: Request,
  url: URL,
): Promise<Response> {
  const pk = requireProject(store, url.searchParams.get("project") ?? undefined);
  if ("fail" in pk) return pk.fail;
  const project = store.getProject(pk.key);
  if (project?.allowRunDeletion !== true) {
    return fail(403, `run deletion is disabled for project ${pk.key}`, {
      help: hints.deletionDisabled,
    });
  }
  const body = (await readBody(req)) ?? {};
  if (body.userApproved !== true) {
    return fail(409, "explicit user approval is required to delete a run — refused", {
      help: hints.deletionNeedsApproval,
    });
  }
  if (!store.deleteEvent(id, pk.key)) {
    // §S1 — repeat delete / wrong project → 404, event-specific message.
    return fail(404, `event not found in project: ${id}`);
  }
  return json({ ok: true, changed: true });
}

function handleStatus(store: Store, req: Request, url: URL): Response {
  const project = url.searchParams.get("project");
  if (project === null) {
    return fail(400, "project query parameter is required");
  }
  const events = store.listEvents(project, Number.MAX_SAFE_INTEGER);
  const lastTest = events.find((e) => e.kind === "test");
  // A lint record is compile-kind; the newest of each is answered apart.
  const lastCompile = events.find((e) => e.kind === "compile" && e.lint === undefined);
  const lastLint = events.find((e) => e.kind === "compile" && e.lint !== undefined);
  return reply(req, url, {
    ok: true,
    status: {
      hasData: events.length > 0,
      lastTest: lastTest !== undefined ? eventBrief(lastTest) : null,
      lastCompile: lastCompile !== undefined ? eventBrief(lastCompile) : null,
      lastLint: lastLint !== undefined ? eventBrief(lastLint) : null,
    },
  });
}

/**
 * Dispatch a /api/v2/* request. Returns null when the path/method is not a
 * v2 route handled here (the caller falls through to its catch-all).
 */
export function handleV2(
  store: Store,
  req: Request,
  url: URL,
  deps: V2Deps,
): Promise<Response> | Response | null {
  const { pathname } = url;
  if (req.method === "GET" && pathname === "/api/v2") {
    return handleOrientation(store, deps, req, url);
  }
  if (req.method === "GET" && pathname === "/api/v2/health") {
    return reply(req, url, deps.healthPayload() as Record<string, unknown>);
  }
  if (req.method === "POST" && pathname === "/api/v2/projects") {
    return handleProjectCreate(store, req);
  }
  if (req.method === "GET" && pathname === "/api/v2/projects") {
    return handleProjectsList(store, req, url);
  }
  // CR-CRU-026 §S3.2 — the global (non-archived) plans read, GET-only.
  if (req.method === "GET" && pathname === "/api/v2/plans") {
    return handlePlansGlobalList(store, req, url);
  }
  // CR-CRU-011 §S0 — project-scoped plans routes.
  if (pathname.startsWith("/api/v2/projects/")) {
    const segments = pathname
      .slice("/api/v2/projects/".length)
      .split("/")
      .filter((segment) => segment.length > 0);
    if (segments.length >= 2 && segments[1] === "plans") {
      const handled = handlePlansRoute(store, segments, req, url);
      if (handled !== null) return handled;
    }
    // CR-CRU-012 §S1b — archive / unarchive verbs.
    if (
      req.method === "POST" &&
      segments.length === 2 &&
      (segments[1] === "archive" || segments[1] === "unarchive")
    ) {
      return handleProjectArchive(store, segments[0]!, segments[1] === "archive");
    }
    // CR-CRU-024 §S5.3 — project stop: checkpoint every active cycle's timer.
    if (req.method === "POST" && segments.length === 2 && segments[1] === "stop") {
      return handleProjectStop(store, segments[0]!, req);
    }
    // CR-CRU-074 §S3 — the project's recorded releases, newest-first.
    if (req.method === "GET" && segments.length === 2 && segments[1] === "releases") {
      return handleProjectReleases(store, segments[0]!, req, url);
    }
    // One stray release record removed, behind the run-deletion gate.
    if (req.method === "DELETE" && segments.length === 3 && segments[1] === "releases") {
      return handleProjectReleaseDelete(store, segments[0]!, segments[2]!, req);
    }
    // The project's history told by release, retired gates included.
    if (req.method === "GET" && segments.length === 2 && segments[1] === "history") {
      return handleProjectHistory(store, segments[0]!, req, url);
    }
    // CR-CRU-129 §S3 — the project's milestone RECORDS of one type. Beside
    // `releases` because it is the same read generalised: `releases` answers
    // the `release` type, this one answers whichever type the caller names.
    if (req.method === "GET" && segments.length === 2 && segments[1] === "milestones") {
      return handleProjectMilestones(store, segments[0]!, req, url);
    }
    // §S2/§S3 — the project's metadata map: an open read and an
    // orchestrator-only write, on the same path.
    // A project's goals: open reads and an orchestrator-only write.
    if (segments.length === 2 && segments[1] === "goals") {
      if (req.method === "GET") return handleGoalsGet(store, segments[0]!, req, url);
      if (req.method === "POST") return handleGoalPost(store, segments[0]!, req);
    }
    if (segments.length === 3 && segments[1] === "goals" && req.method === "GET") {
      return handleGoalGet(store, segments[0]!, segments[2]!, req, url);
    }
    if (segments.length === 2 && segments[1] === "metadata") {
      if (req.method === "GET") {
        return handleProjectMetadataGet(store, segments[0]!, req, url);
      }
      if (req.method === "PATCH") {
        return handleProjectMetadataPatch(store, segments[0]!, req);
      }
    }
    // CR-CRU-014 §S1 — the project's CR execution queue (roadmap).
    if (segments.length === 2 && segments[1] === "queue") {
      if (req.method === "GET") {
        return handleQueueGet(store, segments[0]!, req, url);
      }
      if (req.method === "POST") {
        return handleQueuePost(store, segments[0]!, req);
      }
    }
    // CR-CRU-091 §S8 — roadmap registration, matched on segments.length +
    // segments[1] + method exactly as the four blocks above are. The verb
    // NAME is never a path segment: `queue/plan`, not `queue/cr-plan`, so a
    // guessed shape 404s through the catch-all instead of half-working.
    if (segments.length === 2 && segments[1] === "release-proposals") {
      if (req.method === "GET") {
        return handleReleaseProposalsGet(store, segments[0]!, req, url);
      }
      if (req.method === "POST") {
        return handleReleasePropose(store, segments[0]!, req);
      }
    }
    // A release's start, recorded on its own proposal record.
    if (
      req.method === "POST" &&
      segments.length === 4 &&
      segments[1] === "release-proposals" &&
      segments[3] === "start"
    ) {
      return handleReleaseStart(store, segments[0]!, decodeURIComponent(segments[2]!), req);
    }
    if (req.method === "POST" && segments.length === 3 && segments[1] === "queue") {
      if (segments[2] === "plan") {
        return handleCrPlan(store, segments[0]!, req);
      }
      if (segments[2] === "sequence") {
        return handleWaveSequence(store, segments[0]!, req);
      }
      // CR-CRU-106 §S1 — the dependency axis joins the same block, under the
      // same rule: `queue/depends`, never `queue/cr-depends`.
      if (segments[2] === "depends") {
        return handleCrDepends(store, segments[0]!, req);
      }
    }
    if (
      req.method === "POST" &&
      segments.length === 4 &&
      segments[1] === "queue" &&
      (segments[3] === "supersede" || segments[3] === "void")
    ) {
      return handleCrLifecycle(store, segments[0]!, segments[2]!, segments[3], req);
    }
    // CR-CRU-012 §S1 — PATCH project parameters (v2-only; the v1 shim has
    // no equivalent route).
    if (req.method === "PATCH" && segments.length === 1) {
      return handleProjectPatch(store, segments[0]!, req);
    }
    // CR-CRU-052 §S1 — double-gated cascading project teardown.
    if (req.method === "DELETE" && segments.length === 1) {
      return handleProjectDelete(store, segments[0]!, req);
    }
    // The timeline's read of a stretch, and the extent of a scope to fit it to.
    if (req.method === "GET" && segments[1] === "timeline") {
      const timeline = deps.timeline ?? store.timelineData();
      if (segments.length === 2) return handleTimeline(timeline, segments[0]!, req, url);
      if (segments.length === 3 && segments[2] === "extent") {
        return handleTimelineExtent(timeline, segments[0]!, req, url);
      }
    }
    // CR-CRU-022 §S2–§S4 — the three analytics reads, GET-only.
    if (req.method === "GET" && segments.length === 3 && segments[1] === "analytics") {
      if (segments[2] === "velocity") return handleAnalyticsVelocity(store, segments[0]!, req, url);
      if (segments[2] === "burndown") return handleAnalyticsBurndown(store, segments[0]!, req, url);
      if (segments[2] === "forecast") return handleAnalyticsForecast(store, segments[0]!, req, url);
      if (segments[2] === "changes") return handleAnalyticsChanges(store, segments[0]!, req, url);
      if (segments[2] === "activity") return handleAnalyticsActivity(store, segments[0]!, req, url);
    }
    // CR-CRU-098 §S2 — the plan pointer: GET-only, derived, stores nothing.
    if (req.method === "GET" && segments.length === 2 && segments[1] === "next") {
      return handleNextGet(store, segments[0]!, req, url);
    }
    // The project's agent sessions, and one session by its id.
    if (req.method === "GET" && segments[1] === "sessions") {
      if (segments.length === 2) return handleSessionsList(store, segments[0]!, req, url);
      if (segments.length === 3) {
        return handleSessionGet(store, segments[0]!, decodeURIComponent(segments[2]!), req, url);
      }
      if (segments.length === 4 && segments[3] === "telemetry") {
        return handleSessionTelemetry(store, segments[0]!, decodeURIComponent(segments[2]!), req, url);
      }
    }
    // The project's orchestrator events.
    if (req.method === "GET" && segments.length === 2 && segments[1] === "orchestrator-events") {
      return handleOrchestratorEventsRead(store, segments[0]!, req, url);
    }
    // The Sandesh messages the project's metadata names.
    if (req.method === "GET" && segments.length === 2 && segments[1] === "messages") {
      return handleSandeshMessagesRead(store, segments[0]!, req, url);
    }
  }
  // An agent's session: its start, spend and end, reported by its dispatcher.
  if (req.method === "POST" && pathname === "/api/v2/sessions/start") {
    return handleSessionStart(store, req);
  }
  if (req.method === "POST" && pathname === "/api/v2/sessions/spend") {
    return handleSessionSpend(store, req);
  }
  if (req.method === "POST" && pathname === "/api/v2/sessions/state") {
    return handleSessionState(store, req);
  }
  if (req.method === "POST" && pathname === "/api/v2/sessions/end") {
    return handleSessionEnd(store, req);
  }
  // A provider plan's quota: reported by a project's dispatcher, read board-wide.
  if (pathname === "/api/v2/quota") {
    if (req.method === "POST") return handleQuotaReport(store, req);
    if (req.method === "GET") return handleQuotaRead(store);
  }
  // An orchestrator's event, reported by the orchestrator itself.
  if (req.method === "POST" && pathname === "/api/v2/orchestrator-events") {
    return handleOrchestratorEventPost(store, req);
  }
  // A message Sandesh carries, reported by Sandesh itself.
  if (req.method === "POST" && pathname === "/api/v2/messages") {
    return handleSandeshMessagePost(store, req);
  }
  // CR-CRU-044 §S1(a) — the two routes SPLIT on one flag: register must
  // declare a role, heartbeat must not be forced to re-declare it.
  if (req.method === "POST" && pathname === "/api/v2/agents/register") {
    return handleAgentTouch(store, req, true);
  }
  if (req.method === "POST" && pathname === "/api/v2/agents/heartbeat") {
    return handleAgentTouch(store, req, false);
  }
  if (req.method === "POST" && pathname === "/api/v2/agents/unregister") {
    return handleAgentUnregister(store, req);
  }
  if (req.method === "GET" && pathname === "/api/v2/agents") {
    return handleAgentsList(store, req, url);
  }
  if (req.method === "POST" && pathname === "/api/v2/runs") {
    return handleRuns(store, req);
  }
  // CR-CRU-017 §S1 — the run LIFECYCLE's opening verb, next to the ingests it
  // wraps (the three routes below all take its runId, optionally).
  if (req.method === "POST" && pathname === "/api/v2/runs/start") {
    return handleRunStart(store, req);
  }
  if (req.method === "POST" && pathname === "/api/v2/runs/parsed") {
    return handleRunsParsed(store, req);
  }
  if (req.method === "POST" && pathname === "/api/v2/runs/compile") {
    return handleRunsCompile(store, req);
  }
  // A client's abort of its own open run, beside the opener it settles.
  const abortRunId = RUN_ABORT_RE.exec(pathname)?.[1];
  if (req.method === "POST" && abortRunId !== undefined) {
    return handleRunAbort(store, decodeURIComponent(abortRunId), req);
  }
  const streamRunId = RUN_STREAM_RE.exec(pathname)?.[1];
  if (req.method === "POST" && streamRunId !== undefined) {
    return handleRunStream(store, decodeURIComponent(streamRunId), req);
  }
  const listRunId = RUN_TESTS_RE.exec(pathname)?.[1];
  if (req.method === "POST" && listRunId !== undefined) {
    return handleRunTests(store, decodeURIComponent(listRunId), req);
  }
  const liveRunId = RUN_LIVE_RE.exec(pathname)?.[1];
  if (req.method === "GET" && liveRunId !== undefined) {
    return handleRunLive(store, decodeURIComponent(liveRunId), url);
  }
  // CR-CRU-013 §S1+§S4b — flat top-level gate/milestone routes (next to
  // /runs, NOT under /projects/).
  if (req.method === "POST" && pathname === "/api/v2/gates") {
    return handleGates(store, req);
  }
  // CR-CRU-162 §G4 — a gate decision, flat beside the gate route it answers.
  if (req.method === "POST" && pathname === "/api/v2/gate-decisions") {
    return handleGateDecisions(store, req);
  }
  if (req.method === "POST" && pathname === "/api/v2/milestones") {
    return handleMilestones(store, req);
  }
  if (req.method === "GET" && pathname === "/api/v2/events") {
    return handleEventsList(store, req, url);
  }
  if (pathname.startsWith("/api/v2/events/")) {
    const id = pathname.slice("/api/v2/events/".length);
    if (id.length > 0 && !id.includes("/")) {
      if (req.method === "GET") {
        return handleEventGet(store, id, req, url);
      }
      if (req.method === "DELETE") {
        return handleEventDelete(store, id, req, url);
      }
    }
  }
  if (req.method === "GET" && pathname === "/api/v2/status") {
    return handleStatus(store, req, url);
  }
  return null;
}

// ── CR-CRU-022 §S2–§S4 — roadmap analytics ───────────────────────────────

/**
 * The analytics reads validate the project key exactly as every other v2
 * project read does (`releases`, `queue`, `release-proposals`, `milestones`):
 * UUID shape (400), then existence (404 + help). C3 ruling #8 — no carve-out
 * for non-UUID keys.
 */
function requireHeldProject(store: Store, key: string): Response | null {
  if (!UUID_RE.test(key)) {
    return fail(400, "projectKey must be a UUID", { help: hints.unknownProject });
  }
  if (store.getProject(key) === null) {
    return fail(404, `unknown project: ${key}`, { help: hints.unknownProject });
  }
  return null;
}

/**
 * The analytics reads' key check: the held-project check, then an archived
 * project is refused with the archived 404 the agent and write routes give.
 * Kept apart from `requireHeldProject` because the plan pointer shares that
 * helper and keeps answering an archived project.
 */
function requireLiveAnalyticsProject(store: Store, key: string): Response | null {
  const missing = requireHeldProject(store, key);
  if (missing !== null) return missing;
  if (store.isArchived(key)) {
    return fail(404, `project is archived: ${key}`, { help: hints.archivedProject });
  }
  return null;
}

/** `?release=<label>`, required by the two release-scoped reads. */
function requireReleaseParam(url: URL): string | { fail: Response } {
  const release = url.searchParams.get("release");
  if (release === null || release.length === 0) {
    return { fail: fail(400, "`release` is required — the release label to analyse, e.g. ?release=0.3.0") };
  }
  return release;
}

/**
 * CR-CRU-091 — the release's DECLARED target, epoch seconds: the live
 * proposal's `targetAt`, else the first record for the label that carries
 * one — a duplicate record without a target never hides it. Absent when none
 * was declared — never defaulted.
 */
function declaredTarget(store: Store, key: string, release: string): number | undefined {
  const proposal = store.listReleaseProposals(key).find((event) => event.label === release);
  if (proposal?.targetAt !== undefined) return proposal.targetAt;
  return store.listReleases(key).find((event) => event.label === release && event.targetAt !== undefined)
    ?.targetAt;
}

/**
 * The release's ship date, epoch seconds: the earliest `deliveredAt` among
 * the label's delivered records — a release ships once. Absent while unshipped.
 */
function shipDate(store: Store, key: string, release: string): number | undefined {
  let earliest: number | undefined;
  for (const event of store.listReleases(key)) {
    if (event.label !== release || event.deliveredAt === undefined) continue;
    if (earliest === undefined || event.deliveredAt < earliest) earliest = event.deliveredAt;
  }
  return earliest;
}

/**
 * DN §5/§9 — GET …/analytics/velocity[?release=]: the project's week, last
 * week, the last six weeks, the points in progress and the project-level flow
 * line; with a release, its line too (its pace, stage, points left, the pace
 * it needs, and its ship).
 */
function handleAnalyticsVelocity(store: Store, key: string, req: Request, url: URL): Response {
  const missing = requireLiveAnalyticsProject(store, key);
  if (missing !== null) return missing;
  const release = url.searchParams.get("release") ?? "";
  const focused = release.length > 0;
  const target = focused ? declaredTarget(store, key, release) : undefined;
  const deliveredAt = focused ? shipDate(store, key, release) : undefined;
  const payload = velocity({
    ...(focused ? { release } : {}),
    plans: store.listPlans(key),
    entries: store.listQueue(key),
    filedAt: store.queueFiledAt(key),
    journal: store.listQueueDeclarations(key),
    execByCycle: store.cycleExecMs(key),
    now: Date.now(),
    ...(deliveredAt !== undefined ? { deliveredAt } : {}),
    ...(target !== undefined ? { targetAt: target } : {}),
    timeZone: resolveTimeZone(),
  });
  if (payload === null) {
    return fail(404, `no CR was ever planned into release ${release}`);
  }
  return reply(req, url, { ok: true, ...payload });
}

/** §S3 — GET …/analytics/burndown?release=: the release's SCRUM burndown. */
function handleAnalyticsBurndown(store: Store, key: string, req: Request, url: URL): Response {
  const missing = requireLiveAnalyticsProject(store, key);
  if (missing !== null) return missing;
  const release = requireReleaseParam(url);
  if (typeof release !== "string") return release.fail;
  const target = declaredTarget(store, key, release);
  const deliveredAt = shipDate(store, key, release);
  const payload = burndown({
    release,
    entries: store.listQueue(key),
    filedAt: store.queueFiledAt(key),
    journal: store.listQueueDeclarations(key),
    plans: store.listPlans(key),
    ...(target !== undefined ? { targetAt: target } : {}),
    now: Date.now(),
    ...(deliveredAt !== undefined ? { deliveredAt } : {}),
  });
  if (payload === null) {
    return fail(404, `no CR was ever planned into release ${release}`);
  }
  return reply(req, url, { ok: true, ...payload });
}

/**
 * §S4 — GET …/analytics/forecast?release=[&seed=]: the Monte Carlo band.
 * `seed` is TEST-ONLY (DN §7): an integer that makes the draws deterministic.
 */
function handleAnalyticsForecast(store: Store, key: string, req: Request, url: URL): Response {
  const missing = requireLiveAnalyticsProject(store, key);
  if (missing !== null) return missing;
  const release = requireReleaseParam(url);
  if (typeof release !== "string") return release.fail;
  const seedParam = url.searchParams.get("seed");
  const seed = seedParam === null ? undefined : Number(seedParam);
  if (seed !== undefined && !Number.isInteger(seed)) {
    return fail(400, "`seed` must be an integer (test-only: it makes the forecast's draws deterministic)");
  }
  const entries = store.listQueue(key);
  if (!entries.some((entry) => entry.release === release)) {
    return fail(404, `no CR is planned into release ${release}`);
  }
  const target = declaredTarget(store, key, release);
  const deliveredAt = shipDate(store, key, release);
  // The roadmap's order is by version: the unshipped releases before this one are ahead of it.
  const ahead = [...new Set(entries.flatMap((entry) => (entry.release !== undefined ? [entry.release] : [])))]
    .filter((label) => compareVersionLabels(label, release) < 0 && shipDate(store, key, label) === undefined)
    .sort(compareVersionLabels);
  const payload = forecast({
    release,
    releasesAhead: ahead,
    entries,
    plans: store.listPlans(key),
    filedAt: store.queueFiledAt(key),
    journal: store.listQueueDeclarations(key),
    now: Date.now(),
    ...(target !== undefined ? { targetAt: target } : {}),
    ...(deliveredAt !== undefined ? { deliveredAt } : {}),
    timeZone: resolveTimeZone(),
    random: seed !== undefined ? seededRandom(seed) : Math.random,
  });
  return reply(req, url, { ok: true, ...payload });
}

/**
 * §S3/AC12 — GET …/analytics/changes?release=: the release's recorded plan
 * changes and plan aborts, each counted by cause (`unrecorded` for the ones
 * that predate the record).
 */
function handleAnalyticsChanges(store: Store, key: string, req: Request, url: URL): Response {
  const missing = requireLiveAnalyticsProject(store, key);
  if (missing !== null) return missing;
  const release = requireReleaseParam(url);
  if (typeof release !== "string") return release.fail;
  const payload = planChanges({ release, entries: store.listQueue(key), plans: store.listPlans(key) });
  if (payload === null) {
    return fail(404, `no CR is planned into release ${release}`);
  }
  return reply(req, url, { ok: true, ...payload });
}

/**
 * GET …/analytics/activity?cr= | ?release=&wave= | ?release=[&by=]: the
 * indices of one scope, and its spend, whole, by part and, with `by`, grouped
 * by role, harness, provider or model (`activityRead`, src/activity.ts). Only
 * the scope's CRs' plans, sessions and events are read; nothing is stored.
 */
function handleAnalyticsActivity(store: Store, key: string, req: Request, url: URL): Response {
  const missing = requireLiveAnalyticsProject(store, key);
  if (missing !== null) return missing;
  const param = (name: string): string | undefined => {
    const value = url.searchParams.get(name);
    return value === null || value.length === 0 ? undefined : value;
  };
  const cr = param("cr");
  const release = param("release");
  const wave = param("wave");
  const byParam = param("by");
  if (wave !== undefined && release === undefined) {
    return fail(400, "`wave` needs `release` — a wave's name says no release's, e.g. ?release=1.1.0&wave=13");
  }
  if (cr !== undefined && release !== undefined) {
    return fail(400, "one scope at a time — `cr`, or `release` with or without `wave`, never both");
  }
  if (cr === undefined && release === undefined) {
    return fail(400, "a scope is required — `cr`, or `release` with or without `wave`");
  }
  if (byParam !== undefined && !(ACTIVITY_GROUPINGS as readonly string[]).includes(byParam)) {
    return fail(400, `\`by\` must be one of ${ACTIVITY_GROUPINGS.join(" | ")} (got ${JSON.stringify(byParam)})`);
  }
  const by = byParam as ActivityGrouping | undefined;
  const scope: ActivityScope =
    cr !== undefined ? { cr } : wave !== undefined ? { release: release!, wave } : { release: release! };
  const held = scopeCrs(store.listQueue(key) as ActivityEntry[], scope);
  if ("missing" in held) return fail(404, held.missing);
  const rows = store.listActivityRows(
    key,
    held.crs.map((entry) => entry.cr),
  );
  const read = activityRead({
    scope,
    crs: held.crs,
    ...rows,
    prices: resolvePrices(),
    ...(by !== undefined ? { by } : {}),
  });
  return reply(req, url, { ok: true, ...read });
}

// ── The timeline ─────────────────────────────────────────────────────────────

/**
 * The timeline's key check, through its data layer alone: UUID shape (400),
 * then existence (404), as every other project read refuses.
 */
async function timelineProject(
  timeline: TimelineData,
  key: string,
): Promise<{ project: Project } | { fail: Response }> {
  if (!UUID_RE.test(key)) return { fail: fail(400, "projectKey must be a UUID", { help: hints.unknownProject }) };
  const project = await timeline.project(key);
  if (project === null) return { fail: fail(404, `unknown project: ${key}`, { help: hints.unknownProject }) };
  return { project };
}

/** One end of a stretch: an instant in epoch milliseconds, or the refusal naming it. */
function stretchEnd(url: URL, name: "since" | "until"): number | { fail: Response } {
  const raw = url.searchParams.get(name);
  if (raw === null || raw.length === 0) {
    return { fail: fail(400, `\`${name}\` is required — an instant in epoch milliseconds`) };
  }
  const value = /^-?\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(value)) {
    return { fail: fail(400, `\`${name}\` must be an instant in epoch milliseconds (got ${JSON.stringify(raw)})`) };
  }
  return value;
}

/**
 * GET …/projects/<key>/timeline?since=&until=: every session, run, state
 * change, cycle, merge, orchestrator event and message of the stretch
 * [since, until), at most 31 days, each on its lane (`timelineRead`,
 * src/timeline.ts). The records are reached through the data layer alone.
 */
async function handleTimeline(timeline: TimelineData, key: string, req: Request, url: URL): Promise<Response> {
  const held = await timelineProject(timeline, key);
  if ("fail" in held) return held.fail;
  const since = stretchEnd(url, "since");
  if (typeof since !== "number") return since.fail;
  const until = stretchEnd(url, "until");
  if (typeof until !== "number") return until.fail;
  if (until < since) return fail(400, "`until` is before `since` — a stretch runs from `since` to `until`");
  if (until - since > TIMELINE_MOST_MS) return fail(400, "a stretch is at most 31 days");
  const now = Date.now();
  const window = { since, until };
  const records = await timeline.records(key, window, statusReadingOf(held.project, now));
  const reach = await timeline.reach(key);
  const read = timelineRead({ project: held.project, window, records, reach, prices: resolvePrices() });
  return reply(req, url, { ok: true, ...read });
}

/**
 * GET …/projects/<key>/timeline/extent?cr= | ?release=&wave= | ?release=:
 * the first and the last instant of the scope's CRs' records, an open span
 * reaching now; `extent` null when they have none.
 */
async function handleTimelineExtent(timeline: TimelineData, key: string, req: Request, url: URL): Promise<Response> {
  const held = await timelineProject(timeline, key);
  if ("fail" in held) return held.fail;
  const param = (name: string): string | undefined => {
    const value = url.searchParams.get(name);
    return value === null || value.length === 0 ? undefined : value;
  };
  const cr = param("cr");
  const release = param("release");
  const wave = param("wave");
  if (wave !== undefined && release === undefined) {
    return fail(400, "`wave` needs `release` — a wave's name says no release's, e.g. ?release=1.1.0&wave=13");
  }
  if (cr !== undefined && release !== undefined) {
    return fail(400, "one scope at a time — `cr`, or `release` with or without `wave`, never both");
  }
  if (cr === undefined && release === undefined) {
    return fail(400, "a scope is required — `cr`, or `release` with or without `wave`");
  }
  const scope: TimelineScope =
    cr !== undefined ? { cr } : wave !== undefined ? { release: release!, wave } : { release: release! };
  const crs = scopedCrs(await timeline.queue(key), scope);
  if ("missing" in crs) return fail(404, crs.missing);
  const now = Date.now();
  const read = await timeline.extent(key, crs.crs, now);
  if (read === null || read.atWork === undefined) return reply(req, url, { ok: true, scope, extent: read });
  // Sessions the board may yet take for lost reach now: said apart, with the
  // project's own time for lost, so a page holding the extent ends them in time.
  const { atWork, ...extent } = read;
  const lostAfterMs = statusReadingOf(held.project, now).tombstoneAfterMs;
  return reply(req, url, { ok: true, scope, extent, atWork: { lostAfterMs, ...atWork } });
}
