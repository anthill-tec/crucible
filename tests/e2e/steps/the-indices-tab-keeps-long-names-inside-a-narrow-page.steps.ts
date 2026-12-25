// Steps for the-indices-tab-keeps-long-names-inside-a-narrow-page.feature.
//
// Reuses seeding.steps.ts ("a project named … is registered"), roadmap.steps.ts
// ("a CR queue registering cr … is posted for that project"),
// pane-scroll.steps.ts ("the viewport is …", "the page body does not scroll
// horizontally"), navigation.steps.ts, workflow.steps.ts and
// mobile-viewport.steps.ts ("I tap the roadmap release band").
//
// The Indices tab's parts are read by the `data-testid`s the page draws (the
// contract in tests/helpers/indices-tab-board.ts's header): `analytics-tab`
// (`data-tab` "indices"), `indices-pane`, and `indices-row-key`, the name of
// an index's entry or of a group.
import { expect, type Page } from "@playwright/test";
import type { ActivityRead } from "../../../src/activity.ts";
import { Step } from "./world.ts";

const LONG_GOAL = `goal-${"thegoalthatneverbreaks".repeat(8)}`;
const LONG_TYPE = `<event type="${"averyoddeventtypename".repeat(8)}">`;
const LONG_ROLE = `ROLE-${"WITHANUNBROKENNAME".repeat(8)}`;
const LONG_MODEL = `model-${"averylongmodelname".repeat(8)}`;

/** The read for whichever scope the page asks, every name in it far wider than the page. */
function oddRead(url: URL, by: string | null): ActivityRead {
  const cr = url.searchParams.get("cr");
  const release = url.searchParams.get("release") ?? "";
  const wave = url.searchParams.get("wave");
  const scope = cr !== null ? { cr } : wave !== null ? { release, wave } : { release };
  const key = by === "model" ? LONG_MODEL : LONG_ROLE;
  return {
    scope,
    crs: ["CR-INDICES-NARROW"],
    merged: ["CR-INDICES-NARROW"],
    indices: {
      acsDelivered: { met: 3, approved: 4, restsOn: 1, of: 1, leftOut: [] },
      firstPassYield: { firstPass: 1, restsOn: 1, of: 1, leftOut: [] },
      repairRate: { repaired: 0, restsOn: 1, of: 1 },
      spendPerAcceptedAc: {
        acceptedAcs: 3,
        tokensPerAc: 40_000,
        costsPerAc: [{ source: "board", notional: false, usd: 0.5 }],
        parts: {
          build: { tokensPerAc: 30_000, costsPerAc: [{ source: "board", notional: false, usd: 0.4 }] },
          check: { tokensPerAc: 10_000, costsPerAc: [{ source: "board", notional: false, usd: 0.1 }] },
          rework: { costsPerAc: [] },
          outside: { costsPerAc: [] },
        },
        costsPerPoint: [{ source: "board", notional: false, usd: 0.75 }],
        restsOn: 1,
        of: 1,
        leftOut: [],
      },
      eventsPerCr: { byType: { [LONG_TYPE]: 2 }, perCr: { [LONG_TYPE]: 2 }, restsOn: 1, of: 1 },
      pointsAgainstAcs: { rows: [{ cr: "CR-INDICES-NARROW", points: 2, acs: 4 }], restsOn: 1, of: 1 },
      workByGoal: { byGoal: { [LONG_GOAL]: 1 }, noGoal: 0, restsOn: 1, of: 1 },
    },
    spend: {
      sessions: 2,
      tokens: 120_000,
      costs: [{ source: "board", notional: false, usd: 1.5 }],
      unpriced: 0,
      parts: {
        build: { sessions: 1, tokens: 90_000, costs: [{ source: "board", notional: false, usd: 1.2 }], unpriced: 0 },
        check: { sessions: 1, tokens: 30_000, costs: [{ source: "board", notional: false, usd: 0.3 }], unpriced: 0 },
        rework: { sessions: 0, costs: [], unpriced: 0 },
        outside: { sessions: 0, costs: [], unpriced: 0 },
      },
    },
    ...(by === "role" || by === "harness" || by === "provider" || by === "model"
      ? {
          by,
          groups: [
            {
              key,
              sessions: 2,
              tokens: 120_000,
              costs: [{ source: "board" as const, notional: false, usd: 1.5 }],
              unpriced: 0,
              tokensPerAc: 40_000,
              costsPerAc: [{ source: "board" as const, notional: false, usd: 0.5 }],
            },
          ],
        }
      : {}),
  };
}

Step(
  "the indices read answers long and odd goals, event types, roles and models for that project",
  async ({ page, world }) => {
    const projectKey = world.projectKey as string;
    await page.route(`**/api/v2/projects/${projectKey}/analytics/activity*`, async (route) => {
      const url = new URL(route.request().url());
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, ...oddRead(url, url.searchParams.get("by")) }),
      });
    });
  },
);

Step("I open the Indices tab", async ({ page, world }) => {
  const tab = page.locator('[data-testid="analytics-tab"][data-tab="indices"]');
  await expect(tab).toBeVisible();
  await tab.click();
  world.activeTab = "Analytics";
  await expect(page.getByTestId("indices-pane")).toBeVisible();
});

async function keyBoxes(page: Page): Promise<Array<{ text: string; left: number; right: number }>> {
  return page.getByTestId("indices-row-key").evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return { text: (el.textContent ?? "").replace(/\s+/g, " ").trim(), left: r.left, right: r.right };
    }),
  );
}

Step("the Indices tab draws each long name as its own text, inside the page's width", async ({ page }) => {
  const pane = page.getByTestId("indices-pane");
  await expect(pane.getByTestId("indices-row-key").filter({ hasText: LONG_GOAL })).toHaveCount(1);
  await expect(pane.getByTestId("indices-row-key").filter({ hasText: LONG_TYPE })).toHaveCount(1);
  const width = await page.evaluate(() => window.innerWidth);
  const boxes = await keyBoxes(page);
  const texts = boxes.map((b) => b.text);
  expect(texts.some((t) => t === LONG_ROLE || t === LONG_MODEL), `a group's long name is drawn: ${texts.join(" | ")}`).toBe(true);
  for (const box of boxes) {
    expect(box.left, `"${box.text.slice(0, 40)}…" starts inside the page`).toBeGreaterThanOrEqual(0);
    expect(box.right, `"${box.text.slice(0, 40)}…" ends inside the page`).toBeLessThanOrEqual(width);
  }
});

Step("the Indices tab runs no wider than its own box", async ({ page }) => {
  const pane = page.getByTestId("indices-pane");
  await expect(pane).toBeVisible();
  const { scrollWidth, clientWidth } = await pane.evaluate((el) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }));
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
});
