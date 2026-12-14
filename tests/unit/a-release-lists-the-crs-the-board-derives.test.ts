// A release's CRs are DERIVED by the board, never taken from a list a caller
// typed. The design is docs/research/DN-crucible-a-releases-crs-are-derived.md.
//
// The derived list for a release label R:
//   1. every CR assigned to R — its queue entry's `release` is R, or the
//      queue's declaration journal ever declared it into R, so clearing the
//      live roadmap empties no shipped release — whose lifecycle is neither
//      SUPERSEDED nor VOID, and which has a CLOSED plan with a MERGE commit —
//      in queue order: by wave, numerically (`compareVersionLabels`), then by
//      `seq`;
//   2. then every CR named in a stored `crs` of any of R's records that has no
//      plan with a merge commit anywhere, in its stored order, once.
// `superseded` and `void` are the CRs assigned to R with that lifecycle, in
// queue order, each absent when empty. `storedCrs` is a record's own stored
// list, verbatim, only when its SET differs from the derived list's.
//
// A release POST's `crs` is never stored: it is a cross-check, answered with a
// `crs-differ` warning and a `crsDiffer` body field when the sets differ. The
// old lossy-replay refusal no longer fires, and a provenance repair corrects
// only `releasedAt` and `packages`.
//
// Every test drives the REAL router in process (`bootInProcess`) over a board
// holding real records: queue rows and closed plans written through the
// store's own writers, releases shipped through POST /api/v2/milestones, and
// reads through GET …/releases and GET …/history. A record that STORES a list
// can no longer be written by any post, so such a record — a pre-board
// backfill — is made the only way one exists now: by setting `crs` on a
// shipped record's stored payload, the field the store reads it back from.
import { describe, test, expect, afterEach } from "bun:test";
import type { Database } from "bun:sqlite";
import type { BoardHandle } from "../../src/server.ts";
import type { Store } from "../../src/store.ts";
import { bootInProcess, postJson, send } from "../helpers/run-stream-harness.ts";

const AGENT = "release-orchestrator";

// ── wire shapes ─────────────────────────────────────────────────────────────

interface PackageRefWire {
  registry: string;
  name: string;
  version: string;
}

interface ReleaseWire {
  version?: string;
  commit?: string;
  releasedAt?: number;
  crs?: string[];
  superseded?: string[];
  void?: string[];
  storedCrs?: string[];
  packages?: PackageRefWire[];
  timestamp: number;
}

interface HistoryRowWire {
  labels: string[];
  state: string;
  crCount: number;
  pendingCount: number;
  waves: { wave: string; crs: string[]; pendingCount: number }[];
}

interface WarningWire {
  code: string;
  detail: string;
}

interface CrsDifferWire {
  onlyInCall: string[];
  onlyOnBoard: string[];
}

// ── the board ───────────────────────────────────────────────────────────────

let handle: BoardHandle | undefined;

afterEach(() => {
  handle?.stop();
  handle = undefined;
});

function board(): BoardHandle {
  handle = bootInProcess();
  return handle;
}

function db(h: BoardHandle): Database {
  return (h.store as unknown as { db: Database }).db;
}

async function project(h: BoardHandle, name: string): Promise<string> {
  const key = crypto.randomUUID();
  h.store.addProject({ key, name, type: "backend", sutRoot: "/tmp" });
  const reg = await postJson(h, "/api/v2/agents/register", { projectKey: key, agentId: AGENT, role: "ORCHESTRATOR" });
  expect(reg.status).toBe(200);
  return key;
}

interface QueueRow {
  cr: string;
  wave: string;
  seq: number;
  release?: string;
  lifecycle?: "SUPERSEDED" | "VOID";
}

/** The queue, each row declaring its release, wave and position. */
function queue(store: Store, key: string, rows: QueueRow[]): void {
  store.replaceQueue(
    key,
    rows.map((row) => ({
      cr: row.cr,
      title: `${row.cr} work`,
      wave: row.wave,
      seq: row.seq,
      dependsOn: [],
      ...(row.release !== undefined ? { release: row.release } : {}),
      ...(row.lifecycle === "SUPERSEDED"
        ? { lifecycle: { state: "SUPERSEDED" as const, by: rows[0]!.cr, at: Date.now() } }
        : row.lifecycle === "VOID"
          ? { lifecycle: { state: "VOID" as const, reason: "not wanted", at: Date.now() } }
          : {}),
    })),
  );
}

/** File a one-cycle plan for `cr`, seal its cycle, and close it — with a merge
 *  commit when `commit` is given, without one when it is null. */
function closePlan(store: Store, key: string, cr: string, commit: string | null): void {
  const filed = store.filePlan(key, { cr, cycles: [{ label: "solo", kind: "red-green" }] });
  if ("error" in filed) throw new Error(`plan refused for ${cr}: ${filed.error}`);
  const cycleId = filed.cycles[0]!.id;
  for (const to of ["active", "done"] as const) {
    const moved = store.transitionCycle(key, filed.planId, cycleId, to);
    if ("error" in moved) throw new Error(`cycle ${to} refused for ${cr}: ${moved.error}`);
  }
  const closed = commit === null ? store.closePlan(key, filed.planId) : store.closePlan(key, filed.planId, { commit });
  if ("error" in closed) throw new Error(`close refused for ${cr}: ${closed.error}`);
}

/** A plan filed for `cr` and left open: work started, never merged. */
function openPlan(store: Store, key: string, cr: string): void {
  const filed = store.filePlan(key, { cr, cycles: [{ label: "solo", kind: "red-green" }] });
  if ("error" in filed) throw new Error(`plan refused for ${cr}: ${filed.error}`);
}

interface ShipFields {
  label: string;
  commit: string;
  releasedAt: number;
  crs?: string[];
  packages?: PackageRefWire[];
  repair?: boolean;
}

async function ship(h: BoardHandle, key: string, fields: ShipFields): Promise<{ status: number; body: Record<string, unknown> }> {
  return postJson(h, "/api/v2/milestones", {
    projectKey: key,
    agentId: AGENT,
    type: "release",
    label: fields.label,
    commit: fields.commit,
    releasedAt: fields.releasedAt,
    ...(fields.crs !== undefined ? { crs: fields.crs } : {}),
    ...(fields.packages !== undefined ? { packages: fields.packages } : {}),
    ...(fields.repair === true ? { repairProvenance: true } : {}),
  });
}

/** Ship a release with no `crs` and answer its record's id. */
async function shipBare(h: BoardHandle, key: string, label: string, commit: string, releasedAt: number): Promise<string> {
  const res = await ship(h, key, { label, commit, releasedAt });
  expect(res.status).toBe(201);
  return String(res.body.event);
}

/** Make the shipped record `id` a pre-board backfill that stores `crs`. */
function storeList(h: BoardHandle, id: string, crs: string[]): void {
  db(h).query(`UPDATE milestones SET payload = json_set(payload, '$.crs', json(?)) WHERE id = ?`).run(JSON.stringify(crs), id);
}

/** The `crs` a record's stored payload holds, or null when it holds none. */
function storedListOf(h: BoardHandle, id: string): string[] | null {
  const row = db(h)
    .query<{ crs: string | null }, [string]>(`SELECT json_extract(payload, '$.crs') AS crs FROM milestones WHERE id = ?`)
    .get(id);
  return row?.crs === null || row?.crs === undefined ? null : (JSON.parse(row.crs) as string[]);
}

async function releases(h: BoardHandle, key: string): Promise<ReleaseWire[]> {
  const res = await send(h, `/api/v2/projects/${key}/releases`);
  expect(res.status).toBe(200);
  return ((await res.json()) as { releases: ReleaseWire[] }).releases;
}

async function releaseOf(h: BoardHandle, key: string, label: string): Promise<ReleaseWire> {
  const held = (await releases(h, key)).filter((r) => r.version === label);
  expect(held.length).toBe(1);
  return held[0]!;
}

async function historyRow(h: BoardHandle, key: string, label: string): Promise<HistoryRowWire> {
  const res = await send(h, `/api/v2/projects/${key}/history`);
  expect(res.status).toBe(200);
  const rows = ((await res.json()) as { releases: HistoryRowWire[] }).releases;
  const row = rows.filter((r) => r.labels.includes(label));
  expect(row.length).toBe(1);
  return row[0]!;
}

function waveCrs(row: HistoryRowWire, wave: string): string[] | undefined {
  return row.waves.find((w) => w.wave === wave)?.crs;
}

function crsDifferWarnings(body: Record<string, unknown>): WarningWire[] {
  const warnings = (body.warnings ?? []) as WarningWire[];
  return warnings.filter((w) => w.code === "crs-differ");
}

/** The two sides a `crs-differ` detail names, read back out of its prose. */
function sidesOf(detail: string, label: string): { call: string[]; board: string[] } {
  const prefix = `release ${label}: --crs differs from the board's list — only in the call: `;
  expect(detail.startsWith(prefix)).toBe(true);
  const [call, onBoard] = detail.slice(prefix.length).split("; only on the board: ");
  expect(onBoard).toBeDefined();
  const list = (side: string): string[] => (side === "none" ? [] : side.split(", "));
  return { call: list(call!), board: list(onBoard!) };
}

const SHIPPED_AT = 1_790_000_000;

// ── a release shipped with no list ──────────────────────────────────────────

describe("a release shipped with no crs lists the CRs assigned to it that were merged and closed", () => {
  /**
   * Release 1.0.0's queue rows sit in waves "2" and "10" — numeric order puts
   * "2" first, text order "10" — with positions out of filing and merge order.
   * N-4's plan is open, N-8's closed without a merge, and N-7 is merged but
   * assigned to 1.1.0: none of the three shipped in 1.0.0.
   */
  async function world(h: BoardHandle): Promise<string> {
    const key = await project(h, "derived-list-no-crs");
    queue(h.store, key, [
      { cr: "N-1", wave: "10", seq: 1, release: "1.0.0" },
      { cr: "N-2", wave: "2", seq: 20, release: "1.0.0" },
      { cr: "N-3", wave: "2", seq: 10, release: "1.0.0" },
      { cr: "N-4", wave: "2", seq: 30, release: "1.0.0" },
      { cr: "N-7", wave: "2", seq: 5, release: "1.1.0" },
      { cr: "N-8", wave: "2", seq: 40, release: "1.0.0" },
    ]);
    closePlan(h.store, key, "N-1", "a1a1a1a1");
    closePlan(h.store, key, "N-2", "a2a2a2a2");
    closePlan(h.store, key, "N-3", "a3a3a3a3");
    closePlan(h.store, key, "N-7", "a7a7a7a7");
    closePlan(h.store, key, "N-8", null);
    openPlan(h.store, key, "N-4");
    await shipBare(h, key, "1.0.0", "f00d1000", SHIPPED_AT);
    return key;
  }

  test("GET …/releases answers crs in queue order — wave numerically, then seq — and no superseded, void or storedCrs", async () => {
    const h = board();
    const key = await world(h);

    const rel = await releaseOf(h, key, "1.0.0");

    expect(rel.crs).toEqual(["N-3", "N-2", "N-1"]);
    expect("superseded" in rel).toBe(false);
    expect("void" in rel).toBe(false);
    expect("storedCrs" in rel).toBe(false);
  });

  test("a shipped release none of whose CRs merged still answers crs as an empty list, never an absent key", async () => {
    const h = board();
    const key = await project(h, "derived-list-empty");
    queue(h.store, key, [{ cr: "E-1", wave: "1", seq: 1, release: "0.9.0" }]);
    openPlan(h.store, key, "E-1");
    await shipBare(h, key, "0.9.0", "f00d0900", SHIPPED_AT);

    const rel = await releaseOf(h, key, "0.9.0");

    expect("crs" in rel).toBe(true);
    expect(rel.crs).toEqual([]);
  });

  test("GET …/history counts the derived CRs as completed, in queue order, and the rest assigned to the release as pending", async () => {
    const h = board();
    const key = await world(h);

    const row = await historyRow(h, key, "1.0.0");

    expect(row.state).toBe("shipped");
    expect(row.crCount).toBe(3);
    expect(row.pendingCount).toBe(2);
    expect(waveCrs(row, "2")).toEqual(["N-3", "N-2"]);
    expect(waveCrs(row, "10")).toEqual(["N-1"]);
    expect(row.waves.flatMap((w) => w.crs)).not.toContain("N-7");
  });
});

// ── assignment outlives the live roadmap ────────────────────────────────────

describe("a CR declared into a release stays assigned to it after the live roadmap is cleared", () => {
  test("a shipped release keeps its derived list after the live roadmap is cleared, and lists no CR declared elsewhere or unmerged", async () => {
    const h = board();
    const key = await project(h, "derived-list-outlives-cleared-roadmap");
    for (const label of ["8.0.0", "8.1.0"]) {
      const proposed = await postJson(h, `/api/v2/projects/${key}/release-proposals`, {
        agentId: AGENT,
        label,
        targetAt: SHIPPED_AT,
      });
      expect(proposed.status).toBe(200);
    }
    // Each CR declared through `cr-plan`, the verb the declaration journal
    // records: J-1 and J-2 merge, J-3 never does, and K-1 merges into 8.1.0.
    for (const [cr, release] of [
      ["J-1", "8.0.0"],
      ["J-2", "8.0.0"],
      ["J-3", "8.0.0"],
      ["K-1", "8.1.0"],
    ] as const) {
      const planned = await postJson(h, `/api/v2/projects/${key}/queue/plan`, {
        agentId: AGENT,
        cr,
        release,
        wave: "1",
        title: `${cr} work`,
      });
      expect(planned.status).toBe(200);
    }
    closePlan(h.store, key, "J-1", "b1b1b1b1");
    closePlan(h.store, key, "J-2", "b2b2b2b2");
    openPlan(h.store, key, "J-3");
    closePlan(h.store, key, "K-1", "c1c1c1c1");
    const id = await shipBare(h, key, "8.0.0", "f00d8000", SHIPPED_AT);

    // The roadmap is cleared through the bulk queue post, with nothing in it.
    const cleared = await postJson(h, `/api/v2/projects/${key}/queue`, { entries: [] });
    expect(cleared.status).toBe(200);
    const live = await send(h, `/api/v2/projects/${key}/queue`);
    expect(((await live.json()) as { entries: unknown[] }).entries).toEqual([]);

    const rel = await releaseOf(h, key, "8.0.0");

    expect([...(rel.crs ?? [])].sort()).toEqual(["J-1", "J-2"]);
    expect(rel.crs).not.toContain("J-3");
    expect(rel.crs).not.toContain("K-1");
    expect("superseded" in rel).toBe(false);
    expect("void" in rel).toBe(false);
    expect("storedCrs" in rel).toBe(false);
    expect(storedListOf(h, id)).toBeNull();
  });
});

// ── superseded and void ─────────────────────────────────────────────────────

describe("a superseded or void CR assigned to a release is shown as such, never counted as shipped", () => {
  /** S-3 and S-4 have merged plans: only their lifecycle keeps them out. */
  async function world(h: BoardHandle): Promise<string> {
    const key = await project(h, "derived-list-dead-crs");
    const rows: QueueRow[] = [
      { cr: "S-1", wave: "1", seq: 1, release: "1.0.0" },
      { cr: "S-2", wave: "1", seq: 2, release: "1.0.0" },
      { cr: "S-3", wave: "1", seq: 3, release: "1.0.0" },
      { cr: "S-4", wave: "1", seq: 4, release: "1.0.0" },
      { cr: "S-5", wave: "1", seq: 5, release: "1.0.0" },
    ];
    queue(h.store, key, rows);
    closePlan(h.store, key, "S-1", "b1b1b1b1");
    closePlan(h.store, key, "S-3", "b3b3b3b3");
    closePlan(h.store, key, "S-4", "b4b4b4b4");
    queue(h.store, key, [
      rows[0]!,
      { ...rows[1]!, lifecycle: "SUPERSEDED" },
      { ...rows[2]!, lifecycle: "VOID" },
      { ...rows[3]!, lifecycle: "SUPERSEDED" },
      { ...rows[4]!, lifecycle: "VOID" },
    ]);
    await shipBare(h, key, "1.0.0", "f00d2000", SHIPPED_AT);
    return key;
  }

  test("GET …/releases lists them under superseded and void, in queue order, and not under crs", async () => {
    const h = board();
    const key = await world(h);

    const rel = await releaseOf(h, key, "1.0.0");

    expect(rel.crs).toEqual(["S-1"]);
    expect(rel.superseded).toEqual(["S-2", "S-4"]);
    expect(rel.void).toEqual(["S-3", "S-5"]);
  });

  test("GET …/history counts only the live merged CR as completed", async () => {
    const h = board();
    const key = await world(h);

    const row = await historyRow(h, key, "1.0.0");

    expect(row.crCount).toBe(1);
    expect(row.waves.flatMap((w) => w.crs)).toEqual(["S-1"]);
  });
});

// ── a record that already stores a list ─────────────────────────────────────

describe("a release record that already stores crs reads through the derived list", () => {
  /**
   * Release 2.0.0 assigns C-1 and C-2, both merged. Its stored list names
   * C-1, C-3 (merged, but assigned to 1.9.0), and the plan-less L-2, L-3 and
   * L-1 — L-3 queued under 1.9.0 with no plan, L-1 and L-2 never queued — with
   * L-2 named twice. It does not name C-2.
   */
  const STORED = ["L-2", "C-3", "C-1", "L-3", "L-1", "L-2"];

  async function world(h: BoardHandle): Promise<{ key: string; id: string }> {
    const key = await project(h, "derived-list-stored");
    queue(h.store, key, [
      { cr: "C-1", wave: "3", seq: 10, release: "2.0.0" },
      { cr: "C-2", wave: "3", seq: 20, release: "2.0.0" },
      { cr: "C-3", wave: "3", seq: 30, release: "1.9.0" },
      { cr: "L-3", wave: "3", seq: 40, release: "1.9.0" },
    ]);
    closePlan(h.store, key, "C-1", "c1c1c1c1");
    closePlan(h.store, key, "C-2", "c2c2c2c2");
    closePlan(h.store, key, "C-3", "c3c3c3c3");
    const id = await shipBare(h, key, "2.0.0", "f00d3000", SHIPPED_AT);
    storeList(h, id, STORED);
    return { key, id };
  }

  test("crs is the assigned merged CRs, then the stored list's plan-less CRs in stored order, once; a stored CR merged elsewhere is not listed", async () => {
    const h = board();
    const { key } = await world(h);

    const rel = await releaseOf(h, key, "2.0.0");

    expect(rel.crs).toEqual(["C-1", "C-2", "L-2", "L-3", "L-1"]);
    expect(rel.crs).not.toContain("C-3");
  });

  test("storedCrs carries the record's own list verbatim when its set differs from crs", async () => {
    const h = board();
    const { key } = await world(h);

    const rel = await releaseOf(h, key, "2.0.0");

    expect(rel.storedCrs).toEqual(STORED);
  });

  test("storedCrs is absent when the stored list holds the same set as crs, in whatever order", async () => {
    const h = board();
    const key = await project(h, "derived-list-stored-same-set");
    queue(h.store, key, [{ cr: "M-1", wave: "1", seq: 1, release: "2.1.0" }]);
    closePlan(h.store, key, "M-1", "d1d1d1d1");
    const id = await shipBare(h, key, "2.1.0", "f00d3100", SHIPPED_AT);
    storeList(h, id, ["P-1", "M-1"]);

    const rel = await releaseOf(h, key, "2.1.0");

    expect(rel.crs).toEqual(["M-1", "P-1"]);
    expect("storedCrs" in rel).toBe(false);
  });

  test("two records of one label carry the same crs, and only the record whose stored set differs carries storedCrs", async () => {
    const h = board();
    const key = await project(h, "derived-list-two-records");
    queue(h.store, key, [
      { cr: "D-1", wave: "1", seq: 1, release: "2.2.0" },
      { cr: "D-2", wave: "1", seq: 2, release: "2.1.9" },
    ]);
    closePlan(h.store, key, "D-1", "e1e1e1e1");
    closePlan(h.store, key, "D-2", "e2e2e2e2");
    const first = await shipBare(h, key, "2.2.0", "f00d3201", SHIPPED_AT);
    await shipBare(h, key, "2.2.0", "f00d3202", SHIPPED_AT + 60);
    storeList(h, first, ["D-2", "Q-1", "D-1"]);

    const held = (await releases(h, key)).filter((r) => r.version === "2.2.0");

    expect(held.length).toBe(2);
    const byCommit = new Map(held.map((r) => [r.commit, r]));
    expect(byCommit.get("f00d3201")!.crs).toEqual(["D-1", "Q-1"]);
    expect(byCommit.get("f00d3202")!.crs).toEqual(["D-1", "Q-1"]);
    expect(byCommit.get("f00d3201")!.storedCrs).toEqual(["D-2", "Q-1", "D-1"]);
    expect("storedCrs" in byCommit.get("f00d3202")!).toBe(false);
  });

  test("GET …/history holds the assigned CRs and the stored list's plan-less ones, all completed, and not the CR merged elsewhere", async () => {
    const h = board();
    const { key } = await world(h);

    const row = await historyRow(h, key, "2.0.0");

    expect(row.crCount).toBe(5);
    expect(row.pendingCount).toBe(0);
    const listed = row.waves.flatMap((w) => w.crs);
    expect([...listed].sort()).toEqual(["C-1", "C-2", "L-3"]);
    expect(listed).not.toContain("C-3");
  });

  test("GET …/history counts an unmerged CR assigned to a release as pending there, even when another release's stored list names it", async () => {
    const h = board();
    const key = await project(h, "derived-list-named-elsewhere");
    queue(h.store, key, [
      { cr: "K-1", wave: "1", seq: 1, release: "1.0.0" },
      { cr: "K-2", wave: "1", seq: 2, release: "1.0.0" },
    ]);
    closePlan(h.store, key, "K-1", "cdcdcdcd");
    openPlan(h.store, key, "K-2");
    const older = await shipBare(h, key, "0.9.0", "f00d0901", SHIPPED_AT - 86_400);
    storeList(h, older, ["K-2"]);
    await shipBare(h, key, "1.0.0", "f00d1001", SHIPPED_AT);

    const row = await historyRow(h, key, "1.0.0");

    expect(row.crCount).toBe(1);
    expect(row.pendingCount).toBe(1);
    expect(waveCrs(row, "1")).toEqual(["K-1"]);
    expect((await releaseOf(h, key, "1.0.0")).crs).toEqual(["K-1"]);
  });
});

// ── the ship call's crs is a cross-check ────────────────────────────────────

describe("a release POST's crs is a cross-check against the derived list, never stored", () => {
  /** Release 3.0.0 assigns F-1, merged. */
  async function world(h: BoardHandle, name: string): Promise<string> {
    const key = await project(h, name);
    queue(h.store, key, [
      { cr: "F-1", wave: "1", seq: 1, release: "3.0.0" },
      { cr: "F-2", wave: "1", seq: 2, release: "3.0.0" },
    ]);
    closePlan(h.store, key, "F-1", "f1f1f1f1");
    return key;
  }

  test("a crs matching the derived list answers no crs-differ warning and no crsDiffer, and is not stored", async () => {
    const h = board();
    const key = await world(h, "cross-check-match");

    const res = await ship(h, key, { label: "3.0.0", commit: "f00d4000", releasedAt: SHIPPED_AT, crs: ["F-1"] });

    expect(res.status).toBe(201);
    expect(res.body.ok).toBe(true);
    expect(crsDifferWarnings(res.body)).toEqual([]);
    expect("crsDiffer" in res.body).toBe(false);
    expect(storedListOf(h, String(res.body.event))).toBeNull();
    // A CR that merges after the ship joins the derived list: no snapshot of
    // the call's list holds the release back.
    closePlan(h.store, key, "F-2", "f2f2f2f2");
    const rel = await releaseOf(h, key, "3.0.0");
    expect(rel.crs).toEqual(["F-1", "F-2"]);
    expect("storedCrs" in rel).toBe(false);
  });

  test("a differing crs answers ok with a crs-differ warning naming each side, and crsDiffer, and stores nothing", async () => {
    const h = board();
    const key = await world(h, "cross-check-differ");

    const res = await ship(h, key, { label: "3.0.0", commit: "f00d4001", releasedAt: SHIPPED_AT, crs: ["X-9"] });

    expect(res.status).toBe(201);
    expect(res.body.ok).toBe(true);
    expect(crsDifferWarnings(res.body)).toEqual([
      {
        code: "crs-differ",
        detail: "release 3.0.0: --crs differs from the board's list — only in the call: X-9; only on the board: F-1",
      },
    ]);
    expect(res.body.crsDiffer).toEqual({ onlyInCall: ["X-9"], onlyOnBoard: ["F-1"] });
    expect(storedListOf(h, String(res.body.event))).toBeNull();
    const rel = await releaseOf(h, key, "3.0.0");
    expect(rel.crs).toEqual(["F-1"]);
    expect("storedCrs" in rel).toBe(false);
  });

  test("several CRs on each side are each named, comma-separated, in the detail and in crsDiffer", async () => {
    const h = board();
    const key = await project(h, "cross-check-several");
    queue(h.store, key, [
      { cr: "G-1", wave: "1", seq: 1, release: "3.1.0" },
      { cr: "G-2", wave: "1", seq: 2, release: "3.1.0" },
      { cr: "G-3", wave: "1", seq: 3, release: "3.1.0" },
    ]);
    closePlan(h.store, key, "G-1", "a0a0a0a1");
    closePlan(h.store, key, "G-2", "a0a0a0a2");
    closePlan(h.store, key, "G-3", "a0a0a0a3");

    const res = await ship(h, key, { label: "3.1.0", commit: "f00d4100", releasedAt: SHIPPED_AT, crs: ["G-1", "Y-2", "Y-1"] });

    expect(res.body.ok).toBe(true);
    const warnings = crsDifferWarnings(res.body);
    expect(warnings.length).toBe(1);
    const sides = sidesOf(warnings[0]!.detail, "3.1.0");
    expect([...sides.call].sort()).toEqual(["Y-1", "Y-2"]);
    expect([...sides.board].sort()).toEqual(["G-2", "G-3"]);
    const differ = res.body.crsDiffer as CrsDifferWire;
    expect([...differ.onlyInCall].sort()).toEqual(["Y-1", "Y-2"]);
    expect([...differ.onlyOnBoard].sort()).toEqual(["G-2", "G-3"]);
  });

  test("an empty board side reads none", async () => {
    const h = board();
    const key = await world(h, "cross-check-board-side-empty");

    const res = await ship(h, key, { label: "3.0.0", commit: "f00d4002", releasedAt: SHIPPED_AT, crs: ["F-1", "X-9"] });

    expect(res.body.ok).toBe(true);
    expect(crsDifferWarnings(res.body)).toEqual([
      {
        code: "crs-differ",
        detail: "release 3.0.0: --crs differs from the board's list — only in the call: X-9; only on the board: none",
      },
    ]);
    expect(res.body.crsDiffer).toEqual({ onlyInCall: ["X-9"], onlyOnBoard: [] });
  });

  test("an empty call side reads none", async () => {
    const h = board();
    const key = await world(h, "cross-check-call-side-empty");

    const res = await ship(h, key, { label: "3.0.0", commit: "f00d4003", releasedAt: SHIPPED_AT, crs: [] });

    expect(res.body.ok).toBe(true);
    expect(crsDifferWarnings(res.body)).toEqual([
      {
        code: "crs-differ",
        detail: "release 3.0.0: --crs differs from the board's list — only in the call: none; only on the board: F-1",
      },
    ]);
    expect(res.body.crsDiffer).toEqual({ onlyInCall: [], onlyOnBoard: ["F-1"] });
  });

  test("a post with no crs answers no crs-differ warning and no crsDiffer", async () => {
    const h = board();
    const key = await world(h, "cross-check-absent");

    const res = await ship(h, key, { label: "3.0.0", commit: "f00d4004", releasedAt: SHIPPED_AT });

    expect(res.status).toBe(201);
    expect(crsDifferWarnings(res.body)).toEqual([]);
    expect("crsDiffer" in res.body).toBe(false);
    expect((await releaseOf(h, key, "3.0.0")).crs).toEqual(["F-1"]);
  });
});

// ── no replay is refused for shrinking ──────────────────────────────────────

describe("a release POST whose crs is smaller than a record's stored list is not refused", () => {
  /** Release 4.0.0's record stores three plan-less CRs. */
  async function world(h: BoardHandle, name: string): Promise<{ key: string; id: string }> {
    const key = await project(h, name);
    const id = await shipBare(h, key, "4.0.0", "f00d5000", SHIPPED_AT);
    storeList(h, id, ["L-1", "L-2", "L-3"]);
    return { key, id };
  }

  test("a replay of the held record with a smaller crs answers ok, changed false, and leaves the stored list as it was", async () => {
    const h = board();
    const { key, id } = await world(h, "replay-smaller-same-commit");

    const res = await ship(h, key, { label: "4.0.0", commit: "f00d5000", releasedAt: SHIPPED_AT, crs: ["L-1"] });

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.changed).toBe(false);
    expect("shrink" in res.body).toBe(false);
    const differ = res.body.crsDiffer as CrsDifferWire;
    expect(differ.onlyInCall).toEqual([]);
    expect([...differ.onlyOnBoard].sort()).toEqual(["L-2", "L-3"]);
    expect(storedListOf(h, id)).toEqual(["L-1", "L-2", "L-3"]);
    const rel = await releaseOf(h, key, "4.0.0");
    expect(rel.crs).toEqual(["L-1", "L-2", "L-3"]);
  });

  test("a post of a new commit for the label with a smaller crs is recorded, and the held record's stored list is unchanged", async () => {
    const h = board();
    const { key, id } = await world(h, "replay-smaller-new-commit");

    const res = await ship(h, key, { label: "4.0.0", commit: "f00d5001", releasedAt: SHIPPED_AT + 60, crs: ["L-1"] });

    expect(res.status).toBe(201);
    expect(res.body.ok).toBe(true);
    expect(res.body.changed).toBe(true);
    expect(storedListOf(h, id)).toEqual(["L-1", "L-2", "L-3"]);
    expect(storedListOf(h, String(res.body.event))).toBeNull();
    const held = (await releases(h, key)).filter((r) => r.version === "4.0.0");
    expect(held.length).toBe(2);
    for (const rel of held) expect(rel.crs).toEqual(["L-1", "L-2", "L-3"]);
  });
});

// ── the repair writes no crs ────────────────────────────────────────────────

describe("a provenance repair corrects releasedAt and packages, and writes no crs", () => {
  const BEFORE: PackageRefWire[] = [{ registry: "npm", name: "@fixture/repair", version: "5.0.0-rc" }];
  const AFTER: PackageRefWire[] = [{ registry: "npm", name: "@fixture/repair", version: "5.0.0" }];

  async function world(h: BoardHandle, name: string): Promise<{ key: string; id: string }> {
    const key = await project(h, name);
    queue(h.store, key, [{ cr: "R-1", wave: "1", seq: 1, release: "5.0.0" }]);
    closePlan(h.store, key, "R-1", "abababab");
    const res = await ship(h, key, { label: "5.0.0", commit: "f00d6000", releasedAt: SHIPPED_AT, packages: BEFORE });
    expect(res.status).toBe(201);
    return { key, id: String(res.body.event) };
  }

  test("a matched repair carrying crs leaves a stored list unchanged, corrects releasedAt and packages, and cross-checks the crs", async () => {
    const h = board();
    const { key, id } = await world(h, "repair-stored-list");
    storeList(h, id, ["L-9"]);

    const res = await ship(h, key, {
      label: "5.0.0",
      commit: "f00d6000",
      releasedAt: SHIPPED_AT + 3_600,
      packages: AFTER,
      crs: ["R-1", "X-1"],
      repair: true,
    });

    expect(res.status).toBe(201);
    expect(res.body.ok).toBe(true);
    expect(res.body.changed).toBe(true);
    expect(storedListOf(h, id)).toEqual(["L-9"]);
    expect(crsDifferWarnings(res.body)).toEqual([
      {
        code: "crs-differ",
        detail: "release 5.0.0: --crs differs from the board's list — only in the call: X-1; only on the board: L-9",
      },
    ]);
    const rel = await releaseOf(h, key, "5.0.0");
    expect(rel.releasedAt).toBe(SHIPPED_AT + 3_600);
    expect(rel.packages).toEqual(AFTER);
    expect(rel.crs).toEqual(["R-1", "L-9"]);
    expect(rel.storedCrs).toEqual(["L-9"]);
  });

  test("a matched repair carrying crs on a record that stores none still stores none", async () => {
    const h = board();
    const { key, id } = await world(h, "repair-no-list");

    const res = await ship(h, key, {
      label: "5.0.0",
      commit: "f00d6000",
      releasedAt: SHIPPED_AT + 7_200,
      packages: AFTER,
      crs: ["R-1", "X-1"],
      repair: true,
    });

    expect(res.status).toBe(201);
    expect(res.body.changed).toBe(true);
    expect(storedListOf(h, id)).toBeNull();
    const rel = await releaseOf(h, key, "5.0.0");
    expect(rel.releasedAt).toBe(SHIPPED_AT + 7_200);
    expect(rel.packages).toEqual(AFTER);
    expect(rel.crs).toEqual(["R-1"]);
    expect("storedCrs" in rel).toBe(false);
  });
});
