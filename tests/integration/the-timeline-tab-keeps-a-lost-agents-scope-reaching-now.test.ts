// A Timeline tab left open on a scope, following now, with nobody else
// reporting: when the page itself ends a lost agent's session, the scope's end
// goes on to now for as long as a tab opened fresh would have it, while a
// session of the scope is still open. *Abandoned* then runs on the lost
// agent's lane from its last report to now, as wide as on a fresh tab at each
// later moment, and the summary says the same length, and the same minutes of
// the scope's close in. Each moment an agent's time for lost comes costs one
// read of the stretch about now and one of the scope's extent, and a tick
// with nobody near that time none. The same after a second loss, and after a
// lost agent reports again (its word goes, and the scope runs on). A scope
// with nothing of it still open ends where a fresh tab ends it.
//
// The page is the real one under happy-dom, its timeline's reads answered by
// a real board in process (tests/helpers/timeline-lost-agent.ts sets the
// scene). The orchestrator's session is open on CR-A and silent throughout,
// so a fresh tab's CR-A reaches the moment of its read.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { actThenSettle, unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import { clock, stopTimelineBoards } from "../helpers/timeline-board";
import { RELEASE, TIMELINE_PATH, all, choose, mountTimeline, timelinePane, zoomButton } from "../helpers/timeline-tab-board";
import { VIEW_WIDTH, measureTheView } from "../helpers/timeline-line";
import { settleTwice } from "../helpers/timeline-tab-marks";
import {
  VERIFY_LAST,
  closeInAtNow,
  fit,
  fitted,
  holdIntervals,
  m,
  open,
  pageBoard,
  readsNow,
  readsSince,
  releaseHeldIntervals,
  reopen,
  reopenAnywhere,
  reportAndFrame,
  saysOf,
  scene,
  summaryLengthWords,
  summaryParts,
  tickAt,
  tickAtDrawnLater,
  type Reads,
  type Says,
  type Scene,
} from "../helpers/timeline-lost-agent";

afterEach(async () => {
  releaseHeldIntervals();
  await unmountUi();
  restoreEventSource();
  stopTimelineBoards();
  setSystemTime();
});

/** What a tab says of the scope and the reviewer at a moment: as it follows now, fitted, and close in at now. */
interface Tab {
  following: Says;
  fitted: { says: Says; summary: string[]; fit: ReturnType<typeof fitted> };
  closeIn: { summary: string[]; length: string };
}

/** What the tab on show says, read in that order: following, then *fit*, then close in at now. */
async function readTab(s: Scene): Promise<Tab> {
  const following = saysOf(s.verify, "role:VERIFY");
  await fit();
  const fittedTab = { says: saysOf(s.verify, "role:VERIFY"), summary: summaryParts(), fit: fitted() };
  await closeInAtNow();
  return { following, fitted: fittedTab, closeIn: { summary: summaryParts(), length: summaryLengthWords() } };
}

const abandonedOf = (says: Says): string[] => says.words.filter((w) => w.startsWith("timeline-abandoned "));

/** The open tab and a fresh one at `at` agree, and the fresh one says abandoned from `lastReport` to `at`, CR-A running from m0 to `at`. */
async function expectSameAsAFreshTab(s: Scene, at: number, lastReport: number, openTab: Tab): Promise<void> {
  await reopen(s, at);
  const fresh = await readTab(s);
  expect(fresh.fitted.says.mark, "the fresh tab ends the reviewer at its last report").toEqual({ state: "abandoned", end: lastReport });
  expect(abandonedOf(fresh.fitted.says), "the fresh tab: abandoned from its last report to now").toEqual([`timeline-abandoned ${lastReport}..${at}`]);
  const pad = Math.round((at - m(0)) / 10);
  expect(fresh.fitted.fit.view, "the fresh tab's fit: CR-A from m0 to now, a tenth either side").toEqual({ since: m(0) - pad, until: at + pad });
  expect(fresh.closeIn.length, "close in, the fresh tab: five minutes of the scope's minutes to now").toBe(`5 minutes of ${Math.round((at - m(0)) / 60_000)}`);

  expect(abandonedOf(openTab.following), "the open tab, following now: abandoned from its last report to now").toEqual([
    `timeline-abandoned ${lastReport}..${at}`,
  ]);
  expect(openTab.fitted.says, "the open tab, fitted: the reviewer's mark and its lane's words").toEqual(fresh.fitted.says);
  expect(openTab.fitted.summary, "the open tab, fitted: the summary, its length included").toEqual(fresh.fitted.summary);
  expect(openTab.fitted.fit, "the open tab's fit: the same view, and lit").toEqual(fresh.fitted.fit);
  expect(openTab.closeIn.length, "the open tab close in: the same minutes of the scope's").toBe(fresh.closeIn.length);
  expect(openTab.closeIn.summary, "the open tab close in: the same summary").toEqual(fresh.closeIn.summary);
}

/** One read of the stretch about now, and one of the fitted scope's extent. */
function expectOneReadPair(reads: Reads, what: string): void {
  expect(reads, `${what}: one read of the stretch about now and one of the scope's extent`).toEqual({ stretches: 1, extents: 1 });
}

/** The coder on CR-B, last heard at m19: its time for lost comes at m29. */
const CODER_LOST_AT = m(29);

// The tab opens at m20 on CR-A, the reviewer silent since m12 and at work;
// its time for lost passes at m22, and the tick at m23 ends it there.
describe("on a tab that follows now with nobody else reporting, a scope with a session still open runs on to now past an agent the page ends as lost", () => {
  for (const [when, at, ticks] of [
    ["at the tick that ends it", m(23), [] as number[]],
    ["eight minutes after it", m(31), [m(27)]],
    ["twenty-four minutes after it", m(47), [m(27), m(35), m(41)]],
  ] as const) {
    test(`${when}, the open tab says abandoned from the agent's last report to now, and the summary's length and minutes, as a tab opened fresh then says`, async () => {
      const s = await scene(`timeline-lost-runs-on-${at}`, "CR-B", false, "CR-A");
      await open(s, m(20));
      expect(saysOf(s.verify, "role:VERIFY").mark, "silent eight minutes at the read, the reviewer is at work").toEqual({ state: "running", end: null });

      const beforeLoss = readsNow();
      await tickAt(m(23));
      expectOneReadPair(readsSince(beforeLoss), "the loss");
      let coderAsked = false;
      for (const later of [...ticks, ...(at > m(23) ? [at] : [])]) {
        const before = readsNow();
        await tickAt(later);
        if (!coderAsked && later >= CODER_LOST_AT) {
          coderAsked = true;
          expectOneReadPair(readsSince(before), `the tick at m${(later - m(0)) / 60_000}, the coder's time for lost come`);
        } else expect(readsSince(before), `the tick at m${(later - m(0)) / 60_000}, nobody's time come, reads nothing of the timeline`).toEqual({ stretches: 0, extents: 0 });
      }

      const openTab = await readTab(s);
      await expectSameAsAFreshTab(s, at, VERIFY_LAST, openTab);
    });
  }

  test("after it reported again and was lost a second time, the open tab says abandoned from its second report to now, as a tab opened fresh then says", async () => {
    const s = await scene("timeline-lost-runs-on-twice", "CR-B", false, "CR-A");
    await open(s, m(20));
    await tickAt(m(23));
    await reportAndFrame(s, s.verify, m(25), 0.25);
    await tickAt(m(30));

    const beforeLoss = readsNow();
    await tickAt(m(36));
    expectOneReadPair(readsSince(beforeLoss), "the second loss");
    const before = readsNow();
    await tickAt(m(44));
    expect(readsSince(before), "the tick after it reads nothing of the timeline").toEqual({ stretches: 0, extents: 0 });

    const openTab = await readTab(s);
    await expectSameAsAFreshTab(s, m(44), m(25), openTab);
  });

  test("after it reports again, its abandoned goes and the scope runs on to now with it at work, as a tab opened fresh then says", async () => {
    const s = await scene("timeline-lost-comes-back", "CR-B", false, "CR-A");
    await open(s, m(20));
    await tickAt(m(23));
    expect(abandonedOf(saysOf(s.verify, "role:VERIFY")), "lost at m22: abandoned after its last report").toHaveLength(1);

    await reportAndFrame(s, s.verify, m(25), 0.25);
    const back = saysOf(s.verify, "role:VERIFY");
    expect(back.mark, "it reported: at work, drawn with no end").toEqual({ state: "running", end: null });
    expect(abandonedOf(back), "its abandoned is gone").toEqual([]);
    let before = readsNow();
    await tickAt(m(29));
    expectOneReadPair(readsSince(before), "the tick at m29, the coder's time for lost come");
    before = readsNow();
    await tickAt(m(33));
    expect(readsSince(before), "the tick at m33, nobody's time come, reads nothing of the timeline").toEqual({ stretches: 0, extents: 0 });

    const openTab = await readTab(s);
    await reopen(s, m(33));
    const fresh = await readTab(s);
    expect(fresh.fitted.says.mark, "the fresh tab: at work, with no end").toEqual({ state: "running", end: null });
    const pad = Math.round((m(33) - m(0)) / 10);
    expect(fresh.fitted.fit.view, "the fresh tab's fit: CR-A from m0 to now, a tenth either side").toEqual({ since: m(0) - pad, until: m(33) + pad });
    expect(fresh.closeIn.length, "close in, the fresh tab: five minutes of CR-A's 33").toBe("5 minutes of 33");

    expect(abandonedOf(openTab.following), "the open tab: no abandoned").toEqual([]);
    expect(openTab.fitted.says, "the open tab, fitted: the reviewer's mark and its lane's words").toEqual(fresh.fitted.says);
    expect(openTab.fitted.summary, "the open tab, fitted: the summary, its length included").toEqual(fresh.fitted.summary);
    expect(openTab.fitted.fit, "the open tab's fit: the same view, and lit").toEqual(fresh.fitted.fit);
    expect(openTab.closeIn.length, "the open tab close in: the same minutes of the scope's").toBe(fresh.closeIn.length);
  });
});

describe("on a tab that follows now with nobody else reporting, a scope with a session at work and nothing lost", () => {
  test("runs on to now with no read of its own: the summary's length and minutes, and the fit, are a fresh tab's", async () => {
    const s = await scene("timeline-at-work-runs-on", "CR-B", false, "CR-A");
    await open(s, m(20));
    // Heard at m21, the reviewer is at work until m31.
    await reportAndFrame(s, s.verify, m(21), 0.25);
    const before = readsNow();
    await tickAt(m(24));
    await tickAt(m(28));
    expect(readsSince(before), "the ticks read nothing of the timeline: the page already holds what the scope's end needs").toEqual({
      stretches: 0,
      extents: 0,
    });

    const openTab = await readTab(s);
    await reopen(s, m(28));
    const fresh = await readTab(s);
    expect(fresh.fitted.says.mark, "the fresh tab: at work, with no end").toEqual({ state: "running", end: null });
    const pad = Math.round((m(28) - m(0)) / 10);
    expect(fresh.fitted.fit.view, "the fresh tab's fit: CR-A from m0 to now, a tenth either side").toEqual({ since: m(0) - pad, until: m(28) + pad });
    expect(fresh.closeIn.length, "close in, the fresh tab: five minutes of CR-A's 28").toBe("5 minutes of 28");

    expect(openTab.following.mark, "the open tab: at work, with no end").toEqual({ state: "running", end: null });
    expect(openTab.fitted.summary, "the open tab, fitted: the summary, its length included").toEqual(fresh.fitted.summary);
    expect(openTab.fitted.fit, "the open tab's fit: the same view, and lit").toEqual(fresh.fitted.fit);
    expect(openTab.closeIn.length, "the open tab close in: the same minutes of the scope's").toBe(fresh.closeIn.length);
    expect(openTab.closeIn.summary, "the open tab close in: the same summary").toEqual(fresh.closeIn.summary);
  });
});

describe("on a tab that follows now, a scope with nothing of it still open once its agent is lost", () => {
  test("ends at the lost agent's last report, with no abandoned after it, as a tab opened fresh then ends it", async () => {
    // The orchestrator works on no CR: CR-A's records are the reviewer's alone.
    const s = await scene("timeline-lost-scope-ends", "CR-B");
    await open(s, m(20));
    await tickAt(m(23));
    await tickAt(m(31));
    const following = saysOf(s.verify, "role:VERIFY");
    await fit();
    const openTab = { says: saysOf(s.verify, "role:VERIFY"), summary: summaryParts(), fit: fitted() };

    await reopenAnywhere(s, m(31));
    const fresh = { says: saysOf(s.verify, "role:VERIFY"), summary: summaryParts(), fit: fitted() };
    // CR-A's records run from the reviewer's start, m5, to its last report, m12.
    const pad = Math.round((VERIFY_LAST - m(5)) / 10);
    expect(fresh.fit.view, "the fresh tab fits CR-A, m5..m12, and not up to now").toEqual({ since: m(5) - pad, until: VERIFY_LAST + pad });
    expect(abandonedOf(fresh.says), "nothing of CR-A after the reviewer's last report: no room for abandoned").toEqual([]);

    expect(abandonedOf(following), "the open tab, following now: no abandoned run on to now").toEqual([]);
    expect(openTab.says, "the open tab, fitted: the reviewer's mark and its lane's words").toEqual(fresh.says);
    expect(openTab.summary, "the open tab, fitted: the summary").toEqual(fresh.summary);
    expect(openTab.fit.view, "the open tab's fit: the same view").toEqual(fresh.fit.view);
  });
});

/** The fit of records from `first` to `last`: a tenth of them either side. */
const fitOf = (first: number, last: number): { since: number; until: number } => {
  const pad = Math.round((last - first) / 10);
  return { since: first - pad, until: last + pad };
};

// A browser draws what a tick or a click did in a task of its own, a
// millisecond or more after it: by then the clock, and so the end of a scope
// that reaches now, has moved on. Whether the view is the fitted one is the
// page's to know from its own fit, not from a fit made again when it draws.
describe("on a view fitted to a scope that reaches now, fit stays lit however late after the fit the page draws it", () => {
  test("ticks that fit the view anew and a click on fit, each drawn a millisecond later, leave fit lit; zoomed in, it is not", async () => {
    const s = await scene("timeline-fit-lit-drawn-later", "CR-B", false, "CR-A");
    await open(s, m(20));
    expect(fitted().lit, "opened fitted to CR-A").toBe("true");

    for (const at of [m(20) + 10_000, m(20) + 20_000, m(20) + 30_000]) {
      await tickAtDrawnLater(at, 1);
      expect(fitted(), `the tick at m20 + ${(at - m(20)) / 1000} s, drawn a millisecond later: CR-A from m0 to the tick, and lit`).toEqual({
        view: fitOf(m(0), at),
        lit: "true",
      });
    }

    await actThenSettle(() => zoomButton("in").click());
    await settleTwice();
    expect(fitted().lit, "zoomed in, the view is not the fitted one").toBe("false");

    const at = m(20) + 30_001;
    await actThenSettle(() => {
      all("timeline-fit", timelinePane())[0]!.click();
      clock(at + 1);
    });
    await settleTwice();
    expect(fitted(), "fit clicked, drawn a millisecond later: CR-A from m0 to the click, and lit").toEqual({ view: fitOf(m(0), at), lit: "true" });
  });
});

/** CR-OLD's hour of work, nine days before m0: the release's first record. */
const RELEASE_FIRST = m(-9 * 24 * 60);
/** The view's width in pixels, as the page measures it (tests/helpers/timeline-line.ts). */
const VIEW_PX = VIEW_WIDTH;

/** A tab opened at `at` on the scene's board, its view measured VIEW_PX wide, fitted to the release. */
async function openOnTheRelease(s: Scene, at: number): Promise<void> {
  releaseHeldIntervals();
  clock(at);
  await mountTimeline(pageBoard(s.board), TIMELINE_PATH, {}, () => {
    holdIntervals();
    measureTheView();
  });
  await settleTwice();
  await choose("release", RELEASE);
  await settleTwice();
}

// A view fitted to a release nine days long grows by a few milliseconds of
// its ten days a tick: fitted anew at each, it would draw every lane again to
// move no edge by a pixel. It is fitted anew once an edge would move by half a
// pixel or more; what tells the time alone goes on meanwhile.
describe("a fitted view that grows is fitted anew only once an edge would move by half a pixel or more", () => {
  test("over ten minutes of ticks the release's fit stands, its lanes not drawn again, until an edge would move by half a pixel; then it is the fit of that moment, and a fresh tab's within half a pixel", async () => {
    const s = await scene("timeline-fit-grows-by-half-a-pixel", "CR-B", true, "CR-A");
    await openOnTheRelease(s, m(20));
    // Both agents heard just after: nobody's time to be lost comes before m30.
    await reportAndFrame(s, s.verify, m(20) + 5_000, 0.25);
    await reportAndFrame(s, s.green, m(20) + 5_000, 0.35);
    let shown = fitted();
    expect(shown.lit, "fitted to the release").toBe("true");

    let lanes = all("timeline-lane", timelinePane());
    expect(lanes.length, "the release's lanes are drawn").toBeGreaterThan(0);
    let refits = 0;
    let stood = 0;
    for (let at = m(20) + 10_000; at <= m(30); at += 10_000) {
      const before = shown.view;
      await tickAt(at);
      const now = fitted();
      const fit = fitOf(RELEASE_FIRST, at);
      const half = (before.until - before.since) / VIEW_PX / 2;
      const moves = Math.abs(fit.since - before.since) >= half || Math.abs(fit.until - before.until) >= half;
      const when = `the tick at m${((at - m(0)) / 60_000).toFixed(2)}`;
      expect(now.lit, `${when}: fit lit`).toBe("true");
      if (moves) {
        expect(now.view, `${when}: an edge would move by half a pixel or more, so the view is the fit of that moment`).toEqual(fit);
        refits += 1;
        lanes = all("timeline-lane", timelinePane());
      } else {
        expect(now.view, `${when}: no edge would move by half a pixel, so the view stands`).toEqual(before);
        expect(
          lanes.every((l) => l.isConnected),
          `${when}: no lane drawn again`,
        ).toBe(true);
        stood += 1;
      }
      shown = now;
    }
    expect(stood, "most ticks move no edge by half a pixel").toBeGreaterThan(refits);
    expect(refits, "ten minutes on, an edge would have moved by more than half a pixel").toBeGreaterThanOrEqual(1);
    const openSummary = summaryParts();

    await openOnTheRelease(s, m(30));
    const fresh = fitted();
    expect(fresh, "the fresh tab: the release from its first record to now, and lit").toEqual({ view: fitOf(RELEASE_FIRST, m(30)), lit: "true" });
    // The open tab's view is the fit of a moment before, no edge of it half a
    // pixel from the fresh tab's: that is what it waits for before fitting anew.
    const half = (fresh.view.until - fresh.view.since) / VIEW_PX / 2;
    expect(Math.abs(shown.view.since - fresh.view.since), "the open tab's start within half a pixel of the fresh tab's").toBeLessThan(half);
    expect(Math.abs(shown.view.until - fresh.view.until), "the open tab's end within half a pixel of the fresh tab's").toBeLessThan(half);
    expect(openSummary, "the summary goes on as now: the fresh tab's").toEqual(summaryParts());
  });
});
