// The forecast of a release the board records as shipped:
// GET …/analytics/forecast answers how it shipped, not a simulation.
//
// A shipped release has nothing left, so a forecast that simulates from
// "now" answers P50 = P80 = the instant the page is read, on every read,
// forever. These tests drive the real route on an in-process board holding
// real records — a release proposed with a target, its CRs merged, and the
// release recorded as shipped — and assert the shipped answer:
//
//   - `status: "shipped"` and `deliveredAt`, the ship date in epoch seconds
//     (the release record's own field and unit);
//   - against a declared target, `outcome` (`ahead`, `on-time`, `behind`)
//     and `outcomeDays`, whole UTC calendar days, never negative, `0` for
//     `on-time`; with no target, both absent;
//   - no `p50Ts`, `p80Ts` or `scheduleHealth`; `release` and
//     `remainingPoints` stay.
//
// Time is controlled the way the existing forecast suite controls it:
// `setSystemTime`, which both the store's writes and the route's `now` read.
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, send } from "../helpers/run-stream-harness.ts";

/** Narrow a store op's `T | { error: string }` union, loudly. */
function planned<T extends object>(result: T): Exclude<T, { error: string }> {
  if ("error" in result) throw new Error(`plan op refused: ${String((result as { error: string }).error)}`);
  return result as Exclude<T, { error: string }>;
}

interface AnalyticsBody {
  ok?: boolean;
  release?: string;
  remainingPoints?: number;
  p50Ts?: number;
  p80Ts?: number;
  scheduleHealth?: string;
  status?: string;
  deliveredAt?: number;
  outcome?: string;
  outcomeDays?: number;
  unpointed?: string[];
  target?: number;
  ideal?: Array<{ ts: number; remaining: number }>;
  [key: string]: unknown;
}

const ORCH = "orchestrator-1";
const RELEASE = "4.2.0";
const DAY_MS = 86_400_000;
/** The default instant the page is read: well after every ship below. */
const READ_ISO = "2026-12-20T12:00:00.000Z";

let handle: BoardHandle | undefined;

afterEach(() => {
  setSystemTime();
  handle?.stop();
  handle = undefined;
});

function boot(key: string, name: string): BoardHandle {
  handle = bootInProcess(":memory:");
  handle.store.addProject({ key, name, type: "backend", sutRoot: "/tmp", retention: 1_000_000 });
  return handle;
}

/** Epoch seconds of an ISO instant — the unit a release record carries its dates in. */
function sec(iso: string): number {
  return Math.floor(Date.parse(iso) / 1000);
}

async function getJson(path: string): Promise<{ status: number; body: AnalyticsBody }> {
  const res = await send(handle!, path);
  let body: AnalyticsBody = {};
  try {
    body = (await res.json()) as AnalyticsBody;
  } catch {
    // No JSON body: fail on the fields below, never on a parse throw.
  }
  return { status: res.status, body };
}

function readForecast(key: string, release: string, atIso: string, seed = 42) {
  setSystemTime(new Date(atIso));
  return getJson(
    `/api/v2/projects/${key}/analytics/forecast?release=${encodeURIComponent(release)}&seed=${seed}`,
  );
}

function readBurndown(key: string, release: string, atIso: string) {
  setSystemTime(new Date(atIso));
  return getJson(`/api/v2/projects/${key}/analytics/burndown?release=${encodeURIComponent(release)}`);
}

function fileCr(key: string, cr: string, release: string, points: number, filedIso: string): void {
  setSystemTime(new Date(filedIso));
  handle!.store.upsertQueueEntry(key, { cr, release, wave: "1", title: cr, points });
}

/** Close one already-filed CR's plan at `mergedIso`. */
function mergeCr(key: string, cr: string, mergedIso: string): void {
  setSystemTime(new Date(mergedIso));
  const plan = planned(handle!.store.filePlan(key, { cr, cycles: [{ label: "c1", kind: "red-green" }] }));
  planned(handle!.store.transitionCycle(key, plan.planId, plan.cycles[0]!.id, "active"));
  planned(handle!.store.transitionCycle(key, plan.planId, plan.cycles[0]!.id, "done"));
  planned(handle!.store.closePlan(key, plan.planId, { commit: `${cr.toLowerCase()}c0de` }));
}

/** The release's two CRs, filed on 12-01 and both merged by 12-04: nothing is left. */
function releaseWorkAllMerged(key: string): void {
  fileCr(key, "CR-SHIP-A", RELEASE, 3, "2026-12-01T09:00:00.000Z");
  fileCr(key, "CR-SHIP-B", RELEASE, 2, "2026-12-01T09:00:00.000Z");
  mergeCr(key, "CR-SHIP-A", "2026-12-02T10:00:00.000Z");
  mergeCr(key, "CR-SHIP-B", "2026-12-04T10:00:00.000Z");
}

/** Propose the release with a declared target, as a release plan is declared. */
function proposeWithTarget(key: string, targetIso: string): void {
  setSystemTime(new Date("2026-12-01T08:00:00.000Z"));
  handle!.store.recordReleaseProposal(key, ORCH, { label: RELEASE, targetAt: sec(targetIso) });
}

/** Record the release as shipped at `shipIso`, as the release ceremony records it. */
function ship(key: string, shipIso: string, commitChar: string, extra: { targetAt?: number } = {}): void {
  setSystemTime(new Date(shipIso));
  handle!.store.recordMilestoneEvent(key, ORCH, "release", {
    label: RELEASE,
    commit: commitChar.repeat(40),
    releasedAt: sec(shipIso),
    ...extra,
  });
}

/** A release proposed with `targetIso` (or none), its work merged, shipped at `shipIso`. */
function shippedRelease(key: string, shipIso: string, targetIso?: string): void {
  releaseWorkAllMerged(key);
  if (targetIso !== undefined) proposeWithTarget(key, targetIso);
  ship(key, shipIso, "a");
  // The fixture really holds one shipped record for the label, carrying the
  // ship date (and the target, when one was declared) — measured, not assumed.
  const held = handle!.store.listReleases(key).filter((record) => record.label === RELEASE);
  expect(held.length).toBe(1);
  expect(held[0]!.deliveredAt).toBe(sec(shipIso));
  expect(held[0]!.targetAt).toBe(targetIso === undefined ? undefined : sec(targetIso));
}

describe("forecast of a shipped release: GET …/analytics/forecast answers how it shipped", () => {
  test("a release with a recorded ship date answers status shipped with that date in epoch seconds, and no P50, P80 or schedule health", async () => {
    const key = "00000000-0000-7000-8301-000000000001";
    boot(key, "shipped-basic");
    shippedRelease(key, "2026-12-06T15:00:00.000Z", "2026-12-07T00:00:00.000Z");

    const { status, body } = await readForecast(key, RELEASE, READ_ISO);
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.status).toBe("shipped");
    expect(body.deliveredAt).toBe(sec("2026-12-06T15:00:00.000Z"));
    expect(body.release).toBe(RELEASE);
    expect(body.remainingPoints).toBe(0);
    // NEGATIVE — no simulated band and no schedule health for a shipped release.
    expect(body.p50Ts).toBeUndefined();
    expect(body.p80Ts).toBeUndefined();
    expect(body.scheduleHealth).toBeUndefined();
  });

  test("shipped on an earlier UTC day than the target is ahead by whole UTC calendar days, not by elapsed hours", async () => {
    const key = "00000000-0000-7000-8301-000000000002";
    boot(key, "shipped-ahead");
    // 26 hours apart, but two UTC calendar days: 12-05 against 12-07.
    shippedRelease(key, "2026-12-05T23:00:00.000Z", "2026-12-07T01:00:00.000Z");

    const { status, body } = await readForecast(key, RELEASE, READ_ISO);
    expect(status).toBe(200);
    expect(body.status).toBe("shipped");
    expect(body.deliveredAt).toBe(sec("2026-12-05T23:00:00.000Z"));
    expect(body.outcome).toBe("ahead");
    expect(body.outcomeDays).toBe(2);
    expect(body.scheduleHealth).toBeUndefined();
  });

  test("shipped late on the target's own UTC day, hours after the target instant, is on-time with zero days", async () => {
    const key = "00000000-0000-7000-8301-000000000003";
    boot(key, "shipped-on-time-late");
    shippedRelease(key, "2026-12-07T23:30:00.000Z", "2026-12-07T08:00:00.000Z");

    const { status, body } = await readForecast(key, RELEASE, READ_ISO);
    expect(status).toBe(200);
    expect(body.status).toBe("shipped");
    expect(body.deliveredAt).toBe(sec("2026-12-07T23:30:00.000Z"));
    expect(body.outcome).toBe("on-time");
    expect(body.outcomeDays).toBe(0);
  });

  test("shipped early on the target's own UTC day, hours before the target instant, is on-time with zero days", async () => {
    const key = "00000000-0000-7000-8301-000000000004";
    boot(key, "shipped-on-time-early");
    shippedRelease(key, "2026-12-07T00:10:00.000Z", "2026-12-07T20:00:00.000Z");

    const { status, body } = await readForecast(key, RELEASE, READ_ISO);
    expect(status).toBe(200);
    expect(body.status).toBe("shipped");
    expect(body.outcome).toBe("on-time");
    expect(body.outcomeDays).toBe(0);
  });

  test("shipped on a later UTC day than the target is behind by whole UTC calendar days, a positive count", async () => {
    const key = "00000000-0000-7000-8301-000000000005";
    boot(key, "shipped-behind");
    // 27 hours apart, but two UTC calendar days: 12-09 against 12-07.
    shippedRelease(key, "2026-12-09T01:00:00.000Z", "2026-12-07T22:00:00.000Z");

    const { status, body } = await readForecast(key, RELEASE, READ_ISO);
    expect(status).toBe(200);
    expect(body.status).toBe("shipped");
    expect(body.deliveredAt).toBe(sec("2026-12-09T01:00:00.000Z"));
    expect(body.outcome).toBe("behind");
    expect(body.outcomeDays).toBe(2);
    expect(body.scheduleHealth).toBeUndefined();
  });

  test("a shipped release with no declared target carries its ship date only: no outcome and no day count", async () => {
    const key = "00000000-0000-7000-8301-000000000006";
    boot(key, "shipped-no-target");
    shippedRelease(key, "2026-12-06T15:00:00.000Z");

    const { status, body } = await readForecast(key, RELEASE, READ_ISO);
    expect(status).toBe(200);
    expect(body.status).toBe("shipped");
    expect(body.deliveredAt).toBe(sec("2026-12-06T15:00:00.000Z"));
    expect(body.remainingPoints).toBe(0);
    expect(body.outcome).toBeUndefined();
    expect(body.outcomeDays).toBeUndefined();
    expect(body.p50Ts).toBeUndefined();
    expect(body.p80Ts).toBeUndefined();
    expect(body.scheduleHealth).toBeUndefined();
  });

  test("the same shipped release answers the same whatever day it is read: on the ship day, days later and a year later", async () => {
    const key = "00000000-0000-7000-8301-000000000007";
    boot(key, "shipped-stable");
    shippedRelease(key, "2026-12-06T15:00:00.000Z", "2026-12-07T00:00:00.000Z");

    const onShipDay = await readForecast(key, RELEASE, "2026-12-06T18:00:00.000Z");
    const threeDaysLater = await readForecast(key, RELEASE, "2026-12-09T12:00:00.000Z");
    const aYearLater = await readForecast(key, RELEASE, "2027-12-06T18:00:00.000Z", 7);

    expect(onShipDay.status).toBe(200);
    expect(threeDaysLater.status).toBe(200);
    expect(aYearLater.status).toBe(200);
    // The whole answer is identical on every read.
    expect(threeDaysLater.body).toEqual(onShipDay.body);
    expect(aYearLater.body).toEqual(onShipDay.body);
    // And it is the shipped answer, not some other one that happens to repeat.
    expect(onShipDay.body.status).toBe("shipped");
    expect(onShipDay.body.deliveredAt).toBe(sec("2026-12-06T15:00:00.000Z"));
    expect(onShipDay.body.outcome).toBe("ahead");
    expect(onShipDay.body.outcomeDays).toBe(1);
  });
});

describe("a label holding two delivered records: the ship date is the earliest delivery, the target the one a record carries", () => {
  /**
   * The label proposed with a target and shipped on 12-06, then a second
   * delivered record for it, with no target, on 12-08 — the newer one, so it
   * is the record a label read meets first.
   */
  function targetFirstThenDuplicate(key: string): void {
    releaseWorkAllMerged(key);
    proposeWithTarget(key, "2026-12-07T00:00:00.000Z");
    ship(key, "2026-12-06T10:00:00.000Z", "a");
    ship(key, "2026-12-08T10:00:00.000Z", "b");
    const held = handle!.store.listReleases(key).filter((record) => record.label === RELEASE);
    expect(held.length).toBe(2);
    expect(held.map((record) => record.targetAt).sort()).toEqual([sec("2026-12-07T00:00:00.000Z"), undefined]);
  }

  test("the forecast's ship date is the earlier delivery, and its outcome is judged against the target only that record carries", async () => {
    const key = "00000000-0000-7000-8301-000000000011";
    boot(key, "dup-target-first");
    targetFirstThenDuplicate(key);

    const { status, body } = await readForecast(key, RELEASE, READ_ISO);
    expect(status).toBe(200);
    expect(body.status).toBe("shipped");
    expect(body.deliveredAt).toBe(sec("2026-12-06T10:00:00.000Z"));
    expect(body.outcome).toBe("ahead");
    expect(body.outcomeDays).toBe(1);
  });

  test("the earlier delivery is the ship date even when it is the record without the target, and the outcome is judged against the other record's target", async () => {
    const key = "00000000-0000-7000-8301-000000000012";
    boot(key, "dup-untargeted-first");
    releaseWorkAllMerged(key);
    ship(key, "2026-12-05T10:00:00.000Z", "a");
    ship(key, "2026-12-08T10:00:00.000Z", "b", { targetAt: sec("2026-12-07T00:00:00.000Z") });
    const held = handle!.store.listReleases(key).filter((record) => record.label === RELEASE);
    expect(held.length).toBe(2);

    const { status, body } = await readForecast(key, RELEASE, READ_ISO);
    expect(status).toBe(200);
    expect(body.status).toBe("shipped");
    expect(body.deliveredAt).toBe(sec("2026-12-05T10:00:00.000Z"));
    expect(body.outcome).toBe("ahead");
    expect(body.outcomeDays).toBe(2);
  });

  test("the burndown's target line survives a newer duplicate record that carries no target", async () => {
    const key = "00000000-0000-7000-8301-000000000013";
    boot(key, "dup-burndown-target");
    targetFirstThenDuplicate(key);

    const { status, body } = await readBurndown(key, RELEASE, READ_ISO);
    expect(status).toBe(200);
    expect(body.target).toBe(sec("2026-12-07T00:00:00.000Z"));
    expect(body.ideal?.at(-1)).toEqual({ ts: sec("2026-12-07T00:00:00.000Z") * 1000, remaining: 0 });
  });
});

describe("a shipped release's remaining points and unpointed CRs are read as of its ship", () => {
  /** File one CR into `release` carrying no points, as a plan declares an unpointed CR. */
  function fileUnpointed(key: string, cr: string, release: string, filedIso: string): void {
    setSystemTime(new Date(filedIso));
    handle!.store.upsertQueueEntry(key, { cr, release, wave: "1", title: cr });
  }

  test("CRs planned into the release after it shipped, pointed or not, change neither its remaining points nor its unpointed CRs", async () => {
    const key = "00000000-0000-7000-8301-000000000031";
    boot(key, "shipped-then-planned");
    shippedRelease(key, "2026-12-06T15:00:00.000Z", "2026-12-07T00:00:00.000Z");
    const before = await readForecast(key, RELEASE, "2026-12-06T18:00:00.000Z");
    expect(before.body.remainingPoints).toBe(0);
    expect(before.body.unpointed).toBeUndefined();

    fileCr(key, "CR-LATE-1", RELEASE, 5, "2026-12-10T09:00:00.000Z");
    fileUnpointed(key, "CR-LATE-2", RELEASE, "2026-12-11T09:00:00.000Z");

    const { status, body } = await readForecast(key, RELEASE, READ_ISO);
    expect(status).toBe(200);
    expect(body.status).toBe("shipped");
    expect(body.remainingPoints).toBe(0);
    expect(body.unpointed).toBeUndefined();
    expect(body).toEqual(before.body);
  });

  test("CRs that were members at the ship and unmerged by then still count, though one merged and two left the release afterwards", async () => {
    const key = "00000000-0000-7000-8301-000000000032";
    boot(key, "shipped-with-work-left");
    releaseWorkAllMerged(key);
    fileCr(key, "CR-OPEN-A", RELEASE, 3, "2026-12-01T09:00:00.000Z");
    fileCr(key, "CR-OPEN-B", RELEASE, 4, "2026-12-01T09:00:00.000Z");
    fileUnpointed(key, "CR-OPEN-C", RELEASE, "2026-12-01T09:00:00.000Z");
    ship(key, "2026-12-06T15:00:00.000Z", "a");
    // After the ship: A merges, B and C move to the next release.
    mergeCr(key, "CR-OPEN-A", "2026-12-08T10:00:00.000Z");
    fileCr(key, "CR-OPEN-B", "4.3.0", 4, "2026-12-09T10:00:00.000Z");
    fileUnpointed(key, "CR-OPEN-C", "4.3.0", "2026-12-09T10:00:00.000Z");

    const { status, body } = await readForecast(key, RELEASE, READ_ISO);
    expect(status).toBe(200);
    expect(body.status).toBe("shipped");
    expect(body.remainingPoints).toBe(7);
    expect(body.unpointed).toEqual(["CR-OPEN-C"]);
  });
});

describe("an unshipped release forecasts as it always has", () => {
  test("a proposed, unshipped release still answers its simulated band and schedule health while another release of the project has shipped", async () => {
    const key = "00000000-0000-7000-8301-000000000021";
    boot(key, "unshipped-beside-shipped");
    // Another release, merged and shipped weeks earlier.
    fileCr(key, "CR-OLD-1", "9.6.0", 5, "2026-08-25T09:00:00.000Z");
    mergeCr(key, "CR-OLD-1", "2026-09-01T10:00:00.000Z");
    setSystemTime(new Date("2026-09-02T10:00:00.000Z"));
    handle!.store.recordMilestoneEvent(key, ORCH, "release", {
      label: "9.6.0",
      commit: "f".repeat(40),
      releasedAt: sec("2026-09-02T10:00:00.000Z"),
    });
    // The release under test: 30 points left, three days of exactly 10 points
    // each — zero variance, so completion is exactly three days from now for
    // any correct sampler — and a declared target ten days out.
    fileCr(key, "CR-REL-1", "9.7.0", 30, "2026-09-07T00:00:00.000Z");
    fileCr(key, "CR-HIST-1", "9.7.0", 10, "2026-09-07T10:00:00.000Z");
    mergeCr(key, "CR-HIST-1", "2026-09-07T10:00:00.000Z");
    fileCr(key, "CR-HIST-2", "9.7.0", 10, "2026-09-08T10:00:00.000Z");
    mergeCr(key, "CR-HIST-2", "2026-09-08T10:00:00.000Z");
    fileCr(key, "CR-HIST-3", "9.7.0", 10, "2026-09-09T10:00:00.000Z");
    mergeCr(key, "CR-HIST-3", "2026-09-09T10:00:00.000Z");
    const now = Date.parse("2026-09-09T12:00:00.000Z");
    setSystemTime(new Date("2026-09-07T00:00:00.000Z"));
    handle!.store.recordReleaseProposal(key, ORCH, {
      label: "9.7.0",
      targetAt: Math.floor((now + 10 * DAY_MS) / 1000),
    });

    const { status, body } = await readForecast(key, "9.7.0", "2026-09-09T12:00:00.000Z");
    expect(status).toBe(200);
    expect(body.status).toBe("ok");
    expect(body.remainingPoints).toBe(30);
    expect(body.p50Ts).toBe(now + 3 * DAY_MS);
    expect(body.p80Ts).toBe(now + 3 * DAY_MS);
    expect(body.scheduleHealth).toBe("ahead");
    // NEGATIVE — none of the shipped answer leaks onto an unshipped release.
    expect(body.deliveredAt).toBeUndefined();
    expect(body.outcome).toBeUndefined();
    expect(body.outcomeDays).toBeUndefined();
  });
});
