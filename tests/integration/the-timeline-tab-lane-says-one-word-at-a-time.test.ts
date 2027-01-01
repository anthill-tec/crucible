// On the Timeline a lane says one word at a time: no two boxes of words of
// one lane overlap, whichever CRs its sessions belong to. Between two
// sessions on record it is *idle*; *done*, *abandoned* or *end unknown* only
// after its last.
//
// The case is the shape of the real one of `?cr=CR-CRU-342` (29 December,
// GREEN): the lane's next session, of another CR, begins after the scope's
// end but within the fit's margin, and the lane said *done* and *idle* over
// the same stretch. The page is the real one under happy-dom; its reads are
// answered from fixed records (tests/helpers/timeline-tab-records.ts's
// shapes).
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import { NOW, TIMELINE_PATH, choose, defaultQueue, mountTimeline, view, type TimelineBoard } from "../helpers/timeline-tab-board";
import { MINUTE, T, billed, defaultExtents, type SessionRec } from "../helpers/timeline-tab-records";
import { LANE_WORDS, onLane } from "../helpers/timeline-lost-agent";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

const at = (m: number): number => T + m * MINUTE;

const session = (id: string, role: string, cr: string, from: number, to: number): SessionRec => ({
  id,
  agentId: `${role.toLowerCase()}-${id}`,
  role,
  lane: `role:${role}`,
  startedAt: at(from),
  endedAt: at(to),
  status: "done",
  cr,
  cost: billed(0.1),
  spend: [],
});

/** CR-C from T to T+100: RED throughout; GREEN on CR-C to T+50, then on CR-D from T+102, past CR-C's end but within its fit. */
function board(): TimelineBoard {
  const extents = defaultExtents();
  extents["cr:CR-C"] = { first: at(0), last: at(100) };
  return {
    records: {
      reach: { first: at(0), wholeSince: {} },
      sessions: [session("s-red", "RED", "CR-C", 0, 100), session("s-g1", "GREEN", "CR-C", 0, 50), session("s-g2", "GREEN", "CR-D", 102, 120)],
      runs: [],
      states: [],
      cycles: [],
      merges: [],
      events: [],
      gates: [],
      messages: [],
    },
    extents,
    queue: defaultQueue(),
  };
}

/** Each word the lane says, by its span, in order. */
function wordsOf(lane: string): Array<{ word: string; start: number; end: number }> {
  return LANE_WORDS.flatMap((testid) =>
    onLane(testid, lane).map((w) => ({ word: testid.replace("timeline-", ""), start: Number(w.getAttribute("data-start")), end: Number(w.getAttribute("data-end")) })),
  ).sort((a, b) => a.start - b.start || a.end - b.end);
}

describe("a lane says one word at a time, whichever CRs its sessions belong to", () => {
  test("fitted to a CR, a lane whose next session, of another CR, begins after the scope's end within the fit, says idle up to it, and no done over it", async () => {
    await mountTimeline(board(), TIMELINE_PATH);
    await choose("cr", "CR-C");
    expect(view(), "fitted to CR-C, a tenth either side: T+102 is on show").toEqual({ since: at(-10), until: at(110) });

    const words = wordsOf("role:GREEN");
    const overlapping = words.flatMap((a, i) => words.slice(i + 1).filter((b) => a.start < b.end && b.start < a.end).map((b) => `${a.word} over ${b.word}`));
    expect(overlapping, "no two boxes of words of the lane overlap").toEqual([]);
    expect(words, "idle from T+50 to T+102, between its two sessions on record, and nothing else").toEqual([{ word: "idle", start: at(50), end: at(102) }]);
  });
});
