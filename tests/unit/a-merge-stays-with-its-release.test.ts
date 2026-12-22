// A merged CR belongs to the release that held it at the merge (GET
// …/analytics/velocity and GET …/analytics/burndown).
//
// Design: docs/research/DN-crucible-analytics.md, "What changed on
// 2026-12-22", rule 9: a merged CR belongs to the release that held it at the
// merge. Moving it later changes neither release, and a shipped release reads
// its CRs' points as they stood at its ship.
//
// - The release a merged CR is moved out of keeps the merge in its days, its
//   pace, its total and its burndown, shipped or not.
// - The release it is moved into does not start its clock by it and does not
//   count it as work: not in its days, its pace or its total.
// - A CR of a shipped release re-pointed after the ship moves nothing.
//
// Every board here is the in-process router (no socket) over a ":memory:"
// store with no zone set (UTC). Each record is stamped at a fixed instant by
// moving the runtime's clock, and each read is made at a fixed "now".
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import type { Store } from "../../src/store.ts";
import type { Plan } from "../../src/types.ts";
import { bootInProcess, restoreServerLimitsFixture, serverConfigDir } from "../helpers/server-limits-fixture.ts";

const ORIGIN = "http://board.invalid";
const AGENT = "merge-stays-orchestrator";

afterEach(() => {
  setSystemTime();
  restoreServerLimitsFixture();
});

interface VelocityBody {
  ok?: boolean;
  stage?: string;
  startTs?: number;
  pointsPerDay?: number;
  days?: Array<{ day: string; points: number }>;
  sampleDays?: number;
  totalPoints?: number;
  pointsLeft?: number;
  [key: string]: unknown;
}

interface BurndownPoint {
  ts: number;
  remaining: number;
  event?: string;
  cr: string;
  delta: number;
}

interface BurndownBody {
  ok?: boolean;
  committedPoints?: number;
  totalPoints?: number;
  points?: BurndownPoint[];
  [key: string]: unknown;
}

/** A board with no `crucible.toml`: UTC days. */
function board(): BoardHandle {
  serverConfigDir();
  return bootInProcess();
}

function project(b: BoardHandle): string {
  const key = crypto.randomUUID();
  b.store.addProject({ key, name: "merge-stays", type: "backend", sutRoot: "/tmp/merge-stays" });
  return key;
}

function at(iso: string): void {
  setSystemTime(new Date(iso));
}

const ms = (iso: string): number => Date.parse(iso);

/** Narrow a store op's `T | { error }` union, loudly. */
function ok<T extends object>(result: T): Exclude<T, { error: string }> {
  if ("error" in result) throw new Error(`store op refused: ${String((result as { error: string }).error)}`);
  return result as Exclude<T, { error: string }>;
}

/** `cr-plan`: plan `cr` into `release` (a first filing, a re-point or a move), at `iso`. */
function plan(store: Store, key: string, cr: string, release: string, points: number, iso: string, wave: string): void {
  at(iso);
  store.upsertQueueEntry(key, { cr, release, wave, title: cr, points });
}

/** File `cr`'s plan and activate its one cycle at `iso`. */
function startWork(store: Store, key: string, cr: string, iso: string): Plan {
  at(iso);
  const filed = ok(store.filePlan(key, { cr, cycles: [{ label: "c1", kind: "red-green" }] }));
  ok(store.transitionCycle(key, filed.planId, filed.cycles[0]!.id, "active"));
  return filed;
}

/** Finish the plan's one cycle and close the plan with a merge at `iso`. */
function merge(store: Store, key: string, filed: Plan, iso: string): void {
  at(iso);
  ok(store.transitionCycle(key, filed.planId, filed.cycles[0]!.id, "done"));
  ok(store.closePlan(key, filed.planId, { commit: `${filed.cr.toLowerCase()}c0de` }));
}

function ship(store: Store, key: string, release: string, iso: string): void {
  at(iso);
  store.recordMilestoneEvent(key, AGENT, "release", {
    label: release,
    commit: "5h1pc0de",
    releasedAt: ms(iso) / 1000,
  });
}

async function read<T>(b: BoardHandle, key: string, what: "velocity" | "burndown", release: string, nowIso: string): Promise<T> {
  at(nowIso);
  const res = await b.fetch(
    new Request(`${ORIGIN}/api/v2/projects/${key}/analytics/${what}?release=${encodeURIComponent(release)}`),
  );
  expect(res.status).toBe(200);
  return (await res.json()) as T;
}

const velocityOf = (b: BoardHandle, key: string, release: string, nowIso: string) =>
  read<VelocityBody>(b, key, "velocity", release, nowIso);
const burndownOf = (b: BoardHandle, key: string, release: string, nowIso: string) =>
  read<BurndownBody>(b, key, "burndown", release, nowIso);

/** The burndown's points as `{cr, event, delta, remaining, ts}`. */
function drawn(body: BurndownBody): Array<Pick<BurndownPoint, "cr" | "event" | "delta" | "remaining" | "ts">> {
  return (body.points ?? []).map((p) => ({ cr: p.cr, event: p.event, delta: p.delta, remaining: p.remaining, ts: p.ts }));
}

// ── A release not shipped ──────────────────────────────────────────────────

describe("a merged CR moved out of a release not shipped stays in it, and the release it moves to does not count it", () => {
  /**
   * 6.0.0: CR-STAY-A (5) and CR-STAY-B (3). A's cycle starts 12-01 09:00 and
   * it merges 12-02 10:00; B is under way. 6.1.0: CR-STAY-C (2), its cycle
   * started 12-01 08:00. A is moved into 6.1.0 on 12-05 09:00, after its merge.
   */
  function seed(b: BoardHandle): string {
    const key = project(b);
    const store = b.store;
    plan(store, key, "CR-STAY-A", "6.0.0", 5, "2026-11-30T09:00:00.000Z", "1");
    plan(store, key, "CR-STAY-B", "6.0.0", 3, "2026-11-30T09:05:00.000Z", "1");
    plan(store, key, "CR-STAY-C", "6.1.0", 2, "2026-11-30T09:10:00.000Z", "2");
    startWork(store, key, "CR-STAY-C", "2026-12-01T08:00:00.000Z");
    const a = startWork(store, key, "CR-STAY-A", "2026-12-01T09:00:00.000Z");
    merge(store, key, a, "2026-12-02T10:00:00.000Z");
    startWork(store, key, "CR-STAY-B", "2026-12-02T11:00:00.000Z");
    plan(store, key, "CR-STAY-A", "6.1.0", 5, "2026-12-05T09:00:00.000Z", "2");
    return key;
  }

  test("the release it merged in keeps its 5 points on 12-02 in its days, its pace and its total of 8, with 3 left", async () => {
    const b = board();
    const key = seed(b);

    const velocity = await velocityOf(b, key, "6.0.0", "2026-12-05T12:00:00.000Z");

    expect(velocity.startTs).toBe(ms("2026-12-01T09:00:00.000Z"));
    expect(velocity.days).toEqual([
      { day: "2026-12-01", points: 0 },
      { day: "2026-12-02", points: 5 },
      { day: "2026-12-03", points: 0 },
      { day: "2026-12-04", points: 0 },
      { day: "2026-12-05", points: 0 },
    ]);
    expect(velocity.pointsPerDay).toBe(1);
    expect(velocity.totalPoints).toBe(8);
    expect(velocity.pointsLeft).toBe(3);
  });

  test("the release it merged in keeps its burndown: 8 committed, the merge down to 3, nothing at the move, and a total of 8", async () => {
    const b = board();
    const key = seed(b);

    const burndown = await burndownOf(b, key, "6.0.0", "2026-12-05T12:00:00.000Z");

    expect(burndown.committedPoints).toBe(8);
    expect(burndown.totalPoints).toBe(8);
    expect(drawn(burndown)).toEqual([
      { cr: "CR-STAY-A", event: "start", delta: 0, remaining: 8, ts: ms("2026-12-01T09:00:00.000Z") },
      { cr: "CR-STAY-A", event: "merged", delta: -5, remaining: 3, ts: ms("2026-12-02T10:00:00.000Z") },
    ]);
  });

  test("the release it moved to counts none of its 5 points: no merge in its days, a pace of 0, and a total of 2 with 2 left", async () => {
    const b = board();
    const key = seed(b);

    const velocity = await velocityOf(b, key, "6.1.0", "2026-12-05T12:00:00.000Z");

    expect(velocity.startTs).toBe(ms("2026-12-01T08:00:00.000Z"));
    expect(velocity.days).toEqual([
      { day: "2026-12-01", points: 0 },
      { day: "2026-12-02", points: 0 },
      { day: "2026-12-03", points: 0 },
      { day: "2026-12-04", points: 0 },
      { day: "2026-12-05", points: 0 },
    ]);
    expect(velocity.pointsPerDay).toBe(0);
    expect(velocity.totalPoints).toBe(2);
    expect(velocity.pointsLeft).toBe(2);

    const burndown = await burndownOf(b, key, "6.1.0", "2026-12-05T12:00:00.000Z");
    expect(burndown.committedPoints).toBe(2);
    expect(burndown.totalPoints).toBe(2);
    expect(drawn(burndown)).toEqual([
      { cr: "CR-STAY-C", event: "start", delta: 0, remaining: 2, ts: ms("2026-12-01T08:00:00.000Z") },
    ]);
  });

  test("a release with no cycle of its own does not start when a CR merged elsewhere is moved into it", async () => {
    const b = board();
    const key = seed(b);
    const store = b.store;
    plan(store, key, "CR-STAY-D", "6.2.0", 3, "2026-12-03T09:00:00.000Z", "3");
    // The merged CR moves on again, into 6.2.0, which has begun nothing.
    plan(store, key, "CR-STAY-A", "6.2.0", 5, "2026-12-06T09:00:00.000Z", "3");

    const velocity = await velocityOf(b, key, "6.2.0", "2026-12-06T12:00:00.000Z");
    expect(velocity.stage).toBe("not-started");
    expect(velocity.startTs).toBeUndefined();
    expect(velocity.pointsPerDay).toBeUndefined();
    expect(velocity.days).toEqual([]);
    expect(velocity.totalPoints).toBe(3);
    expect(velocity.pointsLeft).toBe(3);

    const burndown = await burndownOf(b, key, "6.2.0", "2026-12-06T12:00:00.000Z");
    expect(burndown.points).toEqual([]);
    expect(burndown.committedPoints).toBe(3);
    expect(burndown.totalPoints).toBe(3);
  });
});

// ── A shipped release ──────────────────────────────────────────────────────

describe("a shipped release reads its CRs as they stood at its ship, whatever is moved or re-pointed after it", () => {
  /**
   * 7.0.0: CR-SHIP-A (5) merges 12-02 10:00 and CR-SHIP-B (3) 12-03 10:00, and
   * the release ships 12-03 18:00. 7.1.0 holds CR-SHIP-E (2), with no cycle.
   */
  function seed(b: BoardHandle): string {
    const key = project(b);
    const store = b.store;
    plan(store, key, "CR-SHIP-A", "7.0.0", 5, "2026-11-30T10:00:00.000Z", "1");
    plan(store, key, "CR-SHIP-B", "7.0.0", 3, "2026-11-30T10:05:00.000Z", "1");
    plan(store, key, "CR-SHIP-E", "7.1.0", 2, "2026-12-04T09:00:00.000Z", "2");
    const a = startWork(store, key, "CR-SHIP-A", "2026-12-01T09:00:00.000Z");
    merge(store, key, a, "2026-12-02T10:00:00.000Z");
    const bPlan = startWork(store, key, "CR-SHIP-B", "2026-12-02T11:00:00.000Z");
    merge(store, key, bPlan, "2026-12-03T10:00:00.000Z");
    ship(store, key, "7.0.0", "2026-12-03T18:00:00.000Z");
    return key;
  }

  /** After the ship: A moved to 7.1.0, and B re-pointed from 3 to 5 in 7.0.0. */
  function moveAndRepointAfterTheShip(b: BoardHandle, key: string): void {
    plan(b.store, key, "CR-SHIP-A", "7.1.0", 5, "2026-12-05T09:00:00.000Z", "2");
    plan(b.store, key, "CR-SHIP-B", "7.0.0", 5, "2026-12-05T10:00:00.000Z", "1");
  }

  test("its pace, days, total and burndown read the same before and after the moves: 8 points in 3 days, a total of 8", async () => {
    const b = board();
    const key = seed(b);
    const velocityBefore = await velocityOf(b, key, "7.0.0", "2026-12-04T12:00:00.000Z");
    const burndownBefore = await burndownOf(b, key, "7.0.0", "2026-12-04T12:00:00.000Z");

    moveAndRepointAfterTheShip(b, key);
    const velocityAfter = await velocityOf(b, key, "7.0.0", "2026-12-06T12:00:00.000Z");
    const burndownAfter = await burndownOf(b, key, "7.0.0", "2026-12-06T12:00:00.000Z");

    for (const velocity of [velocityBefore, velocityAfter]) {
      expect(velocity.stage).toBe("shipped");
      expect(velocity.days).toEqual([
        { day: "2026-12-01", points: 0 },
        { day: "2026-12-02", points: 5 },
        { day: "2026-12-03", points: 3 },
      ]);
      expect(velocity.pointsPerDay).toBe(8 / 3);
      expect(velocity.totalPoints).toBe(8);
      expect(velocity.pointsLeft).toBe(0);
    }
    for (const burndown of [burndownBefore, burndownAfter]) {
      expect(burndown.committedPoints).toBe(8);
      expect(burndown.totalPoints).toBe(8);
      expect(drawn(burndown)).toEqual([
        { cr: "CR-SHIP-A", event: "start", delta: 0, remaining: 8, ts: ms("2026-12-01T09:00:00.000Z") },
        { cr: "CR-SHIP-A", event: "merged", delta: -5, remaining: 3, ts: ms("2026-12-02T10:00:00.000Z") },
        { cr: "CR-SHIP-B", event: "merged", delta: -3, remaining: 0, ts: ms("2026-12-03T10:00:00.000Z") },
      ]);
    }
  });

  test("the release a shipped CR is moved into neither starts by its merge nor counts its 5 points", async () => {
    const b = board();
    const key = seed(b);
    moveAndRepointAfterTheShip(b, key);

    const velocity = await velocityOf(b, key, "7.1.0", "2026-12-06T12:00:00.000Z");
    expect(velocity.stage).toBe("not-started");
    expect(velocity.startTs).toBeUndefined();
    expect(velocity.days).toEqual([]);
    expect(velocity.totalPoints).toBe(2);
    expect(velocity.pointsLeft).toBe(2);

    const burndown = await burndownOf(b, key, "7.1.0", "2026-12-06T12:00:00.000Z");
    expect(burndown.points).toEqual([]);
    expect(burndown.totalPoints).toBe(2);
  });
});
