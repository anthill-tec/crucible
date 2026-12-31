// The timeline's read of a stretch gives with each message the one it answers
// and when it was first answered, whether or not either lies in the stretch:
//
//   - `inReplyTo`: the id the message answers, in its own Sandesh store,
//     where it answers one (as Sandesh reported it, the board holding that
//     message or not); absent where it answers none;
//   - `answeredAt`: when the FIRST message that answers it, in the same
//     store, was sent (epoch milliseconds, as `at` is); absent while none is
//     on record. First by when it was sent, not by when the board was told.
//
// The rest of the answer stays as it is. The read costs one statement more at
// most for a stretch, by an index, whatever the number of messages, and a
// stretch of 5,000 messages reads no slower than twice the same stretch whose
// messages answer nothing.
//
// Every board runs in process on a scratch store, its messages filed through
// the real Sandesh route (tests/helpers/sandesh-messages.ts) as Sandesh files
// them; the bulk of the 5,000 goes through the store's own door the route
// calls. The wire is tests/helpers/timeline-board.ts's.
import { afterEach, describe, expect, test } from "bun:test";
import { setLiveness } from "../helpers/agent-sessions.ts";
import { SANDESH_STORE, filedMessage, sandeshMetadata, sandeshRecord, sentAtOf } from "../helpers/sandesh-messages.ts";
import {
  HOUR,
  MINUTE,
  ORCH,
  T0,
  clock,
  planOf,
  statementsOf,
  stopTimelineBoards,
  timeline,
  timelineBoard,
  wholeTableReads,
} from "../helpers/timeline-board.ts";
import type { Board, RanStatement, TimelineWire } from "../helpers/timeline-board.ts";

afterEach(stopTimelineBoards);

/** `n` minutes after T0. */
const m = (n: number): number => T0 + n * MINUTE;

const ORCH_LANE = `orchestrator:${ORCH}`;
/** A second Sandesh store, whose ids run apart from the first's. */
const OTHER_STORE = "0b7e5d2c-9a41-4c3f-8e6d-1f2a3b4c5d6e";

const GENESIS = { address: "Mainline - Genesis", project: "Genesis" };
const US = { address: "Mainline - Crucible", project: "Crucible" };

/** A board whose project Sandesh knows as Crucible, its orchestrator at `Mainline - Crucible`. */
async function mappedBoard(name: string): Promise<Board> {
  const b = await timelineBoard(name, ["9.1.0"]);
  await setLiveness(b.h, b.key, { t1_ms: HOUR, t2_ms: 6 * HOUR, t3_ms: 12 * HOUR });
  b.h.store.applyProjectMetadata(b.key, { set: sandeshMetadata("Crucible", US.address, ORCH), unset: [] });
  return b;
}

interface Sent {
  id: number;
  ms: number;
  store?: string;
  inReplyTo?: number;
  /** Genesis to us (the default), or us to Genesis. */
  ours?: boolean;
}

/** A message filed through the Sandesh route, sent at `ms`, its subject `message <id>`. */
async function sent(b: Board, message: Sent): Promise<void> {
  clock(message.ms);
  const from = message.ours === true ? US : GENESIS;
  const to = message.ours === true ? GENESIS : US;
  const record = sandeshRecord({
    store: message.store ?? SANDESH_STORE,
    id: message.id,
    sentAt: sentAtOf(message.ms),
    subject: `message ${message.id}`,
    from,
    recipients: [{ ...to, role: "to" }],
  });
  delete record.inReplyTo;
  if (message.inReplyTo !== undefined) record.inReplyTo = message.inReplyTo;
  await filedMessage(b.h, record);
}

/** A party as the read maps it: Genesis is known only through Sandesh, we are the board's own project at its registered address. */
function genesisRead(role?: string): Record<string, unknown> {
  return { ...GENESIS, ...(role !== undefined ? { role } : {}), external: true };
}
function usRead(b: Board, role?: string): Record<string, unknown> {
  return { ...US, ...(role !== undefined ? { role } : {}), external: false, projectKey: b.key, orchestrator: ORCH };
}

/** The message as the read must give it, `extra` its answer's two facts. */
function expected(b: Board, message: Sent, extra: { inReplyTo?: number; answeredAt?: number }): Record<string, unknown> {
  const ours = message.ours === true;
  return {
    store: message.store ?? SANDESH_STORE,
    id: message.id,
    at: message.ms,
    kind: "request",
    subject: `message ${message.id}`,
    from: ours ? usRead(b) : genesisRead(),
    recipients: [ours ? genesisRead("to") : usRead(b, "to")],
    lane: ORCH_LANE,
    ...extra,
  };
}

/**
 * The stretch [m60, m120) and what lies about it, in the order filed:
 *
 *   100  m30  Genesis asks, before the stretch;
 *   101  m70  we answer 100, which lies before the stretch;
 *   102  m80  Genesis asks; answered twice, by 104 (m100, filed first) and by
 *             103 (m90, filed after it): first answered at m90;
 *   other store 102  m85  no message of its own store answers it, though 103
 *             and 104 of the first store answer a 102;
 *   105  m110 Genesis asks; we answer by 106 at m150, after the stretch; and a
 *             message of the other store answering a 105 is sent at m140;
 *   107  m115 we answer 9999, a message the board doesn't hold.
 */
const STRETCH: Sent[] = [
  { id: 100, ms: m(30) },
  { id: 101, ms: m(70), inReplyTo: 100, ours: true },
  { id: 102, ms: m(80) },
  { id: 104, ms: m(100), inReplyTo: 102, ours: true },
  { id: 103, ms: m(90), inReplyTo: 102, ours: true },
  { id: 102, ms: m(85), store: OTHER_STORE },
  { id: 105, ms: m(110) },
  { id: 200, ms: m(140), store: OTHER_STORE, inReplyTo: 105, ours: true },
  { id: 106, ms: m(150), inReplyTo: 105, ours: true },
  { id: 107, ms: m(115), inReplyTo: 9999, ours: true },
];

async function answeredBoard(name: string): Promise<Board> {
  const b = await mappedBoard(name);
  for (const message of STRETCH) await sent(b, message);
  clock(m(200));
  return b;
}

const sentOf = (id: number, store = SANDESH_STORE): Sent => STRETCH.find((s) => s.id === id && (s.store ?? SANDESH_STORE) === store)!;

function messageOf(read: TimelineWire, id: number, store = SANDESH_STORE): Record<string, unknown> {
  const found = read.messages.filter((msg) => msg.id === id && msg.store === store);
  expect(found, `the read gives ${store}:${id} once`).toHaveLength(1);
  return found[0]! as Record<string, unknown>;
}

describe("the timeline's read gives with each message the one it answers and when it was first answered", () => {
  test("of the stretch, it gives the messages sent in it, each as before with what it answers and when it was first answered, inside the stretch or out", async () => {
    const b = await answeredBoard("timeline-answers");
    const read = await timeline(b, m(60), m(120));

    expect(read.messages.map((msg) => `${msg.store === OTHER_STORE ? "other:" : ""}${msg.id}`), "the stretch's messages, by when they were sent").toEqual([
      "101",
      "102",
      "other:102",
      "103",
      "104",
      "105",
      "107",
    ]);
    expect(messageOf(read, 101), "101 answers 100, sent before the stretch").toEqual(expected(b, sentOf(101), { inReplyTo: 100 }));
    expect(messageOf(read, 102), "102 was first answered at m90, by 103").toEqual(expected(b, sentOf(102), { answeredAt: m(90) }));
    expect(messageOf(read, 103), "103 answers 102").toEqual(expected(b, sentOf(103), { inReplyTo: 102 }));
    expect(messageOf(read, 104), "104 answers 102 too").toEqual(expected(b, sentOf(104), { inReplyTo: 102 }));
    expect(messageOf(read, 105), "105 was answered at m150, after the stretch, by its own store's 106").toEqual(
      expected(b, sentOf(105), { answeredAt: m(150) }),
    );
    expect(messageOf(read, 107), "107 answers 9999, which the board doesn't hold").toEqual(expected(b, sentOf(107), { inReplyTo: 9999 }));
  });

  test("a message answered twice was first answered when the earlier answer was sent, though the board was told of the later one first", async () => {
    const b = await answeredBoard("timeline-answered-twice");
    const read = await timeline(b, m(60), m(120));

    expect(messageOf(read, 102).answeredAt).toBe(m(90));
  });

  test("a message whose answer lies outside the stretch read is still said to be answered, and an answer whose question lies outside it still says what it answers", async () => {
    const b = await answeredBoard("timeline-answers-outside");
    const early = await timeline(b, m(75), m(85));
    const late = await timeline(b, m(88), m(92));

    expect(early.messages.map((msg) => msg.id), "only 102 is sent in [m75, m85)").toEqual([102]);
    expect(messageOf(early, 102).answeredAt, "its answers are sent after the stretch").toBe(m(90));
    expect(late.messages.map((msg) => msg.id), "only 103 is sent in [m88, m92)").toEqual([103]);
    expect(messageOf(late, 103).inReplyTo, "what it answers was sent before the stretch").toBe(102);
  });

  test("an answer is matched in its own store only: a message of another store with the same id is neither answered by it nor answers it", async () => {
    const b = await answeredBoard("timeline-answers-two-stores");
    const read = await timeline(b, m(60), m(120));

    const other = messageOf(read, 102, OTHER_STORE);
    expect(other, "the other store's 102: nothing of its store answers it").toEqual(expected(b, sentOf(102, OTHER_STORE), {}));
    expect("answeredAt" in other, "no answer of it is on record").toBe(false);
    expect("inReplyTo" in other, "it answers nothing").toBe(false);
    expect(messageOf(read, 105).answeredAt, "105 is answered by its own store's 106 at m150, never by the other store's 200 at m140").toBe(m(150));
  });

  test("a message no answer is on record for carries no answeredAt, and one that answers none carries no inReplyTo", async () => {
    const b = await answeredBoard("timeline-answers-absent");
    const read = await timeline(b, m(60), m(120));

    for (const id of [101, 103, 104, 107]) expect("answeredAt" in messageOf(read, id), `${id} is answered by none`).toBe(false);
    for (const id of [102, 105]) expect("inReplyTo" in messageOf(read, id), `${id} answers none`).toBe(false);
  });
});

// ── what the answers cost ───────────────────────────────────────────────────

/** `count` messages sent in [m60, m120): Genesis asks, and where `answered` we answer each within the stretch. */
async function manyMessages(name: string, count: number, answered: boolean): Promise<Board> {
  const b = await mappedBoard(name);
  const step = Math.max(1, Math.floor((60 * MINUTE) / count / 1000)) * 1000;
  for (let i = 0; i < count; i++) {
    const ms = m(60) + ((i * step) % (60 * MINUTE));
    const question = i * 2 + 1;
    const isAnswer = answered && i % 2 === 1;
    b.h.store.recordSandeshMessage({
      store: SANDESH_STORE,
      id: question,
      ...(isAnswer ? { inReplyTo: question - 2 } : {}),
      sentAt: sentAtOf(ms),
      sentMs: Date.parse(sentAtOf(ms)),
      kind: "request",
      subject: `message ${question}`,
      from: isAnswer ? US : GENESIS,
      recipients: [{ ...(isAnswer ? GENESIS : US), role: "to" }],
    });
  }
  clock(m(200));
  return b;
}

async function statementsOfStretch(b: Board): Promise<{ read: TimelineWire; ran: RanStatement[] }> {
  let read: TimelineWire | undefined;
  const ran = await statementsOf(b.h.store, async () => {
    read = await timeline(b, m(60), m(120));
  });
  return { read: read!, ran };
}

/** The median of five reads of [m60, m120), in milliseconds. */
async function readTime(b: Board, count: number): Promise<number> {
  const times: number[] = [];
  for (let i = 0; i < 5; i++) {
    const started = performance.now();
    const read = await timeline(b, m(60), m(120));
    times.push(performance.now() - started);
    expect(read.messages).toHaveLength(count);
  }
  return times.sort((a, z) => a - z)[2]!;
}

describe("the answers cost one statement more at most, by an index, and no slowing", () => {
  test("the messages' answers cost at most one statement more than the same messages answering nothing, and that over the stretch's messages alone as they cost today", async () => {
    const none = await statementsOfStretch(await mappedBoard("timeline-answers-cost-none"));
    const plain = await statementsOfStretch(await manyMessages("timeline-answers-cost-plain", 40, false));
    const answered = await statementsOfStretch(await manyMessages("timeline-answers-cost-answered", 40, true));

    expect(answered.read.messages.filter((msg) => msg.answeredAt !== undefined), "half the messages are answered").toHaveLength(20);
    expect(answered.ran.length, "answers cost one statement more at most than messages answering nothing").toBeLessThanOrEqual(plain.ran.length + 1);
    // Today a stretch's messages cost two statements over a stretch without
    // any: the messages, and one read of their parties' projects.
    expect(answered.ran.length - none.ran.length, "the messages and their answers: one statement more than today's two").toBeLessThanOrEqual(3);
  });

  test("the statements do not grow with the messages: as many over 400 answered messages as over 40", async () => {
    const few = await statementsOfStretch(await manyMessages("timeline-answers-few", 40, true));
    const many = await statementsOfStretch(await manyMessages("timeline-answers-many", 400, true));

    expect(few.read.messages.filter((msg) => msg.answeredAt !== undefined)).toHaveLength(20);
    expect(many.read.messages.filter((msg) => msg.answeredAt !== undefined)).toHaveLength(200);
    expect(many.ran.length).toBe(few.ran.length);
  });

  test("no statement of a stretch whose messages are answered reads a record table whole", async () => {
    const b = await manyMessages("timeline-answers-by-index", 40, true);
    const { ran } = await statementsOfStretch(b);

    const whole = ran
      .map((statement) => ({ sql: statement.sql, scans: wholeTableReads(planOf(b.h.store, statement)) }))
      .filter(({ scans }) => scans.length > 0);
    expect(whole).toEqual([]);
  });

  test("a stretch of 5,000 messages, half of them answers, reads no slower than twice the same stretch whose messages answer nothing, and ten times the messages take no more than twenty times as long", async () => {
    const plain = await manyMessages("timeline-answers-time-plain", 5_000, false);
    const answered = await manyMessages("timeline-answers-time-answered", 5_000, true);
    const tenth = await manyMessages("timeline-answers-time-tenth", 500, true);

    const read = await timeline(answered, m(60), m(120));
    expect(read.messages.filter((msg) => msg.answeredAt !== undefined), "2,500 of them are answered").toHaveLength(2_500);
    await readTime(plain, 5_000);
    await readTime(answered, 5_000);
    const plainMs = await readTime(plain, 5_000);
    const answeredMs = await readTime(answered, 5_000);
    const tenthMs = await readTime(tenth, 500);
    expect(answeredMs, `answered ${answeredMs.toFixed(1)} ms against ${plainMs.toFixed(1)} ms`).toBeLessThanOrEqual(2 * plainMs);
    expect(answeredMs, `5,000 in ${answeredMs.toFixed(1)} ms against 500 in ${tenthMs.toFixed(1)} ms`).toBeLessThanOrEqual(20 * tenthMs);
  }, 60_000);
});
