// Steps for velocity-card-reads-the-projects-week.feature: the Velocity card
// read in a real browser, at its normal width and at 360 px.
//
// Reuses seeding.steps.ts ("a project named … is registered"),
// roadmap.steps.ts ("a CR queue registering cr … is posted for that
// project", which proposes the release the workspace focuses),
// navigation.steps.ts ("I open the workspace for that project"),
// pane-scroll.steps.ts ("the viewport is …", "the page body does not scroll
// horizontally") and mobile-viewport.steps.ts ("I tap the project band foot
// strip"). The velocity read is mocked by velocity-week-mock.ts.
//
// The card's parts, by test id, are those
// tests/integration/velocity-card-reads-the-projects-week.test.ts lists.
import { expect, type Locator, type Page } from "@playwright/test";
import { Step } from "./world.ts";
import { LAST_WEEK_DAYS, WEEK_DAYS, routeProjectWeek } from "./velocity-week-mock.ts";

/** The card's parts the user reads, in either view. */
const COMMON_PARTS = [
  "velocity-this-week",
  "velocity-view-toggle",
  "velocity-bars",
  "velocity-in-progress",
  "velocity-release",
  "velocity-flow",
];
const DAYS_PARTS = [...COMMON_PARTS, "velocity-week-span"];
const WEEKS_PARTS = [...COMMON_PARTS, "velocity-weeks-average"];

Step("velocity reads for that project are mocked with the project's week on a Tuesday", async ({ page, world }) => {
  await routeProjectWeek(page, world.projectKey as string);
});

async function velocityCard(page: Page): Promise<Locator> {
  const card = page.getByTestId("project-velocity");
  await expect(card, "no Velocity card on screen").toBeVisible({ timeout: 10_000 });
  return card;
}

Step("the Velocity card reads {string}", async ({ page }, expected: string) => {
  const card = await velocityCard(page);
  await expect(card.getByTestId("velocity-this-week")).toHaveText(expected, { useInnerText: true });
});

const daySlot = (card: Locator, day: string): Locator =>
  card.locator(`[data-testid="velocity-day-slot"][data-day="${day}"]`);

Step("the Velocity card's days view draws the seven days from Monday to Sunday", async ({ page }) => {
  const card = await velocityCard(page);
  await expect(page.getByTestId("velocity-view-day")).toHaveAttribute("aria-pressed", "true");
  const slots = card.getByTestId("velocity-day-slot");
  await expect(slots).toHaveCount(7);
  const drawn = await slots.evaluateAll((els) => els.map((el) => el.getAttribute("data-day")));
  expect(drawn).toEqual(WEEK_DAYS);
});

async function sizeOf(locator: Locator): Promise<{ width: number; height: number }> {
  const box = await locator.boundingBox();
  expect(box, "the bar is not drawn").not.toBeNull();
  return { width: box!.width, height: box!.height };
}

Step("each of last week's days with points draws an outlined bar with a visible size", async ({ page }) => {
  const card = await velocityCard(page);
  for (const [i, last] of LAST_WEEK_DAYS.entries()) {
    if (last.points === 0) continue;
    const outline = daySlot(card, WEEK_DAYS[i]).getByTestId("velocity-day-last");
    await expect(outline, `no outline of last week's ${last.day}`).toHaveCount(1);
    const size = await sizeOf(outline);
    expect(size.width, `last week's ${last.day} is drawn with no width`).toBeGreaterThan(0);
    expect(size.height, `last week's ${last.day} is drawn with no height`).toBeGreaterThan(0);
  }
});

Step("Tuesday draws a bar with a visible size, and the days still to come draw none", async ({ page }) => {
  const card = await velocityCard(page);
  const tuesday = daySlot(card, "2026-12-22").getByTestId("velocity-day-bar");
  await expect(tuesday).toHaveCount(1);
  const size = await sizeOf(tuesday);
  expect(size.width, "Tuesday's bar is drawn with no width").toBeGreaterThan(0);
  expect(size.height, "Tuesday's bar is drawn with no height").toBeGreaterThan(0);
  for (const day of WEEK_DAYS.slice(2)) {
    await expect(daySlot(card, day).getByTestId("velocity-day-bar"), `${day} is still to come`).toHaveCount(0);
  }
});

Step("the project band foot strip reads {string}", async ({ page }, expected: string) => {
  const figure = page.getByTestId("project-band-foot").getByTestId("project-band-velocity");
  await expect(figure).toBeVisible({ timeout: 10_000 });
  await expect(figure).toHaveText(expected, { useInnerText: true });
});

Step("I choose the weeks view on the Velocity card", async ({ page }) => {
  await velocityCard(page);
  await page.getByTestId("velocity-view-week").click();
  await expect(page.getByTestId("velocity-view-week")).toHaveAttribute("aria-pressed", "true");
});

Step("the Velocity card fits inside 360 px with no sideways scroll", async ({ page }) => {
  const card = await velocityCard(page);
  const fit = await card.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return {
      left: box.left,
      right: box.right,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      viewport: window.innerWidth,
    };
  });
  expect(fit.viewport).toBe(360);
  expect(fit.left, "the card starts left of the screen").toBeGreaterThanOrEqual(0);
  expect(fit.right, `the card ends at ${String(fit.right)} px, past the 360 px screen`).toBeLessThanOrEqual(360);
  expect(fit.scrollWidth, "the card scrolls sideways").toBeLessThanOrEqual(fit.clientWidth);
});

Step("every part of the Velocity card is readable inside it", async ({ page }) => {
  const card = await velocityCard(page);
  const weeks = (await page.getByTestId("velocity-view-week").getAttribute("aria-pressed")) === "true";
  const cardBox = await card.evaluate((el) => {
    const b = el.getBoundingClientRect();
    return { left: b.left, right: b.right };
  });
  for (const testid of weeks ? WEEKS_PARTS : DAYS_PARTS) {
    const part = card.getByTestId(testid);
    await expect(part, `the card draws no ${testid}`).toBeVisible();
    const fit = await part.evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { left: b.left, right: b.right, width: b.width, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
    });
    expect(fit.width, `${testid} is drawn with no width`).toBeGreaterThan(0);
    expect(fit.left, `${testid} starts outside the card`).toBeGreaterThanOrEqual(cardBox.left - 0.5);
    expect(fit.right, `${testid} ends outside the card`).toBeLessThanOrEqual(cardBox.right + 0.5);
    expect(fit.scrollWidth, `${testid} is cut off: its text overflows its box`).toBeLessThanOrEqual(fit.clientWidth + 1);
  }
});
