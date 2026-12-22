// The velocity read (GET …/analytics/velocity): the project's week first, the
// points in progress beside it, and the focused release's line beneath.
//
// Design: docs/research/DN-crucible-analytics.md, "What changed on
// 2026-12-22" (rules 4 to 7) and §5; storyboard frames F40, F41 and F43.
//
// - The project's week: the points of every CR of the project whose plan
//   closed with a merge since Monday 00:00 local, whatever its release, with
//   the week's days from Monday to today; last week's seven days; the last six
//   weeks' totals, this one included, each with its Monday.
// - The read answers with or without a release in focus. With none it carries
//   no release figures.
// - In progress: the CRs with an open plan and at least one activated cycle,
//   of any release, with their cycles done of planned. Never in a total.
// - The release line: its stage, its total and its points left, and the pace
//   it needs: the points left over the days left, today and the target day
//   both counted. A shipped release says how it met its target.
//
// The answer's new fields, as this file reads them:
//   week      {start, points, days: [{day, points}]}  Monday to today
//   lastWeek  {start, points, days: [{day, points}]}  seven days
//   weeks     [{start, points}]                       six, oldest first
//   inProgress {points, crs: [{cr, points?, cyclesDone, cyclesPlanned}]}
//   stage     "not-started" | "under-way" | "shipped"  (with a release)
//   totalPoints, pointsLeft, target?, daysLeft?, paceNeeded?  (with a release)
//   deliveredAt, outcome?, outcomeDays?               (a shipped release)
//
// Every board here is the in-process router (no socket) over a ":memory:"
// store, its zone set in its own `crucible.toml`. Each record is stamped at a
// fixed instant by moving the runtime's clock, and each read is made at a
// fixed "now".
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
const AGENT = "project-week-orchestrator";

afterEach(() => {
  setSystemTime();
  restoreServerLimitsFixture();
});

interface DayPoints {
  day: string;
  points: number;
}

interface WeekBody {
  start: string;
  points: number;
  days?: DayPoints[];
}

interface InProgressCr {
  cr: string;
  points?: number;
  cyclesDone: number;
  cyclesPlanned: number;
}

interface VelocityBody {
  ok?: boolean;
  error?: string;
  release?: string;
  startTs?: number;
  pointsPerDay?: number;
  days?: DayPoints[];
  sampleDays?: number;
  flow?: { execMsPerCycle?: number; gateMsPerCycle?: number; sampleCycles: number };
  week?: WeekBody;
  lastWeek?: WeekBody;
  weeks?: WeekBody[];
  inProgress?: { points: number; crs: InProgressCr[] };
  stage?: string;
  totalPoints?: number;
  pointsLeft?: number;
  target?: number;
  daysLeft?: number;
  paceNeeded?: number;
  deliveredAt?: number;
  outcome?: string;
  outcomeDays?: number;
  [key: string]: unknown;
}

/** A board whose own `crucible.toml` sets `time_zone`, or a board with no file at all. */
function board(timeZone?: string): BoardHandle {
  const dir = serverConfigDir();
  if (timeZone !== undefined) writeRaw(dir, `[server]\ntime_zone = "${timeZone}"\n`);
  return bootInProcess();
}

function project(b: BoardHandle, name = "project-week"): string {
  const key = crypto.randomUUID();
  b.store.addProject({ key, name, type: "backend", sutRoot: `/tmp/${name}` });
  return key;
}

function at(iso: string): void {
  setSystemTime(new Date(iso));
}

const ms = (iso: string): number => Date.parse(iso);
const sec = (iso: string): number => Math.floor(Date.parse(iso) / 1000);

/** Narrow a store op's `T | { error }` union, loudly. */
function ok<T extends object>(result: T): Exclude<T, { error: string }> {
  if ("error" in result) throw new Error(`store op refused: ${String((result as { error: string }).error)}`);
  return result as Exclude<T, { error: string }>;
}

/** `cr-plan`: plan `cr` into `release` at `iso`, with `points`, or unpointed when undefined. */
function plan(store: Store, key: string, cr: string, release: string, points: number | undefined, iso: string): void {
  at(iso);
  store.upsertQueueEntry(key, { cr, release, wave: "1", title: cr, ...(points !== undefined ? { points } : {}) });
}

/** File `cr`'s plan with `cycles` cycles and activate the first at `iso`. */
function startWork(store: Store, key: string, cr: string, iso: string, cycles = 1): Plan {
  at(iso);
  const filed = ok(
    store.filePlan(key, {
      cr,
      cycles: Array.from({ length: cycles }, (_, i) => ({ label: `c${i + 1}`, kind: "red-green" as const })),
    }),
  );
  ok(store.transitionCycle(key, filed.planId, filed.cycles[0]!.id, "active"));
  return filed;
}

/** Finish the plan's one cycle and close the plan with a merge at `iso`. */
function merge(store: Store, key: string, filed: Plan, iso: string): void {
  at(iso);
  ok(store.transitionCycle(key, filed.planId, filed.cycles[0]!.id, "done"));
  ok(store.closePlan(key, filed.planId, { commit: `${filed.cr.toLowerCase()}c0de` }));
}

/** Plan `cr`, start its one cycle and merge it, all at `iso`. */
function mergedAt(store: Store, key: string, cr: string, release: string, points: number | undefined, iso: string): void {
  plan(store, key, cr, release, points, iso);
  merge(store, key, startWork(store, key, cr, iso), iso);
}

/** Propose `release` against a target calendar date (`YYYY-MM-DD`, stored as midnight UTC, epoch seconds). */
function propose(store: Store, key: string, release: string, targetDate: string, iso: string): number {
  at(iso);
  const targetAt = sec(`${targetDate}T00:00:00.000Z`);
  store.recordReleaseProposal(key, AGENT, { label: release, targetAt });
  return targetAt;
}

function ship(store: Store, key: string, release: string, iso: string): void {
  at(iso);
  store.recordMilestoneEvent(key, AGENT, "release", { label: release, commit: "5h1pc0de", releasedAt: sec(iso) });
}

async function get<T>(b: BoardHandle, path: string, nowIso: string): Promise<{ status: number; body: T }> {
  at(nowIso);
  const res = await b.fetch(new Request(`${ORIGIN}${path}`));
  return { status: res.status, body: (await res.json()) as T };
}

/** The velocity read, with `?release=` when one is given. */
function velocityOf(b: BoardHandle, key: string, release: string | undefined, nowIso: string) {
  const qs = release !== undefined ? `?release=${encodeURIComponent(release)}` : "";
  return get<VelocityBody>(b, `/api/v2/projects/${key}/analytics/velocity${qs}`, nowIso);
}

const byCr = (a: InProgressCr, b: InProgressCr): number => a.cr.localeCompare(b.cr);

// ── The project's week ─────────────────────────────────────────────────────

describe("the project's week counts every pointed merge since Monday 00:00 local, whatever its release", () => {
  /** Read on Tuesday 2026-12-22, 17:30 in Kolkata. */
  const NOW = "2026-12-22T12:00:00.000Z";

  /**
   * Merges across two releases and seven weeks, an unpointed merge, a CR in
   * progress, a release with nothing merged, and another project's merge.
   */
  function seed(b: BoardHandle): string {
    const key = project(b);
    const store = b.store;
    // Monday 2026-12-21 02:00 local (Sunday 20:30 UTC): this week, on Monday.
    mergedAt(store, key, "CR-WEEK-MON", "2.0.0", 5, "2026-12-20T20:30:00.000Z");
    // Tuesday 10:00 local, another release: this week, on Tuesday.
    mergedAt(store, key, "CR-WEEK-TUE", "2.1.0", 3, "2026-12-22T04:30:00.000Z");
    // Tuesday, unpointed: adds nothing.
    mergedAt(store, key, "CR-WEEK-UNPOINTED", "2.0.0", undefined, "2026-12-22T05:00:00.000Z");
    // Sunday 2026-12-20 23:00 local: last week, on Sunday.
    mergedAt(store, key, "CR-LAST-SUN", "2.0.0", 8, "2026-12-20T17:30:00.000Z");
    // Wednesday 2026-12-16 12:00 local: last week, on Wednesday.
    mergedAt(store, key, "CR-LAST-WED", "1.9.0", 2, "2026-12-16T06:30:00.000Z");
    // Tuesday 2026-11-17 local: the oldest of the six weeks.
    mergedAt(store, key, "CR-SIX-WEEKS-AGO", "1.8.0", 13, "2026-11-17T06:30:00.000Z");
    // Sunday 2026-11-15 23:00 local: seven weeks back, in none of them.
    mergedAt(store, key, "CR-SEVEN-WEEKS-AGO", "1.8.0", 21, "2026-11-15T17:30:00.000Z");
    // In progress: an open plan with its cycle active. In no total.
    plan(store, key, "CR-IN-PROGRESS", "2.0.0", 13, "2026-12-21T04:00:00.000Z");
    startWork(store, key, "CR-IN-PROGRESS", "2026-12-21T05:00:00.000Z");
    // A new release with only a planned CR, nothing merged.
    plan(store, key, "CR-NEW-RELEASE", "2.2.0", 5, "2026-12-22T06:00:00.000Z");

    // Another project on the same board merges 40 points this Tuesday.
    const other = project(b, "another-project");
    mergedAt(store, other, "CR-OTHER-PROJECT", "2.0.0", 40, "2026-12-22T04:30:00.000Z");
    return key;
  }

  test("with a new release in focus that has merged nothing, the week is the project's 8 points from Monday, a 02:00 Monday merge included", async () => {
    const b = board("Asia/Kolkata");
    const key = seed(b);

    const { status, body } = await velocityOf(b, key, "2.2.0", NOW);

    expect(status).toBe(200);
    expect(body.week).toEqual({
      start: "2026-12-21",
      points: 8,
      days: [
        { day: "2026-12-21", points: 5 },
        { day: "2026-12-22", points: 3 },
      ],
    });
  });

  test("last week's seven days run Monday to Sunday, a 23:00 Sunday merge on its Sunday", async () => {
    const b = board("Asia/Kolkata");
    const key = seed(b);

    const { status, body } = await velocityOf(b, key, "2.2.0", NOW);

    expect(status).toBe(200);
    expect(body.lastWeek).toEqual({
      start: "2026-12-14",
      points: 10,
      days: [
        { day: "2026-12-14", points: 0 },
        { day: "2026-12-15", points: 0 },
        { day: "2026-12-16", points: 2 },
        { day: "2026-12-17", points: 0 },
        { day: "2026-12-18", points: 0 },
        { day: "2026-12-19", points: 0 },
        { day: "2026-12-20", points: 8 },
      ],
    });
  });

  test("the last six weeks' totals, this one last, each with its Monday; a merge seven weeks back is in none", async () => {
    const b = board("Asia/Kolkata");
    const key = seed(b);

    const { status, body } = await velocityOf(b, key, "2.2.0", NOW);

    expect(status).toBe(200);
    expect(body.weeks).toEqual([
      { start: "2026-11-16", points: 13 },
      { start: "2026-11-23", points: 0 },
      { start: "2026-11-30", points: 0 },
      { start: "2026-12-07", points: 0 },
      { start: "2026-12-14", points: 10 },
      { start: "2026-12-21", points: 8 },
    ]);
  });

  test("with no time_zone set the week is UTC's: a merge at 20:30 UTC on Sunday is last week's", async () => {
    const b = board();
    const key = seed(b);

    const { status, body } = await velocityOf(b, key, "2.2.0", NOW);

    expect(status).toBe(200);
    expect(body.week).toEqual({
      start: "2026-12-21",
      points: 3,
      days: [
        { day: "2026-12-21", points: 0 },
        { day: "2026-12-22", points: 3 },
      ],
    });
    expect(body.lastWeek?.points).toBe(15);
    expect(body.lastWeek?.days?.at(-1)).toEqual({ day: "2026-12-20", points: 13 });
  });
});

// ── With or without a release ──────────────────────────────────────────────

describe("the velocity read answers with or without a release in focus", () => {
  const NOW = "2026-12-22T12:00:00.000Z";

  function seed(b: BoardHandle): string {
    const key = project(b);
    const store = b.store;
    mergedAt(store, key, "CR-FOCUS-A", "3.0.0", 5, "2026-12-21T09:00:00.000Z");
    mergedAt(store, key, "CR-FOCUS-B", "3.1.0", 2, "2026-12-22T09:00:00.000Z");
    plan(store, key, "CR-FOCUS-OPEN", "3.1.0", 3, "2026-12-21T09:00:00.000Z");
    startWork(store, key, "CR-FOCUS-OPEN", "2026-12-21T10:00:00.000Z", 2);
    return key;
  }

  test("with no release it answers 200: the project's week, the points in progress and the flow, and no release figures", async () => {
    const b = board();
    const key = seed(b);

    const { status, body } = await velocityOf(b, key, undefined, NOW);
    const focused = (await velocityOf(b, key, "3.0.0", NOW)).body;

    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.week).toEqual({
      start: "2026-12-21",
      points: 7,
      days: [
        { day: "2026-12-21", points: 5 },
        { day: "2026-12-22", points: 2 },
      ],
    });
    expect(body.weeks?.at(-1)).toEqual({ start: "2026-12-21", points: 7 });
    expect(body.inProgress).toEqual({
      points: 3,
      crs: [{ cr: "CR-FOCUS-OPEN", points: 3, cyclesDone: 0, cyclesPlanned: 2 }],
    });
    // The flow is the project's, the same as with a release in focus.
    expect(body.flow).toEqual(focused.flow!);
    expect(body.flow?.sampleCycles).toBe(2);
    // NEGATIVE: no release figures without a release.
    for (const field of [
      "release",
      "startTs",
      "pointsPerDay",
      "days",
      "sampleDays",
      "stage",
      "totalPoints",
      "pointsLeft",
      "target",
      "daysLeft",
      "paceNeeded",
    ]) {
      expect(body[field]).toBeUndefined();
    }
  });

  test("with a release it answers both: the project's week beside the release's own line", async () => {
    const b = board();
    const key = seed(b);

    const { status, body } = await velocityOf(b, key, "3.0.0", NOW);

    expect(status).toBe(200);
    expect(body.release).toBe("3.0.0");
    expect(body.startTs).toBe(ms("2026-12-21T09:00:00.000Z"));
    expect(body.days).toEqual([
      { day: "2026-12-21", points: 5 },
      { day: "2026-12-22", points: 0 },
    ]);
    expect(body.pointsPerDay).toBe(2.5);
    expect(body.week?.points).toBe(7);
    expect(body.inProgress?.points).toBe(3);
  });

  test("a release no CR was ever planned into still answers 404, and the burndown and forecast still require a release", async () => {
    const b = board();
    const key = seed(b);

    const unknown = await velocityOf(b, key, "9.9.9", NOW);
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toBe("no CR was ever planned into release 9.9.9");

    const required = "`release` is required — the release label to analyse, e.g. ?release=0.3.0";
    for (const what of ["burndown", "forecast"]) {
      const { status, body } = await get<VelocityBody>(b, `/api/v2/projects/${key}/analytics/${what}`, NOW);
      expect(status).toBe(400);
      expect(body.error).toBe(required);
    }
  });
});

// ── In progress ────────────────────────────────────────────────────────────

describe("the points in progress: open plans with an activated cycle, of any release, in no total", () => {
  const SKIP = { reason: "not needed", cause: "spec-design" as const, specRef: "DN-crucible-analytics §5" };

  /**
   * CR-PROG-A (3.0.0, 8 points): cycle 1 done, 2 active, 3 pending, 4 skipped.
   * CR-PROG-B (3.1.0, 5 points): cycle 1 of 2 active.
   * CR-PROG-UNPOINTED (3.0.0): cycle 1 of 1 active.
   * CR-NOT-STARTED: a plan filed, no cycle activated. CR-ABORTED: aborted.
   * CR-MERGED (1 point) merged this week.
   */
  function seed(b: BoardHandle): { key: string; progA: Plan } {
    const key = project(b);
    const store = b.store;
    plan(store, key, "CR-PROG-A", "3.0.0", 8, "2026-12-21T08:00:00.000Z");
    const progA = startWork(store, key, "CR-PROG-A", "2026-12-21T09:00:00.000Z", 4);
    at("2026-12-21T11:00:00.000Z");
    ok(store.transitionCycle(key, progA.planId, progA.cycles[0]!.id, "done"));
    ok(store.transitionCycle(key, progA.planId, progA.cycles[1]!.id, "active"));
    ok(store.transitionCycle(key, progA.planId, progA.cycles[3]!.id, "skipped", SKIP));

    plan(store, key, "CR-PROG-B", "3.1.0", 5, "2026-12-21T08:00:00.000Z");
    startWork(store, key, "CR-PROG-B", "2026-12-21T12:00:00.000Z", 2);

    plan(store, key, "CR-PROG-UNPOINTED", "3.0.0", undefined, "2026-12-21T08:00:00.000Z");
    startWork(store, key, "CR-PROG-UNPOINTED", "2026-12-21T13:00:00.000Z");

    plan(store, key, "CR-NOT-STARTED", "3.0.0", 3, "2026-12-21T08:00:00.000Z");
    at("2026-12-21T14:00:00.000Z");
    ok(store.filePlan(key, { cr: "CR-NOT-STARTED", cycles: [{ label: "c1", kind: "red-green" }] }));

    plan(store, key, "CR-ABORTED", "3.0.0", 2, "2026-12-21T08:00:00.000Z");
    const aborted = startWork(store, key, "CR-ABORTED", "2026-12-21T15:00:00.000Z");
    at("2026-12-21T16:00:00.000Z");
    ok(store.abortPlan(key, aborted.planId, SKIP));

    mergedAt(store, key, "CR-MERGED", "3.0.0", 1, "2026-12-21T17:00:00.000Z");
    return { key, progA };
  }

  test("each in-progress CR carries its points and its cycles done of planned, a skipped cycle not planned; an unpointed one is named with no points", async () => {
    const b = board();
    const { key } = seed(b);

    const { status, body } = await velocityOf(b, key, "3.0.0", "2026-12-22T12:00:00.000Z");

    expect(status).toBe(200);
    expect(body.inProgress?.points).toBe(13);
    expect([...(body.inProgress?.crs ?? [])].sort(byCr)).toEqual([
      { cr: "CR-PROG-A", points: 8, cyclesDone: 1, cyclesPlanned: 3 },
      { cr: "CR-PROG-B", points: 5, cyclesDone: 0, cyclesPlanned: 2 },
      { cr: "CR-PROG-UNPOINTED", cyclesDone: 0, cyclesPlanned: 1 },
    ]);
    expect(body.inProgress?.crs.find((c) => c.cr === "CR-PROG-UNPOINTED")).not.toHaveProperty("points");
    // In no other total: the week holds only the merge, and so does the release's pace.
    expect(body.week?.points).toBe(1);
    expect(body.weeks?.at(-1)?.points).toBe(1);
    expect((body.days ?? []).reduce((sum, d) => sum + d.points, 0)).toBe(1);
  });

  test("a CR that merges leaves the points in progress and its points move to the week", async () => {
    const b = board();
    const { key, progA } = seed(b);
    const store = b.store;
    at("2026-12-22T08:00:00.000Z");
    ok(store.transitionCycle(key, progA.planId, progA.cycles[1]!.id, "done"));
    ok(store.transitionCycle(key, progA.planId, progA.cycles[2]!.id, "active"));
    ok(store.transitionCycle(key, progA.planId, progA.cycles[2]!.id, "done"));
    ok(store.closePlan(key, progA.planId, { commit: "cr-prog-ac0de" }));

    const { status, body } = await velocityOf(b, key, undefined, "2026-12-22T12:00:00.000Z");

    expect(status).toBe(200);
    expect(body.inProgress?.points).toBe(5);
    expect((body.inProgress?.crs ?? []).map((c) => c.cr).sort()).toEqual(["CR-PROG-B", "CR-PROG-UNPOINTED"]);
    expect(body.week).toEqual({
      start: "2026-12-21",
      points: 9,
      days: [
        { day: "2026-12-21", points: 1 },
        { day: "2026-12-22", points: 8 },
      ],
    });
  });

  test("a merged CR whose plan is open again, a voided CR and a superseded CR, each with a cycle active, are not in progress", async () => {
    const b = board();
    const key = project(b);
    const store = b.store;
    // Live work: the only CR in progress.
    plan(store, key, "CR-LIVE", "3.2.0", 3, "2026-12-21T08:00:00.000Z");
    startWork(store, key, "CR-LIVE", "2026-12-21T09:00:00.000Z");
    // Merged on Monday, then a new plan filed for it and its cycle started.
    mergedAt(store, key, "CR-REOPENED", "3.2.0", 5, "2026-12-21T10:00:00.000Z");
    startWork(store, key, "CR-REOPENED", "2026-12-21T11:00:00.000Z");
    // Under way, then voided.
    plan(store, key, "CR-VOIDED", "3.2.0", 8, "2026-12-21T08:00:00.000Z");
    startWork(store, key, "CR-VOIDED", "2026-12-21T12:00:00.000Z");
    at("2026-12-21T13:00:00.000Z");
    expect(store.setQueueLifecycle(key, "CR-VOIDED", { state: "VOID", reason: "not needed" })).not.toBeNull();
    // Under way, then superseded by the live CR.
    plan(store, key, "CR-SUPERSEDED", "3.2.0", 2, "2026-12-21T08:00:00.000Z");
    startWork(store, key, "CR-SUPERSEDED", "2026-12-21T14:00:00.000Z");
    at("2026-12-21T15:00:00.000Z");
    expect(store.setQueueLifecycle(key, "CR-SUPERSEDED", { state: "SUPERSEDED", by: "CR-LIVE" })).not.toBeNull();

    const { status, body } = await velocityOf(b, key, undefined, "2026-12-22T12:00:00.000Z");

    expect(status).toBe(200);
    expect(body.inProgress).toEqual({
      points: 3,
      crs: [{ cr: "CR-LIVE", points: 3, cyclesDone: 0, cyclesPlanned: 1 }],
    });
    // The merged CR's points sit in the week, once, and nowhere else.
    expect(body.week?.points).toBe(5);
  });
});

// ── The pace needed ────────────────────────────────────────────────────────

describe("the pace needed: the points left over the days left, today and the target day both counted", () => {
  /**
   * Release 5.0.0, target 2026-12-27, in Kolkata: CR-NEED-X (8) merged on
   * 12-22, CR-NEED-Y (20) and CR-NEED-Z (32) left, CR-NEED-VOID (5) voided.
   * 60 in all, 52 left.
   */
  function seed(b: BoardHandle, withTarget = true): { key: string; targetAt?: number } {
    const key = project(b);
    const store = b.store;
    const targetAt = withTarget ? propose(store, key, "5.0.0", "2026-12-27", "2026-12-18T09:00:00.000Z") : undefined;
    plan(store, key, "CR-NEED-X", "5.0.0", 8, "2026-12-19T09:00:00.000Z");
    plan(store, key, "CR-NEED-Y", "5.0.0", 20, "2026-12-19T09:00:00.000Z");
    plan(store, key, "CR-NEED-Z", "5.0.0", 32, "2026-12-19T09:00:00.000Z");
    plan(store, key, "CR-NEED-VOID", "5.0.0", 5, "2026-12-19T09:00:00.000Z");
    at("2026-12-20T09:00:00.000Z");
    store.setQueueLifecycle(key, "CR-NEED-VOID", { state: "VOID", reason: "not needed" });
    const x = startWork(store, key, "CR-NEED-X", "2026-12-21T04:00:00.000Z");
    merge(store, key, x, "2026-12-22T05:00:00.000Z");
    return { key, ...(targetAt !== undefined ? { targetAt } : {}) };
  }

  test("52 points left on 2026-12-22 against 2026-12-27 is 52/6, with the points left, the release's total and the days left", async () => {
    const b = board("Asia/Kolkata");
    const { key, targetAt } = seed(b);

    const { status, body } = await velocityOf(b, key, "5.0.0", "2026-12-22T12:00:00.000Z");

    expect(status).toBe(200);
    expect(body.stage).toBe("under-way");
    expect(body.totalPoints).toBe(60);
    expect(body.pointsLeft).toBe(52);
    expect(body.target).toBe(targetAt!);
    expect(body.daysLeft).toBe(6);
    expect(body.paceNeeded).toBe(52 / 6);
  });

  test("today is the local day: at 01:30 on 12-23 in Kolkata (20:00 UTC on 12-22) five days are left", async () => {
    const b = board("Asia/Kolkata");
    const { key } = seed(b);

    const { status, body } = await velocityOf(b, key, "5.0.0", "2026-12-22T20:00:00.000Z");

    expect(status).toBe(200);
    expect(body.daysLeft).toBe(5);
    expect(body.paceNeeded).toBe(52 / 5);
  });

  test("on the target day itself one day is left, and all 52 points are needed that day", async () => {
    const b = board("Asia/Kolkata");
    const { key } = seed(b);

    const { status, body } = await velocityOf(b, key, "5.0.0", "2026-12-27T06:00:00.000Z");

    expect(status).toBe(200);
    expect(body.daysLeft).toBe(1);
    expect(body.paceNeeded).toBe(52);
  });

  test("once the target day has passed, at 01:30 on 12-28 local, the pace needed and the days left are absent and the points left stay", async () => {
    const b = board("Asia/Kolkata");
    const { key } = seed(b);

    const { status, body } = await velocityOf(b, key, "5.0.0", "2026-12-27T20:00:00.000Z");

    expect(status).toBe(200);
    expect(body.pointsLeft).toBe(52);
    expect(body.totalPoints).toBe(60);
    expect(body.paceNeeded).toBeUndefined();
    expect(body.daysLeft).toBeUndefined();
  });

  test("with no declared target the pace needed is absent, never defaulted, and the points left stay", async () => {
    const b = board("Asia/Kolkata");
    const { key } = seed(b, false);

    const { status, body } = await velocityOf(b, key, "5.0.0", "2026-12-22T12:00:00.000Z");

    expect(status).toBe(200);
    expect(body.pointsLeft).toBe(52);
    expect(body.totalPoints).toBe(60);
    expect(body.target).toBeUndefined();
    expect(body.paceNeeded).toBeUndefined();
  });

  test("once nothing is left the pace needed is absent and the points left are 0", async () => {
    const b = board("Asia/Kolkata");
    const { key } = seed(b);
    const store = b.store;
    merge(store, key, startWork(store, key, "CR-NEED-Y", "2026-12-22T06:00:00.000Z"), "2026-12-22T07:00:00.000Z");
    merge(store, key, startWork(store, key, "CR-NEED-Z", "2026-12-22T08:00:00.000Z"), "2026-12-22T09:00:00.000Z");

    const { status, body } = await velocityOf(b, key, "5.0.0", "2026-12-22T12:00:00.000Z");

    expect(status).toBe(200);
    expect(body.pointsLeft).toBe(0);
    expect(body.totalPoints).toBe(60);
    expect(body.paceNeeded).toBeUndefined();
  });
});

// ── What the release lines need ────────────────────────────────────────────

describe("the release line says whether the release has started, is under way or has shipped", () => {
  test("a shipped release answers its ship and how it met its target by local calendar day, and no pace needed", async () => {
    const b = board("Asia/Kolkata");
    const key = project(b);
    const store = b.store;
    const targetAt = propose(store, key, "4.0.0", "2026-12-27", "2026-12-18T09:00:00.000Z");
    mergedAt(store, key, "CR-SHIPPED-A", "4.0.0", 8, "2026-12-21T09:00:00.000Z");
    plan(store, key, "CR-SHIPPED-LEFT", "4.0.0", 5, "2026-12-21T09:00:00.000Z");
    // 01:30 on 12-24 in Kolkata (20:00 UTC on 12-23): three days before the target's date.
    ship(store, key, "4.0.0", "2026-12-23T20:00:00.000Z");

    const { status, body } = await velocityOf(b, key, "4.0.0", "2026-12-25T12:00:00.000Z");

    expect(status).toBe(200);
    expect(body.stage).toBe("shipped");
    expect(body.deliveredAt).toBe(sec("2026-12-23T20:00:00.000Z"));
    expect(body.outcome).toBe("ahead");
    expect(body.outcomeDays).toBe(3);
    expect(body.target).toBe(targetAt);
    expect(body.paceNeeded).toBeUndefined();
  });

  test("a release with CRs planned and no cycle started answers that it has not started, with no start", async () => {
    const b = board();
    const key = project(b);
    const store = b.store;
    plan(store, key, "CR-NOT-YET", "4.1.0", 5, "2026-12-21T09:00:00.000Z");
    mergedAt(store, key, "CR-ELSEWHERE", "4.0.0", 3, "2026-12-21T10:00:00.000Z");

    const { status, body } = await velocityOf(b, key, "4.1.0", "2026-12-22T12:00:00.000Z");

    expect(status).toBe(200);
    expect(body.stage).toBe("not-started");
    expect(body.startTs).toBeUndefined();
    expect(body.deliveredAt).toBeUndefined();
    expect(body.totalPoints).toBe(5);
    expect(body.pointsLeft).toBe(5);
    // The project's week is there all the same.
    expect(body.week?.points).toBe(3);
  });

  test("a release not started has no pace needed though a target is declared, its points left and its target still answered", async () => {
    const b = board("Asia/Kolkata");
    const key = project(b);
    const store = b.store;
    const targetAt = propose(store, key, "4.3.0", "2026-12-27", "2026-12-18T09:00:00.000Z");
    plan(store, key, "CR-NOT-YET-A", "4.3.0", 13, "2026-12-21T09:00:00.000Z");
    plan(store, key, "CR-NOT-YET-B", "4.3.0", 8, "2026-12-21T09:05:00.000Z");
    mergedAt(store, key, "CR-ELSEWHERE", "4.2.0", 3, "2026-12-21T10:00:00.000Z");

    const { status, body } = await velocityOf(b, key, "4.3.0", "2026-12-22T12:00:00.000Z");

    expect(status).toBe(200);
    expect(body.stage).toBe("not-started");
    expect(body.pointsPerDay).toBeUndefined();
    expect(body.paceNeeded).toBeUndefined();
    expect(body.pointsLeft).toBe(21);
    expect(body.totalPoints).toBe(21);
    expect(body.target).toBe(targetAt);
  });

  test("a started, unshipped release is under way, with no ship and no outcome", async () => {
    const b = board();
    const key = project(b);
    const store = b.store;
    plan(store, key, "CR-UNDER-WAY", "4.2.0", 5, "2026-12-21T09:00:00.000Z");
    startWork(store, key, "CR-UNDER-WAY", "2026-12-21T10:00:00.000Z");

    const { status, body } = await velocityOf(b, key, "4.2.0", "2026-12-22T12:00:00.000Z");

    expect(status).toBe(200);
    expect(body.stage).toBe("under-way");
    expect(body.startTs).toBe(ms("2026-12-21T10:00:00.000Z"));
    expect(body.deliveredAt).toBeUndefined();
    expect(body.outcome).toBeUndefined();
    expect(body.outcomeDays).toBeUndefined();
  });
});
