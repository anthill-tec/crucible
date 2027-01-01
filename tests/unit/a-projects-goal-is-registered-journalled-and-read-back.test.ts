// A project registers its goals on the board: each with its id, its promise in
// one sentence and what belongs under it. A goal can be changed and withdrawn,
// and registered again; every change is journalled, whole, with its author and
// time, and nothing is ever deleted but with the project. Registering,
// changing and withdrawing are an orchestrator's, under its own registered id,
// by the one rule `cr-plan` has; reading is anyone's. A CR's goal is never
// refused or changed by any of this.
//
// The wire these tests pin is described in tests/helpers/project-goals.ts.
// Every board runs in process on a ":memory:" store, with no socket; its
// configuration is read beside `$CRUCIBLE_DB`, which the limits fixture points
// at a fresh OS tmpdir.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { ChangeKind } from "../../src/store.ts";
import { postJson, send } from "../helpers/run-stream-harness.ts";
import { restoreServerLimitsFixture } from "../helpers/server-limits-fixture.ts";
import { ORCH, ORCH_2, budgetBoard, entryOf, plan, propose, readEntries } from "../helpers/wave-budgets.ts";
import type { Board } from "../helpers/wave-budgets.ts";
import {
  answeredGoal,
  codePoints,
  expectRefused,
  goalOf,
  planNaming,
  postGoal,
  postedGoal,
  readGoal,
  readGoalRaw,
  readGoals,
} from "../helpers/project-goals.ts";

afterEach(() => {
  setSystemTime();
  restoreServerLimitsFixture();
});

const PROMISE = "The board shows what a project is doing, at a glance.";
const UNDER = "The Roadmap's table, the cards of a release, the Indices tab.";

/** A board with a project, two orchestrators, and release 1.1.0 proposed. */
async function goalsBoard(name = "goals-subject"): Promise<Board> {
  const b = await budgetBoard(name);
  await propose(b, "1.1.0");
  return b;
}

/** Register `agentId` on the project under `role`. */
async function registerAs(b: Board, agentId: string, role: string): Promise<void> {
  const res = await postJson(b.h, "/api/v2/agents/register", { projectKey: b.key, agentId, role });
  expect(res.status, `register ${agentId} as ${role}: ${JSON.stringify(res.body)}`).toBe(200);
}

describe("a goal is registered and read back", () => {
  test("registered with its promise and what is under it, it answers changed, and reads back whole with its author and time", async () => {
    const b = await goalsBoard();
    const before = Date.now();
    const res = await postedGoal(b, { goal: "at-a-glance", promise: PROMISE, under: UNDER });
    const after = Date.now();

    expect(res.body.changed).toBe(true);
    const answered = answeredGoal(res);
    expect(answered).toMatchObject({ id: "at-a-glance", promise: PROMISE, under: UNDER, author: ORCH });
    expect(answered).not.toHaveProperty("withdrawn");
    expect(answered.at!).toBeGreaterThanOrEqual(before);
    expect(answered.at!).toBeLessThanOrEqual(after);

    const listed = await readGoals(b);
    expect(listed.goals.length).toBe(1);
    expect(goalOf(listed, "at-a-glance")).toMatchObject({
      id: "at-a-glance",
      promise: PROMISE,
      under: UNDER,
      author: ORCH,
      at: answered.at,
    });
    expect(listed.undescribed).toEqual([]);

    const one = await readGoal(b, "at-a-glance");
    expect(one.goal).toMatchObject({ id: "at-a-glance", promise: PROMISE, under: UNDER, author: ORCH, at: answered.at });
    expect(one.journal.length).toBe(1);
    expect(one.journal[0]).toMatchObject({ promise: PROMISE, under: UNDER, author: ORCH, at: answered.at });
    expect(one.journal[0]).not.toHaveProperty("withdrawn");
  });

  test("registered with a promise alone, it stands with no under", async () => {
    const b = await goalsBoard();
    await postedGoal(b, { goal: "speed", promise: "A run is read within a second." });
    const one = await readGoal(b, "speed");
    expect(one.goal).toMatchObject({ id: "speed", promise: "A run is read within a second.", author: ORCH });
    expect(one.goal).not.toHaveProperty("under");
    expect(one.journal.length).toBe(1);
  });

  test("the list holds every goal in the order first registered, a later change moving none", async () => {
    const b = await goalsBoard();
    await postedGoal(b, { goal: "zeta", promise: "Last letter, first registered." });
    await postedGoal(b, { goal: "alpha", promise: "First letter, second registered." });
    await postedGoal(b, { goal: "mid", promise: "Third." });
    await postedGoal(b, { goal: "zeta", promise: "Changed, and still first." });
    await postedGoal(b, { goal: "alpha", withdraw: true });

    const listed = await readGoals(b);
    expect(listed.goals.map((goal) => goal.id)).toEqual(["zeta", "alpha", "mid"]);
    expect(goalOf(listed, "zeta").promise).toBe("Changed, and still first.");
  });

  test("an id with spaces and a slash is kept as written and read back by its id", async () => {
    const b = await goalsBoard();
    const id = "  Goal #7 — payments/v2  ";
    await postedGoal(b, { goal: id, promise: "Payments are settled the same day." });
    expect((await readGoal(b, id)).goal).toMatchObject({ id, promise: "Payments are settled the same day." });
    expect(goalOf(await readGoals(b), id).id).toBe(id);
  });

  test("the text from outside is kept to the letter: markup, right-to-left marks and emoji, 200 code points of it", async () => {
    const b = await goalsBoard();
    const head = `<b>Fast</b> & "safe" <script>x()</script> \u200Fשלום\u200F 👩‍💻 `;
    const promise = head + codePoints("🧪", 200 - [...head].length);
    expect([...promise].length).toBe(200);
    expect(promise.length).toBeGreaterThan(200);
    const underHead = `<i>under</i> \u202Eevil\u202C ✅ `;
    const under = underHead + codePoints("🚀", 400 - [...underHead].length);
    expect([...under].length).toBe(400);

    const res = await postedGoal(b, { goal: "letter", promise, under });
    expect(answeredGoal(res).promise).toBe(promise);
    expect(answeredGoal(res).under).toBe(under);
    const one = await readGoal(b, "letter");
    expect(one.goal.promise).toBe(promise);
    expect(one.goal.under).toBe(under);
    expect(one.journal[0]!.promise).toBe(promise);
    expect(goalOf(await readGoals(b), "letter").under).toBe(under);
  });

  test("an id of 100 characters is taken", async () => {
    const b = await goalsBoard();
    const id = "g".repeat(100);
    await postedGoal(b, { goal: id, promise: "A hundred is the limit." });
    expect((await readGoal(b, id)).goal.id).toBe(id);
  });

  test("reading is anyone's: a reader with no registration reads the list and one goal", async () => {
    const b = await goalsBoard();
    await postedGoal(b, { goal: "at-a-glance", promise: PROMISE });
    const list = await send(b.h, `/api/v2/projects/${b.key}/goals?agentId=nobody-registered`);
    expect(list.status).toBe(200);
    const one = await send(b.h, `/api/v2/projects/${b.key}/goals/at-a-glance?agentId=nobody-registered`);
    expect(one.status).toBe(200);
    expect(((await one.json()) as { goal: { promise: string } }).goal.promise).toBe(PROMISE);
  });
});

describe("a goal is changed, and each change is journalled whole", () => {
  test("changed by a second orchestrator, the new promise and its author stand, and the journal keeps both, newest last", async () => {
    const b = await goalsBoard();
    await postedGoal(b, { goal: "at-a-glance", promise: PROMISE, under: UNDER });
    const res = await postedGoal(b, { goal: "at-a-glance", promise: "Seen at once, on every page." }, ORCH_2);
    expect(res.body.changed).toBe(true);

    const one = await readGoal(b, "at-a-glance");
    expect(one.goal).toMatchObject({ promise: "Seen at once, on every page.", under: UNDER, author: ORCH_2 });
    expect(one.journal.map((row) => [row.promise, row.under, row.author])).toEqual([
      [PROMISE, UNDER, ORCH],
      ["Seen at once, on every page.", UNDER, ORCH_2],
    ]);
    expect(one.journal[0]!.at).toBeLessThanOrEqual(one.journal[1]!.at);
    expect(one.goal.at).toBe(one.journal[1]!.at);
  });

  test("under alone changes under, the promise left out stays as held", async () => {
    const b = await goalsBoard();
    await postedGoal(b, { goal: "at-a-glance", promise: PROMISE, under: UNDER });
    const res = await postedGoal(b, { goal: "at-a-glance", under: "The Roadmap alone." });
    expect(res.body.changed).toBe(true);
    const one = await readGoal(b, "at-a-glance");
    expect(one.goal).toMatchObject({ promise: PROMISE, under: "The Roadmap alone." });
    expect(one.journal.length).toBe(2);
    expect(one.journal[1]).toMatchObject({ promise: PROMISE, under: "The Roadmap alone.", author: ORCH });
  });

  test("sent again as it stands, it changes nothing, says so, and journals nothing", async () => {
    const b = await goalsBoard();
    await postedGoal(b, { goal: "at-a-glance", promise: PROMISE, under: UNDER });
    const held = (await readGoal(b, "at-a-glance")).goal;

    const same = await postedGoal(b, { goal: "at-a-glance", promise: PROMISE, under: UNDER }, ORCH_2);
    expect(same.body.changed).toBe(false);
    expect(answeredGoal(same)).toMatchObject({ promise: PROMISE, under: UNDER, author: ORCH, at: held.at });
    const promiseAlone = await postedGoal(b, { goal: "at-a-glance", promise: PROMISE });
    expect(promiseAlone.body.changed).toBe(false);

    const one = await readGoal(b, "at-a-glance");
    expect(one.journal.length).toBe(1);
    expect(one.goal).toMatchObject({ author: ORCH, at: held.at });
  });

  test("two changes in the same millisecond are both journalled, in the order made, and the later one stands", async () => {
    const b = await goalsBoard();
    const frozen = Date.UTC(2027, 0, 2, 9, 0, 0);
    setSystemTime(new Date(frozen));
    await postedGoal(b, { goal: "at-a-glance", promise: "First." });
    await postedGoal(b, { goal: "at-a-glance", promise: "Second." }, ORCH_2);
    await postedGoal(b, { goal: "at-a-glance", under: "Third." });

    const one = await readGoal(b, "at-a-glance");
    expect(one.journal.map((row) => [row.promise, row.under ?? null, row.author, row.at])).toEqual([
      ["First.", null, ORCH, frozen],
      ["Second.", null, ORCH_2, frozen],
      ["Second.", "Third.", ORCH, frozen],
    ]);
    expect(one.goal).toMatchObject({ promise: "Second.", under: "Third.", author: ORCH, at: frozen });
  });
});

describe("a goal is withdrawn and registered again", () => {
  test("withdrawn, it stays on the list marked withdrawn with its promise, and the journal records it with its author and time", async () => {
    const b = await goalsBoard();
    await postedGoal(b, { goal: "at-a-glance", promise: PROMISE, under: UNDER });
    const before = Date.now();
    const res = await postedGoal(b, { goal: "at-a-glance", withdraw: true }, ORCH_2);
    const after = Date.now();
    expect(res.body.changed).toBe(true);
    expect(answeredGoal(res)).toMatchObject({ id: "at-a-glance", withdrawn: true, promise: PROMISE, author: ORCH_2 });

    const listed = goalOf(await readGoals(b), "at-a-glance");
    expect(listed).toMatchObject({ withdrawn: true, promise: PROMISE, under: UNDER, author: ORCH_2 });
    const one = await readGoal(b, "at-a-glance");
    expect(one.journal.length).toBe(2);
    const withdrawal = one.journal[1]!;
    expect(withdrawal).toMatchObject({ withdrawn: true, promise: PROMISE, under: UNDER, author: ORCH_2 });
    expect(withdrawal.at).toBeGreaterThanOrEqual(before);
    expect(withdrawal.at).toBeLessThanOrEqual(after);
    expect(one.journal[0]).not.toHaveProperty("withdrawn");
  });

  test("withdrawn again, it changes nothing and journals nothing", async () => {
    const b = await goalsBoard();
    await postedGoal(b, { goal: "at-a-glance", promise: PROMISE });
    await postedGoal(b, { goal: "at-a-glance", withdraw: true });
    const again = await postedGoal(b, { goal: "at-a-glance", withdraw: true }, ORCH_2);
    expect(again.body.changed).toBe(false);
    const one = await readGoal(b, "at-a-glance");
    expect(one.journal.length).toBe(2);
    expect(one.goal).toMatchObject({ withdrawn: true, author: ORCH });
  });

  test("registered again, it stands again, no longer withdrawn, and the journal holds all three", async () => {
    const b = await goalsBoard();
    await postedGoal(b, { goal: "at-a-glance", promise: PROMISE, under: UNDER });
    await postedGoal(b, { goal: "at-a-glance", withdraw: true });
    const res = await postedGoal(b, { goal: "at-a-glance", promise: PROMISE }, ORCH_2);
    expect(res.body.changed).toBe(true);
    expect(answeredGoal(res)).not.toHaveProperty("withdrawn");

    const listed = goalOf(await readGoals(b), "at-a-glance");
    expect(listed).not.toHaveProperty("withdrawn");
    expect(listed).toMatchObject({ promise: PROMISE, under: UNDER, author: ORCH_2 });
    const one = await readGoal(b, "at-a-glance");
    expect(one.journal.map((row) => [row.withdrawn ?? false, row.author])).toEqual([
      [false, ORCH],
      [true, ORCH],
      [false, ORCH_2],
    ]);
  });
});

describe("goals belong to their project and are compared as written", () => {
  test("two projects with one id each hold their own goal, and withdrawing one leaves the other", async () => {
    const one = await goalsBoard("goals-one");
    const other = { h: one.h, key: crypto.randomUUID() };
    one.h.store.addProject({ key: other.key, name: "goals-other", type: "backend", sutRoot: "/tmp/goals-other" });
    await registerAs(other, ORCH, "ORCHESTRATOR");

    await postedGoal(one, { goal: "at-a-glance", promise: "One's promise." });
    await postedGoal(other, { goal: "at-a-glance", promise: "The other's promise." });
    await postedGoal(one, { goal: "at-a-glance", withdraw: true });

    expect(goalOf(await readGoals(one), "at-a-glance")).toMatchObject({ promise: "One's promise.", withdrawn: true });
    const theOther = await readGoal(other, "at-a-glance");
    expect(theOther.goal).toMatchObject({ promise: "The other's promise." });
    expect(theOther.goal).not.toHaveProperty("withdrawn");
    expect(theOther.journal.length).toBe(1);
  });

  test("At-a-glance is another goal than at-a-glance", async () => {
    const b = await goalsBoard();
    await postedGoal(b, { goal: "at-a-glance", promise: "Lower." });
    const upper = await postedGoal(b, { goal: "At-a-glance", promise: "Upper." });
    expect(upper.body.changed).toBe(true);

    const listed = await readGoals(b);
    expect(listed.goals.map((goal) => [goal.id, goal.promise])).toEqual([
      ["at-a-glance", "Lower."],
      ["At-a-glance", "Upper."],
    ]);
    expect((await readGoal(b, "at-a-glance")).journal.length).toBe(1);
    expect((await readGoal(b, "At-a-glance")).journal.length).toBe(1);
  });
});

describe("the goals CRs name and nobody registered", () => {
  test("are listed apart as undescribed, once each, and a registered or withdrawn goal is not", async () => {
    const b = await goalsBoard();
    await planNaming(b, "G-A", "at-a-glance");
    await planNaming(b, "G-B", "speed");
    await planNaming(b, "G-C", "speed");
    await planNaming(b, "G-D", "gone");
    await planNaming(b, "G-E", "Speed");
    await postedGoal(b, { goal: "at-a-glance", promise: PROMISE });
    await postedGoal(b, { goal: "gone", promise: "Once a goal." });
    await postedGoal(b, { goal: "gone", withdraw: true });

    const listed = await readGoals(b);
    expect([...listed.undescribed].sort()).toEqual(["Speed", "speed"]);
    expect(listed.goals.map((goal) => goal.id)).toEqual(["at-a-glance", "gone"]);
  });

  test("one only named reads with its id and no promise, and an empty journal", async () => {
    const b = await goalsBoard();
    await planNaming(b, "G-B", "speed");
    const one = await readGoal(b, "speed");
    expect(one.goal.id).toBe("speed");
    expect(one.goal).not.toHaveProperty("promise");
    expect(one.goal).not.toHaveProperty("under");
    expect(one.goal).not.toHaveProperty("withdrawn");
    expect(one.journal).toEqual([]);
  });

  test("one neither registered nor named is 404", async () => {
    const b = await goalsBoard();
    await planNaming(b, "G-B", "speed");
    expect((await readGoal(b, "speed")).goal.id).toBe("speed");
    const res = await readGoalRaw(b, "nowhere");
    expect(res.status).toBe(404);
    expect(res.body.ok).toBe(false);
    expect(String(res.body.error)).toContain("nowhere");
  });

  test("described once registered: it leaves undescribed and reads with its promise", async () => {
    const b = await goalsBoard();
    await planNaming(b, "G-B", "speed");
    expect((await readGoals(b)).undescribed).toEqual(["speed"]);
    await postedGoal(b, { goal: "speed", promise: "A run is read within a second." });
    const listed = await readGoals(b);
    expect(listed.undescribed).toEqual([]);
    expect(goalOf(listed, "speed").promise).toBe("A run is read within a second.");
  });
});

describe("a CR's goal is never refused or changed by the goals", () => {
  test("registering, changing and withdrawing the goal a CR names leave the CR's goal as planned", async () => {
    const b = await goalsBoard();
    await planNaming(b, "G-A", "at-a-glance");
    await postedGoal(b, { goal: "at-a-glance", promise: PROMISE });
    expect(entryOf(await readEntries(b), "G-A").goal).toBe("at-a-glance");
    await postedGoal(b, { goal: "at-a-glance", promise: "Changed." });
    await postedGoal(b, { goal: "at-a-glance", withdraw: true });
    expect(entryOf(await readEntries(b), "G-A").goal).toBe("at-a-glance");
    expect((await readGoal(b, "at-a-glance")).goal.withdrawn).toBe(true);
  });

  test("a CR naming a withdrawn goal, or a goal nobody registered, is planned as asked", async () => {
    const b = await goalsBoard();
    await postedGoal(b, { goal: "gone", promise: "Once a goal." });
    await postedGoal(b, { goal: "gone", withdraw: true });
    const planned = await planNaming(b, "G-W", "gone");
    expect(planned.body.ok).toBe(true);
    await planNaming(b, "G-U", "never-registered");
    const q = await readEntries(b);
    expect(entryOf(q, "G-W").goal).toBe("gone");
    expect(entryOf(q, "G-U").goal).toBe("never-registered");
    expect((await readGoals(b)).undescribed).toEqual(["never-registered"]);
  });
});

describe("who registers, changes and withdraws a goal", () => {
  test("no agentId is refused 409 with cr-plan's own words, and nothing is kept", async () => {
    const b = await goalsBoard();
    const res = await postGoal(b, { goal: "at-a-glance", promise: PROMISE }, null);
    expectRefused(res, 409);
    expect(res.body.error).toBe("a registered caller is required — this request carried no agentId");
    expect((await readGoals(b)).goals).toEqual([]);
  });

  test("an agent not registered with the project is refused 409 with cr-plan's own words, and nothing is kept", async () => {
    const b = await goalsBoard();
    const res = await postGoal(b, { goal: "at-a-glance", promise: PROMISE }, "stranger-1");
    expectRefused(res, 409);
    expect(res.body.error).toBe("agent stranger-1 is not registered with this project — refused");
    expect((await readGoals(b)).goals).toEqual([]);
  });

  test("an orchestrator that unregistered is refused as cr-plan refuses it, and nothing is kept", async () => {
    const b = await goalsBoard();
    const gone = await postJson(b.h, "/api/v2/agents/unregister", { projectKey: b.key, agentId: ORCH_2 });
    expect(gone.status, JSON.stringify(gone.body)).toBe(200);
    const byPlan = await postJson(b.h, `/api/v2/projects/${b.key}/queue/plan`, {
      agentId: ORCH_2,
      cr: "G-X",
      release: "1.1.0",
      wave: "13",
      title: "G-X title",
    });
    expect(byPlan.status, JSON.stringify(byPlan.body)).toBe(409);
    const res = await postGoal(b, { goal: "at-a-glance", promise: PROMISE }, ORCH_2);
    expectRefused(res, byPlan.status);
    expect(res.body.error).toBe(byPlan.body.error);
    expect((await readGoals(b)).goals).toEqual([]);
  });

  test("an agent in another part than an orchestrator's is refused 409, as cr-plan refuses it, naming its role and ORCHESTRATOR", async () => {
    const b = await goalsBoard();
    await registerAs(b, "reporter-1", "report");
    const res = await postGoal(b, { goal: "at-a-glance", promise: PROMISE }, "reporter-1");
    expectRefused(res, 409);
    const error = String(res.body.error);
    expect(error.startsWith("agent reporter-1 carries role report — ")).toBe(true);
    expect(error.endsWith("requires ORCHESTRATOR")).toBe(true);
    expect((await readGoals(b)).goals).toEqual([]);
  });

  test("a withdrawal by an agent in another part is refused, and the goal stands", async () => {
    const b = await goalsBoard();
    await postedGoal(b, { goal: "at-a-glance", promise: PROMISE });
    await registerAs(b, "reporter-1", "report");
    expectRefused(await postGoal(b, { goal: "at-a-glance", withdraw: true }, "reporter-1"), 409);
    const one = await readGoal(b, "at-a-glance");
    expect(one.goal).not.toHaveProperty("withdrawn");
    expect(one.journal.length).toBe(1);
  });

  test("on an unknown project the write is refused 404 as an unknown project", async () => {
    const b = await goalsBoard();
    const unknown = crypto.randomUUID();
    const res = await postJson(b.h, `/api/v2/projects/${unknown}/goals`, {
      agentId: ORCH,
      goal: "at-a-glance",
      promise: PROMISE,
    });
    expectRefused(res, 404);
    expect(res.body.error).toBe(`unknown project: ${unknown}`);
  });
});

describe("a goal that is no goal is refused, naming the field, and nothing is kept", () => {
  const cases: Array<[string, string, Record<string, unknown>]> = [
    ["no goal", "goal", { promise: PROMISE }],
    ["a goal that is not text", "goal", { goal: 7, promise: PROMISE }],
    ["an id of blanks", "goal", { goal: "   ", promise: PROMISE }],
    ["an empty id", "goal", { goal: "", promise: PROMISE }],
    ["an id over 100 characters", "goal", { goal: "g".repeat(101), promise: PROMISE }],
    ["an id with a tab", "goal", { goal: "at\ta-glance", promise: PROMISE }],
    ["an id with a bell", "goal", { goal: "at-a-glance\u0007", promise: PROMISE }],
    ["an id of two lines", "goal", { goal: "at-a\nglance", promise: PROMISE }],
    ["no promise the first time", "promise", { goal: "at-a-glance", under: UNDER }],
    ["an empty promise", "promise", { goal: "at-a-glance", promise: "" }],
    ["a promise that is not text", "promise", { goal: "at-a-glance", promise: 42 }],
    ["a promise of two lines", "promise", { goal: "at-a-glance", promise: "One line.\nAnother." }],
    ["a promise of 201 code points", "promise", { goal: "at-a-glance", promise: codePoints("🧪", 201) }],
    ["an empty under", "under", { goal: "at-a-glance", promise: PROMISE, under: "" }],
    ["an under of two lines", "under", { goal: "at-a-glance", promise: PROMISE, under: "One.\r\nTwo." }],
    ["an under of 401 code points", "under", { goal: "at-a-glance", promise: PROMISE, under: codePoints("a", 401) }],
    ["an under that is not text", "under", { goal: "at-a-glance", promise: PROMISE, under: ["a"] }],
    ["an unknown field", "colour", { goal: "at-a-glance", promise: PROMISE, colour: "red" }],
    ["withdraw beside a promise", "withdraw", { goal: "at-a-glance", withdraw: true, promise: PROMISE }],
    ["withdraw beside an under", "withdraw", { goal: "at-a-glance", withdraw: true, under: UNDER }],
  ];

  for (const [scenario, field, body] of cases) {
    test(`with ${scenario} is refused 400 naming ${field}`, async () => {
      const b = await goalsBoard();
      const res = await postGoal(b, body);
      expectRefused(res, 400, field);
      const listed = await readGoals(b);
      expect(listed.goals).toEqual([]);
    });
  }

  test("a change to a registered goal with a bad promise is refused, and the goal and its journal stand as held", async () => {
    const b = await goalsBoard();
    await postedGoal(b, { goal: "at-a-glance", promise: PROMISE, under: UNDER });
    expectRefused(await postGoal(b, { goal: "at-a-glance", promise: "Two\nlines." }), 400, "promise");
    expectRefused(await postGoal(b, { goal: "at-a-glance", under: codePoints("b", 401) }), 400, "under");
    const one = await readGoal(b, "at-a-glance");
    expect(one.goal).toMatchObject({ promise: PROMISE, under: UNDER });
    expect(one.journal.length).toBe(1);
  });

  test("a withdrawal of a goal never registered is refused 404 naming it, even one a CR names", async () => {
    const b = await goalsBoard();
    await planNaming(b, "G-B", "speed");
    const res = await postGoal(b, { goal: "speed", withdraw: true });
    expectRefused(res, 404, "speed");
    expectRefused(await postGoal(b, { goal: "nowhere", withdraw: true }), 404, "nowhere");
    const listed = await readGoals(b);
    expect(listed.goals).toEqual([]);
    expect(listed.undescribed).toEqual(["speed"]);
  });

  // The line a shell runs as printed: a plain word bare, any other value in
  // single quotes, and one that begins with a dash given as `--id=<value>`.
  const asWords: Array<[string, string]> = [
    ["plain", "--id plain"],
    ["my goal", "--id 'my goal'"],
    ["-nope", "--id=-nope"],
    ["-no pe", "--id='-no pe'"],
    ["a$HOME", "--id 'a$HOME'"],
    ["it's", `--id 'it'"'"'s'`],
    ['say "so"', `--id 'say "so"'`],
  ];

  for (const [id, option] of asWords) {
    test(`a withdrawal and a read of the goal ${JSON.stringify(id)}, never registered, offer its registering with ${option}`, async () => {
      const b = await goalsBoard();
      const line = `goal ${option} --promise "<words>" --agent <orchestrator> — register it first`;
      const withdrawn = await postGoal(b, { goal: id, withdraw: true });
      expectRefused(withdrawn, 404, id);
      expect(withdrawn.body.help).toContain(line);
      const read = await readGoalRaw(b, id);
      expect(read.status).toBe(404);
      expect(read.body.help).toContain(line);
    });
  }
});

describe("the live feed tells of a goal's change as it tells of the queue's", () => {
  test("a registration, a change and a withdrawal are each heard once on the project, as the queue's kind", async () => {
    const b = await goalsBoard();
    const queueHeard: Array<[ChangeKind, string | undefined]> = [];
    const stopQueue = b.h.store.onChange((kind, projectKey) => queueHeard.push([kind, projectKey]));
    try {
      await plan(b, "G-FEED", "1.1.0", "13");
    } finally {
      stopQueue();
    }
    const queueKinds = queueHeard.filter(([, key]) => key === b.key);
    expect(queueKinds).toEqual([["events", b.key]]);

    for (const fields of [
      { goal: "at-a-glance", promise: PROMISE },
      { goal: "at-a-glance", under: UNDER },
      { goal: "at-a-glance", withdraw: true },
    ]) {
      const heard: Array<[ChangeKind, string | undefined]> = [];
      const stop = b.h.store.onChange((kind, projectKey) => heard.push([kind, projectKey]));
      try {
        await postedGoal(b, fields);
      } finally {
        stop();
      }
      expect(heard, JSON.stringify(fields)).toEqual(queueKinds);
    }
  });

  test("a refused write is not heard", async () => {
    const b = await goalsBoard();
    const heard: ChangeKind[] = [];
    const stop = b.h.store.onChange((kind) => heard.push(kind));
    try {
      expectRefused(await postGoal(b, { goal: "at-a-glance", promise: "" }), 400, "promise");
      expectRefused(await postGoal(b, { goal: "at-a-glance", promise: PROMISE }, "stranger-1"), 409);
    } finally {
      stop();
    }
    expect(heard).toEqual([]);
  });
});

describe("a project's goals go with the project, and only with it", () => {
  test("deleted with its project, a project made again on its key holds no goal", async () => {
    const b = await goalsBoard();
    await postedGoal(b, { goal: "at-a-glance", promise: PROMISE });
    await postedGoal(b, { goal: "at-a-glance", withdraw: true });
    const archived = await postJson(b.h, `/api/v2/projects/${b.key}/archive`, {});
    expect(archived.status, JSON.stringify(archived.body)).toBe(200);
    const deleted = await send(b.h, `/api/v2/projects/${b.key}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userApproved: true }),
    });
    expect(deleted.status).toBe(200);

    b.h.store.addProject({ key: b.key, name: "goals-reborn", type: "backend", sutRoot: "/tmp/goals-reborn" });
    const listed = await readGoals(b);
    expect(listed.goals).toEqual([]);
    expect((await readGoalRaw(b, "at-a-glance")).status).toBe(404);
  });

  test("deleting another project leaves this project's goals and journal", async () => {
    const b = await goalsBoard("goals-kept");
    const doomed = crypto.randomUUID();
    b.h.store.addProject({ key: doomed, name: "goals-doomed", type: "backend", sutRoot: "/tmp/goals-doomed" });
    await registerAs({ h: b.h, key: doomed }, ORCH, "ORCHESTRATOR");
    await postedGoal({ h: b.h, key: doomed }, { goal: "at-a-glance", promise: "Doomed." });
    await postedGoal(b, { goal: "at-a-glance", promise: PROMISE });
    await postedGoal(b, { goal: "at-a-glance", promise: "Kept." });

    expect((await postJson(b.h, `/api/v2/projects/${doomed}/archive`, {})).status).toBe(200);
    const deleted = await send(b.h, `/api/v2/projects/${doomed}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userApproved: true }),
    });
    expect(deleted.status).toBe(200);

    const one = await readGoal(b, "at-a-glance");
    expect(one.goal.promise).toBe("Kept.");
    expect(one.journal.map((row) => row.promise)).toEqual([PROMISE, "Kept."]);
  });
});
