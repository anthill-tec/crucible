// Steps for velocity-day-view-draws-the-last-seven-days.feature: the
// Velocity card's day view, read in a real browser at the card's normal
// width, draws exactly the last seven days of a long release, and each bar
// it draws has a rendered width greater than zero.
//
// Reuses seeding.steps.ts ("a project named … is registered"),
// roadmap.steps.ts ("a CR queue registering cr … is posted for that
// project", which proposes the release the workspace focuses) and
// navigation.steps.ts ("I open the workspace for that project").
//
// The velocity read is intercepted in the route's own answer shape, as
// velocity-card-cursor-contract.steps.ts does: a real 105-day merge history
// cannot be seeded on a fresh board, and the server's answer is not what
// this feature changes.
import { expect, type Locator, type Page } from "@playwright/test";
import { Step } from "./world.ts";

interface VelocityDay {
  day: string;
  points: number;
}

const DAY_MS = 86_400_000;

/** `length` UTC calendar days ending today, today included, oldest first —
 *  the order and the day format the velocity route answers in. */
function daysEndingToday(length: number): VelocityDay[] {
  const now = Date.now();
  return Array.from({ length }, (_, i) => ({
    day: new Date(now - (length - 1 - i) * DAY_MS).toISOString().slice(0, 10),
    points: (i * 7) % 11,
  }));
}

async function routeVelocity(page: Page, projectKey: string, days: VelocityDay[]): Promise<void> {
  const merged = days.reduce((sum, d) => sum + d.points, 0);
  await page.route(`**/api/v2/projects/${projectKey}/analytics/velocity*`, async (route) => {
    const url = new URL(route.request().url());
    const release = url.searchParams.get("release") ?? "";
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        release,
        startTs: Date.now() - (days.length - 1) * DAY_MS,
        pointsPerDay: merged / days.length,
        days,
        sampleDays: days.length,
        flow: { execMsPerCycle: 1_000_000, gateMsPerCycle: 500_000, sampleCycles: days.length },
      }),
    });
  });
}

Step(
  "velocity reads for that project are mocked with a {int}-day release ending today",
  async ({ page, world }, length: number) => {
    const days = daysEndingToday(length);
    world.velocityDays = days;
    await routeVelocity(page, world.projectKey as string, days);
  },
);

/** The day view's bars container, on screen in the Velocity card. */
async function dayBarsContainer(page: Page): Promise<Locator> {
  const container = page.getByTestId("project-velocity").getByTestId("velocity-bars");
  await expect(container, "the Velocity card draws no bars container").toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("velocity-view-day")).toHaveAttribute("aria-pressed", "true");
  return container;
}

Step("the Velocity card's day view draws exactly {int} bars", async ({ page }, count: number) => {
  const container = await dayBarsContainer(page);
  await expect(container.locator(".app-velocity-bar")).toHaveCount(count);
});

Step("the drawn day bars are the last {int} days of the release, in order", async ({ page, world }, count: number) => {
  const container = await dayBarsContainer(page);
  const days = world.velocityDays as VelocityDay[];
  const expected = days.slice(-count).map((d) => `${d.day} · ${d.points} pts`);
  const titles = await container
    .locator(".app-velocity-bar")
    .evaluateAll((bars) => bars.map((b) => b.getAttribute("title")));
  expect(titles).toEqual(expected);
});

Step("each drawn day bar has a rendered width greater than zero", async ({ page }) => {
  const container = await dayBarsContainer(page);
  const widths = await container
    .locator(".app-velocity-bar")
    .evaluateAll((bars) => bars.map((b) => b.getBoundingClientRect().width));
  expect(widths.length, "the day view draws no bars").toBeGreaterThan(0);
  const zeroWidth = widths.filter((w) => !(w > 0)).length;
  expect(zeroWidth, `${zeroWidth} of ${widths.length} bars drawn with no width`).toBe(0);
});
