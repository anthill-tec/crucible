// The Timeline reads the stretch it shows and a little either side, once, and
// keeps what it has read: coming back over a stretch reads nothing. No read
// asks for more than 31 days, and no two ask for the same time. A late answer
// never lands on a stretch it wasn't asked for. A failed stretch says so in its
// place and can be asked for again. Nothing is read while the tab isn't on
// show. At a seam of two stretches a thing is drawn once and whole.
//
// The parts read here are in tests/helpers/timeline-tab-board.ts's header.
// Drives the REAL public/app.js under happy-dom through the shared mount and a
// fixture fetch answering the timeline's reads as the board does. A late
// answer is held open by hand; the clock is set, never slept for.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { actThenSettle, settleReads, unmountUi, waitUntil } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import {
  NOW,
  RELEASE,
  TIMELINE_PATH,
  WORKSPACE_PATH,
  all,
  bandTab,
  choose,
  chooseNow,
  covers,
  defaultBoard,
  frame,
  json,
  mark,
  marks,
  mountTimeline,
  numberAttr,
  overlapping,
  showTab,
  stretchReads,
  timelinePane,
  timelinePaneCount,
  timelineReadCount,
  view,
  type Stretch,
  type TimelineBoard,
} from "../helpers/timeline-tab-board";
import { DAY, MINUTE, MOST, T, defaultRecords, stretchAsked } from "../helpers/timeline-tab-records";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

const contains = (s: Stretch, at: number): boolean => s.since <= at && at < s.until;

describe("nothing is read while the Timeline isn't on show", () => {
  test("the workspace opened on another tab offers the Timeline yet reads none of it, not even when the board says something changed", async () => {
    await mountTimeline(defaultBoard(), WORKSPACE_PATH);
    expect(bandTab("Timeline").classList.contains("on"), "the Timeline is offered, not shown").toBe(false);
    expect(timelinePaneCount()).toBe(0);
    await frame("events");
    await frame("sessions");
    await frame("plans");

    expect(timelineReadCount(), "a tab nobody opened is never read").toBe(0);
  });

  test("once the Timeline is left for Runs, nothing more of it is read", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    expect(stretchReads().length, "the Timeline read its stretch while shown").toBeGreaterThan(0);
    const before = timelineReadCount();

    await showTab("Runs");
    await frame("events");
    await frame("sessions");
    expect(timelineReadCount(), "no read for a tab no longer shown").toBe(before);
  });
});

describe("the view reads the stretch it shows and a little either side, once", () => {
  test("opening reads what the view shows, no read longer than 31 days, none twice, and none far beyond the view", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    const shown = view();
    const span = shown.until - shown.since;
    const reads = stretchReads();
    expect(reads.length).toBeGreaterThan(0);
    expect(covers(reads, shown.since, shown.until), "the reads cover the stretch shown").toBe(true);
    expect(overlapping(reads), "no time is read twice").toEqual([]);
    for (const s of reads) {
      expect(s.until - s.since, "no read asks for more than 31 days").toBeLessThanOrEqual(MOST);
      expect(s.since, "a read reaches no further back than a view's width").toBeGreaterThanOrEqual(shown.since - span);
      expect(s.until, "a read reaches no further on than a view's width").toBeLessThanOrEqual(shown.until + span);
    }
  });

  test("the view fitted to another CR reads that CR's stretch, and coming back to the first reads nothing", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    const opened = stretchReads().length;

    await choose("cr", "CR-B");
    const atB = stretchReads();
    expect(atB.length, "CR-B's stretch, not yet read, is read").toBeGreaterThan(opened);
    const shownB = view();
    expect(covers(atB, shownB.since, shownB.until)).toBe(true);
    expect(overlapping(atB), "no time is read twice").toEqual([]);

    await choose("cr", "CR-C");
    expect(stretchReads(), "the stretch read already is kept, and read no more").toEqual(atB);
  });

  test("the view fitted to the whole release reads only the time it has not read yet", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    await choose("cr", "CR-B");
    await choose("release", RELEASE);

    const reads = stretchReads();
    const shown = view();
    expect(covers(reads, shown.since, shown.until), "the reads cover the release shown").toBe(true);
    expect(overlapping(reads), "no time is read twice across the three views").toEqual([]);
    for (const s of reads) expect(s.until - s.since).toBeLessThanOrEqual(MOST);
  });
});

describe("a late answer never lands on a stretch it wasn't asked for", () => {
  test("CR-C's stretch answered after the view moved to CR-B leaves CR-B's marks whole and every mark at its own time", async () => {
    const held: Array<() => void> = [];
    const board: TimelineBoard = {
      ...defaultBoard(),
      stretch: (url, answer) => {
        const asked = stretchAsked(url);
        if (contains(asked, T + 12 * MINUTE) || contains(asked, T + 60 * MINUTE)) {
          return new Promise<Response>((resolve) => {
            held.push(() => resolve(answer()));
          });
        }
        return answer();
      },
    };
    await mountTimeline(board, WORKSPACE_PATH);

    bandTab("Timeline").click();
    await waitUntil(() => held.length > 0, "the Timeline reads CR-C's stretch");
    await waitUntil(() => timelinePaneCount() === 1, "the Timeline is shown");
    await chooseNow("cr", "CR-B");
    await waitUntil(() => marks("timeline-session", "data-session-id", "s-b-green").length === 1, "CR-B's session is drawn");
    await waitUntil(() => marks("timeline-run", "data-run-id", "r-b-1").length === 1, "CR-B's run is drawn");

    for (const release of held) release();
    await settleReads();

    const records = defaultRecords();
    const bSession = mark("timeline-session", "data-session-id", "s-b-green");
    expect(numberAttr(bSession, "data-start")).toBe(T - DAY + 5 * MINUTE);
    expect(numberAttr(bSession, "data-end")).toBe(T - DAY + 80 * MINUTE);
    expect(numberAttr(mark("timeline-run", "data-run-id", "r-b-1"), "data-at")).toBe(T - DAY + 20 * MINUTE);
    expect(view().until, "the view stays on CR-B").toBeLessThan(T);
    for (const run of all("timeline-run")) {
      const id = run.getAttribute("data-run-id");
      const record = records.runs.find((r) => r.id === id);
      expect(record, `the drawn run ${id} is a record of the board`).toBeDefined();
      expect(numberAttr(run, "data-at"), `run ${id} is drawn at its own time`).toBe(record!.at);
    }
    for (const session of all("timeline-session")) {
      const id = session.getAttribute("data-session-id");
      expect(marks("timeline-session", "data-session-id", id ?? "").length, `session ${id} is drawn once`).toBe(1);
      const record = records.sessions.find((s) => s.id === id);
      expect(numberAttr(session, "data-start"), `session ${id} starts at its own time`).toBe(record!.startedAt);
    }
  });
});

describe("a failed stretch says so in its place and can be asked for again", () => {
  test("the stretch whose read failed says so, with its own bounds, and draws none of its marks", async () => {
    let failed: Stretch | null = null;
    const board: TimelineBoard = {
      ...defaultBoard(),
      stretch: (url, answer) => {
        const asked = stretchAsked(url);
        if (failed === null && contains(asked, T + 12 * MINUTE)) {
          failed = asked;
          return json(500, { ok: false, error: "the board failed the read" });
        }
        return answer();
      },
    };
    await mountTimeline(board, TIMELINE_PATH);

    expect(failed, "the stretch holding CR-C's first run was read").not.toBeNull();
    const errors = all("timeline-stretch-error", timelinePane());
    expect(errors, "the failed stretch says so, once").toHaveLength(1);
    expect(numberAttr(errors[0]!, "data-since")).toBe(failed!.since);
    expect(numberAttr(errors[0]!, "data-until")).toBe(failed!.until);
    expect(all("timeline-retry", errors[0]!), "the failed stretch can be asked for again").toHaveLength(1);
    expect(marks("timeline-run", "data-run-id", "r-red-1"), "nothing of the failed stretch is drawn").toHaveLength(0);
    expect(bandTab("Timeline").classList.contains("on"), "the rest of the page stays").toBe(true);
  });

  test("asking again reads that same stretch, and its marks are drawn in place of the failure", async () => {
    let failed: Stretch | null = null;
    const board: TimelineBoard = {
      ...defaultBoard(),
      stretch: (url, answer) => {
        const asked = stretchAsked(url);
        if (failed === null && contains(asked, T + 12 * MINUTE)) {
          failed = asked;
          return json(500, { ok: false, error: "the board failed the read" });
        }
        return answer();
      },
    };
    await mountTimeline(board, TIMELINE_PATH);
    const before = stretchReads().length;
    const retry = all("timeline-retry", timelinePane());
    expect(retry).toHaveLength(1);

    await actThenSettle(() => retry[0]!.click());

    const after = stretchReads();
    expect(after.slice(before), "asking again reads exactly the failed stretch").toEqual([failed!]);
    expect(all("timeline-stretch-error")).toHaveLength(0);
    expect(numberAttr(mark("timeline-run", "data-run-id", "r-red-1"), "data-at")).toBe(T + 12 * MINUTE);
  });
});

describe("at a seam of two stretches a thing is drawn once and whole", () => {
  test("a session running across every stretch read is drawn once, from its own start, and every run once", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    await choose("cr", "CR-B");
    await choose("release", RELEASE);
    const reads = stretchReads();
    expect(reads.length, "the release is read in more than one stretch").toBeGreaterThan(1);

    const orch = mark("timeline-session", "data-session-id", "s-orch");
    expect(numberAttr(orch, "data-start"), "drawn whole, from its own start").toBe(T - 2 * DAY);
    expect(numberAttr(orch, "data-end"), "still running: no end").toBeNull();
    const shown = view();
    const records = defaultRecords();
    for (const session of records.sessions.filter((s) => s.startedAt < shown.until && (s.endedAt ?? NOW) > shown.since)) {
      expect(marks("timeline-session", "data-session-id", session.id), `session ${session.id} is drawn once`).toHaveLength(1);
    }
    for (const run of records.runs.filter((r) => r.at >= shown.since && r.at < shown.until)) {
      expect(marks("timeline-run", "data-run-id", run.id), `run ${run.id} is drawn once`).toHaveLength(1);
    }
    for (const cycle of records.cycles.filter((c) => c.startedAt < shown.until && (c.endedAt ?? NOW) > shown.since)) {
      expect(marks("timeline-cycle", "data-cycle-id", String(cycle.cycleId)), `cycle ${cycle.cycleId} is drawn once`).toHaveLength(1);
    }
  });
});
