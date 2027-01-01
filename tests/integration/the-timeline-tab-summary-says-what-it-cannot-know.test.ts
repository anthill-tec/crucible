// The Timeline's summary says what it cannot know. A CR of which no session
// is on record says *actors unknown · cost unknown*, never *0 actors*. A
// scope with CRs of both kinds counts those it knows, and adds how many CRs
// are without sessions: *2 CRs without sessions*.
//
// The release is tests/helpers/timeline-far-release.ts's, with CR-T (no
// session at all, built before sessions were kept) and CR-U; wave 12 gets a
// second CR of runs alone, CR-V, a day after CR-T. The page is the real one
// under happy-dom; the contract is tests/helpers/timeline-tab-board.ts's
// header.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import { NOW, RELEASE, TIMELINE_PATH, all, choose, mountTimeline, squash, timelinePane, view, type QueueRow, type TimelineBoard } from "../helpers/timeline-tab-board";
import { DAY, HOUR, type RunRec } from "../helpers/timeline-tab-records";
import { FAR_QUEUE_WITH_RUNS_ONLY, T_0, farExtentsWithRunsOnly, farRecordsWithRunsOnly } from "../helpers/timeline-far-release";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

/** CR-V's first run: a day after CR-T's. */
const V_0 = T_0 + DAY;

const vRun = (id: string, role: string, at: number, outcome: RunRec["outcome"] = "passed"): RunRec => ({
  id,
  agentId: `${role.toLowerCase()}-cr-v`,
  kind: "test",
  at,
  outcome,
  lane: `role:${role}`,
  cr: "CR-V",
  cycleId: 2701,
});

function board(): TimelineBoard {
  const rows: Array<readonly [string, string]> = [...FAR_QUEUE_WITH_RUNS_ONLY, ["CR-V", "12"]];
  const queue: QueueRow[] = rows.map(([cr, wave], i) => ({ cr, title: `the ${cr} work`, wave, dependsOn: [], status: "COMPLETED", seq: 10 * (i + 1), release: RELEASE, points: 3 }));
  const records = farRecordsWithRunsOnly();
  records.runs = [...records.runs, vRun("r-v-code-1", "CODER", V_0), vRun("r-v-code-2", "CODER", V_0 + HOUR, "failed"), vRun("r-v-rev-1", "REVIEWER", V_0 + 2 * HOUR)].sort((a, b) => a.at - b.at);
  const extents = farExtentsWithRunsOnly();
  extents["cr:CR-V"] = { first: V_0, last: V_0 + 2 * HOUR };
  extents["release:1.1.0/wave:12"] = { first: extents["release:1.1.0/wave:12"]!.first, last: V_0 + 2 * HOUR };
  return { records, extents, queue };
}

function summary(): HTMLElement {
  const found = all("timeline-summary", timelinePane());
  expect(found, "the Timeline shows one summary").toHaveLength(1);
  return found[0]!;
}

describe("the summary says what it cannot know", () => {
  test("a CR of which no session is on record, nor any other session about it, says actors unknown · cost unknown, and never 0 actors", async () => {
    // As CR-CRU-332 was: built before sessions were kept, so no session at
    // all about its time, the orchestrator's none included.
    const b = board();
    b.records.sessions = b.records.sessions.filter((s) => s.role !== "ORCHESTRATOR");
    await mountTimeline(b, TIMELINE_PATH);
    await choose("cr", "CR-T");
    const shown = view();
    expect(
      b.records.sessions.filter((s) => s.startedAt < shown.until && (s.endedAt ?? NOW) > shown.since),
      "no session on show",
    ).toEqual([]);
    const says = squash(summary());
    expect(says, "actors and cost unknown, in those words").toContain("actors unknown · cost unknown");
    expect(says, "never a count of none").not.toMatch(/\b0 actors?\b/);
    expect(says, "and no count of CRs without sessions for a CR").not.toContain("without sessions");
  });

  test("a wave with CRs of both kinds counts the actors it knows and adds 2 CRs without sessions", async () => {
    const b = board();
    await mountTimeline(b, TIMELINE_PATH);
    await choose("wave", "12");
    const shown = view();
    const onShow = b.records.sessions.filter((s) => s.startedAt < shown.until && (s.endedAt ?? NOW) > shown.since);
    const actors = new Set(onShow.map((s) => s.agentId)).size;
    expect(actors, "the wave's sessions on show have actors").toBeGreaterThan(0);

    const says = squash(summary());
    expect(says, "the actors it knows, counted").toMatch(new RegExp(`\\b${actors} actors\\b`));
    expect(says, "and the two CRs without sessions").toContain("2 CRs without sessions");
    expect(says, "the actors are known in part: not unknown").not.toContain("actors unknown");
  });
});
