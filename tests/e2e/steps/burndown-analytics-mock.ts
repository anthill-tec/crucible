// CR-CRU-160 §S2/§S3 — network-level test doubles for the two release
// analytics reads `refetchAnalytics` makes (public/app.js): GET
// …/analytics/burndown and …/analytics/forecast.
//
// WHY A MOCK, NOT THE REAL ROUTES (documented so a later reader does not
// "fix" this into a flaky real-time fixture): a DATED forecast needs >= 3
// REAL completed calendar weeks of pointed-merge history
// (`VELOCITY_WINDOW_WEEKS`, src/analytics.ts `weeklyVelocity`/`forecast`),
// and every merge's `closedAt` is stamped with the LIVE server's
// `Date.now()` at close time (`src/store.ts` `closePlan`, confirmed —
// `const closedAt = Date.now();` — no body field overrides it) and the
// forecast route itself reads `now: Date.now()` (`src/v2.ts`
// `handleAnalyticsForecast`, confirmed — only `seed` is test-only, no `now`
// override). No HTTP door can backdate a merge, so no sequence of real
// `queue/plan` + close posts inside one short-lived e2e scenario can ever
// produce `history.length >= 3`: that is three real weeks of wall-clock
// time, not three API calls. A dated-forecast / many-step fixture is
// therefore UNREACHABLE through the real routes in e2e test time — this is
// the one, deliberate seam where these scenarios intercept the two READ
// responses instead of trying to manufacture them live. Everything else
// (project, agent, release proposal, CR membership, navigation, the tab
// click, the pane open, uPlot, the draw hook, the DOM it produces) is the
// real, unmodified client/server code under test; only the JSON these two
// GETs would have answered is replaced, each still shaped exactly like the
// real `BurndownPayload`/`ForecastPayload` (src/analytics.ts) the real
// server returns, with the real request's own `release` query param echoed
// back — never hard-coded — so `isBurndownBody`/`isForecastBody`'s
// `body.release === release` check (public/app.js) still holds for
// whatever release the real CR-queue/release-proposal steps actually
// created.
import type { Page } from "@playwright/test";

export interface BurndownStepFixture {
  ts: number;
  remaining: number;
  event: string;
  cr: string;
  delta: number;
}

export interface BurndownFixture {
  committedPoints: number;
  target?: number;
  ideal?: Array<{ ts: number; remaining: number }>;
  points: BurndownStepFixture[];
  unpointed: string[];
}

export interface ForecastFixture {
  remainingPoints: number;
  p50Ts?: number;
  p80Ts?: number;
  scheduleHealth?: string;
  sampleDays: number;
  status: "ok" | "insufficient_history" | "unpointed" | "shipped";
  unpointed?: string[];
  /** A shipped release's ship date, epoch SECONDS. */
  deliveredAt?: number;
  /** A shipped release's outcome against its declared target; absent with no target. */
  outcome?: "ahead" | "on-time" | "behind";
  /** Whole UTC calendar days between the ship day and the target day, never negative. */
  outcomeDays?: number;
}

const DAY_MS = 86_400_000;

/**
 * Mirrors the ONE production formatter these scenarios' expectations must
 * match: `shortDay` (public/app.js) = `L.formatReleaseDate(ms / 1000).slice(5)`,
 * and `formatReleaseDate` is documented (public/app-logic.d.mts) as "epoch
 * SECONDS in, ISO `YYYY-MM-DD` out" — i.e. the plain UTC calendar day. `.slice(5)`
 * keeps `MM-DD`.
 */
export function shortDay(ms: number): string {
  return new Date(ms).toISOString().slice(5, 10);
}

/** Mirrors `fmtPoints` (public/app.js): whole numbers print whole. */
export function fmtPoints(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/**
 * Mirrors the EXACT text `drawLabel` builds for one burndown step
 * (public/app.js, inside `burndownOptions`'s draw hook):
 * `` `${sign}${fmtPoints(Math.abs(delta))} · ${cr} ${event}` `` — the sign is
 * U+2212 MINUS SIGN for a negative delta (never the ASCII hyphen), matching
 * §S3's own example verbatim: "shows its full label (`−8 · CR-CRU-015
 * merged`)".
 */
export function stepLabelText(step: BurndownStepFixture): string {
  const sign = step.delta > 0 ? "+" : "\u2212";
  return `${sign}${fmtPoints(Math.abs(step.delta))} · ${step.cr} ${step.event}`;
}

/** Installs the two read-response doubles for `projectKey`, scoped to it so
 * concurrent/other scenarios' projects are never touched. */
async function routeAnalytics(
  page: Page,
  projectKey: string,
  burndown: BurndownFixture,
  forecast: ForecastFixture,
): Promise<void> {
  await page.route(
    `**/api/v2/projects/${projectKey}/analytics/burndown*`,
    async (route) => {
      const url = new URL(route.request().url());
      const release = url.searchParams.get("release") ?? "";
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, release, ...burndown }),
      });
    },
  );
  await page.route(
    `**/api/v2/projects/${projectKey}/analytics/forecast*`,
    async (route) => {
      const url = new URL(route.request().url());
      const release = url.searchParams.get("release") ?? "";
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, release, ...forecast }),
      });
    },
  );
}

export interface ProjectionLabelExpectations {
  today: string;
  p50: string;
  p80: string;
  target: string;
}

// CR-CRU-161 §S4/AC4 — the dated-forecast trace geometry's own anchors:
// GREEN's `data-p50-line`/`data-p80-line` describe what uPlot actually drew
// for each trace (CSS-px vertices, same local space as `data-actual-line`),
// starting at the today marker and ending on the zero line at the trace's
// OWN date. A test cannot replicate uPlot's internal scale/padding math, so
// it instead derives the expected pixel for an arbitrary date by linearly
// interpolating between two points uPlot ALREADY placed on the very same
// shared x (time) scale — the drawn actual line's first real point and its
// last (today). That interpolation needs the real timestamps behind those
// two points, plus the forecast's own p50Ts/p80Ts — not reconstructable from
// the rendered DOM alone — hence this fixture now also returns `trace`.
export interface BurndownTraceExpectation {
  /** The real timestamp (ms) of the burndown's own "today" point — the
   *  same instant `mockDatedForecast` stamped onto the fixture's remaining
   *  point and the forecast's own `now`. */
  todayTs: number;
  /** The real timestamp (ms) of the fixture's first (oldest) burndown
   *  point — a second, distinct known point on the same x scale. */
  firstPointTs: number;
  p50Ts: number;
  p80Ts: number;
}

export interface DatedForecastExpectations extends ProjectionLabelExpectations {
  trace: BurndownTraceExpectation;
}

/** A small dated-forecast fixture: one merge step, a future P50/P80/target.
 *  P50Ts and P80Ts are deliberately DIFFERENT dates (7 days apart) so a
 *  dated forecast's two traces never collapse onto the same end x — the
 *  exact precondition CR-CRU-161 §S4/AC4 requires. */
export async function mockDatedForecast(
  page: Page,
  projectKey: string,
): Promise<DatedForecastExpectations> {
  const now = Date.now();
  const remaining = 30;
  const firstPointTs = now - 10 * DAY_MS;
  const burndown: BurndownFixture = {
    committedPoints: 48,
    target: Math.floor((now + 15 * DAY_MS) / 1000),
    points: [
      { ts: firstPointTs, remaining: 48, event: "start", cr: "CR-FIX-000", delta: 0 },
      { ts: now - 4 * DAY_MS, remaining, event: "merged", cr: "CR-FIX-001", delta: -18 },
    ],
    unpointed: [],
  };
  const p50Ts = now + 7 * DAY_MS;
  const p80Ts = now + 14 * DAY_MS;
  const forecast: ForecastFixture = {
    remainingPoints: remaining,
    p50Ts,
    p80Ts,
    sampleDays: 3,
    status: "ok",
  };
  await routeAnalytics(page, projectKey, burndown, forecast);
  return {
    today: `← today · ${fmtPoints(remaining)} pts`,
    p50: `P50 ${shortDay(p50Ts)}`,
    p80: `P80 ${shortDay(p80Ts)}`,
    target: `target ${shortDay((burndown.target as number) * 1000)}`,
    trace: { todayTs: now, firstPointTs, p50Ts, p80Ts },
  };
}

export interface RefusalExpectation {
  mustContain: string[];
}

/** A forecast that refuses with `insufficient_history` — the confidence gate
 * (DN §7, amended 2026-12-22): no pointed CR of the project merged in its last
 * 14 days. A BINARY gate, not the old "N of 3 weeks" sample-count one. */
export async function mockRefusedInsufficientHistory(
  page: Page,
  projectKey: string,
): Promise<RefusalExpectation> {
  const now = Date.now();
  const burndown: BurndownFixture = {
    committedPoints: 10,
    points: [{ ts: now - 2 * DAY_MS, remaining: 10, event: "start", cr: "CR-FIX-000", delta: 0 }],
    unpointed: [],
  };
  const forecast: ForecastFixture = {
    remainingPoints: 10,
    sampleDays: 14,
    status: "insufficient_history",
  };
  await routeAnalytics(page, projectKey, burndown, forecast);
  // Specific to THIS refusal: what the gate rests on (DN §7) — no pointed CR
  // of the project merged in the days it samples — never a generic "no
  // forecast" string a no-op stub could print for either refusal kind.
  return { mustContain: ["pointed CR of the project", "14 days"] };
}

/** A forecast that refuses with `unpointed` — naming the unpointed CRs. */
export async function mockRefusedUnpointed(
  page: Page,
  projectKey: string,
): Promise<RefusalExpectation> {
  const now = Date.now();
  const unpointed = ["CR-FIX-009", "CR-FIX-010"];
  const burndown: BurndownFixture = {
    committedPoints: 10,
    points: [{ ts: now - 2 * DAY_MS, remaining: 10, event: "start", cr: "CR-FIX-000", delta: 0 }],
    unpointed,
  };
  const forecast: ForecastFixture = {
    remainingPoints: 10,
    sampleDays: 3,
    status: "unpointed",
    unpointed,
  };
  await routeAnalytics(page, projectKey, burndown, forecast);
  // Specific to THIS refusal: every unpointed CR actually answered, never a
  // generic "no forecast" string a no-op stub could print for either
  // refusal kind.
  return { mustContain: unpointed };
}

/** How a shipped fixture's ship day stands against its target day. */
export type ShipOutcomeFixture =
  | { outcome: "ahead"; days: number }
  | { outcome: "behind"; days: number }
  | { outcome: "on-time" }
  | { outcome: "none" };

export interface ShippedForecastExpectation {
  /** The ship instant (ms): the release's final merge, the forecast's `deliveredAt`. */
  shipTs: number;
  /** The ship day as the page prints it (`MM-DD`, the UTC day). */
  shipDay: string;
  /** The target day as the page prints it (`MM-DD`), or null with no target declared. */
  targetDay: string | null;
  outcome: ShipOutcomeFixture;
  /** The full label of the final merge step, the one standing at the ship instant. */
  finalStepText: string;
}

/** A release that shipped three days ago, at noon UTC, on its final merge.
 *  The burndown route knows nothing of shipping and answers its points as
 *  recorded, a CR planned in a day after the ship among them, so a chart
 *  that drew past the ship would draw it; the forecast route answers the real shipped shape: `status:
 *  "shipped"`, `deliveredAt` (epoch seconds), and `outcome`/`outcomeDays`
 *  only when a target is declared — no P50, P80 or `scheduleHealth`. The
 *  target day is placed by `outcome` against the ship's UTC day. */
export async function mockShippedForecast(
  page: Page,
  projectKey: string,
  outcome: ShipOutcomeFixture,
): Promise<ShippedForecastExpectation> {
  const now = Date.now();
  const shipDayStart = Math.floor((now - 3 * DAY_MS) / DAY_MS) * DAY_MS;
  const shipTs = shipDayStart + 12 * 3_600_000;
  let targetMs: number | null = null;
  if (outcome.outcome === "ahead") targetMs = shipDayStart + outcome.days * DAY_MS + 9 * 3_600_000;
  if (outcome.outcome === "behind") targetMs = shipDayStart - outcome.days * DAY_MS + 9 * 3_600_000;
  // The same UTC day, a different hour: the outcome is judged by the day.
  if (outcome.outcome === "on-time") targetMs = shipDayStart + 20 * 3_600_000;
  const startTs = shipTs - 10 * DAY_MS;
  const finalStep: BurndownStepFixture = { ts: shipTs, remaining: 0, event: "merged", cr: "CR-FIX-102", delta: -30 };
  const burndown: BurndownFixture = {
    committedPoints: 48,
    points: [
      { ts: startTs, remaining: 48, event: "start", cr: "CR-FIX-100", delta: 0 },
      { ts: shipTs - 6 * DAY_MS, remaining: 30, event: "merged", cr: "CR-FIX-101", delta: -18 },
      finalStep,
      { ts: shipTs + DAY_MS, remaining: 5, event: "planned", cr: "CR-FIX-103", delta: 5 },
    ],
    unpointed: [],
  };
  if (targetMs !== null) {
    burndown.target = Math.floor(targetMs / 1000);
    burndown.ideal = [
      { ts: startTs, remaining: 48 },
      { ts: burndown.target * 1000, remaining: 0 },
    ];
  }
  const forecast: ForecastFixture = {
    remainingPoints: 0,
    sampleDays: 3,
    status: "shipped",
    deliveredAt: Math.floor(shipTs / 1000),
  };
  if (outcome.outcome === "ahead" || outcome.outcome === "behind") {
    forecast.outcome = outcome.outcome;
    forecast.outcomeDays = outcome.days;
  }
  if (outcome.outcome === "on-time") {
    forecast.outcome = "on-time";
    forecast.outcomeDays = 0;
  }
  await routeAnalytics(page, projectKey, burndown, forecast);
  return {
    shipTs,
    shipDay: shortDay(shipTs),
    targetDay: targetMs === null ? null : shortDay(targetMs),
    outcome,
    finalStepText: stepLabelText(finalStep),
  };
}

export interface ManyStepsFixtureResult {
  labels: ProjectionLabelExpectations;
  steps: BurndownStepFixture[];
}

/** A 63-step history (AC4) — every point a labelable merge/scope step (no
 * `start`/zero-delta point consumes one of the 63), spread across ~70 days
 * so the chart MUST decide, for each, whether it fits. */
export async function mockManyStepsDatedForecast(
  page: Page,
  projectKey: string,
): Promise<ManyStepsFixtureResult> {
  const now = Date.now();
  const start = now - 70 * DAY_MS;
  let remaining = 150;
  const points: BurndownStepFixture[] = [];
  for (let i = 0; i < 63; i++) {
    const ts = start + i * DAY_MS + (i % 5) * 3_600_000;
    const isScope = i % 11 === 0;
    const delta = isScope ? 3 + (i % 5) : -(2 + (i % 4));
    remaining = Math.max(2, remaining + delta);
    points.push({
      ts,
      remaining,
      event: isScope ? "scope added" : "merged",
      cr: `CR-FIX-${String(i + 1).padStart(3, "0")}`,
      delta,
    });
  }
  const burndown: BurndownFixture = {
    committedPoints: 150,
    target: Math.floor((now + 10 * DAY_MS) / 1000),
    points,
    unpointed: [],
  };
  const p50Ts = now + 6 * DAY_MS;
  const p80Ts = now + 12 * DAY_MS;
  const forecast: ForecastFixture = {
    remainingPoints: remaining,
    p50Ts,
    p80Ts,
    sampleDays: 3,
    status: "ok",
  };
  await routeAnalytics(page, projectKey, burndown, forecast);
  return {
    labels: {
      today: `← today · ${fmtPoints(remaining)} pts`,
      p50: `P50 ${shortDay(p50Ts)}`,
      p80: `P80 ${shortDay(p80Ts)}`,
      target: `target ${shortDay((burndown.target as number) * 1000)}`,
    },
    steps: points,
  };
}

/** A release read from its first cycle (DN §6, amended 2026-12-22;
 *  storyboard F42): 60 points planned when work began, 8 merged a day and a
 *  half ago, 5 more planned in half a day ago, and with a target (a calendar
 *  date five days on, answered as its UTC midnight, as the board answers a
 *  declared target) its ideal line from the 60 at the start to 0 at that
 *  instant, as the route answers it. `not-started` is a
 *  release with no activated cycle: its 60 planned points, no steps and no
 *  ideal line, with the target still declared. */
export type FirstCycleVariant = "under-way" | "no-target" | "not-started";

export interface FirstCycleExpectation {
  committed: number;
  startTs: number;
  mergeTs: number;
  addedTs: number;
  /** The target instant (ms) as answered: its date's UTC midnight; null with no target declared. */
  targetTs: number | null;
  /** The end of the target's day on this board (no zone set: UTC), ms; null with no target declared. */
  targetDayEndTs: number | null;
}

export async function mockReleaseFromItsFirstCycle(
  page: Page,
  projectKey: string,
  variant: FirstCycleVariant,
): Promise<FirstCycleExpectation> {
  const now = Date.now();
  const startTs = now - 2 * DAY_MS;
  const mergeTs = now - 1.5 * DAY_MS;
  const addedTs = now - 0.5 * DAY_MS;
  const targetDay = Math.floor((now + 5 * DAY_MS) / DAY_MS) * DAY_MS;
  const target = variant === "no-target" ? undefined : targetDay / 1000;
  const targetTs = target === undefined ? null : target * 1000;
  const targetDayEndTs = target === undefined ? null : targetDay + DAY_MS;
  const burndown: BurndownFixture & { totalPoints: number } =
    variant === "not-started"
      ? { committedPoints: 60, totalPoints: 60, target, points: [], unpointed: [] }
      : {
          committedPoints: 60,
          totalPoints: 65,
          target,
          ...(targetTs === null
            ? {}
            : {
                ideal: [
                  { ts: startTs, remaining: 60 },
                  { ts: targetTs, remaining: 0 },
                ],
              }),
          points: [
            { ts: startTs, remaining: 60, event: "start", cr: "CR-FIX-301", delta: 0 },
            { ts: mergeTs, remaining: 52, event: "merged", cr: "CR-FIX-332", delta: -8 },
            { ts: addedTs, remaining: 57, event: "planned", cr: "CR-FIX-340", delta: 5 },
          ],
          unpointed: [],
        };
  const forecast: ForecastFixture = {
    remainingPoints: variant === "not-started" ? 60 : 57,
    sampleDays: 14,
    status: "insufficient_history",
  };
  await routeAnalytics(page, projectKey, burndown, forecast);
  return { committed: 60, startTs, mergeTs, addedTs, targetTs, targetDayEndTs };
}
