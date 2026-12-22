// The forecast read (GET …/analytics/forecast) samples the project's last 14
// local days, today included, zero-filled, whatever the release.
//
// Design: docs/research/DN-crucible-analytics.md, "What changed on
// 2026-12-22", §7 (the forecast) and §8 (schedule health).
//
// - The draws sample the project's daily pointed merges over its last 14
//   local days. A project younger than that samples the days since its first
//   activated cycle, or its first merge where that comes first.
// - A release needs no merge of its own to be dated. A project with no pointed
//   merge in those days answers `insufficient_history`. `unpointed` still
//   refuses.
// - Schedule health compares calendar dates: a P80 on the target's own date
//   is `ahead`.
// - A shipped release reads its days as of its ship, so it answers the same
//   on any later day.
//
// Exact dates come from zero-variance histories: when every sampled day merged
// the same points, every draw of any correct sampler completes on the same day.
// Every board is the in-process router over a ":memory:" store, its zone set in
// its own `crucible.toml`; records are stamped by moving the runtime's clock.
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
const AGENT = "forecast-orchestrator";
const DAY_MS = 86_400_000;

afterEach(() => {
  setSystemTime();
  restoreServerLimitsFixture();
});

interface ForecastBody {
  ok?: boolean;
  release?: string;
  remainingPoints?: number;
  p50Ts?: number;
  p80Ts?: number;
  scheduleHealth?: string;
  sampleDays?: number;
  status?: string;
  unpointed?: string[];
  deliveredAt?: number;
  [key: string]: unknown;
}

function board(timeZone?: string): BoardHandle {
  const dir = serverConfigDir();
  if (timeZone !== undefined) writeRaw(dir, `[server]\ntime_zone = "${timeZone}"\n`);
  return bootInProcess();
}

function project(b: BoardHandle): string {
  const key = crypto.randomUUID();
  b.store.addProject({ key, name: "forecast-days", type: "backend", sutRoot: "/tmp/forecast-days" });
  return key;
}

function at(iso: string): void {
  setSystemTime(new Date(iso));
}

const ms = (iso: string): number => Date.parse(iso);
const sec = (iso: string): number => Math.floor(Date.parse(iso) / 1000);

function ok<T extends object>(result: T): Exclude<T, { error: string }> {
  if ("error" in result) throw new Error(`store op refused: ${String((result as { error: string }).error)}`);
  return result as Exclude<T, { error: string }>;
}

function plan(store: Store, key: string, cr: string, release: string, points: number | undefined, iso: string): void {
  at(iso);
  store.upsertQueueEntry(key, { cr, release, wave: "1", title: cr, ...(points !== undefined ? { points } : {}) });
}

function startWork(store: Store, key: string, cr: string, iso: string): Plan {
  at(iso);
  const filed = ok(store.filePlan(key, { cr, cycles: [{ label: "c1", kind: "red-green" }] }));
  ok(store.transitionCycle(key, filed.planId, filed.cycles[0]!.id, "active"));
  return filed;
}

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

/** `points` merged into `release` at 10:00 UTC on each day from `firstDay` to `lastDay` inclusive. */
function dailyMerges(store: Store, key: string, release: string, points: number, firstDay: string, lastDay: string): void {
  for (let t = ms(`${firstDay}T10:00:00.000Z`); t <= ms(`${lastDay}T10:00:00.000Z`); t += DAY_MS) {
    const day = new Date(t).toISOString().slice(0, 10);
    mergedAt(store, key, `CR-DAILY-${day}`, release, points, new Date(t).toISOString());
  }
}

async function forecastOf(b: BoardHandle, key: string, release: string, nowIso: string): Promise<{ status: number; body: ForecastBody }> {
  at(nowIso);
  const res = await b.fetch(
    new Request(`${ORIGIN}/api/v2/projects/${key}/analytics/forecast?release=${encodeURIComponent(release)}&seed=42`),
  );
  return { status: res.status, body: (await res.json()) as ForecastBody };
}

const NOW = "2026-12-22T12:00:00.000Z";

describe("the forecast samples the project's last 14 days, today included", () => {
  test("a release with no merge of its own is dated from the project's 14 days of 10 points: 30 points left land exactly 3 days from now", async () => {
    const b = board();
    const key = project(b);
    const store = b.store;
    // An older merge: the project is older than 14 days.
    mergedAt(store, key, "CR-OLDER", "6.0.0", 7, "2026-11-20T10:00:00.000Z");
    // Another release merges 10 points on each of the last 14 days, 12-09 to today.
    dailyMerges(store, key, "6.0.0", 10, "2026-12-09", "2026-12-22");
    // The release under test: nothing merged, 30 points planned.
    plan(store, key, "CR-UNMERGED", "6.1.0", 30, "2026-12-20T09:00:00.000Z");

    const { status, body } = await forecastOf(b, key, "6.1.0", NOW);

    expect(status).toBe(200);
    expect(body.status).toBe("ok");
    expect(body.sampleDays).toBe(14);
    expect(body.remainingPoints).toBe(30);
    expect(body.p50Ts).toBe(ms(NOW) + 3 * DAY_MS);
    expect(body.p80Ts).toBe(ms(NOW) + 3 * DAY_MS);
  });

  test("a project with no pointed merge in its last 14 days answers insufficient_history, though the release merged before them", async () => {
    const b = board();
    const key = project(b);
    const store = b.store;
    // The release's own merges, more than 14 days back.
    mergedAt(store, key, "CR-EARLY-1", "6.2.0", 5, "2026-11-20T10:00:00.000Z");
    mergedAt(store, key, "CR-EARLY-2", "6.2.0", 5, "2026-11-25T10:00:00.000Z");
    // Inside the 14 days, only an unpointed merge.
    mergedAt(store, key, "CR-UNPOINTED-MERGE", "6.2.0", undefined, "2026-12-21T10:00:00.000Z");
    plan(store, key, "CR-LEFT", "6.2.0", 10, "2026-11-20T09:00:00.000Z");

    const { status, body } = await forecastOf(b, key, "6.2.0", NOW);

    expect(status).toBe(200);
    expect(body.status).toBe("insufficient_history");
    expect(body.sampleDays).toBe(14);
    expect(body.remainingPoints).toBe(10);
    expect(body.p50Ts).toBeUndefined();
    expect(body.p80Ts).toBeUndefined();
    expect(body.scheduleHealth).toBeUndefined();
  });

  test("a project younger than 14 days samples the days since its first activated cycle: 12-18 to 12-22 is 5 days", async () => {
    const b = board();
    const key = project(b);
    const store = b.store;
    // The release's CRs were filed on 12-10, before any work.
    plan(store, key, "CR-YOUNG-OPEN", "7.0.0", 6, "2026-12-10T09:00:00.000Z");
    plan(store, key, "CR-YOUNG-DONE", "7.0.0", 6, "2026-12-10T09:00:00.000Z");
    // The project's first activated cycle, 12-18; its first merge, 12-19.
    startWork(store, key, "CR-YOUNG-OPEN", "2026-12-18T10:00:00.000Z");
    merge(store, key, startWork(store, key, "CR-YOUNG-DONE", "2026-12-19T09:00:00.000Z"), "2026-12-19T10:00:00.000Z");

    const { status, body } = await forecastOf(b, key, "7.0.0", NOW);

    expect(status).toBe(200);
    expect(body.status).toBe("ok");
    expect(body.sampleDays).toBe(5);
    expect(body.remainingPoints).toBe(6);
  });

  test("a project whose first merge, a backfilled plan's, comes before its first activated cycle samples from that merge: 12-17 to 12-22 is 6 days", async () => {
    const b = board();
    const key = project(b);
    const store = b.store;
    plan(store, key, "CR-BACKFILLED", "7.1.0", 4, "2026-12-10T09:00:00.000Z");
    plan(store, key, "CR-AFTER", "7.1.0", 4, "2026-12-10T09:00:00.000Z");
    at("2026-12-17T10:00:00.000Z");
    const backfilled = ok(store.filePlan(key, { cr: "CR-BACKFILLED", cycles: [] }));
    ok(store.closePlan(key, backfilled.planId, { commit: "bac0f111" }));
    startWork(store, key, "CR-AFTER", "2026-12-19T10:00:00.000Z");

    const { status, body } = await forecastOf(b, key, "7.1.0", NOW);

    expect(status).toBe(200);
    expect(body.status).toBe("ok");
    expect(body.sampleDays).toBe(6);
  });

  test("the days are local: in Kolkata a first cycle at 01:30 on 12-18 (20:00 UTC on 12-17) samples 12-18 to 12-22, 5 days", async () => {
    const b = board("Asia/Kolkata");
    const key = project(b);
    const store = b.store;
    plan(store, key, "CR-LOCAL-OPEN", "7.2.0", 6, "2026-12-10T09:00:00.000Z");
    plan(store, key, "CR-LOCAL-DONE", "7.2.0", 6, "2026-12-10T09:00:00.000Z");
    startWork(store, key, "CR-LOCAL-OPEN", "2026-12-17T20:00:00.000Z");
    merge(store, key, startWork(store, key, "CR-LOCAL-DONE", "2026-12-19T09:00:00.000Z"), "2026-12-19T10:00:00.000Z");

    const { status, body } = await forecastOf(b, key, "7.2.0", NOW);

    expect(status).toBe(200);
    expect(body.status).toBe("ok");
    expect(body.sampleDays).toBe(5);
  });

  test("an unpointed CR left in the release still refuses with unpointed, naming it, though the release has no merge of its own", async () => {
    const b = board();
    const key = project(b);
    const store = b.store;
    dailyMerges(store, key, "6.0.0", 10, "2026-12-09", "2026-12-22");
    plan(store, key, "CR-POINTED-LEFT", "6.3.0", 10, "2026-12-20T09:00:00.000Z");
    plan(store, key, "CR-NO-POINTS", "6.3.0", undefined, "2026-12-20T09:00:00.000Z");

    const { status, body } = await forecastOf(b, key, "6.3.0", NOW);

    expect(status).toBe(200);
    expect(body.status).toBe("unpointed");
    expect(body.unpointed).toEqual(["CR-NO-POINTS"]);
    expect(body.p50Ts).toBeUndefined();
    expect(body.p80Ts).toBeUndefined();
  });
});

describe("schedule health compares calendar dates", () => {
  test("a P80 at 12:00 on the target's own date is ahead", async () => {
    const b = board();
    const key = project(b);
    const store = b.store;
    // The release's own 14 days of 10 points, its remaining CR filed on the first of them.
    plan(store, key, "CR-HEALTH-LEFT", "8.0.0", 30, "2026-12-09T09:00:00.000Z");
    dailyMerges(store, key, "8.0.0", 10, "2026-12-09", "2026-12-22");
    at("2026-12-09T08:00:00.000Z");
    store.recordReleaseProposal(key, AGENT, { label: "8.0.0", targetAt: sec("2026-12-25T00:00:00.000Z") });

    const { status, body } = await forecastOf(b, key, "8.0.0", NOW);

    expect(status).toBe(200);
    expect(body.status).toBe("ok");
    // P50 and P80 are 12:00 UTC on 12-25, later than the target's midnight but on its date.
    expect(body.p80Ts).toBe(ms("2026-12-25T12:00:00.000Z"));
    expect(body.scheduleHealth).toBe("ahead");
  });
});

describe("a shipped release reads its days as of its ship", () => {
  test("shipped on 12-10 by a project whose first cycle was on 12-05, it rests on 6 days on any later read", async () => {
    const b = board();
    const key = project(b);
    const store = b.store;
    // Filed on 12-01, work began on 12-05, merged on 12-08, shipped on 12-10.
    plan(store, key, "CR-SHIP-ONLY", "9.0.0", 5, "2026-12-01T09:00:00.000Z");
    merge(store, key, startWork(store, key, "CR-SHIP-ONLY", "2026-12-05T10:00:00.000Z"), "2026-12-08T10:00:00.000Z");
    at("2026-12-10T12:00:00.000Z");
    store.recordMilestoneEvent(key, AGENT, "release", { label: "9.0.0", commit: "5h1pc0de", releasedAt: sec("2026-12-10T12:00:00.000Z") });

    const first = await forecastOf(b, key, "9.0.0", "2026-12-20T12:00:00.000Z");
    const later = await forecastOf(b, key, "9.0.0", "2027-01-15T12:00:00.000Z");

    expect(first.status).toBe(200);
    expect(first.body.status).toBe("shipped");
    expect(first.body.sampleDays).toBe(6);
    expect(later.body).toEqual(first.body);
  });
});
