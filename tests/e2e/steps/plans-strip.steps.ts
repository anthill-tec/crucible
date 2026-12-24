// plans-strip-sits-under-the-title-bar-and-scrolls-in-its-own-row.feature.
// Reuses seeding.steps.ts's "a project named {string} is registered",
// navigation.steps.ts's "I open the home page" / "I open the workspace for that
// project", and pane-scroll.steps.ts's "the viewport is {int}x{int}".
//
// The quota read is answered by a route mock in the board's own shape
// (`GET /api/v2/quota`, tests/helpers/plan-quota.ts): quota is board-wide and
// every report is kept, so a real report would reach every later feature on
// the shared board.
//
// The strip is `[data-testid="plans-strip"]`, each plan a
// `[data-testid="plan-chip"]` in it (tests/helpers/plans-strip.ts).
import { expect, type Locator, type Page } from "@playwright/test";
import { Step } from "./world.ts";

const HOUR = 3_600_000;

/** `count` plans, each with a week and a 5h window, as the board reads them now. */
function reportedPlans(count: number): Record<string, unknown>[] {
  const now = Date.now();
  return Array.from({ length: count }, (_, i) => ({
    provider: `provider-${i + 1}`,
    plan: `plan-with-a-long-name-${i + 1}`,
    reportedAt: now - (i + 1) * 60_000,
    projectKey: "outside-this-board",
    windows: [
      {
        name: "week",
        usedPercent: 40 + i,
        resetsAt: now + 50 * HOUR,
        shares: { estimate: true, projects: [], outside: 40 + i, unpriced: 0 },
      },
      {
        name: "5h",
        usedPercent: 10 + i,
        resetsAt: now + 3 * HOUR,
        shares: { estimate: true, projects: [], outside: 10 + i, unpriced: 0 },
      },
    ],
  }));
}

async function routeQuota(page: Page, plans: Record<string, unknown>[]): Promise<void> {
  await page.route("**/api/v2/quota*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, plans }),
    });
  });
}

Step("the board has reported {int} plans", async ({ page }, count: number) => {
  await routeQuota(page, reportedPlans(count));
});

const stripOf = (page: Page): Locator => page.getByTestId("plans-strip");

Step("the plans strip shows {int} chips", async ({ page }, count: number) => {
  await expect(stripOf(page)).toBeVisible();
  await expect(stripOf(page).getByTestId("plan-chip")).toHaveCount(count);
});

/** The strip's box sits at or below `above`'s bottom and at or above `below`'s top. */
async function expectBetween(page: Page, above: Locator, below: Locator): Promise<void> {
  const top = await above.boundingBox();
  const strip = await stripOf(page).boundingBox();
  const bottom = await below.boundingBox();
  expect(top, "the row above the strip has a box").not.toBeNull();
  expect(strip, "the strip has a box").not.toBeNull();
  expect(bottom, "the row below the strip has a box").not.toBeNull();
  expect(strip!.height).toBeGreaterThan(0);
  expect(strip!.y).toBeGreaterThanOrEqual(top!.y + top!.height - 1);
  expect(strip!.y + strip!.height).toBeLessThanOrEqual(bottom!.y + 1);
}

Step("the plans strip sits between the title bar and the projects row", async ({ page }) => {
  await expectBetween(page, page.getByTestId("app-topbar"), page.getByTestId("projects-row"));
});

Step("the plans strip sits between the workspace header and the tabs row", async ({ page }) => {
  await expectBetween(page, page.getByTestId("workspace-header"), page.getByTestId("workspace-tabs"));
});

Step("the plans strip holds its chips in one row", async ({ page }) => {
  const rows = await stripOf(page).evaluate((strip) => {
    const chips = Array.from(strip.querySelectorAll<HTMLElement>('[data-testid="plan-chip"]'));
    return {
      tops: chips.map((c) => Math.round(c.getBoundingClientRect().top)),
      chipHeight: Math.max(...chips.map((c) => c.getBoundingClientRect().height)),
      stripHeight: strip.getBoundingClientRect().height,
    };
  });
  expect(new Set(rows.tops).size, `the chips' tops: ${rows.tops.join(", ")}`).toBe(1);
  expect(rows.stripHeight).toBeLessThan(rows.chipHeight * 2);
});

Step("the plans strip scrolls sideways within itself", async ({ page }) => {
  // The scroller is the strip or the box inside it that holds every chip.
  const scrolled = await stripOf(page).evaluate((strip) => {
    const chips = Array.from(strip.querySelectorAll('[data-testid="plan-chip"]'));
    const candidates = [strip, ...Array.from(strip.querySelectorAll<HTMLElement>("*"))].filter((el) =>
      chips.every((c) => el.contains(c) && el !== c),
    );
    for (const el of candidates) {
      const overflowX = getComputedStyle(el).overflowX;
      if (el.scrollWidth > el.clientWidth + 1 && (overflowX === "auto" || overflowX === "scroll")) {
        el.scrollLeft = 80;
        return { scroller: true, scrollLeft: el.scrollLeft };
      }
    }
    return { scroller: false, scrollLeft: 0 };
  });
  expect(scrolled.scroller, "a box in the strip holding every chip overflows and scrolls sideways").toBe(true);
  expect(scrolled.scrollLeft).toBeGreaterThan(0);
});

Step("nothing outside the plans strip is widened by it", async ({ page }) => {
  const measured = await stripOf(page).evaluate((strip) => {
    const ancestors: HTMLElement[] = [];
    for (let el = strip.parentElement; el !== null; el = el.parentElement) ancestors.push(el);
    const widths = (): number[] => ancestors.map((el) => el.scrollWidth);
    const shown = widths();
    const display = strip.style.display;
    strip.style.display = "none";
    const hidden = widths();
    strip.style.display = display;
    const box = strip.getBoundingClientRect();
    return {
      widened: ancestors
        .map((el, i) => ({
          node: el.getAttribute("data-testid") ?? el.className ?? el.tagName,
          shown: shown[i]!,
          hidden: hidden[i]!,
          clientWidth: el.clientWidth,
        }))
        .filter((a) => a.shown > Math.max(a.hidden, a.clientWidth) + 1),
      left: box.left,
      right: box.right,
      innerWidth: window.innerWidth,
    };
  });
  expect(measured.widened, `ancestors the strip widens: ${JSON.stringify(measured.widened)}`).toEqual([]);
  expect(measured.left).toBeGreaterThanOrEqual(-1);
  expect(measured.right).toBeLessThanOrEqual(measured.innerWidth + 1);
});
