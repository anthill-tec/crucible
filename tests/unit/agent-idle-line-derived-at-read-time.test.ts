// CR-CRU-157 §S3/G5/R1 (C3) — "idle is the board's word": an agent with no
// OPEN run reads a composed idle line at GET /api/v2/agents read time — role,
// bound cycle, and the last run's outcome-or-refusal with its age — instead
// of whatever its message happened to be left at; an agent that DOES still
// have an open run keeps reading its own client heartbeat message, untouched.
//
// R1 (user ruling, cited in the CR's Gap analysis): "the server derives idle
// and composes the line." This file names the exact wire contract that
// ruling needs, since neither existed before this CR:
//
//   - a NEW, additive field on the GET /api/v2/agents payload — `idleLine`
//     — PRESENT only when the agent has no open run (the same absence
//     convention `boundCycleId`/`role` already use: never fabricated, never
//     null, just absent), so the raw `message` this CR's companion file
//     (tests/unit/ingest-outcome-overwrites-agent-message.test.ts) pins is never
//     lost or overwritten by the derived view;
//   - its exact text, taken from storyboard F19's own states 5′/5 (the
//     `· ` middle-dot separator between segments, `, ` between the last-run
//     outcome and its age):
//       `idle · <ROLE> · <CR> · cycle <n>/<m> · last run <message>, <age>`
//     where `<CR>` is the bound cycle's plan's CR and `n/m` the bound
//     cycle's 1-based place in that plan's cycle order over its cycle count
//     (never the board-wide cycle id),
//     where `<message>` is exactly the text this CR's §S2 fix just wrote
//     onto the agent (so a 2936 ✓ 0 ✗ · ingested outcome or an `ingest
//     refused — …` refusal both carry through unchanged into the idle
//     line's own `last run` segment), and `<age>` is this codebase's one
//     existing relative-time convention (`relativeTime` in
//     public/app-logic.mjs: "just now" under 10s, else `Ns/Nm/Nh/Nd ago`) —
//     asserted below with a tolerant tail pattern rather than a guessed
//     exact duration, since the real elapsed time between actions in a test
//     process is not controllable to the second.
//
// Harness: the real production HTTP surface (`bootInProcess`), the same
// register/plan/cycle + runs/start/parsed sequence as this file's §S2
// sibling — no new mechanism.
//
// RED phase: `idleLine` does not exist on the agent payload at all today, so
// every `.idleLine` assertion below is undefined — both tests fail.
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, send } from "../helpers/run-stream-harness.ts";
import { reportState, startedSession } from "../helpers/agent-sessions.ts";

const handles: BoardHandle[] = [];

afterEach(() => {
  setSystemTime();
  while (handles.length > 0) handles.pop()?.stop();
});

function boot(): BoardHandle {
  const handle = bootInProcess();
  handles.push(handle);
  return handle;
}

async function postJson(handle: BoardHandle, route: string, body: unknown): Promise<Response> {
  return send(handle, `${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function patchJson(handle: BoardHandle, route: string, body: unknown): Promise<Response> {
  return send(handle, `${route}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function getJson(handle: BoardHandle, route: string): Promise<Record<string, unknown>> {
  const res = await send(handle, `${route}`);
  expect(res.status).toBe(200);
  return (await res.json()) as Record<string, unknown>;
}

function seedProject(handle: BoardHandle): string {
  const key = crypto.randomUUID();
  handle.store.addProject({ key, name: "P", type: "backend", sutRoot: "/tmp/p" });
  return key;
}

interface AgentBrief {
  agentId: string;
  message: string;
  idleLine?: string;
  [key: string]: unknown;
}

async function agentByIdFrom(
  handle: BoardHandle,
  key: string,
  agentId: string,
): Promise<AgentBrief | undefined> {
  const body = await getJson(handle, `/api/v2/agents?project=${key}`);
  const agents = body.agents as AgentBrief[];
  return agents.find((a) => a.agentId === agentId);
}

const FIXTURE_ORCH = "fixture-orch";

async function fileAndActivateCycle(
  handle: BoardHandle,
  key: string,
  cr: string,
): Promise<{ planId: number; cycleId: number }> {
  const reg = await postJson(handle, "/api/v2/agents/register", {
    projectKey: key,
    agentId: FIXTURE_ORCH,
    role: "ORCHESTRATOR",
  });
  expect(reg.status).toBe(200);
  const filed = await postJson(handle, `/api/v2/projects/${key}/plans`, {
    cr,
    agentId: FIXTURE_ORCH,
    cycles: [{ label: "solo" }],
  });
  expect(filed.status).toBe(201);
  const plan = (await filed.json()) as { planId: number; cycles: { id: number }[] };
  const cycleId = plan.cycles[0]!.id;
  const activated = await patchJson(
    handle,
    `/api/v2/projects/${key}/plans/${plan.planId}/cycles/${cycleId}`,
    { status: "active", agentId: FIXTURE_ORCH },
  );
  expect(activated.status).toBe(200);
  return { planId: plan.planId, cycleId };
}

async function registerBound(
  handle: BoardHandle,
  key: string,
  agentId: string,
  cycleId: number,
): Promise<void> {
  const res = await postJson(handle, "/api/v2/agents/register", {
    projectKey: key,
    agentId,
    role: "GREEN",
    cycleId,
  });
  expect(res.status).toBe(200);
}

async function startRun(
  handle: BoardHandle,
  key: string,
  agentId: string,
  extra: Record<string, unknown> = {},
): Promise<{ runId: string; startedAt: number }> {
  const res = await postJson(handle, "/api/v2/runs/start", { projectKey: key, agentId, ...extra });
  expect(res.status).toBe(202);
  return (await res.json()) as { runId: string; startedAt: number };
}

/** This codebase's one existing relative-age convention (`relativeTime`,
 * public/app-logic.mjs): "just now" under 10s, else `Ns`/`Nm`/`Nh`/`Nd ago`. */
const AGE_TAIL = /(just now|\d+[smhd] ago)$/;

describe("CR-CRU-157 §S3/R1 — idle is derived on the server, at GET /api/v2/agents read time", () => {
  test("an agent whose accepted ingest just closed its run reads a composed idle line — `idle · <role> · <CR> · cycle <n>/<m> · last run <outcome>, <age>` — carrying the SAME outcome text §S2 just wrote onto its message", async () => {
    const handle = boot();
    const key = seedProject(handle);
    const { cycleId } = await fileAndActivateCycle(handle, key, "idle-line-bound-outcome");
    const agentId = "green-idle-bound";
    await registerBound(handle, key, agentId, cycleId);
    const started = await startRun(handle, key, agentId, { context: { cycleId } });

    const res = await postJson(handle, "/api/v2/runs/parsed", {
      projectKey: key,
      agentId,
      runId: started.runId,
      summary: { total: 5, passed: 5, failed: 0, pending: 0, duration_ms: 12 },
      tree: [{ name: "suite", status: "pass", children: [{ name: "t", status: "pass", duration_ms: 12 }] }],
    });
    expect(res.status).toBe(200);

    const agent = await agentByIdFrom(handle, key, agentId);
    expect(agent).toBeDefined();
    // The §S2 sibling's own contract: the message this idle line must carry.
    expect(agent!.message).toBe("5 ✓ 0 ✗ · ingested");
    expect(agent!.idleLine).toBeDefined();
    // POSITIVE — role, the bound cycle's plan's CR and its place in that
    // one-cycle plan, the EXACT outcome text, and a well-formed age tail,
    // in the separators F19's states 5/5′ use.
    expect(agent!.idleLine).toMatch(
      /^idle · GREEN · idle-line-bound-outcome · cycle 1\/1 · last run 5 ✓ 0 ✗ · ingested, /,
    );
    expect(agent!.idleLine).toMatch(AGE_TAIL);
    // NEGATIVE bound — composing the line must never invent a DIFFERENT
    // cycle id or role than the ones actually stored.
    expect(agent!.idleLine).not.toContain("plan ");
    expect(agent!.idleLine).not.toContain("no cycle bound");
    // NEGATIVE — the board-wide cycle id is never what the line names.
    expect(agent!.idleLine).not.toContain(`#${cycleId}`);
    expect(agent!.idleLine).not.toMatch(new RegExp(`cycle ${cycleId} `));
  });

  test("an agent with an OPEN run (its last heartbeat posted mid-run) carries NO idle line — GET /api/v2/agents reads its raw client message, unchanged, exactly as §S3 requires while a run is in flight", async () => {
    const handle = boot();
    const key = seedProject(handle);
    const { cycleId } = await fileAndActivateCycle(handle, key, "idle-line-open-run");
    const agentId = "green-idle-open";
    await registerBound(handle, key, agentId, cycleId);
    // This agent's FIRST run: accepted and closed, so a real idle line would
    // otherwise be derivable — proving the open-run check below is a real
    // gate, not just "no prior outcome to compose from".
    const firstRun = await startRun(handle, key, agentId, { context: { cycleId } });
    const firstIngest = await postJson(handle, "/api/v2/runs/parsed", {
      projectKey: key,
      agentId,
      runId: firstRun.runId,
      summary: { total: 1, passed: 1, failed: 0, pending: 0, duration_ms: 3 },
      tree: [{ name: "suite", status: "pass", children: [{ name: "t", status: "pass", duration_ms: 3 }] }],
    });
    expect(firstIngest.status).toBe(200);
    const idleAgent = await agentByIdFrom(handle, key, agentId);
    expect(idleAgent!.idleLine).toBeDefined();

    // A SECOND run opens — the agent is no longer idle.
    await startRun(handle, key, agentId, { context: { cycleId } });
    const heartbeat = await postJson(handle, "/api/v2/agents/heartbeat", {
      projectKey: key,
      agentId,
      message: "running 7/10",
    });
    expect(heartbeat.status).toBe(200);

    const agent = await agentByIdFrom(handle, key, agentId);
    expect(agent).toBeDefined();
    // POSITIVE — the raw heartbeat, verbatim.
    expect(agent!.message).toBe("running 7/10");
    // NEGATIVE bound — the idle line from the FIRST (now stale) idle window
    // must not still be served once a new run reopens it.
    expect(agent!.idleLine).toBeUndefined();
  });
});

// A message an agent sends is never called a run. The line's `last run`
// segment names the last run's own outcome, in the words the ingest routes
// write (`ingestOutcome`, `compileOutcome` and the binding refusal), and that
// run's age, whatever the agent said since: a state its session reported
// (`POST /api/v2/sessions/state`, written onto the agent as `<state>: <message>`)
// or a heartbeat's message. An agent that spoke and never ran has no
// `last run` at all; its line ends on when it was last seen, as today.
//
// The clock is fixed with bun:test's `setSystemTime`, which the in-process
// board reads too, so every age below is exact.

/** 2026-12-29T09:00:00Z. */
const SAID_T0 = Date.UTC(2026, 11, 29, 9, 0, 0);

const MINUTE = 60_000;

/** The clock at `ms` after SAID_T0. */
function clockAt(ms: number): void {
  setSystemTime(new Date(SAID_T0 + ms));
}

const TWO_TSC_ERRORS = [
  "src/a.ts(1,1): error TS2304: Cannot find name 'x'.",
  "src/b.ts(2,5): error TS2304: Cannot find name 'y'.",
].join("\n");

/** A GREEN agent bound to the one active cycle of a plan for `cr`, holding an open session on it. */
async function greenWithSession(
  handle: BoardHandle,
  cr: string,
  agentId: string,
): Promise<{ key: string; planId: number; cycleId: number }> {
  const key = seedProject(handle);
  const { planId, cycleId } = await fileAndActivateCycle(handle, key, cr);
  await registerBound(handle, key, agentId, cycleId);
  await startedSession(handle, { projectKey: key, agentId, role: "GREEN", cycleId });
  return { key, planId, cycleId };
}

/** A single-shot test ingest, its tally `passed ✓ failed ✗`; answers its status. */
async function testRun(
  handle: BoardHandle,
  key: string,
  agentId: string,
  passed: number,
  failed: number,
): Promise<number> {
  const children = [
    ...Array.from({ length: passed }, (_, i) => ({ name: `p${i}`, status: "pass", duration_ms: 1 })),
    ...Array.from({ length: failed }, (_, i) => ({ name: `f${i}`, status: "fail", duration_ms: 1 })),
  ];
  const res = await postJson(handle, "/api/v2/runs/parsed", {
    projectKey: key,
    agentId,
    summary: { total: passed + failed, passed, failed, pending: 0, duration_ms: passed + failed },
    tree: [{ name: "suite", status: failed > 0 ? "fail" : "pass", children }],
  });
  return res.status;
}

async function compileRun(handle: BoardHandle, key: string, agentId: string, extra: Record<string, unknown>): Promise<void> {
  const res = await postJson(handle, "/api/v2/runs/compile", { projectKey: key, agentId, format: "tsc", ...extra });
  expect(res.status, await res.clone().text()).toBe(200);
}

/** The agent's session reports `state` with `message`. */
async function sayState(handle: BoardHandle, key: string, agentId: string, state: string, message: string): Promise<void> {
  const res = await reportState(handle, { projectKey: key, agentId, state, message });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

async function sayInHeartbeat(handle: BoardHandle, key: string, agentId: string, message: string): Promise<void> {
  const res = await postJson(handle, "/api/v2/agents/heartbeat", { projectKey: key, agentId, message });
  expect(res.status).toBe(200);
}

describe("what an agent said since its last run is never called a run", () => {
  test("after a test run, a state its session reports leaves the line on that run's tally and age — never `last run working: …`", async () => {
    const handle = boot();
    clockAt(0);
    const { key } = await greenWithSession(handle, "said-since-test-run", "green-said-test");
    expect(await testRun(handle, key, "green-said-test", 4, 1)).toBe(200);
    clockAt(2 * MINUTE);
    await sayState(handle, key, "green-said-test", "working", "gap analysis");

    clockAt(3 * MINUTE);
    const agent = await agentByIdFrom(handle, key, "green-said-test");
    // What it said last is still its own message …
    expect(agent!.message).toBe("working: gap analysis");
    // … and the line names the run, with the run's own age.
    expect(agent!.idleLine).toBe(
      "idle · GREEN · said-since-test-run · cycle 1/1 · last run 4 ✓ 1 ✗ · ingested, 3m ago",
    );
    expect(agent!.idleLine).not.toContain("working");
  });

  test("after a test run, a heartbeat's message leaves the line on that run's tally and age", async () => {
    const handle = boot();
    clockAt(0);
    const { key } = await greenWithSession(handle, "said-since-heartbeat", "green-said-beat");
    expect(await testRun(handle, key, "green-said-beat", 7, 0)).toBe(200);
    clockAt(MINUTE);
    await sayInHeartbeat(handle, key, "green-said-beat", "reading the spec");

    clockAt(5 * MINUTE);
    const agent = await agentByIdFrom(handle, key, "green-said-beat");
    expect(agent!.message).toBe("reading the spec");
    expect(agent!.idleLine).toBe(
      "idle · GREEN · said-since-heartbeat · cycle 1/1 · last run 7 ✓ 0 ✗ · ingested, 5m ago",
    );
    expect(agent!.idleLine).not.toContain("reading the spec");
  });

  test("after a compile check, a state reported since leaves the line on `compile · <n> errors · ingested` and its age", async () => {
    const handle = boot();
    clockAt(0);
    const { key } = await greenWithSession(handle, "said-since-compile", "green-said-compile");
    await compileRun(handle, key, "green-said-compile", { errors: TWO_TSC_ERRORS });
    expect((await agentByIdFrom(handle, key, "green-said-compile"))!.message).toBe("compile · 2 errors · ingested");
    clockAt(2 * MINUTE);
    await sayState(handle, key, "green-said-compile", "blocked", "waiting on the orchestrator");

    clockAt(3 * MINUTE);
    const agent = await agentByIdFrom(handle, key, "green-said-compile");
    expect(agent!.message).toBe("blocked: waiting on the orchestrator");
    expect(agent!.idleLine).toBe(
      "idle · GREEN · said-since-compile · cycle 1/1 · last run compile · 2 errors · ingested, 3m ago",
    );
    expect(agent!.idleLine).not.toContain("blocked");
  });

  test("after a lint run with errors, a state reported since leaves the line on `lint · <n> errors · ingested` and its age", async () => {
    const handle = boot();
    clockAt(0);
    const { key } = await greenWithSession(handle, "said-since-lint", "green-said-lint");
    await compileRun(handle, key, "green-said-lint", { errors: TWO_TSC_ERRORS, lint: "eslint", runnerExit: 1 });
    expect((await agentByIdFrom(handle, key, "green-said-lint"))!.message).toBe("lint · 2 errors · ingested");
    clockAt(MINUTE);
    await sayState(handle, key, "green-said-lint", "working", "fixing the lint");

    clockAt(4 * MINUTE);
    const agent = await agentByIdFrom(handle, key, "green-said-lint");
    expect(agent!.idleLine).toBe(
      "idle · GREEN · said-since-lint · cycle 1/1 · last run lint · 2 errors · ingested, 4m ago",
    );
    expect(agent!.idleLine).not.toContain("working");
  });

  test("after a clean lint run, a state reported since leaves the line on `lint · clean · ingested` and its age", async () => {
    const handle = boot();
    clockAt(0);
    const { key } = await greenWithSession(handle, "said-since-clean-lint", "green-said-clean");
    await compileRun(handle, key, "green-said-clean", { errors: "", lint: "eslint", runnerExit: 0 });
    expect((await agentByIdFrom(handle, key, "green-said-clean"))!.message).toBe("lint · clean · ingested");
    clockAt(MINUTE);
    await sayState(handle, key, "green-said-clean", "done", "lint is clean");

    clockAt(2 * MINUTE);
    const agent = await agentByIdFrom(handle, key, "green-said-clean");
    expect(agent!.idleLine).toBe(
      "idle · GREEN · said-since-clean-lint · cycle 1/1 · last run lint · clean · ingested, 2m ago",
    );
    expect(agent!.idleLine).not.toContain("lint is clean");
  });

  test("after a refused run, a state reported since leaves the line on the refusal and the refusal's own age — not the earlier run's", async () => {
    const handle = boot();
    clockAt(0);
    const { key, planId, cycleId } = await greenWithSession(handle, "said-since-refusal", "green-said-refused");
    expect(await testRun(handle, key, "green-said-refused", 3, 0)).toBe(200);
    // A failed cycle keeps its bindings, so the next ingest is refused on it.
    const failed = await patchJson(handle, `/api/v2/projects/${key}/plans/${planId}/cycles/${cycleId}`, {
      status: "failed",
      agentId: FIXTURE_ORCH,
    });
    expect(failed.status).toBe(200);

    clockAt(20 * MINUTE);
    expect(await testRun(handle, key, "green-said-refused", 3, 0)).toBe(409);
    const refusal = `ingest refused — cycle ${cycleId} is failed`;
    expect((await agentByIdFrom(handle, key, "green-said-refused"))!.message).toBe(refusal);
    clockAt(21 * MINUTE);
    await sayState(handle, key, "green-said-refused", "blocked", "the cycle failed");

    clockAt(22 * MINUTE);
    const agent = await agentByIdFrom(handle, key, "green-said-refused");
    expect(agent!.message).toBe("blocked: the cycle failed");
    expect(agent!.idleLine).toBe(
      `idle · GREEN · said-since-refusal · cycle 1/1 · last run ${refusal}, 2m ago`,
    );
    // NEGATIVE — neither what was said since, nor the earlier run's tally.
    expect(agent!.idleLine).not.toContain("blocked");
    expect(agent!.idleLine).not.toContain("3 ✓ 0 ✗");
  });

  test("with things said between two runs, the line names the newer run's outcome and age", async () => {
    const handle = boot();
    clockAt(0);
    const { key } = await greenWithSession(handle, "said-between-runs", "green-said-between");
    expect(await testRun(handle, key, "green-said-between", 1, 0)).toBe(200);
    clockAt(MINUTE);
    await sayState(handle, key, "green-said-between", "working", "first change");
    clockAt(2 * MINUTE);
    await compileRun(handle, key, "green-said-between", { errors: "no diagnostics" });
    clockAt(3 * MINUTE);
    await sayInHeartbeat(handle, key, "green-said-between", "second change");

    clockAt(5 * MINUTE);
    const agent = await agentByIdFrom(handle, key, "green-said-between");
    expect(agent!.idleLine).toBe(
      "idle · GREEN · said-between-runs · cycle 1/1 · last run compile · 0 errors · ingested, 3m ago",
    );
    expect(agent!.idleLine).not.toContain("change");
    expect(agent!.idleLine).not.toContain("1 ✓ 0 ✗");
  });

  test("an agent that only spoke — a session state, or a heartbeat's message — and never ran has no `last run`: its line ends on when it was last seen", async () => {
    const handle = boot();
    clockAt(0);
    const { key, cycleId } = await greenWithSession(handle, "said-never-ran", "green-only-state");
    await registerBound(handle, key, "green-only-beat", cycleId);
    clockAt(MINUTE);
    await sayState(handle, key, "green-only-state", "working", "gap analysis");
    await sayInHeartbeat(handle, key, "green-only-beat", "reading the spec");

    clockAt(4 * MINUTE);
    const byState = await agentByIdFrom(handle, key, "green-only-state");
    const byBeat = await agentByIdFrom(handle, key, "green-only-beat");
    expect(byState!.message).toBe("working: gap analysis");
    expect(byBeat!.message).toBe("reading the spec");
    expect(byState!.idleLine).toBe("idle · GREEN · said-never-ran · cycle 1/1 · seen 3m ago");
    expect(byBeat!.idleLine).toBe("idle · GREEN · said-never-ran · cycle 1/1 · seen 3m ago");
    for (const line of [byState!.idleLine, byBeat!.idleLine]) {
      expect(line).not.toContain("last run");
      expect(line).not.toContain("gap analysis");
      expect(line).not.toContain("reading the spec");
    }
  });
});
