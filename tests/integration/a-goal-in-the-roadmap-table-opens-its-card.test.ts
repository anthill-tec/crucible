// A goal in the Roadmap's CR table says what it means (storyboard F31, *A goal
// says what it means*, test-reports/work/reports/g344-goal.png): the goal a
// CR names is a button, and a click, Enter, Space or a tap opens its card
// beside it: the name, the promise, what belongs under it, and how much of the
// release on show serves it. Escape, a click or tap elsewhere, a second click,
// another goal's opening and leaving the tab close it; one is open at a time;
// the focus stays on the button. Under the mouse, before any click, the
// promise shows in one line, never the name again. A goal nobody registered
// says so; a withdrawn one says withdrawn.
//
// The page's parts and the reads are in tests/helpers/goal-card.ts's header;
// the card's facts are `goalCard`'s (public/app-logic.mjs). The board here is
// this file's own, in a fixture fetch, the real public/app.js mounted under
// happy-dom (tests/helpers/ui-mount.ts).
import { describe, test, expect, afterEach } from "bun:test";
import { actThenSettle, mountUi, settleReads, uiFetchLog, undoAtUnmount, unmountUi, waitUntil } from "../helpers/ui-mount";
import { settleDom } from "../helpers/dom-settle";
import { FakeEventSource, installEventSource, restoreEventSource } from "../helpers/stream-workspace-harness";
import { installChartLibraryFake } from "../helpers/chart-library-fake";
import {
  NO_SUMMARY,
  UNREADABLE,
  bdiHolds,
  buttonSays,
  cardPartOrder,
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
  openCards,
  press,
  pressOnFocus,
  squash,
  theCard,
  whoHasFocus,
  type GoalsBody,
} from "../helpers/goal-card";

// ── the board ──────────────────────────────────────────────────────────────

const KEY = "proj-goal-cards";
const RELEASE = "1.1.0";
const SHIPPED = "1.0.0";
const TARGET = 1_798_675_200; // 2027-01-01T00:00:00Z, epoch seconds

const GLANCE = "at-a-glance";
const GLANCE_PROMISE = "You see where things stand without asking an agent.";
const GLANCE_UNDER = "For facts that are on record but hard to see.";
const TRUTH = "truth";
const TRUTH_PROMISE = "What the board says is true.";
const TRUTH_UNDER = "For a figure that was wrong, or two pages that disagreed.";
const SPEED = "speed";
/** An id made of markup and entities, and a promise with right-to-left marks. */
const ODD = `<img src=x onerror="globalThis.__goalRan=1"> & <b>bold</b> &amp;`;
const ODD_PROMISE = `<i>slanted</i> &amp; \u202Eright-to-left\u202C "quoted" <script>globalThis.__goalRan=2</script>`;
/** The longest id a goal may have, with no place to break, and the longest texts. */
const LONG = `g${"x".repeat(99)}`;
const LONG_PROMISE = `${"a-very-long-promise ".repeat(9)}${"🎯".repeat(20)}`;
const LONG_UNDER = "🧭".repeat(400);

type Status = "PENDING" | "IN_PROGRESS" | "COMPLETED" | "COMPLETED_UNTRACKED";

interface QueueRow {
  cr: string;
  title: string;
  wave: string;
  dependsOn: string[];
  status: Status;
  seq: number;
  release: string;
  planId?: number;
  points?: number;
  goal?: string;
  lifecycle?: { state: "VOID" | "SUPERSEDED"; by?: string; reason?: string; at: number };
}

const row = (cr: string, seq: number, status: Status, facts: Partial<QueueRow> = {}): QueueRow => ({
  cr,
  title: `the ${cr} work`,
  wave: "13",
  dependsOn: [],
  status,
  seq,
  release: RELEASE,
  ...facts,
});

/**
 * 1.0.0 (shipped) holds 010 and 011; 1.1.0 (in focus) holds the rest.
 *   010  1.0.0, merged, at-a-glance, 5 points
 *   011  1.0.0, merged, truth, 2 points
 *   021  merged, at-a-glance, 13 points
 *   022  in flight, at-a-glance, 8 points
 *   023  pending, at-a-glance, no points
 *   024  voided, at-a-glance, 5 points        (not counted)
 *   025  pending, truth (withdrawn), 3 points
 *   026  pending, speed (nobody registered it), 2 points
 *   027  merged, the odd goal, 1 point
 *   028  pending, the long goal, 3 points
 *   029  pending, no goal, 2 points
 */
function boardQueue(): QueueRow[] {
  return [
    row("CR-GC-010", 1, "COMPLETED", { release: SHIPPED, wave: "12", planId: 10, points: 5, goal: GLANCE }),
    row("CR-GC-011", 2, "COMPLETED", { release: SHIPPED, wave: "12", planId: 11, points: 2, goal: TRUTH }),
    row("CR-GC-021", 10, "COMPLETED", { planId: 21, points: 13, goal: GLANCE }),
    row("CR-GC-022", 20, "IN_PROGRESS", { planId: 22, points: 8, goal: GLANCE }),
    row("CR-GC-023", 30, "PENDING", { goal: GLANCE }),
    row("CR-GC-024", 40, "PENDING", {
      points: 5,
      goal: GLANCE,
      lifecycle: { state: "VOID", reason: "not wanted", at: Date.UTC(2026, 11, 20) },
    }),
    row("CR-GC-025", 50, "PENDING", { points: 3, goal: TRUTH }),
    row("CR-GC-026", 60, "PENDING", { points: 2, goal: SPEED }),
    row("CR-GC-027", 70, "COMPLETED", { planId: 27, points: 1, goal: ODD }),
    row("CR-GC-028", 80, "PENDING", { points: 3, goal: LONG }),
    row("CR-GC-029", 90, "PENDING", { points: 2 }),
  ];
}

function boardGoals(): GoalsBody {
  return {
    ok: true,
    goals: [
      { id: GLANCE, promise: GLANCE_PROMISE, under: GLANCE_UNDER, author: "orchestrator-1", at: 1_798_000_000_000 },
      { id: TRUTH, promise: TRUTH_PROMISE, under: TRUTH_UNDER, withdrawn: true, author: "orchestrator-1", at: 1_798_000_100_000 },
      { id: ODD, promise: ODD_PROMISE, author: "orchestrator-1", at: 1_798_000_200_000 },
      { id: LONG, promise: LONG_PROMISE, under: LONG_UNDER, author: "orchestrator-1", at: 1_798_000_300_000 },
    ],
    undescribed: [SPEED],
  };
}

const closed = (planId: number, cr: string, wave = "13") => ({
  planId,
  cr,
  projectKey: KEY,
  status: "closed",
  wave,
  cycles: [{ id: planId * 10 + 1, label: "c1", status: "done" }],
});
const open = (planId: number, cr: string) => ({
  planId,
  cr,
  projectKey: KEY,
  status: "open",
  wave: "13",
  cycles: [
    { id: planId * 10 + 1, label: "c1", status: "done" },
    { id: planId * 10 + 2, label: "c2", status: "active" },
  ],
});

const PLANS = [
  closed(10, "CR-GC-010", "12"),
  closed(11, "CR-GC-011", "12"),
  closed(21, "CR-GC-021"),
  open(22, "CR-GC-022"),
  closed(27, "CR-GC-027"),
];

const PROPOSALS = [{ label: RELEASE, targetAt: TARGET, timestamp: 1_797_000_000, waves: ["13"] }];
const RELEASES = [
  { version: SHIPPED, commit: "a1b2c3d", releasedAt: 1_796_000_000, crs: ["CR-GC-010", "CR-GC-011"], timestamp: 1_796_000_000_000 },
];

const HISTORY = {
  ok: true,
  releases: [
    {
      labels: [RELEASE],
      state: "in progress",
      crCount: 9,
      waves: [{ wave: "13", crs: ["CR-GC-021", "CR-GC-022", "CR-GC-027"] }],
      workflows: [{ label: RELEASE, gateRuns: [], verificationRuns: 0 }],
    },
    {
      labels: [SHIPPED],
      state: "shipped",
      crCount: 2,
      waves: [{ wave: "12", crs: ["CR-GC-010", "CR-GC-011"] }],
      workflows: [{ label: SHIPPED, gateRuns: [], verificationRuns: 0 }],
    },
  ],
};

/** What the board answers; a test may change any of it before it mounts or between frames. */
interface Board {
  queue: QueueRow[];
  goals: GoalsBody;
  /** ok: answered; fail: a 500; held: answered when `releaseGoals` is called. */
  goalsRead: "ok" | "fail" | "held";
  releases: unknown[];
  proposals: unknown[];
}

let board: Board = freshBoard();
let stream: FakeEventSource | null = null;
let heldGoals: Array<() => void> = [];

function freshBoard(): Board {
  return { queue: boardQueue(), goals: boardGoals(), goalsRead: "ok", releases: RELEASES, proposals: PROPOSALS };
}

function releaseGoals(): void {
  const held = heldGoals;
  heldGoals = [];
  for (const answer of held) answer();
}

const ok = (body: unknown): Response =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

function answer(raw: string): Response | Promise<Response> {
  const url = new URL(raw, "http://localhost");
  const p = url.pathname;
  if (/^\/api\/v2\/projects\/[^/]+\/goals\//.test(p)) {
    return new Response(JSON.stringify({ ok: false, error: "no read of one goal is wanted" }), { status: 404 });
  }
  if (/^\/api\/v2\/projects\/[^/]+\/goals$/.test(p)) {
    if (board.goalsRead === "fail") return new Response(JSON.stringify({ ok: false, error: "the board is down" }), { status: 500 });
    const body = structuredClone(board.goals);
    if (board.goalsRead === "held") return new Promise<Response>((resolve) => heldGoals.push(() => resolve(ok(body))));
    return ok(body);
  }
  if (/\/analytics\/velocity$/.test(p)) {
    return ok({
      ok: true,
      release: RELEASE,
      days: [],
      sampleDays: 0,
      week: { start: "2026-12-21", points: 0, days: [] },
      lastWeek: { start: "2026-12-14", points: 0, days: [] },
      weeks: [],
      inProgress: { points: 0, crs: [] },
    });
  }
  if (/\/analytics\/burndown$/.test(p)) {
    return ok({ ok: true, release: RELEASE, committedPoints: 0, totalPoints: 0, target: TARGET, points: [], unpointed: [] });
  }
  if (/\/analytics\/forecast$/.test(p)) {
    return ok({ ok: true, release: RELEASE, remainingPoints: 0, sampleDays: 0, status: "insufficient_history" });
  }
  if (/\/analytics\/activity$/.test(p)) return ok({ ok: false, error: "not read by the table" });
  if (/^\/api\/v2\/projects\/[^/]+\/milestones/.test(p)) return ok({ ok: true, milestones: [], totalCount: 0 });
  if (/^\/api\/v2\/projects\/[^/]+\/sessions/.test(p)) return ok({ ok: true, sessions: [], totalCount: 0 });
  if (/^\/api\/v2\/projects\/[^/]+\/history/.test(p)) return ok(HISTORY);
  if (/^\/api\/v2\/projects\/[^/]+\/plans/.test(p)) return ok({ ok: true, plans: PLANS });
  if (/^\/api\/v2\/plans$/.test(p)) return ok({ ok: true, plans: [] });
  if (/^\/api\/v2\/projects\/[^/]+\/release-proposals/.test(p)) {
    return ok({ ok: true, proposals: board.proposals, totalCount: board.proposals.length });
  }
  if (/^\/api\/v2\/projects\/[^/]+\/releases/.test(p)) return ok({ ok: true, releases: board.releases });
  if (/^\/api\/v2\/projects\/[^/]+\/queue/.test(p)) return ok({ ok: true, entries: structuredClone(board.queue) });
  if (p === "/api/v2/projects") {
    return ok({
      ok: true,
      projects: [{ key: KEY, name: KEY, type: "backend", agentsOnline: 0, agentsTotal: 0, active: true, lastActivity: TARGET * 1000 }],
    });
  }
  if (p.startsWith("/api/v2/agents")) return ok({ ok: true, agents: [] });
  if (p.startsWith("/api/v2/events")) return ok({ ok: true, events: [], openRuns: [] });
  if (p.startsWith("/api/v2/health")) return ok({ ok: true, version: "2.0.0-test", counts: { events: 0 } });
  if (p.startsWith("/api/v2/quota")) return ok({ ok: true, plans: [] });
  return new Response(JSON.stringify({ ok: false, error: `unscripted url ${raw}` }), { status: 404 });
}

function mountRoadmap(): Promise<void> {
  stream = null;
  return mountUi({
    pathname: `/p/${KEY}/roadmap`,
    fetch: answer,
    beforeBoot: () => {
      installChartLibraryFake();
      installStripLayout();
      const proto = HTMLElement.prototype as unknown as { scrollIntoView?: () => void };
      const had = Object.prototype.hasOwnProperty.call(proto, "scrollIntoView");
      const before = proto.scrollIntoView;
      // happy-dom lays nothing out: a drill's reveal is recorded, never scrolled.
      proto.scrollIntoView = () => {};
      undoAtUnmount(() => {
        if (had) proto.scrollIntoView = before;
        else delete proto.scrollIntoView;
      });
      installEventSource(
        class extends FakeEventSource {
          constructor(url: string) {
            super(url);
            stream = this;
          }
        },
      );
    },
  });
}

async function mounted(): Promise<void> {
  await mountRoadmap();
  openStream();
  await settleReads();
}

function openStream(): void {
  if (stream === null) throw new Error("the page opened no stream");
  (stream as FakeEventSource).open();
}

/** The release strip measures its track and ruler; happy-dom lays nothing out. */
function installStripLayout(): void {
  const proto = globalThis.Element.prototype as unknown as { getBoundingClientRect: (this: Element) => DOMRect };
  const before = proto.getBoundingClientRect;
  proto.getBoundingClientRect = function measured(this: Element): DOMRect {
    const testid = this.getAttribute("data-testid") ?? "";
    const box = (left: number, width: number): DOMRect =>
      ({ x: left, y: 0, left, right: left + width, top: 0, bottom: 0, width, height: 0, toJSON: () => ({}) }) as unknown as DOMRect;
    if (testid === "roadmap-strip-track") return box(0, 800);
    if (testid === "roadmap-strip-ruler") return box(0, 100);
    return box(0, 0);
  };
  undoAtUnmount(() => {
    proto.getBoundingClientRect = before;
  });
}

/** One feed frame of `kind` for the project, and the reads it causes. */
async function frame(kind: string): Promise<void> {
  if (stream === null) throw new Error("the page opened no stream");
  const live = stream as FakeEventSource;
  await actThenSettle(() => live.dispatch(kind, KEY));
}

afterEach(async () => {
  releaseGoals();
  await unmountUi();
  restoreEventSource();
  board = freshBoard();
  delete (globalThis as { __goalRan?: unknown }).__goalRan;
});

// ── reading the table ──────────────────────────────────────────────────────

const all = (selector: string, root: ParentNode = document): HTMLElement[] =>
  Array.from(root.querySelectorAll<HTMLElement>(selector));

const rows = (): HTMLElement[] => all('[data-testid="roadmap-row"]');

function rowFor(cr: string): HTMLElement {
  const found = rows().filter((r) => r.getAttribute("data-cr") === cr);
  expect(found.length, `the table draws one row for ${cr}`).toBe(1);
  return found[0]!;
}

function cellOf(cr: string, column: string): HTMLElement {
  const cells = all(`[data-column="${column}"]`, rowFor(cr));
  expect(cells.length, `${cr}'s row has one ${column} cell`).toBe(1);
  return cells[0]!;
}

/** The goal button on `cr`'s row. */
const goalOf = (cr: string): HTMLElement => goalButtonIn(cellOf(cr, "goal"));

function tabOf(name: string): HTMLElement {
  const tab = all('[data-testid="workspace-tab"]').find((t) => squash(t) === name);
  if (tab === undefined) throw new Error(`no workspace tab ${name}`);
  return tab;
}

const selectedRows = (): string[] =>
  rows()
    .filter((r) => r.getAttribute("data-selected") === "true")
    .map((r) => r.getAttribute("data-cr") ?? "");

/** The CRs whose row holds an expanded goal button, one for each such button. */
const expandedOn = (): string[] =>
  expandedButtons().map((b) => b.closest('[data-testid="roadmap-row"]')?.getAttribute("data-cr") ?? nameOf(b));

function gateFor(version: string): HTMLElement {
  const gates = all('[data-testid="roadmap-gate"]').filter((g) => g.getAttribute("data-version") === version);
  expect(gates.length, `the strip draws one gate for ${version}`).toBe(1);
  return gates[0]!;
}

/** Where the page is: its address, whether the Roadmap tab is on, and what a drill marked. */
function where(): { pathname: string; roadmap: boolean; drilled: number } {
  return {
    pathname: location.pathname,
    roadmap: tabOf("Roadmap").classList.contains("on"),
    drilled: all('[data-drill-target="true"]').length,
  };
}

const ON_ROADMAP = { pathname: `/p/${KEY}/roadmap`, roadmap: true, drilled: 0 };

const GLANCE_FIGURES = "1.1.0: 3 CRs, 21 points, 13 merged, 1 without points";

// ── the button ─────────────────────────────────────────────────────────────

describe("a goal in the Roadmap's table is a button that names it whole", () => {
  test("each goal a CR names is a button with its name, labelled whole and not pressed, and no card is open", async () => {
    await mounted();
    for (const [cr, goal] of [
      ["CR-GC-021", GLANCE],
      ["CR-GC-025", TRUTH],
      ["CR-GC-026", SPEED],
      ["CR-GC-027", ODD],
      ["CR-GC-028", LONG],
    ] as const) {
      const button = goalOf(cr);
      const says = buttonSays(button);
      expect({ cr, tag: says.tag, type: says.type, goal: says.goal, label: says.label, expanded: says.expanded }).toEqual({
        cr,
        tag: "BUTTON",
        type: "button",
        goal,
        label: goal,
        expanded: "false",
      });
      expect(squash(button)).toBe(goal);
      expect(bdiHolds(button, goal), `${cr}'s goal is isolated in a <bdi>`).toBe(true);
    }
    expect(openCardGoals()).toEqual([]);
  });

  test("a CR without a goal has no goal button, and keeps its quiet dash", async () => {
    await mounted();
    expect(goalButtons(cellOf("CR-GC-029", "goal")).map(nameOf)).toEqual([]);
    expect(squash(cellOf("CR-GC-029", "goal"))).toBe("—");
  });

  test("a goal's markup is drawn as text and nothing in it runs, on the button and in its card", async () => {
    await mounted();
    const button = goalOf("CR-GC-027");
    expect(firstTagIn(button, "img, b, script")).toBeNull();
    await actThenSettle(() => press(button));
    const card = theCard();
    expect(firstTagIn(card, "img, b, i, script")).toBeNull();
    expect(cardSays(card)).toMatchObject({ name: ODD, promise: ODD_PROMISE, under: null });
    expect(bdiHolds(card, ODD)).toBe(true);
    expect(bdiHolds(card, ODD_PROMISE)).toBe(true);
    expect((globalThis as { __goalRan?: unknown }).__goalRan).toBeUndefined();
  });
});

// ── under the mouse ────────────────────────────────────────────────────────

describe("with the mouse on a goal, before any click, its promise shows in one line and never its name again", () => {
  test("the title of each goal says its promise, withdrawn in front where it was, or that it has no summary", async () => {
    await mounted();
    expect(buttonSays(goalOf("CR-GC-021")).title).toBe(GLANCE_PROMISE);
    expect(buttonSays(goalOf("CR-GC-027")).title).toBe(ODD_PROMISE);
    expect(buttonSays(goalOf("CR-GC-028")).title).toBe(LONG_PROMISE);
    expect(buttonSays(goalOf("CR-GC-026")).title).toBe(NO_SUMMARY);
    const withdrawn = buttonSays(goalOf("CR-GC-025")).title ?? "";
    expect(withdrawn.startsWith("withdrawn")).toBe(true);
    expect(withdrawn.endsWith(TRUTH_PROMISE)).toBe(true);
    expect(withdrawn).not.toMatch(/[\r\n]/);
  });

  test("nothing in a goal cell has the goal's name for its title", async () => {
    await mounted();
    for (const [cr, goal] of [
      ["CR-GC-021", GLANCE],
      ["CR-GC-025", TRUTH],
      ["CR-GC-026", SPEED],
      ["CR-GC-027", ODD],
      ["CR-GC-028", LONG],
    ] as const) {
      const cell = cellOf(cr, "goal");
      const titled = [cell, ...all("[title]", cell)].map((el) => el.getAttribute("title"));
      expect({ cr, repeats: titled.includes(goal) }).toEqual({ cr, repeats: false });
    }
  });
});

// ── the card ───────────────────────────────────────────────────────────────

describe("a click on a goal opens its card: the name, the promise, what belongs under it and how much of the release serves it", () => {
  test("a registered goal's card says its name, promise, what is under it and the release's figures, in that order", async () => {
    await mounted();
    const button = goalOf("CR-GC-021");
    await actThenSettle(() => press(button));
    const card = theCard();
    expect(cardSays(card)).toEqual({
      goal: GLANCE,
      name: GLANCE,
      withdrawn: null,
      promise: GLANCE_PROMISE,
      under: GLANCE_UNDER,
      figures: GLANCE_FIGURES,
    });
    expect(cardPartOrder(card)).toEqual(["name", "promise", "under", "figures"]);
    expect(buttonSays(button).expanded).toBe("true");
    expect(card.id).not.toBe("");
    expect(button.getAttribute("aria-controls")).toBe(card.id);
  });

  test("a withdrawn goal's card says withdrawn above its promise as it last was, and its figures stand", async () => {
    await mounted();
    await actThenSettle(() => press(goalOf("CR-GC-025")));
    expect(cardSays()).toEqual({
      goal: TRUTH,
      name: TRUTH,
      withdrawn: "withdrawn",
      promise: TRUTH_PROMISE,
      under: TRUTH_UNDER,
      figures: "1.1.0: 1 CR, 3 points, 0 merged",
    });
    expect(cardPartOrder()).toEqual(["name", "withdrawn", "promise", "under", "figures"]);
  });

  test("a goal nobody registered still stands on its CR, and its card says it has no summary, its figures standing", async () => {
    await mounted();
    await actThenSettle(() => press(goalOf("CR-GC-026")));
    expect(cardSays()).toEqual({
      goal: SPEED,
      name: SPEED,
      withdrawn: null,
      promise: NO_SUMMARY,
      under: null,
      figures: "1.1.0: 1 CR, 2 points, 0 merged",
    });
  });

  test("the longest name, promise and what is under it are given whole in the card and the label", async () => {
    await mounted();
    const button = goalOf("CR-GC-028");
    expect(button.getAttribute("aria-label")).toBe(LONG);
    await actThenSettle(() => press(button));
    const says = cardSays();
    expect(says.name).toBe(LONG);
    expect([...says.promise].length).toBe(200);
    expect(says.promise).toBe(LONG_PROMISE);
    expect([...(says.under ?? "")].length).toBe(400);
    expect(says.under).toBe(LONG_UNDER);
    expect(says.figures).toBe("1.1.0: 1 CR, 3 points, 0 merged");
  });

  test("the card holds nothing that takes the focus", async () => {
    await mounted();
    await actThenSettle(() => press(goalOf("CR-GC-021")));
    expect(focusablesIn(theCard())).toEqual([]);
  });

  test("a screen reader hears the button's name and state, and the card's words as it opens", async () => {
    await mounted();
    const button = goalOf("CR-GC-021");
    expect(heardOnOpen(button)).not.toContain(GLANCE_PROMISE);
    button.focus();
    pressOnFocus("Enter");
    await settleReads();
    const card = theCard();
    expect({ label: button.getAttribute("aria-label"), expanded: button.getAttribute("aria-expanded") }).toEqual({
      label: GLANCE,
      expanded: "true",
    });
    const heard = heardOnOpen(button);
    expect(heard).toContain(GLANCE_PROMISE);
    expect(heard).toContain(GLANCE_FIGURES);
    // A dialog, where the card is one, is not modal: it traps nothing.
    if (card.getAttribute("role") === "dialog") expect(card.getAttribute("aria-modal")).not.toBe("true");
    expect(whoHasFocus()).toBe(`goal-button ${GLANCE}`);
  });
});

// ── the row ────────────────────────────────────────────────────────────────

describe("a click on a goal neither selects its row nor opens it", () => {
  test("the goal on a pending CR's row opens its card and selects no row, where a click on the row selects it", async () => {
    await mounted();
    await actThenSettle(() => press(goalOf("CR-GC-023")));
    expect(selectedRows()).toEqual([]);
    expect(where()).toEqual(ON_ROADMAP);
    expect(cardSays().goal).toBe(GLANCE);

    // Non-vacuity: the row itself is selected by a click.
    await actThenSettle(() => rowFor("CR-GC-023").click());
    expect(selectedRows()).toEqual(["CR-GC-023"]);
  });

  test("the goal on a merged and on an in-flight CR's row opens its card and the page stays on the Roadmap", async () => {
    await mounted();
    await actThenSettle(() => press(goalOf("CR-GC-021")));
    expect(where()).toEqual(ON_ROADMAP);
    expect(cardSays().goal).toBe(GLANCE);
    await actThenSettle(() => press(goalOf("CR-GC-022")));
    expect(where()).toEqual(ON_ROADMAP);
    expect(selectedRows()).toEqual([]);
    expect(cardSays().goal).toBe(GLANCE);

    // Non-vacuity: a click on the merged row itself leaves the Roadmap.
    await actThenSettle(() => rowFor("CR-GC-021").click());
    expect(where().pathname).toBe(`/p/${KEY}`);
  });

  test("Enter on a goal opens its card and not its row", async () => {
    await mounted();
    goalOf("CR-GC-021").focus();
    pressOnFocus("Enter");
    await settleReads();
    expect(where()).toEqual(ON_ROADMAP);
    expect(selectedRows()).toEqual([]);
    expect(cardSays().goal).toBe(GLANCE);
  });
});

// ── opening and closing ────────────────────────────────────────────────────

describe("a goal's card opens by pointer, keyboard and touch, and closes as said, one at a time", () => {
  test("a second click on the goal closes its card", async () => {
    await mounted();
    const button = goalOf("CR-GC-021");
    await actThenSettle(() => press(button));
    expect(openCardGoals()).toHaveLength(1);
    await actThenSettle(() => press(button));
    expect(openCardGoals()).toEqual([]);
    expect(buttonSays(button).expanded).toBe("false");
    expect(button.hasAttribute("aria-controls") && document.getElementById(button.getAttribute("aria-controls")!) !== null).toBe(false);
  });

  test("a click elsewhere closes the card, and a click in the card keeps it open", async () => {
    await mounted();
    const button = goalOf("CR-GC-021");
    await actThenSettle(() => press(button));
    await actThenSettle(() => press(theCard()));
    expect(cardSays().goal).toBe(GLANCE);
    await actThenSettle(() => press(cellOf("CR-GC-029", "title")));
    expect(openCardGoals()).toEqual([]);
    expect(buttonSays(button).expanded).toBe("false");
  });

  test("another goal's opening closes the first, and the same goal on another row is another opening", async () => {
    await mounted();
    const first = goalOf("CR-GC-021");
    await actThenSettle(() => press(first));
    await actThenSettle(() => press(goalOf("CR-GC-025")));
    expect(openCardGoals()).toHaveLength(1);
    expect(cardSays().goal).toBe(TRUTH);
    expect(buttonSays(first).expanded).toBe("false");
    expect(buttonSays(goalOf("CR-GC-025")).expanded).toBe("true");

    await actThenSettle(() => press(goalOf("CR-GC-022")));
    expect(openCardGoals()).toHaveLength(1);
    expect(cardSays().goal).toBe(GLANCE);
    expect(expandedOn()).toEqual(["CR-GC-022"]);
  });

  test("Enter and Space open the card with the focus left on the goal, and Escape closes it with the focus on the goal", async () => {
    await mounted();
    const button = goalOf("CR-GC-021");
    button.focus();
    pressOnFocus("Enter");
    await settleReads();
    expect(cardSays().goal).toBe(GLANCE);
    expect(whoHasFocus()).toBe(`goal-button ${GLANCE}`);

    pressOnFocus("Escape");
    await settleReads();
    expect(openCardGoals()).toEqual([]);
    expect(whoHasFocus()).toBe(`goal-button ${GLANCE}`);
    expect(where()).toEqual(ON_ROADMAP);

    pressOnFocus(" ");
    await settleReads();
    expect(cardSays().goal).toBe(GLANCE);
    expect(whoHasFocus()).toBe(`goal-button ${GLANCE}`);
    pressOnFocus(" ");
    await settleReads();
    expect(openCardGoals()).toEqual([]);
  });

  test("Escape closes a card opened by a click and brings the focus back to its goal", async () => {
    await mounted();
    const button = goalOf("CR-GC-025");
    await actThenSettle(() => press(button));
    expect(openCardGoals()).toHaveLength(1);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await settleReads();
    expect(openCardGoals()).toEqual([]);
    expect(whoHasFocus()).toBe(`goal-button ${TRUTH}`);
    expect(where()).toEqual(ON_ROADMAP);
  });

  test("Escape with the focus moved on to another goal closes the card and leaves the focus on that goal", async () => {
    await mounted();
    goalOf("CR-GC-021").focus();
    pressOnFocus("Enter");
    await settleReads();
    expect(cardSays().goal).toBe(GLANCE);
    goalOf("CR-GC-025").focus();
    pressOnFocus("Escape");
    await settleReads();
    expect(openCardGoals()).toEqual([]);
    expect(whoHasFocus()).toBe(`goal-button ${TRUTH}`);
  });

  test("Escape with the focus moved on to a tab closes the card and leaves the focus on the tab", async () => {
    await mounted();
    await actThenSettle(() => press(goalOf("CR-GC-021")));
    expect(cardSays().goal).toBe(GLANCE);
    const tab = tabOf("Workflow");
    tab.focus();
    const onTab = (): boolean => document.activeElement === tab;
    expect(onTab(), "the Workflow tab holds the focus").toBe(true);
    pressOnFocus("Escape");
    await settleReads();
    expect(openCardGoals()).toEqual([]);
    expect(onTab(), `the Workflow tab keeps the focus, not ${whoHasFocus()}`).toBe(true);
    expect(where()).toEqual(ON_ROADMAP);
  });

  test("Escape with the focus in nothing closes the card and brings the focus to its goal", async () => {
    await mounted();
    await actThenSettle(() => press(goalOf("CR-GC-026")));
    (document.activeElement as HTMLElement).blur();
    expect(whoHasFocus()).toBe("nothing (the page's body)");
    pressOnFocus("Escape");
    await settleReads();
    expect(openCardGoals()).toEqual([]);
    expect(whoHasFocus()).toBe(`goal-button ${SPEED}`);
  });

  test("a tap opens the card and a tap elsewhere closes it", async () => {
    await mounted();
    const button = goalOf("CR-GC-026");
    await actThenSettle(() => press(button, "touch"));
    expect(cardSays().goal).toBe(SPEED);
    expect(selectedRows()).toEqual([]);
    await actThenSettle(() => press(cellOf("CR-GC-029", "title"), "touch"));
    expect(openCardGoals()).toEqual([]);
    expect(buttonSays(button).expanded).toBe("false");
  });

  test("leaving the tab closes the card, and coming back finds none open", async () => {
    await mounted();
    await actThenSettle(() => press(goalOf("CR-GC-021")));
    expect(openCardGoals()).toHaveLength(1);
    await actThenSettle(() => tabOf("Workflow").click());
    expect(openCardGoals()).toEqual([]);
    await actThenSettle(() => tabOf("Roadmap").click());
    expect(openCardGoals()).toEqual([]);
    expect(expandedOn()).toEqual([]);
  });
});

// ── the release on show ────────────────────────────────────────────────────

describe("a goal's figures are those of the queue for the release on show", () => {
  test("the shipped release on show gives the figures of its own CRs", async () => {
    await mounted();
    await actThenSettle(() => gateFor(SHIPPED).click());
    await actThenSettle(() => press(goalOf("CR-GC-010")));
    expect(cardSays().figures).toBe("1.0.0: 1 CR, 5 points, 5 merged");
  });

  test("with no release registered the whole queue is on show, and the figures are of all releases", async () => {
    board.releases = [];
    board.proposals = [];
    await mounted();
    await actThenSettle(() => press(goalOf("CR-GC-021")));
    expect(cardSays().figures).toBe("all releases: 4 CRs, 26 points, 18 merged, 1 without points");
  });

  test("a CR planned for a goal on the feed's next frame shows in its figures", async () => {
    await mounted();
    board.queue = boardQueue().map((entry) => (entry.cr === "CR-GC-029" ? { ...entry, goal: GLANCE } : entry));
    await frame("events");
    await actThenSettle(() => press(goalOf("CR-GC-029")));
    expect(cardSays().figures).toBe("1.1.0: 4 CRs, 23 points, 13 merged, 1 without points");
  });
});

describe("an open card follows the table's redraw, with no scroll", () => {
  test("a card whose CR moves to another release closes with the frame that takes its row away", async () => {
    await mounted();
    await actThenSettle(() => press(goalOf("CR-GC-026")));
    expect(cardSays().goal).toBe(SPEED);
    board.queue = boardQueue().map((entry) => (entry.cr === "CR-GC-026" ? { ...entry, release: "3.0.0" } : entry));
    await frame("events");
    expect(rows().some((r) => r.getAttribute("data-cr") === "CR-GC-026")).toBe(false);
    expect(openCardGoals()).toEqual([]);
    expect(expandedOn()).toEqual([]);
  });

  test("a card still closes with the frame that takes its row away when a garbage collection came while it was open", async () => {
    await mounted();
    await actThenSettle(() => press(goalOf("CR-GC-026")));
    expect(cardSays().goal).toBe(SPEED);
    await settleDom({ ticks: 1 });
    Bun.gc(true);
    await settleDom({ ticks: 1 });
    Bun.gc(true);
    board.queue = boardQueue().map((entry) => (entry.cr === "CR-GC-026" ? { ...entry, release: "3.0.0" } : entry));
    await frame("events");
    expect(rows().some((r) => r.getAttribute("data-cr") === "CR-GC-026")).toBe(false);
    expect(openCardGoals()).toEqual([]);
    expect(expandedOn()).toEqual([]);
  });

  test("a card whose CR names another goal now closes with the frame that took its goal away", async () => {
    await mounted();
    await actThenSettle(() => press(goalOf("CR-GC-026")));
    expect(cardSays().goal).toBe(SPEED);
    board.queue = boardQueue().map((entry) => (entry.cr === "CR-GC-026" ? { ...entry, goal: GLANCE } : entry));
    await frame("events");
    expect(buttonSays(goalOf("CR-GC-026")).expanded).toBe("false");
    expect(openCardGoals()).toEqual([]);
    expect(expandedOn()).toEqual([]);
  });

  test("a card whose row is only redrawn stays open on its new button, with the new figures", async () => {
    await mounted();
    await actThenSettle(() => press(goalOf("CR-GC-021")));
    expect(cardSays().figures).toBe(GLANCE_FIGURES);
    board.queue = boardQueue().map((entry) => (entry.cr === "CR-GC-023" ? { ...entry, points: 5 } : entry));
    await frame("events");
    expect(cardSays().goal).toBe(GLANCE);
    expect(cardSays().figures).toBe("1.1.0: 3 CRs, 26 points, 13 merged");
    const button = goalOf("CR-GC-021");
    expect(button.isConnected).toBe(true);
    expect(expandedOn()).toEqual(["CR-GC-021"]);
    expect(expandedButtons()[0] === button, "the expanded button is the one drawn now").toBe(true);
    expect(button.getAttribute("aria-controls")).toBe(theCard().id);
  });
});

// ── the reads ──────────────────────────────────────────────────────────────

describe("the goals are read once for the page and again when the queue changes, never goal by goal", () => {
  test("the page reads the goals once, and opening cards reads nothing more", async () => {
    await mounted();
    expect(goalsReads()).toEqual([`/api/v2/projects/${KEY}/goals`]);
    const mark = uiFetchLog.length;
    for (const cr of ["CR-GC-021", "CR-GC-025", "CR-GC-026", "CR-GC-028", "CR-GC-022"]) {
      await actThenSettle(() => press(goalOf(cr)));
    }
    expect(uiFetchLog.slice(mark)).toEqual([]);
    expect(oneGoalReads()).toEqual([]);
  });

  test("a feed frame that says the queue changed reads the goals once more, and a goal's new words show", async () => {
    await mounted();
    const before = goalsReads().length;
    board.goals.goals[2] = { id: ODD, promise: "Plain words at last.", author: "orchestrator-1", at: 1_798_000_400_000 };
    await frame("events");
    expect(goalsReads().length).toBe(before + 1);
    expect(buttonSays(goalOf("CR-GC-027")).title).toBe("Plain words at last.");
    await actThenSettle(() => press(goalOf("CR-GC-027")));
    expect(cardSays().promise).toBe("Plain words at last.");
    expect(oneGoalReads()).toEqual([]);
  });

  test("a page that names no goal reads no goals", async () => {
    board.queue = boardQueue().map(({ goal: _goal, ...entry }) => entry);
    await mounted();
    expect(goalButtons()).toEqual([]);
    expect(goalsReads()).toEqual([]);
  });

  test("until the goals have come a goal is named as now and its card says its summary can't be read now", async () => {
    board.goalsRead = "held";
    const mounting = mountRoadmap();
    await waitUntil(() => goalsReads().length === 1 && all('[data-column="goal"]').length > 0, "the table drawn, the goals asked");
    await waitUntil(() => goalButtons().length > 0, "the goals named before their read has come");
    const button = goalButtons().find((b) => b.getAttribute("data-goal") === GLANCE)!;
    expect(squash(button)).toBe(GLANCE);
    expect(buttonSays(button).title).toBe(UNREADABLE);
    press(button);
    await settleDom({ ticks: 8 });
    expect(cardSays()).toMatchObject({ name: GLANCE, promise: UNREADABLE, under: null });
    releaseGoals();
    await mounting;
    openStream();
    await settleReads();
    // Come, the goal says its promise.
    expect(buttonSays(goalOf("CR-GC-021")).title).toBe(GLANCE_PROMISE);
    // A card left open shows the promise now; a card the mount closed opens on it.
    if (openCards().length === 0) await actThenSettle(() => press(goalOf("CR-GC-021")));
    expect(cardSays()).toMatchObject({ name: GLANCE, promise: GLANCE_PROMISE, under: GLANCE_UNDER });
  });

  test("where the goals' read failed, a card says its summary can't be read now, its figures standing, until a read comes", async () => {
    board.goalsRead = "fail";
    await mounted();
    const button = goalOf("CR-GC-021");
    expect(squash(button)).toBe(GLANCE);
    expect(buttonSays(button).title).toBe(UNREADABLE);
    await actThenSettle(() => press(button));
    expect(cardSays()).toEqual({
      goal: GLANCE,
      name: GLANCE,
      withdrawn: null,
      promise: UNREADABLE,
      under: null,
      figures: GLANCE_FIGURES,
    });
    await actThenSettle(() => press(button));

    board.goalsRead = "ok";
    await frame("events");
    expect(buttonSays(goalOf("CR-GC-021")).title).toBe(GLANCE_PROMISE);
    await actThenSettle(() => press(goalOf("CR-GC-021")));
    expect(cardSays().promise).toBe(GLANCE_PROMISE);
  });
});
