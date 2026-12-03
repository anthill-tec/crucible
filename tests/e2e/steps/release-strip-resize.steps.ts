// release-strip-re-windows-on-a-live-resize.feature steps: zone 1's strip
// keeps its measurer after the Roadmap tab-click landing, so a live window
// resize re-windows the strip on screen.
//
// Reuses seeding.steps.ts ("a project named … is registered"),
// roadmap-graph.steps.ts (the orchestrator and the release proposal),
// pane-scroll.steps.ts ("the viewport is {int}x{int}"), navigation.steps.ts
// ("I open the workspace for that project") and workflow.steps.ts ("I click
// the {string} workspace tab"). Only the strip's measured reading is new.
//
// Every number is read from the engine: the strip's published
// `data-track-width`, `data-gate-pitch` and `data-window-size`. The waits poll
// the attribute, never a fixed sleep.
import { expect, type Page } from "@playwright/test";
import { Step, type World } from "./world.ts";

/** What the mounted strip published, read in the page in one pass. */
interface StripReading {
  trackWidth: number;
  gatePitch: number;
  windowSize: number;
  /** The track's and the gate ruler's LIVE rendered widths, read now — what
   *  the strip would publish if it measured at this moment. */
  liveTrackWidth: number;
  livePitch: number;
  /** How many strips are in the page — exactly one is mounted. */
  strips: number;
  /** The page-load marker set before the resize, still present when the
   *  page did not reload. */
  sameDocument: boolean;
  innerWidth: number;
}

const MARKER = "__stripResizeSameDocument";

const readStrip = (page: Page): Promise<StripReading | null> =>
  page.evaluate((marker) => {
    const strips = document.querySelectorAll('[data-testid="roadmap-strip"]');
    const strip = strips[0];
    if (strip === undefined) return null;
    const width = (el: Element | null): number => (el === null ? 0 : el.getBoundingClientRect().width);
    return {
      trackWidth: Number(strip.getAttribute("data-track-width")),
      gatePitch: Number(strip.getAttribute("data-gate-pitch")),
      windowSize: Number(strip.getAttribute("data-window-size")),
      liveTrackWidth: width(strip.querySelector('[data-testid="roadmap-strip-track"]')),
      livePitch: width(strip.querySelector('[data-testid="roadmap-strip-ruler"]')),
      strips: strips.length,
      sameDocument: (window as unknown as Record<string, unknown>)[marker] === true,
      innerWidth: window.innerWidth,
    };
  }, MARKER);

/** Poll until the strip's reading satisfies `accept`, then return it. */
const stripReading = async (
  page: Page,
  seconds: number,
  accept: (reading: StripReading) => boolean,
  what: string,
): Promise<StripReading> => {
  let last: StripReading | null = null;
  try {
    await expect
      .poll(
        async () => {
          last = await readStrip(page);
          return last !== null && accept(last);
        },
        { timeout: seconds * 1_000 },
      )
      .toBe(true);
  } catch (error) {
    // State what the strip last published, so a failure names the values.
    throw new Error(`the release strip never ${what} within ${seconds}s — last reading: ${JSON.stringify(last)}`, {
      cause: error,
    });
  }
  return last as unknown as StripReading;
};

Step(
  "the release strip has measured its window within {int} seconds",
  async ({ page, world }: { page: Page; world: World }, seconds: number) => {
    await expect(page.getByTestId("roadmap-strip")).toBeVisible({ timeout: seconds * 1_000 });
    const reading = await stripReading(
      page,
      seconds,
      (now) => now.trackWidth > 0 && now.gatePitch > 0 && now.windowSize > 0,
      "measured its window",
    );
    expect(reading.strips).toBe(1);
    // The published window is the whole gates the measured track holds, and
    // the measurement is the track's own.
    expect(reading.windowSize).toBe(Math.floor(reading.trackWidth / reading.gatePitch));
    expect(Math.abs(reading.trackWidth - reading.liveTrackWidth)).toBeLessThan(0.01);
    // Mark this document, so the resize below is proven to re-window it
    // without a reload.
    await page.evaluate((marker) => {
      (window as unknown as Record<string, unknown>)[marker] = true;
    }, MARKER);
    world.stripBefore = reading;
  },
);

Step(
  "the release strip re-measures a smaller window within {int} seconds, without a reload",
  async ({ page, world }: { page: Page; world: World }, seconds: number) => {
    const before = world.stripBefore as StripReading;
    // The premise, from layout alone: the narrower window really narrows the
    // track by at least one whole gate, so a strip still publishing the old
    // window is a strip that did not re-measure.
    await stripReading(
      page,
      seconds,
      (now) =>
        now.innerWidth < before.innerWidth &&
        now.livePitch > 0 &&
        Math.floor(now.liveTrackWidth / now.livePitch) < before.windowSize,
      "laid out a narrower track",
    );
    const reading = await stripReading(
      page,
      seconds,
      (now) => now.windowSize !== before.windowSize,
      `re-windowed from ${before.windowSize} gates after the resize`,
    );
    expect(reading.sameDocument).toBe(true);
    expect(reading.strips).toBe(1);
    expect(reading.innerWidth).toBeLessThan(before.innerWidth);
    expect(reading.trackWidth).toBeLessThan(before.trackWidth);
    expect(Math.abs(reading.trackWidth - reading.liveTrackWidth)).toBeLessThan(0.01);
    expect(reading.gatePitch).toBe(before.gatePitch);
    expect(reading.windowSize).toBeLessThan(before.windowSize);
    expect(reading.windowSize).toBeGreaterThan(0);
    expect(reading.windowSize).toBe(Math.floor(reading.trackWidth / reading.gatePitch));
  },
);
