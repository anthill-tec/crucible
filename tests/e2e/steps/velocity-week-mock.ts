// The velocity read, intercepted in the route's own answer shape (DN §9,
// amended 2026-12-22): the project's week, last week's days, the last six
// weeks, the points in progress and the flow, and with `?release=` the
// release's line. A fresh board cannot be seeded with weeks of merge history,
// and the server's answer is proved by its own route tests; what the features
// using this mock read is the page.
//
// The figures are the board's own on Tuesday 2026-12-22 (storyboard F40,
// F41): 8 points this week, last week 86, the six weeks 67 111 121 10 86 8,
// and the release under way at 4.0 a day against the 8.7 it needs.
import type { Page } from "@playwright/test";

export interface DayPoints {
  day: string;
  points: number;
}

const DAY_MS = 86_400_000;

function days(from: string, points: number[]): DayPoints[] {
  const start = Date.parse(`${from}T00:00:00Z`);
  return points.map((p, i) => ({ day: new Date(start + i * DAY_MS).toISOString().slice(0, 10), points: p }));
}

/** This week: Monday to today (Tuesday). */
export const THIS_WEEK_DAYS = days("2026-12-21", [0, 8]);
/** Last week: Monday to Sunday. */
export const LAST_WEEK_DAYS = days("2026-12-14", [30, 16, 0, 20, 10, 0, 10]);
/** The days view's seven days, Monday to Sunday. */
export const WEEK_DAYS = days("2026-12-21", [0, 0, 0, 0, 0, 0, 0]).map((d) => d.day);

export function projectWeekAnswer(release: string | null): Record<string, unknown> {
  const project = {
    ok: true,
    week: { start: "2026-12-21", points: 8, days: THIS_WEEK_DAYS },
    lastWeek: { start: "2026-12-14", points: 86, days: LAST_WEEK_DAYS },
    weeks: ["2026-11-16", "2026-11-23", "2026-11-30", "2026-12-07", "2026-12-14", "2026-12-21"].map((start, i) => ({
      start,
      points: [67, 111, 121, 10, 86, 8][i],
    })),
    inProgress: { points: 8, crs: [{ cr: "WEEK-332", points: 8, cyclesDone: 4, cyclesPlanned: 5 }] },
    flow: { execMsPerCycle: 300_000, gateMsPerCycle: 3_240_000, sampleCycles: 12 },
  };
  if (release === null) return project;
  return {
    ...project,
    release,
    startTs: Date.parse("2026-12-21T04:00:00Z"),
    pointsPerDay: 4,
    days: THIS_WEEK_DAYS,
    sampleDays: 2,
    stage: "under-way",
    totalPoints: 60,
    pointsLeft: 52,
    target: Date.parse("2026-12-27T00:00:00Z") / 1000,
    daysLeft: 6,
    paceNeeded: 52 / 6,
  };
}

/** Answers every velocity read of `projectKey` with the week above. */
export async function routeProjectWeek(page: Page, projectKey: string): Promise<void> {
  await page.route(`**/api/v2/projects/${projectKey}/analytics/velocity*`, async (route) => {
    const url = new URL(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(projectWeekAnswer(url.searchParams.get("release"))),
    });
  });
}
