// CR-CRU-096 cycle 314 FIX — `FocusedReleaseWave.rows`/`hiddenCount` state the
// TRUTH for the `wave: null` loose box.
//
// public/app-logic.d.mts documents `rows` as "the members this box DRAWS" and
// `hiddenCount` as "the SCHEDULED remainder `+N more` states". For every wave
// box with a header both are true. For the `wave: null` LOOSE group neither
// was: AC18a leaves that group UNTRIMMED, so the renderer drew `box.entries`
// and rendered no pointer at all, while the view still published the first
// five as `rows` and a non-zero `hiddenCount` — two published fields
// describing a render that never happened. VERIFY (cycle 314) measured it: a
// loose group of nine actionable members published `rows` = five while all
// nine were drawn, and `hiddenCount` = 4 while nothing was hidden.
//
// The contract this file pins:
//   • the loose box's `rows` are exactly the members it DRAWS — its whole
//     LIVE membership, untrimmed, in the server's published order (AC18a: the
//     row arrangement WITHOUT the trim; AC9b: which is why a merged member is
//     still drawn there, badge and all);
//   • CR-CRU-147 §S1/AC3 (ruling 2, 2026-09-25) SUPERSEDES this file's own
//     earlier reading of AC9b for a DEAD member: "the Wave Card drops dead
//     CRs everywhere", the loose group included — a VOID or SUPERSEDED member
//     is no longer drawn there either, whatever badge it would have carried.
//     The badge stays reachable through zone 3's table (`view.members`, which
//     keeps every dead CR), never through the Wave Card's own loose group. The
//     one test below that exercised the retired reading is corrected in
//     place, not deleted, because its OTHER two assertions (running and
//     merged members still drawn) remain true;
//   • its `hiddenCount` is `0`, because the group hides nothing and has no
//     anchor for a `+N more` pointer (AC18a);
//   • a wave box's trim is no longer the view's: the view publishes a wave
//     box's UNBUDGETED rows (every running and scheduled member, in published
//     order), and the box draws the rows its MEASURED room holds through the
//     pure per-box deal (`dealWaveRows`), which the loose group never takes;
//     a dead member is dropped from a wave's `entries` too (its header
//     count, `box.entries.length`, must not count it) — the dispositioned-
//     member test below is corrected the same way;
//   • and every box is SELF-DESCRIBING: `rows` is a WINDOW on `entries` and
//     `hiddenCount` is the scheduled remainder that window left out, so "what
//     does this box draw" is answered ONCE, in the view, instead of being
//     re-encoded at every reader (the three-places state VERIFY found). A box
//     may state a `+N more` remainder only when it has a HEADER to state it
//     on — which is exactly the loose group's disqualification.
//
// Everything here is asserted on the PUBLISHED view, never on production
// source text. The rendered side — that the loose group draws its whole
// membership untrimmed — is already pinned in a REAL browser by
// tests/integration/roadmap-visual-grammar.test.ts (29 loose members, 29 nodes drawn), so
// nothing here needs to read `public/*` off disk to know what is on screen.
//
// AC29 — every fixture id is synthetic (`CR-L-*`, `CR-W-*`), so no assertion
// here depends on the shape of this project's own backlog.

import { describe, test, expect } from "bun:test";
import * as AppLogic from "../../public/app-logic.mjs";

type QueueStatus = "PENDING" | "IN_PROGRESS" | "COMPLETED" | "COMPLETED_UNTRACKED";

/** `src/types.ts` (`QueueEntry.lifecycle`) — the DISPOSITION axis, as the wire
 *  publishes it. */
interface LifecycleFixture {
  state: "SUPERSEDED" | "VOID";
  at: number;
}

/** `QueueEntry` (`src/types.ts`) — what `GET …/queue` publishes, in the
 *  server's canonical order (CR-CRU-095 §S1). The ORDER OF THIS ARRAY is the
 *  published order and the only order zone 2 may use. */
interface QueueFixture {
  cr: string;
  title?: string;
  wave: string;
  dependsOn: string[];
  status: QueueStatus;
  seq?: number;
  release?: string;
  lifecycle?: LifecycleFixture;
}

interface StripGateLike {
  version: string;
  kind: "shipped" | "proposed";
  date: string;
  dateState: "dated" | "absent" | "unusable";
}

interface WaveBoxLike {
  wave: string | null;
  active: boolean;
  entries: QueueFixture[];
  rows: QueueFixture[];
  hiddenCount: number;
  mergedCount: number;
}

// A retired ambient declaration predated this export, so the module is cast
// to the boundary under test ONCE.
interface DealMetrics {
  room: number;
  head: number;
  rowHeight: number;
  rowGap: number;
  laneChrome: number;
  laneDivider: number;
  laneGap: number;
  laneMinHeight: number;
  pointerHeight: number;
}

const Logic = AppLogic as unknown as {
  focusedReleaseView: (
    gate: StripGateLike,
    releases: unknown[],
    entries: QueueFixture[],
  ) => { waves: WaveBoxLike[]; nextCr: string | null };
  dealWaveRows: (
    box: { entries: QueueFixture[]; laneTracks: string[] },
    metrics: DealMetrics,
  ) => { rows: QueueFixture[]; hiddenCount: number; budget: number };
};

/** Measured inputs whose room holds exactly `rows` rows of an unlaned box:
 *  the head 30, then `rows` rows of 20 and the 18px pointer, a 4px gap
 *  between each two — 30 + 20·rows + 18 + 4·rows. */
const roomFor = (rows: number): DealMetrics => ({
  room: 30 + 18 + rows * (20 + 4),
  head: 30,
  rowHeight: 20,
  rowGap: 4,
  laneChrome: 10,
  laneDivider: 1,
  laneGap: 5,
  laneMinHeight: 48,
  pointerHeight: 18,
});

/** An unlaned wave box's deal in a room for `rows` rows. */
const dealt = (box: WaveBoxLike, rows: number) =>
  Logic.dealWaveRows({ entries: box.entries, laneTracks: [] }, roomFor(rows));

const PROPOSED: StripGateLike = {
  version: "0.4.0",
  kind: "proposed",
  date: "",
  dateState: "absent",
};

/** `wave: ""` is the wire's own way of declaring NO wave
 *  (the `wave` field of `QueueEntry` in `src/types.ts`), and `declaredLabel`
 *  (public/app-logic.mjs) reads it as the `null` group. */
const LOOSE = "";

const entry = (
  cr: string,
  wave: string,
  status: QueueStatus,
  seq: number,
  extra: Partial<QueueFixture> = {},
): QueueFixture => ({
  cr,
  title: `${cr} — synthetic member`,
  wave,
  dependsOn: [],
  status,
  seq,
  release: "0.4.0",
  ...extra,
});

const boxOf = (entries: QueueFixture[], wave: string | null): WaveBoxLike => {
  const view = Logic.focusedReleaseView(PROPOSED, [], entries);
  const box = view.waves.find((candidate) => candidate.wave === wave);
  if (box === undefined) throw new Error(`no wave box for ${String(wave)}`);
  return box;
};

const ids = (entries: QueueFixture[]): string[] => entries.map((member) => member.cr);

/** VERIFY's own fixture: nine actionable members, none declaring a wave. */
const NINE_LOOSE: QueueFixture[] = Array.from({ length: 9 }, (_, i) =>
  entry(`CR-L-${i + 1}`, LOOSE, "PENDING", (i + 1) * 10),
);

/** The loose group across all four derived statuses plus a dispositioned
 *  PENDING member — the AC9b path that keeps the node's lifecycle badge
 *  reachable, and the case a trim would silently delete. */
const MIXED_LOOSE: QueueFixture[] = [
  entry("CR-L-M1", LOOSE, "COMPLETED", 10),
  entry("CR-L-M2", LOOSE, "COMPLETED_UNTRACKED", 20),
  entry("CR-L-R1", LOOSE, "IN_PROGRESS", 30),
  entry("CR-L-V1", LOOSE, "PENDING", 40, { lifecycle: { state: "VOID", at: 1787000000 } }),
  entry("CR-L-P1", LOOSE, "PENDING", 50),
];

describe("CR-CRU-096 AC18a — the `wave: null` loose box publishes what it DRAWS", () => {
  test("nine actionable loose members publish all nine as `rows`, in the published order", () => {
    const box = boxOf(NINE_LOOSE, null);
    expect(ids(box.entries)).toEqual(ids(NINE_LOOSE));
    // The whole point: `rows` is the DRAWN set, and the loose group draws its
    // membership untrimmed — not the first five.
    expect(ids(box.rows)).toEqual(ids(NINE_LOOSE));
    expect(box.rows.length).toBe(9);
  });

  test("the loose box hides nothing, so `hiddenCount` is 0 — never a pointer with no anchor", () => {
    const box = boxOf(NINE_LOOSE, null);
    expect(box.hiddenCount).toBe(0);
  });

  test("`rows` is the loose box's WHOLE LIVE membership — merged and running alike, but never a VOID/SUPERSEDED member (CR-CRU-147 §S1/AC3)", () => {
    const box = boxOf(MIXED_LOOSE, null);
    // AC18a takes the row ARRANGEMENT without the trim, which is why a merged
    // or running member is still drawn here. CR-CRU-147 §S1/AC3 (ruling 2)
    // SUPERSEDES this suite's earlier reading of AC9b for a DEAD member: the
    // Wave Card drops a VOID/SUPERSEDED member everywhere, the loose group
    // included, so CR-L-V1 (VOID) is named in neither `rows` nor `entries` —
    // its badge stays reachable through zone 3's table (`view.members`), not
    // through this group.
    const liveIds = ids(MIXED_LOOSE).filter((cr) => cr !== "CR-L-V1");
    expect(ids(box.entries)).toEqual(liveIds);
    expect(ids(box.rows)).toEqual(liveIds);
    expect(box.rows).toEqual(box.entries);
    expect(box.hiddenCount).toBe(0);
    // The roll-up count is a fact about membership and is unchanged by any of
    // this: two merged members, whether or not they are rows. CR-L-V1 is
    // PENDING, not merged, so this count was never about it.
    expect(box.mergedCount).toBe(2);
  });

  test("a board carrying BOTH shapes publishes the wave box unbudgeted for its measured deal, and leaves the loose box whole", () => {
    const mixedBoard = [
      ...Array.from({ length: 9 }, (_, i) => entry(`CR-W-${i + 1}`, "1", "PENDING", (i + 1) * 10)),
      ...NINE_LOOSE.map((member) => ({ ...member, seq: (member.seq ?? 0) + 1000 })),
    ];
    const waveBox = boxOf(mixedBoard, "1");
    const looseBox = boxOf(mixedBoard, null);
    // The view no longer trims: the wave box's rows are its unbudgeted order.
    expect(waveBox.rows.length).toBe(9);
    // Its room trims it — four rows here, five hidden.
    const deal = dealt(waveBox, 4);
    expect(ids(deal.rows)).toEqual(["CR-W-1", "CR-W-2", "CR-W-3", "CR-W-4"]);
    expect(deal.hiddenCount).toBe(5);
    expect(looseBox.rows.length).toBe(9);
    expect(looseBox.hiddenCount).toBe(0);
  });
});

describe("a wave box publishes its unbudgeted rows, and its measured deal trims them", () => {
  // AC10's own fixture: `CR-W-1 … CR-W-9` with the first two COMPLETED. Seven
  // scheduled; a room for five shows five, remainder two.
  const NINE_WAVE: QueueFixture[] = Array.from({ length: 9 }, (_, i) =>
    entry(`CR-W-${i + 1}`, "1", i < 2 ? "COMPLETED" : "PENDING", (i + 1) * 10),
  );

  test("a wave box publishes every scheduled member, and a room for five deals the top five and states the true remainder", () => {
    const box = boxOf(NINE_WAVE, "1");
    expect(ids(box.rows)).toEqual(["CR-W-3", "CR-W-4", "CR-W-5", "CR-W-6", "CR-W-7", "CR-W-8", "CR-W-9"]);
    expect(box.entries.length).toBe(9);
    expect(box.mergedCount).toBe(2);
    const deal = dealt(box, 5);
    expect(ids(deal.rows)).toEqual(["CR-W-3", "CR-W-4", "CR-W-5", "CR-W-6", "CR-W-7"]);
    expect(deal.hiddenCount).toBe(2);
  });

  test("an out-of-window runner is published and, in a bounded room, takes a scheduled row's place", () => {
    const withRunner = NINE_WAVE.map((member) =>
      member.cr === "CR-W-9" ? { ...member, status: "IN_PROGRESS" as QueueStatus } : member,
    );
    const box = boxOf(withRunner, "1");
    expect(ids(box.rows)).toEqual(["CR-W-3", "CR-W-4", "CR-W-5", "CR-W-6", "CR-W-7", "CR-W-8", "CR-W-9"]);
    // The runner is drawn first and uses room: a room for five draws it and
    // the top four scheduled, and six actionable leave two hidden.
    const deal = dealt(box, 5);
    expect(ids(deal.rows)).toEqual(["CR-W-3", "CR-W-4", "CR-W-5", "CR-W-6", "CR-W-9"]);
    expect(deal.hiddenCount).toBe(2);
  });

  test("a dispositioned PENDING member is no row of a TRIMMED wave, and CR-CRU-147 §S1/AC3 now drops it from `entries` too", () => {
    const withVoid = [
      ...NINE_WAVE,
      entry("CR-W-V", "1", "PENDING", 5, { lifecycle: { state: "SUPERSEDED", at: 1787000000 } }),
    ];
    const box = boxOf(withVoid, "1");
    expect(ids(box.rows)).not.toContain("CR-W-V");
    // CR-CRU-147 §S1/AC3 (ruling 2) SUPERSEDES this suite's earlier reading:
    // `entries` drove the header's whole-membership count
    // (`box.entries.length`, `RoadmapFlowWave` in public/app.js), and the AC now
    // requires
    // that count to exclude a dead member too — so `entries` itself no longer
    // names CR-W-V, not merely `rows`.
    expect(ids(box.entries)).not.toContain("CR-W-V");
    expect(box.entries.length).toBe(NINE_WAVE.length);
  });
});

describe("CR-CRU-116 §S1 — the loose box is not a wave, so it holds no wave's work in flight", () => {
  // §S1 places a CR with no declared wave OUTSIDE the single-active-wave
  // constraint entirely: "never blocked, never blocking, and never confers
  // activeness on any wave". The store spends one line on it
  // (`if (row.wave === "") continue;`, in `waveScopeRefusal` in src/store.ts
  // — once cited by line number and re-pinned twice, the second time
  // because CR-CRU-118 §S4a added 11 comment lines above it).
  //
  // The view module is the OTHER half of that one fact, and the two halves
  // must agree. §S4 made `active` a per-box fact by flipping it for any box
  // holding an `IN_PROGRESS` member — which included the `wave: null` group,
  // so a release whose only runner declared no wave published `active: true`
  // on a container the server holds outside the rule. The board would then
  // report an active wave that does not exist, and `FocusedReleaseWave.active`
  // documents itself as "whether THIS WAVE holds the work in flight".
  //
  // Asserted on the published field rather than on the render because the
  // loose group draws no header (AC18a) and therefore no marker: the DOM
  // cannot tell a `false` box from a box that had nowhere to show `true`.
  test("a RUNNING loose member confers no activeness on the loose box", () => {
    // MIXED_LOOSE's CR-L-R1 is IN_PROGRESS and declares no wave — the exact
    // shape that flipped the flag.
    expect(MIXED_LOOSE.filter((member) => member.status === "IN_PROGRESS").map((m) => m.cr))
      .toEqual(["CR-L-R1"]);
    expect(boxOf(MIXED_LOOSE, null).active).toBe(false);
  });

  test("a numbered wave still takes the flag from its own runner, in the same view", () => {
    // Both directions in ONE render, so the carve-out cannot be mistaken for
    // activeness having stopped working: the wave box answers `true` from its
    // runner while the loose box beside it answers `false` from its own.
    const board = [
      entry("CR-W-RUN", "1", "IN_PROGRESS", 10),
      entry("CR-W-P1", "1", "PENDING", 20),
      ...MIXED_LOOSE.map((member) => ({ ...member, seq: (member.seq ?? 0) + 1000 })),
    ];
    const view = Logic.focusedReleaseView(PROPOSED, [], board);
    expect(view.waves.map((box) => box.wave)).toEqual(["1", null]);
    expect(view.waves.filter((box) => box.active).map((box) => box.wave)).toEqual(["1"]);
  });

  test("a release whose ONLY runner declares no wave marks no box at all", () => {
    // The state §S1 makes possible and §S4's marker must not misreport: work
    // is in flight, and no WAVE holds it.
    const board = [
      entry("CR-W-P1", "1", "PENDING", 10),
      ...MIXED_LOOSE.map((member) => ({ ...member, seq: (member.seq ?? 0) + 1000 })),
    ];
    const view = Logic.focusedReleaseView(PROPOSED, [], board);
    expect(view.waves.some((box) => box.active)).toBe(false);
  });
});

describe("CR-CRU-096 §S5 — every box answers 'what do I draw' ONCE, and answers it truthfully", () => {
  /** `rows` is a WINDOW on `entries`: the same member objects, in the same
   *  published order, never a re-ordering and never a member the membership
   *  does not hold. */
  const isWindowOn = (window: QueueFixture[], whole: QueueFixture[]): boolean => {
    let at = 0;
    for (const member of window) {
      const found = whole.indexOf(member, at);
      if (found === -1) return false;
      at = found + 1;
    }
    return true;
  };

  /** One board carrying BOTH shapes, so the invariants below are asserted
   *  over a trimmed box and the loose box in the SAME view. */
  const BOTH_SHAPES: QueueFixture[] = [
    ...Array.from({ length: 9 }, (_, i) => entry(`CR-W-${i + 1}`, "1", "PENDING", (i + 1) * 10)),
    ...NINE_LOOSE.map((member) => ({ ...member, seq: (member.seq ?? 0) + 1000 })),
  ];

  test("`rows` is a window on `entries` for every box, and the remainder fits inside it", () => {
    const view = Logic.focusedReleaseView(PROPOSED, [], BOTH_SHAPES);
    expect(view.waves.length).toBe(2);
    for (const box of view.waves) {
      expect(isWindowOn(box.rows, box.entries)).toBe(true);
      // Drawn + hidden can never claim more than the box holds: the loose
      // box's own two fields, a wave box's measured deal.
      if (box.wave === null) {
        expect(box.rows.length + box.hiddenCount).toBeLessThanOrEqual(box.entries.length);
      } else {
        const deal = dealt(box, 4);
        expect(isWindowOn(deal.rows, box.entries)).toBe(true);
        expect(deal.rows.length + deal.hiddenCount).toBe(box.entries.length);
      }
    }
  });

  test("a box states a `+N more` remainder ONLY when it has a header to state it on", () => {
    // AC18a — the loose group renders no header, so it has nowhere to state
    // whole membership and no anchor for the pointer. A non-zero
    // `hiddenCount` there is a pointer nothing can draw, and the members it
    // claims are hidden are on screen anyway.
    const view = Logic.focusedReleaseView(PROPOSED, [], BOTH_SHAPES);
    for (const box of view.waves) {
      if (box.wave === null) {
        expect(box.hiddenCount).toBe(0);
        // …and with nothing hidden, the window IS the whole membership: one
        // field answers "what does this box draw" for every reader.
        expect(ids(box.rows)).toEqual(ids(box.entries));
      } else {
        // A wave box's remainder is its measured deal's, stated on its header.
        const deal = dealt(box, 4);
        expect(deal.hiddenCount).toBe(5);
        expect(deal.rows.length).toBeLessThan(box.entries.length);
      }
    }
  });

  // A REGRESSION PIN, not a RED: `nextCr` reads the same drawn set whether it
  // is spelled `box.rows` or re-derived per box, so making the derivation
  // uniform has no observable signature of its own. What IS observable — and
  // what must survive the change — is that the marker names a row the zone
  // actually draws, the loose group included (AC12c).
  test("`nextCr` names a row the zone DRAWS, and the loose group is eligible (AC12c)", () => {
    const view = Logic.focusedReleaseView(PROPOSED, [], MIXED_LOOSE);
    // M1/M2 are merged, R1 is running (not scheduled work) and V1 is
    // dispositioned, so the first thing to take up is P1.
    const marked = view.nextCr;
    expect(marked).toBe("CR-L-P1");
    // `null` is a REAL state here — a release with nothing to take up marks
    // no row (AC12b) — so the marker is proven to be an id before it is
    // looked for, rather than asserted away with a `!`.
    if (typeof marked !== "string") throw new Error("nextCr is null: no row is marked");
    expect(view.waves.flatMap((box) => ids(box.rows))).toContain(marked);
  });
});
