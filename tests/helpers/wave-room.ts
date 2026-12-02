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
// WHAT IS MEASURED, AND WHERE (the zone's contract, read by height):
//   • the zone's hidden probes inside `[data-testid="roadmap-flow"]` —
//     `roadmap-flow-room` (the room), `roadmap-flow-row-ruler` (one row plus
//     the body's gap), `roadmap-flow-lane-ruler` (a lane's chrome) and
//     `roadmap-flow-more-ruler` (the reserved pointer slot);
//   • per box — its `roadmap-wave-header` and `roadmap-wave-rollup` (the head)
//     and its `roadmap-wave-lane-label`s (a lane's minimum height).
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
  /** One row plus the body's gap (`roadmap-flow-row-ruler`). */
  rowPitch: number;
  /** What a lane adds around its rows (`roadmap-flow-lane-ruler`). */
  laneChrome: number;
  /** The pointer's reserved slot (`roadmap-flow-more-ruler`). */
  pointerSlot: number;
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
  rowPitch: 24,
  laneChrome: 12,
  pointerSlot: 22,
  header: 30,
  rollup: 20,
  laneLabel: 48,
});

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
      return layout.rowPitch;
    case "roadmap-flow-lane-ruler":
      return layout.laneChrome;
    case "roadmap-flow-more-ruler":
      return layout.pointerSlot;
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
  /** Rows drawn in each lane, one number per lane (empty lanes as 0). */
  lanes?: readonly number[];
  /** Rows drawn outside any lane — an unlaned box's rows, or a laned box's
   *  untracked rows below its grid. */
  rows?: number;
}

/** The height the deal is specified against: the head, the reserved pointer
 *  slot, each lane at least its label's height, and every row one pitch. */
export function waveBoxHeight(layout: Readonly<WaveRoomLayout>, shape: WaveShape): number {
  let height = layout.header + (shape.rollup === true ? layout.rollup : 0) + layout.pointerSlot;
  for (const rows of shape.lanes ?? []) {
    height += Math.max(layout.laneLabel, layout.laneChrome + rows * layout.rowPitch);
  }
  return height + (shape.rows ?? 0) * layout.rowPitch;
}

/** Room slack under a full pitch, so a room "for n rows" is never a fraction
 *  of a row short of n and never a row's worth over it. */
const ROOM_SLACK = 2;

/**
 * A room that holds exactly `rows` rows of an UNLANED box — with or without
 * its roll-up, since the roll-up plus the slack is shorter than one pitch.
 * The layout's other heights are kept.
 */
export function roomForRows(
  rows: number,
  layout: Readonly<WaveRoomLayout> = GENEROUS_WAVE_ROOM,
): WaveRoomLayout {
  if (layout.rollup + ROOM_SLACK >= layout.rowPitch) {
    throw new Error("roomForRows: the roll-up must be shorter than one row pitch less the slack");
  }
  return { ...layout, room: waveBoxHeight(layout, { rollup: true, rows }) + ROOM_SLACK };
}
