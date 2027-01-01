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
