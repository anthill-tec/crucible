// The timeline's route reaches the board's records only through its small
// data layer (`TimelineData`, src/timeline.ts): an interface whose answers are
// awaited, taking and giving the board's own types, with no database handle,
// row or SQL crossing it. SQLite is its one implementation today, and another
// database may stand in for it later without a change to the route:
//
//   - a stand-in holding no database serves the route unchanged, and the
//     route asks it for exactly the stretch it was asked for;
//   - the layer's statements are standard SQL: none uses what only SQLite has
//     (hidden row numbers, its JSON functions, pragmas, loose typing, numbered
//     or named parameters, its own conflict and date forms);
//   - they find the records by time and by index, never reading a record
//     table whole, in a number of statements that does not grow with the
//     records, and they read no stored output or text the timeline does not
//     show. A pre-merge gate's outcome is held only in its own milestone's
//     payload, so a statement may name `payload` when it reads `milestones`
//     and nothing else, and only its pre-merge gates; no other table's
//     payload is read, and a gate's payload reaches the answer no further
//     than its outcome.
//
// The statements judged are the ones the SQLite layer runs on the board's
// connection while the route answers, read as they run. Every board runs in
// process on a scratch store; the clock is set for every record.
import { afterEach, describe, expect, test } from "bun:test";
import type { AgentSession } from "../../src/agent-sessions.ts";
import type { OrchestratorEvent } from "../../src/interactions.ts";
import type { Store } from "../../src/store.ts";
import type { TimelineData, TimelineReach, TimelineRecords } from "../../src/timeline.ts";
import type { Project, RunEvent } from "../../src/types.ts";
import { handleV2, type V2Deps } from "../../src/v2.ts";
import { ACTIVITY_PRICES, M, billed, mergedPlan, planned } from "../helpers/activity-board.ts";
import { endSession, reportSpend, reportState, startedSession } from "../helpers/agent-sessions.ts";
import { filePlanOf, moveCycle } from "../helpers/cr-declaration-board.ts";
import { recordedEvent } from "../helpers/orchestrator-events.ts";
import { postJson } from "../helpers/run-stream-harness.ts";
import { filedMessage, sandeshMetadata, sandeshRecord, sentAtOf } from "../helpers/sandesh-messages.ts";
import { restoreServerLimitsFixture, serverConfigDir, writeRaw } from "../helpers/server-limits-fixture.ts";
import {
  MINUTE,
  ORCH,
  T0,
  clock,
  compileAt,
  connectionOf,
  extentRaw,
  planOf,
  runAt,
  statementsOf,
  stopTimelineBoards,
  timeline,
  timelineBoard,
  wholeTableReads,
} from "../helpers/timeline-board.ts";
import type { Board, RanStatement, TimelineWire } from "../helpers/timeline-board.ts";

afterEach(() => {
  stopTimelineBoards();
  restoreServerLimitsFixture();
});

/** `n` minutes after T0. */
function m(n: number): number {
  return T0 + n * MINUTE;
}

describe("a stand-in for the data layer serves the timeline's route unchanged", () => {
  const KEY = "5e1d0000-0000-4000-8000-00000000057a";

  /** A store the route must never reach: any use of it throws, naming what was reached. */
  function unreachableStore(): Store {
    return new Proxy(
      {},
      {
        get(_target, prop) {
          throw new Error(`the timeline's route reached the store itself: ${String(prop)}`);
        },
      },
    ) as unknown as Store;
  }

  /** A stand-in holding no database: the board's own types, answered awaited; every call it gets is logged. */
  function standIn(calls: unknown[][]): TimelineData {
    const project: Project = {
      key: KEY,
      name: "stand-in",
      type: "backend",
      sutRoot: "/tmp/stand-in",
      createdAt: T0,
    };
    const session: AgentSession = {
      id: "ses-stand-1",
      agentId: "red-stand",
      role: "RED",
      provider: "acme",
      model: "flat",
      billing: "pay-per-token",
      startedAt: m(10),
      spend: { tokens: { input: 2 * M, output: 0 } },
      attribution: { scope: "cr", cr: "CR-STAND" },
      status: "open",
      lastSeen: m(20),
    };
    const run: RunEvent = {
      id: "evt-stand-1",
      projectKey: KEY,
      agentId: "red-stand",
      kind: "test",
      tier: "unit",
      timestamp: m(15),
      summary: { total: 1, passed: 0, failed: 1, pending: 0, duration_ms: 3 },
    };
    const event: OrchestratorEvent = {
      id: 41,
      type: "ruling-asked",
      reporter: "orch-stand",
      text: "a ruling asked",
      at: m(25),
      cr: "CR-STAND",
    };
    const records: TimelineRecords = {
      sessions: [session],
      telemetry: [
        { session: session.id, entry: { kind: "spend", spend: { tokens: { input: M, output: 0 } }, at: m(12) } },
        { session: session.id, entry: { kind: "state", state: "blocked", at: m(14) } },
      ],
      runs: [run],
      cycles: [],
      merges: [],
      events: [event],
      messages: [],
    };
    const reach: TimelineReach = { first: m(1), wholeSince: {} };
    return {
      project: async (projectKey: string) => {
        calls.push(["project", projectKey]);
        return projectKey === KEY ? project : null;
      },
      records: async (projectKey: string, window: { since: number; until: number }) => {
        calls.push(["records", projectKey, window]);
        return records;
      },
      reach: async (projectKey: string) => {
        calls.push(["reach", projectKey]);
        return reach;
      },
      extent: async (projectKey: string, crs: readonly string[]) => {
        calls.push(["extent", projectKey, crs]);
        throw new Error("the stretch read asked for an extent");
      },
      queue: async (projectKey: string) => {
        calls.push(["queue", projectKey]);
        throw new Error("the stretch read asked for the queue");
      },
    };
  }

  test("the route answers the stretch from the stand-in's records alone, and asks it for exactly the stretch it was asked", async () => {
    writeRaw(serverConfigDir(), ACTIVITY_PRICES);
    const calls: unknown[][] = [];
    const deps: V2Deps & { timeline: TimelineData } = {
      version: "stand-in",
      healthPayload: () => ({}),
      timeline: standIn(calls),
    };
    const req = new Request(`http://board.invalid/api/v2/projects/${KEY}/timeline?since=${m(0)}&until=${m(60)}`);

    const res = await handleV2(unreachableStore(), req, new URL(req.url), deps);

    expect(res, "the timeline route is served").not.toBeNull();
    const body = (await res!.json()) as TimelineWire;
    expect(res!.status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({ ok: true, since: m(0), until: m(60), reach: { first: m(1) } });
    expect(body.lanes.map((lane) => lane.id).sort()).toEqual(["orchestrator:orch-stand", "role:RED"]);
    expect(body.sessions).toHaveLength(1);
    expect(body.sessions[0]).toMatchObject({
      id: "ses-stand-1",
      lane: "role:RED",
      status: "running",
      startedAt: m(10),
      cr: "CR-STAND",
      cost: billed(2),
    });
    expect(body.sessions[0]!.spend.map((point) => ({ at: point.at, cost: point.cost }))).toEqual([
      { at: m(12), cost: billed(1) },
    ]);
    expect(body.runs).toHaveLength(1);
    expect(body.runs[0]).toMatchObject({
      id: "evt-stand-1",
      lane: "role:RED",
      session: "ses-stand-1",
      outcome: "failed",
      at: m(15),
    });
    expect(body.states).toEqual([
      expect.objectContaining({ session: "ses-stand-1", lane: "role:RED", at: m(14), state: "blocked" }),
    ]);
    expect(body.events).toEqual([
      expect.objectContaining({ id: 41, lane: "orchestrator:orch-stand", at: m(25), cr: "CR-STAND" }),
    ]);

    expect(calls.filter(([name]) => name === "records")).toEqual([["records", KEY, { since: m(0), until: m(60) }]]);
    expect(calls.filter(([name]) => name === "project")).toEqual([["project", KEY]]);
    expect(calls.some(([name]) => name === "extent" || name === "queue")).toBe(false);
  });

  test("a project the stand-in does not hold is refused as the other reads refuse it", async () => {
    writeRaw(serverConfigDir(), ACTIVITY_PRICES);
    const calls: unknown[][] = [];
    const deps: V2Deps & { timeline: TimelineData } = {
      version: "stand-in",
      healthPayload: () => ({}),
      timeline: standIn(calls),
    };
    const stranger = crypto.randomUUID();
    const req = new Request(`http://board.invalid/api/v2/projects/${stranger}/timeline?since=${m(0)}&until=${m(60)}`);

    const res = await handleV2(unreachableStore(), req, new URL(req.url), deps);

    expect(res, "the timeline route is served").not.toBeNull();
    expect(res!.status).toBe(404);
    expect(await res!.json()).toMatchObject({ ok: false, error: `unknown project: ${stranger}` });
    expect(calls).toEqual([["project", stranger]]);
  });
});

/**
 * A board of one CR worked across the stretch [T0, T0+3h), `scale` times
 * over: `scale` sessions on its cycle, each with two spend reports, a state
 * and an end, `scale` runs and `scale` compiles, `scale` events, `scale`
 * messages and `scale` pre-merge gates, failed and passed in turn, each
 * failed one naming a failing test the timeline never shows; the CR merged.
 */
async function populated(scale: number, name: string): Promise<Board> {
  const b = await timelineBoard(name, ["9.1.0"]);
  b.h.store.applyProjectMetadata(b.key, { set: sandeshMetadata("Crucible", "Mainline - Crucible", ORCH), unset: [] });
  await planned(b, "CR-A", { wave: "1" });
  const { planId, cycleIds } = filePlanOf(b.h, b.key, "CR-A", ["red-green"]);
  const cycleId = cycleIds[0]!;
  clock(m(1));
  moveCycle(b.h, b.key, planId, cycleId, "active");
  for (let i = 0; i < scale; i++) {
    const base = 2 + i * 20;
    clock(m(base));
    const session = await startedSession(b.h, {
      projectKey: b.key,
      agentId: `red-${i}`,
      role: "RED",
      cycleId,
      provider: "acme",
      model: "flat",
      billing: "pay-per-token",
      cap: { costUsd: 5 },
    });
    for (const [offset, millions] of [
      [1, 1],
      [2, 2],
    ] as const) {
      clock(m(base + offset));
      await reportSpend(b.h, { projectKey: b.key, session, spend: { tokens: { input: millions * M, output: 0 } } });
    }
    clock(m(base + 3));
    await reportState(b.h, { projectKey: b.key, session, state: "blocked" });
    runAt(b, `red-${i}`, m(base + 4), { role: "RED", cycleId, failed: i % 2 === 1 });
    compileAt(b, `red-${i}`, m(base + 5), cycleId);
    clock(m(base + 6));
    await recordedEvent(b.h, { projectKey: b.key, type: "ruling-asked", reporter: ORCH, text: "asked", cr: "CR-A" });
    clock(m(base + 7));
    await filedMessage(
      b.h,
      sandeshRecord({
        id: 8000 + i,
        sentAt: sentAtOf(m(base + 7)),
        from: { address: "Mainline - Sandesh", project: "Sandesh" },
        recipients: [{ address: "Mainline - Crucible", project: "Crucible", role: "to" }],
      }),
    );
    clock(m(base + 8));
    await endSession(b.h, { projectKey: b.key, session, endState: "done", endedAt: m(base + 8) });
    clock(m(base + 9));
    const failed = i % 2 === 0;
    const gate = await postJson(b.h, "/api/v2/milestones", {
      projectKey: b.key,
      agentId: ORCH,
      type: "pre-merge-gate",
      label: "CR-A",
      outcome: failed ? "fail" : "pass",
      passed: failed ? 119 : 120,
      failed: failed ? 1 : 0,
      ...(failed ? { failingTests: [GATE_WORDS] } : {}),
    });
    expect(gate.status, `gate: ${JSON.stringify(gate.body)}`).toBe(201);
  }
  clock(m(170));
  moveCycle(b.h, b.key, planId, cycleId, "done");
  clock(m(175));
  await mergedPlan(b, planId, "beef123");
  clock(m(200));
  return b;
}

/** Words a gate's record holds that the timeline has no use for. */
const GATE_WORDS = "a gate's failing test the timeline never shows";

/** The statements the SQLite layer runs while the stretch [T0, T0+3h) is read; the read must answer. */
async function stretchStatements(b: Board): Promise<{ read: TimelineWire; ran: RanStatement[] }> {
  let read: TimelineWire | undefined;
  const ran = await statementsOf(b.h.store, async () => {
    read = await timeline(b, m(0), m(180));
  });
  expect(ran.length, "the read ran its statements on the board's connection").toBeGreaterThan(0);
  return { read: read!, ran };
}

/** The statements the SQLite layer runs while CR-A's and release 9.1.0's extents are read; both must answer. */
async function extentStatements(b: Board): Promise<RanStatement[]> {
  const ran = await statementsOf(b.h.store, async () => {
    for (const query of ["cr=CR-A", "release=9.1.0&wave=1", "release=9.1.0"]) {
      const answer = await extentRaw(b, query);
      expect(answer.status, `extent?${query}: ${JSON.stringify(answer.body)}`).toBe(200);
    }
  });
  expect(ran.length, "the extent read ran its statements on the board's connection").toBeGreaterThan(0);
  return ran;
}

const OUTPUT_TABLES =
  /\b(run_details|run_suites|run_cases|run_case_steps|run_diagnostics|run_coverage_files|run_stream_batches|run_live|run_live_failures|run_test_lists)\b/i;
const OUTPUT_COLUMNS = /\b(tree|coverage|compile|raw|failure_message|failure_trace)\b/i;
const EVERY_COLUMN = /\bselect\s+(distinct\s+)?\*|\w\.\*/i;

/** The board's own tables, as its scratch store's schema names them. */
function tablesOf(b: Board): string[] {
  const rows = connectionOf(b.h.store).query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
    name: string;
  }>;
  return rows.map((row) => row.name);
}

/**
 * Whether a statement reads only pre-merge gates' records: of the board's
 * tables it names `milestones` alone, it holds no `OR`, and it keeps the
 * rows whose `type` is `pre-merge-gate`, stated or bound.
 */
function readsOnlyGates(statement: RanStatement, tables: readonly string[]): boolean {
  const sql = withoutLiterals(statement.sql);
  const named = tables.filter((table) => new RegExp(`\\b${table}\\b`, "i").test(sql));
  if (named.length !== 1 || named[0] !== "milestones" || /\bor\b/i.test(sql)) return false;
  return (
    /\btype\s*(=\s*|in\s*\(\s*)'pre-merge-gate'(\s*\))?/i.test(statement.sql) ||
    (/\btype\s*=\s*\?/i.test(sql) && statement.args.includes("pre-merge-gate"))
  );
}

/**
 * Whether a statement reaches the stored output or the text the timeline does
 * not show: an output table, an output column, every column, or a `payload`
 * other than a pre-merge gate's own.
 */
function readsUnshown(statement: RanStatement, tables: readonly string[]): boolean {
  const sql = withoutLiterals(statement.sql);
  if (OUTPUT_TABLES.test(sql) || OUTPUT_COLUMNS.test(sql) || EVERY_COLUMN.test(sql)) return true;
  return /\bpayload\b/i.test(sql) && !readsOnlyGates(statement, tables);
}

/** A statement's text with its string literals emptied, so a value is never judged as SQL. */
function withoutLiterals(sql: string): string {
  return sql.replace(/'(?:[^']|'')*'/g, "''");
}

/** What only SQLite has, each by what it is. */
const SQLITE_ONLY: ReadonlyArray<readonly [string, RegExp]> = [
  ["a hidden row number", /\b(rowid|_rowid_|oid)\b/i],
  ["a JSON function or operator", /\bjson\w*\s*\(|->>?/i],
  ["a pragma", /\bpragma\b/i],
  ["loose typing", /\btypeof\s*\(/i],
  ["a numbered or named parameter", /\?\d|[:@$][A-Za-z_]/],
  ["its own conflict form", /\binsert\s+or\b|\breplace\s+into\b|\bon\s+conflict\b/i],
  ["its own date form", /\b(datetime|date|time|strftime|julianday|unixepoch)\s*\(/i],
  ["GLOB", /\bglob\b/i],
  ["an index hint", /\bindexed\s+by\b|\bnot\s+indexed\b/i],
];

/** Each statement that uses something only SQLite has, with what it uses. */
function sqliteOnly(ran: readonly RanStatement[]): Array<{ sql: string; uses: string[] }> {
  return ran
    .map(({ sql }) => ({
      sql,
      uses: SQLITE_ONLY.filter(([, pattern]) => pattern.test(withoutLiterals(sql))).map(([what]) => what),
    }))
    .filter(({ uses }) => uses.length > 0);
}

describe("the data layer's SQL is standard", () => {
  test("no statement the stretch read runs uses what only SQLite has", async () => {
    const b = await populated(2, "timeline-standard");
    const { ran } = await stretchStatements(b);

    expect(sqliteOnly(ran)).toEqual([]);
  });

  test("no statement the extent read runs uses what only SQLite has", async () => {
    const b = await populated(2, "timeline-standard-extent");
    const ran = await extentStatements(b);

    expect(sqliteOnly(ran)).toEqual([]);
  });
});

describe("the data layer reads by time and by index, in statements that do not grow with the records", () => {
  test("the stretch read runs as many statements over six times the records as over one", async () => {
    const small = await populated(1, "timeline-cost-small");
    const large = await populated(6, "timeline-cost-large");

    const few = await stretchStatements(small);
    const many = await stretchStatements(large);

    expect(few.read.sessions).toHaveLength(1);
    expect(many.read.sessions).toHaveLength(6);
    expect(many.read.runs).toHaveLength(12);
    expect(many.ran.length).toBe(few.ran.length);
  });

  test("no statement of the stretch or the extent read reads a record table whole", async () => {
    const b = await populated(3, "timeline-plans");
    const { ran } = await stretchStatements(b);
    const extents = await extentStatements(b);

    const whole = [...ran, ...extents]
      .map((statement) => ({ sql: statement.sql, scans: wholeTableReads(planOf(b.h.store, statement)) }))
      .filter(({ scans }) => scans.length > 0);
    expect(whole).toEqual([]);
  });

  test("no statement reads the stored output or the text the timeline does not show", async () => {
    const b = await populated(2, "timeline-unread");
    const { read, ran } = await stretchStatements(b);
    const extents = await extentStatements(b);

    const tables = tablesOf(b);
    const reaching = [...ran, ...extents].filter((statement) => readsUnshown(statement, tables)).map(({ sql }) => sql);
    expect(reaching).toEqual([]);
    // The compile's outcome is still read: its errors are counted, never its output.
    expect(read.runs.filter((run) => run.kind === "compile").map((run) => run.outcome)).toEqual(["failed", "failed"]);
    expect(JSON.stringify(read)).not.toContain("runner output the timeline never shows");
    // A gate's outcome is read from its own record, and nothing else of it.
    const gates = (read as unknown as { gates: Array<{ outcome: string }> }).gates;
    expect(gates.map((gate) => gate.outcome)).toEqual(["failed", "passed"]);
    expect(JSON.stringify(read)).not.toContain(GATE_WORDS);
  });
});
