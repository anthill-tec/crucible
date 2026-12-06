// The BDD tab's index lists every run whose framework is `playwright-bdd` — a
// run streamed in `crucible-events` — newest first, and still no plain test
// run. The index keys on the run's FRAMEWORK: a `crucible-events` run of
// another framework is no BDD run.
//
// Proven here on the BDD tab of the production shell, mounted against a real
// board (tests/helpers/served-app.ts) holding the runs as each path stores
// them: two streamed playwright-bdd runs, a JUnit run and a streamed run of
// another framework. The pure `bddIndexRows` is proven in
// tests/unit/bdd-index-rows-list-runs-by-framework.test.ts.
//
// SAFETY: every board is in process (no socket) on ":memory:".
import { afterEach, describe, expect, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import {
  bootInProcess,
  closeStream,
  eventLine,
  openRun,
  postJson,
  register,
  sendBatch,
} from "../helpers/run-stream-harness.ts";
import { mountServedApp, restoreRealFetch, settleServedApp } from "../helpers/served-app.ts";

// ── The BDD tab on a real board ───────────────────────────────────────────

const handles: BoardHandle[] = [];

afterEach(async () => {
  await restoreRealFetch();
  while (handles.length > 0) handles.pop()?.stop();
});

const AGENT = "index-board-runner";

async function streamRun(handle: BoardHandle, key: string, framework: string, text: string): Promise<string> {
  const runId = await openRun(handle, key, AGENT, { tier: "e2e", stack: "bun", framework });
  const batch = await sendBatch(handle, runId, { projectKey: key, agentId: AGENT, from: 0, data: text });
  expect(batch.status, JSON.stringify(batch.body)).toBe(200);
  const closed = await closeStream(handle, key, AGENT, runId);
  expect(closed.status, JSON.stringify(closed.body)).toBe(200);
  return closed.body.event as string;
}

const ONE_SCENARIO_STREAM =
  eventLine({ event: "run-start", total: 1 }) +
  eventLine({
    event: "test-end",
    id: "pay-chromium",
    name: "Pay by card",
    suite: "Checkout",
    file: "features/checkout.feature",
    browser: "chromium",
    status: "pass",
    duration_ms: 12,
    steps: [{ name: "Given a cart holding one book", status: "pass", duration_ms: 12 }],
  }) +
  eventLine({ event: "run-end", total: 1, passed: 1, failed: 0, pending: 0, duration_ms: 12 });

const ONE_VITEST_STREAM =
  eventLine({ event: "run-start", total: 1 }) +
  eventLine({ event: "test-end", id: "adds", name: "adds", suite: "math", file: "math.test.ts", status: "pass", duration_ms: 1 }) +
  eventLine({ event: "run-end", total: 1, passed: 1, failed: 0, pending: 0, duration_ms: 1 });

const OLDER_SCENARIO_STREAM =
  eventLine({ event: "run-start", total: 1 }) +
  eventLine({
    event: "test-end",
    id: "borrow-chromium",
    name: "Borrow a book",
    suite: "Library",
    file: "features/library.feature",
    browser: "chromium",
    status: "pass",
    duration_ms: 2,
    steps: [{ name: "Given a library card", status: "pass", duration_ms: 2 }],
  }) +
  eventLine({ event: "run-end", total: 1, passed: 1, failed: 0, pending: 0, duration_ms: 2 });

const JUNIT_XML =
  '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<testsuites tests="1" failures="0"><testsuite name="math" tests="1" failures="0">' +
  '<testcase name="adds" classname="math" time="0.001"/></testsuite></testsuites>\n';

async function ingest(handle: BoardHandle, body: Record<string, unknown>): Promise<string> {
  const res = await postJson(handle, "/api/v2/runs", { agentId: AGENT, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.event as string;
}

describe("the BDD tab lists the playwright-bdd runs", () => {
  test("on a real board: the two streamed playwright-bdd runs are listed newest first; the junit run and the vitest stream are not", async () => {
    const handle = bootInProcess();
    handles.push(handle);
    const key = crypto.randomUUID();
    handle.store.addProject({ key, name: "bdd-index-board", type: "frontend", sutRoot: "/tmp/bdd-index-board" });
    await register(handle, key, AGENT);

    const olderBddId = await streamRun(handle, key, "playwright-bdd", OLDER_SCENARIO_STREAM);
    await Bun.sleep(5);
    const junitId = await ingest(handle, { projectKey: key, codec: "junit", data: JUNIT_XML, tier: "unit", stack: "bun", framework: "bun-test" });
    await Bun.sleep(5);
    const vitestId = await streamRun(handle, key, "vitest", ONE_VITEST_STREAM);
    await Bun.sleep(5);
    const bddId = await streamRun(handle, key, "playwright-bdd", ONE_SCENARIO_STREAM);

    await mountServedApp(handle, `/p/${key}`);
    const tab = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="workspace-tab"]')).find(
      (t) => (t.textContent ?? "").trim() === "BDD",
    );
    expect(tab).toBeDefined();
    tab!.click();
    await settleServedApp();

    const pane = document.querySelector<HTMLElement>('[data-testid="workspace-bdd"]');
    expect(pane).not.toBeNull();
    const ids = Array.from(pane!.querySelectorAll<HTMLElement>('[data-testid="bdd-index-row"]')).map(
      (r) => r.getAttribute("data-run-id") ?? "",
    );
    expect(ids).toEqual([bddId, olderBddId]);
    expect(ids).not.toContain(junitId);
    expect(ids).not.toContain(vitestId);
  });
});
