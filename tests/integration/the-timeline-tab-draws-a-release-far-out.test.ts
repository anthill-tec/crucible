// Far out, the Timeline draws each role's work on a CR as one shape (storyboard
// F45, points 8 and 20): where a role's sessions on a CR can't be told apart,
// that role's work on that CR is one rising shape, with its cost, its runs and
// how many failed in words beneath it, no failed line when none did. The CRs
// are named above their work, and each merge stays a line. A click on a CR's
// name fits the view to that CR. Its costs keep their kinds apart, and unknown
// ones say so. The figures are the sums of what they stand for, and nothing is
// lost or counted twice. Where a role worked two CRs at once, both are there.
// At the release's level no link of any kind is drawn, nor a switch for one
// offered.
//
// One zoom runs through it all: zooming in from the release brings fewer CRs,
// until one fills the view and parts into its sessions and runs; zooming out
// goes back the same way, to 31 days.
//
// The release is tests/helpers/timeline-far-release.ts: four CRs over 24
// days, worked by a planner, a coder and a reviewer, so no role's name is
// known to the page. The page is the real one under happy-dom; the contract is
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
  chipOf,
  chosenKind,
  crNames,
  extentReads,
  isDisabled,
  laneHolding,
  mountTimeline,
  numberAttr,
  says,
  squash,
  switches,
  timelinePane,
  view,
  zoomButton,
  type QueueRow,
  type TimelineBoard,
} from "../helpers/timeline-tab-board";
import { MOST, laneSpend, type CostWire } from "../helpers/timeline-tab-records";
import { FAR_CRS, FAR_QUEUE, farExtents, farRecords } from "../helpers/timeline-far-release";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

function farBoard(): TimelineBoard {
  const queue: QueueRow[] = FAR_QUEUE.map(([cr, wave], i) => ({
    cr,
    title: `the ${cr} work`,
    wave,
    dependsOn: [],
    status: "COMPLETED",
    seq: 10 * (i + 1),
    release: RELEASE,
    points: 3,
  }));
  return { records: farRecords(), extents: farExtents(), queue };
}

/** The release's work, by role lane and CR: what each shape stands for. */
function groups() {
  const r = farRecords();
  const out = new Map<string, { lane: string; cr: string; sessions: typeof r.sessions; runs: typeof r.runs }>();
  for (const s of r.sessions.filter((x) => x.lane.startsWith("role:"))) {
    const key = `${s.lane}|${s.cr}`;
    if (!out.has(key)) out.set(key, { lane: s.lane, cr: s.cr!, sessions: [], runs: [] });
    out.get(key)!.sessions.push(s);
  }
  for (const run of r.runs) out.get(`${run.lane}|${run.cr}`)!.runs.push(run);
  return [...out.values()];
}

/** The shapes drawn on the roles' lanes, as `lane|cr`. */
function shapesDrawn(): string[] {
  return all("timeline-cr-work", timelinePane())
    .filter((w) => (laneHolding(w) ?? "").startsWith("role:"))
    .map((w) => `${laneHolding(w)}|${w.getAttribute("data-cr")}`)
    .sort();
}

function shapeOf(lane: string, cr: string): HTMLElement {
  const found = all("timeline-cr-work", timelinePane()).filter((w) => laneHolding(w) === lane && w.getAttribute("data-cr") === cr);
  expect(found, `${lane}'s work on ${cr} is one shape`).toHaveLength(1);
  return found[0]!;
}

const notionalWord = (c: CostWire): string => (c.notional === undefined ? "unknown" : String(c.notional));

/** Each cost kind a shape says: source, billing and dollars. */
function costsSaid(shape: HTMLElement): string[] {
  return all("timeline-cr-work-cost", shape).map((c) => `${c.getAttribute("data-cost-source")}/${c.getAttribute("data-notional")}/${squash(c)}`);
}

function countOf(shape: HTMLElement, testid: string): number | null {
  const found = all(testid, shape);
  if (found.length === 0) return null;
  expect(found, `the shape says ${testid} once`).toHaveLength(1);
  return numberAttr(found[0]!, "data-count");
}

function roleSessionsDrawn(): string[] {
  return all("timeline-session", timelinePane())
    .filter((s) => (laneHolding(s) ?? "").startsWith("role:"))
    .map((s) => s.getAttribute("data-session-id") ?? "")
    .sort();
}

async function openTheRelease(): Promise<void> {
  await mountTimeline(farBoard(), TIMELINE_PATH);
  await choose("release", RELEASE);
  expect(chosenKind()).toBe("release");
}

/** The view is fitted to [first, last]: it shows the whole of it, and not much more. */
function expectFitted(first: number, last: number, what: string): void {
  const shown = view();
  expect(shown.since, `${what}: the view begins at or before its first record`).toBeLessThanOrEqual(first);
  expect(shown.until, `${what}: the view ends at or after its last record`).toBeGreaterThanOrEqual(last);
  expect(shown.until - shown.since, `${what}: not wider than twice its length`).toBeLessThanOrEqual(2 * (last - first));
}

describe("far out, each role's work on a CR is one shape", () => {
  test("seen whole, the planner's, the coder's and the reviewer's work on each CR is one shape on its lane, from its first session's start to its last one's end, with no session or run of theirs drawn", async () => {
    await openTheRelease();

    const expected = groups();
    expect(expected).toHaveLength(9);
    expect(shapesDrawn()).toEqual(expected.map((g) => `${g.lane}|${g.cr}`).sort());
    for (const g of expected) {
      const shape = shapeOf(g.lane, g.cr);
      expect(numberAttr(shape, "data-start")).toBe(Math.min(...g.sessions.map((s) => s.startedAt)));
      expect(numberAttr(shape, "data-end")).toBe(Math.max(...g.sessions.map((s) => s.endedAt!)));
    }
    expect(roleSessionsDrawn(), "a role's sessions are not drawn one by one far out").toEqual([]);
    expect(all("timeline-run", timelinePane()), "nor its runs").toHaveLength(0);
  });

  test("each shape's figures are the sums of what it stands for: each kind of cost apart, unknown costs counted, its runs and how many failed", async () => {
    await openTheRelease();

    for (const g of groups()) {
      const shape = shapeOf(g.lane, g.cr);
      const spend = laneSpend(g.sessions);
      const what = `${g.lane} on ${g.cr}`;
      expect(costsSaid(shape), `${what}: its costs, kind by kind`).toEqual(
        spend.costs.map((c) => `${c.source}/${notionalWord(c)}/$${c.usd.toFixed(2)}`),
      );
      expect(countOf(shape, "timeline-cr-work-unpriced"), `${what}: its sessions of unknown cost`).toBe(spend.unpriced === 0 ? null : spend.unpriced);
      expect(countOf(shape, "timeline-cr-work-runs"), `${what}: its runs`).toBe(g.runs.length);
      const failed = g.runs.filter((r) => r.outcome === "failed").length;
      expect(countOf(shape, "timeline-cr-work-failed"), `${what}: how many failed, no failed line when none did`).toBe(failed === 0 ? null : failed);
    }
  });

  test("the coder's two sessions on CR-P read $2.10 billed, 14 runs and 2 failed; the reviewer's say their unknown cost; CR-Q's coder says no failed", async () => {
    await openTheRelease();

    const coder = shapeOf("role:CODER", "CR-P");
    expect(costsSaid(coder)).toEqual(["board/false/$2.10"]);
    expect(says(all("timeline-cr-work-runs", coder)[0]!)).toContain("14 runs");
    expect(says(all("timeline-cr-work-failed", coder)[0]!)).toContain("2 failed");

    const reviewer = shapeOf("role:REVIEWER", "CR-P");
    expect(costsSaid(reviewer)).toEqual(["board/true/$0.75"]);
    expect(says(all("timeline-cr-work-unpriced", reviewer)[0]!)).toContain("cost unknown");

    const quiet = shapeOf("role:CODER", "CR-Q");
    expect(all("timeline-cr-work-failed", quiet)).toHaveLength(0);
    expect(says(quiet)).not.toContain("failed");

    const two = shapeOf("role:CODER", "CR-R");
    expect(costsSaid(two), "a harness's price and a billed one stay apart").toEqual(["board/false/$0.20", "harness/false/$0.30"]);
  });

  test("nothing is lost or counted twice: the shapes' runs and failures add up to the release's, and each session counts once", async () => {
    await openTheRelease();
    const r = farRecords();

    const shapes = all("timeline-cr-work", timelinePane()).filter((w) => (laneHolding(w) ?? "").startsWith("role:"));
    const runs = shapes.reduce((sum, s) => sum + (countOf(s, "timeline-cr-work-runs") ?? 0), 0);
    const failed = shapes.reduce((sum, s) => sum + (countOf(s, "timeline-cr-work-failed") ?? 0), 0);
    const unpriced = shapes.reduce((sum, s) => sum + (countOf(s, "timeline-cr-work-unpriced") ?? 0), 0);
    expect(runs).toBe(r.runs.length);
    expect(failed).toBe(r.runs.filter((x) => x.outcome === "failed").length);
    expect(unpriced).toBe(r.sessions.filter((s) => s.lane.startsWith("role:") && s.cost === undefined).length);
  });

  test("where the coder worked CR-R and CR-S at once, both its works are there, each on the coder's lane over its own time", async () => {
    await openTheRelease();

    const r = shapeOf("role:CODER", "CR-R");
    const s = shapeOf("role:CODER", "CR-S");
    expect(numberAttr(s, "data-start")!, "the two overlap in time").toBeLessThan(numberAttr(r, "data-end")!);
    expect([numberAttr(r, "data-start"), numberAttr(r, "data-end")]).toEqual([
      farRecords().sessions.find((x) => x.id === "s-r-code-1")!.startedAt,
      farRecords().sessions.find((x) => x.id === "s-r-code-2")!.endedAt!,
    ]);
  });

  test("the CRs are named above their work, across the lanes, and each merge is still drawn at its time", async () => {
    await openTheRelease();

    expect(crNames().sort()).toEqual([...FAR_CRS]);
    for (const n of all("timeline-cr-name", timelinePane())) {
      expect(laneHolding(n), `${n.getAttribute("data-cr")}'s name stands on no lane`).toBeNull();
      expect(says(n)).toContain(n.getAttribute("data-cr")!);
    }
    const merges = all("timeline-merge", timelinePane()).map((m) => [m.getAttribute("data-cr"), numberAttr(m, "data-at")]);
    expect(merges.sort()).toEqual(farRecords().merges.map((m) => [m.cr, m.at]).sort());
  });

  test("a click on a CR's name fits the view to that CR, as its chip does, and there it parts into its sessions and runs", async () => {
    await openTheRelease();
    const name = all("timeline-cr-name", timelinePane()).filter((n) => n.getAttribute("data-cr") === "CR-P");
    expect(name).toHaveLength(1);

    await actThenSettle(() => name[0]!.click());
    expect(extentReads().at(-1)).toEqual({ cr: "CR-P" });
    expect(chosenKind()).toBe("cr");
    expect(squash(chipOf("cr"))).toContain("CR-P");
    const p = farExtents()["cr:CR-P"]!;
    expectFitted(p.first, p.last, "CR-P");
    expect(roleSessionsDrawn()).toEqual(["s-p-code-1", "s-p-code-2", "s-p-plan", "s-p-rev-1", "s-p-rev-2"]);
    expect(all("timeline-run", timelinePane()).length).toBe(farRecords().runs.filter((x) => x.cr === "CR-P").length);
  });

  test("at the release's level no link of any kind is drawn, and no switch for one is offered", async () => {
    await openTheRelease();

    expect(switches().map((s) => s.getAttribute("data-switch"))).toEqual(["spend", "runs", "cycles", "events"]);
    expect(timelinePane().querySelectorAll('[data-testid^="timeline-link"]')).toHaveLength(0);
  });
});

describe("one zoom, from 31 days to the one CR and back", () => {
  test("zooming in about the release's middle brings fewer CRs, until CR-Q fills the view and parts into its sessions and runs", async () => {
    await openTheRelease();
    const q = farExtents()["cr:CR-Q"]!;
    const filled = (q.last - q.first) * 1.2;

    const named: number[] = [new Set(crNames()).size];
    expect(named[0]).toBe(4);
    for (let i = 0; i < 40 && view().until - view().since > filled && !isDisabled(zoomButton("in")); i++) {
      await actThenSettle(() => zoomButton("in").click());
      named.push(new Set(crNames()).size);
    }
    expect(view().until - view().since).toBeLessThanOrEqual(filled);
    for (let i = 1; i < named.length; i++) expect(named[i]!, `zoom ${i} brings no more CRs than the one before`).toBeLessThanOrEqual(named[i - 1]!);

    expect(roleSessionsDrawn(), "CR-Q fills the view: its sessions, one by one").toEqual(["s-q-code", "s-q-rev"]);
    expect(all("timeline-run", timelinePane()).map((r) => r.getAttribute("data-run-id")).sort()).toEqual(["r-q-code-1", "r-q-code-2", "r-q-code-3"]);
    expect(all("timeline-cr-work", timelinePane()).filter((w) => (laneHolding(w) ?? "").startsWith("role:")), "no shape stands for them").toHaveLength(0);
  });

  test("zooming out goes back the same way, to 31 days, where every CR's work is one shape again", async () => {
    await openTheRelease();
    const q = farExtents()["cr:CR-Q"]!;
    for (let i = 0; i < 40 && view().until - view().since > (q.last - q.first) * 1.2; i++) await actThenSettle(() => zoomButton("in").click());

    const named: number[] = [new Set(crNames()).size];
    for (let i = 0; i < 40 && !isDisabled(zoomButton("out")); i++) {
      await actThenSettle(() => zoomButton("out").click());
      named.push(new Set(crNames()).size);
    }
    for (let i = 1; i < named.length; i++) expect(named[i]!, `zoom out ${i} loses no CR`).toBeGreaterThanOrEqual(named[i - 1]!);
    expect(view().until - view().since).toBe(MOST);
    expect(crNames().sort()).toEqual([...FAR_CRS]);
    expect(shapesDrawn()).toEqual(groups().map((g) => `${g.lane}|${g.cr}`).sort());
    expect(roleSessionsDrawn()).toEqual([]);
  });
});
