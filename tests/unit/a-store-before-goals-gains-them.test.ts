// A store the build before a project's goals wrote opens on this build, keeps
// every row it had, and gains two tables, the goals and their journal, as a new
// store has them. A second open changes nothing. The goals its CRs name read
// as undescribed, and it then takes a goal that is read back with its journal.
//
// The old store is `tests/fixtures/store-before-goals.sql`: a project, its
// orchestrator's row, release 1.1.0 proposed, and CRs `AGED-GOAL-1` and
// `AGED-GOAL-3` naming the goal `at-a-glance` and `AGED-GOAL-2` naming `speed`,
// all planned into wave 13. It is that build's own schema and rows, generated
// once through that build's `Store` and routes and dumped; it is loaded into a
// scratch file under a fresh OS tmpdir, and no live store is read. Only the
// fixture's tables and the goals' two are compared, with a new store's, so a
// later step that adds a table of its own leaves this alone; the schema's
// number is never named, and the goals are proved through their routes.
import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoardHandle } from "../../src/server.ts";
import { Store } from "../../src/store.ts";
import { bootInProcess, postJson } from "../helpers/run-stream-harness.ts";
import { restoreServerLimitsFixture } from "../helpers/server-limits-fixture.ts";
import { ORCH, entryOf, readEntries } from "../helpers/wave-budgets.ts";
import { goalOf, postedGoal, readGoal, readGoals } from "../helpers/project-goals.ts";

const FIXTURE = join(import.meta.dir, "../fixtures/store-before-goals.sql");

/** The tables this step adds: a project's goals and their journal. */
const GOALS_TABLES = ["project_goal_journal", "project_goals"];

/** The project the fixture holds. */
const AGED_KEY = "9a0a1500-0000-4000-8000-0000009a0a15";

const handles: BoardHandle[] = [];
const scratchDirs: string[] = [];

afterEach(() => {
  while (handles.length > 0) handles.pop()!.stop();
  while (scratchDirs.length > 0) rmSync(scratchDirs.pop()!, { recursive: true, force: true });
  restoreServerLimitsFixture();
});

function scratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "store-before-goals-"));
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

/** `snap` narrowed to the tables named, so a table a later step adds is not compared. */
function only(snap: Snapshot, tables: string[]): Snapshot {
  const keep = <T>(record: Record<string, T>): Record<string, T> =>
    Object.fromEntries(Object.entries(record).filter(([table]) => tables.includes(table)));
  const indexes = Object.fromEntries(
    Object.entries(snap.indexes).filter(([, index]) => tables.includes((JSON.parse(index) as { table: string }).table)),
  );
  return { userVersion: snap.userVersion, columns: keep(snap.columns), indexes, rows: keep(snap.rows) };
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

describe("a store from the build before a project's goals", () => {
  test("opens keeping every row, gains two tables as a new store has them, empty, and a second open changes nothing", () => {
    const dbPath = agedStore();
    const before = snapshot(dbPath);
    expect(before.rows.queue_entries!.length).toBe(3);

    openAndClose(dbPath);
    const compared = [...Object.keys(before.columns), ...GOALS_TABLES];
    const after = only(snapshot(dbPath, before.columns), compared);
    expect(after.userVersion).toBeGreaterThan(before.userVersion);
    for (const table of Object.keys(before.rows)) {
      expect(after.rows[table], table).toEqual(before.rows[table]!);
    }
    for (const table of GOALS_TABLES) {
      expect(table in before.columns, `the old store has no ${table}`).toBe(false);
      expect(after.rows[table], `the store gains ${table}, empty`).toEqual([]);
    }

    const fresh = only(newStore(), compared);
    expect(sortedColumns(after.columns)).toEqual(sortedColumns(fresh.columns));
    expect(after.indexes).toEqual(fresh.indexes);

    const opened = snapshot(dbPath);
    openAndClose(dbPath);
    expect(snapshot(dbPath)).toEqual(opened);
  });

  test("once opened, the goals its CRs name read as undescribed, and it takes a goal read back with its journal, its CRs' goals unchanged", async () => {
    const dbPath = agedStore();
    openAndClose(dbPath);
    const h = boot(dbPath);
    const b = { h, key: AGED_KEY };
    const registered = await postJson(h, "/api/v2/agents/register", { projectKey: AGED_KEY, agentId: ORCH, role: "ORCHESTRATOR" });
    expect(registered.status, JSON.stringify(registered.body)).toBe(200);

    const held = await readGoals(b);
    expect(held.goals).toEqual([]);
    expect([...held.undescribed].sort()).toEqual(["at-a-glance", "speed"]);

    await postedGoal(b, { goal: "at-a-glance", promise: "The board shows what a project is doing, at a glance." });
    const listed = await readGoals(b);
    expect(goalOf(listed, "at-a-glance")).toMatchObject({
      promise: "The board shows what a project is doing, at a glance.",
      author: ORCH,
    });
    expect(listed.undescribed).toEqual(["speed"]);
    const one = await readGoal(b, "at-a-glance");
    expect(one.journal.length).toBe(1);
    expect(one.journal[0]).toMatchObject({ promise: "The board shows what a project is doing, at a glance.", author: ORCH });

    const q = await readEntries(b);
    expect(entryOf(q, "AGED-GOAL-1").goal).toBe("at-a-glance");
    expect(entryOf(q, "AGED-GOAL-2").goal).toBe("speed");
    expect(entryOf(q, "AGED-GOAL-3").goal).toBe("at-a-glance");
  });
});
