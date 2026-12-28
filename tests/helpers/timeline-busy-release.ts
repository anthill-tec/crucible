// The busiest release the board is likely to hold, as the Timeline's records:
// some 1,700 sessions, 2,600 runs and 8,000 state changes over ten days, with
// the cycles, merges, orchestrator events and messages such a release brings.
// Every record is placed by arithmetic from its index, so every run of a suite
// draws the same release. Pure data, with no test runner's API: the e2e steps
// answer the timeline's reads from it in the browser's network layer.
import {
  DAY,
  HOUR,
  MINUTE,
  billed,
  notional,
  type CycleRec,
  type EventRec,
  type MergeRec,
  type MessageRec,
  type Records,
  type RunRec,
  type SessionRec,
  type StateRec,
} from "./timeline-tab-records";

export const BUSY_SESSIONS = 1_700;
export const BUSY_RUNS = 2_600;
export const BUSY_STATES = 8_000;
const CYCLES = 340;
const EVENTS = 400;
const MESSAGES = 200;

const ROLES = ["RED", "GREEN", "VERIFY", "FIX", "DOCS"] as const;
export const BUSY_ORCH = "orch-busy";
export const BUSY_ORCH_LANE = `orchestrator:${BUSY_ORCH}`;
const STATES = ["working", "blocked", "reviewing"] as const;

export interface BusyRelease {
  records: Records;
  /** The release's first and last instant of record. */
  extent: { first: number; last: number };
}

/** The busy release whose last record is five minutes before `now`, `days` long (ten by default; two months for the longest release). */
export function busyRelease(now: number, days = 10): BusyRelease {
  const last = now - 5 * MINUTE;
  const first = last - days * DAY;
  const span = last - first;

  const perLane = BUSY_SESSIONS / ROLES.length;
  const step = Math.floor(span / perLane);
  const sessions: SessionRec[] = [
    {
      id: "s-orch-busy",
      agentId: BUSY_ORCH,
      role: "ORCHESTRATOR",
      lane: BUSY_ORCH_LANE,
      startedAt: first,
      status: "running",
      cost: billed(4.2),
      spend: [],
    },
  ];
  for (let i = 0; i < BUSY_SESSIONS; i++) {
    const role = ROLES[i % ROLES.length]!;
    const k = Math.floor(i / ROLES.length);
    const startedAt = first + k * step + (i % ROLES.length) * 3 * MINUTE;
    const length = 20 * MINUTE + ((i * 7) % 30) * MINUTE;
    const running = k === perLane - 1;
    sessions.push({
      id: `s-busy-${i}`,
      agentId: `${role.toLowerCase()}-${k}`,
      role,
      lane: `role:${role}`,
      startedAt,
      ...(running ? {} : { endedAt: Math.min(startedAt + length, last) }),
      status: running ? "running" : i % 41 === 0 ? "abandoned" : "done",
      cr: `CR-BUSY-${Math.floor(k / 5)}`,
      cycleId: 5000 + Math.floor(k / 5),
      dispatchedBy: BUSY_ORCH,
      cap: { costUsd: 2 },
      ...(i % 29 === 0 ? {} : { cost: i % 3 === 0 ? notional(0.1 + (i % 10) * 0.05) : billed(0.1 + (i % 10) * 0.05) }),
      spend: [],
    });
  }
  const worked = sessions.slice(1);

  const runs: RunRec[] = [];
  for (let j = 0; runs.length < BUSY_RUNS; j++) {
    const s = worked[j % worked.length]!;
    const at = s.startedAt + (((j * 13) % 18) + 1) * MINUTE;
    runs.push({
      id: `r-busy-${j}`,
      agentId: s.agentId,
      kind: j % 5 === 0 ? "compile" : "test",
      at,
      outcome: j % 17 === 0 ? "aborted" : j % 9 === 0 ? "failed" : "passed",
      lane: s.lane,
      session: s.id,
      ...(s.cr !== undefined ? { cr: s.cr } : {}),
      ...(s.cycleId !== undefined ? { cycleId: s.cycleId } : {}),
    });
  }

  const states: StateRec[] = [];
  for (let m = 0; states.length < BUSY_STATES; m++) {
    const s = worked[m % worked.length]!;
    const at = s.startedAt + (((m * 7) % 18) + 1) * MINUTE + (m % 4) * 10_000;
    states.push({ session: s.id, lane: s.lane, at, state: STATES[m % STATES.length]! });
  }

  const cycleStep = Math.floor(span / CYCLES);
  const cycles: CycleRec[] = [];
  const merges: MergeRec[] = [];
  for (let c = 0; c < CYCLES; c++) {
    const startedAt = first + c * cycleStep;
    const kind = c % 3 === 0 ? "red-green" : c % 3 === 1 ? "verify" : "fix";
    cycles.push({
      cycleId: 5000 + c,
      planId: 900 + Math.floor(c / 5),
      cr: `CR-BUSY-${Math.floor(c / 5)}`,
      kind,
      label: `${kind} ${c}`,
      startedAt,
      endedAt: Math.min(startedAt + 30 * MINUTE + (c % 4) * 10 * MINUTE, last),
    });
    if (c % 5 === 4) merges.push({ cr: `CR-BUSY-${Math.floor(c / 5)}`, planId: 900 + Math.floor(c / 5), commit: `c${c}`, at: startedAt + 40 * MINUTE });
  }

  const events: EventRec[] = [];
  for (let e = 0; e < EVENTS; e++) {
    events.push({ id: 90_000 + e, type: e % 2 === 0 ? "dispatched" : "ruling-asked", reporter: BUSY_ORCH, lane: BUSY_ORCH_LANE, at: first + Math.floor((e * span) / EVENTS) + 7 * MINUTE });
  }
  const messages: MessageRec[] = [];
  for (let n = 0; n < MESSAGES; n++) {
    messages.push({
      store: "sandesh",
      id: 80_000 + n,
      at: first + Math.floor((n * span) / MESSAGES) + 11 * MINUTE,
      subject: `report ${n}`,
      from: { address: "Mainline - Busy", project: "Busy" },
      recipients: [{ address: "Track 1 - Busy", project: "Busy" }],
      lane: BUSY_ORCH_LANE,
    });
  }

  return {
    records: {
      reach: { first: first - 2 * HOUR, wholeSince: { runs: first - HOUR, telemetry: now - 3 * DAY } },
      sessions,
      runs,
      states,
      cycles,
      merges,
      events,
      messages,
    },
    extent: { first, last },
  };
}
