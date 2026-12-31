// What the orange line's label says at a moment, as pure functions over the
// timeline's records (tests/helpers/timeline-tab-records.ts, the records the
// Timeline tab's suites draw): who was at work, on which CR, what each had
// spent by then, what the other lanes were doing, and the spend of all.
//
// Spend at a moment is what the reports say: between two reports the later
// part isn't known, so it is the last report at or before the moment (none
// yet: nothing), and from the session's end its cost. A session whose reports
// are gone (none kept, or it began before telemetry is whole) rises straight
// from nothing at its start to its cost at its end (now while open), as the
// page draws it: its share of that rise, marked approximate. A session of
// unknown cost has spent nothing before it begins, and an unknown amount from
// its start on.
//
// The pure functions of public/app-logic.mjs (the contract this suite sets):
//
//   timelineSpendAt(session, at, now, telemetryWholeSince)
//     { usd, approx } by `at`; null once a session of unknown cost has begun.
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

describe("a session's spend at a moment is its last report at or before it", () => {
  // s-red-1: T+5 → T+35, reports $0.50 at T+10 and $1.40 at T+30, cost $1.40 billed.
  test("before its start and at its very start it has spent nothing, exactly", () => {
    expect(spendAt("s-red-1", at(4))).toEqual({ usd: 0, approx: false });
    expect(spendAt("s-red-1", at(5))).toEqual({ usd: 0, approx: false });
  });

  test("before its first report nothing is known to be spent; from a report on, that report's amount", () => {
    expect(spendAt("s-red-1", at(9))).toEqual({ usd: 0, approx: false });
    expect(spendAt("s-red-1", at(10))).toEqual({ usd: 0.5, approx: false });
    expect(spendAt("s-red-1", at(29)), "the later part isn't known until it is reported").toEqual({ usd: 0.5, approx: false });
    expect(spendAt("s-red-1", at(30))).toEqual({ usd: 1.4, approx: false });
  });

  test("at its very end and after, its cost", () => {
    expect(spendAt("s-red-1", at(35))).toEqual({ usd: 1.4, approx: false });
    expect(spendAt("s-red-1", at(200))).toEqual({ usd: 1.4, approx: false });
    // s-fix-1: notional, $2.00 at T+130, $3.38 at T+155, ends T+160.
    expect(spendAt("s-fix-1", at(150))).toEqual({ usd: 2, approx: false });
    expect(spendAt("s-fix-1", at(160))).toEqual({ usd: 3.38, approx: false });
  });

  test("a session whose only report comes late has spent nothing known before it", () => {
    // s-verify-1: T+100 → T+105, $1.20 unsaid reported at T+104.
    expect(spendAt("s-verify-1", at(103))).toEqual({ usd: 0, approx: false });
    expect(spendAt("s-verify-1", at(104))).toEqual({ usd: 1.2, approx: false });
  });

  test("an abandoned session keeps its last report after its end", () => {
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
    expect(L.timelineSpendAt(lost, at(15), NOW, WHOLE)).toEqual({ usd: 0.2, approx: false });
    expect(L.timelineSpendAt(lost, at(25), NOW, WHOLE)).toEqual({ usd: 0.4, approx: false });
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
  test("at T+60: what RED and GREEN reported, the orchestrator's share, and GREEN's lost session unknown", () => {
    expect(L.timelineSpendSumAt(RECORDS.sessions.filter((s) => s.cr === "CR-C" || s.id === "s-orch"), at(60), NOW, WHOLE)).toEqual({
      costs: [
        { source: "board", notional: false, usd: 2, approx: false },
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
