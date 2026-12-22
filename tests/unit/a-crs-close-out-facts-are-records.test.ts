// A CR's criteria met (`acsMet`, from its latest VERIFY session) and its late
// spec edits (`lateSpecEdits`, kept on its closed plan) are records: both
// survive a restart of the board, the VERIFY agent's unregistration and its
// pruning for silence, the eviction of the project's runs by retention, and a
// re-plan of the CR into another release. Deleting the project removes them.
// Another project's sessions and plans never count, though its CR has the
// same name.
//
// The routes are driven in process; the clock is fixed at every step.
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import {
  ORCH,
  RELEASE,
  bootBoard,
  closePlanRoute,
  endedSession,
  filePlanOf,
  finishCycles,
  get,
  moveCycle,
  planById,
  planCr,
  post,
  queueEntry,
  request,
  scratchDbPath,
  seedProject,
  stopAll,
  stopBoard,
} from "../helpers/cr-declaration-board.ts";
import { liveAgent, setLiveness } from "../helpers/agent-sessions.ts";

afterEach(stopAll);

/** 2026-09-02T09:00:00Z; every instant here is a minute past it. */
const T0 = Date.UTC(2026, 8, 2, 9, 0, 0);
const at = (minute: number): number => T0 + minute * 60_000;

const CR = "CR-REC-S";
const VERIFIER = "rec-verify";

/**
 * `cr` planned with an AC count, its VERIFY cycle run by a VERIFY session
 * that ends with `acsMet`, and its plan closed through the route with
 * `lateSpecEdits`. Answers the plan's id.
 */
async function closedOut(
  board: ReturnType<typeof bootBoard>,
  key: string,
  facts: { acsMet: number; lateSpecEdits: number; verifier?: string; cr?: string },
): Promise<number> {
  const cr = facts.cr ?? CR;
  await planCr(board, key, cr, { acs: 5 });
  const { planId, cycleIds } = filePlanOf(board, key, cr, ["red-green", "verify"]);
  moveCycle(board, key, planId, cycleIds[0]!, "active");
  moveCycle(board, key, planId, cycleIds[0]!, "done");
  moveCycle(board, key, planId, cycleIds[1]!, "active");
  await endedSession(board, key, {
    agentId: facts.verifier ?? VERIFIER,
    cycleId: cycleIds[1]!,
    startedAt: at(1),
    endedAt: at(2),
    acsMet: facts.acsMet,
  });
  finishCycles(board, key, planId);
  const closed = await closePlanRoute(board, key, planId, {
    merge: { commit: "abc1234" },
    lateSpecEdits: facts.lateSpecEdits,
  });
  if (closed.status !== 200) throw new Error(`fixture: close refused: ${JSON.stringify(closed.body)}`);
  return planId;
}

/** The CR reads 4 criteria met and 2 late spec edits, on its queue entry and on its plan. */
async function expectKept(board: ReturnType<typeof bootBoard>, key: string, planId: number): Promise<void> {
  const entry = await queueEntry(board, key, CR);
  expect(entry.acsMet).toBe(4);
  expect(entry.lateSpecEdits).toBe(2);
  const plan = planById((await get(board, `/api/v2/projects/${key}/plans`)).body.plans, planId);
  expect(plan.acsMet).toBe(4);
  expect(plan.lateSpecEdits).toBe(2);
}

async function patchProject(board: ReturnType<typeof bootBoard>, key: string, body: unknown): Promise<void> {
  const patched = await request(board, "PATCH", `/api/v2/projects/${key}`, body);
  expect(patched.status).toBe(200);
}

describe("a CR's criteria met and late spec edits survive", () => {
  test("a restart of the board over the same store", async () => {
    setSystemTime(new Date(T0));
    const dbPath = scratchDbPath();
    const first = bootBoard(dbPath);
    const key = await seedProject(first, "records-restart");
    const planId = await closedOut(first, key, { acsMet: 4, lateSpecEdits: 2 });
    stopBoard(first);

    setSystemTime(new Date(at(10)));
    const second = bootBoard(dbPath);
    await expectKept(second, key, planId);
  });

  test("the VERIFY agent's unregistration", async () => {
    setSystemTime(new Date(T0));
    const board = bootBoard();
    const key = await seedProject(board, "records-unregister");
    const planId = await closedOut(board, key, { acsMet: 4, lateSpecEdits: 2 });

    setSystemTime(new Date(at(10)));
    const gone = await post(board, "/api/v2/agents/unregister", { projectKey: key, agentId: VERIFIER });
    expect(gone.status).toBe(200);
    expect(await liveAgent(board, key, VERIFIER)).toBeUndefined();

    await expectKept(board, key, planId);
  });

  test("the VERIFY agent's pruning for silence", async () => {
    setSystemTime(new Date(T0));
    const board = bootBoard();
    const key = await seedProject(board, "records-pruned");
    await setLiveness(board, key, { t1_ms: 500, t2_ms: 1_000, t3_ms: 2_000 });
    const planId = await closedOut(board, key, { acsMet: 4, lateSpecEdits: 2 });

    setSystemTime(new Date(at(60)));
    expect(await liveAgent(board, key, VERIFIER)).toBeUndefined();

    await expectKept(board, key, planId);
  });

  test("retention evicting the project's runs", async () => {
    setSystemTime(new Date(T0));
    const board = bootBoard();
    const key = await seedProject(board, "records-eviction");
    await patchProject(board, key, { retention: 2 });
    const planId = await closedOut(board, key, { acsMet: 4, lateSpecEdits: 2 });

    setSystemTime(new Date(at(10)));
    let firstRun = "";
    for (let i = 0; i < 6; i++) {
      const run = board.store.recordTestEvent(key, VERIFIER, {
        summary: { total: 1, passed: 1, failed: 0, pending: 0, duration_ms: 1 },
        tree: [],
      });
      if (i === 0) firstRun = run.id;
    }
    expect(board.store.getEvent(firstRun)).toBeNull();

    await expectKept(board, key, planId);
  });

  test("a re-plan of the CR into another release", async () => {
    setSystemTime(new Date(T0));
    const board = bootBoard();
    const key = await seedProject(board, "records-replan", [RELEASE, "9.2.0"]);
    const planId = await closedOut(board, key, { acsMet: 4, lateSpecEdits: 2 });

    setSystemTime(new Date(at(10)));
    const replanned = await planCr(board, key, CR, { release: "9.2.0", wave: "3" });
    expect({ status: replanned.status, error: replanned.body.error }).toEqual({ status: 200, error: undefined });
    expect((await queueEntry(board, key, CR)).release).toBe("9.2.0");

    await expectKept(board, key, planId);
  });
});

describe("a CR's criteria met and late spec edits belong to their project", () => {
  test("deleting the project removes them: the same key added again reads neither for the same CR", async () => {
    setSystemTime(new Date(T0));
    const board = bootBoard();
    const key = await seedProject(board, "records-deleted");
    const planId = await closedOut(board, key, { acsMet: 4, lateSpecEdits: 2 });
    await expectKept(board, key, planId);

    setSystemTime(new Date(at(10)));
    const archived = await post(board, `/api/v2/projects/${key}/archive`, {});
    expect(archived.status).toBe(200);
    const deleted = await request(board, "DELETE", `/api/v2/projects/${key}`, { userApproved: true });
    expect(deleted.status).toBe(200);
    expect(board.store.crFacts(key).size).toBe(0);

    board.store.addProject({ key, name: "records-deleted", type: "backend", sutRoot: "/tmp/records-deleted" });
    const registered = await post(board, "/api/v2/agents/register", { projectKey: key, agentId: ORCH, role: "ORCHESTRATOR" });
    expect(registered.status).toBe(200);
    const proposed = await post(board, `/api/v2/projects/${key}/release-proposals`, {
      label: RELEASE,
      targetAt: 1_788_220_800,
      agentId: ORCH,
    });
    expect(proposed.status).toBe(200);
    const replanned = await planCr(board, key, CR);
    expect(replanned.status).toBe(200);

    const entry = await queueEntry(board, key, CR);
    expect("acsMet" in entry).toBe(false);
    expect("lateSpecEdits" in entry).toBe(false);
  });

  test("another project's sessions and plans never count, though its CR has the same name", async () => {
    setSystemTime(new Date(T0));
    const board = bootBoard();
    const own = await seedProject(board, "records-own");
    const other = await seedProject(board, "records-other");
    const bare = await seedProject(board, "records-bare");
    const planId = await closedOut(board, own, { acsMet: 4, lateSpecEdits: 2, verifier: "own-verify" });
    const otherPlan = await closedOut(board, other, { acsMet: 9, lateSpecEdits: 7, verifier: "other-verify" });
    await planCr(board, bare, CR);

    await expectKept(board, own, planId);
    const otherEntry = await queueEntry(board, other, CR);
    expect(otherEntry.acsMet).toBe(9);
    expect(otherEntry.lateSpecEdits).toBe(7);
    const bareEntry = await queueEntry(board, bare, CR);
    expect("acsMet" in bareEntry).toBe(false);
    expect("lateSpecEdits" in bareEntry).toBe(false);

    // The global plans list reads each project's plan with its own project's facts.
    const global = await get(board, `/api/v2/plans?cr=${CR}`);
    expect(global.status).toBe(200);
    const ownListed = planById(global.body.plans, planId);
    const otherListed = planById(global.body.plans, otherPlan);
    expect({ acsMet: ownListed.acsMet, lateSpecEdits: ownListed.lateSpecEdits }).toEqual({ acsMet: 4, lateSpecEdits: 2 });
    expect({ acsMet: otherListed.acsMet, lateSpecEdits: otherListed.lateSpecEdits }).toEqual({
      acsMet: 9,
      lateSpecEdits: 7,
    });
  });
});
