// Feature: with `[server] time_zone` set in the board's `crucible.toml`, every
// date and clock the board's pages print is in that zone, whatever the
// browser's own zone, the burndown's axis included. A declared target is a
// calendar date and reads the same in every zone. Unset, the pages read as
// they always have: UTC.
//
// Two surfaces, the production shell mounted in happy-dom each time:
//
// - The Workflow tab's release history, mounted against a real in-process
//   board (`createBoard`, no socket, ":memory:") whose own `crucible.toml`
//   sets the zone. Its release line prints a ship's date and clock and the
//   release's target, so the setting is proven from the file, through
//   `GET /api/v2/health`'s `timeZone`, to the page. Why no fake proves it:
//   only a real board shows the setting it reads reaching the page.
// - The Roadmap's release band and analytics pane, mounted on scripted
//   answers as every analytics page test is, with the health answer carrying
//   `timeZone` as the board does. The burndown is drawn by the real vendored
//   uPlot into a recording canvas context, so its axis labels are read as
//   drawn.
//
// The browser's zone is the process's (`process.env.TZ`); every test that
// moves it restores it, and every prototype the canvas recording replaces is
// put back.
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { BoardHandle } from "../../src/server.ts";
import { installChartLibraryFake } from "../helpers/chart-library-fake";
import { settleDom } from "../helpers/dom-settle";
import { bootInProcess } from "../helpers/run-stream-harness.ts";
import { mountServedApp, restoreRealFetch, settleServedApp } from "../helpers/served-app.ts";
import {
  restoreServerLimitsFixture,
  serverConfigDir,
  writeRaw,
} from "../helpers/server-limits-fixture.ts";
import { SHIPPED_RELEASE, seedShippedRelease } from "../helpers/shipped-release-fixture.ts";

const REPO_ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const VAN_SRC = readFileSync(path.join(REPO_ROOT, "public/vendor/van-1.5.5.nomodule.min.js"), "utf8");
const VAN_X_SRC = readFileSync(path.join(REPO_ROOT, "public/vendor/van-x-0.6.3.nomodule.min.js"), "utf8");
const APP_JS_SRC = readFileSync(path.join(REPO_ROOT, "public/app.js"), "utf8");
const APP_LOGIC_PATH = path.join(REPO_ROOT, "public/app-logic.mjs");
const UPLOT_SRC = readFileSync(path.join(REPO_ROOT, "public/vendor/uplot-1.6.32.iife.min.js"), "utf8");

const ORIGINAL_TZ = process.env.TZ;

/** Put the process — the browser, to the page — in `zone`. */
function browserZone(zone: string): void {
  process.env.TZ = zone;
}

function textOf(el: Element | null | undefined): string {
  return (el?.textContent ?? "").replace(/\s+/g, " ").trim();
}

// ── The release history, from a real board ─────────────────────────────────

let board: BoardHandle | undefined;

/** A real board whose `crucible.toml` holds `serverTable`, seeded with one shipped release; the Workflow tab mounted on it. Answers the release's line. */
async function historyLine(serverTable: string): Promise<string> {
  const dir = serverConfigDir();
  writeRaw(dir, `[server]\nhost = "127.0.0.1"\n${serverTable}`);
  board = bootInProcess();
  const key = seedShippedRelease(board.store);
  setSystemTime();

  await mountServedApp(board, `/p/${key}`, installChartLibraryFake);
  const tab = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="workspace-tab"]')).find(
    (el) => textOf(el) === "Workflow",
  );
  expect(tab).toBeDefined();
  tab!.click();
  await settleServedApp();

  const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="history-release"]')).filter(
    (row) => row.getAttribute("data-release") === SHIPPED_RELEASE,
  );
  expect(rows).toHaveLength(1);
  return textOf(rows[0]!.querySelector('[data-testid="history-release-toggle"]'));
}

describe("the release history prints the ship in the board's zone and the target as declared", () => {
  afterEach(async () => {
    await restoreRealFetch();
    board?.stop();
    board = undefined;
    setSystemTime();
    restoreServerLimitsFixture();
    if (ORIGINAL_TZ === undefined) delete process.env.TZ;
    else process.env.TZ = ORIGINAL_TZ;
  });

  test("time_zone = \"Asia/Kolkata\", browser in America/Los_Angeles: shipped 21:49 UTC on 12-19 reads `shipped 12-20 03:19`, the target `target 12-27`", async () => {
    browserZone("America/Los_Angeles");
    const line = await historyLine('time_zone = "Asia/Kolkata"\n');
    expect(line).toContain("shipped 12-20 03:19");
    expect(line).toContain("target 12-27");
    expect(line).not.toContain("21:49");
    expect(line).not.toContain("13:49");
  });

  test("time_zone = \"America/Los_Angeles\" (west of UTC), browser in UTC: the ship reads `shipped 12-19 13:49`, and the target still reads `target 12-27`", async () => {
    browserZone("UTC");
    const line = await historyLine('time_zone = "America/Los_Angeles"\n');
    expect(line).toContain("shipped 12-19 13:49");
    expect(line).toContain("target 12-27");
    expect(line).not.toContain("target 12-26");
  });

  test("no time_zone, browser in Asia/Kolkata: the page reads UTC, as it does today — `shipped 12-19 21:49`, `target 12-27`", async () => {
    browserZone("Asia/Kolkata");
    const line = await historyLine("");
    expect(line).toContain("shipped 12-19 21:49");
    expect(line).toContain("target 12-27");
    expect(line).not.toContain("03:19");
  });
});

// ── The release band and the analytics pane, on scripted answers ───────────

const KEY = "time-zone-roadmap-key";
const RELEASE = "1.1.0";
/** The declared target, 2026-12-27, stored as midnight UTC (epoch seconds). */
const TARGET_AT = Date.UTC(2026, 11, 27) / 1000;
const START_MS = Date.UTC(2026, 11, 19, 21, 49);
/** The board's "now" while these pages draw: 2026-12-22 09:00 UTC. */
const NOW_MS = Date.UTC(2026, 11, 22, 9, 0);
/** 2026-12-24 03:00 UTC — 12-23 in America/Los_Angeles. */
const P50_MS = Date.UTC(2026, 11, 24, 3, 0);
/** 2026-12-26 05:00 UTC — 12-25 in America/Los_Angeles. */
const P80_MS = Date.UTC(2026, 11, 26, 5, 0);

const QUEUE = [
  { cr: "CR-TZ-A", title: "first", wave: "1", dependsOn: [], status: "COMPLETED", seq: 10, release: RELEASE, points: 5 },
  { cr: "CR-TZ-B", title: "second", wave: "1", dependsOn: [], status: "IN_PROGRESS", seq: 20, release: RELEASE, points: 5 },
];

const BURNDOWN_BODY = {
  ok: true,
  release: RELEASE,
  committedPoints: 10,
  totalPoints: 10,
  target: TARGET_AT,
  ideal: [
    { ts: START_MS, remaining: 10 },
    { ts: TARGET_AT * 1000, remaining: 0 },
  ],
  points: [
    { ts: START_MS, remaining: 10, event: "start", delta: 0, cr: "" },
    { ts: START_MS + 86_400_000, remaining: 5, event: "merged", delta: -5, cr: "CR-TZ-A" },
  ],
  unpointed: [],
};

const FORECAST_BODY = {
  ok: true,
  release: RELEASE,
  remainingPoints: 5,
  p50Ts: P50_MS,
  p80Ts: P80_MS,
  scheduleHealth: "on-track",
  sampleDays: 3,
  status: "ok",
};

const VELOCITY_BODY = {
  ok: true,
  release: RELEASE,
  pointsPerDay: 5,
  days: [{ day: "2026-12-20", points: 5 }],
  sampleDays: 3,
  flow: { execMsPerCycle: 1_000_000, gateMsPerCycle: 500_000, sampleCycles: 2 },
};

/** Every `fillText` the burndown's canvas received: its text and where. */
let drawn: string[] = [];

interface Restorable {
  getContext: unknown;
  clientWidth: PropertyDescriptor | undefined;
  clientHeight: PropertyDescriptor | undefined;
  hadPath2D: boolean;
}
let restorable: Restorable | null = null;

/** The real vendored uPlot, drawing into a context that records the text it draws, at a measured size. */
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
    const held: Record<string, unknown> = {
      canvas: this,
      fillText: (text: unknown, x: number, y: number) => {
        drawn.push(`${String(text)}@${Math.round(x)},${Math.round(y)}`);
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

/** The Roadmap mounted on scripted answers, the health answer carrying `timeZone` when `boardZone` is given. */
async function mountRoadmap(boardZone: string | undefined): Promise<void> {
  if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
  await GlobalRegistrator.register({ url: `http://localhost/p/${KEY}/roadmap` });
  document.body.innerHTML = '<div id="app"></div>';
  drawn = [];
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
      return ok({
        ok: true,
        version: "2.0.0-test",
        counts: { events: 0 },
        ...(boardZone !== undefined ? { timeZone: boardZone } : {}),
      });
    }
    throw new Error(`pages-print-in-the-board-time-zone.test.ts: unexpected fetch url ${url}`);
  };

  (0, eval)(VAN_SRC);
  (0, eval)(VAN_X_SRC);
  cacheBust += 1;
  await import(`${APP_LOGIC_PATH}?pagesPrintInTheBoardTimeZone=${cacheBust}`);
  (0, eval)(APP_JS_SRC);
  await settleDom({ ticks: 10 });
}

/** Tap the release band, and answer what the burndown drew. */
async function openBurndown(): Promise<string[]> {
  const band = document.querySelector<HTMLElement>('[data-testid="roadmap-progress"]');
  expect(band).not.toBeNull();
  band!.click();
  await settleDom({ ticks: 10 });
  const chart = document.querySelector<HTMLElement>('[data-testid="burndown-chart"]');
  expect(chart).not.toBeNull();
  // The chart drew, rather than stating itself unavailable.
  expect(textOf(chart)).not.toContain("chart unavailable");
  return [...drawn];
}

describe("the release band, the forecast and the burndown's axis print in the board's zone", () => {
  afterEach(async () => {
    restoreRecordingChart();
    if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
    setSystemTime();
    if (ORIGINAL_TZ === undefined) delete process.env.TZ;
    else process.env.TZ = ORIGINAL_TZ;
  });

  test("time_zone = \"America/Los_Angeles\", browser in UTC: the band's P50/P80 read the local days 12-23/12-25 and its health chip the target 12-27", async () => {
    setSystemTime(NOW_MS);
    browserZone("UTC");
    await mountRoadmap("America/Los_Angeles");
    expect(textOf(document.querySelector('[data-testid="roadmap-forecast-chip"]'))).toBe("P50 12-23 · P80 12-25");
    expect(textOf(document.querySelector('[data-testid="roadmap-health-chip"]'))).toBe("on-track vs 12-27");
  });

  test("time_zone = \"America/Los_Angeles\", browser in UTC: the forecast card reads P50 2026-12-23, P80 2026-12-25 and the target 2026-12-27", async () => {
    setSystemTime(NOW_MS);
    browserZone("UTC");
    await mountRoadmap("America/Los_Angeles");
    await openBurndown();
    const card = textOf(document.querySelector('[data-testid="analytics-forecast"]'));
    expect(card).toContain("P50 2026-12-23 · P80 2026-12-25 · target 2026-12-27");
  });

  test("no time_zone: the band reads UTC's days, as it does today — P50 12-24, P80 12-26, target 12-27", async () => {
    setSystemTime(NOW_MS);
    browserZone("America/Los_Angeles");
    await mountRoadmap(undefined);
    expect(textOf(document.querySelector('[data-testid="roadmap-forecast-chip"]'))).toBe("P50 12-24 · P80 12-26");
    expect(textOf(document.querySelector('[data-testid="roadmap-health-chip"]'))).toBe("on-track vs 12-27");
  });

  test("time_zone = \"Asia/Kolkata\": the burndown's axis draws the same in a browser in America/Los_Angeles as in one in Asia/Kolkata, and not as UTC's", async () => {
    setSystemTime(NOW_MS);

    browserZone("America/Los_Angeles");
    await mountRoadmap("Asia/Kolkata");
    const fromLosAngeles = await openBurndown();
    restoreRecordingChart();

    browserZone("Asia/Kolkata");
    await mountRoadmap("Asia/Kolkata");
    const fromKolkata = await openBurndown();
    restoreRecordingChart();

    browserZone("UTC");
    await mountRoadmap(undefined);
    const utcBoard = await openBurndown();

    // The axis really was drawn: day labels on it, in each reading.
    expect(fromKolkata.some((label) => /^12\/2\d@/.test(label))).toBe(true);
    expect(utcBoard.some((label) => /^12\/2\d@/.test(label))).toBe(true);
    // The board's zone, not the browser's, places and names every tick.
    expect(fromLosAngeles).toEqual(fromKolkata);
    // And it is the board's zone, not UTC's: Kolkata's midnights are not UTC's.
    expect(fromKolkata).not.toEqual(utcBoard);
  });
});
