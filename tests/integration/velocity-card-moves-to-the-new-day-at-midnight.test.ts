// Feature: a page left open, with no change on the board, moves the Velocity
// card to the new day by itself soon after the board's local midnight, and on
// a Monday to the new week (DN-crucible-analytics §5 and §10; the board's
// `[server] time_zone`). The card's week and its days are the server's
// answer, so the page reads the velocity again once the board's local date
// has rolled over. A failed health read keeps the zone last read.
//
// The page is the production shell (`mountUi`) on scripted answers in the
// routes' own shapes. Its stream is a stand-in that opens and then sends
// nothing — a quiet board — so no poll and no data frame reads anything
// again. The board's zone is Asia/Kolkata; its midnights fall at 18:30 UTC.
// The wall clock is pinned with `setSystemTime` and moved past midnight by
// the test; "soon" is read on the shell's own minute-hand cadence
// (`intervals.cycleTickMs`, here 50 ms), and the wait for it is bounded at
// 3 s of real time.
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import { mountUi, unmountUi, uiFetchLog, settleReads, waitUntil } from "../helpers/ui-mount";
import { installChartLibraryFake } from "../helpers/chart-library-fake";
import { FakeEventSource, installEventSource, restoreEventSource } from "../helpers/stream-workspace-harness";

const KEY = "velocity-midnight-key";
const KOLKATA = "Asia/Kolkata";
const DAY_MS = 86_400_000;

type Body = Record<string, unknown>;

const ok = (body: unknown): Response =>
  ({ ok: true, status: 200, json: async () => structuredClone(body) }) as unknown as Response;
const failed = (status: number): Response =>
  ({ ok: false, status, json: async () => ({ ok: false, error: "fixture" }) }) as unknown as Response;

const days = (from: string, points: number[]): Array<{ day: string; points: number }> => {
  const start = Date.parse(`${from}T00:00:00Z`);
  return points.map((p, i) => ({ day: new Date(start + i * DAY_MS).toISOString().slice(0, 10), points: p }));
};

const FLOW = { execMsPerCycle: 300_000, gateMsPerCycle: 3_240_000, sampleCycles: 12 };
const NOTHING_IN_PROGRESS = { points: 0, crs: [] };

/** The project's week as the board answers it on the local day `today` (Monday 2026-12-21 to Monday 2026-12-28). */
function projectWeekOn(today: string): Body {
  const weekOf21 = days("2026-12-21", [30, 0, 0, 0, 0, 0, 0]);
  const lastWeek = { start: "2026-12-14", points: 86, days: days("2026-12-14", [30, 16, 0, 20, 10, 0, 10]) };
  if (today >= "2026-12-28") {
    return {
      ok: true,
      week: { start: "2026-12-28", points: 0, days: days("2026-12-28", [0]) },
      lastWeek: { start: "2026-12-21", points: 30, days: weekOf21 },
      weeks: [{ start: "2026-12-21", points: 30 }, { start: "2026-12-28", points: 0 }],
      inProgress: NOTHING_IN_PROGRESS,
      flow: FLOW,
    };
  }
  const count = (Date.parse(`${today}T00:00:00Z`) - Date.parse("2026-12-21T00:00:00Z")) / DAY_MS + 1;
  return {
    ok: true,
    week: { start: "2026-12-21", points: 30, days: weekOf21.slice(0, count) },
    lastWeek,
    weeks: [{ start: "2026-12-14", points: 86 }, { start: "2026-12-21", points: 30 }],
    inProgress: NOTHING_IN_PROGRESS,
    flow: FLOW,
  };
}

/** The board's local date in Kolkata at the pinned wall clock. */
const kolkataToday = (): string => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

/** 1.0.0 shipped at 20:00 UTC on 12-17: 01:30 on 12-18 in Kolkata, still 12-17 in UTC. */
const SHIPPED: Body = {
  release: "1.0.0",
  startTs: Date.UTC(2026, 11, 11, 4, 0),
  pointsPerDay: 88 / 7,
  days: days("2026-12-11", [8, 20, 12, 16, 10, 14, 8]),
  sampleDays: 7,
  stage: "shipped",
  totalPoints: 88,
  pointsLeft: 0,
  target: Date.UTC(2026, 11, 23) / 1000,
  deliveredAt: Date.UTC(2026, 11, 17, 20, 0) / 1000,
  outcome: "ahead",
  outcomeDays: 5,
};

let stream: FakeEventSource | null = null;
/** Whether the board's health read answers; a test turns it off to fail the next one. */
let healthAnswers = true;

interface MountOpts {
  proposals?: string[];
}

async function mountBoard(opts: MountOpts = {}): Promise<void> {
  stream = null;
  healthAnswers = true;
  const proposals = (opts.proposals ?? []).map((label, i) => ({
    label,
    targetAt: Date.UTC(2027, 0, 31) / 1000,
    timestamp: 1_797_000_000 + i,
    waves: ["1"],
  }));
  await mountUi({
    pathname: `/p/${KEY}`,
    intervals: { cycleTickMs: 50 },
    beforeBoot: () => {
      installChartLibraryFake();
      installEventSource(
        class extends FakeEventSource {
          constructor(url: string) {
            super(url);
            stream = this;
          }
        },
      );
    },
    fetch: (url: string) => {
      if (/\/analytics\/velocity/.test(url)) {
        const release = new URL(url, "http://localhost").searchParams.get("release");
        const week = projectWeekOn(kolkataToday());
        return release === "1.0.0" ? ok({ ...week, ...SHIPPED }) : ok(week);
      }
      if (/\/analytics\/(burndown|forecast)/.test(url)) return failed(404);
      if (/\/release-proposals/.test(url)) return ok({ ok: true, proposals, totalCount: proposals.length });
      if (/\/releases/.test(url)) return ok({ ok: true, releases: [] });
      if (/\/queue/.test(url)) return ok({ ok: true, entries: [] });
      if (/\/plans/.test(url)) return ok({ ok: true, plans: [] });
      if (/\/milestones/.test(url)) return ok({ ok: true, milestones: [] });
      if (url.includes("/api/v2/projects")) {
        return ok({
          ok: true,
          projects: [{ key: KEY, name: KEY, type: "backend", agentsOnline: 0, agentsTotal: 0, active: true, lastActivity: Date.now() }],
        });
      }
      if (url.includes("/api/v2/agents")) return ok({ ok: true, agents: [] });
      if (url.includes("/api/v2/events")) return ok({ ok: true, events: [] });
      if (url.includes("/api/v2/health")) {
        return healthAnswers
          ? ok({ ok: true, version: "2.0.0-test", counts: { events: 0 }, timeZone: KOLKATA })
          : failed(503);
      }
      throw new Error(`velocity-card-moves-to-the-new-day-at-midnight.test.ts: unexpected fetch url ${url}`);
    },
  });
  expect(stream).not.toBeNull();
  stream!.open();
  await settleReads();
}

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

const text = (el: Element | null | undefined): string => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

function part(testid: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-testid="project-velocity"] [data-testid="${testid}"]`);
  if (el === null) throw new Error(`the Velocity card draws no [data-testid="${testid}"]`);
  return el;
}

function slotFor(dayIso: string): HTMLElement {
  const slot = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="velocity-day-slot"]')).find(
    (s) => s.getAttribute("data-day") === dayIso,
  );
  if (slot === undefined) throw new Error(`the days view draws no slot for ${dayIso}`);
  return slot;
}

const velocityReads = (): number => uiFetchLog.filter((u) => u.includes("/analytics/velocity")).length;

describe("a page left open on a quiet board moves to the new day soon after the board's local midnight", () => {
  test("at local midnight between Sunday and Monday the card reads the new week: 0 pts this week, not last week's 30", async () => {
    // Sunday 2026-12-27 23:59:59.500 in Kolkata.
    setSystemTime(new Date("2026-12-27T18:29:59.500Z"));
    await mountBoard();
    expect(text(part("velocity-this-week"))).toBe("30 pts this week");
    const readsBefore = velocityReads();

    // Monday 2026-12-28 00:00:30 in Kolkata; nothing on the board changes.
    setSystemTime(new Date("2026-12-27T18:30:30.000Z"));
    await waitUntil(
      () => text(document.querySelector('[data-testid="velocity-this-week"]')) === "0 pts this week",
      "the card moving to the new week after local midnight",
      3000,
    );
    expect(velocityReads()).toBeGreaterThan(readsBefore);
    expect(slotFor("2026-12-28").querySelector('[data-testid="velocity-day-bar"]')).not.toBeNull();
  }, 10_000);

  test("at local midnight between Tuesday and Wednesday the days view draws Wednesday as today, no longer a day to come", async () => {
    // Tuesday 2026-12-22 23:59:59.500 in Kolkata.
    setSystemTime(new Date("2026-12-22T18:29:59.500Z"));
    await mountBoard();
    expect(slotFor("2026-12-23").querySelector('[data-testid="velocity-day-bar"]')).toBeNull();

    // Wednesday 2026-12-23 00:00:30 in Kolkata.
    setSystemTime(new Date("2026-12-22T18:30:30.000Z"));
    await waitUntil(
      () => slotFor("2026-12-23").querySelector('[data-testid="velocity-day-bar"]') !== null,
      "Wednesday drawn as today after local midnight",
      3000,
    );
    expect(text(part("velocity-this-week"))).toBe("30 pts this week");
  }, 10_000);
});

describe("a failed health read keeps the board's zone last read", () => {
  test("after a health read fails, the shipped release still reads its ship on 18 Dec in Kolkata, not 17 Dec in UTC", async () => {
    setSystemTime(new Date("2026-12-22T06:00:00.000Z"));
    await mountBoard({ proposals: ["1.0.0"] });
    expect(text(part("velocity-release"))).toContain("18 Dec");

    healthAnswers = false;
    const healthReads = uiFetchLog.filter((u) => u.includes("/api/v2/health")).length;
    stream!.dispatch("agents", KEY);
    await settleReads();
    expect(uiFetchLog.filter((u) => u.includes("/api/v2/health")).length).toBeGreaterThan(healthReads);

    const line = text(part("velocity-release"));
    expect(line).toContain("18 Dec");
    expect(line).not.toContain("17 Dec");
  });
});
