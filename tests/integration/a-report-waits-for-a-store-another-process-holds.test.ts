// Feature: a report that arrives while another process holds the store's
// write lock waits briefly for it and isn't lost. While a lock is held for a
// moment (100 ms), a session's start and a Sandesh message posted meanwhile are
// answered as if nothing had happened, and each is stored once. A lock held far
// longer still ends in an answer within a second, never a hang: an accepted
// report is stored once, a refused one stores nothing and is stored once when
// sent again.
//
// Why no fake proves it: the lock's holder must be another PROCESS on the same
// store file. The board is single-threaded, so a lock taken inside the test's
// own process could never be waited out by it, and proves nothing.
//
// The board runs in process on a scratch store file; the holder is a child
// `bun` process that opens the same file, takes the write lock
// (`BEGIN IMMEDIATE`), prints when it took and released it, and commits.
// Every file is under a fresh OS tmpdir, removed after each test.
import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess as bootOnFile, send } from "../helpers/run-stream-harness.ts";
import { addProject, listSessions, startSession } from "../helpers/agent-sessions.ts";
import {
  mappedProject,
  postMessage,
  readMessages,
  sandeshMetadata,
  sandeshRecord,
  sentAtOf,
} from "../helpers/sandesh-messages.ts";
import { restoreServerLimitsFixture, serverConfigDir } from "../helpers/server-limits-fixture.ts";

const handles: BoardHandle[] = [];
const children: Array<ReturnType<typeof Bun.spawn>> = [];

afterEach(async () => {
  while (children.length > 0) {
    const child = children.pop()!;
    child.kill();
    await child.exited;
  }
  while (handles.length > 0) handles.pop()!.stop();
  restoreServerLimitsFixture();
});

/** The lock holder: opens the store, takes its write lock, holds it `HOLD_MS`, commits. */
const HOLDER = `
import { Database } from "bun:sqlite";
const db = new Database(process.env.HOLD_DB, { create: false, readwrite: true });
db.exec("PRAGMA busy_timeout = 5000");
db.exec("BEGIN IMMEDIATE");
console.log("locked " + Date.now());
await Bun.sleep(Number(process.env.HOLD_MS));
db.exec("COMMIT");
console.log("released " + Date.now());
db.close();
`;

interface Holder {
  child: ReturnType<typeof Bun.spawn>;
  out: { text: string };
  drained: Promise<void>;
}

/** A board on a scratch store file, its configuration beside it. */
function boardOnFile(): { h: BoardHandle; dbPath: string; dir: string } {
  const dir = serverConfigDir();
  const dbPath = join(dir, "crucible.db");
  const h = bootOnFile(dbPath);
  handles.push(h);
  return { h, dbPath, dir };
}

async function collect(stream: ReadableStream<Uint8Array>, into: { text: string }): Promise<void> {
  const decoder = new TextDecoder();
  const reader = stream.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    into.text += decoder.decode(value, { stream: true });
  }
}

/** Start a holder on `dbPath` for `holdMs`, and wait until it holds the lock. */
async function holdLock(dir: string, dbPath: string, holdMs: number): Promise<Holder> {
  const script = join(dir, "hold-lock.ts");
  writeFileSync(script, HOLDER);
  const child = Bun.spawn({
    cmd: ["bun", "run", "--no-env-file", script],
    env: { ...process.env, HOLD_DB: dbPath, HOLD_MS: String(holdMs) },
    stdout: "pipe",
    stderr: "pipe",
  });
  children.push(child);
  const out = { text: "" };
  const err = { text: "" };
  const drained = Promise.all([collect(child.stdout, out), collect(child.stderr, err)]).then(() => undefined);
  const deadline = Date.now() + 30_000;
  while (!out.text.includes("locked ") && Date.now() < deadline) await Bun.sleep(1);
  expect(out.text.includes("locked ") ? "" : `the holder took no lock within 30s:\n${out.text}\n${err.text}`).toBe("");
  return { child, out, drained };
}

/** When the holder released the lock, epoch ms, once it has exited. */
async function releasedAt(holder: Holder): Promise<number> {
  await holder.child.exited;
  await holder.drained;
  const match = holder.out.text.match(/released (\d+)/);
  expect(match, holder.out.text).not.toBeNull();
  return Number(match![1]);
}

describe("a report posted while another process holds the store for a moment", () => {
  test("a session's start is answered 201 as if nothing had happened, and is stored once", async () => {
    const { h, dbPath, dir } = boardOnFile();
    const key = addProject(h, "locked-subject");

    const holder = await holdLock(dir, dbPath, 100);
    const postedAt = Date.now();
    const res = await startSession(h, { projectKey: key, agentId: "lock-red", role: "RED", startedAt: postedAt });
    const released = await releasedAt(holder);

    // The report met the lock: it was posted before the holder let go.
    expect(postedAt).toBeLessThan(released);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.ok).toBe(true);
    const sessions = await listSessions(h, key);
    expect(sessions.map((entry) => [entry.id, entry.agentId])).toEqual([[res.body.session as string, "lock-red"]]);
  }, 60_000);

  test("a Sandesh message is answered 201 changed as if nothing had happened, and is stored once", async () => {
    const { h, dbPath, dir } = boardOnFile();
    const crucible = mappedProject(h, "crucible", sandeshMetadata("Crucible", "Mainline - Crucible", "crucible-mainline"));
    const record = sandeshRecord({ sentAt: sentAtOf(Date.now()) });

    const holder = await holdLock(dir, dbPath, 100);
    const postedAt = Date.now();
    const res = await postMessage(h, record);
    const released = await releasedAt(holder);

    expect(postedAt).toBeLessThan(released);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.ok).toBe(true);
    expect(res.body.changed).toBe(true);
    const page = await readMessages(h, crucible);
    expect(page.totalCount).toBe(1);
    expect(page.messages.map((message) => [message.store, message.id])).toEqual([[record.store as string, record.id as number]]);
  }, 60_000);
});

/** POST `body` to `route` on the board, answering the response itself, its headers included. */
function post(h: BoardHandle, route: string, body: unknown): Promise<Response> {
  return send(h, route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

/**
 * The answer to a write whose wait for the store ran out: 503, the status that
 * says to try again, with `Retry-After` in whole seconds, and a body that says
 * the board was busy and to send it again.
 */
async function expectBusyAnswer(res: Response): Promise<void> {
  const text = await res.text();
  expect(res.status, `the answer: ${res.status} ${JSON.stringify(text)}`).toBe(503);
  const body = JSON.parse(text) as Record<string, unknown>;
  expect(body.ok).toBe(false);
  expect(typeof body.error, text).toBe("string");
  expect(body.error as string).toMatch(/busy/i);
  expect(body.error as string).toMatch(/again/i);
  expect(res.headers.get("retry-after"), "Retry-After").toMatch(/^[1-9]\d*$/);
}

describe("a write whose wait for a held store runs out says the board was busy and to send it again", () => {
  test("a session's start is answered 503 busy, send it again, with Retry-After; stores nothing; and sent again once the lock goes, is stored once", async () => {
    const { h, dbPath, dir } = boardOnFile();
    const key = addProject(h, "busy-session-subject");

    const holder = await holdLock(dir, dbPath, 2_000);
    const res = await post(h, "/api/v2/sessions/start", { projectKey: key, agentId: "busy-red", role: "RED" });
    await expectBusyAnswer(res);
    await releasedAt(holder);

    expect(await listSessions(h, key)).toEqual([]);
    const again = await startSession(h, { projectKey: key, agentId: "busy-red", role: "RED" });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    expect((await listSessions(h, key)).map((entry) => entry.agentId)).toEqual(["busy-red"]);
  }, 60_000);

  test("an agent's registration is answered 503 busy, send it again, with Retry-After", async () => {
    const { h, dbPath, dir } = boardOnFile();
    const key = addProject(h, "busy-register-subject");

    const holder = await holdLock(dir, dbPath, 2_000);
    const res = await post(h, "/api/v2/agents/register", { projectKey: key, agentId: "busy-orch", role: "ORCHESTRATOR" });
    await expectBusyAnswer(res);
    await releasedAt(holder);
  }, 60_000);

  test("a Sandesh message is answered 503 busy, send it again, with Retry-After, and is not filed", async () => {
    const { h, dbPath, dir } = boardOnFile();
    const crucible = mappedProject(h, "crucible", sandeshMetadata("Crucible", "Mainline - Crucible", "crucible-mainline"));
    const record = sandeshRecord({ sentAt: sentAtOf(Date.now()) });

    const holder = await holdLock(dir, dbPath, 2_000);
    const res = await post(h, "/api/v2/messages", record);
    await expectBusyAnswer(res);
    await releasedAt(holder);

    expect((await readMessages(h, crucible)).totalCount).toBe(0);
  }, 60_000);
});

describe("a report posted while another process holds the store far longer", () => {
  test("is answered within a second, not left hanging; once the lock goes the session is stored exactly once, sent again only if it was refused", async () => {
    const { h, dbPath, dir } = boardOnFile();
    const key = addProject(h, "long-locked-subject");

    const holder = await holdLock(dir, dbPath, 5_000);
    const postedAt = performance.now();
    const res = await startSession(h, { projectKey: key, agentId: "long-lock-red", role: "RED" });
    const tookMs = performance.now() - postedAt;

    expect(tookMs).toBeLessThan(1_000);
    // The holder held the lock for 5 s, so the answer came while it still held it.
    await releasedAt(holder);

    if (res.status === 201) {
      // Accepted: it is not lost, and not doubled.
      expect((await listSessions(h, key)).map((entry) => entry.agentId)).toEqual(["long-lock-red"]);
    } else {
      // Refused: it says so, stores nothing, and the same report sent again is stored once.
      expect(res.status, JSON.stringify(res.body)).toBeGreaterThanOrEqual(400);
      expect(res.body.ok, JSON.stringify(res.body)).not.toBe(true);
      expect(await listSessions(h, key)).toEqual([]);
      const again = await startSession(h, { projectKey: key, agentId: "long-lock-red", role: "RED" });
      expect(again.status, JSON.stringify(again.body)).toBe(201);
      expect((await listSessions(h, key)).map((entry) => entry.agentId)).toEqual(["long-lock-red"]);
    }
  }, 60_000);
});
