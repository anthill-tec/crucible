// A release's clock, as the velocity and burndown reads answer it
// (GET …/analytics/velocity and GET …/analytics/burndown).
//
// Design: docs/research/DN-crucible-analytics.md, "What changed on
// 2026-12-22", §5 (the release's clock and pace) and §6 (the burndown).
//
// - The clock starts at the release's first activated cycle, not at its first
//   filing. A CR moved in from another release counts its cycles from when it
//   joined. A release whose first merge comes before any activated cycle
//   starts at that merge.
// - With no activated cycle and no merge the release has not started: no
//   pace, no days, and a burndown of its planned points with no line.
// - The clock stops at the ship: nothing after it moves the pace or the
//   burndown.
// - Days are calendar days in the board's `time_zone` (the `[server]` table
//   of its `crucible.toml`), UTC when unset.
// - The committed points are those of the release's live CRs at its start;
//   only a declaration made after the start draws a step.
//
// Every board here is the in-process router (no socket) over a ":memory:"
// store. Its configuration directory is a scratch directory `CRUCIBLE_DB`
// points at, so the zone is set the way an operator sets it: in the board's
// own `crucible.toml`. Each record is stamped at a fixed instant by moving the
// runtime's clock, and each read is made at a fixed "now".
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import type { Store } from "../../src/store.ts";
import type { Plan } from "../../src/types.ts";
import {
  bootInProcess,
  restoreServerLimitsFixture,
  serverConfigDir,
  writeRaw,
} from "../helpers/server-limits-fixture.ts";

const ORIGIN = "http://board.invalid";
const AGENT = "release-clock-orchestrator";

afterEach(() => {
  setSystemTime();
  restoreServerLimitsFixture();
});

interface VelocityBody {
  ok?: boolean;
  release?: string;
  startTs?: number;
  pointsPerDay?: number;
  days?: Array<{ day: string; points: number }>;
  sampleDays?: number;
  [key: string]: unknown;
}

interface BurndownPoint {
  ts: number;
  remaining: number;
  event?: string;
  cr: string;
  verb?: string;
  delta: number;
}

interface BurndownBody {
  ok?: boolean;
  release?: string;
  committedPoints?: number;
  totalPoints?: number;
  target?: number;
  ideal?: Array<{ ts: number; remaining: number }>;
  points?: BurndownPoint[];
  [key: string]: unknown;
}

/** A board whose own `crucible.toml` sets `time_zone`, or a board with no file at all. */
function board(timeZone?: string): BoardHandle {
  const dir = serverConfigDir();
  if (timeZone !== undefined) writeRaw(dir, `[server]\ntime_zone = "${timeZone}"\n`);
  return bootInProcess();
}

function project(b: BoardHandle): string {
  const key = crypto.randomUUID();
  b.store.addProject({ key, name: "release-clock", type: "backend", sutRoot: "/tmp/release-clock" });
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
function plan(store: Store, key: string, cr: string, release: string, points: number, iso: string, wave = "1"): void {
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

function voidCr(store: Store, key: string, cr: string, iso: string): void {
  at(iso);
  if (store.setQueueLifecycle(key, cr, { state: "VOID", reason: "not needed" }) === null) {
    throw new Error(`void refused: ${cr} is not queued`);
  }
}

/** Propose `release` against a target calendar date (`YYYY-MM-DD`, stored as midnight UTC, epoch seconds). */
function propose(store: Store, key: string, release: string, targetDate: string, iso: string): number {
  at(iso);
  const targetAt = ms(`${targetDate}T00:00:00.000Z`) / 1000;
  store.recordReleaseProposal(key, AGENT, { label: release, targetAt });
  return targetAt;
}

function ship(store: Store, key: string, release: string, iso: string): void {
  at(iso);
  store.recordMilestoneEvent(key, AGENT, "release", {
    label: release,
    commit: "5h1pc0de",
    releasedAt: ms(iso) / 1000,
  });
}

async function read<T>(b: BoardHandle, key: string, what: "velocity" | "burndown", release: string, nowIso: string): Promise<{ status: number; body: T }> {
  at(nowIso);
  const res = await b.fetch(
    new Request(`${ORIGIN}/api/v2/projects/${key}/analytics/${what}?release=${encodeURIComponent(release)}`),
  );
  return { status: res.status, body: (await res.json()) as T };
}

const velocityOf = (b: BoardHandle, key: string, release: string, nowIso: string) =>
  read<VelocityBody>(b, key, "velocity", release, nowIso);
const burndownOf = (b: BoardHandle, key: string, release: string, nowIso: string) =>
  read<BurndownBody>(b, key, "burndown", release, nowIso);

/** The burndown's steps after its start point, as `{cr, event, delta, remaining, ts}`. */
function steps(body: BurndownBody): Array<Pick<BurndownPoint, "cr" | "event" | "delta" | "remaining" | "ts">> {
  return (body.points ?? [])
    .filter((p) => p.event !== "start")
    .map((p) => ({ cr: p.cr, event: p.event, delta: p.delta, remaining: p.remaining, ts: p.ts }));
}

// ── Start ──────────────────────────────────────────────────────────────────

describe("a release's clock starts at its first activated cycle", () => {
  /** A 5-point CR and a 3-point CR filed days before the 5-point one's cycle starts on 12-05; it merges 12-06. */
  function seedStartedOn1205(b: BoardHandle, key: string, release: string): void {
    const store = b.store;
    plan(store, key, "CR-START-A", release, 5, "2026-12-01T09:00:00.000Z");
    plan(store, key, "CR-START-B", release, 3, "2026-12-02T09:00:00.000Z");
    const a = startWork(store, key, "CR-START-A", "2026-12-05T10:00:00.000Z");
    merge(store, key, a, "2026-12-06T15:00:00.000Z");
  }

  test("velocity's start, days and pace run from the first activated cycle, not from the first filing four days earlier", async () => {
    const b = board();
    const key = project(b);
    seedStartedOn1205(b, key, "4.0.0");

    const { status, body } = await velocityOf(b, key, "4.0.0", "2026-12-08T12:00:00.000Z");

    expect(status).toBe(200);
    expect(body.startTs).toBe(ms("2026-12-05T10:00:00.000Z"));
    expect(body.days).toEqual([
      { day: "2026-12-05", points: 0 },
      { day: "2026-12-06", points: 5 },
      { day: "2026-12-07", points: 0 },
      { day: "2026-12-08", points: 0 },
    ]);
    expect(body.sampleDays).toBe(4);
    expect(body.pointsPerDay).toBe(1.25);
  });

  test("the burndown starts at the first activated cycle, with both CRs filed before it committed and only the merge as a step", async () => {
    const b = board();
    const key = project(b);
    seedStartedOn1205(b, key, "4.0.0");

    const { status, body } = await burndownOf(b, key, "4.0.0", "2026-12-08T12:00:00.000Z");

    expect(status).toBe(200);
    expect(body.committedPoints).toBe(8);
    expect(body.points![0]).toMatchObject({ ts: ms("2026-12-05T10:00:00.000Z"), remaining: 8, event: "start", delta: 0 });
    expect(steps(body)).toEqual([
      { cr: "CR-START-A", event: "merged", delta: -5, remaining: 3, ts: ms("2026-12-06T15:00:00.000Z") },
    ]);
  });

  test("a CR filed ten days early, with no cycle, changes neither the release's start nor its days nor its pace", async () => {
    const b = board();
    const plain = project(b);
    seedStartedOn1205(b, plain, "4.0.0");
    const early = project(b);
    plan(b.store, early, "CR-START-EARLY", "4.0.0", 2, "2026-11-22T09:00:00.000Z");
    seedStartedOn1205(b, early, "4.0.0");

    const withoutEarly = (await velocityOf(b, plain, "4.0.0", "2026-12-08T12:00:00.000Z")).body;
    const withEarly = (await velocityOf(b, early, "4.0.0", "2026-12-08T12:00:00.000Z")).body;

    expect(withEarly.startTs).toBe(ms("2026-12-05T10:00:00.000Z"));
    expect(withEarly.pointsPerDay).toBe(1.25);
    expect(withEarly.sampleDays).toBe(4);
    expect(withEarly.startTs).toBe(withoutEarly.startTs!);
    expect(withEarly.pointsPerDay).toBe(withoutEarly.pointsPerDay!);
    expect(withEarly.days).toEqual(withoutEarly.days!);
  });

  test("a CR moved in from another release does not start the clock with a cycle it began before it joined", async () => {
    const b = board();
    const key = project(b);
    const store = b.store;
    // Begun in 4.0.0 on 11-22, moved into 4.1.0 on 12-03.
    plan(store, key, "CR-MOVED", "4.0.0", 3, "2026-11-20T09:00:00.000Z", "1");
    startWork(store, key, "CR-MOVED", "2026-11-22T09:00:00.000Z");
    // 4.1.0's own CR: its cycle starts on 12-01 and it merges on 12-02.
    plan(store, key, "CR-OWN", "4.1.0", 5, "2026-11-25T09:00:00.000Z", "2");
    const own = startWork(store, key, "CR-OWN", "2026-12-01T09:00:00.000Z");
    merge(store, key, own, "2026-12-02T09:00:00.000Z");
    plan(store, key, "CR-MOVED", "4.1.0", 3, "2026-12-03T09:00:00.000Z", "2");

    const velocity = (await velocityOf(b, key, "4.1.0", "2026-12-04T12:00:00.000Z")).body;
    expect(velocity.startTs).toBe(ms("2026-12-01T09:00:00.000Z"));
    expect(velocity.days).toEqual([
      { day: "2026-12-01", points: 0 },
      { day: "2026-12-02", points: 5 },
      { day: "2026-12-03", points: 0 },
      { day: "2026-12-04", points: 0 },
    ]);
    expect(velocity.pointsPerDay).toBe(1.25);

    const burndown = (await burndownOf(b, key, "4.1.0", "2026-12-04T12:00:00.000Z")).body;
    expect(burndown.committedPoints).toBe(5);
    expect(burndown.points![0]).toMatchObject({ ts: ms("2026-12-01T09:00:00.000Z"), remaining: 5, event: "start" });
    expect(steps(burndown)).toEqual([
      { cr: "CR-OWN", event: "merged", delta: -5, remaining: 0, ts: ms("2026-12-02T09:00:00.000Z") },
      { cr: "CR-MOVED", event: "planned", delta: 3, remaining: 3, ts: ms("2026-12-03T09:00:00.000Z") },
    ]);
  });

  test("a release whose first merge comes before any activated cycle, as a backfilled plan's can, starts at that merge", async () => {
    const b = board();
    const key = project(b);
    const store = b.store;
    plan(store, key, "CR-BACKFILLED", "4.2.0", 2, "2026-11-28T09:00:00.000Z");
    plan(store, key, "CR-LATER", "4.2.0", 3, "2026-11-29T09:00:00.000Z");
    // A backfilled plan: no cycle was ever activated, and it closed with a merge on 12-02.
    at("2026-12-02T10:00:00.000Z");
    const backfilled = ok(store.filePlan(key, { cr: "CR-BACKFILLED", cycles: [] }));
    ok(store.closePlan(key, backfilled.planId, { commit: "bac0f111" }));
    startWork(store, key, "CR-LATER", "2026-12-04T09:00:00.000Z");

    const velocity = (await velocityOf(b, key, "4.2.0", "2026-12-05T12:00:00.000Z")).body;
    expect(velocity.startTs).toBe(ms("2026-12-02T10:00:00.000Z"));
    expect(velocity.days).toEqual([
      { day: "2026-12-02", points: 2 },
      { day: "2026-12-03", points: 0 },
      { day: "2026-12-04", points: 0 },
      { day: "2026-12-05", points: 0 },
    ]);
    expect(velocity.pointsPerDay).toBe(0.5);

    const burndown = (await burndownOf(b, key, "4.2.0", "2026-12-05T12:00:00.000Z")).body;
    expect(burndown.points![0]!.ts).toBe(ms("2026-12-02T10:00:00.000Z"));
    expect(burndown.points![0]!.event).toBe("start");
  });
});

// ── Not started ────────────────────────────────────────────────────────────

describe("a release with no activated cycle and no merge has not started", () => {
  /** Two live CRs (5, and 3 re-pointed to 4), one voided, and a plan filed with its cycle still pending. */
  function seedNotStarted(b: BoardHandle, key: string): void {
    const store = b.store;
    propose(store, key, "4.3.0", "2026-12-20", "2026-11-30T09:00:00.000Z");
    plan(store, key, "CR-WAIT-A", "4.3.0", 5, "2026-12-01T09:00:00.000Z");
    plan(store, key, "CR-WAIT-B", "4.3.0", 3, "2026-12-02T09:00:00.000Z");
    plan(store, key, "CR-WAIT-C", "4.3.0", 2, "2026-12-02T10:00:00.000Z");
    plan(store, key, "CR-WAIT-B", "4.3.0", 4, "2026-12-03T09:00:00.000Z");
    voidCr(store, key, "CR-WAIT-C", "2026-12-03T10:00:00.000Z");
    at("2026-12-03T11:00:00.000Z");
    ok(store.filePlan(key, { cr: "CR-WAIT-A", cycles: [{ label: "c1", kind: "red-green" }] }));
  }

  test("velocity answers the release with no start, no pace and no days", async () => {
    const b = board();
    const key = project(b);
    seedNotStarted(b, key);

    const { status, body } = await velocityOf(b, key, "4.3.0", "2026-12-05T12:00:00.000Z");

    expect(status).toBe(200);
    expect(body.release).toBe("4.3.0");
    expect(body.startTs).toBeUndefined();
    expect(body.pointsPerDay).toBeUndefined();
    expect(body.days ?? []).toEqual([]);
    expect(body.sampleDays ?? 0).toBe(0);
  });

  test("the burndown answers the points planned so far as committed, with no steps and no ideal line, though a target is declared", async () => {
    const b = board();
    const key = project(b);
    seedNotStarted(b, key);

    const { status, body } = await burndownOf(b, key, "4.3.0", "2026-12-05T12:00:00.000Z");

    expect(status).toBe(200);
    expect(body.committedPoints).toBe(9);
    expect(body.points ?? []).toEqual([]);
    expect(body.ideal).toBeUndefined();
  });
});

// ── End ────────────────────────────────────────────────────────────────────

describe("a release's clock stops at its ship", () => {
  test("a shipped release answers the same pace, days and burndown on any later day, and nothing after the ship moves them", async () => {
    const b = board();
    const key = project(b);
    const store = b.store;
    const targetAt = propose(store, key, "4.4.0", "2026-12-10", "2026-11-30T09:00:00.000Z");
    plan(store, key, "CR-END-A", "4.4.0", 5, "2026-11-30T10:00:00.000Z");
    plan(store, key, "CR-END-B", "4.4.0", 3, "2026-11-30T10:05:00.000Z");
    plan(store, key, "CR-END-C", "4.4.0", 2, "2026-11-30T10:10:00.000Z");
    const a = startWork(store, key, "CR-END-A", "2026-12-01T09:00:00.000Z");
    merge(store, key, a, "2026-12-02T10:00:00.000Z");
    const bPlan = startWork(store, key, "CR-END-B", "2026-12-02T11:00:00.000Z");
    merge(store, key, bPlan, "2026-12-03T10:00:00.000Z");
    ship(store, key, "4.4.0", "2026-12-03T18:00:00.000Z");

    const velocityNextDay = (await velocityOf(b, key, "4.4.0", "2026-12-04T12:00:00.000Z")).body;
    const burndownNextDay = (await burndownOf(b, key, "4.4.0", "2026-12-04T12:00:00.000Z")).body;

    // After the ship: the left-over CR merges, and a new CR is planned in.
    const c = startWork(store, key, "CR-END-C", "2026-12-05T09:00:00.000Z");
    merge(store, key, c, "2026-12-05T15:00:00.000Z");
    plan(store, key, "CR-END-D", "4.4.0", 8, "2026-12-06T09:00:00.000Z");

    const velocityLater = (await velocityOf(b, key, "4.4.0", "2027-01-15T12:00:00.000Z")).body;
    const burndownLater = (await burndownOf(b, key, "4.4.0", "2027-01-15T12:00:00.000Z")).body;

    const expectedDays = [
      { day: "2026-12-01", points: 0 },
      { day: "2026-12-02", points: 5 },
      { day: "2026-12-03", points: 3 },
    ];
    for (const velocity of [velocityNextDay, velocityLater]) {
      expect(velocity.startTs).toBe(ms("2026-12-01T09:00:00.000Z"));
      expect(velocity.days).toEqual(expectedDays);
      expect(velocity.sampleDays).toBe(3);
      expect(velocity.pointsPerDay).toBe(8 / 3);
    }

    const expectedSteps = [
      { cr: "CR-END-A", event: "merged", delta: -5, remaining: 5, ts: ms("2026-12-02T10:00:00.000Z") },
      { cr: "CR-END-B", event: "merged", delta: -3, remaining: 2, ts: ms("2026-12-03T10:00:00.000Z") },
    ];
    for (const burndown of [burndownNextDay, burndownLater]) {
      expect(burndown.committedPoints).toBe(10);
      expect(steps(burndown)).toEqual(expectedSteps);
      expect(burndown.ideal).toEqual([
        { ts: ms("2026-12-01T09:00:00.000Z"), remaining: 10 },
        { ts: targetAt * 1000, remaining: 0 },
      ]);
    }
  });
});

// ── Local days ─────────────────────────────────────────────────────────────

describe("the release's days are calendar days in the board's time zone", () => {
  test("in Asia/Kolkata, a cycle started at 01:30 local and a merge at 02:00 local count on their local days, not the UTC days before", async () => {
    const b = board("Asia/Kolkata");
    const key = project(b);
    const store = b.store;
    // 2026-12-13 20:00 UTC is 2026-12-14 01:30 in Kolkata.
    plan(store, key, "CR-IST-A", "5.0.0", 3, "2026-12-13T20:00:00.000Z");
    plan(store, key, "CR-IST-B", "5.0.0", 5, "2026-12-13T20:00:00.000Z");
    const a = startWork(store, key, "CR-IST-A", "2026-12-13T20:00:00.000Z");
    merge(store, key, a, "2026-12-14T10:00:00.000Z");
    const bPlan = startWork(store, key, "CR-IST-B", "2026-12-14T11:00:00.000Z");
    // 2026-12-14 20:30 UTC is 2026-12-15 02:00 in Kolkata.
    merge(store, key, bPlan, "2026-12-14T20:30:00.000Z");

    const { body } = await velocityOf(b, key, "5.0.0", "2026-12-15T06:00:00.000Z");

    expect(body.startTs).toBe(ms("2026-12-13T20:00:00.000Z"));
    expect(body.days).toEqual([
      { day: "2026-12-14", points: 3 },
      { day: "2026-12-15", points: 5 },
    ]);
    expect(body.sampleDays).toBe(2);
    expect(body.pointsPerDay).toBe(4);
  });

  test("in America/New_York across the end of daylight saving, the 25-hour 2026-11-01 is one day and a merge at 23:30 local counts on it", async () => {
    const b = board("America/New_York");
    const key = project(b);
    const store = b.store;
    plan(store, key, "CR-FALL", "5.1.0", 5, "2026-10-31T14:00:00.000Z");
    const p = startWork(store, key, "CR-FALL", "2026-10-31T14:00:00.000Z");
    // 2026-11-02 04:30 UTC is 2026-11-01 23:30 EST.
    merge(store, key, p, "2026-11-02T04:30:00.000Z");

    const { body } = await velocityOf(b, key, "5.1.0", "2026-11-02T15:00:00.000Z");

    expect(body.days).toEqual([
      { day: "2026-10-31", points: 0 },
      { day: "2026-11-01", points: 5 },
      { day: "2026-11-02", points: 0 },
    ]);
    expect(body.sampleDays).toBe(3);
    expect(body.pointsPerDay).toBe(5 / 3);
  });

  test("in America/New_York across the start of daylight saving, the 23-hour 2026-03-08 is one day and today is still counted", async () => {
    const b = board("America/New_York");
    const key = project(b);
    const store = b.store;
    plan(store, key, "CR-SPRING", "5.2.0", 5, "2026-03-07T15:00:00.000Z");
    const p = startWork(store, key, "CR-SPRING", "2026-03-07T15:00:00.000Z");
    // 2026-03-09 03:30 UTC is 2026-03-08 23:30 EDT.
    merge(store, key, p, "2026-03-09T03:30:00.000Z");

    const { body } = await velocityOf(b, key, "5.2.0", "2026-03-09T14:00:00.000Z");

    expect(body.days).toEqual([
      { day: "2026-03-07", points: 0 },
      { day: "2026-03-08", points: 5 },
      { day: "2026-03-09", points: 0 },
    ]);
    expect(body.sampleDays).toBe(3);
    expect(body.pointsPerDay).toBe(5 / 3);
  });

  test("in America/Los_Angeles, behind UTC, a start at 20:00 local and a merge at 22:00 local count on their local days, not the UTC days after", async () => {
    const b = board("America/Los_Angeles");
    const key = project(b);
    const store = b.store;
    // 2026-12-11 04:00 UTC is 2026-12-10 20:00 PST.
    plan(store, key, "CR-PST", "5.3.0", 5, "2026-12-11T04:00:00.000Z");
    const p = startWork(store, key, "CR-PST", "2026-12-11T04:00:00.000Z");
    // 2026-12-12 06:00 UTC is 2026-12-11 22:00 PST.
    merge(store, key, p, "2026-12-12T06:00:00.000Z");

    const { body } = await velocityOf(b, key, "5.3.0", "2026-12-12T20:00:00.000Z");

    expect(body.days).toEqual([
      { day: "2026-12-10", points: 0 },
      { day: "2026-12-11", points: 5 },
      { day: "2026-12-12", points: 0 },
    ]);
    expect(body.sampleDays).toBe(3);
    expect(body.pointsPerDay).toBe(5 / 3);
  });

  test("with no time_zone set, days are UTC days: a merge at 02:00 UTC counts on that UTC day", async () => {
    const b = board();
    const key = project(b);
    const store = b.store;
    plan(store, key, "CR-UTC", "5.4.0", 5, "2026-12-10T22:00:00.000Z");
    const p = startWork(store, key, "CR-UTC", "2026-12-10T22:00:00.000Z");
    merge(store, key, p, "2026-12-11T02:00:00.000Z");

    const { body } = await velocityOf(b, key, "5.4.0", "2026-12-11T12:00:00.000Z");

    expect(body.days).toEqual([
      { day: "2026-12-10", points: 0 },
      { day: "2026-12-11", points: 5 },
    ]);
    expect(body.pointsPerDay).toBe(2.5);
  });
});

// ── Committed points ───────────────────────────────────────────────────────

describe("the burndown starts from the points of the release's live CRs at its start", () => {
  test("filings, a re-point, a void and a move declared before the start draw no step; the same kinds declared after it each draw one, and the ideal line runs from the committed points to the target", async () => {
    const b = board();
    const key = project(b);
    const store = b.store;
    const targetAt = propose(store, key, "4.5.0", "2026-12-20", "2026-11-30T08:00:00.000Z");

    // Before the start.
    plan(store, key, "CR-SCOPE-A", "4.5.0", 5, "2026-12-01T09:00:00.000Z");
    plan(store, key, "CR-SCOPE-B", "4.5.0", 3, "2026-12-02T09:00:00.000Z");
    plan(store, key, "CR-SCOPE-D", "4.6.0", 1, "2026-12-02T12:00:00.000Z", "2");
    plan(store, key, "CR-SCOPE-F", "4.6.0", 2, "2026-12-02T13:00:00.000Z", "2");
    plan(store, key, "CR-SCOPE-B", "4.5.0", 4, "2026-12-03T09:00:00.000Z");
    plan(store, key, "CR-SCOPE-C", "4.5.0", 2, "2026-12-03T10:00:00.000Z");
    voidCr(store, key, "CR-SCOPE-C", "2026-12-03T11:00:00.000Z");
    plan(store, key, "CR-SCOPE-D", "4.5.0", 1, "2026-12-03T12:00:00.000Z");

    // The start: CR-SCOPE-A's cycle. Live then: A 5, B 4, D 1.
    const a = startWork(store, key, "CR-SCOPE-A", "2026-12-04T09:00:00.000Z");

    // After the start.
    plan(store, key, "CR-SCOPE-E", "4.5.0", 8, "2026-12-05T09:00:00.000Z");
    plan(store, key, "CR-SCOPE-A", "4.5.0", 6, "2026-12-05T10:00:00.000Z");
    voidCr(store, key, "CR-SCOPE-B", "2026-12-06T09:00:00.000Z");
    plan(store, key, "CR-SCOPE-F", "4.5.0", 2, "2026-12-06T10:00:00.000Z");
    plan(store, key, "CR-SCOPE-D", "4.6.0", 1, "2026-12-07T09:00:00.000Z", "2");
    merge(store, key, a, "2026-12-07T15:00:00.000Z");

    const { status, body } = await burndownOf(b, key, "4.5.0", "2026-12-08T12:00:00.000Z");

    expect(status).toBe(200);
    expect(body.committedPoints).toBe(10);
    expect(body.points![0]).toMatchObject({ ts: ms("2026-12-04T09:00:00.000Z"), remaining: 10, event: "start", delta: 0 });
    expect(steps(body)).toEqual([
      { cr: "CR-SCOPE-E", event: "planned", delta: 8, remaining: 18, ts: ms("2026-12-05T09:00:00.000Z") },
      { cr: "CR-SCOPE-A", event: "repointed", delta: 1, remaining: 19, ts: ms("2026-12-05T10:00:00.000Z") },
      { cr: "CR-SCOPE-B", event: "voided", delta: -4, remaining: 15, ts: ms("2026-12-06T09:00:00.000Z") },
      { cr: "CR-SCOPE-F", event: "planned", delta: 2, remaining: 17, ts: ms("2026-12-06T10:00:00.000Z") },
      { cr: "CR-SCOPE-D", event: "moved-out", delta: -1, remaining: 16, ts: ms("2026-12-07T09:00:00.000Z") },
      { cr: "CR-SCOPE-A", event: "merged", delta: -6, remaining: 10, ts: ms("2026-12-07T15:00:00.000Z") },
    ]);
    expect(body.target).toBe(targetAt);
    expect(body.ideal).toEqual([
      { ts: ms("2026-12-04T09:00:00.000Z"), remaining: 10 },
      { ts: targetAt * 1000, remaining: 0 },
    ]);
  });
});
