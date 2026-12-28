// A store from a build before the timeline opens on this build, answers the
// timeline's read of a stretch from the records it held, finds them by index
// (no record table read whole, whatever index the timeline's read needs having
// been added on the upgrade), and keeps every row it had.
//
// The old store is `tests/fixtures/store-before-wave-budgets.sql`, a build
// before this one, its own schema and rows dumped once: a project, release
// 1.1.0 with CRs `AGED-BUD-1` and `AGED-BUD-2` in wave 13, a RED session on
// `AGED-BUD-1` started at 1,000,000 ms on acme/flat with 3,000,000 input tokens
// and a $2 cap, its billing never said, and a VERIFY session started at
// 1,000,500 ms with no tokens. It is loaded into a scratch file under a fresh
// OS tmpdir, opened read-write; no live store is read.
import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoardHandle } from "../../src/server.ts";
import { ACTIVITY_PRICES, unsaid } from "../helpers/activity-board.ts";
import { bootInProcess } from "../helpers/run-stream-harness.ts";
import { restoreServerLimitsFixture, serverConfigDir, writeRaw } from "../helpers/server-limits-fixture.ts";
import { getRaw, laneOf, planOf, statementsOf, wholeTableReads } from "../helpers/timeline-board.ts";
import type { RanStatement, TimelineWire } from "../helpers/timeline-board.ts";

const FIXTURE = join(import.meta.dir, "../fixtures/store-before-wave-budgets.sql");
const AGED_KEY = "b0d6e700-0000-4000-8000-0000000b0d6e";

const handles: BoardHandle[] = [];
const scratchDirs: string[] = [];

afterEach(() => {
  while (handles.length > 0) handles.pop()!.stop();
  while (scratchDirs.length > 0) rmSync(scratchDirs.pop()!, { recursive: true, force: true });
  restoreServerLimitsFixture();
});

/** The old store, loaded from its fixture into a scratch file. */
function agedStore(): string {
  const dir = mkdtempSync(join(tmpdir(), "store-before-the-timeline-"));
  scratchDirs.push(dir);
  const dbPath = join(dir, "aged.db");
  const raw = new Database(dbPath, { readwrite: true, create: true });
  try {
    raw.exec(readFileSync(FIXTURE, "utf8"));
  } finally {
    raw.close();
  }
  return dbPath;
}

function identifier(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`unexpected schema name: ${name}`);
  return `"${name}"`;
}

/** Every table's columns and rows, each row as JSON over the columns given (or all), sorted. */
function rowsOf(dbPath: string, columnsOf?: Record<string, string[]>): {
  columns: Record<string, string[]>;
  rows: Record<string, string[]>;
} {
  const raw = new Database(dbPath, { readwrite: true });
  try {
    const tables = raw
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((row) => row.name);
    const columns: Record<string, string[]> = {};
    const rows: Record<string, string[]> = {};
    for (const table of tables) {
      columns[table] = raw
        .query<{ name: string }, [string]>("SELECT name FROM pragma_table_info(?)")
        .all(table)
        .map((row) => row.name);
      const over = columnsOf?.[table] ?? columns[table]!;
      if (columnsOf !== undefined && columnsOf[table] === undefined) continue;
      rows[table] = raw
        .query<Record<string, unknown>, []>(`SELECT ${over.map(identifier).join(", ")} FROM ${identifier(table)}`)
        .all()
        .map((row) => JSON.stringify(row))
        .sort();
    }
    return { columns, rows };
  } finally {
    raw.close();
  }
}

/** The aged store opened on this build, the prices acme/flat. */
function upgraded(dbPath: string): BoardHandle {
  writeRaw(serverConfigDir(), ACTIVITY_PRICES);
  const h = bootInProcess(dbPath);
  handles.push(h);
  return h;
}

async function agedStretch(h: BoardHandle): Promise<{ read: TimelineWire; ran: RanStatement[] }> {
  let answer: { status: number; body: Record<string, unknown> } | undefined;
  const ran = await statementsOf(h.store, async () => {
    answer = await getRaw(h, `/api/v2/projects/${AGED_KEY}/timeline?since=0&until=2000000`);
  });
  expect(answer!.status, `timeline: ${JSON.stringify(answer!.body)}`).toBe(200);
  return { read: answer!.body as unknown as TimelineWire, ran };
}

describe("a store from before the timeline", () => {
  test("answers the timeline's stretch from the sessions it held, read as the card reads them", async () => {
    const h = upgraded(agedStore());
    const { read } = await agedStretch(h);

    expect(read.reach.first).toBe(1_000_000);
    expect(read.sessions.map((session) => [session.role, session.startedAt, session.lane]).sort()).toEqual([
      ["RED", 1_000_000, "role:RED"],
      ["VERIFY", 1_000_500, "role:VERIFY"],
    ]);
    expect(laneOf(read, "role:RED").spend).toEqual({
      sessions: 1,
      costs: [unsaid(3)],
      unpriced: 0,
      capUsd: 2,
      capped: [unsaid(3)],
      uncapped: 0,
      over: true,
    });
    expect(laneOf(read, "role:VERIFY").spend).toEqual({
      sessions: 1,
      costs: [],
      unpriced: 1,
      capped: [],
      uncapped: 1,
      over: false,
    });
  });

  test("finds the stretch's records by index: no statement reads a record table whole", async () => {
    const h = upgraded(agedStore());
    const { ran } = await agedStretch(h);

    expect(ran.length).toBeGreaterThan(0);
    const whole = ran
      .map((statement) => ({ sql: statement.sql, scans: wholeTableReads(planOf(h.store, statement)) }))
      .filter(({ scans }) => scans.length > 0);
    expect(whole).toEqual([]);
  });

  test("keeps every row it had, through the upgrade and the timeline's read", async () => {
    const dbPath = agedStore();
    const before = rowsOf(dbPath);
    const h = upgraded(dbPath);
    await agedStretch(h);
    h.stop();
    handles.splice(handles.indexOf(h), 1);

    const after = rowsOf(dbPath, before.columns);
    expect(after.rows).toEqual(before.rows);
  });
});
