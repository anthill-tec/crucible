// A project's dispatcher reports a provider plan's windows (`quota`): each
// window's name, the share of it used and when it resets. The board keeps
// every report, and reads the plans board-wide: one plan per provider and
// plan, whichever projects reported it, with each window as last reported,
// when the plan was last reported and by which project. A window past its
// reset reads unknown until it is reported again, while its last report's
// time still shows. A bad report is refused naming its field, and nothing is
// kept. A report is announced to every live page, whichever project it shows.
// Deleting a project keeps the reports it made.
//
// The wire these tests pin is described in tests/helpers/plan-quota.ts. Every
// board runs in process; a restart is a second board on the same scratch
// file. The clock is fixed with bun:test's `setSystemTime`, which the
// in-process board reads too.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoardHandle } from "../../src/server.ts";
import type { ChangeKind } from "../../src/store.ts";
import { bootInProcess, send } from "../helpers/run-stream-harness.ts";
import type { Answer } from "../helpers/run-stream-harness.ts";
import { errorOf } from "../helpers/agent-sessions.ts";
import { restoreServerLimitsFixture, serverConfigDir, writeRaw } from "../helpers/server-limits-fixture.ts";
import {
  DISPATCHER,
  FLAT_PRICES,
  planOf,
  postQuota,
  quotaProject,
  readPlans,
  readQuotaRaw,
  reportQuota,
  windowOf,
} from "../helpers/plan-quota.ts";

/** 2026-12-24T09:00:00Z. */
const T0 = Date.UTC(2026, 11, 24, 9, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const handles: BoardHandle[] = [];
const scratchDirs: string[] = [];

afterEach(() => {
  setSystemTime();
  while (handles.length > 0) handles.pop()!.stop();
  while (scratchDirs.length > 0) rmSync(scratchDirs.pop()!, { recursive: true, force: true });
  restoreServerLimitsFixture();
});

/** The clock at `ms` after T0. */
function at(ms: number): number {
  setSystemTime(new Date(T0 + ms));
  return T0 + ms;
}

function boot(dbPath = ":memory:"): BoardHandle {
  writeRaw(serverConfigDir(), FLAT_PRICES);
  at(0);
  const h = bootInProcess(dbPath);
  handles.push(h);
  return h;
}

function scratchDb(): string {
  const dir = mkdtempSync(join(tmpdir(), "plan-quota-"));
  scratchDirs.push(dir);
  return join(dir, "crucible.db");
}

/** A 400 whose error names `field`. */
function expectRefusedNaming(res: Answer, field: string): void {
  expect(res.status, JSON.stringify(res.body)).toBe(400);
  expect(res.body.ok).toBe(false);
  expect(errorOf(res)).toContain(field.toLowerCase());
}

describe("a plan's quota report", () => {
  test("is read board-wide with each window as reported, when it was reported and by which project", async () => {
    const h = boot();
    const crucible = await quotaProject(h, "crucible");
    expect(await readPlans(h)).toEqual([]);

    const reportedAt = at(5 * MINUTE);
    await reportQuota(h, crucible, "anthropic", "max", [
      { name: "5h", usedPercent: 40, resetsAt: T0 + 3 * HOUR },
      { name: "week", usedPercent: 62.5, resetsAt: T0 + 2 * DAY },
    ]);

    const plans = await readPlans(h);
    expect(plans.length).toBe(1);
    const plan = planOf(plans, "anthropic", "max");
    expect(plan.reportedAt).toBe(reportedAt);
    expect(plan.projectKey).toBe(crucible);
    expect(plan.windows.map((window) => window.name).sort()).toEqual(["5h", "week"]);
    expect(windowOf(plan, "5h").usedPercent).toBe(40);
    expect(windowOf(plan, "5h").resetsAt).toBe(T0 + 3 * HOUR);
    expect(windowOf(plan, "week").usedPercent).toBe(62.5);
    expect(windowOf(plan, "week").resetsAt).toBe(T0 + 2 * DAY);
  });

  test("of one plan by two projects makes one plan, read as last reported, and other plans read apart", async () => {
    const h = boot();
    const crucible = await quotaProject(h, "crucible");
    const modelB = await quotaProject(h, "model-b");

    at(MINUTE);
    await reportQuota(h, crucible, "anthropic", "max", [{ name: "week", usedPercent: 20, resetsAt: T0 + 2 * DAY }]);
    at(2 * MINUTE);
    await reportQuota(h, modelB, "openai", "pro", [{ name: "5h", usedPercent: 7, resetsAt: T0 + 4 * HOUR }]);
    const last = at(3 * MINUTE);
    await reportQuota(h, modelB, "anthropic", "max", [{ name: "week", usedPercent: 24, resetsAt: T0 + 2 * DAY }]);

    const plans = await readPlans(h);
    expect(plans.map((plan) => `${plan.provider}/${plan.plan}`).sort()).toEqual(["anthropic/max", "openai/pro"]);
    const max = planOf(plans, "anthropic", "max");
    expect(max.reportedAt).toBe(last);
    expect(max.projectKey).toBe(modelB);
    expect(max.windows.length).toBe(1);
    expect(windowOf(max, "week").usedPercent).toBe(24);
    const pro = planOf(plans, "openai", "pro");
    expect(pro.reportedAt).toBe(T0 + 2 * MINUTE);
    expect(pro.projectKey).toBe(modelB);
    expect(windowOf(pro, "5h").usedPercent).toBe(7);
  });

  test("past its window's reset reads that window unknown, its shares included, its reset and the report's time still shown, until it is reported again", async () => {
    const h = boot();
    const crucible = await quotaProject(h, "crucible");
    const reportedAt = at(MINUTE);
    await reportQuota(h, crucible, "anthropic", "max", [
      { name: "5h", usedPercent: 90, resetsAt: T0 + HOUR },
      { name: "week", usedPercent: 30, resetsAt: T0 + 2 * DAY },
    ]);
    expect(windowOf(planOf(await readPlans(h), "anthropic", "max"), "5h").usedPercent).toBe(90);

    at(HOUR + MINUTE);
    const stale = planOf(await readPlans(h), "anthropic", "max");
    expect(stale.reportedAt).toBe(reportedAt);
    const reset = windowOf(stale, "5h");
    expect(reset).not.toHaveProperty("usedPercent");
    expect(reset).not.toHaveProperty("shares");
    expect(reset.resetsAt).toBe(T0 + HOUR);
    // The other window has not reset, and still reads its figure.
    expect(windowOf(stale, "week").usedPercent).toBe(30);
    expect(windowOf(stale, "week").shares?.estimate).toBe(true);

    const again = at(HOUR + 2 * MINUTE);
    await reportQuota(h, crucible, "anthropic", "max", [
      { name: "5h", usedPercent: 3, resetsAt: T0 + 6 * HOUR },
      { name: "week", usedPercent: 31, resetsAt: T0 + 2 * DAY },
    ]);
    const fresh = planOf(await readPlans(h), "anthropic", "max");
    expect(fresh.reportedAt).toBe(again);
    expect(windowOf(fresh, "5h").usedPercent).toBe(3);
    expect(windowOf(fresh, "5h").resetsAt).toBe(T0 + 6 * HOUR);
  });

  test("is kept through a restart of the board", async () => {
    const dbPath = scratchDb();
    const first = boot(dbPath);
    const crucible = await quotaProject(first, "crucible");
    const reportedAt = at(MINUTE);
    await reportQuota(first, crucible, "anthropic", "max", [{ name: "week", usedPercent: 44, resetsAt: T0 + 2 * DAY }]);
    first.stop();
    handles.splice(handles.indexOf(first), 1);

    const second = bootInProcess(dbPath);
    handles.push(second);
    const plan = planOf(await readPlans(second), "anthropic", "max");
    expect(plan.reportedAt).toBe(reportedAt);
    expect(plan.projectKey).toBe(crucible);
    expect(windowOf(plan, "week").usedPercent).toBe(44);
  });

  test("made by a project that is then deleted is kept, and its plan still reads", async () => {
    const h = boot();
    const gone = await quotaProject(h, "gone");
    const reportedAt = at(MINUTE);
    await reportQuota(h, gone, "anthropic", "max", [{ name: "week", usedPercent: 15, resetsAt: T0 + 2 * DAY }]);
    expect(h.store.archiveProject(gone)).toBe(true);
    const deleted = await send(h, `/api/v2/projects/${gone}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userApproved: true }),
    });
    expect(deleted.status, await deleted.clone().text()).toBe(200);

    const plan = planOf(await readPlans(h), "anthropic", "max");
    expect(plan.reportedAt).toBe(reportedAt);
    expect(windowOf(plan, "week").usedPercent).toBe(15);
  });

  test("is announced once to every live page, as kind quota with no project", async () => {
    const h = boot();
    const crucible = await quotaProject(h, "crucible");
    const heard: Array<[ChangeKind, string | undefined]> = [];
    const stop = h.store.onChange((kind, projectKey) => heard.push([kind, projectKey]));
    try {
      at(MINUTE);
      await reportQuota(h, crucible, "anthropic", "max", [{ name: "week", usedPercent: 10, resetsAt: T0 + 2 * DAY }]);
    } finally {
      stop();
    }
    expect(heard.filter(([kind]) => kind === "quota")).toEqual([["quota", undefined]]);
  });
});

describe("a bad quota report", () => {
  const window = { name: "week", usedPercent: 10, resetsAt: T0 + 2 * DAY };
  const cases: Array<[string, string, (key: string) => Record<string, unknown>]> = [
    ["no provider", "provider", (key) => ({ projectKey: key, agentId: DISPATCHER, plan: "max", windows: [window] })],
    ["a blank provider", "provider", (key) => ({ projectKey: key, agentId: DISPATCHER, provider: " ", plan: "max", windows: [window] })],
    ["no plan", "plan", (key) => ({ projectKey: key, agentId: DISPATCHER, provider: "anthropic", windows: [window] })],
    ["a plan that is not text", "plan", (key) => ({ projectKey: key, agentId: DISPATCHER, provider: "anthropic", plan: 7, windows: [window] })],
    ["no windows", "windows", (key) => ({ projectKey: key, agentId: DISPATCHER, provider: "anthropic", plan: "max" })],
    ["an empty list of windows", "windows", (key) => ({ projectKey: key, agentId: DISPATCHER, provider: "anthropic", plan: "max", windows: [] })],
    [
      "a window with no name",
      "name",
      (key) => ({ projectKey: key, agentId: DISPATCHER, provider: "anthropic", plan: "max", windows: [{ usedPercent: 10, resetsAt: T0 + DAY }] }),
    ],
    [
      "a negative share used",
      "usedPercent",
      (key) => ({ projectKey: key, agentId: DISPATCHER, provider: "anthropic", plan: "max", windows: [{ ...window, usedPercent: -1 }] }),
    ],
    [
      "a share used that is not a number",
      "usedPercent",
      (key) => ({ projectKey: key, agentId: DISPATCHER, provider: "anthropic", plan: "max", windows: [{ ...window, usedPercent: "40%" }] }),
    ],
    [
      "a reset that is not an instant",
      "resetsAt",
      (key) => ({ projectKey: key, agentId: DISPATCHER, provider: "anthropic", plan: "max", windows: [{ ...window, resetsAt: "tomorrow" }] }),
    ],
  ];

  for (const [scenario, field, body] of cases) {
    test(`with ${scenario} is refused naming ${field}, and nothing is kept or announced`, async () => {
      const h = boot();
      const crucible = await quotaProject(h, "crucible");
      const heard: ChangeKind[] = [];
      const stop = h.store.onChange((kind) => heard.push(kind));
      try {
        expectRefusedNaming(await postQuota(h, body(crucible)), field);
      } finally {
        stop();
      }
      expect(heard.filter((kind) => kind === "quota")).toEqual([]);
      const read = await readQuotaRaw(h);
      expect(read.status).toBe(200);
      expect(read.body.plans).toEqual([]);
    });
  }

  test("from a project the board does not hold is refused 404, and nothing is kept", async () => {
    const h = boot();
    const res = await postQuota(h, {
      projectKey: crypto.randomUUID(),
      agentId: DISPATCHER,
      provider: "anthropic",
      plan: "max",
      windows: [window],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(404);
    expect(res.body.ok).toBe(false);
    const read = await readQuotaRaw(h);
    expect(read.status).toBe(200);
    expect(read.body.plans).toEqual([]);
  });
});
