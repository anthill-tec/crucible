// An agent's session: one record per dispatch, from its start to its end, kept
// apart from the live `agents` row its reports keep fresh. The table, the
// shapes a report must have, and the SQL live here; `Store` (src/store.ts)
// owns the connection and the transactions, and calls these inside them.
//
// - `agent_sessions`: one row per session. Every fact a caller may leave out
//   is a nullable column, and NULL reads as absent, never as 0 or "".
// - The spend is held as its latest running totals, one column per category,
//   so a later report that leaves a category out keeps its last value.
// - A session is a record: retention never reaches this table; only the
//   project's deletion removes its rows.
// - `session_telemetry`: each state and spend report, kept with its time.
//   Telemetry, not a record: past the project's `telemetry_retention` its
//   oldest reports go, while the session keeps its latest state and totals.
//   `session_telemetry_counts` holds how many each project has.
// - A session's status is read, never stored: `ended` once an end is stored,
//   else `abandoned` once its last sign of life is the project's tombstone
//   time old, else `open`. An orchestrator's session is never abandoned.
import type { Database } from "bun:sqlite";
import { got, isCount, optionalInstant, optionalInteger, optionalText, optionalWords, present, unknownField } from "./report-fields.ts";
import type { Parsed } from "./report-fields.ts";
import type { DerivedCost } from "./prices.ts";
import type { CostedSession } from "./session-cost.ts";
import type { ActivitySession } from "./activity.ts";
import { AGENT_ROLES } from "./types.ts";
import type { AgentRole, CycleKind } from "./types.ts";

export type { Parsed } from "./report-fields.ts";

/** The kinds of actor a session runs as. */
export const SESSION_ACTORS = ["agent", "orchestrator"] as const;
export type SessionActor = (typeof SESSION_ACTORS)[number];

/** How a session's model use is paid for. */
export const SESSION_BILLING = ["plan", "pay-per-token"] as const;
export type SessionBilling = (typeof SESSION_BILLING)[number];

/** How a session ended, as reported. */
export const SESSION_END_STATES = ["done", "abandoned", "unknown"] as const;
export type SessionEndState = (typeof SESSION_END_STATES)[number];

/** The states a session reports as it works; `done` is a state, not an end. */
export const SESSION_STATES = ["working", "blocked", "done"] as const;
export type SessionState = (typeof SESSION_STATES)[number];

/** How a session reads now. */
export type SessionStatus = "open" | "abandoned" | "ended";

/** A state report, validated. */
export interface SessionStateReport {
  state: SessionState;
  message?: string;
}

/** The latest state a session reported, and when it came. */
export interface LatestState extends SessionStateReport {
  at: number;
}

/** One state or spend report, as reported, with when it came. */
export type TelemetryEntry =
  | { kind: "state"; state: SessionState; message?: string; at: number }
  | { kind: "spend"; spend: SessionSpend; at: number };

/** What a session's status is read against: the clock, and its project's tombstone time. */
export interface StatusReading {
  now: number;
  tombstoneAfterMs: number;
}

/** Token counts by category, as a harness reports them. */
export interface SessionTokens {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheCreation?: number;
  thinking?: number;
}

/** A session's spend so far: running totals. */
export interface SessionSpend {
  tokens?: SessionTokens;
  /** The context loaded at the session's start, apart from the work's own tokens. */
  contextTokens?: number;
  /** A cost the harness reports itself, in US dollars. */
  costUsd?: number;
}

/** The cap the session's role runs under. */
export interface SessionCap {
  costUsd?: number;
  tokens?: number;
}

/** What a session's work is counted against. */
export type SessionAttribution =
  | { scope: "cycle"; cycleId: number; cr: string }
  | { scope: "cr"; cr: string }
  | { scope: "project" };

/** One session as the read answers it; a fact never given is absent. */
export interface AgentSession {
  id: string;
  agentId: string;
  role: AgentRole;
  actor?: SessionActor;
  harness?: string;
  provider?: string;
  model?: string;
  effort?: string;
  billing?: SessionBilling;
  cap?: SessionCap;
  startedAt: number;
  endedAt?: number;
  endState?: SessionEndState;
  verdict?: string;
  acsMet?: number;
  spend?: SessionSpend;
  /** Its cost, derived when it is read from its tokens through the price table; absent when unknown. */
  derivedCost?: DerivedCost;
  attribution: SessionAttribution;
  /** Who dispatched it, as its start named them; absent when the start named none. */
  dispatchedBy?: string;
  /** The provider plan it uses, as its start named it; absent when the start named none. */
  plan?: string;
  latestState?: LatestState;
  status: SessionStatus;
  /** When its last sign of life came: its own reports, or its agent's activity. */
  lastSeen: number;
  /** Its newest state and spend reports, newest first; on the read of one session only. */
  telemetry?: TelemetryEntry[];
  /** How many reports it holds in all; on the read of one session only. */
  telemetryCount?: number;
  /** The cursor its older reports are read in pages from; present only while older ones remain. */
  telemetryNext?: string;
}

/** A start's facts, validated; the attribution is resolved by the route. */
export interface SessionStart {
  agentId: string;
  role: AgentRole;
  actor?: SessionActor;
  harness?: string;
  provider?: string;
  model?: string;
  effort?: string;
  billing?: SessionBilling;
  cap?: SessionCap;
  startedAt?: number;
  cycleId?: number;
  cr?: string;
  spend?: SessionSpend;
  dispatchedBy?: string;
  plan?: string;
}

/** An end's facts, validated. */
export interface SessionEnd {
  endedAt?: number;
  endState: SessionEndState;
  verdict?: string;
  acsMet?: number;
  spend?: SessionSpend;
}

/**
 * The filters the sessions read combines, and the selections whose union it
 * answers when any is given: the newest session of each agent in `newestOf`,
 * every session of each cycle in `ofCycle`, and every session naming a CR in
 * `ofCr` and no cycle.
 */
export interface SessionFilter {
  cycleId?: number;
  cr?: string;
  agentId?: string;
  newestOf?: readonly string[];
  ofCycle?: readonly number[];
  ofCr?: readonly string[];
}

/**
 * The columns a session's state and last sign of life are held in: in the
 * table's current shape, and added where a store's table lacks them.
 * `last_seen` is written on every insert, so only an upgraded row starts NULL.
 */
export const SESSION_STATE_COLUMNS = [
  { column: "latest_state", definition: "latest_state TEXT", ddl: "ALTER TABLE agent_sessions ADD COLUMN latest_state TEXT" },
  {
    column: "latest_message",
    definition: "latest_message TEXT",
    ddl: "ALTER TABLE agent_sessions ADD COLUMN latest_message TEXT",
  },
  {
    column: "latest_state_at",
    definition: "latest_state_at INTEGER",
    ddl: "ALTER TABLE agent_sessions ADD COLUMN latest_state_at INTEGER",
  },
  { column: "last_seen", definition: "last_seen INTEGER", ddl: "ALTER TABLE agent_sessions ADD COLUMN last_seen INTEGER" },
] as const;

/** Add the state columns a store's session table lacks; existing rows read NULL. */
export function addSessionStateColumns(db: Database, present: ReadonlySet<string>): void {
  for (const { column, ddl } of SESSION_STATE_COLUMNS) {
    if (!present.has(column)) db.exec(ddl);
  }
}

/**
 * The telemetry table in its current shape (the migration step and the base
 * pass alike). A report's spend is held as reported, as JSON; its id orders
 * the reports, oldest first, for the read and for the cap.
 */
export function createSessionTelemetryTable(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS session_telemetry (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_key TEXT NOT NULL,
      session_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      state TEXT,
      message TEXT,
      spend_json TEXT,
      at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_session_telemetry_project
      ON session_telemetry (project_key, id);

    CREATE INDEX IF NOT EXISTS idx_session_telemetry_session
      ON session_telemetry (session_id, id);
  `);
  createTelemetryCountsTable(db);
}

/**
 * How many reports each project's telemetry holds, kept as reports come and
 * go, so a report at the cap finds how many to evict without counting them.
 */
export function createTelemetryCountsTable(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS session_telemetry_counts (
      project_key TEXT PRIMARY KEY,
      held INTEGER NOT NULL
    );
  `);
}

/** Count each project's telemetry afresh: a store whose counts were never kept gains them. */
export function countHeldTelemetry(db: Database): void {
  db.exec(`
    INSERT OR REPLACE INTO session_telemetry_counts (project_key, held)
      SELECT project_key, COUNT(*) FROM session_telemetry GROUP BY project_key;
  `);
}

/**
 * An agent's open sessions, found by its sign of life on every heartbeat and
 * ingest: indexed apart from its ended ones, so their number costs nothing.
 */
export function createOpenSessionsIndex(db: Database): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_agent_sessions_open_agent
      ON agent_sessions (project_key, agent_id) WHERE end_state IS NULL;
  `);
}

/**
 * The column holding the plan a session's end belongs to, added where a
 * store's table lacks it; existing rows read NULL until filled.
 */
export const SESSION_PLAN_DDL = "ALTER TABLE agent_sessions ADD COLUMN plan_id INTEGER";

/**
 * The column holding who dispatched a session, as its start named them, added
 * where a store's table lacks it; a session started before it reads none.
 */
export const SESSION_DISPATCHER_DDL = "ALTER TABLE agent_sessions ADD COLUMN dispatched_by TEXT";

/**
 * The columns holding the provider plan a session's start named, and when its
 * spend totals last moved on the board's clock, added where a store's table
 * lacks them. A quota report weighs only the sessions whose spend moved since
 * the plan's last report, found by `createSpendMovedIndex`.
 */
export const SESSION_QUOTA_COLUMNS = [
  { column: "provider_plan", ddl: "ALTER TABLE agent_sessions ADD COLUMN provider_plan TEXT" },
  { column: "spend_moved_at", ddl: "ALTER TABLE agent_sessions ADD COLUMN spend_moved_at INTEGER" },
] as const;

/** The sessions whose spend moved, by provider and when: a quota report seeks them alone. */
export function createSpendMovedIndex(db: Database): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_agent_sessions_spend_moved
      ON agent_sessions (provider, spend_moved_at) WHERE spend_moved_at IS NOT NULL;
  `);
}

/**
 * The ended VERIFY sessions that reported a count of criteria met, by CR, the
 * plan each belongs to, and end time: each plan's latest count is read from
 * them alone, never from every session the project had. A read seeking it
 * repeats its predicate verbatim (`Store.crFacts`).
 */
export function createVerifyCountsIndex(db: Database): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_agent_sessions_verify_counts
      ON agent_sessions (project_key, cr, plan_id, ended_at, acs_met)
      WHERE role = 'VERIFY' AND acs_met IS NOT NULL AND ended_at IS NOT NULL AND cr IS NOT NULL;
  `);
}

/**
 * The sessions a page selects, each found by a seek, whatever the project
 * holds: an agent's newest by its start, and a cycle's, or a CR's that name no
 * cycle (NULL `cycle_id`), by their attribution.
 */
export function createSessionSelectionIndexes(db: Database): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_agent_sessions_agent_started
      ON agent_sessions (project_key, agent_id, started_at);

    CREATE INDEX IF NOT EXISTS idx_agent_sessions_attribution
      ON agent_sessions (project_key, cycle_id, cr);
  `);
}

/** A CR's sessions, every one of them, found by a seek, whatever else the project holds. */
export function createSessionCrIndex(db: Database): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_agent_sessions_project_cr
      ON agent_sessions (project_key, cr);
  `);
}

/** The index `createSessionCrIndex` makes. */
export const SESSION_CR_INDEX = "idx_agent_sessions_project_cr";

/**
 * The sessions that ended after an instant, and those still open (a NULL
 * `ended_at`), found by a seek: a stretch of time reads the sessions that
 * reach into it from before it by this, whatever the project held earlier.
 */
export function createSessionEndedIndex(db: Database): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_agent_sessions_project_ended
      ON agent_sessions (project_key, ended_at);
  `);
}

/** The index `createSessionEndedIndex` makes. */
export const SESSION_ENDED_INDEX = "idx_agent_sessions_project_ended";

/** The indexes `createSessionSelectionIndexes` makes. */
export const SESSION_SELECTION_INDEXES = ["idx_agent_sessions_agent_started", "idx_agent_sessions_attribution"] as const;

/** Create the session table in its current shape (the migration step and the base pass alike). */
export function createAgentSessionsTable(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_sessions (
      id TEXT PRIMARY KEY,
      project_key TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      role TEXT NOT NULL,
      actor TEXT,
      harness TEXT,
      provider TEXT,
      model TEXT,
      effort TEXT,
      billing TEXT,
      cap_cost_usd REAL,
      cap_tokens INTEGER,
      started_at INTEGER NOT NULL,
      -- The attribution: a cycle and the CR its plan is for; else a CR alone;
      -- else neither, meaning the project.
      cycle_id INTEGER,
      cr TEXT,
      -- The plan the session's end belongs to, set as its end is recorded:
      -- its cycle's plan; else its CR's open plan, else the CR's latest; else
      -- none.
      plan_id INTEGER,
      ended_at INTEGER,
      end_state TEXT,
      verdict TEXT,
      acs_met INTEGER,
      -- The latest running totals, one column per category.
      tokens_input INTEGER,
      tokens_output INTEGER,
      tokens_cache_read INTEGER,
      tokens_cache_creation INTEGER,
      tokens_thinking INTEGER,
      context_tokens INTEGER,
      cost_usd REAL,
      -- The latest state reported, and the last sign of life.
      ${SESSION_STATE_COLUMNS.map(({ definition }) => definition).join(",\n      ")},
      -- Who dispatched the session, as its start named them.
      dispatched_by TEXT,
      -- The provider plan its start named, and when its spend last moved.
      provider_plan TEXT,
      spend_moved_at INTEGER
    );

    CREATE INDEX IF NOT EXISTS idx_agent_sessions_project_started
      ON agent_sessions (project_key, started_at);

    CREATE INDEX IF NOT EXISTS idx_agent_sessions_project_agent
      ON agent_sessions (project_key, agent_id);
  `);
  createOpenSessionsIndex(db);
  createVerifyCountsIndex(db);
  createSpendMovedIndex(db);
  createSessionSelectionIndexes(db);
  createSessionCrIndex(db);
  createSessionEndedIndex(db);
}

// ── Parsing ─────────────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

/** The spend's token categories: the wire name and the column it is held in. */
const TOKEN_CATEGORIES = [
  { name: "input", column: "tokens_input" },
  { name: "output", column: "tokens_output" },
  { name: "cacheRead", column: "tokens_cache_read" },
  { name: "cacheCreation", column: "tokens_cache_creation" },
  { name: "thinking", column: "tokens_thinking" },
] as const;

/** The fields each report has, below the project and the session it names. */
const REPORT_FIELDS = {
  start: ["projectKey", "agentId", "role", "actor", "harness", "provider", "model", "effort", "billing", "cap", "startedAt", "cycleId", "cr", "spend", "dispatchedBy", "plan"],
  state: ["projectKey", "agentId", "session", "state", "message"],
  spend: ["projectKey", "agentId", "session", "spend"],
  end: ["projectKey", "agentId", "session", "endState", "endedAt", "verdict", "acsMet", "spend"],
} as const;

const SPEND_FIELDS = ["tokens", "contextTokens", "costUsd"] as const;
const CAP_FIELDS = ["costUsd", "tokens"] as const;

/**
 * A spend report's running totals, every given figure checked; `field` names
 * it in a refusal. A field a spend does not have is refused, and so is a
 * spend, or a token count, that gives no figure at all: it reports nothing.
 */
function parseSpend(raw: unknown, field = "spend"): Parsed<SessionSpend> {
  if (!isRecord(raw)) return { ok: false, error: `${field} must be an object of running totals (got ${got(raw)})` };
  const extra = unknownField(raw, SPEND_FIELDS, `${field}.`, `a spend`);
  if (extra !== null) return extra;
  if (Object.keys(raw).length === 0) {
    return { ok: false, error: `${field} gives no figure, so reports nothing: give tokens, contextTokens or costUsd` };
  }
  const spend: SessionSpend = {};
  if (raw.tokens !== undefined) {
    if (!isRecord(raw.tokens)) {
      return { ok: false, error: `${field}.tokens must be an object of token counts (got ${got(raw.tokens)})` };
    }
    const categories = TOKEN_CATEGORIES.map(({ name }) => name);
    const unknownCategory = unknownField(raw.tokens, categories, `${field}.tokens.`, "a token count");
    if (unknownCategory !== null) return unknownCategory;
    if (Object.keys(raw.tokens).length === 0) {
      return {
        ok: false,
        error: `${field}.tokens gives no category, so reports nothing: give ${categories.join(", ")}, or leave tokens out`,
      };
    }
    const tokens: SessionTokens = {};
    for (const { name } of TOKEN_CATEGORIES) {
      const value = raw.tokens[name];
      if (value === undefined) continue;
      if (!isCount(value)) {
        return { ok: false, error: `${field}.tokens.${name} must be a whole number of tokens, 0 or more (got ${got(value)})` };
      }
      tokens[name] = value;
    }
    spend.tokens = tokens;
  }
  if (raw.contextTokens !== undefined) {
    if (!isCount(raw.contextTokens)) {
      return {
        ok: false,
        error: `${field}.contextTokens must be a whole number of tokens, 0 or more (got ${got(raw.contextTokens)})`,
      };
    }
    spend.contextTokens = raw.contextTokens;
  }
  if (raw.costUsd !== undefined) {
    if (!isAmount(raw.costUsd)) {
      return { ok: false, error: `${field}.costUsd must be an amount in US dollars, 0 or more (got ${got(raw.costUsd)})` };
    }
    spend.costUsd = raw.costUsd;
  }
  return { ok: true, value: spend };
}

function parseCap(raw: unknown): Parsed<SessionCap> {
  if (!isRecord(raw)) return { ok: false, error: `cap must be an object {costUsd?, tokens?} (got ${got(raw)})` };
  const extra = unknownField(raw, CAP_FIELDS, "cap.", "a cap");
  if (extra !== null) return extra;
  const cap: SessionCap = {};
  if (raw.costUsd !== undefined) {
    if (!isAmount(raw.costUsd)) {
      return { ok: false, error: `cap.costUsd must be an amount in US dollars, 0 or more (got ${got(raw.costUsd)})` };
    }
    cap.costUsd = raw.costUsd;
  }
  if (raw.tokens !== undefined) {
    if (!isCount(raw.tokens)) {
      return { ok: false, error: `cap.tokens must be a whole number of tokens, 0 or more (got ${got(raw.tokens)})` };
    }
    cap.tokens = raw.tokens;
  }
  return { ok: true, value: cap };
}

/** A start's body, every given fact checked before anything is stored. */
export function parseSessionStart(body: Record<string, unknown>): Parsed<SessionStart> {
  const extra = unknownField(body, REPORT_FIELDS.start, "", "a session start");
  if (extra !== null) return extra;
  const agentId = body.agentId;
  if (typeof agentId !== "string" || agentId.length === 0) {
    return { ok: false, error: "agentId is required — the agent the session is started for" };
  }
  if (!oneOf(body.role, AGENT_ROLES)) {
    return { ok: false, error: `role is required and must be one of ${AGENT_ROLES.join(" | ")} (got ${got(body.role)})` };
  }
  const start: SessionStart = { agentId, role: body.role };
  if (body.actor !== undefined) {
    if (!oneOf(body.actor, SESSION_ACTORS)) {
      return { ok: false, error: `actor must be one of ${SESSION_ACTORS.join(" | ")} (got ${got(body.actor)})` };
    }
    start.actor = body.actor;
  }
  for (const field of ["harness", "provider", "model", "effort", "cr"] as const) {
    const parsed = optionalText(body, field);
    if (!parsed.ok) return parsed;
    if (parsed.value !== undefined) start[field] = parsed.value;
  }
  if (body.billing !== undefined) {
    if (!oneOf(body.billing, SESSION_BILLING)) {
      return { ok: false, error: `billing must be one of ${SESSION_BILLING.join(" | ")} (got ${got(body.billing)})` };
    }
    start.billing = body.billing;
  }
  if (body.cap !== undefined) {
    const cap = parseCap(body.cap);
    if (!cap.ok) return cap;
    start.cap = cap.value;
  }
  const startedAt = optionalInstant(body, "startedAt");
  if (!startedAt.ok) return startedAt;
  if (startedAt.value !== undefined) start.startedAt = startedAt.value;
  const cycleId = optionalInteger(body, "cycleId", "cycle id");
  if (!cycleId.ok) return cycleId;
  if (cycleId.value !== undefined) start.cycleId = cycleId.value;
  const dispatchedBy = optionalWords(body, "dispatchedBy");
  if (!dispatchedBy.ok) return dispatchedBy;
  if (dispatchedBy.value !== undefined) start.dispatchedBy = dispatchedBy.value;
  const plan = optionalWords(body, "plan");
  if (!plan.ok) return plan;
  if (plan.value !== undefined) start.plan = plan.value;
  if (body.spend !== undefined) {
    const spend = parseSpend(body.spend);
    if (!spend.ok) return spend;
    start.spend = spend.value;
  }
  return { ok: true, value: start };
}

/** An end's body, every given fact checked before anything is stored. */
export function parseSessionEnd(body: Record<string, unknown>): Parsed<SessionEnd> {
  const extra = unknownField(body, REPORT_FIELDS.end, "", "a session end");
  if (extra !== null) return extra;
  if (!oneOf(body.endState, SESSION_END_STATES)) {
    return {
      ok: false,
      error: `endState is required and must be one of ${SESSION_END_STATES.join(" | ")} (got ${got(body.endState)})`,
    };
  }
  const end: SessionEnd = { endState: body.endState };
  const endedAt = optionalInstant(body, "endedAt");
  if (!endedAt.ok) return endedAt;
  if (endedAt.value !== undefined) end.endedAt = endedAt.value;
  if (body.verdict !== undefined) {
    if (typeof body.verdict !== "string") {
      return { ok: false, error: `verdict must be a string, in any words (got ${got(body.verdict)})` };
    }
    end.verdict = body.verdict;
  }
  if (body.acsMet !== undefined) {
    if (!isCount(body.acsMet)) {
      return { ok: false, error: `acsMet must be a whole number of acceptance criteria, 0 or more (got ${got(body.acsMet)})` };
    }
    end.acsMet = body.acsMet;
  }
  if (body.spend !== undefined) {
    const spend = parseSpend(body.spend);
    if (!spend.ok) return spend;
    end.spend = spend.value;
  }
  return { ok: true, value: end };
}

/** A spend report's body: its spend, checked before anything is stored. */
export function parseSessionSpend(body: Record<string, unknown>): Parsed<SessionSpend> {
  const extra = unknownField(body, REPORT_FIELDS.spend, "", "a session spend report");
  if (extra !== null) return extra;
  return parseSpend(body.spend);
}

/** A state report's body, checked before anything is stored. */
export function parseSessionState(body: Record<string, unknown>): Parsed<SessionStateReport> {
  const extra = unknownField(body, REPORT_FIELDS.state, "", "a session state report");
  if (extra !== null) return extra;
  if (!oneOf(body.state, SESSION_STATES)) {
    return {
      ok: false,
      error: `state is required and must be one of ${SESSION_STATES.join(" | ")} (got ${got(body.state)})`,
    };
  }
  const report: SessionStateReport = { state: body.state };
  const message = optionalText(body, "message");
  if (!message.ok) return message;
  if (message.value !== undefined) report.message = message.value;
  return { ok: true, value: report };
}

// ── SQL ─────────────────────────────────────────────────────────────────

/** One session's row as stored. */
export interface SessionRow {
  id: string;
  project_key: string;
  agent_id: string;
  role: string;
  actor: string | null;
  harness: string | null;
  provider: string | null;
  model: string | null;
  effort: string | null;
  billing: string | null;
  cap_cost_usd: number | null;
  cap_tokens: number | null;
  started_at: number;
  cycle_id: number | null;
  cr: string | null;
  ended_at: number | null;
  end_state: string | null;
  verdict: string | null;
  acs_met: number | null;
  tokens_input: number | null;
  tokens_output: number | null;
  tokens_cache_read: number | null;
  tokens_cache_creation: number | null;
  tokens_thinking: number | null;
  context_tokens: number | null;
  cost_usd: number | null;
  latest_state: string | null;
  latest_message: string | null;
  latest_state_at: number | null;
  last_seen: number | null;
  dispatched_by: string | null;
  provider_plan: string | null;
}

/** One state or spend report's row as stored. */
export interface TelemetryRow {
  id: number;
  kind: string;
  state: string | null;
  message: string | null;
  spend_json: string | null;
  at: number;
}

/** The spend columns a report may write, each with how its value is read from a spend. */
const SPEND_COLUMNS: ReadonlyArray<{ column: keyof SessionRow; of: (spend: SessionSpend) => number | undefined }> = [
  ...TOKEN_CATEGORIES.map(({ name, column }) => ({
    column: column as keyof SessionRow,
    of: (spend: SessionSpend): number | undefined => spend.tokens?.[name],
  })),
  { column: "context_tokens", of: (spend) => spend.contextTokens },
  { column: "cost_usd", of: (spend) => spend.costUsd },
];

function attributionOf(row: SessionRow): SessionAttribution {
  if (row.cycle_id !== null && row.cr !== null) return { scope: "cycle", cycleId: row.cycle_id, cr: row.cr };
  if (row.cr !== null) return { scope: "cr", cr: row.cr };
  return { scope: "project" };
}

/** When the session's last sign of life came; a row upgraded with none reads its start. */
function lastSeenOf(row: SessionRow): number {
  return row.last_seen ?? row.started_at;
}

/**
 * Who is an orchestrator: one by its role or by its actor kind. The one rule
 * for both a session (never abandoned for silence) and an agent's row (quiet,
 * never lost, while it holds an open orchestrator's session).
 */
export function isOrchestrators(of: { role?: string | null; actor?: string | null }): boolean {
  return of.role === "ORCHESTRATOR" || of.actor === "orchestrator";
}

/**
 * Whether an agent is an orchestrator holding an open session: it holds one,
 * and its row's role or one of those sessions makes it an orchestrator.
 * `holding` is its entry in `openSessionHolders`, absent when it holds none.
 */
export function holdsAsOrchestrator(
  agentRole: string | null | undefined,
  holding: OpenSessionHolding | undefined,
): boolean {
  return holding !== undefined && (isOrchestrators({ role: agentRole }) || holding.orchestrators);
}

function statusOf(row: SessionRow, reading: StatusReading): SessionStatus {
  if (row.end_state !== null) return "ended";
  if (isOrchestrators(row)) return "open";
  return reading.now - lastSeenOf(row) >= reading.tombstoneAfterMs ? "abandoned" : "open";
}

function latestStateOf(row: SessionRow): LatestState | null {
  if (row.latest_state === null || row.latest_state_at === null) return null;
  return {
    state: row.latest_state as SessionState,
    ...present("message", row.latest_message),
    at: row.latest_state_at,
  };
}

/** Every column of a `SessionRow`, as a select list names them. */
export const SESSION_ROW_COLUMNS = [
  "id",
  "project_key",
  "agent_id",
  "role",
  "actor",
  "harness",
  "provider",
  "model",
  "effort",
  "billing",
  "cap_cost_usd",
  "cap_tokens",
  "started_at",
  "cycle_id",
  "cr",
  "ended_at",
  "end_state",
  "verdict",
  "acs_met",
  "tokens_input",
  "tokens_output",
  "tokens_cache_read",
  "tokens_cache_creation",
  "tokens_thinking",
  "context_tokens",
  "cost_usd",
  "latest_state",
  "latest_message",
  "latest_state_at",
  "last_seen",
  "dispatched_by",
  "provider_plan",
] as const satisfies ReadonlyArray<keyof SessionRow>;

/** A stored session as the reads answer it, its status read against `reading`. */
export function sessionOf(row: SessionRow, reading: StatusReading): AgentSession {
  const tokens: SessionTokens = {};
  for (const { name, column } of TOKEN_CATEGORIES) {
    const value = row[column];
    if (value !== null) tokens[name] = value;
  }
  const spend: SessionSpend = {
    ...(Object.keys(tokens).length > 0 ? { tokens } : {}),
    ...present("contextTokens", row.context_tokens),
    ...present("costUsd", row.cost_usd),
  };
  const cap: SessionCap = { ...present("costUsd", row.cap_cost_usd), ...present("tokens", row.cap_tokens) };
  return {
    id: row.id,
    agentId: row.agent_id,
    role: row.role as AgentRole,
    ...present("actor", row.actor as SessionActor | null),
    ...present("harness", row.harness),
    ...present("provider", row.provider),
    ...present("model", row.model),
    ...present("effort", row.effort),
    ...present("billing", row.billing as SessionBilling | null),
    ...(Object.keys(cap).length > 0 ? { cap } : {}),
    startedAt: row.started_at,
    ...present("endedAt", row.ended_at),
    ...present("endState", row.end_state as SessionEndState | null),
    ...present("verdict", row.verdict),
    ...present("acsMet", row.acs_met),
    ...(Object.keys(spend).length > 0 ? { spend } : {}),
    attribution: attributionOf(row),
    ...present("dispatchedBy", row.dispatched_by),
    ...present("plan", row.provider_plan),
    ...present("latestState", latestStateOf(row)),
    status: statusOf(row, reading),
    lastSeen: lastSeenOf(row),
  };
}

/** A stored report as the reads answer it. */
export function telemetryEntryOf(row: TelemetryRow): TelemetryEntry {
  if (row.kind === "spend") {
    return { kind: "spend", spend: JSON.parse(row.spend_json ?? "{}") as SessionSpend, at: row.at };
  }
  return { kind: "state", state: row.state as SessionState, ...present("message", row.message), at: row.at };
}

/** How many of its newest reports one session's read gives; the older ones are read in pages. */
export const SESSION_TELEMETRY_READ = 100;

/** One page of a session's state and spend reports, and how many it holds in all. */
export interface TelemetryPage {
  telemetry: TelemetryEntry[];
  totalCount: number;
  /** The cursor the next, older page is read from; absent on the last page. */
  next?: string;
}

/**
 * The session's reports still kept, older than the cursor `before` (the
 * newest when it is null), at most `limit`, newest first. A cursor is a
 * report's place in the table, so reports arriving between pages are never
 * met again, and none is skipped.
 */
export function telemetryPage(
  db: Database,
  projectKey: string,
  sessionId: string,
  page: { before: number | null; limit: number },
): TelemetryPage {
  const columns = `SELECT id, kind, state, message, spend_json, at FROM session_telemetry`;
  // One row past the page says whether an older page follows.
  const rows =
    page.before === null
      ? db
          .query<TelemetryRow, [string, string, number]>(
            `${columns} WHERE project_key = ? AND session_id = ? ORDER BY id DESC LIMIT ?`,
          )
          .all(projectKey, sessionId, page.limit + 1)
      : db
          .query<TelemetryRow, [string, string, number, number]>(
            `${columns} WHERE project_key = ? AND session_id = ? AND id < ? ORDER BY id DESC LIMIT ?`,
          )
          .all(projectKey, sessionId, page.before, page.limit + 1);
  const kept = rows.slice(0, page.limit);
  const totalCount = db
    .query<{ n: number }, [string, string]>(
      `SELECT COUNT(*) AS n FROM session_telemetry WHERE project_key = ? AND session_id = ?`,
    )
    .get(projectKey, sessionId)!.n;
  return {
    telemetry: kept.map(telemetryEntryOf),
    totalCount,
    ...(rows.length > page.limit ? { next: String(kept[kept.length - 1]!.id) } : {}),
  };
}

function rowById(db: Database, projectKey: string, sessionId: string): SessionRow | null {
  return db
    .query<SessionRow, [string, string]>(`SELECT * FROM agent_sessions WHERE project_key = ? AND id = ?`)
    .get(projectKey, sessionId);
}

/** One session of the project by its id, with its telemetry, or null. */
export function sessionById(
  db: Database,
  projectKey: string,
  sessionId: string,
  reading: StatusReading,
): AgentSession | null {
  const row = rowById(db, projectKey, sessionId);
  if (row === null) return null;
  const newest = telemetryPage(db, projectKey, sessionId, { before: null, limit: SESSION_TELEMETRY_READ });
  return {
    ...sessionOf(row, reading),
    telemetry: newest.telemetry,
    telemetryCount: newest.totalCount,
    ...(newest.next !== undefined ? { telemetryNext: newest.next } : {}),
  };
}

/** The agent the project's session `sessionId` is for, and whether it has ended; null when the project holds no such session. */
export function sessionHolder(
  db: Database,
  projectKey: string,
  sessionId: string,
): { agentId: string; ended: boolean; startedAt: number } | null {
  const row = rowById(db, projectKey, sessionId);
  return row === null ? null : { agentId: row.agent_id, ended: row.end_state !== null, startedAt: row.started_at };
}

/** The id of the agent's open session in the project (the newest, should there be more), or null. */
export function openSessionIdOf(db: Database, projectKey: string, agentId: string): string | null {
  return (
    db
      .query<{ id: string }, [string, string]>(
        // `+started_at` keeps the sort off the start index, so the agent's open
        // sessions are found by their own index, whatever the project holds.
        `SELECT id FROM agent_sessions WHERE project_key = ? AND agent_id = ? AND end_state IS NULL
          ORDER BY +started_at DESC, rowid DESC LIMIT 1`,
      )
      .get(projectKey, agentId)?.id ?? null
  );
}

/** What an agent's open sessions say of it: whether one of them is an orchestrator's. */
export interface OpenSessionHolding {
  orchestrators: boolean;
}

type HolderRow = { project_key: string; agent_id: string; role: string; actor: string | null };

/**
 * Every agent holding an open session, in the project or across all, or the
 * one agent named, read in one query: each keyed `<projectKey>\u0000<agentId>`.
 */
export function openSessionHolders(
  db: Database,
  projectKey?: string,
  agentId?: string,
): Map<string, OpenSessionHolding> {
  const select = `SELECT DISTINCT project_key, agent_id, role, actor FROM agent_sessions WHERE end_state IS NULL`;
  const rows =
    projectKey === undefined
      ? db.query<HolderRow, []>(select).all()
      : agentId === undefined
        ? db.query<HolderRow, [string]>(`${select} AND project_key = ?`).all(projectKey)
        : db
            .query<HolderRow, [string, string]>(`${select} AND project_key = ? AND agent_id = ?`)
            .all(projectKey, agentId);
  const holders = new Map<string, OpenSessionHolding>();
  for (const row of rows) {
    const key = `${row.project_key}\u0000${row.agent_id}`;
    holders.set(key, { orchestrators: isOrchestrators(row) || holders.get(key)?.orchestrators === true });
  }
  return holders;
}

/** The project's sessions under `filter`, newest start first. */
export function listSessions(
  db: Database,
  projectKey: string,
  filter: SessionFilter,
  reading: StatusReading,
): AgentSession[] {
  // A filter not given binds NULL, which its own term reads as "any".
  const cycleId = filter.cycleId ?? null;
  const cr = filter.cr ?? null;
  const agentId = filter.agentId ?? null;
  const newestOf = filter.newestOf ?? [];
  const ofCycle = filter.ofCycle ?? [];
  const ofCr = filter.ofCr ?? [];
  if (newestOf.length + ofCycle.length + ofCr.length > 0) {
    return selectedSessions(db, projectKey, { newestOf, ofCycle, ofCr }, { cycleId, cr, agentId }).map((row) =>
      sessionOf(row, reading),
    );
  }
  return db
    .query<SessionRow, [string, number | null, number | null, string | null, string | null, string | null, string | null]>(
      `SELECT * FROM agent_sessions
        WHERE project_key = ?
          AND (? IS NULL OR cycle_id = ?)
          AND (? IS NULL OR cr = ?)
          AND (? IS NULL OR agent_id = ?)
        ORDER BY started_at DESC, rowid DESC`,
    )
    .all(projectKey, cycleId, cycleId, cr, cr, agentId, agentId)
    .map((row) => sessionOf(row, reading));
}

/**
 * The union of the selections, each session once, under the plain filters,
 * newest start first. Each selection is a seek on its own index
 * (`createSessionSelectionIndexes`), so the read costs what it answers.
 */
function selectedSessions(
  db: Database,
  projectKey: string,
  selections: { newestOf: readonly string[]; ofCycle: readonly number[]; ofCr: readonly string[] },
  plain: { cycleId: number | null; cr: string | null; agentId: string | null },
): SessionRow[] {
  return db
    .query<SessionRow, [string, string, string, string, number | null, string | null, string | null]>(
      `SELECT * FROM agent_sessions
        WHERE rowid IN (
                SELECT (SELECT s.rowid FROM agent_sessions AS s
                         WHERE s.project_key = ?1 AND s.agent_id = a.value
                         ORDER BY s.started_at DESC, s.rowid DESC LIMIT 1)
                  FROM json_each(?2) AS a
                UNION
                SELECT rowid FROM agent_sessions
                 WHERE project_key = ?1 AND cycle_id IN (SELECT value FROM json_each(?3))
                UNION
                SELECT rowid FROM agent_sessions
                 WHERE project_key = ?1 AND cycle_id IS NULL AND cr IN (SELECT value FROM json_each(?4)))
          AND (?5 IS NULL OR cycle_id = ?5)
          AND (?6 IS NULL OR cr = ?6)
          AND (?7 IS NULL OR agent_id = ?7)
        ORDER BY started_at DESC, rowid DESC`,
    )
    .all(
      projectKey,
      JSON.stringify(selections.newestOf),
      JSON.stringify(selections.ofCycle),
      JSON.stringify(selections.ofCr),
      plain.cycleId,
      plain.cr,
      plain.agentId,
    );
}

/** What a session's cost and cap are read from, with the CR it belongs to. */
export interface SessionCostFacts extends CostedSession {
  cr: string;
  /** Its dollar cap; absent when it has none. */
  capUsd?: number;
}

/** Every session of the project that names a CR, as what its cost and cap are read from: one statement. */
export function sessionCostFacts(db: Database, projectKey: string): SessionCostFacts[] {
  type Row = Pick<
    SessionRow,
    "provider" | "model" | "billing" | "cap_cost_usd" | "cost_usd" | (typeof TOKEN_CATEGORIES)[number]["column"]
  > & {
    cr: string;
  };
  return db
    .query<Row, [string]>(
      `SELECT cr, provider, model, billing, cap_cost_usd, cost_usd, tokens_input, tokens_output, tokens_cache_read,
              tokens_cache_creation, tokens_thinking
         FROM agent_sessions
        WHERE project_key = ? AND cr IS NOT NULL`,
    )
    .all(projectKey)
    .map((row) => {
      const tokens: SessionTokens = {};
      for (const { name, column } of TOKEN_CATEGORIES) {
        const value = row[column];
        if (value !== null) tokens[name] = value;
      }
      return {
        cr: row.cr,
        ...present("provider", row.provider),
        ...present("model", row.model),
        ...present("billing", row.billing as SessionBilling | null),
        ...(Object.keys(tokens).length > 0 || row.cost_usd !== null
          ? { spend: { ...(Object.keys(tokens).length > 0 ? { tokens } : {}), ...present("costUsd", row.cost_usd) } }
          : {}),
        ...present("capUsd", row.cap_cost_usd),
      };
    });
}

/**
 * Every session of the CRs named, as what its spend, cost and attribution are
 * read from, with its cycle's kind (absent outside any cycle): one statement,
 * seeking each CR's sessions alone.
 */
export function sessionActivityFacts(db: Database, projectKey: string, crs: readonly string[]): ActivitySession[] {
  type Row = Pick<
    SessionRow,
    | "role"
    | "harness"
    | "provider"
    | "model"
    | "billing"
    | "context_tokens"
    | "cost_usd"
    | (typeof TOKEN_CATEGORIES)[number]["column"]
  > & { cr: string; cycle_kind: string | null };
  return db
    .query<Row, [string, string]>(
      `SELECT s.cr, s.role, s.harness, s.provider, s.model, s.billing, s.context_tokens, s.cost_usd,
              s.tokens_input, s.tokens_output, s.tokens_cache_read, s.tokens_cache_creation, s.tokens_thinking,
              c.kind AS cycle_kind
         FROM agent_sessions s
         LEFT JOIN plan_cycles c ON c.project_key = s.project_key AND c.cycle_id = s.cycle_id
        WHERE s.project_key = ? AND s.cr IN (SELECT value FROM json_each(?))`,
    )
    .all(projectKey, JSON.stringify(crs))
    .map((row) => {
      const tokens: SessionTokens = {};
      for (const { name, column } of TOKEN_CATEGORIES) {
        const value = row[column];
        if (value !== null) tokens[name] = value;
      }
      const spend = {
        ...(Object.keys(tokens).length > 0 ? { tokens } : {}),
        ...present("contextTokens", row.context_tokens),
        ...present("costUsd", row.cost_usd),
      };
      return {
        cr: row.cr,
        role: row.role,
        ...present("harness", row.harness),
        ...present("provider", row.provider),
        ...present("model", row.model),
        ...present("billing", row.billing as SessionBilling | null),
        ...(Object.keys(spend).length > 0 ? { spend } : {}),
        ...present("cycleKind", row.cycle_kind as CycleKind | null),
      };
    });
}

/**
 * End the agent's open sessions as each reads at `reading.now`, before a new
 * start at `startedAt`. None ends before its own start: an end time earlier
 * than that is raised to it.
 */
function endEarlierOpen(
  db: Database,
  projectKey: string,
  agentId: string,
  startedAt: number,
  reading: StatusReading,
): void {
  const earlier = db
    .query<SessionRow, [string, string]>(
      `SELECT * FROM agent_sessions WHERE project_key = ? AND agent_id = ? AND end_state IS NULL`,
    )
    .all(projectKey, agentId);
  for (const row of earlier) {
    const abandoned = statusOf(row, reading) === "abandoned";
    db.query(`UPDATE agent_sessions SET end_state = ?, ended_at = ? WHERE project_key = ? AND id = ?`).run(
      abandoned ? "abandoned" : "unknown",
      Math.max(abandoned ? lastSeenOf(row) : startedAt, row.started_at),
      projectKey,
      row.id,
    );
  }
}

/**
 * Store a new session. An earlier session the agent still holds open ends as
 * it reads at `reading.now`: as `abandoned` at its last sign of life when it
 * reads so, else as `unknown` at the new one's start. `cr` is the
 * attribution's CR: the cycle's plan's when a cycle is given. Answers the new
 * session's id.
 */
export function insertSession(
  db: Database,
  projectKey: string,
  start: SessionStart & { startedAt: number },
  reading: StatusReading,
): string {
  endEarlierOpen(db, projectKey, start.agentId, start.startedAt, reading);
  const id = `ses-${crypto.randomUUID()}`;
  db.query(
    `INSERT INTO agent_sessions (id, project_key, agent_id, role, actor, harness, provider, model, effort,
       billing, cap_cost_usd, cap_tokens, started_at, cycle_id, cr, last_seen, dispatched_by, provider_plan)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    projectKey,
    start.agentId,
    start.role,
    start.actor ?? null,
    start.harness ?? null,
    start.provider ?? null,
    start.model ?? null,
    start.effort ?? null,
    start.billing ?? null,
    start.cap?.costUsd ?? null,
    start.cap?.tokens ?? null,
    start.startedAt,
    start.cycleId ?? null,
    start.cr ?? null,
    start.startedAt,
    start.dispatchedBy ?? null,
    start.plan ?? null,
  );
  if (start.spend !== undefined) writeSpend(db, projectKey, id, start.spend);
  return id;
}

/**
 * Write a spend report's running totals onto the session: each given category
 * replaces its last value, a category left out keeps it, and the board's clock
 * marks when they moved. Answers whether any figure moved; false too when the
 * session is not the project's.
 */
export function writeSpend(db: Database, projectKey: string, sessionId: string, spend: SessionSpend): boolean {
  const row = rowById(db, projectKey, sessionId);
  if (row === null) return false;
  const moved = SPEND_COLUMNS.some(({ column, of }) => {
    const value = of(spend);
    return value !== undefined && row[column] !== value;
  });
  if (!moved) return false;
  // A category left out binds NULL, and COALESCE keeps its last value.
  db.query(
    `UPDATE agent_sessions SET
       tokens_input = COALESCE(?, tokens_input),
       tokens_output = COALESCE(?, tokens_output),
       tokens_cache_read = COALESCE(?, tokens_cache_read),
       tokens_cache_creation = COALESCE(?, tokens_cache_creation),
       tokens_thinking = COALESCE(?, tokens_thinking),
       context_tokens = COALESCE(?, context_tokens),
       cost_usd = COALESCE(?, cost_usd),
       spend_moved_at = ?
     WHERE project_key = ? AND id = ?`,
  ).run(
    spend.tokens?.input ?? null,
    spend.tokens?.output ?? null,
    spend.tokens?.cacheRead ?? null,
    spend.tokens?.cacheCreation ?? null,
    spend.tokens?.thinking ?? null,
    spend.contextTokens ?? null,
    spend.costUsd ?? null,
    Date.now(),
    projectKey,
    sessionId,
  );
  return true;
}

/** The outcome of an end: stored, a repeat of the stored end, or another end refused. */
export type EndOutcome = { kind: "ended" } | { kind: "same" } | { kind: "differs"; fields: string[] };

/**
 * End the session with `end`, `endedAt` already resolved. A session already
 * ended keeps its end: the same facts change nothing, other facts are
 * refused, naming the facts that differ. The end's spend is the caller's to
 * write, as a spend report.
 */
export function writeEnd(
  db: Database,
  projectKey: string,
  sessionId: string,
  end: SessionEnd & { endedAt: number },
  given: { endedAt: boolean },
): EndOutcome {
  const row = rowById(db, projectKey, sessionId);
  if (row === null) throw new Error(`session ${sessionId} is not held by project ${projectKey}`);
  if (row.end_state !== null) {
    const fields = [
      ...(given.endedAt && row.ended_at !== end.endedAt ? ["endedAt"] : []),
      ...(row.end_state !== end.endState ? ["endState"] : []),
      ...(end.verdict !== undefined && row.verdict !== end.verdict ? ["verdict"] : []),
      ...(end.acsMet !== undefined && row.acs_met !== end.acsMet ? ["acsMet"] : []),
    ];
    return fields.length === 0 ? { kind: "same" } : { kind: "differs", fields };
  }
  db.query(
    `UPDATE agent_sessions SET ended_at = ?, end_state = ?, verdict = ?, acs_met = ?
      WHERE project_key = ? AND id = ?`,
  ).run(end.endedAt, end.endState, end.verdict ?? null, end.acsMet ?? null, projectKey, sessionId);
  return { kind: "ended" };
}

/**
 * Write a state report onto the session as its latest state, at `at`. Answers
 * whether the state or its message moved: a repeat changes nothing, and keeps
 * the time the state first came.
 */
export function writeState(
  db: Database,
  projectKey: string,
  sessionId: string,
  report: SessionStateReport,
  at: number,
): boolean {
  const row = rowById(db, projectKey, sessionId);
  if (row === null) return false;
  if (row.latest_state === report.state && row.latest_message === (report.message ?? null)) return false;
  db.query(
    `UPDATE agent_sessions SET latest_state = ?, latest_message = ?, latest_state_at = ?
      WHERE project_key = ? AND id = ?`,
  ).run(report.state, report.message ?? null, at, projectKey, sessionId);
  return true;
}

/**
 * Keep one state or spend report as the session's telemetry, then evict the
 * project's oldest reports past `cap`. Only this table and its counts are
 * reached: no event, run or session row is counted or removed.
 */
export function recordTelemetry(
  db: Database,
  projectKey: string,
  sessionId: string,
  entry: TelemetryEntry,
  cap: number,
): void {
  db.query(
    `INSERT INTO session_telemetry (project_key, session_id, kind, state, message, spend_json, at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    projectKey,
    sessionId,
    entry.kind,
    entry.kind === "state" ? entry.state : null,
    entry.kind === "state" ? (entry.message ?? null) : null,
    entry.kind === "spend" ? JSON.stringify(entry.spend) : null,
    entry.at,
  );
  const held = db
    .query<{ held: number }, [string]>(
      `INSERT INTO session_telemetry_counts (project_key, held) VALUES (?, 1)
         ON CONFLICT (project_key) DO UPDATE SET held = held + 1
       RETURNING held`,
    )
    .get(projectKey)!.held;
  if (held <= cap) return;
  // The newest `cap` stay: the oldest past them go, found from the oldest end,
  // so a report at the cap reads only what it evicts.
  const evicted = db
    .query(
      `DELETE FROM session_telemetry WHERE id IN (
         SELECT id FROM session_telemetry WHERE project_key = ? ORDER BY id ASC LIMIT ?)`,
    )
    .run(projectKey, held - cap).changes;
  db.query(`UPDATE session_telemetry_counts SET held = held - ? WHERE project_key = ?`).run(evicted, projectKey);
}

/**
 * The agent's sign of life reaches its open sessions: one indexed update,
 * run wherever the agent's own row is touched.
 */
export function seeOpenSessions(db: Database, projectKey: string, agentId: string, at: number): void {
  db.query(
    `UPDATE agent_sessions SET last_seen = ? WHERE project_key = ? AND agent_id = ? AND end_state IS NULL`,
  ).run(at, projectKey, agentId);
}

/** A session's own report is its sign of life, its agent's row standing or not. */
export function seeSession(db: Database, projectKey: string, sessionId: string, at: number): void {
  db.query(`UPDATE agent_sessions SET last_seen = ? WHERE project_key = ? AND id = ?`).run(at, projectKey, sessionId);
}

/** Remove every session of the project and its telemetry: its deletion, and nothing else, does. */
export function deleteProjectSessions(db: Database, projectKey: string): void {
  db.query(`DELETE FROM session_telemetry WHERE project_key = ?`).run(projectKey);
  db.query(`DELETE FROM session_telemetry_counts WHERE project_key = ?`).run(projectKey);
  db.query(`DELETE FROM agent_sessions WHERE project_key = ?`).run(projectKey);
}
