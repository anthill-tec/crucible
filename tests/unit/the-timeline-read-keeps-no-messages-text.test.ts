// A message's subject is the one Sandesh delivered, stored and shown; its
// text is never kept. The board asks Sandesh for nothing, and no answer of the
// timeline's read or of the messages' read holds a field of text beside the
// subject, however the record came.
//
// These are pins of what holds today (the read maps each message field by
// field, src/timeline.ts and src/v2.ts), so a change that lets a record's
// text through, or looks a message up by its id, fails here.
//
// Every board runs in process on a scratch store (no socket), its messages
// filed through the real Sandesh route; the wire is
// tests/helpers/timeline-board.ts's and tests/helpers/sandesh-messages.ts's.
import { afterEach, describe, expect, test } from "bun:test";
import { setLiveness } from "../helpers/agent-sessions.ts";
import { SANDESH_STORE, filedMessage, readMessagesRaw, sandeshMetadata, sandeshRecord, sentAtOf } from "../helpers/sandesh-messages.ts";
import { HOUR, MINUTE, ORCH, T0, clock, stopTimelineBoards, timelineBoard, timelineRaw } from "../helpers/timeline-board.ts";
import type { Board } from "../helpers/timeline-board.ts";

afterEach(stopTimelineBoards);

const US = { address: "Mainline - Crucible", project: "Crucible" };
const GENESIS = { address: "Mainline - Genesis", project: "Genesis" };
const MARK = "MESSAGE-TEXT-MARK";

async function mappedBoard(name: string): Promise<Board> {
  const b = await timelineBoard(name, ["9.1.0"]);
  await setLiveness(b.h, b.key, { t1_ms: HOUR, t2_ms: 6 * HOUR, t3_ms: 12 * HOUR });
  b.h.store.applyProjectMetadata(b.key, { set: sandeshMetadata("Crucible", US.address, ORCH), unset: [] });
  return b;
}

/** A record as Sandesh might one day send it: with the message's text in every field a text could ride in. */
function recordWithText(id: number, ms: number, subject: string): Record<string, unknown> {
  return sandeshRecord({
    store: SANDESH_STORE,
    id,
    sentAt: sentAtOf(ms),
    subject,
    body: `${MARK} the body`,
    text: `${MARK} the text`,
    message: `${MARK} the message`,
    content: { text: `${MARK} in content` },
    from: { ...GENESIS, text: `${MARK} in from` },
    recipients: [{ ...US, role: "to", body: `${MARK} in a recipient` }],
  });
}

/** The fields a message of the timeline's read may hold, and only those: none of them a text beside the subject. */
const TIMELINE_MESSAGE_FIELDS = ["store", "id", "at", "inReplyTo", "answeredAt", "kind", "subject", "from", "recipients", "lane"];
const PARTY_FIELDS = ["address", "project", "role", "external", "projectKey", "orchestrator"];

describe("no read holds a message's text", () => {
  test("the timeline's read gives the subject as Sandesh delivered it, whole, and nothing of the record's text, at any depth", async () => {
    const b = await mappedBoard("timeline-no-message-text");
    const subject = `<img src=x onerror=alert(1)> & "quoted" ${"ऑ".repeat(5)} ${"s".repeat(1000)}`.slice(0, 1000);
    clock(T0 + 30 * MINUTE);
    await filedMessage(b.h, recordWithText(501, T0 + 30 * MINUTE, subject));
    clock(T0 + 2 * HOUR);

    const raw = await timelineRaw(b, `since=${T0}&until=${T0 + HOUR}`);
    expect(raw.status, JSON.stringify(raw.body)).toBe(200);
    expect(JSON.stringify(raw.body)).not.toContain(MARK);
    const messages = (raw.body as { messages: Array<Record<string, unknown>> }).messages;
    expect(messages).toHaveLength(1);
    const m = messages[0]!;
    expect(m.subject).toBe(subject);
    expect(Object.keys(m).filter((k) => !TIMELINE_MESSAGE_FIELDS.includes(k))).toEqual([]);
    const parties = [m.from as Record<string, unknown>, ...(m.recipients as Array<Record<string, unknown>>)];
    for (const party of parties) expect(Object.keys(party).filter((k) => !PARTY_FIELDS.includes(k))).toEqual([]);
  });

  test("the messages' read of the project holds nothing of the record's text either", async () => {
    const b = await mappedBoard("messages-no-message-text");
    clock(T0 + 30 * MINUTE);
    await filedMessage(b.h, recordWithText(502, T0 + 30 * MINUTE, "a plain subject"));
    const raw = await readMessagesRaw(b.h, b.key);
    expect(raw.status, JSON.stringify(raw.body)).toBe(200);
    expect(JSON.stringify(raw.body)).not.toContain(MARK);
    const messages = (raw.body as { messages: Array<Record<string, unknown>> }).messages;
    expect(messages.map((m) => m.subject)).toEqual(["a plain subject"]);
  });
});

describe("the board asks Sandesh for nothing", () => {
  test("filing a message that answers another, and reading it back through both reads, makes no request of the board's own", async () => {
    const b = await mappedBoard("timeline-asks-nothing");
    const asked: string[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = ((input: unknown) => {
      asked.push(String((input as { url?: string }).url ?? input));
      return Promise.reject(new Error("the board asked something of the network"));
    }) as typeof fetch;
    try {
      clock(T0 + 10 * MINUTE);
      await filedMessage(b.h, sandeshRecord({ id: 600, sentAt: sentAtOf(T0 + 10 * MINUTE), subject: "asked" }));
      clock(T0 + 20 * MINUTE);
      await filedMessage(b.h, sandeshRecord({ id: 601, inReplyTo: 9_999, sentAt: sentAtOf(T0 + 20 * MINUTE), subject: "answers one the board never had" }));
      clock(T0 + HOUR);
      const read = await timelineRaw(b, `since=${T0}&until=${T0 + HOUR}`);
      expect(read.status).toBe(200);
      const subjects = (read.body as { messages: Array<{ subject: string; inReplyTo?: number }> }).messages.map((m) => [m.subject, m.inReplyTo ?? null]);
      expect(subjects).toEqual([
        ["asked", 1888],
        ["answers one the board never had", 9_999],
      ]);
      expect((await readMessagesRaw(b.h, b.key)).status).toBe(200);
    } finally {
      globalThis.fetch = real;
    }
    expect(asked).toEqual([]);
  });
});
