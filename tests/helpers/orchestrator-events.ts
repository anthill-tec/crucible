// The orchestrator-event routes, driven the way an orchestrator's client
// drives them, and the reads the event suites share.
//
// The wire, as the event suites pin it:
//   POST /api/v2/orchestrator-events  {projectKey, type, reporter, text,
//        cycleId?, cr?, at?}                     → 201 {ok: true, id, …}
//   GET  /api/v2/projects/<key>/orchestrator-events?cycleId=&cr=&since=&until=&limit=&before=
//                                                 → 200 {ok, events, totalCount, next?}
//   An event reads {id, type, reporter, text, at, cycleId?, cr?}: newest first
//   by `at`, a tie by the order recorded (the later recorded first); `since`
//   inclusive, `until` exclusive; `next` an opaque cursor fed back as `before`.
//
// Every board here runs in process (`bootInProcess`, no socket).
import { expect } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { postJson, send } from "./run-stream-harness.ts";
import type { Answer } from "./run-stream-harness.ts";

/** One orchestrator event as the read answers it. */
export interface OrchestratorEventWire {
  id: unknown;
  type: string;
  reporter: string;
  text: string;
  at: number;
  cycleId?: number;
  cr?: string;
}

/** One page of a project's orchestrator events. */
export interface EventsPage {
  ok: boolean;
  events: OrchestratorEventWire[];
  totalCount: number;
  next?: unknown;
}

export const EVENTS_ROUTE = "/api/v2/orchestrator-events";

export function postEvent(handle: BoardHandle, body: Record<string, unknown>): Promise<Answer> {
  return postJson(handle, EVENTS_ROUTE, body);
}

/** Post an event that must be recorded; answers its id. */
export async function recordedEvent(handle: BoardHandle, body: Record<string, unknown>): Promise<unknown> {
  const res = await postEvent(handle, body);
  expect(res.status, `orchestrator event: ${JSON.stringify(res.body)}`).toBe(201);
  expect(res.body.ok).toBe(true);
  const id = res.body.id;
  expect(id === undefined || id === null || id === "", "an event id").toBe(false);
  return id;
}

/** The raw answer of the project's events read under `query`. */
export async function readEventsRaw(handle: BoardHandle, key: string, query = ""): Promise<Answer> {
  const res = await send(handle, `/api/v2/projects/${key}/orchestrator-events${query === "" ? "" : `?${query}`}`);
  const text = await res.text();
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = { unparsed: text };
  }
  return { status: res.status, body };
}

/** One page of the project's events under `query`, answered 200. */
export async function readEvents(handle: BoardHandle, key: string, query = ""): Promise<EventsPage> {
  const res = await readEventsRaw(handle, key, query);
  expect(res.status, `events read: ${JSON.stringify(res.body)}`).toBe(200);
  expect(res.body.ok).toBe(true);
  expect(Array.isArray(res.body.events), JSON.stringify(res.body)).toBe(true);
  return res.body as unknown as EventsPage;
}

/** A cursor a page answered as `next`, made ready to feed back as `before`. */
export function cursorOf(value: unknown): string {
  expect(value === undefined || value === null, "a cursor to the next page").toBe(false);
  return encodeURIComponent(String(value));
}
