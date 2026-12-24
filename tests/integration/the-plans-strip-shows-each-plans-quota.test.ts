// The Plans strip: a provider plan's quota, as last reported, under the title
// bar on every page, with each window's shares by project a click away.
//
// The production shell (public/app.js over public/app-logic.mjs) is mounted in
// happy-dom through tests/helpers/plans-strip.ts, which describes what the page
// draws and answers the board-wide quota read the way the board does. Layout,
// width and scrolling are the e2e feature's (plans-strip-scrolls-in-its-own-row).
import { afterEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { settleReads, waitUntil } from "../helpers/ui-mount";
import {
  ALPHA,
  BETA,
  BOARD_ZONE,
  DAY,
  GAMMA,
  HOUR,
  MINUTE,
  announceQuotaReport,
  chipOf,
  chips,
  clockIn,
  mountBoard,
  openShares,
  openStream,
  pressEnter,
  pressEscape,
  quotaReadCount,
  sharesWindow,
  showsAPercent,
  shownPercent,
  strip,
  textOf,
  unmountAfterEach,
  windowIn,
} from "../helpers/plans-strip";
import type { PlanWire, ProjectFixture, QuotaAnswer } from "../helpers/plans-strip";

unmountAfterEach();

/** anthropic max: a week at 62% and a 5h window at 40%, reported seven minutes ago. */
function maxPlan(now: number, overrides: Partial<PlanWire> = {}): PlanWire {
  return {
    provider: "anthropic",
    plan: "max",
    reportedAt: now - 7 * MINUTE,
    projectKey: ALPHA.key,
    windows: [
      {
        name: "week",
        usedPercent: 62,
        resetsAt: now + 2 * DAY + 5 * HOUR,
        shares: {
          estimate: true,
          projects: [
            { projectKey: ALPHA.key, usedPercent: 24 },
            { projectKey: BETA.key, usedPercent: 19 },
            { projectKey: GAMMA.key, usedPercent: 12 },
          ],
          outside: 7,
          unpriced: 0,
        },
      },
      {
        name: "5h",
        usedPercent: 40,
        resetsAt: now + 3 * HOUR,
        shares: {
          estimate: true,
          projects: [{ projectKey: ALPHA.key, usedPercent: 40 }],
          outside: 0,
          unpriced: 0,
        },
      },
    ],
    ...overrides,
  };
}

/** openai pro: one 5h window at 18%, all of it Gamma's. */
function proPlan(now: number): PlanWire {
  return {
    provider: "openai",
    plan: "pro",
    reportedAt: now - 20 * MINUTE,
    projectKey: GAMMA.key,
    windows: [
      {
        name: "5h",
        usedPercent: 18,
        resetsAt: now + 4 * HOUR,
        shares: { estimate: true, projects: [{ projectKey: GAMMA.key, usedPercent: 18 }], outside: 0, unpriced: 0 },
      },
    ],
  };
}

const plansAnswer = (plans: PlanWire[]): QuotaAnswer => ({ plans });

describe("the Plans strip — on every page, only once a plan is reported", () => {
  test("the home page draws one chip per reported plan, naming its provider and plan", async () => {
    const now = Date.now();
    await mountBoard({ quota: () => plansAnswer([maxPlan(now), proPlan(now)]) });

    expect(strip()).not.toBeNull();
    expect(chips().length).toBe(2);
    expect(textOf(chipOf("max"))).toContain("anthropic");
    expect(textOf(chipOf("pro"))).toContain("openai");
  });

  test("the strip is its own row, outside the title bar and the projects row", async () => {
    const now = Date.now();
    await mountBoard({ quota: () => plansAnswer([maxPlan(now)]) });

    const row = strip();
    expect(row).not.toBeNull();
    expect(document.querySelector('[data-testid="app-topbar"]')!.contains(row)).toBe(false);
    expect(document.querySelector('[data-testid="projects-row"]')!.contains(row)).toBe(false);
    // The projects row still lists every project beside it.
    expect(document.querySelectorAll('[data-testid="project-badge"]').length).toBe(3);
  });

  test("a workspace draws the strip outside its header, on every tab it can open", async () => {
    const now = Date.now();
    await mountBoard({ pathname: `/p/${ALPHA.key}`, quota: () => plansAnswer([maxPlan(now)]) });

    const header = document.querySelector('[data-testid="workspace-header"]');
    expect(header).not.toBeNull();
    expect(strip()).not.toBeNull();
    expect(header!.contains(strip())).toBe(false);

    const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid="workspace-tab"]')).filter(
      (t) => !t.disabled,
    );
    expect(tabs.length).toBeGreaterThan(1);
    for (const name of tabs.map(textOf)) {
      const tab = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid="workspace-tab"]')).find(
        (t) => textOf(t) === name,
      )!;
      tab.click();
      await settleReads();
      expect(chips().length, `the strip's chip on the ${name} tab`).toBe(1);
      expect(textOf(chipOf("max"))).toContain("62%");
    }
  });

  test("with no plan reported there is no strip; a report announced on the stream draws it without a reload", async () => {
    const now = Date.now();
    let plans: PlanWire[] = [];
    await mountBoard({ stream: true, quota: () => plansAnswer(plans) });

    expect(quotaReadCount()).toBe(1);
    expect(strip()).toBeNull();

    plans = [maxPlan(now)];
    await announceQuotaReport();
    await waitUntil(() => chips().length === 1, "the strip drawn after the quota frame");

    expect(quotaReadCount()).toBe(2);
    expect(textOf(windowIn(chipOf("max"), "week"))).toContain("62%");
  });

  test("a later report announced on the stream moves the chip's figure", async () => {
    const now = Date.now();
    let plans: PlanWire[] = [maxPlan(now)];
    await mountBoard({ stream: true, quota: () => plansAnswer(plans) });
    expect(shownPercent(windowIn(chipOf("max"), "week"))).toBe(62);

    const later = maxPlan(now);
    later.windows[0] = { ...later.windows[0]!, usedPercent: 70, shares: undefined };
    plans = [later];
    await announceQuotaReport();
    await waitUntil(() => shownPercent(windowIn(chipOf("max"), "week")) === 70, "the week window moved to 70%");

    expect(textOf(windowIn(chipOf("max"), "week"))).not.toContain("62%");
  });

  test("a failed quota read leaves the rest of the page working and claims no figure, and the next report draws the strip", async () => {
    const now = Date.now();
    let quota: QuotaAnswer = { status: 500 };
    await mountBoard({ stream: true, quota: () => quota });

    expect(document.querySelectorAll('[data-testid="project-badge"]').length).toBe(3);
    expect(document.querySelector('[data-testid="app-topbar"]')).not.toBeNull();
    expect(showsAPercent(strip())).toBe(false);
    expect(document.querySelectorAll('[data-testid="plan-window"]').length).toBe(0);

    quota = plansAnswer([maxPlan(now)]);
    await announceQuotaReport();
    await waitUntil(() => chips().length === 1, "the strip drawn after the failed read");
    expect(shownPercent(windowIn(chipOf("max"), "week"))).toBe(62);
  });
});

describe("the Plans strip — a chip's windows and times", () => {
  test("each window shows its name and its share used", async () => {
    const now = Date.now();
    await mountBoard({ quota: () => plansAnswer([maxPlan(now)]) });

    const chip = chipOf("max");
    expect(chip.querySelectorAll('[data-testid="plan-window"]').length).toBe(2);
    expect(shownPercent(windowIn(chip, "week"))).toBe(62);
    expect(shownPercent(windowIn(chip, "5h"))).toBe(40);
  });

  test("the time last reported reads in the board's time zone, not UTC or the browser's", async () => {
    const now = Date.now();
    const plan = maxPlan(now);
    await mountBoard({ quota: () => plansAnswer([plan]) });

    const reported = chipOf("max").querySelector('[data-testid="plan-reported"]');
    expect(reported).not.toBeNull();
    const boardClock = clockIn(plan.reportedAt, BOARD_ZONE);
    expect(textOf(reported)).toContain(boardClock);
    expect(textOf(reported)).not.toContain(clockIn(plan.reportedAt, "UTC"));
    const hostClock = clockIn(plan.reportedAt, Intl.DateTimeFormat().resolvedOptions().timeZone);
    if (hostClock !== boardClock) expect(textOf(reported)).not.toContain(hostClock);
  });

  test("each window says when it resets: in 2d, or at its time in the board's zone", async () => {
    const now = Date.now();
    const plan = maxPlan(now);
    await mountBoard({ quota: () => plansAnswer([plan]) });

    const week = textOf(windowIn(chipOf("max"), "week"));
    const resetClock = clockIn(plan.windows[0]!.resetsAt, BOARD_ZONE);
    expect(/\b2d\b/.test(week) || week.includes(resetClock), `the week window's reset in: ${week}`).toBe(true);
    expect(week).not.toContain(clockIn(plan.windows[0]!.resetsAt, "UTC"));
  });

  test("a window read past its reset reads unknown, with no figure", async () => {
    const now = Date.now();
    const plan = maxPlan(now);
    plan.windows[0] = { name: "week", resetsAt: now - HOUR };
    await mountBoard({ quota: () => plansAnswer([plan]) });

    const week = windowIn(chipOf("max"), "week");
    expect(textOf(week)).toMatch(/unknown/i);
    expect(showsAPercent(week)).toBe(false);
    // The other window keeps its figure.
    expect(shownPercent(windowIn(chipOf("max"), "5h"))).toBe(40);
  });

  test("a window whose reset passes with the page left open turns unknown, never 0% or its old figure", async () => {
    const now = Date.now();
    const plan = maxPlan(now);
    plan.windows[0] = { ...plan.windows[0]!, resetsAt: now + 1500 };
    await mountBoard({ quota: () => plansAnswer([plan]) });
    expect(shownPercent(windowIn(chipOf("max"), "week"))).toBe(62);

    await waitUntil(() => /unknown/i.test(textOf(windowIn(chipOf("max"), "week"))), "the week window turned unknown", 5000);

    const week = windowIn(chipOf("max"), "week");
    expect(showsAPercent(week)).toBe(false);
    expect(shownPercent(windowIn(chipOf("max"), "5h"))).toBe(40);
  });
});

// A page left open on a quiet board: its stream is open and sends nothing, so
// no quota read comes. The wall clock is set with `setSystemTime`, never slept
// for. Every timer the page asks for above 0 ms is recorded and never armed;
// moving the clock runs each one a page left open that long would have run:
// a timeout once it is due, an interval once its period has passed. Which
// timer the page keeps its times right with is the page's own business.
interface PageTimer {
  fn: (...args: unknown[]) => unknown;
  ms: number;
  args: unknown[];
  repeats: boolean;
  /** When it was armed, or last ran (an interval). */
  from: number;
  done: boolean;
}

const pageTimers = new Map<number, PageTimer>();
const timerSpies: Array<{ mockRestore(): void }> = [];
const FIRST_HANDLE = 1_000_000_000;
let nextHandle = FIRST_HANDLE;

/** Record every timer above 0 ms the page asks for; a 0 ms one (a render step) is armed as asked. */
function recordPageTimers(): void {
  pageTimers.clear();
  const realTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const realClearInterval = globalThis.clearInterval;
  const record = (repeats: boolean) =>
    ((fn: PageTimer["fn"], ms?: number, ...args: unknown[]) => {
      if (!repeats && (typeof ms !== "number" || ms <= 0)) return realTimeout(fn as () => void, ms, ...args);
      nextHandle += 1;
      pageTimers.set(nextHandle, { fn, ms: ms ?? 0, args, repeats, from: Date.now(), done: false });
      return nextHandle;
    }) as unknown;
  const clear = (real: (handle: unknown) => void) =>
    ((handle: unknown) => {
      const timer = typeof handle === "number" ? pageTimers.get(handle) : undefined;
      if (timer !== undefined) timer.done = true;
      else real(handle);
    }) as unknown;
  timerSpies.push(
    spyOn(globalThis, "setTimeout").mockImplementation(record(false) as typeof setTimeout),
    spyOn(globalThis, "setInterval").mockImplementation(record(true) as typeof setInterval),
    spyOn(globalThis, "clearTimeout").mockImplementation(clear(realClearTimeout as (h: unknown) => void) as typeof clearTimeout),
    spyOn(globalThis, "clearInterval").mockImplementation(clear(realClearInterval as (h: unknown) => void) as typeof clearInterval),
  );
}

/** Move the wall clock to `at`, and run what the page's own timers would have run by then. */
async function leaveOpenUntil(at: number): Promise<void> {
  setSystemTime(at);
  for (let pass = 0; pass < 5; pass += 1) {
    const due = [...pageTimers.values()].filter((t) => !t.done && t.from + t.ms <= at);
    if (due.length === 0) break;
    for (const timer of due) {
      if (timer.repeats) timer.from = at;
      else timer.done = true;
      await timer.fn(...timer.args);
    }
    await settleReads();
  }
}

/** 2026-12-23 23:59:30 in Pacific/Chatham (UTC+13:45): 10:14:30 UTC. */
const BEFORE_MIDNIGHT = Date.UTC(2026, 11, 23, 10, 14, 30);

describe("the Plans strip — its times stay right on a page left open", () => {
  afterEach(() => {
    for (const spy of timerSpies.splice(0)) spy.mockRestore();
    pageTimers.clear();
    setSystemTime();
  });

  /** anthropic max, reported at 23:40 in the board's zone, its 5h window resetting 3h 00m 30s after BEFORE_MIDNIGHT. */
  function lateEveningPlan(): PlanWire {
    return maxPlan(BEFORE_MIDNIGHT, {
      reportedAt: BEFORE_MIDNIGHT - 19 * MINUTE - 30_000,
      windows: [
        { ...maxPlan(BEFORE_MIDNIGHT).windows[0]! },
        { ...maxPlan(BEFORE_MIDNIGHT).windows[1]!, resetsAt: BEFORE_MIDNIGHT + 3 * HOUR + 30_000 },
      ],
    });
  }

  async function mountLateEvening(): Promise<PlanWire> {
    setSystemTime(BEFORE_MIDNIGHT);
    const plan = lateEveningPlan();
    await mountBoard({ quota: () => plansAnswer([plan]), stream: true, beforeBoot: recordPageTimers });
    await openStream();
    const readsAtMount = quotaReadCount();
    expect(readsAtMount).toBe(1);
    // Where the page starts: the board's day, and no date beside the clock.
    expect(clockIn(BEFORE_MIDNIGHT, BOARD_ZONE)).toBe("23:59");
    expect(textOf(chipOf("max").querySelector('[data-testid="plan-reported"]'))).toBe("· as of 23:40");
    expect(textOf(windowIn(chipOf("max"), "5h"))).toContain("resets in 3h");
    return plan;
  }

  test("past the board's midnight, the time last reported carries the day it was reported: as of 2026-12-23 23:40", async () => {
    await mountLateEvening();

    // 00:00:31 on 2026-12-24 in the board's zone; no report comes.
    await leaveOpenUntil(BEFORE_MIDNIGHT + MINUTE + 1000);

    expect(quotaReadCount()).toBe(1);
    const reported = textOf(chipOf("max").querySelector('[data-testid="plan-reported"]'));
    expect(reported).toBe("· as of 2026-12-23 23:40");
  });

  test("a window's reset counts down a minute later: resets in 3h at mount, resets in 2h once 2h 59m are left", async () => {
    await mountLateEvening();

    await leaveOpenUntil(BEFORE_MIDNIGHT + MINUTE + 1000);

    expect(quotaReadCount()).toBe(1);
    const fiveHour = textOf(windowIn(chipOf("max"), "5h"));
    expect(fiveHour).toContain("resets in 2h");
    expect(fiveHour).not.toContain("resets in 3h");
    expect(shownPercent(windowIn(chipOf("max"), "5h"))).toBe(40);
  });
});

describe("the Plans strip — a plan's shares by project", () => {
  test("a click opens the plan's shares: each project by name, what is outside them, marked estimates", async () => {
    const now = Date.now();
    await mountBoard({ quota: () => plansAnswer([maxPlan(now)]) });
    expect(openShares().length).toBe(0);

    chipOf("max").click();
    await settleReads();

    expect(openShares().length).toBe(1);
    const shares = openShares()[0]!;
    expect(textOf(shares)).toMatch(/estimat/i);
    const week = sharesWindow(shares, "week");
    expect(shownPercent(week.querySelector('[data-testid="plan-shares-figure"]'))).toBe(62);
    const parts = Array.from(week.querySelectorAll('[data-testid="plan-share"]'));
    const byName = (name: string): number => shownPercent(parts.find((p) => textOf(p).includes(name)));
    expect(byName("Alpha")).toBe(24);
    expect(byName("Beta")).toBe(19);
    expect(byName("Gamma")).toBe(12);
    expect(parts.length).toBe(3);
    expect(shownPercent(week.querySelector('[data-testid="plan-share-outside"]'))).toBe(7);
    // Projects are named, never shown by key.
    expect(textOf(shares)).not.toContain(ALPHA.key);
  });

  test("the parts shown add up to the figure shown, after rounding too", async () => {
    const now = Date.now();
    const thirds = (each: number, outside: number) => ({
      estimate: true,
      projects: [ALPHA, BETA, GAMMA].map((p) => ({ projectKey: p.key, usedPercent: each })),
      outside,
      unpriced: 0,
    });
    const plan: PlanWire = {
      provider: "acme",
      plan: "flat",
      reportedAt: now - MINUTE,
      projectKey: ALPHA.key,
      windows: [
        // 10.4 × 3 + 0.8 = 32: rounding each part alone shows 10 + 10 + 10 + 1 = 31.
        { name: "week", usedPercent: 32, resetsAt: now + DAY, shares: thirds(10.4, 0.8) },
        // 10.6 × 3 + 0.8 = 32.6: rounding each part alone shows 11 + 11 + 11 + 1 = 34 against 33.
        { name: "5h", usedPercent: 32.6, resetsAt: now + HOUR, shares: thirds(10.6, 0.8) },
      ],
    };
    await mountBoard({ quota: () => plansAnswer([plan]) });
    chipOf("flat").click();
    await settleReads();
    const shares = openShares()[0]!;

    for (const [name, figure] of [
      ["week", 32],
      ["5h", 32.6],
    ] as const) {
      const block = sharesWindow(shares, name);
      const shownFigure = shownPercent(block.querySelector('[data-testid="plan-shares-figure"]'));
      expect(Math.abs(shownFigure - figure), `${name}'s figure shown as ${shownFigure}`).toBeLessThan(1);
      expect(shownFigure, `${name}'s figure in the panel and on the chip`).toBe(
        shownPercent(windowIn(chipOf("flat"), name)),
      );
      const parts = [
        ...Array.from(block.querySelectorAll('[data-testid="plan-share"]')),
        ...Array.from(block.querySelectorAll('[data-testid="plan-share-outside"]')),
      ].map(shownPercent);
      expect(parts.some(Number.isNaN), `${name}'s parts each show a figure: ${textOf(block)}`).toBe(false);
      expect(parts.length).toBe(4);
      const sum = parts.reduce((a, b) => a + b, 0);
      expect(sum, `${name}'s parts ${parts.join(" + ")} against ${shownFigure}`).toBeCloseTo(shownFigure, 9);
    }
  });

  test("sessions that couldn't be priced are said with their count, and only when there are any", async () => {
    const now = Date.now();
    const plan = maxPlan(now);
    plan.windows[0] = { ...plan.windows[0]!, shares: { ...plan.windows[0]!.shares!, unpriced: 2 } };
    await mountBoard({ quota: () => plansAnswer([plan]) });
    chipOf("max").click();
    await settleReads();
    const shares = openShares()[0]!;

    const weekUnpriced = sharesWindow(shares, "week").querySelectorAll('[data-testid="plan-shares-unpriced"]');
    expect(weekUnpriced.length).toBe(1);
    expect(textOf(weekUnpriced[0])).toMatch(/\b2\b/);
    expect(sharesWindow(shares, "5h").querySelectorAll('[data-testid="plan-shares-unpriced"]').length).toBe(0);
  });

  test("the shares open and close from the keyboard", async () => {
    const now = Date.now();
    await mountBoard({ quota: () => plansAnswer([maxPlan(now)]) });

    const chip = chipOf("max");
    chip.focus();
    expect(document.activeElement).toBe(chip);
    await pressEnter(chip);
    expect(openShares().length).toBe(1);

    await pressEscape();
    expect(openShares().length).toBe(0);
    // Escape closed the shares and left the page where it was.
    expect(location.pathname).toBe("/");
    expect(chips().length).toBe(1);
  });

  test("one plan's shares are open at a time", async () => {
    const now = Date.now();
    await mountBoard({ quota: () => plansAnswer([maxPlan(now), proPlan(now)]) });

    chipOf("max").click();
    await settleReads();
    expect(openShares().length).toBe(1);
    expect(textOf(openShares()[0])).toContain("Beta");

    chipOf("pro").click();
    await settleReads();
    expect(openShares().length).toBe(1);
    const shares = openShares()[0]!;
    expect(shownPercent(sharesWindow(shares, "5h").querySelector('[data-testid="plan-shares-figure"]'))).toBe(18);
    expect(textOf(shares)).toContain("Gamma");
    expect(textOf(shares)).not.toContain("Beta");
  });
});

describe("the Plans strip — names are drawn as text", () => {
  test("a plan, a window or a project named with markup shows the markup and builds no element from it", async () => {
    const now = Date.now();
    const planName = '<img class="pwn-plan" src="x" onerror="globalThis.__plansStripRan=1">';
    const windowName = '<u class="pwn-window">wk</u>';
    const marked: ProjectFixture = { key: "p-marked", name: '<em class="pwn-project">Bold</em>' };
    const plan: PlanWire = {
      provider: "acme",
      plan: planName,
      reportedAt: now - MINUTE,
      projectKey: marked.key,
      windows: [
        {
          name: windowName,
          usedPercent: 30,
          resetsAt: now + DAY,
          shares: { estimate: true, projects: [{ projectKey: marked.key, usedPercent: 30 }], outside: 0, unpriced: 0 },
        },
      ],
    };
    await mountBoard({ projects: [marked], quota: () => plansAnswer([plan]) });
    expect(chips().length).toBe(1);
    chips()[0]!.click();
    await settleReads();

    expect(openShares().length).toBe(1);
    const drawn = `${textOf(strip())} ${textOf(openShares()[0])}`;
    expect(drawn).toContain(planName);
    expect(drawn).toContain(windowName);
    expect(textOf(openShares()[0])).toContain(marked.name);
    expect(document.querySelectorAll(".pwn-plan, .pwn-window, .pwn-project").length).toBe(0);
    expect((globalThis as { __plansStripRan?: unknown }).__plansStripRan).toBeUndefined();
  });
});
