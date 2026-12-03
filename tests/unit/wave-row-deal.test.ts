// The wave box's row dealer — `dealWaveRows(box, metrics)` in
// `public/app-logic.mjs`, a PURE function of a box's members and the box's
// measured inputs.
//
// What it answers: which of a wave's members the box draws, how many
// scheduled members it leaves to the `+N more` pointer, and how many
// scheduled rows it dealt.
//
//   box      { entries, laneTracks } — `entries` the wave's members in the
//            server's published order; `laneTracks` the box's lane tracks in
//            drawn order (`[]` for an unlaned box). A member's bucket is its
//            lane when its declared track is one of `laneTracks`, otherwise
//            the untracked bucket; an unlaned box is one bucket.
//   metrics  { room, head, rowHeight, rowGap, laneChrome, laneDivider,
//            laneGap, laneMinHeight, pointerHeight }, all pixels:
//              rowHeight      one row
//              rowGap         the gap between two rows, in the body and in a lane
//              laneChrome     an empty lane cell's padding, without its divider
//              laneDivider    the divider every lane but the last draws
//              laneGap        the lane grid's gap between two lanes
//              laneMinHeight  the tallest lane label
//              pointerHeight  the pointer's own line
//              head           the box's chrome, header and roll-up
//            Any of them missing, non-finite or negative, or a `room` or
//            `rowHeight` that is not > 0, is UNMEASURED: the answer is no row,
//            no pointer — `{ rows: [], hiddenCount: 0, budget: 0 }`.
//
// The height model — every gap counted once, where the layout draws it. With
// stack(k, h, g) = k·h + max(k − 1, 0)·g, k items of height h with a gap g
// between each:
//   • lane cell i of L holding n rows (running and scheduled):
//       laneChrome + (i < L ? laneDivider : 0) + stack(n, rowHeight, rowGap);
//     its grid row max(laneMinHeight, cell); the grid Σ grid rows + (L − 1)·laneGap;
//   • the body's children, in order: the grid (laned only), each untracked or
//     unlaned row (rowHeight) and the pointer (pointerHeight, ALWAYS reserved);
//     the body Σ children + (children − 1)·rowGap;
//   • the box head + body. It fits when its height ≤ room.
//
// The deal: every IN_PROGRESS member is drawn, first, and uses room. The
// scheduled members are the actionable ones (PENDING and not dead). A bucket
// with a scheduled member is SERVED. Every served bucket draws its head of
// queue even past the room (the floor); then the deal goes round-robin over
// the served buckets — lanes in `laneTracks` order, the untracked bucket
// last — each taking its next scheduled member in published order, and it
// STOPS at the first row that would not fit. Merged, dead and running-only
// buckets claim no scheduled row.
//
// The answer: `rows` the drawn members in published order, `hiddenCount`
// scheduled − dealt, `budget` the dealt scheduled rows.
//
// Every expected value below is worked from the model above — by hand in the
// comment beside it, or by `modelHeight`, this file's own transcription of the
// model — never read off an implementation.

import { describe, test, expect } from "bun:test";
import * as AppLogic from "../../public/app-logic.mjs";

type Entry = {
  id: string;
  status: string;
  track?: string;
  lifecycle?: { state: string } | null;
};
type Box = { entries: readonly Entry[]; laneTracks: readonly string[] };
type Metrics = {
  room: number;
  head: number;
  rowHeight: number;
  rowGap: number;
  laneChrome: number;
  laneDivider: number;
  laneGap: number;
  laneMinHeight: number;
  pointerHeight: number;
};
type Deal = { rows: Entry[]; hiddenCount: number; budget: number };

const Logic = AppLogic as unknown as {
  dealWaveRows?: (box: unknown, metrics: unknown) => Deal;
};

function deal(box: unknown, metrics: unknown): Deal {
  expect(typeof Logic.dealWaveRows).toBe("function");
  return (Logic.dealWaveRows as (box: unknown, metrics: unknown) => Deal)(box, metrics);
}

/** The answer with each row named by its id, so a mismatch reads as ids. */
function dealt(box: unknown, metrics: unknown) {
  const answer = deal(box, metrics);
  return {
    rows: answer.rows.map((entry) => entry.id),
    hiddenCount: answer.hiddenCount,
    budget: answer.budget,
  };
}

/** k items of height h with a gap g between each. */
const stack = (k: number, h: number, g: number): number => k * h + Math.max(k - 1, 0) * g;

/**
 * The model's height of a box drawing `lanes[i]` rows in lane i (an unlaned
 * box passes `[]`) and `rows` rows outside any lane, the pointer reserved.
 */
function modelHeight(m: Omit<Metrics, "room">, lanes: readonly number[], rows: number): number {
  const children: number[] = [];
  if (lanes.length > 0) {
    let grid = 0;
    lanes.forEach((n, i) => {
      const cell =
        m.laneChrome + (i < lanes.length - 1 ? m.laneDivider : 0) + stack(n, m.rowHeight, m.rowGap);
      grid += Math.max(m.laneMinHeight, cell);
    });
    children.push(grid + (lanes.length - 1) * m.laneGap);
  }
  for (let r = 0; r < rows; r++) children.push(m.rowHeight);
  children.push(m.pointerHeight);
  return m.head + children.reduce((sum, h) => sum + h, 0) + (children.length - 1) * m.rowGap;
}

const pending = (id: string, track?: string): Entry =>
  track === undefined ? { id, status: "PENDING" } : { id, status: "PENDING", track };
const running = (id: string, track?: string): Entry =>
  track === undefined ? { id, status: "IN_PROGRESS" } : { id, status: "IN_PROGRESS", track };
const merged = (id: string, track?: string, status = "COMPLETED"): Entry =>
  track === undefined ? { id, status } : { id, status, track };
const voided = (id: string, track?: string): Entry => ({
  ...pending(id, track),
  lifecycle: { state: "VOID" },
});

// head 40 + pointer 20; each row 26 with a 4px gap before the next child, so
// an unlaned box of n rows is 40 + n·26 + 20 + n·4 = 60 + 30n.
// An unlaned box ignores the lane chrome, divider, gap and minimum, so they
// are set to values that would change the answer if they were applied.
const unlaned = (room: number): Metrics => ({
  room,
  head: 40,
  pointerHeight: 20,
  rowHeight: 26,
  rowGap: 4,
  laneChrome: 10,
  laneDivider: 1,
  laneGap: 5,
  laneMinHeight: 70,
});

// A laned box with no lane minimum. A lane cell holding n rows is
// 10 + divider + 26n + 4(n − 1) = 6 + 30n + divider (n > 0), 10 + divider
// empty; the divider is 1 on every lane but the last. The box is
// 40 + grid + 4 (gap) + 20 (pointer) = 64 + grid, with the grid Σ cells
// + 5 per gap between lanes.
const laned = (room: number): Metrics => ({
  room,
  head: 40,
  pointerHeight: 20,
  rowHeight: 26,
  rowGap: 4,
  laneChrome: 10,
  laneDivider: 1,
  laneGap: 5,
  laneMinHeight: 0,
});

// A laned box whose lanes are at least 70 tall: a lane cell holding one or
// two rows (≤ 67) costs 70; three rows cost 96 (last lane) or 97.
const lanedWithMinimum = (room: number): Metrics => ({ ...laned(room), laneMinHeight: 70 });

const T1 = "track-1";
const T2 = "track-2";
const T3 = "track-3";
const T4 = "track-4";

// The production shape: four tracks, the queue putting four of track-1's
// members first.
const productionEntries: Entry[] = [
  pending("a1", T1),
  pending("a2", T1),
  pending("a3", T1),
  pending("a4", T1),
  pending("b1", T2),
  pending("c1", T3),
  pending("d1", T4),
  pending("b2", T2),
  pending("c2", T3),
];
const productionBox: Box = { entries: productionEntries, laneTracks: [T1, T2, T3, T4] };

// The production box's heights under `laned`, lanes [T1, T2, T3, T4]:
//   [1,1,1,1]  37+37+37+36 + 15 = 162 → 226
//   [2,1,1,1]  67+37+37+36 + 15 = 192 → 256
//   [2,2,1,1]  67+67+37+36 + 15 = 222 → 286
//   [2,2,2,1]  67+67+67+36 + 15 = 252 → 316
//   [3,2,2,1]  97+67+67+36 + 15 = 282 → 346
//   [4,2,2,1] 127+67+67+36 + 15 = 312 → 376

describe("dealWaveRows — an unmeasured box draws nothing", () => {
  const box: Box = {
    entries: [running("r1", T1), pending("a1", T1), pending("b1", T2)],
    laneTracks: [T1, T2],
  };
  const measured = laned(1000);
  const empty = { rows: [], hiddenCount: 0, budget: 0 };

  test("the same box with every input measured draws its running and scheduled members", () => {
    // Lanes [2, 1]: 67 + 36 + 5 = 108 → 64 + 108 = 172 ≤ 1000.
    expect(dealt(box, measured)).toEqual({ rows: ["r1", "a1", "b1"], hiddenCount: 0, budget: 2 });
  });

  test("zero head, row gap, lane chrome, divider, lane gap, lane minimum and pointer are measurements, not gaps", () => {
    const zeroes = {
      ...measured,
      head: 0,
      rowGap: 0,
      laneChrome: 0,
      laneDivider: 0,
      laneGap: 0,
      laneMinHeight: 0,
      pointerHeight: 0,
    };
    expect(dealt(box, zeroes)).toEqual({ rows: ["r1", "a1", "b1"], hiddenCount: 0, budget: 2 });
  });

  const keys = [
    "room",
    "head",
    "rowHeight",
    "rowGap",
    "laneChrome",
    "laneDivider",
    "laneGap",
    "laneMinHeight",
    "pointerHeight",
  ] as const;
  const broken: ReadonlyArray<readonly [string, unknown]> = [
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["negative", -1],
    ["a numeric string", "100"],
    ["null", null],
  ];

  for (const key of keys) {
    test(`a missing ${key} answers no row, no hidden count and no budget`, () => {
      const metrics: Record<string, unknown> = { ...measured };
      delete metrics[key];
      expect(dealt(box, metrics)).toEqual(empty);
    });
    for (const [label, value] of broken) {
      test(`a ${label} ${key} answers no row, no hidden count and no budget`, () => {
        expect(dealt(box, { ...measured, [key]: value })).toEqual(empty);
      });
    }
  }

  test("a room of zero is unmeasured, even though running members are waiting", () => {
    expect(dealt(box, { ...measured, room: 0 })).toEqual(empty);
  });

  test("a row height of zero is unmeasured", () => {
    expect(dealt(box, { ...measured, rowHeight: 0 })).toEqual(empty);
  });

  test("the retired pitch metrics alone are unmeasured", () => {
    // The first model's inputs, with none of the drawn layout's own.
    const retired = { room: 1000, head: 40, rowPitch: 30, laneChrome: 10, laneMinHeight: 0, pointerSlot: 20 };
    expect(dealt(box, retired)).toEqual(empty);
  });

  test("no metrics at all is unmeasured", () => {
    expect(dealt(box, undefined)).toEqual(empty);
  });
});

describe("dealWaveRows — an unlaned box draws the whole rows that fit", () => {
  const eight: Entry[] = ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8"].map((id) => pending(id));
  const box: Box = { entries: eight, laneTracks: [] };

  test("two rooms draw two different row counts, each the floor of what fits", () => {
    // Room 160: (160 − 60) / 30 = 3.33 → 3 rows. Room 220: 160 / 30 = 5.33 → 5 rows.
    expect(dealt(box, unlaned(160))).toEqual({
      rows: ["p1", "p2", "p3"],
      hiddenCount: 5,
      budget: 3,
    });
    expect(dealt(box, unlaned(220))).toEqual({
      rows: ["p1", "p2", "p3", "p4", "p5"],
      hiddenCount: 3,
      budget: 5,
    });
  });

  test("a row that fills the room exactly fits, and one pixel less does not", () => {
    // 60 + 4·30 = 180.
    expect(dealt(box, unlaned(180)).budget).toBe(4);
    expect(dealt(box, unlaned(179)).budget).toBe(3);
  });

  test("the gap before the pointer is counted once, not once with the row and again with the pointer", () => {
    // Four rows: 40 + 4·26 + 20 + 4·4 = 180. Counting the gap before the
    // pointer twice would ask 184 and deal three.
    expect(dealt(box, unlaned(182))).toEqual({
      rows: ["p1", "p2", "p3", "p4"],
      hiddenCount: 4,
      budget: 4,
    });
  });

  test("the pointer's line is reserved even when every scheduled member would fit without it", () => {
    // Three scheduled members: 40 + 3·26 + 2·4 = 126 ≤ 130 without the
    // pointer, but 60 + 3·30 = 150 > 130 with it, so two rows are dealt
    // (120) and one is hidden.
    const three: Box = { entries: [pending("p1"), pending("p2"), pending("p3")], laneTracks: [] };
    expect(dealt(three, unlaned(130))).toEqual({ rows: ["p1", "p2"], hiddenCount: 1, budget: 2 });
  });

  test("fewer scheduled members than fit draws them all and hides none", () => {
    const two: Box = { entries: [pending("p1"), merged("m1"), pending("p2")], laneTracks: [] };
    expect(dealt(two, unlaned(1000))).toEqual({ rows: ["p1", "p2"], hiddenCount: 0, budget: 2 });
  });

  test("rows keep the published order and leave out merged and dead members", () => {
    const mixed: Box = {
      entries: [
        pending("p9"),
        merged("m1"),
        pending("p2"),
        running("r5"),
        voided("v1"),
        merged("m2", undefined, "COMPLETED_UNTRACKED"),
        pending("p5"),
      ],
      laneTracks: [],
    };
    expect(dealt(mixed, unlaned(1000))).toEqual({
      rows: ["p9", "p2", "r5", "p5"],
      hiddenCount: 0,
      budget: 3,
    });
  });

  test("the drawn rows are the box's own member objects", () => {
    const entries = [pending("p1"), running("r1")];
    const answer = deal({ entries, laneTracks: [] }, unlaned(1000));
    expect(answer.rows.length).toBe(2);
    expect(answer.rows[0]).toBe(entries[0]);
    expect(answer.rows[1]).toBe(entries[1]);
  });

  test("declared tracks do not split an unlaned box: it deals the first members in published order", () => {
    // Room 210: (210 − 60) / 30 = 5 rows, taken in queue order across tracks.
    expect(dealt({ entries: productionEntries, laneTracks: [] }, unlaned(210))).toEqual({
      rows: ["a1", "a2", "a3", "a4", "b1"],
      hiddenCount: 4,
      budget: 5,
    });
  });

  test("an unlaned box with a scheduled member draws its head even when the room holds no row", () => {
    // 60 + 30 = 90 > 10: the floor still deals the head of queue.
    expect(dealt(box, unlaned(10))).toEqual({ rows: ["p1"], hiddenCount: 7, budget: 1 });
  });
});

describe("dealWaveRows — a laned box deals its rows evenly across its lanes", () => {
  test("four tracks with track-1 first in the queue and room for five rows draw every track's head, then track-1's second", () => {
    // Heads a1 b1 c1 d1: 226 ≤ 270. Round two: a2 → 256 ≤ 270; b2 → 286 > 270,
    // the deal stops.
    expect(dealt(productionBox, laned(270))).toEqual({
      rows: ["a1", "a2", "b1", "c1", "d1"],
      hiddenCount: 4,
      budget: 5,
    });
  });

  test("with room for seven rows the second round reaches every lane that still has a scheduled member", () => {
    // Round two after the heads: a2 (256), b2 (286), c2 (316 ≤ 316); track-4
    // has no second member. Round three: a3 → 346 > 316, the deal stops.
    expect(dealt(productionBox, laned(316))).toEqual({
      rows: ["a1", "a2", "b1", "c1", "d1", "b2", "c2"],
      hiddenCount: 2,
      budget: 7,
    });
  });

  test("with room for eight rows the third round serves the one lane left, in its published order", () => {
    // Round three: a3 → 346 ≤ 360; a4 → 376 > 360.
    const answer = dealt(productionBox, laned(360));
    expect(answer).toEqual({
      rows: ["a1", "a2", "a3", "b1", "c1", "d1", "b2", "c2"],
      hiddenCount: 1,
      budget: 8,
    });
    const lane = (track: string) =>
      answer.rows.filter((id) => productionEntries.find((entry) => entry.id === id)?.track === track);
    expect(lane(T1)).toEqual(["a1", "a2", "a3"]);
    expect(lane(T2)).toEqual(["b1", "b2"]);
    expect(lane(T3)).toEqual(["c1", "c2"]);
    expect(lane(T4)).toEqual(["d1"]);
  });

  test("with room for every member nothing is hidden", () => {
    // Nine rows: 376 ≤ 400.
    expect(dealt(productionBox, laned(400))).toEqual({
      rows: ["a1", "a2", "a3", "a4", "b1", "c1", "d1", "b2", "c2"],
      hiddenCount: 0,
      budget: 9,
    });
  });
});

describe("dealWaveRows — the floor: every served lane draws its head of queue", () => {
  test("room for two rows still draws the heads of all four served lanes, past the room", () => {
    // The four heads need 226 > 160.
    expect(dealt(productionBox, laned(160))).toEqual({
      rows: ["a1", "b1", "c1", "d1"],
      hiddenCount: 5,
      budget: 4,
    });
  });

  test("a room smaller than the box's own chrome still draws every served lane's head", () => {
    expect(dealt(productionBox, laned(1))).toEqual({
      rows: ["a1", "b1", "c1", "d1"],
      hiddenCount: 5,
      budget: 4,
    });
  });

  test("when the heads alone fill the room no second round is dealt", () => {
    // Heads 226 ≤ 230; a2 → 256 > 230.
    expect(dealt(productionBox, laned(230))).toEqual({
      rows: ["a1", "b1", "c1", "d1"],
      hiddenCount: 5,
      budget: 4,
    });
  });
});

describe("dealWaveRows — lanes that claim nothing", () => {
  test("a merged-only, a running-only and a dead-only lane claim no scheduled row; the served lane takes the room", () => {
    // Lanes track-1..4 with n rows in track-1: (7 + 30n) + 11 (empty) + 37
    // (r1) + 10 (empty, last) + 15 = 80 + 30n → 144 + 30n.
    // Only track-1 is served: a1 (174), a2 (204), a3 (234 ≤ 234), a4 (264 > 234).
    const box: Box = {
      entries: [
        pending("a1", T1),
        merged("m1", T2),
        running("r1", T3),
        voided("v1", T4),
        pending("a2", T1),
        merged("m2", T2, "COMPLETED_UNTRACKED"),
        pending("a3", T1),
        pending("a4", T1),
      ],
      laneTracks: [T1, T2, T3, T4],
    };
    expect(dealt(box, laned(234))).toEqual({
      rows: ["a1", "r1", "a2", "a3"],
      hiddenCount: 1,
      budget: 3,
    });
  });

  test("an empty lane still costs its minimum height", () => {
    // track-2 holds only a merged member and costs max(70, 10) = 70.
    // a1: 64 + 70 + 70 + 5 = 209; a2 keeps track-1 at max(70, 67) = 70 (209);
    // a3: track-1 97 → 64 + 97 + 70 + 5 = 236 > 209.
    const box: Box = {
      entries: [pending("a1", T1), merged("m1", T2), pending("a2", T1), pending("a3", T1)],
      laneTracks: [T1, T2],
    };
    expect(dealt(box, lanedWithMinimum(209))).toEqual({
      rows: ["a1", "a2"],
      hiddenCount: 1,
      budget: 2,
    });
  });
});

describe("dealWaveRows — running rows are drawn first and use room", () => {
  const six: Entry[] = ["p1", "p2", "p3", "p4", "p5", "p6"].map((id) => pending(id));

  test("in the same room, adding a running member to a full box deals one scheduled row fewer and hides one more", () => {
    // Room 180 holds four rows (60 + 120).
    expect(dealt({ entries: six, laneTracks: [] }, unlaned(180))).toEqual({
      rows: ["p1", "p2", "p3", "p4"],
      hiddenCount: 2,
      budget: 4,
    });
    expect(dealt({ entries: [...six, running("r1")], laneTracks: [] }, unlaned(180))).toEqual({
      rows: ["p1", "p2", "p3", "r1"],
      hiddenCount: 3,
      budget: 3,
    });
  });

  test("every running member is drawn even when the running rows alone spend the room", () => {
    // Five running rows: 60 + 150 = 210 > 180. They are all drawn, and the one
    // bucket still draws its head of queue; the other two are hidden.
    const box: Box = {
      entries: [
        pending("p1"),
        running("r1"),
        running("r2"),
        pending("p2"),
        running("r3"),
        running("r4"),
        running("r5"),
        pending("p3"),
      ],
      laneTracks: [],
    };
    expect(dealt(box, unlaned(180))).toEqual({
      rows: ["p1", "r1", "r2", "r3", "r4", "r5"],
      hiddenCount: 2,
      budget: 1,
    });
  });

  test("a box with only running members draws them all, however small the room, and deals nothing", () => {
    const box: Box = { entries: [running("r1"), merged("m1"), running("r2")], laneTracks: [] };
    expect(dealt(box, unlaned(10))).toEqual({ rows: ["r1", "r2"], hiddenCount: 0, budget: 0 });
  });

  test("the deal stops at the first row that does not fit, even when a later lane's row would", () => {
    // Lanes with minimum 70. track-1 already holds r1 and r2. Heads: a1 makes
    // track-1 three rows (97), b1 makes track-2 one row (70):
    // 64 + 97 + 70 + 5 = 236. Round two: a2 would make track-1 127 → 266 > 236,
    // so the deal stops there — b2, which would have stayed within track-2's
    // minimum, is not dealt.
    const box: Box = {
      entries: [
        running("r1", T1),
        running("r2", T1),
        pending("a1", T1),
        pending("a2", T1),
        pending("b1", T2),
        pending("b2", T2),
      ],
      laneTracks: [T1, T2],
    };
    expect(dealt(box, lanedWithMinimum(236))).toEqual({
      rows: ["r1", "r2", "a1", "b1"],
      hiddenCount: 2,
      budget: 2,
    });
  });
});

describe("dealWaveRows — a laned box's untracked members are the last bucket", () => {
  // Two lanes, no minimum, then the untracked rows below the grid and the
  // pointer: 40 + grid + u·26 + 20 + (u + 1)·4. The untracked members come
  // FIRST in the queue, yet each round serves them after the lanes.
  //   heads [1,1] u1   grid 37 + 36 + 5 = 78   → 40 + 78 + 26 + 20 + 8 = 172
  //   a2    [2,1] u1   grid 67 + 36 + 5 = 108  → 202
  //   b2    [2,2] u1   grid 67 + 66 + 5 = 138  → 232
  //   u2    [2,2] u2                           → 262
  //   u3    [2,2] u3                           → 292
  const box: Box = {
    entries: [
      pending("u1"),
      pending("u2"),
      pending("a1", T1),
      pending("b1", T2),
      pending("a2", T1),
      pending("b2", T2),
      pending("u3"),
    ],
    laneTracks: [T1, T2],
  };

  test("room for four rows deals the three heads and then track-1's second, not the second untracked member", () => {
    // a2 → 202 ≤ 202; b2 → 232 > 202.
    expect(dealt(box, laned(202))).toEqual({
      rows: ["u1", "a1", "b1", "a2"],
      hiddenCount: 3,
      budget: 4,
    });
  });

  test("room for five rows reaches track-2's second before the untracked bucket's", () => {
    // b2 → 232 ≤ 232; u2 → 262 > 232.
    expect(dealt(box, laned(232))).toEqual({
      rows: ["u1", "a1", "b1", "a2", "b2"],
      hiddenCount: 2,
      budget: 5,
    });
  });

  test("room for six rows closes the round with the untracked bucket's second member", () => {
    // u2 → 262 ≤ 262; round three: u3 → 292 > 262.
    expect(dealt(box, laned(262))).toEqual({
      rows: ["u1", "u2", "a1", "b1", "a2", "b2"],
      hiddenCount: 1,
      budget: 6,
    });
  });

  test("a member whose track has no lane in the box is dealt in the untracked bucket", () => {
    // x1 declares track-9, which is not one of the box's lanes, so it joins
    // x2 in the untracked bucket. Heads a1 b1 x1: 172; a2 → 202 ≤ 202; track-2
    // has no second; x2 → 232 > 202.
    const stray: Box = {
      entries: [
        pending("a1", T1),
        pending("x1", "track-9"),
        pending("b1", T2),
        pending("x2"),
        pending("a2", T1),
      ],
      laneTracks: [T1, T2],
    };
    expect(dealt(stray, laned(202))).toEqual({
      rows: ["a1", "x1", "b1", "a2"],
      hiddenCount: 1,
      budget: 4,
    });
  });
});

describe("dealWaveRows — the lane minimum height", () => {
  test("a row that stays within the lane's minimum height costs nothing extra", () => {
    // Heads a1 b1: 64 + 70 + 70 + 5 = 209. a2 keeps track-1 at max(70, 67) =
    // 70, so it fits in 209; a3 lifts track-1 to 97 → 236 > 209.
    const box: Box = {
      entries: [pending("a1", T1), pending("a2", T1), pending("a3", T1), pending("b1", T2)],
      laneTracks: [T1, T2],
    };
    expect(dealt(box, lanedWithMinimum(209))).toEqual({
      rows: ["a1", "a2", "b1"],
      hiddenCount: 1,
      budget: 3,
    });
  });
});

// A row is dealt exactly when it fits. Each case names the shapes (rows per
// lane, rows outside any lane) the round-robin deal reaches at k, k + 1 and
// k + 2 rows, and sets the room at the model's boundaries: at height(k) the
// box draws k, at height(k + 1) − 0.5 still k, at height(k + 1) k + 1. Every
// metric is a multiple of 0.25 px, so each height is exact in floating point.
describe("dealWaveRows — the height model matches the drawn layout: a row is dealt exactly when it fits", () => {
  const exact: Omit<Metrics, "room"> = {
    head: 61.5,
    rowHeight: 23.5,
    rowGap: 4,
    laneChrome: 10,
    laneDivider: 1,
    laneGap: 5,
    laneMinHeight: 20.25,
    pointerHeight: 17.25,
  };

  type Shape = { lanes: number[]; rows: number };
  interface BoundaryCase {
    name: string;
    box: Box;
    metrics: Omit<Metrics, "room">;
    k: number;
    /** The drawn shapes at k, k + 1 and k + 2 rows. */
    shapes: readonly [Shape, Shape, Shape];
  }

  const run = (prefix: string, track: string | undefined, n: number): Entry[] =>
    Array.from({ length: n }, (_, i) => pending(`${prefix}${i + 1}`, track));

  const cases: BoundaryCase[] = [
    {
      name: "an unlaned box",
      box: { entries: run("p", undefined, 9), laneTracks: [] },
      metrics: exact,
      k: 4,
      shapes: [
        { lanes: [], rows: 4 },
        { lanes: [], rows: 5 },
        { lanes: [], rows: 6 },
      ],
    },
    {
      name: "a box laned at two lanes",
      box: { entries: [...run("a", T1, 5), ...run("b", T2, 5)], laneTracks: [T1, T2] },
      metrics: exact,
      k: 5,
      shapes: [
        { lanes: [3, 2], rows: 0 },
        { lanes: [3, 3], rows: 0 },
        { lanes: [4, 3], rows: 0 },
      ],
    },
    {
      name: "a box laned at four lanes",
      box: {
        entries: [...run("a", T1, 4), ...run("b", T2, 4), ...run("c", T3, 4), ...run("d", T4, 4)],
        laneTracks: [T1, T2, T3, T4],
      },
      metrics: exact,
      k: 6,
      shapes: [
        { lanes: [2, 2, 1, 1], rows: 0 },
        { lanes: [2, 2, 2, 1], rows: 0 },
        { lanes: [2, 2, 2, 2], rows: 0 },
      ],
    },
    {
      name: "a box laned at four lanes past its second round",
      box: {
        entries: [...run("a", T1, 4), ...run("b", T2, 4), ...run("c", T3, 4), ...run("d", T4, 4)],
        laneTracks: [T1, T2, T3, T4],
      },
      metrics: exact,
      k: 9,
      shapes: [
        { lanes: [3, 2, 2, 2], rows: 0 },
        { lanes: [3, 3, 2, 2], rows: 0 },
        { lanes: [3, 3, 3, 2], rows: 0 },
      ],
    },
    {
      name: "a two-lane box with untracked rows below its grid",
      box: {
        entries: [...run("u", undefined, 4), ...run("a", T1, 4), ...run("b", T2, 4)],
        laneTracks: [T1, T2],
      },
      metrics: exact,
      k: 4,
      shapes: [
        { lanes: [2, 1], rows: 1 },
        { lanes: [2, 2], rows: 1 },
        { lanes: [2, 2], rows: 2 },
      ],
    },
    {
      // track-2 holds one member and its label (55.25) is taller than its row
      // (10 + 1 + 23.5 = 34.5); it still sits between two lane gaps.
      name: "a three-lane box whose middle lane's label is taller than its rows",
      box: {
        entries: [...run("a", T1, 5), pending("b1", T2), ...run("c", T3, 5)],
        laneTracks: [T1, T2, T3],
      },
      metrics: { ...exact, laneMinHeight: 55.25 },
      k: 4,
      shapes: [
        { lanes: [2, 1, 1], rows: 0 },
        { lanes: [2, 1, 2], rows: 0 },
        { lanes: [3, 1, 2], rows: 0 },
      ],
    },
  ];

  for (const c of cases) {
    const scheduled = c.box.entries.length;
    const [atK, atNext, atAfter] = c.shapes.map((shape) => modelHeight(c.metrics, shape.lanes, shape.rows));
    const heightK = atK as number;
    const heightNext = atNext as number;
    const heightAfter = atAfter as number;

    test(`${c.name}: the boundary rooms are distinct heights of the model`, () => {
      // The cases only prove anything when each next row costs room.
      expect(heightNext - 0.5).toBeGreaterThanOrEqual(heightK);
      expect(heightAfter).toBeGreaterThan(heightNext);
    });

    test(`${c.name}: a room exactly the height of ${c.k} rows draws ${c.k}`, () => {
      expect(dealt(c.box, { ...c.metrics, room: heightK })).toMatchObject({
        hiddenCount: scheduled - c.k,
        budget: c.k,
      });
      expect(deal(c.box, { ...c.metrics, room: heightK }).rows.length).toBe(c.k);
    });

    test(`${c.name}: half a pixel short of ${c.k + 1} rows still draws ${c.k}`, () => {
      expect(dealt(c.box, { ...c.metrics, room: heightNext - 0.5 })).toMatchObject({
        hiddenCount: scheduled - c.k,
        budget: c.k,
      });
    });

    test(`${c.name}: a room exactly the height of ${c.k + 1} rows draws ${c.k + 1}`, () => {
      expect(dealt(c.box, { ...c.metrics, room: heightNext })).toMatchObject({
        hiddenCount: scheduled - (c.k + 1),
        budget: c.k + 1,
      });
      expect(deal(c.box, { ...c.metrics, room: heightNext }).rows.length).toBe(c.k + 1);
    });
  }

  test("a four-lane box charges no gap after the grid's last lane and no divider under it", () => {
    // Four lanes [2,2,1,1] by hand: cells 11 + 51 = 62, 62, 11 + 23.5 = 34.5,
    // 10 + 23.5 = 33.5 (last, no divider); grid 192 + 3·5 = 207; body
    // 207 + 17.25 + 4 = 228.25; box 61.5 + 228.25 = 289.75.
    expect(modelHeight(exact, [2, 2, 1, 1], 0)).toBe(289.75);
    const box: Box = {
      entries: [...run("a", T1, 4), ...run("b", T2, 4), ...run("c", T3, 4), ...run("d", T4, 4)],
      laneTracks: [T1, T2, T3, T4],
    };
    expect(dealt(box, { ...exact, room: 289.75 })).toEqual({
      rows: ["a1", "a2", "b1", "b2", "c1", "d1"],
      hiddenCount: 10,
      budget: 6,
    });
  });
});

describe("dealWaveRows — purity", () => {
  test("a frozen box answers the same twice and is left untouched", () => {
    const entries = Object.freeze(productionEntries.map((entry) => Object.freeze({ ...entry })));
    const laneTracks = Object.freeze([T1, T2, T3, T4]);
    const box = Object.freeze({ entries, laneTracks });
    const metrics = Object.freeze(laned(270));
    const first = dealt(box, metrics);
    const second = dealt(box, metrics);
    expect(second).toEqual(first);
    expect(first.rows).toEqual(["a1", "a2", "b1", "c1", "d1"]);
    expect(entries.map((entry) => entry.id)).toEqual([
      "a1",
      "a2",
      "a3",
      "a4",
      "b1",
      "c1",
      "d1",
      "b2",
      "c2",
    ]);
    expect(laneTracks).toEqual([T1, T2, T3, T4]);
  });
});
