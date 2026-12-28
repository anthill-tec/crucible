// The timeline says where the project's records begin, and, for each kind
// retention evicts, since when it is whole; it fits the view to a CR, a wave
// or a release by their own stretch, from their first record to their last,
// and says so when one has none; and it refuses a stretch it cannot answer,
// in the project's own form of a 400, as the project's other reads refuse
// an unknown project.
//
// The wire is described in tests/helpers/timeline-board.ts. Every board runs
// in process on a scratch store; the clock is set for every record, and the
// telemetry cap is a scratch `crucible.toml`'s.
import { afterEach, describe, expect, test } from "bun:test";
import { M, mergedPlan, planned } from "../helpers/activity-board.ts";
import { endSession, readSession, reportSpend, startedSession } from "../helpers/agent-sessions.ts";
import { filePlanOf, moveCycle } from "../helpers/cr-declaration-board.ts";
import { recordedEvent } from "../helpers/orchestrator-events.ts";
import { toml } from "../helpers/server-limits-fixture.ts";
import {
  HOUR,
  MINUTE,
  MOST,
  ORCH,
  T0,
  clock,
  extentRaw,
  patchProject,
  runAt,
  stopTimelineBoards,
  timeline,
  timelineBoard,
  timelineRaw,
} from "../helpers/timeline-board.ts";
import type { Board } from "../helpers/timeline-board.ts";

afterEach(stopTimelineBoards);

/** `n` minutes after T0. */
function m(n: number): number {
  return T0 + n * MINUTE;
}

/** A scratch cap of `value` state and spend reports kept per project. */
function telemetryCap(value: number): string {
  return toml({
    telemetry_retention: {
      description: "Session state and spend reports kept per project.",
      recommended: 10_000,
      min: 1,
      max: 1_000_000,
      value,
    },
  });
}

async function eventAt(b: Board, ms: number, type: string, cr?: string): Promise<void> {
  clock(ms);
  await recordedEvent(b.h, {
    projectKey: b.key,
    type,
    reporter: ORCH,
    text: `${type} on ${cr ?? "the project"}`,
    ...(cr !== undefined ? { cr } : {}),
  });
}

describe("the timeline says where its records reach", () => {
  /**
   * An event at T0-1h, the first record; runs kept two at a time (the
   * project's `retention`), four filed at 1m–4m; state and spend reports kept
   * two at a time, four reported at 6m–9m.
   */
  async function evictedBoard(): Promise<{ b: Board; session: string }> {
    const b = await timelineBoard("timeline-reach", ["9.1.0"], telemetryCap(2));
    await eventAt(b, T0 - HOUR, "board-opened");
    clock(T0);
    await patchProject(b, { retention: 2 });
    for (const n of [1, 2, 3, 4]) runAt(b, "red-one", m(n), { role: "RED" });
    clock(m(5));
    const session = await startedSession(b.h, {
      projectKey: b.key,
      agentId: "spender",
      role: "RED",
      provider: "acme",
      model: "flat",
      billing: "pay-per-token",
    });
    for (const n of [6, 7, 8, 9]) {
      clock(m(n));
      const res = await reportSpend(b.h, {
        projectKey: b.key,
        session,
        spend: { tokens: { input: (n - 5) * M, output: 0 } },
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    }
    clock(m(20));
    return { b, session };
  }

  test("it gives the time of the first record the board holds of the project", async () => {
    const { b } = await evictedBoard();
    const read = await timeline(b, T0 - 2 * HOUR, m(60));

    expect(read.reach.first).toBe(T0 - HOUR);
  });

  test("for runs retention evicted, it gives the time since which they are whole: the oldest one still held", async () => {
    const { b } = await evictedBoard();
    const held = b.h.store
      .listEvents(b.key, 1_000)
      .filter((event) => event.kind === "test")
      .map((event) => event.timestamp)
      .sort((x, y) => x - y);
    expect(held[0]! > m(1), `the fixture evicted the oldest run: ${JSON.stringify(held)}`).toBe(true);

    const read = await timeline(b, T0 - 2 * HOUR, m(60));

    expect(read.reach.wholeSince.runs).toBe(held[0]);
    expect(read.runs.map((run) => run.at).sort((x, y) => x - y)).toEqual(held);
  });

  test("for state and spend reports retention evicted, it gives the time since which they are whole", async () => {
    const { b, session } = await evictedBoard();
    const kept = (await readSession(b.h, b.key, session)).telemetry!.map((entry) => entry.at).sort((x, y) => x - y);
    expect(kept, "the fixture kept the newest two reports").toEqual([m(8), m(9)]);

    const read = await timeline(b, T0 - 2 * HOUR, m(60));

    expect(read.reach.wholeSince.telemetry).toBe(m(8));
    const spend = read.sessions.find((s) => s.id === session)!.spend;
    expect(spend.map((point) => point.at)).toEqual([m(8), m(9)]);
  });

  test("a project of which the board holds no record says no first record", async () => {
    const b = await timelineBoard("timeline-empty");
    clock(m(10));
    const read = await timeline(b, T0 - HOUR, m(60));

    expect("first" in read.reach).toBe(false);
    expect(read.sessions).toEqual([]);
    expect(read.runs).toEqual([]);
    expect(read.lanes).toEqual([]);
  });
});

describe("the timeline fits the view to a CR, a wave or a release by its own stretch", () => {
  /**
   * Release 9.1.0: CR-A and CR-B in wave 1, CR-C in wave 2, CR-E in wave 3
   * with no record; release 9.2.0: CR-F, with no record. A project event at
   * 240m names no CR.
   *
   *   CR-A  its cycle 5m–55m, a session in it 10m–50m and a run at 20m, an
   *         event at 60m, merged at 70m.
   *   CR-B  a session on the CR 120m–140m.
   *   CR-C  an event at 180m.
   */
  async function scopedBoard(): Promise<Board> {
    const b = await timelineBoard("timeline-extent", ["9.1.0", "9.2.0"]);
    await planned(b, "CR-A", { wave: "1" });
    await planned(b, "CR-B", { wave: "1" });
    await planned(b, "CR-C", { wave: "2" });
    await planned(b, "CR-E", { wave: "3" });
    await planned(b, "CR-F", { release: "9.2.0", wave: "1" });
    const { planId, cycleIds } = filePlanOf(b.h, b.key, "CR-A", ["red-green"]);
    clock(m(5));
    moveCycle(b.h, b.key, planId, cycleIds[0]!, "active");
    clock(m(10));
    const red = await startedSession(b.h, { projectKey: b.key, agentId: "red-a", role: "RED", cycleId: cycleIds[0] });
    runAt(b, "red-a", m(20), { role: "RED", cycleId: cycleIds[0] });
    clock(m(50));
    await endSession(b.h, { projectKey: b.key, session: red, endState: "done", endedAt: m(50) });
    clock(m(55));
    moveCycle(b.h, b.key, planId, cycleIds[0]!, "done");
    await eventAt(b, m(60), "ruling-asked", "CR-A");
    clock(m(70));
    await mergedPlan(b, planId, "cafe123");
    clock(m(120));
    const green = await startedSession(b.h, { projectKey: b.key, agentId: "green-b", role: "GREEN", cr: "CR-B" });
    clock(m(140));
    await endSession(b.h, { projectKey: b.key, session: green, endState: "done", endedAt: m(140) });
    await eventAt(b, m(180), "gap-analysis-started", "CR-C");
    await eventAt(b, m(240), "routing-changed");
    clock(m(300));
    return b;
  }

  async function extentOf(b: Board, query: string): Promise<Record<string, unknown>> {
    const answer = await extentRaw(b, query);
    expect(answer.status, `extent?${query}: ${JSON.stringify(answer.body)}`).toBe(200);
    return answer.body;
  }

  test("a CR's stretch runs from its first record to its last", async () => {
    const b = await scopedBoard();

    expect(await extentOf(b, "cr=CR-A")).toEqual({
      ok: true,
      scope: { cr: "CR-A" },
      extent: { first: m(5), last: m(70) },
    });
    expect((await extentOf(b, "cr=CR-B")).extent).toEqual({ first: m(120), last: m(140) });
  });

  test("a wave's and a release's stretch runs from the first record of their CRs to the last", async () => {
    const b = await scopedBoard();

    expect(await extentOf(b, "release=9.1.0&wave=1")).toEqual({
      ok: true,
      scope: { release: "9.1.0", wave: "1" },
      extent: { first: m(5), last: m(140) },
    });
    expect(await extentOf(b, "release=9.1.0")).toEqual({
      ok: true,
      scope: { release: "9.1.0" },
      extent: { first: m(5), last: m(180) },
    });
  });

  test("a CR or a release with no record says it has none", async () => {
    const b = await scopedBoard();

    expect(await extentOf(b, "cr=CR-E")).toEqual({ ok: true, scope: { cr: "CR-E" }, extent: null });
    expect(await extentOf(b, "release=9.2.0")).toEqual({ ok: true, scope: { release: "9.2.0" }, extent: null });
  });

  test("a CR the queue does not hold, or a release no CR was planned into, answers 404; a wave alone 400", async () => {
    const b = await scopedBoard();

    const unknownCr = await extentRaw(b, "cr=CR-NOPE");
    expect(unknownCr.status).toBe(404);
    expect(unknownCr.body).toMatchObject({ ok: false, error: expect.stringContaining("CR-NOPE") });
    const unknownRelease = await extentRaw(b, "release=7.7.7");
    expect(unknownRelease.status).toBe(404);
    expect(unknownRelease.body).toMatchObject({ ok: false, error: expect.stringContaining("7.7.7") });
    const waveAlone = await extentRaw(b, "wave=1");
    expect(waveAlone.status).toBe(400);
    expect(waveAlone.body).toMatchObject({ ok: false, error: expect.stringContaining("release") });
  });
});

describe("the timeline refuses a stretch it cannot answer", () => {
  async function refusal(b: Board, query: string): Promise<string> {
    const answer = await timelineRaw(b, query);
    expect(answer.status, `timeline?${query}: ${JSON.stringify(answer.body)}`).toBe(400);
    expect(answer.body.ok).toBe(false);
    expect(typeof answer.body.error).toBe("string");
    return answer.body.error as string;
  }

  test("an end missing is refused, naming it", async () => {
    const b = await timelineBoard("timeline-refusals");

    expect(await refusal(b, `until=${m(60)}`)).toContain("since");
    expect(await refusal(b, `since=${m(0)}`)).toContain("until");
    expect(await refusal(b, "")).toContain("since");
  });

  test("an end that is not an instant is refused, quoting it", async () => {
    const b = await timelineBoard("timeline-refusals");

    expect(await refusal(b, `since=yesterday&until=${m(60)}`)).toContain('"yesterday"');
    expect(await refusal(b, `since=${m(0)}&until=12.5`)).toContain('"12.5"');
  });

  test("a stretch the wrong way round is refused", async () => {
    const b = await timelineBoard("timeline-refusals");

    const error = await refusal(b, `since=${m(60)}&until=${m(0)}`);
    expect(error).toContain("since");
    expect(error).toContain("until");
  });

  test("a stretch over 31 days is refused, and one of 31 days exactly is answered", async () => {
    const b = await timelineBoard("timeline-refusals");

    expect(await refusal(b, `since=${T0}&until=${T0 + MOST + 1}`)).toContain("31 days");
    const longest = await timeline(b, T0, T0 + MOST);
    expect(longest).toMatchObject({ ok: true, since: T0, until: T0 + MOST });
  });

  test("an unknown project is refused as the project's other reads refuse it", async () => {
    const b = await timelineBoard("timeline-refusals");
    const stranger = crypto.randomUUID();

    const unknown = await timelineRaw({ h: b.h, key: stranger }, `since=${m(0)}&until=${m(60)}`);
    expect(unknown.status).toBe(404);
    expect(unknown.body).toMatchObject({ ok: false, error: `unknown project: ${stranger}` });
    const malformed = await timelineRaw({ h: b.h, key: "not-a-key" }, `since=${m(0)}&until=${m(60)}`);
    expect(malformed.status).toBe(400);
    expect(malformed.body).toMatchObject({ ok: false, error: "projectKey must be a UUID" });
  });
});
