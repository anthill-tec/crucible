// CR-CRU-007 §S4 item 0 — tier-driven drill-in presentation, pure logic.
//
// CR-CRU-007 C5b FINAL re-baseline (user correction, 2026-07-15): the mode
// badge/switch is REMOVED ENTIRELY — there is no `drillin-mode` DOM element,
// no toggle, no persistence. Presentation is decided PURELY by tier:
// `L.drillinDefaultMode(tier)` survives as that pure tier -> presentation
// mapping (kept verbatim: "regression"/"e2e" -> "Density", everything else
// -> "Detail" — the function's OWN behavior didn't change, only what calls
// it and how the result is used did). `L.drillinModeStorageKey(tier)` is
// DELETED from the contract — there is nothing left to persist, since there
// is no manual override to remember. Same not-yet-existing-export
// convention as tests/unit/app-logic.test.ts: a namespace import
// (`import * as AppLogic`) stays loadable even for a not-yet-exported name,
// so calling `AppLogic.drillinDefaultMode(...)` fails at CALL time ("... is
// not a function") — that TypeError IS the RED signal here (bun test has no
// static type-check gate on this import).
//
// Contract this file defines for GREEN:
//   - drillinDefaultMode(tier): "regression" | "e2e" -> "Density";
//     everything else ("unit" | "module" | "integration" | ...) -> "Detail".
//     Single-argument — there is NO test-count parameter anywhere, matching
//     "no code path selects presentation from test count".
import { describe, test, expect } from "bun:test";
import * as AppLogic from "../../public/app-logic.mjs";

describe("app-logic — drillinDefaultMode (§S4.0 tier-default mode, round 10)", () => {
  test("regression tier defaults to Density", () => {
    expect(AppLogic.drillinDefaultMode("regression")).toBe("Density");
  });

  test("e2e tier defaults to Density", () => {
    expect(AppLogic.drillinDefaultMode("e2e")).toBe("Density");
  });

  test("unit tier defaults to Detail", () => {
    expect(AppLogic.drillinDefaultMode("unit")).toBe("Detail");
  });

  test("module tier defaults to Detail", () => {
    expect(AppLogic.drillinDefaultMode("module")).toBe("Detail");
  });

  test("integration tier defaults to Detail", () => {
    expect(AppLogic.drillinDefaultMode("integration")).toBe("Detail");
  });

  test("bound: no test-count auto-decision — an extra second argument (however large) never changes the result", () => {
    const fn = AppLogic.drillinDefaultMode as unknown as (tier: string, count?: number) => string;
    expect(fn("unit", 200)).toBe("Detail");
    expect(fn("unit", 0)).toBe("Detail");
    expect(fn("regression", 1)).toBe("Density");
    expect(fn("regression", 10_000)).toBe("Density");
  });
});
