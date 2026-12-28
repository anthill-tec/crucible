// The timeline's read of a stretch of time, driven the way the Timeline tab
// reads it, and the fixtures the timeline suites share: a board in process on
// a scratch store, whose own `crucible.toml` prices acme/flat (a dollar per
// million tokens), with a project, its orchestrator, and the board's clock set
// for every record.
//
// The wire, as the timeline suites pin it:
//
//   GET …/projects/<key>/timeline?since=<ms>&until=<ms>
//     The stretch [since, until), each end an instant in epoch milliseconds.
//     A point record is in it when its time is: `since` inclusive, `until`
//     exclusive, so two stretches side by side say each record once. A span
//     (a session, a cycle) is in it when any part of it is: it began before
//     `until` and had not ended by `since` (one ended exactly at `since`
//     belongs to the stretch before); one still running reaches now.
//     Refused 400 {ok: false, error}, as the project's other reads refuse: an
//     end missing, an end that is not an instant, `until` before `since`, or a
//     stretch longer than 31 days (31 days exactly is answered). An unknown
//     project answers 404 `unknown project: <key>`, a key that is no UUID 400,
//     as the other project reads do.
//
//   200 {ok: true, since, until, reach, lanes, sessions, runs, states, cycles,
//        merges, events, messages}, each list oldest first by its time:
//     reach     {first?, wholeSince: {runs?, telemetry?}}: the time of the
//               first record the board holds of the project, and, for each
//               kind retention evicts, the time since which it is whole
//               (after an eviction, the oldest one still held).
//     lanes     [{id, kind, role?, orchestrator?, spend}]: every lane a mark of
//               the stretch stands on. `id` is `role:<ROLE>` (kind `role`),
//               `orchestrator:<agentId>` (kind `orchestrator`), or `unknown`.
//               `spend` is the lane's sessions shown, read as the queue reads
//               a CR's (src/wave-budgets.ts): {sessions, costs, unpriced,
//               capUsd?, capped, uncapped, over}.
//     sessions  [{id, agentId, role, lane, startedAt, endedAt?, status, cr?,
//               cycleId?, dispatchedBy?, cap?, cost?, spend}]. `status` is
//               `running`, `done`, `abandoned` or `unknown`. `cost` is the
//               session's cost by the one rule (src/session-cost.ts), absent
//               when unknown. `spend` [{at, cost?}] is its kept spend reports
//               in the stretch, led by the last one before `since`, each
//               report's running total costed by the same rule.
//               An orchestrator's session (role ORCHESTRATOR or actor
//               orchestrator) stands on its own orchestrator lane.
//     runs      [{id, agentId, kind, at, outcome, lane, session?, cr?,
//               cycleId?}]: every kind of run (`test`, `compile`) at its
//               filed time; `outcome` `passed`, `failed` or `aborted` (a
//               compile with errors has failed). A run stands on the lane of
//               its agent's session that stood at its time (`session` its
//               id); else on its recorded role's lane; else on `unknown`.
//     states    [{session, lane, at, state}]: the reported state changes.
//     cycles    [{cycleId, planId, cr, kind, label, startedAt, endedAt?}]:
//               from its activation to its end.
//     merges    [{cr, planId, commit, at}]: a plan closed with a merge, at
//               its close.
//     events    [{id, type, reporter, lane, at, cr?, cycleId?}]: the
//               orchestrator's events, on the reporter's orchestrator lane.
//     messages  [{store, id, at, kind?, subject, from, recipients, lane}]:
//               the messages the project's metadata maps, at their `sentAt`
//               in epoch ms, on this project's orchestrator's lane; parties
//               as the messages read gives them.
//
//   GET …/projects/<key>/timeline/extent?cr= | ?release=&wave= | ?release=
//     200 {ok: true, scope, extent}: `extent` {first, last}, the first and
//     the last instant of the scope's CRs' records (their sessions, cycles,
//     runs, events and merges), or null when they have none. A CR the queue
//     does not hold, or a release or wave no CR was planned into, answers
//     404; `wave` without `release` is refused 400.
//
// The route reaches the records only through the timeline's data layer
// (`TimelineData`, src/timeline.ts), a board option a stand-in can take the
// place of (`V2Deps.timeline`). Every board here runs in process on a scratch
// store under the OS temp dir; nothing live is touched.
import { expect, setSystemTime } from "bun:test";
import type { Database } from "bun:sqlite";
import type { BoardHandle } from "../../src/server.ts";
import type { Store } from "../../src/store.ts";
import type { CompileReport } from "../../src/codecs/compile.ts";
import { ACTIVITY_PRICES } from "./activity-board.ts";
import { ORCH, bootBoard, seedProject, stopAll } from "./cr-declaration-board.ts";
import { send } from "./run-stream-harness.ts";
import { restoreServerLimitsFixture, serverConfigDir, writeRaw } from "./server-limits-fixture.ts";

export { ORCH };

/** 2026-09-02T09:00:00Z, the instant every timeline fixture is measured from. */
export const T0 = Date.UTC(2026, 8, 2, 9, 0, 0);

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** The longest stretch the read answers. */
export const MOST = 31 * DAY;

export interface Board {
  h: BoardHandle;
  key: string;
}

export interface Answer {
  status: number;
  body: Record<string, unknown>;
}

export interface CostWire {
  source: "board" | "harness";
  notional?: boolean;
  usd: number;
}

export interface LaneSpendWire {
  sessions: number;
  costs: CostWire[];
  unpriced: number;
  capUsd?: number;
  capped: CostWire[];
  uncapped: number;
  over: boolean;
}

export interface LaneWire {
  id: string;
  kind: "role" | "orchestrator" | "unknown";
  role?: string;
  orchestrator?: string;
  spend: LaneSpendWire;
}

export interface TimelineSessionWire {
  id: string;
  agentId: string;
  role: string;
  lane: string;
  startedAt: number;
  endedAt?: number;
  status: string;
  cr?: string;
  cycleId?: number;
  dispatchedBy?: string;
  cap?: { costUsd?: number; tokens?: number };
  cost?: CostWire;
  spend: Array<{ at: number; cost?: CostWire; [key: string]: unknown }>;
  [key: string]: unknown;
}

export interface TimelineRunWire {
  id: string;
  agentId: string;
  kind: string;
  at: number;
  outcome: string;
  lane: string;
  session?: string;
  cr?: string;
  cycleId?: number;
  [key: string]: unknown;
}

export interface TimelineWire {
  ok: boolean;
  since: number;
  until: number;
  reach: { first?: number; wholeSince: { runs?: number; telemetry?: number } };
  lanes: LaneWire[];
  sessions: TimelineSessionWire[];
  runs: TimelineRunWire[];
  states: Array<{ session: string; lane: string; at: number; state: string; [key: string]: unknown }>;
  cycles: Array<{
    cycleId: number;
    planId: number;
    cr: string;
    kind: string;
    label: string;
    startedAt: number;
    endedAt?: number;
    [key: string]: unknown;
  }>;
  merges: Array<{ cr: string; planId: number; commit: string; at: number; [key: string]: unknown }>;
  events: Array<{
    id: unknown;
    type: string;
    reporter: string;
    lane: string;
    at: number;
    cr?: string;
    cycleId?: number;
    [key: string]: unknown;
  }>;
  messages: Array<{
    store: string;
    id: number;
    at: number;
    subject: string;
    lane: string;
    from: Record<string, unknown>;
    recipients: Array<Record<string, unknown>>;
    [key: string]: unknown;
  }>;
}

/** The board's clock set to `ms`; answers `ms`. */
export function clock(ms: number): number {
  setSystemTime(new Date(ms));
  return ms;
}

/**
 * A board whose own file prices acme/flat (and holds `moreToml`, a limit
 * say), with a project, its orchestrator, and each release proposed; the
 * clock at T0.
 */
export async function timelineBoard(name: string, releases: string[] = ["9.1.0"], moreToml = ""): Promise<Board> {
  writeRaw(serverConfigDir(), `${ACTIVITY_PRICES}\n${moreToml}`);
  clock(T0);
  const h = bootBoard();
  const key = await seedProject(h, name, releases);
  return { h, key };
}

/** Every board stopped, scratch dirs removed, the clock and the environment restored. */
export function stopTimelineBoards(): void {
  stopAll();
  restoreServerLimitsFixture();
}

/** A GET whose answer is read as JSON when it is JSON, and kept as text when it is not. */
export async function getRaw(h: BoardHandle, path: string): Promise<Answer> {
  const res = await send(h, path);
  const text = await res.text();
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = { unparsed: text };
  }
  return { status: res.status, body };
}

/** The raw answer of the stretch read under `query`. */
export function timelineRaw(b: Board, query: string): Promise<Answer> {
  return getRaw(b.h, `/api/v2/projects/${b.key}/timeline?${query}`);
}

/** The stretch [since, until), which must answer 200. */
export async function timeline(b: Board, since: number, until: number): Promise<TimelineWire> {
  const answer = await timelineRaw(b, `since=${since}&until=${until}`);
  expect(answer.status, `timeline ${since}..${until}: ${JSON.stringify(answer.body)}`).toBe(200);
  expect(answer.body.ok).toBe(true);
  return answer.body as unknown as TimelineWire;
}

/** The raw answer of the extent read under `query`. */
export function extentRaw(b: Board, query: string): Promise<Answer> {
  return getRaw(b.h, `/api/v2/projects/${b.key}/timeline/extent?${query}`);
}

/** The lane of the read whose id is `id`, which it must carry. */
export function laneOf(read: TimelineWire, id: string): LaneWire {
  const lane = read.lanes.find((candidate) => candidate.id === id);
  expect(lane, `the read carries lane ${id}: ${JSON.stringify(read.lanes.map((l) => l.id))}`).toBeDefined();
  return lane!;
}

/** The session of the read whose id is `id`, which it must carry. */
export function sessionOf(read: TimelineWire, id: string): TimelineSessionWire {
  const session = read.sessions.find((candidate) => candidate.id === id);
  expect(session, `the read carries session ${id}: ${JSON.stringify(read.sessions.map((s) => s.id))}`).toBeDefined();
  return session!;
}

/** The run of the read whose id is `id`, which it must carry. */
export function runOf(read: TimelineWire, id: string): TimelineRunWire {
  const run = read.runs.find((candidate) => candidate.id === id);
  expect(run, `the read carries run ${id}: ${JSON.stringify(read.runs.map((r) => r.id))}`).toBeDefined();
  return run!;
}

export interface RunSpec {
  failed?: boolean;
  role?: string;
  cycleId?: number;
}

/** A test run filed by `agentId` at `ms` (passing unless said), through the store's ingest seam; answers its id. */
export function runAt(b: Board, agentId: string, ms: number, spec: RunSpec = {}): string {
  clock(ms);
  const failed = spec.failed === true ? 1 : 0;
  return b.h.store.recordTestEvent(
    b.key,
    agentId,
    {
      summary: { total: 1, passed: 1 - failed, failed, pending: 0, duration_ms: 5 },
      tree: [],
      raw: "runner output the timeline never shows",
    },
    {
      ...(spec.role !== undefined ? { role: spec.role as never } : {}),
      ...(spec.cycleId !== undefined ? { context: { cycleId: spec.cycleId } } : {}),
    },
  ).id;
}

/** Two type errors: a compile that has failed. */
export const FAILED_COMPILE: CompileReport = {
  format: "tsc",
  errorCount: 2,
  warningCount: 0,
  diagnostics: [
    { file: "src/a.ts", line: 1, col: 1, code: "TS2304", message: "Cannot find name 'x'.", level: "error" },
    { file: "src/b.ts", line: 2, col: 5, code: "TS2304", message: "Cannot find name 'y'.", level: "error" },
  ],
  raw: "src/a.ts(1,1): error TS2304\nsrc/b.ts(2,5): error TS2304",
};

/** A compile report filed by `agentId` at `ms`; answers its id. */
export function compileAt(b: Board, agentId: string, ms: number, cycleId?: number): string {
  clock(ms);
  return b.h.store.recordCompileEvent(b.key, agentId, FAILED_COMPILE, {
    ...(cycleId !== undefined ? { context: { cycleId } } : {}),
  }).id;
}

/** A run opened by `agentId` at `opened` and aborted at `ms`; answers its event's id. */
export function abortedRunAt(b: Board, agentId: string, opened: number, ms: number, cycleId?: number): string {
  clock(opened);
  const run = b.h.store.startRun(b.key, agentId, {
    tier: "unit",
    ...(cycleId !== undefined ? { context: { cycleId } } : {}),
  });
  clock(ms);
  const aborted = b.h.store.abortOpenRun(run.runId, "the agent was stopped", ms);
  if (aborted === null) throw new Error("fixture: the run was not aborted");
  return aborted.id;
}

/** PATCHes the project; must be accepted. */
export async function patchProject(b: Board, fields: Record<string, unknown>): Promise<void> {
  const res = await send(b.h, `/api/v2/projects/${b.key}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(fields),
  });
  expect(res.status, `project patch: ${await res.clone().text()}`).toBe(200);
}

// ── The statements a read runs ──────────────────────────────────────────────

/** One statement a read ran: its SQL and the values bound to it. */
export interface RanStatement {
  sql: string;
  args: unknown[];
}

const RUNNERS = new Set(["all", "get", "run", "values", "iterate"]);

/** The store's own connection. */
export function connectionOf(store: Store): Database {
  return (store as unknown as { db: Database }).db;
}

/**
 * Every statement run on `store`'s connection while `fn` runs, in order: each
 * call of a prepared statement's `all`, `get`, `run`, `values` or `iterate`,
 * through `query` or `prepare`. The connection is restored afterwards.
 */
export async function statementsOf(store: Store, fn: () => Promise<unknown>): Promise<RanStatement[]> {
  const db = connectionOf(store) as unknown as Record<string, unknown>;
  const ran: RanStatement[] = [];
  const originals = { query: db.query, prepare: db.prepare };
  const wrap = (original: unknown) =>
    function (this: unknown, sql: string, ...rest: unknown[]) {
      const prepared = (original as (...a: unknown[]) => object).call(db, sql, ...rest);
      return new Proxy(prepared, {
        get(target, prop, receiver) {
          const value = Reflect.get(target, prop, receiver);
          if (typeof value !== "function") return value;
          if (typeof prop === "string" && RUNNERS.has(prop)) {
            return (...args: unknown[]) => {
              ran.push({ sql: sql.replace(/\s+/g, " ").trim(), args });
              return (value as (...a: unknown[]) => unknown).apply(target, args);
            };
          }
          return (value as (...a: unknown[]) => unknown).bind(target);
        },
      });
    };
  db.query = wrap(originals.query);
  db.prepare = wrap(originals.prepare);
  try {
    await fn();
  } finally {
    db.query = originals.query;
    db.prepare = originals.prepare;
  }
  return ran;
}

/** The planner's steps for one statement, as `EXPLAIN QUERY PLAN` gives them. */
export function planOf(store: Store, statement: RanStatement): string[] {
  const db = connectionOf(store);
  const explain = db.prepare(`EXPLAIN QUERY PLAN ${statement.sql}`) as unknown as {
    all: (...args: unknown[]) => Array<{ detail: string }>;
  };
  const rows = explain.all(...statement.args);
  return rows.map((row) => row.detail);
}

/** The tables of the board's records: none is ever read whole. */
export const RECORD_TABLES = [
  "projects",
  "agents",
  "events",
  "runs",
  "plans",
  "plan_cycles",
  "queue_entries",
  "milestones",
  "agent_sessions",
  "session_telemetry",
  "orchestrator_events",
  "sandesh_messages",
  "sandesh_message_projects",
  "run_compiles",
] as const;

/** The steps of `plan` that read one of the record tables whole. */
export function wholeTableReads(plan: readonly string[]): string[] {
  return plan.filter((step) => {
    const scanned = /^SCAN (\w+)/.exec(step);
    return scanned !== null && (RECORD_TABLES as readonly string[]).includes(scanned[1]!);
  });
}
