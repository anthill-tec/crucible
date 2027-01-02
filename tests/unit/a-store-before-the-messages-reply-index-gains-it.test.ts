// A store the build before the messages' reply index wrote opens on this
// build, keeps every row it had, and gains the one index the timeline's read
// finds each message's answers by, as a new store has it; nothing else in the
// store changes. A second open changes nothing. The timeline then gives each
// message of the old store what it answers and when it was first answered.
//
// The old store is `tests/fixtures/store-before-message-replies.sql` (schema
// 36): a project Sandesh knows as Crucible, and five messages filed on a
// fixed clock (2026-12-31 08:00Z): Genesis asks 501 at 08:01; we answer it by
// 503 at 08:05 (filed first) and by 502 at 08:03; another store's 501 at
// 08:02, which nothing answers; Genesis asks 504 at 08:06. It is that build's
// own schema and rows, generated once through that build's `Store` and
// dumped; it is loaded into a scratch file under a fresh OS tmpdir, and no
// live store is read. Nothing here names the new index: the gained schema is
// compared with a new store's.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoardHandle } from "../../src/server.ts";
import { SCHEMA_VERSION, Store } from "../../src/store.ts";
import { bootInProcess, send } from "../helpers/run-stream-harness.ts";

const FIXTURE = join(import.meta.dir, "../fixtures/store-before-message-replies.sql");

/** The project the fixture holds. */
const AGED_KEY = "a9ed0036-0000-4000-8000-00000a9ed036";
/** The fixture's two Sandesh stores. */
const STORE = "5a7d3e1f-2b4c-4d6e-8f01-a2b3c4d5e6f7";
const OTHER = "0b7e5d2c-9a41-4c3f-8e6d-1f2a3b4c5d6e";

/** The fixture's clock: 2026-12-31T08:00:00Z. */
const T0 = Date.UTC(2026, 11, 31, 8, 0, 0);
const MINUTE = 60_000;

const handles: BoardHandle[] = [];
const scratchDirs: string[] = [];

afterEach(() => {
  setSystemTime();
  while (handles.length > 0) handles.pop()!.stop();
  while (scratchDirs.length > 0) rmSync(scratchDirs.pop()!, { recursive: true, force: true });
});

function scratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "store-before-message-replies-"));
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
  /** Each table's rows, as JSON, sorted. */
  rows: Record<string, string[]>;
}

/** The store at `dbPath`, read raw. */
function snapshot(dbPath: string): Snapshot {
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
      rows[table] = raw
        .query<Record<string, unknown>, []>("SELECT * FROM " + identifier(table))
        .all()
        .map((row) => JSON.stringify(row))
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
  // SAFETY: the Store keeps its handle as `db`; it is closed so the file can be read raw.
  (store as unknown as { db: Database }).db.close();
}

/** A store this build creates, read raw. */
function newStore(): Snapshot {
  const dbPath = join(scratchDir(), "new.db");
  openAndClose(dbPath);
  return snapshot(dbPath);
}

/** `snap` narrowed to the tables `tablesOf` names, so tables a later step adds are not compared. */
function only(snap: Snapshot, tablesOf: Record<string, string[]>): Snapshot {
  const keep = <T>(record: Record<string, T>): Record<string, T> =>
    Object.fromEntries(Object.entries(record).filter(([table]) => table in tablesOf));
  const indexes = Object.fromEntries(
    Object.entries(snap.indexes).filter(([, index]) => (JSON.parse(index) as { table: string }).table in tablesOf),
  );
  return { userVersion: snap.userVersion, columns: keep(snap.columns), indexes, rows: keep(snap.rows) };
}

interface MessageRead {
  store: string;
  id: number;
  inReplyTo?: number;
  answeredAt?: number;
}

describe("a store from the build before the messages' reply index", () => {
  test("opens keeping every row and every column, gains exactly one index on the messages as a new store has it, and a second open changes nothing", () => {
    const dbPath = agedStore();
    const before = snapshot(dbPath);
    expect(before.rows.sandesh_messages!.length).toBe(5);

    openAndClose(dbPath);
    const after = only(snapshot(dbPath), before.columns);
    expect(after.userVersion).toBeGreaterThan(before.userVersion);
    expect(after.userVersion).toBe(SCHEMA_VERSION);
    expect(after.rows).toEqual(before.rows);
    expect(after.columns).toEqual(before.columns);
    const gained = Object.keys(after.indexes).filter((name) => !(name in before.indexes));
    expect(gained.length).toBe(1);
    expect(JSON.parse(after.indexes[gained[0]!]!).table).toBe("sandesh_messages");
    for (const name of Object.keys(before.indexes)) expect(after.indexes[name], name).toBe(before.indexes[name]!);
    expect(after.indexes).toEqual(only(newStore(), before.columns).indexes);

    const opened = snapshot(dbPath);
    openAndClose(dbPath);
    expect(snapshot(dbPath)).toEqual(opened);
  });

  test("its messages then read with what they answer and when each was first answered, in its own store", async () => {
    const dbPath = agedStore();
    setSystemTime(new Date(T0 + 30 * MINUTE));
    const handle = bootInProcess(dbPath);
    handles.push(handle);
    const res = await send(
      handle,
      `/api/v2/projects/${AGED_KEY}/timeline?since=${T0}&until=${T0 + 10 * MINUTE}`,
    );
    expect(res.status).toBe(200);
    const messages = ((await res.json()) as { messages: MessageRead[] }).messages;
    const of = (id: number, store = STORE): MessageRead => messages.find((m) => m.id === id && m.store === store)!;
    expect(of(501).answeredAt, "501 was first answered by 502 at 08:03").toBe(T0 + 3 * MINUTE);
    expect(of(502).inReplyTo).toBe(501);
    expect(of(503).inReplyTo).toBe(501);
    expect("answeredAt" in of(501, OTHER), "nothing of its own store answers the other store's 501").toBe(false);
    expect("answeredAt" in of(504)).toBe(false);
  });
});
