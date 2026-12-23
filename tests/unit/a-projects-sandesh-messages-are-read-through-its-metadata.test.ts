// The board keeps each Sandesh record once, as sent, and maps its addresses
// when it is read. A project reads the messages naming its `SANDESH_PROJECT`
// metadata, as sender or recipient, each once; those sent before it recorded
// its metadata included. Each party reads `{address, project, role?, external,
// projectKey?, orchestrator?}`:
//   - an address of a project the board maps: not external, with that
//     project's key, whichever project reads it;
//   - that project's `SANDESH_ADDRESS`: also its `WORKFLOW_ORCHESTRATOR`,
//     only when both are set;
//   - another address of a mapped project, a Track's: not external, no
//     orchestrator;
//   - an address of a project the board doesn't map: external, under its own
//     address and project, and nothing else.
// Names are matched as written, case included. A project with no
// `SANDESH_PROJECT` reads an empty list.
//
// Every board runs in process on a ":memory:" store; the metadata is written
// through the store's own door.
import { afterEach, describe, expect, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess } from "../helpers/run-stream-harness.ts";
import {
  SANDESH_STORE,
  filedMessage,
  mappedProject,
  readMessages,
  sandeshMetadata,
  sandeshRecord,
} from "../helpers/sandesh-messages.ts";
import type { MessageWire, PartyWire } from "../helpers/sandesh-messages.ts";

const handles: BoardHandle[] = [];

afterEach(() => {
  while (handles.length > 0) handles.pop()!.stop();
});

function boot(): BoardHandle {
  const h = bootInProcess();
  handles.push(h);
  return h;
}

/** A message from Sandesh's orchestrator to Crucible's, cc a Crucible Track and an unmapped project. */
const WIDE = sandeshRecord({
  recipients: [
    { address: "Mainline - Crucible", project: "Crucible", role: "to" },
    { address: "Track 1 - Crucible", project: "Crucible", role: "cc" },
    { address: "Mainline - Vidushi", project: "Vidushi", role: "cc" },
  ],
});

/** The record's own facts, its parties' addresses, projects and roles: what mapping never changes. */
function asSent(message: MessageWire): Record<string, unknown> {
  const sent = (party: PartyWire) => ({ address: party.address, project: party.project, role: party.role });
  return { ...message, from: sent(message.from), recipients: message.recipients.map(sent) };
}

describe("a project's Sandesh messages", () => {
  test("read each party mapped, the orchestrator, a Track and an unmapped project, the same in both projects' reads", async () => {
    const h = boot();
    const sandesh = mappedProject(h, "sandesh", sandeshMetadata("Sandesh", "Mainline - Sandesh", "sandesh-mainline"));
    const crucible = mappedProject(h, "crucible", sandeshMetadata("Crucible", "Mainline - Crucible", "crucible-mainline"));
    await filedMessage(h, WIDE);

    const expected = {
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
        { address: "Track 1 - Crucible", project: "Crucible", role: "cc", external: false, projectKey: crucible },
        { address: "Mainline - Vidushi", project: "Vidushi", role: "cc", external: true },
      ],
    };
    for (const key of [crucible, sandesh]) {
      const page = await readMessages(h, key);
      // Once, though the message names two of Crucible's addresses.
      expect(page.messages).toEqual([expected] as never);
      expect(page.totalCount).toBe(1);
    }
  });

  test("of a mapped project the message doesn't name are none", async () => {
    const h = boot();
    mappedProject(h, "crucible", sandeshMetadata("Crucible", "Mainline - Crucible", "crucible-mainline"));
    const bystander = mappedProject(h, "bystander", sandeshMetadata("Bystander", "Mainline - Bystander", "bystander-mainline"));
    await filedMessage(h, WIDE);

    const page = await readMessages(h, bystander);
    expect(page.messages).toEqual([]);
    expect(page.totalCount).toBe(0);
  });

  test("of a project with no SANDESH_PROJECT read an empty list, though it maps an address", async () => {
    const h = boot();
    const unmapped = mappedProject(h, "unmapped", { SANDESH_ADDRESS: "Mainline - Crucible", WORKFLOW_ORCHESTRATOR: "x" });
    const bare = mappedProject(h, "bare");
    await filedMessage(h, WIDE);

    for (const key of [unmapped, bare]) {
      const page = await readMessages(h, key);
      expect(page.messages).toEqual([]);
      expect(page.totalCount).toBe(0);
      expect(page).not.toHaveProperty("next");
    }
  });
});

describe("a Sandesh message is mapped when read", () => {
  test("sent before the project recorded its metadata, it shows once it does, and withdrawing or changing the metadata changes what shows, never the record", async () => {
    const h = boot();
    const sandesh = mappedProject(h, "sandesh", sandeshMetadata("Sandesh", "Mainline - Sandesh", "sandesh-mainline"));
    const crucible = mappedProject(h, "crucible");
    await filedMessage(h, WIDE);

    // Unmapped: Crucible reads nothing, and Sandesh reads its addresses as external.
    expect((await readMessages(h, crucible)).messages).toEqual([]);
    const [before] = (await readMessages(h, sandesh)).messages;
    expect(before!.recipients.slice(0, 2)).toEqual([
      { address: "Mainline - Crucible", project: "Crucible", role: "to", external: true },
      { address: "Track 1 - Crucible", project: "Crucible", role: "cc", external: true },
    ]);

    h.store.applyProjectMetadata(crucible, { set: sandeshMetadata("Crucible", "Mainline - Crucible", "crucible-mainline"), unset: [] });
    const [mapped] = (await readMessages(h, crucible)).messages;
    expect(mapped!.id).toBe(1890);
    expect(mapped!.recipients.slice(0, 2)).toEqual([
      { address: "Mainline - Crucible", project: "Crucible", role: "to", external: false, projectKey: crucible, orchestrator: "crucible-mainline" },
      { address: "Track 1 - Crucible", project: "Crucible", role: "cc", external: false, projectKey: crucible },
    ]);
    const [fromSandesh] = (await readMessages(h, sandesh)).messages;
    expect(fromSandesh).toEqual(mapped!);

    // Its orchestrator changed: the party reads the new one.
    h.store.applyProjectMetadata(crucible, { set: { WORKFLOW_ORCHESTRATOR: "crucible-mainline-2" }, unset: [] });
    expect((await readMessages(h, crucible)).messages[0]!.recipients[0]!.orchestrator).toBe("crucible-mainline-2");

    // Its Sandesh project changed to another name: the message no longer shows.
    h.store.applyProjectMetadata(crucible, { set: { SANDESH_PROJECT: "Elsewhere" }, unset: [] });
    expect((await readMessages(h, crucible)).messages).toEqual([]);
    expect((await readMessages(h, sandesh)).messages[0]!.recipients[0]!.external).toBe(true);

    // Withdrawn: none, and Sandesh's read is as it was before the mapping.
    h.store.applyProjectMetadata(crucible, { set: {}, unset: ["SANDESH_PROJECT"] });
    expect((await readMessages(h, crucible)).messages).toEqual([]);
    const [after] = (await readMessages(h, sandesh)).messages;
    expect(after).toEqual(before!);
    expect(asSent(after!)).toEqual(asSent(mapped!));
  });
});

describe("a Sandesh message's parties", () => {
  test("of a project with an address but no orchestrator, or an orchestrator but no address, read no orchestrator", async () => {
    const h = boot();
    const sandesh = mappedProject(h, "sandesh", { SANDESH_PROJECT: "Sandesh", WORKFLOW_ORCHESTRATOR: "sandesh-mainline" });
    const crucible = mappedProject(h, "crucible", { SANDESH_PROJECT: "Crucible", SANDESH_ADDRESS: "Mainline - Crucible" });
    await filedMessage(h, sandeshRecord());

    const [message] = (await readMessages(h, crucible)).messages;
    expect(message!.from).toEqual({ address: "Mainline - Sandesh", project: "Sandesh", external: false, projectKey: sandesh });
    expect(message!.recipients).toEqual([
      { address: "Mainline - Crucible", project: "Crucible", role: "to", external: false, projectKey: crucible },
    ]);
  });

  test("of a project the board doesn't map read external under their own address and project, and nothing else", async () => {
    const h = boot();
    const crucible = mappedProject(h, "crucible", sandeshMetadata("Crucible", "Mainline - Crucible", "crucible-mainline"));
    await filedMessage(
      h,
      sandeshRecord({
        from: { address: "Mainline - Vidushi", project: "Vidushi" },
        recipients: [
          { address: "Track 2 - Crucible", project: "Crucible", role: "to" },
          { address: "Mainline - Kosh", project: "Kosh", role: "cc" },
        ],
      }),
    );

    const [message] = (await readMessages(h, crucible)).messages;
    expect(message!.from).toEqual({ address: "Mainline - Vidushi", project: "Vidushi", external: true });
    expect(message!.recipients).toEqual([
      { address: "Track 2 - Crucible", project: "Crucible", role: "to", external: false, projectKey: crucible },
      { address: "Mainline - Kosh", project: "Kosh", role: "cc", external: true },
    ]);
  });

  test("are matched as written, case included: another case of a project is not it, another case of its address is not its orchestrator", async () => {
    const h = boot();
    const crucible = mappedProject(h, "crucible", sandeshMetadata("Crucible", "Mainline - Crucible", "crucible-mainline"));
    const sandesh = mappedProject(h, "sandesh", sandeshMetadata("Sandesh", "Mainline - Sandesh", "sandesh-mainline"));
    await filedMessage(
      h,
      sandeshRecord({ id: 1, sentAt: "2026-12-19T03:22:01Z", recipients: [{ address: "Mainline - Crucible", project: "crucible", role: "to" }] }),
    );
    await filedMessage(
      h,
      sandeshRecord({ id: 2, sentAt: "2026-12-19T03:22:02Z", recipients: [{ address: "mainline - crucible", project: "Crucible", role: "to" }] }),
    );

    // Only the message naming "Crucible" as written reaches Crucible, and its address, written otherwise, is not the orchestrator's.
    const crucibles = (await readMessages(h, crucible)).messages;
    expect(crucibles.map((message) => message.id)).toEqual([2]);
    expect(crucibles[0]!.recipients).toEqual([
      { address: "mainline - crucible", project: "Crucible", role: "to", external: false, projectKey: crucible },
    ]);
    // Sandesh reads both; "crucible" is a project the board doesn't map.
    const sandeshes = (await readMessages(h, sandesh)).messages;
    expect(sandeshes.map((message) => message.id)).toEqual([2, 1]);
    expect(sandeshes[1]!.recipients).toEqual([{ address: "Mainline - Crucible", project: "crucible", role: "to", external: true }]);
  });
});

describe("two projects naming one SANDESH_PROJECT", () => {
  test("both read its messages, and the read fails in neither", async () => {
    const h = boot();
    const first = mappedProject(h, "first", sandeshMetadata("Crucible", "Mainline - Crucible", "first-mainline"));
    const second = mappedProject(h, "second", sandeshMetadata("Crucible", "Mainline - Crucible", "second-mainline"));
    await filedMessage(h, sandeshRecord());

    for (const key of [first, second]) {
      const page = await readMessages(h, key);
      expect(page.messages.map((message) => [message.store, message.id])).toEqual([[SANDESH_STORE, 1890]]);
      expect(page.totalCount).toBe(1);
      const party = page.messages[0]!.recipients[0]!;
      expect(party.external).toBe(false);
      expect([first, second]).toContain(party.projectKey!);
    }
  });
});
