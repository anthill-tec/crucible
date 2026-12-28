// Steps for the-timeline-tab-holds-a-busy-release-without-a-long-task.feature.
//
// Reuses seeding.steps.ts ("a project named … is registered"),
// pane-scroll.steps.ts ("the viewport is …") and
// runs-tab-stays-responsive-while-a-run-streams.steps.ts (the main thread's
// quiet spell, and the start of the watch). From the watch's start to its read
// every step reaches the page through the browser's own protocol
// (`Runtime.evaluate` and `Input.dispatchMouseEvent` on a CDP session), and
// every check is a probe that finds its few elements by a CSS selector, so the
// tasks the watch counts are the page's own. The timeline's two reads are
// answered from the busy release's records (tests/e2e/steps/timeline-tab-page.ts
// says why).
import { expect, type Page } from "@playwright/test";
import { Step } from "./world.ts";
import { ingestParsed } from "./harness.ts";
import { answerTimeline, fileQueue, inThePage, protocolSession, untilInThePage, type TimelineAnswers } from "./timeline-tab-page.ts";
import { busyRelease } from "../../helpers/timeline-busy-release.ts";
import { MINUTE, NOW } from "../../helpers/timeline-tab-records.ts";

const RELEASE = "0.8.0";
const WAVE = "1";
const CR = "CR-TLB-1";
const WAIT_MS = 30_000;

interface ViewReading {
  since: number;
  until: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

function readView(): ViewReading | null {
  const el = document.querySelector('[data-testid="timeline-view"]');
  if (el === null) return null;
  const b = el.getBoundingClientRect();
  return {
    since: Number(el.getAttribute("data-since")),
    until: Number(el.getAttribute("data-until")),
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
  };
}

async function viewNow(page: Page): Promise<ViewReading> {
  const v = await inThePage(page, readView);
  expect(v, "the Timeline shows its view").not.toBeNull();
  return v!;
}

/** Wait until the view no longer shows `from`'s stretch. */
async function untilTheViewMoves(page: Page, from: ViewReading, what: string): Promise<void> {
  const moved = await untilInThePage(
    page,
    (was: { since: number; until: number }) => {
      const el = document.querySelector('[data-testid="timeline-view"]');
      return el !== null && (Number(el.getAttribute("data-since")) !== was.since || Number(el.getAttribute("data-until")) !== was.until);
    },
    { since: from.since, until: from.until },
    WAIT_MS,
  );
  expect(moved, what).toBe(true);
}

async function holdBusyRelease(page: Page, request: Parameters<typeof fileQueue>[0], world: Record<string, unknown>, days: number): Promise<void> {
  const busy = busyRelease(NOW, days);
  world.busyExtent = busy.extent;
  world.timeline = await answerTimeline(page, busy.records, {
    [`cr:${CR}`]: busy.extent,
    [`release:${RELEASE}/wave:${WAVE}`]: busy.extent,
    [`release:${RELEASE}`]: busy.extent,
  });
  await fileQueue(request, world.projectKey as string, RELEASE, WAVE, [[CR, "the busy work"]]);
}

Step("its release holds the busiest release's records", async ({ page, request, world, $testInfo }) => {
  // Opening, scrolling and zooming ten busy days, each step bounded by WAIT_MS.
  $testInfo.setTimeout(240_000);
  await holdBusyRelease(page, request, world, 10);
});

// The longest release: the busiest release's records spread over two months,
// some 68 CRs, so its widest view is longer than any one read.
Step("its release holds a busy release of two months with many CRs", async ({ page, request, world, $testInfo }) => {
  $testInfo.setTimeout(300_000);
  await holdBusyRelease(page, request, world, 60);
});

Step("I open the workspace with the page's clock at the busy release's day", async ({ page, world }) => {
  await page.clock.setFixedTime(new Date(NOW));
  await page.goto(`/p/${world.projectKey as string}`);
  await expect(page.getByTestId("workspace-tabs")).toBeVisible();
});

Step("I open the Timeline tab on the busy release through the page's own protocol", async ({ page }) => {
  const clicked = await inThePage(page, () => {
    const tab = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="workspace-tab"]')).find((t) => t.textContent?.trim() === "Timeline");
    tab?.click();
    return tab !== undefined;
  });
  expect(clicked, "the band offers the Timeline tab").toBe(true);
  const drawn = await untilInThePage(
    page,
    (least: number) =>
      document.querySelector('[data-testid="timeline-view"]') !== null &&
      document.querySelectorAll('[data-testid="timeline-lane"]').length >= least,
    5,
    WAIT_MS,
  );
  expect(drawn, "the Timeline opens on the busy release, its lanes drawn").toBe(true);
});

Step("I scroll the busy timeline back and on through the page's own protocol", async ({ page }) => {
  const session = await protocolSession(page);
  for (const deltaX of [-600, -600, -600, 600, 600, 600]) {
    const v = await viewNow(page);
    await session.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: Math.round(v.x + v.width / 2),
      y: Math.round(v.y + Math.min(v.height / 2, 200)),
      deltaX,
      deltaY: 0,
    });
    await untilTheViewMoves(page, v, "the wheel scrolls the busy timeline sideways");
  }
});

Step("I zoom the busy timeline in and out through the page's own protocol", async ({ page }) => {
  for (const which of ["in", "in", "in", "out", "out", "out"]) {
    const v = await viewNow(page);
    const clicked = await inThePage(
      page,
      ((w: string) => {
        const b = document.querySelector<HTMLButtonElement>(`[data-testid="timeline-zoom-${w}"]`);
        b?.click();
        return b !== null;
      }) as never,
      which,
    );
    expect(clicked, `the zoom-${which} button is drawn`).toBe(true);
    await untilTheViewMoves(page, v, `zooming ${which} changes the stretch shown`);
  }
});

Step("a report arrives on the board and the busy timeline reads it", async ({ page, request, world }) => {
  const answers = world.timeline as TimelineAnswers;
  answers.records.runs.push({ id: "r-busy-live", agentId: "busy-reporter", kind: "test", at: NOW - MINUTE, outcome: "passed", lane: "role:RED" });
  const before = answers.reads.length;
  await ingestParsed(request, world.projectKey as string, "busy-reporter", { total: 1, passed: 1, failed: 0, pending: 0, duration_ms: 5 });
  await expect.poll(() => answers.reads.length, { message: "the live report is read", timeout: 15_000 }).toBeGreaterThan(before);
  await inThePage(page, () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
});

interface WatchedTask {
  startTime: number;
  duration: number;
}

Step(
  "no main-thread task the page ran while the busy release was on show took longer than {int} ms",
  async ({ page, $testInfo }, boundMs: number) => {
    await inThePage(page, () => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(() => resolve(), 300))));
    const tasks = await inThePage(page, (): WatchedTask[] | null => {
      const watch = (window as unknown as { __mainThreadWatch?: { since: number; tasks: WatchedTask[]; observer: PerformanceObserver } }).__mainThreadWatch;
      if (watch === undefined) return null;
      for (const entry of watch.observer.takeRecords()) watch.tasks.push({ startTime: entry.startTime, duration: entry.duration });
      watch.observer.disconnect();
      return watch.tasks
        .filter((t) => t.startTime >= watch.since)
        .map((t) => ({ startTime: Math.round(t.startTime - watch.since), duration: Math.round(t.duration) }));
    });
    expect(tasks, "the page's main-thread tasks were being watched").not.toBeNull();
    const watched = tasks ?? [];
    const longest = watched.reduce((max, t) => Math.max(max, t.duration), 0);
    const summary = `${String(watched.length)} long tasks, the longest ${String(longest)} ms`;
    $testInfo.annotations.push({ type: "main-thread long tasks with the busy release on show", description: summary });
    const over = watched.filter((t) => t.duration > boundMs);
    expect(over, `${summary}; tasks over ${String(boundMs)} ms (start ms after watching began, duration ms)`).toEqual([]);
  },
);

// ── every zoom, a pull and a switch (storyboard F45, points 10, 12, 16, 20) ──

Step("I fit the busy timeline to its release through the page's own protocol", async ({ page, world }) => {
  const opened = await inThePage(page, () => {
    const chip = document.querySelector<HTMLElement>('[data-testid="timeline-scope-chip"][data-scope-kind="release"]');
    chip?.click();
    return chip !== null;
  });
  expect(opened, "the Timeline offers its release chip").toBe(true);
  const offered = await untilInThePage(
    page,
    (release: string) => document.querySelector(`[data-testid="timeline-scope-option"][data-scope-kind="release"][data-value="${release}"]`) !== null,
    RELEASE,
    WAIT_MS,
  );
  expect(offered, `the release chip offers ${RELEASE}`).toBe(true);
  await inThePage(
    page,
    ((release: string) => {
      document.querySelector<HTMLElement>(`[data-testid="timeline-scope-option"][data-scope-kind="release"][data-value="${release}"]`)?.click();
    }) as never,
    RELEASE,
  );
  const fitted = await untilInThePage(
    page,
    () => document.querySelector('[data-testid="timeline-scope-chip"][data-scope-kind="release"]')?.getAttribute("aria-pressed") === "true",
    null,
    WAIT_MS,
  );
  expect(fitted, "the view is fitted to the busy release").toBe(true);
  world.releaseFit = await viewNow(page);
});

// Times the release's opening, from the choice to the whole release drawn: its
// view over the release and its lanes on show. The time is reported as the
// scenario's annotation; only the long-task bound is pinned.
Step("I open the busy timeline on its whole release through the page's own protocol, timing how long it takes", async ({ page, world, $testInfo }) => {
  const extent = world.busyExtent as { first: number; last: number };
  await inThePage(page, () => {
    document.querySelector<HTMLElement>('[data-testid="timeline-scope-chip"][data-scope-kind="release"]')?.click();
  });
  const offered = await untilInThePage(
    page,
    (release: string) => document.querySelector(`[data-testid="timeline-scope-option"][data-scope-kind="release"][data-value="${release}"]`) !== null,
    RELEASE,
    WAIT_MS,
  );
  expect(offered, `the release chip offers ${RELEASE}`).toBe(true);
  const started = Date.now();
  await inThePage(
    page,
    ((release: string) => {
      document.querySelector<HTMLElement>(`[data-testid="timeline-scope-option"][data-scope-kind="release"][data-value="${release}"]`)?.click();
    }) as never,
    RELEASE,
  );
  const whole = await untilInThePage(
    page,
    (e: { first: number; last: number }) => {
      const v = document.querySelector('[data-testid="timeline-view"]');
      return (
        v !== null &&
        Number(v.getAttribute("data-since")) <= e.first &&
        Number(v.getAttribute("data-until")) >= e.last &&
        document.querySelectorAll('[data-testid="timeline-lane"]').length >= 5
      );
    },
    extent,
    WAIT_MS,
  );
  const tookMs = Date.now() - started;
  $testInfo.annotations.push({ type: "time to open the busy release of two months, whole", description: `${String(tookMs)} ms` });
  expect(whole, "the view shows the whole two months, its lanes drawn").toBe(true);
  world.releaseFit = await viewNow(page);
  const answers = world.timeline as TimelineAnswers;
  for (const s of answers.reads) expect(s.until - s.since, "no read asks for more than 31 days").toBeLessThanOrEqual(31 * 24 * 60 * MINUTE);
});

/** Press the zoom button `which` until it is off; answers the narrowest or widest stretch shown. */
async function zoomToTheEnd(page: Page, which: "in" | "out"): Promise<ViewReading> {
  for (let i = 0; i < 60; i++) {
    const v = await viewNow(page);
    const pressed = await inThePage(
      page,
      ((w: string) => {
        const b = document.querySelector<HTMLButtonElement>(`[data-testid="timeline-zoom-${w}"]`);
        if (b === null || b.disabled || b.getAttribute("aria-disabled") === "true") return false;
        b.click();
        return true;
      }) as never,
      which,
    );
    if (!pressed) return v;
    await untilTheViewMoves(page, v, `zooming ${which} changes the stretch shown`);
  }
  throw new Error(`zoom-${which} was never off after 60 presses`);
}

Step("I zoom the busy timeline in to five minutes and back out to the whole release through the page's own protocol", async ({ page, world }) => {
  const closest = await zoomToTheEnd(page, "in");
  expect(closest.until - closest.since, "zoomed in as far as it goes: five minutes").toBe(5 * MINUTE);
  const widest = await zoomToTheEnd(page, "out");
  const extent = world.busyExtent as { first: number; last: number };
  const fit = world.releaseFit as ViewReading;
  expect(widest.since, "zoomed out as far as it goes: the whole release").toBeLessThanOrEqual(extent.first);
  expect(widest.until, "zoomed out as far as it goes: the whole release").toBeGreaterThanOrEqual(extent.last);
  expect(widest.until - widest.since, "no wider than the release fitted").toBeLessThanOrEqual(fit.until - fit.since);
});

Step("I pull the busy timeline back and on with the mouse held through the page's own protocol", async ({ page }) => {
  const session = await protocolSession(page);
  for (const dx of [300, -300]) {
    const v = await viewNow(page);
    const x = Math.round(v.x + v.width / 2);
    const y = Math.round(v.y + Math.min(v.height / 2, 200));
    await session.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
    for (let step = 1; step <= 10; step++) {
      await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x + Math.round((dx * step) / 10), y, button: "left", buttons: 1 });
    }
    await session.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: x + dx, y, button: "left", buttons: 0, clickCount: 1 });
    await untilTheViewMoves(page, v, "pulling the busy timeline moves it");
  }
});

Step("I switch the busy timeline's events on, and its spend off and on again, through the page's own protocol", async ({ page }) => {
  for (const [name, on] of [
    ["events", true],
    ["spend", false],
    ["spend", true],
  ] as const) {
    const clicked = await inThePage(
      page,
      ((n: string) => {
        const s = document.querySelector<HTMLElement>(`[data-testid="timeline-switch"][data-switch="${n}"]`);
        s?.click();
        return s !== null;
      }) as never,
      name,
    );
    expect(clicked, `the Timeline offers its ${name} switch`).toBe(true);
    const switched = await untilInThePage(
      page,
      (want: { n: string; on: boolean }) =>
        document.querySelector(`[data-testid="timeline-switch"][data-switch="${want.n}"]`)?.getAttribute("aria-pressed") === String(want.on),
      { n: name, on },
      WAIT_MS,
    );
    expect(switched, `the ${name} switch is ${on ? "on" : "off"}`).toBe(true);
    await inThePage(page, () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  }
});
