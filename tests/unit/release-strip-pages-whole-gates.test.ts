// The release strip's PURE page computation (CR-CRU-078 §S2): how many WHOLE
// gates a measured track holds, and which window of the sequence a landing
// or a click shows — `stripWindowSize` and `releaseStripPage`
// (public/app-logic.mjs), driven directly. No DOM: the rendered strip is
// proven in tests/integration/roadmap-release-strip.test.ts.
import { describe, test, expect } from "bun:test";
import * as AppLogic from "../../public/app-logic.mjs";

interface StripPage {
  /** How many gates the window actually shows — never a fraction of one. */
  size: number;
  /** The index of the window's first gate. */
  offset: number;
  /** Hidden behind the window on each side; 0 means "no tag at all" (AC4). */
  earlier: number;
  later: number;
}

const Logic = AppLogic as unknown as {
  stripWindowSize: (availableWidth: unknown, gatePitch: unknown) => number;
  releaseStripPage: (input: {
    count: number;
    size: number;
    focusIndex?: number;
    offset?: number;
  }) => StripPage;
};

describe("CR-CRU-078 §S2 — the window holds WHOLE gates, measured, never a fraction", () => {
  test("the window size is floor(available width / gate pitch) — a fractional remainder is never a gate", () => {
    expect(Logic.stripWindowSize(800, 100)).toBe(8);
    // 8.5 gates fit: the half is a REMAINDER, not a ninth gate.
    expect(Logic.stripWindowSize(850, 100)).toBe(8);
    expect(Logic.stripWindowSize(99, 100)).toBe(0);
    expect(Logic.stripWindowSize(100, 100)).toBe(1);
  });

  test("an UNMEASURABLE strip yields no window rather than a fallback constant — the fallback IS the hardcoding §S2 forbids", () => {
    expect(Logic.stripWindowSize(0, 100)).toBe(0);
    expect(Logic.stripWindowSize(800, 0)).toBe(0);
    expect(Logic.stripWindowSize(Number.NaN, 100)).toBe(0);
    expect(Logic.stripWindowSize(800, Number.NaN)).toBe(0);
    expect(Logic.stripWindowSize(undefined, undefined)).toBe(0);
  });

  test("the landing window CONTAINS the focused gate, and a click pages by a WHOLE window in both directions", () => {
    const landing = Logic.releaseStripPage({ count: 20, size: 8, focusIndex: 19 });
    expect(landing.offset).toBe(16);
    expect(landing.size).toBe(4);
    expect(landing.earlier).toBe(16);
    expect(landing.later).toBe(0);

    // One window earlier is exactly one window: 16 → 8.
    const back = Logic.releaseStripPage({ count: 20, size: 8, focusIndex: 19, offset: 8 });
    expect(back.offset).toBe(8);
    expect(back.size).toBe(8);
    expect(back.earlier).toBe(8);
    expect(back.later).toBe(4);
  });

  test("a requested offset is snapped to the page grid and clamped to the ends — no window ever starts mid-gate or past the last page", () => {
    expect(Logic.releaseStripPage({ count: 20, size: 8, offset: -40 }).offset).toBe(0);
    expect(Logic.releaseStripPage({ count: 20, size: 8, offset: 999 }).offset).toBe(16);
    // Snapped, not truncated: an off-grid 11 belongs to the window starting 8.
    expect(Logic.releaseStripPage({ count: 20, size: 8, offset: 11 }).offset).toBe(8);
  });

  test("with everything fitting, both hidden counts are ZERO — which is what makes the tags absent rather than disabled (AC4)", () => {
    const page = Logic.releaseStripPage({ count: 3, size: 8, focusIndex: 0 });
    expect(page).toEqual({ size: 3, offset: 0, earlier: 0, later: 0 });
  });

  test("an unmeasured strip (size 0) shows nothing and claims nothing hidden — no tag can promise a window that cannot exist", () => {
    expect(Logic.releaseStripPage({ count: 20, size: 0, focusIndex: 4 })).toEqual({
      size: 0,
      offset: 0,
      earlier: 0,
      later: 0,
    });
  });
});
