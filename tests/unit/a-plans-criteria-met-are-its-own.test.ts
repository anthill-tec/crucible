// A plan's criteria met (`acsMet` on each plans list) are the count of the
// latest VERIFY to end that reported one, among the VERIFYs that belong to the
// plan: one bound to one of its cycles, or one naming only its CR, which
// belongs to the plan open when it ended, else to the CR's latest plan then,
// else to the CR alone.
//
// - An aborted plan keeps its own count; the plan filed after it has none
//   until its own VERIFY reports.
// - A merged plan's count does not move when a later plan of its CR is
//   verified.
// - The queue and the history read the CR's latest plan's count, absent when
//   that plan has none; a CR with no plan at all reads its own.
// - A second VERIFY of the same plan, bound to a fix cycle, replaces the
//   first one's count.
// - Two VERIFYs of one plan that end at the same instant: the one reported
//   last counts.
//
// The routes are driven in process (`POST /api/v2/sessions/start|end`, the
// plans lists, `GET …/queue`, `GET …/history`); the clock is fixed at every
// step, so each session's start and end are known instants.
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import {
  RELEASE,
  abortPlan,
  activate,
  bootBoard,
  endedSession,
  filePlanOf,
  finishCycles,
  get,
  mergeCr,
  moveCycle,
  openSession,
  planById,
  planCr,
  plansReads,
  queueEntry,
  seedProject,
  stopAll,
} from "../helpers/cr-declaration-board.ts";
import { endSession } from "../helpers/agent-sessions.ts";

afterEach(stopAll);

/** 2026-09-02T09:00:00Z; every instant here is a minute past it. */
const T0 = Date.UTC(2026, 8, 2, 9, 0, 0);
const at = (minute: number): number => T0 + minute * 60_000;

type Board = ReturnType<typeof bootBoard>;

async function board(name: string) {
  setSystemTime(new Date(T0));
  const handle = bootBoard();
  const key = await seedProject(handle, name);
  return { handle, key };
}

/** A plan of `cr` with a build cycle done and a VERIFY cycle active; answers its ids. */
function planAtVerify(handle: Board, key: string, cr: string): { planId: number; build: number; verify: number; fix: number } {
  const plan = filePlanOf(handle, key, cr, ["red-green", "verify", "fix"]);
  const [build, verify, fix] = plan.cycleIds as [number, number, number];
  moveCycle(handle, key, plan.planId, build, "active");
  moveCycle(handle, key, plan.planId, build, "done");
  moveCycle(handle, key, plan.planId, verify, "active");
  return { planId: plan.planId, build, verify, fix };
}

/**
 * Each listed plan's `acsMet` on every plans list (undefined when absent),
 * the same on each list; the lists must agree.
 */
async function plansAcsMet(handle: Board, key: string, cr: string, planIds: number[]): Promise<Array<number | undefined>> {
  let first: Array<number | undefined> | undefined;
  for (const read of plansReads(key, cr)) {
    const answer = await get(handle, read.path);
    expect(answer.status).toBe(200);
    const counts = planIds.map((planId) => {
      const plan = planById(answer.body.plans, planId);
      return "acsMet" in plan ? (plan.acsMet as number) : undefined;
    });
    if (first === undefined) first = counts;
    expect({ read: read.name, counts }).toEqual({ read: read.name, counts: first });
  }
  return first ?? [];
}

/** The CR's `acsMet` on the history's `crFacts` for `RELEASE` (undefined when absent). */
async function historyAcsMet(handle: Board, key: string, cr: string): Promise<number | undefined> {
  const history = await get(handle, `/api/v2/projects/${key}/history`);
  expect(history.status).toBe(200);
  const row = (history.body.releases as Array<{ labels: string[]; crFacts?: Record<string, Record<string, unknown>> }>).find(
    (r) => r.labels.includes(RELEASE),
  );
  if (row === undefined) throw new Error(`no history row for ${RELEASE}`);
  const facts = row.crFacts?.[cr];
  return facts !== undefined && "acsMet" in facts ? (facts.acsMet as number) : undefined;
}

/**
 * Merges another CR of `RELEASE`, so the release holds a completed CR and the
 * history lists it: a release with nothing merged and nothing shipped has no row.
 */
async function mergeAnotherOfTheRelease(handle: Board, key: string, cr: string, commit: string): Promise<void> {
  expect((await planCr(handle, key, cr)).status).toBe(200);
  mergeCr(handle, key, cr, commit);
}

/** The CR's `acsMet` on its queue entry (undefined when absent). */
async function queueAcsMet(handle: Board, key: string, cr: string): Promise<number | undefined> {
  const entry = await queueEntry(handle, key, cr);
  return "acsMet" in entry ? (entry.acsMet as number) : undefined;
}

describe("a plan's criteria met are its own VERIFY's", () => {
  test("an aborted plan keeps its own count, and the plan filed after it has none until its own VERIFY reports", async () => {
    const { handle, key } = await board("plan-acs-aborted");
    await mergeAnotherOfTheRelease(handle, key, "CR-PA-AX", "ac5e0a1");
    await planCr(handle, key, "CR-PA-A", { acs: 5 });
    const first = planAtVerify(handle, key, "CR-PA-A");
    await endedSession(handle, key, { agentId: "pa-verify-1", cycleId: first.verify, startedAt: at(1), endedAt: at(2), acsMet: 2 });
    abortPlan(handle, key, first.planId);

    const second = planAtVerify(handle, key, "CR-PA-A");
    expect(await plansAcsMet(handle, key, "CR-PA-A", [first.planId, second.planId])).toEqual([2, undefined]);
    expect(await queueAcsMet(handle, key, "CR-PA-A")).toBeUndefined();
    expect(await historyAcsMet(handle, key, "CR-PA-A")).toBeUndefined();

    await endedSession(handle, key, { agentId: "pa-verify-2", cycleId: second.verify, startedAt: at(3), endedAt: at(4), acsMet: 4 });
    expect(await plansAcsMet(handle, key, "CR-PA-A", [first.planId, second.planId])).toEqual([2, 4]);
    expect(await queueAcsMet(handle, key, "CR-PA-A")).toBe(4);
    expect(await historyAcsMet(handle, key, "CR-PA-A")).toBe(4);
  });

  test("a merged plan's count does not move when a later plan of its CR is verified", async () => {
    const { handle, key } = await board("plan-acs-merged");
    await planCr(handle, key, "CR-PA-M", { acs: 4 });
    const merged = planAtVerify(handle, key, "CR-PA-M");
    await endedSession(handle, key, { agentId: "pa-verify-m1", cycleId: merged.verify, startedAt: at(1), endedAt: at(2), acsMet: 4 });
    finishCycles(handle, key, merged.planId);
    const closed = handle.store.closePlan(key, merged.planId, { commit: "ac5e001" });
    expect("error" in closed).toBe(false);
    expect(await plansAcsMet(handle, key, "CR-PA-M", [merged.planId])).toEqual([4]);

    const later = planAtVerify(handle, key, "CR-PA-M");
    await endedSession(handle, key, { agentId: "pa-verify-m2", cycleId: later.verify, startedAt: at(3), endedAt: at(4), acsMet: 1 });

    expect(await plansAcsMet(handle, key, "CR-PA-M", [merged.planId, later.planId])).toEqual([4, 1]);
    expect(await queueAcsMet(handle, key, "CR-PA-M")).toBe(1);
    expect(await historyAcsMet(handle, key, "CR-PA-M")).toBe(1);
  });

  test("a second VERIFY of the same plan, bound to its fix cycle, replaces the first one's count on the plan and the CR", async () => {
    const { handle, key } = await board("plan-acs-fix");
    await planCr(handle, key, "CR-PA-F", { acs: 6 });
    const aborted = planAtVerify(handle, key, "CR-PA-F");
    await endedSession(handle, key, { agentId: "pa-verify-f0", cycleId: aborted.verify, startedAt: at(1), endedAt: at(2), acsMet: 1 });
    abortPlan(handle, key, aborted.planId);

    const plan = planAtVerify(handle, key, "CR-PA-F");
    await endedSession(handle, key, { agentId: "pa-verify-f1", cycleId: plan.verify, startedAt: at(3), endedAt: at(4), acsMet: 5 });
    moveCycle(handle, key, plan.planId, plan.verify, "done");
    moveCycle(handle, key, plan.planId, plan.fix, "active");
    await endedSession(handle, key, { agentId: "pa-verify-f2", cycleId: plan.fix, startedAt: at(5), endedAt: at(6), acsMet: 3 });

    expect(await plansAcsMet(handle, key, "CR-PA-F", [aborted.planId, plan.planId])).toEqual([1, 3]);
    expect(await queueAcsMet(handle, key, "CR-PA-F")).toBe(3);
  });
});

describe("a VERIFY naming only the CR belongs to one plan", () => {
  test("ended while a plan is open, it is that plan's, and the plan filed after that one has none", async () => {
    const { handle, key } = await board("plan-acs-named-open");
    await mergeAnotherOfTheRelease(handle, key, "CR-PA-OX", "ac5e0b1");
    await planCr(handle, key, "CR-PA-O");
    const open = filePlanOf(handle, key, "CR-PA-O", ["red-green"]).planId;
    activate(handle, key, open);
    await endedSession(handle, key, { agentId: "pa-verify-o", cr: "CR-PA-O", startedAt: at(1), endedAt: at(2), acsMet: 3 });
    expect(await plansAcsMet(handle, key, "CR-PA-O", [open])).toEqual([3]);
    expect(await queueAcsMet(handle, key, "CR-PA-O")).toBe(3);

    abortPlan(handle, key, open);
    const refiled = filePlanOf(handle, key, "CR-PA-O", ["red-green"]).planId;

    expect(await plansAcsMet(handle, key, "CR-PA-O", [open, refiled])).toEqual([3, undefined]);
    expect(await queueAcsMet(handle, key, "CR-PA-O")).toBeUndefined();
    expect(await historyAcsMet(handle, key, "CR-PA-O")).toBeUndefined();
  });

  test("ended with no plan open, it is the CR's latest plan's, never an earlier one's or the one filed after it", async () => {
    const { handle, key } = await board("plan-acs-named-latest");
    await planCr(handle, key, "CR-PA-L");
    const earlier = filePlanOf(handle, key, "CR-PA-L", ["red-green"]).planId;
    activate(handle, key, earlier);
    abortPlan(handle, key, earlier);
    const latest = filePlanOf(handle, key, "CR-PA-L", ["red-green"]).planId;
    activate(handle, key, latest);
    abortPlan(handle, key, latest);

    await endedSession(handle, key, { agentId: "pa-verify-l", cr: "CR-PA-L", startedAt: at(1), endedAt: at(2), acsMet: 5 });
    expect(await plansAcsMet(handle, key, "CR-PA-L", [earlier, latest])).toEqual([undefined, 5]);
    expect(await queueAcsMet(handle, key, "CR-PA-L")).toBe(5);

    setSystemTime(new Date(at(3)));
    const after = filePlanOf(handle, key, "CR-PA-L", ["red-green"]).planId;
    expect(await plansAcsMet(handle, key, "CR-PA-L", [earlier, latest, after])).toEqual([undefined, 5, undefined]);
    expect(await queueAcsMet(handle, key, "CR-PA-L")).toBeUndefined();
  });

  test("ended with no plan at all, it is the CR's own, and the queue reads it", async () => {
    const { handle, key } = await board("plan-acs-named-none");
    await planCr(handle, key, "CR-PA-N");
    await endedSession(handle, key, { agentId: "pa-verify-n", cr: "CR-PA-N", startedAt: at(1), endedAt: at(2), acsMet: 4 });

    expect(await queueAcsMet(handle, key, "CR-PA-N")).toBe(4);
  });
});

describe("two VERIFYs of one plan ending at the same instant", () => {
  test("the one reported last counts, whichever count is higher", async () => {
    const { handle, key } = await board("plan-acs-tie");
    const cases = [
      { cr: "CR-PA-UP", first: 1, last: 3 },
      { cr: "CR-PA-DOWN", first: 3, last: 1 },
    ];
    const plans = new Map<string, number>();
    for (const { cr, first, last } of cases) {
      await planCr(handle, key, cr);
      const plan = planAtVerify(handle, key, cr);
      plans.set(cr, plan.planId);
      const lower = cr.toLowerCase();
      const early = await openSession(handle, key, { agentId: `${lower}-first`, cycleId: plan.verify, startedAt: at(1) });
      const late = await openSession(handle, key, { agentId: `${lower}-last`, cycleId: plan.verify, startedAt: at(2) });
      setSystemTime(new Date(at(3)));
      const endedFirst = await endSession(handle, { projectKey: key, session: early, endState: "done", endedAt: at(3), acsMet: first });
      expect(endedFirst.status).toBe(200);
      const endedLast = await endSession(handle, { projectKey: key, session: late, endState: "done", endedAt: at(3), acsMet: last });
      expect(endedLast.status).toBe(200);
    }

    for (const { cr, last } of cases) {
      expect({ cr, plan: await plansAcsMet(handle, key, cr, [plans.get(cr)!]) }).toEqual({ cr, plan: [last] });
      expect({ cr, queue: await queueAcsMet(handle, key, cr) }).toEqual({ cr, queue: last });
    }
  });
});
