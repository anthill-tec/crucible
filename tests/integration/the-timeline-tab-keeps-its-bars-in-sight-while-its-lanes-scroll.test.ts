// The Timeline's parts, as the approved whole screen lays them out (Room from
// top to bottom): the scope bar, the switches, the lanes, the axis, the orange
// line's row and the slider, in that order down the pane. The lanes, their
// labels with them, scroll between the bars, so one part of the pane holds
// every lane and every lane's label and none of the scope chips, the
// switches, the axis, the line's handle (always on the axis), the row or the
// slider; those stay in sight however tall the lanes. The wheel keeps what it
// does today: over the chart it moves the view sideways and takes the event;
// over the lanes' labels it leaves the event to the browser, which scrolls the
// lanes.
//
// What the browser lays out (each part whole within the window, the lanes'
// room, the handle off every word) is pinned by the orange line's feature,
// tests/e2e/features/the-timeline-tab-line-is-dragged-onto-a-tick-its-row-in-step.feature;
// here, under happy-dom, the order and nesting of the parts and the wheel.
// The page is the real one, its view measured by tests/helpers/timeline-line.ts,
// its reads answered from tests/helpers/timeline-tab-records.ts.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { actThenSettle, unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import { NOW, TIMELINE_PATH, all, defaultBoard, mountTimeline, timelinePane, view } from "../helpers/timeline-tab-board";
import { measureTheView, theView, VIEW_LEFT, VIEW_TOP, VIEW_WIDTH } from "../helpers/timeline-line";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

const open = (): Promise<void> => mountTimeline(defaultBoard(), TIMELINE_PATH, {}, measureTheView);

/** Every element of `testid` in the pane, at least one. */
function parts(testid: string): HTMLElement[] {
  const found = all(testid, timelinePane());
  expect(found.length, `the pane draws ${testid}`).toBeGreaterThan(0);
  return found;
}

/** The nearest element that holds every one of `els`. */
function holderOf(els: readonly Element[]): Element {
  let holder: Element | null = els[0]!;
  while (holder !== null && !els.every((el) => holder!.contains(el))) holder = holder.parentElement;
  if (holder === null) throw new Error("no element holds them all");
  return holder;
}

/** Whether `a` stands before `b` in the page, neither holding the other. */
function before(a: Element, b: Element): boolean {
  const p = a.compareDocumentPosition(b);
  return (p & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 && (p & (Node.DOCUMENT_POSITION_CONTAINED_BY | Node.DOCUMENT_POSITION_CONTAINS)) === 0;
}

const BARS = ["timeline-scope-chip", "timeline-switch", "timeline-axis-tick", "timeline-line-handle", "timeline-line-row", "timeline-strip"] as const;

describe("the lanes and their labels stand in a part of their own, between the bars that stay in sight", () => {
  test("the part that holds every lane and every lane's label holds no scope chip, switch, axis tick, line handle, row or slider", async () => {
    await open();
    const lanes = parts("timeline-lane");
    const labels = parts("timeline-lane-label");
    expect(lanes.length, "the CR in progress draws its lanes").toBeGreaterThan(3);
    const room = holderOf([...lanes, ...labels]);
    for (const testid of BARS) {
      const inside = parts(testid).filter((el) => room.contains(el));
      expect(inside.length, `the lanes' part holds no ${testid}, so it doesn't scroll away with them`).toBe(0);
    }
  });

  test("down the pane: the scope chips, the switches, the lanes with their labels, the axis, the row, the slider", async () => {
    await open();
    const room = holderOf([...parts("timeline-lane"), ...parts("timeline-lane-label")]);
    const lastChip = parts("timeline-scope-chip").at(-1)!;
    const switches = parts("timeline-switch");
    const ticks = parts("timeline-axis-tick");
    const row = parts("timeline-line-row")[0]!;
    const slider = parts("timeline-strip")[0]!;
    expect(before(lastChip, switches[0]!), "the switches after the scope bar").toBe(true);
    expect(before(switches.at(-1)!, room), "the lanes after the switches").toBe(true);
    expect(before(room, ticks[0]!), "the axis after the lanes, not among them").toBe(true);
    expect(before(ticks.at(-1)!, row), "the row after the axis").toBe(true);
    expect(before(row, slider), "the slider after the row").toBe(true);
  });
});

describe("the wheel does what it does today", () => {
  function wheel(el: Element, deltaY: number, clientX: number, clientY: number): WheelEvent {
    const e = new WheelEvent("wheel", { deltaY, deltaX: 0, clientX, clientY, bubbles: true, cancelable: true });
    el.dispatchEvent(e);
    return e;
  }

  test("over a lane's label the wheel is left to the browser, to scroll the lanes, and the view shows the same time", async () => {
    await open();
    const was = view();
    const label = parts("timeline-lane-label")[0]!;
    let taken = true;
    await actThenSettle(() => {
      taken = wheel(label, 300, 40, VIEW_TOP + 40).defaultPrevented;
    });
    expect(taken, "the page doesn't take the wheel over the labels").toBe(false);
    expect(view()).toEqual(was);
  });

  test("over the chart the wheel turned down is taken and moves the view later, at the zoom it had", async () => {
    await open();
    const was = view();
    const stretch = was.until - was.since;
    let taken = false;
    await actThenSettle(() => {
      taken = wheel(theView(), 100, VIEW_LEFT + VIEW_WIDTH / 2, VIEW_TOP + 40).defaultPrevented;
    });
    expect(taken, "the chart takes its wheel, so the lanes don't scroll under it").toBe(true);
    const now = view();
    expect(now.until - now.since, "at the zoom it had").toBe(stretch);
    expect(now.since - was.since, "by a tenth of the view's width, as 100 of its 1000 pixels").toBe(Math.round(stretch / 10));
  });

  test("the lanes scrolled by the browser and the chart drawn again before the scroll's event comes, the lanes stay where they were scrolled to", async () => {
    await open();
    // The lanes' room: what scrolls, holding every lane and every lane's label.
    const room = (): HTMLElement => holderOf([...parts("timeline-lane"), ...parts("timeline-lane-label")]).closest<HTMLElement>(".app-tl-room")!;
    const first = room();
    // The browser scrolls the room at once; its scroll event comes with a later frame.
    first.scrollTop = 120;
    const runs = parts("timeline-switch").find((s) => s.getAttribute("data-switch") === "runs")!;
    await actThenSettle(() => runs.click());
    await actThenSettle(() => runs.click());
    const again = room();
    expect(again, "the chart was drawn again").not.toBe(first);
    expect(again.scrollTop, "the lanes stay where the browser scrolled them").toBe(120);
  });
});
