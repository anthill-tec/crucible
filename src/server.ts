// CR-CRU-001 §S6 — minimal production boot + GET /api/health.
// CR-CRU-008 §S4 — the CR-CRU-003 v1 shim routes are RETIRED (soak-gated):
// every legacy /api/* route now falls through to the generic 404 JSON.
// /api/health and /api/stream stay (pinned controls); the full v2 surface
// lives in src/v2.ts. The retired contract is archived in
// tests/archive/v1-contract.test.ts.

import { SQLiteError } from "bun:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SHIPPED_DATA_FILE,
  limitDisclosures,
  resolveLimit,
  serverConfigPath,
  shippedLimits,
} from "./limits.ts";
import { priceDisclosures } from "./prices.ts";
import {
  resolveStore,
  type ResolveDbPathOpts,
  type StoreResolution,
} from "./store-path.ts";
import { Store, defaultRetention, RETENTION_DISPOSABLE_KINDS } from "./store.ts";
import { GATE_MILESTONE_RECORD_FIELDS, handleV2 } from "./v2.ts";
import { codecNames } from "./codecs/index.ts";
import { resolveTimeZone, timeZoneDisclosure } from "./time-zone.ts";

// The runtime's own web classes, captured as this module loads. The router
// builds every answer, URL and stream on these, so a caller that later
// installs another library's globals (happy-dom's, in a shell test) still gets
// native objects back — and a request built on that library's classes is
// rebuilt on these before any route reads it.
const { AbortController, Headers, ReadableStream, Request, Response, URL } = globalThis;

const pkg = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string };

/**
 * Bun's own request-body bound: twice `ingest_body_bytes`' declared `max`.
 * Every value an operator can set live sits beneath it, so an oversized ingest
 * is always refused by the board's own JSON 413 (`readIngestBody` in
 * src/v2.ts), never by Bun's empty one.
 */
export function maxRequestBodySize(): number {
  return 2 * shippedLimits().ingest_body_bytes!.max;
}

export {
  resolveStore,
  type ResolveDbPathOpts,
  type StoreResolution,
  type StoreRule,
} from "./store-path.ts";

export interface StartServerOpts {
  port?: number;
  hostname?: string;
  dbPath?: string;
  /** The SSE stream's keep-alive interval in ms; defaults to 15 000. */
  keepAliveMs?: number;
}

/**
 * CR-CRU-043 §S1-§S3 — the bare-string store path: exactly {@link resolveStore}'s
 * `path`, so the two entry points can never disagree.
 */
export function resolveDbPath(opts?: ResolveDbPathOpts): string {
  return resolveStore(opts).path;
}

/** CR-CRU-139 §S1 — inputs to the listener resolver, injectable exactly as
 *  {@link ResolveDbPathOpts} is: `env`/`cwd` decide WHERE the server's own
 *  `crucible.toml` is, because that file is found beside the store. */
export interface ResolveListenerOpts {
  /** An explicit port — including `0`, which is the caller asking the kernel to choose. */
  port?: number;
  /** An explicit bind address. */
  hostname?: string;
  /** Environment the STORE (and so the config file's directory) resolves from. */
  env?: NodeJS.ProcessEnv;
  /** Base directory for the store's rule-3 probe. */
  cwd?: string;
}

/**
 * CR-CRU-139 §S1 — which layer supplied ONE AXIS of the listener. PER AXIS,
 * because port and host resolve independently: a boot may take its port from
 * an argument and its host from the file, and one word for two values could
 * not say so. `explicit` is the word {@link resolveStore} already uses.
 */
export type ListenerRule = "explicit" | "file" | "shipped";

/** CR-CRU-139 §S1 — a resolved listener, with the layer that won on each axis. */
export interface ListenerResolution {
  port: number;
  host: string;
  portRule: ListenerRule;
  hostRule: ListenerRule;
}

/** The `[server]` table a `crucible.toml` declares, or `null` when the file is
 *  absent, unparseable or carries no such table — all three being the operator
 *  having declared NOTHING, which is what the next layer down is for. */
function serverTable(file: string): Record<string, unknown> | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  try {
    const parsed = Bun.TOML.parse(text) as { server?: unknown };
    const table = parsed?.server;
    return typeof table === "object" && table !== null
      ? (table as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function declaredPort(table: Record<string, unknown> | null): number | undefined {
  const raw = table?.port;
  return typeof raw === "number" && Number.isInteger(raw) ? raw : undefined;
}

function declaredHost(table: Record<string, unknown> | null): string | undefined {
  const raw = table?.host;
  return typeof raw === "string" && raw !== "" ? raw : undefined;
}

/**
 * CR-CRU-139 §S1 — resolve the listener, first match wins, PER AXIS:
 *   1. an explicit `opts.port` / `opts.hostname` (the in-process test seam;
 *      `port: 0` is one — the caller asking the kernel to choose has chosen);
 *   2. the `[server]` table in the server's own `crucible.toml`, the file
 *      {@link serverConfigPath} already resolves beside the database;
 *   3. the SHIPPED declaration in this distribution's package data.
 *
 * `$CRUCIBLE_PORT` and `$CRUCIBLE_HOST` are RETIRED and are not read at all
 * (CR-CRU-131's retirement, applied to the listener): a retired variable that
 * silently still works is worse than either state.
 *
 * PURE — it reads the layers, opens NO SOCKET and mutates nothing. That is
 * what makes the shipped default provable without binding `:3849`, the port a
 * production install holds on exactly the two-instance machine this serves.
 */
export function resolveListener(opts?: ResolveListenerOpts): ListenerResolution {
  const file = serverTable(serverConfigPath({ env: opts?.env, cwd: opts?.cwd }));
  const shipped = serverTable(SHIPPED_DATA_FILE);
  const shippedPort = declaredPort(shipped);
  const shippedHost = declaredHost(shipped);
  if (shippedPort === undefined || shippedHost === undefined) {
    throw new Error(
      `CR-CRU-139 §S1: ${SHIPPED_DATA_FILE} declares no \`[server]\` table with a \`port\` and a ` +
        `\`host\`. That file is this distribution's PACKAGE DATA — the last resort the listener ` +
        `resolves from — so a missing declaration is a broken distribution, not an operator ` +
        `error, and there is no number compiled in to fall back to.`,
    );
  }
  const filePort = declaredPort(file);
  const fileHost = declaredHost(file);
  const explicitPort = opts?.port;
  const explicitHost = opts?.hostname;
  return {
    port: explicitPort ?? filePort ?? shippedPort,
    host: explicitHost ?? fileHost ?? shippedHost,
    portRule:
      explicitPort !== undefined ? "explicit" : filePort !== undefined ? "file" : "shipped",
    hostRule:
      explicitHost !== undefined ? "explicit" : fileHost !== undefined ? "file" : "shipped",
  };
}

export interface ServerHandle {
  server: ReturnType<typeof Bun.serve>;
  store: Store;
  stop(): void;
  /** CR-CRU-068 §S1 — the store this server opened, and the rule that chose it. */
  storeResolution: StoreResolution;
  /** CR-CRU-139 §S1 — the listener this server BOUND, and the rule that chose
   *  each axis. Always the real socket: a disclosure naming a port the process
   *  is not listening on would be a disclosure that lies. */
  listenerResolution: ListenerResolution;
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

function err(status: number, error: string): Response {
  return json({ ok: false, error }, status);
}

/** SQLite's primary result code for a lock another connection holds. */
const SQLITE_BUSY = 5;

/** Whether `error` is a wait for the store's lock that ran out (`SQLITE_BUSY`, or one of its extended codes). */
function isStoreBusy(error: unknown): boolean {
  return error instanceof SQLiteError && (error.errno & 0xff) === SQLITE_BUSY;
}

/**
 * The answer to a request whose wait for the store ran out while another
 * process held it: 503, nothing stored, and `Retry-After` in whole seconds,
 * the wait `store_lock_wait_ms` allows rounded up, 1 at the least.
 */
function busyAnswer(): Response {
  const seconds = Math.max(1, Math.ceil(resolveLimit("store_lock_wait_ms") / 1000));
  const response = err(503, "the board was busy: another process held its store; nothing was stored, send it again");
  response.headers.set("Retry-After", String(seconds));
  return response;
}

/** CR-CRU-004 §S3 — SSE stream: hello frame, store-change frames, keep-alives.
 *  `signal` aborts when the client goes away or the board stops. */
function handleStream(store: Store, signal: AbortSignal, keepAliveMs: number): Response {
  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | undefined;
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  const cleanup = (): void => {
    unsubscribe?.();
    unsubscribe = undefined;
    if (keepAlive !== undefined) {
      clearInterval(keepAlive);
      keepAlive = undefined;
    }
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (text: string): void => {
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          // Client is gone (enqueue after close/error) — tear everything down.
          cleanup();
        }
      };
      send(`data: ${JSON.stringify({ type: "hello", version: pkg.version })}\n\n`);
      unsubscribe = store.onChange((kind, projectKey) => {
        send(`data: ${JSON.stringify({ type: kind, projectKey })}\n\n`);
      });
      keepAlive = setInterval(() => {
        send(`: keep-alive ${Date.now()}\n\n`);
      }, keepAliveMs);
      // reader.cancel() from a fetch client surfaces as request abort here.
      signal.addEventListener("abort", () => {
        cleanup();
        try {
          controller.close();
        } catch {
          // Already closed/errored — nothing left to release.
        }
      });
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
    },
  });
}

// ── CR-CRU-006 §S1/§S2 — static SPA serving from public/ ───────────────────

const PUBLIC_DIR = path.resolve(fileURLToPath(new URL("../public", import.meta.url)));

/** Extensions the static handler serves directly; anything else falls to the SPA. */
const STATIC_TYPES = new Map<string, string>([
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
]);

/**
 * §S1 path safety + §S2 SPA fallback:
 * - percent-decoded traversal escaping public/ → 404;
 * - known-extension file present → served with its content-type;
 * - known-extension file MISSING → 404 (never the SPA shell as .js/.css);
 * - everything else (no extension, unknown extension) → index.html.
 */
async function handleStatic(url: URL): Promise<Response> {
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return new Response("Not Found", { status: 404 });
  }

  // Dotfile segments (".env", ".git", residual "..") are never served and
  // never fall back to the SPA — WHATWG URL normalization already collapses
  // %2e%2e dot-segments, so what remains here is a hidden-file probe.
  if (pathname.split("/").some((seg) => seg.startsWith("."))) {
    return new Response("Not Found", { status: 404 });
  }

  const resolved = path.resolve(PUBLIC_DIR, `.${pathname}`);
  if (resolved !== PUBLIC_DIR && !resolved.startsWith(PUBLIC_DIR + path.sep)) {
    return new Response("Not Found", { status: 404 });
  }

  const type = STATIC_TYPES.get(path.extname(resolved).toLowerCase());
  if (type !== undefined) {
    const file = Bun.file(resolved);
    if (await file.exists()) {
      return new Response(file, { headers: { "content-type": type } });
    }
    return new Response("Not Found", { status: 404 });
  }

  // §S2 — deep links (/, /p/<key>, overlay suffixes, extension-less paths)
  // all serve the shell; the client router takes it from there.
  const index = Bun.file(path.join(PUBLIC_DIR, "index.html"));
  return new Response(index, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

export interface CreateBoardOpts {
  /** The store the board answers from; the board disposes it on `stop`. */
  store: Store;
  /** Where that store came from, as both health routes disclose it. */
  storeResolution: StoreResolution;
  /** The bound listener, read each time health answers; `null` for a board
   *  with no socket, which never invents a port. */
  listener: () => ListenerResolution | null;
  /** The SSE stream's keep-alive interval in ms; defaults to 15 000. */
  keepAliveMs?: number;
}

/** A board's request router over one store, with or without a socket. */
export interface BoardHandle {
  store: Store;
  /** Answers one request exactly as the served board does. Never rejects: a
   *  handler that throws answers 500. */
  fetch(req: Request): Promise<Response>;
  /** Aborts every request still held (an open `/api/stream`), then disposes
   *  the store, once. */
  stop(): void;
}

/** A request built on another library's classes, rebuilt on the native ones. */
async function nativeRequest(
  req: Pick<Request, "url" | "method" | "headers" | "arrayBuffer">,
): Promise<Request> {
  if (req instanceof Request) return req;
  const headers = new Headers();
  req.headers.forEach((value, name) => headers.append(name, value));
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer();
  return new Request(req.url, { method: req.method, headers, body });
}

/**
 * The board's router over an explicit store. It resolves nothing itself — no
 * store path, no listener, no environment variable: the caller supplies all
 * three. `startServer` serves its `fetch`; a test calls it in process.
 */
export function createBoard(opts: CreateBoardOpts): BoardHandle {
  const { store, storeResolution, listener, keepAliveMs = 15_000 } = opts;
  const startedAt = Date.now();
  const held = new Set<AbortController>();
  let stopped = false;

  // Shared by GET /api/health and GET /api/v2/health (§S1 health parity).
  const healthPayload = () => {
    const bound = listener();
    return {
      ok: true,
      status: "healthy",
      version: pkg.version,
      uptime_s: (Date.now() - startedAt) / 1000,
      counts: {
        projects: store.listProjects().length,
        agents: store.listAgents().length,
        events: store.countEvents(),
      },
      // CR-CRU-068 §S1 — one site, so /api/health and /api/v2/health cannot drift.
      // CR-CRU-071 §S1 — the same site carries the schema version and what this
      // boot migrated, so an in-place upgrade is visible without shell forensics.
      store: {
        path: storeResolution.path,
        rule: storeResolution.rule,
        schemaVersion: store.schemaVersion,
        migration: store.migration,
      },
      // CR-CRU-139 §S1 — the second thing this boot resolved, at the SAME single
      // site, so the listener cannot drift between the two health routes either.
      listener: bound === null ? null : { ...bound },
      // The names this board decodes, read off the codec registries, so a client
      // can tell a board that predates server-side decoding before it sends.
      codecs: codecNames(),
      // What a gate milestone records beyond its verdict, so a client can tell
      // a board that keeps a gate's scope, suites and scope selections before it
      // posts them.
      milestones: { gate: [...GATE_MILESTONE_RECORD_FIELDS] },
      // The ingest body bound, resolved per request like every limit, so a client
      // can refuse a body the board would refuse before it sends a byte of it.
      limits: { ingest_body_bytes: resolveLimit("ingest_body_bytes") },
      // The zone the board's pages print every date and clock in, read per
      // request like every setting in the board's crucible.toml.
      timeZone: resolveTimeZone(),
    };
  };

  // The timeline reaches the records through its data layer alone.
  const timeline = store.timelineData();

  const route = (req: Request, url: URL, signal: AbortSignal): Response | Promise<Response> => {
    // CR-CRU-008 §S4 — the v1 shim is RETIRED: no legacy /api/* routes
    // remain except /api/health and /api/stream below; everything else
    // falls through to the generic 404 JSON catch-all.
    if (req.method === "GET" && url.pathname === "/api/health") {
      return Response.json(healthPayload());
    }
    // CR-CRU-004 §S3 — SSE change stream.
    if (req.method === "GET" && url.pathname === "/api/stream") {
      return handleStream(store, signal, keepAliveMs);
    }
    // CR-CRU-004 §S1 — clean v2 surface, same store instance the retired
    // shim used.
    if (url.pathname === "/api/v2" || url.pathname.startsWith("/api/v2/")) {
      const v2 = handleV2(store, req, url, { version: pkg.version, healthPayload, timeline });
      if (v2 !== null) {
        return v2;
      }
    }
    // §S2 — API error paths are always JSON {ok:false, error}.
    if (url.pathname.startsWith("/api/")) {
      return err(404, `unknown route: ${req.method} ${url.pathname}`);
    }
    // CR-CRU-006 §S1/§S2 — static SPA shell for every non-API GET.
    if (req.method === "GET") {
      return handleStatic(url);
    }
    return new Response("Not Found", { status: 404 });
  };

  return {
    store,
    async fetch(incoming: Request): Promise<Response> {
      // One controller per request, aborted when the request's own signal
      // aborts or the board stops; it is held only while the answer may still
      // be streaming (an open `/api/stream`).
      const controller = new AbortController();
      const release = (): void => {
        held.delete(controller);
      };
      controller.signal.addEventListener("abort", release, { once: true });
      if (incoming.signal.aborted) controller.abort();
      else incoming.signal.addEventListener("abort", () => controller.abort(), { once: true });
      let streaming = false;
      try {
        const req = await nativeRequest(incoming);
        const url = new URL(req.url);
        streaming = req.method === "GET" && url.pathname === "/api/stream" && !controller.signal.aborted;
        if (streaming) held.add(controller);
        return await route(req, url, controller.signal);
      } catch (error) {
        streaming = false;
        // A wait for the store that ran out says the board was busy, and to send it again.
        if (isStoreBusy(error)) return busyAnswer();
        // Anything else is answered as `Bun.serve` answers a throwing handler: logged, and a 500.
        console.error(error);
        return new Response(null, { status: 500 });
      } finally {
        if (!streaming) release();
      }
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      for (const controller of [...held]) controller.abort();
      held.clear();
      store.dispose();
    },
  };
}

export function startServer(opts?: StartServerOpts): ServerHandle {
  // CR-CRU-043 §S1-§S3 — no CWD-relative default: explicit opts, then CRUCIBLE_DB,
  // then an existing ./data/crucible.db, then the user data directory.
  // CR-CRU-068 §S1 — resolved ONCE here; the rule travels with the path so the
  // handle, both health routes and the boot banner all disclose the same identity.
  const storeResolution = resolveStore({ dbPath: opts?.dbPath });
  const dbPath = storeResolution.path;
  if (dbPath !== ":memory:") {
    mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const store = Store.open(dbPath);

  // CR-CRU-139 §S1 — and the listener, through the same three-layer shape, by
  // the PURE resolver that binds nothing.
  const resolvedListener = resolveListener({ port: opts?.port, hostname: opts?.hostname });

  // What is DISCLOSED is the socket that was actually BOUND: the rules name the
  // layer that decided, but `port: 0` means the KERNEL — not the resolver — had
  // the last word, and a disclosure naming `0` would be one nobody could
  // connect to. It starts as what the layers decided and is corrected to the
  // real socket the moment `Bun.serve` returns one, a few lines below.
  //
  // Declared HERE, beside `storeResolution` and BEFORE the payload that reads
  // it, for the same reason `storeResolution` is: a binding introduced after
  // `healthPayload` would leave the payload closing over its own temporal dead
  // zone — correct only for as long as nothing ever calls it during boot, which
  // is a property of the call sites rather than of this code.
  let listenerResolution: ListenerResolution = resolvedListener;

  // The health routes disclose the BOUND listener, read when they answer.
  const board = createBoard({
    store,
    storeResolution,
    listener: () => listenerResolution,
    keepAliveMs: opts?.keepAliveMs,
  });

  const server = Bun.serve({
    // CR-CRU-139 §S1 — the listener is CONFIGURATION: an explicit argument,
    // else this server's own `crucible.toml`, else the shipped declaration.
    // The API is unauthenticated and dataPath ingest reads server-side files,
    // so the shipped host stays loopback and widening it is an operator's
    // explicit act IN THAT FILE — `$CRUCIBLE_PORT`/`$CRUCIBLE_HOST` are
    // retired and are not read at all.
    port: resolvedListener.port,
    hostname: resolvedListener.host,
    // §S3 — SSE connections are long-lived and quiet between 15s keep-alives;
    // Bun's default 10s idleTimeout would reset them mid-stream.
    idleTimeout: 0,
    maxRequestBodySize: maxRequestBodySize(),
    fetch: board.fetch,
  });

  // CR-CRU-139 §S1 — the correction promised above: the bound socket replaces
  // whatever the layers proposed, so `port: 0` is disclosed as the port the
  // kernel chose rather than as the request that was made for it.
  listenerResolution = {
    ...resolvedListener,
    port: typeof server.port === "number" ? server.port : resolvedListener.port,
    host:
      server.hostname !== undefined && server.hostname !== ""
        ? server.hostname
        : resolvedListener.host,
  };

  return {
    server,
    store,
    storeResolution,
    listenerResolution,
    // CR-CRU-200 §S4 — the board's shutdown disposes its store, so no
    // deferred live frame fires after the board has stopped.
    stop: () => {
      server.stop(true);
      board.stop();
    },
  };
}

/**
 * CR-CRU-129 §S2 — an unconfigured cap means NO cap, and the boot SAYS SO.
 *
 * Deleting `DEFAULT_RETENTION = 100` made retention opt-in, and an opt-in
 * nobody is told about is how the next silent growth starts: a project with no
 * `retention` of its own, on a board whose own `crucible.toml` declares no
 * `[limits.retention]` either, prunes NOTHING for ever without a word. So the
 * disclosure goes on the same channel that already names the store and a
 * schema rewrite — the boot banner — and it names both the projects that are
 * unbounded and the FILE and the LIMIT that would bound them — §S1b retired
 * the environment override this advice used to name, and advice naming it
 * would send an operator to a lever that moves nothing.
 *
 * `null` when a cap resolves, because a line that is always printed discloses
 * nothing. The operator's fallback silences it for every project at once; a
 * project's own `retention` — including `0`, which is a DECLARED cap — silences
 * it for that project alone.
 *
 * The kinds are read off `RETENTION_DISPOSABLE_KINDS` rather than listed here,
 * so the warning can never describe a sweep the store no longer performs.
 */
export function retentionDisclosure(store: Store): string | null {
  if (defaultRetention() !== undefined) return null;
  const uncapped = store.listProjects().filter((project) => project.retention === undefined);
  if (uncapped.length === 0) return null;
  const kinds = [...RETENTION_DISPOSABLE_KINDS].sort().join(", ");
  const named = uncapped.map((project) => project.name).join(", ");
  const file = serverConfigPath();
  return (
    `[crucible] WARNING: event retention is UNBOUNDED for ${uncapped.length} project(s) ` +
    `(${named}) — neither a per-project \`retention\` nor a \`[limits.retention]\` table in ` +
    `${file} resolves a cap, so ${kinds} events are never evicted and the store grows without ` +
    `limit. Declare \`[limits.retention]\` in ${file} to bound every project, or configure ` +
    `\`retention\` on each project named above.`
  );
}

if (import.meta.main) {
  const handle = startServer();
  console.log(`[crucible] listening on http://localhost:${handle.server.port}`);
  // CR-CRU-139 §S1 — the listener is disclosed the way the store already is,
  // taken from the handle rather than re-resolved, and NAMING THE LAYER: an
  // operator surprised by a port can see whether their file was read at all.
  console.log(
    `[crucible] listener ${handle.listenerResolution.host}:${handle.listenerResolution.port} ` +
      `(port: ${handle.listenerResolution.portRule}, host: ${handle.listenerResolution.hostRule})`,
  );
  // CR-CRU-068 §S1 — the store is disclosed at boot, taken from the handle rather
  // than re-resolved, so the banner can never name a store the server did not open.
  console.log(
    `[crucible] store ${handle.storeResolution.path} (rule: ${handle.storeResolution.rule}, schema v${handle.store.schemaVersion})`,
  );
  // CR-CRU-071 §S1 — a boot that rewrote the store's schema says so, naming the
  // recovery point it wrote first.
  const migrated = handle.store.migration;
  if (migrated !== null) {
    console.log(
      `[crucible] migrated store schema v${migrated.from} -> v${migrated.to}` +
        (migrated.backupPath === null ? "" : ` (pre-upgrade backup: ${migrated.backupPath})`),
    );
  }
  // CR-CRU-131 §S1b — a limits file that could not be read, and every `value`
  // refused for leaving the range declared beside it, on the same channel that
  // already names the store: a refusal nobody is told about is a board running
  // at a number its operator did not choose. Silent when the file is readable
  // and every value is legal.
  for (const disclosure of limitDisclosures()) {
    console.log(disclosure);
  }
  // A `[prices]` field that is no price is refused on the same channel: the
  // field keeps its shipped price, or has none, and the operator is told which
  // file, entry, field and value.
  for (const disclosure of priceDisclosures()) {
    console.log(disclosure);
  }
  // A `time_zone` that is no time zone is refused on the same channel: the
  // board reads UTC, and the operator is told which file and which value.
  const badZone = timeZoneDisclosure();
  if (badZone !== null) {
    console.log(badZone);
  }
  // CR-CRU-129 §S2 — retention became opt-in when the literal default went, so
  // a board on which nothing bounds it discloses that at boot instead of
  // growing quietly. Silent when a cap resolves.
  const unbounded = retentionDisclosure(handle.store);
  if (unbounded !== null) {
    console.log(unbounded);
  }
  // CR-CRU-024 §S5.2 — a graceful stop checkpoints EVERY active cycle's timer
  // (all plans, all projects) before exit, so an orderly shutdown never loses
  // in-flight epoch state; only a hard power cut falls back to the <=60s
  // read-cadence tolerance (CR-023 §S3). Wired ONLY on the real boot path
  // (import.meta.main), so test teardown — which calls handle.stop() directly,
  // never a signal — is never affected.
  const gracefulStop = (signal: string): void => {
    const checkpointed = handle.store.checkpointAllActive();
    console.log(`[crucible] ${signal}: checkpointed ${checkpointed} active cycle(s), stopping`);
    handle.stop();
    process.exit(0);
  };
  process.on("SIGTERM", () => gracefulStop("SIGTERM"));
  process.on("SIGINT", () => gracefulStop("SIGINT"));
}
