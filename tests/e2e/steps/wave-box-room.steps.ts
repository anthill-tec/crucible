// wave-box-deals-every-tracks-head-within-its-room.feature steps: zone 2's
// wave box deals its rows within the room it MEASURED, in a real engine.
//
// Reuses seeding.steps.ts ("a project named … is registered"),
// roadmap-graph.steps.ts (the orchestrator and the release proposal),
// pane-scroll.steps.ts ("the viewport is {int}x{int}"), navigation.steps.ts
// ("I open the workspace for that project") and workflow.steps.ts ("I click
// the {string} workspace tab"). Only the multi-track seeding and the box's
// measured assertions are new here.
//
// Every number is read from the engine — the box's published attributes, the
// probes' and the box's rendered sizes and the lanes' computed gaps — so
// nothing here restates the stylesheet.
import { expect, type Page } from "@playwright/test";
import type { DataTable } from "playwright-bdd";
import { Step, type World } from "./world.ts";

/** One track's CRs, in the queue order the scenario declared them. */
interface TrackQueue {
  track: string;
  crs: string[];
}

/** What one wave box drew and measured, read in the page in one pass. */
interface WaveBoxReading {
  /** `data-room-height`, `data-row-pitch` and `data-row-budget`, as numbers. */
  room: number;
  rowPitch: number;
  budget: number;
  /** The room probe's, the row ruler's and the row-gap ruler's own rendered
   *  heights: the room, one row, and the gap between two rows. */
  roomProbe: number;
  rowRuler: number;
  rowGapRuler: number;
  /** Every `roadmap-node` the box draws, lanes and body alike. */
  nodes: number;
  /** The text of every `+N more` pointer the box draws. */
  pointers: string[];
  /** The pointer is the body's last child when it is drawn. */
  pointerIsLastChild: boolean;
  /** The box's own rendered height, border included. */
  height: number;
  /** Each lane in drawn order: its track and the CRs it draws, in order. */
  lanes: { track: string; crs: string[] }[];
  /** One lane's own computed gap between its rows. */
  rowGap: number;
  /** The window's inner height, so a failure states the viewport it read. */
  innerHeight: number;
}

const POINTER = /^\+(\d+) more — see the table below$/;

const tracksOf = (world: World): TrackQueue[] => world.waveTracks as TrackQueue[];

const scheduledTotal = (world: World): number =>
  tracksOf(world).reduce((sum, queue) => sum + queue.crs.length, 0);

/** The scheduled remainder a pointer states, or 0 when none is drawn. */
const pointerCount = (reading: WaveBoxReading): number => {
  if (reading.pointers.length === 0) return 0;
  const match = POINTER.exec(reading.pointers[0] ?? "");
  return match === null ? Number.NaN : Number(match[1]);
};

const readWaveBox = (page: Page, wave: string): Promise<WaveBoxReading | null> =>
  page.evaluate((waveLabel) => {
    const flow = document.querySelector('[data-testid="roadmap-flow"]');
    if (flow === null) return null;
    const box = flow.querySelector(`[data-testid="roadmap-wave"][data-wave="${waveLabel}"]`);
    if (!(box instanceof HTMLElement)) return null;
    const height = (el: Element | null): number =>
      el === null ? 0 : el.getBoundingClientRect().height;
    const px = (value: string): number => {
      const parsed = Number.parseFloat(value);
      return Number.isFinite(parsed) ? parsed : 0;
    };
    const pointerEls = Array.from(box.querySelectorAll('[data-testid="roadmap-wave-more"]'));
    const lastPointer = pointerEls.at(-1);
    const laneEls = Array.from(box.querySelectorAll('[data-testid="roadmap-wave-lane"]'));
    const firstLane = laneEls[0];
    return {
      room: Number(box.getAttribute("data-room-height")),
      rowPitch: Number(box.getAttribute("data-row-pitch")),
      budget: Number(box.getAttribute("data-row-budget")),
      roomProbe: height(flow.querySelector('[data-testid="roadmap-flow-room"]')),
      rowRuler: height(flow.querySelector('[data-testid="roadmap-flow-row-ruler"]')),
      rowGapRuler: height(flow.querySelector('[data-testid="roadmap-flow-row-gap-ruler"]')),
      nodes: box.querySelectorAll('[data-testid="roadmap-node"]').length,
      pointers: pointerEls.map((el) => (el.textContent ?? "").trim()),
      pointerIsLastChild:
        lastPointer !== undefined && lastPointer.parentElement?.lastElementChild === lastPointer,
      height: box.getBoundingClientRect().height,
      lanes: laneEls.map((lane) => ({
        track: lane.getAttribute("data-track") ?? "",
        crs: Array.from(lane.querySelectorAll('[data-testid="roadmap-node"]'), (node) =>
          node.getAttribute("data-cr") ?? "",
        ),
      })),
      rowGap: firstLane === undefined ? 0 : px(getComputedStyle(firstLane).rowGap),
      innerHeight: window.innerHeight,
    };
  }, wave);

/**
 * A box is SETTLED when its published measurement is the probes' own (the
 * room, and the row pitch as one row plus the gap after it), it has
 * dealt a budget, it draws exactly that many rows (no member is running, so
 * every drawn row is a dealt one), and its pointer states exactly the rest.
 */
const settled = (reading: WaveBoxReading | null, total: number): reading is WaveBoxReading =>
  reading !== null &&
  reading.room > 0 &&
  Math.abs(reading.room - reading.roomProbe) < 0.01 &&
  reading.rowPitch > 0 &&
  Math.abs(reading.rowPitch - (reading.rowRuler + reading.rowGapRuler)) < 0.01 &&
  reading.budget > 0 &&
  reading.nodes === reading.budget &&
  pointerCount(reading) === total - reading.budget;

/** Poll until the box is settled and `accept` holds, then return the reading. */
const settledReading = async (
  page: Page,
  world: World,
  seconds: number,
  accept: (reading: WaveBoxReading) => boolean = () => true,
): Promise<WaveBoxReading> => {
  const wave = world.waveBoxWave as string;
  const total = scheduledTotal(world);
  let last: WaveBoxReading | null = null;
  try {
    await expect
      .poll(
        async () => {
          last = await readWaveBox(page, wave);
          return settled(last, total) && accept(last);
        },
        { timeout: seconds * 1_000 },
      )
      .toBe(true);
  } catch (error) {
    // State what the box last drew and measured, so a failure names the
    // values rather than only that a predicate never held.
    throw new Error(
      `the wave box never settled as expected within ${seconds}s — last reading: ${JSON.stringify(last)}`,
      { cause: error },
    );
  }
  return last as unknown as WaveBoxReading;
};

const orchestratorPost = async (
  request: import("@playwright/test").APIRequestContext,
  world: World,
  route: string,
  data: Record<string, unknown>,
): Promise<void> => {
  const res = await request.post(`/api/v2/projects/${world.projectKey as string}/queue/${route}`, {
    data: { agentId: world.orchestratorId as string, ...data },
  });
  expect(res.ok(), `POST queue/${route} ${JSON.stringify(data)}: ${await res.text()}`).toBe(true);
};

// The production case: four tracks whose queue order puts all of track-1's
// CRs first. Each CR is declared into the wave through `cr-plan`, then each
// track is sequenced with its lane through `wave-sequence`, LAST track first:
// a sequence call puts the crs it names at the head of the wave, so
// sequencing track-4 … track-1 leaves track-1's block first and the rest in
// table order. The published order is then read back, so the scenario never
// rests on a seeding it did not check.
Step(
  "wave {string} of release {string} queues these pending CRs, track by track, with track-1's first:",
  async ({ request, world }, wave: string, release: string, table: DataTable) => {
    const tracks: TrackQueue[] = table.hashes().map((row) => ({
      track: (row.track ?? "").trim(),
      crs: (row.crs ?? "")
        .split(",")
        .map((cr) => cr.trim())
        .filter((cr) => cr.length > 0),
    }));
    for (const queue of tracks) {
      for (const [index, cr] of queue.crs.entries()) {
        await orchestratorPost(request, world, "plan", {
          cr,
          title: `${queue.track} work item ${index + 1}`,
          release,
          wave,
        });
      }
    }
    for (const queue of [...tracks].reverse()) {
      await orchestratorPost(request, world, "sequence", {
        release,
        wave,
        crs: queue.crs,
        track: queue.track,
      });
    }

    const res = await request.get(`/api/v2/projects/${world.projectKey as string}/queue`);
    expect(res.ok()).toBe(true);
    const body = (await res.json()) as {
      entries: { cr: string; track?: string; status?: string }[];
    };
    expect(body.entries.map((entry) => entry.cr)).toEqual(tracks.flatMap((queue) => queue.crs));
    expect(body.entries.map((entry) => entry.track)).toEqual(
      tracks.flatMap((queue) => queue.crs.map(() => queue.track)),
    );
    expect(body.entries.every((entry) => entry.status === "PENDING")).toBe(true);
    world.waveTracks = tracks;
  },
);

Step(
  "the wave box for wave {string} has dealt its measured room within {int} seconds",
  async ({ page, world }, wave: string, seconds: number) => {
    world.waveBoxWave = wave;
    await expect(page.getByTestId("roadmap-flow")).toBeVisible({ timeout: seconds * 1_000 });
    const reading = await settledReading(page, world, seconds);
    // Every track gets its lane, drawn in the queue's track order.
    expect(reading.lanes.map((lane) => lane.track)).toEqual(
      tracksOf(world).map((queue) => queue.track),
    );
    world.waveBox = reading;
  },
);

Step("the wave box draws fewer rows than the wave's scheduled members", async ({ world }) => {
  const reading = world.waveBox as WaveBoxReading;
  expect(reading.nodes).toBeLessThan(scheduledTotal(world));
  // More than the floor of one head per lane, so the room — not the floor —
  // decided how many rows were dealt.
  expect(reading.nodes).toBeGreaterThan(tracksOf(world).length);
});

// The even deal, read lane by lane: each lane opens on its own track's head
// of queue and draws only a prefix of its own track, in queue order; the
// lanes' rows are every row the box draws; and the deal is round-robin in
// lane order, so no lane holds more than one row over another and an earlier
// lane never holds fewer than a later one.
Step(
  "every lane of the wave box draws its own track's head of queue first, then only its own track's CRs in queue order",
  async ({ page, world }) => {
    const reading = await settledReading(page, world, 5);
    const tracks = tracksOf(world);
    expect(reading.lanes.map((lane) => lane.track)).toEqual(tracks.map((queue) => queue.track));
    for (const queue of tracks) {
      const lane = reading.lanes.find((drawn) => drawn.track === queue.track);
      expect(lane, `the lane for ${queue.track}`).toBeDefined();
      const drawn = (lane as { crs: string[] }).crs;
      expect(drawn[0], `${queue.track}'s head of queue`).toBe(queue.crs[0]);
      expect(drawn, `${queue.track}'s rows`).toEqual(queue.crs.slice(0, drawn.length));
    }
    const counts = reading.lanes.map((lane) => lane.crs.length);
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(reading.nodes);
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
    for (let index = 1; index < counts.length; index++) {
      expect(counts[index - 1]).toBeGreaterThanOrEqual(counts[index] as number);
    }
    world.waveBox = reading;
  },
);

Step(
  "the wave box's single pointer states the scheduled members it did not draw",
  async ({ world }) => {
    const reading = world.waveBox as WaveBoxReading;
    const rest = scheduledTotal(world) - reading.nodes;
    expect(rest).toBeGreaterThan(0);
    expect(reading.pointers).toEqual([`+${rest} more — see the table below`]);
    expect(reading.pointerIsLastChild).toBe(true);
  },
);

Step("the wave box's room and rows are noted", async ({ world }) => {
  world.notedWaveBox = world.waveBox;
});

const redeal = async (
  page: Page,
  world: World,
  seconds: number,
  direction: "larger" | "smaller",
): Promise<void> => {
  const noted = world.notedWaveBox as WaveBoxReading;
  // Wait on the published budget changing, never on a fixed sleep.
  const reading = await settledReading(page, world, seconds, (now) => now.budget !== noted.budget);
  if (direction === "larger") {
    expect(reading.room).toBeGreaterThan(noted.room);
    expect(reading.budget).toBeGreaterThan(noted.budget);
    expect(reading.nodes).toBeGreaterThan(noted.nodes);
    expect(pointerCount(reading)).toBeLessThan(pointerCount(noted));
  } else {
    expect(reading.room).toBeLessThan(noted.room);
    expect(reading.budget).toBeLessThan(noted.budget);
    expect(reading.nodes).toBeLessThan(noted.nodes);
    expect(pointerCount(reading)).toBeGreaterThan(pointerCount(noted));
  }
  world.waveBox = reading;
  world.notedWaveBox = reading;
};

Step(
  "the wave box re-deals a larger room with more rows and a smaller pointer count within {int} seconds",
  async ({ page, world }, seconds: number) => redeal(page, world, seconds, "larger"),
);

Step(
  "the wave box re-deals a smaller room with fewer rows and a larger pointer count within {int} seconds",
  async ({ page, world }, seconds: number) => redeal(page, world, seconds, "smaller"),
);

// The box fits its room, and one more row would not. The height model is the
// drawn layout's own, so the rendered box is at most its room — with no slack
// for a lane gap or a divider. The next row the deal would take costs at most
// the gap before it and one row (less when it grows a lane still within its
// label), so a box that left that much room unused held back a row that fit.
// The tolerance is the engine's sub-pixel rounding of a sum of measured
// heights, never a gap.
Step(
  "the wave box's rendered height fits its room, and one more row would not",
  async ({ world }) => {
    const reading = world.waveBox as WaveBoxReading;
    expect(reading.pointers.length).toBe(1);
    // Past the floor: the room, not one head per lane, decided the deal.
    expect(reading.nodes).toBeGreaterThan(reading.lanes.length);
    const rounding = 0.05;
    const nextRow = reading.rowGapRuler + reading.rowRuler;
    const state = `box ${reading.height}px, room ${reading.room}px, next row ${nextRow}px`;
    expect(reading.height, `the box fits its room: ${state}`).toBeLessThanOrEqual(
      reading.room + rounding,
    );
    expect(
      reading.height + nextRow,
      `one more row would not fit: ${state}`,
    ).toBeGreaterThan(reading.room - rounding);
    // The probes measure what they stand for: the row-gap ruler is a lane's
    // own gap between rows.
    expect(reading.rowGap).toBeGreaterThan(0);
    expect(Math.abs(reading.rowGapRuler - reading.rowGap)).toBeLessThan(0.01);
  },
);
