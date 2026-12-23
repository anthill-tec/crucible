// An orchestrator event is a record of its own: on a board that has been used
// (runs, gates, milestones, plans of every status, sessions and a queue for a
// release), recording events naming a cycle, a CR or neither leaves every read
// that exists beside them answering exactly as it did: the timeline (its runs,
// gates and milestones, whole and by cycle), the milestones, the plans, the
// queue, the history, the sessions, and the burndown and velocity. Only the
// events read shows them.
//
// The board runs in process on a ":memory:" store populated through the
// ordinary `Store` door (`populateStore`); the clock is fixed with bun:test's
// `setSystemTime`, which the in-process board reads too.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, send } from "../helpers/run-stream-harness.ts";
import { POPULATED_RELEASE, populateStore } from "../helpers/populated-store.ts";
import { readEvents, recordedEvent } from "../helpers/orchestrator-events.ts";

/** 2027-03-01T12:00:00Z: after every row the population writes. */
const NOW = Date.UTC(2027, 2, 1, 12, 0, 0);

let handle: BoardHandle | undefined;

afterEach(() => {
  setSystemTime();
  handle?.stop();
  handle = undefined;
});

/** Every read beside the events read, each answered 200, by route. */
async function reads(h: BoardHandle, key: string, cycleId: number): Promise<Record<string, unknown>> {
  const release = encodeURIComponent(POPULATED_RELEASE);
  const routes = [
    `/api/v2/events?project=${key}&limit=100000`,
    `/api/v2/events?project=${key}&cycleId=${cycleId}`,
    `/api/v2/events?project=${key}&release=${release}`,
    `/api/v2/projects/${key}/milestones?type=release`,
    `/api/v2/projects/${key}/milestones?delivered=false`,
    `/api/v2/projects/${key}/plans`,
    `/api/v2/projects/${key}/queue`,
    `/api/v2/projects/${key}/history`,
    `/api/v2/projects/${key}/sessions`,
    `/api/v2/projects/${key}/analytics/velocity`,
    `/api/v2/projects/${key}/analytics/velocity?release=${release}`,
    `/api/v2/projects/${key}/analytics/burndown?release=${release}`,
  ];
  const out: Record<string, unknown> = {};
  for (const route of routes) {
    const res = await send(h, route);
    const text = await res.text();
    expect(res.status, `${route}: ${text}`).toBe(200);
    out[route] = JSON.parse(text);
  }
  return out;
}

describe("orchestrator events on a used board", () => {
  test("move none of the reads beside them, the timeline, plans, queue, burndown and velocity included", async () => {
    handle = bootInProcess();
    const populated = populateStore(handle.store);
    const key = populated.projects.find((project) => !project.archived)!.key;
    setSystemTime(new Date(NOW));
    const plan = handle.store.listPlans(key).find((candidate) => candidate.cycles.length > 0)!;
    const cycleId = plan.cycles[0]!.id;
    const queued = handle.store.listQueue(key)[0]!.cr;
    const before = await reads(handle, key, cycleId);

    const recorded = [
      await recordedEvent(handle, { projectKey: key, type: "gap analysis started", reporter: "mainline", text: "on the cycle", cycleId, at: NOW - 3 }),
      await recordedEvent(handle, { projectKey: key, type: "override consented", reporter: "mainline", text: "on the CR", cr: queued, at: NOW - 2 }),
      await recordedEvent(handle, { projectKey: key, type: "routing change", reporter: "track-1", text: "on neither", at: NOW - 1 }),
    ];

    const after = await reads(handle, key, cycleId);
    for (const route of Object.keys(before)) {
      expect(after[route], route).toEqual(before[route]);
    }
    const page = await readEvents(handle, key);
    expect(page.events.map((entry) => entry.id)).toEqual([...recorded].reverse());
    expect(page.totalCount).toBe(3);
  });
});
