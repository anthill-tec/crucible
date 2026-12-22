// The Velocity card reads the project's week first: every point the project
// merged since Monday, local time, whatever the release, drawn Monday to
// Sunday over last week's days, or as the last six weeks. Beneath it, the
// points in progress on their own line, then the focused release's pace beside
// the pace it needs, then the flow. Storyboard F40 and F41;
// docs/research/DN-crucible-analytics.md §5 and §10.
//
// The page draws the velocity answer (GET …/analytics/velocity, DN §9) as it
// is answered. The card's parts, by test id:
//   project-velocity            the card
//   velocity-this-week          the main number, `N pts this week`
//   velocity-view-day / -week   the days | weeks switch
//   velocity-week-span          days view: the week's span, last week's total
//                               and last week's points by the same weekday
//   velocity-weeks-average      weeks view: the full weeks before this one and
//                               their average
//   velocity-bars               the bars, `role="img"` with an `aria-label`
//   velocity-day-slot           days view, one per day Monday to Sunday,
//                               `data-day` its local date, holding
//                               `velocity-day-bar` (this week's bar; none for a
//                               day still to come), `velocity-day-last` (last
//                               week's same day, outlined) and
//                               `velocity-day-points`
//   velocity-week-slot          weeks view, one per week, `data-week` its
//                               Monday, `data-open="true"` on this week alone,
//                               holding `velocity-week-points` and
//                               `velocity-week-label`
//   velocity-in-progress        the points in progress
//   velocity-release            the focused release's line, `data-stage` the
//                               answer's `stage`, holding `velocity-release-pace`
//                               and, where the answer has one,
//                               `velocity-release-needed` (`data-tone` amber
//                               when the pace is below it, green when not)
//   velocity-flow               the flow line
//
// Which days are still to come is read from the answer's own `week` (Monday to
// today), never from the browser's clock. Bar heights are compared as ratios,
// so any one scale shared by this week and last week satisfies them.
//
// The board's own figures on Tuesday 2026-12-22 (F40, F41): 8 points this
// week, last week 86 (46 by Tuesday), the six weeks 67 111 121 10 86 8, and
// 1.1.0 at 4.0 a day against the 8.7 it needs, 52 of 60 left, day 2, 6 days to
// 27 Dec.
import { describe, test, expect, afterEach } from "bun:test";
import { mountUi, unmountUi, uiFetchLog, settleReads } from "../helpers/ui-mount";
import { installChartLibraryFake } from "../helpers/chart-library-fake";

const KEY = "velocity-projects-week-key";
const KOLKATA = "Asia/Kolkata";

interface DayPoints {
  day: string;
  points: number;
}

type Body = Record<string, unknown>;

const days = (from: string, points: number[]): DayPoints[] => {
  const start = Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)) - 1, Number(from.slice(8, 10)));
  return points.map((p, i) => ({ day: new Date(start + i * 86_400_000).toISOString().slice(0, 10), points: p }));
};

/** A calendar date as the answer carries a target: its UTC midnight, epoch seconds. */
const dateSeconds = (iso: string): number =>
  Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / 1000;

// ── The project's week, as the answer reads it on Tuesday 2026-12-22 ─────────

const WEEK = { start: "2026-12-21", points: 8, days: days("2026-12-21", [0, 8]) };
const LAST_WEEK = { start: "2026-12-14", points: 86, days: days("2026-12-14", [30, 16, 0, 20, 10, 0, 10]) };
const WEEK_MONDAYS = ["2026-11-16", "2026-11-23", "2026-11-30", "2026-12-07", "2026-12-14", "2026-12-21"];
const WEEKS = WEEK_MONDAYS.map((start, i) => ({ start, points: [67, 111, 121, 10, 86, 8][i] }));
/** exec 5m, gate 54m per cycle. */
const FLOW = { execMsPerCycle: 300_000, gateMsPerCycle: 3_240_000, sampleCycles: 12 };

const NOTHING_IN_PROGRESS = { points: 0, crs: [] };
const ONE_IN_PROGRESS = { points: 8, crs: [{ cr: "WK-332", points: 8, cyclesDone: 4, cyclesPlanned: 5 }] };
/** 8 + 5 points, the unpointed one adding none; cycles 1 + 2 + 0 done of 3 + 2 + 1. */
const SEVERAL_IN_PROGRESS = {
  points: 13,
  crs: [
    { cr: "CR-WK-ALPHA", points: 8, cyclesDone: 1, cyclesPlanned: 3 },
    { cr: "CR-WK-BETA", points: 5, cyclesDone: 2, cyclesPlanned: 2 },
    { cr: "CR-WK-UNPOINTED", cyclesDone: 0, cyclesPlanned: 1 },
  ],
};

// ── The release lines ───────────────────────────────────────────────────────

/** 1.1.0, under way and slower than it needs: 8 points over 2 days is 4.0;
 *  52 left over the 6 days to 27 Dec, today included, is 8.7. */
const SLOWER: Body = {
  release: "1.1.0",
  startTs: Date.UTC(2026, 11, 21, 4, 0),
  pointsPerDay: 4,
  days: days("2026-12-21", [0, 8]),
  sampleDays: 2,
  stage: "under-way",
  totalPoints: 60,
  pointsLeft: 52,
  target: dateSeconds("2026-12-27"),
  daysLeft: 6,
  paceNeeded: 52 / 6,
};

/** 1.0.0 on the evening of Tue 15 Dec: 14.0 a day against the 2.2 it needs. */
const AHEAD: Body = {
  release: "1.0.0",
  startTs: Date.UTC(2026, 11, 12, 4, 0),
  pointsPerDay: 14,
  days: days("2026-12-12", [10, 20, 12, 14]),
  sampleDays: 4,
  stage: "under-way",
  totalPoints: 76,
  pointsLeft: 20,
  target: dateSeconds("2026-12-23"),
  daysLeft: 9,
  paceNeeded: 20 / 9,
};

/** 1.0.0 shipped at 20:00 UTC on 12-17, 01:30 on 12-18 in Kolkata: 88 points in
 *  7 days is 12.6 a day, 5 days ahead of its 23 Dec target. */
const SHIPPED: Body = {
  release: "1.0.0",
  startTs: Date.UTC(2026, 11, 11, 4, 0),
  pointsPerDay: 88 / 7,
  days: days("2026-12-11", [8, 20, 12, 16, 10, 14, 8]),
  sampleDays: 7,
  stage: "shipped",
  totalPoints: 88,
  pointsLeft: 0,
  target: dateSeconds("2026-12-23"),
  deliveredAt: Date.UTC(2026, 11, 17, 20, 0) / 1000,
  outcome: "ahead",
  outcomeDays: 5,
};

/** 1.2.0, planned with no cycle started yet. */
const NOT_STARTED: Body = {
  release: "1.2.0",
  days: [],
  sampleDays: 0,
  stage: "not-started",
  totalPoints: 20,
  pointsLeft: 20,
};

/** 1.2.0 not started, against a declared 27 Dec target, as a board answering
 *  a needed pace before the start answers it: 21 points over 6 days. */
const NOT_STARTED_WITH_TARGET: Body = {
  ...NOT_STARTED,
  totalPoints: 21,
  pointsLeft: 21,
  target: dateSeconds("2026-12-27"),
  daysLeft: 6,
  paceNeeded: 21 / 6,
};

/** 1.1.0 under way with no declared target. */
const NO_TARGET: Body = {
  release: "1.1.0",
  startTs: Date.UTC(2026, 11, 21, 4, 0),
  pointsPerDay: 4,
  days: days("2026-12-21", [0, 8]),
  sampleDays: 2,
  stage: "under-way",
  totalPoints: 60,
  pointsLeft: 52,
};

/** 1.1.0 under way whose target, 20 Dec, has gone by. */
const TARGET_PASSED: Body = { ...NO_TARGET, target: dateSeconds("2026-12-20") };

// ── The board ───────────────────────────────────────────────────────────────

interface BoardOpts {
  /** The releases proposed, in focus order; none puts no release in focus. */
  proposals: string[];
  /** Each release's line, by label; a release with none answers 500. */
  lines?: Record<string, Body>;
  inProgress?: Body;
  /** Path after `/p/<key>`; the Workflow tab when omitted. */
  tab?: string;
}

const ok = (body: unknown): Response =>
  ({ ok: true, status: 200, json: async () => structuredClone(body) }) as unknown as Response;
const failed = (status: number): Response =>
  ({ ok: false, status, json: async () => ({ ok: false, error: "fixture" }) }) as unknown as Response;

function projectWeek(inProgress: Body): Body {
  return { ok: true, week: WEEK, lastWeek: LAST_WEEK, weeks: WEEKS, inProgress, flow: FLOW };
}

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

async function mountBoard(opts: BoardOpts): Promise<void> {
  const inProgress = opts.inProgress ?? SEVERAL_IN_PROGRESS;
  const lines = opts.lines ?? {};
  const proposals = opts.proposals.map((label, i) => ({
    label,
    targetAt: dateSeconds("2027-01-31"),
    timestamp: 1_797_000_000 + i,
    waves: ["1"],
  }));
  await mountUi({
    pathname: `/p/${KEY}${opts.tab ?? ""}`,
    beforeBoot: () => {
      installChartLibraryFake();
      installLayout();
    },
    fetch: (url: string) => {
      if (/\/analytics\/velocity/.test(url)) {
        const release = new URL(url, "http://localhost").searchParams.get("release");
        if (release === null) return ok(projectWeek(inProgress));
        const line = lines[release];
        return line === undefined ? failed(500) : ok({ ...projectWeek(inProgress), ...line });
      }
      if (/\/analytics\/(burndown|forecast)/.test(url)) return failed(404);
      if (/\/release-proposals/.test(url)) return ok({ ok: true, proposals, totalCount: proposals.length });
      if (/\/releases/.test(url)) return ok({ ok: true, releases: [] });
      if (/\/queue/.test(url)) return ok({ ok: true, entries: [] });
      if (/\/plans/.test(url)) return ok({ ok: true, plans: [] });
      if (/\/milestones/.test(url)) return ok({ ok: true, milestones: [] });
      if (url.includes("/api/v2/projects")) {
        return ok({
          ok: true,
          projects: [
            { key: KEY, name: KEY, type: "backend", agentsOnline: 0, agentsTotal: 0, active: true, lastActivity: Date.now() },
          ],
        });
      }
      if (url.includes("/api/v2/agents")) return ok({ ok: true, agents: [] });
      if (url.includes("/api/v2/events")) return ok({ ok: true, events: [] });
      if (url.includes("/api/v2/health")) {
        return ok({ ok: true, version: "2.0.0-test", counts: { events: 0 }, timeZone: KOLKATA });
      }
      throw new Error(`velocity-card-reads-the-projects-week.test.ts: unexpected fetch url ${url}`);
    },
  });
}

afterEach(async () => {
  await unmountUi();
});

// ── Readers ─────────────────────────────────────────────────────────────────

const text = (el: Element | null | undefined): string => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

function card(): HTMLElement {
  const el = document.querySelector<HTMLElement>('[data-testid="project-velocity"]');
  if (el === null) throw new Error('no [data-testid="project-velocity"] card');
  return el;
}

function part(testid: string): HTMLElement {
  const el = card().querySelector<HTMLElement>(`[data-testid="${testid}"]`);
  if (el === null) throw new Error(`the Velocity card draws no [data-testid="${testid}"]`);
  return el;
}

const maybePart = (testid: string): HTMLElement | null =>
  card().querySelector<HTMLElement>(`[data-testid="${testid}"]`);

const daySlots = (): HTMLElement[] =>
  Array.from(card().querySelectorAll<HTMLElement>('[data-testid="velocity-day-slot"]'));
const weekSlots = (): HTMLElement[] =>
  Array.from(card().querySelectorAll<HTMLElement>('[data-testid="velocity-week-slot"]'));

function slotFor(dayIso: string): HTMLElement {
  const slot = daySlots().find((s) => s.getAttribute("data-day") === dayIso);
  if (slot === undefined) throw new Error(`the days view draws no slot for ${dayIso}`);
  return slot;
}

const pointsIn = (slot: HTMLElement, testid: string): string =>
  text(slot.querySelector(`[data-testid="${testid}"]`));

/** A drawn bar's height as a number, whatever the unit the card uses. */
function heightOf(slot: HTMLElement, testid: string): number {
  const bar = slot.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
  if (bar === null) throw new Error(`${slot.getAttribute("data-day")} draws no [data-testid="${testid}"]`);
  return Number.parseFloat(bar.style.height);
}

async function chooseWeeks(): Promise<void> {
  part("velocity-view-week").click();
  await settleReads();
}

async function clickGate(version: string): Promise<void> {
  const gate = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="roadmap-gate"]')).find(
    (g) => g.getAttribute("data-version") === version,
  );
  if (gate === undefined) throw new Error(`no strip gate rendered for ${version}`);
  gate.click();
  await settleReads();
}

// ── The project's week ──────────────────────────────────────────────────────

describe("the Velocity card's main number is the project's points this week", () => {
  test("with a release in focus it reads the week's 8 points, never the release's pace nor the 13 points in progress", async () => {
    await mountBoard({ proposals: ["1.1.0"], lines: { "1.1.0": SLOWER } });
    expect(text(part("velocity-this-week"))).toBe("8 pts this week");
  });

  test("the days view's span reads Mon 21 to Tue 22 Dec, last week's 86 points and the 46 last week had by Tuesday", async () => {
    await mountBoard({ proposals: ["1.1.0"], lines: { "1.1.0": SLOWER } });
    const span = text(part("velocity-week-span"));
    expect(span).toContain("Mon 21");
    expect(span).toContain("Tue 22 Dec");
    expect(span).toMatch(/\b86\b/);
    expect(span).toMatch(/\b46\b/);
  });
});

describe("the days view draws Monday to Sunday over last week's days", () => {
  test("it draws seven days, Monday 21 to Sunday 27 Dec, each over last week's same day outlined", async () => {
    await mountBoard({ proposals: ["1.1.0"], lines: { "1.1.0": SLOWER } });
    expect(daySlots().map((s) => s.getAttribute("data-day"))).toEqual(days("2026-12-21", [0, 0, 0, 0, 0, 0, 0]).map((d) => d.day));
    expect(daySlots().map((s) => s.querySelectorAll('[data-testid="velocity-day-last"]').length)).toEqual([1, 1, 1, 1, 1, 1, 1]);
    // Tuesday's 8 points stand at half of last Tuesday's 16, on one scale.
    const tuesday = slotFor("2026-12-22");
    expect(heightOf(tuesday, "velocity-day-bar") / heightOf(tuesday, "velocity-day-last")).toBeCloseTo(0.5, 2);
    // Last Monday's 30 stands at three times last Sunday's 10.
    expect(heightOf(slotFor("2026-12-21"), "velocity-day-last") / heightOf(slotFor("2026-12-27"), "velocity-day-last")).toBeCloseTo(3, 2);
  });

  test("a day still to come draws no bar and no number, and Monday, past with nothing merged, reads 0", async () => {
    await mountBoard({ proposals: ["1.1.0"], lines: { "1.1.0": SLOWER } });
    expect(pointsIn(slotFor("2026-12-21"), "velocity-day-points")).toBe("0");
    expect(pointsIn(slotFor("2026-12-22"), "velocity-day-points")).toBe("8");
    for (const future of ["2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"]) {
      const slot = slotFor(future);
      expect(slot.querySelectorAll('[data-testid="velocity-day-bar"]').length).toBe(0);
      expect(pointsIn(slot, "velocity-day-points")).toBe("");
    }
  });
});

describe("the weeks view draws the last six weeks", () => {
  test("it draws the six weeks by their Mondays, this week alone outlined, with the 79 the five full weeks before it averaged", async () => {
    await mountBoard({ proposals: ["1.1.0"], lines: { "1.1.0": SLOWER } });
    await chooseWeeks();
    const slots = weekSlots();
    expect(slots.map((s) => s.getAttribute("data-week"))).toEqual(WEEK_MONDAYS);
    expect(slots.map((s) => pointsIn(s, "velocity-week-points"))).toEqual(["67", "111", "121", "10", "86", "8"]);
    expect(slots.map((s) => s.getAttribute("data-open"))).toEqual(["false", "false", "false", "false", "false", "true"]);
    expect(pointsIn(slots[0], "velocity-week-label")).toBe("16 Nov");
    expect(pointsIn(slots[5], "velocity-week-label")).toBe("21 Dec");
    expect(daySlots().length).toBe(0);
    const average = text(part("velocity-weeks-average"));
    expect(average).toMatch(/\b79\b/);
    expect(average).toMatch(/\b5\b/);
    // The main number is the same week's in both views.
    expect(text(part("velocity-this-week"))).toBe("8 pts this week");
  });

  test("the bars' label says what they show in each view: this week's days against last week's, then the last six weeks", async () => {
    await mountBoard({ proposals: ["1.1.0"], lines: { "1.1.0": SLOWER } });
    const bars = part("velocity-bars");
    expect(bars.getAttribute("role")).toBe("img");
    const daysLabel = (bars.getAttribute("aria-label") ?? "").toLowerCase();
    expect(daysLabel).toContain("this week");
    expect(daysLabel).toContain("last week");
    expect(daysLabel).not.toContain("1.1.0");

    await chooseWeeks();
    const weeksBars = part("velocity-bars");
    expect(weeksBars.getAttribute("role")).toBe("img");
    const weeksLabel = (weeksBars.getAttribute("aria-label") ?? "").toLowerCase();
    expect(weeksLabel).toContain("six weeks");
    expect(weeksLabel).not.toContain("1.1.0");
  });
});

// ── The points in progress ──────────────────────────────────────────────────

describe("the points in progress show on their own line, in no total", () => {
  test("one CR in progress reads its 8 points, its name and its 4 of 5 cycles done", async () => {
    await mountBoard({ proposals: ["1.1.0"], lines: { "1.1.0": SLOWER }, inProgress: ONE_IN_PROGRESS });
    const line = text(part("velocity-in-progress"));
    expect(line).toContain("8 pts in progress");
    expect(line).toContain("WK-332");
    expect(line).toContain("4 of 5");
  });

  test("three CRs in progress read their 13 points, how many they are and their 3 of 6 cycles together, naming the unpointed one", async () => {
    await mountBoard({ proposals: ["1.1.0"], lines: { "1.1.0": SLOWER }, inProgress: SEVERAL_IN_PROGRESS });
    const line = text(part("velocity-in-progress"));
    expect(line).toContain("13 pts in progress");
    expect(line).toMatch(/\b3 CRs\b/);
    expect(line).toContain("3 of 6");
    expect(line).toContain("CR-WK-UNPOINTED");
    // Never in the main number: 8, not 8 + 13.
    expect(text(part("velocity-this-week"))).toBe("8 pts this week");
  });

  test("with nothing in progress the line says so and reads no points", async () => {
    await mountBoard({ proposals: ["1.1.0"], lines: { "1.1.0": SLOWER }, inProgress: NOTHING_IN_PROGRESS });
    const line = text(part("velocity-in-progress"));
    expect(line).toContain("nothing in progress");
    expect(line).not.toMatch(/\d+ pts in progress/);
  });
});

// ── The release's line ──────────────────────────────────────────────────────

describe("the focused release's line reads its pace beside the pace it needs", () => {
  test("1.1.0 under way reads 4.0 a day against 8.7 needed in amber, 52 of 60 left, day 2, 6 days to 27 Dec", async () => {
    await mountBoard({ proposals: ["1.1.0"], lines: { "1.1.0": SLOWER } });
    const line = part("velocity-release");
    expect(line.getAttribute("data-stage")).toBe("under-way");
    expect(text(line)).toContain("1.1.0");
    expect(text(part("velocity-release-pace"))).toBe("4.0");
    const needed = part("velocity-release-needed");
    expect(text(needed)).toBe("8.7");
    expect(needed.getAttribute("data-tone")).toBe("amber");
    expect(text(line)).toContain("52 of 60");
    expect(text(line)).toContain("day 2");
    expect(text(line)).toContain("6 days");
    expect(text(line)).toContain("27 Dec");
  });

  test("1.0.0 at 14.0 a day against the 2.2 it needs reads the pace needed in green", async () => {
    await mountBoard({ proposals: ["1.0.0"], lines: { "1.0.0": AHEAD } });
    expect(text(part("velocity-release-pace"))).toBe("14.0");
    const needed = part("velocity-release-needed");
    expect(text(needed)).toBe("2.2");
    expect(needed.getAttribute("data-tone")).toBe("green");
    expect(text(part("velocity-release"))).toContain("20 of 76 left");
    expect(text(part("velocity-release"))).toContain("day 4");
  });

  test("a release with no cycle started has no pace and says its clock starts at its first cycle", async () => {
    await mountBoard({ proposals: ["1.2.0"], lines: { "1.2.0": NOT_STARTED } });
    const line = part("velocity-release");
    expect(line.getAttribute("data-stage")).toBe("not-started");
    expect(text(line)).toContain("1.2.0");
    // No pace: a dash, or no pace drawn at all.
    expect(text(maybePart("velocity-release-pace"))).not.toMatch(/\d/);
    expect(maybePart("velocity-release-needed")).toBeNull();
    expect(text(line)).toContain("not started");
    expect(text(line)).toContain("first cycle");
  });

  test("a release not started with a target declared shows no pace needed, though the answer carries one", async () => {
    await mountBoard({ proposals: ["1.2.0"], lines: { "1.2.0": NOT_STARTED_WITH_TARGET } });
    const line = part("velocity-release");
    expect(line.getAttribute("data-stage")).toBe("not-started");
    // No needed pace drawn: its part is absent, so it reads as no text.
    expect(text(maybePart("velocity-release-needed"))).toBe("");
    expect(text(line)).not.toContain("needs");
    expect(text(line)).not.toContain("3.5");
    expect(text(maybePart("velocity-release-pace"))).not.toMatch(/\d/);
  });

  test("a shipped release reads 12.6 a day, 88 pts in 7 days, its ship on 18 Dec in the board's zone and 5 days early", async () => {
    await mountBoard({ proposals: ["1.0.0"], lines: { "1.0.0": SHIPPED } });
    const line = part("velocity-release");
    expect(line.getAttribute("data-stage")).toBe("shipped");
    expect(text(part("velocity-release-pace"))).toBe("12.6");
    expect(maybePart("velocity-release-needed")).toBeNull();
    expect(text(line)).toMatch(/\b88 pts\b/);
    expect(text(line)).toContain("7 days");
    // 20:00 UTC on the 17th is 01:30 on the 18th in Kolkata.
    expect(text(line)).toContain("18 Dec");
    expect(text(line)).not.toContain("17 Dec");
    expect(text(line)).toContain("5 days early");
  });

  test("with no target declared there is no pace needed, and the line says there is no target", async () => {
    await mountBoard({ proposals: ["1.1.0"], lines: { "1.1.0": NO_TARGET } });
    expect(text(part("velocity-release-pace"))).toBe("4.0");
    expect(maybePart("velocity-release-needed")).toBeNull();
    const line = text(part("velocity-release"));
    expect(line).toContain("52 of 60");
    expect(line).toContain("no target");
    expect(line).not.toContain("passed");
  });

  test("once the target day has gone by there is no pace needed, and the line says its 20 Dec target passed", async () => {
    await mountBoard({ proposals: ["1.1.0"], lines: { "1.1.0": TARGET_PASSED } });
    expect(text(part("velocity-release-pace"))).toBe("4.0");
    expect(maybePart("velocity-release-needed")).toBeNull();
    const line = text(part("velocity-release"));
    expect(line).toContain("52 of 60");
    expect(line).toContain("20 Dec");
    expect(line).toContain("passed");
    expect(line).not.toContain("no target");
  });
});

// ── No release in focus, and a focus that moves ─────────────────────────────

describe("the card reads the project's week whatever release is in focus", () => {
  test("with no release in focus it reads the velocity once with no release, shows the week, the points in progress and the flow, and says no release is in focus", async () => {
    await mountBoard({ proposals: [] });
    const reads = uiFetchLog.filter((u) => u.includes("/analytics/velocity"));
    expect(reads.length).toBe(1);
    expect(reads[0]).not.toContain("release=");
    expect(text(part("velocity-this-week"))).toBe("8 pts this week");
    expect(text(part("velocity-in-progress"))).toContain("13 pts in progress");
    const flow = text(part("velocity-flow"));
    expect(flow).toContain("exec 5m");
    expect(flow).toContain("gate 54m");
    expect(text(part("velocity-release"))).toContain("no release in focus");
    expect(maybePart("velocity-release-pace")).toBeNull();
    expect(maybePart("velocity-release-needed")).toBeNull();
  });

  test("when the focus moves from 1.1.0 to 1.2.0 the line reads 1.2.0 and none of 1.1.0's figures linger", async () => {
    await mountBoard({
      proposals: ["1.1.0", "1.2.0"],
      lines: { "1.1.0": SLOWER, "1.2.0": NOT_STARTED },
      tab: "/roadmap",
    });
    expect(text(part("velocity-release-needed"))).toBe("8.7");

    await clickGate("1.2.0");
    const line = part("velocity-release");
    expect(line.getAttribute("data-stage")).toBe("not-started");
    expect(text(line)).toContain("1.2.0");
    expect(text(line)).not.toContain("1.1.0");
    expect(text(line)).not.toContain("52 of 60");
    expect(maybePart("velocity-release-needed")).toBeNull();
    expect(text(maybePart("velocity-release-pace"))).not.toContain("4.0");
    expect(text(part("velocity-this-week"))).toBe("8 pts this week");
  });

  test("when the focus moves to a release whose read fails, none of the last release's figures linger and the week still shows", async () => {
    await mountBoard({ proposals: ["1.1.0", "1.2.0"], lines: { "1.1.0": SLOWER }, tab: "/roadmap" });
    expect(text(part("velocity-release-needed"))).toBe("8.7");

    await clickGate("1.2.0");
    const cardText = text(card());
    expect(cardText).not.toContain("1.1.0");
    expect(cardText).not.toContain("8.7");
    expect(cardText).not.toContain("52 of 60");
    expect(maybePart("velocity-release-needed")).toBeNull();
  });
});
