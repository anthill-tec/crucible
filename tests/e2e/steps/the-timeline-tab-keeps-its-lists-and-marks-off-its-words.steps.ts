// Steps for the-timeline-tab-keeps-its-lists-and-marks-off-its-words.feature.
//
// Reuses seeding.steps.ts ("a project named … is registered"),
// pane-scroll.steps.ts ("the viewport is …"), agent-card-cuts-no-word.steps.ts
// ("the page draws its mono font with …": DejaVu Sans Mono in place of the
// page's mono families), the-timeline-tab-scrolls-zooms-and-fits-with-its-labels-pinned.steps.ts
// (the Timeline's address, the fits to the CR in progress and to the
// release, on release 0.7.0's wave 1 and its CR in progress, CR-TLS-2),
// the-timeline-tab-makes-room-for-its-words.steps.ts (the Timeline's address
// two days after the records' day) and
// the-timeline-tab-draws-a-release-far-out-and-a-run-close-in.steps.ts (the
// zoom in as far as it goes).
//
// Everything is read off the page as the browser lays it out: boxes in CSS
// pixels, a word's box the union of its text's boxes, read with a Range. A
// scope chip's list is the nearest element holding all its options (and the
// CR list's filter): no class name is read. A state's mark is
// `timeline-state` (its `data-at` its instant), inside its lane's
// `timeline-lane`.
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { Step } from "./world.ts";
import { answerTimeline, fileQueue, overlap, textBoxes, viewOf, xOf, type Box } from "./timeline-tab-page.ts";
import { MINUTE, T, defaultExtents, type Records } from "../../helpers/timeline-tab-records.ts";
import { closeRecords } from "../../helpers/timeline-close-records.ts";
import { FAR_QUEUE_WITH_RUNS_ONLY, farExtentsWithRunsOnly, farRecordsWithRunsOnly } from "../../helpers/timeline-far-release.ts";

/** The release, wave and CRs the reused fit steps name. */
const RELEASE = "0.7.0";
const WAVE = "1";
const IN_PROGRESS = "CR-TLS-2";
const EARLIER = "CR-TLS-1";
/** The desktop widths the scope lists are opened at. */
const WIDTHS = [1280, 1440, 1600, 1920];
/** How far a box may shift and still stand where it stood, in pixels. */
const STILL = 0.5;

// ── the records ─────────────────────────────────────────────────────────────

Step("its release holds six CRs weeks apart, two of them built before sessions were kept", async ({ page, request, world }) => {
  const far = farExtentsWithRunsOnly();
  const crs = FAR_QUEUE_WITH_RUNS_ONLY.map(([cr]) => cr);
  world.timeline = await answerTimeline(page, farRecordsWithRunsOnly(), {
    ...Object.fromEntries(crs.map((cr) => [`cr:${cr}`, far[`cr:${cr}`]!])),
    [`release:${RELEASE}/wave:${WAVE}`]: far["release:1.1.0"]!,
    [`release:${RELEASE}`]: far["release:1.1.0"]!,
  });
  await fileQueue(
    request,
    world.projectKey as string,
    RELEASE,
    WAVE,
    crs.map((cr) => [cr, `the ${cr} work`] as const),
  );
});

async function answerOnQueue(page: Page, request: APIRequestContext, world: Record<string, unknown>, records: Records): Promise<void> {
  const extents = defaultExtents();
  world.timeline = await answerTimeline(page, records, {
    [`cr:${IN_PROGRESS}`]: extents["cr:CR-C"]!,
    [`cr:${EARLIER}`]: extents["cr:CR-B"]!,
    [`release:${RELEASE}/wave:${WAVE}`]: { first: extents["cr:CR-B"]!.first, last: extents["cr:CR-C"]!.last },
    [`release:${RELEASE}`]: extents["release:1.1.0"]!,
  });
  await fileQueue(request, world.projectKey as string, RELEASE, WAVE, [
    [EARLIER, "the earlier work"],
    [IN_PROGRESS, "the work in progress"],
  ]);
}

/**
 * The close-in records (tests/helpers/timeline-close-records.ts) with GREEN's
 * second session blocked and working again inside its run of 90 seconds
 * (T + 84:30 to T + 86:00), whose words close in say its result and its
 * length, and blocked again at its spend's report at T + 84:30.
 */
function stateRecords(): Records {
  const r = closeRecords();
  r.states.push(
    { session: "s-green-2", lane: "role:GREEN", at: T + 84.5 * MINUTE, state: "blocked" },
    { session: "s-green-2", lane: "role:GREEN", at: T + 85.25 * MINUTE, state: "working" },
    { session: "s-green-2", lane: "role:GREEN", at: T + 85.5 * MINUTE, state: "blocked" },
  );
  r.states.sort((a, b) => a.at - b.at);
  return r;
}

Step("its release holds the CRs whose work the timeline draws, with states changed inside a run of 90 seconds", async ({ page, request, world }) => {
  await answerOnQueue(page, request, world, stateRecords());
});

// ── the scope lists ─────────────────────────────────────────────────────────

interface SummaryRead {
  box: Box;
  lines: number;
  text: string;
}

/** The summary's box, its lines of text and its words. Self-contained: it runs in the page. */
function readSummary(): SummaryRead | null {
  const el = document.querySelector('[data-testid="timeline-summary"]');
  if (el === null) return null;
  const tops = new Set<number>();
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if ((node.textContent ?? "").trim() === "") continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const r of Array.from(range.getClientRects())) if (r.width > 0) tops.add(Math.round(r.top));
  }
  const b = el.getBoundingClientRect();
  return { box: { left: b.left, right: b.right, top: b.top, bottom: b.bottom }, lines: tops.size, text: (el.textContent ?? "").replace(/\s+/g, " ").trim() };
}

interface ListRead {
  options: number;
  box: Box | null;
  /** Whether the list itself is what the browser shows at its middle and near each corner. */
  onTop: boolean;
  window: { width: number; height: number };
  chart: Box | null;
}

/** The open list of `kind`'s chip and what it lies over. Self-contained: it runs in the page. */
function readList(kind: string): ListRead {
  const options = Array.from(document.querySelectorAll(`[data-testid="timeline-scope-option"][data-scope-kind="${kind}"]`));
  const filter = document.querySelector('[data-testid="timeline-scope-filter"]');
  const parts = filter !== null && kind === "cr" ? [...options, filter] : options;
  const chartEl = document.querySelector('[data-testid="timeline-view"]');
  const cb = chartEl?.getBoundingClientRect();
  const chart = cb === undefined ? null : { left: cb.left, right: cb.right, top: cb.top, bottom: cb.bottom };
  const window_ = { width: window.innerWidth, height: window.innerHeight };
  if (parts.length === 0) return { options: 0, box: null, onTop: false, window: window_, chart };
  let list: Element | null = parts[0]!.parentElement;
  while (list !== null && !parts.every((p) => list!.contains(p))) list = list.parentElement;
  if (list === null) return { options: options.length, box: null, onTop: false, window: window_, chart };
  const b = list.getBoundingClientRect();
  const inset = 3;
  const points = [
    [(b.left + b.right) / 2, (b.top + b.bottom) / 2],
    [b.left + inset, b.top + inset],
    [b.right - inset, b.top + inset],
    [b.left + inset, b.bottom - inset],
    [b.right - inset, b.bottom - inset],
  ];
  const onTop = points.every(([x, y]) => {
    const hit = document.elementFromPoint(x!, y!);
    return hit !== null && list!.contains(hit);
  });
  return { options: options.length, box: { left: b.left, right: b.right, top: b.top, bottom: b.bottom }, onTop, window: window_, chart };
}

/** Two frames, so a layout the last change asked for is done. */
async function settled(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

const same = (a: Box, b: Box): boolean =>
  Math.abs(a.left - b.left) <= STILL && Math.abs(a.right - b.right) <= STILL && Math.abs(a.top - b.top) <= STILL && Math.abs(a.bottom - b.bottom) <= STILL;

Step(
  "at 1280, 1440, 1600 and 1920 wide, opening the release's, the wave's and the CR's list moves, narrows, covers and wraps nothing of the summary, and the list lies over the chart, whole within the window",
  async ({ page }) => {
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await expect(page.getByTestId("timeline-summary")).toBeVisible();
      await settled(page);
      for (const kind of ["release", "wave", "cr"] as const) {
        const at = `at ${String(width)} wide, the ${kind} list`;
        const before = await page.evaluate(readSummary);
        expect(before, `${at}: the summary is drawn`).not.toBeNull();
        const chartBefore = (await page.evaluate(readList, kind)).chart;
        const chip = page.locator(`[data-testid="timeline-scope-chip"][data-scope-kind="${kind}"]`);
        await chip.click();
        await expect(page.locator(`[data-testid="timeline-scope-option"][data-scope-kind="${kind}"]`).first(), `${at} opens`).toBeVisible();
        await settled(page);

        const after = await page.evaluate(readSummary);
        const list = await page.evaluate(readList, kind);
        expect.soft(after!.text, `${at}: the summary says the same`).toBe(before!.text);
        expect.soft(same(after!.box, before!.box), `${at}: the summary neither moves nor narrows, ${JSON.stringify(before!.box)} → ${JSON.stringify(after!.box)}`).toBe(true);
        expect.soft(after!.lines, `${at}: the summary wraps no further`).toBe(before!.lines);
        expect(list.box, `${at}: the list is drawn`).not.toBeNull();
        expect.soft(overlap(list.box!, after!.box), `${at} covers the summary`).toBe(false);
        expect.soft(list.onTop, `${at} lies over what is under it, the chart included`).toBe(true);
        expect.soft(same(list.chart!, chartBefore!), `${at}: the chart stays where it was, the list over it, ${JSON.stringify(chartBefore)} → ${JSON.stringify(list.chart)}`).toBe(true);
        expect.soft(list.box!.left, `${at} is whole within the window, at its left`).toBeGreaterThanOrEqual(0);
        expect.soft(list.box!.top, `${at} is whole within the window, at its top`).toBeGreaterThanOrEqual(0);
        expect.soft(list.box!.right, `${at} is whole within the window, at its right`).toBeLessThanOrEqual(list.window.width);
        expect.soft(list.box!.bottom, `${at} is whole within the window, at its foot`).toBeLessThanOrEqual(list.window.height);

        await chip.click();
        await expect(page.locator(`[data-testid="timeline-scope-option"][data-scope-kind="${kind}"]`), `${at} closes again`).toHaveCount(0);
        await settled(page);
      }
    }
  },
);

// ── the states' marks ───────────────────────────────────────────────────────

/** Every part that says a word of the chart: a CR's name, a cycle's, a lane's words, a cost, a run's words and length. */
const CHART_WORDS = [
  "timeline-cr-name",
  "timeline-cycle",
  "timeline-merge",
  "timeline-idle",
  "timeline-not-started",
  "timeline-done",
  "timeline-abandoned",
  "timeline-end-unknown",
  "timeline-spend-unknown",
  "timeline-spend-point",
  "timeline-cr-work",
  "timeline-run",
  "timeline-lane-label",
];

interface StateMark {
  at: number;
  box: Box;
  lane: Box | null;
}

/** Each state's mark: its instant, its box and its lane's. Self-contained: it runs in the page. */
function readStateMarks(): StateMark[] {
  return Array.from(document.querySelectorAll('[data-testid="timeline-state"]')).map((el) => {
    const b = el.getBoundingClientRect();
    const lane = el.closest('[data-testid="timeline-lane"]')?.getBoundingClientRect();
    return {
      at: Number(el.getAttribute("data-at")),
      box: { left: b.left, right: b.right, top: b.top, bottom: b.bottom },
      lane: lane === undefined ? null : { left: lane.left, right: lane.right, top: lane.top, bottom: lane.bottom },
    };
  });
}

Step("no state's mark touches a word of the chart", async ({ page }) => {
  await expect(page.getByTestId("timeline-view")).toBeVisible();
  await settled(page);
  const v = await viewOf(page);
  const zoom = `a view of ${String(Math.round((v.until - v.since) / MINUTE))} minutes`;
  const marks = await page.evaluate(readStateMarks);
  const words: Array<{ what: string; box: Box }> = [];
  for (const testid of CHART_WORDS) {
    const found = await page.evaluate(textBoxes, { testid, attr: "data-testid" });
    found.forEach((w, i) => {
      if (w.box !== null) words.push({ what: `${testid} #${String(i)}`, box: w.box });
    });
  }
  expect(words.length, "words are drawn on the chart").toBeGreaterThan(0);
  for (const m of marks) {
    for (const w of words) expect.soft(overlap(m.box, w.box), `in ${zoom}, the state's mark at ${String(m.at)} touches ${w.what}'s words`).toBe(false);
  }
});

Step("each state's mark stands within its lane, no further from its own time than its own width", async ({ page }) => {
  const v = await viewOf(page);
  const marks = (await page.evaluate(readStateMarks)).filter((m) => m.at >= v.since && m.at < v.until);
  expect(marks.length, "close in, the states inside the run of 90 seconds are drawn").toBe(3);
  for (const m of marks) {
    expect(m.lane, `the state's mark at ${String(m.at)} stands in a lane`).not.toBeNull();
    expect.soft(m.box.top >= m.lane!.top - STILL && m.box.bottom <= m.lane!.bottom + STILL, `the state's mark at ${String(m.at)} stays within its lane`).toBe(true);
    const width = m.box.right - m.box.left;
    const middle = (m.box.left + m.box.right) / 2;
    expect.soft(Math.abs(middle - xOf(v, m.at)), `the state's mark at ${String(m.at)} stands within its own width of its time`).toBeLessThanOrEqual(width);
  }
});

Step("I zoom the timeline out as far as it goes", async ({ page }) => {
  const zoomOut = page.getByTestId("timeline-zoom-out");
  await expect(zoomOut).toBeVisible();
  for (let i = 0; i < 40 && (await zoomOut.isEnabled()); i++) {
    const before = await viewOf(page);
    await zoomOut.click();
    await expect.poll(async () => (await viewOf(page)).until - (await viewOf(page)).since, { message: "− widens the view" }).toBeGreaterThan(before.until - before.since);
  }
  await expect(zoomOut, "− is off at the widest zoom").toBeDisabled();
});
