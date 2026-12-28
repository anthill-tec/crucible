// The default records (tests/helpers/timeline-tab-records.ts) with what the
// Timeline draws close in (storyboard F45, point 20) about CR-C's middle,
// T + 85 min, where a view fitted to CR-C and zoomed in as far as it goes
// shows five minutes: on GREEN's lane a unit run of 37 tests, 2 failed, that
// took 90 s (T + 84:30 to T + 86:00), a run at T + 84 whose length nobody
// reported, and GREEN's second session priced at $0.90, its spend reported at
// T + 84:30 ($0.30) and T + 86:30 ($0.90). Pure data, shared by the page suites
// and the e2e steps.
import { MINUTE, T, billed, defaultRecords, type Records } from "./timeline-tab-records.ts";

export const BAR_RUN = "r-close-bar";
export const TICK_RUN = "r-close-tick";

export function closeRecords(): Records {
  const records = defaultRecords();
  records.runs.push(
    {
      id: BAR_RUN,
      agentId: "green-2",
      kind: "test",
      at: T + 86 * MINUTE,
      outcome: "failed",
      lane: "role:GREEN",
      session: "s-green-2",
      cr: "CR-C",
      cycleId: 1309,
      tier: "unit",
      total: 37,
      failed: 2,
      durationMs: 90_000,
    },
    {
      id: TICK_RUN,
      agentId: "green-2",
      kind: "test",
      at: T + 84 * MINUTE,
      outcome: "passed",
      lane: "role:GREEN",
      session: "s-green-2",
      cr: "CR-C",
      cycleId: 1309,
      tier: "unit",
      total: 5,
      failed: 0,
    },
  );
  records.runs.sort((a, b) => a.at - b.at);
  const green = records.sessions.find((s) => s.id === "s-green-2")!;
  green.cost = billed(0.9);
  green.spend = [
    { at: T + 84.5 * MINUTE, cost: billed(0.3) },
    { at: T + 86.5 * MINUTE, cost: billed(0.9) },
  ];
  return records;
}
