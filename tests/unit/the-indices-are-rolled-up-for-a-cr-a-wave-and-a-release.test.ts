// The indices the SCRUM reads, for one scope at a time — a CR, a wave of a
// release, or a release, a shipped one included — from the board's records
// alone. Each index carries its inputs and says how many of the scope's CRs it
// rests on, and of how many; an input that is unknown leaves its figure
// unknown, never a guess, and the CR that lacks it is named as left out.
//
//   - Which CRs a scope holds is what the board's other reads say: a voided or
//     superseded CR is no work delivered and is in none of it.
//   - What is said of merged CRs (ACs delivered, first-pass yield, spend per
//     accepted AC) counts a planned, unmerged CR towards nothing; its spend is
//     still the scope's.
//   - ACs met is the CR's own figure, by its latest plan. A first pass is a
//     merged CR with no late spec edit and no fix cycle worked: an aborted
//     plan's fix cycles count as its re-filed plan's do, a skipped one doesn't.
//   - A repair counts both ways: a CR of the scope corrected by a CR outside it
//     is repaired.
//   - Spend per accepted AC splits into build, check, rework and work outside
//     any cycle. With no AC accepted (0 met) every figure per accepted AC is
//     unknown: absent, never infinite, never 0.
//   - Points-based velocity, burndown and forecast read as they did.
//
// The wire is described in tests/helpers/activity-board.ts. Every board runs
// in process on a scratch store; sessions are priced on acme/flat, a dollar
// per million tokens, from a scratch `crucible.toml`.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { abortPlan, get, shipRelease } from "../helpers/cr-declaration-board.ts";
import {
  M,
  T0,
  activity,
  activityBoard,
  activityRaw,
  billed,
  event,
  flat,
  indexOf,
  mergedPlan,
  planned,
  spentSession,
  stopActivityBoards,
  superseded,
  voided,
  workedPlan,
} from "../helpers/activity-board.ts";
import type { Board } from "../helpers/activity-board.ts";

afterEach(stopActivityBoards);

/**
 * Release 9.1.0: CR-A and CR-B merged in wave 1, CR-C planned in wave 2 and
 * worked outside any cycle, CR-V voided and CR-S superseded; release 9.2.0:
 * CR-OUT, which corrects CR-A. Events on CR-A, CR-B, CR-OUT and the project.
 *
 *   CR-A  3 points, 4 ACs, goal G-honest; build $2 (2M), check $1 (1M), 4 met,
 *         no late edit, no fix cycle: a first pass.
 *   CR-B  2 points, 3 ACs, goal G-honest; build $1, check $1, 2 met, a fix
 *         cycle worked ($1): no first pass.
 *   CR-C  5 points, no ACs, no goal; $3 (3M) outside any cycle; not merged.
 */
async function scrumBoard(): Promise<Board> {
  const b = await activityBoard("activity-scrum", ["9.1.0", "9.2.0"]);
  await planned(b, "CR-A", { release: "9.1.0", wave: "1", points: 3, acs: 4, goal: "G-honest" });
  await planned(b, "CR-B", { release: "9.1.0", wave: "1", points: 2, acs: 3, goal: "G-honest" });
  await planned(b, "CR-C", { release: "9.1.0", wave: "2", points: 5 });
  await planned(b, "CR-V", { release: "9.1.0", wave: "1", points: 8, acs: 9, goal: "G-honest" });
  await planned(b, "CR-S", { release: "9.1.0", wave: "2", points: 1, goal: "G-foresight" });
  await planned(b, "CR-OUT", { release: "9.2.0", wave: "1", points: 1, goal: "G-repair", corrects: ["CR-A"] });

  const a = await workedPlan(b, "CR-A", [
    { kind: "red-green", sessions: [flat("GREEN", 2)] },
    { kind: "verify", sessions: [flat("VERIFY", 1, { acsMet: 4 })] },
  ]);
  await mergedPlan(b, a.planId, "a0a0a01", 0);
  const bee = await workedPlan(b, "CR-B", [
    { kind: "red-green", sessions: [flat("GREEN", 1)] },
    { kind: "verify", sessions: [flat("VERIFY", 1, { acsMet: 2 })] },
    { kind: "fix", sessions: [flat("FIX", 1)] },
  ]);
  await mergedPlan(b, bee.planId, "b0b0b01", 0);
  await spentSession(b, { cr: "CR-C" }, flat("GREEN", 3));
  await voided(b, "CR-V");
  await superseded(b, "CR-S", "CR-C");

  await event(b, "ruling", "CR-A");
  await event(b, "ruling", "CR-A");
  await event(b, "ruling", "CR-B");
  await event(b, "routing", "CR-B");
  await event(b, "ruling", "CR-OUT");
  await event(b, "ruling");
  return b;
}

describe("a release's indices, from its records", () => {
  test("release 9.1.0 holds CR-A, CR-B and CR-C, the voided and the superseded CR left out, and two of them merged", async () => {
    const read = await activity(await scrumBoard(), "release=9.1.0");
    expect(read.scope).toEqual({ release: "9.1.0" });
    expect([...read.crs].sort()).toEqual(["CR-A", "CR-B", "CR-C"]);
    expect([...read.merged].sort()).toEqual(["CR-A", "CR-B"]);
  });

  test("ACs delivered: 6 met of 7 approved, over the 2 merged CRs; CR-C, planned, counts towards none of it", async () => {
    const read = await activity(await scrumBoard(), "release=9.1.0");
    expect(indexOf(read, "acsDelivered")).toMatchObject({ met: 6, approved: 7, restsOn: 2, of: 2, leftOut: [] });
  });

  test("first-pass yield: 1 of the 2 merged CRs, CR-B's worked fix cycle costing it its first pass", async () => {
    const read = await activity(await scrumBoard(), "release=9.1.0");
    expect(indexOf(read, "firstPassYield")).toMatchObject({ firstPass: 1, restsOn: 2, of: 2, leftOut: [] });
  });

  test("repair rate: CR-A, corrected by CR-OUT of another release, is 1 repaired of the 3 CRs", async () => {
    const read = await activity(await scrumBoard(), "release=9.1.0");
    expect(indexOf(read, "repairRate")).toMatchObject({ repaired: 1, restsOn: 3, of: 3 });
  });

  test("work by goal: 2 CRs serve G-honest and 1 declares none; the voided and superseded CRs' goals are not counted", async () => {
    const read = await activity(await scrumBoard(), "release=9.1.0");
    expect(indexOf(read, "workByGoal")).toMatchObject({ byGoal: { "G-honest": 2 }, noGoal: 1, restsOn: 3, of: 3 });
  });

  test("events per CR: the scope's CRs' events counted by their reported type, another CR's and the project's left out", async () => {
    const read = await activity(await scrumBoard(), "release=9.1.0");
    const events = indexOf(read, "eventsPerCr");
    expect(events.byType).toEqual({ ruling: 3, routing: 1 });
    expect(events.restsOn).toBe(3);
    expect(events.of).toBe(3);
    const perCr = events.perCr as Record<string, number>;
    expect(Object.keys(perCr).sort()).toEqual(["routing", "ruling"]);
    expect(perCr.ruling).toBeCloseTo(1, 9);
    expect(perCr.routing).toBeCloseTo(1 / 3, 9);
  });

  test("points against ACs, CR by CR: CR-C, with points and no ACs, is shown and rests on nothing", async () => {
    const read = await activity(await scrumBoard(), "release=9.1.0");
    const index = indexOf(read, "pointsAgainstAcs");
    type Row = { cr: string; points?: number; acs?: number };
    const rows = [...(index.rows as Row[])].sort((x, y) => x.cr.localeCompare(y.cr));
    expect(rows).toEqual([
      { cr: "CR-A", points: 3, acs: 4 },
      { cr: "CR-B", points: 2, acs: 3 },
      { cr: "CR-C", points: 5 },
    ]);
    expect(index.restsOn).toBe(2);
    expect(index.of).toBe(3);
  });

  test("the scope's spend holds every session of its CRs, CR-C's included, split into build, check, rework and outside", async () => {
    const read = await activity(await scrumBoard(), "release=9.1.0");
    expect(read.spend).toMatchObject({ sessions: 6, tokens: 9 * M, costs: [billed(9)], unpriced: 0 });
    expect(read.spend.parts.build).toMatchObject({ sessions: 2, tokens: 3 * M, costs: [billed(3)], unpriced: 0 });
    expect(read.spend.parts.check).toMatchObject({ sessions: 2, tokens: 2 * M, costs: [billed(2)], unpriced: 0 });
    expect(read.spend.parts.rework).toMatchObject({ sessions: 1, tokens: 1 * M, costs: [billed(1)], unpriced: 0 });
    expect(read.spend.parts.outside).toMatchObject({ sessions: 1, tokens: 3 * M, costs: [billed(3)], unpriced: 0 });
  });

  test("spend per accepted AC: the merged CRs' $6 and 6M tokens over their 6 met ACs, by part, and $6 over their 5 points", async () => {
    const read = await activity(await scrumBoard(), "release=9.1.0");
    const index = indexOf(read, "spendPerAcceptedAc");
    expect(index).toMatchObject({
      acceptedAcs: 6,
      costsPerAc: [billed(1)],
      costsPerPoint: [billed(6 / 5)],
      restsOn: 2,
      of: 2,
      leftOut: [],
    });
    expect(index.tokensPerAc).toBeCloseTo(M, 6);
    const parts = index.parts as Record<string, { tokensPerAc?: number; costsPerAc: unknown }>;
    expect(parts.build?.costsPerAc).toEqual([billed(0.5)]);
    expect(parts.build?.tokensPerAc).toBeCloseTo(M / 2, 6);
    expect(parts.check?.costsPerAc).toEqual([billed(2 / 6)]);
    expect(parts.check?.tokensPerAc).toBeCloseTo((2 * M) / 6, 6);
    expect(parts.rework?.costsPerAc).toEqual([billed(1 / 6)]);
    expect(parts.rework?.tokensPerAc).toBeCloseTo(M / 6, 6);
  });
});

describe("spend per accepted AC, outside any cycle and over no accepted AC", () => {
  /**
   * CR-X, 2 points and 4 ACs, merged with 4 met: build $2 (2M), check $1
   * (1M), and $1 (1M) on the CR outside any cycle.
   */
  async function outsideBoard(): Promise<Board> {
    const b = await activityBoard("activity-outside", ["9.1.0"]);
    await planned(b, "CR-X", { release: "9.1.0", wave: "1", points: 2, acs: 4 });
    const plan = await workedPlan(b, "CR-X", [
      { kind: "red-green", sessions: [flat("GREEN", 2)] },
      { kind: "verify", sessions: [flat("VERIFY", 1, { acsMet: 4 })] },
    ]);
    await spentSession(b, { cr: "CR-X" }, flat("GREEN", 1));
    await mergedPlan(b, plan.planId, "c0c0c01", 0);
    return b;
  }

  test("work outside any cycle has its part per accepted AC beside build and check: $1 and 1M over 4 ACs", async () => {
    const read = await activity(await outsideBoard(), "cr=CR-X");
    expect(read.spend.parts.outside).toMatchObject({ sessions: 1, tokens: M, costs: [billed(1)], unpriced: 0 });
    const index = indexOf(read, "spendPerAcceptedAc");
    expect(index).toMatchObject({ acceptedAcs: 4, costsPerAc: [billed(1)], costsPerPoint: [billed(2)], restsOn: 1, of: 1 });
    expect(index.tokensPerAc).toBeCloseTo(M, 6);
    const parts = index.parts as Record<string, { tokensPerAc?: number; costsPerAc: unknown }>;
    expect(parts.outside?.costsPerAc).toEqual([billed(0.25)]);
    expect(parts.outside?.tokensPerAc).toBeCloseTo(M / 4, 6);
    expect(parts.build?.costsPerAc).toEqual([billed(0.5)]);
    expect(parts.check?.costsPerAc).toEqual([billed(0.25)]);
  });

  /** CR-Z, 3 points and 2 ACs, merged with 0 met: build $2 (2M), check $1 (1M). */
  async function noneAcceptedBoard(): Promise<Board> {
    const b = await activityBoard("activity-none-accepted", ["9.1.0"]);
    await planned(b, "CR-Z", { release: "9.1.0", wave: "1", points: 3, acs: 2 });
    const plan = await workedPlan(b, "CR-Z", [
      { kind: "red-green", sessions: [flat("GREEN", 2)] },
      { kind: "verify", sessions: [flat("VERIFY", 1, { acsMet: 0 })] },
    ]);
    await mergedPlan(b, plan.planId, "d0d0d01", 0);
    return b;
  }

  test("no AC accepted: 0 met leaves every figure per accepted AC unknown, never infinite or 0, while cost per point still reads", async () => {
    const read = await activity(await noneAcceptedBoard(), "cr=CR-Z");
    expect(indexOf(read, "acsDelivered")).toMatchObject({ met: 0, approved: 2 });
    const index = indexOf(read, "spendPerAcceptedAc");
    expect(index.acceptedAcs).toBe(0);
    expect(index.costsPerAc).toEqual([]);
    expect(index).not.toHaveProperty("tokensPerAc");
    expect(index.costsPerPoint).toEqual([billed(1)]);
    const parts = index.parts as Record<string, Record<string, unknown>>;
    for (const part of ["build", "check", "rework", "outside"]) {
      expect({ part, costsPerAc: parts[part]?.costsPerAc }).toEqual({ part, costsPerAc: [] });
      expect(parts[part], part).not.toHaveProperty("tokensPerAc");
    }
    expect(read.spend).toMatchObject({ sessions: 2, tokens: 3 * M, costs: [billed(3)], unpriced: 0 });
  });

  test("no AC accepted: each group's figures per accepted AC are unknown too", async () => {
    const read = await activity(await noneAcceptedBoard(), "cr=CR-Z&by=role");
    const groups = new Map((read.groups ?? []).map((group) => [group.key, group]));
    expect([...groups.keys()].sort()).toEqual(["GREEN", "VERIFY"]);
    for (const [key, group] of groups) {
      expect({ key, costsPerAc: group.costsPerAc }).toEqual({ key, costsPerAc: [] });
      expect(group, String(key)).not.toHaveProperty("tokensPerAc");
    }
    expect(groups.get("GREEN")).toMatchObject({ sessions: 1, tokens: 2 * M, costs: [billed(2)] });
  });
});

describe("a wave's and a CR's indices", () => {
  test("wave 1 of release 9.1.0 holds CR-A and CR-B alone, and its spend is theirs, with nothing outside a cycle", async () => {
    const read = await activity(await scrumBoard(), "release=9.1.0&wave=1");
    expect(read.scope).toEqual({ release: "9.1.0", wave: "1" });
    expect([...read.crs].sort()).toEqual(["CR-A", "CR-B"]);
    expect(indexOf(read, "acsDelivered")).toMatchObject({ met: 6, approved: 7, restsOn: 2, of: 2 });
    expect(indexOf(read, "workByGoal")).toMatchObject({ byGoal: { "G-honest": 2 }, noGoal: 0, restsOn: 2, of: 2 });
    expect(read.spend).toMatchObject({ sessions: 5, tokens: 6 * M, costs: [billed(6)], unpriced: 0 });
    expect(read.spend.parts.outside).toMatchObject({ sessions: 0, costs: [], unpriced: 0 });
    expect(read.spend.parts.outside).not.toHaveProperty("tokens");
  });

  test("wave 1 of release 9.2.0 is another wave: CR-OUT alone, no merged CR, and its ACs delivered unknown", async () => {
    const read = await activity(await scrumBoard(), "release=9.2.0&wave=1");
    expect(read.crs).toEqual(["CR-OUT"]);
    expect(read.merged).toEqual([]);
    const acs = indexOf(read, "acsDelivered");
    expect(acs).toMatchObject({ restsOn: 0, of: 0 });
    expect(acs).not.toHaveProperty("met");
    expect(acs).not.toHaveProperty("approved");
    expect(indexOf(read, "repairRate")).toMatchObject({ repaired: 0, restsOn: 1, of: 1 });
    expect(indexOf(read, "workByGoal")).toMatchObject({ byGoal: { "G-repair": 1 }, noGoal: 0 });
  });

  test("CR-A on its own: 4 of 4 ACs, a first pass, repaired by a CR outside its scope, 2 rulings and $3 over its 4 ACs", async () => {
    const read = await activity(await scrumBoard(), "cr=CR-A");
    expect(read.scope).toEqual({ cr: "CR-A" });
    expect(read.crs).toEqual(["CR-A"]);
    expect(read.merged).toEqual(["CR-A"]);
    expect(indexOf(read, "acsDelivered")).toMatchObject({ met: 4, approved: 4, restsOn: 1, of: 1 });
    expect(indexOf(read, "firstPassYield")).toMatchObject({ firstPass: 1, restsOn: 1, of: 1 });
    expect(indexOf(read, "repairRate")).toMatchObject({ repaired: 1, restsOn: 1, of: 1 });
    expect(indexOf(read, "eventsPerCr").byType).toEqual({ ruling: 2 });
    expect(read.spend).toMatchObject({ sessions: 2, tokens: 3 * M, costs: [billed(3)] });
    expect(indexOf(read, "spendPerAcceptedAc")).toMatchObject({ acceptedAcs: 4, costsPerAc: [billed(0.75)], costsPerPoint: [billed(1)] });
  });

  test("a shipped release still answers its indices from its records", async () => {
    const b = await activityBoard("activity-shipped", ["9.1.0"]);
    await planned(b, "CR-M1", { release: "9.1.0", wave: "1", points: 2, acs: 2 });
    const m1 = await workedPlan(b, "CR-M1", [
      { kind: "red-green", sessions: [flat("GREEN", 1)] },
      { kind: "verify", sessions: [flat("VERIFY", 1, { acsMet: 2 })] },
    ]);
    await mergedPlan(b, m1.planId, "c0c0c01", 0);
    shipRelease(b.h, b.key, "9.1.0", "c0c0c01", T0 + 60_000);

    const read = await activity(b, "release=9.1.0");
    expect(read.crs).toEqual(["CR-M1"]);
    expect(indexOf(read, "acsDelivered")).toMatchObject({ met: 2, approved: 2, restsOn: 1, of: 1 });
    expect(indexOf(read, "firstPassYield")).toMatchObject({ firstPass: 1, restsOn: 1, of: 1 });
    expect(read.spend).toMatchObject({ sessions: 2, costs: [billed(2)] });
  });
});

describe("an unknown input leaves its index unknown, and says which CR is left out", () => {
  /**
   * Release 9.3.0, every CR but N4 merged:
   *   N1  no ACs approved, no ACs met, its late edits never reported; $1 build.
   *   N2  3 ACs approved, no VERIFY count; no late edit; $1 build.
   *   N3  2 ACs approved and 2 met; 1 late edit; $1 build, $1 check.
   *   N5  3 ACs approved; its aborted plan's VERIFY met 3, its merged re-filed
   *       plan has no count; no late edit; no fix cycle.
   *   N4  planned, 5 ACs approved, $4 outside any cycle.
   */
  async function unknownsBoard(): Promise<Board> {
    const b = await activityBoard("activity-unknowns", ["9.3.0"]);
    await planned(b, "CR-N1", { release: "9.3.0", wave: "1", points: 1 });
    await planned(b, "CR-N2", { release: "9.3.0", wave: "1", points: 1, acs: 3 });
    await planned(b, "CR-N3", { release: "9.3.0", wave: "1", points: 1, acs: 2 });
    await planned(b, "CR-N4", { release: "9.3.0", wave: "1", points: 2, acs: 5 });
    await planned(b, "CR-N5", { release: "9.3.0", wave: "1", points: 1, acs: 3 });
    const n1 = await workedPlan(b, "CR-N1", [{ kind: "red-green", sessions: [flat("GREEN", 1)] }]);
    await mergedPlan(b, n1.planId, "d0d0d01");
    const n2 = await workedPlan(b, "CR-N2", [{ kind: "red-green", sessions: [flat("GREEN", 1)] }]);
    await mergedPlan(b, n2.planId, "d0d0d02", 0);
    const n3 = await workedPlan(b, "CR-N3", [
      { kind: "red-green", sessions: [flat("GREEN", 1)] },
      { kind: "verify", sessions: [flat("VERIFY", 1, { acsMet: 2 })] },
    ]);
    await mergedPlan(b, n3.planId, "d0d0d03", 1);
    const n5first = await workedPlan(b, "CR-N5", [{ kind: "verify", sessions: [flat("VERIFY", 1, { acsMet: 3 })] }]);
    abortPlan(b.h, b.key, n5first.planId);
    const n5 = await workedPlan(b, "CR-N5", [{ kind: "red-green" }]);
    await mergedPlan(b, n5.planId, "d0d0d05", 0);
    await spentSession(b, { cr: "CR-N4" }, flat("GREEN", 4));
    return b;
  }

  test("ACs delivered rests on CR-N3 alone, naming the three merged CRs it can't answer for; CR-N4, planned, is no input", async () => {
    const read = await activity(await unknownsBoard(), "release=9.3.0");
    const acs = indexOf(read, "acsDelivered");
    expect(acs).toMatchObject({ met: 2, approved: 2, restsOn: 1, of: 4 });
    expect([...(acs.leftOut as string[])].sort()).toEqual(["CR-N1", "CR-N2", "CR-N5"]);
  });

  test("first-pass yield leaves out CR-N1, whose late edits nobody reported; CR-N5's aborted plan had no fix cycle", async () => {
    const read = await activity(await unknownsBoard(), "release=9.3.0");
    expect(indexOf(read, "firstPassYield")).toMatchObject({ firstPass: 2, restsOn: 3, of: 4, leftOut: ["CR-N1"] });
  });

  test("spend per accepted AC rests on CR-N3 alone: its $2 over its 2 met ACs, CR-N4's $4 in the scope's spend and not in the rate", async () => {
    const read = await activity(await unknownsBoard(), "release=9.3.0");
    const index = indexOf(read, "spendPerAcceptedAc");
    expect(index).toMatchObject({ acceptedAcs: 2, costsPerAc: [billed(1)], restsOn: 1, of: 4 });
    expect([...(index.leftOut as string[])].sort()).toEqual(["CR-N1", "CR-N2", "CR-N5"]);
    expect(read.spend).toMatchObject({ sessions: 6, tokens: 9 * M, costs: [billed(9)], unpriced: 0 });
  });

  test("a merged CR with no ACs, no edits reported and no session reads every such index unknown, never 0 of 0 or $0", async () => {
    const b = await activityBoard("activity-all-unknown", ["9.4.0"]);
    await planned(b, "CR-Z", { release: "9.4.0", wave: "1" });
    const z = await workedPlan(b, "CR-Z", [{ kind: "red-green" }]);
    await mergedPlan(b, z.planId, "e0e0e01");

    const read = await activity(b, "release=9.4.0");
    expect(read.merged).toEqual(["CR-Z"]);
    const acs = indexOf(read, "acsDelivered");
    expect(acs).toMatchObject({ restsOn: 0, of: 1, leftOut: ["CR-Z"] });
    expect(acs).not.toHaveProperty("met");
    expect(acs).not.toHaveProperty("approved");
    const firstPass = indexOf(read, "firstPassYield");
    expect(firstPass).toMatchObject({ restsOn: 0, of: 1, leftOut: ["CR-Z"] });
    expect(firstPass).not.toHaveProperty("firstPass");
    const perAc = indexOf(read, "spendPerAcceptedAc");
    expect(perAc).toMatchObject({ costsPerAc: [], costsPerPoint: [], restsOn: 0, of: 1, leftOut: ["CR-Z"] });
    expect(perAc).not.toHaveProperty("acceptedAcs");
    expect(perAc).not.toHaveProperty("tokensPerAc");
    expect(read.spend).toMatchObject({ sessions: 0, costs: [], unpriced: 0 });
    expect(read.spend).not.toHaveProperty("tokens");
    expect(indexOf(read, "workByGoal")).toMatchObject({ byGoal: {}, noGoal: 1, restsOn: 1, of: 1 });
  });

  test("a fix cycle worked on an aborted plan costs the first pass; one skipped does not", async () => {
    const b = await activityBoard("activity-fix-cycles", ["9.5.0"]);
    for (const cr of ["CR-AB", "CR-SK", "CR-ED"]) await planned(b, cr, { release: "9.5.0", wave: "1" });
    const first = await workedPlan(b, "CR-AB", [
      { kind: "red-green", sessions: [flat("GREEN", 1)] },
      { kind: "fix", sessions: [flat("FIX", 1)] },
    ]);
    abortPlan(b.h, b.key, first.planId);
    const refiled = await workedPlan(b, "CR-AB", [{ kind: "red-green" }]);
    await mergedPlan(b, refiled.planId, "f0f0f01", 0);
    const sk = await workedPlan(b, "CR-SK", [
      { kind: "red-green", sessions: [flat("GREEN", 1)] },
      { kind: "fix", skip: true },
    ]);
    await mergedPlan(b, sk.planId, "f0f0f02", 0);
    const ed = await workedPlan(b, "CR-ED", [{ kind: "red-green" }]);
    await mergedPlan(b, ed.planId, "f0f0f03", 2);

    expect(indexOf(await activity(b, "release=9.5.0"), "firstPassYield")).toMatchObject({
      firstPass: 1,
      restsOn: 3,
      of: 3,
      leftOut: [],
    });
    expect(indexOf(await activity(b, "cr=CR-SK"), "firstPassYield")).toMatchObject({ firstPass: 1, restsOn: 1 });
    expect(indexOf(await activity(b, "cr=CR-AB"), "firstPassYield")).toMatchObject({ firstPass: 0, restsOn: 1 });
  });
});

describe("spend per accepted AC says its unpriced sessions, and a part with no work reads none", () => {
  /**
   * CR-K, 3 points and 2 ACs, merged with 2 met:
   *   build    GREEN $2 (2M), and a RED that reported nothing: unpriced;
   *   check    VERIFY $1 (1M);
   *   rework   none: no fix cycle;
   *   outside  a session on the CR that reported nothing: unpriced, no tokens.
   */
  async function unpricedBoard(): Promise<Board> {
    const b = await activityBoard("activity-unpriced", ["9.7.0"]);
    await planned(b, "CR-K", { release: "9.7.0", wave: "1", points: 3, acs: 2 });
    const plan = await workedPlan(b, "CR-K", [
      { kind: "red-green", sessions: [flat("GREEN", 2), { role: "RED", provider: "acme", model: "flat" }] },
      { kind: "verify", sessions: [flat("VERIFY", 1, { acsMet: 2 })] },
    ]);
    await spentSession(b, { cr: "CR-K" }, { role: "GREEN" });
    await mergedPlan(b, plan.planId, "a1a1a01", 0);
    return b;
  }

  type Part = { tokensPerAc?: number; costsPerAc: unknown; unpriced?: number };

  test("the cost per accepted AC says 2 of its sessions are unpriced, and each part says its own: build 1, check 0, outside 1", async () => {
    const read = await activity(await unpricedBoard(), "cr=CR-K");
    expect(read.spend).toMatchObject({ sessions: 4, tokens: 3 * M, costs: [billed(3)], unpriced: 2 });
    const index = indexOf(read, "spendPerAcceptedAc");
    expect(index).toMatchObject({ acceptedAcs: 2, costsPerAc: [billed(1.5)], restsOn: 1, of: 1 });
    expect(index.unpriced, "the cost per accepted AC rests on 2 unpriced sessions").toBe(2);
    const parts = index.parts as Record<string, Part>;
    expect({ build: parts.build?.unpriced, check: parts.check?.unpriced, rework: parts.rework?.unpriced, outside: parts.outside?.unpriced }).toEqual({
      build: 1,
      check: 0,
      rework: 0,
      outside: 1,
    });
    expect(parts.build?.costsPerAc).toEqual([billed(1)]);
    expect(parts.check?.costsPerAc).toEqual([billed(0.5)]);
  });

  test("a part with no session is none: rework reads 0 tokens and no cost per AC, not unknown", async () => {
    const read = await activity(await unpricedBoard(), "cr=CR-K");
    const parts = indexOf(read, "spendPerAcceptedAc").parts as Record<string, Part>;
    expect(read.spend.parts.rework).toMatchObject({ sessions: 0 });
    expect(parts.rework).toEqual({ tokensPerAc: 0, costsPerAc: [], unpriced: 0 });
  });

  test("a part whose only session reported neither tokens nor a cost still reads unknown: outside has no tokens per AC", async () => {
    const read = await activity(await unpricedBoard(), "cr=CR-K");
    const parts = indexOf(read, "spendPerAcceptedAc").parts as Record<string, Part>;
    expect(read.spend.parts.outside).toMatchObject({ sessions: 1, costs: [], unpriced: 1 });
    expect(parts.outside).toMatchObject({ costsPerAc: [], unpriced: 1 });
    expect(parts.outside).not.toHaveProperty("tokensPerAc");
  });

  test("release 9.1.0: nothing unpriced under the merged CRs' rate, and CR-C's work outside a cycle, unmerged, leaves their outside part none", async () => {
    const read = await activity(await scrumBoard(), "release=9.1.0");
    expect(read.spend.parts.outside).toMatchObject({ sessions: 1, tokens: 3 * M, costs: [billed(3)] });
    const index = indexOf(read, "spendPerAcceptedAc");
    expect(index.unpriced).toBe(0);
    const parts = index.parts as Record<string, Part>;
    expect(parts.outside).toEqual({ tokensPerAc: 0, costsPerAc: [], unpriced: 0 });
    expect({ build: parts.build?.unpriced, check: parts.check?.unpriced, rework: parts.rework?.unpriced }).toEqual({
      build: 0,
      check: 0,
      rework: 0,
    });
  });
});

describe("a count over no CR is left out: unknown, never 0", () => {
  test("a voided CR's scope holds no CR: its repairs, events and goals are left out, each resting on 0 of 0", async () => {
    const read = await activity(await scrumBoard(), "cr=CR-V");
    expect(read.crs).toEqual([]);
    const repair = indexOf(read, "repairRate");
    expect(repair).toMatchObject({ restsOn: 0, of: 0 });
    expect(repair).not.toHaveProperty("repaired");
    const events = indexOf(read, "eventsPerCr");
    expect(events).toMatchObject({ restsOn: 0, of: 0 });
    expect(events).not.toHaveProperty("byType");
    const goals = indexOf(read, "workByGoal");
    expect(goals).toMatchObject({ restsOn: 0, of: 0 });
    expect(goals).not.toHaveProperty("noGoal");
  });

  test("a wave whose every CR is voided holds no CR: its events, though reported on them, and its goals are left out", async () => {
    const b = await activityBoard("activity-dead-wave", ["9.8.0"]);
    await planned(b, "CR-D1", { release: "9.8.0", wave: "3", points: 2, goal: "G-gone" });
    await planned(b, "CR-D2", { release: "9.8.0", wave: "3", points: 1 });
    await event(b, "ruling", "CR-D1");
    await voided(b, "CR-D1");
    await voided(b, "CR-D2");

    const read = await activity(b, "release=9.8.0&wave=3");
    expect(read.crs).toEqual([]);
    for (const name of ["repairRate", "eventsPerCr", "workByGoal"]) {
      expect({ name, ...indexOf(read, name) }).toMatchObject({ name, restsOn: 0, of: 0 });
    }
    expect(indexOf(read, "repairRate")).not.toHaveProperty("repaired");
    expect(indexOf(read, "eventsPerCr")).not.toHaveProperty("byType");
    expect(indexOf(read, "workByGoal")).not.toHaveProperty("noGoal");
  });
});

describe("cost per point names the CRs it leaves out for want of points", () => {
  /** CR-P1, 5 points, and CR-P2, no points, both merged with 2 of 2 ACs met: $3 and $2. */
  async function pointlessBoard(): Promise<Board> {
    const b = await activityBoard("activity-points-left-out", ["9.9.0"]);
    await planned(b, "CR-P1", { release: "9.9.0", wave: "1", points: 5, acs: 2 });
    await planned(b, "CR-P2", { release: "9.9.0", wave: "1", acs: 2 });
    for (const [cr, green, commit] of [
      ["CR-P1", 2, "b1b1b01"],
      ["CR-P2", 1, "b1b1b02"],
    ] as const) {
      const plan = await workedPlan(b, cr, [
        { kind: "red-green", sessions: [flat("GREEN", green)] },
        { kind: "verify", sessions: [flat("VERIFY", 1, { acsMet: 2 })] },
      ]);
      await mergedPlan(b, plan.planId, commit, 0);
    }
    return b;
  }

  test("CR-P2, merged with no points, is named as left out of cost per point, while cost per AC rests on both", async () => {
    const index = indexOf(await activity(await pointlessBoard(), "release=9.9.0"), "spendPerAcceptedAc");
    expect(index).toMatchObject({ acceptedAcs: 4, costsPerAc: [billed(1.25)], restsOn: 2, of: 2, leftOut: [] });
    expect(index.pointsLeftOut, "the CRs cost per point leaves out for want of points").toEqual(["CR-P2"]);
  });

  test("with every CR it rests on pointed, cost per point leaves none out", async () => {
    const index = indexOf(await activity(await scrumBoard(), "release=9.1.0"), "spendPerAcceptedAc");
    expect(index.costsPerPoint).toEqual([billed(6 / 5)]);
    expect(index.pointsLeftOut).toEqual([]);
  });
});

describe("one scope at a time, named in full", () => {
  test("a wave without its release is refused 400: a wave's name says no release's", async () => {
    const answer = await activityRaw(await scrumBoard(), "wave=1");
    expect(answer.status).toBe(400);
    expect(answer.body.ok).toBe(false);
    expect(String(answer.body.error)).toContain("release");
  });

  test("no scope, two scopes, or a grouping none of the four names is refused 400", async () => {
    const b = await scrumBoard();
    for (const query of ["", "cr=CR-A&release=9.1.0", "cr=CR-A&wave=1", "release=9.1.0&by=effort"]) {
      const answer = await activityRaw(b, query);
      expect({ query, status: answer.status, ok: answer.body.ok }).toEqual({ query, status: 400, ok: false });
    }
    expect(String((await activityRaw(b, "release=9.1.0&by=effort")).body.error)).toContain("by");
  });

  test("a CR the queue doesn't hold, and a release or wave no CR was planned into, answer 404 naming it", async () => {
    const b = await scrumBoard();
    const cr = await activityRaw(b, "cr=CR-NOPE");
    expect(cr.status).toBe(404);
    expect(String(cr.body.error)).toContain("CR-NOPE");
    const release = await activityRaw(b, "release=7.7.7");
    expect(release.status).toBe(404);
    expect(String(release.body.error)).toContain("7.7.7");
    const wave = await activityRaw(b, "release=9.1.0&wave=99");
    expect(wave.status).toBe(404);
    expect(String(wave.body.error)).toContain("99");
  });
});

describe("points-based reads read as they did", () => {
  /** Two CRs of points merged a day apart; with `facts`, sessions, events and the indices read beside them. */
  async function pointsReads(facts: boolean): Promise<string> {
    const b = await activityBoard("activity-points", ["9.6.0"]);
    await planned(b, "CR-P1", { release: "9.6.0", wave: "1", points: 5 });
    await planned(b, "CR-P2", { release: "9.6.0", wave: "1", points: 3 });
    const p1 = await workedPlan(b, "CR-P1", [
      { kind: "red-green", sessions: facts ? [flat("GREEN", 2, { costUsd: 7 })] : [] },
      { kind: "verify", sessions: facts ? [flat("VERIFY", 1, { acsMet: 4 })] : [] },
    ]);
    await mergedPlan(b, p1.planId, "a1a1a01", 0);
    if (facts) {
      await event(b, "ruling", "CR-P1");
      await spentSession(b, { cr: "CR-P2" }, flat("GREEN", 3, { billing: "plan" }));
      // Reading the indices is a read: it moves no points read, whatever it answers.
      await activityRaw(b, "release=9.6.0");
      await activityRaw(b, "cr=CR-P1");
    }
    setSystemTime(new Date(T0 + 24 * 3_600_000));
    const answers: unknown[] = [];
    for (const path of [
      `/api/v2/projects/${b.key}/analytics/velocity?release=9.6.0`,
      `/api/v2/projects/${b.key}/analytics/velocity`,
      `/api/v2/projects/${b.key}/analytics/burndown?release=9.6.0`,
      `/api/v2/projects/${b.key}/analytics/forecast?release=9.6.0&seed=7`,
    ]) {
      const answer = await get(b.h, path);
      expect({ path, status: answer.status }).toEqual({ path, status: 200 });
      answers.push(answer.body);
    }
    stopActivityBoards();
    return JSON.stringify(answers).replaceAll(b.key, "<project>");
  }

  test("velocity, burndown and forecast answer byte for byte the same with sessions, events and the indices read as without", async () => {
    const without = await pointsReads(false);
    const withFacts = await pointsReads(true);
    expect(withFacts).toBe(without);
  });
});
