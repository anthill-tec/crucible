// The timeline: one read of a stretch of time of a project, and the extent of
// a CR, a wave or a release to fit the view to.
//
// - The records are reached only through `TimelineData`, a small data layer
//   whose answers are awaited and which takes and gives the board's own types:
//   no database handle, row or SQL crosses it. Its SQLite implementation is
//   `createSqliteTimeline` (src/timeline-sqlite.ts); another database may stand
//   in for it without a change here or in the route.
// - What a lane is, what a thing costs and which stretch it belongs to are
//   worked out here, once, from the records the layer gives.
// - A stretch is [since, until), in epoch milliseconds, at most 31 days. A
//   point record is in it when its time is; a span (a session, a cycle) when
//   it began before `until` and had not ended by `since`. One still open
//   reaches now.
// - Whose clock each kind reads: a session its start and end, a run its event's
//   filed time (an aborted run, its abort), a state change or spend report its
//   report's time, a cycle its activation and end, a merge its plan's close,
//   an orchestrator event its `at`, a message its `sentAt`.
import type { AgentSession, StatusReading, TelemetryEntry } from "./agent-sessions.ts";
import type { MessageParty, OrchestratorEvent, SandeshMessage } from "./interactions.ts";
import type { PriceTable } from "./prices.ts";
import { sessionCost } from "./session-cost.ts";
import type { Cost } from "./session-cost.ts";
import { DEFAULT_LIVENESS } from "./types.ts";
import type { PlanCycle, PlanMerge, Project, QueueEntry, RunEvent } from "./types.ts";
import { sessionsSpend } from "./wave-budgets.ts";
import type { Spend } from "./wave-budgets.ts";

/** The longest stretch one read answers: 31 days. */
export const TIMELINE_MOST_MS = 31 * 24 * 60 * 60 * 1000;

/** A stretch of time: `since` inclusive, `until` exclusive, epoch milliseconds. */
export interface TimelineWindow {
  since: number;
  until: number;
}

/** One state or spend report of a session. */
export interface TimelineTelemetry {
  session: string;
  entry: TelemetryEntry;
}

/** A cycle with the plan and the CR it is of. */
export interface TimelineCycle {
  planId: number;
  cr: string;
  cycle: PlanCycle;
}

/** A plan closed with a merge, and when it closed. */
export interface TimelineMerge {
  planId: number;
  cr: string;
  merge: PlanMerge;
  closedAt: number;
}

/** A pre-merge gate's outcome, posted by an orchestrator on a CR. */
export interface TimelineGate {
  id: string;
  agentId: string;
  at: number;
  outcome: "pass" | "fail";
  cr?: string;
}

/**
 * The records of a stretch, as the layer gives them:
 *
 * - `sessions`: every session any part of which falls in the stretch;
 * - `telemetry`: their state and spend reports in the stretch, and each one's
 *   last spend report before it;
 * - `runs`: every test run and compile filed in the stretch (a compile's
 *   `compile` carries its `errorCount` alone);
 * - `cycles`: every cycle any part of which falls in the stretch, and every
 *   cycle a run of the stretch is bound to;
 * - `merges`, `events`, `gates`, `messages`: those of the stretch; a layer
 *   that holds no gates may give none.
 */
export interface TimelineRecords {
  sessions: AgentSession[];
  telemetry: TimelineTelemetry[];
  runs: RunEvent[];
  cycles: TimelineCycle[];
  merges: TimelineMerge[];
  events: OrchestratorEvent[];
  gates?: TimelineGate[];
  messages: TimelineMessage[];
}

/**
 * A message of the stretch, with when the first message of its own store that
 * answers it was sent (`answeredAt`, ms), wherever that answer lies in time;
 * absent when no answer is on record.
 */
export type TimelineMessage = SandeshMessage & { answeredAt?: number };

/**
 * Where the project's records reach: the time of the first the board holds,
 * and for each kind retention evicts, after an eviction, the time of the
 * oldest still held. A kind that never lost any has no `wholeSince`.
 */
export interface TimelineReach {
  first?: number;
  wholeSince: { runs?: number; telemetry?: number };
}

/** The first and the last instant of a set of CRs' records. */
export interface TimelineExtent {
  first: number;
  last: number;
  /**
   * Where sessions the board may yet take for lost make `last` reach now:
   * the latest last sign of life among them, and the last instant of the
   * other records (absent when they have none).
   */
  atWork?: { lastSeen: number; restLast?: number };
}

/** A CR as the queue holds it, with what a scope is read from. */
export type TimelineCr = Pick<QueueEntry, "cr" | "wave" | "release" | "lifecycle">;

/** The timeline's data layer. */
export interface TimelineData {
  /** The project, or null when the board holds none of that key. */
  project(projectKey: string): Promise<Project | null>;
  /** The records of the stretch; each session's status read against `reading`. */
  records(projectKey: string, window: TimelineWindow, reading: StatusReading): Promise<TimelineRecords>;
  reach(projectKey: string): Promise<TimelineReach>;
  /** The extent of the CRs' records, an open span reaching `now`; null when they have none. */
  extent(projectKey: string, crs: readonly string[], now: number): Promise<TimelineExtent | null>;
  queue(projectKey: string): Promise<TimelineCr[]>;
}

// ── The read of a stretch ───────────────────────────────────────────────────

export type LaneKind = "role" | "orchestrator" | "unknown";

export interface TimelineLane {
  id: string;
  kind: LaneKind;
  role?: string;
  orchestrator?: string;
  spend: Spend;
}

export interface TimelineSessionMark {
  id: string;
  agentId: string;
  role: string;
  lane: string;
  startedAt: number;
  endedAt?: number;
  /** When a session never ended was last heard from: a page holding it ends it there once the read's `lostAfterMs` has passed. */
  lastSeen?: number;
  status: "running" | "done" | "abandoned" | "unknown";
  cr?: string;
  cycleId?: number;
  dispatchedBy?: string;
  /** The model the session was started on; absent when nobody said. */
  model?: string;
  cap?: { costUsd?: number; tokens?: number };
  cost?: Cost;
  spend: Array<{ at: number; cost: Cost }>;
}

export interface TimelineRunMark {
  id: string;
  agentId: string;
  kind: string;
  at: number;
  outcome: "passed" | "failed" | "aborted";
  lane: string;
  session?: string;
  cr?: string;
  cycleId?: number;
  /** A test run's suite, how many tests it ran and how many failed. */
  tier?: string;
  total?: number;
  failed?: number;
  /** How long it took, as its runner reported it; absent when nobody did. */
  durationMs?: number;
}

export interface TimelineRead {
  since: number;
  until: number;
  /** The project's own time of silence after which the board takes a session for lost. */
  lostAfterMs: number;
  reach: TimelineReach;
  lanes: TimelineLane[];
  sessions: TimelineSessionMark[];
  runs: TimelineRunMark[];
  states: Array<{ session: string; lane: string; at: number; state: string }>;
  cycles: Array<{
    cycleId: number;
    planId: number;
    cr: string;
    kind: string;
    label: string;
    startedAt: number;
    endedAt?: number;
  }>;
  merges: Array<{ cr: string; planId: number; commit: string; at: number }>;
  events: Array<{ id: number; type: string; reporter: string; text: string; lane: string; at: number; cr?: string; cycleId?: number }>;
  gates: Array<{ id: string; at: number; outcome: "passed" | "failed"; cr?: string; lane: string }>;
  messages: Array<{
    store: string;
    id: number;
    at: number;
    inReplyTo?: number;
    answeredAt?: number;
    kind?: string;
    subject: string;
    from: MessageParty;
    recipients: MessageParty[];
    lane: string;
  }>;
}

const UNKNOWN_LANE = "unknown";

function orchestratorLane(agentId: string): string {
  return `orchestrator:${agentId}`;
}

function roleLane(role: string): string {
  return `role:${role}`;
}

/** An orchestrator's session, by its role or its actor kind, stands on its own orchestrator lane. */
function laneOfSession(session: AgentSession): string {
  return session.role === "ORCHESTRATOR" || session.actor === "orchestrator"
    ? orchestratorLane(session.agentId)
    : roleLane(session.role);
}

function statusOf(session: AgentSession): TimelineSessionMark["status"] {
  if (session.endState !== undefined) return session.endState;
  return session.status === "abandoned" ? "abandoned" : "running";
}

/**
 * Where a session ends on the timeline: its end; or, never ended, its last
 * report when the board takes it for lost; else nowhere yet, for it is at work.
 */
function endOf(session: AgentSession): number | undefined {
  if (session.endedAt !== undefined) return session.endedAt;
  return session.status === "abandoned" ? session.lastSeen : undefined;
}

function crOf(session: AgentSession): string | undefined {
  return session.attribution.scope === "project" ? undefined : session.attribution.cr;
}

/** What a project's sessions' status is read against now. */
export function statusReadingOf(project: Project, now: number): StatusReading {
  return { now, tombstoneAfterMs: { ...DEFAULT_LIVENESS, ...project.liveness }.tombstoneAfterMs };
}

/** A test run's suite, its result and, when its runner reported it, how long it took. */
function suiteResultOf(run: RunEvent): Pick<TimelineRunMark, "tier" | "total" | "failed" | "durationMs"> {
  if (run.kind !== "test" || run.summary === undefined) return {};
  const { total, failed, duration_ms: durationMs } = run.summary;
  return { tier: run.tier, total, failed, ...(durationMs > 0 ? { durationMs } : {}) };
}

/** A run's outcome: an aborted run aborted, a compile with errors or a run with failures failed. */
function outcomeOf(run: RunEvent): TimelineRunMark["outcome"] {
  if (run.status === "aborted") return "aborted";
  if (run.kind === "compile") {
    const errors = (run.compile as { errorCount?: number } | undefined)?.errorCount ?? 0;
    return errors > 0 ? "failed" : "passed";
  }
  return (run.summary?.failed ?? 0) > 0 ? "failed" : "passed";
}

/** The agent's session that stood at `at`, the latest begun should more stand. */
function standingSession(sessions: readonly AgentSession[], agentId: string, at: number): AgentSession | undefined {
  let found: AgentSession | undefined;
  for (const session of sessions) {
    if (session.agentId !== agentId || session.startedAt > at) continue;
    const end = endOf(session);
    if (end !== undefined && end < at) continue;
    if (found === undefined || session.startedAt > found.startedAt) found = session;
  }
  return found;
}

/** The kind of a lane by its id, with the name it carries. */
function laneOf(id: string): Omit<TimelineLane, "spend"> {
  if (id.startsWith("orchestrator:")) {
    return { id, kind: "orchestrator", orchestrator: id.slice("orchestrator:".length) };
  }
  if (id.startsWith("role:")) return { id, kind: "role", role: id.slice("role:".length) };
  return { id, kind: "unknown" };
}

const LANE_ORDER: Record<LaneKind, number> = { orchestrator: 0, role: 1, unknown: 2 };

/**
 * The stretch `window` of `project` read from the layer's records: each mark
 * at its own time and on its own lane, each list oldest first.
 */
export function timelineRead(input: {
  project: Project;
  window: TimelineWindow;
  records: TimelineRecords;
  reach: TimelineReach;
  prices: PriceTable;
}): TimelineRead {
  const { project, window, records, reach, prices } = input;
  const { since, until } = window;
  const sessions = [...records.sessions].sort((a, b) => a.startedAt - b.startedAt);
  const sessionLane = new Map(sessions.map((session) => [session.id, laneOfSession(session)]));
  const crOfCycle = new Map(records.cycles.map((held) => [held.cycle.id, held.cr]));

  // Each session's spend reports in the stretch, led by its last one before it.
  const spendOf = new Map<string, Array<{ at: number; spend: AgentSession["spend"] }>>();
  const lead = new Map<string, { at: number; spend: AgentSession["spend"] }>();
  const states: TimelineRead["states"] = [];
  for (const { session, entry } of records.telemetry) {
    const lane = sessionLane.get(session);
    if (lane === undefined) continue;
    if (entry.kind === "state") {
      if (entry.at >= since && entry.at < until) states.push({ session, lane, at: entry.at, state: entry.state });
      continue;
    }
    if (entry.at < since) {
      const held = lead.get(session);
      if (held === undefined || entry.at >= held.at) lead.set(session, { at: entry.at, spend: entry.spend });
    } else if (entry.at < until) {
      const list = spendOf.get(session) ?? [];
      list.push({ at: entry.at, spend: entry.spend });
      spendOf.set(session, list);
    }
  }
  states.sort((a, b) => a.at - b.at);

  const sessionMarks = sessions.map((session): TimelineSessionMark => {
    const cost = sessionCost(session, prices);
    const leading = lead.get(session.id);
    const reports = [...(leading !== undefined ? [leading] : []), ...(spendOf.get(session.id) ?? [])].sort(
      (a, b) => a.at - b.at,
    );
    const spend: TimelineSessionMark["spend"] = [];
    if (cost !== undefined) {
      for (const report of reports) {
        const at = sessionCost({ ...session, ...(report.spend !== undefined ? { spend: report.spend } : {}) }, prices);
        if (at !== undefined) spend.push({ at: report.at, cost: at });
      }
    }
    const cr = crOf(session);
    const end = endOf(session);
    return {
      id: session.id,
      agentId: session.agentId,
      role: session.role,
      lane: sessionLane.get(session.id)!,
      startedAt: session.startedAt,
      ...(end !== undefined ? { endedAt: end } : {}),
      ...(session.endedAt === undefined ? { lastSeen: session.lastSeen } : {}),
      status: statusOf(session),
      ...(cr !== undefined ? { cr } : {}),
      ...(session.attribution.scope === "cycle" ? { cycleId: session.attribution.cycleId } : {}),
      ...(session.dispatchedBy !== undefined ? { dispatchedBy: session.dispatchedBy } : {}),
      ...(session.model !== undefined ? { model: session.model } : {}),
      ...(session.cap !== undefined ? { cap: session.cap } : {}),
      ...(cost !== undefined ? { cost } : {}),
      spend,
    };
  });

  const runs = records.runs
    .filter((run) => run.timestamp >= since && run.timestamp < until)
    .sort((a, b) => a.timestamp - b.timestamp)
    .map((run): TimelineRunMark => {
      const standing = standingSession(sessions, run.agentId, run.timestamp);
      const lane =
        standing !== undefined
          ? sessionLane.get(standing.id)!
          : run.role !== undefined
            ? roleLane(run.role)
            : UNKNOWN_LANE;
      const cr = run.cycleId !== undefined ? crOfCycle.get(run.cycleId) : undefined;
      return {
        id: run.id,
        agentId: run.agentId,
        kind: run.kind,
        at: run.timestamp,
        outcome: outcomeOf(run),
        lane,
        ...(standing !== undefined ? { session: standing.id } : {}),
        ...(cr !== undefined ? { cr } : {}),
        ...(run.cycleId !== undefined ? { cycleId: run.cycleId } : {}),
        ...suiteResultOf(run),
      };
    });

  const cycles = records.cycles
    .filter(
      ({ cycle }) =>
        cycle.activatedAt !== undefined &&
        cycle.activatedAt < until &&
        (cycle.doneAt === undefined || cycle.doneAt > since),
    )
    .sort((a, b) => a.cycle.activatedAt! - b.cycle.activatedAt! || a.cycle.id - b.cycle.id)
    .map(({ planId, cr, cycle }) => ({
      cycleId: cycle.id,
      planId,
      cr,
      kind: cycle.kind,
      label: cycle.label,
      startedAt: cycle.activatedAt!,
      ...(cycle.doneAt !== undefined ? { endedAt: cycle.doneAt } : {}),
    }));

  const merges = records.merges
    .filter((merge) => merge.closedAt >= since && merge.closedAt < until)
    .sort((a, b) => a.closedAt - b.closedAt)
    .map((merge) => ({ cr: merge.cr, planId: merge.planId, commit: merge.merge.commit, at: merge.closedAt }));

  const events = records.events
    .filter((event) => event.at >= since && event.at < until)
    .sort((a, b) => a.at - b.at)
    .map((event) => ({
      id: event.id,
      type: event.type,
      reporter: event.reporter,
      text: event.text,
      lane: orchestratorLane(event.reporter),
      at: event.at,
      ...(event.cr !== undefined ? { cr: event.cr } : {}),
      ...(event.cycleId !== undefined ? { cycleId: event.cycleId } : {}),
    }));

  const gates = (records.gates ?? [])
    .filter((gate) => gate.at >= since && gate.at < until)
    .sort((a, b) => a.at - b.at)
    .map((gate) => ({
      id: gate.id,
      at: gate.at,
      outcome: gate.outcome === "pass" ? ("passed" as const) : ("failed" as const),
      ...(gate.cr !== undefined ? { cr: gate.cr } : {}),
      lane: orchestratorLane(gate.agentId),
    }));

  const orchestrator = project.metadata?.WORKFLOW_ORCHESTRATOR;
  const messageLane = orchestrator !== undefined ? orchestratorLane(orchestrator) : UNKNOWN_LANE;
  const messages = records.messages
    .map((message) => ({ message, at: Date.parse(message.sentAt) }))
    .filter(({ at }) => at >= since && at < until)
    .sort((a, b) => a.at - b.at)
    .map(({ message, at }) => ({
      store: message.store,
      id: message.id,
      at,
      ...(message.inReplyTo !== undefined ? { inReplyTo: message.inReplyTo } : {}),
      ...(message.answeredAt !== undefined ? { answeredAt: message.answeredAt } : {}),
      ...(message.kind !== undefined ? { kind: message.kind } : {}),
      subject: message.subject,
      from: message.from,
      recipients: message.recipients,
      lane: messageLane,
    }));

  const laneIds = new Set<string>([
    ...sessionMarks.map((mark) => mark.lane),
    ...runs.map((mark) => mark.lane),
    ...states.map((mark) => mark.lane),
    ...events.map((mark) => mark.lane),
    ...gates.map((mark) => mark.lane),
    ...messages.map((mark) => mark.lane),
  ]);
  const lanes = [...laneIds]
    .map((id): TimelineLane => {
      const shown = sessions.filter((session) => sessionLane.get(session.id) === id);
      return {
        ...laneOf(id),
        spend: sessionsSpend(
          shown.map((session) => ({
            ...session,
            ...(session.cap?.costUsd !== undefined ? { capUsd: session.cap.costUsd } : {}),
          })),
          prices,
        ),
      };
    })
    .sort((a, b) => LANE_ORDER[a.kind] - LANE_ORDER[b.kind] || a.id.localeCompare(b.id));

  const lostAfterMs = statusReadingOf(project, since).tombstoneAfterMs;
  return { since, until, lostAfterMs, reach, lanes, sessions: sessionMarks, runs, states, cycles, merges, events, gates, messages };
}

// ── Scopes ──────────────────────────────────────────────────────────────────

/** The scope the view is fitted to. */
export type TimelineScope = { cr: string } | { release: string; wave?: string };

/**
 * The CRs `scope` holds, a voided or superseded CR's included (its work
 * happened); or what it names that no CR was ever planned into.
 */
export function scopedCrs(entries: readonly TimelineCr[], scope: TimelineScope): { crs: string[] } | { missing: string } {
  if ("cr" in scope) {
    if (!entries.some((entry) => entry.cr === scope.cr)) return { missing: `the queue holds no CR ${scope.cr}` };
    return { crs: [scope.cr] };
  }
  const inRelease = entries.filter((entry) => entry.release === scope.release);
  if (inRelease.length === 0) return { missing: `no CR was ever planned into release ${scope.release}` };
  const held = scope.wave === undefined ? inRelease : inRelease.filter((entry) => entry.wave === scope.wave);
  if (held.length === 0) return { missing: `no CR was ever planned into wave ${scope.wave} of release ${scope.release}` };
  return { crs: held.map((entry) => entry.cr) };
}
