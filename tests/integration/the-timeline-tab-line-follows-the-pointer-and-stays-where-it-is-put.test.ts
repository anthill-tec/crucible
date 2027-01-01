// The orange line stands at one moment at every level. It follows the pointer
// over the chart at once, with no read; when the pointer leaves it stands at
// the last place it was put, or at now if it was never put. It is put by
// dragging its handle (by mouse or by touch, landing on whole ticks of the
// project's clock) and by the left and right keys on its handle. Put, it
// stays through scroll, zoom, a switch and a new scope, and the pointer no
// longer moves it, until Escape or a click on its handle lets it go; the
// handle's tooltip says which holds. Moving the line redraws the line, its
// label and its row only: no lane, no mark, no read.
//
// The page is the real one under happy-dom, its chart measured by
// tests/helpers/timeline-line.ts (whose header holds the line's contract); the
// timeline's reads are answered from tests/helpers/timeline-tab-records.ts.
// The page opens on CR-C, in progress, fitted. The clock is set at NOW.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { actThenSettle, unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import {
  NOW,
  T,
  TIMELINE_PATH,
  all,
  choose,
  defaultBoard,
  mountTimeline,
  says,
  setSwitch,
  stripPart,
  timelinePane,
  timelineReadCount,
  view,
  zoomButton,
} from "../helpers/timeline-tab-board";
import { MINUTE, clockIn } from "../helpers/timeline-tab-records";
import {
  VIEW_WIDTH,
  clickHandle,
  dragHandle,
  hover,
  isPut,
  keyOn,
  leave,
  lineAt,
  lineHandle,
  lineRow,
  measureTheView,
  onTick,
  paneTabStops,
  partsIn,
  rowBox,
  rowReads,
  tickOf,
} from "../helpers/timeline-line";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

const at = (m: number): number => T + m * MINUTE;
const span = (): number => view().until - view().since;
const open = (): Promise<void> => mountTimeline(defaultBoard(), TIMELINE_PATH, {}, measureTheView);
/** The tick at the view on show, on the measured chart. */
const tick = (): number => tickOf(span(), VIEW_WIDTH);

/** The line put at `m` minutes after T: the pointer brings it there, its handle is dragged onto it. */
async function putAt(m: number): Promise<void> {
  await hover(at(m) - 5 * tick());
  await dragHandle([at(m)]);
}

describe("never put, the line follows the pointer, and stands at now once it leaves", () => {
  test("as the page opens, the line stands at now, free, and the row says now's day, hour and minute", async () => {
    await open();
    expect(lineAt()).toBe(NOW);
    expect(isPut()).toBe(false);
    expect(rowReads()).toEqual(partsIn(NOW));
  });

  test("the pointer over the chart brings the line to the moment under it at once, with the row; leaving, back to now", async () => {
    await open();
    await hover(at(60));
    expect(Math.abs(lineAt() - at(60)), "under the pointer, within half a tick").toBeLessThanOrEqual(tick() / 2);
    expect(isPut()).toBe(false);
    expect(rowReads(), "the row follows the hover").toEqual(partsIn(lineAt()));
    expect(partsIn(lineAt()).hour * 60 + partsIn(lineAt()).minute).toBe(12 * 60 + 30);

    await hover(at(100));
    expect(Math.abs(lineAt() - at(100))).toBeLessThanOrEqual(tick() / 2);

    await leave();
    expect(lineAt(), "never put: at now").toBe(NOW);
    expect(rowReads()).toEqual(partsIn(NOW));
  });

  test("its handle says a drag puts it while it follows", async () => {
    await open();
    await hover(at(60));
    expect(says(lineHandle()).toLowerCase()).toContain("drag");
    expect(says(lineHandle())).not.toContain("Escape");
  });
});

describe("dragged by its handle, the line is put on a whole tick, the row in step at every move", () => {
  test("a drag lands on the tick of the project's clock nearest the pointer, and the line stays there once the pointer leaves", async () => {
    await open();
    const t = tick();
    expect(t, "CR-C fitted, 192 minutes on 1,000 px: 10 s").toBe(10_000);
    await hover(at(40));
    const steps = [at(45) + 2_400, at(52) + 6_100, at(60) + 3_000];
    const seen: Array<{ at: number; row: ReturnType<typeof rowReads> }> = [];
    await dragHandle(steps, "mouse", () => seen.push({ at: lineAt(), row: rowReads() }));

    expect(seen.map((s) => s.at), "each move lands on a whole tick").toEqual(steps.map((s) => onTick(s, t)));
    for (const s of seen) expect(s.row, "the row agrees with the line mid-drag").toEqual(partsIn(s.at));
    expect(lineAt()).toBe(at(60));
    expect(isPut()).toBe(true);

    await leave();
    expect(lineAt(), "put: it stays where it was let go").toBe(at(60));
    expect(rowReads()).toEqual(partsIn(at(60)));
  });

  test("put, the pointer over the chart no longer moves it", async () => {
    await open();
    await putAt(60);
    await hover(at(120));
    expect(lineAt()).toBe(at(60));
    expect(isPut()).toBe(true);
  });

  test("a drag by touch puts it as a drag by mouse does", async () => {
    await open();
    await hover(at(40));
    await dragHandle([at(75) + 1_000], "touch");
    expect(lineAt()).toBe(onTick(at(75) + 1_000, tick()));
    expect(isPut()).toBe(true);
  });

  test("dragged past the view's start into the time before the records, it is held at the board's first record", async () => {
    await open();
    await hover(at(40));
    const first = T - 2 * 24 * 60 * MINUTE;
    await dragHandle([view().since - 3 * span(), first - 4 * 24 * 60 * MINUTE]);
    expect(lineAt(), "never before the first record").toBeGreaterThanOrEqual(first);
  });

  test("its handle's title says how it is let go: Escape, or a click on the handle", async () => {
    await open();
    await putAt(60);
    const said = says(lineHandle());
    expect(said).toContain("Escape");
    expect(said.toLowerCase()).toContain("click");
  });
});

describe("put, the line stays through scroll, zoom, a switch, a new scope and now", () => {
  test("a zoom, the strip's arrows, a layer's switch, another scope and the now button each leave it where it was put", async () => {
    await open();
    await putAt(60);

    await actThenSettle(() => zoomButton("in").click());
    expect([lineAt(), isPut()], "after a zoom").toEqual([at(60), true]);

    await actThenSettle(() => stripPart("timeline-strip-back").click());
    expect([lineAt(), isPut()], "after a scroll").toEqual([at(60), true]);

    await setSwitch("runs", false);
    expect([lineAt(), isPut()], "after a switch").toEqual([at(60), true]);

    await choose("wave", "12");
    expect([lineAt(), isPut()], "after another scope").toEqual([at(60), true]);

    await actThenSettle(() => all("timeline-now", timelinePane())[0]!.click());
    expect([lineAt(), isPut()], "after now").toEqual([at(60), true]);
    expect(rowReads()).toEqual(partsIn(at(60)));
  });
});

describe("Escape, or a click on its handle, lets the line go", () => {
  test("a click on the handle of a put line lets it follow the pointer again; leaving, it stands at now", async () => {
    await open();
    await putAt(60);
    await clickHandle();
    expect(isPut()).toBe(false);

    await hover(at(100));
    expect(Math.abs(lineAt() - at(100))).toBeLessThanOrEqual(tick() / 2);
    await leave();
    expect(lineAt()).toBe(NOW);
  });

  test("Escape with the focus on the handle lets it go", async () => {
    await open();
    await putAt(60);
    await keyOn(lineHandle(), "Escape");
    expect(isPut()).toBe(false);
    await hover(at(100));
    expect(Math.abs(lineAt() - at(100))).toBeLessThanOrEqual(tick() / 2);
  });

  test("a click on the handle of a line that follows puts nothing and moves nothing", async () => {
    await open();
    await hover(at(60));
    const before = lineAt();
    await clickHandle();
    expect(lineAt()).toBe(before);
    await leave();
    expect(lineAt(), "not put by a click").toBe(NOW);
  });
});

describe("by keyboard the handle is a slider, the chart's last stop before the row", () => {
  test("it is a slider that says its moment in the project's words", async () => {
    await open();
    await putAt(60);
    const h = lineHandle();
    expect(h.getAttribute("role")).toBe("slider");
    expect(h.getAttribute("aria-valuetext")).toContain(clockIn(at(60)));
    expect(Number(h.getAttribute("aria-valuenow"))).toBe(at(60));
  });

  test("the Tab key reaches the handle after every stop of the chart, and the row's first control right after it", async () => {
    await open();
    const stops = paneTabStops();
    const h = stops.indexOf(lineHandle());
    expect(h, "the handle is a stop").toBeGreaterThanOrEqual(0);
    const viewEl = all("timeline-view", timelinePane())[0]!;
    const lastOfChart = stops.reduce((last, el, i) => (viewEl.contains(el) && el !== lineHandle() ? i : last), -1);
    expect(h, "after the chart's own stops").toBeGreaterThan(lastOfChart);
    expect(lineRow().contains(stops[h + 1]!), "the row's first control comes next").toBe(true);
  });

  test("ArrowRight and ArrowLeft move it by one tick and put it; Home and End take it to the view's edges", async () => {
    await open();
    await putAt(60);
    const t = tick();
    await keyOn(lineHandle(), "ArrowRight");
    expect(lineAt()).toBe(at(60) + t);
    await keyOn(lineHandle(), "ArrowLeft");
    await keyOn(lineHandle(), "ArrowLeft");
    expect(lineAt()).toBe(at(60) - t);
    expect(rowReads()).toEqual(partsIn(at(60) - t));

    await keyOn(lineHandle(), "Home");
    expect(lineAt()).toBe(view().since);
    await keyOn(lineHandle(), "End");
    expect(lineAt()).toBe(view().until);
    expect(isPut()).toBe(true);
  });

  test("the keys on a line that follows put it at the moment it stands, moved by one tick", async () => {
    await open();
    await hover(at(60));
    await keyOn(lineHandle(), "ArrowRight");
    expect(isPut()).toBe(true);
    // The pointer stood on a whole minute, a whole tick: one tick on from it, to the millisecond a pixel's rounding gives.
    expect(Math.abs(lineAt() - (at(60) + tick()))).toBeLessThanOrEqual(1);
  });
});

describe("moving the line redraws the line, its label and its row only", () => {
  test("a hover and a drag make no read and draw no lane or mark again", async () => {
    await open();
    const reads = timelineReadCount();
    const session = all("timeline-session", timelinePane())[0]!;
    const lane = all("timeline-lane", timelinePane())[0]!;
    await hover(at(40));
    await hover(at(90));
    await dragHandle([at(50), at(55), at(70)]);
    await leave();
    expect(timelineReadCount(), "no read").toBe(reads);
    expect(session.isConnected, "the session's mark is the same one, not drawn again").toBe(true);
    expect(lane.isConnected, "the lane is the same one").toBe(true);
    expect(lineAt()).toBe(at(70));
  });

  test("the row's boxes are the same ones through a drag: a box being typed in is never thrown away", async () => {
    await open();
    const hour = rowBox("hour");
    await hover(at(40));
    await dragHandle([at(50)]);
    expect(rowBox("hour")).toBe(hour);
    expect(rowReads()).toEqual(partsIn(at(50)));
  });
});
