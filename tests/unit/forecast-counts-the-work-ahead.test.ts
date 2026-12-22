// The forecast counts the work queued ahead of the release (GET
// …/analytics/forecast).
//
// Design: docs/research/DN-crucible-analytics.md, "What changed on
// 2026-12-22", rule 10: the points left in the unshipped releases ahead of
// this one, in the roadmap's order, are worked through first; a release ships
// before the next one's work starts.
//
// - The roadmap orders releases by version (`compareVersionLabels` in
//   src/store.ts: `1.9.0` before `1.10.0`), never by when they were proposed.
// - The answer's `remainingPoints` stays the release's own. Two fields are
//   new: `pointsAhead`, the points left in the unshipped releases ahead, and
//   `releasesAhead`, those releases' labels, in the roadmap's order.
// - The draws work through the points ahead first, then the release's own.
// - An unpointed CR in a release ahead refuses the date as one of the
//   release's own does, and is named in `unpointed`.
// - A shipped release ahead counts for nothing, and the first unshipped
//   release reads as it does with nothing ahead.
//
// Every project here starts today with one 8-point merge, so the forecast's
// sample is that one day and every draw burns 8 points a day: N points land
// ceil(N / 8) days from now, P50 and P80 alike. Every board is the in-process
// router (no socket) over a ":memory:" store with no zone set (UTC).
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import type { Store } from "../../src/store.ts";
import type { Plan } from "../../src/types.ts";
import { bootInProcess, restoreServerLimitsFixture, serverConfigDir } from "../helpers/server-limits-fixture.ts";

const ORIGIN = "http://board.invalid";
const AGENT = "work-ahead-orchestrator";
const DAY_MS = 86_400_000;
const NOW = "2026-12-22T12:00:00.000Z";

afterEach(() => {
  setSystemTime();
  restoreServerLimitsFixture();
});

interface ForecastBody {
  ok?: boolean;
  release?: string;
  status?: string;
  remainingPoints?: number;
  pointsAhead?: number;
  releasesAhead?: string[];
  unpointed?: string[];
  sampleDays?: number;
  p50Ts?: number;
  p80Ts?: number;
  [key: string]: unknown;
}

function board(): BoardHandle {
  serverConfigDir();
  return bootInProcess();
}

function project(b: BoardHandle): string {
  const key = crypto.randomUUID();
  b.store.addProject({ key, name: "work-ahead", type: "backend", sutRoot: "/tmp/work-ahead" });
  return key;
}

function at(iso: string): void {
  setSystemTime(new Date(iso));
}

const ms = (iso: string): number => Date.parse(iso);

function ok<T extends object>(result: T): Exclude<T, { error: string }> {
  if ("error" in result) throw new Error(`store op refused: ${String((result as { error: string }).error)}`);
  return result as Exclude<T, { error: string }>;
}

function propose(store: Store, key: string, release: string, iso: string): void {
  at(iso);
  store.recordReleaseProposal(key, AGENT, { label: release, targetAt: ms("2027-01-31T00:00:00.000Z") / 1000 });
}

/** `cr-plan` into `release` at 2026-12-20, pointed or unpointed. */
function plan(store: Store, key: string, cr: string, release: string, points: number | undefined, wave: string): void {
  at("2026-12-20T09:00:00.000Z");
  store.upsertQueueEntry(key, { cr, release, wave, title: cr, ...(points !== undefined ? { points } : {}) });
}

/** The project's one merge: `cr` (8 points, in `release`) starts at 10:00 today and merges at 11:00. */
function mergeToday(store: Store, key: string, cr: string, release: string, wave: string): void {
  plan(store, key, cr, release, 8, wave);
  at("2026-12-22T10:00:00.000Z");
  const filed: Plan = ok(store.filePlan(key, { cr, cycles: [{ label: "c1", kind: "red-green" }] }));
  ok(store.transitionCycle(key, filed.planId, filed.cycles[0]!.id, "active"));
  at("2026-12-22T11:00:00.000Z");
  ok(store.transitionCycle(key, filed.planId, filed.cycles[0]!.id, "done"));
  ok(store.closePlan(key, filed.planId, { commit: `${cr.toLowerCase()}c0de` }));
}

async function forecastOf(b: BoardHandle, key: string, release: string): Promise<ForecastBody> {
  at(NOW);
  const res = await b.fetch(
    new Request(`${ORIGIN}/api/v2/projects/${key}/analytics/forecast?release=${encodeURIComponent(release)}&seed=7`),
  );
  expect(res.status).toBe(200);
  return (await res.json()) as ForecastBody;
}

/** `days` whole days of draws from the read's "now". */
const landsIn = (days: number): number => ms(NOW) + days * DAY_MS;

describe("the forecast works through the points left in the releases ahead first, in the roadmap's order", () => {
  /**
   * 1.10.0 is proposed before 1.9.0, but the roadmap puts 1.9.0 first.
   * 1.9.0: 34 + 21 + 8 + 2 = 65 points left, and the project's one merge (8).
   * 1.10.0: 13 + 8 = 21 points of its own.
   */
  function seed(b: BoardHandle): string {
    const key = project(b);
    const store = b.store;
    propose(store, key, "1.10.0", "2026-12-18T09:00:00.000Z");
    propose(store, key, "1.9.0", "2026-12-19T09:00:00.000Z");
    plan(store, key, "CR-AHEAD-A", "1.9.0", 34, "1");
    plan(store, key, "CR-AHEAD-B", "1.9.0", 21, "1");
    plan(store, key, "CR-AHEAD-C", "1.9.0", 8, "1");
    plan(store, key, "CR-AHEAD-D", "1.9.0", 2, "1");
    plan(store, key, "CR-OWN-A", "1.10.0", 13, "2");
    plan(store, key, "CR-OWN-B", "1.10.0", 8, "2");
    mergeToday(store, key, "CR-AHEAD-DONE", "1.9.0", "1");
    return key;
  }

  test("with 65 points left ahead and 21 of its own, the release is dated as 86 points are: 11 days out, not 3", async () => {
    const b = board();
    const key = seed(b);

    const body = await forecastOf(b, key, "1.10.0");

    expect(body.status).toBe("ok");
    expect(body.sampleDays).toBe(1);
    expect(body.remainingPoints).toBe(21);
    expect(body.pointsAhead).toBe(65);
    expect(body.releasesAhead).toEqual(["1.9.0"]);
    expect(body.p50Ts).toBe(landsIn(11));
    expect(body.p80Ts).toBe(landsIn(11));
  });

  test("the first unshipped release in the roadmap's order has nothing ahead and is dated on its own 65 points", async () => {
    const b = board();
    const key = seed(b);

    const first = await forecastOf(b, key, "1.9.0");
    const later = await forecastOf(b, key, "1.10.0");

    expect(first.status).toBe("ok");
    expect(first.remainingPoints).toBe(65);
    expect(first.pointsAhead ?? 0).toBe(0);
    expect(first.releasesAhead ?? []).toEqual([]);
    expect(first.p50Ts).toBe(landsIn(9));
    // The later release is dated after the first, never before it.
    expect(later.p50Ts).toBe(landsIn(11));
  });
});

describe("only the unshipped releases ahead count", () => {
  test("a shipped release ahead counts for nothing, its CR left unmerged at the ship included; the unshipped one between counts", async () => {
    const b = board();
    const key = project(b);
    const store = b.store;
    propose(store, key, "2.0.0", "2026-12-18T09:00:00.000Z");
    propose(store, key, "2.1.0", "2026-12-18T09:05:00.000Z");
    propose(store, key, "2.2.0", "2026-12-18T09:10:00.000Z");
    plan(store, key, "CR-SHIPPED-LEFT", "2.0.0", 5, "1");
    plan(store, key, "CR-MID-A", "2.1.0", 8, "2");
    plan(store, key, "CR-LAST-A", "2.2.0", 3, "3");
    mergeToday(store, key, "CR-SHIPPED-DONE", "2.0.0", "1");
    at("2026-12-22T11:30:00.000Z");
    store.recordMilestoneEvent(key, AGENT, "release", {
      label: "2.0.0",
      commit: "5h1pc0de",
      releasedAt: ms("2026-12-22T11:30:00.000Z") / 1000,
    });

    const last = await forecastOf(b, key, "2.2.0");
    const middle = await forecastOf(b, key, "2.1.0");

    expect(last.status).toBe("ok");
    expect(last.remainingPoints).toBe(3);
    expect(last.pointsAhead).toBe(8);
    expect(last.releasesAhead).toEqual(["2.1.0"]);
    // 8 ahead + 3 of its own: 2 days of 8.
    expect(last.p50Ts).toBe(landsIn(2));

    expect(middle.status).toBe("ok");
    expect(middle.remainingPoints).toBe(8);
    expect(middle.pointsAhead ?? 0).toBe(0);
    expect(middle.releasesAhead ?? []).toEqual([]);
    expect(middle.p50Ts).toBe(landsIn(1));
  });
});

describe("an unpointed CR ahead refuses the date", () => {
  test("an unpointed CR in the release ahead refuses the forecast as an unpointed CR of its own does, and is named", async () => {
    const b = board();
    const key = project(b);
    const store = b.store;
    propose(store, key, "3.0.0", "2026-12-18T09:00:00.000Z");
    propose(store, key, "3.1.0", "2026-12-18T09:05:00.000Z");
    plan(store, key, "CR-AHEAD-UNPOINTED", "3.0.0", undefined, "1");
    plan(store, key, "CR-AHEAD-POINTED", "3.0.0", 5, "1");
    plan(store, key, "CR-OWN-POINTED", "3.1.0", 3, "2");
    mergeToday(store, key, "CR-SEED", "3.0.0", "1");

    const body = await forecastOf(b, key, "3.1.0");

    expect(body.status).toBe("unpointed");
    expect(body.unpointed).toEqual(["CR-AHEAD-UNPOINTED"]);
    expect(body.remainingPoints).toBe(3);
    expect(body.p50Ts).toBeUndefined();
    expect(body.p80Ts).toBeUndefined();
  });
});
