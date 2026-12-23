// Sandesh reports each message it carries straight to the board, as one
// record: `POST /api/v2/messages`, board-level, with no token, no project key
// and no registered agent. The board files it, then answers: 201 for a new
// `(store, id)`, 200 `changed: false` for a repeat (the first record standing
// whole), and 400 naming the field for a malformed one, nothing stored. The
// record carries no body or summary, and the board keeps no field the
// contract doesn't name. A filed record survives a restart, no retention
// setting evicts it, and deleting a project removes none it shared with
// others. A new record is announced to each mapped project it concerns, on the
// stream the orchestrator events use; a repeat announces nothing.
//
// A record is bounded, since a message is never deleted: a subject of at most
// 1,000 characters, at most 100 recipients, every other text it keeps bounded
// too, and a `sentAt` no further ahead of the board's clock than the board
// allows any report. A refusal names the field and never repeats an object or
// a list it was sent.
//
// Every board runs in process; the restart is a second board on the same
// scratch file. The clock is fixed with bun:test's `setSystemTime`.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, getJson, send } from "../helpers/run-stream-harness.ts";
import type { Answer } from "../helpers/run-stream-harness.ts";
import { restoreServerLimitsFixture, serverConfigDir, writeConfig } from "../helpers/server-limits-fixture.ts";
import { errorOf, startSession, startedSession } from "../helpers/agent-sessions.ts";
import {
  SANDESH_STORE,
  filedMessage,
  mappedProject,
  postMessage,
  readMessages,
  readMessagesRaw,
  sandeshMetadata,
  sandeshRecord,
  sentAtOf,
} from "../helpers/sandesh-messages.ts";

/** 2026-12-19T04:00:00Z: after the agreed example was sent. */
const NOW = Date.UTC(2026, 11, 19, 4, 0, 0);

const handles: BoardHandle[] = [];
const scratchDirs: string[] = [];

afterEach(() => {
  setSystemTime();
  while (handles.length > 0) handles.pop()!.stop();
  while (scratchDirs.length > 0) rmSync(scratchDirs.pop()!, { recursive: true, force: true });
  restoreServerLimitsFixture();
});

function boot(dbPath = ":memory:"): BoardHandle {
  setSystemTime(new Date(NOW));
  const h = bootInProcess(dbPath);
  handles.push(h);
  return h;
}

/** A board mapping Sandesh's project and Crucible's, as each records its metadata. */
function mappedBoard(dbPath = ":memory:"): { h: BoardHandle; sandesh: string; crucible: string } {
  const h = boot(dbPath);
  const sandesh = mappedProject(h, "sandesh", sandeshMetadata("Sandesh", "Mainline - Sandesh", "sandesh-mainline"));
  const crucible = mappedProject(h, "crucible", sandeshMetadata("Crucible", "Mainline - Crucible", "crucible-mainline"));
  return { h, sandesh, crucible };
}

/** The agreed example as both mapped projects read it. */
function readBack(sandesh: string, crucible: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    store: SANDESH_STORE,
    id: 1890,
    inReplyTo: 1888,
    sentAt: "2026-12-19T03:22:56Z",
    kind: "request",
    subject: "Does the board answer within a second?",
    from: { address: "Mainline - Sandesh", project: "Sandesh", external: false, projectKey: sandesh, orchestrator: "sandesh-mainline" },
    recipients: [
      {
        address: "Mainline - Crucible",
        project: "Crucible",
        role: "to",
        external: false,
        projectKey: crucible,
        orchestrator: "crucible-mainline",
      },
    ],
    ...fields,
  };
}

function scratchFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "sandesh-messages-"));
  scratchDirs.push(dir);
  return join(dir, "board.db");
}

describe("a new Sandesh record", () => {
  test("is filed and answered 201 changed, and both its projects read it", async () => {
    const { h, sandesh, crucible } = mappedBoard();

    const res = await postMessage(h, sandeshRecord());

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.ok).toBe(true);
    expect(res.body.changed).toBe(true);
    for (const key of [sandesh, crucible]) {
      const page = await readMessages(h, key);
      expect(page.messages).toEqual([readBack(sandesh, crucible)] as never);
      expect(page.totalCount).toBe(1);
    }
  });

  test("needs no project key, no registered agent and no project on the board, and makes no agent row", async () => {
    const h = boot();

    await filedMessage(h, sandeshRecord());

    // Mapped afterwards, a project reads it, and no agent was made for any party.
    const crucible = mappedProject(h, "crucible", sandeshMetadata("Crucible", "Mainline - Crucible", "crucible-mainline"));
    const page = await readMessages(h, crucible);
    expect(page.messages.map((message) => message.id)).toEqual([1890]);
    const agents = (await getJson(h, `/api/v2/agents?project=${crucible}`)).agents;
    expect(agents).toEqual([]);
  });

  test("without inReplyTo or kind reads neither, and keeps non-ASCII text as sent", async () => {
    const { h, sandesh, crucible } = mappedBoard();
    const record = sandeshRecord({ subject: "Ünïcödé — दस्तावेज़ ✓" });
    delete record.inReplyTo;
    delete record.kind;

    await filedMessage(h, record);

    const [message] = (await readMessages(h, crucible)).messages;
    const expected = readBack(sandesh, crucible, { subject: "Ünïcödé — दस्तावेज़ ✓" });
    delete expected.inReplyTo;
    delete expected.kind;
    expect(message).toEqual(expected as never);
    expect(message).not.toHaveProperty("inReplyTo");
    expect(message).not.toHaveProperty("kind");
  });

  for (const kind of ["request", "directive", "fyi", "reply"]) {
    test(`of kind ${kind} is filed and reads it`, async () => {
      const { h, crucible } = mappedBoard();
      await filedMessage(h, sandeshRecord({ kind }));
      expect((await readMessages(h, crucible)).messages.map((message) => message.kind)).toEqual([kind]);
    });
  }

  test("from a project to itself is filed once and read once", async () => {
    const { h, crucible } = mappedBoard();
    await filedMessage(
      h,
      sandeshRecord({
        from: { address: "Mainline - Crucible", project: "Crucible" },
        recipients: [{ address: "Track 1 - Crucible", project: "Crucible", role: "to" }],
      }),
    );
    const page = await readMessages(h, crucible);
    expect(page.messages.map((message) => message.id)).toEqual([1890]);
    expect(page.totalCount).toBe(1);
  });
});

describe("a repeat of a Sandesh record", () => {
  test("of the same store and id is answered 200 changed false and adds nothing", async () => {
    const { h, sandesh, crucible } = mappedBoard();
    await filedMessage(h, sandeshRecord());

    const res = await postMessage(h, sandeshRecord());

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.changed).toBe(false);
    const page = await readMessages(h, crucible);
    expect(page.messages).toEqual([readBack(sandesh, crucible)] as never);
    expect(page.totalCount).toBe(1);
  });

  test("that differs leaves the first record standing whole", async () => {
    const { h, sandesh, crucible } = mappedBoard();
    await filedMessage(h, sandeshRecord());

    const res = await postMessage(
      h,
      sandeshRecord({
        subject: "a different subject",
        kind: "fyi",
        inReplyTo: 7,
        sentAt: "2026-12-19T03:30:00Z",
        recipients: [{ address: "Mainline - Crucible", project: "Crucible", role: "cc" }],
      }),
    );

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.changed).toBe(false);
    for (const key of [sandesh, crucible]) {
      expect((await readMessages(h, key)).messages).toEqual([readBack(sandesh, crucible)] as never);
    }
  });

  test("the same id from another store is another message", async () => {
    const { h, crucible } = mappedBoard();
    const otherStore = "0a9b8c7d-6e5f-4a3b-9c2d-1e0f9a8b7c6d";
    await filedMessage(h, sandeshRecord({ sentAt: "2026-12-19T03:22:56Z" }));

    await filedMessage(h, sandeshRecord({ store: otherStore, sentAt: "2026-12-19T03:22:57Z" }));

    const page = await readMessages(h, crucible);
    expect(page.messages.map((message) => [message.store, message.id])).toEqual([
      [otherStore, 1890],
      [SANDESH_STORE, 1890],
    ]);
    expect(page.totalCount).toBe(2);
  });

  test("posted at the same moment as the first: one is filed, and neither fails", async () => {
    const { h, crucible } = mappedBoard();

    const answers = await Promise.all([postMessage(h, sandeshRecord()), postMessage(h, sandeshRecord())]);

    expect(answers.map((res) => res.status).sort()).toEqual([200, 201]);
    for (const res of answers) expect(res.body.ok, JSON.stringify(res.body)).toBe(true);
    expect(answers.map((res) => res.body.changed).sort()).toEqual([false, true]);
    const page = await readMessages(h, crucible);
    expect(page.messages.map((message) => message.id)).toEqual([1890]);
    expect(page.totalCount).toBe(1);
  });
});

describe("a malformed Sandesh record", () => {
  /**
   * A 400 naming each of `names`, nothing stored: neither mapped project reads
   * a message, and the well-formed record of the same store and id is still new.
   */
  async function expectRefused(body: unknown, names: string[]): Promise<void> {
    const { h, sandesh, crucible } = mappedBoard();
    const res: Answer = await postMessage(h, body);
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.ok).toBe(false);
    for (const name of names) expect(errorOf(res), JSON.stringify(res.body)).toContain(name.toLowerCase());
    for (const key of [sandesh, crucible]) {
      const page = await readMessages(h, key);
      expect(page.messages).toEqual([]);
      expect(page.totalCount).toBe(0);
    }
    await filedMessage(h, sandeshRecord());
  }

  for (const [name, body] of [
    ["not JSON", "{not json"],
    ["a list", JSON.stringify([sandeshRecord()])],
    ["a string", JSON.stringify("a record")],
    ["a number", "1890"],
    ["null", "null"],
  ] as Array<[string, string]>) {
    test(`whose body is ${name}, not a JSON object, is refused 400 and nothing is stored`, async () => {
      await expectRefused(body, []);
    });
  }

  const fieldCases: Array<[string, string, unknown]> = [
    ["version", "missing", undefined],
    ["version", "given as a text", "1"],
    ["version", "2", 2],
    ["version", "0", 0],
    ["store", "missing", undefined],
    ["store", "empty", ""],
    ["store", "given as a number", 7],
    ["id", "missing", undefined],
    ["id", "zero", 0],
    ["id", "negative", -1],
    ["id", "a fraction", 1890.5],
    ["id", "given as a text", "1890"],
    ["id", "null", null],
    ["inReplyTo", "zero", 0],
    ["inReplyTo", "negative", -3],
    ["inReplyTo", "a fraction", 2.5],
    ["inReplyTo", "given as a text", "1888"],
    ["inReplyTo", "null", null],
    ["sentAt", "missing", undefined],
    ["sentAt", "empty", ""],
    ["sentAt", "not a time", "yesterday"],
    ["sentAt", "given as epoch milliseconds", Date.UTC(2026, 11, 19, 3, 22, 56)],
    ["sentAt", "no such day", "2026-13-45T03:22:56Z"],
    ["kind", "unknown", "question"],
    ["kind", "empty", ""],
    ["kind", "given as a number", 3],
    ["subject", "missing", undefined],
    ["subject", "empty", ""],
    ["subject", "given as a number", 9],
    ["from", "missing", undefined],
    ["from", "given as a text", "Mainline - Sandesh"],
    ["from", "given as a list", [{ address: "Mainline - Sandesh", project: "Sandesh" }]],
    ["recipients", "missing", undefined],
    ["recipients", "empty", []],
    ["recipients", "given as an object", { address: "Mainline - Crucible", project: "Crucible", role: "to" }],
    ["recipients", "holding a text", ["Mainline - Crucible"]],
  ];
  for (const [field, name, value] of fieldCases) {
    test(`whose ${field} is ${name} is refused 400 naming ${field}, and nothing is stored`, async () => {
      const body = sandeshRecord();
      if (value === undefined) delete body[field];
      else body[field] = value;
      await expectRefused(body, [field]);
    });
  }

  const fromCases: Array<[string, string, Record<string, unknown>]> = [
    ["address", "missing", { project: "Sandesh" }],
    ["address", "empty", { address: "", project: "Sandesh" }],
    ["address", "given as a number", { address: 4, project: "Sandesh" }],
    ["project", "missing", { address: "Mainline - Sandesh" }],
    ["project", "empty", { address: "Mainline - Sandesh", project: "" }],
    ["project", "given as a number", { address: "Mainline - Sandesh", project: 4 }],
  ];
  for (const [field, name, from] of fromCases) {
    test(`whose sender's ${field} is ${name} is refused 400 naming from and ${field}`, async () => {
      await expectRefused(sandeshRecord({ from }), ["from", field]);
    });
  }

  const recipientCases: Array<[string, string, Record<string, unknown>]> = [
    ["address", "missing", { project: "Crucible", role: "to" }],
    ["address", "empty", { address: "", project: "Crucible", role: "to" }],
    ["project", "missing", { address: "Mainline - Crucible", role: "to" }],
    ["project", "empty", { address: "Mainline - Crucible", project: "", role: "to" }],
    ["role", "missing", { address: "Mainline - Crucible", project: "Crucible" }],
    ["role", "unknown", { address: "Mainline - Crucible", project: "Crucible", role: "bcc" }],
    ["role", "written otherwise", { address: "Mainline - Crucible", project: "Crucible", role: "To" }],
  ];
  for (const [field, name, recipient] of recipientCases) {
    test(`whose second recipient's ${field} is ${name} is refused 400 naming recipients and ${field}`, async () => {
      const recipients = [{ address: "Mainline - Crucible", project: "Crucible", role: "to" }, recipient];
      await expectRefused(sandeshRecord({ recipients }), ["recipients", field]);
    });
  }
});

/**
 * A 400 naming each of `names`, nothing stored: neither mapped project reads a
 * message, and the well-formed record of the same store and id is then filed
 * as new. Answers the refusal.
 */
async function refusedAndNothingStored(body: unknown, names: string[]): Promise<Answer> {
  const { h, sandesh, crucible } = mappedBoard();
  const res: Answer = await postMessage(h, body);
  expect(res.status, JSON.stringify(res.body)).toBe(400);
  expect(res.body.ok).toBe(false);
  for (const name of names) expect(errorOf(res), JSON.stringify(res.body)).toContain(name.toLowerCase());
  for (const key of [sandesh, crucible]) {
    const page = await readMessages(h, key);
    expect(page.messages).toEqual([]);
    expect(page.totalCount).toBe(0);
  }
  await filedMessage(h, sandeshRecord());
  return res;
}

/** `count` recipients, each its own address, alternating to and cc. */
function recipientsOf(count: number): Array<{ address: string; project: string; role: string }> {
  return Array.from({ length: count }, (_, index) => ({
    address: `Track ${index + 1} - Elsewhere`,
    project: "Elsewhere",
    role: index % 2 === 0 ? "to" : "cc",
  }));
}

/** The one message the sender's project reads, answered whole. */
async function onlyMessageRead(h: BoardHandle, key: string): Promise<Record<string, unknown>> {
  const page = await readMessages(h, key);
  expect(page.totalCount).toBe(1);
  expect(page.messages.length).toBe(1);
  return page.messages[0] as unknown as Record<string, unknown>;
}

describe("a Sandesh record's subject", () => {
  test("of 1,000 characters is filed and read back whole", async () => {
    const { h, sandesh } = mappedBoard();
    const subject = "abcdefghij".repeat(100);

    await filedMessage(h, sandeshRecord({ subject }));

    expect((await onlyMessageRead(h, sandesh)).subject).toBe(subject);
  });

  test("of 1,000 non-ASCII characters, emoji included, is filed and read back whole: characters, not bytes", async () => {
    const { h, sandesh } = mappedBoard();
    // 250 each of a two-byte letter, a three-byte letter, and two four-byte emoji.
    const subject = "ü".repeat(250) + "क".repeat(250) + "😀".repeat(250) + "🚀".repeat(250);
    expect([...subject].length).toBe(1000);

    await filedMessage(h, sandeshRecord({ subject }));

    expect((await onlyMessageRead(h, sandesh)).subject).toBe(subject);
  });

  test("of 1,001 characters is refused 400 naming subject, and nothing is stored", async () => {
    await refusedAndNothingStored(sandeshRecord({ subject: "abcdefghij".repeat(100) + "k" }), ["subject"]);
  });

  test("of 1,001 emoji is refused 400 naming subject, and nothing is stored", async () => {
    await refusedAndNothingStored(sandeshRecord({ subject: "😀".repeat(1001) }), ["subject"]);
  });
});

describe("a Sandesh record's recipients", () => {
  test("100 of them are filed and read back in the order sent", async () => {
    const { h, sandesh } = mappedBoard();
    const recipients = recipientsOf(100);

    await filedMessage(h, sandeshRecord({ recipients }));

    const read = (await onlyMessageRead(h, sandesh)).recipients as Array<Record<string, unknown>>;
    expect(read.map(({ address, project, role }) => ({ address, project, role }))).toEqual(recipients);
  });

  test("101 of them are refused 400 naming recipients, and nothing is stored", async () => {
    await refusedAndNothingStored(sandeshRecord({ recipients: recipientsOf(101) }), ["recipients"]);
  });
});

describe("every other text a Sandesh record keeps", () => {
  type Party = Record<string, unknown>;
  /**
   * Each text the record keeps besides its subject: the names its refusal
   * carries, the record holding `value` in its place, the mapped project that
   * still reads the record, and where the read keeps the text.
   */
  const textCases: Array<
    [string, string[], (value: string) => Record<string, unknown>, "sandesh" | "crucible", (message: Party) => unknown]
  > = [
    ["store", ["store"], (value) => sandeshRecord({ store: value }), "sandesh", (message) => message.store],
    [
      "sender's address",
      ["from", "address"],
      (value) => sandeshRecord({ from: { address: value, project: "Sandesh" } }),
      "sandesh",
      (message) => (message.from as Party).address,
    ],
    [
      "sender's project",
      ["from", "project"],
      (value) => sandeshRecord({ from: { address: "Mainline - Sandesh", project: value } }),
      "crucible",
      (message) => (message.from as Party).project,
    ],
    [
      "recipient's address",
      ["recipients", "address"],
      (value) => sandeshRecord({ recipients: [{ address: value, project: "Crucible", role: "to" }] }),
      "sandesh",
      (message) => (message.recipients as Party[])[0]!.address,
    ],
    [
      "recipient's project",
      ["recipients", "project"],
      (value) => sandeshRecord({ recipients: [{ address: "Mainline - Crucible", project: value, role: "to" }] }),
      "sandesh",
      (message) => (message.recipients as Party[])[0]!.project,
    ],
  ];

  for (const [name, names, record, reader, kept] of textCases) {
    test(`a ${name} of 200 characters is filed and read back whole`, async () => {
      const board = mappedBoard();
      const value = "x".repeat(199) + "y";

      await filedMessage(board.h, record(value));

      expect(kept(await onlyMessageRead(board.h, board[reader]))).toBe(value);
    });

    test(`a ${name} of 1,001 characters is refused 400 naming it, and nothing is stored`, async () => {
      await refusedAndNothingStored(record("x".repeat(1001)), names);
    });
  }
});

/** How far ahead of the board's clock a reported time may be, as the session suite pins it for `startedAt`. */
const REPORT_SKEW_MS = 5 * 60_000;

describe("a Sandesh record's sentAt", () => {
  for (const [name, sentAt] of [
    ["a second further ahead than the board allows any report", sentAtOf(NOW + REPORT_SKEW_MS + 1000)],
    ["a day ahead", sentAtOf(NOW + 24 * 3600_000)],
    ["the last second of the year 9999", "9999-12-31T23:59:59Z"],
  ] as Array<[string, string]>) {
    test(`${name} is refused 400 naming sentAt, and nothing is stored`, async () => {
      await refusedAndNothingStored(sandeshRecord({ sentAt }), ["sentAt"]);
    });
  }

  for (const [name, sentAt] of [
    ["as far ahead as the board allows any report", sentAtOf(NOW + REPORT_SKEW_MS)],
    ["on the board's own clock", sentAtOf(NOW)],
    ["years old", "2019-06-01T00:00:00Z"],
  ] as Array<[string, string]>) {
    test(`${name} is filed and read back as sent`, async () => {
      const { h, sandesh } = mappedBoard();

      await filedMessage(h, sandeshRecord({ sentAt }));

      expect((await onlyMessageRead(h, sandesh)).sentAt).toBe(sentAt);
    });
  }

  test("is held to the bound a session's startedAt is held to: the furthest one accepts is the furthest the other files", async () => {
    const { h, sandesh } = mappedBoard();
    const furthest = NOW + REPORT_SKEW_MS;
    const beyond = furthest + 1000;

    const startBeyond = await startSession(h, { projectKey: sandesh, agentId: "skew-red", role: "RED", startedAt: beyond });
    const messageBeyond = await postMessage(h, sandeshRecord({ id: 1, sentAt: sentAtOf(beyond) }));
    expect(startBeyond.status, JSON.stringify(startBeyond.body)).toBe(400);
    expect(messageBeyond.status, JSON.stringify(messageBeyond.body)).toBe(400);
    expect(errorOf(messageBeyond)).toContain("sentat");

    await startedSession(h, { projectKey: sandesh, agentId: "skew-red", role: "RED", startedAt: furthest });
    await filedMessage(h, sandeshRecord({ id: 2, sentAt: sentAtOf(furthest) }));
    const page = await readMessages(h, sandesh);
    expect(page.messages.map((message) => message.id)).toEqual([2]);
  });
});

/** A value no refusal may repeat: it is only ever put inside an object or a list. */
const MARKER = "marker-held-inside-7c41";

/** An object or a list holding the marker, each a shape a text or number field may be sent in. */
const CONTAINERS: Array<[string, unknown]> = [
  ["an object", { note: MARKER }],
  ["a list", [MARKER]],
  ["a nested list", [[MARKER]]],
  ["a nested object", { outer: { inner: MARKER } }],
  ["a list holding an object", [{ note: MARKER }]],
];

/** A list holding the marker, each a shape an object field may be sent in. */
const LISTS = CONTAINERS.filter(([, value]) => Array.isArray(value));

/** An object holding the marker, or a list of lists, each a shape a list field may be sent in. */
const NOT_LISTS_OF_PARTIES: Array<[string, unknown]> = [
  ["an object", { note: MARKER }],
  ["a nested object", { outer: { inner: MARKER } }],
  ["a list holding a list", [[MARKER]]],
];

describe("a refusal of a Sandesh record", () => {
  const recipient = (fields: Record<string, unknown>) => [
    { address: "Mainline - Crucible", project: "Crucible", role: "to" },
    { address: "Track 1 - Crucible", project: "Crucible", role: "cc", ...fields },
  ];
  /** Each field, the names its refusal carries, the shapes it is sent in, and the record holding a value in its place. */
  const fieldCases: Array<[string, string[], Array<[string, unknown]>, (value: unknown) => Record<string, unknown>]> = [
    ["version", ["version"], CONTAINERS, (value) => sandeshRecord({ version: value })],
    ["store", ["store"], CONTAINERS, (value) => sandeshRecord({ store: value })],
    ["id", ["id"], CONTAINERS, (value) => sandeshRecord({ id: value })],
    ["inReplyTo", ["inReplyTo"], CONTAINERS, (value) => sandeshRecord({ inReplyTo: value })],
    ["sentAt", ["sentAt"], CONTAINERS, (value) => sandeshRecord({ sentAt: value })],
    ["kind", ["kind"], CONTAINERS, (value) => sandeshRecord({ kind: value })],
    ["subject", ["subject"], CONTAINERS, (value) => sandeshRecord({ subject: value })],
    ["from", ["from"], LISTS, (value) => sandeshRecord({ from: value })],
    ["from.address", ["from", "address"], CONTAINERS, (value) => sandeshRecord({ from: { address: value, project: "Sandesh" } })],
    ["from.project", ["from", "project"], CONTAINERS, (value) => sandeshRecord({ from: { address: "Mainline - Sandesh", project: value } })],
    ["recipients", ["recipients"], NOT_LISTS_OF_PARTIES, (value) => sandeshRecord({ recipients: value })],
    [
      "a recipient",
      ["recipients"],
      LISTS,
      (value) => sandeshRecord({ recipients: [{ address: "Mainline - Crucible", project: "Crucible", role: "to" }, value] }),
    ],
    ["a recipient's address", ["recipients", "address"], CONTAINERS, (value) => sandeshRecord({ recipients: recipient({ address: value }) })],
    ["a recipient's project", ["recipients", "project"], CONTAINERS, (value) => sandeshRecord({ recipients: recipient({ project: value }) })],
    ["a recipient's role", ["recipients", "role"], CONTAINERS, (value) => sandeshRecord({ recipients: recipient({ role: value }) })],
  ];

  for (const [field, names, shapes, record] of fieldCases) {
    test(`repeats nothing an object or a list held in place of ${field}, still naming it, and nothing is stored`, async () => {
      for (const [shape, value] of shapes) {
        const res = await refusedAndNothingStored(record(value), names);
        expect(JSON.stringify(res.body), `${field} sent as ${shape}`).not.toContain(MARKER);
      }
    });
  }

  for (const [field, value, record] of [
    ["kind", "question-of-sorts", sandeshRecord({ kind: "question-of-sorts" })],
    ["a recipient's role", "bcc-of-sorts", sandeshRecord({ recipients: recipient({ role: "bcc-of-sorts" }) })],
    ["id", "1890", sandeshRecord({ id: "1890" })],
  ] as Array<[string, string, Record<string, unknown>]>) {
    test(`still quotes the short plain value sent as ${field}`, async () => {
      const res = await refusedAndNothingStored(record, []);
      expect(String(res.body.error)).toContain(value);
    });
  }
});

describe("a Sandesh record carrying a field the contract doesn't name", () => {
  /** A table's name read from `sqlite_master`, admitted only as a plain identifier and quoted. */
  function identifier(name: string): string {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`unexpected schema name: ${name}`);
    return `"${name}"`;
  }

  /** Every row of every table the board's store holds, as one text. */
  function everythingStored(h: BoardHandle): string {
    const db = (h.store as unknown as { db: Database }).db;
    const tables = db
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((entry) => entry.name);
    return tables
      .map((table) => JSON.stringify(db.query("SELECT * FROM " + identifier(table)).all()))
      .join("\n");
  }

  test("is filed, and that field is stored nowhere and read back nowhere, at the top, in from or in a recipient", async () => {
    const { h, sandesh, crucible } = mappedBoard();
    const marker = "UNNAMED-FIELD-MARKER";
    const record = sandeshRecord({
      body: `${marker} the message body`,
      summary: `${marker} a summary`,
      [`${marker}-key`]: "a key no contract names",
      from: { address: "Mainline - Sandesh", project: "Sandesh", body: `${marker} in from` },
      recipients: [{ address: "Mainline - Crucible", project: "Crucible", role: "to", summary: `${marker} in a recipient` }],
    });

    await filedMessage(h, record);

    expect(everythingStored(h)).not.toContain(marker);
    for (const key of [sandesh, crucible]) {
      const raw = await send(h, `/api/v2/projects/${key}/messages`);
      const text = await raw.text();
      expect(raw.status, text).toBe(200);
      expect(text).not.toContain(marker);
      expect((JSON.parse(text) as { messages: unknown[] }).messages).toEqual([readBack(sandesh, crucible)]);
    }
  });
});

describe("a filed Sandesh record", () => {
  test("survives a restart of the board", async () => {
    const dbPath = scratchFile();
    const first = mappedBoard(dbPath);
    await filedMessage(first.h, sandeshRecord());
    handles.pop()!.stop();

    const again = boot(dbPath);

    const page = await readMessages(again, first.crucible);
    expect(page.messages).toEqual([readBack(first.sandesh, first.crucible)] as never);
    // Still the same record after the restart: a repeat is answered as one.
    const repeat = await postMessage(again, sandeshRecord());
    expect(repeat.status).toBe(200);
    expect(repeat.body.changed).toBe(false);
  });

  test("is evicted by no retention setting: neither the project's run cap nor the telemetry cap", async () => {
    writeConfig(serverConfigDir(), {
      telemetry_retention: {
        description: "Session state and spend reports kept per project.",
        recommended: 10_000,
        min: 1,
        max: 1_000_000,
        value: 1,
      },
    });
    const { h, crucible } = mappedBoard();
    const capped = await send(h, `/api/v2/projects/${crucible}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ retention: 2 }),
    });
    expect(capped.status, await capped.clone().text()).toBe(200);

    for (let n = 1; n <= 6; n++) {
      await filedMessage(h, sandeshRecord({ id: n, sentAt: `2026-12-19T03:22:0${n}Z` }));
      h.store.recordTestEvent(crucible, "beta-green", {
        summary: { total: 1, passed: 1, failed: 0, pending: 0, duration_ms: 1 },
        tree: [],
      });
    }
    const id = await startedSession(h, { projectKey: crucible, agentId: "alpha-green", role: "GREEN", startedAt: NOW });
    for (let n = 0; n < 3; n++) {
      const res = await send(h, "/api/v2/sessions/state", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectKey: crucible, session: id, state: n % 2 === 0 ? "working" : "blocked" }),
      });
      expect(res.status).toBe(200);
    }

    const page = await readMessages(h, crucible);
    expect(page.totalCount).toBe(6);
    expect(page.messages.map((message) => message.id)).toEqual([6, 5, 4, 3, 2, 1]);
  });

  test("shared with another project outlives the deletion of one of them", async () => {
    const { h, sandesh, crucible } = mappedBoard();
    await filedMessage(h, sandeshRecord());
    expect(h.store.archiveProject(crucible)).toBe(true);

    const deleted = await send(h, `/api/v2/projects/${crucible}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userApproved: true }),
    });
    expect(deleted.status, await deleted.clone().text()).toBe(200);

    // The other project still reads it, its deleted party now unmapped.
    const page = await readMessages(h, sandesh);
    expect(page.messages).toEqual([
      readBack(sandesh, crucible, {
        recipients: [{ address: "Mainline - Crucible", project: "Crucible", role: "to", external: true }],
      }),
    ] as never);
    // A project mapped to the deleted one's name afterwards reads it too.
    const successor = mappedProject(h, "successor", sandeshMetadata("Crucible", "Mainline - Crucible", "successor-mainline"));
    expect((await readMessages(h, successor)).messages.map((message) => message.id)).toEqual([1890]);
  });
});

describe("filing a Sandesh record", () => {
  test("announces it to each mapped project it concerns on the events stream, and a repeat announces nothing", async () => {
    const { h, sandesh, crucible } = mappedBoard();
    const bystander = mappedProject(h, "bystander", sandeshMetadata("Bystander", "Mainline - Bystander", "bystander-mainline"));
    const heard: Array<[string, string | undefined]> = [];
    const stop = h.store.onChange((kind, projectKey) => heard.push([kind, projectKey]));
    try {
      await filedMessage(
        h,
        sandeshRecord({
          recipients: [
            { address: "Mainline - Crucible", project: "Crucible", role: "to" },
            { address: "Mainline - Vidushi", project: "Vidushi", role: "cc" },
          ],
        }),
      );

      // Once to each mapped project it names; none to the bystander, none for the unmapped party.
      expect([...heard].sort()).toEqual(
        [
          ["events", sandesh],
          ["events", crucible],
        ].sort() as Array<[string, string]>,
      );
      expect(heard.some(([, key]) => key === bystander)).toBe(false);
      heard.length = 0;

      const repeat = await postMessage(h, sandeshRecord());
      expect(repeat.status).toBe(200);
      expect(heard).toEqual([]);
    } finally {
      stop();
    }
  });

  test("that concerns no mapped project announces nothing", async () => {
    const { h } = mappedBoard();
    const heard: Array<[string, string | undefined]> = [];
    const stop = h.store.onChange((kind, projectKey) => heard.push([kind, projectKey]));
    try {
      await filedMessage(
        h,
        sandeshRecord({
          from: { address: "Mainline - Vidushi", project: "Vidushi" },
          recipients: [{ address: "Mainline - Kosh", project: "Kosh", role: "to" }],
        }),
      );
      expect(heard).toEqual([]);
    } finally {
      stop();
    }
  });
});

describe("the messages read of an unknown project", () => {
  test("is answered as the orchestrator events read answers it", async () => {
    const h = boot();
    for (const key of [crypto.randomUUID(), "not-a-key"]) {
      const events = await send(h, `/api/v2/projects/${key}/orchestrator-events`);
      const eventsBody = (await events.json()) as Record<string, unknown>;
      const messages = await readMessagesRaw(h, key);

      expect(messages.status).toBe(events.status);
      expect(messages.body.ok).toBe(false);
      expect(messages.body.error).toBe(eventsBody.error);
    }
    const unknown = crypto.randomUUID();
    const res = await readMessagesRaw(h, unknown);
    expect(res.status).toBe(404);
    expect(errorOf(res)).toBe(`unknown project: ${unknown}`);
  });
});
