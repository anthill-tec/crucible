// The same wherever a goal is named (storyboard F31, *A goal says what it
// means*): each goal of *Work by goal* on the Indices tab is the same button
// as in the Roadmap's table, and opens the same card, its figures those of
// the scope's release, whatever the scope (a release, one of its waves, one
// of its CRs). A click, Enter, Space or a tap opens it; Escape, a click or
// tap elsewhere, a second click, another goal's opening and leaving the tab
// close it; the focus stays on the button.
//
// The page's parts and the reads are in tests/helpers/goal-card.ts's header;
// the Indices tab's in tests/helpers/indices-tab-board.ts's. The board is this
// file's own: its queue names the goals the activity reads count.
import { describe, test, expect, afterEach } from "bun:test";
import type { ActivityRead } from "../../src/activity.ts";
import { actThenSettle, settleReads, uiFetchLog, unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import {
  INDICES_PATH,
  NEXT_RELEASE,
  RELEASE,
  answered,
  choose,
  frame,
  indexOf,
  json,
  keyOf,
  mountIndices,
  readFor,
  rowsOf,
  showTab,
  unknownRead,
  type IndicesBoard,
  type QueueRow,
} from "../helpers/indices-tab-board";
import {
  NO_SUMMARY,
  UNREADABLE,
  bdiHolds,
  buttonSays,
  cardSays,
  expandedButtons,
  firstTagIn,
  focusablesIn,
  goalButtonIn,
  goalButtons,
  goalsReads,
  heardOnOpen,
  nameOf,
  oneGoalReads,
  openCardGoals,
  press,
  pressOnFocus,
  squash,
  theCard,
  whoHasFocus,
  type GoalsBody,
} from "../helpers/goal-card";

// ── the board ──────────────────────────────────────────────────────────────

const HONEST = "honest board";
const HONEST_PROMISE = "What the board says is true.";
const HONEST_UNDER = "For a figure that was wrong, or two pages that disagreed.";
const REPAIR = "repair";
const REPAIR_PROMISE = "A fix says what it fixes.";
const ACCURACY = "accuracy";
const ODD = `<img src=x onerror="globalThis.__goalRan=1"> & <b>bold</b>`;
const ODD_PROMISE = `<i>slanted</i> \u202Eright-to-left\u202C ${"🎯".repeat(150)}`;

type Row = QueueRow & { goal?: string };

const row = (cr: string, wave: string, seq: number, status: string, facts: Partial<Row> = {}): Row => ({
  cr,
  title: `the ${cr} work`,
  wave,
  dependsOn: [],
  status,
  seq,
  release: RELEASE,
  ...facts,
});

/**
 * 1.1.0: wave 12 holds CR-A..CR-C, wave 13 CR-D..CR-G (and the voided CR-I);
 * 1.2.0: wave 14 holds CR-H. As the activity reads count them:
 *   honest board  A (merged, 2), B (merged, 3), C (pending, no points); I voided, 8
 *   repair        D (merged untracked, 3), E (in flight, 5); H in 1.2.0 (pending, 2)
 *   accuracy      F (pending, 1), nobody registered it
 *   no goal       G
 */
function boardQueue(): Row[] {
  return [
    row("CR-A", "12", 10, "COMPLETED", { points: 2, goal: HONEST }),
    row("CR-B", "12", 20, "COMPLETED", { points: 3, goal: HONEST }),
    row("CR-C", "12", 30, "PENDING", { goal: HONEST }),
    row("CR-D", "13", 40, "COMPLETED_UNTRACKED", { points: 3, goal: REPAIR }),
    row("CR-E", "13", 50, "IN_PROGRESS", { points: 5, goal: REPAIR }),
    row("CR-F", "13", 60, "PENDING", { points: 1, goal: ACCURACY }),
    row("CR-G", "13", 70, "PENDING", { points: 3 }),
    row("CR-I", "13", 75, "PENDING", {
      points: 8,
      goal: HONEST,
      lifecycle: { state: "VOID", reason: "not wanted", at: Date.UTC(2026, 11, 20) },
    }),
    row("CR-H", "14", 80, "PENDING", { points: 2, goal: REPAIR, release: NEXT_RELEASE }),
  ];
}

function boardGoals(): GoalsBody {
  return {
    ok: true,
    goals: [
      { id: HONEST, promise: HONEST_PROMISE, under: HONEST_UNDER, author: "orchestrator-1", at: 1_798_000_000_000 },
      { id: REPAIR, promise: REPAIR_PROMISE, withdrawn: true, author: "orchestrator-1", at: 1_798_000_100_000 },
    ],
    undescribed: [ACCURACY],
  };
}

/** The activity read for 1.2.0 counts CR-H under repair. */
function activityFor(url: URL): ActivityRead {
  const read = readFor(url);
  if (url.searchParams.get("release") === NEXT_RELEASE && url.searchParams.get("wave") === null) {
    const next = unknownRead();
    return { ...read, indices: { ...read.indices, workByGoal: { byGoal: { [REPAIR]: 1 }, noGoal: 0, restsOn: 1, of: 1 } }, crs: next.crs };
  }
  return read;
}

let goals: GoalsBody = boardGoals();
let goalsFail = false;

function board(queue: Row[] = boardQueue()): IndicesBoard {
  return {
    activity: (url) => answered(activityFor(url)),
    queue,
    goals: (url) => {
      if (!/\/goals$/.test(url.pathname)) return json(404, { ok: false, error: "no read of one goal is wanted" });
      if (goalsFail) return json(500, { ok: false, error: "the board is down" });
      return json(200, structuredClone(goals));
    },
  };
}

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  goals = boardGoals();
  goalsFail = false;
  delete (globalThis as { __goalRan?: unknown }).__goalRan;
});

// ── reading the index ──────────────────────────────────────────────────────

const workByGoal = (): HTMLElement => indexOf("workByGoal");

function goalRow(goal: string): HTMLElement {
  const found = rowsOf(workByGoal()).filter((r) => r.getAttribute("data-no-goal") !== "true" && keyOf(r) === goal);
  expect(found.length, `Work by goal has one row for ${goal}`).toBe(1);
  return found[0]!;
}

/** The goal button of `goal`'s row in *Work by goal*, in the row's key. */
function goalOf(goal: string): HTMLElement {
  const key = goalRow(goal).querySelector<HTMLElement>('[data-testid="indices-row-key"]');
  expect(key !== null, `${goal}'s row names it`).toBe(true);
  return goalButtonIn(key!, goal);
}

const HONEST_FIGURES = "1.1.0: 3 CRs, 5 points, 5 merged, 1 without points";
const REPAIR_FIGURES = "1.1.0: 2 CRs, 8 points, 3 merged";

// ── the button ─────────────────────────────────────────────────────────────

describe("a goal in Work by goal is the same button as in the Roadmap's table", () => {
  test("each goal row's name is a button labelled with the whole name, not pressed, and the CRs without a goal have none", async () => {
    await mountIndices(board(), INDICES_PATH);
    for (const goal of [ACCURACY, HONEST, REPAIR]) {
      const says = buttonSays(goalOf(goal));
      expect({ tag: says.tag, type: says.type, goal: says.goal, label: says.label, expanded: says.expanded }).toEqual({
        tag: "BUTTON",
        type: "button",
        goal,
        label: goal,
        expanded: "false",
      });
      expect(bdiHolds(goalOf(goal), goal)).toBe(true);
    }
    const noGoal = rowsOf(workByGoal()).filter((r) => r.getAttribute("data-no-goal") === "true");
    expect(noGoal.length).toBe(1);
    expect(goalButtons(noGoal[0]!).map(nameOf)).toEqual([]);
    expect(openCardGoals()).toEqual([]);
  });

  test("under the mouse each goal says its promise, withdrawn in front where it was, or that it has no summary, never its name", async () => {
    await mountIndices(board(), INDICES_PATH);
    expect(buttonSays(goalOf(HONEST)).title).toBe(HONEST_PROMISE);
    expect(buttonSays(goalOf(ACCURACY)).title).toBe(NO_SUMMARY);
    const withdrawn = buttonSays(goalOf(REPAIR)).title ?? "";
    expect(withdrawn.startsWith("withdrawn")).toBe(true);
    expect(withdrawn.endsWith(REPAIR_PROMISE)).toBe(true);
    for (const goal of [ACCURACY, HONEST, REPAIR]) {
      const titled = [goalRow(goal), ...Array.from(goalRow(goal).querySelectorAll("[title]"))].map((el) => el.getAttribute("title"));
      expect({ goal, repeats: titled.includes(goal) }).toEqual({ goal, repeats: false });
    }
  });
});

// ── the card ───────────────────────────────────────────────────────────────

describe("Work by goal opens the same card, its figures those of the scope's release", () => {
  test("a registered goal's card says its name, promise, what is under it and the release's figures", async () => {
    await mountIndices(board(), INDICES_PATH);
    const button = goalOf(HONEST);
    await actThenSettle(() => press(button));
    const card = theCard();
    expect(cardSays(card)).toEqual({
      goal: HONEST,
      name: HONEST,
      withdrawn: null,
      promise: HONEST_PROMISE,
      under: HONEST_UNDER,
      figures: HONEST_FIGURES,
    });
    expect(buttonSays(button).expanded).toBe("true");
    expect(card.id).not.toBe("");
    expect(button.getAttribute("aria-controls")).toBe(card.id);
    expect(focusablesIn(card)).toEqual([]);
  });

  test("a withdrawn goal's card says withdrawn, and a goal nobody registered says it has no summary, their figures standing", async () => {
    await mountIndices(board(), INDICES_PATH);
    await actThenSettle(() => press(goalOf(REPAIR)));
    expect(cardSays()).toEqual({
      goal: REPAIR,
      name: REPAIR,
      withdrawn: "withdrawn",
      promise: REPAIR_PROMISE,
      under: null,
      figures: REPAIR_FIGURES,
    });
    await actThenSettle(() => press(goalOf(ACCURACY)));
    expect(cardSays()).toEqual({
      goal: ACCURACY,
      name: ACCURACY,
      withdrawn: null,
      promise: NO_SUMMARY,
      under: null,
      figures: "1.1.0: 1 CR, 1 point, 0 merged",
    });
  });

  test("with a wave as the scope the figures are of its whole release", async () => {
    await mountIndices(board(), INDICES_PATH);
    await choose("wave", "13", RELEASE);
    // Wave 13 holds none of honest board's CRs; the release holds three.
    await actThenSettle(() => press(goalOf(HONEST)));
    expect(cardSays().figures).toBe(HONEST_FIGURES);
  });

  test("with a CR as the scope the figures are of that CR's release", async () => {
    await mountIndices(board(), INDICES_PATH);
    await choose("cr", "CR-B");
    await actThenSettle(() => press(goalOf(REPAIR)));
    expect(cardSays().figures).toBe(REPAIR_FIGURES);
  });

  test("with another release as the scope the figures are of that release", async () => {
    await mountIndices(board(), INDICES_PATH);
    await choose("release", NEXT_RELEASE);
    await actThenSettle(() => press(goalOf(REPAIR)));
    expect(cardSays().figures).toBe("1.2.0: 1 CR, 2 points, 0 merged");
  });

  test("a goal's markup and right-to-left marks are drawn as text, whole, and nothing in them runs", async () => {
    goals = { ...boardGoals(), goals: [...boardGoals().goals, { id: ODD, promise: ODD_PROMISE, author: "orchestrator-1", at: 1 }] };
    const queue = boardQueue().map((entry) => (entry.cr === "CR-G" ? { ...entry, goal: ODD } : entry));
    const odd = board(queue);
    odd.activity = (url) => {
      const read = activityFor(url);
      read.indices.workByGoal = { ...read.indices.workByGoal, byGoal: { ...read.indices.workByGoal.byGoal, [ODD]: 1 }, noGoal: 0 };
      return answered(read);
    };
    await mountIndices(odd, INDICES_PATH);
    const button = goalOf(ODD);
    expect(firstTagIn(button, "img, b")).toBeNull();
    expect(button.getAttribute("aria-label")).toBe(ODD);
    await actThenSettle(() => press(button));
    const card = theCard();
    expect(firstTagIn(card, "img, b, i")).toBeNull();
    expect(cardSays(card)).toMatchObject({ name: ODD, promise: ODD_PROMISE, figures: "1.1.0: 1 CR, 3 points, 0 merged" });
    expect(bdiHolds(card, ODD_PROMISE)).toBe(true);
    expect((globalThis as { __goalRan?: unknown }).__goalRan).toBeUndefined();
  });
});

// ── opening and closing ────────────────────────────────────────────────────

describe("Work by goal's card opens by pointer, keyboard and touch, and closes as said, one at a time", () => {
  test("a second click closes it, a click elsewhere closes it, and another goal's opening closes the first", async () => {
    await mountIndices(board(), INDICES_PATH);
    const honest = goalOf(HONEST);
    await actThenSettle(() => press(honest));
    await actThenSettle(() => press(honest));
    expect(openCardGoals()).toEqual([]);
    expect(buttonSays(honest).expanded).toBe("false");

    await actThenSettle(() => press(honest));
    await actThenSettle(() => press(goalOf(REPAIR)));
    expect(openCardGoals()).toHaveLength(1);
    expect(cardSays().goal).toBe(REPAIR);
    expect(buttonSays(goalOf(HONEST)).expanded).toBe("false");

    await actThenSettle(() => press(indexOf("acsDelivered")));
    expect(openCardGoals()).toEqual([]);
  });

  test("Enter and Space open it with the focus left on the goal, and Escape closes it with the focus on the goal", async () => {
    await mountIndices(board(), INDICES_PATH);
    const button = goalOf(HONEST);
    button.focus();
    pressOnFocus("Enter");
    await settleReads();
    expect(cardSays().goal).toBe(HONEST);
    expect(whoHasFocus()).toBe(`goal-button ${HONEST}`);
    expect(heardOnOpen(button)).toContain(HONEST_PROMISE);
    pressOnFocus("Escape");
    await settleReads();
    expect(openCardGoals()).toEqual([]);
    expect(whoHasFocus()).toBe(`goal-button ${HONEST}`);
    pressOnFocus(" ");
    await settleReads();
    expect(cardSays().goal).toBe(HONEST);
    expect(whoHasFocus()).toBe(`goal-button ${HONEST}`);
  });

  test("Escape with the focus moved on to another goal closes the card and leaves the focus on that goal", async () => {
    await mountIndices(board(), INDICES_PATH);
    goalOf(HONEST).focus();
    pressOnFocus("Enter");
    await settleReads();
    expect(cardSays().goal).toBe(HONEST);
    goalOf(REPAIR).focus();
    pressOnFocus("Escape");
    await settleReads();
    expect(openCardGoals()).toEqual([]);
    expect(whoHasFocus()).toBe(`goal-button ${REPAIR}`);
  });

  test("a tap opens it and a tap elsewhere closes it", async () => {
    await mountIndices(board(), INDICES_PATH);
    await actThenSettle(() => press(goalOf(ACCURACY), "touch"));
    expect(cardSays().goal).toBe(ACCURACY);
    await actThenSettle(() => press(indexOf("acsDelivered"), "touch"));
    expect(openCardGoals()).toEqual([]);
  });

  test("leaving the Indices tab closes the card, and coming back finds none open", async () => {
    await mountIndices(board(), INDICES_PATH);
    await actThenSettle(() => press(goalOf(HONEST)));
    expect(openCardGoals()).toHaveLength(1);
    await showTab("burndown");
    expect(openCardGoals()).toEqual([]);
    await showTab("indices");
    expect(openCardGoals()).toEqual([]);
    expect(expandedButtons().map(nameOf)).toEqual([]);
  });
});

// ── the reads ──────────────────────────────────────────────────────────────

describe("Work by goal reads the goals with the page, never goal by goal", () => {
  test("the page reads the goals once, opening cards reads nothing, and a frame that says the queue changed reads them once more", async () => {
    await mountIndices(board(), INDICES_PATH);
    expect(goalsReads()).toHaveLength(1);
    const mark = uiFetchLog.length;
    for (const goal of [HONEST, REPAIR, ACCURACY]) await actThenSettle(() => press(goalOf(goal)));
    expect(uiFetchLog.slice(mark)).toEqual([]);

    goals.goals[0] = { id: HONEST, promise: "The board says only what is so.", author: "orchestrator-1", at: 1_798_000_500_000 };
    await frame("events");
    expect(goalsReads()).toHaveLength(2);
    expect(buttonSays(goalOf(HONEST)).title).toBe("The board says only what is so.");
    expect(oneGoalReads()).toEqual([]);
  });

  test("where the goals' read failed a goal is named as now and its card says its summary can't be read now", async () => {
    goalsFail = true;
    await mountIndices(board(), INDICES_PATH);
    const button = goalOf(HONEST);
    expect(squash(button)).toBe(HONEST);
    expect(buttonSays(button).title).toBe(UNREADABLE);
    await actThenSettle(() => press(button));
    expect(cardSays()).toEqual({
      goal: HONEST,
      name: HONEST,
      withdrawn: null,
      promise: UNREADABLE,
      under: null,
      figures: HONEST_FIGURES,
    });
  });
});
