// A store the build before wave budgets wrote opens on this build, keeps every
// row it had, and gains every table, column and index a new store has. A
// second open changes nothing. Its sessions' spend then reads against their
// caps on their CR, and its waves take a budget that is read back. It takes a
// plan's quota reports too, and a session start that names its plan.
//
// The old store is `tests/fixtures/store-before-wave-budgets.sql`: a project,
// its orchestrator's live row, release 1.1.0 proposed with CRs `AGED-BUD-1`
// and `AGED-BUD-2` planned into wave 13 and sequenced AGED-BUD-2 first, a RED
// session on `AGED-BUD-1` on acme/flat with 3,000,000 input tokens and a $2.00
// cap, and a VERIFY session on `AGED-BUD-1` with no tokens and no cap. It is
// that build's own schema and rows, generated once through that build's
// `Store` and dumped, and is loaded into a scratch file under a fresh OS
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
import { bootInProcess, postJson } from "../helpers/run-stream-harness.ts";
import { restoreServerLimitsFixture, serverConfigDir, writeRaw } from "../helpers/server-limits-fixture.ts";
import {
  FLAT_PRICES,
  boardUsd,
  ORCH,
  entryOf,
  readEntries,
  readQueue,
  sequenced,
  spendOf,
  waveOf,
} from "../helpers/wave-budgets.ts";
import { listSessions, readSession } from "../helpers/agent-sessions.ts";
import { DISPATCHER, partOf, planOf, planSession, readPlans, reportQuota, sharesOf, windowOf } from "../helpers/plan-quota.ts";

const FIXTURE = join(import.meta.dir, "../fixtures/store-before-wave-budgets.sql");

/** The project the fixture holds. */
const AGED_KEY = "b0d6e700-0000-4000-8000-0000000b0d6e";

const handles: BoardHandle[] = [];
const scratchDirs: string[] = [];

afterEach(() => {
  while (handles.length > 0) handles.pop()!.stop();
  while (scratchDirs.length > 0) rmSync(scratchDirs.pop()!, { recursive: true, force: true });
  restoreServerLimitsFixture();
});

function scratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "store-before-wave-budgets-"));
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

describe("a store from the build before wave budgets", () => {
  test("opens keeping every row, gains a new store's tables and indexes, a second open changes nothing, and then reads its CR's spend and takes a wave budget", async () => {
    const dbPath = agedStore();
    const before = snapshot(dbPath);
    expect(before.rows.agent_sessions!.length).toBe(2);
    expect(before.rows.queue_entries!.length).toBe(2);

    openAndClose(dbPath);
    const after = snapshot(dbPath, before.columns);
    expect(after.userVersion).toBe(SCHEMA_VERSION);
    for (const table of Object.keys(before.rows)) {
      expect(after.rows[table], table).toEqual(before.rows[table]!);
    }
    const fresh = newStore();
    expect(sortedColumns(after.columns)).toEqual(sortedColumns(fresh.columns));
    expect(after.indexes).toEqual(fresh.indexes);

    const opened = snapshot(dbPath);
    openAndClose(dbPath);
    expect(snapshot(dbPath)).toEqual(opened);

    // Once opened, the aged sessions are priced through the board's own file.
    writeRaw(serverConfigDir(), FLAT_PRICES);
    const b = { h: boot(dbPath), key: AGED_KEY };

    const spend = spendOf(await readEntries(b), "AGED-BUD-1");
    expect(boardUsd(spend)).toBeCloseTo(3, 9);
    expect(spend.capUsd).toBeCloseTo(2, 9);
    expect(spend.sessions).toBe(2);
    expect(spend.unpriced).toBe(1);
    expect(spend.uncapped).toBe(1);
    expect(spend.over).toBe(true);
    const wave = waveOf(await readQueue(b), "1.1.0", "13");
    expect(wave).not.toHaveProperty("budget");
    expect(wave.budgetJournal).toEqual([]);

    await sequenced(b, { release: "1.1.0", wave: "13", budget: 4 });
    const budgeted = await readQueue(b);
    const read = waveOf(budgeted, "1.1.0", "13");
    expect(read.budget?.usd).toBe(4);
    expect(read.budget?.author).toBe(ORCH);
    expect(boardUsd(read.spend)).toBeCloseTo(3, 9);
    expect(read.spend?.over).toBe(false);
    expect(entryOf(budgeted, "AGED-BUD-2").seq).toBeLessThan(entryOf(budgeted, "AGED-BUD-1").seq);
  });

  test("once opened takes a plan's quota reports, and a session naming its plan takes its share beside the held sessions, which name none", async () => {
    const dbPath = agedStore();
    openAndClose(dbPath);
    writeRaw(serverConfigDir(), FLAT_PRICES);
    const h = boot(dbPath);
    const registered = await postJson(h, "/api/v2/agents/register", { projectKey: AGED_KEY, agentId: DISPATCHER, role: "ORCHESTRATOR" });
    expect(registered.status, JSON.stringify(registered.body)).toBe(200);

    const held = await listSessions(h, AGED_KEY);
    expect(held.length).toBe(2);
    for (const session of held) expect(session, session.agentId).not.toHaveProperty("plan");

    const resetsAt = Date.now() + 7 * 86_400_000;
    await reportQuota(h, AGED_KEY, "acme", "pro", [{ name: "week", usedPercent: 4, resetsAt }]);
    const id = await planSession(h, AGED_KEY, 1, { plan: "pro" });
    expect((await readSession(h, AGED_KEY, id)).plan).toBe("pro");
    await reportQuota(h, AGED_KEY, "acme", "pro", [{ name: "week", usedPercent: 10, resetsAt }]);

    const plan = planOf(await readPlans(h), "acme", "pro");
    expect(plan.projectKey).toBe(AGED_KEY);
    const shares = sharesOf(windowOf(plan, "week"));
    expect(partOf(shares, AGED_KEY)).toBeCloseTo(6, 9);
    expect(shares.outside).toBeCloseTo(4, 9);
  });
});
