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
import type { Database } from "bun:sqlite";
import { AGENT_ROLES } from "./types.ts";
import type { AgentRole } from "./types.ts";

/** The kinds of actor a session runs as. */
export const SESSION_ACTORS = ["agent", "orchestrator"] as const;
export type SessionActor = (typeof SESSION_ACTORS)[number];

/** How a session's model use is paid for. */
export const SESSION_BILLING = ["plan", "pay-per-token"] as const;
export type SessionBilling = (typeof SESSION_BILLING)[number];

/** How a session ended, as reported. */
export const SESSION_END_STATES = ["done", "abandoned", "unknown"] as const;
export type SessionEndState = (typeof SESSION_END_STATES)[number];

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
  attribution: SessionAttribution;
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
}

/** An end's facts, validated. */
export interface SessionEnd {
  endedAt?: number;
  endState: SessionEndState;
  verdict?: string;
  acsMet?: number;
  spend?: SessionSpend;
}

/** The filters the sessions read combines. */
export interface SessionFilter {
  cycleId?: number;
  cr?: string;
  agentId?: string;
}

/** A parse that either holds its value or names the field it refused. */
export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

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
      cost_usd REAL
    );

    CREATE INDEX IF NOT EXISTS idx_agent_sessions_project_started
      ON agent_sessions (project_key, started_at);

    CREATE INDEX IF NOT EXISTS idx_agent_sessions_project_agent
      ON agent_sessions (project_key, agent_id);
  `);
}

// ── Parsing ─────────────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

function got(value: unknown): string {
  return value === undefined ? "nothing" : JSON.stringify(value);
}

/** The spend's token categories: the wire name and the column it is held in. */
const TOKEN_CATEGORIES = [
  { name: "input", column: "tokens_input" },
  { name: "output", column: "tokens_output" },
  { name: "cacheRead", column: "tokens_cache_read" },
  { name: "cacheCreation", column: "tokens_cache_creation" },
  { name: "thinking", column: "tokens_thinking" },
] as const;

/** A spend report's running totals, every given figure checked; `field` names it in a refusal. */
export function parseSpend(raw: unknown, field = "spend"): Parsed<SessionSpend> {
  if (!isRecord(raw)) return { ok: false, error: `${field} must be an object of running totals (got ${got(raw)})` };
  const spend: SessionSpend = {};
  if (raw.tokens !== undefined) {
    if (!isRecord(raw.tokens)) {
      return { ok: false, error: `${field}.tokens must be an object of token counts (got ${got(raw.tokens)})` };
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

/** An optional non-empty string field. */
function optionalText(body: Record<string, unknown>, field: string): Parsed<string | undefined> {
  const value = body[field];
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== "string" || value.length === 0) {
    return { ok: false, error: `${field} must be a non-empty string (got ${got(value)})` };
  }
  return { ok: true, value };
}

/** An optional instant in epoch milliseconds. */
function optionalInstant(body: Record<string, unknown>, field: string): Parsed<number | undefined> {
  const value = body[field];
  if (value === undefined) return { ok: true, value: undefined };
  if (!isCount(value)) {
    return { ok: false, error: `${field} must be an instant in epoch milliseconds (got ${got(value)})` };
  }
  return { ok: true, value };
}

/** A start's body, every given fact checked before anything is stored. */
export function parseSessionStart(body: Record<string, unknown>): Parsed<SessionStart> {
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
  if (body.cycleId !== undefined) {
    if (typeof body.cycleId !== "number" || !Number.isInteger(body.cycleId)) {
      return { ok: false, error: `cycleId must be an integer cycle id (got ${got(body.cycleId)})` };
    }
    start.cycleId = body.cycleId;
  }
  if (body.spend !== undefined) {
    const spend = parseSpend(body.spend);
    if (!spend.ok) return spend;
    start.spend = spend.value;
  }
  return { ok: true, value: start };
}

/** An end's body, every given fact checked before anything is stored. */
export function parseSessionEnd(body: Record<string, unknown>): Parsed<SessionEnd> {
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

// ── SQL ─────────────────────────────────────────────────────────────────

interface SessionRow {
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

function present<K extends string, V>(key: K, value: V | null): { [P in K]?: V } {
  return (value === null ? {} : { [key]: value }) as { [P in K]?: V };
}

function attributionOf(row: SessionRow): SessionAttribution {
  if (row.cycle_id !== null && row.cr !== null) return { scope: "cycle", cycleId: row.cycle_id, cr: row.cr };
  if (row.cr !== null) return { scope: "cr", cr: row.cr };
  return { scope: "project" };
}

function sessionOf(row: SessionRow): AgentSession {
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
  };
}

function rowById(db: Database, projectKey: string, sessionId: string): SessionRow | null {
  return db
    .query<SessionRow, [string, string]>(`SELECT * FROM agent_sessions WHERE project_key = ? AND id = ?`)
    .get(projectKey, sessionId);
}

/** One session of the project by its id, or null. */
export function sessionById(db: Database, projectKey: string, sessionId: string): AgentSession | null {
  const row = rowById(db, projectKey, sessionId);
  return row === null ? null : sessionOf(row);
}

/** The id of the agent's open session in the project (the newest, should there be more), or null. */
export function openSessionIdOf(db: Database, projectKey: string, agentId: string): string | null {
  return (
    db
      .query<{ id: string }, [string, string]>(
        `SELECT id FROM agent_sessions WHERE project_key = ? AND agent_id = ? AND end_state IS NULL
          ORDER BY started_at DESC, rowid DESC LIMIT 1`,
      )
      .get(projectKey, agentId)?.id ?? null
  );
}

/** The project's sessions under `filter`, newest start first. */
export function listSessions(db: Database, projectKey: string, filter: SessionFilter): AgentSession[] {
  // A filter not given binds NULL, which its own term reads as "any".
  const cycleId = filter.cycleId ?? null;
  const cr = filter.cr ?? null;
  const agentId = filter.agentId ?? null;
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
    .map(sessionOf);
}

/**
 * Store a new session; an earlier session the agent still holds open is ended
 * as `unknown` at the new one's start. `cr` is the attribution's CR: the
 * cycle's plan's when a cycle is given. Answers the new session's id.
 */
export function insertSession(
  db: Database,
  projectKey: string,
  start: SessionStart & { startedAt: number },
): string {
  db.query(
    `UPDATE agent_sessions SET end_state = 'unknown', ended_at = ?
      WHERE project_key = ? AND agent_id = ? AND end_state IS NULL`,
  ).run(start.startedAt, projectKey, start.agentId);
  const id = `ses-${crypto.randomUUID()}`;
  db.query(
    `INSERT INTO agent_sessions (id, project_key, agent_id, role, actor, harness, provider, model, effort,
       billing, cap_cost_usd, cap_tokens, started_at, cycle_id, cr)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
  );
  if (start.spend !== undefined) writeSpend(db, projectKey, id, start.spend);
  return id;
}

/**
 * Write a spend report's running totals onto the session: each given category
 * replaces its last value, a category left out keeps it. Answers whether any
 * figure moved; false too when the session is not the project's.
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
       cost_usd = COALESCE(?, cost_usd)
     WHERE project_key = ? AND id = ?`,
  ).run(
    spend.tokens?.input ?? null,
    spend.tokens?.output ?? null,
    spend.tokens?.cacheRead ?? null,
    spend.tokens?.cacheCreation ?? null,
    spend.tokens?.thinking ?? null,
    spend.contextTokens ?? null,
    spend.costUsd ?? null,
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

/** Remove every session of the project: its deletion, and nothing else, does. */
export function deleteProjectSessions(db: Database, projectKey: string): void {
  db.query(`DELETE FROM agent_sessions WHERE project_key = ?`).run(projectKey);
}
