// Feature: the Workflow tab's release history judges a release against its
// target by calendar days in the board's zone, as the forecast does
// (DN-crucible-analytics §8; the board's `[server] time_zone`).
//
// - A shipped release: the ship's local day against the target's calendar
//   date. A ship at 23:00 local the day before the target is one day ahead;
//   a ship on the target's day, whatever its UTC instant, is on target.
// - An unshipped release reads behind only once its target day is over in the
//   board's zone, and not while the target day is still under way.
//
// The release line is read from a real in-process board (`createBoard`, no
// socket, ":memory:") whose own `crucible.toml` sets the zone, so the setting
// reaches the page through `GET /api/v2/health`'s `timeZone` as it does in
// use. Why no fake proves it: only a real board shows the zone it reads and
// the release records it composes the history from reaching the same line.
// The browser's zone is UTC throughout, so a page reading the browser's zone
// instead of the board's fails.
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import type { Store } from "../../src/store.ts";
import { installChartLibraryFake } from "../helpers/chart-library-fake";
import { bootInProcess } from "../helpers/run-stream-harness.ts";
import { mountServedApp, restoreRealFetch, settleServedApp } from "../helpers/served-app.ts";
import { restoreServerLimitsFixture, serverConfigDir, writeRaw } from "../helpers/server-limits-fixture.ts";

const RELEASE = "1.2.0";
const AGENT = "history-target-orchestrator";
/** The declared target, 2026-12-27, as the board stores it: midnight UTC, epoch seconds. */
const TARGET_AT = Date.UTC(2026, 11, 27) / 1000;
const ORIGINAL_TZ = process.env.TZ;

let board: BoardHandle | undefined;

afterEach(async () => {
  await restoreRealFetch();
  board?.stop();
  board = undefined;
  setSystemTime();
  restoreServerLimitsFixture();
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

function textOf(el: Element | null | undefined): string {
  return (el?.textContent ?? "").replace(/\s+/g, " ").trim();
}

function ok<T extends object>(result: T): Exclude<T, { error: string }> {
  if ("error" in result) throw new Error(`store op refused: ${String((result as { error: string }).error)}`);
  return result as Exclude<T, { error: string }>;
}

/**
 * A project proposing 1.2.0 against 2026-12-27, with CR-HT-A merged on 12-20
 * and CR-HT-B still pending; shipped at `shipIso` when one is given.
 */
function seed(store: Store, shipIso?: string): string {
  const key = crypto.randomUUID();
  store.addProject({ key, name: "history-target", type: "backend", sutRoot: "/tmp/history-target" });
  setSystemTime(new Date("2026-12-18T09:00:00.000Z"));
  store.recordReleaseProposal(key, AGENT, { label: RELEASE, targetAt: TARGET_AT });
  store.upsertQueueEntry(key, { cr: "CR-HT-A", release: RELEASE, wave: "1", title: "merged", points: 5 });
  store.upsertQueueEntry(key, { cr: "CR-HT-B", release: RELEASE, wave: "1", title: "pending", points: 3 });
  setSystemTime(new Date("2026-12-20T09:00:00.000Z"));
  const filed = ok(store.filePlan(key, { cr: "CR-HT-A", cycles: [{ label: "c1", kind: "red-green" }] }));
  ok(store.transitionCycle(key, filed.planId, filed.cycles[0]!.id, "active"));
  setSystemTime(new Date("2026-12-20T10:00:00.000Z"));
  ok(store.transitionCycle(key, filed.planId, filed.cycles[0]!.id, "done"));
  ok(store.closePlan(key, filed.planId, { commit: "abc1234" }));
  if (shipIso !== undefined) {
    setSystemTime(new Date(shipIso));
    store.recordMilestoneEvent(key, AGENT, "release", {
      label: RELEASE,
      commit: "def5678",
      releasedAt: Date.parse(shipIso) / 1000,
    });
  }
  return key;
}

/** A real board in `zone`, the browser in UTC, read at `nowIso`: 1.2.0's history line. */
async function historyLine(zone: string, nowIso: string, shipIso?: string): Promise<string> {
  process.env.TZ = "UTC";
  board?.stop();
  writeRaw(serverConfigDir(), `[server]\nhost = "127.0.0.1"\ntime_zone = "${zone}"\n`);
  board = bootInProcess();
  const key = seed(board.store, shipIso);
  setSystemTime(new Date(nowIso));

  await mountServedApp(board, `/p/${key}`, installChartLibraryFake);
  const tab = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="workspace-tab"]')).find(
    (el) => textOf(el) === "Workflow",
  );
  expect(tab).toBeDefined();
  tab!.click();
  await settleServedApp();

  const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="history-release"]')).filter(
    (row) => row.getAttribute("data-release") === RELEASE,
  );
  expect(rows).toHaveLength(1);
  return textOf(rows[0]!.querySelector('[data-testid="history-release-toggle"]'));
}

describe("a shipped release is judged by the ship's local day against the target's date", () => {
  test("in Asia/Kolkata a ship at 23:00 local on 12-26 is one day ahead of a 12-27 target, not on target", async () => {
    // 17:30 UTC on 12-26 is 23:00 on 12-26 in Kolkata.
    const line = await historyLine("Asia/Kolkata", "2026-12-28T06:00:00.000Z", "2026-12-26T17:30:00.000Z");
    expect(line).toContain("target 12-27, −1 day");
    expect(line).not.toContain("on target");
  });

  test("in America/Los_Angeles a ship at 20:00 local on 12-27, already 12-28 in UTC, is on target, not a day late", async () => {
    // 04:00 UTC on 12-28 is 20:00 on 12-27 in Los Angeles.
    const line = await historyLine("America/Los_Angeles", "2026-12-29T20:00:00.000Z", "2026-12-28T04:00:00.000Z");
    expect(line).toContain("target 12-27, on target");
    expect(line).not.toContain("+1 day");
  });
});

describe("an unshipped release reads behind only once its target day is over in the board's zone", () => {
  test("in Asia/Kolkata it is not behind at 10:00 local on 12-27, its target day, and is behind at 00:30 local on 12-28", async () => {
    // 04:30 UTC on 12-27 is 10:00 on 12-27 in Kolkata.
    const onTheDay = await historyLine("Asia/Kolkata", "2026-12-27T04:30:00.000Z");
    expect(onTheDay).toContain("target 12-27");
    expect(onTheDay).not.toContain("behind");

    // 19:00 UTC on 12-27 is 00:30 on 12-28 in Kolkata.
    await restoreRealFetch();
    const dayAfter = await historyLine("Asia/Kolkata", "2026-12-27T19:00:00.000Z");
    expect(dayAfter).toContain("target 12-27 (behind)");
  });
});
