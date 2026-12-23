// The vendor gives one figure per window for the whole login, so each
// project's share of it is an estimate, and the read says so. What a window
// grew by between two reports goes to the projects whose sessions on that plan
// spent in between, by their cost; growth with none is outside the tracked
// projects, as is what was used before the first report. The parts add up to
// the vendor's figure, and none is negative.
//
//   - Spend counts in the interval in which it was reported: a session that
//     runs across several reports spends in each.
//   - Shares are rebuilt from records, never from telemetry: they don't move
//     when a session's older spend reports are evicted.
//   - A window that reset between two reports starts again from nothing: what
//     it shows is all growth since the reset, and its shares are the current
//     window's alone. A figure can also fall without a reset, when the vendor
//     corrects it.
//   - A session that can't be priced can't be weighed; the shares say how
//     many there were.
//   - A session with no plan counts for its provider's only plan. With two
//     plans of one provider on the board it is weighed for neither.
//   - Deleting a project turns its part into outside the tracked projects.
//
// The wire these tests pin is described in tests/helpers/plan-quota.ts.
// Sessions are priced on acme/flat, a dollar per million tokens, from the
// board's own `crucible.toml` in a fresh OS tmpdir. Every board runs in
// process on a ":memory:" store; the clock is fixed with `setSystemTime`.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, send } from "../helpers/run-stream-harness.ts";
import { reportState } from "../helpers/agent-sessions.ts";
import { restoreServerLimitsFixture, serverConfigDir, toml, writeRaw } from "../helpers/server-limits-fixture.ts";
import {
  FLAT_PRICES,
  expectPartsAddUp,
  partOf,
  planOf,
  planSession,
  projectsWithAPart,
  quotaProject,
  readPlans,
  reportQuota,
  sharesOf,
  spentInAll,
  unpricedPlanSession,
  windowOf,
} from "../helpers/plan-quota.ts";
import type { WindowWire } from "../helpers/plan-quota.ts";

/** 2026-12-24T09:00:00Z. */
const T0 = Date.UTC(2026, 11, 24, 9, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK_RESETS = T0 + 7 * DAY;

const handles: BoardHandle[] = [];

afterEach(() => {
  setSystemTime();
  while (handles.length > 0) handles.pop()!.stop();
  restoreServerLimitsFixture();
});

/** The clock at `ms` after T0. */
function at(ms: number): number {
  setSystemTime(new Date(T0 + ms));
  return T0 + ms;
}

/** A board whose own `crucible.toml` prices acme/flat, with `extra` beside it. */
function boot(extra = ""): BoardHandle {
  writeRaw(serverConfigDir(), `${extra}\n${FLAT_PRICES}`);
  at(0);
  const h = bootInProcess();
  handles.push(h);
  return h;
}

/** acme/pro's week window, read now. */
async function proWeek(h: BoardHandle): Promise<WindowWire> {
  return windowOf(planOf(await readPlans(h), "acme", "pro"), "week");
}

function week(usedPercent: number, resetsAt = WEEK_RESETS): { name: string; usedPercent: number; resetsAt: number } {
  return { name: "week", usedPercent, resetsAt };
}

describe("a plan window's shares by project", () => {
  test("give the growth between two reports to the projects that spent in between, by cost, and what came before the first report to outside", async () => {
    const h = boot();
    const crucible = await quotaProject(h, "crucible");
    const modelB = await quotaProject(h, "model-b");

    at(MINUTE);
    await reportQuota(h, crucible, "acme", "pro", [week(10)]);
    let window = await proWeek(h);
    expect(sharesOf(window).outside).toBeCloseTo(10, 9);
    expect(projectsWithAPart(sharesOf(window))).toEqual([]);

    at(2 * MINUTE);
    await planSession(h, crucible, 3, { plan: "pro" });
    await planSession(h, modelB, 1, { plan: "pro" });
    at(3 * MINUTE);
    await reportQuota(h, modelB, "acme", "pro", [week(30)]);

    window = await proWeek(h);
    expect(window.usedPercent).toBe(30);
    const shares = sharesOf(window);
    expect(projectsWithAPart(shares)).toEqual([crucible, modelB].sort());
    expect(partOf(shares, crucible)).toBeCloseTo(15, 9);
    expect(partOf(shares, modelB)).toBeCloseTo(5, 9);
    expect(shares.outside).toBeCloseTo(10, 9);
    expect(shares.unpriced).toBe(0);
    expectPartsAddUp(window);
  });

  test("count a session's spend in each interval it was reported in, when it runs across several reports", async () => {
    const h = boot();
    const crucible = await quotaProject(h, "crucible");
    const modelB = await quotaProject(h, "model-b");

    at(MINUTE);
    await reportQuota(h, crucible, "acme", "pro", [week(20)]);
    at(2 * MINUTE);
    const long = await planSession(h, crucible, 2, { plan: "pro" });
    await planSession(h, modelB, 2, { plan: "pro" });
    at(3 * MINUTE);
    await reportQuota(h, crucible, "acme", "pro", [week(30)]);
    at(4 * MINUTE);
    await spentInAll(h, crucible, long, 5);
    at(5 * MINUTE);
    await reportQuota(h, crucible, "acme", "pro", [week(36)]);

    // 10 split 2:2, then 6 to the long session's project alone.
    const window = await proWeek(h);
    const shares = sharesOf(window);
    expect(partOf(shares, crucible)).toBeCloseTo(11, 9);
    expect(partOf(shares, modelB)).toBeCloseTo(5, 9);
    expect(shares.outside).toBeCloseTo(20, 9);
    expectPartsAddUp(window);
  });

  test("give growth with no session spending in between to outside the tracked projects", async () => {
    const h = boot();
    const crucible = await quotaProject(h, "crucible");

    at(MINUTE);
    await reportQuota(h, crucible, "acme", "pro", [week(5)]);
    at(2 * MINUTE);
    await planSession(h, crucible, 1, { plan: "pro" });
    at(3 * MINUTE);
    await reportQuota(h, crucible, "acme", "pro", [week(9)]);
    at(4 * MINUTE);
    await reportQuota(h, crucible, "acme", "pro", [week(12)]);

    const window = await proWeek(h);
    const shares = sharesOf(window);
    expect(partOf(shares, crucible)).toBeCloseTo(4, 9);
    expect(shares.outside).toBeCloseTo(8, 9);
    expectPartsAddUp(window);
  });

  test("do not move when a session's older spend reports are evicted", async () => {
    const h = boot(
      toml({
        telemetry_retention: {
          description: "Session state and spend reports kept per project.",
          recommended: 10_000,
          min: 1,
          max: 1_000_000,
          value: 1,
        },
      }),
    );
    const crucible = await quotaProject(h, "crucible");
    const modelB = await quotaProject(h, "model-b");

    at(MINUTE);
    await reportQuota(h, crucible, "acme", "pro", [week(0)]);
    at(2 * MINUTE);
    const ours = await planSession(h, crucible, 0, { plan: "pro" });
    const theirs = await planSession(h, modelB, 0, { plan: "pro" });
    await spentInAll(h, crucible, ours, 1);
    await spentInAll(h, modelB, theirs, 1);
    at(3 * MINUTE);
    await reportQuota(h, crucible, "acme", "pro", [week(10)]);
    const before = sharesOf(await proWeek(h));
    expect(partOf(before, crucible)).toBeCloseTo(5, 9);
    expect(partOf(before, modelB)).toBeCloseTo(5, 9);

    // State reports past the cap of one evict the project's spend report.
    at(4 * MINUTE);
    for (const state of ["working", "blocked", "working"]) {
      const res = await reportState(h, { projectKey: crucible, session: ours, state });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    }

    const after = await proWeek(h);
    expect(partOf(sharesOf(after), crucible)).toBeCloseTo(5, 9);
    expect(partOf(sharesOf(after), modelB)).toBeCloseTo(5, 9);
    expect(sharesOf(after).outside).toBeCloseTo(0, 9);
  });

  test("after a reset between two reports, give all the window shows to the interval's spenders, and keep nothing of the window before", async () => {
    const h = boot();
    const crucible = await quotaProject(h, "crucible");
    const modelB = await quotaProject(h, "model-b");

    at(MINUTE);
    await reportQuota(h, crucible, "acme", "pro", [week(50, T0 + HOUR)]);
    at(90 * MINUTE);
    await planSession(h, crucible, 1, { plan: "pro" });
    await planSession(h, modelB, 3, { plan: "pro" });
    at(2 * HOUR);
    await reportQuota(h, crucible, "acme", "pro", [week(8, T0 + 7 * DAY)]);

    const window = await proWeek(h);
    expect(window.usedPercent).toBe(8);
    const shares = sharesOf(window);
    expect(partOf(shares, crucible)).toBeCloseTo(2, 9);
    expect(partOf(shares, modelB)).toBeCloseTo(6, 9);
    expect(shares.outside).toBeCloseTo(0, 9);
    expectPartsAddUp(window);
  });

  test("still add up, none negative, when the vendor corrects the figure down without a reset", async () => {
    const h = boot();
    const crucible = await quotaProject(h, "crucible");

    at(MINUTE);
    await reportQuota(h, crucible, "acme", "pro", [week(40)]);
    at(2 * MINUTE);
    await planSession(h, crucible, 1, { plan: "pro" });
    at(3 * MINUTE);
    await reportQuota(h, crucible, "acme", "pro", [week(50)]);
    expect(partOf(sharesOf(await proWeek(h)), crucible)).toBeCloseTo(10, 9);

    at(4 * MINUTE);
    await reportQuota(h, crucible, "acme", "pro", [week(45)]);
    const window = await proWeek(h);
    expect(window.usedPercent).toBe(45);
    expectPartsAddUp(window);
  });

  test("weigh only the sessions that can be priced, and say how many could not be", async () => {
    const h = boot();
    const crucible = await quotaProject(h, "crucible");
    const modelB = await quotaProject(h, "model-b");

    at(MINUTE);
    await reportQuota(h, crucible, "acme", "pro", [week(0)]);
    at(2 * MINUTE);
    await planSession(h, crucible, 1, { plan: "pro" });
    await unpricedPlanSession(h, modelB, "pro");
    at(3 * MINUTE);
    await reportQuota(h, crucible, "acme", "pro", [week(10)]);

    const window = await proWeek(h);
    const shares = sharesOf(window);
    expect(projectsWithAPart(shares)).toEqual([crucible]);
    expect(partOf(shares, crucible)).toBeCloseTo(10, 9);
    expect(shares.unpriced).toBe(1);
    expectPartsAddUp(window);
  });

  test("count a session with no plan for its provider's only plan", async () => {
    const h = boot();
    const crucible = await quotaProject(h, "crucible");

    at(MINUTE);
    await reportQuota(h, crucible, "acme", "pro", [week(0)]);
    at(2 * MINUTE);
    await planSession(h, crucible, 1);
    at(3 * MINUTE);
    await reportQuota(h, crucible, "acme", "pro", [week(10)]);

    const shares = sharesOf(await proWeek(h));
    expect(partOf(shares, crucible)).toBeCloseTo(10, 9);
    expect(shares.outside).toBeCloseTo(0, 9);
  });

  test("weigh a session with no plan for neither plan when its provider has two, and a session naming a plan for that plan alone", async () => {
    const h = boot();
    const crucible = await quotaProject(h, "crucible");
    const modelB = await quotaProject(h, "model-b");

    at(MINUTE);
    await reportQuota(h, crucible, "acme", "pro", [week(0)]);
    await reportQuota(h, crucible, "acme", "max", [week(0)]);
    at(2 * MINUTE);
    await planSession(h, crucible, 1);
    await planSession(h, modelB, 1, { plan: "max" });
    at(3 * MINUTE);
    await reportQuota(h, crucible, "acme", "pro", [week(10)]);
    await reportQuota(h, crucible, "acme", "max", [week(4)]);

    const plans = await readPlans(h);
    const pro = sharesOf(windowOf(planOf(plans, "acme", "pro"), "week"));
    expect(projectsWithAPart(pro)).toEqual([]);
    expect(pro.outside).toBeCloseTo(10, 9);
    const max = sharesOf(windowOf(planOf(plans, "acme", "max"), "week"));
    expect(projectsWithAPart(max)).toEqual([modelB]);
    expect(partOf(max, modelB)).toBeCloseTo(4, 9);
    expect(max.outside).toBeCloseTo(0, 9);
  });

  test("turn a deleted project's part into outside the tracked projects", async () => {
    const h = boot();
    const crucible = await quotaProject(h, "crucible");
    const gone = await quotaProject(h, "gone");

    at(MINUTE);
    await reportQuota(h, gone, "acme", "pro", [week(0)]);
    at(2 * MINUTE);
    await planSession(h, crucible, 1, { plan: "pro" });
    await planSession(h, gone, 1, { plan: "pro" });
    at(3 * MINUTE);
    await reportQuota(h, gone, "acme", "pro", [week(10)]);
    expect(partOf(sharesOf(await proWeek(h)), gone)).toBeCloseTo(5, 9);

    expect(h.store.archiveProject(gone)).toBe(true);
    const deleted = await send(h, `/api/v2/projects/${gone}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userApproved: true }),
    });
    expect(deleted.status, await deleted.clone().text()).toBe(200);

    const window = await proWeek(h);
    expect(window.usedPercent).toBe(10);
    const shares = sharesOf(window);
    expect(projectsWithAPart(shares)).toEqual([crucible]);
    expect(partOf(shares, crucible)).toBeCloseTo(5, 9);
    expect(shares.outside).toBeCloseTo(5, 9);
    expectPartsAddUp(window);
  });
});
