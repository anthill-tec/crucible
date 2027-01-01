// Steps for the-timeline-tab-card-stands-whole-beside-its-mark.feature, and the
// busy release's cards and walk in
// the-timeline-tab-holds-a-busy-release-without-a-long-task.feature.
//
// Reuses seeding.steps.ts ("a project named … is registered"),
// pane-scroll.steps.ts ("the viewport is …"), agent-card-cuts-no-word.steps.ts
// ("the page draws its mono font with …"),
// the-timeline-tab-scrolls-zooms-and-fits-with-its-labels-pinned.steps.ts (the
// Timeline's address, the fit to the CR in progress, CR-TLS-2 of release
// 0.7.0) and the-timeline-tab-holds-a-busy-release-without-a-long-task.steps.ts
// (the busy release, its watch).
//
// Everything is read off the page as the browser lays it out, in CSS pixels.
// What is read, by `data-testid` (the page suites' contract,
// tests/helpers/timeline-card.ts and tests/helpers/timeline-line.ts):
//   timeline-card          the card standing, one at a time;
//     timeline-card-head   its first line;
//     timeline-card-subject a message's subject;
//   timeline-line-label    the orange line's label (.app-tl-orange-head its
//                          first line, .app-tl-orange-body the rest);
//   timeline-line-handle   the line's handle: the keys put it (End, Home);
//   timeline-run, timeline-link (timeline-link-head), timeline-lane,
//   timeline-lane-label, timeline-cr-work; timeline-back on Runs.
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { Step, type World } from "./world.ts";
import { answerTimeline, fileQueue, inThePage, protocolSession, untilInThePage } from "./timeline-tab-page.ts";
import { DAY, HOUR, MINUTE, ORCH, ORCH_LANE, T, defaultExtents, defaultRecords, type EventRec, type GateRec, type Records } from "../../helpers/timeline-tab-records.ts";
import { linkMessage, linkRecords, linkScene, partiesOf } from "../../helpers/timeline-links-records.ts";

const RELEASE = "0.7.0";
const WAVE = "1";
const IN_PROGRESS = "CR-TLS-2";
const EARLIER = "CR-TLS-1";
const LONG_ID = 900;
const WAIT_MS = 30_000;
/** How far a box may stand off and still be where it stands, in pixels. */
const STILL = 0.5;

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

const inside = (r: Rect, w: number, h: number): boolean => r.x >= 0 && r.y >= 0 && r.right <= w && r.bottom <= h;
const crosses = (a: Rect, b: Rect): boolean => a.x < b.right && b.x < a.right && a.y < b.bottom && b.y < a.bottom;

async function settled(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

function longSubject(): string {
  return `${"A subject Sandesh delivered whole, ".repeat(40)}`.slice(0, 1000);
}

Step("its release holds the CR whose work moved between lanes, runs at its ends and a message of a thousand characters", async ({ page, request, world }) => {
  await cardScene(page, request, world, []);
});

/** The event alone on the orchestrator's lane, and the moment of the forty. */
const ALONE_ID = 8_000;
const FORTY_AT = T + 80 * MINUTE;

Step("its release holds the CR whose work moved between lanes, runs at its ends, an event alone and forty events at one moment", async ({ page, request, world }) => {
  const events: EventRec[] = [
    { id: ALONE_ID, type: "ruling", reporter: ORCH, lane: ORCH_LANE, at: T + 30 * MINUTE, cr: IN_PROGRESS, text: "the cap holds for FIX" },
    ...Array.from({ length: 40 }, (_, i): EventRec => ({
      id: ALONE_ID + 100 + i,
      type: i % 3 === 0 ? "note" : "ruling",
      reporter: ORCH,
      lane: ORCH_LANE,
      at: FORTY_AT,
      cr: IN_PROGRESS,
      text: `the ${String(i + 1)}th of forty at one moment`,
    })),
  ];
  await cardScene(page, request, world, events);
});

async function cardScene(page: Page, request: APIRequestContext, world: World, events: EventRec[]): Promise<void> {
  const key = world.projectKey as string;
  const p = partiesOf(key);
  const messages = [...linkScene(key), linkMessage(LONG_ID, 75 * MINUTE, p.genesis(), [p.us("to")], longSubject())];
  const records: Records = linkRecords(key, messages);
  records.runs.push(
    { id: "r-edge-left", agentId: "red-agent-s-red", kind: "test", at: T + 11 * MINUTE, outcome: "passed", lane: "role:RED", session: "s-red", cr: "CR-C", tier: "unit", total: 4, failed: 0, durationMs: 5_000 },
    { id: "r-edge-right", agentId: "verify-agent-s-verify", kind: "test", at: T + 163 * MINUTE, outcome: "failed", lane: "role:VERIFY", session: "s-verify", cr: "CR-C", tier: "unit", total: 9, failed: 1, durationMs: 5_000 },
    { id: "r-fix", agentId: "fix-agent-s-fix", kind: "test", at: T + 110 * MINUTE, outcome: "passed", lane: "role:FIX", session: "s-fix", cr: "CR-C", tier: "unit", total: 3, failed: 0, durationMs: 5_000 },
  );
  const named: Records = {
    ...records,
    sessions: records.sessions.map((s) => (s.cr === "CR-C" ? { ...s, cr: IN_PROGRESS } : s)),
    runs: records.runs.map((r) => (r.cr === "CR-C" ? { ...r, cr: IN_PROGRESS } : r)),
    events,
  };
  const extents = defaultExtents();
  const inProgress = extents["cr:CR-C"]!;
  world.timeline = await answerTimeline(page, named, {
    [`cr:${IN_PROGRESS}`]: inProgress,
    [`cr:${EARLIER}`]: extents["cr:CR-B"]!,
    [`release:${RELEASE}/wave:${WAVE}`]: { first: extents["cr:CR-B"]!.first, last: inProgress.last },
    [`release:${RELEASE}`]: { first: extents["release:1.1.0"]!.first, last: inProgress.last },
  });
  await fileQueue(request, key, RELEASE, WAVE, [
    [EARLIER, "the earlier work"],
    [IN_PROGRESS, "the work in progress"],
  ]);
}

/** Each element of `selector`, with its box, its id and the lane it stands on. */
async function boxes(page: Page, selector: string): Promise<Array<{ id: string; lane: string; box: Rect }>> {
  return page.$$eval(selector, (els) =>
    els.map((el) => {
      const b = el.getBoundingClientRect();
      return {
        id: el.getAttribute("data-run-id") ?? el.getAttribute("data-message") ?? el.getAttribute("data-cr") ?? "",
        lane: el.closest("[data-lane]")?.getAttribute("data-lane") ?? "",
        box: { x: b.x, y: b.y, width: b.width, height: b.height, right: b.right, bottom: b.bottom },
      };
    }),
  );
}

async function theCard(page: Page): Promise<Rect | null> {
  const found = await untilInThePage(page, () => document.querySelectorAll('[data-testid="timeline-card"]:not([hidden])').length === 1, null, 2_000);
  if (!found) return null;
  return page.evaluate(() => {
    const b = document.querySelector('[data-testid="timeline-card"]:not([hidden])')!.getBoundingClientRect();
    return { x: b.x, y: b.y, width: b.width, height: b.height, right: b.right, bottom: b.bottom };
  });
}

async function noCard(page: Page): Promise<void> {
  await page.mouse.move(2, 2);
  const gone = await untilInThePage(page, () => document.querySelectorAll('[data-testid="timeline-card"]:not([hidden])').length === 0, null, 2_000);
  expect(gone, "the card goes with the pointer").toBe(true);
}

async function pointAt(page: Page, r: Rect): Promise<void> {
  await page.mouse.move(Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2), { steps: 4 });
}

Step("the card of each run at the chart's left and right ends and on its top and lowest lanes stands whole within the window, off its mark", async ({ page }) => {
  await settled(page);
  const runs = await boxes(page, '[data-testid="timeline-run"]');
  expect(runs.length, "the runs are drawn").toBeGreaterThanOrEqual(4);
  const pick = [
    runs.reduce((a, b) => (b.box.x < a.box.x ? b : a)),
    runs.reduce((a, b) => (b.box.right > a.box.right ? b : a)),
    runs.reduce((a, b) => (b.box.y < a.box.y ? b : a)),
    runs.reduce((a, b) => (b.box.bottom > a.box.bottom ? b : a)),
  ];
  const { width, height } = page.viewportSize()!;
  for (const run of pick) {
    await pointAt(page, run.box);
    const card = await theCard(page);
    expect(card, `${run.id}'s card stands`).not.toBeNull();
    expect(inside(card!, width, height), `${run.id}'s card is whole within the window: ${JSON.stringify(card)}`).toBe(true);
    expect(crosses(card!, run.box), `${run.id}'s card stands off its mark`).toBe(false);
    await noCard(page);
  }
});

Step("the pointer moved from a run onto its card keeps the card, and its text can be selected", async ({ page }) => {
  const [run] = (await boxes(page, '[data-testid="timeline-run"]')).filter((r) => r.id === "r-red-1");
  expect(run, "RED's run").toBeDefined();
  await pointAt(page, run!.box);
  const card = await theCard(page);
  expect(card).not.toBeNull();
  await page.mouse.move(Math.round(card!.x + card!.width / 2), Math.round(card!.y + card!.height / 2), { steps: 12 });
  await page.waitForTimeout(500);
  expect(await theCard(page), "the card stays under the pointer").not.toBeNull();
  const head = await page.evaluate(() => {
    const b = document.querySelector('[data-testid="timeline-card"]:not([hidden]) [data-testid="timeline-card-head"]')?.getBoundingClientRect();
    return b === undefined ? null : { x: b.x, y: b.y, width: b.width, height: b.height };
  });
  expect(head, "the card's first line").not.toBeNull();
  await page.mouse.move(Math.round(head!.x + 2), Math.round(head!.y + head!.height / 2));
  await page.mouse.down();
  await page.mouse.move(Math.round(head!.x + head!.width - 2), Math.round(head!.y + head!.height / 2), { steps: 6 });
  await page.mouse.up();
  const selected = await page.evaluate(() => {
    const s = window.getSelection();
    const card = document.querySelector('[data-testid="timeline-card"]:not([hidden])');
    return { text: s?.toString() ?? "", within: s !== null && s.rangeCount > 0 && card !== null && card.contains(s.getRangeAt(0).commonAncestorContainer) };
  });
  expect(selected.text.length, "the card's text is selected").toBeGreaterThan(0);
  expect(selected.within, "and only the card's").toBe(true);
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await noCard(page);
});

Step("the thousand-character message's card stands whole within the window, its subject whole in it", async ({ page }) => {
  const head = await page.evaluate((id) => {
    const link = Array.from(document.querySelectorAll('[data-testid="timeline-link"]')).find((l) => (l.getAttribute("data-message") ?? "").endsWith(`:${id}`));
    const b = link?.querySelector('[data-testid="timeline-link-head"]')?.getBoundingClientRect();
    return b === undefined ? null : { x: b.x, y: b.y, width: b.width, height: b.height, right: b.right, bottom: b.bottom };
  }, LONG_ID);
  expect(head, "the long message's arrow head").not.toBeNull();
  await pointAt(page, head!);
  const card = await theCard(page);
  expect(card, "its card stands").not.toBeNull();
  const { width, height } = page.viewportSize()!;
  expect(inside(card!, width, height), `whole within the window: ${JSON.stringify(card)}`).toBe(true);
  const read = await page.evaluate(() => {
    const c = document.querySelector('[data-testid="timeline-card"]:not([hidden])')!;
    const subject = c.querySelector('[data-testid="timeline-card-subject"]');
    const scroller = [c, ...Array.from(c.querySelectorAll("*"))].find((el) => el.scrollHeight > el.clientHeight + 1);
    return {
      subject: subject?.textContent ?? null,
      overflowing: scroller !== undefined,
      scrolls: scroller === undefined ? true : ["auto", "scroll"].includes(getComputedStyle(scroller).overflowY),
    };
  });
  expect(read.subject).toBe(longSubject());
  expect(read.scrolls, "what overflows the card scrolls inside it").toBe(true);
  await noCard(page);
});

Step("each card has the look of the orange line's label", async ({ page }) => {
  const view = await page.getByTestId("timeline-view").boundingBox();
  expect(view).not.toBeNull();
  await page.mouse.move(Math.round(view!.x + view!.width * 0.45), Math.round(view!.y + 8));
  await expect(page.getByTestId("timeline-line-label")).toBeVisible();
  const look = (sel: { box: string; head: string; rest: string }) => {
    const box = document.querySelector(sel.box);
    const head = document.querySelector(sel.head);
    const rest = document.querySelector(sel.rest);
    if (box === null || head === null || rest === null) return null;
    const b = getComputedStyle(box);
    return {
      ground: b.backgroundColor,
      border: `${b.borderTopWidth} ${b.borderTopStyle} ${b.borderTopColor}`,
      first: getComputedStyle(head).color,
      rest: getComputedStyle(rest).color,
    };
  };
  const label = await page.evaluate(look, { box: '[data-testid="timeline-line-label"]', head: '[data-testid="timeline-line-label"] .app-tl-orange-head', rest: '[data-testid="timeline-line-label"] .app-tl-orange-body' });
  expect(label, "the label's parts").not.toBeNull();
  for (const id of ["r-red-1", "r-fix"]) {
    const [run] = (await boxes(page, '[data-testid="timeline-run"]')).filter((r) => r.id === id);
    await pointAt(page, run!.box);
    expect(await theCard(page)).not.toBeNull();
    const card = await page.evaluate(look, {
      box: '[data-testid="timeline-card"]:not([hidden])',
      head: '[data-testid="timeline-card"]:not([hidden]) [data-testid="timeline-card-head"]',
      rest: '[data-testid="timeline-card"]:not([hidden]) [data-testid="timeline-card-head"] ~ *',
    });
    expect(card, `${id}'s card's look`).toEqual(label);
    await noCard(page);
  }
});

async function handleBox(page: Page): Promise<Rect> {
  return page.getByTestId("timeline-line-handle").evaluate((el) => {
    const b = el.getBoundingClientRect();
    return { x: b.x, y: b.y, width: b.width, height: b.height, right: b.right, bottom: b.bottom };
  });
}

/** Whether the page's topmost element at each edge of the handle is the handle. */
async function wholeAt(page: Page, r: Rect): Promise<{ left: boolean; right: boolean }> {
  return page.evaluate((b) => {
    const hit = (x: number) => document.elementFromPoint(x, b.y + b.height / 2)?.closest('[data-testid="timeline-line-handle"]') != null;
    return { left: hit(b.x + 2), right: hit(b.right - 2) };
  }, r);
}

Step("the orange line's handle put at the view's right end stands whole, none of it under the lanes' scroll bar, and so at its left end", async ({ page }) => {
  // The pointer off the chart, so no card and no label stands near the handle.
  await page.mouse.move(2, 2);
  const handle = page.getByTestId("timeline-line-handle");
  await handle.focus();
  await page.keyboard.press("End");
  await settled(page);
  const right = await handleBox(page);
  expect(await wholeAt(page, right), `at the right end, both of the handle's edges are the handle: ${JSON.stringify(right)}`).toEqual({ left: true, right: true });
  await page.keyboard.press("Home");
  await settled(page);
  const left = await handleBox(page);
  expect(await wholeAt(page, left), `at the left end too: ${JSON.stringify(left)}`).toEqual({ left: true, right: true });
  await page.keyboard.press("Escape");
});

Step("a click on a run opens Runs, and ← timeline brings the chart back to the very pixel", async ({ page }) => {
  // The lanes' room scrolled a little, where it can, and the line put by the keys.
  await page.evaluate(() => {
    const lanes = Array.from(document.querySelectorAll('[data-testid="timeline-lane"], [data-testid="timeline-lane-label"]'));
    let room: Element | null = lanes[0]?.parentElement ?? null;
    while (room !== null && !lanes.every((l) => room!.contains(l))) room = room.parentElement;
    if (room !== null) room.scrollTop = Math.min(30, room.scrollHeight - room.clientHeight);
  });
  const handle = page.getByTestId("timeline-line-handle");
  await handle.focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowLeft");
  await settled(page);
  const read = () => {
    const lanes = Array.from(document.querySelectorAll('[data-testid="timeline-lane"], [data-testid="timeline-lane-label"]'));
    let room: Element | null = lanes[0]?.parentElement ?? null;
    while (room !== null && !lanes.every((l) => room!.contains(l))) room = room.parentElement;
    const marks = Array.from(document.querySelectorAll('[data-testid="timeline-run"], [data-testid="timeline-session"]')).map((el) => {
      const b = el.getBoundingClientRect();
      return { id: el.getAttribute("data-run-id") ?? el.getAttribute("data-session-id"), x: b.x, y: b.y, width: b.width };
    });
    const line = document.querySelector('[data-testid="timeline-line"]');
    return { scroll: room?.scrollTop ?? null, marks, line: line?.getBoundingClientRect().x ?? null, at: line?.getAttribute("data-at") ?? null, put: line?.getAttribute("data-put") ?? null };
  };
  const left = await page.evaluate(read);
  expect(left.put).toBe("true");
  const [run] = (await boxes(page, '[data-testid="timeline-run"]')).filter((r) => r.id === "r-red-1");
  await page.mouse.click(Math.round(run!.box.x + run!.box.width / 2), Math.round(run!.box.y + run!.box.height / 2));
  await expect(page.locator('[data-testid="workspace-tab"].on')).toHaveText(/Runs/, { timeout: WAIT_MS });
  await page.getByTestId("timeline-back").click();
  await expect(page.getByTestId("timeline-view")).toBeVisible({ timeout: WAIT_MS });
  await settled(page);
  await expect.poll(async () => (await page.evaluate(read)).marks.length, { timeout: WAIT_MS }).toBe(left.marks.length);
  const back = await page.evaluate(read);
  expect(back.scroll).toBe(left.scroll);
  expect(back.at).toBe(left.at);
  expect(back.put).toBe("true");
  expect(Math.abs((back.line ?? 0) - (left.line ?? 0)), "the line at the same pixel").toBeLessThanOrEqual(STILL);
  for (const m of left.marks) {
    const again = back.marks.find((b) => b.id === m.id);
    expect(again, `${m.id} is drawn again`).toBeDefined();
    expect(Math.abs(again!.x - m.x) <= STILL && Math.abs(again!.y - m.y) <= STILL && Math.abs(again!.width - m.width) <= STILL, `${m.id} at the very pixel`).toBe(true);
  }
});

// ── the busy release ────────────────────────────────────────────────────────

Step("I point at five of the busy timeline's CR shapes in turn with the mouse through the page's own protocol, a card standing at each", async ({ page }) => {
  const session = await protocolSession(page);
  const shapes = await inThePage(page, () =>
    Array.from(document.querySelectorAll('[data-testid="timeline-cr-work"]'))
      .map((el) => el.getBoundingClientRect())
      .filter((b) => b.width > 0 && b.top > 0 && b.bottom < window.innerHeight)
      .map((b) => ({ x: Math.round(b.x + Math.min(b.width / 2, 3)), y: Math.round(b.y + b.height / 2) })),
  );
  expect(shapes.length, "the busy release's shapes are drawn").toBeGreaterThanOrEqual(5);
  for (let i = 0; i < 5; i++) {
    const at = shapes[Math.floor((i * shapes.length) / 5)]!;
    await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y, button: "none", buttons: 0 });
    const shown = await untilInThePage(page, () => document.querySelectorAll('[data-testid="timeline-card"]:not([hidden])').length === 1, null, WAIT_MS);
    expect(shown, `a card stands at shape ${i + 1}`).toBe(true);
  }
  await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2, button: "none", buttons: 0 });
});

Step("I walk the busy timeline's lanes from the top to the lowest and back by keyboard through the page's own protocol, a card standing at each", async ({ page }) => {
  const session = await protocolSession(page);
  const lanes = await inThePage(page, () => document.querySelectorAll('[data-testid="timeline-lane"]').length);
  const focused = await inThePage(page, () => {
    const stop = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="timeline-view"] [tabindex="0"]')).find((el) => el.closest("[data-lane]") !== null);
    stop?.focus();
    return stop !== undefined;
  });
  expect(focused, "the view's stop takes the focus").toBe(true);
  const key = async (code: "ArrowUp" | "ArrowDown") => {
    await session.send("Input.dispatchKeyEvent", { type: "keyDown", key: code, code, windowsVirtualKeyCode: code === "ArrowUp" ? 38 : 40 });
    await session.send("Input.dispatchKeyEvent", { type: "keyUp", key: code, code, windowsVirtualKeyCode: code === "ArrowUp" ? 38 : 40 });
  };
  for (let i = 0; i < lanes; i++) await key("ArrowUp");
  const laneOf = () => document.activeElement?.closest("[data-lane]")?.getAttribute("data-lane") ?? null;
  const top = await inThePage(page, laneOf);
  const seen: Array<string | null> = [];
  for (let i = 0; i < lanes - 1; i++) {
    await key("ArrowDown");
    const card = await untilInThePage(page, () => document.querySelectorAll('[data-testid="timeline-card"]:not([hidden])').length === 1, null, WAIT_MS);
    expect(card, "a card stands at each mark the walk reaches").toBe(true);
    seen.push(await inThePage(page, laneOf));
  }
  expect(new Set(seen).size, "the walk reaches every lane below the top").toBe(lanes - 1);
  for (let i = 0; i < lanes - 1; i++) await key("ArrowUp");
  expect(await inThePage(page, laneOf), "and back to the top").toBe(top);
});

// ── a card stays within the chart ──────────────────────────────────────────────────────────────
//
// The chart's room for a card: from the foot of the switches' row (which
// holds the key) down to the top of the axis, across the Timeline's pane.
// Above it stand the scope bar, the switches and the key; below it the axis,
// the line's row and the slider.

interface Room {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

async function chartRoom(page: Page): Promise<Room> {
  const room = await page.evaluate(() => {
    const bar = document.querySelector(".app-tl-bar-key")?.getBoundingClientRect();
    const axis = document.querySelector(".app-tl-axis")?.getBoundingClientRect();
    const pane = document.querySelector('[data-testid="timeline-pane"]')?.getBoundingClientRect();
    return bar === undefined || axis === undefined || pane === undefined ? null : { top: bar.bottom, bottom: axis.top, left: pane.left, right: pane.right };
  });
  expect(room, "the switches' row, the axis and the pane are drawn").not.toBeNull();
  return room!;
}

const show = (r: Rect): string => `x ${r.x.toFixed(1)}–${r.right.toFixed(1)}, y ${r.y.toFixed(1)}–${r.bottom.toFixed(1)}`;

function expectWithinTheChart(card: Rect, room: Room, what: string): void {
  expect.soft(card.y, `${what}: the card (${show(card)}) stands below the switches' row and the key, which end at ${room.top.toFixed(1)}`).toBeGreaterThanOrEqual(room.top - STILL);
  expect.soft(card.bottom, `${what}: the card (${show(card)}) stands above the axis, at ${room.bottom.toFixed(1)}`).toBeLessThanOrEqual(room.bottom + STILL);
  expect.soft(card.x, `${what}: the card (${show(card)}) stands within the pane from ${room.left.toFixed(1)}`).toBeGreaterThanOrEqual(room.left - STILL);
  expect.soft(card.right, `${what}: the card (${show(card)}) stands within the pane to ${room.right.toFixed(1)}`).toBeLessThanOrEqual(room.right + STILL);
}

async function boxOf(page: Page, selector: string): Promise<Rect | null> {
  return page.evaluate((sel) => {
    const b = document.querySelector(sel)?.getBoundingClientRect();
    return b === undefined ? null : { x: b.x, y: b.y, width: b.width, height: b.height, right: b.right, bottom: b.bottom };
  }, selector);
}

const ALONE = `[data-testid="timeline-event"][data-event-id="${String(ALONE_ID)}"]`;
const FORTY = '[data-testid="timeline-flags"][data-count="40"]';

Step("the card of the event alone on the top lane stands below its icon, within the chart", async ({ page }) => {
  await settled(page);
  const lanes = await page.evaluate((sel) => {
    const first = document.querySelector('[data-testid="timeline-lane"]')?.getAttribute("data-lane") ?? null;
    const own = document.querySelector(sel)?.closest("[data-lane]")?.getAttribute("data-lane") ?? null;
    return { first, own };
  }, ALONE);
  expect(lanes.own, "the event alone stands on the top lane").toBe(lanes.first);
  const icon = await boxOf(page, ALONE);
  expect(icon, "the event alone is drawn").not.toBeNull();
  await pointAt(page, icon!);
  const card = await theCard(page);
  expect(card, "its card stands").not.toBeNull();
  expect.soft(card!.y, `the card (${show(card!)}) stands below the icon (${show(icon!)})`).toBeGreaterThanOrEqual(icon!.bottom - STILL);
  expectWithinTheChart(card!, await chartRoom(page), "the event alone");
  expect.soft(crosses(card!, icon!), "the card stands off its icon").toBe(false);
});

Step("the pointer moved from that icon down onto its card keeps the card", async ({ page }) => {
  const card = await theCard(page);
  expect(card, "the event alone's card stands").not.toBeNull();
  const head = await page.evaluate(() => document.querySelector('[data-testid="timeline-card"]:not([hidden]) [data-testid="timeline-card-head"]')?.textContent ?? "");
  const icon = (await boxOf(page, ALONE))!;
  await page.mouse.move(Math.round(icon.x + icon.width / 2), Math.round(card!.y + Math.min(12, card!.height / 2)), { steps: 10 });
  await page.waitForTimeout(500);
  expect(await theCard(page), "the card stays under the pointer").not.toBeNull();
  const still = await page.evaluate(() => document.querySelector('[data-testid="timeline-card"]:not([hidden]) [data-testid="timeline-card-head"]')?.textContent ?? "");
  expect(still, "and it is the icon's own card").toBe(head);
  await noCard(page);
});

Step("the card of the forty events stands below their icon within the chart, no higher than the room below it, and scrolls within itself to the fortieth", async ({ page }) => {
  const icon = await boxOf(page, FORTY);
  expect(icon, "the forty are one icon").not.toBeNull();
  await pointAt(page, icon!);
  const card = await theCard(page);
  expect(card, "its card stands").not.toBeNull();
  const room = await chartRoom(page);
  expect.soft(card!.y, `the card (${show(card!)}) stands below the icon (${show(icon!)})`).toBeGreaterThanOrEqual(icon!.bottom - STILL);
  expect.soft(card!.height, `the card is no higher than the room below the icon, ${(room.bottom - icon!.bottom).toFixed(1)} px`).toBeLessThanOrEqual(room.bottom - icon!.bottom + STILL);
  expectWithinTheChart(card!, room, "the forty");
  const scrolled = await page.evaluate(() => {
    const c = document.querySelector('[data-testid="timeline-card"]:not([hidden])');
    if (c === null) return null;
    const items = c.querySelectorAll('[data-testid="timeline-card-item"]');
    const scroller = [c, ...Array.from(c.querySelectorAll("*"))].find((el) => {
      const o = getComputedStyle(el).overflowY;
      return (o === "auto" || o === "scroll") && el.scrollHeight > el.clientHeight + 1;
    });
    if (scroller === undefined) return { items: items.length, scrolls: false, last: null, card: null };
    scroller.scrollTop = scroller.scrollHeight;
    const last = items[items.length - 1]?.getBoundingClientRect();
    const cb = c.getBoundingClientRect();
    return {
      items: items.length,
      scrolls: true,
      last: last === undefined ? null : { top: last.top, bottom: last.bottom },
      card: { top: cb.top, bottom: cb.bottom },
    };
  });
  expect(scrolled, "the card stands").not.toBeNull();
  expect(scrolled!.items, "the card lists the forty").toBe(40);
  expect(scrolled!.scrolls, "the card scrolls within itself").toBe(true);
  expect(scrolled!.last, "the fortieth is drawn").not.toBeNull();
  expect(scrolled!.last!.bottom, "scrolled to its end, the fortieth stands within the card").toBeLessThanOrEqual(scrolled!.card!.bottom + STILL);
  expect(scrolled!.last!.top, "scrolled to its end, the fortieth stands within the card").toBeGreaterThanOrEqual(scrolled!.card!.top - STILL);
  await noCard(page);
});

Step("the card of the lowest mark on the lowest lane in sight stands below it where there is room, else above it, within the chart", async ({ page }) => {
  await settled(page);
  const room = await chartRoom(page);
  const sight = await boxOf(page, ".app-tl-room");
  expect(sight, "the lanes' room is drawn").not.toBeNull();
  const marks = (await boxes(page, '[data-testid="timeline-run"], [data-testid="timeline-link-head"]')).filter(
    (m) => m.box.width > 0 && m.box.y >= sight!.y && m.box.bottom <= Math.min(sight!.bottom, room.bottom),
  );
  expect(marks.length, "marks stand in sight").toBeGreaterThan(0);
  const lowest = marks.reduce((a, b) => (b.box.bottom > a.box.bottom ? b : a));
  await pointAt(page, lowest.box);
  const card = await theCard(page);
  expect(card, `the card of ${lowest.id || "the lowest mark"} on ${lowest.lane} stands`).not.toBeNull();
  const what = `${lowest.id || "the lowest mark"} on ${lowest.lane} (${show(lowest.box)})`;
  expectWithinTheChart(card!, room, what);
  expect.soft(crosses(card!, lowest.box), `${what}: the card stands off its mark`).toBe(false);
  if (room.bottom - lowest.box.bottom >= card!.height + 2) {
    expect.soft(card!.y, `${what}: there is room below, so the card (${show(card!)}) stands below`).toBeGreaterThanOrEqual(lowest.box.bottom - STILL);
  } else if (lowest.box.y - room.top >= card!.height + 2) {
    expect.soft(card!.bottom, `${what}: no room below, so the card (${show(card!)}) stands above`).toBeLessThanOrEqual(lowest.box.y + STILL);
  }
  await noCard(page);
});

Step("the cards of the runs at the chart's left and right ends stand within the chart, off their marks", async ({ page }) => {
  const runs = await boxes(page, '[data-testid="timeline-run"]');
  expect(runs.length, "the runs are drawn").toBeGreaterThanOrEqual(2);
  const room = await chartRoom(page);
  for (const run of [runs.reduce((a, b) => (b.box.x < a.box.x ? b : a)), runs.reduce((a, b) => (b.box.right > a.box.right ? b : a))]) {
    await pointAt(page, run.box);
    const card = await theCard(page);
    expect(card, `${run.id}'s card stands`).not.toBeNull();
    expectWithinTheChart(card!, room, run.id);
    expect.soft(crosses(card!, run.box), `${run.id}'s card stands off its mark`).toBe(false);
    if (room.bottom - run.box.bottom >= card!.height + 2) expect.soft(card!.y, `${run.id}: there is room below, so its card (${show(card!)}) stands below`).toBeGreaterThanOrEqual(run.box.bottom - STILL);
    await noCard(page);
  }
});

// ── events join by what they draw ─────────────────────────────────────────────────────────

/** Ten days before the records' day, the busy day the fifth: 90 rulings and 23 gates, 40 of them within the busy day. */
const D0 = T - 9 * DAY;
const BUSY_DAY = T - 4 * DAY;

Step("its release holds ten days of 90 rulings and 23 gates on the orchestrator's lane", async ({ page, request, world }) => {
  const records = defaultRecords();
  records.reach = { first: D0 - DAY, wholeSince: {} };
  records.sessions[0]!.startedAt = D0 - DAY;
  const events: EventRec[] = [];
  const gates: GateRec[] = [];
  let id = 5_000;
  for (let i = 0; i < 40; i++) {
    const at = BUSY_DAY + i * 36 * MINUTE;
    if (i % 4 === 3) gates.push({ id: `g-${String(id++)}`, at, outcome: i % 8 === 7 ? "failed" : "passed", cr: IN_PROGRESS, lane: ORCH_LANE });
    else events.push({ id: id++, type: "ruling", reporter: ORCH, lane: ORCH_LANE, at, cr: IN_PROGRESS, text: `ruling ${String(i)} on the busy day` });
  }
  for (let i = 0; i < 73; i++) {
    const day = i % 9 < 5 ? i % 9 : (i % 9) + 1;
    const at = D0 + day * DAY + Math.floor(i / 9) * 2 * HOUR + 30 * MINUTE;
    if (i < 60) events.push({ id: id++, type: i % 11 === 0 ? "note" : "ruling", reporter: ORCH, lane: ORCH_LANE, at, text: `ruling ${String(i)}` });
    else gates.push({ id: `g-${String(id++)}`, at, outcome: i % 2 === 0 ? "passed" : "failed", lane: ORCH_LANE });
  }
  const named: Records = {
    ...records,
    sessions: records.sessions.map((s) => (s.cr === "CR-C" ? { ...s, cr: IN_PROGRESS } : s.cr === "CR-B" ? { ...s, cr: EARLIER } : s)),
    runs: records.runs.map((r) => (r.cr === "CR-C" ? { ...r, cr: IN_PROGRESS } : r.cr === "CR-B" ? { ...r, cr: EARLIER } : r)),
    events,
    gates,
  };
  const extents = defaultExtents();
  const inProgress = extents["cr:CR-C"]!;
  world.timeline = await answerTimeline(page, named, {
    [`cr:${IN_PROGRESS}`]: inProgress,
    [`cr:${EARLIER}`]: extents["cr:CR-B"]!,
    [`release:${RELEASE}/wave:${WAVE}`]: { first: extents["cr:CR-B"]!.first, last: inProgress.last },
    [`release:${RELEASE}`]: { first: D0, last: inProgress.last },
  });
  await fileQueue(request, world.projectKey as string, RELEASE, WAVE, [
    [EARLIER, "the earlier work"],
    [IN_PROGRESS, "the work in progress"],
  ]);
});

interface IconPart extends Rect {
  icon: number;
  what: string;
}

/** Each event's icon and number in the view, as the browser draws them: the icon's shape and, for a joined one, its number. */
async function iconParts(page: Page): Promise<IconPart[]> {
  return page.evaluate(() => {
    const view = document.querySelector('[data-testid="timeline-view"]')!.getBoundingClientRect();
    const out: Array<{ icon: number; what: string; x: number; y: number; width: number; height: number; right: number; bottom: number }> = [];
    document.querySelectorAll('[data-testid="timeline-event"], [data-testid="timeline-gate"], [data-testid="timeline-flags"]').forEach((el, i) => {
      const shape = el.querySelector("svg");
      const number = el.querySelector('[data-testid="timeline-flags-count"]');
      for (const [part, word] of [
        [shape, "icon"],
        [number, "number"],
      ] as const) {
        if (part === null) continue;
        const b = part.getBoundingClientRect();
        if (b.width === 0 || b.x + b.width / 2 < view.left || b.x + b.width / 2 > view.right) continue;
        const label = `${el.getAttribute("data-testid") ?? ""} at ${el.getAttribute("data-at") ?? ""}: its ${word}${word === "number" ? ` ${(part.textContent ?? "").trim()}` : ""}`;
        out.push({ icon: i, what: label, x: b.x, y: b.y, width: b.width, height: b.height, right: b.right, bottom: b.bottom });
      }
    });
    return out;
  });
}

/** Two boxes touch when they cross or share an edge. */
const touches = (a: Rect, b: Rect): boolean => a.x <= b.right && b.x <= a.right && a.y <= b.bottom && b.y <= a.bottom;

async function expectNoIconTouches(page: Page, level: string): Promise<void> {
  await settled(page);
  const parts = await iconParts(page);
  expect(parts.filter((p) => p.what.includes("its icon")).length, `${level}: icons are drawn`).toBeGreaterThan(2);
  const touching: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    for (let j = i + 1; j < parts.length; j++) {
      const a = parts[i]!;
      const b = parts[j]!;
      if (a.icon !== b.icon && touches(a, b)) touching.push(`${a.what} (${show(a)}) touches ${b.what} (${show(b)})`);
    }
  }
  expect.soft(touching, `${level}: no icon or number touches another's`).toEqual([]);
}

Step("no event's icon or number touches another's, at the release's fit and two zooms in", async ({ page }) => {
  const fitted = await untilInThePage(page, (first: number) => Number(document.querySelector('[data-testid="timeline-view"]')?.getAttribute("data-since")) <= first, D0, WAIT_MS);
  expect(fitted, "the view is fitted to the release's ten days").toBe(true);
  await page.waitForTimeout(400);
  await expectNoIconTouches(page, "at the release's fit");
  for (const zoom of [1, 2]) {
    const before = await page.evaluate(() => Number(document.querySelector('[data-testid="timeline-view"]')?.getAttribute("data-until")) - Number(document.querySelector('[data-testid="timeline-view"]')?.getAttribute("data-since")));
    await page.getByTestId("timeline-zoom-in").click();
    const narrowed = await untilInThePage(
      page,
      (was: number) => {
        const v = document.querySelector('[data-testid="timeline-view"]');
        return Number(v?.getAttribute("data-until")) - Number(v?.getAttribute("data-since")) < was;
      },
      before,
      WAIT_MS,
    );
    expect(narrowed, `zoom ${String(zoom)} in narrows the view`).toBe(true);
    await page.waitForTimeout(400);
    await expectNoIconTouches(page, `${String(zoom)} zoom${zoom === 1 ? "" : "s"} in`);
  }
});

// ── the wheel over a card ──────────────────────────────────────────────────

interface Shown {
  since: number;
  until: number;
}

async function viewShown(page: Page): Promise<Shown> {
  return page.getByTestId("timeline-view").evaluate((el) => ({ since: Number(el.getAttribute("data-since")), until: Number(el.getAttribute("data-until")) }));
}

const R_FIX = '[data-testid="timeline-run"][data-run-id="r-fix"]';
const CARD_HEAD = '[data-testid="timeline-card"]:not([hidden]) [data-testid="timeline-card-head"]';

/** The pointer on the mark at `selector` until its card stands, then onto the card: its box, and its first line. */
async function ontoItsCard(page: Page, selector: string): Promise<{ card: Rect; head: string }> {
  await settled(page);
  const mark = await boxOf(page, selector);
  expect(mark, `${selector} is drawn`).not.toBeNull();
  await pointAt(page, mark!);
  const card = await theCard(page);
  expect(card, "its card stands").not.toBeNull();
  const head = await page.evaluate((sel) => document.querySelector(sel)?.textContent ?? "", CARD_HEAD);
  await page.mouse.move(Math.round(card!.x + card!.width / 2), Math.round(card!.y + Math.min(card!.height / 2, 40)), { steps: 10 });
  await page.waitForTimeout(400);
  const still = await theCard(page);
  expect(still, "the pointer on the card keeps it").not.toBeNull();
  const under = await page.evaluate(
    ([x, y]) => document.elementFromPoint(x!, y!)?.closest('[data-testid="timeline-card"]') != null,
    [Math.round(card!.x + card!.width / 2), Math.round(card!.y + Math.min(card!.height / 2, 40))],
  );
  expect(under, "the pointer stands over the card").toBe(true);
  return { card: still!, head };
}

/** Whether the card standing now goes from here on: watched in the page, so no later card hides it. */
async function watchTheCardGo(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __cardWent?: boolean };
    w.__cardWent = false;
    const card = document.querySelector('[data-testid="timeline-card"]:not([hidden])');
    if (card === null) return;
    new MutationObserver(() => {
      if ((card as HTMLElement).hidden) w.__cardWent = true;
    }).observe(card, { attributes: true, attributeFilter: ["hidden"] });
  });
}

async function viewMovedFrom(page: Page, before: Shown): Promise<Shown> {
  await expect.poll(async () => (await viewShown(page)).since, { message: "the view moves", timeout: 3_000 }).not.toBe(before.since);
  return viewShown(page);
}

Step("a plain turn of the wheel over a run's card moves the view as the same turn over the chart does, and the card, not pinned, goes with it", async ({ page }) => {
  await ontoItsCard(page, R_FIX);
  await watchTheCardGo(page);
  const before = await viewShown(page);
  await page.mouse.wheel(0, 120);
  const byCard = await viewMovedFrom(page, before);
  expect(byCard.until - byCard.since, "moved, not zoomed").toBe(before.until - before.since);
  expect(byCard.since, "a turn down: later").toBeGreaterThan(before.since);
  expect(await page.evaluate(() => (window as unknown as { __cardWent?: boolean }).__cardWent), "the card, not pinned, went with the turn").toBe(true);

  await noCard(page);
  const chart = await boxOf(page, '[data-testid="timeline-view"]');
  expect(chart, "the chart is drawn").not.toBeNull();
  await page.mouse.move(Math.round(chart!.x + chart!.width / 2), Math.round(chart!.y + 4));
  await page.mouse.wheel(0, 120);
  const byChart = await viewMovedFrom(page, byCard);
  expect(byChart.since - byCard.since, "the same turn over the chart moves the view as far").toBe(byCard.since - before.since);
});

Step("a card pinned by a click stays by its mark when a turn of the wheel over it moves the view", async ({ page }) => {
  await noCard(page);
  // The turns before left the event alone just off the view's left edge: the
  // view is fitted again, so the step reads no view an earlier one left.
  await page.getByTestId("timeline-fit").click();
  await expect(page.getByTestId("timeline-fit")).toHaveAttribute("aria-pressed", "true");
  await settled(page);
  const icon = await boxOf(page, ALONE);
  expect(icon, "the event alone is drawn").not.toBeNull();
  await page.mouse.click(Math.round(icon!.x + icon!.width / 2), Math.round(icon!.y + icon!.height / 2));
  const card = await theCard(page);
  expect(card, "its card stands").not.toBeNull();
  await expect(page.locator('[data-testid="timeline-card"]:not([hidden])')).toHaveAttribute("data-pinned", "true");
  const head = await page.evaluate((sel) => document.querySelector(sel)?.textContent ?? "", CARD_HEAD);
  await page.mouse.move(Math.round(card!.x + card!.width / 2), Math.round(card!.y + Math.min(card!.height / 2, 24)), { steps: 10 });
  await page.waitForTimeout(300);

  const before = await viewShown(page);
  await page.mouse.wheel(0, -120);
  const after = await viewMovedFrom(page, before);
  expect(after.since, "a turn up: earlier").toBeLessThan(before.since);
  await settled(page);
  const moved = await theCard(page);
  expect(moved, "the pinned card stays").not.toBeNull();
  await expect(page.locator('[data-testid="timeline-card"]:not([hidden])')).toHaveAttribute("data-pinned", "true");
  expect(await page.evaluate((sel) => document.querySelector(sel)?.textContent ?? "", CARD_HEAD), "the event alone's own card").toBe(head);
  const now = await boxOf(page, ALONE);
  expect(now, "the event alone is still drawn").not.toBeNull();
  expect(now!.x, "its icon moved on with the view").toBeGreaterThan(icon!.x);
  expect.soft(moved!.y, `the card (${show(moved!)}) stands below its icon (${show(now!)})`).toBeGreaterThanOrEqual(now!.bottom - STILL);
  expect.soft(moved!.x < now!.right && now!.x < moved!.right, `the card (${show(moved!)}) stands by its icon (${show(now!)})`).toBe(true);
  await page.keyboard.press("Escape");
  await noCard(page);
});

Step("over the forty events' card a turn down scrolls its list while it can scroll, the view left where it was, and at the list's end moves the view", async ({ page }) => {
  await ontoItsCard(page, FORTY);
  const scroller = async (to?: number): Promise<{ top: number; most: number } | null> =>
    page.evaluate((set) => {
      const c = document.querySelector('[data-testid="timeline-card"]:not([hidden])');
      if (c === null) return null;
      const el = [c, ...Array.from(c.querySelectorAll("*"))].find((e) => {
        const o = getComputedStyle(e).overflowY;
        return (o === "auto" || o === "scroll") && e.scrollHeight > e.clientHeight + 1;
      });
      if (el === undefined) return null;
      if (set !== null) el.scrollTop = set === -1 ? el.scrollHeight : set;
      return { top: el.scrollTop, most: el.scrollHeight - el.clientHeight };
    }, to ?? null);
  const first = await scroller(0);
  expect(first, "the forty's card scrolls within itself").not.toBeNull();
  const before = await viewShown(page);
  await page.mouse.wheel(0, 120);
  await expect.poll(async () => (await scroller())?.top ?? 0, { message: "the turn scrolls the card's list", timeout: 3_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(300);
  expect(await viewShown(page), "the view left where it was").toEqual(before);

  const end = await scroller(-1);
  expect(end!.top, "the list at its end").toBeGreaterThanOrEqual(end!.most - 1);
  await page.waitForTimeout(100);
  await page.mouse.wheel(0, 120);
  const moved = await viewMovedFrom(page, before);
  expect(moved.since, "at the list's end, a turn down moves the view later").toBeGreaterThan(before.since);
  await noCard(page);
});

Step("a turn of the wheel with Ctrl over a run's card zooms the view in, as over the chart", async ({ page }) => {
  await ontoItsCard(page, R_FIX);
  const before = await viewShown(page);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -120);
  await page.keyboard.up("Control");
  await expect
    .poll(async () => {
      const v = await viewShown(page);
      return v.until - v.since;
    }, { message: "a turn away with Ctrl zooms in", timeout: 3_000 })
    .toBeLessThan(before.until - before.since);
  await noCard(page);
});
