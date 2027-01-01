// A goal's card, as facts (storyboard F31, *A goal says what it means*): what
// the card beside a goal says, and what the goal's button says under the mouse
// or the focus before any click. One pure function of the browser's logic,
// `goalCard` (public/app-logic.mjs), so both places a goal is named (the
// Roadmap's table and *Work by goal* on the Indices tab) say the same.
//
// The contract, as these tests pin it:
//
//   goalCard(goal, read, entries, release) → GoalCardFacts
//     goal     the goal's id, as a CR names it. Compared as written:
//              `At-a-glance` is another goal than `at-a-glance`.
//     read     the project's goals as `GET …/goals` answers them
//              (`{goals, undescribed}`, tests/helpers/project-goals.ts), or
//              `null` while that read has not come or where it failed.
//     entries  the CRs of the release on show, as the queue read publishes
//              them (`QueueEntry`, src/types.ts), the page's own membership
//              rule having chosen them; the whole queue where no release is
//              on show.
//     release  the release on show, or `null` for none.
//
//   The facts:
//     goal       the id, as given.
//     summary    "registered" | "none" | "unreadable": registered (withdrawn
//                or not); nobody registered it; the read not come or failed.
//     withdrawn  true only for a registered goal the read says is withdrawn.
//     promise    the card's promise line: the promise as it (last) was;
//                "no summary for this goal"; "its summary can't be read now".
//     under      what belongs under it, or null where there is none to say.
//     title      the button's title: the promise in one line; "no summary for
//                this goal"; "its summary can't be read now"; for a withdrawn
//                goal "withdrawn" in front of the promise. Never the name.
//     release    the release the figures are of, or null.
//     crs        the live CRs of `entries` that name the goal (a CR whose
//                lifecycle is VOID or SUPERSEDED is not counted).
//     points     the points of those CRs; a CR without points adds none.
//     merged     the points of those of them merged (COMPLETED or
//                COMPLETED_UNTRACKED, the page's one merged rule).
//     unpointed  how many of those CRs have no points.
//     figures    "<release>: <n> CR(s), <p> point(s), <m> merged", with
//                ", <k> without points" after it where k > 0; "all releases"
//                in place of the release where none is on show.
//
// The rendered card, the reads and the opening and closing are the
// integration suites' (tests/integration/a-goal-in-the-roadmap-table-opens-its-card.test.ts
// and tests/integration/a-goal-in-work-by-goal-opens-its-card.test.ts).
import { describe, test, expect } from "bun:test";
import * as AppLogic from "../../public/app-logic.mjs";

// ── the contract's types ────────────────────────────────────────────────────

type QueueStatus = "PENDING" | "IN_PROGRESS" | "COMPLETED" | "COMPLETED_UNTRACKED";

interface Entry {
  cr: string;
  wave: string;
  dependsOn: string[];
  status: QueueStatus;
  seq: number;
  release?: string;
  points?: number;
  goal?: string;
  lifecycle?: { state: "VOID" | "SUPERSEDED"; by?: string; reason?: string; at: number };
}

interface GoalWire {
  id: string;
  promise?: string;
  under?: string;
  withdrawn?: true;
  author?: string;
  at?: number;
}

interface GoalsRead {
  goals: GoalWire[];
  undescribed: string[];
}

interface GoalCardFacts {
  goal: string;
  summary: "registered" | "none" | "unreadable";
  withdrawn: boolean;
  promise: string;
  under: string | null;
  title: string;
  release: string | null;
  crs: number;
  points: number;
  merged: number;
  unpointed: number;
  figures: string;
}

type GoalCard = (goal: string, read: GoalsRead | null, entries: readonly Entry[], release: string | null) => GoalCardFacts;

/** The function under test, by its contract; absent, each call fails by name. */
function goalCard(goal: string, read: GoalsRead | null, entries: readonly Entry[], release: string | null): GoalCardFacts {
  const fn = (AppLogic as unknown as { goalCard?: GoalCard }).goalCard;
  if (typeof fn !== "function") throw new Error("public/app-logic.mjs exports no goalCard");
  return fn(goal, read, entries, release);
}

// ── the project ─────────────────────────────────────────────────────────────

const GLANCE = "at-a-glance";
const GLANCE_PROMISE = "You see where things stand without asking an agent.";
const GLANCE_UNDER = "For facts that are on record but hard to see.";
const TRUTH = "truth";
const TRUTH_PROMISE = "What the board says is true.";
const TRUTH_UNDER = "For a figure that was wrong, or two pages that disagreed.";
const NO_SUMMARY = "no summary for this goal";
const UNREADABLE = "its summary can't be read now";

const entry = (cr: string, seq: number, status: QueueStatus, facts: Partial<Entry> = {}): Entry => ({
  cr,
  wave: "13",
  dependsOn: [],
  status,
  seq,
  release: "1.1.0",
  ...facts,
});

const voided = { state: "VOID" as const, reason: "not wanted", at: Date.UTC(2026, 11, 20) };
const superseded = { state: "SUPERSEDED" as const, by: "CR-G-099", at: Date.UTC(2026, 11, 21) };

/**
 * 1.1.0's CRs:
 *   001  at-a-glance, merged, 13 points
 *   002  at-a-glance, in flight, 8 points
 *   003  at-a-glance, merged untracked, 8 points
 *   004  at-a-glance, pending, no points
 *   005  at-a-glance, voided, 5 points        (not counted)
 *   006  at-a-glance, superseded, merged, 3   (not counted)
 *   007  At-a-glance (another goal), merged, 2 points
 *   008  truth, pending, 3 points
 *   009  no goal, merged, 1 point
 */
function release110(): Entry[] {
  return [
    entry("CR-G-001", 1, "COMPLETED", { points: 13, goal: GLANCE }),
    entry("CR-G-002", 2, "IN_PROGRESS", { points: 8, goal: GLANCE }),
    entry("CR-G-003", 3, "COMPLETED_UNTRACKED", { points: 8, goal: GLANCE }),
    entry("CR-G-004", 4, "PENDING", { goal: GLANCE }),
    entry("CR-G-005", 5, "PENDING", { points: 5, goal: GLANCE, lifecycle: voided }),
    entry("CR-G-006", 6, "COMPLETED", { points: 3, goal: GLANCE, lifecycle: superseded }),
    entry("CR-G-007", 7, "COMPLETED", { points: 2, goal: "At-a-glance" }),
    entry("CR-G-008", 8, "PENDING", { points: 3, goal: TRUTH }),
    entry("CR-G-009", 9, "COMPLETED", { points: 1 }),
  ];
}

function goalsRead(): GoalsRead {
  return {
    goals: [
      { id: GLANCE, promise: GLANCE_PROMISE, under: GLANCE_UNDER, author: "orchestrator-1", at: 1_798_000_000_000 },
      { id: TRUTH, promise: TRUTH_PROMISE, under: TRUTH_UNDER, withdrawn: true, author: "orchestrator-1", at: 1_798_000_100_000 },
      { id: "light", promise: "Crucible costs little time and effort.", author: "orchestrator-1", at: 1_798_000_200_000 },
    ],
    undescribed: ["At-a-glance", "speed"],
  };
}

// ── a registered goal ───────────────────────────────────────────────────────

describe("a registered goal's card says its promise, what belongs under it and how much of the release serves it", () => {
  test("the card of a registered goal holds its name, promise, what is under it and the release's figures", () => {
    const card = goalCard(GLANCE, goalsRead(), release110(), "1.1.0");
    expect(card).toMatchObject({
      goal: GLANCE,
      summary: "registered",
      withdrawn: false,
      promise: GLANCE_PROMISE,
      under: GLANCE_UNDER,
      title: GLANCE_PROMISE,
      release: "1.1.0",
      crs: 4,
      points: 29,
      merged: 21,
      unpointed: 1,
      figures: "1.1.0: 4 CRs, 29 points, 21 merged, 1 without points",
    });
  });

  test("a goal registered with nothing under it has no under line, and its promise still stands", () => {
    const entries = [entry("CR-G-020", 1, "PENDING", { points: 2, goal: "light" })];
    const card = goalCard("light", goalsRead(), entries, "1.1.0");
    expect(card).toMatchObject({
      summary: "registered",
      withdrawn: false,
      promise: "Crucible costs little time and effort.",
      under: null,
      title: "Crucible costs little time and effort.",
      figures: "1.1.0: 1 CR, 2 points, 0 merged",
    });
  });

  test("one CR of one point, none merged, reads in the singular and says nothing of points missing", () => {
    const entries = [entry("CR-G-030", 1, "IN_PROGRESS", { points: 1, goal: GLANCE })];
    const card = goalCard(GLANCE, goalsRead(), entries, "1.1.0");
    expect(card).toMatchObject({ crs: 1, points: 1, merged: 0, unpointed: 0, figures: "1.1.0: 1 CR, 1 point, 0 merged" });
    expect(card.figures).not.toContain("without points");
  });

  test("two CRs without points say so, count as CRs, and add no points", () => {
    const entries = [
      entry("CR-G-040", 1, "COMPLETED", { goal: GLANCE }),
      entry("CR-G-041", 2, "PENDING", { goal: GLANCE }),
      entry("CR-G-042", 3, "COMPLETED", { points: 5, goal: GLANCE }),
    ];
    const card = goalCard(GLANCE, goalsRead(), entries, "1.1.0");
    expect(card).toMatchObject({
      crs: 3,
      points: 5,
      merged: 5,
      unpointed: 2,
      figures: "1.1.0: 3 CRs, 5 points, 5 merged, 2 without points",
    });
  });
});

// ── the release on show ─────────────────────────────────────────────────────

describe("a goal's figures are those of the queue for the release on show", () => {
  test("with no release on show the figures are of all releases, over the CRs given", () => {
    const entries = [
      ...release110(),
      entry("CR-G-050", 20, "COMPLETED", { release: "1.0.0", points: 5, goal: GLANCE }),
      entry("CR-G-051", 21, "PENDING", { release: undefined, points: 2, goal: GLANCE }),
    ];
    const card = goalCard(GLANCE, goalsRead(), entries, null);
    expect(card).toMatchObject({
      release: null,
      crs: 6,
      points: 36,
      merged: 26,
      unpointed: 1,
      figures: "all releases: 6 CRs, 36 points, 26 merged, 1 without points",
    });
  });

  test("a voided and a superseded CR are not counted, even merged", () => {
    const entries = [
      entry("CR-G-060", 1, "PENDING", { points: 5, goal: GLANCE, lifecycle: voided }),
      entry("CR-G-061", 2, "COMPLETED", { points: 3, goal: GLANCE, lifecycle: superseded }),
    ];
    const card = goalCard(GLANCE, goalsRead(), entries, "1.1.0");
    expect(card).toMatchObject({ crs: 0, points: 0, merged: 0, unpointed: 0, figures: "1.1.0: 0 CRs, 0 points, 0 merged" });
    // The promise stands on a card whose CRs are all dead.
    expect(card.promise).toBe(GLANCE_PROMISE);
  });

  test("a goal is compared as it is written: another case is another goal, in the figures and the summary", () => {
    const card = goalCard("At-a-glance", goalsRead(), release110(), "1.1.0");
    expect(card).toMatchObject({
      goal: "At-a-glance",
      summary: "none",
      promise: NO_SUMMARY,
      crs: 1,
      points: 2,
      merged: 2,
      unpointed: 0,
      figures: "1.1.0: 1 CR, 2 points, 2 merged",
    });
  });

  test("the inputs are read and never changed", () => {
    const entries = release110();
    const read = goalsRead();
    const before = JSON.stringify({ entries, read });
    goalCard(GLANCE, read, entries, "1.1.0");
    goalCard(TRUTH, read, entries, null);
    expect(JSON.stringify({ entries, read })).toBe(before);
  });
});

// ── no summary, withdrawn, unreadable ───────────────────────────────────────

describe("a goal nobody registered, a goal withdrawn and goals not yet read each say so", () => {
  test("a goal only named by CRs says there is no summary for it, and its figures stand", () => {
    const entries = [
      entry("CR-G-070", 1, "COMPLETED", { points: 3, goal: "speed" }),
      entry("CR-G-071", 2, "PENDING", { goal: "speed" }),
    ];
    const card = goalCard("speed", goalsRead(), entries, "1.1.0");
    expect(card).toMatchObject({
      goal: "speed",
      summary: "none",
      withdrawn: false,
      promise: NO_SUMMARY,
      under: null,
      title: NO_SUMMARY,
      crs: 2,
      points: 3,
      merged: 3,
      unpointed: 1,
      figures: "1.1.0: 2 CRs, 3 points, 3 merged, 1 without points",
    });
  });

  test("a goal the read knows nothing of, neither registered nor undescribed, says there is no summary for it", () => {
    const entries = [entry("CR-G-080", 1, "PENDING", { points: 2, goal: "newly-named" })];
    const card = goalCard("newly-named", goalsRead(), entries, "1.1.0");
    expect(card).toMatchObject({ summary: "none", promise: NO_SUMMARY, under: null, title: NO_SUMMARY, crs: 1, points: 2 });
  });

  test("a withdrawn goal says withdrawn, keeps its promise and what is under it as they last were, and its figures", () => {
    const card = goalCard(TRUTH, goalsRead(), release110(), "1.1.0");
    expect(card).toMatchObject({
      goal: TRUTH,
      summary: "registered",
      withdrawn: true,
      promise: TRUTH_PROMISE,
      under: TRUTH_UNDER,
      crs: 1,
      points: 3,
      merged: 0,
      unpointed: 0,
      figures: "1.1.0: 1 CR, 3 points, 0 merged",
    });
    // Under the mouse: "withdrawn" in front of the promise, in one line.
    expect(card.title.startsWith("withdrawn")).toBe(true);
    expect(card.title.endsWith(TRUTH_PROMISE)).toBe(true);
    expect(card.title.length).toBeGreaterThan(TRUTH_PROMISE.length + "withdrawn".length);
    expect(card.title).not.toMatch(/[\r\n]/);
  });

  test("a goal registered again after it was withdrawn stands again", () => {
    const read = goalsRead();
    read.goals[1] = { id: TRUTH, promise: TRUTH_PROMISE, under: TRUTH_UNDER, author: "orchestrator-1", at: 1_798_000_300_000 };
    const card = goalCard(TRUTH, read, release110(), "1.1.0");
    expect(card).toMatchObject({ withdrawn: false, summary: "registered", promise: TRUTH_PROMISE, title: TRUTH_PROMISE });
  });

  test("before the goals are read, or where the read failed, the card says its summary can't be read now, and its figures stand", () => {
    const card = goalCard(GLANCE, null, release110(), "1.1.0");
    expect(card).toMatchObject({
      goal: GLANCE,
      summary: "unreadable",
      withdrawn: false,
      promise: UNREADABLE,
      under: null,
      title: UNREADABLE,
      crs: 4,
      points: 29,
      merged: 21,
      unpointed: 1,
      figures: "1.1.0: 4 CRs, 29 points, 21 merged, 1 without points",
    });
  });

  test("under the mouse a goal's name is never merely repeated, whatever its summary", () => {
    const read = goalsRead();
    for (const [goal, given] of [
      [GLANCE, read],
      [TRUTH, read],
      ["speed", read],
      ["newly-named", read],
      [GLANCE, null],
    ] as const) {
      const card = goalCard(goal, given, release110(), "1.1.0");
      expect({ goal, title: card.title === goal }).toEqual({ goal, title: false });
      expect(card.title.trim()).not.toBe("");
    }
  });
});

// ── words from outside ──────────────────────────────────────────────────────

describe("a goal's words from outside are kept to the letter", () => {
  test("markup, right-to-left marks and 200 emoji are kept as written, in the card and the title", () => {
    const hostileId = `<img src=x onerror="globalThis.__goalRan=1">\u202Egoal`;
    const hostilePromise = `<b>bold</b> &amp; \u202Eright-to-left\u202C "quoted" ${"🎯".repeat(150)}`;
    const longUnder = "🧭".repeat(400);
    const read: GoalsRead = {
      goals: [{ id: hostileId, promise: hostilePromise, under: longUnder, author: "orchestrator-1", at: 1 }],
      undescribed: [],
    };
    const entries = [entry("CR-G-090", 1, "COMPLETED", { points: 8, goal: hostileId })];
    const card = goalCard(hostileId, read, entries, "1.1.0");
    expect(card).toMatchObject({
      goal: hostileId,
      summary: "registered",
      promise: hostilePromise,
      under: longUnder,
      title: hostilePromise,
      figures: "1.1.0: 1 CR, 8 points, 8 merged",
    });
  });

  test("a 200-code-point promise is given whole, never cut", () => {
    const promise = "p".repeat(199) + "😀";
    const read: GoalsRead = { goals: [{ id: "long", promise, author: "o", at: 1 }], undescribed: [] };
    const card = goalCard("long", read, [entry("CR-G-091", 1, "PENDING", { points: 1, goal: "long" })], "1.1.0");
    expect([...card.promise].length).toBe(200);
    expect(card.promise).toBe(promise);
    expect(card.title).toBe(promise);
  });
});
