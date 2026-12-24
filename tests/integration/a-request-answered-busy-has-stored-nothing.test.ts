// Feature: a request the board answers *busy* (503, its wait for the store run
// out while another holder kept the write lock) has stored nothing, however
// many things it writes, and a page has heard nothing of it; sent again once
// the lock goes, it ends as if it had been sent once.
//
// The fault lives BETWEEN two of a request's own commits, so a lock held for
// the whole request never shows it. Each test therefore sweeps the lock across
// the request: on a fresh board for each k = 0, 1, 2, …, another connection on
// the same store file takes the write lock (`BEGIN IMMEDIATE`) at the moment
// the board is about to make its (k+1)-th top-level write of the request — a
// write statement, or a transaction's start, made while the board's own
// connection is in no transaction. Writes inside one of the board's
// transactions are not boundaries and never take the lock. The moment is
// found by the board's own calls into its connection, never by timing or
// sleep: the lock is taken synchronously, before the write that meets it, so
// that write waits out `store_lock_wait_ms` and the request is answered 503.
// The sweep ends at the first k whose moment the request never reaches; that
// run, with no lock taken, must end as if sent once too.
//
// For each k the test asserts: a 503 announced nothing (no store change a
// page hears) and stored nothing (every read below shows the state from before
// the request); sent again, the request is accepted; and either way it ends as
// if sent once. Every problem across the sweep is collected and asserted
// together, so one run names every boundary that leaks.
//
// Why no fake proves it: the refusal is SQLite's own (`SQLITE_BUSY` from a
// real lock on a real store file), and what must hold is what the board's
// real store holds afterwards. The holder is a second connection on the same
// file, in this process: it takes the same file lock another process would,
// and the board's wait for it runs out the same way.
//
// The board runs in process (no socket) on a scratch store file under a fresh
// OS tmpdir, removed after each test.
import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import type { BoardHandle } from "../../src/server.ts";
import {
  bootInProcess as bootOnFile,
  closeStream,
  eventLine,
  getJson,
  openRun,
  postJson,
  register,
  sendAll,
  batchesOf,
} from "../helpers/run-stream-harness.ts";
import type { Answer } from "../helpers/run-stream-harness.ts";
import { addProject } from "../helpers/agent-sessions.ts";
import { backdateAgent, restoreServerLimitsFixture, serverConfigDir } from "../helpers/server-limits-fixture.ts";
import { ORCH, plan, propose, readQueue, sequence, waveOf } from "../helpers/wave-budgets.ts";

const handles: BoardHandle[] = [];
const holders: Database[] = [];

afterEach(() => {
  while (holders.length > 0) holders.pop()!.close();
  while (handles.length > 0) handles.pop()!.stop();
  restoreServerLimitsFixture();
});

/** A board on a scratch store file. */
function boardOnFile(): { h: BoardHandle; dbPath: string } {
  const dbPath = join(serverConfigDir(), "crucible.db");
  const h = bootOnFile(dbPath);
  handles.push(h);
  return { h, dbPath };
}

// ── The lock, brought in between two of a request's commits ─────────────────

type Call = (...args: unknown[]) => unknown;

/** A statement that writes: the kind a top-level write is made of. */
const WRITE_SQL = /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b|^\s*WITH\b[\s\S]*\b(INSERT|UPDATE|DELETE|REPLACE)\b/i;

interface Interleave {
  /** Whether the lock was taken: the request reached its (k+1)-th top-level write. */
  readonly fired: boolean;
  /** Stop watching the board's connection; its own calls are untouched after. */
  stop(): void;
  /** Let the lock go. */
  release(): void;
}

/**
 * Watch the board's connection, and take the store's write lock on a second
 * connection just before the board makes its (k+1)-th top-level write: a
 * write statement, or a transaction's start, while its connection is in no
 * transaction. k = 0 takes it before the request's first write.
 */
function lockBeforeWrite(h: BoardHandle, dbPath: string, k: number): Interleave {
  const db = (h.store as unknown as { db: Database }).db;
  const calls = db as unknown as Record<string, Call>;
  let watching = true;
  let writes = 0;
  let holder: Database | null = null;
  let fired = false;

  const beforeWrite = (): void => {
    if (!watching || db.inTransaction) return;
    if (writes === k && holder === null) {
      holder = new Database(dbPath);
      holders.push(holder);
      holder.exec("BEGIN IMMEDIATE");
      fired = true;
    }
    writes += 1;
  };

  const watched = new WeakSet<object>();
  const watchStatement = (statement: unknown): unknown => {
    const methods = statement as Record<string, Call>;
    if (watched.has(methods)) return statement;
    watched.add(methods);
    for (const name of ["run", "get", "all", "values", "iterate"]) {
      const original = methods[name];
      if (typeof original !== "function") continue;
      methods[name] = (...args: unknown[]) => {
        beforeWrite();
        return original.apply(statement, args);
      };
    }
    return statement;
  };

  const originals: Record<string, Call> = {};
  for (const name of ["query", "prepare"]) {
    const original = calls[name]!;
    originals[name] = original;
    calls[name] = (...args: unknown[]) => {
      const statement = original.apply(db, args);
      return typeof args[0] === "string" && WRITE_SQL.test(args[0]) ? watchStatement(statement) : statement;
    };
  }
  for (const name of ["run", "exec"]) {
    const original = calls[name]!;
    originals[name] = original;
    calls[name] = (...args: unknown[]) => {
      if (typeof args[0] === "string" && WRITE_SQL.test(args[0])) beforeWrite();
      return original.apply(db, args);
    };
  }
  const originalTransaction = calls.transaction!;
  originals.transaction = originalTransaction;
  calls.transaction = (...args: unknown[]) => {
    const made = originalTransaction.apply(db, args) as Call & Record<"deferred" | "immediate" | "exclusive", Call>;
    const starting = (variant: Call): Call => (...inner: unknown[]) => {
      beforeWrite();
      return variant(...inner);
    };
    return Object.assign(starting(made), {
      deferred: starting(made.deferred),
      immediate: starting(made.immediate),
      exclusive: starting(made.exclusive),
    });
  };

  return {
    get fired() {
      return fired;
    },
    stop() {
      watching = false;
      for (const [name, original] of Object.entries(originals)) calls[name] = original;
    },
    release() {
      if (holder === null) return;
      holder.exec("ROLLBACK");
      holder.close();
      holders.splice(holders.indexOf(holder), 1);
      holder = null;
    },
  };
}

// ── The sweep ───────────────────────────────────────────────────────────────

/** One request on a board readied for it, and the reads that show what it stores. */
interface Prepared<T> {
  send(): Promise<Answer>;
  /** The status the route accepts the request with. */
  accepted: number;
  /** What the request stores, as the board's own reads show it. */
  read(): Promise<T>;
  /** How the state the request ends in differs from its having been sent once. */
  once(seen: T): string[];
}

/** A request's Prepared, its read's type inferred from the read itself. */
function prepared<T>(p: Prepared<T>): Prepared<T> {
  return p;
}

function differs(label: string, actual: unknown, expected: unknown): string[] {
  return Bun.deepEquals(actual, expected) ? [] : [`${label}: ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`];
}

/** The most top-level writes one request is swept across before the sweep gives up. */
const MOST_WRITES = 16;

/**
 * Send the request once on a fresh board for each k, the lock taken before its
 * (k+1)-th top-level write, until a k it never reaches. Answers every problem
 * found, and how many boundaries the lock was taken at.
 */
async function sweep<T>(prepare: (h: BoardHandle) => Promise<Prepared<T>>): Promise<{ problems: string[]; locked: number }> {
  const problems: string[] = [];
  let locked = 0;
  for (let k = 0; k <= MOST_WRITES; k++) {
    if (k === MOST_WRITES) {
      problems.push(`the request was still writing at its ${MOST_WRITES + 1}th top-level write`);
      break;
    }
    const { h, dbPath } = boardOnFile();
    const p = await prepare(h);
    const before = await p.read();

    const heard: string[] = [];
    const unsubscribe = h.store.onChange((kind) => heard.push(kind));
    const interleave = lockBeforeWrite(h, dbPath, k);
    const answer = await p.send();
    interleave.stop();
    unsubscribe();
    interleave.release();

    const at = interleave.fired ? `the lock taken before top-level write ${k + 1}` : "no lock taken";
    if (interleave.fired) locked += 1;
    if (answer.status === 503) {
      if (!interleave.fired) problems.push(`${at}: answered 503 ${JSON.stringify(answer.body)}`);
      problems.push(...differs(`${at}: answered busy, and a page heard`, heard, []));
      problems.push(...differs(`${at}: answered busy, and stored`, await p.read(), before));
      const again = await p.send();
      problems.push(...differs(`${at}: sent again, answered`, [again.status, again.body.ok], [p.accepted, true]));
      problems.push(...p.once(await p.read()).map((problem) => `${at}, then sent again: ${problem}`));
    } else {
      problems.push(...differs(`${at}: answered`, [answer.status, answer.body.ok], [p.accepted, true]));
      problems.push(...p.once(await p.read()).map((problem) => `${at}: ${problem}`));
    }
    if (!interleave.fired) break;
  }
  return { problems, locked };
}

// ── The board's reads ───────────────────────────────────────────────────────

interface AgentSeen {
  agentId: string;
  role: string | null;
  message: string;
  lastSeen: number;
}

async function agentsOf(h: BoardHandle, key: string): Promise<AgentSeen[]> {
  const body = await getJson(h, `/api/v2/agents?project=${key}`);
  return (body.agents as Array<Record<string, unknown>>).map((agent) => ({
    agentId: agent.agentId as string,
    role: (agent.role as string | undefined) ?? null,
    message: agent.message as string,
    lastSeen: agent.lastSeen as number,
  }));
}

interface EventSeen {
  id: string;
  kind: string;
  agentId: string;
  action?: string;
  label?: string;
}

/** The project's events, newest first. */
async function eventsOf(h: BoardHandle, key: string): Promise<EventSeen[]> {
  const body = await getJson(h, `/api/v2/events?project=${key}&limit=200`);
  return (body.events as Array<Record<string, unknown>>).map((event) => ({
    id: event.id as string,
    kind: event.kind as string,
    agentId: event.agentId as string,
    ...(event.action !== undefined ? { action: event.action as string } : {}),
    ...(event.label !== undefined ? { label: event.label as string } : {}),
  }));
}

/** The project's open runs, by the agent running each. */
async function openRunAgents(h: BoardHandle, key: string): Promise<string[]> {
  const body = await getJson(h, `/api/v2/events?project=${key}`);
  return (body.openRuns as Array<Record<string, unknown>>).map((run) => run.agentId as string);
}

/**
 * A run's state, and the event that settled it (null while none did). An open
 * run is read off the events feed's open runs (the live read answers only one
 * that holds a live state); a settled one off the live read.
 */
async function runState(h: BoardHandle, key: string, runId: string): Promise<{ state: string; eventId: string | null }> {
  const feed = await getJson(h, `/api/v2/events?project=${key}`);
  if ((feed.openRuns as Array<Record<string, unknown>>).some((run) => run.runId === runId)) {
    return { state: "open", eventId: null };
  }
  const body = await getJson(h, `/api/v2/runs/${runId}/live`);
  return { state: body.state as string, eventId: (body.eventId as string | undefined) ?? null };
}

/** An agent's touch, the part of its row every write a request makes on its behalf moves. */
async function touchOf(h: BoardHandle, key: string, agentId: string): Promise<Pick<AgentSeen, "message" | "lastSeen"> | null> {
  const agent = (await agentsOf(h, key)).find((seen) => seen.agentId === agentId);
  return agent === undefined ? null : { message: agent.message, lastSeen: agent.lastSeen };
}

/** Register `agentId` and set its last sign of life back, so any touch a request makes on it shows. */
async function registeredQuiet(h: BoardHandle, key: string, agentId: string): Promise<void> {
  await register(h, key, agentId);
  backdateAgent(h.store, key, agentId, 5_000);
}

// ── An agent's registration and unregistration ──────────────────────────────

describe("an agent's registration answered busy has stored nothing, and sent again ends as if sent once", () => {
  test("wherever the lock falls among its writes: one agent row and one `registered` event", async () => {
    const AGENT = "twice-registered-orch";
    const { problems, locked } = await sweep(async (h) => {
      const key = addProject(h, "busy-register");
      const read = async () => ({
        agents: (await agentsOf(h, key)).map((agent) => ({ agentId: agent.agentId, role: agent.role })),
        lifecycle: (await eventsOf(h, key))
          .filter((event) => event.kind === "lifecycle")
          .map((event) => ({ agentId: event.agentId, action: event.action })),
      });
      return prepared({
        send: () => postJson(h, "/api/v2/agents/register", { projectKey: key, agentId: AGENT, role: "ORCHESTRATOR" }),
        accepted: 200,
        read,
        once: (seen) => [
          ...differs("the agents", seen.agents, [{ agentId: AGENT, role: "ORCHESTRATOR" }]),
          ...differs("the lifecycle events", seen.lifecycle, [{ agentId: AGENT, action: "registered" }]),
        ],
      });
    });
    expect(locked).toBeGreaterThanOrEqual(1);
    expect(problems).toEqual([]);
  }, 60_000);

  test("wherever the lock falls among its writes: no agent row and one `unregistered` event", async () => {
    const AGENT = "twice-unregistered-orch";
    const { problems, locked } = await sweep(async (h) => {
      const key = addProject(h, "busy-unregister");
      await register(h, key, AGENT);
      const read = async () => ({
        agents: (await agentsOf(h, key)).map((agent) => agent.agentId),
        lifecycle: (await eventsOf(h, key))
          .filter((event) => event.kind === "lifecycle")
          .map((event) => ({ agentId: event.agentId, action: event.action })),
      });
      return prepared({
        send: () => postJson(h, "/api/v2/agents/unregister", { projectKey: key, agentId: AGENT }),
        accepted: 200,
        read,
        once: (seen) => [
          ...differs("the agents", seen.agents, []),
          // Newest first: the unregistration, once, after the registration.
          ...differs("the lifecycle events", seen.lifecycle, [
            { agentId: AGENT, action: "unregistered" },
            { agentId: AGENT, action: "registered" },
          ]),
        ],
      });
    });
    expect(locked).toBeGreaterThanOrEqual(1);
    expect(problems).toEqual([]);
  }, 60_000);
});

// ── An ingested run, by every ingest route ──────────────────────────────────

const INGESTER = "busy-ingest-red";

/** Two passing tests: what the run under test reports, by each route's own form. */
const JUNIT_TWO_PASSING = [
  '<testsuite name="Busy" tests="2">',
  '<testcase name="b1" time="0.01"/>',
  '<testcase name="b2" time="0.01"/>',
  "</testsuite>",
].join("\n");
const PARSED_TWO_PASSING = {
  summary: { total: 2, passed: 2, failed: 0, pending: 0, duration_ms: 20 },
  tree: [
    {
      name: "Busy",
      status: "pass",
      children: [
        { name: "b1", status: "pass", duration_ms: 10 },
        { name: "b2", status: "pass", duration_ms: 10 },
      ],
    },
  ],
};
const STREAM_TWO_PASSING =
  eventLine({ event: "run-start", total: 2 }) +
  eventLine({ event: "test-end", id: "b-1", name: "b1", suite: "Busy", file: "src/b.test.ts", status: "pass", duration_ms: 10 }) +
  eventLine({ event: "test-end", id: "b-2", name: "b2", suite: "Busy", file: "src/b.test.ts", status: "pass", duration_ms: 10 });
const TSC_ONE_ERROR = "src/a.ts(1,1): error TS2304: Cannot find name 'x'.";

/** A prior run, one passing test: its outcome differs from the run under test's. */
const PRIOR_RUN = {
  summary: { total: 1, passed: 1, failed: 0, pending: 0, duration_ms: 5 },
  tree: [{ name: "Prior", status: "pass", children: [{ name: "p1", status: "pass", duration_ms: 5 }] }],
};

interface IngestRoute {
  name: string;
  /** The kind of event the run under test files. */
  kind: "test" | "compile";
  /** Make the run ready to close by this route (a streamed run sends its stream). */
  ready(h: BoardHandle, key: string, runId: string): Promise<void>;
  /** The ingest that closes the run. */
  close(h: BoardHandle, key: string, runId: string): Promise<Answer>;
}

const INGEST_ROUTES: IngestRoute[] = [
  {
    name: "a JUnit report (POST /api/v2/runs, codec junit)",
    kind: "test",
    ready: async () => {},
    close: (h, key, runId) =>
      postJson(h, "/api/v2/runs", { projectKey: key, agentId: INGESTER, runId, codec: "junit", data: JUNIT_TWO_PASSING }),
  },
  {
    name: "a parsed run (POST /api/v2/runs/parsed)",
    kind: "test",
    ready: async () => {},
    close: (h, key, runId) => postJson(h, "/api/v2/runs/parsed", { projectKey: key, agentId: INGESTER, runId, ...PARSED_TWO_PASSING }),
  },
  {
    name: "a compile report (POST /api/v2/runs/compile)",
    kind: "compile",
    ready: async () => {},
    close: (h, key, runId) =>
      postJson(h, "/api/v2/runs/compile", { projectKey: key, agentId: INGESTER, runId, format: "tsc", errors: TSC_ONE_ERROR }),
  },
  {
    name: "a streamed run's close (POST /api/v2/runs, codec crucible-events)",
    kind: "test",
    // One batch: a single batch's frame goes out at once, so no deferred frame is left pending.
    ready: (h, key, runId) => sendAll(h, runId, key, INGESTER, batchesOf(STREAM_TWO_PASSING, [])),
    close: (h, key, runId) => closeStream(h, key, INGESTER, runId),
  },
];

/** The retention cap of the project the run is ingested into. */
const RETENTION = 3;

describe("an ingested run answered busy has stored nothing, and sent again ends as if sent once", () => {
  for (const route of INGEST_ROUTES) {
    test(`${route.name}, wherever the lock falls among its writes: one run, one event for it, its run ended, and retention applied`, async () => {
      const { problems, locked } = await sweep(async (h) => {
        // A project at its retention cap before the run: its agent's
        // registration and two prior runs, three events for a cap of three.
        const key = crypto.randomUUID();
        h.store.addProject({ key, name: "busy-ingest", type: "backend", sutRoot: "/tmp/busy-ingest", retention: RETENTION });
        await register(h, key, INGESTER);
        const priors: string[] = [];
        for (let i = 0; i < 2; i++) {
          const prior = await postJson(h, "/api/v2/runs/parsed", { projectKey: key, agentId: INGESTER, ...PRIOR_RUN });
          expect(prior.status, `prior run ${i}: ${JSON.stringify(prior.body)}`).toBe(200);
          priors.push(prior.body.event as string);
        }
        const runId = await openRun(h, key, INGESTER, { stack: "bun", tier: "unit" });
        await route.ready(h, key, runId);
        backdateAgent(h.store, key, INGESTER, 5_000);

        const read = async () => ({
          events: (await eventsOf(h, key)).map((event) => [event.id, event.kind]).sort(),
          run: await runState(h, key, runId),
          agent: await touchOf(h, key, INGESTER),
        });
        return prepared({
          send: () => route.close(h, key, runId),
          accepted: 200,
          read,
          once: (seen) => [
            ...differs("the run", seen.run.state, "ended"),
            // The oldest event (the registration) evicted: the two prior runs
            // and the one event the run filed, the event that settled it.
            ...differs(
              "the project's events",
              seen.events,
              [...priors.map((id) => [id, "test"]), [seen.run.eventId, route.kind]].sort(),
            ),
          ],
        });
      });
      expect(locked).toBeGreaterThanOrEqual(1);
      expect(problems).toEqual([]);
    }, 60_000);
  }
});

// ── The other write routes that commit more than once in a request ──────────

const NO_MISTAKES_GATE = {
  intent: "busy gate",
  outcome: "passed",
  steps: [
    { name: "review", status: "passed", findings: { total: 0, autoFix: 0, askUser: 0, fixed: 0 } },
    { name: "test", status: "passed" },
  ],
};

describe("another write that commits more than once, answered busy, has stored nothing, and sent again ends as if sent once", () => {
  test("a run's start (POST /api/v2/runs/start): one open run, its agent touched once", async () => {
    const AGENT = "busy-starter";
    const { problems, locked } = await sweep(async (h) => {
      const key = addProject(h, "busy-run-start");
      await registeredQuiet(h, key, AGENT);
      const read = async () => ({ open: await openRunAgents(h, key), agent: await touchOf(h, key, AGENT) });
      return prepared({
        send: () => postJson(h, "/api/v2/runs/start", { projectKey: key, agentId: AGENT, stack: "bun", tier: "unit" }),
        accepted: 202,
        read,
        once: (seen) => differs("the open runs", seen.open, [AGENT]),
      });
    });
    expect(locked).toBeGreaterThanOrEqual(1);
    expect(problems).toEqual([]);
  }, 60_000);

  test("a gate snapshot (POST /api/v2/gates): one gate", async () => {
    const AGENT = "busy-gate-orch";
    const { problems, locked } = await sweep(async (h) => {
      const key = addProject(h, "busy-gate");
      await registeredQuiet(h, key, AGENT);
      const read = async () => ({
        gates: (await eventsOf(h, key)).filter((event) => event.kind === "gate").map((event) => event.agentId),
        agent: await touchOf(h, key, AGENT),
      });
      return prepared({
        send: () => postJson(h, "/api/v2/gates", { projectKey: key, agentId: AGENT, gate: NO_MISTAKES_GATE }),
        accepted: 201,
        read,
        once: (seen) => differs("the gates", seen.gates, [AGENT]),
      });
    });
    expect(locked).toBeGreaterThanOrEqual(1);
    expect(problems).toEqual([]);
  }, 60_000);

  test("a gate decision (POST /api/v2/gate-decisions): one decision on its gate's run", async () => {
    const AGENT = "busy-decision-orch";
    const RUN = "run-busy-decision";
    const { problems, locked } = await sweep(async (h) => {
      const key = addProject(h, "busy-gate-decision");
      await register(h, key, AGENT);
      const gate = await postJson(h, "/api/v2/gates", { projectKey: key, agentId: AGENT, gate: { ...NO_MISTAKES_GATE, run: { id: RUN } } });
      expect(gate.status, JSON.stringify(gate.body)).toBe(201);
      backdateAgent(h.store, key, AGENT, 5_000);
      const read = async () => {
        const detail = await getJson(h, `/api/v2/events/${gate.body.event as string}`);
        const decisions = ((detail.event as Record<string, unknown>).decisions as Array<Record<string, unknown>> | undefined) ?? [];
        return {
          decisions: decisions.map((decision) => [decision.agentId, decision.action]),
          agent: await touchOf(h, key, AGENT),
        };
      };
      return prepared({
        send: () => postJson(h, "/api/v2/gate-decisions", { projectKey: key, agentId: AGENT, decision: { runId: RUN, action: "approve" } }),
        accepted: 201,
        read,
        once: (seen) => differs("the gate's decisions", seen.decisions, [[AGENT, "approve"]]),
      });
    });
    expect(locked).toBeGreaterThanOrEqual(1);
    expect(problems).toEqual([]);
  }, 60_000);

  test("a milestone (POST /api/v2/milestones): one milestone", async () => {
    const AGENT = "busy-milestone-orch";
    const LABEL = "busy gap-analysis";
    const { problems, locked } = await sweep(async (h) => {
      const key = addProject(h, "busy-milestone");
      await registeredQuiet(h, key, AGENT);
      const read = async () => ({
        milestones: (await eventsOf(h, key)).filter((event) => event.kind === "milestone").map((event) => event.label),
        agent: await touchOf(h, key, AGENT),
      });
      return prepared({
        send: () =>
          postJson(h, "/api/v2/milestones", {
            projectKey: key,
            agentId: AGENT,
            type: "gap-analysis",
            label: LABEL,
            context: { cr: "W-A", wave: "2" },
          }),
        accepted: 201,
        read,
        once: (seen) => differs("the milestones", seen.milestones, [LABEL]),
      });
    });
    expect(locked).toBeGreaterThanOrEqual(1);
    expect(problems).toEqual([]);
  }, 60_000);

  test("a wave's order and budget in one call (POST …/queue/sequence): the order applied, the budget declared and journalled once", async () => {
    const { problems, locked } = await sweep(async (h) => {
      const key = addProject(h, "busy-wave-sequence");
      await register(h, key, ORCH);
      const b = { h, key };
      await propose(b, "1.1.0");
      for (const cr of ["W-A", "W-B"]) await plan(b, cr, "1.1.0", "13");
      const read = async () => {
        const q = await readQueue(b);
        const wave = waveOf(q, "1.1.0", "13");
        return {
          order: q.entries
            .filter((entry) => entry.release === "1.1.0" && entry.wave === "13")
            .sort((x, y) => x.seq - y.seq)
            .map((entry) => entry.cr),
          budget: wave.budget?.usd ?? null,
          journal: wave.budgetJournal.map((row) => (row.withdrawn === true ? "withdrawn" : row.usd)),
        };
      };
      return prepared({
        send: () => sequence(b, { release: "1.1.0", wave: "13", crs: ["W-B", "W-A"], budget: 12 }),
        accepted: 200,
        read,
        once: (seen) => [
          ...differs("the wave's order", seen.order, ["W-B", "W-A"]),
          ...differs("the wave's budget", seen.budget, 12),
          ...differs("the wave's budget journal", seen.journal, [12]),
        ],
      });
    });
    expect(locked).toBeGreaterThanOrEqual(1);
    expect(problems).toEqual([]);
  }, 60_000);
});
