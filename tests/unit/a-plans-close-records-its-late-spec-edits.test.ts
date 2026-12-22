// Closing a plan (`PATCH …/plans/<id>` with `status: "closed"`) takes
// `lateSpecEdits`: a whole number, 0 included, the commits that changed the
// CR's spec after its branch was cut. The plan keeps it, and reads it back on
// the close's own answer and on the plans list. Not given, it is absent, never
// 0. A negative, fractional or non-number value is refused with a 400 naming
// it, and the plan stays open. Closing works as before with it, without it,
// and beside a failing gate's accepted reason.
//
// The routes are driven in process; plans and their cycles are set up through
// the store, as the plans tests set them up.
import { describe, test, expect, afterEach } from "bun:test";
import {
  bootBoard,
  closePlanRoute,
  filePlanOf,
  finishCycles,
  get,
  planById,
  seedProject,
  stopAll,
  type Answer,
  type DeclaredFacts,
} from "../helpers/cr-declaration-board.ts";

afterEach(stopAll);

function closedPlan(answer: Answer): DeclaredFacts {
  return answer.body.plan as DeclaredFacts;
}

async function listedPlan(board: ReturnType<typeof bootBoard>, key: string, planId: number): Promise<DeclaredFacts> {
  const listed = await get(board, `/api/v2/projects/${key}/plans`);
  expect(listed.status).toBe(200);
  return planById(listed.body.plans, planId);
}

/** A plan for `cr` whose one cycle is done: ready to close. */
function readyPlan(board: ReturnType<typeof bootBoard>, key: string, cr: string): number {
  const { planId } = filePlanOf(board, key, cr, ["red-green"]);
  finishCycles(board, key, planId);
  return planId;
}

describe("a plan's close records its late spec edits", () => {
  test("a count given at the close is kept: the close's answer and the plans list read it", async () => {
    const board = bootBoard();
    const key = await seedProject(board, "late-edits-given");
    const planId = readyPlan(board, key, "CR-LSE-A");

    const closed = await closePlanRoute(board, key, planId, { merge: { commit: "a1b2c3d" }, lateSpecEdits: 2 });

    expect({ status: closed.status, error: closed.body.error }).toEqual({ status: 200, error: undefined });
    expect(closedPlan(closed).status).toBe("closed");
    expect(closedPlan(closed).merge).toEqual({ commit: "a1b2c3d" });
    expect(closedPlan(closed).lateSpecEdits).toBe(2);
    const listed = await listedPlan(board, key, planId);
    expect(listed.status).toBe("closed");
    expect(listed.lateSpecEdits).toBe(2);
  });

  test("a count of 0 is kept and reads 0", async () => {
    const board = bootBoard();
    const key = await seedProject(board, "late-edits-zero");
    const planId = readyPlan(board, key, "CR-LSE-Z");

    const closed = await closePlanRoute(board, key, planId, { merge: { commit: "0000aaa" }, lateSpecEdits: 0 });

    expect(closed.status).toBe(200);
    expect("lateSpecEdits" in closedPlan(closed)).toBe(true);
    expect(closedPlan(closed).lateSpecEdits).toBe(0);
    const listed = await listedPlan(board, key, planId);
    expect("lateSpecEdits" in listed).toBe(true);
    expect(listed.lateSpecEdits).toBe(0);
  });

  test("a close that gives no count leaves it absent, never 0, beside a close that gives one", async () => {
    const board = bootBoard();
    const key = await seedProject(board, "late-edits-absent");
    const without = readyPlan(board, key, "CR-LSE-NONE");
    const withCount = readyPlan(board, key, "CR-LSE-SOME");

    const closedWithout = await closePlanRoute(board, key, without, { merge: { commit: "b0b0b0b" } });
    const closedWith = await closePlanRoute(board, key, withCount, { merge: { commit: "c0c0c0c" }, lateSpecEdits: 3 });

    expect(closedWithout.status).toBe(200);
    expect(closedPlan(closedWithout).status).toBe("closed");
    expect("lateSpecEdits" in closedPlan(closedWithout)).toBe(false);
    expect("lateSpecEdits" in (await listedPlan(board, key, without))).toBe(false);
    expect(closedPlan(closedWith).lateSpecEdits).toBe(3);
    expect((await listedPlan(board, key, withCount)).lateSpecEdits).toBe(3);
  });

  test("the count is kept beside a failing gate's accepted reason, each read back as given", async () => {
    const board = bootBoard();
    const key = await seedProject(board, "late-edits-gate");
    const planId = readyPlan(board, key, "CR-LSE-G");

    const closed = await closePlanRoute(board, key, planId, {
      merge: { commit: "d4d4d4d", acceptedFailingGateReason: "a known flake, fixed next" },
      lateSpecEdits: 1,
    });

    expect({ status: closed.status, error: closed.body.error }).toEqual({ status: 200, error: undefined });
    expect(closedPlan(closed).merge).toEqual({ commit: "d4d4d4d", acceptedFailingGateReason: "a known flake, fixed next" });
    expect(closedPlan(closed).lateSpecEdits).toBe(1);
    const listed = await listedPlan(board, key, planId);
    expect(listed.merge).toEqual({ commit: "d4d4d4d", acceptedFailingGateReason: "a known flake, fixed next" });
    expect(listed.lateSpecEdits).toBe(1);
  });

  test("a close refused for an open cycle stays refused with a count given, and the count is not kept", async () => {
    const board = bootBoard();
    const key = await seedProject(board, "late-edits-open-cycle");
    const { planId, cycleIds } = filePlanOf(board, key, "CR-LSE-O", ["red-green"]);

    const refused = await closePlanRoute(board, key, planId, { merge: { commit: "e5e5e5e" }, lateSpecEdits: 2 });

    expect(refused.status).toBe(400);
    expect(refused.body.openCycles).toEqual([cycleIds[0]!]);
    finishCycles(board, key, planId);
    const closed = await closePlanRoute(board, key, planId, { merge: { commit: "e5e5e5e" }, lateSpecEdits: 4 });
    expect(closed.status).toBe(200);
    expect(closedPlan(closed).lateSpecEdits).toBe(4);
  });

  describe("a count that is not a whole number of 0 or more is refused with a 400 naming it, and the plan stays open", () => {
    const refusals: Array<{ name: string; value: unknown }> = [
      { name: "a negative count", value: -1 },
      { name: "a fractional count", value: 1.5 },
      { name: "a count given as text", value: "2" },
      { name: "a count given as a boolean", value: true },
      { name: "a count given as a list", value: [2] },
    ];
    for (const { name, value } of refusals) {
      test(`${name}`, async () => {
        const board = bootBoard();
        const key = await seedProject(board, "late-edits-refused");
        const planId = readyPlan(board, key, "CR-LSE-BAD");

        const refused = await closePlanRoute(board, key, planId, {
          merge: { commit: "f6f6f6f" },
          lateSpecEdits: value,
        });

        expect(refused.status).toBe(400);
        expect(String(refused.body.error)).toContain("lateSpecEdits");
        const listed = await listedPlan(board, key, planId);
        expect(listed.status).toBe("open");
        expect("merge" in listed).toBe(false);
        expect("lateSpecEdits" in listed).toBe(false);
      });
    }
  });
});
