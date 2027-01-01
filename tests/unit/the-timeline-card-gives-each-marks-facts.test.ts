// The facts a card under the cursor gives for each kind of mark, as pure
// functions of public/app-logic.mjs (the contract this suite sets). What
// isn't known is `null`, never a guess; every word from outside is passed on
// whole, as it came.
//
//   timelineMessageFacts(message, messages)
//     a message as the timeline's read gives it, and the messages the page
//     holds → { subject, from, to, cc, at, answers, answeredAt }:
//       subject     the subject whole, as the board stored it;
//       from        { address, project } of its sender;
//       to, cc      its recipients by role ("cc", else "to"), each
//                   { address, project }, in the message's order;
//       answers     null when it answers none; { subject } of the message it
//                   answers (same store, that id) where the page holds it;
//                   { subject: null } where it doesn't;
//       answeredAt  when it was first answered, or null: no answer on record.
//   timelineLinkFacts(group)
//     an arrow as timelineJoinLinks gives it, one or joined →
//     { kind, from, to, toCount, fromCount, first, last, items }: how many
//     arrive at `to` and at `from`, the first's and the last's time, and
//     every one of them in time order as { at, from, to, subject } (a
//     message's subject, null for a start or a report), none left out.
//   timelineHandoffFacts(link, sessions)
//     a start or a report back → a start { kind: "start", who, whom, role,
//     at }: the dispatcher's lane, the agent started and its role; a report
//     { kind: "report", who, whom, at, ended, lengthMs, cost }: the agent
//     reporting, the lane it reports to, how its session ended, how long it
//     ran and its cost (null when unknown).
//   timelineRunFacts(run)
//     → { suite, total, passed, failed, lengthMs, agentId, cycleId, cr,
//     outcome }: its tier, else its kind; its tests in numbers; how long it
//     took; whose; its cycle and CR. Each unknown null.
//   timelineSessionFacts(session, runs, now)
//     → { role, agentId, model, startedAt, endedAt, ended, cost, capUsd,
//     runs, failed }: `endedAt` null while it runs, `ended` its status
//     ("running" while it runs), `model` null when nobody said, `cost` its
//     cost or null, `capUsd` its cap or null, and how many of `runs` are its
//     own and how many of those failed.
//
// Each function is looked up by name, so each test fails on its own while it
// is missing. The groups are made by the present timelineLinks and
// timelineJoinLinks, so their shape is the page's own.
import { describe, expect, test } from "bun:test";
import * as logic from "../../public/app-logic.mjs";
import { HOUR, MINUTE, ORCH, ORCH_LANE, T, billed, type RunRec, type SessionRec } from "../helpers/timeline-tab-records";
import { GENESIS, MODELB, linkMessage, linkRecords, linkScene, partiesOf, type LinkMessageRec } from "../helpers/timeline-links-records";

interface Party {
  address: string;
  project: string;
}
interface MessageFacts {
  subject: string;
  from: Party;
  to: Party[];
  cc: Party[];
  at: number;
  answers: null | { subject: string | null };
  answeredAt: number | null;
}
interface Link {
  kind: string;
  from: string;
  to: string;
  at: number;
  session?: string;
  subject?: string;
}
interface Group {
  kind: string;
  from: string;
  to: string;
  at: number;
  last: number;
  links: Link[];
}
interface LinkFacts {
  kind: string;
  from: string;
  to: string;
  toCount: number;
  fromCount: number;
  first: number;
  last: number;
  items: Array<{ at: number; from: string; to: string; subject: string | null }>;
}
interface CardLogic {
  timelineLinks(records: unknown, projectKey: string): Link[];
  timelineJoinLinks(links: Link[], view: { since: number; until: number }, widthPx: number): Group[];
  timelineMessageFacts(message: LinkMessageRec, messages: readonly LinkMessageRec[]): MessageFacts;
  timelineLinkFacts(group: Group): LinkFacts;
  timelineHandoffFacts(link: Link, sessions: readonly SessionRec[]): Record<string, unknown>;
  timelineRunFacts(run: RunRec): Record<string, unknown>;
  timelineSessionFacts(session: SessionRec, runs: readonly RunRec[], now: number): Record<string, unknown>;
}
const L = logic as unknown as CardLogic;
const messageFacts: CardLogic["timelineMessageFacts"] = (...a) => L.timelineMessageFacts(...a);
const linkFacts: CardLogic["timelineLinkFacts"] = (...a) => L.timelineLinkFacts(...a);
const handoffFacts: CardLogic["timelineHandoffFacts"] = (...a) => L.timelineHandoffFacts(...a);
const runFacts: CardLogic["timelineRunFacts"] = (...a) => L.timelineRunFacts(...a);
const sessionFacts: CardLogic["timelineSessionFacts"] = (...a) => L.timelineSessionFacts(...a);

const KEY = "proj-own";
const p = partiesOf(KEY);
const bare = (parties: Party[]): Party[] => parties.map((x) => ({ address: x.address, project: x.project }));
const OWN = { address: "Mainline - Timeline", project: "Timeline" };

describe("a message's card gives its subject, its parties, when, what it answers and when it was answered", () => {
  test("a message to two, one of them in copy: the subject whole, from whom, to whom and who had a copy, by address and project", () => {
    const m = linkMessage(3, 30 * MINUTE, p.modelB(), [p.genesis("to"), p.us("cc")], "ModelB tells Genesis, Timeline in copy");
    const facts = messageFacts(m, [m]);
    expect(facts.subject).toBe("ModelB tells Genesis, Timeline in copy");
    expect(facts.from).toEqual({ address: MODELB.address, project: MODELB.project } as Party);
    expect(bare(facts.to)).toEqual([{ address: GENESIS.address, project: GENESIS.project }]);
    expect(bare(facts.cc)).toEqual([OWN]);
    expect(facts.at).toBe(T + 30 * MINUTE);
  });

  test("a recipient of no role stands among those it went to, in the message's order", () => {
    const m = linkMessage(9, 20 * MINUTE, p.us(), [p.modelB(), p.genesis("to"), p.parti()]);
    const facts = messageFacts(m, [m]);
    expect(bare(facts.to).map((x) => x.address)).toEqual(["Mainline - ModelB", "Mainline - Genesis", "Mainline - Parti"]);
    expect(facts.cc).toEqual([]);
  });

  test("one that answers none, and none has answered: no answer either way", () => {
    const m = linkMessage(1, 15 * MINUTE, p.genesis(), [p.us("to")], "Is the board quick?");
    const facts = messageFacts(m, [m]);
    expect(facts.answers).toBeNull();
    expect(facts.answeredAt).toBeNull();
  });

  test("one that answers a message the page holds gives that message's subject, and when it was first answered", () => {
    const asked = { ...linkMessage(1, 15 * MINUTE, p.genesis(), [p.us("to")], "Is the board quick?"), answeredAt: T + 25 * MINUTE };
    const answer = { ...linkMessage(2, 25 * MINUTE, p.us(), [p.genesis("to")], "Yes, within a second"), inReplyTo: 1, answeredAt: T + 40 * MINUTE };
    expect(messageFacts(answer, [asked, answer]).answers).toEqual({ subject: "Is the board quick?" });
    expect(messageFacts(answer, [asked, answer]).answeredAt).toBe(T + 40 * MINUTE);
    expect(messageFacts(asked, [asked, answer]).answeredAt).toBe(T + 25 * MINUTE);
  });

  test("one that answers a message the page doesn't hold says it answers an earlier one, with no subject", () => {
    const answer = { ...linkMessage(2, 25 * MINUTE, p.us(), [p.genesis("to")]), inReplyTo: 9999 };
    expect(messageFacts(answer, [answer]).answers).toEqual({ subject: null });
  });

  test("the message it answers is looked up in its own store: the same id in another store is not it", () => {
    const other = { ...linkMessage(1, 10 * MINUTE, p.genesis(), [p.us("to")], "of another store"), store: "another-store" };
    const answer = { ...linkMessage(2, 25 * MINUTE, p.us(), [p.genesis("to")]), inReplyTo: 1 };
    expect(messageFacts(answer, [other, answer]).answers).toEqual({ subject: null });
    const own = linkMessage(1, 12 * MINUTE, p.genesis(), [p.us("to")], "of its own store");
    expect(messageFacts(answer, [other, own, answer]).answers).toEqual({ subject: "of its own store" });
  });

  test("a subject of a thousand characters, of markup and of other scripts, is given whole and as it came", () => {
    const long = `${"ऑ".repeat(10)}<b>&amp;</b> "q" ${"x".repeat(1000)}`.slice(0, 1000);
    expect(long.length).toBe(1000);
    const m = linkMessage(5, 60 * MINUTE, p.genesis(), [p.us("to")], long);
    expect(messageFacts(m, [m]).subject).toBe(long);
    const addressed = linkMessage(6, 61 * MINUTE, { ...p.genesis(), address: `<i>odd</i> ${"a".repeat(200)}` }, [p.us("to")]);
    expect(messageFacts(addressed, [addressed]).from.address).toBe(`<i>odd</i> ${"a".repeat(200)}`);
  });
});

describe("an arrow's card gives how many went each way, the first and last time, and every one in time order", () => {
  /** The scene's messages between us and Genesis, joined over a view of `viewMs` on 1,000 px. */
  function genesisGroups(messages: LinkMessageRec[], viewMs: number): Group[] {
    const links = L.timelineLinks(linkRecords(KEY, messages), KEY);
    return L.timelineJoinLinks(links, { since: T, until: T + viewMs }, 1_000).filter((g) => g.kind === "message" && [g.from, g.to].includes(`project:${GENESIS.address}`));
  }

  test("five messages both ways, too close to part, are one arrow whose card lists all five with their direction, in time order", () => {
    const s = 1_000;
    const messages = [
      linkMessage(11, 30 * MINUTE, p.genesis(), [p.us("to")], "first ask"),
      linkMessage(12, 30 * MINUTE + 5 * s, p.us(), [p.genesis("to")], "first answer"),
      linkMessage(13, 30 * MINUTE + 9 * s, p.genesis(), [p.us("to")], "second ask"),
      linkMessage(14, 30 * MINUTE + 20 * s, p.genesis(), [p.us("to")], "third ask"),
      linkMessage(15, 30 * MINUTE + 31 * s, p.us(), [p.genesis("to")], "second answer"),
    ];
    const groups = genesisGroups(messages, 3 * HOUR);
    expect(groups).toHaveLength(1);
    const facts = linkFacts(groups[0]!);
    expect(facts.kind).toBe("message");
    expect(facts.from).toBe(`project:${GENESIS.address}`);
    expect(facts.to).toBe(ORCH_LANE);
    expect(facts.toCount).toBe(3);
    expect(facts.fromCount).toBe(2);
    expect(facts.first).toBe(T + 30 * MINUTE);
    expect(facts.last).toBe(T + 30 * MINUTE + 31 * s);
    expect(facts.items).toEqual([
      { at: T + 30 * MINUTE, from: `project:${GENESIS.address}`, to: ORCH_LANE, subject: "first ask" },
      { at: T + 30 * MINUTE + 5 * s, from: ORCH_LANE, to: `project:${GENESIS.address}`, subject: "first answer" },
      { at: T + 30 * MINUTE + 9 * s, from: `project:${GENESIS.address}`, to: ORCH_LANE, subject: "second ask" },
      { at: T + 30 * MINUTE + 20 * s, from: `project:${GENESIS.address}`, to: ORCH_LANE, subject: "third ask" },
      { at: T + 30 * MINUTE + 31 * s, from: ORCH_LANE, to: `project:${GENESIS.address}`, subject: "second answer" },
    ]);
  });

  test("forty messages joined are all forty in the card, none left out", () => {
    const messages = Array.from({ length: 40 }, (_, i) => linkMessage(100 + i, 30 * MINUTE + i * 1_000, p.genesis(), [p.us("to")], `ask ${i}`));
    const groups = genesisGroups(messages, 31 * 24 * HOUR);
    expect(groups).toHaveLength(1);
    const facts = linkFacts(groups[0]!);
    expect(facts.toCount).toBe(40);
    expect(facts.fromCount).toBe(0);
    expect(facts.items.map((i) => i.subject)).toEqual(messages.map((m) => m.subject));
  });

  test("a lone arrow is one each way it went: one to its receiver, none back", () => {
    const groups = genesisGroups([linkMessage(1, 15 * MINUTE, p.genesis(), [p.us("to")], "Is the board quick?")], 3 * HOUR);
    const facts = linkFacts(groups[0]!);
    expect([facts.toCount, facts.fromCount, facts.first, facts.last]).toEqual([1, 0, T + 15 * MINUTE, T + 15 * MINUTE]);
    expect(facts.items).toEqual([{ at: T + 15 * MINUTE, from: `project:${GENESIS.address}`, to: ORCH_LANE, subject: "Is the board quick?" }]);
  });

  test("joined starts list each start with no subject", () => {
    const records = linkRecords(KEY, []);
    const links = L.timelineLinks(records, KEY).filter((l) => l.kind === "start" && l.to === "role:GREEN");
    const groups = L.timelineJoinLinks(links, { since: T, until: T + 31 * 24 * HOUR }, 1_000);
    expect(groups).toHaveLength(1);
    const facts = linkFacts(groups[0]!);
    expect(facts.toCount).toBe(2);
    expect(facts.items).toEqual([
      { at: T + 45 * MINUTE, from: ORCH_LANE, to: "role:GREEN", subject: null },
      { at: T + 50 * MINUTE, from: ORCH_LANE, to: "role:GREEN", subject: null },
    ]);
  });
});

describe("a start's and a report's card give who, whom and when; a report how it ended, how long and what it cost", () => {
  const sessions: SessionRec[] = [
    { id: "s-red", agentId: "red-7", role: "RED", lane: "role:RED", startedAt: T + 10 * MINUTE, endedAt: T + 40 * MINUTE, status: "done", dispatchedBy: ORCH, cost: billed(1.25), spend: [] },
    { id: "s-green", agentId: "green-7", role: "GREEN", lane: "role:GREEN", startedAt: T + 45 * MINUTE, endedAt: T + 50 * MINUTE, status: "done", dispatchedBy: ORCH, spend: [] },
  ];
  const links = (): Link[] => L.timelineLinks({ sessions }, KEY);

  test("a start: the dispatcher's lane starts the agent of that role at its start", () => {
    const start = links().find((l) => l.kind === "start" && l.session === "s-red")!;
    expect(handoffFacts(start, sessions)).toEqual({ kind: "start", who: ORCH_LANE, whom: "red-7", role: "RED", at: T + 10 * MINUTE });
  });

  test("a report: the agent reports to its dispatcher's lane at its end, done, after 30 minutes, for its cost", () => {
    const report = links().find((l) => l.kind === "report" && l.session === "s-red")!;
    expect(handoffFacts(report, sessions)).toEqual({
      kind: "report",
      who: "red-7",
      whom: ORCH_LANE,
      at: T + 40 * MINUTE,
      ended: "done",
      lengthMs: 30 * MINUTE,
      cost: billed(1.25),
    });
  });

  test("a report of a session of unknown cost says its cost is unknown", () => {
    const report = links().find((l) => l.kind === "report" && l.session === "s-green")!;
    expect(handoffFacts(report, sessions).cost).toBeNull();
    expect(handoffFacts(report, sessions).lengthMs).toBe(5 * MINUTE);
  });
});

describe("a run's card gives its suite, its result in numbers, its length, whose it is, its cycle and CR", () => {
  const run: RunRec = { id: "r-1", agentId: "green-7", kind: "test", at: T + 95 * MINUTE, outcome: "failed", lane: "role:GREEN", session: "s-g", cr: "CR-C", cycleId: 1309, tier: "integration", total: 30, failed: 2, durationMs: 2 * MINUTE };

  test("a test run of every fact known", () => {
    expect(runFacts(run)).toEqual({ suite: "integration", total: 30, passed: 28, failed: 2, lengthMs: 2 * MINUTE, agentId: "green-7", cycleId: 1309, cr: "CR-C", outcome: "failed" });
  });

  test("a compile of no tier, no count, no length, no cycle and no CR names each as unknown, its kind its suite", () => {
    const compile: RunRec = { id: "r-2", agentId: "red-7", kind: "compile", at: T, outcome: "passed", lane: "role:RED" };
    expect(runFacts(compile)).toEqual({ suite: "compile", total: null, passed: null, failed: null, lengthMs: null, agentId: "red-7", cycleId: null, cr: null, outcome: "passed" });
  });

  test("a run of tests whose failures were not said gives its total, and its passes and failures as unknown", () => {
    const facts = runFacts({ ...run, failed: undefined });
    expect([facts.total, facts.passed, facts.failed]).toEqual([30, null, null]);
  });
});

describe("a session's card gives its role, id, model, start, end, how it ended, cost against its cap, runs and failures", () => {
  const now = T + 4 * HOUR;
  const runs: RunRec[] = [
    { id: "r-a", agentId: "red-7", kind: "test", at: T + 20 * MINUTE, outcome: "failed", lane: "role:RED", session: "s-red" },
    { id: "r-b", agentId: "red-7", kind: "test", at: T + 30 * MINUTE, outcome: "passed", lane: "role:RED", session: "s-red" },
    { id: "r-c", agentId: "red-7", kind: "compile", at: T + 35 * MINUTE, outcome: "failed", lane: "role:RED", session: "s-red" },
    { id: "r-d", agentId: "green-7", kind: "test", at: T + 36 * MINUTE, outcome: "failed", lane: "role:GREEN", session: "s-green" },
  ];

  test("a session that ended: every fact, its own runs counted and its failures among them", () => {
    const s: SessionRec = { id: "s-red", agentId: "red-7", role: "RED", lane: "role:RED", startedAt: T + 10 * MINUTE, endedAt: T + 40 * MINUTE, status: "done", model: "claude-opus-4", cap: { costUsd: 2 }, cost: billed(1.25), spend: [] };
    expect(sessionFacts(s, runs, now)).toEqual({
      role: "RED",
      agentId: "red-7",
      model: "claude-opus-4",
      startedAt: T + 10 * MINUTE,
      endedAt: T + 40 * MINUTE,
      ended: "done",
      cost: billed(1.25),
      capUsd: 2,
      runs: 3,
      failed: 2,
    });
  });

  test("a session still running, of no model, no cost and no cap: no end, running, and each unknown named", () => {
    const s: SessionRec = { id: "s-green", agentId: "green-7", role: "GREEN", lane: "role:GREEN", startedAt: T + 35 * MINUTE, status: "running", spend: [] };
    expect(sessionFacts(s, runs, now)).toEqual({
      role: "GREEN",
      agentId: "green-7",
      model: null,
      startedAt: T + 35 * MINUTE,
      endedAt: null,
      ended: "running",
      cost: null,
      capUsd: null,
      runs: 1,
      failed: 1,
    });
  });

  test("an abandoned session says so, and one with no runs counts none", () => {
    const s: SessionRec = { id: "s-lost", agentId: "fix-1", role: "FIX", lane: "role:FIX", startedAt: T, endedAt: T + MINUTE, status: "abandoned", spend: [] };
    const facts = sessionFacts(s, runs, now);
    expect([facts.ended, facts.runs, facts.failed]).toEqual(["abandoned", 0, 0]);
  });
});

// The scene's own records reach the functions as the page holds them.
test("every message of the links' scene gives its subject whole and its sender as the read mapped it", () => {
  const scene = linkScene(KEY);
  for (const m of scene) {
    const facts = messageFacts(m, scene);
    expect(facts.subject).toBe(m.subject);
    expect(facts.from).toEqual({ address: m.from.address, project: m.from.project });
    expect(facts.to.length + facts.cc.length).toBe(m.recipients.length);
  }
});
