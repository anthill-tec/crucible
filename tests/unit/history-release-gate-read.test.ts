// The History read carries a release's release gate.
//
// `GET /api/v2/projects/<key>/history` answers one row per release, and each
// row's `workflows[]` entry for its label gains `releaseGate`: the release's
// gate runs, NEWEST FIRST, each one as its NEWEST snapshot. A gate run is
// every `release-gate` record sharing a `releaseGate.gateRun`; its snapshots
// are filed through `POST /api/v2/milestones` as the gate goes.
//
// Wire shape this file reads: `releaseGate` is an array with one entry per
// gate run, and each entry carries its newest snapshot's `releaseGate` fields
// (gateRun, base, outcome, stages, fixes, stopped, …) at its top level. An
// entry may carry more (when it was filed, say); the assertions match the
// snapshot's fields and allow extra ones.
//
// A release with no release-gate record carries none, and one release's
// records never appear under another.
//
// The fixture files each release's records through the real routes on an
// in-process board (no socket, a `:memory:` store), with the clock set by
// `setSystemTime` so every snapshot has its own instant. Each release is
// proposed, gated, then shipped, so the History lists every one of them.
import { describe, test, expect, afterEach } from "bun:test";
import { setSystemTime } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, send } from "../helpers/run-stream-harness.ts";

const CALLER = "release-gate-history";
const TARGET_AT = 1_797_768_000; // 2026-12-20
const T0 = Date.UTC(2026, 11, 16, 2, 0, 0);
const MIN = 60_000;

interface Answer {
  status: number;
  body: Record<string, unknown> & { ok?: boolean; project?: { key: string } };
}

interface HistoryWorkflowWire {
  label: string;
  releaseGate?: Record<string, unknown>[];
  [key: string]: unknown;
}

interface HistoryReleaseWire {
  labels: string[];
  workflows: HistoryWorkflowWire[];
}

const handles: BoardHandle[] = [];

afterEach(() => {
  while (handles.length > 0) handles.pop()?.stop();
  setSystemTime();
});

function boot(): BoardHandle {
  const handle = bootInProcess();
  handles.push(handle);
  return handle;
}

async function call(board: BoardHandle, method: string, path: string, body?: unknown): Promise<Answer> {
  const res = await send(board, path, {
    method,
    ...(body !== undefined
      ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
      : {}),
  });
  return { status: res.status, body: (await res.json()) as Answer["body"] };
}

async function seedProject(board: BoardHandle, name: string): Promise<string> {
  const created = await call(board, "POST", "/api/v2/projects", { name });
  const key = created.body.project?.key;
  if (typeof key !== "string") throw new Error(`project ${name} was not created: ${JSON.stringify(created.body)}`);
  const registered = await call(board, "POST", "/api/v2/agents/register", {
    projectKey: key,
    agentId: CALLER,
    role: "ORCHESTRATOR",
  });
  expect(registered.status).toBe(200);
  return key;
}

async function at<T>(ms: number, act: () => Promise<T>): Promise<T> {
  setSystemTime(ms);
  return act();
}

async function propose(board: BoardHandle, key: string, label: string): Promise<void> {
  const proposed = await call(board, "POST", `/api/v2/projects/${key}/release-proposals`, {
    agentId: CALLER,
    label,
    targetAt: TARGET_AT,
  });
  expect(proposed.status).toBe(200);
}

async function ship(board: BoardHandle, key: string, label: string, commit: string, atMs: number): Promise<void> {
  const shipped = await at(atMs, () =>
    call(board, "POST", "/api/v2/milestones", {
      projectKey: key,
      agentId: CALLER,
      type: "release",
      label,
      commit,
      releasedAt: Math.floor(atMs / 1000),
    }),
  );
  expect([200, 201]).toContain(shipped.status);
}

async function fileSnapshot(
  board: BoardHandle,
  key: string,
  label: string,
  atMs: number,
  releaseGate: Record<string, unknown>,
): Promise<void> {
  const filed = await at(atMs, () =>
    call(board, "POST", "/api/v2/milestones", {
      projectKey: key,
      agentId: CALLER,
      type: "release-gate",
      label,
      releaseGate,
    }),
  );
  expect(filed.status).toBe(201);
}

async function workflowOf(board: BoardHandle, key: string, label: string): Promise<HistoryWorkflowWire> {
  const read = await call(board, "GET", `/api/v2/projects/${key}/history`);
  expect(read.status).toBe(200);
  const releases = (read.body.releases ?? []) as HistoryReleaseWire[];
  const row = releases.find((r) => r.labels.includes(label));
  if (row === undefined) throw new Error(`the History lists no release ${label}: ${JSON.stringify(releases)}`);
  const workflow = row.workflows.find((w) => w.label === label);
  if (workflow === undefined) throw new Error(`release ${label} has no workflow of its own`);
  return workflow;
}

// ── one release's gate runs, each filed as several snapshots ────────────────

/** The first run: it stops at review. Three snapshots, the last one stopped. */
const STOPPED_RUN = "gr-20261216T020000Z-aa01";
const stoppedRunSnapshots: Record<string, unknown>[] = [
  {
    gateRun: STOPPED_RUN,
    base: "8b7a736f",
    baseTag: "v0.8.2",
    noMistakesRun: "nm-01JF3QZ8W4",
    outcome: "running",
    stages: [{ stage: "intent", status: "passed", durationMs: 4100 }],
    fixes: [],
    stopped: [],
  },
  {
    gateRun: STOPPED_RUN,
    base: "8b7a736f",
    baseTag: "v0.8.2",
    noMistakesRun: "nm-01JF3QZ8W4",
    outcome: "running",
    stages: [
      { stage: "intent", status: "passed", durationMs: 4100 },
      { stage: "rebase", status: "passed", durationMs: 1300 },
    ],
    fixes: [],
    stopped: [],
  },
  {
    gateRun: STOPPED_RUN,
    base: "8b7a736f",
    baseTag: "v0.8.2",
    noMistakesRun: "nm-01JF3QZ8W4",
    outcome: "stopped",
    stages: [
      { stage: "intent", status: "passed", durationMs: 4100 },
      { stage: "rebase", status: "passed", durationMs: 1300 },
      { stage: "review", status: "failed", durationMs: 224_000 },
    ],
    fixes: [{ sha: "a1b2c3d4", subject: "docs: correct the install line" }],
    stopped: [
      {
        id: "F-1",
        step: "review",
        severity: "error",
        file: "src/release.ts",
        description: "the tag is computed before the version bump is committed",
      },
    ],
  },
];

/** The second run, the resumed one: it passes. Two snapshots, the last one passed. */
const PASSED_RUN = "gr-20261216T030000Z-bb02";
const passedRunSnapshots: Record<string, unknown>[] = [
  {
    gateRun: PASSED_RUN,
    base: "8b7a736f",
    noMistakesRun: "nm-01JF3QZ8W4",
    outcome: "running",
    stages: [
      { stage: "intent", status: "passed", durationMs: 3900 },
      { stage: "rebase", status: "passed", durationMs: 1100 },
      { stage: "review", status: "passed", durationMs: 180_000 },
      { stage: "test", status: "passed", durationMs: 400_000 },
      { stage: "document", status: "skipped" },
      { stage: "lint", status: "passed", durationMs: 20_000 },
      { stage: "release-checks", status: "passed", durationMs: 60_000 },
      { stage: "verification", status: "running" },
    ],
    fixes: [],
    stopped: [],
  },
  {
    gateRun: PASSED_RUN,
    base: "8b7a736f",
    noMistakesRun: "nm-01JF3QZ8W4",
    outcome: "passed",
    stages: [
      { stage: "intent", status: "passed", durationMs: 3900 },
      { stage: "rebase", status: "passed", durationMs: 1100 },
      { stage: "review", status: "passed", durationMs: 180_000 },
      { stage: "test", status: "passed", durationMs: 400_000 },
      { stage: "document", status: "skipped" },
      { stage: "lint", status: "passed", durationMs: 20_000 },
      { stage: "release-checks", status: "passed", durationMs: 60_000 },
      { stage: "verification", status: "passed", durationMs: 2_100_000 },
    ],
    fixes: [],
    stopped: [],
  },
];

/** Another release's one run, filed between the two runs above. */
const OTHER_RUN = "gr-20261216T024500Z-cc03";
const otherReleaseSnapshot: Record<string, unknown> = {
  gateRun: OTHER_RUN,
  base: "1d2e3f40",
  outcome: "stopped",
  stages: [{ stage: "intent", status: "failed", durationMs: 2000 }],
  fixes: [],
  stopped: [{ id: "F-7", step: "intent", severity: "error", file: "", description: "the intent names no CR" }],
};

/**
 * 0.9.0: two gate runs (three snapshots, then two). 0.9.1: one run of its own,
 * filed in the middle of 0.9.0's. 0.8.0: shipped with no release-gate record.
 */
async function seedReleases(board: BoardHandle, key: string): Promise<void> {
  await at(T0, () => propose(board, key, "0.9.0"));
  await at(T0, () => propose(board, key, "0.9.1"));
  await ship(board, key, "0.8.0", "0808080808", T0 + MIN);
  for (const [i, snapshot] of stoppedRunSnapshots.entries()) {
    await fileSnapshot(board, key, "0.9.0", T0 + (10 + i) * MIN, snapshot);
  }
  await fileSnapshot(board, key, "0.9.1", T0 + 20 * MIN, otherReleaseSnapshot);
  for (const [i, snapshot] of passedRunSnapshots.entries()) {
    await fileSnapshot(board, key, "0.9.0", T0 + (30 + i) * MIN, snapshot);
  }
  await ship(board, key, "0.9.0", "0909090909", T0 + 60 * MIN);
  await ship(board, key, "0.9.1", "0919191919", T0 + 70 * MIN);
}

describe("the History workflow carries the release's release gate", () => {
  test("a release with two gate runs carries both, newest first, each as its newest snapshot", async () => {
    const board = boot();
    const key = await seedProject(board, "history-release-gate-runs");
    await seedReleases(board, key);

    const workflow = await workflowOf(board, key, "0.9.0");

    const runs = workflow.releaseGate ?? [];
    expect(runs.map((run) => run.gateRun)).toEqual([PASSED_RUN, STOPPED_RUN]);
    expect(runs[0]).toMatchObject(passedRunSnapshots[1]!);
    expect(runs[1]).toMatchObject(stoppedRunSnapshots[2]!);
    expect(runs.map((run) => run.outcome)).toEqual(["passed", "stopped"]);
  });

  test("another release's records never appear under it, and that release carries only its own run", async () => {
    const board = boot();
    const key = await seedProject(board, "history-release-gate-isolated");
    await seedReleases(board, key);

    const gated = await workflowOf(board, key, "0.9.0");
    const other = await workflowOf(board, key, "0.9.1");

    expect((gated.releaseGate ?? []).map((run) => run.gateRun)).not.toContain(OTHER_RUN);
    expect((other.releaseGate ?? []).map((run) => run.gateRun)).toEqual([OTHER_RUN]);
    expect((other.releaseGate ?? [])[0]).toMatchObject(otherReleaseSnapshot);
  });

  test("a release with no release-gate record carries none, beside a release that carries its runs", async () => {
    const board = boot();
    const key = await seedProject(board, "history-release-gate-none");
    await seedReleases(board, key);

    const ungated = await workflowOf(board, key, "0.8.0");
    const gated = await workflowOf(board, key, "0.9.0");

    expect(ungated.releaseGate ?? []).toEqual([]);
    expect((gated.releaseGate ?? []).length).toBe(2);
  });

  test("a run carries the head of its newest snapshot, not the head an earlier snapshot was filed on", async () => {
    const board = boot();
    const key = await seedProject(board, "history-release-gate-head");
    const firstHead = "8b7a736f0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f";
    const fixedHead = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
    await at(T0, () => propose(board, key, "0.9.0"));
    await fileSnapshot(board, key, "0.9.0", T0 + 10 * MIN, { ...passedRunSnapshots[0]!, head: firstHead });
    await fileSnapshot(board, key, "0.9.0", T0 + 11 * MIN, {
      ...passedRunSnapshots[1]!,
      fixes: [{ sha: fixedHead, subject: "docs: correct the install line" }],
      head: fixedHead,
    });
    await ship(board, key, "0.9.0", fixedHead, T0 + 60 * MIN);

    const runs = (await workflowOf(board, key, "0.9.0")).releaseGate ?? [];

    expect(runs.map((run) => [run.gateRun, run.outcome, run.head])).toEqual([[PASSED_RUN, "passed", fixedHead]]);
  });
});
