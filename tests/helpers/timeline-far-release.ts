// A release whose CRs lie weeks apart, for the Timeline far out (storyboard
// F45, points 8 and 20): seen whole, a role's sessions on a CR can't be told
// apart, so each role's work on each CR is one rising shape. Pure data, with no
// test runner's API, so the page suites under happy-dom and the e2e steps in
// the browser share it; answered by tests/helpers/timeline-tab-records.ts's
// `stretchOf`.
//
// Its roles are a planner, a coder and a reviewer: the page knows no role by
// its name. Release 1.1.0:
//
//   wave 12  CR-P, 26 days back: PLANNER ($0.40 billed), CODER (two sessions,
//            $1.20 + $0.90 billed, 14 runs of which 2 failed), REVIEWER ($0.75
//            notional and one session of unknown cost, 1 run).
//            CR-Q, at the release's very middle, four hours long: CODER ($0.50
//            billed, 3 runs, none failed), REVIEWER ($0.25, its billing
//            unsaid).
//   wave 13  CR-R and CR-S, two days back, on the CODER lane at once: CR-R's
//            CODER $0.30 by its harness and $0.20 billed (2 runs, 1 failed),
//            its PLANNER $0.25 unsaid; CR-S's CODER $1.10 billed (4 runs), its
//            REVIEWER $0.35 billed (1 run, failed).
//
// Every CR has merged. The orchestrator works throughout. The records begin 27
// days back and are whole.
import {
  DAY,
  HOUR,
  MINUTE,
  ORCH,
  ORCH_LANE,
  T,
  billed,
  harness,
  notional,
  unsaid,
  type Extents,
  type Records,
  type RunRec,
  type SessionRec,
} from "./timeline-tab-records.ts";

/** CR-P's first instant: the release's first. */
export const P0 = T - 26 * DAY + 4 * HOUR;
/** Where CR-R's coder begins, two days back. */
export const R0 = T - 2 * DAY + 2 * HOUR;
/** The release's last instant: CR-S's merge. */
export const LAST = R0 + 4 * HOUR + 45 * MINUTE;
/** The release's middle, where CR-Q stands. */
export const MIDDLE = Math.round((P0 + LAST) / 2);

export const FAR_CRS = ["CR-P", "CR-Q", "CR-R", "CR-S"] as const;

function session(
  id: string,
  role: string,
  cr: string,
  startedAt: number,
  endedAt: number,
  cost: SessionRec["cost"],
  cycleId: number,
): SessionRec {
  return {
    id,
    agentId: id.replace(/^s-/, ""),
    role,
    lane: `role:${role}`,
    startedAt,
    endedAt,
    status: "done",
    cr,
    cycleId,
    dispatchedBy: ORCH,
    cap: { costUsd: 2 },
    ...(cost !== undefined ? { cost } : {}),
    spend: cost !== undefined ? [{ at: endedAt - MINUTE, cost }] : [],
  };
}

/** `n` runs of `s`, spread over it, the first `failed` of them failed. */
function runsOf(s: SessionRec, n: number, failed: number): RunRec[] {
  const step = Math.floor((s.endedAt! - s.startedAt) / (n + 1));
  return Array.from({ length: n }, (_, i) => ({
    id: `r-${s.id.slice(2)}-${String(i + 1)}`,
    agentId: s.agentId,
    kind: "test",
    at: s.startedAt + (i + 1) * step,
    outcome: i < failed ? ("failed" as const) : ("passed" as const),
    lane: s.lane,
    session: s.id,
    cr: s.cr!,
    cycleId: s.cycleId!,
  }));
}

export function farRecords(): Records {
  const pPlan = session("s-p-plan", "PLANNER", "CR-P", P0, P0 + 20 * MINUTE, billed(0.4), 2101);
  const pCode1 = session("s-p-code-1", "CODER", "CR-P", P0 + 25 * MINUTE, P0 + 70 * MINUTE, billed(1.2), 2101);
  const pCode2 = session("s-p-code-2", "CODER", "CR-P", P0 + 80 * MINUTE, P0 + 140 * MINUTE, billed(0.9), 2101);
  const pRev1 = session("s-p-rev-1", "REVIEWER", "CR-P", P0 + 150 * MINUTE, P0 + 170 * MINUTE, notional(0.75), 2102);
  const pRev2 = session("s-p-rev-2", "REVIEWER", "CR-P", P0 + 175 * MINUTE, P0 + 185 * MINUTE, undefined, 2102);

  const qCode = session("s-q-code", "CODER", "CR-Q", MIDDLE - 2 * HOUR, MIDDLE - 20 * MINUTE, billed(0.5), 2201);
  const qRev = session("s-q-rev", "REVIEWER", "CR-Q", MIDDLE - 15 * MINUTE, MIDDLE + 110 * MINUTE, unsaid(0.25), 2202);

  const rPlan = session("s-r-plan", "PLANNER", "CR-R", R0 - 30 * MINUTE, R0 - 5 * MINUTE, unsaid(0.25), 2301);
  const rCode1 = session("s-r-code-1", "CODER", "CR-R", R0, R0 + 90 * MINUTE, harness(0.3), 2301);
  const rCode2 = session("s-r-code-2", "CODER", "CR-R", R0 + 100 * MINUTE, R0 + 3 * HOUR, billed(0.2), 2301);

  const sCode = session("s-s-code", "CODER", "CR-S", R0 + HOUR, R0 + 4 * HOUR, billed(1.1), 2401);
  const sRev = session("s-s-rev", "REVIEWER", "CR-S", R0 + 4 * HOUR + 5 * MINUTE, R0 + 4 * HOUR + 40 * MINUTE, billed(0.35), 2402);

  return {
    reach: { first: T - 27 * DAY, wholeSince: {} },
    sessions: [
      {
        id: "s-orch",
        agentId: ORCH,
        role: "ORCHESTRATOR",
        lane: ORCH_LANE,
        startedAt: T - 27 * DAY,
        status: "running",
        cost: harness(4),
        spend: [],
      },
      pPlan,
      pCode1,
      pCode2,
      pRev1,
      pRev2,
      qCode,
      qRev,
      rPlan,
      rCode1,
      rCode2,
      sCode,
      sRev,
    ],
    runs: [
      ...runsOf(pCode1, 6, 1),
      ...runsOf(pCode2, 8, 1),
      ...runsOf(pRev1, 1, 0),
      ...runsOf(qCode, 3, 0),
      ...runsOf(rCode1, 1, 1),
      ...runsOf(rCode2, 1, 0),
      ...runsOf(sCode, 4, 0),
      ...runsOf(sRev, 1, 1),
    ].sort((a, b) => a.at - b.at),
    states: [],
    cycles: [
      { cycleId: 2101, planId: 210, cr: "CR-P", kind: "red-green", label: "P built", startedAt: P0, endedAt: P0 + 140 * MINUTE },
      { cycleId: 2102, planId: 210, cr: "CR-P", kind: "verify", label: "P reviewed", startedAt: P0 + 150 * MINUTE, endedAt: P0 + 185 * MINUTE },
      { cycleId: 2201, planId: 220, cr: "CR-Q", kind: "red-green", label: "Q built", startedAt: MIDDLE - 2 * HOUR, endedAt: MIDDLE - 20 * MINUTE },
      { cycleId: 2202, planId: 220, cr: "CR-Q", kind: "verify", label: "Q reviewed", startedAt: MIDDLE - 15 * MINUTE, endedAt: MIDDLE + 110 * MINUTE },
      { cycleId: 2301, planId: 230, cr: "CR-R", kind: "red-green", label: "R built", startedAt: R0 - 30 * MINUTE, endedAt: R0 + 3 * HOUR },
      { cycleId: 2401, planId: 240, cr: "CR-S", kind: "red-green", label: "S built", startedAt: R0 + HOUR, endedAt: R0 + 4 * HOUR },
      { cycleId: 2402, planId: 240, cr: "CR-S", kind: "verify", label: "S reviewed", startedAt: R0 + 4 * HOUR + 5 * MINUTE, endedAt: R0 + 4 * HOUR + 40 * MINUTE },
    ],
    merges: [
      { cr: "CR-P", planId: 210, commit: "p1p1p1p", at: P0 + 190 * MINUTE },
      { cr: "CR-Q", planId: 220, commit: "q2q2q2q", at: MIDDLE + 2 * HOUR },
      { cr: "CR-R", planId: 230, commit: "r3r3r3r", at: R0 + 3 * HOUR + 5 * MINUTE },
      { cr: "CR-S", planId: 240, commit: "s4s4s4s", at: LAST },
    ],
    events: [],
    gates: [],
    messages: [],
  };
}

export function farExtents(): Extents {
  return {
    "cr:CR-P": { first: P0, last: P0 + 190 * MINUTE },
    "cr:CR-Q": { first: MIDDLE - 2 * HOUR, last: MIDDLE + 2 * HOUR },
    "cr:CR-R": { first: R0 - 30 * MINUTE, last: R0 + 3 * HOUR + 5 * MINUTE },
    "cr:CR-S": { first: R0 + HOUR, last: LAST },
    "release:1.1.0/wave:12": { first: P0, last: MIDDLE + 2 * HOUR },
    "release:1.1.0/wave:13": { first: R0 - 30 * MINUTE, last: LAST },
    "release:1.1.0": { first: P0, last: LAST },
  };
}

// The same release with two CRs more, built in part before sessions were kept
// (`farRecordsWithRunsOnly`):
//
//   wave 12  CR-T, twelve days back, no session of any role: the CODER's three
//            runs over two hours (one failed), the REVIEWER's one run an hour
//            later; its two cycles; merged.
//   wave 13  CR-U, six days back: the CODER's one session ($0.60 billed, its
//            two runs, blocked twice and working again once), and only the
//            REVIEWER's two runs after it (one failed); its two cycles; merged.

/** CR-T's first run. */
export const T_0 = T - 12 * DAY + 2 * HOUR;
/** CR-U's coder begins. */
export const U_0 = T - 6 * DAY + HOUR;

function bareRun(id: string, role: string, cr: string, at: number, cycleId: number, outcome: RunRec["outcome"] = "passed"): RunRec {
  return { id, agentId: `${role.toLowerCase()}-${cr.toLowerCase()}`, kind: "test", at, outcome, lane: `role:${role}`, cr, cycleId };
}

/** CR-T's runs: no session ran them. */
export function crTRuns(): RunRec[] {
  return [
    bareRun("r-t-code-1", "CODER", "CR-T", T_0, 2501),
    bareRun("r-t-code-2", "CODER", "CR-T", T_0 + HOUR, 2501, "failed"),
    bareRun("r-t-code-3", "CODER", "CR-T", T_0 + 2 * HOUR, 2501),
    bareRun("r-t-rev-1", "REVIEWER", "CR-T", T_0 + 3 * HOUR, 2502),
  ];
}

/** CR-U's coder's session. */
export function crUCoder(): SessionRec {
  return session("s-u-code", "CODER", "CR-U", U_0, U_0 + 2 * HOUR, billed(0.6), 2601);
}

/** CR-U's runs: the coder's two in its session, the reviewer's two with none. */
export function crURuns(): RunRec[] {
  return [
    ...runsOf(crUCoder(), 2, 0),
    bareRun("r-u-rev-1", "REVIEWER", "CR-U", U_0 + 3 * HOUR, 2602, "failed"),
    bareRun("r-u-rev-2", "REVIEWER", "CR-U", U_0 + 4 * HOUR, 2602),
  ];
}

export function farRecordsWithRunsOnly(): Records {
  const r = farRecords();
  const coder = crUCoder();
  return {
    ...r,
    sessions: [...r.sessions, coder],
    runs: [...r.runs, ...crTRuns(), ...crURuns()].sort((a, b) => a.at - b.at),
    states: [
      { session: coder.id, lane: coder.lane, at: U_0 + 30 * MINUTE, state: "blocked" },
      { session: coder.id, lane: coder.lane, at: U_0 + 40 * MINUTE, state: "working" },
      { session: coder.id, lane: coder.lane, at: U_0 + 90 * MINUTE, state: "blocked" },
    ],
    cycles: [
      ...r.cycles,
      { cycleId: 2501, planId: 250, cr: "CR-T", kind: "red-green", label: "T built", startedAt: T_0 - 10 * MINUTE, endedAt: T_0 + 2 * HOUR },
      { cycleId: 2502, planId: 250, cr: "CR-T", kind: "verify", label: "T reviewed", startedAt: T_0 + 150 * MINUTE, endedAt: T_0 + 3 * HOUR },
      { cycleId: 2601, planId: 260, cr: "CR-U", kind: "red-green", label: "U built", startedAt: U_0, endedAt: U_0 + 2 * HOUR },
      { cycleId: 2602, planId: 260, cr: "CR-U", kind: "verify", label: "U reviewed", startedAt: U_0 + 150 * MINUTE, endedAt: U_0 + 4 * HOUR },
    ],
    merges: [
      ...r.merges,
      { cr: "CR-T", planId: 250, commit: "t5t5t5t", at: T_0 + 4 * HOUR },
      { cr: "CR-U", planId: 260, commit: "u6u6u6u", at: U_0 + 5 * HOUR },
    ].sort((a, b) => a.at - b.at),
  };
}

export function farExtentsWithRunsOnly(): Extents {
  const e = farExtents();
  return {
    ...e,
    "cr:CR-T": { first: T_0 - 10 * MINUTE, last: T_0 + 4 * HOUR },
    "cr:CR-U": { first: U_0, last: U_0 + 5 * HOUR },
    "release:1.1.0/wave:12": { first: P0, last: T_0 + 4 * HOUR },
    "release:1.1.0/wave:13": { first: U_0, last: LAST },
  };
}

/** The queue rows of the release with CR-T and CR-U: [cr, wave]. */
export const FAR_QUEUE_WITH_RUNS_ONLY: ReadonlyArray<readonly [string, string]> = [
  ["CR-P", "12"],
  ["CR-Q", "12"],
  ["CR-T", "12"],
  ["CR-U", "13"],
  ["CR-R", "13"],
  ["CR-S", "13"],
];

/** The queue rows of the far release, every CR merged: [cr, wave]. */
export const FAR_QUEUE: ReadonlyArray<readonly [string, string]> = [
  ["CR-P", "12"],
  ["CR-Q", "12"],
  ["CR-R", "13"],
  ["CR-S", "13"],
];
