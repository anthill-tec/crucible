// Far out, a CR none of whose work is a session (built before sessions were
// kept) is drawn as its neighbours are: one shape for each role that ran
// something for it, from that role's first run to its last one's end, its runs
// and failures counted, its spend unknown, drawn as an unknown spend is. No
// run, cycle mark or state of it is drawn by itself there. A CR with sessions
// of some roles and only runs of others: the same, role by role. A shape
// carries its states' sum in its card (a count for each state), not their
// marks. Zoomed in to such a CR, its runs and cycles are drawn as close in
// they always are. A lane stands only while something of it is on show, or a
// session of it in the scope fitted, in view or not; lane words alone keep
// none up. A lane that stands only for records without a session says *cost
// unknown*, never *no session shown*.
//
// The release is tests/helpers/timeline-far-release.ts's, with CR-T (no
// session at all) and CR-U (a coder's session, a reviewer's runs alone). The
// page is the real one under happy-dom; the contract is
// tests/helpers/timeline-tab-board.ts's header.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { actThenSettle, unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import {
  NOW,
  RELEASE,
  TIMELINE_PATH,
  all,
  choose,
  chosenKind,
  crNames,
  isDisabled,
  laneHolding,
  laneLabel,
  mountTimeline,
  numberAttr,
  squash,
  stripPart,
  timelinePane,
  view,
  zoomButton,
  type QueueRow,
  type TimelineBoard,
} from "../helpers/timeline-tab-board";
import { HOUR, MINUTE, ORCH_LANE } from "../helpers/timeline-tab-records";
import { LANE_MARKS } from "../helpers/timeline-tab-marks";
import {
  FAR_QUEUE_WITH_RUNS_ONLY,
  T_0,
  U_0,
  crTRuns,
  crURuns,
  farExtentsWithRunsOnly,
  farRecordsWithRunsOnly,
} from "../helpers/timeline-far-release";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

function board(): TimelineBoard {
  const queue: QueueRow[] = FAR_QUEUE_WITH_RUNS_ONLY.map(([cr, wave], i) => ({
    cr,
    title: `the ${cr} work`,
    wave,
    dependsOn: [],
    status: "COMPLETED",
    seq: 10 * (i + 1),
    release: RELEASE,
    points: 3,
  }));
  return { records: farRecordsWithRunsOnly(), extents: farExtentsWithRunsOnly(), queue };
}

async function openTheRelease(): Promise<void> {
  await mountTimeline(board(), TIMELINE_PATH);
  await choose("release", RELEASE);
  expect(chosenKind()).toBe("release");
}

function shapesOf(cr: string): string[] {
  return all("timeline-cr-work", timelinePane())
    .filter((w) => w.getAttribute("data-cr") === cr)
    .map((w) => laneHolding(w) ?? "across")
    .sort();
}

function shapeOf(lane: string, cr: string): HTMLElement {
  const found = all("timeline-cr-work", timelinePane()).filter((w) => laneHolding(w) === lane && w.getAttribute("data-cr") === cr);
  expect(found, `${lane}'s work on ${cr} is one shape`).toHaveLength(1);
  return found[0]!;
}

/** What a shape says of itself: its span, its runs, its failed (null when none is said) and its costs. */
function shapeSays(shape: HTMLElement) {
  const count = (testid: string): number | null => {
    const found = all(testid, shape);
    return found.length === 0 ? null : numberAttr(found[0]!, "data-count");
  };
  return {
    start: numberAttr(shape, "data-start"),
    end: numberAttr(shape, "data-end"),
    runs: count("timeline-cr-work-runs"),
    failed: count("timeline-cr-work-failed"),
    costs: all("timeline-cr-work-cost", shape).length,
  };
}

function runsDrawn(ids: string[]): string[] {
  return all("timeline-run", timelinePane())
    .map((r) => r.getAttribute("data-run-id") ?? "")
    .filter((id) => ids.includes(id))
    .sort();
}

function cyclesDrawn(ids: number[]): number[] {
  return all("timeline-cycle", timelinePane())
    .map((c) => numberAttr(c, "data-cycle-id") ?? -1)
    .filter((id) => ids.includes(id))
    .sort((a, b) => a - b);
}

/** The lanes drawn, by id. */
function lanesDrawn(): string[] {
  return all("timeline-lane", timelinePane())
    .map((l) => l.getAttribute("data-lane") ?? "")
    .sort();
}

/** What a lane holds on show: its marks and its shapes. */
function heldOn(lane: string): number {
  const el = all("timeline-lane", timelinePane()).find((l) => l.getAttribute("data-lane") === lane);
  if (el === undefined) return 0;
  return [...LANE_MARKS, "timeline-cr-work"].reduce((n, testid) => n + el.querySelectorAll(`[data-testid="${testid}"]`).length, 0);
}

describe("far out, a CR without sessions is drawn by its extent like its neighbours", () => {
  test("seen whole, CR-T, which no session worked, is one shape on the coder's lane and one on the reviewer's, each from its first run to its last, and is named above them", async () => {
    await openTheRelease();
    expect(shapesOf("CR-T"), "one shape for each role that ran something for it").toEqual(["role:CODER", "role:REVIEWER"]);
    expect(shapeSays(shapeOf("role:CODER", "CR-T")), "the coder's: its three runs over two hours, one failed, no cost known").toEqual({
      start: T_0,
      end: T_0 + 2 * HOUR,
      runs: 3,
      failed: 1,
      costs: 0,
    });
    expect(shapeSays(shapeOf("role:REVIEWER", "CR-T")), "the reviewer's: its one run, none failed, no cost known").toEqual({
      start: T_0 + 3 * HOUR,
      end: T_0 + 3 * HOUR,
      runs: 1,
      failed: null,
      costs: 0,
    });
    expect(crNames().filter((n) => n === "CR-T"), "CR-T is named above its work, once").toEqual(["CR-T"]);
  });

  test("a shape no session priced says its cost is unknown, as an unknown spend is drawn", async () => {
    await openTheRelease();
    for (const lane of ["role:CODER", "role:REVIEWER"]) {
      const shape = shapeOf(lane, "CR-T");
      expect(shape.getAttribute("aria-label") ?? "", `${lane}'s card`).toContain("cost unknown");
      expect(shape.classList.contains("app-tl-cr-work-unknown"), `${lane}'s shape is drawn as an unknown spend`).toBe(true);
    }
  });

  test("a shape of runs alone says cost unknown in its words beneath it too, as an unpriced session's shape does, not only in its card", async () => {
    await openTheRelease();
    for (const [lane, cr] of [
      ["role:CODER", "CR-T"],
      ["role:REVIEWER", "CR-T"],
      ["role:REVIEWER", "CR-U"],
    ] as const) {
      const shape = shapeOf(lane, cr);
      expect(squash(shape), `${lane}'s work on ${cr}, in its words`).toContain("cost unknown");
    }
    expect(squash(shapeOf("role:CODER", "CR-U")), "a shape whose cost is known says no cost unknown").not.toContain("cost unknown");
  });

  test("seen whole, none of CR-T's runs and none of its cycles is drawn by itself", async () => {
    await openTheRelease();
    expect(runsDrawn(crTRuns().map((r) => r.id)), "its runs stand in its shapes").toEqual([]);
    expect(cyclesDrawn([2501, 2502]), "nor are its cycles named").toEqual([]);
  });

  test("seen whole, CR-U's coder is one shape by its session, and its reviewer, which ran only, one shape by its runs; none of its runs is drawn by itself", async () => {
    await openTheRelease();
    expect(shapesOf("CR-U")).toEqual(["role:CODER", "role:REVIEWER"]);
    expect(shapeSays(shapeOf("role:CODER", "CR-U")), "the coder's: its session's two hours, its two runs, its cost").toEqual({
      start: U_0,
      end: U_0 + 2 * HOUR,
      runs: 2,
      failed: null,
      costs: 1,
    });
    expect(shapeSays(shapeOf("role:REVIEWER", "CR-U")), "the reviewer's: from its first run to its last, one failed, no cost known").toEqual({
      start: U_0 + 3 * HOUR,
      end: U_0 + 4 * HOUR,
      runs: 2,
      failed: 1,
      costs: 0,
    });
    expect(runsDrawn(crURuns().map((r) => r.id))).toEqual([]);
  });

  test("seen whole, CR-U's coder's states are summed in its shape's card, a count for each, and no state's mark is drawn", async () => {
    await openTheRelease();
    expect(all("timeline-state", timelinePane()), "far out, no state's mark").toHaveLength(0);
    const coder = shapeOf("role:CODER", "CR-U").getAttribute("aria-label") ?? "";
    expect(coder, "blocked twice").toContain("2 blocked");
    expect(coder, "working again once").toContain("1 working");
    const reviewer = shapeOf("role:REVIEWER", "CR-U").getAttribute("aria-label") ?? "";
    expect(reviewer, "the reviewer had no state: none named").not.toContain("blocked");
    expect(reviewer).not.toContain("working");
  });
});

describe("zoomed in to a CR without sessions", () => {
  test("its runs and its cycles are drawn as close in they always are, and no shape stands for them (already so)", async () => {
    await openTheRelease();
    await choose("cr", "CR-T");
    expect(shapesOf("CR-T"), "close in, no shape").toEqual([]);
    expect(runsDrawn(crTRuns().map((r) => r.id)), "each of its runs").toEqual(crTRuns().map((r) => r.id).sort());
    expect(cyclesDrawn([2501, 2502]), "each of its cycles").toEqual([2501, 2502]);
  });

  test("the lanes with something of theirs on show stand, with the orchestrator's open session; the planner's, with nothing of CR-T on show and no session in it, stands not", async () => {
    await openTheRelease();
    await choose("cr", "CR-T");
    expect(lanesDrawn(), "the orchestrator, at work throughout, and the two roles that ran for CR-T").toEqual(
      [ORCH_LANE, "role:CODER", "role:REVIEWER"].sort(),
    );
    for (const lane of lanesDrawn()) expect(heldOn(lane), `${lane} holds something on show`).toBeGreaterThan(0);
  });

  test("a lane that stands only for runs, no session of it in CR-T, says cost unknown as a lane of unknown cost does, never no session shown", async () => {
    await openTheRelease();
    await choose("cr", "CR-T");
    for (const lane of ["role:CODER", "role:REVIEWER"]) {
      const said = squash(laneLabel(lane));
      expect(said, `${lane}'s label`).not.toContain("no session shown");
      expect(said, `${lane}'s label`).toContain("cost unknown");
    }
  });
});

describe("a lane with a session in the CR fitted stands however the view moves (already so)", () => {
  test("from CR-P fitted, zoomed in to five minutes and scrolled along, the planner's, the coder's and the reviewer's lanes all stand throughout", async () => {
    await openTheRelease();
    await choose("cr", "CR-P");
    const ofCrP = ["role:CODER", "role:PLANNER", "role:REVIEWER"];
    const roleLanes = (): string[] => lanesDrawn().filter((l) => l.startsWith("role:"));
    expect(roleLanes(), "fitted: the roles with a session in CR-P").toEqual(ofCrP);

    for (let i = 0; i < 40 && !isDisabled(zoomButton("in")); i++) await actThenSettle(() => zoomButton("in").click());
    expect(view().until - view().since, "five minutes").toBe(5 * MINUTE);
    expect(roleLanes(), "at five minutes").toEqual(ofCrP);
    for (let i = 0; i < 6; i++) {
      await actThenSettle(() => stripPart("timeline-strip-on").click());
      expect(roleLanes(), `scrolled along ${String(i + 1)} times`).toEqual(ofCrP);
    }
  });
});
