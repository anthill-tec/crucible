// Steps for the-timeline-tab-keeps-reaching-now-as-time-passes.feature.
//
// Reuses seeding.steps.ts ("a project named … is registered") and
// pane-scroll.steps.ts ("the viewport is …"). The page's clock is Playwright's
// installed clock: it runs from the records' time and is moved on by
// `fastForward`, which fires each timer due in the hour once, so no step
// waits for time to pass. The timeline's two reads are answered from the
// records (tests/e2e/steps/timeline-tab-page.ts says why).
import { expect, type Page } from "@playwright/test";
import { Step } from "./world.ts";
import { answerTimeline, fileQueue, type TimelineAnswers } from "./timeline-tab-page.ts";
import { MINUTE, NOW, T, billed, defaultRecords } from "../../helpers/timeline-tab-records.ts";

const RELEASE = "0.7.1";
const WAVE = "1";
const CR = "CR-TLN-1";

Step("its release holds a CR whose work runs now", async ({ page, request, world }) => {
  const records = defaultRecords();
  records.sessions.push({
    id: "s-red-3",
    agentId: "red-3",
    role: "RED",
    lane: "role:RED",
    startedAt: NOW - 10 * MINUTE,
    status: "running",
    cr: "CR-C",
    cap: { costUsd: 2 },
    cost: billed(0.3),
    spend: [],
  });
  // The CR's cycle still open, as a real board answers a wave whose work runs
  // now: its records reach now by what the page holds, with no read.
  records.cycles.push({ cycleId: 1401, planId: 140, cr: CR, kind: "red-green", label: "the work running now", startedAt: NOW - 20 * MINUTE });
  const extent = { first: T + 5 * MINUTE, last: NOW };
  world.timeline = await answerTimeline(page, records, {
    [`cr:${CR}`]: extent,
    [`release:${RELEASE}/wave:${WAVE}`]: extent,
    [`release:${RELEASE}`]: extent,
  });
  await fileQueue(request, world.projectKey as string, RELEASE, WAVE, [[CR, "the work running now"]]);
});

Step("I open the Timeline's address with the page's clock running from the records' time", async ({ page, world }) => {
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(`/p/${world.projectKey as string}/timeline`);
});

async function viewAndNow(page: Page): Promise<{ since: number; until: number; now: number }> {
  const view = page.getByTestId("timeline-view");
  await expect(view).toBeVisible();
  return view.evaluate((el) => ({ since: Number(el.getAttribute("data-since")), until: Number(el.getAttribute("data-until")), now: Date.now() }));
}

const reaches = (v: { since: number; until: number; now: number }): boolean => v.since <= v.now && v.now <= v.until;

Step("the timeline's view reaches the page's now", async ({ page, world }) => {
  await expect.poll(async () => reaches(await viewAndNow(page)), { message: "fitted to the wave whose work runs now, the view reaches now" }).toBe(true);
  world.readsBefore = (world.timeline as TimelineAnswers).reads.length;
});

Step("an hour passes on the page's clock", async ({ page }) => {
  await page.clock.fastForward("01:00:00");
});

Step(
  "the timeline's view still reaches the page's now, and nothing of the timeline was read while the hour passed",
  async ({ page, world }) => {
    const v = await viewAndNow(page);
    expect(v.now, "the page's clock moved on an hour").toBeGreaterThanOrEqual(NOW + 60 * MINUTE);
    await expect.poll(async () => reaches(await viewAndNow(page)), { message: "an hour on, the view still reaches now" }).toBe(true);
    const answers = world.timeline as TimelineAnswers;
    expect(answers.reads.slice(world.readsBefore as number), "time passing alone reads nothing: no poll").toEqual([]);
  },
);

// ── a mark with the focus as the view follows now ──────────────────────────

interface Focused {
  session: string | null;
  head: string;
  cardShown: boolean;
  roomTop: number;
  until: number;
}

async function focusedNow(page: Page): Promise<Focused> {
  return page.evaluate(() => {
    const active = document.activeElement;
    const card = document.querySelector('[data-testid="timeline-card"]:not([hidden])');
    return {
      session: active?.getAttribute("data-testid") === "timeline-session" ? active.getAttribute("data-session-id") : null,
      head: card?.querySelector('[data-testid="timeline-card-head"]')?.textContent ?? "",
      cardShown: card !== null,
      roomTop: document.querySelector('[data-testid="timeline-pane"] .app-tl-room')?.scrollTop ?? -1,
      until: Number(document.querySelector('[data-testid="timeline-view"]')?.getAttribute("data-until")),
    };
  });
}

Step("I scroll the lanes down to the lowest lane with a session and click that session", async ({ page, world }) => {
  const target = await page.evaluate(() => {
    const lanes = Array.from(document.querySelectorAll('[data-testid="timeline-lane"]'));
    const lane = [...lanes].reverse().find((l) => l.querySelector('[data-testid="timeline-session"]') !== null);
    const session = lane?.querySelector('[data-testid="timeline-session"]');
    const room = document.querySelector('[data-testid="timeline-pane"] .app-tl-room');
    if (session === null || session === undefined || room === null) return null;
    // The room scrolled down until the session stands in its lower half.
    const r = room.getBoundingClientRect();
    const s = session.getBoundingClientRect();
    room.scrollTop += s.top - (r.top + r.height * 0.6);
    return { id: session.getAttribute("data-session-id"), lane: lane!.getAttribute("data-lane"), scrollable: room.scrollHeight > room.clientHeight + 1 };
  });
  expect(target, "a lane with a session, and the lanes' room").not.toBeNull();
  expect(target!.scrollable, "the lanes are higher than their room, so it scrolls").toBe(true);
  await page.waitForTimeout(200);
  const box = await page.locator(`[data-testid="timeline-session"][data-session-id="${target!.id!}"]`).boundingBox();
  expect(box, "the session is drawn").not.toBeNull();
  await page.mouse.click(Math.round(box!.x + Math.min(box!.width / 2, 20)), Math.round(box!.y + box!.height / 2));
  await expect.poll(async () => (await focusedNow(page)).session, { message: "the click gives the session the focus" }).toBe(target!.id);
  await expect.poll(async () => (await focusedNow(page)).cardShown, { message: "and its card stands" }).toBe(true);
  const clicked = await focusedNow(page);
  expect(clicked.roomTop, "the lanes stand scrolled down").toBeGreaterThan(0);
  world.clicked = clicked;
});

// The pointer gone, the card stands by the focus alone: a redraw that takes
// the mark away must not take its card with it.
Step("I move the pointer off the chart, the session's card standing by its focus", async ({ page, world }) => {
  await page.mouse.move(2, 2, { steps: 4 });
  await page.waitForTimeout(600);
  const now = await focusedNow(page);
  expect(now.session, "the session keeps the focus").toBe((world.clicked as Focused).session);
  expect(now.cardShown, "its card stands by the focus, the pointer gone").toBe(true);
});

Step("a minute passes on the page's clock", async ({ page }) => {
  await page.clock.fastForward("01:00");
});

Step("the view was fitted anew, and the session clicked still has the focus and its own card, the lanes scrolled where they were", async ({ page, world }) => {
  const clicked = world.clicked as Focused;
  await expect.poll(async () => (await focusedNow(page)).until, { message: "the fitted view follows now: fitted anew" }).toBeGreaterThan(clicked.until);
  await page.waitForTimeout(500);
  const now = await focusedNow(page);
  expect(now.session, "the session clicked keeps the focus").toBe(clicked.session);
  expect(now.cardShown, "its card stands").toBe(true);
  expect(now.head, "its own card").toBe(clicked.head);
  expect(Math.abs(now.roomTop - clicked.roomTop), `the lanes stay scrolled where they were (${String(clicked.roomTop)}, now ${String(now.roomTop)})`).toBeLessThanOrEqual(1);
});
