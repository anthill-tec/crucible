// Feature: on the burndown, the large chart and the band's small one, the
// target is drawn at the end of its day in the board's zone (storyboard F42;
// DN-crucible-analytics §6 and §8). The ideal line reaches 0 there and the
// target's marker stands there, so the line does not reach 0 a day early in a
// zone ahead of UTC, and in a zone behind UTC the marker stays on its own
// date. The answers do not change: the burndown still answers the target as
// its calendar date's UTC midnight, and the ideal line's last point at it.
//
// The Roadmap is mounted on scripted answers in the routes' own shapes, the
// health answer carrying the board's `timeZone`; the browser is in UTC. The
// large chart is drawn by the real vendored uPlot into a canvas context that
// records the strokes the draw hook makes, so the target's marker is read
// where it was drawn: the dashed rule spanning the plot. An instant's x is
// read from the actual line's drawn vertices (its start and its merge), never
// from uPlot's own scale. The small chart's lines carry their vertices as
// `<epoch ms>,<points>` in `data-line`.
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { settleDom } from "../helpers/dom-settle";

const REPO_ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const VAN_SRC = readFileSync(path.join(REPO_ROOT, "public/vendor/van-1.5.5.nomodule.min.js"), "utf8");
const VAN_X_SRC = readFileSync(path.join(REPO_ROOT, "public/vendor/van-x-0.6.3.nomodule.min.js"), "utf8");
const APP_JS_SRC = readFileSync(path.join(REPO_ROOT, "public/app.js"), "utf8");
const APP_LOGIC_PATH = path.join(REPO_ROOT, "public/app-logic.mjs");
const UPLOT_SRC = readFileSync(path.join(REPO_ROOT, "public/vendor/uplot-1.6.32.iife.min.js"), "utf8");

const ORIGINAL_TZ = process.env.TZ;
const KEY = "target-end-of-day-key";
const RELEASE = "1.1.0";
const DAY_MS = 86_400_000;
/** The declared target, 2026-12-27, as the board answers it: midnight UTC, epoch seconds. */
const TARGET_AT = Date.UTC(2026, 11, 27) / 1000;
/** The end of 2026-12-27 in Asia/Kolkata (UTC+05:30): 18:30 UTC on 12-27. */
const END_KOLKATA = Date.UTC(2026, 11, 27, 18, 30);
/** The end of 2026-12-27 in America/Los_Angeles (UTC−08:00): 08:00 UTC on 12-28. */
const END_LOS_ANGELES = Date.UTC(2026, 11, 28, 8, 0);
/** The start of 2026-12-27 in America/Los_Angeles: 08:00 UTC on 12-27. */
const START_LOS_ANGELES = Date.UTC(2026, 11, 27, 8, 0);
const START_MS = Date.UTC(2026, 11, 20, 4, 0);
const MERGE_MS = START_MS + DAY_MS;
/** The board's "now" while the pages draw: 2026-12-22 09:00 UTC. */
const NOW_MS = Date.UTC(2026, 11, 22, 9, 0);

const BURNDOWN_BODY = {
  ok: true,
  release: RELEASE,
  committedPoints: 60,
  totalPoints: 60,
  target: TARGET_AT,
  ideal: [
    { ts: START_MS, remaining: 60 },
    { ts: TARGET_AT * 1000, remaining: 0 },
  ],
  points: [
    { ts: START_MS, remaining: 60, event: "start", delta: 0, cr: "CR-END-A" },
    { ts: MERGE_MS, remaining: 52, event: "merged", delta: -8, cr: "CR-END-A" },
  ],
  unpointed: [],
};

const FORECAST_BODY = { ok: true, release: RELEASE, remainingPoints: 52, sampleDays: 14, status: "insufficient_history" };

const VELOCITY_BODY = {
  ok: true,
  week: { start: "2026-12-21", points: 8, days: [{ day: "2026-12-21", points: 8 }, { day: "2026-12-22", points: 0 }] },
  lastWeek: { start: "2026-12-14", points: 0, days: [] },
  weeks: [],
  inProgress: { points: 0, crs: [] },
  flow: { sampleCycles: 0 },
  release: RELEASE,
  startTs: START_MS,
  pointsPerDay: 8 / 3,
  days: [],
  sampleDays: 3,
  stage: "under-way",
  totalPoints: 60,
  pointsLeft: 52,
  target: TARGET_AT,
};

const QUEUE = [
  { cr: "CR-END-A", title: "first", wave: "1", dependsOn: [], status: "COMPLETED", seq: 10, release: RELEASE, points: 8 },
  { cr: "CR-END-B", title: "second", wave: "1", dependsOn: [], status: "PENDING", seq: 20, release: RELEASE, points: 52 },
];

interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  dashed: boolean;
}

/** Every straight segment the draw hook stroked on the canvas (device px), and whether it was dashed. */
let strokes: Segment[] = [];

interface Restorable {
  getContext: unknown;
  clientWidth: PropertyDescriptor | undefined;
  clientHeight: PropertyDescriptor | undefined;
  hadPath2D: boolean;
}
let restorable: Restorable | null = null;

/** The real vendored uPlot, drawing at a measured size into a context that records its straight strokes. */
function installRecordingChart(): void {
  const scope = globalThis as unknown as Record<string, unknown> & {
    HTMLCanvasElement: { prototype: Record<string, unknown> };
    HTMLElement: { prototype: object };
  };
  const canvasProto = scope.HTMLCanvasElement.prototype;
  const elementProto = scope.HTMLElement.prototype;
  restorable = {
    getContext: canvasProto.getContext,
    clientWidth: Object.getOwnPropertyDescriptor(elementProto, "clientWidth"),
    clientHeight: Object.getOwnPropertyDescriptor(elementProto, "clientHeight"),
    hadPath2D: "Path2D" in scope,
  };
  if (!restorable.hadPath2D) {
    scope.Path2D = class Path2DStandIn {
      moveTo(): void {}
      lineTo(): void {}
      rect(): void {}
      arc(): void {}
      closePath(): void {}
      bezierCurveTo(): void {}
    };
  }
  canvasProto.getContext = function recordingContext(this: unknown): unknown {
    let dash: number[] = [];
    let from: { x: number; y: number } | null = null;
    const held: Record<string, unknown> = {
      canvas: this,
      setLineDash: (segments: number[]) => {
        dash = [...segments];
      },
      getLineDash: () => [...dash],
      moveTo: (x: number, y: number) => {
        from = { x, y };
      },
      lineTo: (x: number, y: number) => {
        if (from !== null) strokes.push({ x1: from.x, y1: from.y, x2: x, y2: y, dashed: dash.length > 0 });
        from = { x, y };
      },
      beginPath: () => {
        from = null;
      },
      measureText: (text: unknown) => ({
        width: String(text).length * 6,
        actualBoundingBoxAscent: 7,
        actualBoundingBoxDescent: 2,
      }),
    };
    return new Proxy(held, {
      get: (target, name) => (name in target ? target[name as string] : () => undefined),
      set: (target, name, value) => {
        target[name as string] = value;
        return true;
      },
    });
  };
  Object.defineProperty(elementProto, "clientWidth", { configurable: true, get: () => 560 });
  Object.defineProperty(elementProto, "clientHeight", { configurable: true, get: () => 240 });
  (0, eval)(UPLOT_SRC);
}

function restoreRecordingChart(): void {
  if (restorable === null || !GlobalRegistrator.isRegistered) return;
  const scope = globalThis as unknown as Record<string, unknown> & {
    HTMLCanvasElement: { prototype: Record<string, unknown> };
    HTMLElement: { prototype: object };
  };
  scope.HTMLCanvasElement.prototype.getContext = restorable.getContext;
  const elementProto = scope.HTMLElement.prototype;
  for (const name of ["clientWidth", "clientHeight"] as const) {
    const original = restorable[name];
    if (original === undefined) delete (elementProto as Record<string, unknown>)[name];
    else Object.defineProperty(elementProto, name, original);
  }
  if (!restorable.hadPath2D) delete scope.Path2D;
  delete scope.uPlot;
  restorable = null;
}

let cacheBust = 0;

/** The Roadmap on scripted answers, the board's zone `boardZone`, the browser in UTC. */
async function mountRoadmap(boardZone: string): Promise<void> {
  process.env.TZ = "UTC";
  setSystemTime(NOW_MS);
  if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
  await GlobalRegistrator.register({ url: `http://localhost/p/${KEY}/roadmap` });
  document.body.innerHTML = '<div id="app"></div>';
  strokes = [];
  installRecordingChart();

  const ok = (body: unknown): Response =>
    ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) }) as unknown as Response;
  (globalThis as unknown as { fetch: unknown }).fetch = async (url: string): Promise<Response> => {
    if (/\/analytics\/velocity/.test(url)) return ok(VELOCITY_BODY);
    if (/\/analytics\/burndown/.test(url)) return ok(BURNDOWN_BODY);
    if (/\/analytics\/forecast/.test(url)) return ok(FORECAST_BODY);
    if (/\/release-proposals/.test(url)) {
      return ok({
        ok: true,
        proposals: [{ label: RELEASE, targetAt: TARGET_AT, timestamp: START_MS / 1000, waves: ["1"] }],
        totalCount: 1,
      });
    }
    if (/\/releases/.test(url)) return ok({ ok: true, releases: [] });
    if (/\/queue/.test(url)) return ok({ ok: true, entries: QUEUE });
    if (/\/plans/.test(url)) return ok({ ok: true, plans: [] });
    if (/\/milestones/.test(url)) return ok({ ok: true, milestones: [] });
    if (url.includes("/api/v2/projects")) {
      return ok({
        ok: true,
        projects: [
          { key: KEY, name: KEY, type: "backend", agentsOnline: 0, agentsTotal: 0, active: true, lastActivity: NOW_MS },
        ],
      });
    }
    if (url.includes("/api/v2/agents")) return ok({ ok: true, agents: [] });
    if (url.includes("/api/v2/events")) return ok({ ok: true, events: [] });
    if (url.includes("/api/v2/health")) {
      return ok({ ok: true, version: "2.0.0-test", counts: { events: 0 }, timeZone: boardZone });
    }
    throw new Error(`burndown-target-sits-at-the-end-of-its-day.test.ts: unexpected fetch url ${url}`);
  };

  (0, eval)(VAN_SRC);
  (0, eval)(VAN_X_SRC);
  cacheBust += 1;
  await import(`${APP_LOGIC_PATH}?targetEndOfDay=${cacheBust}`);
  (0, eval)(APP_JS_SRC);
  await settleDom({ ticks: 10 });
}

afterEach(async () => {
  restoreRecordingChart();
  if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
  setSystemTime();
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

function textOf(el: Element | null | undefined): string {
  return (el?.textContent ?? "").replace(/\s+/g, " ").trim();
}

function band(): HTMLElement {
  const el = document.querySelector<HTMLElement>('[data-testid="roadmap-progress"]');
  expect(el).not.toBeNull();
  return el!;
}

interface Point {
  x: number;
  y: number;
}

function vertices(raw: string | null, what: string): Point[] {
  expect(raw, `the chart host carries no ${what}`).not.toBeNull();
  return raw!
    .trim()
    .split(/\s+/)
    .map((pair) => {
      const [x, y] = pair.split(",").map(Number);
      return { x: x as number, y: y as number };
    });
}

interface DrawnChart {
  /** An instant's x, CSS px, on the time scale the actual line is drawn on. */
  xAt: (ts: number) => number;
  idealEnd: Point;
  /** The target's marker: the x of each dashed rule spanning the plot, CSS px. */
  markers: number[];
}

/** Tap the band, and read the large chart as drawn. */
async function openLargeChart(): Promise<DrawnChart> {
  band().click();
  await settleDom({ ticks: 10 });
  const chart = document.querySelector<HTMLElement>('[data-testid="burndown-chart"]');
  expect(chart).not.toBeNull();
  expect(textOf(chart)).not.toContain("chart unavailable");
  const actual = vertices(chart!.getAttribute("data-actual-line"), "data-actual-line");
  // Start at 60, level to the merge, down to 52 at it, on to now.
  const xStart = actual[0]!.x;
  const xMerge = actual[1]!.x;
  const rate = (xMerge - xStart) / (MERGE_MS - START_MS);
  const ideal = vertices(chart!.getAttribute("data-ideal-line"), "data-ideal-line");
  const px = window.devicePixelRatio || 1;
  const plotHeight = Number(chart!.getAttribute("data-plot-bottom")) - Number(chart!.getAttribute("data-plot-top"));
  const markers = strokes
    .filter((s) => s.dashed && Math.abs(s.x1 - s.x2) < 0.01 && Math.abs(s.y2 - s.y1) / px >= plotHeight * 0.9)
    .map((s) => s.x1 / px);
  return { xAt: (ts) => xStart + rate * (ts - START_MS), idealEnd: ideal[ideal.length - 1]!, markers };
}

/** The small chart's ideal line, `{ts, points}` per vertex. */
function thumbIdeal(): Array<{ ts: number; points: number }> {
  const el = band().querySelector('[data-testid="roadmap-progress-thumb-ideal"]');
  expect(el).not.toBeNull();
  return el!
    .getAttribute("data-line")!
    .trim()
    .split(/\s+/)
    .map((pair) => {
      const [ts, points] = pair.split(",").map(Number);
      return { ts: ts as number, points: points as number };
    });
}

const PX = 1.5;

describe("the large chart draws the target at the end of its day in the board's zone", () => {
  test("in Asia/Kolkata the ideal line reaches 0, and the target's marker stands, at the end of 12-27 local: 18:30 UTC, not UTC midnight", async () => {
    await mountRoadmap("Asia/Kolkata");
    const drawn = await openLargeChart();

    const end = drawn.xAt(END_KOLKATA);
    expect(Math.abs(drawn.idealEnd.x - end), `the ideal line ends at x=${drawn.idealEnd.x}, not at ${end}`).toBeLessThanOrEqual(PX);
    expect(drawn.markers).toHaveLength(1);
    expect(Math.abs(drawn.markers[0]! - end), `the target's marker stands at x=${drawn.markers[0]}, not at ${end}`).toBeLessThanOrEqual(PX);
  });

  test("in America/Los_Angeles, behind UTC, the target's marker stays on 12-27 local and stands at its end, 08:00 UTC on 12-28", async () => {
    await mountRoadmap("America/Los_Angeles");
    const drawn = await openLargeChart();

    const end = drawn.xAt(END_LOS_ANGELES);
    expect(drawn.markers).toHaveLength(1);
    const marker = drawn.markers[0]!;
    // On its own date: after 12-27 begins in Los Angeles, never on 12-26.
    expect(marker).toBeGreaterThan(drawn.xAt(START_LOS_ANGELES));
    expect(Math.abs(marker - end), `the target's marker stands at x=${marker}, not at ${end}`).toBeLessThanOrEqual(PX);
    expect(Math.abs(drawn.idealEnd.x - end), `the ideal line ends at x=${drawn.idealEnd.x}, not at ${end}`).toBeLessThanOrEqual(PX);
  });
});

describe("the band's small chart ends its ideal line at the end of the target's day in the board's zone", () => {
  for (const [zone, end] of [
    ["Asia/Kolkata", END_KOLKATA],
    ["America/Los_Angeles", END_LOS_ANGELES],
  ] as const) {
    test(`in ${zone} the small chart's ideal line runs from the 60 at the start to 0 at the end of 12-27 local`, async () => {
      await mountRoadmap(zone);
      const ideal = thumbIdeal();
      expect(ideal).toHaveLength(2);
      expect(ideal[0]).toEqual({ ts: START_MS, points: 60 });
      expect(ideal[1]!.points).toBe(0);
      // The end of the day: its last second, or the midnight that ends it.
      expect(ideal[1]!.ts).toBeGreaterThanOrEqual(end - 1000);
      expect(ideal[1]!.ts).toBeLessThanOrEqual(end);
    });
  }
});
