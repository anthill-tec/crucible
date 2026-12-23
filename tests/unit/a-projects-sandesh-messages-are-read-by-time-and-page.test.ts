// A project's Sandesh messages are read newest first by when they were sent, a
// tie by the order recorded (the later recorded first), filtered by time as
// the orchestrator events are (`since` inclusive, `until` exclusive, in epoch
// milliseconds against `sentAt`), and paged as they are: `limit` defaults to a
// hundred and is capped at a thousand, `next` is an opaque cursor present only
// while older messages remain, fed back as `before`, and `totalCount` counts
// every message the filters match. A bad filter or cursor is refused naming it.
//
// Every board runs in process on a ":memory:" store.
import { afterEach, describe, expect, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess } from "../helpers/run-stream-harness.ts";
import { errorOf } from "../helpers/agent-sessions.ts";
import { cursorOf } from "../helpers/orchestrator-events.ts";
import {
  filedMessage,
  mappedProject,
  readMessages,
  readMessagesRaw,
  sandeshMetadata,
  sandeshRecord,
  sentAtOf,
} from "../helpers/sandesh-messages.ts";
import type { MessageWire } from "../helpers/sandesh-messages.ts";

/** 2026-12-19T00:00:00Z. */
const T0 = Date.UTC(2026, 11, 19, 0, 0, 0);

const handles: BoardHandle[] = [];

afterEach(() => {
  while (handles.length > 0) handles.pop()!.stop();
});

function project(): { h: BoardHandle; key: string } {
  const h = bootInProcess();
  handles.push(h);
  return { h, key: mappedProject(h, "crucible", sandeshMetadata("Crucible", "Mainline - Crucible", "crucible-mainline")) };
}

/** File message `id` sent `seconds` after T0; answers its id. */
async function record(h: BoardHandle, id: number, seconds: number, subject = `message ${id}`): Promise<number> {
  await filedMessage(h, sandeshRecord({ id, sentAt: sentAtOf(T0 + seconds * 1_000), subject }));
  return id;
}

function ids(messages: MessageWire[]): number[] {
  return messages.map((message) => message.id);
}

describe("a project's Sandesh messages in time", () => {
  test("read newest first by when they were sent, whatever order they were filed in, a tie the later recorded first", async () => {
    const { h, key } = project();
    await record(h, 1, 30);
    await record(h, 2, 10);
    await record(h, 3, 20);
    await record(h, 4, 20);

    const page = await readMessages(h, key);
    expect(ids(page.messages)).toEqual([1, 4, 3, 2]);
    expect(page.messages.map((message) => message.sentAt)).toEqual([
      "2026-12-19T00:00:30Z",
      "2026-12-19T00:00:20Z",
      "2026-12-19T00:00:20Z",
      "2026-12-19T00:00:10Z",
    ]);
    expect(page.totalCount).toBe(4);
  });

  test("since is inclusive and until exclusive, against when each was sent", async () => {
    const { h, key } = project();
    await record(h, 10, 10);
    await record(h, 20, 20);
    await record(h, 30, 30);
    await record(h, 40, 40);
    const at = (seconds: number) => T0 + seconds * 1_000;

    const window = await readMessages(h, key, `since=${at(20)}&until=${at(40)}`);
    expect(ids(window.messages)).toEqual([30, 20]);
    expect(window.totalCount).toBe(2);
    expect(ids((await readMessages(h, key, `since=${at(40)}`)).messages)).toEqual([40]);
    expect(ids((await readMessages(h, key, `until=${at(10)}`)).messages)).toEqual([]);
    expect(ids((await readMessages(h, key, `until=${at(10) + 1}`)).messages)).toEqual([10]);
  });

  const bad: Array<[string, string]> = [
    ["since", "since=yesterday"],
    ["until", "until=soon"],
    ["before", "before=not%20a%20cursor!"],
  ];
  for (const [field, query] of bad) {
    test(`a bad ${field} is refused with a 400 naming it: ${query}`, async () => {
      const { h, key } = project();
      await record(h, 1, 1);
      const res = await readMessagesRaw(h, key, query);
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body.ok).toBe(false);
      expect(errorOf(res)).toContain(field);
    });
  }
});

describe("a project's Sandesh messages in pages", () => {
  test("give the newest hundred by default, the count of all, and a cursor to the rest, which follow on with none repeated", async () => {
    const { h, key } = project();
    const filed: number[] = [];
    for (let n = 1; n <= 130; n++) filed.push(await record(h, n, n));
    const newestFirst = [...filed].reverse();

    const first = await readMessages(h, key);
    expect(ids(first.messages)).toEqual(newestFirst.slice(0, 100));
    expect(first.totalCount).toBe(130);

    const rest = await readMessages(h, key, `before=${cursorOf(first.next)}`);
    expect(ids(rest.messages)).toEqual(newestFirst.slice(100));
    expect(rest.totalCount).toBe(130);
    expect(rest).not.toHaveProperty("next");
  });

  test("of a given limit follow on, filtered by time, the count every message the filter matches", async () => {
    const { h, key } = project();
    for (let n = 1; n <= 25; n++) await record(h, n, n);
    const since = T0 + 6 * 1_000;
    const wanted = Array.from({ length: 20 }, (_, i) => 25 - i);

    const pages: number[][] = [];
    const totals: number[] = [];
    let query = `since=${since}&limit=6`;
    for (;;) {
      const page = await readMessages(h, key, query);
      pages.push(ids(page.messages));
      totals.push(page.totalCount);
      if (page.next === undefined) break;
      query = `since=${since}&limit=6&before=${cursorOf(page.next)}`;
      expect(pages.length, "pages read").toBeLessThanOrEqual(4);
    }

    expect(pages.map((page) => page.length)).toEqual([6, 6, 6, 2]);
    expect(pages.flat()).toEqual(wanted);
    expect(totals).toEqual([20, 20, 20, 20]);
  });

  test("through messages sent at one second neither repeat nor skip one", async () => {
    const { h, key } = project();
    const tied: number[] = [];
    for (let n = 1; n <= 23; n++) tied.push(await record(h, 100 + n, 7));
    const later = await record(h, 200, 8);
    const earlier = await record(h, 300, 6);

    const seen: number[] = [];
    let page = await readMessages(h, key, "limit=4");
    seen.push(...ids(page.messages));
    for (let guard = 0; page.next !== undefined; guard++) {
      expect(guard, "pages read").toBeLessThan(10);
      page = await readMessages(h, key, `limit=4&before=${cursorOf(page.next)}`);
      seen.push(...ids(page.messages));
    }

    expect(seen).toEqual([later, ...[...tied].reverse(), earlier]);
    expect(new Set(seen).size).toBe(25);
  });

  test("never give more than a thousand on a page, whatever limit is asked", async () => {
    const { h, key } = project();
    for (let n = 1; n <= 1_001; n++) await record(h, n, n);

    const page = await readMessages(h, key, "limit=5000");

    expect(page.messages.length).toBe(1_000);
    expect(page.messages[0]!.id).toBe(1_001);
    expect(page.messages[999]!.id).toBe(2);
    expect(page.totalCount).toBe(1_001);
    const last = await readMessages(h, key, `limit=5000&before=${cursorOf(page.next)}`);
    expect(ids(last.messages)).toEqual([1]);
    expect(last).not.toHaveProperty("next");
  });
});
