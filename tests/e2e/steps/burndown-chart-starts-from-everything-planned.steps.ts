// Steps for burndown-chart-starts-from-everything-planned.feature: the
// burndown read from the release's first cycle, and the release band at
// 360 px.
//
// Reuses seeding.steps.ts ("a project named … is registered"),
// roadmap.steps.ts ("a CR queue registering cr … is posted for that
// project"), navigation.steps.ts ("I open the workspace for that project",
// "I click the … workspace tab"), pane-scroll.steps.ts ("the viewport is …",
// "the page body does not scroll horizontally"), mobile-viewport.steps.ts
// ("I tap the roadmap release band", "the roadmap release band renders as one
// tap target …") and velocity-card-reads-the-projects-week.steps.ts (the velocity
// mock). The burndown and forecast reads are mocked by
// burndown-analytics-mock.ts.
//
// The chart is read through its host's description of what it drew: the
// plot box (`data-plot-bottom`), `data-actual-line`, `data-ideal-line` and
// `data-added-steps` (vertices `x,y`, CSS px local to the canvas), and the
// labels layer, whose step items sit at their own drawn point
// (`style.left`/`style.top`). An instant's x is interpolated from two step
// points drawn on the same time scale, never from uPlot's own scale math.
import { expect, type Page } from "@playwright/test";
import { Step } from "./world.ts";
import {
  mockReleaseFromItsFirstCycle,
  stepLabelText,
  type FirstCycleExpectation,
  type FirstCycleVariant,
} from "./burndown-analytics-mock.ts";

async function mockFirstCycle(page: Page, world: Record<string, unknown>, variant: FirstCycleVariant): Promise<void> {
  world.expectedFirstCycle = await mockReleaseFromItsFirstCycle(page, world.projectKey as string, variant);
}

Step("the release's burndown is mocked as under way from its first cycle with 60 points planned", async ({ page, world }) => {
  await mockFirstCycle(page, world, "under-way");
});

Step("the release's burndown is mocked as under way from its first cycle with no target declared", async ({ page, world }) => {
  await mockFirstCycle(page, world, "no-target");
});

Step("the release's burndown is mocked as not started with 60 points planned", async ({ page, world }) => {
  await mockFirstCycle(page, world, "not-started");
});

function expected(world: Record<string, unknown>): FirstCycleExpectation {
  const fixture = world.expectedFirstCycle as FirstCycleExpectation | undefined;
  expect(typeof fixture, "no first-cycle burndown was mocked before this step").toBe("object");
  return fixture as FirstCycleExpectation;
}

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

const PX = 2;

/** The chart once drawn: its host carries the plot box the draw describes. */
async function drawnChart(page: Page) {
  const chart = page.getByTestId("burndown-chart");
  await expect(chart, "the pane draws no burndown chart").toBeVisible({ timeout: 10_000 });
  await expect(chart, "the burndown chart was never drawn").toHaveAttribute("data-plot-bottom", /\d/, {
    timeout: 10_000,
  });
  return chart;
}

async function lineOf(page: Page, attribute: string): Promise<Vertex[] | null> {
  const raw = await (await drawnChart(page)).getAttribute(attribute);
  return raw === null ? null : parseVertices(raw);
}

/** A step's drawn point, from its item on the labels layer. */
async function stepPoint(page: Page, text: string): Promise<Vertex> {
  const item = page.locator(`[data-testid="burndown-chart-labels"] [data-label-kind="step"][data-label-text="${text}"]`);
  await expect(item, `the chart draws no step "${text}"`).toHaveCount(1);
  return item.evaluate((el) => ({
    x: Number.parseFloat((el as HTMLElement).style.left),
    y: Number.parseFloat((el as HTMLElement).style.top),
  }));
}

const MERGE_TEXT = stepLabelText({ ts: 0, remaining: 52, event: "merged", cr: "CR-FIX-332", delta: -8 });
const ADDED_TEXT = stepLabelText({ ts: 0, remaining: 57, event: "planned", cr: "CR-FIX-340", delta: 5 });

/** The x of an instant, on the time scale the merge and the scope added are drawn on. */
async function xAt(page: Page, fixture: FirstCycleExpectation, ts: number): Promise<number> {
  const merge = await stepPoint(page, MERGE_TEXT);
  const added = await stepPoint(page, ADDED_TEXT);
  const rate = (added.x - merge.x) / (fixture.addedTs - fixture.mergeTs);
  return merge.x + rate * (ts - fixture.mergeTs);
}

Step("the burndown chart draws the points left as a stepped line from the start", async ({ page, world }) => {
  const fixture = expected(world);
  const line = await lineOf(page, "data-actual-line");
  expect(line, "the chart host carries no data-actual-line").not.toBeNull();
  const vertices = line as Vertex[];
  expect(vertices.length, "the line of points left has fewer than two vertices").toBeGreaterThan(1);
  for (let i = 1; i < vertices.length; i++) {
    const a = vertices[i - 1] as Vertex;
    const b = vertices[i] as Vertex;
    expect(
      Math.abs(a.x - b.x) <= 0.5 || Math.abs(a.y - b.y) <= 0.5,
      `the line of points left slopes between ${JSON.stringify(a)} and ${JSON.stringify(b)}`,
    ).toBe(true);
  }
  const startX = await xAt(page, fixture, fixture.startTs);
  expect(Math.abs((vertices[0] as Vertex).x - startX), "the line does not start at the first cycle").toBeLessThanOrEqual(PX);
});

Step(
  "the burndown chart draws the ideal line from the points at the start to 0 at the end of the target's day",
  async ({ page, world }) => {
    const fixture = expected(world);
    expect(fixture.targetTs, "the mocked release declares no target").not.toBeNull();
    const ideal = await lineOf(page, "data-ideal-line");
    expect(ideal, "the chart host carries no data-ideal-line").not.toBeNull();
    const vertices = ideal as Vertex[];
    expect(vertices.length, "the ideal line has fewer than two vertices").toBeGreaterThan(1);
    const actual = (await lineOf(page, "data-actual-line")) as Vertex[];
    const bottom = Number(await page.getByTestId("burndown-chart").getAttribute("data-plot-bottom"));
    const first = vertices[0] as Vertex;
    const last = vertices[vertices.length - 1] as Vertex;
    const start = actual[0] as Vertex;
    // From the 60 points at the start: where the line of points left begins.
    expect(Math.abs(first.x - start.x), "the ideal line does not begin at the start").toBeLessThanOrEqual(PX);
    expect(Math.abs(first.y - start.y), "the ideal line does not begin at the points planned at the start").toBeLessThanOrEqual(PX);
    // To 0 at the end of the target's day in the board's zone (this board sets
    // none: UTC), not at the date's first instant.
    const targetX = await xAt(page, fixture, fixture.targetDayEndTs as number);
    expect(Math.abs(last.x - targetX), `the ideal line ends at x=${last.x}, not the end of the target's day at x=${targetX}`).toBeLessThanOrEqual(PX);
    expect(Math.abs(last.y - bottom), `the ideal line ends at y=${last.y}, not on 0 (y=${bottom})`).toBeLessThanOrEqual(PX);
  },
);

Step("the burndown chart draws no ideal line", async ({ page }) => {
  await drawnChart(page);
  expect(await lineOf(page, "data-ideal-line"), "a release with no target draws an ideal line").toBeNull();
});

Step("the burndown chart tells the scope added after the start apart from the merge", async ({ page, world }) => {
  const fixture = expected(world);
  const chart = await drawnChart(page);
  const raw = await chart.getAttribute("data-added-steps");
  expect(raw, "the chart host carries no data-added-steps").not.toBeNull();
  const entries = (raw as string)
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map(parseVertices);
  expect(entries.length, `the chart marks ${entries.length} steps of scope added, not the 1 there was`).toBe(1);
  const step = entries[0] as Vertex[];
  expect(step.length).toBe(2);
  const addedX = await xAt(page, fixture, fixture.addedTs);
  const added = await stepPoint(page, ADDED_TEXT);
  for (const v of step) {
    expect(Math.abs(v.x - addedX), `the scope added is marked at x=${v.x}, not at its own x=${addedX}`).toBeLessThanOrEqual(PX);
  }
  // Its two ends: the 52 left before it, on the line of points left, and the 57 after it.
  const actual = (await lineOf(page, "data-actual-line")) as Vertex[];
  const before = actual.filter((v) => Math.abs(v.x - addedX) <= PX).map((v) => v.y);
  const ys = step.map((v) => v.y).sort((a, b) => a - b);
  expect(Math.abs((ys[0] as number) - added.y), "the marked step does not reach the 57 points after it").toBeLessThanOrEqual(PX);
  expect(
    before.some((y) => Math.abs(y - (ys[1] as number)) <= PX),
    "the marked step does not rise from the 52 points left before it",
  ).toBe(true);
  // The merge is not marked as scope added.
  const mergeX = await xAt(page, fixture, fixture.mergeTs);
  expect(step.some((v) => Math.abs(v.x - mergeX) <= PX), "the merge is marked as scope added").toBe(false);
});

Step("the burndown chart draws no line of points left and no ideal line, and no error", async ({ page }) => {
  const chart = await drawnChart(page);
  expect(await chart.getAttribute("data-chart-state"), "the chart states an error").not.toBe("unavailable");
  expect(await chart.innerText(), "the chart states an error").not.toContain("chart unavailable");
  const actual = await chart.getAttribute("data-actual-line");
  expect(
    actual === null || parseVertices(actual).length === 0,
    `a release not started draws a line of points left: "${String(actual)}"`,
  ).toBe(true);
  expect(await chart.getAttribute("data-ideal-line"), "a release not started draws an ideal line").toBeNull();
  await expect(chart.locator("canvas").first(), "the chart draws nothing").toBeVisible();
});

Step("the analytics pane shows the release's 60 planned points", async ({ page }) => {
  const pane = page.getByTestId("analytics-pane");
  await expect(pane).toBeVisible();
  const text = await pane.innerText();
  expect(text).toMatch(/\b60\b/);
  expect(text.toLowerCase()).toContain("planned");
});

Step(
  "the release band reads the pace {string} and the pace needed {string}, each readable inside it",
  async ({ page }, pace: string, needed: string) => {
    const band = page.getByTestId("roadmap-progress");
    await expect(band).toBeVisible();
    const parts = [
      ["roadmap-progress-pace", pace],
      ["roadmap-progress-needed", needed],
    ] as const;
    for (const [testid, figure] of parts) {
      const part = band.getByTestId(testid);
      await expect(part, `the band draws no ${testid}`).toBeVisible();
      await expect(part).toHaveText(figure, { useInnerText: true });
    }
    // A read that lands draws the band anew, and a node taken hold of before
    // then is off the page and measures nothing: the band and its part are
    // measured on the page in one evaluation, again until they hold.
    await expect(async () => {
      for (const [testid] of parts) {
        const measured = await page.evaluate((id) => {
          const el = document.querySelector('[data-testid="roadmap-progress"]');
          const node = el === null ? null : el.querySelector(`[data-testid="${id}"]`);
          if (el === null || node === null) return null;
          const a = el.getBoundingClientRect();
          const b = node.getBoundingClientRect();
          return {
            bandBox: { left: a.left, right: a.right, top: a.top, bottom: a.bottom },
            fit: {
              left: b.left,
              right: b.right,
              top: b.top,
              bottom: b.bottom,
              width: b.width,
              scrollWidth: node.scrollWidth,
              clientWidth: node.clientWidth,
            },
          };
        }, testid);
        if (measured === null) throw new Error(`the page draws no release band holding ${testid}`);
        const { bandBox, fit } = measured;
        expect(fit.width, `${testid} is drawn with no width`).toBeGreaterThan(0);
        expect(fit.left, `${testid} starts outside the band`).toBeGreaterThanOrEqual(bandBox.left - 0.5);
        expect(fit.right, `${testid} ends outside the band`).toBeLessThanOrEqual(bandBox.right + 0.5);
        expect(fit.top, `${testid} sits above the band`).toBeGreaterThanOrEqual(bandBox.top - 0.5);
        expect(fit.bottom, `${testid} sits below the band`).toBeLessThanOrEqual(bandBox.bottom + 0.5);
        expect(fit.right, `${testid} ends past the 360 px screen`).toBeLessThanOrEqual(360);
        expect(fit.scrollWidth, `${testid} is cut off: its text overflows its box`).toBeLessThanOrEqual(fit.clientWidth + 1);
      }
    }).toPass({ timeout: 10_000 });
  },
);

Step("the burndown chart fits inside 360 px", async ({ page }) => {
  const chart = await drawnChart(page);
  const fit = await chart.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const canvas = el.querySelector("canvas");
    const drawn = canvas === null ? null : canvas.getBoundingClientRect();
    return {
      left: box.left,
      right: box.right,
      canvasLeft: drawn?.left ?? null,
      canvasRight: drawn?.right ?? null,
      viewport: window.innerWidth,
    };
  });
  expect(fit.viewport).toBe(360);
  expect(fit.left, "the chart starts left of the screen").toBeGreaterThanOrEqual(0);
  expect(fit.right, `the chart ends at ${fit.right} px, past the 360 px screen`).toBeLessThanOrEqual(360);
  expect(fit.canvasLeft, "the chart draws no canvas").not.toBeNull();
  expect(fit.canvasLeft as number, "the canvas starts left of the screen").toBeGreaterThanOrEqual(0);
  expect(fit.canvasRight as number, `the canvas ends at ${String(fit.canvasRight)} px, past the 360 px screen`).toBeLessThanOrEqual(360);
});

// ── The release band's layout (F43 at 360 px; unchanged wide) ──────────────

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface BandLayout {
  viewport: number;
  band: Box & { scrollWidth: number; clientWidth: number };
  thumb: Box;
  remaining: Box & { text: string; lines: number };
  pace: Box;
  needed: Box;
}

/** The band's parts as laid out: their boxes, the points left's text and how many lines it is drawn on. */
async function bandLayout(page: Page): Promise<BandLayout> {
  const band = page.getByTestId("roadmap-progress");
  await expect(band).toBeVisible();
  return band.evaluate((el) => {
    const boxOf = (node: Element | null, what: string) => {
      if (node === null) throw new Error(`the release band draws no ${what}`);
      const b = node.getBoundingClientRect();
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom };
    };
    // The lines a node's text is drawn on: its text's boxes, grouped by top.
    const linesOf = (node: Element): number => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const tops: number[] = [];
      for (const r of Array.from(range.getClientRects())) {
        if (r.width <= 0) continue;
        if (!tops.some((t) => Math.abs(t - r.top) <= 4)) tops.push(r.top);
      }
      return tops.length;
    };
    const remaining = el.querySelector('[data-testid="roadmap-progress-remaining"]');
    const b = el.getBoundingClientRect();
    return {
      viewport: window.innerWidth,
      band: { left: b.left, right: b.right, top: b.top, bottom: b.bottom, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth },
      thumb: boxOf(el.querySelector('[data-testid="roadmap-progress-thumb"]'), "small chart"),
      remaining: {
        ...boxOf(remaining, "points left"),
        text: ((remaining as HTMLElement | null)?.innerText ?? "").replace(/\s+/g, " ").trim(),
        lines: remaining === null ? 0 : linesOf(remaining),
      },
      pace: boxOf(el.querySelector('[data-testid="roadmap-progress-pace"]'), "pace"),
      needed: boxOf(el.querySelector('[data-testid="roadmap-progress-needed"]'), "pace needed"),
    };
  });
}

const middle = (b: Box): number => (b.top + b.bottom) / 2;
const overlapsVertically = (a: Box, b: Box): boolean => a.top < b.bottom && a.bottom > b.top;

Step(
  "the release band reads {string} on one line and the pace with the pace needed on the line beneath, beside the small chart",
  async ({ page }, pointsLeft: string) => {
    await expect(async () => {
      const l = await bandLayout(page);
      expect(l.remaining.text, "the band's release and points left").toBe(pointsLeft);
      expect(l.remaining.lines, "the release and its points left are not drawn on one line").toBe(1);
      // The pace and the pace needed share a line, beneath the points left.
      expect(Math.abs(middle(l.pace) - middle(l.needed)), "the pace and the pace needed are not on one line").toBeLessThanOrEqual(4);
      expect(l.pace.top, "the pace is not beneath the points left").toBeGreaterThanOrEqual(l.remaining.bottom - 1);
      expect(l.needed.top, "the pace needed is not beneath the points left").toBeGreaterThanOrEqual(l.remaining.bottom - 1);
      // Both lines beside the small chart: to its right, level with it.
      for (const [what, box] of [
        ["the points left", l.remaining],
        ["the pace", l.pace],
      ] as const) {
        expect(box.left, `${what} start left of the small chart's right edge`).toBeGreaterThanOrEqual(l.thumb.right - 0.5);
        expect(overlapsVertically(box, l.thumb), `${what} are not level with the small chart`).toBe(true);
      }
      // All of it readable: inside the band and on the 360 px screen.
      for (const [what, box] of [
        ["the points left", l.remaining],
        ["the pace", l.pace],
        ["the pace needed", l.needed],
      ] as const) {
        expect(box.left, `${what} start outside the band`).toBeGreaterThanOrEqual(l.band.left - 0.5);
        expect(box.right, `${what} end outside the band`).toBeLessThanOrEqual(l.band.right + 0.5);
        expect(box.right, `${what} end past the ${l.viewport} px screen`).toBeLessThanOrEqual(l.viewport);
      }
    }).toPass();
  },
);

Step("the release band's text does not scroll sideways", async ({ page }) => {
  await expect(async () => {
    const l = await bandLayout(page);
    expect(
      l.band.scrollWidth,
      `the band's content is ${l.band.scrollWidth} px wide in a ${l.band.clientWidth} px band: it scrolls sideways`,
    ).toBeLessThanOrEqual(l.band.clientWidth + 1);
  }).toPass();
});

Step(
  "the release band reads {string} and then the pace with the pace needed on one row, beside the small chart",
  async ({ page }, pointsLeft: string) => {
    await expect(async () => {
      const l = await bandLayout(page);
      expect(l.remaining.text, "the band's release and points left").toBe(pointsLeft);
      expect(l.remaining.lines, "the release and its points left are not drawn on one line").toBe(1);
      expect(Math.abs(middle(l.pace) - middle(l.remaining)), "the pace is not on the points left's row").toBeLessThanOrEqual(4);
      expect(Math.abs(middle(l.needed) - middle(l.remaining)), "the pace needed is not on the points left's row").toBeLessThanOrEqual(4);
      expect(l.pace.left, "the pace does not come after the points left").toBeGreaterThanOrEqual(l.remaining.right - 0.5);
      expect(l.remaining.left, "the points left start left of the small chart's right edge").toBeGreaterThanOrEqual(l.thumb.right - 0.5);
    }).toPass();
  },
);
