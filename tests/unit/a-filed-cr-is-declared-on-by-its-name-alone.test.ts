// A CR the board already holds is declared on by its name alone: a `cr-plan`
// call carrying the CR and any of its goal, corrections, ACs, a null of one of
// those three, or its points, and none of its release, wave or title, keeps
// all three as held and changes only what it gives. It moves nothing else:
// its place in its wave, the queue's order, its dependencies. It works for a
// merged CR of a shipped release.
//
// A CR the board does not hold still needs its release, wave and title: the
// call is refused naming them, and nothing is written. A call that gives some
// of the three but not all is refused as it always was.
//
// The routes are driven in process (`POST …/queue/plan`, `GET …/queue`,
// `GET …/history`); merges and ships are set up through the store.
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import {
  ORCH,
  RELEASE,
  answeredEntry,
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
} from "../helpers/cr-declaration-board.ts";

afterEach(stopAll);

const T0 = Date.parse("2026-10-01T09:00:00.000Z");

/** `roadmapHints.missingRelease` (src/hints.ts). */
const MISSING_RELEASE_HELP = [
  `GET /api/v2/projects/<key>/release-proposals — the live proposals a CR can be planned into`,
  `cr-plan --cr <cr> --release <v> --wave <n> --title <brief> — every CR names the release it targets`,
  `release-propose --label <v> — propose the super container first when none of the live ones is the target`,
];

async function board(name: string) {
  setSystemTime(new Date(T0));
  const handle = bootBoard();
  const key = await seedProject(handle, name);
  return { handle, key };
}

/** The held place of a CR: what a declaration by name must leave alone. */
function placeOf(entry: Record<string, unknown>) {
  return {
    release: entry.release,
    wave: entry.wave,
    title: entry.title,
    seq: entry.seq,
    dependsOn: entry.dependsOn,
  };
}

describe("a held CR declared on by its name alone", () => {
  const declarations: Array<{ name: string; fields: Record<string, unknown>; expected: Record<string, unknown>; gone: string[] }> = [
    { name: "a goal", fields: { goal: "G-by-name" }, expected: { goal: "G-by-name", corrects: ["CR-NM-OLD"], acs: 2, points: 5 }, gone: [] },
    {
      name: "the CRs it corrects",
      fields: { corrects: ["CR-NM-OTHER"] },
      expected: { goal: "G-held", corrects: ["CR-NM-OTHER"], acs: 2, points: 5 },
      gone: [],
    },
    { name: "its ACs", fields: { acs: 7 }, expected: { goal: "G-held", corrects: ["CR-NM-OLD"], acs: 7, points: 5 }, gone: [] },
    { name: "its points", fields: { points: 8 }, expected: { goal: "G-held", corrects: ["CR-NM-OLD"], acs: 2, points: 8 }, gone: [] },
    { name: "a null goal", fields: { goal: null }, expected: { corrects: ["CR-NM-OLD"], acs: 2, points: 5 }, gone: ["goal"] },
    { name: "a null corrects", fields: { corrects: null }, expected: { goal: "G-held", acs: 2, points: 5 }, gone: ["corrects"] },
    { name: "a null acs", fields: { acs: null }, expected: { goal: "G-held", corrects: ["CR-NM-OLD"], points: 5 }, gone: ["acs"] },
    {
      name: "all of them at once",
      fields: { goal: "G-all", corrects: ["CR-NM-OTHER"], acs: 0, points: 13 },
      expected: { goal: "G-all", corrects: ["CR-NM-OTHER"], acs: 0, points: 13 },
      gone: [],
    },
  ];

  for (const { name, fields, expected, gone } of declarations) {
    test(`${name} changes only that, and its release, wave and title stay as held`, async () => {
      const { handle, key } = await board(`by-name-${name.replaceAll(" ", "-")}`);
      await planCr(handle, key, "CR-NM-OLD");
      await planCr(handle, key, "CR-NM-OTHER");
      await planCr(handle, key, "CR-NM-A", {
        wave: "3",
        title: "the held brief",
        points: 5,
        goal: "G-held",
        corrects: ["CR-NM-OLD"],
        acs: 2,
      });
      const journalBefore = journalFor(handle, key, "CR-NM-A");

      setSystemTime(new Date(T0 + 60_000));
      const declared = await declareByName(handle, key, "CR-NM-A", fields);

      expect({ status: declared.status, error: declared.body.error }).toEqual({ status: 200, error: undefined });
      expect(declared.body.converged).toBe(false);
      for (const answered of [answeredEntry(declared), await queueEntry(handle, key, "CR-NM-A")]) {
        expect({ release: answered.release, wave: answered.wave, title: answered.title }).toEqual({
          release: RELEASE,
          wave: "3",
          title: "the held brief",
        });
        const facts: Record<string, unknown> = {
          goal: answered.goal,
          corrects: answered.corrects,
          acs: answered.acs,
          points: answered.points,
        };
        expect(facts).toEqual({
          goal: expected.goal,
          corrects: expected.corrects,
          acs: expected.acs,
          points: expected.points,
        });
        for (const field of gone) expect(field in answered).toBe(false);
      }

      const journal = journalFor(handle, key, "CR-NM-A");
      expect(journal).toHaveLength(journalBefore.length + 1);
      const row = journal[journal.length - 1]!;
      expect(row.author).toBe(ORCH);
      expect(Object.keys(row.change).sort()).toEqual(Object.keys(fields).sort());
    });
  }

  test("it moves nothing else: its place in its wave, the queue's order and its dependencies", async () => {
    const { handle, key } = await board("by-name-moves-nothing");
    for (const cr of ["CR-NM-P", "CR-NM-Q", "CR-NM-R"]) await planCr(handle, key, cr, { wave: "2" });
    const sequenced = await post(handle, `/api/v2/projects/${key}/queue/sequence`, {
      release: RELEASE,
      wave: "2",
      crs: ["CR-NM-R", "CR-NM-Q", "CR-NM-P"],
      agentId: ORCH,
    });
    expect(sequenced.status).toBe(200);
    const depends = await post(handle, `/api/v2/projects/${key}/queue/depends`, {
      cr: "CR-NM-Q",
      dependsOn: ["CR-NM-R"],
      agentId: ORCH,
    });
    expect(depends.status).toBe(200);
    const before = (await queueEntries(handle, key)).map((entry) => ({ cr: entry.cr, ...placeOf(entry) }));
    expect(before.map((entry) => entry.cr)).toEqual(["CR-NM-R", "CR-NM-Q", "CR-NM-P"]);

    const declared = await declareByName(handle, key, "CR-NM-Q", { acs: 4, goal: "G-q" });

    expect(declared.status).toBe(200);
    const after = await queueEntries(handle, key);
    expect(after.map((entry) => ({ cr: entry.cr, ...placeOf(entry) }))).toEqual(before);
    const q = after.find((entry) => entry.cr === "CR-NM-Q")!;
    expect({ acs: q.acs, goal: q.goal, dependsOn: q.dependsOn }).toEqual({ acs: 4, goal: "G-q", dependsOn: ["CR-NM-R"] });
  });

  test("a merged CR of a shipped release takes a goal, corrections and ACs by its name alone, and its history row carries them", async () => {
    const { handle, key } = await board("by-name-shipped");
    await planCr(handle, key, "CR-NM-OLD");
    await planCr(handle, key, "CR-NM-S", { wave: "4", title: "the shipped brief", points: 3 });
    mergeCr(handle, key, "CR-NM-S", "5b0a001");
    shipRelease(handle, key, RELEASE, "5b0a001", T0 + 3_600_000);
    setSystemTime(new Date(T0 + 7_200_000));

    const declared = await declareByName(handle, key, "CR-NM-S", { goal: "G-s", corrects: ["CR-NM-OLD"], acs: 3 });

    expect({ status: declared.status, error: declared.body.error }).toEqual({ status: 200, error: undefined });
    const entry = await queueEntry(handle, key, "CR-NM-S");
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
      wave: "4",
      title: "the shipped brief",
      points: 3,
      goal: "G-s",
      corrects: ["CR-NM-OLD"],
      acs: 3,
    });
    const history = await get(handle, `/api/v2/projects/${key}/history`);
    const row = (history.body.releases as Array<{ labels: string[]; crFacts?: Record<string, Record<string, unknown>> }>).find(
      (r) => r.labels.includes(RELEASE),
    );
    expect(row?.crFacts?.["CR-NM-S"]).toEqual({ goal: "G-s", corrects: ["CR-NM-OLD"], acs: 3 });
  });
});

describe("a CR the board does not hold still needs its release, wave and title", () => {
  test("declared on by its name alone, it is refused naming the three, and nothing is written", async () => {
    const { handle, key } = await board("by-name-unheld");
    await planCr(handle, key, "CR-NM-HELD");

    const refused = await declareByName(handle, key, "CR-NM-NEW", { goal: "G-new", acs: 2 });

    expect({ status: refused.status, ok: refused.body.ok }).toEqual({ status: 400, ok: false });
    for (const field of ["release", "wave", "title"]) {
      expect(String(refused.body.error), `the refusal names ${field}`).toMatch(new RegExp(`\\b${field}\\b`));
    }
    expect((await queueEntries(handle, key)).map((entry) => entry.cr)).toEqual(["CR-NM-HELD"]);
    expect(journalFor(handle, key, "CR-NM-NEW")).toEqual([]);
  });
});

describe("a call giving some of release, wave and title but not all is refused as it always was", () => {
  const partial: Array<{ name: string; fields: Record<string, unknown>; error: string; help?: string[] }> = [
    {
      name: "a release alone",
      fields: { release: RELEASE, goal: "G-x" },
      error: "`wave` is required — the wave within the release",
    },
    {
      name: "a release and a wave",
      fields: { release: RELEASE, wave: "1", goal: "G-x" },
      error: "`title` is required — the CR's brief",
    },
    {
      name: "a wave alone",
      fields: { wave: "1", goal: "G-x" },
      error: "`release` is required — the release this cr targets",
      help: MISSING_RELEASE_HELP,
    },
    {
      name: "a title alone",
      fields: { title: "a new brief", goal: "G-x" },
      error: "`release` is required — the release this cr targets",
      help: MISSING_RELEASE_HELP,
    },
    {
      name: "a wave and a title",
      fields: { wave: "1", title: "a new brief", goal: "G-x" },
      error: "`release` is required — the release this cr targets",
      help: MISSING_RELEASE_HELP,
    },
  ];

  for (const { name, fields, error, help } of partial) {
    test(`${name} on a held CR is refused with its own sentence, and nothing is written`, async () => {
      const { handle, key } = await board(`by-name-partial-${name.replaceAll(" ", "-")}`);
      await planCr(handle, key, "CR-NM-H", { title: "the held brief" });
      const entryBefore = await queueEntry(handle, key, "CR-NM-H");
      const journalBefore = journalFor(handle, key, "CR-NM-H");

      const refused = await declareByName(handle, key, "CR-NM-H", fields);

      expect({ status: refused.status, ok: refused.body.ok, error: refused.body.error }).toEqual({
        status: 400,
        ok: false,
        error,
      });
      if (help !== undefined) expect(refused.body.help).toEqual(help);
      expect(await queueEntry(handle, key, "CR-NM-H")).toEqual(entryBefore);
      expect(journalFor(handle, key, "CR-NM-H")).toEqual(journalBefore);
    });
  }
});
