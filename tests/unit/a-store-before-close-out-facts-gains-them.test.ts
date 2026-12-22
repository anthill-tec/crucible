// A store the build before close-out facts wrote opens on this build, keeps
// every row it had, and gains every table and column a new store has. Its
// closed plan reads no late spec edits, its CR's criteria met read the count
// its VERIFY session ended with, and from then on a plan's close keeps the
// late spec edits it is given.
//
// The old store is `tests/fixtures/store-before-close-out-facts.sql`: a
// project, CR `AGED-CO-1` (5 ACs declared) whose plan (id 1) ran a VERIFY
// session that ended with 4 met and closed with a merge, and CR `AGED-CO-2`
// whose plan (id 2) has its one cycle done and is still open. It is that
// build's own schema and rows, generated once through that build's `Store`
// and routes and dumped, and is loaded into a scratch file under a fresh OS
// tmpdir; no live store is read. Nothing here names where the new facts are
// kept: the gained schema is compared with a new store's, and the facts are
// proved through their routes.
import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoardHandle } from "../../src/server.ts";
import { SCHEMA_VERSION, Store } from "../../src/store.ts";
import { bootInProcess } from "../helpers/run-stream-harness.ts";
import {
  ORCH,
  closePlanRoute,
  get,
  planById,
  post,
  queueEntry,
} from "../helpers/cr-declaration-board.ts";

const FIXTURE = join(import.meta.dir, "../fixtures/store-before-close-out-facts.sql");

/** The project the fixture holds, and its two plans. */
const AGED_KEY = "5e55107a-0000-4000-8000-00000c105e00";
const CLOSED_PLAN = 1;
const OPEN_PLAN = 2;

const handles: BoardHandle[] = [];
const scratchDirs: string[] = [];

afterEach(() => {
  while (handles.length > 0) handles.pop()!.stop();
  while (scratchDirs.length > 0) rmSync(scratchDirs.pop()!, { recursive: true, force: true });
});

function scratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "store-before-close-out-facts-"));
  scratchDirs.push(dir);
  return dir;
}

/** The old store, loaded from its fixture into a scratch file. */
function agedStore(): string {
  const dbPath = join(scratchDir(), "aged.db");
  const raw = new Database(dbPath);
  try {
    raw.exec(readFileSync(FIXTURE, "utf8"));
  } finally {
    raw.close();
  }
  return dbPath;
}

/** A table name read from `sqlite_master`, admitted only as a plain identifier and quoted. */
function tableIdentifier(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`unexpected table name: ${name}`);
  return `"${name}"`;
}

interface Snapshot {
  userVersion: number;
  /** Each table's column names, in order. */
  columns: Record<string, string[]>;
  /** Each table's rows, as JSON over the given columns, sorted. */
  rows: Record<string, string[]>;
}

/** The store at `dbPath`, read raw; rows are read over `columnsOf` when given. */
function snapshot(dbPath: string, columnsOf?: Record<string, string[]>): Snapshot {
  const raw = new Database(dbPath, { readonly: true });
  try {
    const userVersion = raw.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
    const tables = raw
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
      .map((entry) => entry.name);
    const columns: Record<string, string[]> = {};
    const rows: Record<string, string[]> = {};
    for (const table of tables) {
      columns[table] = raw
        .query<{ name: string }, [string]>("SELECT name FROM pragma_table_info(?) ORDER BY cid")
        .all(table)
        .map((column) => column.name);
      const over = columnsOf?.[table] ?? columns[table]!;
      rows[table] = raw
        .query<Record<string, unknown>, []>("SELECT * FROM " + tableIdentifier(table))
        .all()
        .map((row) => JSON.stringify(over.map((column) => row[column])))
        .sort();
    }
    return { userVersion, columns, rows };
  } finally {
    raw.close();
  }
}

/** Opens the store at `dbPath` with this build's `Store`, and closes it again. */
function openAndClose(dbPath: string): void {
  const store = Store.open(dbPath);
  store.dispose();
  (store as unknown as { db: Database }).db.close();
}

/** Each table of a store this build creates, with its column names sorted. */
function newStoreTables(): Record<string, string[]> {
  const dbPath = join(scratchDir(), "new.db");
  openAndClose(dbPath);
  const columns = snapshot(dbPath).columns;
  return Object.fromEntries(Object.entries(columns).map(([table, names]) => [table, [...names].sort()]));
}

function boot(dbPath: string): BoardHandle {
  const handle = bootInProcess(dbPath);
  handles.push(handle);
  return handle;
}

describe("a store from the build before close-out facts", () => {
  test("opens keeping every row, gains what a new store has, and reads its closed plan's edits as absent and its VERIFY count as met", async () => {
    const dbPath = agedStore();
    const before = snapshot(dbPath);
    expect(before.rows.plans!.length).toBe(2);
    expect(before.rows.agent_sessions!.length).toBe(1);

    openAndClose(dbPath);
    const after = snapshot(dbPath, before.columns);
    expect(after.userVersion).toBe(SCHEMA_VERSION);
    for (const table of Object.keys(before.rows)) {
      expect(after.rows[table], table).toEqual(before.rows[table]!);
    }
    const gained = Object.fromEntries(
      Object.entries(after.columns).map(([table, names]) => [table, [...names].sort()]),
    );
    for (const [table, names] of Object.entries(newStoreTables())) {
      expect(gained[table], table).toEqual(names);
    }

    const board = boot(dbPath);
    const plans = await get(board, `/api/v2/projects/${AGED_KEY}/plans`);
    expect(plans.status).toBe(200);
    const closed = planById(plans.body.plans, CLOSED_PLAN);
    expect(closed.status).toBe("closed");
    expect("lateSpecEdits" in closed).toBe(false);
    const entry = await queueEntry(board, AGED_KEY, "AGED-CO-1");
    expect(entry.acs).toBe(5);
    expect(entry.acsMet).toBe(4);
    expect("lateSpecEdits" in entry).toBe(false);
  });

  test("once opened, a plan's close keeps the late spec edits it is given, beside the plan closed before", async () => {
    const board = boot(agedStore());
    const registered = await post(board, "/api/v2/agents/register", {
      projectKey: AGED_KEY,
      agentId: ORCH,
      role: "ORCHESTRATOR",
    });
    expect(registered.status).toBe(200);

    const closed = await closePlanRoute(board, AGED_KEY, OPEN_PLAN, { merge: { commit: "a9ed002" }, lateSpecEdits: 3 });

    expect({ status: closed.status, error: closed.body.error }).toEqual({ status: 200, error: undefined });
    expect((closed.body.plan as { lateSpecEdits?: unknown }).lateSpecEdits).toBe(3);
    const plans = (await get(board, `/api/v2/projects/${AGED_KEY}/plans`)).body.plans;
    expect(planById(plans, OPEN_PLAN).lateSpecEdits).toBe(3);
    expect("lateSpecEdits" in planById(plans, CLOSED_PLAN)).toBe(false);
    expect((await queueEntry(board, AGED_KEY, "AGED-CO-2")).lateSpecEdits).toBe(3);
  });
});
