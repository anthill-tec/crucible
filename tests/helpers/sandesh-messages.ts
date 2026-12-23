// The Sandesh message routes, driven the way Sandesh drives them, and the
// reads the message suites share.
//
// The wire, as the message suites pin it:
//   POST /api/v2/messages  {version: 1, store, id, inReplyTo?, sentAt, kind?,
//        subject, from: {address, project},
//        recipients: [{address, project, role: "to" | "cc"}, …]}
//        → 201 {ok: true, changed: true, …} new; 200 {ok: true, changed: false, …}
//          a repeat of (store, id); 400 {ok: false, error} naming the field
//   GET  /api/v2/projects/<key>/messages?since=&until=&limit=&before=
//        → 200 {ok, messages, totalCount, next?}, paged as the orchestrator
//          events' read is: `since` inclusive, `until` exclusive (epoch ms,
//          against `sentAt`), `next` an opaque cursor fed back as `before`.
//   A message reads {store, id, inReplyTo?, sentAt, kind?, subject, from,
//   recipients}: newest first by `sentAt`, a tie the later recorded first. A
//   party reads {address, project, role?, external, projectKey?, orchestrator?}.
//
// A project is mapped through its metadata: `SANDESH_PROJECT`,
// `SANDESH_ADDRESS` and `WORKFLOW_ORCHESTRATOR`, written through the store's
// own door here (the metadata route's caller rules are its own suite's).
//
// Every board here runs in process (`bootInProcess`, no socket).
import { expect } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { postJson, send } from "./run-stream-harness.ts";
import type { Answer } from "./run-stream-harness.ts";

export const MESSAGES_ROUTE = "/api/v2/messages";

/** One party of a message as the read answers it. */
export interface PartyWire {
  address: string;
  project: string;
  role?: string;
  external: boolean;
  projectKey?: string;
  orchestrator?: string;
}

/** One message as the read answers it. */
export interface MessageWire {
  store: string;
  id: number;
  inReplyTo?: number;
  sentAt: string;
  kind?: string;
  subject: string;
  from: PartyWire;
  recipients: PartyWire[];
}

/** One page of a project's messages. */
export interface MessagesPage {
  ok: boolean;
  messages: MessageWire[];
  totalCount: number;
  next?: unknown;
}

/** The Sandesh store most records here come from. */
export const SANDESH_STORE = "6f1c2a7e-3b4d-4e5f-8a9b-0c1d2e3f4a5b";

/** 2026-12-19T03:22:56Z, the moment the agreed example was sent. */
export const SENT_AT = "2026-12-19T03:22:56Z";

/** The record Sandesh 0.5.1 sends, `fields` laid over it. */
export function sandeshRecord(fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    store: SANDESH_STORE,
    id: 1890,
    inReplyTo: 1888,
    sentAt: SENT_AT,
    kind: "request",
    subject: "Does the board answer within a second?",
    from: { address: "Mainline - Sandesh", project: "Sandesh" },
    recipients: [{ address: "Mainline - Crucible", project: "Crucible", role: "to" }],
    ...fields,
  };
}

/** `ms` since the epoch as Sandesh writes a time: UTC, to the second. */
export function sentAtOf(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function postMessage(handle: BoardHandle, body: unknown): Promise<Answer> {
  return postJson(handle, MESSAGES_ROUTE, body);
}

/** Post a record that must be filed as new: 201 `{ok: true, changed: true}`. */
export async function filedMessage(handle: BoardHandle, body: Record<string, unknown>): Promise<void> {
  const res = await postMessage(handle, body);
  expect(res.status, `message: ${JSON.stringify(res.body)}`).toBe(201);
  expect(res.body.ok).toBe(true);
  expect(res.body.changed).toBe(true);
}

/** A project added straight to the store, mapped by `metadata` when given. */
export function mappedProject(handle: BoardHandle, name: string, metadata: Record<string, string> = {}): string {
  const key = crypto.randomUUID();
  handle.store.addProject({ key, name, type: "backend", sutRoot: `/tmp/${name}` });
  if (Object.keys(metadata).length > 0) handle.store.applyProjectMetadata(key, { set: metadata, unset: [] });
  return key;
}

/** The metadata of a project Sandesh knows as `project`, its orchestrator at `address`. */
export function sandeshMetadata(project: string, address: string, orchestrator: string): Record<string, string> {
  return { SANDESH_PROJECT: project, SANDESH_ADDRESS: address, WORKFLOW_ORCHESTRATOR: orchestrator };
}

/** The raw answer of the project's messages read under `query`. */
export async function readMessagesRaw(handle: BoardHandle, key: string, query = ""): Promise<Answer> {
  const res = await send(handle, `/api/v2/projects/${key}/messages${query === "" ? "" : `?${query}`}`);
  const text = await res.text();
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = { unparsed: text };
  }
  return { status: res.status, body };
}

/** One page of the project's messages under `query`, answered 200. */
export async function readMessages(handle: BoardHandle, key: string, query = ""): Promise<MessagesPage> {
  const res = await readMessagesRaw(handle, key, query);
  expect(res.status, `messages read: ${JSON.stringify(res.body)}`).toBe(200);
  expect(res.body.ok).toBe(true);
  expect(Array.isArray(res.body.messages), JSON.stringify(res.body)).toBe(true);
  return res.body as unknown as MessagesPage;
}
