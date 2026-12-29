// A store the build before an agent's row kept its last run's outcome wrote
// opens on this build, keeps every row it had, and gains the two columns that
// hold that outcome and its time on the agent's row, as a new store has them.
// A second open changes nothing. An agent from before reads `seen …` until its
// next run, whatever its message says, since nothing on its row is an outcome
// yet; its next run's outcome then names its line.
//
// The old store is `tests/fixtures/store-before-run-outcomes.sql` (schema 35):
// a project, its orchestrator, plan `AGED-RUN` with one active cycle, and two
// GREEN agents bound to it. `aged-green` ran a test run at 08:01 (its message
// `3 ✓ 1 ✗ · ingested`); `aged-said` ran at 08:01 and said `reading the spec`
// in a heartbeat at 08:02. It is that build's own schema and rows, generated
// once through that build's `Store` and routes on a fixed clock (2026-12-29
// 08:00Z) and dumped; it is loaded into a scratch file under a fresh OS
// tmpdir, and no live store is read. Nothing here names the new columns: the
// gained schema is compared with a new store's, and the outcome is read
// through `GET /api/v2/agents`.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoardHandle } from "../../src/server.ts";
import { SCHEMA_VERSION, Store } from "../../src/store.ts";
import { bootInProcess, postJson, send } from "../helpers/run-stream-harness.ts";

const FIXTURE = join(import.meta.dir, "../fixtures/store-before-run-outcomes.sql");

/** The project the fixture holds. */
const AGED_KEY = "a9ed0035-0000-4000-8000-00000a9ed035";

/** The fixture's clock: 2026-12-29T08:00:00Z. */
const T0 = Date.UTC(2026, 11, 29, 8, 0, 0);
const MINUTE = 60_000;

const handles: BoardHandle[] = [];
const scratchDirs: string[] = [];

afterEach(() => {
  setSystemTime();
  while (handles.length > 0) handles.pop()!.stop();
  while (scratchDirs.length > 0) rmSync(scratchDirs.pop()!, { recursive: true, force: true });
});

function clockAt(ms: number): void {
  setSystemTime(new Date(T0 + ms));
}

function scratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "store-before-run-outcomes-"));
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

/** A schema object's name read from `sqlite_master`, admitted only as a plain identifier and quoted. */
function identifier(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`unexpected schema name: ${name}`);
  return `"${name}"`;
}

interface Snapshot {
  userVersion: number;
  /** Each table's column names, in order. */
  columns: Record<string, string[]>;
  /** Each named index: its table, its columns in order, and whether it is unique or partial. */
  indexes: Record<string, string>;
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
    const indexes: Record<string, string> = {};
    for (const table of tables) {
      columns[table] = raw
        .query<{ name: string }, [string]>("SELECT name FROM pragma_table_info(?) ORDER BY cid")
        .all(table)
        .map((column) => column.name);
      const over = columnsOf?.[table] ?? columns[table]!;
      rows[table] = raw
        .query<Record<string, unknown>, []>("SELECT * FROM " + identifier(table))
        .all()
        .map((row) => JSON.stringify(over.map((column) => row[column])))
        .sort();
      const listed = raw
        .query<{ name: string; unique: number; partial: number }, [string]>(
          'SELECT name, "unique", partial FROM pragma_index_list(?)',
        )
        .all(table)
        .filter((index) => !index.name.startsWith("sqlite_autoindex_"));
      for (const index of listed) {
        const on = raw
          .query<{ name: string | null }, [string]>("SELECT name FROM pragma_index_info(?) ORDER BY seqno")
          .all(index.name)
          .map((column) => column.name ?? "<expression>");
        indexes[index.name] = JSON.stringify({ table, on, unique: index.unique, partial: index.partial });
      }
    }
    return { userVersion, columns, indexes, rows };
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

/** Each table's column names sorted. */
function sortedColumns(columns: Record<string, string[]>): Record<string, string[]> {
  return Object.fromEntries(Object.entries(columns).map(([table, names]) => [table, [...names].sort()]));
}

/** A store this build creates, read raw. */
function newStore(): Snapshot {
  const dbPath = join(scratchDir(), "new.db");
  openAndClose(dbPath);
  return snapshot(dbPath);
}

function boot(dbPath: string): BoardHandle {
  const handle = bootInProcess(dbPath);
  handles.push(handle);
  return handle;
}

interface AgentBrief {
  agentId: string;
  message: string;
  idleLine?: string;
}

async function agentOf(handle: BoardHandle, agentId: string): Promise<AgentBrief> {
  const res = await send(handle, `/api/v2/agents?project=${AGED_KEY}`);
  expect(res.status).toBe(200);
  const agents = ((await res.json()) as { agents: AgentBrief[] }).agents;
  const agent = agents.find((entry) => entry.agentId === agentId);
  expect(agent, agentId).toBeDefined();
  return agent!;
}

describe("a store from the build before an agent's row kept its last run's outcome", () => {
  test("opens keeping every row, gains the agent row's two columns as a new store has them, and a second open changes nothing", () => {
    const dbPath = agedStore();
    const before = snapshot(dbPath);
    expect(before.rows.agents!.length).toBe(3);

    openAndClose(dbPath);
    const after = snapshot(dbPath, before.columns);
    // The store's own step ran: its version moved past the fixture's, to this build's.
    expect(after.userVersion).toBeGreaterThan(before.userVersion);
    expect(after.userVersion).toBe(SCHEMA_VERSION);
    for (const table of Object.keys(before.rows)) {
      expect(after.rows[table], table).toEqual(before.rows[table]!);
    }
    // The agent's row gains exactly two columns; every column it had stays.
    const gained = after.columns.agents!.filter((column) => !before.columns.agents!.includes(column));
    expect(gained.length).toBe(2);
    expect(after.columns.agents!.slice(0, before.columns.agents!.length)).toEqual(before.columns.agents!);
    // … and every table and index is a new store's.
    const fresh = newStore();
    expect(sortedColumns(after.columns)).toEqual(sortedColumns(fresh.columns));
    expect(after.indexes).toEqual(fresh.indexes);

    const opened = snapshot(dbPath);
    openAndClose(dbPath);
    expect(snapshot(dbPath)).toEqual(opened);
  });

  test("an agent from before reads `seen …` — its message never called a run — until its next run, whose outcome then names the line", async () => {
    const dbPath = agedStore();
    openAndClose(dbPath);

    clockAt(4 * MINUTE);
    const h = boot(dbPath);
    const green = await agentOf(h, "aged-green");
    const said = await agentOf(h, "aged-said");
    // Their messages are kept as they were …
    expect(green.message).toBe("3 ✓ 1 ✗ · ingested");
    expect(said.message).toBe("reading the spec");
    // … and neither is called a run: nothing on the rows is an outcome yet.
    expect(green.idleLine).toBe("idle · GREEN · AGED-RUN · cycle 1/1 · seen 3m ago");
    expect(said.idleLine).toBe("idle · GREEN · AGED-RUN · cycle 1/1 · seen 2m ago");
    for (const line of [green.idleLine, said.idleLine]) expect(line).not.toContain("last run");

    clockAt(5 * MINUTE);
    const ran = await postJson(h, "/api/v2/runs/parsed", {
      projectKey: AGED_KEY,
      agentId: "aged-green",
      summary: { total: 2, passed: 2, failed: 0, pending: 0, duration_ms: 2 },
      tree: [
        {
          name: "suite",
          status: "pass",
          children: [
            { name: "p0", status: "pass", duration_ms: 1 },
            { name: "p1", status: "pass", duration_ms: 1 },
          ],
        },
      ],
    });
    expect(ran.status, JSON.stringify(ran.body)).toBe(200);

    clockAt(6 * MINUTE);
    expect((await agentOf(h, "aged-green")).idleLine).toBe(
      "idle · GREEN · AGED-RUN · cycle 1/1 · last run 2 ✓ 0 ✗ · ingested, 1m ago",
    );
    // The agent that has not run since still reads `seen …`.
    expect((await agentOf(h, "aged-said")).idleLine).toBe("idle · GREEN · AGED-RUN · cycle 1/1 · seen 4m ago");
  });
});
