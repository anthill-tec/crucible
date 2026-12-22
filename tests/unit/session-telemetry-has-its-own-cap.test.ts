// Session telemetry (state and spend reports) has its own cap per project: a
// server limit, `telemetry_retention`, declared in the server's
// `crucible.toml` in the form of the others. Past it the project's oldest
// reports go; the sessions keep their latest state and totals untouched.
// Telemetry never counts against the project's `retention`, and never evicts a
// run, a compile report or a lifecycle row; nor do runs evict it. Deleting the
// project deletes its telemetry.
//
// Every board runs in process. The server's configuration directory is a
// scratch one (`serverConfigDir`), where an operator file sets the cap; the
// board reads it per request. The clock is fixed with `setSystemTime`.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import type { BoardHandle } from "../../src/server.ts";
import { resolveLimit, shippedLimits } from "../../src/limits.ts";
import { bootInProcess, postJson, send } from "../helpers/run-stream-harness.ts";
import {
  restoreServerLimitsFixture,
  scratch,
  serverConfigDir,
  writeConfig,
} from "../helpers/server-limits-fixture.ts";
import type { LimitDeclaration } from "../helpers/server-limits-fixture.ts";
import {
  activeCycle,
  addProject,
  readSession,
  reportSpend,
  reportState,
  startedSession,
} from "../helpers/agent-sessions.ts";
import type { TelemetryEntry } from "../helpers/agent-sessions.ts";

/** 2026-12-23T10:00:00Z. */
const T0 = Date.UTC(2026, 11, 23, 10, 0, 0);

const LIMIT = "telemetry_retention";

const SPEND = {
  tokens: { input: 5_000, output: 1_300, cacheRead: 91_000, cacheCreation: 3_300, thinking: 700 },
  contextTokens: 20_500,
  costUsd: 0.912345,
};

const handles: BoardHandle[] = [];

afterEach(() => {
  setSystemTime();
  while (handles.length > 0) handles.pop()!.stop();
  restoreServerLimitsFixture();
});

/** The clock at `ms` after T0. */
function at(ms: number): number {
  setSystemTime(new Date(T0 + ms));
  return T0 + ms;
}

/**
 * An operator file capping session telemetry at `value` reports per project.
 * The table states its own bounds, so a cap a test can fill in a few reports
 * is legal; it does not lean on the shipped declaration.
 */
function capTelemetryAt(value: number): void {
  const dir = serverConfigDir();
  const table: LimitDeclaration = {
    description: "Session state and spend reports kept per project.",
    recommended: 10_000,
    min: 1,
    max: 1_000_000,
    value,
  };
  writeConfig(dir, { [LIMIT]: table });
}

function boot(dbPath = ":memory:"): BoardHandle {
  const h = bootInProcess(dbPath);
  handles.push(h);
  return h;
}

/** A project with a GREEN session on an active cycle, started at T0. */
async function greenSession(h: BoardHandle, agentId = "alpha-green"): Promise<{ key: string; cycleId: number; id: string }> {
  at(0);
  const key = addProject(h);
  const { cycleId } = activeCycle(h, key, "ALPHA-1");
  const id = await startedSession(h, { projectKey: key, agentId, role: "GREEN", cycleId, startedAt: T0 });
  return { key, cycleId, id };
}

async function state(h: BoardHandle, key: string, session: string, value: string, message?: string): Promise<void> {
  const res = await reportState(h, { projectKey: key, session, state: value, ...(message !== undefined ? { message } : {}) });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

async function spend(h: BoardHandle, key: string, session: string, body: unknown): Promise<void> {
  const res = await reportSpend(h, { projectKey: key, session, spend: body });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

async function telemetryOf(h: BoardHandle, key: string, session: string): Promise<TelemetryEntry[]> {
  const telemetry = (await readSession(h, key, session)).telemetry;
  expect(Array.isArray(telemetry)).toBe(true);
  return telemetry!;
}

describe("the telemetry cap is a server limit", () => {
  test("with no operator file the cap runs at the server's shipped recommendation", () => {
    serverConfigDir();
    expect(resolveLimit(LIMIT)).toBe(shippedLimits()[LIMIT]!.recommended);
  });

  test("an operator's value is the cap the server runs at", () => {
    capTelemetryAt(7);
    expect(resolveLimit(LIMIT)).toBe(7);
  });
});

describe("past the cap, a project's oldest reports go", () => {
  test("the oldest reports go first, and the session keeps its latest state and totals untouched", async () => {
    capTelemetryAt(3);
    const h = boot();
    const { key, id } = await greenSession(h);

    at(1_000);
    await spend(h, key, id, SPEND);
    at(2_000);
    await state(h, key, id, "working", "reading the spec");
    const t3 = at(3_000);
    await state(h, key, id, "blocked", "waiting on a ruling");
    const t4 = at(4_000);
    await state(h, key, id, "working", "back at it");
    const t5 = at(5_000);
    await state(h, key, id, "done", "all red");

    expect(await telemetryOf(h, key, id)).toEqual([
      { kind: "state", state: "done", message: "all red", at: t5 },
      { kind: "state", state: "working", message: "back at it", at: t4 },
      { kind: "state", state: "blocked", message: "waiting on a ruling", at: t3 },
    ]);
    const session = await readSession(h, key, id);
    // The spend report itself is gone; the totals it gave stay on the session.
    expect(session.spend).toEqual(SPEND);
    expect(session.latestState).toEqual({ state: "done", message: "all red", at: t5 });
  });

  test("the cap counts every session of the project together", async () => {
    capTelemetryAt(3);
    const h = boot();
    const { key, id } = await greenSession(h);
    const other = await startedSession(h, { projectKey: key, agentId: "mainline", role: "ORCHESTRATOR", startedAt: T0 });

    at(1_000);
    await state(h, key, id, "working", "one");
    const t2 = at(2_000);
    await state(h, key, id, "working", "two");
    const t3 = at(3_000);
    await state(h, key, id, "working", "three");
    const t4 = at(4_000);
    await state(h, key, other, "blocked", "four");

    expect(await telemetryOf(h, key, id)).toEqual([
      { kind: "state", state: "working", message: "three", at: t3 },
      { kind: "state", state: "working", message: "two", at: t2 },
    ]);
    expect(await telemetryOf(h, key, other)).toEqual([{ kind: "state", state: "blocked", message: "four", at: t4 }]);
  });

  test("one project's reports never evict another project's", async () => {
    capTelemetryAt(3);
    const h = boot();
    const first = await greenSession(h);
    const second = await greenSession(h, "beta-green");

    const firstAt: number[] = [];
    for (let i = 1; i <= 3; i++) {
      firstAt.push(at(i * 1_000));
      await state(h, first.key, first.id, "working", `first ${i}`);
    }
    for (let i = 4; i <= 6; i++) {
      at(i * 1_000);
      await state(h, second.key, second.id, "working", `second ${i}`);
    }

    expect(await telemetryOf(h, first.key, first.id)).toEqual([
      { kind: "state", state: "working", message: "first 3", at: firstAt[2]! },
      { kind: "state", state: "working", message: "first 2", at: firstAt[1]! },
      { kind: "state", state: "working", message: "first 1", at: firstAt[0]! },
    ]);
    expect((await telemetryOf(h, second.key, second.id)).length).toBe(3);
  });
});

describe("the cap holds exactly, report after report", () => {
  test("across many reports in a row, each project keeps exactly its newest reports up to the cap", async () => {
    capTelemetryAt(7);
    const h = boot();
    const first = await greenSession(h);
    const second = await greenSession(h, "beta-green");

    for (let i = 1; i <= 40; i++) {
      at(i * 10);
      await state(h, first.key, first.id, "working", `first ${i}`);
      expect((await telemetryOf(h, first.key, first.id)).length, `first project after report ${i}`).toBe(Math.min(i, 7));
      at(i * 10 + 5);
      await state(h, second.key, second.id, "working", `second ${i}`);
      expect((await telemetryOf(h, second.key, second.id)).length, `second project after report ${i}`).toBe(Math.min(i, 7));
      expect((await telemetryOf(h, first.key, first.id)).length, `first project after the second's report ${i}`).toBe(
        Math.min(i, 7),
      );
    }

    const newest = (prefix: string, base: number): TelemetryEntry[] =>
      [40, 39, 38, 37, 36, 35, 34].map((i) => ({ kind: "state", state: "working", message: `${prefix} ${i}`, at: T0 + i * 10 + base }));
    expect(await telemetryOf(h, first.key, first.id)).toEqual(newest("first", 0));
    expect(await telemetryOf(h, second.key, second.id)).toEqual(newest("second", 5));
  });

  test("after the operator lowers the cap, each project's next report leaves exactly the new cap, its newest reports", async () => {
    capTelemetryAt(10);
    const h = boot();
    const first = await greenSession(h);
    const second = await greenSession(h, "beta-green");
    for (let i = 1; i <= 12; i++) {
      at(i * 10);
      await state(h, first.key, first.id, "working", `first ${i}`);
    }
    for (let i = 1; i <= 6; i++) {
      at(200 + i * 10);
      await state(h, second.key, second.id, "working", `second ${i}`);
    }
    expect((await telemetryOf(h, first.key, first.id)).length).toBe(10);
    expect((await telemetryOf(h, second.key, second.id)).length).toBe(6);

    capTelemetryAt(4);
    const firstAt = at(1_000);
    await state(h, first.key, first.id, "blocked", "first 13");
    const secondAt = at(1_010);
    await state(h, second.key, second.id, "blocked", "second 7");

    expect(await telemetryOf(h, first.key, first.id)).toEqual([
      { kind: "state", state: "blocked", message: "first 13", at: firstAt },
      { kind: "state", state: "working", message: "first 12", at: T0 + 120 },
      { kind: "state", state: "working", message: "first 11", at: T0 + 110 },
      { kind: "state", state: "working", message: "first 10", at: T0 + 100 },
    ]);
    expect(await telemetryOf(h, second.key, second.id)).toEqual([
      { kind: "state", state: "blocked", message: "second 7", at: secondAt },
      { kind: "state", state: "working", message: "second 6", at: T0 + 260 },
      { kind: "state", state: "working", message: "second 5", at: T0 + 250 },
      { kind: "state", state: "working", message: "second 4", at: T0 + 240 },
    ]);
  });
});

describe("telemetry and the project's retention stay apart", () => {
  test("telemetry never evicts a run, a compile report or a lifecycle row, and runs never evict telemetry", async () => {
    capTelemetryAt(3);
    const h = boot();
    at(0);
    const key = addProject(h);
    const retention = await send(h, `/api/v2/projects/${key}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ retention: 10 }),
    });
    expect(retention.status).toBe(200);
    const { cycleId } = activeCycle(h, key, "ALPHA-1");
    // A registration (its lifecycle row), a run and a compile report.
    const registered = await postJson(h, "/api/v2/agents/register", { projectKey: key, agentId: "alpha-green", role: "GREEN", cycleId });
    expect(registered.status, JSON.stringify(registered.body)).toBe(200);
    h.store.recordTestEvent(key, "alpha-green", {
      summary: { total: 1, passed: 1, failed: 0, pending: 0, duration_ms: 1 },
      tree: [],
    });
    h.store.recordCompileEvent(key, "alpha-green", {
      format: "tsc",
      errorCount: 0,
      warningCount: 0,
      diagnostics: [],
      raw: "tsc: no errors",
    }, {});
    const id = await startedSession(h, { projectKey: key, agentId: "alpha-green", role: "GREEN", cycleId, startedAt: T0 });
    const eventsBefore = h.store.listEvents(key, Number.MAX_SAFE_INTEGER).map((event) => `${event.kind}:${event.id}`);
    expect(eventsBefore.some((entry) => entry.startsWith("lifecycle:"))).toBe(true);
    expect(eventsBefore.some((entry) => entry.startsWith("compile:"))).toBe(true);
    expect(eventsBefore.length).toBeLessThanOrEqual(10);

    // Far more telemetry than the retention: the events stay, every one.
    const kept: number[] = [];
    for (let i = 1; i <= 15; i++) {
      kept.push(at(i * 1_000));
      await state(h, key, id, i % 2 === 0 ? "blocked" : "working", `report ${i}`);
    }
    expect(h.store.listEvents(key, Number.MAX_SAFE_INTEGER).map((event) => `${event.kind}:${event.id}`)).toEqual(eventsBefore);
    const telemetry = await telemetryOf(h, key, id);
    expect(telemetry.map((entry) => entry.at)).toEqual([kept[14]!, kept[13]!, kept[12]!]);

    // Far more runs than the retention: the telemetry stays, every report.
    for (let i = 0; i < 30; i++) {
      at(20_000 + i);
      h.store.recordTestEvent(key, "alpha-green", {
        summary: { total: 1, passed: 1, failed: 0, pending: 0, duration_ms: 1 },
        tree: [],
      });
    }
    expect(h.store.listEvents(key, Number.MAX_SAFE_INTEGER).length).toBe(10);
    expect(await telemetryOf(h, key, id)).toEqual(telemetry);
  });
});

describe("telemetry goes with its project", () => {
  test("deleting the project deletes its sessions' telemetry: no row of the store still holds a report", async () => {
    capTelemetryAt(100);
    const dbPath = join(scratch("session-telemetry-delete-"), "crucible.db");
    const h = boot(dbPath);
    const { key, id } = await greenSession(h);
    const MARKER = "telemetry-marker-7f3a";
    at(1_000);
    await state(h, key, id, "blocked", MARKER);
    at(2_000);
    await spend(h, key, id, SPEND);
    expect((await telemetryOf(h, key, id)).length).toBe(2);
    // The report is stored somewhere before the deletion.
    expect(rowsHolding(dbPath, MARKER)).toBeGreaterThan(0);

    expect(h.store.archiveProject(key)).toBe(true);
    const deleted = await send(h, `/api/v2/projects/${key}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userApproved: true }),
    });
    expect(deleted.status).toBe(200);

    expect(rowsHolding(dbPath, MARKER)).toBe(0);
    expect(rowsHolding(dbPath, id)).toBe(0);
    expect(rowsHolding(dbPath, String(SPEND.costUsd))).toBe(0);
  });
});

/** A table name read from `sqlite_master`, admitted only as a plain identifier and quoted. */
function tableIdentifier(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`unexpected table name: ${name}`);
  return `"${name}"`;
}

/** How many rows, in any table of the store at `dbPath`, hold `text` in any column. */
function rowsHolding(dbPath: string, text: string): number {
  const raw = new Database(dbPath, { readonly: true });
  try {
    const tables = raw
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((entry) => entry.name);
    let count = 0;
    for (const table of tables) {
      for (const row of raw.query<Record<string, unknown>, []>("SELECT * FROM " + tableIdentifier(table)).all()) {
        if (JSON.stringify(row).includes(text)) count++;
      }
    }
    return count;
  } finally {
    raw.close();
  }
}
