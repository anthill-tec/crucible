// The BDD tab's index lists every run whose framework is `playwright-bdd`,
// newest first, and still no plain test run: `bddIndexRows`
// (public/app-logic.mjs) over event briefs, directly. The index keys on the
// run's FRAMEWORK alone — a `crucible-events` run of another framework is no
// BDD run, and neither is a run recorded under codec `playwright` that states
// no framework.
//
// Pure logic, no board and no DOM. The tab rendered from a real board is
// proven in tests/integration/bdd-index-lists-playwright-bdd-runs.test.ts.
import { describe, expect, test } from "bun:test";
import * as AppLogic from "../../public/app-logic.mjs";

interface IndexRow {
  id: string;
  timestamp: number;
  agentId: string;
  cycle: string | null;
  verdict: "pass" | "fail" | "pending";
  passed: number;
  failed: number;
  pending: number;
}

// `bddIndexRows` is exported by public/app-logic.mjs but not declared in its
// .d.mts; the cast states the shape this file reads.
const { bddIndexRows } = AppLogic as unknown as { bddIndexRows: (events: unknown[]) => IndexRow[] };

function brief(fields: Record<string, unknown>): Record<string, unknown> {
  return {
    projectKey: "proj-bdd-index-framework",
    agentId: "index-runner",
    kind: "test",
    total: 3,
    passed: 3,
    failed: 0,
    pending: 0,
    duration_ms: 10,
    hasCoverage: false,
    ...fields,
  };
}

function frameworkAloneBrief(fields: Record<string, unknown>): Record<string, unknown> {
  return {
    projectKey: "proj-bdd-index-framework-alone",
    agentId: "index-runner",
    kind: "test",
    total: 2,
    passed: 2,
    failed: 0,
    pending: 0,
    duration_ms: 10,
    hasCoverage: false,
    ...fields,
  };
}

describe("bddIndexRows lists the playwright-bdd runs", () => {
  test("two crucible-events runs of framework playwright-bdd are listed newest first; a junit run and a crucible-events run of another framework are not", () => {
    const rows = bddIndexRows([
      brief({ id: "evt-stream-bdd-older", codec: "crucible-events", framework: "playwright-bdd", tier: "e2e", timestamp: 2_000 }),
      brief({ id: "evt-junit", codec: "junit", framework: "bun-test", tier: "unit", timestamp: 4_000 }),
      brief({
        id: "evt-stream-bdd",
        codec: "crucible-events",
        framework: "playwright-bdd",
        tier: "e2e",
        timestamp: 3_000,
        total: 7,
        passed: 5,
        failed: 2,
        context: { cycleId: 77, cycle: "checkout" },
      }),
      brief({ id: "evt-stream-vitest", codec: "crucible-events", framework: "vitest", timestamp: 5_000 }),
    ]);

    expect(rows.map((r) => r.id)).toEqual(["evt-stream-bdd", "evt-stream-bdd-older"]);
    expect(rows[0]).toEqual({
      id: "evt-stream-bdd",
      timestamp: 3_000,
      agentId: "index-runner",
      cycle: "cycle 77 · checkout",
      verdict: "fail",
      passed: 5,
      failed: 2,
      pending: 0,
    });
  });

  test("a playwright-bdd run that is not a test run is not listed", () => {
    const rows = bddIndexRows([
      brief({ id: "evt-bdd-compile", kind: "compile", codec: "crucible-events", framework: "playwright-bdd", timestamp: 1_000 }),
      brief({ id: "evt-bdd-test", codec: "crucible-events", framework: "playwright-bdd", timestamp: 900 }),
    ]);
    expect(rows.map((r) => r.id)).toEqual(["evt-bdd-test"]);
  });
});

describe("the BDD index lists a run by its framework alone", () => {
  test("a migrated run and a streamed playwright-bdd run are listed; a codec-playwright run that states no framework is not", () => {
    const rows = bddIndexRows([
      frameworkAloneBrief({ id: "evt-migrated", codec: "playwright", framework: "playwright-bdd", timestamp: 2_000 }),
      frameworkAloneBrief({ id: "evt-codec-no-framework", codec: "playwright", timestamp: 4_000 }),
      frameworkAloneBrief({ id: "evt-streamed", codec: "crucible-events", framework: "playwright-bdd", timestamp: 3_000 }),
      frameworkAloneBrief({ id: "evt-codec-junit-framework", codec: "playwright", framework: "bun-test", timestamp: 5_000 }),
    ]);
    // POSITIVE — newest first, the two playwright-bdd runs alone.
    expect(rows.map((r) => r.id)).toEqual(["evt-streamed", "evt-migrated"]);
  });
});
