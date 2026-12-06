// CR-CRU-007 §S2 — RED→GREEN transition markers (= Cycles): same projectKey
// + same agent stem (agentId with a trailing -RED|-GREEN|-FIX suffix
// stripped, case-insensitive) — a failing test run followed by a passing
// test run within 24h pairs into one marker; pass-then-pass, different stems,
// or >24h apart pair into none.
//
// `pairTransitions` (public/app-logic.mjs), driven directly as the pure
// function it is. The rendered marker and its navigation are proven in
// tests/integration/transition-markers.test.ts.
import { describe, test, expect } from "bun:test";
import * as AppLogic from "../../public/app-logic.mjs";

interface TestEventLike {
  id: string;
  projectKey: string;
  agentId: string;
  kind: "test";
  timestamp: number;
  total: number;
  passed: number;
  failed: number;
  pending: number;
}

function testEvent(overrides: Partial<TestEventLike> & Pick<TestEventLike, "id" | "agentId" | "timestamp">): TestEventLike {
  return {
    projectKey: "proj-x",
    kind: "test",
    total: 5,
    passed: 5,
    failed: 0,
    pending: 0,
    ...overrides,
  };
}

describe("pairTransitions — pure pairing logic (§S2)", () => {
  test("same projectKey + same agent stem, fail(2/5) then pass(5/5) within 24h → exactly one marker", () => {
    const t0 = Date.now();
    const redEvt = testEvent({
      id: "e-red",
      agentId: "CR-X-1-RED",
      timestamp: t0,
      total: 5,
      passed: 3,
      failed: 2,
    });
    const greenEvt = testEvent({
      id: "e-green",
      agentId: "CR-X-1-GREEN",
      timestamp: t0 + 60 * 60 * 1000, // 1h later
      total: 5,
      passed: 5,
      failed: 0,
    });

    const markers = (AppLogic as unknown as {
      pairTransitions: (events: TestEventLike[]) => Array<{
        redEvent: TestEventLike;
        greenEvent: TestEventLike;
        projectKey: string;
        stem: string;
      }>;
    }).pairTransitions([redEvt, greenEvt]);

    expect(markers.length).toBe(1);
    expect(markers[0]!.redEvent.id).toBe("e-red");
    expect(markers[0]!.greenEvent.id).toBe("e-green");
    expect(markers[0]!.projectKey).toBe("proj-x");
    expect(markers[0]!.stem).toBe("CR-X-1");
  });

  test("pass-then-pass same stem → no marker", () => {
    const t0 = Date.now();
    const pass1 = testEvent({ id: "e-pass-1", agentId: "CR-Y-1-GREEN", timestamp: t0 });
    const pass2 = testEvent({ id: "e-pass-2", agentId: "CR-Y-1-GREEN", timestamp: t0 + 1000 });

    const markers = (AppLogic as unknown as {
      pairTransitions: (events: TestEventLike[]) => unknown[];
    }).pairTransitions([pass1, pass2]);

    expect(markers.length).toBe(0);
  });

  test("fail-then-pass with DIFFERENT stems → no marker", () => {
    const t0 = Date.now();
    const redEvt = testEvent({
      id: "e-diff-red",
      agentId: "CR-Y-1-RED",
      timestamp: t0,
      total: 4,
      passed: 2,
      failed: 2,
    });
    const greenEvt = testEvent({
      id: "e-diff-green",
      agentId: "CR-Z-1-GREEN",
      timestamp: t0 + 1000,
      total: 4,
      passed: 4,
      failed: 0,
    });

    const markers = (AppLogic as unknown as {
      pairTransitions: (events: TestEventLike[]) => unknown[];
    }).pairTransitions([redEvt, greenEvt]);

    expect(markers.length).toBe(0);
  });

  test(">24h apart → no marker", () => {
    const t0 = Date.now();
    const redEvt = testEvent({
      id: "e-stale-red",
      agentId: "CR-W-1-RED",
      timestamp: t0,
      total: 3,
      passed: 1,
      failed: 2,
    });
    const greenEvt = testEvent({
      id: "e-stale-green",
      agentId: "CR-W-1-GREEN",
      timestamp: t0 + 25 * 60 * 60 * 1000, // 25h later
      total: 3,
      passed: 3,
      failed: 0,
    });

    const markers = (AppLogic as unknown as {
      pairTransitions: (events: TestEventLike[]) => unknown[];
    }).pairTransitions([redEvt, greenEvt]);

    expect(markers.length).toBe(0);
  });

  test("agent-stem matching is case-insensitive", () => {
    const t0 = Date.now();
    const redEvt = testEvent({
      id: "e-ci-red",
      agentId: "cr-x-1-red",
      timestamp: t0,
      total: 5,
      passed: 3,
      failed: 2,
    });
    const greenEvt = testEvent({
      id: "e-ci-green",
      agentId: "CR-x-1-GREEN",
      timestamp: t0 + 1000,
      total: 5,
      passed: 5,
      failed: 0,
    });

    const markers = (AppLogic as unknown as {
      pairTransitions: (events: TestEventLike[]) => unknown[];
    }).pairTransitions([redEvt, greenEvt]);

    expect(markers.length).toBe(1);
  });
});

// §S2 re-baseline (second addendum) — a streak of failing runs pairs ONCE,
// keyed on the streak's FIRST failing run and the pass that closes it.
function streakEvent(overrides: {
  id: string;
  agentId: string;
  timestamp: number;
  total: number;
  passed: number;
  failed: number;
  projectKey?: string;
}) {
  return {
    projectKey: "streak-proj",
    kind: "test" as const,
    pending: 0,
    ...overrides,
  };
}

describe("pairTransitions — a failing streak pairs once (§S2 re-baseline)", () => {
  test("(c) the pure pairTransitions export reflects the streak rule: fixture (a) collapses to ONE marker keyed on the streak's FIRST failing run and the closing pass", () => {
    const t0 = Date.now();
    const events = [
      streakEvent({ id: "pure-r1", agentId: "CR-STREAK-C-RED", timestamp: t0, total: 9, passed: 0, failed: 9 }),
      streakEvent({
        id: "pure-r2",
        agentId: "CR-STREAK-C-RED",
        timestamp: t0 + 1_000,
        total: 16,
        passed: 5,
        failed: 11,
      }),
      streakEvent({
        id: "pure-r3",
        agentId: "CR-STREAK-C-RED",
        timestamp: t0 + 2_000,
        total: 10,
        passed: 0,
        failed: 10,
      }),
      streakEvent({
        id: "pure-r4",
        agentId: "CR-STREAK-C-GREEN",
        timestamp: t0 + 3_000,
        total: 385,
        passed: 385,
        failed: 0,
      }),
    ];

    const markers = (
      AppLogic as unknown as {
        pairTransitions: (evs: unknown[]) => Array<{
          redEvent: { id: string };
          greenEvent: { id: string };
        }>;
      }
    ).pairTransitions(events);

    expect(markers.length).toBe(1);
    // RED counts must come from the streak's FIRST failing run (pure-r1),
    // never an intermediate one (pure-r2/pure-r3).
    expect(markers[0]!.redEvent.id).toBe("pure-r1");
    expect(markers[0]!.greenEvent.id).toBe("pure-r4");
  });
});
