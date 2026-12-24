// The session routes, driven the way a dispatcher drives them, and the
// fixtures the session suites share: a project, a plan with one ACTIVE cycle,
// and the reads.
//
// The wire, as the session suites pin it:
//   POST /api/v2/sessions/start  {projectKey, agentId, role, actor?, harness?,
//        provider?, model?, effort?, billing?, cap?, startedAt?, cycleId?, cr?,
//        spend?}                                  → 201 {ok, changed, session}
//   POST /api/v2/sessions/spend  {projectKey, session | agentId, spend}
//                                                 → 200 {ok, changed, session}
//   POST /api/v2/sessions/state  {projectKey, session | agentId, state, message?}
//                                                 → 200 {ok, changed, session}
//   POST /api/v2/sessions/end    {projectKey, session | agentId, endedAt?,
//        endState, verdict?, acsMet?, spend?}     → 200 {ok, changed, session}
//   GET  /api/v2/projects/<key>/sessions?cycleId=&cr=&agentId=
//                                                 → 200 {ok, sessions, totalCount}
//   GET  /api/v2/projects/<key>/sessions/<sessionId> → 200 {ok, session}, the
//        session with its `telemetry`, newest first; the list carries none.
//
// Every board here runs in process (`bootInProcess`, no socket).
import { expect } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { getJson, postJson, send } from "./run-stream-harness.ts";
import type { Answer } from "./run-stream-harness.ts";

/** Token counts by category, as a harness reports them. */
export interface TokenCounts {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheCreation?: number;
  thinking?: number;
}

/** Spend so far: running totals. */
export interface Spend {
  tokens?: TokenCounts;
  /** The context loaded at the session's start, apart from the work's own tokens. */
  contextTokens?: number;
  /** A cost the harness reports itself, in US dollars. */
  costUsd?: number;
}

/** One session as the read answers it. */
export interface SessionWire {
  id: string;
  agentId: string;
  role: string;
  actor?: string;
  harness?: string;
  provider?: string;
  model?: string;
  effort?: string;
  billing?: string;
  /** The provider plan its start named. */
  plan?: string;
  cap?: { costUsd?: number; tokens?: number };
  startedAt?: number;
  endedAt?: number;
  endState?: string;
  verdict?: string;
  acsMet?: number;
  spend?: Spend;
  attribution: { scope: string; cycleId?: number; cr?: string };
  /** The latest state reported, with its message and when it came. */
  latestState?: { state: string; message?: string; at: number };
  /** How the session reads now: `open`, `abandoned` (silent, no end stored) or `ended`. */
  status?: string;
  /** When its last sign of life came: its own reports, or its agent's activity. */
  lastSeen?: number;
  /** Its state and spend reports, newest first; on the read by id only. */
  telemetry?: TelemetryEntry[];
  [key: string]: unknown;
}

/** One state or spend report, as the read by id gives it. */
export type TelemetryEntry =
  | { kind: "state"; state: string; message?: string; at: number }
  | { kind: "spend"; spend: Spend; at: number };

/** A project added straight to the store (no caller is needed to add one). */
export function addProject(handle: BoardHandle, name = "session-subject"): string {
  const key = crypto.randomUUID();
  handle.store.addProject({ key, name, type: "backend", sutRoot: `/tmp/${name}` });
  return key;
}

/** A plan for `cr` with one cycle, filed and activated through the store. */
export function activeCycle(handle: BoardHandle, key: string, cr: string): { planId: number; cycleId: number } {
  const plan = handle.store.filePlan(key, { cr, cycles: [{ label: "solo", kind: "red-green" }] });
  if ("error" in plan) throw new Error(`fixture: filePlan refused: ${plan.error}`);
  const cycleId = plan.cycles[0]!.id;
  const moved = handle.store.transitionCycle(key, plan.planId, cycleId, "active");
  if ("error" in moved) throw new Error(`fixture: cycle -> active refused: ${moved.error}`);
  return { planId: plan.planId, cycleId };
}

/** A plan for `cr` with one cycle, filed and left PENDING. */
export function pendingCycle(handle: BoardHandle, key: string, cr: string): { planId: number; cycleId: number } {
  const plan = handle.store.filePlan(key, { cr, cycles: [{ label: "solo", kind: "red-green" }] });
  if ("error" in plan) throw new Error(`fixture: filePlan refused: ${plan.error}`);
  return { planId: plan.planId, cycleId: plan.cycles[0]!.id };
}

export function startSession(handle: BoardHandle, body: Record<string, unknown>): Promise<Answer> {
  return postJson(handle, "/api/v2/sessions/start", body);
}

export function reportSpend(handle: BoardHandle, body: Record<string, unknown>): Promise<Answer> {
  return postJson(handle, "/api/v2/sessions/spend", body);
}

export function reportState(handle: BoardHandle, body: Record<string, unknown>): Promise<Answer> {
  return postJson(handle, "/api/v2/sessions/state", body);
}

/** Set the project's liveness window (`t1_ms` stale, `t2_ms` tombstone, `t3_ms` prune). */
export async function setLiveness(
  handle: BoardHandle,
  key: string,
  window: { t1_ms: number; t2_ms: number; t3_ms: number },
): Promise<void> {
  const res = await send(handle, `/api/v2/projects/${key}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ liveness: window }),
  });
  expect(res.status, `liveness: ${await res.clone().text()}`).toBe(200);
}

export function endSession(handle: BoardHandle, body: Record<string, unknown>): Promise<Answer> {
  return postJson(handle, "/api/v2/sessions/end", body);
}

/** Start a session that must be accepted; answers its id. */
export async function startedSession(handle: BoardHandle, body: Record<string, unknown>): Promise<string> {
  const res = await startSession(handle, body);
  expect(res.status, `session start: ${JSON.stringify(res.body)}`).toBe(201);
  expect(res.body.ok).toBe(true);
  const id = res.body.session;
  expect(typeof id).toBe("string");
  expect((id as string).length).toBeGreaterThan(0);
  return id as string;
}

/** The project's sessions under `query` (e.g. `cycleId=3&agentId=x`). */
export async function listSessions(handle: BoardHandle, key: string, query = ""): Promise<SessionWire[]> {
  const body = await getJson(handle, `/api/v2/projects/${key}/sessions${query === "" ? "" : `?${query}`}`);
  expect(body.ok).toBe(true);
  const sessions = body.sessions as SessionWire[];
  expect(Array.isArray(sessions)).toBe(true);
  expect(body.totalCount).toBe(sessions.length);
  return sessions;
}

/** One session by its id, answered 200. */
export async function readSession(handle: BoardHandle, key: string, sessionId: string): Promise<SessionWire> {
  const body = await getJson(handle, `/api/v2/projects/${key}/sessions/${encodeURIComponent(sessionId)}`);
  expect(body.ok).toBe(true);
  return body.session as SessionWire;
}

/** The status of the by-id read, whatever it is. */
export async function readSessionStatus(handle: BoardHandle, key: string, sessionId: string): Promise<number> {
  const res = await send(handle, `/api/v2/projects/${key}/sessions/${encodeURIComponent(sessionId)}`);
  return res.status;
}

/** A live agent row as `GET /api/v2/agents` lists it, or undefined. */
export async function liveAgent(
  handle: BoardHandle,
  key: string,
  agentId: string,
): Promise<Record<string, unknown> | undefined> {
  const body = await getJson(handle, `/api/v2/agents?project=${key}`);
  return (body.agents as Array<Record<string, unknown>>).find((agent) => agent.agentId === agentId);
}

/** The error text of a refusal, lower-cased. */
export function errorOf(answer: Answer): string {
  return String(answer.body.error ?? "").toLowerCase();
}
