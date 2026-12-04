// ZONE 2 — a wave box draws the rows its MEASURED room holds, dealt evenly
// across its lanes, with one pointer for the rest.
//
// Spec: docs/changes/ — "a wave box draws as many CRs as it has room for, in
//       every lane": the room, its probes, re-measuring and the published
//       attributes; the one pointer and its reserved line; the floor of one
//       head per served lane; and what a box draws before its first
//       measurement — rendered through the production shell.
//
// THE CONTRACT DRIVEN HERE, by its observable DOM:
//   • zone 2's hidden probes inside `[data-testid="roadmap-flow"]`, each read
//     by its height — the room, one row, the gap between rows, an empty lane's
//     padding, a lane's divider, the gap between lanes, the pointer's line and
//     a box's own chrome (the probe ids are `tests/helpers/wave-room.ts`'s);
//   • per box, its head (`roadmap-wave-header` plus `roadmap-wave-rollup` when
//     drawn) and its tallest `roadmap-wave-lane-label`;
//   • the box publishes `data-room-height`, `data-row-pitch` (one row plus the
//     gap after it) and `data-row-budget`, and states
//     `+N more — see the table below` for the scheduled members it could not
//     deal.
//
// HARNESS. The real `public/app.js` shell in happy-dom (`mountUi`), every read
// answered by this file's fixture. happy-dom runs no layout, so the box model
// is stubbed on `Element.prototype` by `data-testid`: zone 1's strip (so its
// gates draw and can be clicked) and zone 2's measured inputs from the shared
// `tests/helpers/wave-room.ts` table. The stub reads a LIVE `layout`, so a
// resize is "change the layout, then dispatch `resize`". A wave box's OWN
// height (and the flow's) is derived from what it draws, so a measurement that
// read the box instead of the room would move with its rows.
//
// Fixture ids are synthetic.
import { describe, test, expect, afterEach } from "bun:test";
import { settleDom } from "../helpers/dom-settle";
import {
  mountUi,
  settleReads,
  unmountUi,
  waitUntil,
  SHORT_POLL,
  type UiIntervals,
} from "../helpers/ui-mount";
import {
  GENEROUS_WAVE_ROOM,
  heightRect,
  roomForRows,
  rowPitchOf,
  waveBoxHeight,
  waveRoomRect,
  type WaveRoomLayout,
} from "../helpers/wave-room";

// ── Fixture shapes (the wire's) ──────────────────────────────────────────────

type QueueStatus = "PENDING" | "IN_PROGRESS" | "COMPLETED";

/** `QueueEntry` (src/types.ts), in the server's published order. */
interface QueueFixture {
  cr: string;
  title: string;
  wave: string;
  dependsOn: string[];
  status: QueueStatus;
  seq: number;
  release: string;
  track?: string;
  planId?: number;
}

interface ReleaseFixture {
  version: string;
  commit: string;
  releasedAt: number;
  crs: string[];
  packages: unknown[];
  timestamp: number;
}

interface ProposalFixture {
  label: string;
  targetAt: number;
  timestamp: number;
  waves: string[];
}

const SHIP_010 = 1787149125;

const SHIPPED_010: ReleaseFixture = {
  version: "0.1.0",
  commit: "c0ffee1",
  releasedAt: SHIP_010,
  crs: ["CR-S-1"],
  packages: [],
  timestamp: SHIP_010 * 1000,
};

/** The focused release: the first proposed gate is the landing focus. */
const PROPOSED_040: ProposalFixture = {
  label: "0.4.0",
  targetAt: 1790000000,
  timestamp: 1787000000,
  waves: ["1"],
};

const SHIPPED_MEMBER: QueueFixture = {
  cr: "CR-S-1",
  title: "CR-S-1 — delivered",
  wave: "9",
  dependsOn: [],
  status: "COMPLETED",
  seq: 1,
  release: "0.1.0",
};

let seqCounter = 0;

/** A member of the focused release's wave `1`. */
function member(cr: string, status: QueueStatus, track?: string, wave = "1"): QueueFixture {
  seqCounter += 10;
  return {
    cr,
    title: `${cr} — synthetic member`,
    wave,
    dependsOn: [],
    status,
    seq: seqCounter,
    release: "0.4.0",
    ...(track === undefined ? {} : { track }),
    ...(status === "IN_PROGRESS" ? { planId: 7 } : {}),
  };
}

/** `n` scheduled, untracked members `CR-R-01 …` — an unlaned box. */
function pendingRun(n: number, prefix = "CR-R"): QueueFixture[] {
  return Array.from({ length: n }, (_, i) =>
    member(`${prefix}-${String(i + 1).padStart(2, "0")}`, "PENDING"),
  );
}

const idsOf = (entries: QueueFixture[]): string[] => entries.map((e) => e.cr);

/**
 * The production case: four tracks, the queue putting four of `track-1`'s
 * CRs first. Published order: 11 12 13 14 21 31 41 22 32 42 — ten scheduled.
 */
const FOUR_TRACKS: QueueFixture[] = [
  member("CR-L-11", "PENDING", "track-1"),
  member("CR-L-12", "PENDING", "track-1"),
  member("CR-L-13", "PENDING", "track-1"),
  member("CR-L-14", "PENDING", "track-1"),
  member("CR-L-21", "PENDING", "track-2"),
  member("CR-L-31", "PENDING", "track-3"),
  member("CR-L-41", "PENDING", "track-4"),
  member("CR-L-22", "PENDING", "track-2"),
  member("CR-L-32", "PENDING", "track-3"),
  member("CR-L-42", "PENDING", "track-4"),
];

/** Members of the focused release that declare no wave — the loose group. */
const LOOSE: QueueFixture[] = [
  member("CR-W-1", "PENDING", "track-1", ""),
  member("CR-W-2", "PENDING", "track-1", ""),
  member("CR-W-3", "PENDING", "track-1", ""),
];

/** Room for five rows of the four-track box: every lane's head, then
 *  `track-1`'s second. The next row (`track-2`'s second) would add the
 *  7px a two-row lane (10 + 1 + 20 + 4 + 20 = 55) outgrows its 48px label
 *  by, so 6px of slack never fits it. */
const FOUR_TRACKS_ROOM_FOR_FIVE: WaveRoomLayout = {
  ...GENEROUS_WAVE_ROOM,
  room: waveBoxHeight(GENEROUS_WAVE_ROOM, { lanes: [2, 1, 1, 1] }) + 6,
};

// ── Harness ──────────────────────────────────────────────────────────────────

const TRACK_W = 800;
const PITCH = 100;

let layout: WaveRoomLayout = { ...GENEROUS_WAVE_ROOM };
let queue: QueueFixture[] = [];

function widthRect(left: number, width: number): DOMRect {
  const box = { x: left, y: 0, left, right: left + width, top: 0, bottom: 0, width, height: 0, toJSON: () => box };
  return box as unknown as DOMRect;
}

/** A box's own height, from what it DRAWS — never an input the deal may read. */
function drawnHeight(el: Element): number {
  const rows = el.querySelectorAll('[data-testid="roadmap-node"]').length;
  const pointer = el.querySelector('[data-testid="roadmap-wave-more"]') === null ? 0 : layout.pointerHeight;
  return layout.boxChrome + layout.header + rows * rowPitchOf(layout) + pointer;
}

function installLayout(): void {
  // Unchecked cast, deliberate: happy-dom's `Element` carries
  // `getBoundingClientRect`, and its DOM types are not lib.dom's.
  const proto = globalThis.Element.prototype as unknown as {
    getBoundingClientRect: (this: Element) => DOMRect;
  };
  proto.getBoundingClientRect = function measured(this: Element): DOMRect {
    // Live, not captured: a resize changes `layout` under the installed stub.
    const zone2 = waveRoomRect(this, layout);
    if (zone2 !== null) return zone2;
    const testid = this.getAttribute("data-testid") ?? "";
    if (testid === "roadmap-strip-track") return widthRect(0, TRACK_W);
    if (testid === "roadmap-strip-ruler") return widthRect(0, PITCH);
    if (testid === "roadmap-wave" || testid === "roadmap-flow") return heightRect(drawnHeight(this));
    return widthRect(0, 0);
  };
}

function ok(body: unknown): Response {
  return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) } as unknown as Response;
}

function answer(url: string): Response {
  if (/\/api\/v2\/projects\/[^/?]+\/release-proposals/.test(url)) {
    return ok({ ok: true, proposals: [PROPOSED_040], totalCount: 1 });
  }
  if (/\/api\/v2\/projects\/[^/?]+\/releases/.test(url)) return ok({ ok: true, releases: [SHIPPED_010] });
  if (/\/api\/v2\/projects\/[^/?]+\/queue/.test(url)) {
    return ok({ ok: true, entries: [SHIPPED_MEMBER, ...queue] });
  }
  if (/\/api\/v2\/projects\/[^/?]+\/plans/.test(url)) return ok({ ok: true, plans: [] });
  if (/\/api\/v2\/plans(?:\?|$)/.test(url)) return ok({ ok: true, plans: [] });
  if (url.includes("/api/v2/projects")) {
    return ok({
      ok: true,
      projects: [
        {
          key: "room-key",
          name: "room-key",
          type: "backend",
          agentsOnline: 0,
          agentsTotal: 0,
          active: true,
          lastActivity: Date.now(),
        },
      ],
    });
  }
  if (url.includes("/api/v2/agents")) return ok({ ok: true, agents: [] });
  if (url.includes("/api/v2/events")) return ok({ ok: true, events: [] });
  if (url.includes("/api/v2/health")) {
    return ok({ ok: true, version: "2.0.0-test", counts: { events: 0 } });
  }
  return ok({ ok: true });
}

interface MountOpts {
  members: QueueFixture[];
  room?: WaveRoomLayout;
  intervals?: UiIntervals;
  /** Runs once the window is registered, before any script evaluates. */
  beforeBoot?: () => void;
}

/** How long a mount may take to draw and measure its wave box before it
 *  fails by name — inside the runner's own per-test timeout. */
const MEASURED_DEADLINE_MS = 2000;

/** Every wave box drawn carries the LIVE layout's measurement: its published
 *  room and row pitch. The shell publishes 0 for both until its first
 *  measurement, and every layout here has a positive row pitch, so this holds
 *  only once the room was measured — a room of 0 included. */
function waveBoxesMeasured(): boolean {
  const boxes = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="roadmap-wave"]'));
  return (
    boxes.length > 0 &&
    boxes.every(
      (box) =>
        box.getAttribute("data-room-height") === String(layout.room) &&
        box.getAttribute("data-row-pitch") === String(rowPitchOf(layout)),
    )
  );
}

/** Mount the roadmap, then return only once the board's reads have answered
 *  and its wave box is drawn under the measured room. A `beforeBoot` observer
 *  still sees the first insertion: this waits after it, never instead of it. */
async function mount(opts: MountOpts): Promise<void> {
  queue = opts.members;
  layout = { ...(opts.room ?? GENEROUS_WAVE_ROOM) };
  await mountUi({
    pathname: "/p/room-key/roadmap",
    fetch: answer,
    intervals: opts.intervals,
    beforeBoot: () => {
      installLayout();
      opts.beforeBoot?.();
    },
  });
  await waitUntil(
    waveBoxesMeasured,
    `mount: a wave box drawn with the measured room (${layout.room}) and row pitch (${rowPitchOf(layout)})`,
    MEASURED_DEADLINE_MS,
  );
}

/** Wait for the board's reads the last interaction caused, then flush the render. */
async function settle(): Promise<void> {
  await settleReads();
}

/** Change the room under the stub, then let the app re-measure through its own
 *  window `resize` listener. */
async function resizeRoomTo(next: WaveRoomLayout): Promise<void> {
  layout = { ...next };
  window.dispatchEvent(new Event("resize"));
  await settle();
}

afterEach(async () => {
  await unmountUi();
  layout = { ...GENEROUS_WAVE_ROOM };
  queue = [];
});

// ── Readers ──────────────────────────────────────────────────────────────────

function zone2(): HTMLElement {
  const el = document.querySelector<HTMLElement>('[data-testid="roadmap-flow"]');
  if (el === null) throw new Error('no [data-testid="roadmap-flow"] rendered');
  return el;
}

function waveBox(): HTMLElement {
  const boxes = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="roadmap-wave"]'));
  if (boxes.length !== 1) throw new Error(`expected exactly one wave box, found ${boxes.length}`);
  return boxes[0] as HTMLElement;
}

const nodeCrs = (scope: ParentNode): string[] =>
  Array.from(scope.querySelectorAll<HTMLElement>('[data-testid="roadmap-node"]')).map(
    (n) => n.getAttribute("data-cr") ?? "",
  );

const pointers = (scope: ParentNode): HTMLElement[] =>
  Array.from(scope.querySelectorAll<HTMLElement>('[data-testid="roadmap-wave-more"]'));

const pointerText = (scope: ParentNode): string | null => {
  const found = pointers(scope);
  return found.length === 0 ? null : (found[0]?.textContent ?? "").replace(/\s+/g, " ").trim();
};

function laneCrs(track: string): string[] {
  const lane = waveBox().querySelector<HTMLElement>(
    `[data-testid="roadmap-wave-lane"][data-track="${track}"]`,
  );
  if (lane === null) throw new Error(`no lane drawn for ${track}`);
  return nodeCrs(lane);
}

const laneLabels = (scope: ParentNode): string[] =>
  Array.from(scope.querySelectorAll<HTMLElement>('[data-testid="roadmap-wave-lane-label"]')).map(
    (el) => el.getAttribute("data-track") ?? "",
  );

const looseCrs = (): string[] =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-zone="2"] .app-flow-loose [data-testid="roadmap-node"]')).map(
    (n) => n.getAttribute("data-cr") ?? "",
  );

const published = (name: string): string | null => waveBox().getAttribute(name);

/** Every attribute name on every element of zone 2. */
function zoneAttrNames(): string[] {
  const names: string[] = [];
  const walk = (el: Element): void => {
    for (const attr of Array.from(el.attributes)) names.push(attr.name);
    for (const child of Array.from(el.children)) walk(child);
  };
  walk(zone2());
  return names;
}

const nextMarked = (): string[] =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-zone="2"] .app-flow-node-next')).map(
    (mark) => mark.closest('[data-testid="roadmap-node"]')?.getAttribute("data-cr") ?? "",
  );

// ── The measured room ────────────────────────────────────────────────────────

describe("a wave box draws the rows its measured room holds", () => {
  const TWELVE = pendingRun(12);

  test("an unlaned box with room for four rows draws the first four in published order and states the other eight", async () => {
    const room = roomForRows(4);
    await mount({ members: TWELVE, room });

    expect(nodeCrs(waveBox())).toEqual(idsOf(TWELVE.slice(0, 4)));
    expect(pointerText(waveBox())).toBe("+8 more — see the table below");
    expect(published("data-room-height")).toBe(String(room.room));
    expect(published("data-row-pitch")).toBe(String(room.rowHeight + room.rowGap));
    expect(published("data-row-budget")).toBe("4");
  });

  test("a room one pixel short of nine rows draws eight — the floor of what fits, never a fraction of a row", async () => {
    const room: WaveRoomLayout = { ...GENEROUS_WAVE_ROOM, room: waveBoxHeight(GENEROUS_WAVE_ROOM, { rows: 9 }) - 1 };
    await mount({ members: TWELVE, room });

    expect(nodeCrs(waveBox())).toEqual(idsOf(TWELVE.slice(0, 8)));
    expect(pointerText(waveBox())).toBe("+4 more — see the table below");
    expect(published("data-room-height")).toBe(String(room.room));
    expect(published("data-row-budget")).toBe("8");
  });

  test("the row height is measured: the same room with taller rows draws fewer rows", async () => {
    // A 44px row with the 4px gap: a 48px pitch, twice the generous one.
    const room: WaveRoomLayout = {
      ...roomForRows(8),
      rowHeight: 2 * rowPitchOf(GENEROUS_WAVE_ROOM) - GENEROUS_WAVE_ROOM.rowGap,
    };
    await mount({ members: TWELVE, room });

    // The room for 8 rows at a 24px pitch (268) holds 4 rows at 48px:
    // 6 + 30 + 4·44 + 18 + 4·4 = 246 ≤ 268, and a fifth would be 294.
    expect(nodeCrs(waveBox())).toEqual(idsOf(TWELVE.slice(0, 4)));
    expect(published("data-row-pitch")).toBe("48");
    expect(published("data-row-budget")).toBe("4");
    expect(pointerText(waveBox())).toBe("+8 more — see the table below");
  });

  test("the gap between rows is measured: the same room with a wider gap draws fewer rows", async () => {
    // A 28px gap under the 20px row: again a 48px pitch.
    const room: WaveRoomLayout = { ...roomForRows(8), rowGap: 28 };
    await mount({ members: TWELVE, room });

    // 6 + 30 + 4·20 + 18 + 4·28 = 246 ≤ 268; a fifth row would be 294.
    expect(nodeCrs(waveBox())).toEqual(idsOf(TWELVE.slice(0, 4)));
    expect(published("data-row-pitch")).toBe("48");
    expect(published("data-row-budget")).toBe("4");
    expect(pointerText(waveBox())).toBe("+8 more — see the table below");
  });

  test("the pointer's line is reserved once: a room that fits the rows, one gap and the pointer deals every row it holds", async () => {
    // Six rows of an unlaned box: 6 + 30 + 6·20 + 18 + 6·4 = 198. A room of
    // 200 holds them; charging the gap before the pointer twice (202) would not.
    const room: WaveRoomLayout = { ...GENEROUS_WAVE_ROOM, room: 200 };
    expect(waveBoxHeight(room, { rows: 6 })).toBe(198);
    await mount({ members: TWELVE, room });

    expect(nodeCrs(waveBox())).toEqual(idsOf(TWELVE.slice(0, 6)));
    expect(published("data-row-budget")).toBe("6");
    expect(pointerText(waveBox())).toBe("+6 more — see the table below");
  });

  test("the head is the header plus the roll-up: with the same room a box with merged work draws one row fewer", async () => {
    // A roll-up exactly one pitch tall, in a room for six rows under a bare header.
    const sized: WaveRoomLayout = { ...GENEROUS_WAVE_ROOM, rollup: rowPitchOf(GENEROUS_WAVE_ROOM) };
    const room: WaveRoomLayout = { ...sized, room: waveBoxHeight(sized, { rows: 6 }) + 2 };

    await mount({ members: TWELVE, room });
    expect(nodeCrs(waveBox())).toEqual(idsOf(TWELVE.slice(0, 6)));
    await unmountUi();

    const merged = [member("CR-M-1", "COMPLETED"), member("CR-M-2", "COMPLETED")];
    await mount({ members: [...merged, ...TWELVE], room });
    expect(waveBox().querySelector('[data-testid="roadmap-wave-rollup"]')).not.toBeNull();
    expect(nodeCrs(waveBox())).toEqual(idsOf(TWELVE.slice(0, 5)));
    expect(pointerText(waveBox())).toBe("+7 more — see the table below");
  });

  test("zone 2 publishes the room it measured under data-room-*, never a data-window-, data-hidden- or data-page- attribute", async () => {
    await mount({ members: TWELVE, room: roomForRows(4) });

    const names = zoneAttrNames();
    expect(names).toContain("data-room-height");
    expect(names).toContain("data-row-budget");
    expect(names.filter((name) => /^data-(window|hidden|page)-/.test(name))).toEqual([]);
  });
});

// ── The even deal, rendered ──────────────────────────────────────────────────

describe("a laned wave box deals its rows evenly across its lanes", () => {
  test("with room for five rows the four-track box draws every lane's head, then track-1's second, and states the other five", async () => {
    await mount({ members: FOUR_TRACKS, room: FOUR_TRACKS_ROOM_FOR_FIVE });

    expect(laneLabels(waveBox())).toEqual(["track-1", "track-2", "track-3", "track-4"]);
    expect(laneCrs("track-1")).toEqual(["CR-L-11", "CR-L-12"]);
    expect(laneCrs("track-2")).toEqual(["CR-L-21"]);
    expect(laneCrs("track-3")).toEqual(["CR-L-31"]);
    expect(laneCrs("track-4")).toEqual(["CR-L-41"]);
    expect(nodeCrs(waveBox()).length).toBe(5);
    expect(published("data-row-budget")).toBe("5");
    expect(pointerText(waveBox())).toBe("+5 more — see the table below");
    // The `next` marker is the first actionable member in published order.
    expect(nextMarked()).toEqual(["CR-L-11"]);
  });

  test("with room for nine rows the deal goes round-robin while the box fits, each lane in published order", async () => {
    const room: WaveRoomLayout = {
      ...GENEROUS_WAVE_ROOM,
      room: waveBoxHeight(GENEROUS_WAVE_ROOM, { lanes: [3, 2, 2, 2] }) + 6,
    };
    await mount({ members: FOUR_TRACKS, room });

    expect(laneCrs("track-1")).toEqual(["CR-L-11", "CR-L-12", "CR-L-13"]);
    expect(laneCrs("track-2")).toEqual(["CR-L-21", "CR-L-22"]);
    expect(laneCrs("track-3")).toEqual(["CR-L-31", "CR-L-32"]);
    expect(laneCrs("track-4")).toEqual(["CR-L-41", "CR-L-42"]);
    expect(published("data-row-budget")).toBe("9");
    expect(pointerText(waveBox())).toBe("+1 more — see the table below");
  });

  test("the last lane draws no divider and the grid no gap after it: a room exactly the height of seven rows deals seven", async () => {
    // Lanes [2, 2, 2, 1]: 55 + 55 + 55 + max(48, 10 + 20) + 3·5 = 228; the
    // body 228 + 4 + 18 = 250; the box 6 + 30 + 250 = 286.
    const room: WaveRoomLayout = { ...GENEROUS_WAVE_ROOM, room: 286 };
    expect(waveBoxHeight(room, { lanes: [2, 2, 2, 1] })).toBe(286);
    await mount({ members: FOUR_TRACKS, room });

    expect(laneCrs("track-1")).toEqual(["CR-L-11", "CR-L-12"]);
    expect(laneCrs("track-2")).toEqual(["CR-L-21", "CR-L-22"]);
    expect(laneCrs("track-3")).toEqual(["CR-L-31", "CR-L-32"]);
    expect(laneCrs("track-4")).toEqual(["CR-L-41"]);
    expect(published("data-row-budget")).toBe("7");
    expect(pointerText(waveBox())).toBe("+3 more — see the table below");
  });

  test("the gap between lanes is measured: the room for five rows with a wider lane gap deals the four heads only", async () => {
    // Three lane gaps of 8 instead of 5 add 9px: the heads cost 265 + 9 = 274
    // ≤ 278, and track-1's second would cost 272 + 9 = 281 > 278.
    const room: WaveRoomLayout = { ...FOUR_TRACKS_ROOM_FOR_FIVE, laneGap: 8 };
    await mount({ members: FOUR_TRACKS, room });

    expect(laneCrs("track-1")).toEqual(["CR-L-11"]);
    expect(laneCrs("track-2")).toEqual(["CR-L-21"]);
    expect(laneCrs("track-3")).toEqual(["CR-L-31"]);
    expect(laneCrs("track-4")).toEqual(["CR-L-41"]);
    expect(published("data-row-budget")).toBe("4");
    expect(pointerText(waveBox())).toBe("+6 more — see the table below");
  });

  test("a lane's divider is measured: the room for five rows with a thicker divider deals the four heads only", async () => {
    // A 9px divider lifts track-1's two-row cell from 55 to 10 + 9 + 44 = 63:
    // 280 > 278, while the heads (each cell 39, within its 48px label) stay
    // 265 ≤ 278.
    const room: WaveRoomLayout = { ...FOUR_TRACKS_ROOM_FOR_FIVE, laneDivider: 9 };
    expect(waveBoxHeight(room, { lanes: [2, 1, 1, 1] })).toBe(280);
    expect(waveBoxHeight(room, { lanes: [1, 1, 1, 1] })).toBe(265);
    await mount({ members: FOUR_TRACKS, room });

    expect(laneCrs("track-1")).toEqual(["CR-L-11"]);
    expect(published("data-row-budget")).toBe("4");
    expect(pointerText(waveBox())).toBe("+6 more — see the table below");
  });
});

// ── The floor, rendered ──────────────────────────────────────────────────────

describe("a laned wave box draws every served lane's head even when its room holds fewer", () => {
  for (const [label, room] of [
    ["a room one pixel short of the four heads", waveBoxHeight(GENEROUS_WAVE_ROOM, { lanes: [1, 1, 1, 1] }) - 1],
    ["a room smaller than the box's own head", 20],
  ] as const) {
    test(`${label}: the four lane heads are drawn, the next marker is on track-1's head and the pointer states the other six`, async () => {
      const layoutAt: WaveRoomLayout = { ...GENEROUS_WAVE_ROOM, room };
      // The heads alone outgrow the room.
      expect(waveBoxHeight(layoutAt, { lanes: [1, 1, 1, 1] })).toBeGreaterThan(room);
      await mount({ members: FOUR_TRACKS, room: layoutAt });

      expect(laneCrs("track-1")).toEqual(["CR-L-11"]);
      expect(laneCrs("track-2")).toEqual(["CR-L-21"]);
      expect(laneCrs("track-3")).toEqual(["CR-L-31"]);
      expect(laneCrs("track-4")).toEqual(["CR-L-41"]);
      expect(nodeCrs(waveBox()).length).toBe(4);
      expect(nextMarked()).toEqual(["CR-L-11"]);
      expect(published("data-row-budget")).toBe("4");
      expect(pointers(waveBox()).length).toBe(1);
      expect(pointerText(waveBox())).toBe("+6 more — see the table below");
    });
  }
});

// ── One pointer, its slot reserved ───────────────────────────────────────────

describe("a wave box states its remainder with one pointer whose slot is always reserved", () => {
  test("the four-track box carries exactly one pointer, the body's last child, and no lane carries one", async () => {
    await mount({ members: FOUR_TRACKS, room: FOUR_TRACKS_ROOM_FOR_FIVE });

    const found = pointers(waveBox());
    expect(found.length).toBe(1);
    const pointer = found[0] as HTMLElement;
    const body = pointer.parentElement as HTMLElement;
    expect(body.lastElementChild).toBe(pointer);
    expect(body.querySelector('[data-testid="roadmap-wave-lanes"]')).not.toBeNull();
    expect(waveBox().querySelectorAll('[data-testid="roadmap-wave-lane"] [data-testid="roadmap-wave-more"]').length).toBe(0);
    // The one pointer states what the measured deal left out.
    expect(published("data-row-budget")).toBe("5");
    expect(pointer.textContent?.replace(/\s+/g, " ").trim()).toBe("+5 more — see the table below");
  });

  test("a box whose every scheduled member fits draws them all and no pointer", async () => {
    const three = pendingRun(3);
    await mount({ members: three, room: roomForRows(4) });

    expect(nodeCrs(waveBox())).toEqual(idsOf(three));
    expect(pointers(waveBox())).toEqual([]);
    expect(published("data-row-budget")).toBe("3");
  });

  test("the pointer's slot is reserved even when every row would fit without it", async () => {
    // Five rows fit only if the pointer's slot were given to a row.
    const room: WaveRoomLayout = { ...GENEROUS_WAVE_ROOM, room: waveBoxHeight(GENEROUS_WAVE_ROOM, { rows: 5 }) - 1 };
    const five = pendingRun(5);
    await mount({ members: five, room });

    expect(nodeCrs(waveBox())).toEqual(idsOf(five.slice(0, 4)));
    expect(pointerText(waveBox())).toBe("+1 more — see the table below");
    expect(published("data-row-budget")).toBe("4");
  });

  test("with the room fixed, the pointer disappearing on an update leaves the measured room unchanged", async () => {
    const room = roomForRows(4);
    await mount({ members: pendingRun(12), room, intervals: SHORT_POLL });
    expect(pointerText(waveBox())).toBe("+8 more — see the table below");
    expect(published("data-room-height")).toBe(String(room.room));

    queue = pendingRun(3);
    await waitUntil(
      () => document.querySelectorAll('[data-testid="roadmap-wave"] [data-testid="roadmap-node"]').length === 3,
      "the poll frame's three-member wave box",
    );
    // A render flush that waits on no read: a re-measure landing a tick after the
    // frame would move the room here.
    await settleDom({ ticks: 8 });

    expect(nodeCrs(waveBox())).toEqual(["CR-R-01", "CR-R-02", "CR-R-03"]);
    expect(pointers(waveBox())).toEqual([]);
    expect(published("data-room-height")).toBe(String(room.room));
    expect(published("data-row-budget")).toBe("3");
  });
});

// ── Re-measuring ─────────────────────────────────────────────────────────────

describe("a wave box re-deals when its room changes, and only then", () => {
  test("a window resize that changes the room re-deals the box, taller drawing more rows and shorter fewer", async () => {
    const members = pendingRun(12);
    await mount({ members, room: roomForRows(4) });
    expect(nodeCrs(waveBox())).toEqual(idsOf(members.slice(0, 4)));

    const taller = roomForRows(8);
    await resizeRoomTo(taller);
    expect(nodeCrs(waveBox())).toEqual(idsOf(members.slice(0, 8)));
    expect(published("data-room-height")).toBe(String(taller.room));
    expect(published("data-row-budget")).toBe("8");
    expect(pointerText(waveBox())).toBe("+4 more — see the table below");

    const shorter = roomForRows(2);
    await resizeRoomTo(shorter);
    expect(nodeCrs(waveBox())).toEqual(idsOf(members.slice(0, 2)));
    expect(published("data-room-height")).toBe(String(shorter.room));
    expect(pointerText(waveBox())).toBe("+10 more — see the table below");
  });

  test("a poll re-render with an unchanged room keeps the same rows and never draws the box without them", async () => {
    const members = pendingRun(12);
    const emptyFrames: number[] = [];
    await mount({ members, room: roomForRows(4), intervals: SHORT_POLL });
    expect(nodeCrs(waveBox())).toEqual(idsOf(members.slice(0, 4)));

    // Every DOM batch from here on: a wave box drawn with no row is a flash.
    const watcher = new MutationObserver(() => {
      const box = document.querySelector('[data-testid="roadmap-wave"]');
      if (box !== null && box.querySelectorAll('[data-testid="roadmap-node"]').length === 0) {
        emptyFrames.push(performance.now());
      }
    });
    watcher.observe(document.body, { childList: true, subtree: true });

    // A change the deal does not read: the first row now declares a dependency.
    queue = members.map((m, i) => (i === 0 ? { ...m, dependsOn: ["CR-R-99"] } : m));
    await waitUntil(
      () =>
        (
          document.querySelector('[data-testid="roadmap-wave"] [data-testid="roadmap-node"][data-cr="CR-R-01"]')
            ?.textContent ?? ""
        ).includes("deps"),
      "the poll frame's re-rendered first row, now declaring its dependency",
    );
    // A render flush that waits on no read, still watched: an empty box drawn a
    // tick after the frame is caught here.
    await settleDom({ ticks: 8 });
    watcher.disconnect();

    // The poll really re-rendered the row…
    const first = waveBox().querySelector('[data-testid="roadmap-node"][data-cr="CR-R-01"]');
    expect((first?.textContent ?? "").includes("deps")).toBe(true);
    // …and the box kept its rows, drawn from the held measurement.
    expect(nodeCrs(waveBox())).toEqual(idsOf(members.slice(0, 4)));
    expect(published("data-row-budget")).toBe("4");
    expect(emptyFrames).toEqual([]);
  });

  test("a remount retires the previous measurer: one zone-2 observer and one zone-2 resize listener stay live, wired to the live box", async () => {
    const added: unknown[] = [];
    const removed: unknown[] = [];
    interface CountedObserver {
      targets: Element[];
      disconnected: boolean;
    }
    const observers: CountedObserver[] = [];
    const members = pendingRun(12);

    await mount({
      members,
      room: roomForRows(4),
      beforeBoot: () => {
        // Unchecked casts, deliberate: happy-dom's globals are not lib.dom's,
        // and the point is to replace the two the app captures at mount.
        const win = globalThis.window as unknown as {
          addEventListener: (type: string, handler: unknown, opts?: unknown) => void;
          removeEventListener: (type: string, handler: unknown, opts?: unknown) => void;
        };
        const realAdd = win.addEventListener.bind(win);
        const realRemove = win.removeEventListener.bind(win);
        win.addEventListener = (type, handler, opts) => {
          if (type === "resize") added.push(handler);
          realAdd(type, handler, opts);
        };
        win.removeEventListener = (type, handler, opts) => {
          if (type === "resize") removed.push(handler);
          realRemove(type, handler, opts);
        };
        const globals = globalThis as unknown as { ResizeObserver: unknown };
        globals.ResizeObserver = class CountingResizeObserver implements CountedObserver {
          targets: Element[] = [];
          disconnected = false;
          constructor() {
            observers.push(this);
          }
          observe(target: Element): void {
            this.targets.push(target);
          }
          unobserve(): void {}
          disconnect(): void {
            this.disconnected = true;
          }
        };
      },
    });

    const live = (): unknown[] => added.filter((handler) => !removed.includes(handler));
    const inZone2 = (target: Element): boolean =>
      target.matches('[data-testid="roadmap-flow"]') || target.closest('[data-testid="roadmap-flow"]') !== null;
    const liveZone2Observers = (): CountedObserver[] =>
      observers.filter((o) => !o.disconnected && o.targets.some(inZone2));

    // Zone 1's strip measurer and zone 2's room measurer: one listener each.
    expect(live().length).toBe(2);
    expect(liveZone2Observers().length).toBe(1);

    // Refocusing rebuilds zones 1–3: away to the shipped gate, and back.
    const clickGate = async (version: string): Promise<void> => {
      const gate = document.querySelector<HTMLElement>(`[data-testid="roadmap-gate"][data-version="${version}"]`);
      if (gate === null) throw new Error(`no gate drawn for ${version}`);
      const before = document.querySelector('[data-testid="roadmap-flow"]');
      gate.click();
      await settle();
      expect(document.querySelector('[data-testid="roadmap-flow"]')).not.toBe(before);
    };
    await clickGate("0.1.0");
    await clickGate("0.4.0");

    expect(live().length).toBe(2);
    expect(removed.every((handler) => added.includes(handler))).toBe(true);
    const zone2Live = liveZone2Observers();
    expect(zone2Live.length).toBe(1);
    expect(zone2Live[0]?.targets.every((target) => target.isConnected)).toBe(true);
    expect(observers.filter((o) => o.targets.some(inZone2)).length).toBeGreaterThan(1);

    // The surviving listener re-deals the LIVE box.
    await resizeRoomTo(roomForRows(7));
    expect(nodeCrs(waveBox())).toEqual(idsOf(members.slice(0, 7)));
    expect(live().length).toBe(2);
  });
});

// ── Before the first measurement ─────────────────────────────────────────────

describe("before its first measurement a wave box draws its frame and no row", () => {
  test("the first wave box drawn has its header and lane labels, no row and no pointer, while the loose group draws all its rows", async () => {
    interface FirstFrame {
      header: boolean;
      labels: string[];
      rows: string[];
      pointer: boolean;
      loose: string[];
    }
    let first: FirstFrame | null = null;

    await mount({
      members: [...FOUR_TRACKS, ...LOOSE],
      room: FOUR_TRACKS_ROOM_FOR_FIVE,
      beforeBoot: () => {
        // A microtask after the box's first insertion — before any next-tick
        // measurement can run.
        const watcher = new MutationObserver(() => {
          if (first !== null) return;
          const box = document.querySelector('[data-testid="roadmap-wave"]');
          if (box === null) return;
          first = {
            header: box.querySelector('[data-testid="roadmap-wave-header"]') !== null,
            labels: laneLabels(box),
            rows: nodeCrs(box),
            pointer: box.querySelector('[data-testid="roadmap-wave-more"]') !== null,
            loose: looseCrs(),
          };
          watcher.disconnect();
        });
        watcher.observe(document.body, { childList: true, subtree: true });
      },
    });

    expect(first).not.toBeNull();
    const frame = first as unknown as FirstFrame;
    expect(frame.header).toBe(true);
    expect(frame.labels).toEqual(["track-1", "track-2", "track-3", "track-4"]);
    expect(frame.rows).toEqual([]);
    expect(frame.pointer).toBe(false);
    expect(frame.loose).toEqual(["CR-W-1", "CR-W-2", "CR-W-3"]);

    // Measured: the deal arrives; the loose group is never dealt.
    expect(nodeCrs(waveBox())).toEqual(["CR-L-11", "CR-L-12", "CR-L-21", "CR-L-31", "CR-L-41"]);
    expect(looseCrs()).toEqual(["CR-W-1", "CR-W-2", "CR-W-3"]);
  });

  test("a box whose room measures nothing draws no row and no pointer — never a stale count of everything", async () => {
    await mount({ members: pendingRun(12), room: { ...GENEROUS_WAVE_ROOM, room: 0 } });

    expect(waveBox().querySelector('[data-testid="roadmap-wave-header"]')).not.toBeNull();
    expect(nodeCrs(waveBox())).toEqual([]);
    expect(pointers(waveBox())).toEqual([]);
    expect(published("data-row-budget")).toBe("0");
  });

  test("a loose group is never dealt: a room for two rows still draws every loose member", async () => {
    const loose = [member("CR-W-1", "PENDING", undefined, ""), member("CR-W-2", "PENDING", undefined, ""), member("CR-W-3", "PENDING", undefined, ""), member("CR-W-4", "PENDING", undefined, "")];
    const members = pendingRun(6);
    await mount({ members: [...members, ...loose], room: roomForRows(2) });

    expect(nodeCrs(waveBox())).toEqual(idsOf(members.slice(0, 2)));
    expect(looseCrs()).toEqual(["CR-W-1", "CR-W-2", "CR-W-3", "CR-W-4"]);
  });
});
