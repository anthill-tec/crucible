// A CR's close-out facts, its criteria met (`acsMet`, from its latest VERIFY
// session) and its late spec edits (`lateSpecEdits`, given at its plan's
// close), join the CR's other facts wherever the CR is read: on its queue
// entry, on each plan of every plans list, and in the history's `crFacts`.
// A CR whose only fact is one of these two is in that map. A CR with an
// aborted plan and a merged one reads the merged plan's edits and count, while
// each plan on the lists shows its own: the aborted plan's VERIFY is its own,
// and the merged plan, which had none, has no count. Neither moves points, the
// burndown, velocity or the CR's status.
//
// The routes are driven in process; plans and their cycles are set up through
// the store, as the plans and history tests set them up.
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import {
  RELEASE,
  abortPlan,
  activate,
  bootBoard,
  closePlanRoute,
  endedSession,
  filePlanOf,
  finishCycles,
  get,
  mergeCr,
  moveCycle,
  planById,
  planCr,
  plansReads,
  queueEntry,
  seedProject,
  stopAll,
} from "../helpers/cr-declaration-board.ts";

afterEach(stopAll);

/** 2026-09-02T09:00:00Z; every instant here is a minute past it. */
const T0 = Date.UTC(2026, 8, 2, 9, 0, 0);
const at = (minute: number): number => T0 + minute * 60_000;

interface HistoryRow {
  labels: string[];
  crFacts?: Record<string, Record<string, unknown>>;
  [key: string]: unknown;
}

async function historyRow(board: ReturnType<typeof bootBoard>, key: string, label: string): Promise<HistoryRow> {
  const history = await get(board, `/api/v2/projects/${key}/history`);
  expect(history.status).toBe(200);
  const row = (history.body.releases as HistoryRow[]).find((r) => r.labels.includes(label));
  if (row === undefined) throw new Error(`no history row for ${label}`);
  return row;
}

/**
 * `cr` planned, its plan's VERIFY cycle run by a VERIFY session that ends with
 * `acsMet` (none when undefined), and its plan closed through the route with
 * `lateSpecEdits` (none when undefined). Answers the plan's id.
 */
async function verifiedAndClosed(
  board: ReturnType<typeof bootBoard>,
  key: string,
  cr: string,
  facts: { acsMet?: number; lateSpecEdits?: number; commit: string; minute: number },
): Promise<number> {
  const { planId, cycleIds } = filePlanOf(board, key, cr, ["red-green", "verify"]);
  moveCycle(board, key, planId, cycleIds[0]!, "active");
  moveCycle(board, key, planId, cycleIds[0]!, "done");
  moveCycle(board, key, planId, cycleIds[1]!, "active");
  await endedSession(board, key, {
    agentId: `${cr.toLowerCase()}-verify`,
    cycleId: cycleIds[1]!,
    startedAt: at(facts.minute),
    endedAt: at(facts.minute + 1),
    ...(facts.acsMet !== undefined ? { acsMet: facts.acsMet } : {}),
  });
  finishCycles(board, key, planId);
  const closed = await closePlanRoute(board, key, planId, {
    merge: { commit: facts.commit },
    ...(facts.lateSpecEdits !== undefined ? { lateSpecEdits: facts.lateSpecEdits } : {}),
  });
  if (closed.status !== 200) throw new Error(`fixture: close refused: ${JSON.stringify(closed.body)}`);
  return planId;
}

describe("a CR's criteria met and late spec edits show where the CR is read", () => {
  test("its queue entry and its plan on every plans list carry both, beside its declared AC count", async () => {
    setSystemTime(new Date(T0));
    const board = bootBoard();
    const key = await seedProject(board, "close-out-reads");
    await planCr(board, key, "CR-CO-P", { acs: 5 });
    await planCr(board, key, "CR-CO-BARE");
    const planId = await verifiedAndClosed(board, key, "CR-CO-P", { acsMet: 4, lateSpecEdits: 2, commit: "a0a0a01", minute: 1 });
    const bare = filePlanOf(board, key, "CR-CO-BARE", ["red-green"]).planId;

    const entry = await queueEntry(board, key, "CR-CO-P");
    expect(entry.acs).toBe(5);
    expect(entry.acsMet).toBe(4);
    expect(entry.lateSpecEdits).toBe(2);

    for (const read of plansReads(key, "CR-CO-P")) {
      const answer = await get(board, read.path);
      expect(answer.status).toBe(200);
      const plan = planById(answer.body.plans, planId);
      expect({ read: read.name, acsMet: plan.acsMet, lateSpecEdits: plan.lateSpecEdits }).toEqual({
        read: read.name,
        acsMet: 4,
        lateSpecEdits: 2,
      });
    }
    const listed = planById((await get(board, `/api/v2/projects/${key}/plans`)).body.plans, bare);
    expect("acsMet" in listed).toBe(false);
    expect("lateSpecEdits" in listed).toBe(false);
  });

  test("the history's crFacts holds both, and holds a CR whose only fact is one of them", async () => {
    setSystemTime(new Date(T0));
    const board = bootBoard();
    const key = await seedProject(board, "close-out-history");
    await planCr(board, key, "CR-CO-BOTH", { acs: 3 });
    await planCr(board, key, "CR-CO-MET");
    await planCr(board, key, "CR-CO-EDITS");
    await planCr(board, key, "CR-CO-NONE");
    await verifiedAndClosed(board, key, "CR-CO-BOTH", { acsMet: 3, lateSpecEdits: 1, commit: "b0b0b01", minute: 1 });
    await verifiedAndClosed(board, key, "CR-CO-MET", { acsMet: 2, commit: "b0b0b02", minute: 3 });
    await verifiedAndClosed(board, key, "CR-CO-EDITS", { lateSpecEdits: 0, commit: "b0b0b03", minute: 5 });
    mergeCr(board, key, "CR-CO-NONE", "b0b0b04");

    const row = await historyRow(board, key, RELEASE);
    expect(row.crFacts).toBeDefined();
    const facts = row.crFacts!;
    expect(Object.keys(facts).sort()).toEqual(["CR-CO-BOTH", "CR-CO-EDITS", "CR-CO-MET"]);
    expect(facts["CR-CO-BOTH"]).toEqual({ acs: 3, acsMet: 3, lateSpecEdits: 1 });
    expect(facts["CR-CO-MET"]).toEqual({ acsMet: 2 });
    expect(facts["CR-CO-EDITS"]).toEqual({ lateSpecEdits: 0 });
  });

  test("a CR with an aborted plan and a merged one reads the merged plan's edits and count, and each plan on the lists shows its own", async () => {
    setSystemTime(new Date(T0));
    const board = bootBoard();
    const key = await seedProject(board, "close-out-aborted");
    await planCr(board, key, "CR-CO-X");
    const aborted = filePlanOf(board, key, "CR-CO-X", ["red-green"]).planId;
    activate(board, key, aborted);
    abortPlan(board, key, aborted);
    await endedSession(board, key, { agentId: "co-x-verify", cr: "CR-CO-X", startedAt: at(1), endedAt: at(2), acsMet: 3 });
    const merged = filePlanOf(board, key, "CR-CO-X", ["red-green"]).planId;
    finishCycles(board, key, merged);
    const closed = await closePlanRoute(board, key, merged, { merge: { commit: "c0c0c01" }, lateSpecEdits: 5 });
    expect(closed.status).toBe(200);

    const entry = await queueEntry(board, key, "CR-CO-X");
    expect(entry.lateSpecEdits).toBe(5);
    expect("acsMet" in entry).toBe(false);
    expect((await historyRow(board, key, RELEASE)).crFacts?.["CR-CO-X"]).toEqual({ lateSpecEdits: 5 });

    for (const read of plansReads(key, "CR-CO-X")) {
      const answer = await get(board, read.path);
      expect(answer.status).toBe(200);
      const abortedPlan = planById(answer.body.plans, aborted);
      const mergedPlan = planById(answer.body.plans, merged);
      expect({ read: read.name, status: abortedPlan.status, has: "lateSpecEdits" in abortedPlan }).toEqual({
        read: read.name,
        status: "aborted",
        has: false,
      });
      expect({ read: read.name, acsMet: abortedPlan.acsMet }).toEqual({ read: read.name, acsMet: 3 });
      expect({ read: read.name, lateSpecEdits: mergedPlan.lateSpecEdits, hasAcsMet: "acsMet" in mergedPlan }).toEqual({
        read: read.name,
        lateSpecEdits: 5,
        hasAcsMet: false,
      });
    }
  });
});

describe("criteria met and late spec edits move nothing else", () => {
  /** Two CRs with points; A verified and closed with the facts given, B left planned. */
  async function twin(facts: { acsMet?: number; lateSpecEdits?: number }): Promise<{
    board: ReturnType<typeof bootBoard>;
    key: string;
    reads: string;
  }> {
    setSystemTime(new Date(T0));
    const board = bootBoard();
    const key = await seedProject(board, "close-out-unmoved");
    await planCr(board, key, "CR-CO-A", { points: 5, acs: 4 });
    await planCr(board, key, "CR-CO-B", { points: 3 });
    await verifiedAndClosed(board, key, "CR-CO-A", { ...facts, commit: "d0d0d01", minute: 60 });
    setSystemTime(new Date(at(24 * 60)));
    const answers: unknown[] = [];
    for (const path of [
      `/api/v2/projects/${key}/analytics/burndown?release=${RELEASE}`,
      `/api/v2/projects/${key}/analytics/velocity?release=${RELEASE}`,
      `/api/v2/projects/${key}/analytics/velocity`,
    ]) {
      const answer = await get(board, path);
      expect(answer.status).toBe(200);
      answers.push(answer.body);
    }
    for (const cr of ["CR-CO-A", "CR-CO-B"]) {
      const entry = await queueEntry(board, key, cr);
      answers.push({ cr, points: entry.points, status: entry.status, lifecycle: entry.lifecycle });
    }
    return { board, key, reads: JSON.stringify(answers).replaceAll(key, "<project>") };
  }

  test("points, the burndown, velocity and the CR's status read the same with both given as with neither", async () => {
    const given = await twin({ acsMet: 4, lateSpecEdits: 2 });
    const entry = await queueEntry(given.board, given.key, "CR-CO-A");
    expect(entry.acsMet).toBe(4);
    expect(entry.lateSpecEdits).toBe(2);
    expect(entry.points).toBe(5);
    expect(entry.status).toBe("COMPLETED");

    const neither = await twin({});
    expect(given.reads).toBe(neither.reads);
  });
});
