// What the orange line's label says at a moment, as pure functions over the
// timeline's records (tests/helpers/timeline-tab-records.ts, the records the
// Timeline tab's suites draw): who was at work, on which CR, what each had
// spent by then, what the other lanes were doing, and the spend of all.
//
// Spend at a moment is what the chart draws there. The page draws a priced
// session's spend as it rose (timelineSpendRise): from nothing at its start
// through each report kept, on to its end (now while open) at its cost.
// Between two of those points the label says the height of that rise at the
// moment, marked approximate; at a report's own moment, and from the last
// report or the end on, the report's figure, not approximate. So a session
// before its first report doesn't say $0.00 while its rise stands beside it.
// A session whose reports are gone (none kept, or it began before telemetry
// is whole) rises straight from nothing at its start to its cost at its end:
// its share of that rise, marked approximate. A session of unknown cost has
// spent nothing before it begins, and an unknown amount from its start on.
// The sums by kind are approximate when any part of them is.
//
// The pure functions of public/app-logic.mjs (the contract this suite sets):
//
//   timelineSpendAt(session, at, now, telemetryWholeSince)
//     { usd, approx } by `at`, the height of the rise the page draws there;
//     null once a session of unknown cost has begun.
//   timelineSpendSumAt(sessions, at, now, telemetryWholeSince)
//     { costs, unpriced }: one sum for each kind of cost of the sessions
//     begun by `at`, as the summary sums them, in the board's order (billed,
//     notional, unsaid, by the harness), each { source, notional?, usd (to the
//     cent), approx (true when any part of it is a straight share) }; and how
//     many of the sessions begun by then are of unknown cost.
//   timelineAtWork(sessions, at, now)
//     the sessions at work at `at`, in the order they began: from a session's
//     start, inclusive, to its end, exclusive; one still open to now, inclusive.
//   timelineCrsAtWork(sessions, at, now)
//     [{ cr, roles }] of the sessions at work that name a CR: the CRs in the
//     order their first session then at work began, each role once, in the
//     order its session began.
//   timelineLaneWordAt(sessions, scope, at, now, runs)
//     what a lane says at `at`, in its own words within `scope`
//     ({ first, last }): "not-started", "idle", "done", "abandoned" or
//     "end-unknown"; null while one of its sessions is at work. Only its
//     sessions within the scope count, so a session of another CR days
//     before makes no idle spell in this one (`sessions` is the whole lane's).
import { describe, expect, test } from "bun:test";
import * as logic from "../../public/app-logic.mjs";
import { DAY, HOUR, MINUTE, NOW, T, billed, defaultRecords, type CostWire, type RunRec, type SessionRec } from "../helpers/timeline-tab-records";

interface SpendAt {
  usd: number;
  approx: boolean;
}
interface CostAt extends CostWire {
  approx: boolean;
}
/** The contract above, looked up by name so each test fails on its own while a function is missing. */
interface LineLabelLogic {
  timelineSpendAt(session: SessionRec, at: number, now: number, telemetryWholeSince?: number): SpendAt | null;
  timelineSpendSumAt(sessions: SessionRec[], at: number, now: number, telemetryWholeSince?: number): { costs: CostAt[]; unpriced: number };
  timelineAtWork(sessions: SessionRec[], at: number, now: number): SessionRec[];
  timelineCrsAtWork(sessions: SessionRec[], at: number, now: number): Array<{ cr: string; roles: string[] }>;
  timelineLaneWordAt(sessions: SessionRec[], scope: { first: number; last: number }, at: number, now: number, runs?: RunRec[]): string | null;
}
const L = logic as unknown as LineLabelLogic;

const RECORDS = defaultRecords();
const WHOLE = RECORDS.reach.wholeSince.telemetry!;
/** `m` minutes after T. */
const at = (m: number): number => T + m * MINUTE;
const sessionOf = (id: string): SessionRec => {
  const s = RECORDS.sessions.find((x) => x.id === id);
  if (s === undefined) throw new Error(`no session ${id} in the records`);
  return s;
};
const spendAt = (id: string, when: number): SpendAt | null => L.timelineSpendAt(sessionOf(id), when, NOW, WHOLE);
const laneOf = (lane: string): SessionRec[] => RECORDS.sessions.filter((s) => s.lane === lane);
/** CR-C's extent, the scope the Timeline opens on. */
const CR_C = { first: at(5), last: at(165) };

/** `got` is the rise's height `usd`, marked approximate. */
const expectRiseHeight = (got: SpendAt | null, usd: number, what: string): void => {
  expect(got, what).not.toBeNull();
  expect(got?.approx, `${what}: marked approximate`).toBe(true);
  expect(got?.usd, what).toBeCloseTo(usd, 6);
};

describe("a session's spend at a moment is the height of the rise the page draws there", () => {
  // s-red-1: T+5 → T+35, reports $0.50 at T+10 and $1.40 at T+30, cost $1.40 billed.
  test("before its start and at its very start it has spent nothing, exactly", () => {
    expect(spendAt("s-red-1", at(4))).toEqual({ usd: 0, approx: false });
    expect(spendAt("s-red-1", at(5))).toEqual({ usd: 0, approx: false });
  });

  test("before its first report it says its rise's height from nothing, marked approximate, not $0.00; at a report's own moment that report's figure", () => {
    expectRiseHeight(spendAt("s-red-1", at(9)), 0.4, "4 of the 5 minutes to its $0.50 report");
    expect(spendAt("s-red-1", at(10))).toEqual({ usd: 0.5, approx: false });
    expectRiseHeight(spendAt("s-red-1", at(29)), 0.5 + 0.9 * (19 / 20), "19 of the 20 minutes from $0.50 to $1.40");
    expect(spendAt("s-red-1", at(30))).toEqual({ usd: 1.4, approx: false });
  });

  test("from its last report on and at its very end and after, the figure, not approximate", () => {
    expect(spendAt("s-red-1", at(32)), "after its last report, before its end").toEqual({ usd: 1.4, approx: false });
    expect(spendAt("s-red-1", at(35))).toEqual({ usd: 1.4, approx: false });
    expect(spendAt("s-red-1", at(200))).toEqual({ usd: 1.4, approx: false });
    // s-fix-1: notional, from T+110, $2.00 at T+130, $3.38 at T+155, ends T+160.
    expectRiseHeight(spendAt("s-fix-1", at(150)), 2 + 1.38 * (20 / 25), "20 of the 25 minutes from $2.00 to $3.38");
    expect(spendAt("s-fix-1", at(155))).toEqual({ usd: 3.38, approx: false });
    expect(spendAt("s-fix-1", at(158))).toEqual({ usd: 3.38, approx: false });
    expect(spendAt("s-fix-1", at(160))).toEqual({ usd: 3.38, approx: false });
  });

  test("a session whose only report comes late rises to it: before it, its share of that rise, marked approximate", () => {
    // s-verify-1: T+100 → T+105, $1.20 unsaid reported at T+104.
    expectRiseHeight(spendAt("s-verify-1", at(103)), 0.9, "3 of the 4 minutes to its $1.20 report");
    expect(spendAt("s-verify-1", at(104))).toEqual({ usd: 1.2, approx: false });
  });

  test("a session with one report: the rise's height before it, the report's figure from it to its end", () => {
    // s-red-2: T+50 → T+70, $0.60 billed reported at T+60.
    expectRiseHeight(spendAt("s-red-2", at(55)), 0.3, "half way to its $0.60 report");
    expect(spendAt("s-red-2", at(60))).toEqual({ usd: 0.6, approx: false });
    expect(spendAt("s-red-2", at(65))).toEqual({ usd: 0.6, approx: false });
    expect(spendAt("s-red-2", at(70))).toEqual({ usd: 0.6, approx: false });
  });

  test("a session with three reports: between each two the rise's height, marked approximate; at each, its figure", () => {
    const three: SessionRec = {
      id: "s-three",
      agentId: "red-3",
      role: "RED",
      lane: "role:RED",
      startedAt: at(0),
      endedAt: at(50),
      status: "done",
      cr: "CR-C",
      cost: billed(1.2),
      spend: [
        { at: at(10), cost: billed(0.3) },
        { at: at(20), cost: billed(0.9) },
        { at: at(40), cost: billed(1.2) },
      ],
    };
    const by = (m: number): SpendAt | null => L.timelineSpendAt(three, at(m), NOW, WHOLE);
    expectRiseHeight(by(5), 0.15, "half way to the first report");
    expect(by(10)).toEqual({ usd: 0.3, approx: false });
    expectRiseHeight(by(15), 0.6, "half way from the first to the second");
    expect(by(20)).toEqual({ usd: 0.9, approx: false });
    expectRiseHeight(by(30), 1.05, "half way from the second to the third");
    expect(by(40)).toEqual({ usd: 1.2, approx: false });
    expect(by(45), "from the last report on").toEqual({ usd: 1.2, approx: false });
    expect(by(50)).toEqual({ usd: 1.2, approx: false });
  });

  test("a running session: the rise's height between its reports, and from its last report on to now that report's figure", () => {
    const running: SessionRec = {
      id: "s-running",
      agentId: "green-r",
      role: "GREEN",
      lane: "role:GREEN",
      startedAt: at(0),
      status: "running",
      cr: "CR-C",
      cost: billed(0.5),
      spend: [
        { at: at(10), cost: billed(0.2) },
        { at: at(30), cost: billed(0.5) },
      ],
    };
    const by = (when: number): SpendAt | null => L.timelineSpendAt(running, when, NOW, WHOLE);
    expectRiseHeight(by(at(5)), 0.1, "half way to its first report");
    expectRiseHeight(by(at(20)), 0.35, "half way between its reports");
    expect(by(at(30))).toEqual({ usd: 0.5, approx: false });
    expect(by(at(100)), "its last report still stands").toEqual({ usd: 0.5, approx: false });
    expect(by(NOW)).toEqual({ usd: 0.5, approx: false });
  });

  test("an abandoned session: the rise's height between its reports, and its last report from then on, past its end", () => {
    const lost: SessionRec = {
      id: "s-lost",
      agentId: "lost-1",
      role: "RED",
      lane: "role:RED",
      startedAt: at(0),
      endedAt: at(30),
      status: "abandoned",
      cr: "CR-C",
      cost: billed(0.4),
      spend: [
        { at: at(10), cost: billed(0.2) },
        { at: at(20), cost: billed(0.4) },
      ],
    };
    expectRiseHeight(L.timelineSpendAt(lost, at(15), NOW, WHOLE), 0.3, "half way between its reports");
    expect(L.timelineSpendAt(lost, at(20), NOW, WHOLE)).toEqual({ usd: 0.4, approx: false });
    expect(L.timelineSpendAt(lost, at(25), NOW, WHOLE), "from its last report on").toEqual({ usd: 0.4, approx: false });
    expect(L.timelineSpendAt(lost, at(90), NOW, WHOLE)).toEqual({ usd: 0.4, approx: false });
  });
});

describe("a session whose reports are gone gives its share of the straight rise, marked approximate", () => {
  test("half way through a session that began before telemetry was whole, half its cost", () => {
    // s-b-green: T−1d+5m → T−1d+80m, $1.50 billed, no report kept.
    const s = sessionOf("s-b-green");
    const half = L.timelineSpendAt(s, T - DAY + 42.5 * MINUTE, NOW, WHOLE);
    expect(half?.approx).toBe(true);
    expect(half?.usd).toBeCloseTo(0.75, 6);
    expect(L.timelineSpendAt(s, T - DAY + 5 * MINUTE, NOW, WHOLE)?.usd, "nothing at its start").toBe(0);
    expect(L.timelineSpendAt(s, T - DAY + 80 * MINUTE, NOW, WHOLE), "its cost at its end, known").toEqual({ usd: 1.5, approx: false });
  });

  test("a session still open rises straight to now: its share by then of its cost so far", () => {
    // s-orch: from T−2d, open, $1.10 by its harness; now is T+4h, 52 hours on.
    const share = spendAt("s-orch", at(60));
    expect(share?.approx).toBe(true);
    expect(share?.usd).toBeCloseTo((1.1 * (48 * 60 + 60)) / (52 * 60), 6);
    expect(spendAt("s-orch", NOW), "at now, its cost so far").toEqual({ usd: 1.1, approx: false });
  });

  test("a priced session that began after telemetry was whole but reported nothing rises straight too", () => {
    const quiet: SessionRec = { ...sessionOf("s-red-1"), id: "s-quiet", spend: [] };
    const mid = L.timelineSpendAt(quiet, at(20), NOW, WHOLE);
    expect(mid?.approx).toBe(true);
    expect(mid?.usd).toBeCloseTo(0.7, 6);
  });
});

describe("a session of unknown cost", () => {
  test("has spent nothing before it begins, and an unknown amount from its very start", () => {
    // s-green-2: T+60 → T+100, abandoned, of unknown cost.
    expect(spendAt("s-green-2", at(59))).toEqual({ usd: 0, approx: false });
    expect(spendAt("s-green-2", at(60))).toBeNull();
    expect(spendAt("s-green-2", at(150)), "after its end too").toBeNull();
    expect(spendAt("s-docs-1", at(125))).toBeNull();
  });
});

describe("the spend of all by then is summed by kind, as the summary sums it", () => {
  test("at T+60: RED's $1.40 and $0.60, GREEN's rise towards its $2.72, approximate, the orchestrator's share, and GREEN's lost session unknown", () => {
    // s-red-1 ended at $1.40; s-red-2 reports $0.60 at T+60 itself; s-green-1,
    // T+40 → T+80, is 20 of its 30 minutes to its $2.72 report: $1.8133.
    expect(L.timelineSpendSumAt(RECORDS.sessions.filter((s) => s.cr === "CR-C" || s.id === "s-orch"), at(60), NOW, WHOLE)).toEqual({
      costs: [
        { source: "board", notional: false, usd: 3.81, approx: true },
        { source: "harness", notional: false, usd: 1.04, approx: true },
      ],
      unpriced: 1,
    });
  });

  test("sessions not begun by then add nothing, not even an unknown cost", () => {
    // At T+60 VERIFY (unsaid), FIX (notional) and DOCS (unknown) have not begun.
    const sum = L.timelineSpendSumAt(RECORDS.sessions.filter((s) => s.cr === "CR-C"), at(60), NOW, WHOLE);
    expect(sum.costs.map((c) => c.notional)).toEqual([false]);
    expect(sum.unpriced).toBe(1);
  });

  test("after the CR's work every kind is whole, the orchestrator's still a share, and both unknown costs counted", () => {
    expect(L.timelineSpendSumAt(RECORDS.sessions.filter((s) => s.cr === "CR-C" || s.id === "s-orch"), at(170), NOW, WHOLE)).toEqual({
      costs: [
        { source: "board", notional: false, usd: 4.72, approx: false },
        { source: "board", notional: true, usd: 3.38, approx: false },
        { source: "board", usd: 1.2, approx: false },
        { source: "harness", notional: false, usd: 1.08, approx: true },
      ],
      unpriced: 2,
    });
  });

  test("before any session has begun there is nothing to sum", () => {
    expect(L.timelineSpendSumAt(RECORDS.sessions.filter((s) => s.cr === "CR-C"), at(1), NOW, WHOLE)).toEqual({ costs: [], unpriced: 0 });
  });
});

describe("who was at work at a moment", () => {
  const ids = (when: number): string[] => L.timelineAtWork(RECORDS.sessions, when, NOW).map((s) => s.id);

  test("at T+60 the orchestrator, GREEN's first session, RED's second and GREEN's second at its very start, in the order they began", () => {
    expect(ids(at(60))).toEqual(["s-orch", "s-green-1", "s-red-2", "s-green-2"]);
  });

  test("a session is at work from its very start and no longer at its very end", () => {
    expect(ids(at(5))).toEqual(["s-orch", "s-red-1"]);
    expect(ids(at(35)), "RED's first ended at T+35").toEqual(["s-orch"]);
  });

  test("a session still open is at work at now itself", () => {
    expect(ids(NOW)).toEqual(["s-orch"]);
  });

  test("before the records begin nobody was at work", () => {
    expect(ids(T - 3 * DAY)).toEqual([]);
  });
});

describe("at a wave or a release, how many CRs were at work and which roles on which", () => {
  const D_RED: SessionRec = {
    id: "s-d-red",
    agentId: "red-d",
    role: "RED",
    lane: "role:RED",
    startedAt: at(55),
    endedAt: at(75),
    status: "done",
    cr: "CR-D",
    cost: billed(0.3),
    spend: [],
  };
  const sessions = [...RECORDS.sessions, D_RED];

  test("at T+60 CR-C with GREEN and RED, then CR-D with RED; the orchestrator names no CR and is not counted", () => {
    expect(L.timelineCrsAtWork(sessions, at(60), NOW)).toEqual([
      { cr: "CR-C", roles: ["GREEN", "RED"] },
      { cr: "CR-D", roles: ["RED"] },
    ]);
  });

  test("two sessions of one role on one CR name the role once", () => {
    // At T+70 GREEN has two sessions of CR-C at work.
    expect(L.timelineCrsAtWork(sessions, at(70), NOW)).toEqual([
      { cr: "CR-C", roles: ["GREEN"] },
      { cr: "CR-D", roles: ["RED"] },
    ]);
  });

  test("with only the orchestrator at work no CR was", () => {
    expect(L.timelineCrsAtWork(sessions, at(35), NOW)).toEqual([]);
  });
});

describe("what the other lanes were doing, in the words of their lane", () => {
  const word = (lane: string, when: number): string | null => L.timelineLaneWordAt(laneOf(lane), CR_C, when, NOW, RECORDS.runs.filter((r) => r.lane === lane));

  test("a lane whose work in the scope hasn't begun says not started, whatever it did days before", () => {
    // GREEN's CR-B session ended a day back; within CR-C GREEN begins at T+40.
    expect(word("role:VERIFY", at(60))).toBe("not-started");
    expect(word("role:GREEN", at(20))).toBe("not-started");
  });

  test("between two sessions a lane is idle, from the very end of the first", () => {
    expect(word("role:RED", at(35))).toBe("idle");
    expect(word("role:RED", at(45))).toBe("idle");
  });

  test("while one of its sessions is at work a lane says nothing of itself", () => {
    expect(word("role:RED", at(60))).toBeNull();
    expect(word("role:GREEN", at(99))).toBeNull();
  });

  test("after its last session a lane says how that session ended: done, abandoned, end unknown", () => {
    expect(word("role:RED", at(70))).toBe("done");
    expect(word("role:GREEN", at(100))).toBe("abandoned");
    expect(word("role:VERIFY", at(120))).toBe("end-unknown");
    expect(word("role:FIX", at(163))).toBe("done");
  });

  test("at the very end of a lane's last session it already says how it ended", () => {
    expect(word("role:FIX", at(160))).toBe("done");
  });

  test("a quarter of an hour into the scope RED's first session is at work, so RED says nothing of itself", () => {
    expect(word("role:RED", at(5) + HOUR / 4)).toBeNull();
  });
});
