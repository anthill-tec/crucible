// A project's orchestrator events are read newest first by their time, a tie
// by the order recorded (the later recorded first), filtered by cycle, CR and
// time (`since` inclusive, `until` exclusive), the filters combined. Another
// project's events never show. The read is paged as a session's telemetry is:
// `limit` defaults to a hundred and is capped at a thousand, `next` is an
// opaque cursor present only while older events remain, fed back as `before`,
// and `totalCount` counts every event the filters match. Paging through ties
// neither repeats nor skips an event. A bad filter or cursor is refused naming
// it; an unknown project is answered as the sessions read answers it.
//
// Every board runs in process on a ":memory:" store; the clock is fixed with
// bun:test's `setSystemTime`, which the in-process board reads too.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, send } from "../helpers/run-stream-harness.ts";
import { activeCycle, addProject, errorOf } from "../helpers/agent-sessions.ts";
import { cursorOf, readEvents, readEventsRaw, recordedEvent } from "../helpers/orchestrator-events.ts";
import type { OrchestratorEventWire } from "../helpers/orchestrator-events.ts";

/** 2026-12-28T08:00:00Z. */
const T0 = Date.UTC(2026, 11, 28, 8, 0, 0);

const handles: BoardHandle[] = [];

afterEach(() => {
  setSystemTime();
  while (handles.length > 0) handles.pop()!.stop();
});

function project(): { h: BoardHandle; key: string } {
  setSystemTime(new Date(T0 + 60_000));
  const h = bootInProcess();
  handles.push(h);
  return { h, key: addProject(h) };
}

/** Record an event at `at`; answers the event as the read must give it. */
async function record(
  h: BoardHandle,
  key: string,
  at: number,
  fields: { type?: string; text?: string; cycleId?: number; cr?: string } = {},
  reads: { cr?: string } = {},
): Promise<OrchestratorEventWire> {
  const type = fields.type ?? "ruling asked";
  const text = fields.text ?? `at ${at - T0}`;
  const id = await recordedEvent(h, { projectKey: key, type, reporter: "mainline", text, at, ...fields });
  const cr = reads.cr ?? fields.cr;
  return {
    id,
    type,
    reporter: "mainline",
    text,
    at,
    ...(fields.cycleId !== undefined ? { cycleId: fields.cycleId } : {}),
    ...(cr !== undefined ? { cr } : {}),
  };
}

describe("a project's orchestrator events", () => {
  test("read newest first by their time, whatever order they were posted in, a tie the later recorded first", async () => {
    const { h, key } = project();
    const middle = await record(h, key, T0 + 20);
    const oldest = await record(h, key, T0 + 10);
    const newest = await record(h, key, T0 + 30);
    const tiedFirst = await record(h, key, T0 + 20, { text: "tied, recorded second" });

    const page = await readEvents(h, key);

    expect(page.events).toEqual([newest, tiedFirst, middle, oldest]);
    expect(page.totalCount).toBe(4);
    expect(page).not.toHaveProperty("next");
  });

  test("of a project that holds none read empty, a count of 0 and no next page", async () => {
    const { h, key } = project();
    const page = await readEvents(h, key);
    expect(page.events).toEqual([]);
    expect(page.totalCount).toBe(0);
    expect(page).not.toHaveProperty("next");
  });

  test("never show another project's events", async () => {
    const { h, key } = project();
    const other = addProject(h, "other-subject");
    const ours = await record(h, key, T0 + 1, { cr: "SHARED-1" });
    const theirs = await record(h, other, T0 + 2, { cr: "SHARED-1" });

    expect((await readEvents(h, key)).events).toEqual([ours]);
    expect((await readEvents(h, key, "cr=SHARED-1")).events).toEqual([ours]);
    expect((await readEvents(h, other)).events).toEqual([theirs]);
  });
});

describe("the read's filters", () => {
  test("by cycle, by CR (an event naming only a cycle matching its cycle's CR), and by time, combined", async () => {
    const { h, key } = project();
    const alpha = activeCycle(h, key, "ALPHA-1");
    const beta = activeCycle(h, key, "BETA-2");
    const a1 = await record(h, key, T0 + 1, { cycleId: alpha.cycleId }, { cr: "ALPHA-1" });
    const a2 = await record(h, key, T0 + 2, { cr: "ALPHA-1" });
    const b3 = await record(h, key, T0 + 3, { cycleId: beta.cycleId, cr: "BETA-2" });
    const a4 = await record(h, key, T0 + 4, { cycleId: alpha.cycleId, cr: "ALPHA-1" });
    const none5 = await record(h, key, T0 + 5);

    expect((await readEvents(h, key, `cycleId=${alpha.cycleId}`)).events).toEqual([a4, a1]);
    const byCr = await readEvents(h, key, "cr=ALPHA-1");
    expect(byCr.events).toEqual([a4, a2, a1]);
    expect(byCr.totalCount).toBe(3);
    expect((await readEvents(h, key, "cr=BETA-2")).events).toEqual([b3]);
    expect((await readEvents(h, key, `cr=ALPHA-1&since=${T0 + 2}`)).events).toEqual([a4, a2]);
    expect((await readEvents(h, key, `cycleId=${alpha.cycleId}&cr=ALPHA-1&until=${T0 + 4}`)).events).toEqual([a1]);
    expect((await readEvents(h, key, `cycleId=${beta.cycleId}&cr=ALPHA-1`)).events).toEqual([]);
    expect((await readEvents(h, key)).events).toEqual([none5, a4, b3, a2, a1]);
  });

  test("since is inclusive and until exclusive", async () => {
    const { h, key } = project();
    const e10 = await record(h, key, T0 + 10);
    const e20 = await record(h, key, T0 + 20);
    const e30 = await record(h, key, T0 + 30);
    const e40 = await record(h, key, T0 + 40);

    const window = await readEvents(h, key, `since=${T0 + 20}&until=${T0 + 40}`);
    expect(window.events).toEqual([e30, e20]);
    expect(window.totalCount).toBe(2);
    expect((await readEvents(h, key, `since=${T0 + 40}`)).events).toEqual([e40]);
    expect((await readEvents(h, key, `until=${T0 + 10}`)).events).toEqual([]);
    expect((await readEvents(h, key, `until=${T0 + 11}`)).events).toEqual([e10]);
  });

  const bad: Array<[string, string]> = [
    ["cycleId", "cycleId=three"],
    ["cycleId", "cycleId=1.5"],
    ["since", "since=yesterday"],
    ["until", "until=soon"],
    ["before", "before=not%20a%20cursor!"],
  ];
  for (const [field, query] of bad) {
    test(`a bad ${field} is refused with a 400 naming it: ${query}`, async () => {
      const { h, key } = project();
      await record(h, key, T0 + 1);
      const res = await readEventsRaw(h, key, query);
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body.ok).toBe(false);
      expect(errorOf(res)).toContain(field.toLowerCase());
    });
  }
});

describe("the read of an unknown project", () => {
  test("is answered as the sessions read answers it", async () => {
    const { h } = project();
    for (const key of [crypto.randomUUID(), "not-a-key"]) {
      const sessions = await send(h, `/api/v2/projects/${key}/sessions`);
      const sessionsBody = (await sessions.json()) as Record<string, unknown>;
      const events = await readEventsRaw(h, key);

      expect(events.status).toBe(sessions.status);
      expect(events.body.ok).toBe(false);
      expect(events.body.error).toBe(sessionsBody.error);
    }
    const unknown = crypto.randomUUID();
    const res = await readEventsRaw(h, unknown);
    expect(res.status).toBe(404);
    expect(errorOf(res)).toBe(`unknown project: ${unknown}`);
  });
});

describe("the read in pages", () => {
  test("gives the newest hundred by default, the count of all, and a cursor to the rest, which follow on with none repeated", async () => {
    const { h, key } = project();
    const recorded: OrchestratorEventWire[] = [];
    for (let n = 1; n <= 130; n++) recorded.push(await record(h, key, T0 + n));
    const newestFirst = [...recorded].reverse();

    const first = await readEvents(h, key);
    expect(first.events).toEqual(newestFirst.slice(0, 100));
    expect(first.totalCount).toBe(130);

    const rest = await readEvents(h, key, `before=${cursorOf(first.next)}`);
    expect(rest.events).toEqual(newestFirst.slice(100));
    expect(rest.totalCount).toBe(130);
    expect(rest).not.toHaveProperty("next");
  });

  test("of a given limit follow on, filtered, the count every event the filters match", async () => {
    const { h, key } = project();
    const wanted: OrchestratorEventWire[] = [];
    for (let n = 1; n <= 25; n++) {
      if (n % 3 === 0) await record(h, key, T0 + n, { cr: "NOISE-9" });
      else wanted.push(await record(h, key, T0 + n, { cr: "ALPHA-1" }));
    }
    const newestFirst = [...wanted].reverse();
    expect(newestFirst.length).toBe(17);

    const pages: OrchestratorEventWire[][] = [];
    const totals: number[] = [];
    let next: unknown;
    let query = "cr=ALPHA-1&limit=5";
    for (;;) {
      const page = await readEvents(h, key, query);
      pages.push(page.events);
      totals.push(page.totalCount);
      next = page.next;
      if (next === undefined) break;
      query = `cr=ALPHA-1&limit=5&before=${cursorOf(next)}`;
      expect(pages.length, "pages read").toBeLessThanOrEqual(4);
    }

    expect(pages.map((page) => page.length)).toEqual([5, 5, 5, 2]);
    expect(pages.flat()).toEqual(newestFirst);
    expect(totals).toEqual([17, 17, 17, 17]);
  });

  test("through events tied at one time neither repeat nor skip one", async () => {
    const { h, key } = project();
    const tied: OrchestratorEventWire[] = [];
    for (let n = 1; n <= 23; n++) tied.push(await record(h, key, T0 + 7, { text: `tied ${n}` }));
    const later = await record(h, key, T0 + 8);
    const earlier = await record(h, key, T0 + 6);

    const seen: OrchestratorEventWire[] = [];
    let page = await readEvents(h, key, "limit=4");
    seen.push(...page.events);
    for (let guard = 0; page.next !== undefined; guard++) {
      expect(guard, "pages read").toBeLessThan(10);
      page = await readEvents(h, key, `limit=4&before=${cursorOf(page.next)}`);
      seen.push(...page.events);
    }

    expect(seen).toEqual([later, ...[...tied].reverse(), earlier]);
    expect(new Set(seen.map((entry) => JSON.stringify(entry.id))).size).toBe(25);
  });

  test("never give more than a thousand on a page, whatever limit is asked", async () => {
    const { h, key } = project();
    for (let n = 1; n <= 1_001; n++) {
      await recordedEvent(h, { projectKey: key, type: "tick", reporter: "mainline", text: `tick ${n}`, at: T0 + n });
    }

    const page = await readEvents(h, key, "limit=5000");

    expect(page.events.length).toBe(1_000);
    expect(page.events[0]!.text).toBe("tick 1001");
    expect(page.events[999]!.text).toBe("tick 2");
    expect(page.totalCount).toBe(1_001);
    const last = await readEvents(h, key, `limit=5000&before=${cursorOf(page.next)}`);
    expect(last.events.map((entry) => entry.text)).toEqual(["tick 1"]);
    expect(last).not.toHaveProperty("next");
  });
});
