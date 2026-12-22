// A CR's declarations — its goal, the CRs it corrects and its AC count, made
// on `cr-plan` — and the CRs that declare they correct it (`correctedBy`)
// show wherever the CR is read: on each queue entry, as top-level keys of each
// plan on every plans list, and per release on the history read
// (`releases[].crFacts`), for a CR in any state, merged and shipped ones
// included. Declaring them moves no burndown, velocity or points total.
//
// The routes are driven in process; plans, merges and ships are set up through
// the store, as the analytics and history tests set them up.
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import {
  RELEASE,
  answeredEntry,
  asSet,
  bootBoard,
  filePlan,
  activate,
  get,
  merge,
  mergeCr,
  planCr,
  post,
  queueEntry,
  seedProject,
  shipRelease,
  stopAll,
  ORCH,
  type DeclaredFacts,
} from "../helpers/cr-declaration-board.ts";

afterEach(stopAll);

interface HistoryRow {
  labels: string[];
  waves: Array<{ wave: string; crs: unknown[] }>;
  crFacts?: Record<string, DeclaredFacts>;
  [key: string]: unknown;
}

function planOf(plans: unknown, cr: string): DeclaredFacts {
  const found = (plans as DeclaredFacts[]).find((plan) => plan.cr === cr);
  if (found === undefined) throw new Error(`no plan for ${cr}`);
  return found;
}

function historyRow(releases: unknown, label: string): HistoryRow {
  const row = (releases as HistoryRow[]).find((r) => r.labels.includes(label));
  if (row === undefined) throw new Error(`no history row for ${label}`);
  return row;
}

describe("a CR's read gives the CRs that declare they correct it", () => {
  test("correctedBy lists every CR whose corrects names it, follows a withdrawal, and is absent when none does", async () => {
    const board = bootBoard();
    const key = await seedProject(board, "corrected-by");
    await planCr(board, key, "CR-RD-T");
    await planCr(board, key, "CR-RD-U");
    await planCr(board, key, "CR-RD-F1", { corrects: ["CR-RD-T"] });
    await planCr(board, key, "CR-RD-F2", { corrects: ["CR-RD-T", "CR-RD-U"] });

    expect(asSet((await queueEntry(board, key, "CR-RD-T")).correctedBy)).toEqual(["CR-RD-F1", "CR-RD-F2"]);
    expect((await queueEntry(board, key, "CR-RD-U")).correctedBy).toEqual(["CR-RD-F2"]);
    expect("correctedBy" in (await queueEntry(board, key, "CR-RD-F1"))).toBe(false);

    await planCr(board, key, "CR-RD-F1", { corrects: null });
    expect((await queueEntry(board, key, "CR-RD-T")).correctedBy).toEqual(["CR-RD-F2"]);
    await planCr(board, key, "CR-RD-F2", { corrects: ["CR-RD-U"] });
    expect("correctedBy" in (await queueEntry(board, key, "CR-RD-T"))).toBe(false);
    expect((await queueEntry(board, key, "CR-RD-U")).correctedBy).toEqual(["CR-RD-F2"]);
  });

  test("a voided or superseded CR's correction does not count, though it still reads its own corrects", async () => {
    const board = bootBoard();
    const key = await seedProject(board, "corrected-by-dead");
    await planCr(board, key, "CR-RD-T");
    await planCr(board, key, "CR-RD-NEXT");
    await planCr(board, key, "CR-RD-F1", { corrects: ["CR-RD-T"] });
    await planCr(board, key, "CR-RD-F2", { corrects: ["CR-RD-T"] });
    expect(asSet((await queueEntry(board, key, "CR-RD-T")).correctedBy)).toEqual(["CR-RD-F1", "CR-RD-F2"]);

    const voided = await post(board, `/api/v2/projects/${key}/queue/CR-RD-F1/void`, {
      reason: "not happening",
      agentId: ORCH,
    });
    expect(voided.status).toBe(200);
    expect((await queueEntry(board, key, "CR-RD-T")).correctedBy).toEqual(["CR-RD-F2"]);
    expect((await queueEntry(board, key, "CR-RD-F1")).corrects).toEqual(["CR-RD-T"]);

    const superseded = await post(board, `/api/v2/projects/${key}/queue/CR-RD-F2/supersede`, {
      by: "CR-RD-NEXT",
      agentId: ORCH,
    });
    expect(superseded.status).toBe(200);
    expect("correctedBy" in (await queueEntry(board, key, "CR-RD-T"))).toBe(false);
    expect((await queueEntry(board, key, "CR-RD-F2")).corrects).toEqual(["CR-RD-T"]);
  });
});

describe("the declarations show where a CR is read", () => {
  test("a merged CR declares them, and its queue entry and its plan on every plans list carry all four as top-level keys", async () => {
    const board = bootBoard();
    const key = await seedProject(board, "plans-lists");
    await planCr(board, key, "CR-RD-OLD");
    await planCr(board, key, "CR-RD-P");
    await planCr(board, key, "CR-RD-R");
    mergeCr(board, key, "CR-RD-P", "abc0001");
    filePlan(board, key, "CR-RD-R");

    const declared = await planCr(board, key, "CR-RD-P", { goal: "G-p", corrects: ["CR-RD-OLD"], acs: 3 });
    expect(declared.status).toBe(200);
    expect(answeredEntry(declared).goal).toBe("G-p");
    await planCr(board, key, "CR-RD-Q", { corrects: ["CR-RD-P"] });

    const entry = await queueEntry(board, key, "CR-RD-P");
    expect(entry.status).toBe("COMPLETED");
    expect(entry.goal).toBe("G-p");
    expect(entry.corrects).toEqual(["CR-RD-OLD"]);
    expect(entry.acs).toBe(3);
    expect(entry.correctedBy).toEqual(["CR-RD-Q"]);

    const reads = [
      { name: "the project's plans", path: `/api/v2/projects/${key}/plans` },
      { name: "the project's plans by CR", path: `/api/v2/projects/${key}/plans?cr=CR-RD-P` },
      { name: "the global plans by CR", path: `/api/v2/plans?cr=CR-RD-P` },
      { name: "the global plans", path: `/api/v2/plans` },
    ];
    for (const read of reads) {
      const answer = await get(board, read.path);
      expect(answer.status).toBe(200);
      const plan = planOf(answer.body.plans, "CR-RD-P");
      expect({ read: read.name, goal: plan.goal }).toEqual({ read: read.name, goal: "G-p" });
      expect({ read: read.name, corrects: plan.corrects }).toEqual({ read: read.name, corrects: ["CR-RD-OLD"] });
      expect({ read: read.name, acs: plan.acs }).toEqual({ read: read.name, acs: 3 });
      expect({ read: read.name, correctedBy: plan.correctedBy }).toEqual({
        read: read.name,
        correctedBy: ["CR-RD-Q"],
      });
    }

    const projectPlans = await get(board, `/api/v2/projects/${key}/plans`);
    const bare = planOf(projectPlans.body.plans, "CR-RD-R");
    for (const field of ["goal", "corrects", "correctedBy", "acs"]) {
      expect({ field, present: field in bare }).toEqual({ field, present: false });
    }
  });

  test("the history read maps each release's CRs to their facts, holding only CRs that have one, and leaves waves' crs as names", async () => {
    const board = bootBoard();
    const key = await seedProject(board, "history-facts", [RELEASE, "9.2.0"]);
    await planCr(board, key, "CR-RD-H1", { goal: "G-h1", acs: 4 });
    await planCr(board, key, "CR-RD-H2", { corrects: ["CR-RD-H1"] });
    await planCr(board, key, "CR-RD-H3");
    await planCr(board, key, "CR-RD-H4", { release: "9.2.0", wave: "2" });
    for (const [index, cr] of ["CR-RD-H1", "CR-RD-H2", "CR-RD-H3", "CR-RD-H4"].entries()) {
      mergeCr(board, key, cr, `def000${index}`);
    }

    const history = await get(board, `/api/v2/projects/${key}/history`);
    expect(history.status).toBe(200);
    const row = historyRow(history.body.releases, RELEASE);
    expect(row.crFacts).toBeDefined();
    const facts = row.crFacts!;
    expect(Object.keys(facts).sort()).toEqual(["CR-RD-H1", "CR-RD-H2"]);
    expect(facts["CR-RD-H1"]!.goal).toBe("G-h1");
    expect(facts["CR-RD-H1"]!.acs).toBe(4);
    expect(facts["CR-RD-H1"]!.correctedBy).toEqual(["CR-RD-H2"]);
    expect("corrects" in facts["CR-RD-H1"]!).toBe(false);
    expect(facts["CR-RD-H2"]!.corrects).toEqual(["CR-RD-H1"]);
    expect("goal" in facts["CR-RD-H2"]!).toBe(false);
    expect("acs" in facts["CR-RD-H2"]!).toBe(false);

    const waveCrs = row.waves.flatMap((wave) => wave.crs);
    expect(waveCrs.every((cr) => typeof cr === "string")).toBe(true);
    expect(asSet(waveCrs)).toEqual(["CR-RD-H1", "CR-RD-H2", "CR-RD-H3"]);

    const noFacts = historyRow(history.body.releases, "9.2.0");
    expect("crFacts" in noFacts).toBe(false);
  });

  test("a CR of a release already shipped can still declare them, and its queue entry and the shipped release's history row carry them", async () => {
    const board = bootBoard();
    setSystemTime(new Date("2026-09-01T09:00:00.000Z"));
    const key = await seedProject(board, "shipped-declares", ["9.0.0"]);
    await planCr(board, key, "CR-RD-S", { release: "9.0.0" });
    mergeCr(board, key, "CR-RD-S", "fed0001");
    shipRelease(board, key, "9.0.0", "fed0001", Date.parse("2026-09-05T09:00:00.000Z"));
    setSystemTime(new Date("2026-09-06T09:00:00.000Z"));
    const shipped = historyRow((await get(board, `/api/v2/projects/${key}/history`)).body.releases, "9.0.0");
    expect(shipped.state).toBe("shipped");

    const declared = await planCr(board, key, "CR-RD-S", { release: "9.0.0", goal: "G-s", acs: 2 });
    expect({ status: declared.status, error: declared.body.error }).toEqual({ status: 200, error: undefined });
    expect(answeredEntry(declared).goal).toBe("G-s");

    const entry = await queueEntry(board, key, "CR-RD-S");
    expect(entry.goal).toBe("G-s");
    expect(entry.acs).toBe(2);

    const row = historyRow((await get(board, `/api/v2/projects/${key}/history`)).body.releases, "9.0.0");
    expect(row.crFacts?.["CR-RD-S"]?.goal).toBe("G-s");
    expect(row.crFacts?.["CR-RD-S"]?.acs).toBe(2);
  });
});

describe("declaring them moves no burndown, velocity or points total", () => {
  async function analytics(board: ReturnType<typeof bootBoard>, key: string): Promise<unknown[]> {
    const paths = [
      `/api/v2/projects/${key}/analytics/burndown?release=${RELEASE}`,
      `/api/v2/projects/${key}/analytics/velocity?release=${RELEASE}`,
      `/api/v2/projects/${key}/analytics/velocity`,
    ];
    const answers = [];
    for (const path of paths) {
      const answer = await get(board, path);
      expect(answer.status).toBe(200);
      answers.push(answer.body);
    }
    return answers;
  }

  test("before the release starts, after it starts, and after its ship", async () => {
    const board = bootBoard();
    setSystemTime(new Date("2026-09-01T09:00:00.000Z"));
    const key = await seedProject(board, "burndown-unmoved");
    await planCr(board, key, "CR-RD-A", { points: 5 });
    await planCr(board, key, "CR-RD-B", { points: 3 });

    // Before the release starts: no cycle of it has run.
    setSystemTime(new Date("2026-09-02T09:00:00.000Z"));
    const beforeStart = await analytics(board, key);
    const first = await planCr(board, key, "CR-RD-A", { goal: "G-a", corrects: ["CR-RD-B"], acs: 4 });
    expect(answeredEntry(first).goal).toBe("G-a");
    expect(answeredEntry(first).points).toBe(5);
    expect(await analytics(board, key)).toEqual(beforeStart);

    // After it starts: the release's first cycle is active.
    setSystemTime(new Date("2026-09-07T09:00:00.000Z"));
    const planA = filePlan(board, key, "CR-RD-A");
    activate(board, key, planA);
    setSystemTime(new Date("2026-09-08T09:00:00.000Z"));
    const afterStart = await analytics(board, key);
    const second = await planCr(board, key, "CR-RD-B", { goal: "G-b", corrects: ["CR-RD-A"], acs: 2 });
    expect(answeredEntry(second).acs).toBe(2);
    const third = await planCr(board, key, "CR-RD-A", { acs: 5, goal: null });
    expect(answeredEntry(third).acs).toBe(5);
    expect(await analytics(board, key)).toEqual(afterStart);

    // After its ship: A merged, the release shipped.
    setSystemTime(new Date("2026-09-10T09:00:00.000Z"));
    merge(board, key, planA, "bee0001");
    shipRelease(board, key, RELEASE, "bee0001", Date.parse("2026-09-12T09:00:00.000Z"));
    setSystemTime(new Date("2026-09-14T09:00:00.000Z"));
    const afterShip = await analytics(board, key);
    const fourth = await planCr(board, key, "CR-RD-A", { acs: 6, goal: "G-a2", corrects: null });
    expect({ status: fourth.status, error: fourth.body.error }).toEqual({ status: 200, error: undefined });
    expect(answeredEntry(fourth).goal).toBe("G-a2");
    expect(await analytics(board, key)).toEqual(afterShip);
  });
});
