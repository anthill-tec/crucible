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
import { expect, type Page } from "@playwright/test";
import { Step } from "./world.ts";
import { answerTimeline, fileQueue, inThePage, protocolSession, untilInThePage } from "./timeline-tab-page.ts";
import { MINUTE, T, defaultExtents, type Records } from "../../helpers/timeline-tab-records.ts";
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
});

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
