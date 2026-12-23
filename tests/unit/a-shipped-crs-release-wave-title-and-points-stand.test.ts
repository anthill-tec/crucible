// A CR its shipped release holds takes a goal, corrections and ACs, and
// nothing else: its release, wave, title and points stand as they shipped.
//
// - `cr-plan` on such a CR that would change its release, wave, title or
//   points is refused, naming what it would change, and nothing in the call is
//   written, a declaration riding the same call included. The burndown,
//   velocity, the history row, the queue entry and the declaration journal
//   read as they did before it.
// - Giving those with the values held is accepted, and only the declarations
//   change.
// - A CR left unmerged in a shipped release is not held by it, and can still
//   be moved to a live release.
// - Such a CR, filed, is declared on by its name alone: it takes a goal,
//   corrections and ACs, and a withdrawal of each, journalled, its release,
//   wave, title and points as held; points by its name alone are refused, as
//   for any CR of a shipped release. The burndown and velocity never move,
//   and the history moves only by the facts it carries for the CR. Moved to a
//   live release, it takes points by its name; the full form naming the
//   shipped release for it answers as before.
// - The bulk queue post and the plan-file route answer for a shipped release's
//   CR as they always have: its release holds no live proposal, so the label
//   is refused there, and a release-less row the live queue no longer holds is
//   refused for its missing release.
//
// The routes are driven in process; plans, merges and ships are set up through
// the store, as the analytics and history tests set them up. The clock is
// fixed at every step.
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import {
  ORCH,
  RELEASE,
  bootBoard,
  declareByName,
  get,
  journalFor,
  mergeCr,
  planCr,
  post,
  queueEntries,
  queueEntry,
  seedProject,
  shipRelease,
  stopAll,
  type Answer,
} from "../helpers/cr-declaration-board.ts";

afterEach(stopAll);

/** A live release proposed beside the one that ships. */
const NEXT = "9.2.0";

const PLANNED_AT = Date.parse("2026-09-01T09:00:00.000Z");
const MERGED_AT = Date.parse("2026-09-03T09:00:00.000Z");
const SHIPPED_AT = Date.parse("2026-09-05T09:00:00.000Z");
const AFTER_SHIP = Date.parse("2026-09-07T09:00:00.000Z");
const READ_AT = Date.parse("2026-09-08T09:00:00.000Z");

/** `roadmapHints.unproposedRelease` (src/hints.ts), the refusal's help. */
function unproposedHelp(release: string): string[] {
  return [
    `release-propose --label ${release} — the super container must exist before a CR can target it`,
    `GET /api/v2/projects/<key>/release-proposals — the live proposals a CR can be planned into`,
    `a release that has already SHIPPED is settled history and is no longer a plannable target for ${release}`,
  ];
}

/** `roadmapHints.missingRelease` (src/hints.ts). */
const MISSING_RELEASE_HELP = [
  `GET /api/v2/projects/<key>/release-proposals — the live proposals a CR can be planned into`,
  `cr-plan --cr <cr> --release <v> --wave <n> --title <brief> — every CR names the release it targets`,
  `release-propose --label <v> — propose the super container first when none of the live ones is the target`,
];

/**
 * A board whose release `RELEASE` shipped holding CR-SH-A (3 points, merged);
 * CR-SH-B (2 points) was planned into it and never merged. `NEXT` is live.
 */
async function shippedBoard(name: string) {
  setSystemTime(new Date(PLANNED_AT));
  const board = bootBoard();
  const key = await seedProject(board, name, [RELEASE, NEXT]);
  await planCr(board, key, "CR-SH-A", { points: 3 });
  await planCr(board, key, "CR-SH-B", { points: 2 });
  setSystemTime(new Date(MERGED_AT));
  mergeCr(board, key, "CR-SH-A", "5ea0001");
  shipRelease(board, key, RELEASE, "5ea0001", SHIPPED_AT);
  setSystemTime(new Date(AFTER_SHIP));
  return { board, key };
}

/**
 * Everything a refused call must leave as it was, read at a fixed instant:
 * the shipped release's burndown and velocity, the project's velocity (the
 * first three), the history, the queue, and the CR's journal rows.
 */
async function everyRead(board: ReturnType<typeof bootBoard>, key: string, cr: string): Promise<string> {
  const reads: unknown[] = [];
  setSystemTime(new Date(READ_AT));
  for (const path of [
    `/api/v2/projects/${key}/analytics/burndown?release=${RELEASE}`,
    `/api/v2/projects/${key}/analytics/velocity?release=${RELEASE}`,
    `/api/v2/projects/${key}/analytics/velocity`,
    `/api/v2/projects/${key}/history`,
  ]) {
    const answer = await get(board, path);
    expect({ path, status: answer.status }).toEqual({ path, status: 200 });
    reads.push(answer.body);
  }
  reads.push(await queueEntries(board, key));
  reads.push(journalFor(board, key, cr));
  setSystemTime(new Date(AFTER_SHIP));
  return JSON.stringify(reads);
}

/** A refusal: a client error, `ok: false`, its error naming each of `named`. */
function expectRefusedNaming(answer: Answer, named: string[]): void {
  const shape = { status: answer.status, ok: answer.body.ok, error: answer.body.error };
  expect(answer.status >= 400 && answer.status < 500, `a client error: ${JSON.stringify(shape)}`).toBe(true);
  expect(answer.body.ok).toBe(false);
  for (const field of named) {
    expect(String(answer.body.error), `the refusal names ${field}`).toMatch(new RegExp(`\\b${field}\\b`));
  }
}

describe("a shipped release's CR keeps its release, wave, title and points", () => {
  const changes: Array<{ name: string; fields: Record<string, unknown>; named: string[] }> = [
    { name: "its wave", fields: { wave: "7" }, named: ["wave"] },
    { name: "its title", fields: { title: "renamed after the ship" }, named: ["title"] },
    { name: "its points", fields: { points: 13 }, named: ["points"] },
    {
      name: "its wave, title and points, with a goal and ACs in the same call",
      fields: { wave: "7", title: "renamed after the ship", points: 13, goal: "G-late", acs: 4 },
      named: ["wave", "title", "points"],
    },
  ];

  for (const { name, fields, named } of changes) {
    test(`a cr-plan changing ${name} is refused naming it, and every read stays as it was`, async () => {
      const { board, key } = await shippedBoard(`shipped-stands-${named.join("-")}`);
      const before = await everyRead(board, key, "CR-SH-A");

      const refused = await planCr(board, key, "CR-SH-A", fields);

      expectRefusedNaming(refused, named);
      expect(await everyRead(board, key, "CR-SH-A")).toBe(before);
      const entry = await queueEntry(board, key, "CR-SH-A");
      expect({ wave: entry.wave, title: entry.title, points: entry.points, release: entry.release }).toEqual({
        wave: "1",
        title: "story for CR-SH-A",
        points: 3,
        release: RELEASE,
      });
      expect("goal" in entry).toBe(false);
      expect("acs" in entry).toBe(false);
    });
  }

  test("a cr-plan moving it into a live release is refused naming the release, and it stays in the shipped one", async () => {
    const { board, key } = await shippedBoard("shipped-stands-release");
    const before = await everyRead(board, key, "CR-SH-A");

    const refused = await planCr(board, key, "CR-SH-A", { release: NEXT, goal: "G-moved" });

    expectRefusedNaming(refused, ["release"]);
    expect(await everyRead(board, key, "CR-SH-A")).toBe(before);
    const entry = await queueEntry(board, key, "CR-SH-A");
    expect(entry.release).toBe(RELEASE);
    expect("goal" in entry).toBe(false);
  });

  test("a points change given by the CR's name alone is refused naming the points, and nothing is written", async () => {
    const { board, key } = await shippedBoard("shipped-stands-by-name");
    const before = await everyRead(board, key, "CR-SH-A");

    const refused = await declareByName(board, key, "CR-SH-A", { points: 8, acs: 2 });

    expectRefusedNaming(refused, ["points"]);
    expect(await everyRead(board, key, "CR-SH-A")).toBe(before);
    expect("acs" in (await queueEntry(board, key, "CR-SH-A"))).toBe(false);
  });

  test("the values held, given again with a goal, corrections and ACs, are accepted and only the declarations change", async () => {
    const { board, key } = await shippedBoard("shipped-held-values");
    const analyticsBefore = JSON.parse(await everyRead(board, key, "CR-SH-A")).slice(0, 3);

    const accepted = await planCr(board, key, "CR-SH-A", {
      points: 3,
      goal: "G-shipped",
      corrects: ["CR-SH-B"],
      acs: 4,
    });

    expect({ status: accepted.status, error: accepted.body.error }).toEqual({ status: 200, error: undefined });
    const entry = await queueEntry(board, key, "CR-SH-A");
    expect({
      release: entry.release,
      wave: entry.wave,
      title: entry.title,
      points: entry.points,
      goal: entry.goal,
      corrects: entry.corrects,
      acs: entry.acs,
    }).toEqual({
      release: RELEASE,
      wave: "1",
      title: "story for CR-SH-A",
      points: 3,
      goal: "G-shipped",
      corrects: ["CR-SH-B"],
      acs: 4,
    });
    expect(JSON.parse(await everyRead(board, key, "CR-SH-A")).slice(0, 3)).toEqual(analyticsBefore);
  });

  test("a CR left unmerged in a shipped release is not held by it, and moves to a live release", async () => {
    const { board, key } = await shippedBoard("shipped-unmerged-moves");

    const moved = await planCr(board, key, "CR-SH-B", { release: NEXT, wave: "2" });

    expect({ status: moved.status, error: moved.body.error }).toEqual({ status: 200, error: undefined });
    const entry = await queueEntry(board, key, "CR-SH-B");
    expect({ release: entry.release, wave: entry.wave }).toEqual({ release: NEXT, wave: "2" });
  });
});

describe("the bulk queue post and the plan-file route answer for a shipped release's CR as before", () => {
  test("the bulk post naming the shipped release for its CR is refused: the label holds no live proposal", async () => {
    const { board, key } = await shippedBoard("shipped-bulk-label");
    const before = await everyRead(board, key, "CR-SH-A");

    const refused = await post(board, `/api/v2/projects/${key}/queue`, {
      agentId: ORCH,
      entries: [{ cr: "CR-SH-A", release: RELEASE, wave: "1", title: "story for CR-SH-A", dependsOn: [] }],
    });

    expect({ status: refused.status, ok: refused.body.ok, error: refused.body.error }).toEqual({
      status: 404,
      ok: false,
      error: `entry at index 0: release ${RELEASE} has no live proposal — it is not a plannable target`,
    });
    expect(refused.body.help).toEqual(unproposedHelp(RELEASE));
    expect(await everyRead(board, key, "CR-SH-A")).toBe(before);
  });

  test("the bulk post carrying the CR release-less, once the live queue no longer holds it, is refused for its missing release", async () => {
    const { board, key } = await shippedBoard("shipped-bulk-insert");
    const cleared = await post(board, `/api/v2/projects/${key}/queue`, { entries: [] });
    expect(cleared.status).toBe(200);
    expect(await queueEntries(board, key)).toEqual([]);

    const refused = await post(board, `/api/v2/projects/${key}/queue`, {
      entries: [{ cr: "CR-SH-A", wave: "1", title: "story for CR-SH-A", dependsOn: [] }],
    });

    expect({ status: refused.status, ok: refused.body.ok, error: refused.body.error }).toEqual({
      status: 400,
      ok: false,
      error: "entry at index 0 (CR-SH-A): `release` is required — the release this cr targets",
    });
    expect(refused.body.help).toEqual(MISSING_RELEASE_HELP);
    expect(await queueEntries(board, key)).toEqual([]);
  });

  test("a plan filed naming the shipped release for its CR is refused: the label holds no live proposal", async () => {
    const { board, key } = await shippedBoard("shipped-plan-file");
    const plansBefore = board.store.listPlans(key);
    const before = await everyRead(board, key, "CR-SH-A");

    const refused = await post(board, `/api/v2/projects/${key}/plans`, {
      agentId: ORCH,
      cr: "CR-SH-A",
      release: RELEASE,
      wave: "1",
      title: "story for CR-SH-A",
      cycles: [{ label: "red-green" }],
    });

    expect({ status: refused.status, ok: refused.body.ok, error: refused.body.error }).toEqual({
      status: 404,
      ok: false,
      error: `release ${RELEASE} has no live proposal — it is not a plannable target`,
    });
    expect(refused.body.help).toEqual(unproposedHelp(RELEASE));
    expect(board.store.listPlans(key)).toEqual(plansBefore);
    expect(await everyRead(board, key, "CR-SH-A")).toBe(before);
  });
});

/** The history's body with each release row's `crFacts` left out. */
function historyWithoutFacts(history: unknown): unknown {
  const body = history as { releases: Array<Record<string, unknown>> };
  return {
    ...body,
    releases: body.releases.map(({ crFacts: _facts, ...row }) => row),
  };
}

/** The shipped release's row's `crFacts` on the history's body (undefined when absent). */
function shippedRowFacts(history: unknown): unknown {
  const row = (history as { releases: Array<{ labels: string[]; crFacts?: unknown }> }).releases.find((r) =>
    r.labels.includes(RELEASE),
  );
  if (row === undefined) throw new Error(`no history row for ${RELEASE}`);
  return row.crFacts;
}

describe("a CR left unmerged in a shipped release, declared on by its name alone", () => {
  test("takes a goal, corrections and ACs and a withdrawal of each, each journalled, with its release, wave, title and points as held", async () => {
    const { board, key } = await shippedBoard("shipped-unmerged-by-name");
    const before = JSON.parse(await everyRead(board, key, "CR-SH-B")) as unknown[];
    expect(shippedRowFacts(before[3])).toBeUndefined();

    const steps: Array<{ fields: Record<string, unknown>; facts: Record<string, unknown> }> = [
      { fields: { goal: "G-unmerged" }, facts: { goal: "G-unmerged" } },
      { fields: { corrects: ["CR-SH-A"] }, facts: { goal: "G-unmerged", corrects: ["CR-SH-A"] } },
      { fields: { acs: 4 }, facts: { goal: "G-unmerged", corrects: ["CR-SH-A"], acs: 4 } },
      { fields: { goal: null }, facts: { corrects: ["CR-SH-A"], acs: 4 } },
      { fields: { corrects: null }, facts: { acs: 4 } },
      { fields: { acs: null }, facts: {} },
    ];
    let minute = 0;
    for (const { fields, facts } of steps) {
      minute += 1;
      const now = AFTER_SHIP + minute * 60_000;
      setSystemTime(new Date(now));
      const journalBefore = journalFor(board, key, "CR-SH-B");
      const step = JSON.stringify(fields);

      const declared = await declareByName(board, key, "CR-SH-B", fields);

      expect({ step, status: declared.status, error: declared.body.error }).toEqual({ step, status: 200, error: undefined });
      const entry = await queueEntry(board, key, "CR-SH-B");
      const read: Record<string, unknown> = {
        step,
        release: entry.release,
        wave: entry.wave,
        title: entry.title,
        points: entry.points,
        goal: entry.goal,
        corrects: entry.corrects,
        acs: entry.acs,
      };
      expect(read).toEqual({ step, release: RELEASE, wave: "1", title: "story for CR-SH-B", points: 2, ...facts });
      for (const field of ["goal", "corrects", "acs"]) {
        if (!(field in facts)) expect({ step, field, held: field in entry }).toEqual({ step, field, held: false });
      }

      const journal = journalFor(board, key, "CR-SH-B");
      expect(journal).toHaveLength(journalBefore.length + 1);
      const row = journal[journal.length - 1]!;
      const [field, value] = Object.entries(fields)[0]!;
      expect({ author: row.author, at: row.at, changed: Object.keys(row.change), to: row.change[field]?.to }).toEqual({
        author: ORCH,
        at: now,
        changed: [field],
        to: value,
      });

      const reads = JSON.parse(await everyRead(board, key, "CR-SH-B")) as unknown[];
      expect(reads.slice(0, 3)).toEqual(before.slice(0, 3));
      expect(historyWithoutFacts(reads[3])).toEqual(historyWithoutFacts(before[3]));
      const expectedFacts =
        Object.keys(facts).length === 0
          ? undefined
          : {
              "CR-SH-B": facts,
              ...("corrects" in facts ? { "CR-SH-A": { correctedBy: ["CR-SH-B"] } } : {}),
            };
      expect({ step, crFacts: shippedRowFacts(reads[3]) }).toEqual({ step, crFacts: expectedFacts });
    }
    expect(JSON.parse(await everyRead(board, key, "CR-SH-B"))[3]).toEqual(before[3]);
  });

  const pointed: Array<{ name: string; fields: Record<string, unknown> }> = [
    { name: "its points alone", fields: { points: 8 } },
    { name: "its points with ACs riding the same call", fields: { points: 8, acs: 2 } },
  ];
  for (const { name, fields } of pointed) {
    test(`${name} by its name alone are refused naming the points, and nothing is written`, async () => {
      const { board, key } = await shippedBoard(`shipped-unmerged-points-${Object.keys(fields).join("-")}`);
      const before = await everyRead(board, key, "CR-SH-B");

      const refused = await declareByName(board, key, "CR-SH-B", fields);

      expectRefusedNaming(refused, ["points"]);
      expect(await everyRead(board, key, "CR-SH-B")).toBe(before);
      const entry = await queueEntry(board, key, "CR-SH-B");
      expect({ release: entry.release, points: entry.points }).toEqual({ release: RELEASE, points: 2 });
      expect("acs" in entry).toBe(false);
    });
  }

  test("pin: moved to a live release in full, it then takes its points by its name alone", async () => {
    const { board, key } = await shippedBoard("shipped-unmerged-moved-points");
    const moved = await planCr(board, key, "CR-SH-B", { release: NEXT, wave: "2" });
    expect({ status: moved.status, error: moved.body.error }).toEqual({ status: 200, error: undefined });

    const pointedByName = await declareByName(board, key, "CR-SH-B", { points: 8 });

    expect({ status: pointedByName.status, error: pointedByName.body.error }).toEqual({ status: 200, error: undefined });
    const entry = await queueEntry(board, key, "CR-SH-B");
    expect({ release: entry.release, wave: entry.wave, points: entry.points }).toEqual({
      release: NEXT,
      wave: "2",
      points: 8,
    });
  });

  test("pin: the full form naming the shipped release for it is refused as before: the label holds no live proposal", async () => {
    const { board, key } = await shippedBoard("shipped-unmerged-full-form");
    const before = await everyRead(board, key, "CR-SH-B");

    const refused = await planCr(board, key, "CR-SH-B", { goal: "G-full", acs: 3 });

    expect({ status: refused.status, ok: refused.body.ok, error: refused.body.error }).toEqual({
      status: 404,
      ok: false,
      error: `release ${RELEASE} has no live proposal — it is not a plannable target`,
    });
    expect(refused.body.help).toEqual(unproposedHelp(RELEASE));
    expect(await everyRead(board, key, "CR-SH-B")).toBe(before);
  });
});
