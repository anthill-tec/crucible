// A CR's criteria met (`acsMet` on its queue entry) are the count its latest
// VERIFY session ended with: a session bound to one of the CR's cycles, or one
// naming the CR. Latest is by the time it ended, never by when it started or
// when its end was reported. A later VERIFY replaces the count, up or down,
// whatever kind of cycle it was bound to; a VERIFY that ends with no count
// leaves the earlier one standing; an open session counts for nothing; only a
// VERIFY session's count is the CR's. A count of 0 reads 0, none reads absent,
// and the count reads as reported whatever AC count the CR declared.
//
// The routes are driven in process (`POST /api/v2/sessions/start|end`,
// `GET …/queue`); the clock is fixed at every step, so each session's start and
// end are known instants.
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import {
  bootBoard,
  endedSession,
  filePlanOf,
  moveCycle,
  openSession,
  planCr,
  queueEntry,
  seedProject,
  stopAll,
} from "../helpers/cr-declaration-board.ts";
import { endSession } from "../helpers/agent-sessions.ts";

afterEach(stopAll);

/** 2026-09-02T09:00:00Z; every instant here is a minute past it. */
const T0 = Date.UTC(2026, 8, 2, 9, 0, 0);
const at = (minute: number): number => T0 + minute * 60_000;

async function board(name: string) {
  setSystemTime(new Date(T0));
  const handle = bootBoard();
  const key = await seedProject(handle, name);
  return { handle, key };
}

describe("a CR's criteria met follow its VERIFY session", () => {
  test("a VERIFY session bound to one of the CR's cycles gives the CR its count, and no other CR's", async () => {
    const { handle, key } = await board("acs-met-bound");
    await planCr(handle, key, "CR-AM-A");
    await planCr(handle, key, "CR-AM-B");
    const plan = filePlanOf(handle, key, "CR-AM-A", ["red-green", "verify"]);
    moveCycle(handle, key, plan.planId, plan.cycleIds[0]!, "active");
    moveCycle(handle, key, plan.planId, plan.cycleIds[0]!, "done");
    moveCycle(handle, key, plan.planId, plan.cycleIds[1]!, "active");

    await endedSession(handle, key, {
      agentId: "am-verify-1",
      cycleId: plan.cycleIds[1]!,
      startedAt: at(1),
      endedAt: at(2),
      acsMet: 4,
    });

    expect((await queueEntry(handle, key, "CR-AM-A")).acsMet).toBe(4);
    expect("acsMet" in (await queueEntry(handle, key, "CR-AM-B"))).toBe(false);
  });

  test("a VERIFY session naming the CR, with no plan filed, gives the CR its count", async () => {
    const { handle, key } = await board("acs-met-named");
    await planCr(handle, key, "CR-AM-N");
    await planCr(handle, key, "CR-AM-O");

    await endedSession(handle, key, { agentId: "am-verify-n", cr: "CR-AM-N", startedAt: at(1), endedAt: at(2), acsMet: 3 });

    expect((await queueEntry(handle, key, "CR-AM-N")).acsMet).toBe(3);
    expect("acsMet" in (await queueEntry(handle, key, "CR-AM-O"))).toBe(false);
  });

  test("a later VERIFY replaces the count, down and then up, whatever kind of cycle it was bound to", async () => {
    const { handle, key } = await board("acs-met-later");
    await planCr(handle, key, "CR-AM-L", { acs: 6 });
    const plan = filePlanOf(handle, key, "CR-AM-L", ["red-green", "verify", "fix"]);
    const [build, verify, fix] = plan.cycleIds as [number, number, number];
    moveCycle(handle, key, plan.planId, build, "active");
    moveCycle(handle, key, plan.planId, build, "done");
    moveCycle(handle, key, plan.planId, verify, "active");

    await endedSession(handle, key, { agentId: "am-verify-1", cycleId: verify, startedAt: at(1), endedAt: at(2), acsMet: 5 });
    expect((await queueEntry(handle, key, "CR-AM-L")).acsMet).toBe(5);

    // The second VERIFY of a fix cycle: down.
    moveCycle(handle, key, plan.planId, verify, "done");
    moveCycle(handle, key, plan.planId, fix, "active");
    await endedSession(handle, key, { agentId: "am-verify-2", cycleId: fix, startedAt: at(3), endedAt: at(4), acsMet: 3 });
    expect((await queueEntry(handle, key, "CR-AM-L")).acsMet).toBe(3);

    // A third, naming the CR alone: up.
    await endedSession(handle, key, { agentId: "am-verify-3", cr: "CR-AM-L", startedAt: at(5), endedAt: at(6), acsMet: 6 });
    expect((await queueEntry(handle, key, "CR-AM-L")).acsMet).toBe(6);
  });

  test("latest is by the time a session ended, not by when it started", async () => {
    const { handle, key } = await board("acs-met-by-end");
    await planCr(handle, key, "CR-AM-E");
    const first = await openSession(handle, key, { agentId: "am-verify-early", cr: "CR-AM-E", startedAt: at(1) });
    // Started later, ended first.
    await endedSession(handle, key, { agentId: "am-verify-late", cr: "CR-AM-E", startedAt: at(2), endedAt: at(3), acsMet: 2 });
    expect((await queueEntry(handle, key, "CR-AM-E")).acsMet).toBe(2);

    setSystemTime(new Date(at(4)));
    const ended = await endSession(handle, { projectKey: key, session: first, endState: "done", endedAt: at(4), acsMet: 7 });
    expect(ended.status).toBe(200);

    expect((await queueEntry(handle, key, "CR-AM-E")).acsMet).toBe(7);
  });

  test("latest is by the time a session ended, not by when its end was reported", async () => {
    const { handle, key } = await board("acs-met-by-end-time");
    await planCr(handle, key, "CR-AM-R");
    const backdated = await openSession(handle, key, { agentId: "am-verify-slow", cr: "CR-AM-R", startedAt: at(1) });
    await endedSession(handle, key, { agentId: "am-verify-fast", cr: "CR-AM-R", startedAt: at(2), endedAt: at(4), acsMet: 4 });

    // Reported last, at minute 6, but ended at minute 3: before the other.
    setSystemTime(new Date(at(6)));
    const ended = await endSession(handle, { projectKey: key, session: backdated, endState: "done", endedAt: at(3), acsMet: 9 });
    expect(ended.status).toBe(200);

    expect((await queueEntry(handle, key, "CR-AM-R")).acsMet).toBe(4);
  });

  test("a VERIFY that ends with no count leaves the earlier count standing", async () => {
    const { handle, key } = await board("acs-met-no-count");
    await planCr(handle, key, "CR-AM-K");
    await endedSession(handle, key, { agentId: "am-verify-1", cr: "CR-AM-K", startedAt: at(1), endedAt: at(2), acsMet: 5 });
    await endedSession(handle, key, { agentId: "am-verify-2", cr: "CR-AM-K", startedAt: at(3), endedAt: at(4) });

    expect((await queueEntry(handle, key, "CR-AM-K")).acsMet).toBe(5);
  });

  test("a VERIFY still open counts for nothing: alone it leaves the count absent, after an ended one it moves nothing", async () => {
    const { handle, key } = await board("acs-met-open");
    await planCr(handle, key, "CR-AM-ALONE");
    await planCr(handle, key, "CR-AM-AFTER");
    await openSession(handle, key, { agentId: "am-verify-alone", cr: "CR-AM-ALONE", startedAt: at(1) });
    await endedSession(handle, key, { agentId: "am-verify-done", cr: "CR-AM-AFTER", startedAt: at(2), endedAt: at(3), acsMet: 3 });
    await openSession(handle, key, { agentId: "am-verify-open", cr: "CR-AM-AFTER", startedAt: at(4) });

    expect("acsMet" in (await queueEntry(handle, key, "CR-AM-ALONE"))).toBe(false);
    expect((await queueEntry(handle, key, "CR-AM-AFTER")).acsMet).toBe(3);
  });

  test("only a VERIFY session's count is the CR's: a later count from any other role moves nothing", async () => {
    const { handle, key } = await board("acs-met-role");
    await planCr(handle, key, "CR-AM-V");
    await planCr(handle, key, "CR-AM-NONE");
    await endedSession(handle, key, { agentId: "am-verify", cr: "CR-AM-V", startedAt: at(1), endedAt: at(2), acsMet: 2 });
    let minute = 3;
    for (const role of ["RED", "GREEN", "FIX", "ORCHESTRATOR", "report"]) {
      await endedSession(handle, key, {
        agentId: `am-${role.toLowerCase()}`,
        role,
        cr: "CR-AM-V",
        startedAt: at(minute),
        endedAt: at(minute + 1),
        acsMet: 9,
      });
      await endedSession(handle, key, {
        agentId: `am-${role.toLowerCase()}-none`,
        role,
        cr: "CR-AM-NONE",
        startedAt: at(minute),
        endedAt: at(minute + 1),
        acsMet: 9,
      });
      minute += 2;
    }

    expect((await queueEntry(handle, key, "CR-AM-V")).acsMet).toBe(2);
    expect("acsMet" in (await queueEntry(handle, key, "CR-AM-NONE"))).toBe(false);
  });

  test("a count of 0 reads 0, and a VERIFY that reported none leaves it absent", async () => {
    const { handle, key } = await board("acs-met-zero");
    await planCr(handle, key, "CR-AM-ZERO");
    await planCr(handle, key, "CR-AM-UNSAID");
    await endedSession(handle, key, { agentId: "am-verify-zero", cr: "CR-AM-ZERO", startedAt: at(1), endedAt: at(2), acsMet: 0 });
    await endedSession(handle, key, { agentId: "am-verify-unsaid", cr: "CR-AM-UNSAID", startedAt: at(1), endedAt: at(2) });

    const zero = await queueEntry(handle, key, "CR-AM-ZERO");
    expect("acsMet" in zero).toBe(true);
    expect(zero.acsMet).toBe(0);
    expect("acsMet" in (await queueEntry(handle, key, "CR-AM-UNSAID"))).toBe(false);
  });

  test("the count reads as reported, with no approved AC count and above the approved one", async () => {
    const { handle, key } = await board("acs-met-as-reported");
    await planCr(handle, key, "CR-AM-UNAPPROVED");
    await planCr(handle, key, "CR-AM-ABOVE", { acs: 3 });
    await endedSession(handle, key, { agentId: "am-verify-u", cr: "CR-AM-UNAPPROVED", startedAt: at(1), endedAt: at(2), acsMet: 4 });
    await endedSession(handle, key, { agentId: "am-verify-a", cr: "CR-AM-ABOVE", startedAt: at(1), endedAt: at(2), acsMet: 5 });

    const unapproved = await queueEntry(handle, key, "CR-AM-UNAPPROVED");
    expect(unapproved.acsMet).toBe(4);
    expect("acs" in unapproved).toBe(false);
    const above = await queueEntry(handle, key, "CR-AM-ABOVE");
    expect(above.acsMet).toBe(5);
    expect(above.acs).toBe(3);
  });
});
