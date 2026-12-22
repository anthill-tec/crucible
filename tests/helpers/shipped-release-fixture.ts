// One project holding one shipped release, at fixed instants, for the suites
// that read how the board prints a date and a clock: a release proposed
// against a declared target, one CR merged into it, and the release shipped.
//
// The instants are chosen so that every zone the suites use reads them
// differently: the ship, 2026-12-19 21:49 UTC, is 2026-12-20 03:19 in
// Asia/Kolkata and 2026-12-19 13:49 in America/Los_Angeles. The target is a
// calendar date, 2026-12-27, stored as midnight UTC.
//
// Seeding moves the runtime's clock (`setSystemTime`) to stamp each record at
// its instant; the caller resets it (`setSystemTime()`) in its own teardown.
import { setSystemTime } from "bun:test";
import type { Store } from "../../src/store.ts";

export const SHIPPED_RELEASE = "1.0.1";
export const SHIPPED_RELEASE_CR = "CR-TZ-1";
/** The declared target, 2026-12-27, as the board stores it: midnight UTC, epoch seconds. */
export const SHIPPED_RELEASE_TARGET_AT = Date.UTC(2026, 11, 27) / 1000;
/** The ship, 2026-12-19 21:49 UTC, epoch milliseconds. */
export const SHIPPED_RELEASE_SHIPPED_AT_MS = Date.UTC(2026, 11, 19, 21, 49);
/** The CR's merge, 2026-12-19 20:05 UTC, epoch milliseconds. */
export const SHIPPED_RELEASE_MERGED_AT_MS = Date.UTC(2026, 11, 19, 20, 5);

const AGENT = "time-zone-orchestrator";

/** Seed the project into `store` and return its key. Leaves the clock at the ship. */
export function seedShippedRelease(store: Store, name = "time-zone-subject"): string {
  const key = crypto.randomUUID();
  store.addProject({ key, name, type: "backend", sutRoot: "/tmp/time-zone-subject" });
  store.replaceQueue(key, [
    { cr: SHIPPED_RELEASE_CR, wave: "1", dependsOn: [], release: SHIPPED_RELEASE },
  ]);
  setSystemTime(SHIPPED_RELEASE_MERGED_AT_MS - 3 * 3_600_000);
  store.recordReleaseProposal(key, AGENT, {
    label: SHIPPED_RELEASE,
    targetAt: SHIPPED_RELEASE_TARGET_AT,
  });
  const plan = store.filePlan(key, {
    cr: SHIPPED_RELEASE_CR,
    cycles: [{ label: "solo", kind: "red-green" }],
  });
  if ("error" in plan) throw new Error(`shipped-release fixture: plan refused: ${plan.error}`);
  const cycleId = store.listPlans(key).find((p) => p.cr === SHIPPED_RELEASE_CR)!.cycles[0]!.id;
  setSystemTime(SHIPPED_RELEASE_MERGED_AT_MS - 3_600_000);
  const active = store.transitionCycle(key, plan.planId, cycleId, "active");
  if ("error" in active) throw new Error(`shipped-release fixture: activate refused: ${active.error}`);
  store.recordTestEvent(key, AGENT, {
    summary: { total: 1, passed: 1, failed: 0, pending: 0, duration_ms: 1 },
    tree: [],
  });
  setSystemTime(SHIPPED_RELEASE_MERGED_AT_MS);
  const done = store.transitionCycle(key, plan.planId, cycleId, "done");
  if ("error" in done) throw new Error(`shipped-release fixture: done refused: ${done.error}`);
  const closed = store.closePlan(key, plan.planId, { commit: "abc1234" });
  if ("error" in closed) throw new Error(`shipped-release fixture: close refused: ${closed.error}`);
  setSystemTime(SHIPPED_RELEASE_SHIPPED_AT_MS);
  store.recordMilestoneEvent(key, AGENT, "release", {
    label: SHIPPED_RELEASE,
    commit: "def5678",
    releasedAt: SHIPPED_RELEASE_SHIPPED_AT_MS / 1000,
  });
  return key;
}
