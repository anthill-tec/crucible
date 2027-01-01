// A CR whose work moved between lanes, for the Timeline's links (storyboard
// F45, the links' drawing): starts, reports back and messages with other
// projects. Pure data, with no test runner's API, so the page suites under
// happy-dom and the e2e steps in the browser share it; answered by
// tests/helpers/timeline-tab-records.ts's `stretchOf`.
//
// A message's parties are as the timeline's read maps them (`partyRead`,
// src/interactions.ts): { address, project, role?, external, projectKey?,
// orchestrator? }. This project is Sandesh's `Timeline`, its orchestrator
// `orch-1` at its registered address `Mainline - Timeline`; a track of it
// writes from `Track 1 - Timeline`. Two other projects are of this board
// (ModelB and P1, each with its key), two known only through Sandesh
// (Genesis and Parti).
//
// The scene lies inside CR-C's stretch of tests/helpers/timeline-tab-records.ts
// (T + 5 min to T + 165 min), its times as offsets from T:
//
//   sessions (each of CR-C)
//     orch-1      its own session, running from T − 2 days, $1.10 harness
//     RED         s-red, 10m–40m, done, started by orch-1: a start and a report
//                 back; a passing run at 20m
//     GREEN       s-green-1, 45m–90m, done, and s-green-2, 50m–70m, abandoned,
//                 both started by orch-1: two rows; three arrows (no report of
//                 the abandoned one)
//     VERIFY      s-verify from 95m, running, started by orch-track-2, which
//                 reports no session of its own: a start only, from a lane
//                 orchestrator:orch-track-2 of unknown cost; it passes over
//                 a failing GREEN run of 93m–95m, filed with no session
//     FIX         s-fix, 100m–120m, done, naming no dispatcher: no arrow
//   messages
//     15m   Genesis → us: "Is the board quick?"
//     25m   us → ModelB and Genesis (to several): two arrows
//     30m   ModelB → Genesis, us in copy: one arrow, from ModelB, in copy
//     35m   Genesis → Parti: between two others, no arrow
//     60m   Track 1 → us: an agent link
//     130m  Parti → us
//     140m  us → P1
//   so the other projects, by their first message: Genesis, ModelB, Parti, P1.
import { HOUR, MINUTE, ORCH, ORCH_LANE, T, harness, type MessageRec, type Records, type SessionRec } from "./timeline-tab-records";

/** A party of a message, as the timeline's read maps it. */
export interface PartyRec {
  address: string;
  project: string;
  role?: "to" | "cc";
  external: boolean;
  projectKey?: string;
  orchestrator?: string;
}

/** A message as the timeline's read gives it, its parties mapped. */
export interface LinkMessageRec extends Omit<MessageRec, "from" | "recipients"> {
  from: PartyRec;
  recipients: PartyRec[];
  inReplyTo?: number;
  answeredAt?: number;
}

export const OWN_PROJECT = "Timeline";
export const OWN_ADDRESS = "Mainline - Timeline";
export const TRACK_ADDRESS = "Track 1 - Timeline";
export const MODELB_KEY = "proj-modelb";
export const P1_KEY = "proj-p1";
export const TRACK_DISPATCHER = "orch-track-2";
export const STORE = "sandesh-store";

/** The other projects, in the order of their first message. */
export const GENESIS = { address: "Mainline - Genesis", project: "Genesis" } as const;
export const MODELB = { address: "Mainline - ModelB", project: "ModelB" } as const;
export const PARTI = { address: "Mainline - Parti", project: "Parti" } as const;
export const P1 = { address: "Mainline - P1", project: "P1" } as const;

/** The project's metadata, so the board knows its Sandesh name and address. */
export function ownMetadata(): Record<string, string> {
  return { SANDESH_PROJECT: OWN_PROJECT, SANDESH_ADDRESS: OWN_ADDRESS, WORKFLOW_ORCHESTRATOR: ORCH };
}

export function partiesOf(ownKey: string) {
  const role = (r?: "to" | "cc") => (r !== undefined ? { role: r } : {});
  return {
    us: (r?: "to" | "cc"): PartyRec => ({ address: OWN_ADDRESS, project: OWN_PROJECT, ...role(r), external: false, projectKey: ownKey, orchestrator: ORCH }),
    track: (r?: "to" | "cc"): PartyRec => ({ address: TRACK_ADDRESS, project: OWN_PROJECT, ...role(r), external: false, projectKey: ownKey }),
    modelB: (r?: "to" | "cc"): PartyRec => ({ ...MODELB, ...role(r), external: false, projectKey: MODELB_KEY, orchestrator: "orch-modelb" }),
    p1: (r?: "to" | "cc"): PartyRec => ({ ...P1, ...role(r), external: false, projectKey: P1_KEY, orchestrator: "orch-p1" }),
    genesis: (r?: "to" | "cc"): PartyRec => ({ ...GENESIS, ...role(r), external: true }),
    parti: (r?: "to" | "cc"): PartyRec => ({ ...PARTI, ...role(r), external: true }),
  };
}

/** A message of the scene, sent at T + `at`. */
export function linkMessage(id: number, at: number, from: PartyRec, recipients: PartyRec[], subject = `message ${id}`): LinkMessageRec {
  return { store: STORE, id, at: T + at, subject, from, recipients, lane: ORCH_LANE };
}

/** The records' message list holds the read's mapped parties. */
export function asMessages(messages: LinkMessageRec[]): MessageRec[] {
  return messages as unknown as MessageRec[];
}

const sessionOf = (fields: Partial<SessionRec> & Pick<SessionRec, "id" | "role" | "startedAt" | "status">): SessionRec => ({
  agentId: `${fields.role.toLowerCase()}-agent-${fields.id}`,
  lane: `role:${fields.role}`,
  cr: "CR-C",
  spend: [],
  ...fields,
});

export function linkSessions(): SessionRec[] {
  return [
    { id: "s-orch", agentId: ORCH, role: "ORCHESTRATOR", lane: ORCH_LANE, startedAt: T - 48 * HOUR, status: "running", cost: harness(1.1), spend: [] },
    sessionOf({ id: "s-red", role: "RED", startedAt: T + 10 * MINUTE, endedAt: T + 40 * MINUTE, status: "done", dispatchedBy: ORCH }),
    sessionOf({ id: "s-green-1", role: "GREEN", startedAt: T + 45 * MINUTE, endedAt: T + 90 * MINUTE, status: "done", dispatchedBy: ORCH }),
    sessionOf({ id: "s-green-2", role: "GREEN", startedAt: T + 50 * MINUTE, endedAt: T + 70 * MINUTE, status: "abandoned", dispatchedBy: ORCH }),
    sessionOf({ id: "s-verify", role: "VERIFY", startedAt: T + 95 * MINUTE, status: "running", dispatchedBy: TRACK_DISPATCHER }),
    sessionOf({ id: "s-fix", role: "FIX", startedAt: T + 100 * MINUTE, endedAt: T + 120 * MINUTE, status: "done" }),
  ];
}

export function linkScene(ownKey: string): LinkMessageRec[] {
  const p = partiesOf(ownKey);
  return [
    linkMessage(1, 15 * MINUTE, p.genesis(), [p.us("to")], "Is the board quick?"),
    linkMessage(2, 25 * MINUTE, p.us(), [p.modelB("to"), p.genesis("to")], "Which release holds the links?"),
    linkMessage(3, 30 * MINUTE, p.modelB(), [p.genesis("to"), p.us("cc")], "ModelB tells Genesis, Timeline in copy"),
    linkMessage(4, 35 * MINUTE, p.genesis(), [p.parti("to")], "between two other projects"),
    linkMessage(5, 60 * MINUTE, p.track(), [p.us("to")], "the track asks its mainline"),
    linkMessage(6, 130 * MINUTE, p.parti(), [p.us("to")], "Parti writes in"),
    linkMessage(7, 140 * MINUTE, p.us(), [p.p1("to")], "To P1, on this board"),
  ];
}

/** A GREEN run from 93m to 95m, its tick at its finish under the VERIFY start at 95m, which passes over it on its way down. */
export const GREEN_RUN_UNDER = "r-green-under";

/** The scene's records: its sessions, a passing RED run at 20m, a failing GREEN run under the VERIFY start, its messages. */
export function linkRecords(ownKey: string, messages: LinkMessageRec[] = linkScene(ownKey)): Records {
  return {
    reach: { first: T - 48 * HOUR, wholeSince: {} },
    sessions: linkSessions(),
    runs: [
      { id: "r-red-1", agentId: "red-agent-s-red", kind: "test", at: T + 20 * MINUTE, outcome: "passed", lane: "role:RED", session: "s-red", cr: "CR-C", tier: "unit", total: 12, failed: 0, durationMs: 40_000 },
      { id: GREEN_RUN_UNDER, agentId: "green-agent-s-green-1", kind: "test", at: T + 95 * MINUTE, outcome: "failed", lane: "role:GREEN", cr: "CR-C", tier: "unit", total: 30, failed: 2, durationMs: 2 * MINUTE },
    ],
    states: [],
    cycles: [],
    merges: [],
    events: [],
    gates: [],
    messages: asMessages(messages),
  };
}
