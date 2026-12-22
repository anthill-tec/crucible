// The Velocity card reads the project's week in one of two views, days or
// weeks, through a days | weeks switch on the card, and the choice is kept in
// this browser: under `crucible.velocity.view`, a choice stored before the card
// read the project's week included. The switch changes the card's bars only:
// the main number is the same week's in both views, and the release band and
// the forecast keep reading the release's pace per day.
//
// Spec: the 0.3.0 fix list's page change, §S2 (the switch, its persistence,
// only it clickable); the views as storyboard F40 and F41
// draw them (.lavish/crucible-v2-design.html; docs/research/
// DN-crucible-analytics.md §10): days draws Monday to Sunday over last week's
// days, weeks the last six weeks by their Mondays.
//
// The card's parts, by test id, as velocity-card-reads-the-projects-week.test.ts
// lists them: `velocity-view-toggle` wraps `velocity-view-day` ("days") and
// `velocity-view-week` ("weeks"), each with `aria-pressed`;
// `velocity-this-week` is the main number; the days view draws seven
// `velocity-day-slot`s, the weeks view six `velocity-week-slot`s.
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

const KEY = "cadence-reading-project-key";
const RELEASE = "4.2.0";
const TARGET_AT = 1_775_000_000; // an arbitrary future epoch second — never asserted on
const VELOCITY_VIEW_STORAGE_KEY = "crucible.velocity.view";

const PROPOSED = { label: RELEASE, targetAt: TARGET_AT, timestamp: 1_770_000_000, waves: ["1"] };

/** One pointed CR of the release is enough to put the band on screen
 *  (`RoadmapPanel` skips `RoadmapProgressBand` on an empty queue). */
const QUEUE = [
  { cr: "CR-CADENCE-001", title: "cadence fixture", wave: "1", dependsOn: [], status: "IN_PROGRESS", seq: 10, release: RELEASE, points: 5 },
];

/** The project's week on Tuesday 2026-12-22 (F40, F41): 8 points this week,
 *  86 last week, the six weeks 67 111 121 10 86 8. The release line is 4.2.0
 *  at 2 a day, which the release band reads. */
const VELOCITY_BODY = {
  ok: true,
  week: { start: "2026-12-21", points: 8, days: [{ day: "2026-12-21", points: 0 }, { day: "2026-12-22", points: 8 }] },
  lastWeek: {
    start: "2026-12-14",
    points: 86,
    days: [30, 16, 0, 20, 10, 0, 10].map((points, i) => ({ day: `2026-12-${String(14 + i)}`, points })),
  },
  weeks: ["2026-11-16", "2026-11-23", "2026-11-30", "2026-12-07", "2026-12-14", "2026-12-21"].map((start, i) => ({
    start,
    points: [67, 111, 121, 10, 86, 8][i],
  })),
  inProgress: { points: 0, crs: [] },
  flow: { execMsPerCycle: 1_000_000, gateMsPerCycle: 500_000, sampleCycles: 15 },
  release: RELEASE,
  startTs: 1_770_000_000_000,
  pointsPerDay: 2,
  days: [{ day: "2026-12-21", points: 0 }, { day: "2026-12-22", points: 4 }],
  sampleDays: 2,
  stage: "under-way",
  totalPoints: 40,
  pointsLeft: 36,
};

const BURNDOWN_BODY = {
  ok: true,
  release: RELEASE,
  committedPoints: 40,
  target: TARGET_AT,
  ideal: [
    { ts: 1_770_000_000_000, remaining: 40 },
    { ts: TARGET_AT * 1000, remaining: 0 },
  ],
  points: [],
  unpointed: [],
};

const FORECAST_BODY = {
  ok: true,
  release: RELEASE,
  remainingPoints: 10,
  p50Ts: 1_772_000_000_000,
  p80Ts: 1_772_500_000_000,
  scheduleHealth: "on-track",
  sampleDays: 15,
  status: "ok",
};

let cacheBust = 0;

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

interface MountOpts {
  /** Seeds `localStorage` BEFORE `app.js` boots — simulates "remembered
   *  from a previous session", since happy-dom hands each
   *  `GlobalRegistrator.register()` call a FRESH Storage (same idiom as
   *  tests/integration/density.test.ts / tests/integration/drill-in.test.ts). */
  localStorageSeed?: Record<string, string>;
}

async function mountApp(opts: MountOpts = {}): Promise<void> {
  if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
  await GlobalRegistrator.register({ url: `http://localhost/p/${KEY}/roadmap` });
  document.body.innerHTML = '<div id="app"></div>';
  installChartLibraryFake();
  installLayout();

  if (opts.localStorageSeed !== undefined) {
    for (const [key, value] of Object.entries(opts.localStorageSeed)) {
      window.localStorage.setItem(key, value);
    }
  }

  const okResponse = (body: unknown): Response =>
    ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) }) as unknown as Response;

  const scriptedFetch = async (url: string): Promise<Response> => {
    if (/\/analytics\/velocity/.test(url)) return okResponse(VELOCITY_BODY);
    if (/\/analytics\/burndown/.test(url)) return okResponse(BURNDOWN_BODY);
    if (/\/analytics\/forecast/.test(url)) return okResponse(FORECAST_BODY);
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
    throw new Error(`velocity-card-day-or-week-reading.test.ts mountApp: unexpected fetch url ${url}`);
  };
  const scriptedGlobals = globalThis as unknown as { fetch: typeof fetch };
  scriptedGlobals.fetch = scriptedFetch as unknown as typeof fetch;

  (0, eval)(VAN_SRC);
  (0, eval)(VAN_X_SRC);

  cacheBust += 1;
  await import(`${APP_LOGIC_PATH}?velocityDayOrWeek=${cacheBust}`);

  (0, eval)(APP_JS_SRC);

  await settleDom({ ticks: 10 });
}

afterEach(async () => {
  if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
});

function text(el: Element | null): string {
  return (el?.textContent ?? "").replace(/\s+/g, " ").trim();
}

function velocityCard(): Element {
  const card = document.querySelector('[data-testid="project-velocity"]');
  expect(card).not.toBeNull();
  return card!;
}

function dayToggle(): HTMLElement {
  const el = document.querySelector('[data-testid="velocity-view-day"]');
  expect(el, "no [data-testid=\"velocity-view-day\"] switch option on the card").not.toBeNull();
  return el as HTMLElement;
}

function weekToggle(): HTMLElement {
  const el = document.querySelector('[data-testid="velocity-view-week"]');
  expect(el, "no [data-testid=\"velocity-view-week\"] switch option on the card").not.toBeNull();
  return el as HTMLElement;
}

const daySlots = (): Element[] => Array.from(velocityCard().querySelectorAll('[data-testid="velocity-day-slot"]'));
const weekSlots = (): Element[] => Array.from(velocityCard().querySelectorAll('[data-testid="velocity-week-slot"]'));
const thisWeek = (): string => text(velocityCard().querySelector('[data-testid="velocity-this-week"]'));

describe("the Velocity card reads the project's week by days or by weeks", () => {
  test("the switch sits on the card, reading days and weeks, with days chosen by default", async () => {
    await mountApp();
    const card = velocityCard();
    const toggle = card.querySelector('[data-testid="velocity-view-toggle"]');
    expect(toggle, "no [data-testid=\"velocity-view-toggle\"] inside the Velocity card").not.toBeNull();

    const day = dayToggle();
    const week = weekToggle();
    expect(text(day)).toBe("days");
    expect(text(week)).toBe("weeks");
    // Both switch options live ON the card (never floated outside it).
    expect(card.contains(day)).toBe(true);
    expect(card.contains(week)).toBe(true);

    expect(day.getAttribute("aria-pressed")).toBe("true");
    expect(week.getAttribute("aria-pressed")).toBe("false");
    expect(daySlots().length).toBe(7);
    expect(weekSlots().length).toBe(0);
  });

  test("choosing weeks draws the six weeks in place of the seven days and keeps the week's 8 points as the main number", async () => {
    await mountApp();
    expect(thisWeek()).toBe("8 pts this week");
    weekToggle().click();
    await settleDom({ ticks: 4 });

    expect(weekSlots().map((s) => s.getAttribute("data-week"))).toEqual(
      VELOCITY_BODY.weeks.map((w) => w.start),
    );
    expect(daySlots().length).toBe(0);
    expect(thisWeek()).toBe("8 pts this week");
    expect(dayToggle().getAttribute("aria-pressed")).toBe("false");
    expect(weekToggle().getAttribute("aria-pressed")).toBe("true");
  });

  test("switching back to days draws Monday to Sunday again and keeps the main number", async () => {
    await mountApp();
    weekToggle().click();
    await settleDom({ ticks: 4 });
    dayToggle().click();
    await settleDom({ ticks: 4 });

    expect(daySlots().map((s) => s.getAttribute("data-day"))).toEqual(
      ["21", "22", "23", "24", "25", "26", "27"].map((d) => `2026-12-${d}`),
    );
    expect(weekSlots().length).toBe(0);
    expect(thisWeek()).toBe("8 pts this week");
    expect(dayToggle().getAttribute("aria-pressed")).toBe("true");
    expect(weekToggle().getAttribute("aria-pressed")).toBe("false");
  });

  test("the weeks choice is written to localStorage under crucible.velocity.view and survives a remount", async () => {
    await mountApp();
    expect(window.localStorage.getItem(VELOCITY_VIEW_STORAGE_KEY)).not.toBe("week");
    weekToggle().click();
    await settleDom({ ticks: 4 });
    expect(window.localStorage.getItem(VELOCITY_VIEW_STORAGE_KEY)).toBe("week");

    // Simulate reload: fresh mount (fresh Storage per GlobalRegistrator.register)
    // seeded with the persisted value — never a click to re-derive it.
    await mountApp({ localStorageSeed: { [VELOCITY_VIEW_STORAGE_KEY]: "week" } });
    expect(weekSlots().length).toBe(6);
    expect(daySlots().length).toBe(0);
    expect(dayToggle().getAttribute("aria-pressed")).toBe("false");
    expect(weekToggle().getAttribute("aria-pressed")).toBe("true");
  });

  test("a week view stored before the card read the project's week opens the card on the weeks view", async () => {
    // The value the per-release card stored; the user's choice outlives the change.
    await mountApp({ localStorageSeed: { [VELOCITY_VIEW_STORAGE_KEY]: "week" } });
    expect(weekSlots().length).toBe(6);
    expect(thisWeek()).toBe("8 pts this week");
    expect(weekToggle().getAttribute("aria-pressed")).toBe("true");
  });

  test("choosing weeks on the card leaves the release band and the forecast reading pts per day", async () => {
    await mountApp();
    weekToggle().click();
    await settleDom({ ticks: 4 });
    // The card itself really did flip to weeks — the guard this test needs
    // to mean anything.
    expect(weekSlots().length).toBe(6);

    const band = document.querySelector<HTMLElement>('[data-testid="roadmap-progress"]');
    expect(band).not.toBeNull();
    const bandText = text(band);
    expect(bandText).toContain("2.0 pts / day");
    expect(bandText).not.toContain("pts / week");

    band!.click();
    await settleDom({ ticks: 6 });
    const pane = document.querySelector('[data-testid="analytics-pane"]');
    expect(pane).not.toBeNull();
    const forecastCard = pane!.querySelector('[data-testid="analytics-forecast"]');
    expect(forecastCard).not.toBeNull();
    const forecastText = text(forecastCard).toLowerCase();
    expect(forecastText).not.toContain("per week");
    expect(forecastText).not.toContain("pts / week");
  });
});
