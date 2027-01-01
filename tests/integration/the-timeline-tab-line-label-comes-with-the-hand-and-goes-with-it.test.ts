// The orange line's label comes with a hand on the line and goes with it. At
// rest (the line free, the pointer off the chart, the handle without the
// focus, nothing in the row) the line stands with its handle and no label.
// The label comes with the pointer over the chart, a put line, the focus on
// the handle, or a hand on the row (the focus in one of its boxes), and goes
// with them.
//
// The page is the real one under happy-dom, its chart measured by
// tests/helpers/timeline-line.ts; the reads are answered from
// tests/helpers/timeline-tab-marks.ts's `liveBoard`: CR-C in progress now,
// so its fit reaches now and the free line rests there. The clock is set at
// NOW.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { actThenSettle, unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import { NOW, T, TIMELINE_PATH, choose, mountTimeline, view } from "../helpers/timeline-tab-board";
import { liveBoard, reachesNow } from "../helpers/timeline-tab-marks";
import { MINUTE } from "../helpers/timeline-tab-records";
import { shownLineLabels } from "../helpers/timeline-card";
import { clickHandle, dragHandle, hover, isPut, leave, line, lineHandle, measureTheView, rowBox } from "../helpers/timeline-line";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

const at = (m: number): number => T + m * MINUTE;

/** Open on CR-C while RED works on it: fitted, the view reaches now, and the line rests at now. */
async function open(): Promise<void> {
  await mountTimeline(liveBoard(), TIMELINE_PATH, {}, measureTheView);
  await choose("cr", "CR-C");
  expect(reachesNow(view(), NOW), "CR-C's fit reaches now").toBe(true);
  expect(Number(line().getAttribute("data-at")), "the free line rests at now").toBe(NOW);
}

async function blur(el: HTMLElement): Promise<void> {
  await actThenSettle(() => {
    el.blur();
    el.dispatchEvent(new FocusEvent("blur"));
    el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
}

async function focus(el: HTMLElement): Promise<void> {
  await actThenSettle(() => {
    el.focus();
    el.dispatchEvent(new FocusEvent("focus"));
    el.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  });
}

/** At rest: the line and its handle drawn, the line free, and no label. */
function expectAtRest(what: string): void {
  expect(line().getAttribute("data-put"), `${what}: the line is free`).toBe("false");
  expect(lineHandle().getAttribute("role"), `${what}: the handle stands with the line`).toBe("slider");
  expect(shownLineLabels(), `${what}: no label`).toHaveLength(0);
}

describe("the orange line's label comes with a hand on the line and goes with it", () => {
  test("at rest, on a tab just opened, the line stands with its handle and no label", async () => {
    await open();
    expectAtRest("just opened");
  });

  test("the pointer over the chart brings the label with the line under it; off the chart, the label goes", async () => {
    await open();
    await hover(at(60));
    expect(shownLineLabels(), "the pointer over the chart: the label, once").toHaveLength(1);
    await leave();
    expectAtRest("the pointer gone");
  });

  test("a put line keeps its label with the pointer gone; let go, the label goes", async () => {
    await open();
    await hover(at(60));
    await dragHandle([at(90)]);
    await leave();
    expect(isPut(), "dragged, the line is put").toBe(true);
    expect(shownLineLabels(), "put, with the pointer gone: the label stays").toHaveLength(1);
    await clickHandle();
    await blur(lineHandle());
    expectAtRest("let go");
  });

  test("the focus on the handle brings the label; the focus gone, it goes", async () => {
    await open();
    await focus(lineHandle());
    expect(shownLineLabels(), "the handle has the focus: the label, once").toHaveLength(1);
    await blur(lineHandle());
    expectAtRest("the focus gone");
  });

  test("a hand on the row brings the label; the hand gone, it goes", async () => {
    await open();
    const hour = rowBox("hour");
    await focus(hour);
    expect(shownLineLabels(), "the focus in the row's hour: the label, once").toHaveLength(1);
    await blur(hour);
    expectAtRest("the hand off the row");
  });
});
