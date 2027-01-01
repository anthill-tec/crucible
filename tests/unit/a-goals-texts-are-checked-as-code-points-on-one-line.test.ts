// The checks of a goal's three texts, pure: its id, its promise and what
// belongs under it (`isGoalId`, `isPromise`, `isUnder`, src/goals.ts). An id is
// text of 1 to 100 characters, not all blanks, with no control character; a
// promise one line of 1 to 200 code points; what is under it one line of 1 to
// 400. Nothing is trimmed or cut: a text is taken as written or refused. The
// route's refusals are pinned in
// a-projects-goal-is-registered-journalled-and-read-back.test.ts.
import { describe, expect, test } from "bun:test";
import { isGoalId, isPromise, isUnder } from "../../src/goals.ts";

describe("a goal's id", () => {
  test("is taken as written: a word, a mixed case, spaces and a slash inside, 100 characters", () => {
    for (const id of ["at-a-glance", "At-a-glance", "  Goal #7 — payments/v2  ", "goal:payments.v2", "g".repeat(100), "42"]) {
      expect(isGoalId(id), JSON.stringify(id)).toBe(true);
    }
  });

  test("is refused when empty, of blanks, over 100 characters, or holding a control character", () => {
    for (const id of ["", " ", "\u00A0 \u3000", "g".repeat(101), "at\ta-glance", "at-a\nglance", "bell\u0007", "del\u007F", "nul\u0000"]) {
      expect(isGoalId(id), JSON.stringify(id)).toBe(false);
    }
  });

  test("is refused when it is not text", () => {
    for (const id of [undefined, null, 7, true, ["at-a-glance"], { id: "at-a-glance" }]) {
      expect(isGoalId(id), JSON.stringify(id)).toBe(false);
    }
  });
});

describe("a goal's promise", () => {
  test("is taken up to 200 code points on one line, markup, right-to-left marks and emoji counted one each", () => {
    const head = `<b>Fast</b> & "safe" \u200Fשלום\u200F 👩‍💻 `;
    const full = head + "🧪".repeat(200 - [...head].length);
    expect([...full].length).toBe(200);
    expect(full.length).toBeGreaterThan(200);
    expect(isPromise(full)).toBe(true);
    expect(isPromise("x")).toBe(true);
    expect(isPromise("🧪".repeat(200))).toBe(true);
  });

  test("is refused when empty, of more than one line, or over 200 code points", () => {
    for (const promise of ["", "One line.\nAnother.", "One line.\r\nAnother.", "One line.\rAnother.", "a".repeat(201), "🧪".repeat(201)]) {
      expect(isPromise(promise), JSON.stringify(promise).slice(0, 60)).toBe(false);
    }
  });

  test("is refused when it is not text", () => {
    for (const promise of [undefined, null, 42, ["a"], {}]) {
      expect(isPromise(promise), JSON.stringify(promise)).toBe(false);
    }
  });
});

describe("what belongs under a goal", () => {
  test("is taken up to 400 code points on one line", () => {
    expect(isUnder("🚀".repeat(400))).toBe(true);
    expect(isUnder("a".repeat(400))).toBe(true);
    expect(isUnder("The Roadmap's table, the cards of a release, the Indices tab.")).toBe(true);
  });

  test("is refused when empty, of more than one line, or over 400 code points", () => {
    for (const under of ["", "One.\nTwo.", "One.\r\nTwo.", "a".repeat(401), "🚀".repeat(401)]) {
      expect(isUnder(under), JSON.stringify(under).slice(0, 60)).toBe(false);
    }
  });

  test("is refused when it is not text", () => {
    for (const under of [undefined, null, 1, ["a"]]) {
      expect(isUnder(under), JSON.stringify(under)).toBe(false);
    }
  });
});
