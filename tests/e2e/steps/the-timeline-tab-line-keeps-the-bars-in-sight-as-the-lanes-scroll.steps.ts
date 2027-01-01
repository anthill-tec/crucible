// Steps for the orange line's feature
// (the-timeline-tab-line-is-dragged-onto-a-tick-its-row-in-step.feature): the
// bars that stay in sight while the lanes scroll between them, the line's
// handle on the axis, and the label that begins no line with a separator.
//
// Reuses seeding.steps.ts ("a project named … is registered"),
// pane-scroll.steps.ts ("the viewport is …"), agent-card-cuts-no-word.steps.ts
// ("the page draws its mono font with …"),
// the-timeline-tab-scrolls-zooms-and-fits-with-its-labels-pinned.steps.ts (the
// records the timeline draws, the Timeline's address) and the busy release's
// steps (its records).
//
// The five parts that stay in sight (the approved whole screen, Room from top
// to bottom), by `data-testid`:
//   the scope bar      timeline-scope-chip, timeline-summary, timeline-zoom-out,
//                      timeline-zoom-in, timeline-fit;
//   the switches       timeline-switch;
//   the axis           the words of each timeline-axis-tick within the chart;
//   the line's row     timeline-line-row;
//   the slider         timeline-strip.
// The lanes' room is the nearest box round the lanes that scrolls them
// (`overflow-y` auto or scroll) and holds no axis tick. A part is in sight
// when its box is whole within the window and within every box round it that
// clips. Everything is read off the page as the browser lays it out, in CSS
// pixels.
import { expect, type Page } from "@playwright/test";
import { Step } from "./world.ts";
import { overlap, viewOf, type Box } from "./timeline-tab-page.ts";
import { MINUTE, T } from "../../helpers/timeline-tab-records.ts";

const WAIT_MS = 30_000;
/** How far a box may stand past another and still be within it, in pixels. */
const STILL = 0.5;
/** How far a part that stays put may seem to move, in pixels. */
const PUT = 1;
const FIVE_MINUTES = 5 * MINUTE;

interface Part {
  part: string;
  id: string;
  box: Box;
  clip: Box;
}

interface Layout {
  parts: Part[];
  room: { box: Box; clip: Box; clientHeight: number; scrollHeight: number; scrollTop: number; scrollBarPx: number } | null;
  lanes: Array<{ lane: string; box: Box; clip: Box }>;
  labels: Array<{ lane: string; box: Box }>;
  handle: { box: Box; clip: Box } | null;
  axisWords: Box[];
  laneWords: Box[];
  view: { since: number; until: number; box: Box };
}

/** The page's layout, read in the page. Self-contained. */
function readLayout(): Layout {
  const boxOf = (r: DOMRect | { left: number; right: number; top: number; bottom: number }): Box => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
  const clipOf = (el: Element): Box => {
    let clip: Box = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    for (let a = el.parentElement; a !== null && a !== document.documentElement; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (s.overflowX === "visible" && s.overflowY === "visible") continue;
      const b = a.getBoundingClientRect();
      clip = { left: Math.max(clip.left, b.left), top: Math.max(clip.top, b.top), right: Math.min(clip.right, b.right), bottom: Math.min(clip.bottom, b.bottom) };
    }
    return clip;
  };
  const textBoxesIn = (el: Element): Box[] => {
    const out: Box[] = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if ((node.textContent ?? "").trim() === "") continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const r of Array.from(range.getClientRects())) if (r.width > 0 && r.height > 0) out.push(boxOf(r));
    }
    return out;
  };
  const cut = (b: Box, c: Box): Box | null => {
    const x: Box = { left: Math.max(b.left, c.left), right: Math.min(b.right, c.right), top: Math.max(b.top, c.top), bottom: Math.min(b.bottom, c.bottom) };
    return x.right > x.left && x.bottom > x.top ? x : null;
  };
  const q = (testid: string): Element[] => Array.from(document.querySelectorAll(`[data-testid="${testid}"]`));
  const viewEl = q("timeline-view")[0]!;
  const viewBox = boxOf(viewEl.getBoundingClientRect());
  const parts: Part[] = [];
  const add = (part: string, el: Element, id: string): void => {
    parts.push({ part, id, box: boxOf(el.getBoundingClientRect()), clip: clipOf(el) });
  };
  for (const testid of ["timeline-scope-chip", "timeline-summary", "timeline-zoom-out", "timeline-zoom-in", "timeline-fit"]) {
    q(testid).forEach((el, i) => add("the scope bar", el, `${testid}#${i}`));
  }
  q("timeline-switch").forEach((el) => add("the switches", el, `timeline-switch:${el.getAttribute("data-switch") ?? ""}`));
  const axisWords: Box[] = [];
  for (const tick of q("timeline-axis-tick")) {
    const b = tick.getBoundingClientRect();
    const middle = (b.left + b.right) / 2;
    if (middle < viewBox.left || middle > viewBox.right) continue;
    const clip = clipOf(tick);
    // Each word by its place within its tick: a day and a clock of the same
    // width share a left, and each is compared with itself.
    for (const [i, w] of textBoxesIn(tick).entries()) {
      parts.push({ part: "the axis", id: `timeline-axis-tick@${tick.getAttribute("data-at") ?? ""}#${String(i)}`, box: w, clip });
      axisWords.push(w);
    }
  }
  q("timeline-line-row").forEach((el) => add("the line's row", el, "timeline-line-row"));
  q("timeline-strip").forEach((el) => add("the slider", el, "timeline-strip"));

  const laneEls = q("timeline-lane");
  let room: Layout["room"] = null;
  for (let a = laneEls[0]?.parentElement ?? null; a !== null && a !== document.documentElement; a = a.parentElement) {
    const s = getComputedStyle(a);
    if (s.overflowY !== "auto" && s.overflowY !== "scroll") continue;
    if (a.querySelector('[data-testid="timeline-axis-tick"]') !== null) break;
    const h = a as HTMLElement;
    room = {
      box: boxOf(h.getBoundingClientRect()),
      clip: clipOf(h),
      clientHeight: h.clientHeight,
      scrollHeight: h.scrollHeight,
      scrollTop: h.scrollTop,
      scrollBarPx: h.offsetWidth - h.clientWidth,
    };
    break;
  }
  const lanes = laneEls.map((el) => ({ lane: el.getAttribute("data-lane") ?? "", box: boxOf(el.getBoundingClientRect()), clip: clipOf(el) }));
  const labels = q("timeline-lane-label").map((el) => ({ lane: el.getAttribute("data-lane") ?? "", box: boxOf(el.getBoundingClientRect()) }));
  const laneWords: Box[] = [];
  for (const el of laneEls) {
    const clip = clipOf(el);
    for (const w of textBoxesIn(el)) {
      const seen = cut(w, clip);
      if (seen !== null) laneWords.push(seen);
    }
  }
  const handleEl = q("timeline-line-handle")[0];
  const handle = handleEl === undefined ? null : { box: boxOf(handleEl.getBoundingClientRect()), clip: clipOf(handleEl) };
  return {
    parts,
    room,
    lanes,
    labels,
    handle,
    axisWords,
    laneWords,
    view: { since: Number(viewEl.getAttribute("data-since")), until: Number(viewEl.getAttribute("data-until")), box: viewBox },
  };
}

async function layoutOf(page: Page): Promise<Layout> {
  await expect(page.getByTestId("timeline-view")).toBeVisible();
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  return page.evaluate(readLayout);
}

function within(inner: Box, outer: Box): boolean {
  return inner.left >= outer.left - STILL && inner.right <= outer.right + STILL && inner.top >= outer.top - STILL && inner.bottom <= outer.bottom + STILL;
}

const show = (b: Box | null | undefined): string => (b == null ? "none" : `[${b.left.toFixed(1)}, ${b.top.toFixed(1)} → ${b.right.toFixed(1)}, ${b.bottom.toFixed(1)}]`);

/** The part of the lanes in sight: the bottom of the lowest lane's visible part. */
function lanesInSightBottom(l: Layout): number {
  let bottom = -Infinity;
  for (const lane of l.lanes) {
    const top = Math.max(lane.box.top, lane.clip.top);
    const end = Math.min(lane.box.bottom, lane.clip.bottom);
    if (end > top) bottom = Math.max(bottom, end);
  }
  return bottom;
}

function room(l: Layout): NonNullable<Layout["room"]> {
  expect(l.room, "the lanes stand in a room of their own that scrolls them and holds no axis tick").not.toBeNull();
  return l.room!;
}

/** The room's part in sight: its box within the window and whatever clips it. */
function roomInSight(r: NonNullable<Layout["room"]>): Box {
  return { left: Math.max(r.box.left, r.clip.left), right: Math.min(r.box.right, r.clip.right), top: Math.max(r.box.top, r.clip.top), bottom: Math.min(r.box.bottom, r.clip.bottom) };
}

async function untilTrue(probe: () => Promise<boolean>, what: string): Promise<void> {
  await expect.poll(probe, { message: what, timeout: WAIT_MS }).toBe(true);
}

// ── the scope, the zoom ───────────────────────────────────────────────────

Step("I fit the timeline's view to the {word} {string}", async ({ page, $testInfo }, kind: string, value: string) => {
  // Two scopes, two windows, five zooms and the keyboard's walk, the busy release's among them.
  $testInfo.setTimeout(Math.max($testInfo.timeout, 240_000));
  const chip = page.locator(`[data-testid="timeline-scope-chip"][data-scope-kind="${kind}"]`);
  await expect(chip).toBeVisible();
  await chip.click();
  const option = page.locator(`[data-testid="timeline-scope-option"][data-scope-kind="${kind}"][data-value="${value}"]`);
  await expect(option).toHaveCount(1);
  await option.click();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("timeline-lane").first()).toBeVisible({ timeout: WAIT_MS });
  await page.mouse.move(2, 2);
});

Step("I zoom the timeline's view in to five minutes", async ({ page }) => {
  const zoomIn = page.getByTestId("timeline-zoom-in");
  for (let i = 0; i < 40 && (await zoomIn.getAttribute("aria-disabled")) !== "true"; i++) {
    const was = await viewOf(page);
    await zoomIn.click();
    await untilTrue(
      async () => {
        const v = await viewOf(page);
        return v.until - v.since < was.until - was.since;
      },
      "each + shows less time",
    );
  }
  const v = await viewOf(page);
  expect(v.until - v.since, "zoomed in as far as it goes: five minutes").toBe(FIVE_MINUTES);
  await page.mouse.move(2, 2);
});

/** Whether every lane drawn draws a session of its own, as a lane does close in. */
function everyLaneDrawsItsSessions(): boolean {
  const lanes = Array.from(document.querySelectorAll('[data-testid="timeline-lane"]'));
  return lanes.length > 0 && lanes.every((l) => l.querySelector('[data-testid="timeline-session"]') !== null);
}

// Far out, a lane of CR shapes holds no mark the keyboard walks to yet: the
// walk is taken at the first zoom where every lane draws its sessions.
Step("I zoom the timeline's view in until every lane draws its sessions", async ({ page }) => {
  const zoomIn = page.getByTestId("timeline-zoom-in");
  let drawn = await page.evaluate(everyLaneDrawsItsSessions);
  for (let i = 0; i < 40 && !drawn && (await zoomIn.getAttribute("aria-disabled")) !== "true"; i++) {
    const was = await viewOf(page);
    await zoomIn.click();
    await untilTrue(
      async () => {
        const v = await viewOf(page);
        return v.until - v.since < was.until - was.since;
      },
      "each + shows less time",
    );
    try {
      await expect.poll(() => page.evaluate(everyLaneDrawsItsSessions), { timeout: 2_000 }).toBe(true);
      drawn = true;
    } catch {
      // not at this zoom: one more +
      drawn = false;
    }
  }
  expect(drawn, "a zoom where every lane draws its sessions").toBe(true);
  await page.mouse.move(2, 2);
});

// ── the five parts in sight ───────────────────────────────────────────────

Step("the scope bar, the switches, the axis, the orange line's row and the slider are whole within the window", async ({ page, world }) => {
  const l = await layoutOf(page);
  for (const part of ["the scope bar", "the switches", "the axis", "the line's row", "the slider"]) {
    expect(l.parts.filter((p) => p.part === part).length, `the pane draws ${part}`).toBeGreaterThan(0);
  }
  expect(l.parts.filter((p) => p.part === "the scope bar" && p.id.startsWith("timeline-scope-chip")).length, "the CR, wave and release chips").toBeGreaterThanOrEqual(3);
  expect(l.parts.filter((p) => p.part === "the axis").length, "the axis says at least two times").toBeGreaterThanOrEqual(2);
  for (const p of l.parts) {
    const seen = p.box.right > p.box.left && p.box.bottom > p.box.top;
    expect.soft(seen && within(p.box, p.clip), `${p.part}: ${p.id} ${show(p.box)} is whole in sight, within ${show(p.clip)} (window ${page.viewportSize()?.width}x${page.viewportSize()?.height})`).toBe(true);
  }
  world.barsBefore = l.parts;
});

Step(
  "with the orange line over the middle of the chart, its handle stands between the lanes and the axis's words, touching no clock time and no lane's word",
  async ({ page }) => {
    let l = await layoutOf(page);
    const top = Math.max(l.view.box.top, l.room === null ? 0 : roomInSight(l.room).top);
    const bottom = Math.min(l.view.box.bottom, l.room === null ? page.viewportSize()!.height : roomInSight(l.room).bottom);
    const x = (l.view.box.left + l.view.box.right) / 2;
    await page.mouse.move(x, top + Math.min(40, (bottom - top) / 4));
    await expect.poll(async () => (await layoutOf(page)).handle !== null, { message: "the line over the chart has its handle" }).toBe(true);
    l = await layoutOf(page);
    const h = l.handle!.box;
    expect(h.right > h.left && h.bottom > h.top && within(h, l.handle!.clip), `the handle ${show(h)} is whole in sight within ${show(l.handle!.clip)}`).toBe(true);
    for (const w of l.axisWords) expect.soft(overlap(h, w), `the handle ${show(h)} touches no clock time ${show(w)}`).toBe(false);
    for (const w of l.laneWords) expect.soft(overlap(h, w), `the handle ${show(h)} touches no lane's word ${show(w)}`).toBe(false);
    const wordsTop = Math.min(...l.axisWords.map((w) => w.top));
    expect.soft(h.bottom, `the handle ${show(h)} stands above the axis's words, from ${wordsTop.toFixed(1)}`).toBeLessThanOrEqual(wordsTop + STILL);
    const lanesEnd = lanesInSightBottom(l);
    expect.soft((h.top + h.bottom) / 2, `the handle ${show(h)} stands below the lanes in sight, which end at ${lanesEnd.toFixed(1)}`).toBeGreaterThanOrEqual(lanesEnd - STILL);
    await page.mouse.move(2, 2);
  },
);

// ── the lanes scroll between them ─────────────────────────────────────────

Step("the lanes are taller than their room, which is at least {int} pixels high", async ({ page }, least: number) => {
  const r = room(await layoutOf(page));
  expect(r.clientHeight, "the lanes keep their room").toBeGreaterThanOrEqual(least);
  expect(r.scrollHeight, `the lanes, ${r.scrollHeight} px, are taller than their room, ${r.clientHeight} px`).toBeGreaterThan(r.clientHeight + 1);
});

Step("I turn the wheel down over the lane labels", async ({ page, world }) => {
  const l = await layoutOf(page);
  const r = room(l);
  const sight = roomInSight(r);
  const label = l.labels.find((b) => b.box.top >= sight.top && b.box.bottom <= sight.bottom);
  expect(label, "a lane's label stands in sight").toBeDefined();
  world.wheelBefore = l;
  await page.mouse.move((label!.box.left + label!.box.right) / 2, (label!.box.top + label!.box.bottom) / 2);
  await page.mouse.wheel(0, 200);
  await untilTrue(async () => room(await layoutOf(page)).scrollTop > r.scrollTop, "the wheel over the labels scrolls the lanes");
});

Step("the lanes have scrolled down, their labels with them, the view shows the same time, and the bars have not moved", async ({ page, world }) => {
  const before = world.wheelBefore as Layout;
  const after = await layoutOf(page);
  const by = room(after).scrollTop - room(before).scrollTop;
  expect(by, "the lanes' room scrolled down").toBeGreaterThan(0);
  for (const lane of before.lanes) {
    const now = after.lanes.find((x) => x.lane === lane.lane);
    expect(now, `${lane.lane} is still drawn`).toBeDefined();
    expect(Math.abs(lane.box.top - now!.box.top - by), `${lane.lane} moved up by as much as the room scrolled`).toBeLessThanOrEqual(PUT);
  }
  for (const label of before.labels) {
    const now = after.labels.find((x) => x.lane === label.lane);
    expect(now, `${label.lane}'s label is still drawn`).toBeDefined();
    expect(Math.abs(label.box.top - now!.box.top - by), `${label.lane}'s label moved with its lane`).toBeLessThanOrEqual(PUT);
  }
  expect({ since: after.view.since, until: after.view.until }, "the wheel over the labels moves no time").toEqual({ since: before.view.since, until: before.view.until });
  for (const p of before.parts) {
    const now = after.parts.find((x) => x.id === p.id && Math.abs(x.box.left - p.box.left) <= PUT);
    expect.soft(now !== undefined && Math.abs(now.box.top - p.box.top) <= PUT, `${p.part}: ${p.id} stayed where it stood, ${show(p.box)}`).toBe(true);
  }
});

Step("I turn the wheel down over the chart, among the lanes", async ({ page, world }) => {
  const l = await layoutOf(page);
  const sight = roomInSight(room(l));
  world.wheelBefore = l;
  await page.mouse.move((l.view.box.left + l.view.box.right) / 2, (Math.max(sight.top, l.view.box.top) + sight.bottom) / 2);
  await page.mouse.wheel(0, 300);
  await untilTrue(async () => (await layoutOf(page)).view.since !== l.view.since, "the wheel over the chart moves the view");
});

Step("the view shows later time at the zoom it had, and the lanes have not scrolled", async ({ page, world }) => {
  const before = world.wheelBefore as Layout;
  const after = await layoutOf(page);
  expect(after.view.since, "later time").toBeGreaterThan(before.view.since);
  expect(after.view.until - after.view.since, "at the zoom it had").toBe(before.view.until - before.view.since);
  expect(room(after).scrollTop, "the wheel over the chart scrolls no lane").toBe(room(before).scrollTop);
});

// The suite's headless Chromium runs with Playwright's default
// --hide-scrollbars, so a click on a scroll bar scrolls nothing there, on any
// page. The step checks the room keeps its bar's room and has more lanes than
// it shows, then scrolls it back by its own scrollTop, as the bar would.
Step("I scroll the lanes back to their top with their scroll bar", async ({ page }) => {
  const r = room(await layoutOf(page));
  expect(r.scrollBarPx, "the lanes' room shows its scroll bar").toBeGreaterThan(0);
  expect(r.scrollHeight, "the lanes are taller than their room, so the bar has something to scroll").toBeGreaterThan(r.clientHeight);
  await page.evaluate(() => {
    const lane = document.querySelector('[data-testid="timeline-lane"]');
    for (let a = lane?.parentElement ?? null; a !== null; a = a.parentElement) {
      const s = getComputedStyle(a);
      if ((s.overflowY === "auto" || s.overflowY === "scroll") && a.querySelector('[data-testid="timeline-axis-tick"]') === null) {
        a.scrollTop = 0;
        return;
      }
    }
  });
  expect(room(await layoutOf(page)).scrollTop, "the scroll bar brought the lanes back to their top").toBe(0);
  await page.mouse.move(2, 2);
});

// ── a mark the keyboard focuses comes into sight ──────────────────────────

interface Focused {
  lane: string | null;
  box: Box;
  clip: Box;
}

function readFocused(): Focused | null {
  const el = document.activeElement;
  if (el === null || el.closest('[data-testid="timeline-lane"]') === null) return null;
  const b = el.getBoundingClientRect();
  let clip = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
  for (let a = el.parentElement; a !== null && a !== document.documentElement; a = a.parentElement) {
    const s = getComputedStyle(a);
    if (s.overflowX === "visible" && s.overflowY === "visible") continue;
    const c = a.getBoundingClientRect();
    clip = { left: Math.max(clip.left, c.left), top: Math.max(clip.top, c.top), right: Math.min(clip.right, c.right), bottom: Math.min(clip.bottom, c.bottom) };
  }
  return { lane: el.closest('[data-testid="timeline-lane"]')?.getAttribute("data-lane") ?? null, box: { left: b.left, right: b.right, top: b.top, bottom: b.bottom }, clip };
}

Step("I walk the marks by keyboard down to the lowest lane", async ({ page, world }) => {
  const l = await layoutOf(page);
  const sight = roomInSight(room(l));
  world.lanesOutOfSight = l.lanes.filter((lane) => lane.box.top >= sight.bottom - STILL).map((lane) => lane.lane);
  expect((world.lanesOutOfSight as string[]).length, "some lanes stand below the room, out of sight").toBeGreaterThan(0);
  await page.evaluate(() => {
    const view = document.querySelector('[data-testid="timeline-view"]');
    const stop = view === null ? undefined : [view, ...Array.from(view.querySelectorAll<HTMLElement>("*"))].find((el) => (el as HTMLElement).tabIndex >= 0);
    (stop as HTMLElement | undefined)?.focus();
  });
  expect(await page.evaluate(readFocused), "the chart's stop is one of its marks").not.toBeNull();
  let lane = (await page.evaluate(readFocused))?.lane;
  for (let i = 0; i < 80; i++) {
    await page.keyboard.press("ArrowDown");
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const now = (await page.evaluate(readFocused))?.lane;
    if (now === lane) break;
    lane = now;
  }
  world.focusedAtBottom = await page.evaluate(readFocused);
  world.layoutAtBottom = await layoutOf(page);
});

Step("the mark that has the focus, on a lane that stood out of sight, is whole in the lanes' room, above the axis", async ({ world }) => {
  const f = world.focusedAtBottom as Focused | null;
  const l = world.layoutAtBottom as Layout;
  expect(f, "a mark has the focus").not.toBeNull();
  expect(world.lanesOutOfSight as string[], `the keyboard reached ${f!.lane}, a lane that stood out of sight`).toContain(f!.lane);
  const sight = roomInSight(room(l));
  const whole = f!.box.top >= sight.top - STILL && f!.box.bottom <= sight.bottom + STILL;
  expect(whole, `the mark ${show(f!.box)} stands whole, top to bottom, in the lanes' room in sight ${show(sight)}`).toBe(true);
  const wordsTop = Math.min(...l.axisWords.map((w) => w.top));
  expect(f!.box.bottom, "the mark stands above the axis, not under it").toBeLessThanOrEqual(wordsTop + STILL);
  if (l.handle !== null) expect(overlap(f!.box, l.handle.box), "the line's handle covers no part of the mark").toBe(false);
});

// ── a window too low for the lanes' least room ────────────────────────────

Step("the lanes keep a room at least {int} pixels high, and the pane scrolls as a whole to bring the row and the slider into the window", async ({ page }, least: number) => {
  const r = room(await layoutOf(page));
  expect(r.clientHeight, "the lanes keep their least room").toBeGreaterThanOrEqual(least);
  const scrolled = await page.evaluate(() => {
    const pane = document.querySelector('[data-testid="timeline-pane"]');
    for (let a = pane?.parentElement ?? null; a !== null; a = a.parentElement) {
      const s = getComputedStyle(a);
      const h = a as HTMLElement;
      if ((s.overflowY === "auto" || s.overflowY === "scroll" || a === document.scrollingElement) && h.scrollHeight > h.clientHeight + 1) {
        h.scrollTop = h.scrollHeight;
        return true;
      }
    }
    return false;
  });
  expect(scrolled, "a box round the pane scrolls it as a whole").toBe(true);
  const l = await layoutOf(page);
  for (const p of l.parts.filter((x) => x.part === "the line's row" || x.part === "the slider")) {
    expect.soft(within(p.box, p.clip), `${p.part} ${show(p.box)} is whole in sight, within ${show(p.clip)}, the pane scrolled to its foot`).toBe(true);
  }
});

// ── the label begins no line with a separator ─────────────────────────────

/** The board's own time zone, as its health read gives it to the page. */
async function boardZone(page: Page): Promise<string> {
  const res = await page.request.get("/api/v2/health");
  const body = (await res.json()) as { timeZone?: unknown };
  expect(typeof body.timeZone, "the board's health read gives its time zone").toBe("string");
  return body.timeZone as string;
}

Step("I put the orange line {int} minutes into the records' day by its row", async ({ page }, minutes: number) => {
  const zone = await boardZone(page);
  const at = T + minutes * MINUTE;
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(at)
      .map((x) => [x.type, x.value]),
  );
  for (const [unit, value] of [
    ["hour", p.hour!],
    ["minute", p.minute!],
  ] as const) {
    const input = page.getByTestId(`timeline-line-${unit}`);
    await input.fill(value);
    await input.press("Enter");
  }
  await page.mouse.move(2, 2);
  await expect
    .poll(async () => page.getByTestId("timeline-line").evaluate((l) => Number(l.getAttribute("data-at"))), { message: "the row puts the line at its moment" })
    .toBe(at);
});

interface LabelLine {
  top: number;
  text: string;
}

/** The label's lines as the browser broke them, each with its text in reading order. Self-contained. */
function readLabelLines(): LabelLine[] {
  const label = document.querySelector('[data-testid="timeline-line-label"]');
  if (label === null) return [];
  const chars: Array<{ top: number; left: number; ch: string }> = [];
  const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = node.textContent ?? "";
    for (let i = 0; i < text.length; i++) {
      const range = document.createRange();
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const r = Array.from(range.getClientRects()).find((x) => x.width > 0 && x.height > 0);
      if (r !== undefined) chars.push({ top: r.top + r.height / 2, left: r.left, ch: text[i]! });
    }
  }
  const lines: Array<{ top: number; chars: typeof chars }> = [];
  for (const c of chars) {
    const line = lines.find((l) => Math.abs(l.top - c.top) < 4);
    if (line === undefined) lines.push({ top: c.top, chars: [c] });
    else line.chars.push(c);
  }
  return lines
    .sort((a, b) => a.top - b.top)
    .map((l) => ({ top: l.top, text: l.chars.sort((a, b) => a.left - b.left).map((c) => c.ch).join("") }));
}

Step("the orange line's label, on more than one line, begins none of its lines with a separator", async ({ page }) => {
  await expect(page.getByTestId("timeline-line-label")).toBeVisible();
  const lines = await page.evaluate(readLabelLines);
  expect(lines.length, `the label wraps: ${JSON.stringify(lines.map((l) => l.text))}`).toBeGreaterThan(1);
  for (const l of lines) {
    expect.soft(/^[·,]/.test(l.text.trimStart()), `the label's line ${JSON.stringify(l.text)} begins with no separator`).toBe(false);
  }
});
