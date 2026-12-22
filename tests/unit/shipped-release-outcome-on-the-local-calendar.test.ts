// A shipped release's outcome against its declared target, as the forecast
// read answers it (GET …/analytics/forecast): the ship's calendar day in the
// board's time zone is compared with the target's calendar date.
//
// Design: docs/research/DN-crucible-analytics.md §8 (amended 2026-12-22): a
// declared target is a calendar date, and finishing on that date meets it;
// days are those of the board's `time_zone`, UTC when unset (rule 5 of "What
// changed on 2026-12-22").
//
// The target is stored as midnight UTC of its date. The ship, 2026-12-19
// 21:49 UTC, is 2026-12-20 03:19 in Asia/Kolkata; 2026-12-20 03:00 UTC is
// 2026-12-19 19:00 in America/Los_Angeles.
//
// Every board here is the in-process router (no socket) over a ":memory:"
// store; the zone is set in the board's own `crucible.toml`, in a scratch
// directory `CRUCIBLE_DB` points at.
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import {
  bootInProcess,
  restoreServerLimitsFixture,
  serverConfigDir,
  writeRaw,
} from "../helpers/server-limits-fixture.ts";

const ORIGIN = "http://board.invalid";
const AGENT = "outcome-orchestrator";
const RELEASE = "6.0.0";
/** The declared target, 2026-12-20, as the board stores it: midnight UTC, epoch seconds. */
const TARGET_AT = Date.UTC(2026, 11, 20) / 1000;

afterEach(() => {
  setSystemTime();
  restoreServerLimitsFixture();
});

interface ForecastBody {
  status?: string;
  deliveredAt?: number;
  outcome?: string;
  outcomeDays?: number;
  [key: string]: unknown;
}

function board(timeZone?: string): BoardHandle {
  const dir = serverConfigDir();
  if (timeZone !== undefined) writeRaw(dir, `[server]\ntime_zone = "${timeZone}"\n`);
  return bootInProcess();
}

function ok<T extends object>(result: T): Exclude<T, { error: string }> {
  if ("error" in result) throw new Error(`store op refused: ${String((result as { error: string }).error)}`);
  return result as Exclude<T, { error: string }>;
}

/** One 3-point CR merged and the release shipped at `shipIso`, against the 2026-12-20 target. Returns the project key. */
function seedShipped(b: BoardHandle, shipIso: string): string {
  const store = b.store;
  const key = crypto.randomUUID();
  store.addProject({ key, name: "outcome", type: "backend", sutRoot: "/tmp/outcome" });
  const shipMs = Date.parse(shipIso);
  setSystemTime(shipMs - 6 * 3_600_000);
  store.recordReleaseProposal(key, AGENT, { label: RELEASE, targetAt: TARGET_AT });
  store.upsertQueueEntry(key, { cr: "CR-OUTCOME", release: RELEASE, wave: "1", title: "CR-OUTCOME", points: 3 });
  setSystemTime(shipMs - 5 * 3_600_000);
  const plan = ok(store.filePlan(key, { cr: "CR-OUTCOME", cycles: [{ label: "c1", kind: "red-green" }] }));
  ok(store.transitionCycle(key, plan.planId, plan.cycles[0]!.id, "active"));
  setSystemTime(shipMs - 2 * 3_600_000);
  ok(store.transitionCycle(key, plan.planId, plan.cycles[0]!.id, "done"));
  ok(store.closePlan(key, plan.planId, { commit: "0u7c0me1" }));
  setSystemTime(shipMs);
  store.recordMilestoneEvent(key, AGENT, "release", { label: RELEASE, commit: "5h1p0001", releasedAt: shipMs / 1000 });
  return key;
}

async function forecastOf(b: BoardHandle, key: string): Promise<{ status: number; body: ForecastBody }> {
  setSystemTime(Date.UTC(2026, 11, 22, 9, 0));
  const res = await b.fetch(
    new Request(`${ORIGIN}/api/v2/projects/${key}/analytics/forecast?release=${encodeURIComponent(RELEASE)}`),
  );
  return { status: res.status, body: (await res.json()) as ForecastBody };
}

describe("a shipped release's outcome compares the ship's local day with the target's calendar date", () => {
  test("a ship at 2026-12-19 21:49 UTC against a target of 2026-12-20 is on-time in Asia/Kolkata, where it is the 20th", async () => {
    const b = board("Asia/Kolkata");
    const key = seedShipped(b, "2026-12-19T21:49:00.000Z");

    const { status, body } = await forecastOf(b, key);

    expect(status).toBe(200);
    expect(body.status).toBe("shipped");
    expect(body.deliveredAt).toBe(Date.UTC(2026, 11, 19, 21, 49) / 1000);
    expect(body.outcome).toBe("on-time");
    expect(body.outcomeDays).toBe(0);
  });

  test("the same ship against the same target is one day ahead on a board with no time_zone, which reads UTC", async () => {
    const b = board();
    const key = seedShipped(b, "2026-12-19T21:49:00.000Z");

    const { status, body } = await forecastOf(b, key);

    expect(status).toBe(200);
    expect(body.status).toBe("shipped");
    expect(body.outcome).toBe("ahead");
    expect(body.outcomeDays).toBe(1);
  });

  test("a ship at 2026-12-20 03:00 UTC is one day ahead in America/Los_Angeles, where it is still the 19th", async () => {
    const b = board("America/Los_Angeles");
    const key = seedShipped(b, "2026-12-20T03:00:00.000Z");

    const { status, body } = await forecastOf(b, key);

    expect(status).toBe(200);
    expect(body.status).toBe("shipped");
    expect(body.outcome).toBe("ahead");
    expect(body.outcomeDays).toBe(1);
  });
});
