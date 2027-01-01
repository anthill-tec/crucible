// Events are icons on one line: above an orchestrator's lane its rulings,
// gates and other events stand on a single line, each an icon alone, with no
// words beside it, however many. Each kind has its own icon; those too close
// to tell apart are one icon with their number beside it, the most pressing
// of them shown. The key names the icons on show. A click or Enter pins the
// icon's card open; a second click on the same icon closes it, as do Escape
// and a click elsewhere. A joined icon's card lists each event in time order,
// with its own icon, time, kind and whole words; a click on one of them does
// nothing here, and the card's foot fits the view to the group. With events
// on, at every zoom and however many there are, an orchestrator's lane is one
// line of icons higher than with them off, and no more; no event is lost
// from the count.
//
// The contract this suite sets, beyond tests/helpers/timeline-tab-board.ts's
// and tests/helpers/timeline-card.ts's:
//
//   timeline-event / timeline-gate   a lone event / gate on the line, as now
//                          (`data-event-id` / `data-gate-id`, `data-at`);
//   timeline-flags         icons joined into one: `data-at` the first's time,
//                          `data-count` how many it stands for (2 or more),
//                          its number beside it (`timeline-flags-count`);
//     each of the three carries `data-icon`: gate-failed | question | ruling
//     | decision | gate-passed | note | other (the joined one's the most
//     pressing of its own), and draws no words;
//   timeline-key-item      `data-mark` "flag-<icon>" for each icon on show;
//   timeline-card-item     in a joined icon's card, one for each event, in
//                          time order, `data-at`, `data-icon`;
//   timeline-card-zoom     at a joined icon's card's foot, a button that fits
//                          the view to the group.
//   A lane's height is its `style.height`.
//
// Drives the REAL public/app.js under happy-dom, the clock set.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { actThenSettle, unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import { NOW, RELEASE, TIMELINE_PATH, all, choose, defaultQueue, mountTimeline, squash, view, type QueueRow, type TimelineBoard } from "../helpers/timeline-tab-board";
import { DAY, HOUR, MINUTE, ORCH, ORCH_LANE, T, clockIn, defaultExtents, defaultRecords, type EventRec, type GateRec, type Records } from "../helpers/timeline-tab-records";
import { VIEW_WIDTH, measureTheView } from "../helpers/timeline-line";
import { after, card, cards, clickOn, focusOn, pressKey } from "../helpers/timeline-card";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

const LAYERS_KEY = "crucible.timeline.layers";
const on = { [LAYERS_KEY]: "spend:on,runs:on,cycles:on,events:on,agent links:off,other projects:on" };
const off = { [LAYERS_KEY]: "spend:on,runs:on,cycles:on,events:off,agent links:off,other projects:on" };
const FLAG_MARKS = ["timeline-event", "timeline-gate", "timeline-flags"];

/** The icons on `lane`'s line. */
function icons(lane = ORCH_LANE): HTMLElement[] {
  const el = all("timeline-lane").find((l) => l.getAttribute("data-lane") === lane);
  return el === undefined ? [] : FLAG_MARKS.flatMap((t) => Array.from(el.querySelectorAll<HTMLElement>(`[data-testid="${t}"]`)));
}
/** The number a joined icon draws for `n` events: its digits, 99+ from a hundred on. */
const numberOf = (n: number): string => (n >= 100 ? "99+" : String(n));
/** What an icon draws, px, by the page's own arithmetic: 14 for the icon, and for a joined one a gap of 4 and its number at 7.2 px a character. */
const drawnPx = (numberText: string | null): number => (numberText === null ? 14 : 14 + 4 + 7.2 * numberText.length);
const countOf = (el: Element): number => (el.getAttribute("data-testid") === "timeline-flags" ? Number(el.getAttribute("data-count")) : 1);
function laneHeight(lane = ORCH_LANE): number {
  const el = all("timeline-lane").find((l) => l.getAttribute("data-lane") === lane);
  expect(el, `${lane} is drawn`).toBeDefined();
  return parseFloat(el!.style.height);
}

// ── the board's own numbers: 90 rulings and 23 gates over ten days, 40 within a day ──

const D0 = T - 9 * DAY;
const BUSY_DAY = T - 4 * DAY;

function boardEvents(): { events: EventRec[]; gates: GateRec[] } {
  const events: EventRec[] = [];
  const gates: GateRec[] = [];
  let id = 5_000;
  for (let i = 0; i < 40; i++) {
    const at = BUSY_DAY + i * 36 * MINUTE;
    if (i % 4 === 3) gates.push({ id: `g-${id++}`, at, outcome: i % 8 === 7 ? "failed" : "passed", cr: "CR-C", lane: ORCH_LANE });
    else events.push({ id: id++, type: "ruling", reporter: ORCH, lane: ORCH_LANE, at, cr: "CR-C", text: `ruling ${i} on the busy day` });
  }
  for (let i = 0; i < 73; i++) {
    const day = i % 9 < 5 ? i % 9 : (i % 9) + 1;
    const at = D0 + day * DAY + Math.floor(i / 9) * 2 * HOUR + 30 * MINUTE;
    if (i < 60) events.push({ id: id++, type: "ruling", reporter: ORCH, lane: ORCH_LANE, at, text: `ruling ${i}` });
    else gates.push({ id: `g-${id++}`, at, outcome: i % 2 === 0 ? "passed" : "failed", lane: ORCH_LANE });
  }
  return { events, gates };
}

/** The default board over ten days, the orchestrator's lane holding the board's numbers; CR-DAY is the busy day, CR-HOUR an hour of it. */
function tenDays(withEvents = true): TimelineBoard {
  const records: Records = defaultRecords();
  records.reach = { first: D0 - DAY, wholeSince: {} };
  records.sessions[0]!.startedAt = D0 - DAY;
  const { events, gates } = boardEvents();
  records.events = withEvents ? events : [];
  records.gates = withEvents ? gates : [];
  const extents = defaultExtents();
  extents[`release:${RELEASE}`] = { first: D0, last: T + 165 * MINUTE };
  extents["cr:CR-DAY"] = { first: BUSY_DAY, last: BUSY_DAY + DAY - MINUTE };
  extents["cr:CR-HOUR"] = { first: BUSY_DAY + 5 * HOUR, last: BUSY_DAY + 6 * HOUR };
  const queue: QueueRow[] = [
    ...defaultQueue(),
    { cr: "CR-DAY", title: "the busy day", wave: "13", dependsOn: [], status: "COMPLETED", seq: 50, release: RELEASE, points: 1 },
    { cr: "CR-HOUR", title: "an hour of it", wave: "13", dependsOn: [], status: "COMPLETED", seq: 60, release: RELEASE, points: 1 },
  ];
  return { records, extents, queue };
}

/** The records' flags in `view`'s stretch. */
function flagsIn(v: { since: number; until: number }): number {
  const { events, gates } = boardEvents();
  return [...events, ...gates].filter((f) => f.at >= v.since && f.at < v.until).length;
}

async function openAt(scope: "release" | "CR-DAY" | "CR-HOUR", storage: Record<string, string>, board: TimelineBoard = tenDays()): Promise<void> {
  await mountTimeline(board, TIMELINE_PATH, storage, measureTheView);
  if (scope === "release") await choose("release", RELEASE);
  else await choose("cr", scope);
}

describe("each event is an icon alone on one line, its own kind's", () => {
  test("the default CR's events and gates: each its kind's icon, no words beside any", async () => {
    await mountTimeline(
      (() => {
        const b = tenDays(false);
        b.records.events = [
          { id: 41, type: "ruling-asked", reporter: ORCH, lane: ORCH_LANE, at: T + 20 * MINUTE, cr: "CR-C", text: "which cap holds for FIX" },
          { id: 43, type: "Gate-Decision", reporter: ORCH, lane: ORCH_LANE, at: T + 60 * MINUTE, text: "merge it" },
          { id: 44, type: "note", reporter: ORCH, lane: ORCH_LANE, at: T + 80 * MINUTE, text: "a note" },
          { id: 45, type: "dispatched", reporter: ORCH, lane: ORCH_LANE, at: T + 100 * MINUTE, text: "RED started" },
          { id: 46, type: "RULING", reporter: ORCH, lane: ORCH_LANE, at: T + 120 * MINUTE, text: "the cap is $2.50" },
        ];
        b.records.gates = [
          { id: "g-c-1", at: T + 140 * MINUTE, outcome: "failed", cr: "CR-C", lane: ORCH_LANE },
          { id: "g-c-2", at: T + 162 * MINUTE, outcome: "passed", cr: "CR-C", lane: ORCH_LANE },
        ];
        return b;
      })(),
      TIMELINE_PATH,
      on,
      measureTheView,
    );
    const byId = (testid: string, attr: string, v: string): HTMLElement => icons().find((i) => i.getAttribute("data-testid") === testid && i.getAttribute(attr) === v)!;
    const expected: Array<[string, string, string, string]> = [
      ["timeline-event", "data-event-id", "41", "question"],
      ["timeline-event", "data-event-id", "43", "decision"],
      ["timeline-event", "data-event-id", "44", "note"],
      ["timeline-event", "data-event-id", "45", "other"],
      ["timeline-event", "data-event-id", "46", "ruling"],
      ["timeline-gate", "data-gate-id", "g-c-1", "gate-failed"],
      ["timeline-gate", "data-gate-id", "g-c-2", "gate-passed"],
    ];
    for (const [testid, attr, v, icon] of expected) {
      const el = byId(testid, attr, v);
      expect(el, `${testid} ${v}`).toBeDefined();
      expect(el.getAttribute("data-icon"), `${v}'s icon`).toBe(icon);
      expect(squash(el), `${v} draws no words`).toBe("");
    }
    const keyed = all("timeline-key-item").map((k) => k.getAttribute("data-mark")).filter((m) => (m ?? "").startsWith("flag-"));
    expect(keyed.sort()).toEqual(["flag-decision", "flag-gate-failed", "flag-gate-passed", "flag-note", "flag-other", "flag-question", "flag-ruling"]);
  });

  test("the key names only the icons on show", async () => {
    const b = tenDays(false);
    b.records.events = [{ id: 46, type: "ruling", reporter: ORCH, lane: ORCH_LANE, at: T + 120 * MINUTE, text: "the cap" }];
    await mountTimeline(b, TIMELINE_PATH, on, measureTheView);
    const keyed = all("timeline-key-item").map((k) => k.getAttribute("data-mark")).filter((m) => (m ?? "").startsWith("flag-"));
    expect(keyed).toEqual(["flag-ruling"]);
  });
});

describe("with the board's own numbers the lane is one line of icons higher at every zoom, and no event is lost", () => {
  test("at ten days, a day and an hour: the same one line more than with events off, and the icons' counts add up to the events in view", async () => {
    const rise: number[] = [];
    for (const scope of ["release", "CR-DAY", "CR-HOUR"] as const) {
      await openAt(scope, off);
      const without = laneHeight();
      await unmountUi();
      restoreEventSource();
      await openAt(scope, on);
      const drawn = icons();
      expect(drawn.length, `${scope}: icons drawn`).toBeGreaterThan(0);
      expect(drawn.reduce((n, el) => n + countOf(el), 0), `${scope}: no event lost from the count`).toBe(flagsIn(view()));
      for (const el of drawn) expect(squash(el).replace(/\d+/g, "").trim(), `${scope}: no words beside an icon`).toBe("");
      rise.push(laneHeight() - without);
      await unmountUi();
      restoreEventSource();
    }
    expect(rise[0]!, "events on raise the lane").toBeGreaterThan(0);
    expect(rise[0]!, "by one line of icons, no more").toBeLessThanOrEqual(24);
    expect(rise, "the same line at every zoom").toEqual([rise[0]!, rise[0]!, rise[0]!]);
  });

  test("two events or a hundred and thirteen: the same one line", async () => {
    const few = tenDays(false);
    few.records.events = boardEvents().events.slice(0, 2);
    await openAt("release", off, few);
    const without = laneHeight();
    await unmountUi();
    restoreEventSource();
    await openAt("release", on, few);
    const twoRise = laneHeight() - without;
    await unmountUi();
    restoreEventSource();
    await openAt("release", on);
    expect(laneHeight() - without).toBe(twoRise);
  });

  test("at ten days the busy day's icons join, each with its number, the most pressing shown; at its own day they stand apart", async () => {
    await openAt("release", on);
    const joined = icons().filter((i) => i.getAttribute("data-testid") === "timeline-flags");
    expect(joined.length).toBeGreaterThan(0);
    for (const j of joined) {
      const n = Number(j.getAttribute("data-count"));
      expect(n).toBeGreaterThanOrEqual(2);
      expect(squash(j.querySelector('[data-testid="timeline-flags-count"]'))).toBe(numberOf(n));
    }
    const busy = joined.filter((j) => Number(j.getAttribute("data-at")) >= BUSY_DAY && Number(j.getAttribute("data-at")) < BUSY_DAY + DAY);
    expect(busy.length).toBeGreaterThan(0);
    // The busy day's eighth flags are failed gates: a group holding one shows it.
    const failedAt = boardEvents().gates.filter((g) => g.outcome === "failed" && g.at >= BUSY_DAY && g.at < BUSY_DAY + DAY).map((g) => g.at);
    // A group holds the flags from its first up to the next icon's first.
    const starts = icons()
      .map((i) => Number(i.getAttribute("data-at")))
      .sort((a, b) => a - b);
    for (const j of busy) {
      const first = Number(j.getAttribute("data-at"));
      const next = starts.find((at) => at > first) ?? Infinity;
      const holdsFailed = failedAt.some((at) => at >= first && at < next);
      if (holdsFailed) expect(j.getAttribute("data-icon")).toBe("gate-failed");
    }
    await unmountUi();
    restoreEventSource();
    await openAt("CR-DAY", on);
    const onTheDay = icons().filter((i) => Number(i.getAttribute("data-at")) >= BUSY_DAY && Number(i.getAttribute("data-at")) < BUSY_DAY + DAY);
    expect(onTheDay).toHaveLength(40);
    expect(onTheDay.every((i) => i.getAttribute("data-testid") !== "timeline-flags")).toBe(true);
  });
});

describe("events join by what they draw, so no number stands on the next icon", () => {
  /** The icons on the orchestrator's line, in time order, each from its left edge as far as it draws. */
  function drawnSpans(): Array<{ at: number; from: number; to: number; number: string | null }> {
    return icons()
      .map((el) => {
        const centre = (parseFloat(el.style.left) / 100) * VIEW_WIDTH;
        const count = el.querySelector('[data-testid="timeline-flags-count"]');
        const number = el.getAttribute("data-testid") === "timeline-flags" ? squash(count) : null;
        return { at: Number(el.getAttribute("data-at")), from: centre - 7, to: centre - 7 + drawnPx(number), number };
      })
      .sort((a, b) => a.at - b.at);
  }

  test("at ten days, with 90 rulings and 23 gates, each icon stands at least 3 px past what the one before draws, and the numbers with the lone icons make 113", async () => {
    await openAt("release", on);
    const spans = drawnSpans();
    expect(spans.length).toBeGreaterThan(1);
    for (let i = 1; i < spans.length; i++) {
      const gap = spans[i]!.from - spans[i - 1]!.to;
      expect(gap, `the icon at ${spans[i]!.at} stands ${gap.toFixed(2)} px past what the one at ${spans[i - 1]!.at} draws (${spans[i - 1]!.number ?? "alone"})`).toBeGreaterThanOrEqual(3 - 1e-6);
    }
    expect(spans.reduce((n, s) => n + (s.number === null ? 1 : Number(s.number)), 0)).toBe(113);
  });

  test("a hundred and one events at one moment are one icon that draws 99+, and ninety-nine one that draws 99", async () => {
    for (const [n, drawn] of [
      [101, "99+"],
      [99, "99"],
    ] as const) {
      const b = tenDays(false);
      b.records.events = Array.from({ length: n }, (_, i) => ({ id: 7_000 + i, type: "ruling", reporter: ORCH, lane: ORCH_LANE, at: T + 60 * MINUTE, text: `ruling ${i}` }));
      await mountTimeline(b, TIMELINE_PATH, on, measureTheView);
      const drawnIcons = icons();
      expect(drawnIcons.map((i) => i.getAttribute("data-testid")), `${n} at one moment`).toEqual(["timeline-flags"]);
      expect(drawnIcons[0]!.getAttribute("data-count")).toBe(String(n));
      expect(squash(drawnIcons[0]!.querySelector('[data-testid="timeline-flags-count"]')), `${n} at one moment`).toBe(drawn);
      await unmountUi();
      restoreEventSource();
    }
  });
});

describe("a click or Enter pins an icon's card, with its words whole", () => {
  function fewBoard(): TimelineBoard {
    const b = tenDays(false);
    b.records.events = [
      { id: 41, type: "ruling-asked", reporter: ORCH, lane: ORCH_LANE, at: T + 20 * MINUTE, cr: "CR-C", text: `which cap holds for FIX ${"and why ".repeat(60)}`.trim() },
      { id: 46, type: "ruling", reporter: ORCH, lane: ORCH_LANE, at: T + 120 * MINUTE, text: "the cap is $2.50" },
    ];
    return b;
  }
  const icon = (id: string): HTMLElement => icons().find((i) => i.getAttribute("data-event-id") === id)!;

  test("a click pins it: the card stands with the kind and the words whole, and stays with the pointer gone", async () => {
    await mountTimeline(fewBoard(), TIMELINE_PATH, on, measureTheView);
    await clickOn(icon("41"));
    await after(600);
    expect(cards()).toHaveLength(1);
    const said = squash(card());
    expect(said).toContain("ruling-asked");
    expect(said).toContain(fewBoard().records.events[0]!.text!);
    expect(said).toContain(clockIn(T + 20 * MINUTE));
  });

  test("a second click on the same icon closes it; a click on another moves it there", async () => {
    await mountTimeline(fewBoard(), TIMELINE_PATH, on, measureTheView);
    await clickOn(icon("41"));
    await clickOn(icon("46"));
    await after(300);
    expect(cards()).toHaveLength(1);
    expect(squash(card())).toContain("the cap is $2.50");
    await clickOn(icon("46"));
    await after(300);
    expect(cards()).toHaveLength(0);
  });

  test("Escape closes a pinned card, and so does a click elsewhere", async () => {
    await mountTimeline(fewBoard(), TIMELINE_PATH, on, measureTheView);
    await clickOn(icon("41"));
    await pressKey("Escape");
    expect(cards()).toHaveLength(0);
    await clickOn(icon("41"));
    expect(cards()).toHaveLength(1);
    await actThenSettle(() => document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, pointerType: "mouse", button: 0 })));
    await actThenSettle(() => document.body.click());
    await after(300);
    expect(cards()).toHaveLength(0);
  });

  test("Enter on an icon pins its card", async () => {
    await mountTimeline(fewBoard(), TIMELINE_PATH, on, measureTheView);
    await focusOn(icon("46"));
    await pressKey("Enter");
    await actThenSettle(() => document.body.focus());
    await after(300);
    expect(cards(), "pinned, it stands after the focus has gone").toHaveLength(1);
    expect(squash(card())).toContain("the cap is $2.50");
  });
});

describe("a joined icon's card lists each event in time order, and its foot fits the view to them", () => {
  test("at ten days a group on the busy day: each event its icon, time and words, in time order; a click on one changes nothing; the foot zooms in to the group", async () => {
    await openAt("release", on);
    const group = icons().find((i) => i.getAttribute("data-testid") === "timeline-flags" && Number(i.getAttribute("data-at")) >= BUSY_DAY)!;
    expect(group).toBeDefined();
    const n = Number(group.getAttribute("data-count"));
    await clickOn(group);
    const items = all("timeline-card-item", card());
    expect(items).toHaveLength(n);
    const times = items.map((i) => Number(i.getAttribute("data-at")));
    expect(times).toEqual([...times].sort((a, b) => a - b));
    const { events, gates } = boardEvents();
    for (const item of items) {
      const at = Number(item.getAttribute("data-at"));
      const ev = events.find((e) => e.at === at);
      const gate = gates.find((g) => g.at === at);
      expect(ev !== undefined || gate !== undefined, `an event at ${at}`).toBe(true);
      expect(item.getAttribute("data-icon")).toBe(ev !== undefined ? "ruling" : gate!.outcome === "failed" ? "gate-failed" : "gate-passed");
      expect(squash(item)).toContain(clockIn(at));
      if (ev !== undefined) expect(squash(item)).toContain(ev.text!);
    }
    const before = view();
    await clickOn(items[0]!);
    expect(view(), "a click on one of them does nothing here").toEqual(before);
    const zoom = all("timeline-card-zoom", card());
    expect(zoom).toHaveLength(1);
    await clickOn(zoom[0]!);
    const v = view();
    expect(v.until - v.since).toBeLessThan(before.until - before.since);
    expect(v.since).toBeLessThanOrEqual(Math.min(...times));
    expect(v.until).toBeGreaterThanOrEqual(Math.max(...times));
  });
});
