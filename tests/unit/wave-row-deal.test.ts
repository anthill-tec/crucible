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
//   metrics  { room, head, rowPitch, laneChrome, laneMinHeight, pointerSlot },
//            all pixels. Any of them missing, non-finite or negative, or a
//            `room` or `rowPitch` that is not > 0, is UNMEASURED: the answer
//            is no row, no pointer — `{ rows: [], hiddenCount: 0, budget: 0 }`.
//
// The height model, with `n` drawn rows (running and scheduled):
//   unlaned  head + pointerSlot + n·rowPitch
//   laned    head + pointerSlot
//              + Σ over laneTracks of max(laneMinHeight, laneChrome + nLane·rowPitch)
//              + nUntracked·rowPitch
// A box fits when its height ≤ room. The pointer's slot is always reserved.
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
// Every expected value below is worked from the model above in the comment
// beside it, never read off an implementation.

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
  rowPitch: number;
  laneChrome: number;
  laneMinHeight: number;
  pointerSlot: number;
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

// head 40 + pointer slot 20 = 60 of fixed height; each row 30.
// An unlaned box ignores the lane chrome and the lane minimum, so they are
// set to values that would change the answer if they were applied.
const unlaned = (room: number): Metrics => ({
  room,
  head: 40,
  pointerSlot: 20,
  rowPitch: 30,
  laneChrome: 10,
  laneMinHeight: 70,
});

// A laned box with no lane minimum: each lane costs 10 + 30·nLane.
const laned = (room: number): Metrics => ({
  room,
  head: 40,
  pointerSlot: 20,
  rowPitch: 30,
  laneChrome: 10,
  laneMinHeight: 0,
});

// A laned box whose lanes are at least 70 tall: a lane holding one or two
// rows costs 70 (max(70, 10+30) and max(70, 10+60)); three rows cost 100.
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

describe("dealWaveRows — an unmeasured box draws nothing", () => {
  const box: Box = {
    entries: [running("r1", T1), pending("a1", T1), pending("b1", T2)],
    laneTracks: [T1, T2],
  };
  const measured = laned(1000);
  const empty = { rows: [], hiddenCount: 0, budget: 0 };

  test("the same box with every input measured draws its running and scheduled members", () => {
    // Height with all three drawn: 60 + (10+60) + (10+30) = 170 ≤ 1000.
    expect(dealt(box, measured)).toEqual({ rows: ["r1", "a1", "b1"], hiddenCount: 0, budget: 2 });
  });

  test("zero head, pointer slot, lane chrome and lane minimum are measurements, not gaps", () => {
    const zeroes = { ...measured, head: 0, pointerSlot: 0, laneChrome: 0, laneMinHeight: 0 };
    expect(dealt(box, zeroes)).toEqual({ rows: ["r1", "a1", "b1"], hiddenCount: 0, budget: 2 });
  });

  const keys = ["room", "head", "rowPitch", "laneChrome", "laneMinHeight", "pointerSlot"] as const;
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

  test("a row pitch of zero is unmeasured", () => {
    expect(dealt(box, { ...measured, rowPitch: 0 })).toEqual(empty);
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

  test("the pointer's slot is reserved even when every scheduled member would fit without it", () => {
    // Three scheduled members: 40 + 3·30 = 130 without the pointer slot, but
    // 60 + 3·30 = 150 > 130 with it, so two rows are dealt and one is hidden.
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
  // Four lanes with no minimum: 60 + 4·10 + 30·n = 100 + 30n.

  test("four tracks with track-1 first in the queue and room for five rows draw every track's head, then track-1's second", () => {
    // Heads a1 b1 c1 d1: 100 + 120 = 220 ≤ 260. Round two: a2 → 250 ≤ 260;
    // b2 → 280 > 260, the deal stops.
    expect(dealt(productionBox, laned(260))).toEqual({
      rows: ["a1", "a2", "b1", "c1", "d1"],
      hiddenCount: 4,
      budget: 5,
    });
  });

  test("with room for seven rows the second round reaches every lane that still has a scheduled member", () => {
    // Round two after the heads: a2 (250), b2 (280), c2 (310); track-4 has
    // no second member. Round three: a3 → 340 > 310, the deal stops.
    expect(dealt(productionBox, laned(310))).toEqual({
      rows: ["a1", "a2", "b1", "c1", "d1", "b2", "c2"],
      hiddenCount: 2,
      budget: 7,
    });
  });

  test("with room for eight rows the third round serves the one lane left, in its published order", () => {
    // Round three: a3 → 340 ≤ 340; a4 → 370 > 340.
    const answer = dealt(productionBox, laned(340));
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
    // Nine rows: 100 + 270 = 370 ≤ 400.
    expect(dealt(productionBox, laned(400))).toEqual({
      rows: ["a1", "a2", "a3", "a4", "b1", "c1", "d1", "b2", "c2"],
      hiddenCount: 0,
      budget: 9,
    });
  });
});

describe("dealWaveRows — the floor: every served lane draws its head of queue", () => {
  test("room for two rows still draws the heads of all four served lanes, past the room", () => {
    // Two rows fit (100 + 60 = 160); the four heads need 220 > 160.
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
    // Heads 220 ≤ 230; a2 → 250 > 230.
    expect(dealt(productionBox, laned(230))).toEqual({
      rows: ["a1", "b1", "c1", "d1"],
      hiddenCount: 5,
      budget: 4,
    });
  });
});

describe("dealWaveRows — lanes that claim nothing", () => {
  test("a merged-only, a running-only and a dead-only lane claim no scheduled row; the served lane takes the room", () => {
    // Lanes track-1..4: 60 + 4·10 + 30·n = 100 + 30n, n counting r1.
    // Only track-1 is served: a1 (160), a2 (190), a3 (220 ≤ 220), a4 (250 > 220).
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
    expect(dealt(box, laned(220))).toEqual({
      rows: ["a1", "r1", "a2", "a3"],
      hiddenCount: 1,
      budget: 3,
    });
  });

  test("an empty lane still costs its minimum height", () => {
    // track-2 holds only a merged member and costs max(70, 10) = 70.
    // a1: 60 + 70 + 70 = 200; a2 stays within track-1's minimum (200);
    // a3: 60 + 100 + 70 = 230 > 200.
    const box: Box = {
      entries: [pending("a1", T1), merged("m1", T2), pending("a2", T1), pending("a3", T1)],
      laneTracks: [T1, T2],
    };
    expect(dealt(box, lanedWithMinimum(200))).toEqual({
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
    // track-1 three rows (100), b1 makes track-2 one row (70): 60 + 170 = 230.
    // Round two: a2 would make track-1 130 → 260 > 230, so the deal stops
    // there — b2, which would have stayed within track-2's minimum, is not dealt.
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
    expect(dealt(box, lanedWithMinimum(230))).toEqual({
      rows: ["r1", "r2", "a1", "b1"],
      hiddenCount: 2,
      budget: 2,
    });
  });
});

describe("dealWaveRows — a laned box's untracked members are the last bucket", () => {
  // Two lanes, no minimum: 60 + 2·10 + 30·n = 80 + 30n. The untracked members
  // come FIRST in the queue, yet each round serves them after the lanes.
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
    // Heads a1 b1 u1: 170. Round two: a2 → 200 ≤ 200; b2 → 230 > 200.
    expect(dealt(box, laned(200))).toEqual({
      rows: ["u1", "a1", "b1", "a2"],
      hiddenCount: 3,
      budget: 4,
    });
  });

  test("room for five rows reaches track-2's second before the untracked bucket's", () => {
    // b2 → 230 ≤ 230; u2 → 260 > 230.
    expect(dealt(box, laned(230))).toEqual({
      rows: ["u1", "a1", "b1", "a2", "b2"],
      hiddenCount: 2,
      budget: 5,
    });
  });

  test("room for six rows closes the round with the untracked bucket's second member", () => {
    // u2 → 260 ≤ 260; round three: u3 → 290 > 260.
    expect(dealt(box, laned(260))).toEqual({
      rows: ["u1", "u2", "a1", "b1", "a2", "b2"],
      hiddenCount: 1,
      budget: 6,
    });
  });

  test("a member whose track has no lane in the box is dealt in the untracked bucket", () => {
    // x1 declares track-9, which is not one of the box's lanes, so it joins
    // x2 in the untracked bucket. Heads a1 b1 x1: 170; a2 → 200 ≤ 200; track-2
    // has no second; x2 → 230 > 200.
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
    expect(dealt(stray, laned(200))).toEqual({
      rows: ["a1", "x1", "b1", "a2"],
      hiddenCount: 1,
      budget: 4,
    });
  });
});

describe("dealWaveRows — the lane minimum height", () => {
  test("a row that stays within the lane's minimum height costs nothing extra", () => {
    // Heads a1 b1: 60 + 70 + 70 = 200. a2 keeps track-1 at max(70, 70) = 70,
    // so it fits in 200; a3 lifts track-1 to 100 → 230 > 200.
    const box: Box = {
      entries: [pending("a1", T1), pending("a2", T1), pending("a3", T1), pending("b1", T2)],
      laneTracks: [T1, T2],
    };
    expect(dealt(box, lanedWithMinimum(200))).toEqual({
      rows: ["a1", "a2", "b1"],
      hiddenCount: 1,
      budget: 3,
    });
  });
});

describe("dealWaveRows — purity", () => {
  test("a frozen box answers the same twice and is left untouched", () => {
    const entries = Object.freeze(productionEntries.map((entry) => Object.freeze({ ...entry })));
    const laneTracks = Object.freeze([T1, T2, T3, T4]);
    const box = Object.freeze({ entries, laneTracks });
    const metrics = Object.freeze(laned(260));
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
