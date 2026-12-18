// The Velocity card's day view draws one bar per day for the last seven days
// of the focused release (all its days when it is younger than a week), while
// the figure and the dashed line stay the release's own rate since it started.
//
// The contracts read here:
//   - the bars are the last `n = min(7, days.length)` entries of the velocity
//     answer's `days`, in order, each one `.app-velocity-bar` inside
//     `[data-testid="velocity-bars"]` with its title unchanged
//     (`<YYYY-MM-DD> · <pts> pts`);
//   - the height scale is `max(1, rate, the drawn days' points)`, and the
//     dashed line uses the same scale;
//   - the meta line reads `last <n> day<s> · <M/DD first> … <M/DD last> ·
//     dashed = the release's rate · today counts`;
//   - the bars' accessible label reads `story points of <release> merged per
//     day over the last <n> day<s>`;
//   - the covers line and the `pts / day` figure are unchanged.
//
// The week view is covered by velocity-card-day-or-week-reading.test.ts and
// is not re-proved here. The visible width of each bar is read in a real
// browser (tests/e2e/features/velocity-day-view-draws-the-last-seven-days.feature).
import { describe, test, expect, afterEach } from "bun:test";
import { mountUi, unmountUi } from "../helpers/ui-mount";

const KEY = "velocity-last-seven-days-project-key";
const RELEASE = "4.2.0";
const TARGET_AT = 1_775_000_000; // an arbitrary future epoch second — never asserted on

const PROPOSED = { label: RELEASE, targetAt: TARGET_AT, timestamp: 1_770_000_000, waves: ["1"] };

/** The release proposal alone puts the release in focus. The queue is empty,
 *  so the release band (and the chart library it loads) stays off screen. */
const QUEUE: unknown[] = [];

interface VelocityDay {
  day: string;
  points: number;
}

function series(month: string, points: number[]): VelocityDay[] {
  return points.map((p, i) => ({ day: `2026-${month}-${String(1 + i).padStart(2, "0")}`, points: p }));
}

function velocityBody(days: VelocityDay[], pointsPerDay: number): Record<string, unknown> {
  return {
    ok: true,
    release: RELEASE,
    startTs: 1_770_000_000_000,
    pointsPerDay,
    days,
    sampleDays: days.length,
    flow: { execMsPerCycle: 1_000_000, gateMsPerCycle: 500_000, sampleCycles: days.length },
  };
}

/** Ten days, 03/01 … 03/10. The three oldest days are the heaviest, so a
 *  card that still scales over every day (top 9) draws different heights and
 *  a different line than one scaled over the seven drawn days.
 *    merged = 9+8+7+1+2+0+3+4+1+5 = 40 over 10 days -> 4 pts / day
 *    drawn  = 03/04 … 03/10: 1, 2, 0, 3, 4, 1, 5 (max 5)
 *    top    = max(1, 4, 5) = 5 -> heights 20, 40, 0, 60, 80, 20, 100 %;
 *             the line at 4 / 5 = 80 %. */
const LONG_DAYS = series("03", [9, 8, 7, 1, 2, 0, 3, 4, 1, 5]);
const LONG_BODY = velocityBody(LONG_DAYS, 4);

/** Nine days, 04/01 … 04/09, whose rate sits above every drawn day.
 *    merged = 30+25+0+1+2+1+0+2+1 = 62 over 9 days -> 62/9 = 6.888… pts / day
 *    drawn  = 04/03 … 04/09: 0, 1, 2, 1, 0, 2, 1 (max 2)
 *    top    = max(1, 6.888…, 2) = 6.888… -> heights 0, 15, 29, 15, 0, 29, 15 %;
 *             the line at the top of the chart, 100 %. */
const HIGH_RATE_DAYS = series("04", [30, 25, 0, 1, 2, 1, 0, 2, 1]);
const HIGH_RATE = 62 / 9;
const HIGH_RATE_BODY = velocityBody(HIGH_RATE_DAYS, HIGH_RATE);

/** Four days, 05/01 … 05/04 — a release younger than a week.
 *    merged = 3+0+5+2 = 10 over 4 days -> 2.5 pts / day
 *    top    = max(1, 2.5, 5) = 5 -> heights 60, 0, 100, 40 %; the line at 50 %. */
const SHORT_DAYS = series("05", [3, 0, 5, 2]);
const SHORT_BODY = velocityBody(SHORT_DAYS, 2.5);

/** One day, 06/01 — the release started today. */
const ONE_DAY = series("06", [3]);
const ONE_DAY_BODY = velocityBody(ONE_DAY, 3);

const BURNDOWN_BODY = {
  ok: true,
  release: RELEASE,
  committedPoints: 40,
  target: TARGET_AT,
  ideal: [
    { ts: 1_770_000_000_000, remaining: 40 },
    { ts: TARGET_AT * 1000, remaining: 0 },
  ],
  points: [],
  unpointed: [],
};

const FORECAST_BODY = {
  ok: true,
  release: RELEASE,
  remainingPoints: 10,
  p50Ts: 1_772_000_000_000,
  p80Ts: 1_772_500_000_000,
  scheduleHealth: "on-track",
  sampleDays: 10,
  status: "ok",
};

function installLayout(): void {
  const proto = globalThis.Element.prototype as unknown as {
    getBoundingClientRect: (this: Element) => DOMRect;
  };
  proto.getBoundingClientRect = function measured(this: Element): DOMRect {
    const testid = this.getAttribute("data-testid") ?? "";
    const box = (left: number, width: number): DOMRect =>
      ({ x: left, y: 0, left, right: left + width, top: 0, bottom: 0, width, height: 0, toJSON: () => box }) as
        unknown as DOMRect;
    if (testid === "roadmap-strip-track") return box(0, 800);
    if (testid === "roadmap-strip-ruler") return box(0, 100);
    return box(0, 0);
  };
}

async function mountWithVelocity(velocity: Record<string, unknown>): Promise<void> {
  const okResponse = (body: unknown): Response =>
    ({ ok: true, status: 200, json: async () => structuredClone(body) }) as unknown as Response;
  await mountUi({
    pathname: `/p/${KEY}`,
    beforeBoot: installLayout,
    fetch: (url: string) => {
      if (/\/analytics\/velocity/.test(url)) return okResponse(velocity);
      if (/\/analytics\/burndown/.test(url)) return okResponse(BURNDOWN_BODY);
      if (/\/analytics\/forecast/.test(url)) return okResponse(FORECAST_BODY);
      if (/\/release-proposals/.test(url)) return okResponse({ ok: true, proposals: [PROPOSED], totalCount: 1 });
      if (/\/releases/.test(url)) return okResponse({ ok: true, releases: [] });
      if (/\/queue/.test(url)) return okResponse({ ok: true, entries: QUEUE });
      if (/\/plans/.test(url)) return okResponse({ ok: true, plans: [] });
      if (url.includes("/api/v2/projects")) {
        return okResponse({
          ok: true,
          projects: [
            { key: KEY, name: KEY, type: "backend", agentsOnline: 0, agentsTotal: 0, active: true, lastActivity: Date.now() },
          ],
        });
      }
      if (url.includes("/api/v2/agents")) return okResponse({ ok: true, agents: [] });
      if (url.includes("/api/v2/events")) return okResponse({ ok: true, events: [] });
      if (url.includes("/api/v2/health")) return okResponse({ ok: true, version: "2.0.0-test", counts: { events: 0 } });
      throw new Error(`velocity-day-view-draws-the-last-seven-days.test.ts: unexpected fetch url ${url}`);
    },
  });
}

afterEach(async () => {
  await unmountUi();
});

function text(el: Element | null): string {
  return (el?.textContent ?? "").replace(/\s+/g, " ").trim();
}

function velocityCard(): Element {
  const card = document.querySelector('[data-testid="project-velocity"]');
  expect(card, 'no [data-testid="project-velocity"] card').not.toBeNull();
  return card!;
}

function barsContainer(): HTMLElement {
  const bars = velocityCard().querySelector('[data-testid="velocity-bars"]');
  expect(bars, 'no [data-testid="velocity-bars"] in the Velocity card').not.toBeNull();
  return bars as HTMLElement;
}

function drawnBars(): HTMLElement[] {
  return [...barsContainer().querySelectorAll<HTMLElement>(".app-velocity-bar")];
}

function dashedLine(): HTMLElement {
  const lines = barsContainer().querySelectorAll<HTMLElement>(".app-velocity-mean");
  expect(lines.length).toBe(1);
  return lines[0]!;
}

/** The card's meta lines, in order (the flow line excluded): the covers line
 *  above the bars, then the meta line under them. */
function metaLines(): string[] {
  return [...velocityCard().querySelectorAll(".app-card-meta")]
    .filter((el) => !el.classList.contains("app-velocity-flow"))
    .map((el) => text(el));
}

const titleOf = (d: VelocityDay): string => `${d.day} · ${d.points} pts`;

describe("the Velocity card's day view draws the last seven days of a release", () => {
  test("a ten-day release draws exactly seven bars, the last seven server days in order with their titles unchanged", async () => {
    await mountWithVelocity(LONG_BODY);
    const bars = drawnBars();
    expect(bars.length).toBe(7);
    expect(bars.map((b) => b.getAttribute("title"))).toEqual([
      "2026-03-04 · 1 pts",
      "2026-03-05 · 2 pts",
      "2026-03-06 · 0 pts",
      "2026-03-07 · 3 pts",
      "2026-03-08 · 4 pts",
      "2026-03-09 · 1 pts",
      "2026-03-10 · 5 pts",
    ]);
    // The three oldest days are not drawn.
    const titles = bars.map((b) => b.getAttribute("title"));
    for (const dropped of LONG_DAYS.slice(0, 3)) expect(titles).not.toContain(titleOf(dropped));
  });

  test("a ten-day release keeps the release's figure and covers line, and reads its meta line over the drawn span", async () => {
    await mountWithVelocity(LONG_BODY);
    const cardText = text(velocityCard());
    expect(cardText).toContain("4 pts / day");
    expect(metaLines()).toEqual([
      `${RELEASE} so far · 10 days · 40 pts`,
      "last 7 days · 3/04 … 3/10 · dashed = the release's rate · today counts",
    ]);
    // Never the old span from the release's first day, nor the old caption.
    expect(cardText).not.toContain("3/01 …");
    expect(cardText).not.toContain("dashed = the rate ·");
  });

  test("a ten-day release labels its bars as the last seven days", async () => {
    await mountWithVelocity(LONG_BODY);
    expect(barsContainer().getAttribute("role")).toBe("img");
    expect(barsContainer().getAttribute("aria-label")).toBe(
      `story points of ${RELEASE} merged per day over the last 7 days`,
    );
  });

  test("a ten-day release scales its bars and its dashed line over the rate and the seven drawn days only", async () => {
    await mountWithVelocity(LONG_BODY);
    // top = max(1, 4, 5) = 5, not the 9 of a dropped day.
    expect(drawnBars().map((b) => b.style.height)).toEqual(["20%", "40%", "0%", "60%", "80%", "20%", "100%"]);
    expect(dashedLine().style.bottom).toBe("80%");
  });

  test("a release whose rate is above every drawn day draws its dashed line at the top of the chart, on the rate's scale", async () => {
    await mountWithVelocity(HIGH_RATE_BODY);
    const bars = drawnBars();
    expect(bars.length).toBe(7);
    expect(bars.map((b) => b.getAttribute("title"))).toEqual(HIGH_RATE_DAYS.slice(2).map(titleOf));
    // top = max(1, 62/9, 2) = 62/9: the line sits at 100 %, within the chart.
    expect(dashedLine().style.bottom).toBe("100%");
    expect(bars.map((b) => b.style.height)).toEqual(["0%", "15%", "29%", "15%", "0%", "29%", "15%"]);
    // The figure stays the release's own rate since it started.
    expect(text(velocityCard())).toContain("6.9 pts / day");
    expect(metaLines()).toEqual([
      `${RELEASE} so far · 9 days · 62 pts`,
      "last 7 days · 4/03 … 4/09 · dashed = the release's rate · today counts",
    ]);
  });

  test("a four-day release draws one bar per day since it started and names its four days", async () => {
    await mountWithVelocity(SHORT_BODY);
    const bars = drawnBars();
    expect(bars.length).toBe(4);
    expect(bars.map((b) => b.getAttribute("title"))).toEqual([
      "2026-05-01 · 3 pts",
      "2026-05-02 · 0 pts",
      "2026-05-03 · 5 pts",
      "2026-05-04 · 2 pts",
    ]);
    expect(bars.map((b) => b.style.height)).toEqual(["60%", "0%", "100%", "40%"]);
    expect(dashedLine().style.bottom).toBe("50%");
    expect(text(velocityCard())).toContain("2.5 pts / day");
    expect(metaLines()).toEqual([
      `${RELEASE} so far · 4 days · 10 pts`,
      "last 4 days · 5/01 … 5/04 · dashed = the release's rate · today counts",
    ]);
    expect(barsContainer().getAttribute("aria-label")).toBe(
      `story points of ${RELEASE} merged per day over the last 4 days`,
    );
  });

  test("a release that started today draws its one bar and reads one day, singular", async () => {
    await mountWithVelocity(ONE_DAY_BODY);
    const bars = drawnBars();
    expect(bars.length).toBe(1);
    expect(bars[0]!.getAttribute("title")).toBe("2026-06-01 · 3 pts");
    expect(metaLines()).toEqual([
      `${RELEASE} so far · 1 day · 3 pts`,
      "last 1 day · 6/01 … 6/01 · dashed = the release's rate · today counts",
    ]);
    expect(barsContainer().getAttribute("aria-label")).toBe(
      `story points of ${RELEASE} merged per day over the last 1 day`,
    );
  });
});
