// Steps for the-timeline-tab-line-is-dragged-onto-a-tick-its-row-in-step.feature,
// and the busy release's drag of the orange line in
// the-timeline-tab-holds-a-busy-release-without-a-long-task.feature.
//
// Reuses seeding.steps.ts ("a project named … is registered"),
// pane-scroll.steps.ts ("the viewport is …"), agent-card-cuts-no-word.steps.ts
// ("the page draws its mono font with …"),
// the-timeline-tab-scrolls-zooms-and-fits-with-its-labels-pinned.steps.ts (the
// records, the Timeline's address, the fit to the CR in progress), and the busy
// release's steps.
//
// What is read, by `data-testid` (the page suites' contract,
// tests/helpers/timeline-line.ts's header):
//   timeline-line          the orange line: `data-at`, `data-put`;
//   timeline-line-handle   its handle; timeline-line-label its label;
//   timeline-line-day, timeline-line-hour, timeline-line-minute  the row's boxes;
//   timeline-view          the chart; timeline-run a run's mark, `data-run-id`.
// Everything is read off the page as the browser lays it out, in CSS pixels.
import { expect, type Page } from "@playwright/test";
import { Step } from "./world.ts";
import { inThePage, overlap, protocolSession, untilInThePage, viewOf, xOf, type Box } from "./timeline-tab-page.ts";
import { MINUTE, T } from "../../helpers/timeline-tab-records.ts";

const SECOND = 1_000;
const WAIT_MS = 30_000;
/** How far a box may stand past another and still be within it, in pixels. */
const STILL = 0.5;

/** The spec's tick: the smallest of 1 s, 10 s, 1 min, 15 min, 1 h at least three quarters of a pixel wide. */
function tickOf(viewMs: number, widthPx: number): number {
  return [SECOND, 10 * SECOND, MINUTE, 15 * MINUTE, 60 * MINUTE].find((t) => (t * widthPx) / viewMs >= 0.75) ?? 60 * MINUTE;
}

/** How far the zone's clock is ahead of UTC at `ms`. */
function aheadOf(ms: number, zone: string): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
      .formatToParts(ms)
      .map((x) => [x.type, x.value]),
  );
  return Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!) - Math.floor(ms / SECOND) * SECOND;
}

/** The whole tick of the zone's clock nearest `at`. */
function onTick(at: number, tick: number, zone: string): number {
  const ahead = aheadOf(at, zone);
  return Math.round((at + ahead) / tick) * tick - ahead;
}

interface RowReading {
  day: string;
  hour: number;
  minute: number;
}

function partsIn(ms: number, zone: string): RowReading {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(ms)
      .map((x) => [x.type, x.value]),
  );
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute) };
}

/** The board's own time zone, as its health read gives it to the page. */
async function boardZone(page: Page): Promise<string> {
  const res = await page.request.get("/api/v2/health");
  const body = (await res.json()) as { timeZone?: unknown };
  expect(typeof body.timeZone, "the board's health read gives its time zone").toBe("string");
  return body.timeZone as string;
}

interface LineReading {
  at: number;
  put: boolean;
  x: number;
  handle: Box;
  label: Box;
  chart: Box;
}

async function lineNow(page: Page): Promise<LineReading> {
  const line = page.getByTestId("timeline-line");
  await expect(line, "the chart draws the orange line").toHaveCount(1);
  return page.evaluate(() => {
    const boxOf = (el: Element | null): Box => {
      const b = el!.getBoundingClientRect();
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom };
    };
    const l = document.querySelector('[data-testid="timeline-line"]')!;
    const lb = l.getBoundingClientRect();
    return {
      at: Number(l.getAttribute("data-at")),
      put: l.getAttribute("data-put") === "true",
      x: lb.left + lb.width / 2,
      handle: boxOf(document.querySelector('[data-testid="timeline-line-handle"]')),
      label: boxOf(document.querySelector('[data-testid="timeline-line-label"]')),
      chart: boxOf(document.querySelector('[data-testid="timeline-view"]')),
    };
  });
}

/** The middle of the line's handle, where a hand takes it. */
async function handleMiddle(page: Page): Promise<{ x: number; y: number }> {
  const h = (await lineNow(page)).handle;
  return { x: (h.left + h.right) / 2, y: (h.top + h.bottom) / 2 };
}

async function dragTo(page: Page, xs: readonly number[]): Promise<void> {
  const from = await handleMiddle(page);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (const x of xs) await page.mouse.move(x, from.y);
  await page.mouse.up();
}

function within(inner: Box, outer: Box): boolean {
  return inner.left >= outer.left - STILL && inner.right <= outer.right + STILL && inner.top >= outer.top - STILL && inner.bottom <= outer.bottom + STILL;
}

function expectLabelPlaced(l: LineReading, side: "either" | "left" | "right"): void {
  expect.soft(within(l.label, l.chart), `the label ${JSON.stringify(l.label)} is whole within the chart ${JSON.stringify(l.chart)}`).toBe(true);
  expect.soft(overlap(l.label, l.handle), `the label ${JSON.stringify(l.label)} covers no part of the handle ${JSON.stringify(l.handle)}`).toBe(false);
  if (side === "left") expect.soft(l.label.right, "the label stands left of the line, where there is room").toBeLessThanOrEqual(l.x + STILL);
  if (side === "right") expect.soft(l.label.left, "the label stands right of the line, where there is room").toBeGreaterThanOrEqual(l.x - STILL);
}

// ── the drag, both fonts ──────────────────────────────────────────────────

Step("I bring the orange line over the chart {int} minutes into the records' day", async ({ page }, minutes: number) => {
  const v = await viewOf(page);
  const box = await page.getByTestId("timeline-view").boundingBox();
  await expect(page.getByTestId("timeline-line"), "the chart draws the orange line").toHaveCount(1);
  await page.mouse.move(xOf(v, T + minutes * MINUTE), box!.y + Math.min(box!.height / 2, 120));
  await expect.poll(async () => Math.abs((await lineNow(page)).at - (T + minutes * MINUTE)), { message: "the line follows the pointer" }).toBeLessThan(MINUTE);
});

Step(
  "I drag the orange line's handle with the mouse in {int} moves to {int} minutes and {int} seconds into the records' day, the page noting the line and its row at every frame",
  async ({ page, world }, moves: number, minutes: number, seconds: number) => {
    const v = await viewOf(page);
    const target = T + minutes * MINUTE + seconds * SECOND;
    world.lineTarget = target;
    world.lineTick = tickOf(v.until - v.since, v.width);
    // Each frame's state as painted: sampled by a message posted from the
    // frame's animation callback, so it runs once that frame is rendered.
    await page.evaluate(() => {
      const w = window as unknown as { __lineFrames: unknown[]; __lineFramesOn: boolean };
      w.__lineFrames = [];
      w.__lineFramesOn = true;
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        const l = document.querySelector('[data-testid="timeline-line"]');
        const box = (id: string) => document.querySelector<HTMLInputElement>(`[data-testid="${id}"]`)?.value ?? null;
        w.__lineFrames.push({ at: Number(l?.getAttribute("data-at")), day: box("timeline-line-day"), hour: box("timeline-line-hour"), minute: box("timeline-line-minute") });
        if (w.__lineFramesOn) requestAnimationFrame(() => channel.port2.postMessage(0));
      };
      requestAnimationFrame(() => channel.port2.postMessage(0));
    });
    const from = await handleMiddle(page);
    const to = xOf(v, target);
    await dragTo(
      page,
      Array.from({ length: moves }, (_, i) => from.x + ((to - from.x) * (i + 1)) / moves),
    );
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    world.lineFrames = await page.evaluate(() => {
      const w = window as unknown as { __lineFrames: unknown[]; __lineFramesOn: boolean };
      w.__lineFramesOn = false;
      return w.__lineFrames;
    });
  },
);

Step("the orange line stands put on the tick of the project's clock nearest where it was let go", async ({ page, world }) => {
  const zone = await boardZone(page);
  const l = await lineNow(page);
  const target = world.lineTarget as number;
  const tick = world.lineTick as number;
  expect(l.put, "let go, the line is put").toBe(true);
  // A pixel of the mouse's is more than a tick: it lands on a whole tick within a pixel's time of the target.
  const v = await viewOf(page);
  const msPerPx = (v.until - v.since) / v.width;
  expect((l.at - onTick(l.at, tick, zone)), `on a whole ${String(tick / SECOND)} s tick of ${zone}'s clock`).toBe(0);
  expect(Math.abs(l.at - target), "where it was let go, within a pixel and half a tick").toBeLessThanOrEqual(msPerPx + tick / 2);
});

Step("in every frame of the drag the row said the line's day, hour and minute", async ({ page, world }) => {
  const zone = await boardZone(page);
  const frames = world.lineFrames as Array<{ at: number; day: string | null; hour: string | null; minute: string | null }>;
  const moved = new Set(frames.map((f) => f.at));
  expect(moved.size, "the frames saw the line move").toBeGreaterThan(3);
  const disagree = frames.filter((f) => {
    const p = partsIn(f.at, zone);
    return f.day !== p.day || Number(f.hour) !== p.hour || Number(f.minute) !== p.minute;
  });
  expect(disagree, `of ${String(frames.length)} frames, those whose row and line disagree`).toEqual([]);
});

Step("the drag selected no text", async ({ page }) => {
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("");
});

Step("the orange line's label is whole within the chart and covers no handle", async ({ page }) => {
  expectLabelPlaced(await lineNow(page), "either");
});

Step("I drag the orange line's handle with the mouse to near the chart's {word} end", async ({ page }, side: string) => {
  const chart = (await lineNow(page)).chart;
  const width = chart.right - chart.left;
  const to = side === "right" ? chart.right - width * 0.03 : chart.left + width * 0.03;
  const from = await handleMiddle(page);
  await dragTo(page, Array.from({ length: 10 }, (_, i) => from.x + ((to - from.x) * (i + 1)) / 10));
  await expect.poll(async () => Math.abs((await lineNow(page)).x - to), { message: `the line follows the drag to the ${side} end` }).toBeLessThan(3);
});

Step("the orange line's label stands on its {word}, whole within the chart, and covers no handle", async ({ page }, side: string) => {
  expectLabelPlaced(await lineNow(page), side === "left" ? "left" : "right");
});

Step("with the line let go and the pointer on the GREEN run, the run is what the pointer is over", async ({ page }) => {
  await page.getByTestId("timeline-line-handle").focus();
  await page.keyboard.press("Escape");
  const run = page.locator('[data-testid="timeline-run"][data-run-id="r-green-1"]');
  await expect(run).toHaveCount(1);
  const b = (await run.boundingBox())!;
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await expect.poll(async () => Math.abs((await lineNow(page)).x - x), { message: "the line, let go, follows the pointer onto the run" }).toBeLessThan(2);
  expect((await lineNow(page)).put).toBe(false);
  const over = await page.evaluate(([px, py]) => document.elementFromPoint(px!, py!)?.closest('[data-testid="timeline-run"]')?.getAttribute("data-run-id") ?? null, [x, y]);
  expect(over, "the run, not the line, is under the pointer: it takes the click and shows its title").toBe("r-green-1");
});

// ── the busy release: a hundred moves of the line (AC5's way) ─────────────

Step("I drag the busy timeline's orange line a hundred moves with the mouse through the page's own protocol", async ({ page }) => {
  const session = await protocolSession(page);
  const chart = await inThePage(page, () => {
    const b = document.querySelector('[data-testid="timeline-view"]')?.getBoundingClientRect();
    return b === undefined ? null : { x: b.x, y: b.y, width: b.width, height: b.height };
  });
  expect(chart, "the Timeline shows its chart").not.toBeNull();
  const y = Math.round(chart!.y + Math.min(chart!.height / 2, 200));
  const startX = Math.round(chart!.x + chart!.width * 0.3);
  await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: startX, y, button: "none", buttons: 0 });
  const came = await untilInThePage(
    page,
    () => document.querySelector('[data-testid="timeline-line-handle"]') !== null,
    null,
    WAIT_MS,
  );
  expect(came, "the busy chart draws the orange line's handle").toBe(true);
  const handle = await inThePage(page, () => {
    const b = document.querySelector('[data-testid="timeline-line-handle"]')!.getBoundingClientRect();
    return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2), at: Number(document.querySelector('[data-testid="timeline-line"]')?.getAttribute("data-at")) };
  });
  await session.send("Input.dispatchMouseEvent", { type: "mousePressed", x: handle.x, y: handle.y, button: "left", buttons: 1, clickCount: 1 });
  const endX = Math.round(chart!.x + chart!.width * 0.7);
  for (let step = 1; step <= 100; step++) {
    await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: Math.round(handle.x + ((endX - handle.x) * step) / 100), y: handle.y, button: "left", buttons: 1 });
  }
  await session.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: endX, y: handle.y, button: "left", buttons: 0, clickCount: 1 });
  const put = await untilInThePage(
    page,
    (was: number) => {
      const l = document.querySelector('[data-testid="timeline-line"]');
      return l?.getAttribute("data-put") === "true" && Number(l.getAttribute("data-at")) > was;
    },
    handle.at,
    WAIT_MS,
  );
  expect(put, "the drag put the line later than where it was taken").toBe(true);
});
