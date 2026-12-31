// Every link the Timeline draws is an arrow pointing at who received it, of
// one of three kinds:
//
//   - a start: from the lane of the session's `dispatchedBy` to the session's
//     lane, at `startedAt`; none where a session names no dispatcher;
//   - a report back: from the session's lane to its dispatcher's, at
//     `endedAt`, for a session that ended by itself (`done`); none for one
//     running, abandoned, or of unknown end;
//   - a message: at its `at`, one for each party at the other end from this
//     project: sent by us, one to each recipient that isn't the sender; sent
//     to us, or to us in copy, one from the sender; none between two other
//     projects.
//
// Between this project's own addresses a link is an agent link; with another
// project, an other projects link. Arrows of the same two lanes, kind and
// direction, taken in order of time, join: a group starts at its first arrow
// and takes every next one within 14 px of the FIRST (not of the one before).
// The lanes of other projects stand in the order of their first message.
//
// The pure functions of public/app-logic.mjs (the contract this suite sets):
//
//   TIMELINE_JOIN_PX   14, the one constant of the joining.
//   timelineLinks({ sessions, messages }, projectKey)
//     every link of the records, in order of time (a tie in the records'
//     order), each
//       { kind: "start" | "report" | "message", among: "agents" | "projects",
//         from, to, at,
//         session?  (a start's or a report's session id),
//         message?: { store, id }, subject?, cc? (a message's; `cc` true when
//                   the receiving party had it in copy) }
//     `from` and `to` are lane ids:
//       orchestrator:<id>   a dispatcher's own id's lane; and this project's
//                           registered address, whose party carries its
//                           `orchestrator` (the read's own message lane);
//       address:<address>   an address of this project that isn't its
//                           registered one (a track's);
//       project:<address>   a party of another project, on this board or
//                           known only through Sandesh;
//       a session's own lane for a start's head and a report's tail.
//   timelineOtherProjects(messages, projectKey)
//     the other projects' parties that a link reaches, once each by address,
//     in order of their first message:
//       { lane: "project:<address>", address, project, projectKey? }
//     (`projectKey` only for a project of this board).
//   timelineJoinLinks(links, view, widthPx)
//     the arrows as drawn over `view` ({ since, until }) `widthPx` wide, in
//     order of time: { kind, among, from, to, at, last, links } — `at` the
//     first's time, `last` the last's, `links` the joined links in time order.
//
// A party is as the timeline's read maps it (src/interactions.ts,
// `partyRead`): { address, project, role?, external, projectKey?,
// orchestrator? }.
import { describe, expect, test } from "bun:test";
import { TIMELINE_JOIN_PX, timelineJoinLinks, timelineLinks, timelineOtherProjects } from "../../public/app-logic.mjs";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const T = Date.UTC(2026, 11, 28, 6, 0, 0);

const OUR_KEY = "proj-crucible";
const ORCH = "orch-1";
const ORCH_LANE = `orchestrator:${ORCH}`;
const MODELB_KEY = "proj-modelb";
const P1_KEY = "proj-p1";

interface Party {
  address: string;
  project: string;
  role?: string;
  external: boolean;
  projectKey?: string;
  orchestrator?: string;
}

/** Our project at its registered address; a track's address of ours; two projects of this board; two known only through Sandesh. */
const us = (role?: string): Party => ({
  address: "Mainline - Crucible",
  project: "Crucible",
  ...(role !== undefined ? { role } : {}),
  external: false,
  projectKey: OUR_KEY,
  orchestrator: ORCH,
});
const track = (role?: string): Party => ({
  address: "Track 1 - Crucible",
  project: "Crucible",
  ...(role !== undefined ? { role } : {}),
  external: false,
  projectKey: OUR_KEY,
});
const modelB = (role?: string): Party => ({
  address: "Mainline - ModelB",
  project: "ModelB",
  ...(role !== undefined ? { role } : {}),
  external: false,
  projectKey: MODELB_KEY,
  orchestrator: "orch-modelb",
});
const p1 = (role?: string): Party => ({
  address: "Mainline - P1",
  project: "P1",
  ...(role !== undefined ? { role } : {}),
  external: false,
  projectKey: P1_KEY,
  orchestrator: "orch-p1",
});
const genesis = (role?: string): Party => ({
  address: "Mainline - Genesis",
  project: "Genesis",
  ...(role !== undefined ? { role } : {}),
  external: true,
});
const parti = (role?: string): Party => ({
  address: "Mainline - Parti",
  project: "Parti",
  ...(role !== undefined ? { role } : {}),
  external: true,
});

interface Message {
  store: string;
  id: number;
  at: number;
  subject: string;
  from: Party;
  recipients: Party[];
  lane: string;
}

const STORE = "store-a";
const message = (id: number, at: number, from: Party, recipients: Party[], subject = `message ${id}`): Message => ({
  store: STORE,
  id,
  at,
  subject,
  from,
  recipients,
  lane: ORCH_LANE,
});

interface Session {
  id: string;
  agentId: string;
  role: string;
  lane: string;
  startedAt: number;
  endedAt?: number;
  status: "running" | "done" | "abandoned" | "unknown";
  dispatchedBy?: string;
  spend: [];
}

const session = (id: string, role: string, startedAt: number, endedAt: number | undefined, status: Session["status"], dispatchedBy?: string): Session => ({
  id,
  agentId: `${role.toLowerCase()}-agent`,
  role,
  lane: `role:${role}`,
  startedAt,
  ...(endedAt !== undefined ? { endedAt } : {}),
  status,
  ...(dispatchedBy !== undefined ? { dispatchedBy } : {}),
  spend: [],
});

const PROJECTS = "projects";
const AGENTS = "agents";

describe("a start and a report back are arrows between a session and the one that started it", () => {
  test("a session that names its dispatcher is started by an arrow from the dispatcher's own lane to the session's, at its start", () => {
    const red = session("s-red", "RED", T + 5 * MINUTE, T + 20 * MINUTE, "running", ORCH);
    expect(timelineLinks({ sessions: [red], messages: [] }, OUR_KEY)).toEqual([
      { kind: "start", among: AGENTS, from: ORCH_LANE, to: "role:RED", at: T + 5 * MINUTE, session: "s-red" },
    ]);
  });

  test("a session that ended by itself reports back by an arrow from its lane to its dispatcher's, at its end", () => {
    const green = session("s-green", "GREEN", T + 10 * MINUTE, T + 40 * MINUTE, "done", ORCH);
    expect(timelineLinks({ sessions: [green], messages: [] }, OUR_KEY)).toEqual([
      { kind: "start", among: AGENTS, from: ORCH_LANE, to: "role:GREEN", at: T + 10 * MINUTE, session: "s-green" },
      { kind: "report", among: AGENTS, from: "role:GREEN", to: ORCH_LANE, at: T + 40 * MINUTE, session: "s-green" },
    ]);
  });

  test("a session running, abandoned, or of unknown end reports nothing back; it is only started", () => {
    const sessions = [
      session("s-run", "RED", T, undefined, "running", ORCH),
      session("s-gone", "GREEN", T + MINUTE, T + 30 * MINUTE, "abandoned", ORCH),
      session("s-unknown", "VERIFY", T + 2 * MINUTE, undefined, "unknown", ORCH),
    ];
    const links = timelineLinks({ sessions, messages: [] }, OUR_KEY);
    expect(links.map((l: { kind: string; session?: string }) => `${l.kind}:${l.session}`)).toEqual(["start:s-run", "start:s-gone", "start:s-unknown"]);
  });

  test("a session that names no dispatcher is neither started nor reports back by an arrow", () => {
    const sessions = [session("s-alone", "FIX", T, T + HOUR, "done"), session("s-orch", "orchestrator", T - HOUR, undefined, "running")];
    expect(timelineLinks({ sessions, messages: [] }, OUR_KEY)).toEqual([]);
  });

  test("a dispatcher of no session of its own still has its own id's lane at the arrow's tail", () => {
    const fix = session("s-fix", "FIX", T + 3 * MINUTE, T + 9 * MINUTE, "done", "track-orch-2");
    const links = timelineLinks({ sessions: [fix], messages: [] }, OUR_KEY);
    expect(links.map((l: { from: string; to: string }) => [l.from, l.to])).toEqual([
      ["orchestrator:track-orch-2", "role:FIX"],
      ["role:FIX", "orchestrator:track-orch-2"],
    ]);
  });
});

describe("a message is one arrow for each party at the other end from this project", () => {
  test("a message we send to two projects is two arrows, one to each, from our orchestrator's lane", () => {
    const sent = message(1, T + 7 * MINUTE, us(), [genesis("to"), modelB("to")], "Does the board answer within a second?");
    expect(timelineLinks({ sessions: [], messages: [sent] }, OUR_KEY)).toEqual([
      {
        kind: "message",
        among: PROJECTS,
        from: ORCH_LANE,
        to: "project:Mainline - Genesis",
        at: T + 7 * MINUTE,
        message: { store: STORE, id: 1 },
        subject: "Does the board answer within a second?",
        cc: false,
      },
      {
        kind: "message",
        among: PROJECTS,
        from: ORCH_LANE,
        to: "project:Mainline - ModelB",
        at: T + 7 * MINUTE,
        message: { store: STORE, id: 1 },
        subject: "Does the board answer within a second?",
        cc: false,
      },
    ]);
  });

  test("a message sent to us is one arrow from its sender to our lane, and one we only had in copy is drawn too and says so", () => {
    const asked = message(2, T + 8 * MINUTE, genesis(), [us("to")]);
    const copied = message(3, T + 9 * MINUTE, modelB(), [genesis("to"), us("cc")]);
    expect(timelineLinks({ sessions: [], messages: [asked, copied] }, OUR_KEY)).toEqual([
      { kind: "message", among: PROJECTS, from: "project:Mainline - Genesis", to: ORCH_LANE, at: T + 8 * MINUTE, message: { store: STORE, id: 2 }, subject: "message 2", cc: false },
      { kind: "message", among: PROJECTS, from: "project:Mainline - ModelB", to: ORCH_LANE, at: T + 9 * MINUTE, message: { store: STORE, id: 3 }, subject: "message 3", cc: true },
    ]);
  });

  test("a message between two other projects is no arrow at all", () => {
    const between = message(4, T + 10 * MINUTE, genesis(), [modelB("to"), parti("cc")]);
    expect(timelineLinks({ sessions: [], messages: [between] }, OUR_KEY)).toEqual([]);
  });

  test("a message between this project's own addresses is an agent link, a track's address on a lane named by it; none goes back to its sender", () => {
    const fromTrack = message(5, T + 11 * MINUTE, track(), [us("to"), track("cc")]);
    const toTrack = message(6, T + 12 * MINUTE, us(), [track("to"), us("cc"), p1("to")]);
    expect(timelineLinks({ sessions: [], messages: [fromTrack, toTrack] }, OUR_KEY)).toEqual([
      { kind: "message", among: AGENTS, from: "address:Track 1 - Crucible", to: ORCH_LANE, at: T + 11 * MINUTE, message: { store: STORE, id: 5 }, subject: "message 5", cc: false },
      { kind: "message", among: AGENTS, from: ORCH_LANE, to: "address:Track 1 - Crucible", at: T + 12 * MINUTE, message: { store: STORE, id: 6 }, subject: "message 6", cc: false },
      { kind: "message", among: PROJECTS, from: ORCH_LANE, to: "project:Mainline - P1", at: T + 12 * MINUTE, message: { store: STORE, id: 6 }, subject: "message 6", cc: false },
    ]);
  });

  test("the links of a stretch come in order of time, starts, reports and messages together", () => {
    const red = session("s-red", "RED", T + 5 * MINUTE, T + 15 * MINUTE, "done", ORCH);
    const asked = message(7, T + 10 * MINUTE, genesis(), [us("to")]);
    const links = timelineLinks({ sessions: [red], messages: [asked] }, OUR_KEY);
    expect(links.map((l: { kind: string; at: number }) => [l.kind, l.at - T])).toEqual([
      ["start", 5 * MINUTE],
      ["message", 10 * MINUTE],
      ["report", 15 * MINUTE],
    ]);
  });
});

describe("the lanes of other projects stand in the order of their first message", () => {
  test("each other project a link reaches is one lane named by its address, in order of its first message; one of this board keeps its key, one known only through Sandesh none", () => {
    const messages = [
      message(10, T + 1 * MINUTE, modelB(), [us("to")]),
      message(11, T + 2 * MINUTE, us(), [genesis("to"), parti("cc")]),
      message(12, T + 3 * MINUTE, genesis(), [{ address: "Mainline - Zeta", project: "Zeta", role: "to", external: true }]),
      message(13, T + 4 * MINUTE, track(), [us("to")]),
      message(14, T + 5 * MINUTE, modelB(), [us("to")]),
    ];
    expect(timelineOtherProjects(messages, OUR_KEY)).toEqual([
      { lane: "project:Mainline - ModelB", address: "Mainline - ModelB", project: "ModelB", projectKey: MODELB_KEY },
      { lane: "project:Mainline - Genesis", address: "Mainline - Genesis", project: "Genesis" },
      { lane: "project:Mainline - Parti", address: "Mainline - Parti", project: "Parti" },
    ]);
  });

  test("with no message to or from another project, no other project stands", () => {
    expect(timelineOtherProjects([message(15, T, track(), [us("to")])], OUR_KEY)).toEqual([]);
  });
});

// ── the joining ────────────────────────────────────────────────────────────

interface Link {
  kind: string;
  among: string;
  from: string;
  to: string;
  at: number;
  message?: { store: string; id: number };
}
interface Group {
  kind: string;
  among: string;
  from: string;
  to: string;
  at: number;
  last: number;
  links: Link[];
}

/** A message link from Genesis to our orchestrator at `at`, its id `id`. */
const asked = (id: number, at: number): Link => ({
  kind: "message",
  among: PROJECTS,
  from: "project:Mainline - Genesis",
  to: ORCH_LANE,
  at,
  message: { store: STORE, id },
});

/** An hour 1,100 px wide: 14 px stand for 45.8 seconds. */
const HOUR_VIEW = { since: T, until: T + HOUR };
const WIDE = 1_100;

describe("arrows too close to tell apart join, within 14 px of the first", () => {
  test("the joining's one constant is 14 px", () => {
    expect(TIMELINE_JOIN_PX).toBe(14);
  });

  test("arrows within 14 px of the first are one arrow at the first's place; the next beyond them starts a group of its own, though it stands close to the one before", () => {
    const links = [asked(1, T), asked(2, T + 30 * SECOND), asked(3, T + 40 * SECOND), asked(4, T + 60 * SECOND), asked(5, T + 90 * SECOND)];
    const groups = timelineJoinLinks(links, HOUR_VIEW, WIDE) as Group[];
    expect(groups.map((g) => ({ at: g.at - T, last: g.last - T, ids: g.links.map((l) => l.message!.id) }))).toEqual([
      { at: 0, last: 40 * SECOND, ids: [1, 2, 3] },
      { at: 60 * SECOND, last: 90 * SECOND, ids: [4, 5] },
    ]);
    expect(groups.map((g) => [g.kind, g.among, g.from, g.to])).toEqual([
      ["message", PROJECTS, "project:Mainline - Genesis", ORCH_LANE],
      ["message", PROJECTS, "project:Mainline - Genesis", ORCH_LANE],
    ]);
  });

  test("an arrow alone is a group of one, at its own place", () => {
    const groups = timelineJoinLinks([asked(1, T + 10 * MINUTE), asked(2, T + 20 * MINUTE)], HOUR_VIEW, WIDE) as Group[];
    expect(groups.map((g) => ({ at: g.at - T, last: g.last - T, n: g.links.length }))).toEqual([
      { at: 10 * MINUTE, last: 10 * MINUTE, n: 1 },
      { at: 20 * MINUTE, last: 20 * MINUTE, n: 1 },
    ]);
  });

  test("arrows of other lanes, another kind or the other direction never join, however close", () => {
    const at = T + 5 * MINUTE;
    const answer: Link = { ...asked(2, at), from: ORCH_LANE, to: "project:Mainline - Genesis" };
    const toModelB: Link = { ...asked(3, at), from: "project:Mainline - ModelB" };
    const start: Link = { kind: "start", among: AGENTS, from: ORCH_LANE, to: "role:RED", at };
    const report: Link = { kind: "report", among: AGENTS, from: "role:RED", to: ORCH_LANE, at };
    const groups = timelineJoinLinks([asked(1, at), answer, toModelB, start, report], HOUR_VIEW, WIDE) as Group[];
    expect(groups).toHaveLength(5);
    for (const g of groups) expect(g.links, `${g.kind} ${g.from} → ${g.to}`).toHaveLength(1);
  });

  test("zoomed in, the same arrows part: an hour's group of three is three arrows over five minutes", () => {
    const links = [asked(1, T), asked(2, T + 30 * SECOND), asked(3, T + 40 * SECOND)];
    const close = timelineJoinLinks(links, { since: T - MINUTE, until: T + 4 * MINUTE }, WIDE) as Group[];
    expect(close.map((g) => g.links.length)).toEqual([1, 1, 1]);
  });

  test("arrows of the same second stay joined at every zoom", () => {
    const links = [asked(1, T + MINUTE), asked(2, T + MINUTE), asked(3, T + MINUTE)];
    const close = timelineJoinLinks(links, { since: T, until: T + 5 * MINUTE }, WIDE) as Group[];
    expect(close.map((g) => g.links.length)).toEqual([3]);
  });
});

// ── real numbers: nine hours with 105 message arrows ──────────────────────

/** A fixed sequence of numbers in [0, 1), the same on every run. */
function sequence(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1_103_515_245 + 12_345) % 2_147_483_648;
    return s / 2_147_483_648;
  };
}

/**
 * Nine hours of a busy CR's messages, as this board's CR-CRU-342 had: our
 * orchestrator and three other projects, in bursts of quick exchanges (a few
 * seconds to a few minutes apart) with quiet spells between; 95 messages, ten
 * of them sent by us to two projects at once: 105 arrows.
 */
function nineHours(): Message[] {
  const next = sequence(342);
  const others = [genesis, modelB, parti];
  const out: Message[] = [];
  let at = T;
  for (let i = 0; i < 95; i++) {
    at += next() < 0.2 ? Math.floor(10 * MINUTE + next() * 20 * MINUTE) : Math.floor(2 * SECOND + next() * 90 * SECOND);
    const other = others[Math.floor(next() * others.length)]!;
    // The 5th, 14th, … 86th: ten messages we send to two projects at once.
    if (i % 9 === 4) {
      const second = others[(others.indexOf(other) + 1) % others.length]!;
      out.push(message(i + 1, at, us(), [other("to"), second("to")]));
    } else out.push(next() < 0.5 ? message(i + 1, at, us(), [other("to")]) : message(i + 1, at, other(), [us("to")]));
  }
  return out;
}

describe("nine hours with 105 message arrows", () => {
  test("the records give 105 message arrows over nine hours", () => {
    const messages = nineHours();
    const links = timelineLinks({ sessions: [], messages }, OUR_KEY) as Link[];
    expect(links).toHaveLength(105);
    expect(messages.at(-1)!.at - T, "the last is sent within the nine hours, at 8.9 hours").toBeLessThanOrEqual(9 * HOUR);
    expect(messages.at(-1)!.at - T).toBeGreaterThan(8 * HOUR);
  });

  for (const widthPx of [1_100, 1_600]) {
    test(`over the nine hours ${widthPx} px wide, no two arrows of the same kind, lanes and direction stand within 14 px of each other, and their numbers add up to 105`, () => {
      const links = timelineLinks({ sessions: [], messages: nineHours() }, OUR_KEY) as Link[];
      const view = { since: T, until: T + 9 * HOUR };
      const groups = timelineJoinLinks(links, view, widthPx) as Group[];
      const x = (t: number): number => ((t - view.since) / (view.until - view.since)) * widthPx;

      expect(groups.reduce((n, g) => n + g.links.length, 0), "the numbers add up to 105").toBe(105);
      const keyOf = (l: Link): string => `${l.message!.id}>${l.to}`;
      expect(new Set(groups.flatMap((g) => g.links.map(keyOf))).size, "each arrow is in one group").toBe(105);
      expect(groups.length, "some arrows were close enough to join").toBeLessThan(105);
      const tooClose: string[] = [];
      for (let i = 0; i < groups.length; i++) {
        for (let j = i + 1; j < groups.length; j++) {
          const [a, b] = [groups[i]!, groups[j]!];
          if (a.kind !== b.kind || a.from !== b.from || a.to !== b.to) continue;
          if (Math.abs(x(a.at) - x(b.at)) < 14) tooClose.push(`${a.from}→${a.to} at ${x(a.at).toFixed(1)} and ${x(b.at).toFixed(1)}`);
        }
      }
      expect(tooClose).toEqual([]);
      for (const g of groups) {
        for (const l of g.links) {
          expect([l.kind, l.from, l.to], "a group holds its own kind and lanes").toEqual([g.kind, g.from, g.to]);
          expect(x(l.at) - x(g.at), "each within 14 px of its group's first").toBeLessThanOrEqual(14);
        }
      }
    });
  }
});
