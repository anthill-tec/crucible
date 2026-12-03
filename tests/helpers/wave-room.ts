// THE WAVE ROOM BOX MODEL — zone 2's measured inputs, stubbed by test id.
//
// happy-dom runs no layout, so every `getBoundingClientRect` answers zero and a
// wave box that measures its room before it deals its rows would draw no row
// at all. Every happy-dom suite that asserts a wave box's rows therefore
// answers zone 2's measurements from this ONE table, the way it already
// answers zone 1's strip track and ruler. A suite keeps its own stub (zone 1's
// entries, its gates, its fallbacks) and asks `waveRoomRect` first:
//
//   const zone2 = waveRoomRect(this, layout);
//   if (zone2 !== null) return zone2;
//
// WHAT IS MEASURED, AND WHERE (the zone's contract, each read by height):
//   • the zone's hidden probes inside `[data-testid="roadmap-flow"]` —
//       `roadmap-flow-room`              the room
//       `roadmap-flow-row-ruler`         one row
//       `roadmap-flow-row-gap-ruler`     the gap between two rows (the body's,
//                                        and a lane's)
//       `roadmap-flow-lane-ruler`        an empty lane cell's padding, without
//                                        its divider
//       `roadmap-flow-lane-divider-ruler` the divider every lane but the last
//                                        draws
//       `roadmap-flow-lane-gap-ruler`    the lane grid's gap between two lanes
//       `roadmap-flow-more-ruler`        the pointer's own line
//       `roadmap-flow-box-ruler`         a box's own padding and border;
//   • per box — its `roadmap-wave-header` and `roadmap-wave-rollup` (with the
//     box ruler, the head) and its `roadmap-wave-lane-label`s (the tallest is
//     a lane's minimum height).
//
// THE HEIGHT MODEL (`waveBoxHeight`), every gap counted once, where the layout
// draws it. With stack(k, h, g) = k·h + max(k − 1, 0)·g:
//   • a lane cell i of L holding n rows: laneChrome + (i < L ? laneDivider : 0)
//     + stack(n, rowHeight, rowGap); its grid row max(laneLabel, cell); the
//     grid Σ grid rows + (L − 1)·laneGap;
//   • the body's children, in order: the grid (laned only), each row outside
//     a lane (rowHeight) and the pointer (pointerHeight, always reserved); the
//     body Σ children + (children − 1)·rowGap;
//   • the box: head + body.
//
// `GENEROUS_WAVE_ROOM` is a room far taller than any small board needs, so a
// suite that is not about the room keeps every assertion it had: every member
// a small board publishes is drawn. A suite that IS about the room states the
// rows it wants with `roomForRows` (an unlaned box) or sizes it off
// `waveBoxHeight` (any box), the height model the deal is specified against.

/** Zone 2's measured heights, all pixels. */
export interface WaveRoomLayout {
  /** The room every wave box may fill (`roadmap-flow-room`). */
  room: number;
  /** One row (`roadmap-flow-row-ruler`). */
  rowHeight: number;
  /** The gap between two rows, in the body and in a lane
   *  (`roadmap-flow-row-gap-ruler`). */
  rowGap: number;
  /** An empty lane cell's padding, no divider (`roadmap-flow-lane-ruler`). */
  laneChrome: number;
  /** The divider under every lane but the last
   *  (`roadmap-flow-lane-divider-ruler`). */
  laneDivider: number;
  /** The lane grid's gap between two lanes (`roadmap-flow-lane-gap-ruler`). */
  laneGap: number;
  /** The pointer's own line (`roadmap-flow-more-ruler`). */
  pointerHeight: number;
  /** A box's own padding and border (`roadmap-flow-box-ruler`). */
  boxChrome: number;
  /** A box's header (`roadmap-wave-header`). */
  header: number;
  /** A box's merged roll-up, when it draws one (`roadmap-wave-rollup`). */
  rollup: number;
  /** A lane label — the lane's minimum height (`roadmap-wave-lane-label`). */
  laneLabel: number;
}

/** A room no small board fills: every published row is drawn. */
export const GENEROUS_WAVE_ROOM: Readonly<WaveRoomLayout> = Object.freeze({
  room: 4000,
  rowHeight: 20,
  rowGap: 4,
  laneChrome: 10,
  laneDivider: 1,
  laneGap: 5,
  pointerHeight: 18,
  boxChrome: 6,
  header: 30,
  rollup: 20,
  laneLabel: 48,
});

/** The published row pitch (`data-row-pitch`): one row plus the gap after it. */
export function rowPitchOf(layout: Readonly<WaveRoomLayout>): number {
  return layout.rowHeight + layout.rowGap;
}

/** The height the stub gives a zone-2 element, by its test id, or undefined
 *  for an element that is not one of zone 2's measured inputs. */
export function waveRoomHeight(
  testid: string,
  layout: Readonly<WaveRoomLayout> = GENEROUS_WAVE_ROOM,
): number | undefined {
  switch (testid) {
    case "roadmap-flow-room":
      return layout.room;
    case "roadmap-flow-row-ruler":
      return layout.rowHeight;
    case "roadmap-flow-row-gap-ruler":
      return layout.rowGap;
    case "roadmap-flow-lane-ruler":
      return layout.laneChrome;
    case "roadmap-flow-lane-divider-ruler":
      return layout.laneDivider;
    case "roadmap-flow-lane-gap-ruler":
      return layout.laneGap;
    case "roadmap-flow-more-ruler":
      return layout.pointerHeight;
    case "roadmap-flow-box-ruler":
      return layout.boxChrome;
    case "roadmap-wave-header":
      return layout.header;
    case "roadmap-wave-rollup":
      return layout.rollup;
    case "roadmap-wave-lane-label":
      return layout.laneLabel;
    default:
      return undefined;
  }
}

/** A zero-width box of the given height at the origin. */
export function heightRect(height: number): DOMRect {
  const box = {
    x: 0,
    y: 0,
    left: 0,
    right: 0,
    top: 0,
    bottom: height,
    width: 0,
    height,
    toJSON: () => box,
  };
  // Unchecked cast, deliberate: happy-dom's DOMRect is not the lib.dom one the
  // test program compiles against, and the app reads only these fields.
  return box as unknown as DOMRect;
}

/** The stubbed box of a zone-2 measured input, or null for any other element. */
export function waveRoomRect(
  el: Element,
  layout: Readonly<WaveRoomLayout> = GENEROUS_WAVE_ROOM,
): DOMRect | null {
  const height = waveRoomHeight(el.getAttribute("data-testid") ?? "", layout);
  return height === undefined ? null : heightRect(height);
}

/** The shape of one wave box's drawn rows, for the height model. */
export interface WaveShape {
  /** Whether the box draws its merged roll-up. */
  rollup?: boolean;
  /** Rows drawn in each lane, one number per lane in drawn order (empty
   *  lanes as 0). */
  lanes?: readonly number[];
  /** Rows drawn outside any lane — an unlaned box's rows, or a laned box's
   *  untracked rows below its grid. */
  rows?: number;
}

/** `k` items of height `h` with a gap `g` between each. */
export function stackHeight(k: number, h: number, g: number): number {
  return k * h + Math.max(k - 1, 0) * g;
}

/** The height the deal is specified against (see the model above): the head,
 *  the lane grid, the rows outside it and the always-reserved pointer, each
 *  gap counted once where the layout draws it. */
export function waveBoxHeight(layout: Readonly<WaveRoomLayout>, shape: WaveShape): number {
  const head = layout.boxChrome + layout.header + (shape.rollup === true ? layout.rollup : 0);
  const lanes = shape.lanes ?? [];
  const children: number[] = [];
  if (lanes.length > 0) {
    let grid = 0;
    lanes.forEach((rows, index) => {
      const divider = index < lanes.length - 1 ? layout.laneDivider : 0;
      const cell = layout.laneChrome + divider + stackHeight(rows, layout.rowHeight, layout.rowGap);
      grid += Math.max(layout.laneLabel, cell);
    });
    children.push(grid + (lanes.length - 1) * layout.laneGap);
  }
  for (let row = 0; row < (shape.rows ?? 0); row++) children.push(layout.rowHeight);
  children.push(layout.pointerHeight);
  const body = children.reduce((sum, child) => sum + child, 0) + (children.length - 1) * layout.rowGap;
  return head + body;
}

/** Room slack under one more row, so a room "for n rows" is never a fraction
 *  of a row short of n and never a row's worth over it. */
const ROOM_SLACK = 2;

/**
 * A room that holds exactly `rows` rows of an UNLANED box — with or without
 * its roll-up, since the roll-up plus the slack is shorter than what one more
 * row costs (its height and the gap before it). The layout's other heights
 * are kept.
 */
export function roomForRows(
  rows: number,
  layout: Readonly<WaveRoomLayout> = GENEROUS_WAVE_ROOM,
): WaveRoomLayout {
  if (layout.rollup + ROOM_SLACK >= rowPitchOf(layout)) {
    throw new Error("roomForRows: the roll-up must be shorter than one more row less the slack");
  }
  return { ...layout, room: waveBoxHeight(layout, { rollup: true, rows }) + ROOM_SLACK };
}
