// Steps for the-timeline-tab-is-pulled-dragged-and-zoomed-by-hand.feature.
//
// Reuses seeding.steps.ts ("a project named … is registered"),
// pane-scroll.steps.ts ("the viewport is …"),
// the-timeline-tab-scrolls-zooms-and-fits-with-its-labels-pinned.steps.ts (the
// default records' answers, the Timeline's address, the fits, and the view
// fitted to the CR in progress),
// the-timeline-tab-draws-a-cr-as-its-drawing-does.steps.ts (fit lit, and no
// longer lit) and
// the-timeline-tab-draws-a-release-far-out-and-a-run-close-in.steps.ts (the
// release of four CRs weeks apart, and the zoom in as far as it goes).
//
// Every pull, drag and wheel turn is the browser's own input, through
// Playwright's mouse and keyboard. `timeline-view`'s box spans exactly the
// stretch its `data-since`/`data-until` name, so p pixels of it stand for
// p / box.width × (until − since); the strip's days stand at their own
// instants on it, so its scale is read off two of them.
import { expect, type Page } from "@playwright/test";
import { Step } from "./world.ts";
import { viewOf } from "./timeline-tab-page.ts";
import { DAY } from "../../helpers/timeline-tab-records.ts";

/** How far, in pixels, a movement may land from where it was aimed. */
const SLACK = 3;

type Shown = Awaited<ReturnType<typeof viewOf>>;

const span = (v: { since: number; until: number }): number => v.until - v.since;
const middle = (v: { since: number; until: number }): number => (v.since + v.until) / 2;

/** Where the mouse is held on the chart: its middle, on its lanes. */
async function holdPoint(page: Page): Promise<{ x: number; y: number }> {
  const box = await page.getByTestId("timeline-view").boundingBox();
  expect(box, "the chart has a box").not.toBeNull();
  return {
    x: box!.x + box!.width / 2,
    y: box!.y + Math.min(box!.height / 2, 200),
  };
}

async function pull(page: Page, from: { x: number; y: number }, dx: number): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y, { steps: 12 });
  await page.mouse.up();
}

async function untilMoved(page: Page, from: Shown, what: string): Promise<Shown> {
  await expect
    .poll(
      async () => {
        const v = await viewOf(page);
        return v.since !== from.since || v.until !== from.until;
      },
      { message: what },
    )
    .toBe(true);
  return viewOf(page);
}

// ── pulling ─────────────────────────────────────────────────────────────────

Step("I pull the chart {int} pixels to the {word} with the mouse held", async ({ page, world }, pixels: number, side: string) => {
  expect(["left", "right"]).toContain(side);
  const before = await viewOf(page);
  world.before = before;
  await pull(page, await holdPoint(page), side === "left" ? -pixels : pixels);
  world.after = await untilMoved(page, before, `pulling the chart ${side} moves the view`);
});

Step("I pull the chart {int} pixels to the left from a CR's name with the mouse held", async ({ page, world }, pixels: number) => {
  const name = page.locator('[data-testid="timeline-cr-name"][data-cr="CR-Q"]');
  await expect(name, "CR-Q is named above its work").toHaveCount(1);
  const box = await name.boundingBox();
  expect(box, "CR-Q's name has a box").not.toBeNull();
  const before = await viewOf(page);
  world.before = before;
  await pull(page, { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }, -pixels);
  world.after = await untilMoved(page, before, "a pull begun on a CR's name moves the view");
});

async function expectShiftedBy(world: Record<string, unknown>, direction: "earlier" | "later", pixels: number, scale: (v: Shown) => number): Promise<void> {
  const before = world.before as Shown;
  const after = world.after as Shown;
  expect(span(after), "the zoom is kept").toBe(span(before));
  const shift = after.since - before.since;
  const perPixel = scale(before);
  expect(direction === "earlier" ? shift < 0 : shift > 0, `the view shows ${direction} time`).toBe(true);
  expect(Math.abs(Math.abs(shift) - pixels * perPixel), `it moved by as much time as ${String(pixels)} pixels stand for`).toBeLessThanOrEqual(SLACK * perPixel);
}

Step("the view shows {word} time, by as much as {int} pixels of it stand for, at the zoom it had", async ({ world }, direction: string, pixels: number) => {
  expect(["earlier", "later"]).toContain(direction);
  await expectShiftedBy(world, direction as "earlier" | "later", pixels, (v) => span(v) / v.width);
});

Step("I press fit", async ({ page }) => {
  const fit = page.getByTestId("timeline-fit");
  await expect(fit).toBeVisible();
  await fit.click();
  await expect(fit).toHaveAttribute("aria-pressed", "true");
});

Step("the view is still on the release, and no CR was opened", async ({ page, world }) => {
  await expect(page.locator('[data-testid="timeline-scope-chip"][data-scope-kind="release"]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('[data-testid="timeline-scope-chip"][data-scope-kind="cr"]')).toHaveAttribute("aria-pressed", "false");
  const v = await viewOf(page);
  expect(span(v), "no fit to a CR narrowed the view").toBe(span(world.before as Shown));
  await expect(
    page.locator('[data-testid="timeline-lane"][data-lane^="role:"] [data-testid="timeline-session"]'),
    "no CR parted into its sessions",
  ).toHaveCount(0);
});

// ── the wheel ───────────────────────────────────────────────────────────────

// A plain turn of the wheel (no Ctrl): down (deltaY > 0) goes later, up goes back.
Step("I turn the wheel {word} over the chart", async ({ page, world }, way: string) => {
  expect(["down", "up"], "the wheel turns down or up").toContain(way);
  const before = await viewOf(page);
  world.before = before;
  const at = await holdPoint(page);
  await page.mouse.move(at.x, at.y);
  await page.mouse.wheel(0, way === "down" ? 300 : -300);
  world.after = await untilMoved(page, before, `the wheel turned ${way} over the chart moves the view`);
});

Step("the wheel has moved the view to {word} time, at the zoom it had", async ({ world }, which: string) => {
  const before = world.before as Shown;
  const after = world.after as Shown;
  expect(["later", "earlier"]).toContain(which);
  if (which === "later") expect(after.since, "the wheel turned down shows later time").toBeGreaterThan(before.since);
  else expect(after.since, "the wheel turned up shows earlier time").toBeLessThan(before.since);
  expect(span(after), "the zoom is kept").toBe(span(before));
});

// ── zoom ────────────────────────────────────────────────────────────────────

for (const [sign, testid] of [
  ["+", "timeline-zoom-in"],
  ["−", "timeline-zoom-out"],
] as const) {
  Step(`I press ${sign}`, async ({ page, world }) => {
    const before = await viewOf(page);
    world.before = before;
    await page.getByTestId(testid).click();
    world.after = await untilMoved(page, before, `${sign} zooms the view`);
  });
}

Step("the view shows {word} time about the same middle", async ({ world }, which: string) => {
  expect(["less", "more"]).toContain(which);
  const before = world.before as Shown;
  const after = world.after as Shown;
  expect(which === "less" ? span(after) < span(before) : span(after) > span(before), `the view shows ${which} time`).toBe(true);
  const perPixel = span(after) / after.width;
  expect(Math.abs(middle(after) - middle(before)), "the zoom keeps the view's middle").toBeLessThanOrEqual(SLACK * perPixel);
});

for (const [toward, deltaY] of [
  ["away from", -200],
  ["toward", 200],
] as const) {
  Step(`I turn the wheel ${toward} me with Ctrl held, a quarter of the way across the view`, async ({ page, world }) => {
    const before = await viewOf(page);
    const box = await page.getByTestId("timeline-view").boundingBox();
    expect(box).not.toBeNull();
    const x = box!.x + box!.width / 4;
    const y = box!.y + Math.min(box!.height / 2, 200);
    world.before = before;
    world.cursorX = x;
    world.cursorAt = before.since + ((x - before.x) / before.width) * span(before);
    await page.mouse.move(x, y);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, deltaY);
    await page.keyboard.up("Control");
    world.after = await untilMoved(page, before, "Ctrl with the wheel zooms the view");
  });
}

Step("the view shows {word} time, and the time under the cursor is still under it", async ({ world }, which: string) => {
  expect(["less", "more"]).toContain(which);
  const before = world.before as Shown;
  const after = world.after as Shown;
  expect(which === "less" ? span(after) < span(before) : span(after) > span(before), `the view shows ${which} time`).toBe(true);
  const x = world.cursorX as number;
  const under = after.since + ((x - after.x) / after.width) * span(after);
  const perPixel = span(after) / after.width;
  expect(Math.abs(under - (world.cursorAt as number)), "the time under the cursor has not moved").toBeLessThanOrEqual(SLACK * perPixel);
  expect(Math.abs(middle(after) - middle(before)), "the zoom is not about the middle").toBeGreaterThan(SLACK * perPixel);
});

// ── the strip ───────────────────────────────────────────────────────────────

interface StripScale {
  /** The pixel where the strip's first day begins, and that day's first instant. */
  x0: number;
  t0: number;
  /** Pixels per millisecond. */
  perMs: number;
}

async function stripScale(page: Page): Promise<StripScale> {
  const days = await page.locator('[data-testid="timeline-strip"] [data-testid="timeline-strip-day"]').evaluateAll((els) =>
    els.map((el) => ({
      at: Number(el.getAttribute("data-at")),
      left: el.getBoundingClientRect().left,
    })),
  );
  expect(days.length, "the strip names its days").toBeGreaterThanOrEqual(2);
  expect(days[1]!.at - days[0]!.at, "a day apart").toBe(DAY);
  return {
    x0: days[0]!.left,
    t0: days[0]!.at,
    perMs: (days[1]!.left - days[0]!.left) / DAY,
  };
}

async function handleOf(page: Page): Promise<{
  since: number;
  until: number;
  left: number;
  right: number;
  y: number;
}> {
  const h = page.locator('[data-testid="timeline-strip"] [data-testid="timeline-strip-handle"]');
  await expect(h, "the strip has one handle").toHaveCount(1);
  return h.evaluate((el) => {
    const b = el.getBoundingClientRect();
    return {
      since: Number(el.getAttribute("data-since")),
      until: Number(el.getAttribute("data-until")),
      left: b.left,
      right: b.right,
      y: b.top + b.height / 2,
    };
  });
}

Step("the strip stands under the chart, its handle over the part of it the view shows", async ({ page }) => {
  await expect(page.getByTestId("timeline-strip"), "the Timeline shows one strip").toHaveCount(1);
  const chart = await page.getByTestId("timeline-view").boundingBox();
  const strip = await page.getByTestId("timeline-strip").boundingBox();
  expect(chart).not.toBeNull();
  expect(strip, "the Timeline shows its strip").not.toBeNull();
  expect(strip!.y, "the strip stands under the chart").toBeGreaterThanOrEqual(chart!.y + chart!.height - 1);
  const v = await viewOf(page);
  const s = await stripScale(page);
  const h = await handleOf(page);
  expect(s.perMs * span(v), "the part on show is wider than the least handle, so the handle is to scale").toBeGreaterThan(24);
  expect(Math.abs(h.left - (s.x0 + (v.since - s.t0) * s.perMs)), "the handle begins where the view does").toBeLessThanOrEqual(SLACK);
  expect(Math.abs(h.right - (s.x0 + (v.until - s.t0) * s.perMs)), "the handle ends where the view does").toBeLessThanOrEqual(SLACK);
});

Step("I drag the strip's handle {int} pixels to the {word}", async ({ page, world }, pixels: number, side: string) => {
  expect(["left", "right"]).toContain(side);
  const before = await viewOf(page);
  world.before = before;
  world.stripPerMs = (await stripScale(page)).perMs;
  const h = await handleOf(page);
  await pull(page, { x: (h.left + h.right) / 2, y: h.y }, side === "left" ? -pixels : pixels);
  world.after = await untilMoved(page, before, "dragging the strip's handle moves the view");
});

async function expectHandleFollows(page: Page): Promise<void> {
  const v = await viewOf(page);
  const h = await handleOf(page);
  expect({ since: h.since, until: h.until }, "the handle stands for the view").toEqual({ since: v.since, until: v.until });
}

Step(
  "the view shows earlier time, by as much as {int} pixels of the strip stand for, at the zoom it had, and the handle follows it",
  async ({ page, world }, pixels: number) => {
    await expectShiftedBy(world, "earlier", pixels, () => 1 / (world.stripPerMs as number));
    await expectHandleFollows(page);
  },
);

Step("the strip's handle is at least {int} pixels wide", async ({ page }, least: number) => {
  const v = await viewOf(page);
  const s = await stripScale(page);
  expect(s.perMs * span(v), "the part on show is narrower on the strip than the least handle").toBeLessThan(least);
  const h = await handleOf(page);
  expect(h.right - h.left, "the handle is never too small to take hold of").toBeGreaterThanOrEqual(least);
});

Step("the view shows later time, at the zoom it had, and the handle follows it", async ({ page, world }) => {
  const before = world.before as Shown;
  const after = world.after as Shown;
  expect(after.since, "the view shows later time").toBeGreaterThan(before.since);
  expect(span(after), "the zoom is kept").toBe(span(before));
  await expectHandleFollows(page);
});
