// Far out, whether a CR is drawn as one shape for each role goes by all its
// records in hand: its sessions, its runs, its cycles and its state changes
// (a state's CR is its session's), never by its sessions alone. A CR none of
// whose work is a session is one shape for each role that ran something for
// it, from that role's first run to its last one's end, its runs and failures
// counted, its spend unknown (no session to price it). A CR with sessions of
// some roles and only runs of others: the same rule, role by role. A shape
// carries the sum of its state changes, a count for each state a mark is drawn
// for close in (blocked, and working again after it); a state with none is not
// named.
//
// The pure functions of public/app-logic.mjs:
//   timelineFarCrs({ sessions, runs, cycles, states }, viewMs, now, onShow?, crowd?)
//     the set of CRs drawn far out;
//   timelineCrWork(sessions, runs, far, now, states?)
//     each role's work on each far CR, one per lane and CR, oldest first, with
//     `sessions`, `runs`, `failed` and `states` ({ [state]: count }).
import { describe, expect, test } from "bun:test";
import { timelineCrWork, timelineFarCrs } from "../../public/app-logic.mjs";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The view's end, and now: a release seen whole, 31 days wide. */
const NOW = Date.UTC(2026, 8, 30, 12, 0, 0);
const MONTH = 31 * DAY;
/** `d` days before now. */
const ago = (d: number): number => NOW - d * DAY;

interface Session {
  id: string;
  lane: string;
  cr?: string;
  startedAt: number;
  endedAt?: number;
  status: string;
}
interface Run {
  id: string;
  lane: string;
  cr?: string;
  at: number;
  outcome: "passed" | "failed" | "aborted";
}
interface Cycle {
  cycleId: number;
  cr: string;
  startedAt: number;
  endedAt?: number;
}
interface State {
  session: string;
  lane: string;
  at: number;
  state: string;
}

const session = (id: string, role: string, cr: string, startedAt: number, endedAt: number): Session => ({
  id,
  lane: `role:${role}`,
  cr,
  startedAt,
  endedAt,
  status: "done",
});
const run = (id: string, role: string, cr: string | undefined, at: number, outcome: Run["outcome"] = "passed"): Run => ({
  id,
  lane: `role:${role}`,
  ...(cr !== undefined ? { cr } : {}),
  at,
  outcome,
});
const records = (r: { sessions?: Session[]; runs?: Run[]; cycles?: Cycle[]; states?: State[] }) => ({
  sessions: r.sessions ?? [],
  runs: r.runs ?? [],
  cycles: r.cycles ?? [],
  states: r.states ?? [],
});

/** CR-T, built before sessions were kept: a coder's three runs over two hours ten days back, one failed, and a reviewer's run after them. */
const crTRuns = (): Run[] => [
  run("r-t-1", "CODER", "CR-T", ago(10)),
  run("r-t-2", "CODER", "CR-T", ago(10) + HOUR, "failed"),
  run("r-t-3", "CODER", "CR-T", ago(10) + 2 * HOUR),
  run("r-t-4", "REVIEWER", "CR-T", ago(10) + 3 * HOUR),
];

describe("far out, a CR is far by all its records in hand", () => {
  test("a CR with no session, whose runs lie close together beside a month, is drawn far", () => {
    const far = timelineFarCrs(records({ runs: crTRuns() }), MONTH, NOW);
    expect([...far]).toEqual(["CR-T"]);
  });

  test("a CR whose sessions lie close together but whose cycle runs over more than half the view is not drawn far", () => {
    const far = timelineFarCrs(
      records({
        sessions: [session("s-p", "CODER", "CR-P", ago(25), ago(25) + 2 * HOUR), session("s-q", "CODER", "CR-Q", ago(5), ago(5) + HOUR)],
        cycles: [
          { cycleId: 1, cr: "CR-P", startedAt: ago(25), endedAt: ago(5) },
          { cycleId: 2, cr: "CR-Q", startedAt: ago(5), endedAt: ago(5) + HOUR },
        ],
      }),
      MONTH,
      NOW,
    );
    expect([...far], "CR-P spans twenty days of the month: never far; CR-Q, an hour, is").toEqual(["CR-Q"]);
  });

  test("a CR whose cycle is still open reaches now, so one begun twenty days back is not drawn far", () => {
    const far = timelineFarCrs(
      records({
        sessions: [session("s-p", "CODER", "CR-P", ago(20), ago(20) + 2 * HOUR)],
        cycles: [{ cycleId: 1, cr: "CR-P", startedAt: ago(20) }],
      }),
      MONTH,
      NOW,
    );
    expect([...far]).toEqual([]);
  });

  test("a CR whose sessions lie close together but whose last run came twenty days later is not drawn far", () => {
    const far = timelineFarCrs(
      records({
        sessions: [session("s-p", "CODER", "CR-P", ago(25), ago(25) + 2 * HOUR)],
        runs: [run("r-p-1", "CODER", "CR-P", ago(25) + HOUR), run("r-p-2", "REVIEWER", "CR-P", ago(5))],
      }),
      MONTH,
      NOW,
    );
    expect([...far]).toEqual([]);
  });

  test("a CR's state changes count by their session's CR: one long after its session makes the CR not far", () => {
    const far = timelineFarCrs(
      records({
        sessions: [session("s-p", "CODER", "CR-P", ago(25), ago(25) + 2 * HOUR)],
        states: [{ session: "s-p", lane: "role:CODER", at: ago(5), state: "blocked" }],
      }),
      MONTH,
      NOW,
    );
    expect([...far]).toEqual([]);
  });

  test("a run of no CR makes no CR far", () => {
    const far = timelineFarCrs(records({ runs: [run("r-x", "CODER", undefined, ago(10))] }), MONTH, NOW);
    expect([...far]).toEqual([]);
  });

  test("close in, under a week with few records on show, no CR is drawn far, a CR with no session included (already so)", () => {
    const far = timelineFarCrs(records({ runs: crTRuns() }), 2 * DAY, NOW, crTRuns().length);
    expect([...far]).toEqual([]);
  });
});

describe("far out, each role's work on a far CR is one shape, whether or not it is a session", () => {
  test("a CR with no session is one shape for each role that ran something for it, from its first run to its last, its runs and failures counted, no session to price it", () => {
    const works = timelineCrWork([], crTRuns(), new Set(["CR-T"]), NOW);
    expect(works).toMatchObject([
      { lane: "role:CODER", cr: "CR-T", startedAt: ago(10), endedAt: ago(10) + 2 * HOUR, sessions: [], runs: 3, failed: 1 },
      { lane: "role:REVIEWER", cr: "CR-T", startedAt: ago(10) + 3 * HOUR, endedAt: ago(10) + 3 * HOUR, sessions: [], runs: 1, failed: 0 },
    ]);
  });

  test("a CR with a coder's sessions and only a reviewer's runs: the coder's shape by its sessions, the reviewer's by its runs", () => {
    const coder = session("s-u-code", "CODER", "CR-U", ago(8), ago(8) + 2 * HOUR);
    const runs = [
      run("r-u-1", "CODER", "CR-U", ago(8) + HOUR, "failed"),
      run("r-u-2", "REVIEWER", "CR-U", ago(8) + 3 * HOUR),
      run("r-u-3", "REVIEWER", "CR-U", ago(8) + 4 * HOUR, "failed"),
    ];
    const works = timelineCrWork([coder], runs, new Set(["CR-U"]), NOW);
    expect(works).toMatchObject([
      { lane: "role:CODER", cr: "CR-U", startedAt: ago(8), endedAt: ago(8) + 2 * HOUR, sessions: [coder], runs: 1, failed: 1 },
      { lane: "role:REVIEWER", cr: "CR-U", startedAt: ago(8) + 3 * HOUR, endedAt: ago(8) + 4 * HOUR, sessions: [], runs: 2, failed: 1 },
    ]);
  });

  test("runs of a CR not drawn far, and runs of no CR, make no shape", () => {
    const runs = [...crTRuns(), run("r-x", "CODER", undefined, ago(9))];
    const works = timelineCrWork([], runs, new Set(["CR-OTHER"]), NOW);
    expect(works).toEqual([]);
  });

  test("a shape carries a count for each state its sessions changed to, blocked and working again, and names no state it never had", () => {
    const coder = session("s-p-code", "CODER", "CR-P", ago(20), ago(20) + 3 * HOUR);
    const reviewer = session("s-p-rev", "REVIEWER", "CR-P", ago(20) + 4 * HOUR, ago(20) + 5 * HOUR);
    const near = session("s-n-code", "CODER", "CR-N", ago(2), ago(2) + HOUR);
    const states: State[] = [
      { session: "s-p-code", lane: "role:CODER", at: ago(20) + HOUR, state: "blocked" },
      { session: "s-p-code", lane: "role:CODER", at: ago(20) + 70 * MINUTE, state: "working" },
      { session: "s-p-code", lane: "role:CODER", at: ago(20) + 2 * HOUR, state: "blocked" },
      { session: "s-n-code", lane: "role:CODER", at: ago(2) + 10 * MINUTE, state: "blocked" },
    ];
    const works = timelineCrWork([coder, reviewer, near], [], new Set(["CR-P"]), NOW, states);
    expect(works).toMatchObject([
      { lane: "role:CODER", cr: "CR-P", states: { blocked: 2, working: 1 } },
      { lane: "role:REVIEWER", cr: "CR-P", states: {} },
    ]);
    expect(works, "CR-N is not far: no shape of it, and its state counted in none").toHaveLength(2);
  });
});
