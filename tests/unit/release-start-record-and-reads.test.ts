// A release is STARTED once its branch is cut: the board records the start on
// the release's own proposal record, and its two reads carry it.
//
// The contract under test:
//
//   POST /api/v2/projects/<key>/release-proposals/<label>/start
//        body {agentId, commit}
//
//   - the first start answers 200
//       {ok: true, changed: true, release: {label, startedAt, startCommit}}
//     with `startedAt` in epoch SECONDS, set by the board, and `startCommit`
//     the commit given;
//   - a repeat start, with any commit, answers 200 `changed: false` with the
//     EXISTING start, and stores nothing;
//   - a label with a delivered record answers 409, `error`
//       "release <label> has shipped; a shipped release does not start";
//   - a label with no live proposal answers 404, `error`
//       "release <label> is not proposed; release-propose it first"
//     and `help` ["release-propose --label <label> --target <YYYY-MM-DD>"];
//   - nothing is stored on a refusal, and the shipped check runs first.
//
// The fields are written on the live proposal record (no new milestone type),
// and deliberately not as `commit`: a started release stays a proposal. A
// re-proposal with a new target carries both fields forward; the ship, which
// updates the same record, keeps them. `GET …/release-proposals` and
// `GET …/history` (each release row) carry `startedAt` and `startCommit` when
// set, and neither key otherwise.
//
// UNIT: every request is handed to the in-process board's own request
// handler over a `:memory:` store — no socket, no process, no timer.
import { describe, test, expect, afterEach } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import type { Store } from "../../src/store.ts";
import type { RunEvent } from "../../src/types.ts";
import { bootInProcess, send } from "../helpers/run-stream-harness.ts";

const ORCH = "release-starter-1";
const LABEL = "2.0.0";
const TARGET_AT = 1_789_171_200; // 2026-09-11
const NEW_TARGET_AT = TARGET_AT + 14 * 86_400;
const SHIPPED_AT = 1_790_000_000;
const FIRST_COMMIT = "1111111111111111111111111111111111111111";
const SECOND_COMMIT = "2222222222222222222222222222222222222222";
const SHIP_COMMIT = "5151515151515151515151515151515151515151";
const MERGE_COMMIT = "a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0";
const CR = "WIDGET-7";

interface StartedRelease {
  label?: string;
  startedAt?: number;
  startCommit?: string;
  [key: string]: unknown;
}

interface ProposalWire {
  label: string;
  targetAt?: number;
  startedAt?: number;
  startCommit?: string;
  [key: string]: unknown;
}

interface HistoryRowWire {
  labels: string[];
  state: string;
  startedAt?: number;
  startCommit?: string;
  [key: string]: unknown;
}

interface AnyBody {
  ok: boolean;
  changed?: boolean;
  error?: string;
  help?: string[];
  release?: StartedRelease;
  proposals?: ProposalWire[];
  releases?: Array<HistoryRowWire & { version?: string }>;
  project?: { key: string };
  [key: string]: unknown;
}

function startPath(key: string, label: string): string {
  return `/api/v2/projects/${key}/release-proposals/${label}/start`;
}

/** Every release record the project holds for `label`, retired ones included. */
function recordsFor(store: Store, key: string, label: string): RunEvent[] {
  return store.listMilestonesByType(key, null).filter((record) => record.label === label);
}

/** File a one-cycle plan for `cr`, run its cycle to done, and close it with a
 *  merge commit — a merged CR, which is what puts its release in the history. */
function mergeCr(store: Store, key: string, cr: string, commit: string): void {
  const filed = store.filePlan(key, { cr, cycles: [{ label: "solo", kind: "red-green" }] });
  if ("error" in filed) throw new Error(`plan refused for ${cr}: ${filed.error}`);
  const cycleId = filed.cycles[0]!.id;
  for (const to of ["active", "done"] as const) {
    const moved = store.transitionCycle(key, filed.planId, cycleId, to);
    if ("error" in moved) throw new Error(`cycle ${to} refused for ${cr}: ${moved.error}`);
  }
  const closed = store.closePlan(key, filed.planId, { commit });
  if ("error" in closed) throw new Error(`close refused for ${cr}: ${closed.error}`);
}

/** The epoch-SECONDS window a board-set time taken between two instants falls in. */
function secondsWindow(beforeMs: number, afterMs: number): { low: number; high: number } {
  return { low: Math.floor(beforeMs / 1000), high: Math.ceil(afterMs / 1000) };
}

describe("a release is started on its own record, and its reads carry the start", () => {
  let handle: BoardHandle | undefined;

  afterEach(() => {
    handle?.stop();
    handle = undefined;
  });

  function boot(): BoardHandle {
    handle = bootInProcess(":memory:");
    return handle;
  }

  async function post(path: string, body: unknown): Promise<{ status: number; body: AnyBody }> {
    const res = await send(handle!, path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as AnyBody };
  }

  async function get(path: string): Promise<{ status: number; body: AnyBody }> {
    const res = await send(handle!, path);
    return { status: res.status, body: (await res.json()) as AnyBody };
  }

  async function seedProject(): Promise<string> {
    const created = await post("/api/v2/projects", { name: `release-start-${crypto.randomUUID()}` });
    expect(created.status).toBe(200);
    const key = created.body.project!.key;
    const registered = await post("/api/v2/agents/register", {
      projectKey: key,
      agentId: ORCH,
      role: "ORCHESTRATOR",
    });
    expect(registered.status).toBe(200);
    return key;
  }

  async function propose(key: string, label: string, targetAt: number): Promise<void> {
    const proposed = await post(`/api/v2/projects/${key}/release-proposals`, {
      agentId: ORCH,
      label,
      targetAt,
    });
    expect(proposed.status, JSON.stringify(proposed.body)).toBe(200);
  }

  /** Propose `label`, plan `CR` into it and merge that CR — so the history
   *  read holds a row for the release before it has shipped. */
  async function proposeWithMergedWork(key: string, label: string): Promise<void> {
    await propose(key, label, TARGET_AT);
    const planned = await post(`/api/v2/projects/${key}/queue/plan`, {
      agentId: ORCH,
      cr: CR,
      release: label,
      wave: 3,
      title: "work merged into the release being started",
    });
    expect(planned.status, JSON.stringify(planned.body)).toBe(200);
    mergeCr(handle!.store, key, CR, MERGE_COMMIT);
  }

  async function proposalOf(key: string, label: string): Promise<ProposalWire | undefined> {
    const read = await get(`/api/v2/projects/${key}/release-proposals`);
    expect(read.status).toBe(200);
    return (read.body.proposals ?? []).find((p) => p.label === label);
  }

  async function historyRowOf(key: string, label: string): Promise<HistoryRowWire | undefined> {
    const read = await get(`/api/v2/projects/${key}/history`);
    expect(read.status).toBe(200);
    return (read.body.releases ?? []).find((row) => row.labels.includes(label));
  }

  // ── The first start ───────────────────────────────────────────────────────

  test("the first start answers 200 changed:true with the label, the board's start time in epoch seconds and the commit given", async () => {
    boot();
    const key = await seedProject();
    await proposeWithMergedWork(key, LABEL);

    const before = Date.now();
    const started = await post(startPath(key, LABEL), { agentId: ORCH, commit: FIRST_COMMIT });
    const after = Date.now();

    expect(started.status, JSON.stringify(started.body)).toBe(200);
    expect(started.body.ok).toBe(true);
    expect(started.body.changed).toBe(true);
    const release = started.body.release!;
    expect(Object.keys(release).sort()).toEqual(["label", "startCommit", "startedAt"]);
    expect(release.label).toBe(LABEL);
    expect(release.startCommit).toBe(FIRST_COMMIT);
    const { low, high } = secondsWindow(before, after);
    expect(typeof release.startedAt).toBe("number");
    expect(release.startedAt!).toBeGreaterThanOrEqual(low);
    expect(release.startedAt!).toBeLessThanOrEqual(high);
  });

  test("after the first start, the proposals read and the history row both carry the start", async () => {
    boot();
    const key = await seedProject();
    await proposeWithMergedWork(key, LABEL);

    const started = await post(startPath(key, LABEL), { agentId: ORCH, commit: FIRST_COMMIT });
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    const startedAt = started.body.release!.startedAt!;

    const proposal = await proposalOf(key, LABEL);
    expect(proposal).toBeDefined();
    expect(proposal!.startedAt).toBe(startedAt);
    expect(proposal!.startCommit).toBe(FIRST_COMMIT);
    // The proposal it was before is otherwise untouched: its target survives.
    expect(proposal!.targetAt).toBe(TARGET_AT);

    const row = await historyRowOf(key, LABEL);
    expect(row).toBeDefined();
    expect(row!.startedAt).toBe(startedAt);
    expect(row!.startCommit).toBe(FIRST_COMMIT);
    // NEGATIVE: the start is not a ship — the row is still unshipped.
    expect(row!.state).not.toBe("shipped");
    expect("shippedAt" in row!).toBe(false);
  });

  test("the start is written on the release's own live record: one record, the same id, no new type", async () => {
    boot();
    const key = await seedProject();
    await propose(key, LABEL, TARGET_AT);
    const store = handle!.store;
    const before = recordsFor(store, key, LABEL);
    expect(before.length).toBe(1);

    const started = await post(startPath(key, LABEL), { agentId: ORCH, commit: FIRST_COMMIT });
    expect(started.status, JSON.stringify(started.body)).toBe(200);

    const after = recordsFor(store, key, LABEL);
    expect(after.length).toBe(1);
    expect(after[0]!.id).toBe(before[0]!.id);
    expect(after[0]!.type).toBe("release");
    expect((after[0] as RunEvent & { startCommit?: string }).startCommit).toBe(FIRST_COMMIT);
    expect((after[0] as RunEvent & { startedAt?: number }).startedAt).toBe(started.body.release!.startedAt!);
    // Deliberately not `commit`: that would read the release as shipped.
    expect(after[0]!.commit).toBeUndefined();
  });

  // ── A repeat start ────────────────────────────────────────────────────────

  test("a repeat start with a different commit answers changed:false with the FIRST start and stores nothing", async () => {
    boot();
    const key = await seedProject();
    await proposeWithMergedWork(key, LABEL);
    const store = handle!.store;

    const first = await post(startPath(key, LABEL), { agentId: ORCH, commit: FIRST_COMMIT });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const firstRelease = first.body.release!;
    const held = recordsFor(store, key, LABEL);

    const repeat = await post(startPath(key, LABEL), { agentId: ORCH, commit: SECOND_COMMIT });

    expect(repeat.status, JSON.stringify(repeat.body)).toBe(200);
    expect(repeat.body.ok).toBe(true);
    expect(repeat.body.changed).toBe(false);
    expect(repeat.body.release).toEqual({
      label: LABEL,
      startedAt: firstRelease.startedAt!,
      startCommit: FIRST_COMMIT,
    });
    // Nothing stored: the label's records are exactly what they were.
    expect(recordsFor(store, key, LABEL)).toEqual(held);
    const proposal = await proposalOf(key, LABEL);
    expect(proposal!.startCommit).toBe(FIRST_COMMIT);
    expect(proposal!.startedAt).toBe(firstRelease.startedAt!);
    const row = await historyRowOf(key, LABEL);
    expect(row!.startCommit).toBe(FIRST_COMMIT);
  });

  test("a repeat start with the same commit also answers changed:false and the label keeps one record", async () => {
    boot();
    const key = await seedProject();
    await propose(key, LABEL, TARGET_AT);
    const store = handle!.store;

    const first = await post(startPath(key, LABEL), { agentId: ORCH, commit: FIRST_COMMIT });
    expect(first.status).toBe(200);
    const repeat = await post(startPath(key, LABEL), { agentId: ORCH, commit: FIRST_COMMIT });

    expect(repeat.status).toBe(200);
    expect(repeat.body.changed).toBe(false);
    expect(repeat.body.release).toEqual(first.body.release!);
    expect(recordsFor(store, key, LABEL).length).toBe(1);
  });

  // ── The refusals ──────────────────────────────────────────────────────────

  test("a shipped label answers 409 with the shipped error, and nothing is stored", async () => {
    boot();
    const key = await seedProject();
    await proposeWithMergedWork(key, LABEL);
    const store = handle!.store;
    store.recordMilestoneEvent(key, ORCH, "release", {
      label: LABEL,
      commit: SHIP_COMMIT,
      releasedAt: SHIPPED_AT,
    });
    const held = recordsFor(store, key, LABEL);

    const refused = await post(startPath(key, LABEL), { agentId: ORCH, commit: FIRST_COMMIT });

    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body.ok).toBe(false);
    expect(refused.body.error).toBe(`release ${LABEL} has shipped; a shipped release does not start`);
    expect("release" in refused.body).toBe(false);
    expect(recordsFor(store, key, LABEL)).toEqual(held);
    const row = await historyRowOf(key, LABEL);
    expect(row!.state).toBe("shipped");
    expect("startedAt" in row!).toBe(false);
    expect("startCommit" in row!).toBe(false);
  });

  test("an unproposed label answers 404 with the not-proposed error and the release-propose help, and nothing is stored", async () => {
    boot();
    const key = await seedProject();
    // Another label IS proposed, so the refusal is about THIS label alone.
    await propose(key, "1.9.0", TARGET_AT);
    const store = handle!.store;
    const allBefore = store.listMilestonesByType(key, null);

    const refused = await post(startPath(key, LABEL), { agentId: ORCH, commit: FIRST_COMMIT });

    expect(refused.status, JSON.stringify(refused.body)).toBe(404);
    expect(refused.body.ok).toBe(false);
    expect(refused.body.error).toBe(`release ${LABEL} is not proposed; release-propose it first`);
    expect(refused.body.help).toEqual([`release-propose --label ${LABEL} --target <YYYY-MM-DD>`]);
    expect("release" in refused.body).toBe(false);
    expect(recordsFor(store, key, LABEL)).toEqual([]);
    expect(store.listMilestonesByType(key, null)).toEqual(allBefore);
    const other = await proposalOf(key, "1.9.0");
    expect("startedAt" in other!).toBe(false);
    expect("startCommit" in other!).toBe(false);
  });

  test("a shipped label that was never proposed answers 409, not 404 — the shipped check runs first", async () => {
    boot();
    const key = await seedProject();
    const store = handle!.store;
    // Shipped straight through the record door, with no proposal ever made.
    store.recordMilestoneEvent(key, ORCH, "release", {
      label: LABEL,
      commit: SHIP_COMMIT,
      releasedAt: SHIPPED_AT,
    });
    expect((await proposalOf(key, LABEL))).toBeUndefined();
    const held = recordsFor(store, key, LABEL);

    const refused = await post(startPath(key, LABEL), { agentId: ORCH, commit: FIRST_COMMIT });

    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body.ok).toBe(false);
    expect(refused.body.error).toBe(`release ${LABEL} has shipped; a shipped release does not start`);
    expect(recordsFor(store, key, LABEL)).toEqual(held);
  });

  // ── A started release stays a proposal ────────────────────────────────────

  test("a started release stays a proposal: it is in release-proposals and not in /releases", async () => {
    boot();
    const key = await seedProject();
    await proposeWithMergedWork(key, LABEL);

    const started = await post(startPath(key, LABEL), { agentId: ORCH, commit: FIRST_COMMIT });
    expect(started.status, JSON.stringify(started.body)).toBe(200);

    const proposals = await get(`/api/v2/projects/${key}/release-proposals`);
    expect((proposals.body.proposals ?? []).map((p) => p.label)).toEqual([LABEL]);
    const releases = await get(`/api/v2/projects/${key}/releases`);
    expect(releases.status).toBe(200);
    expect((releases.body.releases ?? []).map((r) => r.version)).toEqual([]);
  });

  test("a re-proposal with a new target keeps the start on the record it writes", async () => {
    boot();
    const key = await seedProject();
    await proposeWithMergedWork(key, LABEL);

    const started = await post(startPath(key, LABEL), { agentId: ORCH, commit: FIRST_COMMIT });
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    const startedAt = started.body.release!.startedAt!;

    await propose(key, LABEL, NEW_TARGET_AT);

    const proposal = await proposalOf(key, LABEL);
    expect(proposal!.targetAt).toBe(NEW_TARGET_AT);
    expect(proposal!.startedAt).toBe(startedAt);
    expect(proposal!.startCommit).toBe(FIRST_COMMIT);
    const row = await historyRowOf(key, LABEL);
    expect(row!.startedAt).toBe(startedAt);
    expect(row!.startCommit).toBe(FIRST_COMMIT);
    // The start survives on the new record, so a further start still repeats it.
    const repeat = await post(startPath(key, LABEL), { agentId: ORCH, commit: SECOND_COMMIT });
    expect(repeat.status).toBe(200);
    expect(repeat.body.changed).toBe(false);
    expect(repeat.body.release).toEqual({ label: LABEL, startedAt, startCommit: FIRST_COMMIT });
  });

  test("the ship, which updates the same record, keeps the start: the shipped history row still carries it", async () => {
    boot();
    const key = await seedProject();
    await proposeWithMergedWork(key, LABEL);

    const started = await post(startPath(key, LABEL), { agentId: ORCH, commit: FIRST_COMMIT });
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    const startedAt = started.body.release!.startedAt!;

    handle!.store.recordMilestoneEvent(key, ORCH, "release", {
      label: LABEL,
      commit: SHIP_COMMIT,
      releasedAt: SHIPPED_AT,
    });

    const row = await historyRowOf(key, LABEL);
    expect(row!.state).toBe("shipped");
    expect(row!.startedAt).toBe(startedAt);
    expect(row!.startCommit).toBe(FIRST_COMMIT);
  });

  // ── A release never started ──────────────────────────────────────────────

  test("a never-started release's proposal and history row carry neither field", async () => {
    boot();
    const key = await seedProject();
    await proposeWithMergedWork(key, LABEL);

    const proposal = await proposalOf(key, LABEL);
    expect(proposal).toBeDefined();
    expect(proposal!.targetAt).toBe(TARGET_AT);
    expect("startedAt" in proposal!).toBe(false);
    expect("startCommit" in proposal!).toBe(false);

    const row = await historyRowOf(key, LABEL);
    expect(row).toBeDefined();
    expect("startedAt" in row!).toBe(false);
    expect("startCommit" in row!).toBe(false);
  });

  test("starting one release leaves another, never started, without either field", async () => {
    boot();
    const key = await seedProject();
    await proposeWithMergedWork(key, LABEL);
    await propose(key, "2.1.0", NEW_TARGET_AT);

    const started = await post(startPath(key, LABEL), { agentId: ORCH, commit: FIRST_COMMIT });
    expect(started.status, JSON.stringify(started.body)).toBe(200);

    const other = await proposalOf(key, "2.1.0");
    expect(other).toBeDefined();
    expect("startedAt" in other!).toBe(false);
    expect("startCommit" in other!).toBe(false);
  });
});
