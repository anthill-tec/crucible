// The Roadmap's release band, its small burndown, and the forecast's words,
// read on the page (storyboard F42 and F43; DN-crucible-analytics §5, §6, §7,
// §9 and §10).
//
// - The band's line gives the release's pace beside the pace it needs
//   (`4.0 pts / day · needs 9.5`). A shipped release gives its pace alone; a
//   release not started says so, shows its planned points and gives no pace;
//   with no target, or a target gone by, no pace needed.
// - The small chart draws the points left as a stepped line and the ideal line
//   from the committed points at the start to 0 on the target date. No target,
//   no ideal line. A shipped release's line stops at its ship. A step up of
//   scope added after the start is told apart from the merges.
// - The forecast says it rests on the project's last 14 days (or fewer, for a
//   younger project), not the release's; its refusal for want of history says
//   no pointed CR of the project merged in them.
//
// The page reads the server's answers (DN §9); these are scripted here in the
// routes' own shapes. Whether `paceNeeded` is answered is the server's rule
// (proved by its route tests); the page shows it when answered and never
// otherwise.
//
// The page's parts, by test id, that this file reads:
// - `roadmap-progress-pace`: the release's pace figure on the band;
// - `roadmap-progress-needed`: the pace it needs, on the band;
// - inside `roadmap-progress-thumb`: `roadmap-progress-thumb-remaining` (the
//   stepped line of points left), `roadmap-progress-thumb-ideal` (the ideal
//   line) and one `roadmap-progress-thumb-added` per step up of scope added
//   after the start. Each carries `data-line`: its vertices in drawing order,
//   space-separated, each `<epoch ms>,<points>`.
// Colours are not read: the lines are told apart by their test ids.
import { describe, test, expect, afterEach } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { settleDom } from "../helpers/dom-settle";
import { installChartLibraryFake } from "../helpers/chart-library-fake";

const REPO_ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const VAN_SRC = readFileSync(path.join(REPO_ROOT, "public/vendor/van-1.5.5.nomodule.min.js"), "utf8");
const VAN_X_SRC = readFileSync(path.join(REPO_ROOT, "public/vendor/van-x-0.6.3.nomodule.min.js"), "utf8");
const APP_JS_SRC = readFileSync(path.join(REPO_ROOT, "public/app.js"), "utf8");
const APP_LOGIC_PATH = path.join(REPO_ROOT, "public/app-logic.mjs");

const KEY = "release-band-real-clocks-key";
const RELEASE = "1.1.0";
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

// Whole seconds, so an instant read back from epoch seconds is exact.
const NOW0 = Math.floor(Date.now() / 1000) * 1000;

// ── A release under way: 60 points planned when its first cycle began, 8
// merged on its first day, 5 more planned in on its second, a target 5 days on.
const START = NOW0 - 2 * DAY_MS;
const MERGE = START + 11 * HOUR_MS;
const ADDED = START + 26 * HOUR_MS;
const TARGET = Math.floor((NOW0 + 5 * DAY_MS) / 1000);

const PROPOSED = { label: RELEASE, targetAt: TARGET, timestamp: Math.floor(START / 1000) - 86_400, waves: ["13"] };
const QUEUE = [
  { cr: "CR-BAND-332", title: "merged cr", wave: "13", dependsOn: [], status: "COMPLETED", seq: 10, release: RELEASE, points: 8 },
  { cr: "CR-BAND-340", title: "pending cr", wave: "13", dependsOn: [], status: "PENDING", seq: 20, release: RELEASE, points: 5 },
];

const STEPS_UNDER_WAY = [
  { ts: START, remaining: 60, event: "start", cr: "CR-BAND-301", delta: 0 },
  { ts: MERGE, remaining: 52, event: "merged", cr: "CR-BAND-332", verb: "cr-close", delta: -8 },
  { ts: ADDED, remaining: 57, event: "planned", cr: "CR-BAND-340", verb: "cr-plan", delta: 5 },
];

const BURNDOWN_UNDER_WAY = {
  ok: true,
  release: RELEASE,
  committedPoints: 60,
  totalPoints: 65,
  target: TARGET,
  ideal: [
    { ts: START, remaining: 60 },
    { ts: TARGET * 1000, remaining: 0 },
  ],
  points: STEPS_UNDER_WAY,
  unpointed: [],
};

const BURNDOWN_NO_TARGET = {
  ok: true,
  release: RELEASE,
  committedPoints: 60,
  totalPoints: 65,
  points: STEPS_UNDER_WAY,
  unpointed: [],
};

// ── A release not started: 60 points planned, no activated cycle yet.
const BURNDOWN_NOT_STARTED = {
  ok: true,
  release: RELEASE,
  committedPoints: 60,
  totalPoints: 60,
  target: TARGET,
  points: [],
  unpointed: [],
};

// ── A shipped release: 57 planned at its first cycle, 30 merged, 10 added,
// the last 37 merged a day before it shipped; its target two days after.
const S_START = NOW0 - 20 * DAY_MS;
const S_MERGE1 = S_START + 2 * DAY_MS;
const S_ADDED = S_START + 3 * DAY_MS;
const S_MERGE2 = S_START + 5 * DAY_MS;
const S_SHIP = S_START + 6 * DAY_MS;
const S_TARGET = Math.floor((S_START + 8 * DAY_MS) / 1000);

const BURNDOWN_SHIPPED = {
  ok: true,
  release: RELEASE,
  committedPoints: 57,
  totalPoints: 67,
  target: S_TARGET,
  ideal: [
    { ts: S_START, remaining: 57 },
    { ts: S_TARGET * 1000, remaining: 0 },
  ],
  points: [
    { ts: S_START, remaining: 57, event: "start", cr: "CR-BAND-300", delta: 0 },
    { ts: S_MERGE1, remaining: 27, event: "merged", cr: "CR-BAND-310", verb: "cr-close", delta: -30 },
    { ts: S_ADDED, remaining: 37, event: "planned", cr: "CR-BAND-314", verb: "cr-plan", delta: 10 },
    { ts: S_MERGE2, remaining: 0, event: "merged", cr: "CR-BAND-320", verb: "cr-close", delta: -37 },
  ],
  unpointed: [],
};

// ── The velocity answers (DN §9): the project's week, and the release's line.
const PROJECT_WEEK = {
  week: { start: "2026-12-21", points: 8, days: [{ day: "2026-12-21", points: 0 }, { day: "2026-12-22", points: 8 }] },
  lastWeek: {
    start: "2026-12-14",
    points: 86,
    days: [14, 15, 16, 17, 18, 19, 20].map((d, i) => ({ day: `2026-12-${d}`, points: [30, 16, 0, 20, 10, 0, 10][i] })),
  },
  weeks: ["2026-11-16", "2026-11-23", "2026-11-30", "2026-12-07", "2026-12-14", "2026-12-21"].map((start, i) => ({
    start,
    points: [67, 111, 121, 10, 86, 8][i],
  })),
  inProgress: { points: 5, crs: [{ cr: "CR-BAND-340", points: 5, cyclesDone: 1, cyclesPlanned: 4 }] },
  flow: { execMsPerCycle: 300_000, gateMsPerCycle: 3_240_000, sampleCycles: 12 },
};

const VELOCITY_UNDER_WAY = {
  ok: true,
  ...PROJECT_WEEK,
  release: RELEASE,
  startTs: START,
  pointsPerDay: 4,
  days: [
    { day: "2026-12-21", points: 8 },
    { day: "2026-12-22", points: 0 },
  ],
  sampleDays: 2,
  stage: "under-way",
  totalPoints: 65,
  pointsLeft: 57,
  target: TARGET,
  daysLeft: 6,
  paceNeeded: 57 / 6,
};

/** No declared target: the server answers no pace needed (DN §5). */
const VELOCITY_NO_TARGET = {
  ok: true,
  ...PROJECT_WEEK,
  release: RELEASE,
  startTs: START,
  pointsPerDay: 4,
  days: VELOCITY_UNDER_WAY.days,
  sampleDays: 2,
  stage: "under-way",
  totalPoints: 65,
  pointsLeft: 57,
};

/** The target day has passed: no days left and no pace needed (DN §5). */
const VELOCITY_TARGET_PASSED = {
  ok: true,
  ...PROJECT_WEEK,
  release: RELEASE,
  startTs: START,
  pointsPerDay: 4,
  days: VELOCITY_UNDER_WAY.days,
  sampleDays: 2,
  stage: "under-way",
  totalPoints: 65,
  pointsLeft: 57,
  target: Math.floor((NOW0 - 3 * DAY_MS) / 1000),
};

/** Not started: no start, no pace, no days (DN §5, §9). */
const VELOCITY_NOT_STARTED = {
  ok: true,
  ...PROJECT_WEEK,
  release: RELEASE,
  days: [],
  sampleDays: 0,
  stage: "not-started",
  totalPoints: 60,
  pointsLeft: 60,
  target: TARGET,
  daysLeft: 6,
};

/** Shipped: 88 points over its 7 days, its pace fixed at the ship. */
const VELOCITY_SHIPPED = {
  ok: true,
  ...PROJECT_WEEK,
  release: RELEASE,
  startTs: S_START,
  pointsPerDay: 88 / 7,
  days: [0, 1, 2, 3, 4, 5, 6].map((i) => ({ day: `2026-12-0${i + 1}`, points: [0, 0, 30, 0, 0, 37, 21][i] })),
  sampleDays: 7,
  stage: "shipped",
  totalPoints: 67,
  pointsLeft: 0,
  target: S_TARGET,
  deliveredAt: S_SHIP / 1000,
  outcome: "ahead",
  outcomeDays: 2,
};

// ── The forecast answers (DN §7, §9).
const forecastDated = (sampleDays: number) => ({
  ok: true,
  release: RELEASE,
  remainingPoints: 57,
  p50Ts: NOW0 + 8 * DAY_MS,
  p80Ts: NOW0 + 10 * DAY_MS,
  scheduleHealth: "behind",
  sampleDays,
  status: "ok",
});

const FORECAST_NO_HISTORY = {
  ok: true,
  release: RELEASE,
  remainingPoints: 57,
  sampleDays: 14,
  status: "insufficient_history",
};

/** A release not started, with no pointed merge in the project's 14 days. */
const FORECAST_NOT_STARTED = { ...FORECAST_NO_HISTORY, remainingPoints: 60 };

const FORECAST_SHIPPED = {
  ok: true,
  release: RELEASE,
  remainingPoints: 0,
  sampleDays: 14,
  status: "shipped",
  deliveredAt: S_SHIP / 1000,
  outcome: "ahead",
  outcomeDays: 2,
};

interface Answers {
  velocity: unknown;
  burndown: unknown;
  forecast: unknown;
}

const UNDER_WAY: Answers = { velocity: VELOCITY_UNDER_WAY, burndown: BURNDOWN_UNDER_WAY, forecast: forecastDated(14) };

function installLayout(): void {
  const proto = globalThis.Element.prototype as unknown as {
    getBoundingClientRect: (this: Element) => DOMRect;
  };
  proto.getBoundingClientRect = function measured(this: Element): DOMRect {
    const testid = this.getAttribute("data-testid") ?? "";
    const box = (left: number, width: number): DOMRect =>
      ({ x: left, y: 0, left, right: left + width, top: 0, bottom: 0, width, height: 0, toJSON: () => box }) as
        unknown as DOMRect;
    if (testid === "roadmap-strip-track") return box(0, 800);
    if (testid === "roadmap-strip-ruler") return box(0, 100);
    return box(0, 0);
  };
}

let cacheBust = 0;

async function mountApp(answers: Answers): Promise<void> {
  if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
  await GlobalRegistrator.register({ url: `http://localhost/p/${KEY}/roadmap` });
  document.body.innerHTML = '<div id="app"></div>';
  installChartLibraryFake();
  installLayout();

  const okResponse = (body: unknown): Response =>
    ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) }) as unknown as Response;

  const scriptedFetch = async (url: string): Promise<Response> => {
    if (/\/analytics\/velocity/.test(url)) return okResponse(answers.velocity);
    if (/\/analytics\/burndown/.test(url)) return okResponse(answers.burndown);
    if (/\/analytics\/forecast/.test(url)) return okResponse(answers.forecast);
    if (/\/release-proposals/.test(url)) return okResponse({ ok: true, proposals: [PROPOSED], totalCount: 1 });
    if (/\/releases/.test(url)) return okResponse({ ok: true, releases: [] });
    if (/\/queue/.test(url)) return okResponse({ ok: true, entries: QUEUE });
    if (/\/plans/.test(url)) return okResponse({ ok: true, plans: [] });
    if (url.includes("/api/v2/projects")) {
      return okResponse({
        ok: true,
        projects: [
          { key: KEY, name: KEY, type: "backend", agentsOnline: 0, agentsTotal: 0, active: true, lastActivity: Date.now() },
        ],
      });
    }
    if (url.includes("/api/v2/agents")) return okResponse({ ok: true, agents: [] });
    if (url.includes("/api/v2/events")) return okResponse({ ok: true, events: [] });
    if (url.includes("/api/v2/health")) return okResponse({ ok: true, version: "2.0.0-test", counts: { events: 0 } });
    throw new Error(`release-band-and-forecast-read-the-real-clocks.test.ts mountApp: unexpected fetch url ${url}`);
  };
  const scriptedGlobals = globalThis as unknown as { fetch: typeof fetch };
  scriptedGlobals.fetch = scriptedFetch as unknown as typeof fetch;

  (0, eval)(VAN_SRC);
  (0, eval)(VAN_X_SRC);

  cacheBust += 1;
  await import(`${APP_LOGIC_PATH}?releaseBandRealClocks=${cacheBust}`);

  (0, eval)(APP_JS_SRC);

  await settleDom({ ticks: 10 });
}

afterEach(async () => {
  if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
});

function text(el: Element | null): string {
  return (el?.textContent ?? "").replace(/\s+/g, " ").trim();
}

function band(): HTMLElement {
  const el = document.querySelector<HTMLElement>('[data-testid="roadmap-progress"]');
  expect(el).not.toBeNull();
  return el!;
}

function thumb(): HTMLElement {
  const el = band().querySelector<HTMLElement>('[data-testid="roadmap-progress-thumb"]');
  expect(el).not.toBeNull();
  return el!;
}

interface Vertex {
  ts: number;
  points: number;
}

/** A drawn line's vertices from its `data-line`, `<epoch ms>,<points>` each. */
function line(el: Element | null, what: string): Vertex[] {
  expect(el, `the small chart draws no ${what}`).not.toBeNull();
  const raw = el!.getAttribute("data-line");
  expect(raw, `the ${what} carries no data-line`).not.toBeNull();
  return raw!
    .trim()
    .split(/\s+/)
    .filter((s) => s.length > 0)
    .map((pair) => {
      const [ts, points] = pair.split(",").map(Number);
      return { ts: ts as number, points: points as number };
    });
}

async function openPane(): Promise<HTMLElement> {
  band().click();
  await settleDom({ ticks: 6 });
  const pane = document.querySelector<HTMLElement>('[data-testid="analytics-pane"]');
  expect(pane).not.toBeNull();
  return pane!;
}

function forecastCard(pane: HTMLElement): string {
  const card = pane.querySelector('[data-testid="analytics-forecast"]');
  expect(card).not.toBeNull();
  return text(card);
}

describe("the release band gives the release's pace beside the pace it needs", () => {
  test("a release under way with a target shows its pace and the pace it needs, each to one decimal", async () => {
    await mountApp(UNDER_WAY);
    const pace = band().querySelector('[data-testid="roadmap-progress-pace"]');
    const needed = band().querySelector('[data-testid="roadmap-progress-needed"]');
    expect(text(pace)).toBe("4.0");
    expect(text(needed)).toBe("9.5");
    expect(text(band())).toContain("pts / day");
  });

  test("a shipped release shows its pace alone, with no pace needed", async () => {
    await mountApp({ velocity: VELOCITY_SHIPPED, burndown: BURNDOWN_SHIPPED, forecast: FORECAST_SHIPPED });
    expect(text(band().querySelector('[data-testid="roadmap-progress-pace"]'))).toBe("12.6");
    expect(band().querySelector('[data-testid="roadmap-progress-needed"]')).toBeNull();
    expect(text(band())).not.toContain("needs");
  });

  test("with no declared target the band shows the pace and no pace needed", async () => {
    await mountApp({ velocity: VELOCITY_NO_TARGET, burndown: BURNDOWN_NO_TARGET, forecast: forecastDated(14) });
    expect(text(band().querySelector('[data-testid="roadmap-progress-pace"]'))).toBe("4.0");
    expect(band().querySelector('[data-testid="roadmap-progress-needed"]')).toBeNull();
    expect(text(band())).not.toContain("needs");
  });

  test("once the target day has passed the band shows the pace and no pace needed", async () => {
    await mountApp({ velocity: VELOCITY_TARGET_PASSED, burndown: BURNDOWN_UNDER_WAY, forecast: forecastDated(14) });
    expect(text(band().querySelector('[data-testid="roadmap-progress-pace"]'))).toBe("4.0");
    expect(band().querySelector('[data-testid="roadmap-progress-needed"]')).toBeNull();
    expect(text(band())).not.toContain("needs");
  });

  test("a release not started says so and shows its 60 planned points, with no pace and no pace needed", async () => {
    await mountApp({ velocity: VELOCITY_NOT_STARTED, burndown: BURNDOWN_NOT_STARTED, forecast: FORECAST_NOT_STARTED });
    const bandText = text(band());
    expect(bandText.toLowerCase()).toContain("not started");
    expect(bandText).toMatch(/\b60\b/);
    expect(bandText.toLowerCase()).toContain("planned");
    expect(band().querySelector('[data-testid="roadmap-progress-pace"]')).toBeNull();
    expect(band().querySelector('[data-testid="roadmap-progress-needed"]')).toBeNull();
    expect(bandText).not.toContain("pts / day");
    // Its small chart is drawn, with no line of points left and no ideal line.
    const small = thumb();
    expect(small.querySelector('[data-testid="roadmap-progress-thumb-remaining"]')).toBeNull();
    expect(small.querySelector('[data-testid="roadmap-progress-thumb-ideal"]')).toBeNull();
    expect(small.querySelector('[data-testid="roadmap-progress-thumb-added"]')).toBeNull();
  });
});

describe("the band's small burndown draws the points left, the ideal line and the scope added", () => {
  test("the points left are drawn as a stepped line from the 60 committed at the start, down at the merge, up at the scope added, on to now", async () => {
    const before = Date.now();
    await mountApp(UNDER_WAY);
    const after = Date.now();
    const vertices = line(thumb().querySelector('[data-testid="roadmap-progress-thumb-remaining"]'), "line of points left");
    expect(vertices.slice(0, 5)).toEqual([
      { ts: START, points: 60 },
      { ts: MERGE, points: 60 },
      { ts: MERGE, points: 52 },
      { ts: ADDED, points: 52 },
      { ts: ADDED, points: 57 },
    ]);
    expect(vertices).toHaveLength(6);
    const end = vertices[5]!;
    expect(end.points).toBe(57);
    expect(end.ts).toBeGreaterThanOrEqual(before);
    expect(end.ts).toBeLessThanOrEqual(after);
    // Stepped: every segment is level or upright, never a slope.
    for (let i = 1; i < vertices.length; i++) {
      const level = vertices[i]!.points === vertices[i - 1]!.points;
      const upright = vertices[i]!.ts === vertices[i - 1]!.ts;
      expect(level || upright).toBe(true);
    }
  });

  test("the ideal line runs from the 60 points committed at the start to 0 at the end of the target's day", async () => {
    await mountApp(UNDER_WAY);
    const ideal = line(thumb().querySelector('[data-testid="roadmap-progress-thumb-ideal"]'), "ideal line");
    expect(ideal).toHaveLength(2);
    expect(ideal[0]).toEqual({ ts: START, points: 60 });
    // This board sets no zone, so the target's day is its UTC day; it ends at
    // the next UTC midnight (a reading to the last second of the day is that end too).
    const endOfTargetDay = (Math.floor((TARGET * 1000) / DAY_MS) + 1) * DAY_MS;
    expect(ideal[1]!.points).toBe(0);
    expect(ideal[1]!.ts).toBeGreaterThanOrEqual(endOfTargetDay - 1000);
    expect(ideal[1]!.ts).toBeLessThanOrEqual(endOfTargetDay);
  });

  test("with no declared target the small chart draws the points left and no ideal line", async () => {
    await mountApp({ velocity: VELOCITY_NO_TARGET, burndown: BURNDOWN_NO_TARGET, forecast: forecastDated(14) });
    const vertices = line(thumb().querySelector('[data-testid="roadmap-progress-thumb-remaining"]'), "line of points left");
    expect(vertices[0]).toEqual({ ts: START, points: 60 });
    expect(thumb().querySelector('[data-testid="roadmap-progress-thumb-ideal"]')).toBeNull();
  });

  test("the scope added after the start is drawn as its own step up, and the merge is not", async () => {
    await mountApp(UNDER_WAY);
    const added = thumb().querySelectorAll('[data-testid="roadmap-progress-thumb-added"]');
    expect(added).toHaveLength(1);
    expect(line(added[0]!, "step of scope added")).toEqual([
      { ts: ADDED, points: 52 },
      { ts: ADDED, points: 57 },
    ]);
  });

  test("a shipped release's line stops at its ship, a day after its last merge, never running on to now", async () => {
    await mountApp({ velocity: VELOCITY_SHIPPED, burndown: BURNDOWN_SHIPPED, forecast: FORECAST_SHIPPED });
    const vertices = line(thumb().querySelector('[data-testid="roadmap-progress-thumb-remaining"]'), "line of points left");
    expect(vertices[0]).toEqual({ ts: S_START, points: 57 });
    expect(vertices[vertices.length - 1]).toEqual({ ts: S_SHIP, points: 0 });
    expect(vertices.filter((v) => v.ts > S_SHIP)).toEqual([]);
    const added = thumb().querySelectorAll('[data-testid="roadmap-progress-thumb-added"]');
    expect(added).toHaveLength(1);
    expect(line(added[0]!, "step of scope added")).toEqual([
      { ts: S_ADDED, points: 27 },
      { ts: S_ADDED, points: 37 },
    ]);
  });
});

describe("the forecast says it rests on the project's last 14 days", () => {
  test("a dated forecast's card and the chart's caption name the project's last 14 days, never the release's", async () => {
    await mountApp(UNDER_WAY);
    const pane = await openPane();
    const card = forecastCard(pane);
    expect(card).toMatch(/project['’]s last 14 days/);
    expect(card).not.toMatch(/release['’]s/);
    const caption = text(pane.querySelector(".app-burndown-caption"));
    expect(caption).toMatch(/project['’]s last 14 days/);
    expect(caption).not.toMatch(/release['’]s 14 days/);
  });

  test("a project younger than 14 days is named by the 9 days it has", async () => {
    await mountApp({ ...UNDER_WAY, forecast: forecastDated(9) });
    const card = forecastCard(await openPane());
    expect(card).toMatch(/project['’]s last 9 days/);
    expect(card).not.toMatch(/\b14 days\b/);
  });

  test("a refusal for want of history says no pointed CR of the project merged in its last 14 days", async () => {
    await mountApp({ ...UNDER_WAY, forecast: FORECAST_NO_HISTORY });
    const card = forecastCard(await openPane()).toLowerCase();
    expect(card).toContain("no pointed cr of the project");
    expect(card).toMatch(/\b14 days\b/);
    expect(card).not.toContain("of the release");
  });

  test("a forecast dated after the work ahead says the 65 points left in 1.0.1 ahead of it, beside its own 57", async () => {
    await mountApp({
      ...UNDER_WAY,
      forecast: { ...forecastDated(14), pointsAhead: 65, releasesAhead: ["1.0.1"] },
    });
    const card = forecastCard(await openPane());
    expect(card).toMatch(/\b65\b/);
    expect(card).toContain("1.0.1");
    expect(card).toMatch(/\b57\b/);
  });

});
