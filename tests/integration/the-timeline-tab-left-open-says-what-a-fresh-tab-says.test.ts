// A Timeline tab left open says at each moment what a tab opened fresh then
// says: its view and fit, its summary, each lane's label, marks and words,
// and the line's label.
//
// When an agent's time to be lost comes, the page asks the board before it
// ends anything: one read of the stretch about now, and one of the fitted
// scope's extent, for all whose time passes at about that moment. The board's
// answer decides: an agent still at work, whose repeated reports the page
// never heard of (a repeat moves nothing, so the board sends no frame), stays
// running, and its time begins anew from the last sign of life the board
// gave. Nobody near a threshold: nothing is read. A read that fails ends
// nobody, and is asked again no sooner than five seconds later. A hidden tab
// asks when it is shown again.
//
// A fitted scope stays fitted: where its records no longer reach now, the
// view stands at the extent as a fresh tab's does, and doesn't follow now;
// where an open session keeps it reaching now, it follows, fitted.
//
// The page is the real one under happy-dom, its timeline's reads answered by a
// real board in process (tests/helpers/timeline-open-tab.ts sets the scene).
// Both tabs are at `?cr=CR-A`. The orchestrator's session is open on no CR,
// so CR-A's records are its agents' alone.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import { clock, stopTimelineBoards } from "../helpers/timeline-board";
import { releaseHeldIntervals, tick } from "../helpers/timeline-lost-agent";
import {
  Known,
  SECOND,
  agent,
  expectReadsOnlyAtThresholds,
  firstWorking,
  fitOf,
  m,
  markOf,
  openAt,
  openScene,
  readsNow,
  readsSince,
  reportsAndFrames,
  runTo,
  setHidden,
  tabState,
  type OpenScene,
  type TabState,
  type TickRecord,
} from "../helpers/timeline-open-tab";

afterEach(async () => {
  releaseHeldIntervals();
  await unmountUi();
  restoreEventSource();
  stopTimelineBoards();
  setSystemTime();
});

const minutes = (at: number): string => `m${((at - m(0)) / 60_000).toFixed(0)}`;

/** A fresh tab at `at`, the open one's state against it; answers the fresh one's. */
async function expectSameAsAFreshTab(s: OpenScene, at: number, openTab: TabState): Promise<TabState> {
  await openAt(s, at);
  const fresh = tabState();
  expect(openTab.view, `at ${minutes(at)}: the open tab's view is the fresh tab's`).toEqual(fresh.view);
  expect(openTab.fitLit, `at ${minutes(at)}: fit lit as on the fresh tab`).toBe(fresh.fitLit);
  expect(openTab.summary, `at ${minutes(at)}: the summary is the fresh tab's`).toEqual(fresh.summary);
  expect(openTab.lanes, `at ${minutes(at)}: every lane's label, marks and words are the fresh tab's`).toEqual(fresh.lanes);
  expect(openTab.line, `at ${minutes(at)}: the line's label is the fresh tab's`).toEqual(fresh.line);
  return fresh;
}

/** The reviewer alone on CR-A: started at m5, last heard at m12; its time to be lost comes at m22. */
const reviewerAlone = (name: string) => openScene(name, [{ id: "verify-1", role: "VERIFY", startedAt: m(5), reports: [m(12)] }]);

/** Open at m20, following now; `known` holds what that first read told the page. */
async function openAtM20(s: OpenScene): Promise<Known> {
  await openAt(s, m(20));
  const known = new Known(s);
  known.readAt(m(20));
  return known;
}

const dueTicks = (ticks: TickRecord[]): string[] => ticks.filter((t) => t.due.length > 0).map((t) => `${minutes(t.at)} ${t.due.join(",")}`);

// The last agent of the scope is lost: nothing of CR-A reaches now after it.
describe("a tab left open on a scope whose last agent at work is lost", () => {
  for (const at of [m(21), m(22), m(25), m(40), m(80)]) {
    test(`at ${minutes(at)} it says what a tab opened fresh then says, having read the board once at the loss and at no other tick`, async () => {
      const s = await reviewerAlone(`timeline-open-last-lost-${minutes(at)}`);
      const known = await openAtM20(s);
      const verify = agent(s, "verify-1").session;
      expect(markOf(verify), "silent eight minutes at the read, the reviewer is at work").toEqual({ state: "running", end: null });

      const ticks = await runTo(s, known, m(20), at);
      expectReadsOnlyAtThresholds(ticks);
      expect(dueTicks(ticks), "its time to be lost comes once, at m22").toEqual(at >= m(22) ? ["m22 verify-1"] : []);
      const openTab = tabState();

      const fresh = await expectSameAsAFreshTab(s, at, openTab);
      if (at < m(22)) {
        expect(markOf(verify), "the fresh tab: at work").toEqual({ state: "running", end: null });
        expect(fresh.view, "the fresh tab fits CR-A from m5 to now").toEqual(fitOf(m(5), at));
      } else {
        expect(markOf(verify), "the fresh tab ends it at its last report").toEqual({ state: "abandoned", end: String(m(12)) });
        expect(fresh.view, "the fresh tab fits CR-A, m5..m12, and not up to now").toEqual(fitOf(m(5), m(12)));
      }
      expect(fresh.fitLit, "and lit as fitted").toBe("true");
    });
  }
});

// The reviewer is lost at m22; the coder on CR-A goes on saying it works every
// 15 s, which the board sends no frame for: CR-A reaches now with it.
describe("a tab left open on a scope where one agent is lost while another works", () => {
  for (const at of [m(23), m(35)]) {
    test(`at ${minutes(at)} it says what a tab opened fresh then says, following now, the worker at work and the lost one ended at its last report`, async () => {
      const s = await openScene(`timeline-open-one-of-two-${minutes(at)}`, [
        { id: "verify-1", role: "VERIFY", startedAt: m(5), reports: [m(12)] },
        { id: "red-1", role: "RED", startedAt: m(8), reports: [m(9)], repeats: true },
      ]);
      await firstWorking(s, m(19) + 37 * SECOND);
      const known = await openAtM20(s);

      const ticks = await runTo(s, known, m(20), at);
      expectReadsOnlyAtThresholds(ticks);
      expect(dueTicks(ticks), "the reviewer's time comes at m22; the coder's at m31:52, ten minutes after the sign of life the read at m22 gave").toEqual(
        at >= m(30) ? ["m22 verify-1", "m32 red-1"] : ["m22 verify-1"],
      );
      const red = agent(s, "red-1").session;
      expect(markOf(red), "the open tab: the coder, heard by the board all along, at work").toEqual({ state: "running", end: null });
      const openTab = tabState();

      const fresh = await expectSameAsAFreshTab(s, at, openTab);
      expect(markOf(agent(s, "verify-1").session), "the fresh tab ends the reviewer at its last report").toEqual({ state: "abandoned", end: String(m(12)) });
      expect(markOf(red), "the fresh tab: the coder at work").toEqual({ state: "running", end: null });
      expect(fresh.view, "the fresh tab fits CR-A from m5 to now").toEqual(fitOf(m(5), at));
    });
  }
});

// Lost at m22, the reviewer reports again at m25 (a moved cost: the board
// sends a frame), then is silent: its time comes again at m35.
describe("a tab left open on a scope whose agent is lost and comes back", () => {
  for (const at of [m(26), m(40)]) {
    test(`at ${minutes(at)} it says what a tab opened fresh then says`, async () => {
      const s = await reviewerAlone(`timeline-open-lost-back-${minutes(at)}`);
      const known = await openAtM20(s);
      const before = await runTo(s, known, m(20), m(24));
      expectReadsOnlyAtThresholds(before);
      await reportsAndFrames(s, "verify-1", m(25));
      known.readAt(m(25));

      const ticks = await runTo(s, known, m(25), at);
      expectReadsOnlyAtThresholds(ticks);
      expect(dueTicks(ticks), "its time comes again at m35").toEqual(at >= m(35) ? ["m35 verify-1"] : []);
      const openTab = tabState();

      const fresh = await expectSameAsAFreshTab(s, at, openTab);
      const verify = agent(s, "verify-1").session;
      if (at < m(35)) {
        expect(markOf(verify), "the fresh tab: back at work").toEqual({ state: "running", end: null });
        expect(fresh.view, "the fresh tab fits CR-A from m5 to now").toEqual(fitOf(m(5), at));
      } else {
        expect(markOf(verify), "the fresh tab ends it at its second report").toEqual({ state: "abandoned", end: String(m(25)) });
        expect(fresh.view, "the fresh tab fits CR-A, m5..m25").toEqual(fitOf(m(5), m(25)));
      }
    });
  }
});

describe("a tab left open while an agent repeats the same state every 15 s for an hour, with no frame", () => {
  test("the agent stays running at every tick, the board read once at each moment its time would have come, and at m80 the tab says what a fresh tab says", async () => {
    const s = await openScene("timeline-open-repeats-an-hour", [{ id: "verify-1", role: "VERIFY", startedAt: m(5), reports: [m(12)], repeats: true }]);
    await firstWorking(s, m(19) + 37 * SECOND);
    const known = await openAtM20(s);
    const verify = agent(s, "verify-1").session;

    const drawn: string[] = [];
    const ticks = await runTo(s, known, m(20), m(80), (at) => {
      const mark = markOf(verify);
      if (mark?.state !== "running") drawn.push(`${minutes(at)}: ${JSON.stringify(mark)}`);
    });
    expect(drawn, "at every tick of the hour the agent is drawn running").toEqual([]);
    expectReadsOnlyAtThresholds(ticks);
    const due = ticks.filter((t) => t.due.length > 0);
    // Each read gives a sign of life at most 15 s old: the next time comes
    // nine and three-quarter minutes later at the soonest.
    expect(due.length, "an hour: six moments its time would have come, seven at most").toBeGreaterThanOrEqual(5);
    expect(due.length).toBeLessThanOrEqual(7);
    const openTab = tabState();

    const fresh = await expectSameAsAFreshTab(s, m(80), openTab);
    expect(markOf(verify), "the fresh tab: at work").toEqual({ state: "running", end: null });
    expect(fresh.view, "the fresh tab fits CR-A from m5 to now").toEqual(fitOf(m(5), m(80)));
  }, 120_000);
});

describe("a tab left open when two agents' times to be lost come at one moment", () => {
  test("one read of the stretch and one of the extent serve both, and the tab says what a fresh tab says", async () => {
    const s = await openScene("timeline-open-two-at-once", [
      { id: "verify-1", role: "VERIFY", startedAt: m(5), reports: [m(12)] },
      { id: "red-1", role: "RED", startedAt: m(8), reports: [m(12)] },
    ]);
    const known = await openAtM20(s);
    const ticks = await runTo(s, known, m(20), m(23));
    expectReadsOnlyAtThresholds(ticks);
    expect(dueTicks(ticks), "both at m22, and the one read served both").toEqual(["m22 verify-1,red-1"]);
    const openTab = tabState();

    await expectSameAsAFreshTab(s, m(23), openTab);
    expect(markOf(agent(s, "verify-1").session)).toEqual({ state: "abandoned", end: String(m(12)) });
    expect(markOf(agent(s, "red-1").session)).toEqual({ state: "abandoned", end: String(m(12)) });
  });
});

describe("a tab left open whose read at an agent's time to be lost fails", () => {
  test("ends nobody, asks nothing again within five seconds, shown again or not, and asks at the tick after: then the board's answer ends it", async () => {
    const s = await reviewerAlone("timeline-open-read-fails");
    const known = await openAtM20(s);
    await runTo(s, known, m(20), m(21));
    const verify = agent(s, "verify-1").session;

    s.failing = true;
    clock(m(22));
    let before = readsNow();
    await tick();
    expect(readsSince(before), "at m22 the page asks the board: the stretch about now and CR-A's extent").toEqual({ stretches: 1, extents: 1 });
    expect(markOf(verify), "the read failed: nobody is ended").toEqual({ state: "running", end: null });

    clock(m(22) + 3 * SECOND);
    before = readsNow();
    await setHidden(true);
    await setHidden(false);
    expect(readsSince(before), "shown again three seconds later: not asked again yet").toEqual({ stretches: 0, extents: 0 });
    expect(markOf(verify), "still nobody ended").toEqual({ state: "running", end: null });

    s.failing = false;
    clock(m(22) + 10 * SECOND);
    before = readsNow();
    await tick();
    expect(readsSince(before), "ten seconds after the failure: asked again, once").toEqual({ stretches: 1, extents: 1 });
    expect(markOf(verify), "the board's answer: lost, ended at its last report").toEqual({ state: "abandoned", end: String(m(12)) });
  });
});

describe("a tab left open and hidden when an agent's time to be lost comes", () => {
  test("hidden, it asks nothing and ends nobody; shown again, it asks at once, once, and says what a fresh tab says", async () => {
    const s = await reviewerAlone("timeline-open-hidden");
    const known = await openAtM20(s);
    await runTo(s, known, m(20), m(21));
    const verify = agent(s, "verify-1").session;

    await setHidden(true);
    const before = readsNow();
    for (let at = m(21) + 10 * SECOND; at <= m(25); at += 10 * SECOND) {
      clock(at);
      await tick();
    }
    expect(readsSince(before), "hidden: nothing is read").toEqual({ stretches: 0, extents: 0 });
    expect(markOf(verify), "hidden: nobody is ended without the board's answer").toEqual({ state: "running", end: null });

    clock(m(25) + 5 * SECOND);
    const shown = readsNow();
    await setHidden(false);
    expect(readsSince(shown), "shown again: one read of the stretch about now and one of CR-A's extent").toEqual({ stretches: 1, extents: 1 });
    expect(markOf(verify), "the board's answer: ended at its last report").toEqual({ state: "abandoned", end: String(m(12)) });
    const openTab = tabState();

    await expectSameAsAFreshTab(s, m(25) + 5 * SECOND, openTab);
  });
});
