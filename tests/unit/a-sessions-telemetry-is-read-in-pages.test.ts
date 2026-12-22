// One session's read gives its newest state and spend reports, at most a
// hundred, newest first, and how many it holds in all; the older ones are read
// in pages, none missed or repeated while new ones arrive.
//
// The wire, as this suite pins it:
//   GET /api/v2/projects/<key>/sessions/<id>
//     → session.telemetry       the newest reports, at most 100, newest first
//       session.telemetryCount  how many reports the session holds in all
//       session.telemetryNext   present only when older reports remain: the
//                               cursor the next page is read from
//   GET /api/v2/projects/<key>/sessions/<id>/telemetry?before=<cursor>&limit=<n>
//     → 200 {ok, telemetry, totalCount, next?}: the reports older than the
//       cursor (the newest when no cursor is given), at most `limit`, newest
//       first; `totalCount` is every report the session holds now, and `next`
//       the cursor of the page after, absent on the last page.
//
// Every board runs in process on a ":memory:" store. The server's
// configuration directory is a scratch one whose operator file sets the
// telemetry cap well above the reports here. The clock is fixed with
// bun:test's `setSystemTime`, which the in-process board reads too.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, send } from "../helpers/run-stream-harness.ts";
import { restoreServerLimitsFixture, serverConfigDir, writeConfig } from "../helpers/server-limits-fixture.ts";
import { addProject, readSession, reportState, startedSession } from "../helpers/agent-sessions.ts";
import type { TelemetryEntry } from "../helpers/agent-sessions.ts";

/** 2026-12-24T15:00:00Z. */
const T0 = Date.UTC(2026, 11, 24, 15, 0, 0);

const handles: BoardHandle[] = [];

afterEach(() => {
  setSystemTime();
  while (handles.length > 0) handles.pop()!.stop();
  restoreServerLimitsFixture();
});

/** A project with one GREEN session started at T0, its telemetry capped at 10,000 reports. */
async function session(): Promise<{ h: BoardHandle; key: string; id: string }> {
  writeConfig(serverConfigDir(), {
    telemetry_retention: {
      description: "Session state and spend reports kept per project.",
      recommended: 10_000,
      min: 1,
      max: 1_000_000,
      value: 10_000,
    },
  });
  setSystemTime(new Date(T0));
  const h = bootInProcess();
  handles.push(h);
  const key = addProject(h);
  const id = await startedSession(h, { projectKey: key, agentId: "alpha-green", role: "GREEN", startedAt: T0 });
  return { h, key, id };
}

/** Report `n`'s state and message. */
function stateOf(n: number): { state: string; message: string } {
  return { state: n % 2 === 0 ? "blocked" : "working", message: `report ${n}` };
}

/** Report `n` as a read gives it: its state and message, at T0 + n ms. */
function entry(n: number): TelemetryEntry {
  return { kind: "state", ...stateOf(n), at: T0 + n };
}

/** Reports `from` to `to`, in order, each on its own millisecond. */
async function report(h: BoardHandle, key: string, id: string, from: number, to: number): Promise<void> {
  for (let n = from; n <= to; n++) {
    setSystemTime(new Date(T0 + n));
    const res = await reportState(h, { projectKey: key, session: id, ...stateOf(n) });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  }
}

/** Reports `from` down to `to`, newest first, as a read gives them. */
function newestFirst(from: number, to: number): TelemetryEntry[] {
  const out: TelemetryEntry[] = [];
  for (let n = from; n >= to; n--) out.push(entry(n));
  return out;
}

interface Page {
  telemetry: TelemetryEntry[];
  totalCount: number;
  next?: unknown;
}

async function page(h: BoardHandle, key: string, id: string, query: string): Promise<Page> {
  const res = await send(h, `/api/v2/projects/${key}/sessions/${encodeURIComponent(id)}/telemetry?${query}`);
  const text = await res.text();
  expect(res.status, text).toBe(200);
  const body = JSON.parse(text) as Record<string, unknown>;
  expect(body.ok).toBe(true);
  expect(Array.isArray(body.telemetry), text).toBe(true);
  return body as unknown as Page;
}

function cursor(value: unknown): string {
  expect(value === undefined || value === null, "a cursor to the next page").toBe(false);
  return encodeURIComponent(String(value));
}

describe("one session's read", () => {
  test("gives its newest hundred reports, newest first, how many it holds in all, and where the older ones are read from", async () => {
    const { h, key, id } = await session();
    await report(h, key, id, 1, 250);

    const read = await readSession(h, key, id);

    expect(read.telemetry).toEqual(newestFirst(250, 151));
    expect(read.telemetryCount).toBe(250);
    cursor(read.telemetryNext);
  });

  test("of a session holding fewer than a hundred reports gives them all, its count, and no next page", async () => {
    const { h, key, id } = await session();
    await report(h, key, id, 1, 3);

    const read = await readSession(h, key, id);

    expect(read.telemetry).toEqual(newestFirst(3, 1));
    expect(read.telemetryCount).toBe(3);
    expect(read).not.toHaveProperty("telemetryNext");
  });

  test("of a session never reported on gives no reports, a count of 0, and no next page", async () => {
    const { h, key, id } = await session();

    const read = await readSession(h, key, id);

    expect(read.telemetry).toEqual([]);
    expect(read.telemetryCount).toBe(0);
    expect(read).not.toHaveProperty("telemetryNext");
  });
});

describe("the older reports, read in pages", () => {
  test("follow on from the session's read, none missed or repeated while new reports arrive", async () => {
    const { h, key, id } = await session();
    await report(h, key, id, 1, 250);
    const read = await readSession(h, key, id);
    let next: unknown = read.telemetryNext;

    // New reports arrive between the read and the pages, and between pages.
    await report(h, key, id, 251, 257);
    const older: TelemetryEntry[] = [];
    const sizes: number[] = [];
    const totals: number[] = [];
    while (next !== undefined) {
      const got = await page(h, key, id, `before=${cursor(next)}&limit=40`);
      older.push(...got.telemetry);
      sizes.push(got.telemetry.length);
      totals.push(got.totalCount);
      next = got.next;
      if (sizes.length === 2) await report(h, key, id, 258, 260);
      expect(sizes.length, "pages read").toBeLessThanOrEqual(4);
    }

    expect(older).toEqual(newestFirst(150, 1));
    expect(sizes).toEqual([40, 40, 40, 30]);
    expect(totals).toEqual([257, 257, 260, 260]);
  });

  test("with no cursor start from the newest report", async () => {
    const { h, key, id } = await session();
    await report(h, key, id, 1, 90);

    const first = await page(h, key, id, "limit=40");
    const second = await page(h, key, id, `before=${cursor(first.next)}&limit=40`);
    const last = await page(h, key, id, `before=${cursor(second.next)}&limit=40`);

    expect(first.telemetry).toEqual(newestFirst(90, 51));
    expect(second.telemetry).toEqual(newestFirst(50, 11));
    expect(last.telemetry).toEqual(newestFirst(10, 1));
    expect([first.totalCount, second.totalCount, last.totalCount]).toEqual([90, 90, 90]);
    expect(last).not.toHaveProperty("next");
  });
});
