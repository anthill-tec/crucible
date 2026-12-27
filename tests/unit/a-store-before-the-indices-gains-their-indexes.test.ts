// A store from a build before the indices opens on this build, gains the two
// indexes the indices' read seeks by — each CR's sessions by the CR, each
// plan's cycles by the plan — and keeps every row it had; a second open
// changes nothing, and the indices then read its sessions.
//
// The old store is `tests/fixtures/store-before-wave-budgets.sql`, a build
// before this one, its own schema and rows dumped once: a project, release
// 1.1.0 proposed with CRs `AGED-BUD-1` and `AGED-BUD-2` planned into wave 13,
// a RED session on `AGED-BUD-1` on acme/flat with 3,000,000 input tokens, and a
// VERIFY session on it with no tokens. It is loaded into a scratch file under a
// fresh OS tmpdir; no live store is read.
import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoardHandle } from "../../src/server.ts";
import { SCHEMA_VERSION, Store } from "../../src/store.ts";
import { bootInProcess, getJson } from "../helpers/run-stream-harness.ts";
import { restoreServerLimitsFixture, serverConfigDir, writeRaw } from "../helpers/server-limits-fixture.ts";
import { FLAT_PRICES } from "../helpers/wave-budgets.ts";

const FIXTURE = join(import.meta.dir, "../fixtures/store-before-wave-budgets.sql");
const AGED_KEY = "b0d6e700-0000-4000-8000-0000000b0d6e";

/** The two indexes the indices' read seeks by, each on its table's columns in order. */
const GAINED = {
  idx_agent_sessions_project_cr: { table: "agent_sessions", on: ["project_key", "cr"] },
  idx_plan_cycles_project_plan: { table: "plan_cycles", on: ["project_key", "plan_id"] },
};

const handles: BoardHandle[] = [];
const scratchDirs: string[] = [];

afterEach(() => {
  while (handles.length > 0) handles.pop()!.stop();
  while (scratchDirs.length > 0) rmSync(scratchDirs.pop()!, { recursive: true, force: true });
  restoreServerLimitsFixture();
});

/** The old store, loaded from its fixture into a scratch file. */
function agedStore(): string {
  const dir = mkdtempSync(join(tmpdir(), "store-before-the-indices-"));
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

interface Read {
  userVersion: number;
  /** Each index named in `GAINED` that the store holds: its table and its columns in order. */
  gained: Record<string, { table: string; on: string[] }>;
  /** Each table's column names, in order. */
  columns: Record<string, string[]>;
  /** Every table's rows, as JSON over its columns (or those given), sorted. */
  rows: Record<string, string[]>;
}

/** The store at `dbPath`, read raw; rows are read over `columnsOf` when given. */
function readRaw(dbPath: string, columnsOf?: Record<string, string[]>): Read {
  const raw = new Database(dbPath, { readonly: true });
  try {
    const userVersion = raw.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
    const gained: Read["gained"] = {};
    for (const name of Object.keys(GAINED)) {
      const index = raw
        .query<{ tbl_name: string }, [string]>("SELECT tbl_name FROM sqlite_master WHERE type = 'index' AND name = ?")
        .get(name);
      if (index === null) continue;
      const on = raw
        .query<{ name: string }, [string]>("SELECT name FROM pragma_index_info(?) ORDER BY seqno")
        .all(name)
        .map((column) => column.name);
      gained[name] = { table: index.tbl_name, on };
    }
    const rows: Record<string, string[]> = {};
    const columns: Record<string, string[]> = {};
    const tables = raw
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all();
    for (const { name } of tables) {
      columns[name] = raw
        .query<{ name: string }, [string]>("SELECT name FROM pragma_table_info(?) ORDER BY cid")
        .all(name)
        .map((column) => column.name);
      const over = columnsOf?.[name] ?? columns[name]!;
      rows[name] = raw
        .query<Record<string, unknown>, []>("SELECT * FROM " + identifier(name))
        .all()
        .map((row) => JSON.stringify(over.map((column) => row[column])))
        .sort();
    }
    return { userVersion, gained, columns, rows };
  } finally {
    raw.close();
  }
}

function openAndClose(dbPath: string): void {
  const store = Store.open(dbPath);
  store.dispose();
  (store as unknown as { db: Database }).db.close();
}

describe("a store from a build before the indices", () => {
  test("gains the indexes each CR's sessions and each plan's cycles are sought by, keeping every row, and a second open changes nothing", () => {
    const dbPath = agedStore();
    const before = readRaw(dbPath);
    expect(before.gained, "the old build never made them").toEqual({});
    expect(before.rows.agent_sessions).toHaveLength(2);

    openAndClose(dbPath);
    const after = readRaw(dbPath, before.columns);
    expect(after.userVersion).toBe(SCHEMA_VERSION);
    expect(after.gained).toEqual(GAINED);
    for (const table of Object.keys(before.rows)) {
      expect({ table, rows: after.rows[table] }).toEqual({ table, rows: before.rows[table]! });
    }

    const opened = readRaw(dbPath);
    openAndClose(dbPath);
    expect(readRaw(dbPath)).toEqual(opened);
  });

  test("once opened, the indices read its CR's two sessions, the one with no tokens counted unpriced", async () => {
    const dbPath = agedStore();
    openAndClose(dbPath);
    writeRaw(serverConfigDir(), FLAT_PRICES);
    const h = bootInProcess(dbPath);
    handles.push(h);

    const read = (await getJson(h, `/api/v2/projects/${AGED_KEY}/analytics/activity?cr=AGED-BUD-1`)) as unknown as { crs: string[]; spend: { sessions: number; tokens?: number; unpriced: number; costs: { usd: number }[] } };
    expect(read.crs).toEqual(["AGED-BUD-1"]);
    expect(read.spend).toMatchObject({ sessions: 2, tokens: 3_000_000, unpriced: 1 });
    expect(read.spend.costs.map((cost) => cost.usd)).toEqual([expect.closeTo(3, 9)]);
  });
});
