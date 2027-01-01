// The orange line's label agrees with the records at its moment, at every
// level. It says the time (with the day once the view is over a day long) and
// the spend in all by then of the scope on show, each kind of cost apart as
// the summary has them, approximate (~) where any part is the height of the
// rise the chart draws between two reports or where a session's reports are
// gone, and how many costs are unknown. For a CR, and closer: who was at work and
// on what (role, its cycle), what each had spent by then, and what the other
// lanes were doing in their lane's words; more than fits, the first by lane,
// then "and N more". For a wave or a release: how many CRs were at work, and
// which roles on which.
//
// The page is the real one under happy-dom, its chart measured by
// tests/helpers/timeline-line.ts (whose header holds the label's contract);
// the reads are answered from tests/helpers/timeline-tab-records.ts, whose
// header lists the records. The clock is set at NOW (T + 4 h); telemetry is
// whole since T − 30 min, so the orchestrator's session, open since T − 2 d
// and priced $1.10 by its harness, rises straight: by T + 60 min, 49 of its
// 52 hours, $1.04.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import { NOW, T, TIMELINE_PATH, all, choose, defaultBoard, mountTimeline, says, timelinePane, zoomButton, type TimelineBoard } from "../helpers/timeline-tab-board";
import { actThenSettle } from "../helpers/ui-mount";
import { DAY, MINUTE, ORCH_LANE, billed, clockIn, dayIn } from "../helpers/timeline-tab-records";
import { dragHandle, hover, leave, lineLabel, measureTheView } from "../helpers/timeline-line";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

const at = (m: number): number => T + m * MINUTE;
const open = (board: TimelineBoard = defaultBoard()): Promise<void> => mountTimeline(board, TIMELINE_PATH, {}, measureTheView);

const inLabel = (testid: string): HTMLElement[] => all(testid, lineLabel());
const theTime = (): string => says(inLabel("timeline-line-time")[0]!);
const costs = (): Array<{ source: string | null; approx: string | null; says: string }> =>
  inLabel("timeline-line-cost").map((c) => ({ source: c.getAttribute("data-cost-source"), approx: c.getAttribute("data-approx"), says: says(c) }));
const unpriced = (): number => Number(inLabel("timeline-line-unpriced")[0]?.getAttribute("data-count") ?? 0);
const laneSays = (lane: string): string => {
  const item = inLabel("timeline-line-lane").find((l) => l.getAttribute("data-lane") === lane);
  if (item === undefined) throw new Error(`the label names no lane ${lane}`);
  return says(item);
};
const named = (): string[] => inLabel("timeline-line-lane").map((l) => l.getAttribute("data-lane") ?? "");
const drawnLanes = (): string[] => all("timeline-lane", timelinePane()).map((l) => l.getAttribute("data-lane") ?? "");
const notNamed = (): number => Number(inLabel("timeline-line-more")[0]?.getAttribute("data-count") ?? 0);

describe("for a CR, the label says the time, the spend by then, and each lane at that moment", () => {
  // At T+60 GREEN's first session (T+40 → T+80, $2.72 reported at T+70) is
  // 20 of its 30 minutes up its rise: ~$1.81. RED's second reports $0.60 at
  // T+60 itself, and its first ended at $1.40: billed ~$3.81 in all.
  test("at 12:30 (T+60): the time alone, ~$3.81 billed with GREEN's rise in it, the orchestrator's ~$1.04, one cost unknown", async () => {
    await open();
    await hover(at(60));
    expect(theTime()).toContain(clockIn(at(60)));
    expect(theTime(), "a view of hours names no day").not.toContain(dayIn(at(60)));
    expect(costs()).toEqual([
      { source: "board", approx: "true", says: expect.stringMatching(/^~\$3\.81/) },
      { source: "harness", approx: "true", says: expect.stringMatching(/^~\$1\.04/) },
    ]);
    expect(unpriced()).toBe(1);
    expect(says(inLabel("timeline-line-unpriced")[0]!)).toContain("1 cost unknown");
    const all_ = says(lineLabel());
    for (const later of ["$1.20", "$3.38", "$2.72", "$4.72"]) expect(all_, `nothing not yet spent: ${later}`).not.toContain(later);
  });

  test("at 12:30: RED at work on its cycle with what it had spent, GREEN's two with its rise's ~$1.81 and an unknown cost, the orchestrator's share", async () => {
    await open();
    await hover(at(60));
    const red = laneSays("role:RED");
    for (const word of ["RED", "1309", "$0.60"]) expect(red).toContain(word);
    expect(red, "its first session's cost is not RED's spend now").not.toContain("$1.40");
    const green = laneSays("role:GREEN");
    for (const word of ["GREEN", "1309", "~$1.81", "cost unknown"]) expect(green).toContain(word);
    expect(green, "not its final cost").not.toContain("$2.72");
    expect(green, "no $0.00 while its rise stands beside it").not.toContain("$0.00");
    expect(laneSays(ORCH_LANE)).toContain("$1.04");
  });

  test("the lanes named are the first ones by lane, and the rest are counted: none lost, none twice", async () => {
    await open();
    await hover(at(60));
    const lanes = drawnLanes();
    const names = named();
    expect(names.slice(0, 3), "the orchestrator, RED and GREEN first, in the lanes' order").toEqual([ORCH_LANE, "role:RED", "role:GREEN"]);
    expect(names, "in the lanes' order").toEqual(lanes.slice(0, names.length));
    expect(names.length + notNamed(), "every lane on show named or counted").toBe(lanes.length);
    for (const lane of ["role:VERIFY", "role:FIX", "role:DOCS"]) if (names.includes(lane)) expect(laneSays(lane)).toContain("not started");
  });

  test("at 11:45 (T+45), between RED's two sessions, RED says idle", async () => {
    await open();
    await hover(at(45));
    expect(laneSays("role:RED")).toContain("idle");
    expect(laneSays("role:RED")).not.toContain("1309");
  });

  test("at 14:20 (T+170), after the work: RED done, GREEN abandoned, every kind whole and two costs unknown", async () => {
    await open();
    await hover(at(170));
    expect(laneSays("role:RED")).toContain("done");
    expect(laneSays("role:GREEN")).toContain("abandoned");
    expect(costs().map((c) => c.says.match(/^~?\$\d+\.\d\d/)?.[0])).toEqual(["$4.72", "$3.38", "$1.20", "~$1.08"]);
    expect(unpriced()).toBe(2);
  });

  test("put by its handle, the label stays at its moment once the pointer leaves", async () => {
    await open();
    await hover(at(50));
    await dragHandle([at(60)]);
    await leave();
    expect(theTime()).toContain(clockIn(at(60)));
    expect(laneSays("role:RED")).toContain("$0.60");
  });
});

describe("for a wave or a release, the label counts the CRs at work and says which roles on which", () => {
  /** CR-D of wave 13 at work beside CR-C: a RED session T+55 → T+75, $0.10 reported at T+58, its cost $0.30. */
  function twoCrs(): TimelineBoard {
    const board = defaultBoard();
    board.records.sessions.push({
      id: "s-d-red",
      agentId: "red-d",
      role: "RED",
      lane: "role:RED",
      startedAt: at(55),
      endedAt: at(75),
      status: "done",
      cr: "CR-D",
      cycleId: 1320,
      dispatchedBy: "orch-1",
      cost: billed(0.3),
      spend: [{ at: at(58), cost: billed(0.1) }],
    });
    board.extents["cr:CR-D"] = { first: at(55), last: at(75) };
    return board;
  }

  test("wave 13 at 12:30: two CRs at work, CR-C with GREEN and RED, CR-D with RED, and no lane of its own", async () => {
    await open(twoCrs());
    await choose("wave", "13");
    await hover(at(60));
    const crs = inLabel("timeline-line-crs");
    expect(crs.map((c) => c.getAttribute("data-count"))).toEqual(["2"]);
    expect(says(crs[0]!)).toContain("2 CRs at work");
    const items = inLabel("timeline-line-cr");
    expect(items.map((c) => c.getAttribute("data-cr"))).toEqual(["CR-C", "CR-D"]);
    expect(says(items[0]!)).toContain("GREEN");
    expect(says(items[0]!)).toContain("RED");
    expect(says(items[1]!)).toContain("RED");
    expect(says(items[1]!)).not.toContain("GREEN");
    expect(inLabel("timeline-line-lane"), "a wave's label names CRs, not lanes").toEqual([]);
    // CR-D at T+60 is 2 of the 17 minutes from its $0.10 report up to its
    // $0.30 at its end, ~$0.1235, with CR-C's ~$3.8133.
    expect(costs().map((c) => c.says.match(/^~?\$\d+\.\d\d/)?.[0]), "CR-D's rise with CR-C's").toEqual(["~$3.94", "~$1.04"]);
  });

  test("the release, two days long, names the day with the time; two days back one CR was at work, CR-A with RED", async () => {
    await open();
    await choose("release", "1.1.0");
    const moment = T - 2 * DAY + 30 * MINUTE;
    await hover(moment);
    expect(theTime()).toContain(dayIn(moment));
    expect(theTime()).toContain(clockIn(moment));
    expect(inLabel("timeline-line-crs").map((c) => c.getAttribute("data-count"))).toEqual(["1"]);
    expect(says(inLabel("timeline-line-crs")[0]!)).toContain("1 CR at work");
    const items = inLabel("timeline-line-cr");
    expect(items.map((c) => c.getAttribute("data-cr"))).toEqual(["CR-A"]);
    expect(says(items[0]!)).toContain("RED");
  });

  test("the release, between its CRs' work, says no CR was at work", async () => {
    await open();
    await choose("release", "1.1.0");
    await hover(T - DAY - 6 * 60 * MINUTE);
    expect(inLabel("timeline-line-crs").map((c) => c.getAttribute("data-count"))).toEqual(["0"]);
    expect(inLabel("timeline-line-cr")).toEqual([]);
  });
});

describe("a lane with nothing to say at the line's moment is left out of the label", () => {
  // CR-C zoomed out until the view holds the hours before it: at T − 6 h no
  // role of CR-C has begun within the CR, so none has a word there; the
  // orchestrator, open since T − 2 d, is at work and is named.
  test("far out before the CR, the label names the orchestrator at work and no role without a word, and says no dash", async () => {
    await open();
    for (let i = 0; i < 6 && all("timeline-view")[0]!.getAttribute("data-since") !== null && Number(all("timeline-view")[0]!.getAttribute("data-since")) > T - 8 * 60 * MINUTE; i++) {
      await actThenSettle(() => zoomButton("out").click());
    }
    const moment = T - 6 * 60 * MINUTE;
    await hover(moment);
    expect(theTime()).toContain(clockIn(moment));
    expect(named(), "only the lanes with something to say").toEqual([ORCH_LANE]);
    for (const item of inLabel("timeline-line-lane")) expect(says(item), "no lane says a dash").not.toMatch(/—/);
    expect(says(lineLabel())).not.toContain("—");
    expect(notNamed(), "none left out is counted as more").toBe(0);
  });
});
