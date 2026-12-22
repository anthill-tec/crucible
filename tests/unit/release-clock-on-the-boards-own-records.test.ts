// The release clock on this board's own records: 1.0.0 and 1.1.0, read
// through the board's velocity and burndown routes with `time_zone` set to
// Asia/Kolkata in the board's own `crucible.toml`.
//
// Design: docs/research/DN-crucible-analytics.md, "What changed on
// 2026-12-22" (the figures it measured) and §5/§6.
//
// The records live in tests/fixtures/release-clock-board-records.json, copied
// from the development board on 2026-12-22 through its read API, holding only
// what these answers read: the two releases (proposal, target, ship), the
// declarations that planned, re-pointed, voided and superseded their CRs,
// and the CRs' plans with their cycles' times. The CRs are renamed; nothing
// these answers read depends on a name. The declarations were read back from
// the board's burndown answer, each step of which is one declaration.
// For the project's weeks it also holds every pointed CR of 0.4.0, 0.5.0 and
// 1.0.1 merged since 2026-11-16 local, each planned once with the points it
// merged with, and its plan with its cycles' times.
//
// The records are replayed in time order through the store's own write verbs,
// the runtime's clock moved to each record's instant, into an in-process
// board over a ":memory:" store. The live board is never read.
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BoardHandle } from "../../src/server.ts";
import type { Store } from "../../src/store.ts";
import type { CycleKind } from "../../src/types.ts";
import {
  bootInProcess,
  restoreServerLimitsFixture,
  serverConfigDir,
  writeRaw,
} from "../helpers/server-limits-fixture.ts";

const ORIGIN = "http://board.invalid";
const AGENT = "board-records-orchestrator";
/** The read: 2026-12-22 17:30 in Kolkata. */
const NOW_MS = Date.UTC(2026, 11, 22, 12, 0);

interface BoardRecords {
  releases: Array<{ label: string; proposedAt: number; targetAt: number; releasedAt?: number; commit?: string }>;
  declarations: Array<{
    cr: string;
    verb: "cr-plan" | "cr-void" | "cr-supersede";
    release?: string;
    wave?: string;
    points?: number;
    by?: string;
    reason?: string;
    at: number;
  }>;
  plans: Array<{
    cr: string;
    cycles: Array<{ kind: CycleKind; activatedAt?: number; doneAt?: number }>;
    closedAt?: number;
    merge?: string;
  }>;
}

const records = JSON.parse(
  readFileSync(join(import.meta.dir, "..", "fixtures", "release-clock-board-records.json"), "utf8"),
) as BoardRecords;

afterEach(() => {
  setSystemTime();
  restoreServerLimitsFixture();
});

function ok<T extends object>(result: T): Exclude<T, { error: string }> {
  if ("error" in result) throw new Error(`store op refused: ${String((result as { error: string }).error)}`);
  return result as Exclude<T, { error: string }>;
}

/** Replay every record into `store` under `key`, in time order, each at its own instant. */
function replay(store: Store, key: string): void {
  const writes: Array<{ at: number; order: number; write: () => void }> = [];
  const push = (at: number, write: () => void): void => {
    writes.push({ at, order: writes.length, write });
  };

  for (const release of records.releases) {
    push(release.proposedAt, () => {
      store.recordReleaseProposal(key, AGENT, { label: release.label, targetAt: release.targetAt });
    });
    if (release.releasedAt !== undefined) {
      push(release.releasedAt * 1000, () => {
        store.recordMilestoneEvent(key, AGENT, "release", {
          label: release.label,
          commit: release.commit!,
          releasedAt: release.releasedAt!,
        });
      });
    }
  }

  for (const row of records.declarations) {
    push(row.at, () => {
      if (row.verb === "cr-plan") {
        store.upsertQueueEntry(key, {
          cr: row.cr,
          release: row.release!,
          wave: row.wave!,
          title: row.cr,
          points: row.points!,
        });
        return;
      }
      const lifecycle =
        row.verb === "cr-void" ? { state: "VOID" as const, reason: row.reason! } : { state: "SUPERSEDED" as const, by: row.by! };
      if (store.setQueueLifecycle(key, row.cr, lifecycle) === null) {
        throw new Error(`replay: ${row.verb} names an unqueued cr ${row.cr}`);
      }
    });
  }

  for (const plan of records.plans) {
    const ids: { planId: number; cycleIds: number[] } = { planId: 0, cycleIds: [] };
    const filedAt = plan.cycles[0]?.activatedAt ?? plan.closedAt!;
    push(filedAt, () => {
      const filed = ok(
        store.filePlan(key, {
          cr: plan.cr,
          cycles: plan.cycles.map((cycle, i) => ({ label: `c${i + 1}`, kind: cycle.kind })),
        }),
      );
      ids.planId = filed.planId;
      ids.cycleIds = filed.cycles.map((cycle) => cycle.id);
    });
    plan.cycles.forEach((cycle, i) => {
      if (cycle.activatedAt !== undefined) {
        push(cycle.activatedAt, () => {
          ok(store.transitionCycle(key, ids.planId, ids.cycleIds[i]!, "active"));
        });
      }
      if (cycle.doneAt !== undefined) {
        push(cycle.doneAt, () => {
          ok(store.transitionCycle(key, ids.planId, ids.cycleIds[i]!, "done"));
        });
      }
    });
    if (plan.closedAt !== undefined) {
      push(plan.closedAt, () => {
        ok(store.closePlan(key, ids.planId, { commit: plan.merge! }));
      });
    }
  }

  writes.sort((a, b) => a.at - b.at || a.order - b.order);
  for (const { at, write } of writes) {
    setSystemTime(at);
    write();
  }
}

/** The board, with `time_zone = "Asia/Kolkata"`, holding the records; returns it and the project's key. */
function boardWithRecords(): { board: BoardHandle; key: string } {
  writeRaw(serverConfigDir(), '[server]\ntime_zone = "Asia/Kolkata"\n');
  const board = bootInProcess();
  const key = crypto.randomUUID();
  board.store.addProject({ key, name: "board-records", type: "backend", sutRoot: "/tmp/board-records" });
  replay(board.store, key);
  return { board, key };
}

async function read<T>(board: BoardHandle, key: string, what: string, release?: string): Promise<{ status: number; body: T }> {
  setSystemTime(NOW_MS);
  const qs = release !== undefined ? `?release=${encodeURIComponent(release)}` : "";
  const res = await board.fetch(new Request(`${ORIGIN}/api/v2/projects/${key}/analytics/${what}${qs}`));
  return { status: res.status, body: (await res.json()) as T };
}

interface VelocityBody {
  startTs?: number;
  pointsPerDay?: number;
  days?: Array<{ day: string; points: number }>;
  sampleDays?: number;
  week?: { start: string; points: number };
  lastWeek?: { start: string; points: number };
  weeks?: Array<{ start: string; points: number }>;
  inProgress?: { points: number; crs: Array<{ cr: string; points?: number; cyclesDone: number; cyclesPlanned: number }> };
  stage?: string;
  totalPoints?: number;
  pointsLeft?: number;
  daysLeft?: number;
  paceNeeded?: number;
  deliveredAt?: number;
  outcome?: string;
  outcomeDays?: number;
}

interface BurndownBody {
  committedPoints?: number;
  ideal?: Array<{ ts: number; remaining: number }>;
  points?: Array<{ ts: number; remaining: number; event?: string }>;
}

/** 1.0.0's first activated cycle: 2026-12-12 00:44:02 in Kolkata. */
const START_1_0_0 = 1_797_016_442_015;
/** 1.1.0's first activated cycle: 2026-12-21 14:32:22 in Kolkata. */
const START_1_1_0 = 1_797_843_742_806;

describe("the release clock on this board's own records, in Asia/Kolkata", () => {
  test("1.0.0 reads 88 points in 7 days: from its first cycle on 2026-12-12 to its ship on 2026-12-18, local days", async () => {
    const { board, key } = boardWithRecords();

    const { status, body } = await read<VelocityBody>(board, key, "velocity", "1.0.0");

    expect(status).toBe(200);
    expect(body.startTs).toBe(START_1_0_0);
    expect(body.days!.map((d) => d.day)).toEqual([
      "2026-12-12",
      "2026-12-13",
      "2026-12-14",
      "2026-12-15",
      "2026-12-16",
      "2026-12-17",
      "2026-12-18",
    ]);
    expect(body.days!.reduce((sum, d) => sum + d.points, 0)).toBe(88);
    expect(body.sampleDays).toBe(7);
    expect(body.pointsPerDay).toBe(88 / 7);
  });

  test("1.0.0's burndown starts from 57 committed, and its ideal line runs from there to its target", async () => {
    const { board, key } = boardWithRecords();

    const { status, body } = await read<BurndownBody>(board, key, "burndown", "1.0.0");

    expect(status).toBe(200);
    expect(body.committedPoints).toBe(57);
    expect(body.ideal).toEqual([
      { ts: START_1_0_0, remaining: 57 },
      { ts: 1_797_984_000_000, remaining: 0 },
    ]);
  });

  test("1.1.0 starts on 2026-12-21 with 60 committed", async () => {
    const { board, key } = boardWithRecords();

    const velocity = (await read<VelocityBody>(board, key, "velocity", "1.1.0")).body;
    expect(velocity.startTs).toBe(START_1_1_0);
    expect(velocity.days).toEqual([
      { day: "2026-12-21", points: 0 },
      { day: "2026-12-22", points: 8 },
    ]);

    const burndown = (await read<BurndownBody>(board, key, "burndown", "1.1.0")).body;
    expect(burndown.committedPoints).toBe(60);
    expect(burndown.points![0]).toMatchObject({ ts: START_1_1_0, remaining: 60, event: "start" });
  });
});

describe("the project's weeks on this board's own records, in Asia/Kolkata", () => {
  test("the six weeks from 2026-11-16 read 67, 111, 121, 10, 86 and 8, across releases, with no release in focus", async () => {
    const { board, key } = boardWithRecords();

    const { status, body } = await read<VelocityBody>(board, key, "velocity");

    expect(status).toBe(200);
    expect(body.weeks).toEqual([
      { start: "2026-11-16", points: 67 },
      { start: "2026-11-23", points: 111 },
      { start: "2026-11-30", points: 121 },
      { start: "2026-12-07", points: 10 },
      { start: "2026-12-14", points: 86 },
      { start: "2026-12-21", points: 8 },
    ]);
    expect(body.week?.points).toBe(8);
    expect(body.lastWeek?.points).toBe(86);
  });

  test("1.1.0 needs 65 points over 6 days to 2026-12-27, with 13 points in progress at 1 of 7 cycles done", async () => {
    const { board, key } = boardWithRecords();

    const { status, body } = await read<VelocityBody>(board, key, "velocity", "1.1.0");

    expect(status).toBe(200);
    expect(body.stage).toBe("under-way");
    expect(body.totalPoints).toBe(73);
    expect(body.pointsLeft).toBe(65);
    expect(body.daysLeft).toBe(6);
    expect(body.paceNeeded).toBe(65 / 6);
    expect(body.inProgress).toEqual({
      points: 13,
      crs: [{ cr: "c337", points: 13, cyclesDone: 1, cyclesPlanned: 7 }],
    });
  });

  test("1.0.0 shipped on 2026-12-18, five days before its target of 2026-12-23", async () => {
    const { board, key } = boardWithRecords();

    const { status, body } = await read<VelocityBody>(board, key, "velocity", "1.0.0");

    expect(status).toBe(200);
    expect(body.stage).toBe("shipped");
    expect(body.deliveredAt).toBe(1_797_593_914);
    expect(body.outcome).toBe("ahead");
    expect(body.outcomeDays).toBe(5);
    expect(body.paceNeeded).toBeUndefined();
  });
});
