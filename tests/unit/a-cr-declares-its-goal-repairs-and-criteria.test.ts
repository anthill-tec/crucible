// A CR declares on `cr-plan` the goal it serves (`goal`, opaque text), the CRs
// it corrects (`corrects`, a set of CR names) and its acceptance-criteria count
// (`acs`, a whole number). Each declaration is kept like story points: not
// given, it stays; given null, it is withdrawn, and an empty `corrects` (no
// names, or only blank ones) is refused rather than taken for a withdrawal;
// every change is one row of the declaration journal, with its author and its
// time.
//
// The routes are driven in process (`POST …/queue/plan`, `GET …/queue`); no
// route reads the journal, so it is read through `store.listQueueDeclarations`.
// The reads beyond the queue (plans, history, analytics) and `correctedBy` are
// in a-crs-declarations-show-in-every-read.test.ts.
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import {
  ORCH,
  RELEASE,
  answeredEntry,
  asSet,
  bootBoard,
  journalFor,
  planCr,
  post,
  queueEntries,
  queueEntry,
  request,
  scratchDbPath,
  seedProject,
  stopAll,
  stopBoard,
} from "../helpers/cr-declaration-board.ts";

afterEach(stopAll);

describe("cr-plan declares a CR's goal, the CRs it corrects and its AC count", () => {
  test("all three declared on a new CR read back on the plan answer's entry and on the queue read", async () => {
    const board = bootBoard();
    const key = await seedProject(board, "declare-new");
    await planCr(board, key, "CR-DCL-OLD");

    const planned = await planCr(board, key, "CR-DCL-NEW", {
      goal: "G-faster-feedback",
      corrects: ["CR-DCL-OLD"],
      acs: 7,
    });
    expect(planned.status).toBe(200);
    const answered = answeredEntry(planned);
    expect(answered.goal).toBe("G-faster-feedback");
    expect(answered.corrects).toEqual(["CR-DCL-OLD"]);
    expect(answered.acs).toBe(7);

    const read = await queueEntry(board, key, "CR-DCL-NEW");
    expect(read.goal).toBe("G-faster-feedback");
    expect(read.corrects).toEqual(["CR-DCL-OLD"]);
    expect(read.acs).toBe(7);
  });

  test("each declaration given alone on a CR already planned reads back, and leaves the others undeclared until given", async () => {
    const board = bootBoard();
    const key = await seedProject(board, "declare-alone");
    await planCr(board, key, "CR-DCL-TARGET");
    await planCr(board, key, "CR-DCL-ALONE");

    const goalOnly = await planCr(board, key, "CR-DCL-ALONE", { goal: "G-1" });
    expect(goalOnly.status).toBe(200);
    expect(goalOnly.body.converged).toBe(false);
    let entry = await queueEntry(board, key, "CR-DCL-ALONE");
    expect(entry.goal).toBe("G-1");
    expect("corrects" in entry).toBe(false);
    expect("acs" in entry).toBe(false);

    const acsOnly = await planCr(board, key, "CR-DCL-ALONE", { acs: 4 });
    expect(acsOnly.body.converged).toBe(false);
    entry = await queueEntry(board, key, "CR-DCL-ALONE");
    expect(entry.acs).toBe(4);
    expect(entry.goal).toBe("G-1");
    expect("corrects" in entry).toBe(false);

    const correctsOnly = await planCr(board, key, "CR-DCL-ALONE", { corrects: ["CR-DCL-TARGET"] });
    expect(correctsOnly.body.converged).toBe(false);
    entry = await queueEntry(board, key, "CR-DCL-ALONE");
    expect(entry.corrects).toEqual(["CR-DCL-TARGET"]);
    expect(entry.goal).toBe("G-1");
    expect(entry.acs).toBe(4);
  });

  test("a goal is opaque: any non-empty text is kept exactly as given", async () => {
    const board = bootBoard();
    const key = await seedProject(board, "declare-opaque");
    const texts = ["  Goal #7 — ünïcode / with spaces  ", "42", "goal:payments.v2"];
    for (const [index, goal] of texts.entries()) {
      const cr = `CR-DCL-OPAQUE-${index}`;
      const planned = await planCr(board, key, cr, { goal });
      expect(planned.status).toBe(200);
      expect(answeredEntry(planned).goal).toBe(goal);
      expect((await queueEntry(board, key, cr)).goal).toBe(goal);
    }
  });

  test("a plan call that does not give a declaration leaves its value, while the call's other changes land", async () => {
    const board = bootBoard();
    const key = await seedProject(board, "declare-kept");
    await planCr(board, key, "CR-DCL-FIXED");
    await planCr(board, key, "CR-DCL-KEPT", {
      goal: "G-kept",
      corrects: ["CR-DCL-FIXED"],
      acs: 3,
      points: 5,
    });

    const retitled = await planCr(board, key, "CR-DCL-KEPT", { title: "a new brief", wave: "2" });
    expect(retitled.status).toBe(200);
    expect(retitled.body.converged).toBe(false);

    const entry = await queueEntry(board, key, "CR-DCL-KEPT");
    expect(entry.title).toBe("a new brief");
    expect(entry.wave).toBe("2");
    expect(entry.goal).toBe("G-kept");
    expect(entry.corrects).toEqual(["CR-DCL-FIXED"]);
    expect(entry.acs).toBe(3);
    expect(entry.points).toBe(5);
  });

  test("the same values again change nothing: the call converges and the journal gains no row, `corrects` compared as a set", async () => {
    const board = bootBoard();
    const key = await seedProject(board, "declare-converged");
    await planCr(board, key, "CR-DCL-A");
    await planCr(board, key, "CR-DCL-B");
    const declared = await planCr(board, key, "CR-DCL-SAME", {
      goal: "G-same",
      corrects: ["CR-DCL-A", "CR-DCL-B"],
      acs: 2,
    });
    expect(answeredEntry(declared).goal).toBe("G-same");
    const rowsBefore = journalFor(board, key, "CR-DCL-SAME").length;

    const again = await planCr(board, key, "CR-DCL-SAME", {
      goal: "G-same",
      corrects: ["CR-DCL-B", "CR-DCL-A", "CR-DCL-B"],
      acs: 2,
    });
    expect(again.status).toBe(200);
    expect(again.body.converged).toBe(true);
    expect(journalFor(board, key, "CR-DCL-SAME")).toHaveLength(rowsBefore);
    const entry = await queueEntry(board, key, "CR-DCL-SAME");
    expect(asSet(entry.corrects)).toEqual(["CR-DCL-A", "CR-DCL-B"]);
  });

  test("`corrects` reads back without duplicates", async () => {
    const board = bootBoard();
    const key = await seedProject(board, "declare-dedupe");
    await planCr(board, key, "CR-DCL-X");
    await planCr(board, key, "CR-DCL-Y");
    const planned = await planCr(board, key, "CR-DCL-DUP", {
      corrects: ["CR-DCL-X", "CR-DCL-Y", "CR-DCL-X"],
    });
    expect(planned.status).toBe(200);
    expect(asSet(answeredEntry(planned).corrects)).toEqual(["CR-DCL-X", "CR-DCL-Y"]);
    expect(asSet((await queueEntry(board, key, "CR-DCL-DUP")).corrects)).toEqual(["CR-DCL-X", "CR-DCL-Y"]);
  });

  test("a null goal, a null corrects and a null acs withdraw the declaration, which then reads as never declared", async () => {
    const board = bootBoard();
    const key = await seedProject(board, "declare-withdraw");
    await planCr(board, key, "CR-DCL-Z");
    await planCr(board, key, "CR-DCL-WD", { goal: "G-wd", corrects: ["CR-DCL-Z"], acs: 5 });
    let entry = await queueEntry(board, key, "CR-DCL-WD");
    expect(entry.goal).toBe("G-wd");

    const noGoal = await planCr(board, key, "CR-DCL-WD", { goal: null });
    expect(noGoal.status).toBe(200);
    expect(noGoal.body.converged).toBe(false);
    entry = await queueEntry(board, key, "CR-DCL-WD");
    expect("goal" in entry).toBe(false);
    expect(entry.corrects).toEqual(["CR-DCL-Z"]);
    expect(entry.acs).toBe(5);

    const noCorrects = await planCr(board, key, "CR-DCL-WD", { corrects: null });
    expect(noCorrects.body.converged).toBe(false);
    entry = await queueEntry(board, key, "CR-DCL-WD");
    expect("corrects" in entry).toBe(false);
    expect(entry.acs).toBe(5);

    const noAcs = await planCr(board, key, "CR-DCL-WD", { acs: null });
    expect(noAcs.body.converged).toBe(false);
    entry = await queueEntry(board, key, "CR-DCL-WD");
    expect("acs" in entry).toBe(false);
    expect("goal" in entry).toBe(false);
    expect("corrects" in entry).toBe(false);
  });

  test("an empty corrects, or one of only blank names, is refused with a 400 naming it on a CR that declared some, and the declared set stays", async () => {
    const board = bootBoard();
    const key = await seedProject(board, "declare-empty-corrects");
    await planCr(board, key, "CR-DCL-Z");
    await planCr(board, key, "CR-DCL-WN", { corrects: ["CR-DCL-Z"] });
    expect((await queueEntry(board, key, "CR-DCL-WN")).corrects).toEqual(["CR-DCL-Z"]);
    const rowsBefore = journalFor(board, key, "CR-DCL-WN");

    for (const corrects of [[], [" "], ["  ", "\t"]]) {
      const refused = await planCr(board, key, "CR-DCL-WN", { corrects });
      expect({ corrects, status: refused.status, ok: refused.body.ok }).toEqual({ corrects, status: 400, ok: false });
      expect(String(refused.body.error)).toMatch(/\bcorrects\b/);
      expect((await queueEntry(board, key, "CR-DCL-WN")).corrects).toEqual(["CR-DCL-Z"]);
      expect(journalFor(board, key, "CR-DCL-WN")).toEqual(rowsBefore);
    }
  });

  test("withdrawing what was never declared changes nothing: the call converges and the journal gains no row", async () => {
    const board = bootBoard();
    const key = await seedProject(board, "declare-withdraw-nothing");
    const declared = await planCr(board, key, "CR-DCL-NONE", { goal: "G-only" });
    expect(answeredEntry(declared).goal).toBe("G-only");
    const rowsBefore = journalFor(board, key, "CR-DCL-NONE").length;

    const withdrawn = await planCr(board, key, "CR-DCL-NONE", {
      goal: "G-only",
      corrects: null,
      acs: null,
    });
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.body.converged).toBe(true);
    expect(journalFor(board, key, "CR-DCL-NONE")).toHaveLength(rowsBefore);
    const entry = await queueEntry(board, key, "CR-DCL-NONE");
    expect(entry.goal).toBe("G-only");
    expect("corrects" in entry).toBe(false);
    expect("acs" in entry).toBe(false);
  });

  test("undeclared reads as absent, never as empty text, zero or an empty list, and a declared acs of 0 reads 0", async () => {
    const board = bootBoard();
    const key = await seedProject(board, "declare-absent");
    const zero = await planCr(board, key, "CR-DCL-ZERO", { acs: 0 });
    expect(zero.status).toBe(200);
    expect(answeredEntry(zero).acs).toBe(0);
    await planCr(board, key, "CR-DCL-BARE");

    const entries = await queueEntries(board, key);
    const zeroEntry = entries.find((e) => e.cr === "CR-DCL-ZERO")!;
    expect("acs" in zeroEntry).toBe(true);
    expect(zeroEntry.acs).toBe(0);
    expect("goal" in zeroEntry).toBe(false);
    expect("corrects" in zeroEntry).toBe(false);

    const bare = entries.find((e) => e.cr === "CR-DCL-BARE")!;
    expect("goal" in bare).toBe(false);
    expect("corrects" in bare).toBe(false);
    expect("acs" in bare).toBe(false);
  });

  describe("a malformed declaration is refused with a 400 naming its field, before anything is written", () => {
    const refusals: Array<{ name: string; field: string; fields: Record<string, unknown> }> = [
      { name: "an empty goal", field: "goal", fields: { goal: "" } },
      { name: "a numeric goal", field: "goal", fields: { goal: 42 } },
      { name: "a list as goal", field: "goal", fields: { goal: ["G-1"] } },
      { name: "an object as goal", field: "goal", fields: { goal: { id: "G-1" } } },
      { name: "a corrects that is one name, not a list", field: "corrects", fields: { corrects: "CR-DCL-OTHER" } },
      { name: "a corrects holding an empty name", field: "corrects", fields: { corrects: ["CR-DCL-OTHER", ""] } },
      { name: "an empty corrects", field: "corrects", fields: { corrects: [] } },
      { name: "a corrects of only blank names", field: "corrects", fields: { corrects: [" ", "\t"] } },
      { name: "a corrects holding a number", field: "corrects", fields: { corrects: [7] } },
      { name: "a corrects that is an object", field: "corrects", fields: { corrects: { cr: "CR-DCL-OTHER" } } },
      { name: "a CR correcting itself", field: "corrects", fields: { corrects: ["CR-DCL-BAD"] } },
      {
        name: "a CR correcting itself among others",
        field: "corrects",
        fields: { corrects: ["CR-DCL-OTHER", "CR-DCL-BAD"] },
      },
      { name: "a negative acs", field: "acs", fields: { acs: -1 } },
      { name: "a fractional acs", field: "acs", fields: { acs: 2.5 } },
      { name: "an acs given as text", field: "acs", fields: { acs: "3" } },
      { name: "an acs given as a boolean", field: "acs", fields: { acs: true } },
    ];

    for (const { name, field, fields } of refusals) {
      test(`${name} on a new CR is refused, and neither its entry nor a journal row is written`, async () => {
        const board = bootBoard();
        const key = await seedProject(board, `refuse-${field}`);
        await planCr(board, key, "CR-DCL-OTHER");

        const refused = await planCr(board, key, "CR-DCL-BAD", fields);
        expect(refused.status).toBe(400);
        expect(refused.body.ok).toBe(false);
        expect(String(refused.body.error)).toMatch(new RegExp(`\\b${field}\\b`));

        expect((await queueEntries(board, key)).some((e) => e.cr === "CR-DCL-BAD")).toBe(false);
        expect(journalFor(board, key, "CR-DCL-BAD")).toEqual([]);
      });
    }

    test("a refused declaration on a CR already planned leaves every held value and the journal as they were", async () => {
      const board = bootBoard();
      const key = await seedProject(board, "refuse-held");
      await planCr(board, key, "CR-DCL-OTHER");
      await planCr(board, key, "CR-DCL-HELD", { goal: "G-held", corrects: ["CR-DCL-OTHER"], acs: 3 });
      expect((await queueEntry(board, key, "CR-DCL-HELD")).goal).toBe("G-held");
      const rowsBefore = journalFor(board, key, "CR-DCL-HELD");

      const refused = await planCr(board, key, "CR-DCL-HELD", {
        goal: "G-new",
        title: "a brief that must not land",
        acs: 1.5,
      });
      expect(refused.status).toBe(400);
      expect(String(refused.body.error)).toMatch(/\bacs\b/);

      const entry = await queueEntry(board, key, "CR-DCL-HELD");
      expect(entry.goal).toBe("G-held");
      expect(entry.title).toBe("story for CR-DCL-HELD");
      expect(entry.acs).toBe(3);
      expect(entry.corrects).toEqual(["CR-DCL-OTHER"]);
      expect(journalFor(board, key, "CR-DCL-HELD")).toEqual(rowsBefore);
    });
  });

  test("a corrected CR the board does not hold is accepted, stored, and named in a warning", async () => {
    const board = bootBoard();
    const key = await seedProject(board, "declare-unknown");
    await planCr(board, key, "CR-DCL-HELD-ONE");

    const planned = await planCr(board, key, "CR-DCL-REPAIR", {
      corrects: ["CR-DCL-HELD-ONE", "CR-DCL-NOT-HELD"],
    });
    expect(planned.status).toBe(200);
    expect(planned.body.ok).toBe(true);
    expect(asSet(answeredEntry(planned).corrects)).toEqual(["CR-DCL-HELD-ONE", "CR-DCL-NOT-HELD"]);
    expect(asSet((await queueEntry(board, key, "CR-DCL-REPAIR")).corrects)).toEqual([
      "CR-DCL-HELD-ONE",
      "CR-DCL-NOT-HELD",
    ]);

    const warnings = JSON.stringify(planned.body.warnings ?? []);
    expect(warnings).toContain("CR-DCL-NOT-HELD");
    expect(warnings).not.toContain("CR-DCL-HELD-ONE");
  });

  describe("every change is journalled", () => {
    test("each change is one cr-plan row carrying the field's from and to, its author and its time", async () => {
      const board = bootBoard();
      setSystemTime(new Date("2026-10-01T09:00:00.000Z"));
      const key = await seedProject(board, "journal-rows");
      await planCr(board, key, "CR-DCL-J");
      const steps: Array<{ at: string; fields: Record<string, unknown>; field: string; from: unknown; to: unknown }> = [
        { at: "2026-10-02T09:00:00.000Z", fields: { goal: "G-1" }, field: "goal", from: null, to: "G-1" },
        { at: "2026-10-03T09:00:00.000Z", fields: { goal: "G-2" }, field: "goal", from: "G-1", to: "G-2" },
        { at: "2026-10-04T09:00:00.000Z", fields: { goal: null }, field: "goal", from: "G-2", to: null },
        {
          at: "2026-10-05T09:00:00.000Z",
          fields: { corrects: ["CR-DCL-Q", "CR-DCL-P"] },
          field: "corrects",
          from: null,
          to: ["CR-DCL-P", "CR-DCL-Q"],
        },
        {
          at: "2026-10-06T09:00:00.000Z",
          fields: { corrects: null },
          field: "corrects",
          from: ["CR-DCL-P", "CR-DCL-Q"],
          to: null,
        },
        { at: "2026-10-07T09:00:00.000Z", fields: { acs: 5 }, field: "acs", from: null, to: 5 },
        { at: "2026-10-08T09:00:00.000Z", fields: { acs: 6 }, field: "acs", from: 5, to: 6 },
        { at: "2026-10-09T09:00:00.000Z", fields: { acs: null }, field: "acs", from: 6, to: null },
      ];

      for (const step of steps) {
        const before = journalFor(board, key, "CR-DCL-J");
        setSystemTime(new Date(step.at));
        const answer = await planCr(board, key, "CR-DCL-J", step.fields);
        expect(answer.status).toBe(200);

        const after = journalFor(board, key, "CR-DCL-J");
        expect(after).toHaveLength(before.length + 1);
        expect(after.slice(0, before.length)).toEqual(before);
        const row = after[after.length - 1]!;
        expect(row.verb).toBe("cr-plan");
        expect(row.author).toBe(ORCH);
        expect(row.at).toBe(Date.parse(step.at));
        const change = row.change[step.field];
        expect(change).toBeDefined();
        expect(asSet(change!.from)).toEqual(step.from);
        expect(asSet(change!.to)).toEqual(step.to);
        expect(row.change.release).toBeUndefined();
        expect(row.change.points).toBeUndefined();
      }
    });

    test("a call that moves several things on a held CR writes one row holding them all", async () => {
      const board = bootBoard();
      setSystemTime(new Date("2026-10-01T09:00:00.000Z"));
      const key = await seedProject(board, "journal-one-row");
      await planCr(board, key, "CR-DCL-M", { points: 3 });
      const before = journalFor(board, key, "CR-DCL-M");

      setSystemTime(new Date("2026-10-02T09:00:00.000Z"));
      const moved = await planCr(board, key, "CR-DCL-M", {
        points: 5,
        goal: "G-m",
        corrects: ["CR-DCL-N"],
        acs: 4,
      });
      expect(moved.status).toBe(200);

      const after = journalFor(board, key, "CR-DCL-M");
      expect(after).toHaveLength(before.length + 1);
      const row = after[after.length - 1]!;
      expect(row.verb).toBe("cr-plan");
      expect(row.author).toBe(ORCH);
      expect(row.at).toBe(Date.parse("2026-10-02T09:00:00.000Z"));
      expect(row.points).toBe(5);
      expect(row.change.points).toEqual({ from: 3, to: 5 });
      expect(row.change.goal).toEqual({ from: null, to: "G-m" });
      expect(row.change.corrects).toEqual({ from: null, to: ["CR-DCL-N"] });
      expect(row.change.acs).toEqual({ from: null, to: 4 });
      expect(row.change.release).toBeUndefined();
    });

    test("a first plan carrying all three declarations writes one row holding the release and the three", async () => {
      const board = bootBoard();
      setSystemTime(new Date("2026-10-01T09:00:00.000Z"));
      const key = await seedProject(board, "journal-first-plan");
      const planned = await planCr(board, key, "CR-DCL-F", { goal: "G-f", corrects: ["CR-DCL-E"], acs: 2 });
      expect(planned.status).toBe(200);

      const rows = journalFor(board, key, "CR-DCL-F");
      expect(rows).toHaveLength(1);
      expect(rows[0]!.change.release).toEqual({ from: null, to: RELEASE });
      expect(rows[0]!.change.goal).toEqual({ from: null, to: "G-f" });
      expect(rows[0]!.change.corrects).toEqual({ from: null, to: ["CR-DCL-E"] });
      expect(rows[0]!.change.acs).toEqual({ from: null, to: 2 });
      expect(rows[0]!.author).toBe(ORCH);
    });
  });

  describe("the declarations survive", () => {
    async function declared(board: ReturnType<typeof bootBoard>, key: string, cr: string): Promise<void> {
      await planCr(board, key, "CR-DCL-BASE");
      const planned = await planCr(board, key, cr, { goal: "G-keep", corrects: ["CR-DCL-BASE"], acs: 6 });
      expect(answeredEntry(planned).goal).toBe("G-keep");
    }

    async function expectKept(board: ReturnType<typeof bootBoard>, key: string, cr: string): Promise<void> {
      const entry = await queueEntry(board, key, cr);
      expect(entry.goal).toBe("G-keep");
      expect(entry.corrects).toEqual(["CR-DCL-BASE"]);
      expect(entry.acs).toBe(6);
    }

    test("a restart of the board over the same store", async () => {
      const dbPath = scratchDbPath();
      const first = bootBoard(dbPath);
      const key = await seedProject(first, "survive-restart");
      await declared(first, key, "CR-DCL-S");
      stopBoard(first);

      const second = bootBoard(dbPath);
      await expectKept(second, key, "CR-DCL-S");
    });

    test("a re-plan into another wave and another release", async () => {
      const board = bootBoard();
      const key = await seedProject(board, "survive-replan", [RELEASE, "9.2.0"]);
      await declared(board, key, "CR-DCL-S");
      const replanned = await planCr(board, key, "CR-DCL-S", { release: "9.2.0", wave: "7" });
      expect(replanned.status).toBe(200);
      const entry = await queueEntry(board, key, "CR-DCL-S");
      expect(entry.release).toBe("9.2.0");
      expect(entry.wave).toBe("7");
      await expectKept(board, key, "CR-DCL-S");
    });

    test("wave-sequence reordering the CR's wave", async () => {
      const board = bootBoard();
      const key = await seedProject(board, "survive-sequence");
      await declared(board, key, "CR-DCL-S");
      const sequenced = await post(board, `/api/v2/projects/${key}/queue/sequence`, {
        release: RELEASE,
        wave: "1",
        crs: ["CR-DCL-S", "CR-DCL-BASE"],
        agentId: ORCH,
      });
      expect(sequenced.status).toBe(200);
      await expectKept(board, key, "CR-DCL-S");
    });

    test("cr-depends declaring the CR's dependencies", async () => {
      const board = bootBoard();
      const key = await seedProject(board, "survive-depends");
      await declared(board, key, "CR-DCL-S");
      const depends = await post(board, `/api/v2/projects/${key}/queue/depends`, {
        cr: "CR-DCL-S",
        dependsOn: ["CR-DCL-BASE"],
        agentId: ORCH,
      });
      expect(depends.status).toBe(200);
      await expectKept(board, key, "CR-DCL-S");
    });

    test("cr-void voiding the CR", async () => {
      const board = bootBoard();
      const key = await seedProject(board, "survive-void");
      await declared(board, key, "CR-DCL-S");
      const voided = await post(board, `/api/v2/projects/${key}/queue/CR-DCL-S/void`, {
        reason: "not happening",
        agentId: ORCH,
      });
      expect(voided.status).toBe(200);
      expect((await queueEntry(board, key, "CR-DCL-S")).lifecycle?.state).toBe("VOID");
      await expectKept(board, key, "CR-DCL-S");
    });

    test("cr-supersede superseding the CR", async () => {
      const board = bootBoard();
      const key = await seedProject(board, "survive-supersede");
      await declared(board, key, "CR-DCL-S");
      const superseded = await post(board, `/api/v2/projects/${key}/queue/CR-DCL-S/supersede`, {
        by: "CR-DCL-BASE",
        agentId: ORCH,
      });
      expect(superseded.status).toBe(200);
      expect((await queueEntry(board, key, "CR-DCL-S")).lifecycle?.state).toBe("SUPERSEDED");
      await expectKept(board, key, "CR-DCL-S");
    });

    test("but deleting the project removes them with its journal", async () => {
      const board = bootBoard();
      const key = await seedProject(board, "removed-with-project");
      await declared(board, key, "CR-DCL-S");
      expect(journalFor(board, key, "CR-DCL-S").some((row) => row.change.goal !== undefined)).toBe(true);

      const archived = await post(board, `/api/v2/projects/${key}/archive`, {});
      expect(archived.status).toBe(200);
      const deleted = await request(board, "DELETE", `/api/v2/projects/${key}`, { userApproved: true });
      expect(deleted.status).toBe(200);

      expect(board.store.listQueueDeclarations(key)).toEqual([]);
      expect(board.store.listQueue(key)).toEqual([]);
    });
  });
});
