// Far out, a CR's shape is a mark as the others are: the keyboard's walk
// reaches it on every lane, in time order, and shows its card; Enter zooms to
// that CR, as a click on the shape does. At a busy release (five lanes of 68
// shapes) the walk goes from the top lane to the lowest and back.
//
// Whether the walk costs a long task is the browser's
// (tests/e2e/features/the-timeline-tab-holds-a-busy-release-without-a-long-task.feature).
// The parts read are tests/helpers/timeline-tab-board.ts's,
// tests/helpers/timeline-tab-marks.ts's and tests/helpers/timeline-card.ts's;
// a shape is `timeline-cr-work` (`data-cr`, `data-start`, `data-end`) inside
// its lane. Drives the REAL public/app.js under happy-dom, the clock set.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { actThenSettle, settleReads, unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import { NOW, RELEASE, TIMELINE_PATH, all, chipOf, choose, chosenKind, extentReads, laneHolding, mountTimeline, squash, view, type TimelineBoard } from "../helpers/timeline-tab-board";
import { press, tabStops } from "../helpers/timeline-tab-marks";
import { farBoard, cards, cardSays } from "../helpers/timeline-card";
import { farExtents } from "../helpers/timeline-far-release";
import { BUSY_ORCH_LANE, busyRelease } from "../helpers/timeline-busy-release";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

const isShape = (el: Element | null): el is HTMLElement => el !== null && el.getAttribute("data-testid") === "timeline-cr-work";
const shapeKey = (el: Element): string => `${laneHolding(el)}|${el.getAttribute("data-cr")}|${el.getAttribute("data-start")}`;
const focused = (): HTMLElement | null => document.activeElement as HTMLElement | null;

async function openFarRelease(board: TimelineBoard = farBoard()): Promise<void> {
  await mountTimeline(board, TIMELINE_PATH);
  await choose("release", RELEASE);
  expect(all("timeline-cr-work").length, "the release is drawn far out").toBeGreaterThan(3);
}

/** The marks the keyboard walks far out: the shapes, and the orchestrators' marks beside them. */
const WALKED = ["timeline-cr-work", "timeline-session", "timeline-run", "timeline-state", "timeline-event", "timeline-gate"];
const isWalked = (el: Element | null): el is HTMLElement => el !== null && WALKED.includes(el.getAttribute("data-testid") ?? "") && laneHolding(el) !== null;

/** The view's one stop among its marks (the CRs' names, buttons, are stops of their own), taken as the Tab key takes it. */
async function focusTheView(): Promise<void> {
  const stops = tabStops().filter(isWalked);
  expect(stops, "one mark of the view is its stop on the way through the page").toHaveLength(1);
  await actThenSettle(() => stops[0]!.focus());
}

/** The lanes drawn, top to bottom. */
const lanes = (): string[] => all("timeline-lane").map((l) => l.getAttribute("data-lane") ?? "");

/** The shapes drawn on `lane`, in time order. */
function shapesOn(lane: string): HTMLElement[] {
  const el = all("timeline-lane").find((l) => l.getAttribute("data-lane") === lane);
  const shapes = el === undefined ? [] : Array.from(el.querySelectorAll<HTMLElement>('[data-testid="timeline-cr-work"]'));
  return shapes.sort((a, b) => Number(a.getAttribute("data-start")) - Number(b.getAttribute("data-start")));
}

/** From the lane's first mark, ArrowRight to its last: what the focus stood on, each time. */
async function walkTheLane(): Promise<Array<Element | null>> {
  for (let i = 0; i < 80; i++) {
    const before = focused();
    await press("ArrowLeft");
    if (focused() === before) break;
  }
  const seen: Array<Element | null> = [focused()];
  for (let i = 0; i < 80; i++) {
    const before = focused();
    await press("ArrowRight");
    if (focused() === before) break;
    seen.push(focused());
  }
  return seen;
}

describe("far out, the keyboard's walk reaches every CR's shape", () => {
  test("the view's stop is a mark when only shapes are drawn", async () => {
    await openFarRelease();
    await focusTheView();
    const at = focused();
    expect(at !== null && at.closest('[data-testid="timeline-view"]') !== null, "the focus is inside the view").toBe(true);
    expect(isWalked(at), `a mark: ${at?.outerHTML.slice(0, 80) ?? "none"}`).toBe(true);
  });

  test("on every lane, ArrowLeft and ArrowRight reach each of its shapes in time order, and ArrowDown goes to the next lane", async () => {
    await openFarRelease();
    await focusTheView();
    for (let i = 0; i < 12; i++) await press("ArrowUp");
    const drawn = lanes();
    for (let i = 0; i < drawn.length; i++) {
      const lane = drawn[i]!;
      expect(laneHolding(focused()!), `the focus is on ${lane}`).toBe(lane);
      const shapes = shapesOn(lane).map(shapeKey);
      const seen = (await walkTheLane()).filter(isShape).map(shapeKey);
      expect(seen, `${lane}'s shapes, walked in time order`).toEqual(shapes);
      await press("ArrowDown");
    }
    const roleLanes = drawn.filter((l) => l.startsWith("role:"));
    expect(roleLanes.length).toBeGreaterThanOrEqual(3);
  });

  test("a shape that takes the focus brings itself into the view and shows its card, naming its CR", async () => {
    await openFarRelease();
    await focusTheView();
    for (let i = 0; i < 12 && !(isShape(focused()) && laneHolding(focused()!) === "role:CODER"); i++) await press("ArrowDown");
    expect(laneHolding(focused()!)).toBe("role:CODER");
    await walkTheLane();
    const last = focused()!;
    expect(isShape(last), "the walk stands on a shape").toBe(true);
    const v = view();
    const start = Number(last.getAttribute("data-start"));
    expect(start < v.until && Number(last.getAttribute("data-end")) >= v.since, "the shape is in the view").toBe(true);
    expect(cards(), "the shape's card stands at once").toHaveLength(1);
    expect(cardSays()).toContain(last.getAttribute("data-cr")!);
  });
});

describe("Enter on a shape zooms to that CR, as a click on it does", () => {
  async function toShapeOf(cr: string): Promise<HTMLElement> {
    await focusTheView();
    for (let i = 0; i < 12 && !isShape(focused()); i++) await press("ArrowDown");
    for (let i = 0; i < 40 && !(isShape(focused()) && focused()!.getAttribute("data-cr") === cr); i++) await press("ArrowRight");
    const at = focused()!;
    expect(at.getAttribute("data-cr"), `the walk reaches a shape of ${cr}`).toBe(cr);
    return at;
  }

  test("Enter on CR-P's shape fits the view to CR-P, its chip lit", async () => {
    await openFarRelease();
    await toShapeOf("CR-P");
    await press("Enter");
    await settleReads();
    expect(extentReads().at(-1)).toEqual({ cr: "CR-P" });
    expect(chosenKind()).toBe("cr");
    expect(squash(chipOf("cr"))).toContain("CR-P");
    const p = farExtents()["cr:CR-P"]!;
    const v = view();
    expect(v.since).toBeLessThanOrEqual(p.first);
    expect(v.until).toBeGreaterThanOrEqual(p.last);
    expect(v.until - v.since).toBeLessThan(3 * (p.last - p.first));
  });

  test("a click on CR-Q's shape fits the view to CR-Q", async () => {
    await openFarRelease();
    const shape = all("timeline-cr-work").find((s) => s.getAttribute("data-cr") === "CR-Q")!;
    expect(shape).toBeDefined();
    await actThenSettle(() => shape.click());
    expect(extentReads().at(-1)).toEqual({ cr: "CR-Q" });
    expect(chosenKind()).toBe("cr");
  });
});

describe("at a busy release the walk goes from the top lane to the lowest and back", () => {
  function busyBoard(): TimelineBoard {
    const busy = busyRelease(NOW, 10);
    return {
      records: busy.records,
      extents: { "cr:CR-TLB-1": busy.extent, [`release:${RELEASE}/wave:13`]: busy.extent, [`release:${RELEASE}`]: busy.extent },
      queue: [{ cr: "CR-TLB-1", title: "the busy work", wave: "13", dependsOn: [], status: "IN_PROGRESS", seq: 1, release: RELEASE, points: 3 }],
    };
  }

  test("ArrowDown from the orchestrator's lane reaches each of the five roles' lanes on a shape, and ArrowUp comes back to the top", async () => {
    await mountTimeline(busyBoard(), TIMELINE_PATH);
    await choose("release", RELEASE);
    const drawn = lanes();
    expect(drawn[0]).toBe(BUSY_ORCH_LANE);
    expect(drawn.filter((l) => l.startsWith("role:"))).toHaveLength(5);
    for (const lane of drawn.filter((l) => l.startsWith("role:"))) expect(shapesOn(lane), `${lane}'s shapes`).toHaveLength(68);
    await focusTheView();
    for (let i = 0; i < 12; i++) await press("ArrowUp");
    expect(laneHolding(focused()!)).toBe(BUSY_ORCH_LANE);
    const down: string[] = [];
    for (let i = 0; i < drawn.length - 1; i++) {
      await press("ArrowDown");
      down.push(laneHolding(focused()!) ?? "");
      if (focused()!.getAttribute("data-lane") === null && laneHolding(focused()!)?.startsWith("role:")) expect(isShape(focused()), `on ${laneHolding(focused()!)}`).toBe(true);
    }
    expect(down).toEqual(drawn.slice(1));
    for (let i = 0; i < drawn.length - 1; i++) await press("ArrowUp");
    expect(laneHolding(focused()!)).toBe(BUSY_ORCH_LANE);
  });
});
