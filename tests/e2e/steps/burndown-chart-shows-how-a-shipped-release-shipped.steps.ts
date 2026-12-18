// A shipped release's burndown and the texts that read its forecast. The
// release, the pane and the chart are reached with the shared steps
// (seeding.steps.ts, roadmap.steps.ts, navigation.steps.ts,
// pane-scroll.steps.ts, mobile-viewport.steps.ts); the "no P50 or P80"
// label, band and trace steps are burndown-chart-draws-projection-and-
// states-refusal.steps.ts's. Only the shipped fixture and the ship-date
// assertions are new here.
//
// The chart is read through the host's existing description: the
// `data-actual-line` vertices (CSS px local to the canvas) and the labels
// layer, one element per label the draw decided about (`data-label-kind`),
// each step positioned at its own point (`style.left`/`style.top`).
//
// The texts are read for the facts the page prints, never for wording: the
// ship day and the target day as `MM-DD` (the UTC day `shortDay` prints; the
// forecast card's `YYYY-MM-DD` holds it too), the word "shipped", the
// outcome (ahead, on time, behind), its day count, or that no target was
// declared.
import { expect, type Locator, type Page } from "@playwright/test";
import { Step } from "./world.ts";
import {
  mockShippedForecast,
  type ShipOutcomeFixture,
  type ShippedForecastExpectation,
} from "./burndown-analytics-mock.ts";

async function mockShipped({ page, world }: { page: Page; world: Record<string, unknown> }, outcome: ShipOutcomeFixture) {
  world.expectedShip = await mockShippedForecast(page, world.projectKey as string, outcome);
}

Step(
  "the release's burndown and forecast are mocked as shipped {int} day(s) ahead of its target",
  async ({ page, world }, days: number) => {
    await mockShipped({ page, world }, { outcome: "ahead", days });
  },
);

Step(
  "the release's burndown and forecast are mocked as shipped {int} day(s) behind its target",
  async ({ page, world }, days: number) => {
    await mockShipped({ page, world }, { outcome: "behind", days });
  },
);

Step("the release's burndown and forecast are mocked as shipped on its target day", async ({ page, world }) => {
  await mockShipped({ page, world }, { outcome: "on-time" });
});

Step("the release's burndown and forecast are mocked as shipped with no target declared", async ({ page, world }) => {
  await mockShipped({ page, world }, { outcome: "none" });
});

function expectedShip(world: Record<string, unknown>): ShippedForecastExpectation {
  const ship = world.expectedShip as ShippedForecastExpectation | undefined;
  expect(typeof ship, "no shipped release was mocked before this step").toBe("object");
  return ship as ShippedForecastExpectation;
}

function labelItems(page: Page, kind: string): Locator {
  return page.locator(`[data-testid="burndown-chart-labels"] [data-label-kind="${kind}"]`);
}

Step("the burndown chart draws the target label", async ({ page }) => {
  await expect(labelItems(page, "target").first(), "the target label is not drawn").toHaveAttribute(
    "data-label-drawn",
    "true",
  );
  await expect(labelItems(page, "target")).toHaveCount(1);
});

Step("the burndown chart draws no today marker", async ({ page }) => {
  await expect(labelItems(page, "target").first()).toHaveAttribute("data-label-drawn", "true");
  const today = await labelItems(page, "today").evaluateAll((els) =>
    els.map((el) => el.getAttribute("data-label-text")),
  );
  expect(today, `a shipped release's burndown still draws a "today" marker: ${JSON.stringify(today)}`).toEqual([]);
});

interface Vertex {
  x: number;
  y: number;
}

function parseVertices(raw: string): Vertex[] {
  return raw
    .trim()
    .split(/\s+/)
    .filter((s) => s.length > 0)
    .map((pair) => {
      const [x, y] = pair.split(",").map(Number);
      return { x: x as number, y: y as number };
    });
}

const LINE_PX_TOLERANCE = 2;

Step("the burndown chart's actual line ends at the ship date", async ({ page, world }) => {
  const ship = expectedShip(world);
  // The final merge stands at the ship instant; its step element sits at its
  // own drawn point, so its x is the ship date's x on the chart's time scale.
  const finalStep = page.locator(
    `[data-testid="burndown-chart-labels"] [data-label-kind="step"][data-label-text="${ship.finalStepText}"]`,
  );
  await expect(finalStep, "the final merge's step is not on the chart").toHaveCount(1);
  const shipX = await finalStep.evaluate((el) => Number.parseFloat((el as HTMLElement).style.left));
  expect(Number.isFinite(shipX), "the final merge's step carries no drawn x").toBe(true);

  const raw = await page.getByTestId("burndown-chart").getAttribute("data-actual-line");
  expect(raw, "the chart host carries no data-actual-line attribute").not.toBeNull();
  const line = parseVertices(raw as string);
  expect(line.length, "the drawn actual line has fewer than two vertices").toBeGreaterThan(1);

  const after = line.filter((v) => v.x > shipX + LINE_PX_TOLERANCE);
  expect(
    after,
    `the actual line runs on past the ship date (x=${shipX}): ${JSON.stringify(after)}`,
  ).toEqual([]);
  const end = line[line.length - 1] as Vertex;
  expect(
    Math.abs(end.x - shipX),
    `the actual line ends at x=${end.x}, not at the ship date's x=${shipX}`,
  ).toBeLessThanOrEqual(LINE_PX_TOLERANCE);
});

const OUTCOME_WORDS: Record<"ahead" | "on-time" | "behind", RegExp> = {
  ahead: /\bahead\b/i,
  "on-time": /\bon[ -]time\b/i,
  behind: /\bbehind\b/i,
};

/** What a text misses of the ship facts it must carry: the ship day, the
 *  word "shipped", and either the outcome with its day count and the target
 *  day, or that no target was declared. Never a P50 or P80. Empty when the
 *  text carries them all. */
function shipTextProblems(where: string, text: string, ship: ShippedForecastExpectation): string[] {
  const problems: string[] = [];
  const miss = (ok: boolean, what: string) => {
    if (!ok) problems.push(`${where} ("${text}") ${what}`);
  };
  miss(text.includes(ship.shipDay), `does not name the ship day ${ship.shipDay}`);
  miss(/\bshipped\b/i.test(text), "does not say the release shipped");
  miss(!/\bP[58]0\b/.test(text), "still reads a P50 or P80");
  const outcome = ship.outcome;
  if (outcome.outcome === "none") {
    miss(/\bno target\b/i.test(text), "does not say that no target was declared");
    for (const [word, re] of Object.entries(OUTCOME_WORDS)) {
      miss(!re.test(text), `names an outcome ("${word}") with no target declared`);
    }
    return problems;
  }
  miss(text.includes(ship.targetDay as string), `does not name the target day ${String(ship.targetDay)}`);
  for (const [word, re] of Object.entries(OUTCOME_WORDS)) {
    if (word === outcome.outcome) miss(re.test(text), `does not name the outcome "${word}"`);
    else miss(!re.test(text), `names the wrong outcome "${word}"`);
  }
  if (outcome.outcome !== "on-time") {
    miss(
      new RegExp(`(^|[^0-9])${outcome.days} days?\\b`).test(text),
      `does not name the ${outcome.days}-day count`,
    );
  }
  return problems;
}

/** An element's text with its parts separated: its text nodes joined with a
 *  space, so neighbouring nodes never run together into one word. */
async function separatedText(target: Locator): Promise<string> {
  return target.evaluate((root) => {
    const parts: string[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const text = (node.textContent ?? "").trim();
      if (text.length > 0) parts.push(text);
    }
    return parts.join(" ");
  });
}

/** Waits until every named text carries the ship facts, and fails naming
 *  everything each one still misses. */
async function expectTextsNameTheShip(
  texts: Array<{ where: string; target: Locator }>,
  ship: ShippedForecastExpectation,
): Promise<void> {
  for (const { where, target } of texts) await expect(target, `${where} is not shown`).toBeVisible();
  await expect
    .poll(async () => {
      const problems: string[] = [];
      for (const { where, target } of texts) {
        problems.push(...shipTextProblems(where, await separatedText(target), ship));
      }
      return problems;
    }, { message: "the shipped release's texts do not name its ship date and outcome" })
    .toEqual([]);
}

Step("the roadmap release band names the ship date and its outcome", async ({ page, world }) => {
  await expectTextsNameTheShip(
    [{ where: "the roadmap release band", target: page.getByTestId("roadmap-progress") }],
    expectedShip(world),
  );
});

Step("the burndown forecast card and its caption name the ship date and its outcome", async ({ page, world }) => {
  await expectTextsNameTheShip(
    [
      { where: "the burndown forecast card", target: page.getByTestId("analytics-forecast") },
      {
        where: "the burndown caption",
        target: page.locator('[data-testid="analytics-pane"] .app-burndown-caption'),
      },
    ],
    expectedShip(world),
  );
});

Step(
  "the burndown chart's accessible name ends with the shipped line, not the forecast band",
  async ({ page, world }) => {
    const ship = expectedShip(world);
    // The forecast card's line is the page's own shipped line; the chart's
    // name must end with that same line.
    const cardLine = page.locator('[data-testid="analytics-forecast"] .app-card-meta').first();
    await expect
      .poll(async () => shipTextProblems("the forecast card's line", (await cardLine.textContent()) ?? "", ship), {
        message: "the forecast card's line does not name the ship date and outcome",
      })
      .toEqual([]);
    const shippedLine = ((await cardLine.textContent()) ?? "").trim();
    const label = (await page.getByTestId("burndown-chart").getAttribute("aria-label")) ?? "";
    expect(label.endsWith(shippedLine), `the chart's accessible name ("${label}") does not end with "${shippedLine}"`).toBe(
      true,
    );
    expect(label, "a shipped release's chart still names a forecast band").not.toContain("forecast band");
  },
);

Step("the burndown chart marks its forecast as shipped", async ({ page }) => {
  await expect(page.getByTestId("burndown-chart")).toHaveAttribute("data-burndown-forecast", "shipped");
});
