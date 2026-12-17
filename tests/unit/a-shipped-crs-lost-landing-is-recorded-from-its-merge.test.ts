// A shipped CR's lost landing can be recorded from its merge.
//
// A stored release record names a CR, so the CR shipped, yet the board holds
// no landing for it: no closed plan with a merge, no `cr-merged` record (an
// older retention evicted that evidence). The surface that puts the landing
// back is the EXISTING `cr-merged` milestone, guarded: the client reads the
// merge commit's date from git and posts it as `mergedAt` (epoch SECONDS, the
// unit `releasedAt` uses), and the board makes the refusals.
//
// What this suite holds the board to, through the real routes of an
// in-process board (`:memory:` store, no socket, no live board):
//   - recorded: the landings read (`GET …/milestones?type=cr-merged`) answers
//     exactly one record for the CR, carrying its merge commit and the
//     `mergedAt` the post gave; the History still counts the CR completed in
//     its wave of the release that names it; the queue still says
//     COMPLETED_UNTRACKED (no plan is invented).
//   - refused, nothing stored, the answer naming the reason and carrying
//     help: a CR whose landing the board already holds (a closed plan with a
//     merge, or a `cr-merged` record), and a CR no stored release names that
//     has no plan.
//   - the normal close keeps working: `cr-close` closes the plan with its
//     merge commit, THEN posts `cr-merged` for that same commit with no
//     `mergedAt` — that post is stored as it is today.
//
// Every recording post here carries `mergedAt`, as the client's recording
// does; the close's own marker carries none, as `cr-close` sends it.
//
// Fixture CR ids are drawn from the synthetic namespaces (`CR-SHIPPED-*`,
// `CR-AUTH-*`), never a real board id.
import { describe, test, expect, afterEach } from "bun:test";
import type { Database } from "bun:sqlite";
import type { Store } from "../../src/store.ts";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, send as boardSend } from "../helpers/run-stream-harness.ts";
import { storeLegacyList } from "../helpers/legacy-release-list.ts";

const ORCH = "lost-landing-orchestrator";

/** Epoch SECONDS — the release's ship date, and a merge a fortnight before it. */
const RELEASED_AT = 1_765_000_000;
const MERGED_AT = 1_763_800_000;

interface MilestoneWire {
  id: string;
  type?: string;
  label?: string;
  commit?: string;
  mergedAt?: number;
  timestamp?: number;
  [key: string]: unknown;
}

interface RecoveredLandingWire {
  cr: string;
  commit: string | null;
  mergedAt: number;
  event: string;
}

interface HistoryRowWire {
  labels: string[];
  crCount: number;
  pendingCount: number;
  waves: { wave: string; crs: string[]; pendingCount: number }[];
  [key: string]: unknown;
}

interface AnyBody {
  ok?: boolean;
  error?: string;
  help?: string[];
  changed?: boolean;
  event?: string;
  project?: { key: string };
  milestones?: MilestoneWire[];
  entries?: Array<{ cr: string; status?: string; planId?: number; [key: string]: unknown }>;
  releases?: HistoryRowWire[];
  planId?: number;
  cycles?: { id: number }[];
  [key: string]: unknown;
}

interface Answer {
  status: number;
  body: AnyBody;
}

describe("a shipped CR's lost landing is recorded from its merge, through the guarded `cr-merged` milestone", () => {
  let handle: BoardHandle | undefined;

  afterEach(() => {
    handle?.stop();
    handle = undefined;
  });

  function boot(): void {
    handle = bootInProcess();
  }

  function store(): Store {
    return handle!.store;
  }

  async function request(method: string, path: string, body?: unknown): Promise<Answer> {
    const res = await boardSend(
      handle!,
      path,
      body === undefined
        ? { method }
        : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    );
    return { status: res.status, body: (await res.json()) as AnyBody };
  }

  function projectPath(key: string): string {
    return `/api/v2/projects/${key}`;
  }

  async function seedProject(name: string): Promise<string> {
    const created = await request("POST", "/api/v2/projects", { name });
    const key = created.body.project?.key;
    expect(typeof key).toBe("string");
    const registered = await request("POST", "/api/v2/agents/register", {
      projectKey: key,
      agentId: ORCH,
      role: "ORCHESTRATOR",
    });
    expect(registered.status).toBe(200);
    return key!;
  }

  async function postMilestone(key: string, body: Record<string, unknown>): Promise<Answer> {
    return request("POST", "/api/v2/milestones", { projectKey: key, agentId: ORCH, ...body });
  }

  /** The landings read: every `cr-merged` record the project holds. */
  async function landings(key: string): Promise<MilestoneWire[]> {
    const answered = await request("GET", `${projectPath(key)}/milestones?type=cr-merged`);
    expect(answered.status).toBe(200);
    return answered.body.milestones ?? [];
  }

  async function queueStatus(key: string, cr: string): Promise<string | undefined> {
    const answered = await request("GET", `${projectPath(key)}/queue`);
    expect(answered.status).toBe(200);
    return (answered.body.entries ?? []).find((entry) => entry.cr === cr)?.status;
  }

  async function historyRow(key: string, label: string): Promise<HistoryRowWire | undefined> {
    const answered = await request("GET", `${projectPath(key)}/history`);
    expect(answered.status).toBe(200);
    return (answered.body.releases ?? []).find((row) => row.labels.includes(label));
  }

  /**
   * A shipped release `label` whose stored record names `crs`, as a pre-board
   * backfill left it, with each CR queued in wave `wave` and no plan for any.
   */
  async function shipReleaseNaming(key: string, label: string, crs: readonly string[], wave: string): Promise<void> {
    store().replaceQueue(
      key,
      crs.map((cr) => ({ cr, title: `shipped in ${label}`, wave, dependsOn: [] })),
    );
    const shipped = await postMilestone(key, {
      type: "release",
      label,
      commit: `tag-${label}`,
      releasedAt: RELEASED_AT,
    });
    expect([200, 201]).toContain(shipped.status);
    storeLegacyList(store(), String(shipped.body.event), crs);
  }

  /** A plan for `cr` taken through its one cycle and closed with `commit` — the board's other landing. */
  async function closePlanWithMerge(key: string, cr: string, commit: string): Promise<void> {
    const filed = await request("POST", `${projectPath(key)}/plans`, {
      agentId: ORCH,
      cr,
      cycles: [{ label: "solo" }],
    });
    expect(filed.status).toBe(201);
    const planId = filed.body.planId!;
    const cycleId = filed.body.cycles![0]!.id;
    const cycle = `${projectPath(key)}/plans/${planId}/cycles/${cycleId}`;
    expect((await request("PATCH", cycle, { agentId: ORCH, status: "active" })).status).toBe(200);
    expect((await request("PATCH", cycle, { agentId: ORCH, status: "done" })).status).toBe(200);
    const closed = await request("PATCH", `${projectPath(key)}/plans/${planId}`, {
      agentId: ORCH,
      status: "closed",
      merge: { commit },
    });
    expect(closed.status).toBe(200);
  }

  /** Everything a refusal said, its reason and its help, as one searchable string. */
  function said(answer: Answer): string {
    return [answer.body.error ?? "", ...(answer.body.help ?? [])].join("\n");
  }

  // ── recorded ─────────────────────────────────────────────────────────────

  test("a shipped CR with no landing is recorded at its merge commit and date, and the landings read shows exactly that one landing", async () => {
    boot();
    const key = await seedProject("lost-landing-recorded");
    await shipReleaseNaming(key, "9.5.0", ["CR-SHIPPED-1", "CR-SHIPPED-2"], "4");
    expect(await landings(key)).toEqual([]);

    const recorded = await postMilestone(key, {
      type: "cr-merged",
      label: "CR-SHIPPED-1",
      commit: "6560e424",
      mergedAt: MERGED_AT,
    });

    expect(recorded.status).toBe(201);
    expect(recorded.body.ok).toBe(true);
    expect(recorded.body.changed).toBe(true);
    const held = await landings(key);
    expect(held).toHaveLength(1);
    expect(held[0]!.id).toBe(recorded.body.event!);
    expect(held[0]!.label).toBe("CR-SHIPPED-1");
    expect(held[0]!.commit).toBe("6560e424");
    expect(held[0]!.mergedAt).toBe(MERGED_AT);
    // Only the CR the post named got a landing: its release-mate is untouched.
    expect(held.some((record) => record.label === "CR-SHIPPED-2")).toBe(false);
  });

  test("a recorded landing leaves the History counting the CR completed in its wave of the release that names it", async () => {
    boot();
    const key = await seedProject("lost-landing-history");
    await shipReleaseNaming(key, "9.5.0", ["CR-SHIPPED-1"], "4");

    const recorded = await postMilestone(key, {
      type: "cr-merged",
      label: "CR-SHIPPED-1",
      commit: "6560e424",
      mergedAt: MERGED_AT,
    });
    expect([200, 201]).toContain(recorded.status);

    const row = await historyRow(key, "9.5.0");
    expect(row?.crCount).toBe(1);
    expect(row?.pendingCount).toBe(0);
    expect(row?.waves).toEqual([{ wave: "4", crs: ["CR-SHIPPED-1"], pendingCount: 0 }]);
  });

  test("a recorded landing invents no plan: the queue still says COMPLETED_UNTRACKED for the CR", async () => {
    boot();
    const key = await seedProject("lost-landing-queue");
    await shipReleaseNaming(key, "9.5.0", ["CR-SHIPPED-1"], "4");

    const recorded = await postMilestone(key, {
      type: "cr-merged",
      label: "CR-SHIPPED-1",
      commit: "6560e424",
      mergedAt: MERGED_AT,
    });
    expect([200, 201]).toContain(recorded.status);

    expect(await queueStatus(key, "CR-SHIPPED-1")).toBe("COMPLETED_UNTRACKED");
    const plans = await request("GET", `${projectPath(key)}/plans?cr=CR-SHIPPED-1`);
    expect(plans.status).toBe(200);
    expect(plans.body.plans).toEqual([]);
  });

  // ── refused, nothing stored ──────────────────────────────────────────────

  test("a CR whose landing the board holds as a closed plan with a merge is refused, naming the CR and the landing held, and nothing is stored", async () => {
    boot();
    const key = await seedProject("lost-landing-held-by-plan");
    await shipReleaseNaming(key, "9.5.0", ["CR-SHIPPED-1"], "4");
    await closePlanWithMerge(key, "CR-SHIPPED-1", "abc0001");

    const refused = await postMilestone(key, {
      type: "cr-merged",
      label: "CR-SHIPPED-1",
      commit: "feed123",
      mergedAt: MERGED_AT,
    });

    expect(refused.status).toBe(409);
    expect(refused.body.ok).toBe(false);
    expect(refused.body.error).toContain("CR-SHIPPED-1");
    expect(refused.body.error).toMatch(/landing/i);
    expect(refused.body.error).toMatch(/already/i);
    expect(refused.body.help?.length ?? 0).toBeGreaterThan(0);
    expect(said(refused)).toMatch(/plan|cr-merged/);
    expect(await landings(key)).toEqual([]);
  });

  test("a CR whose landing the board holds as a `cr-merged` record is refused, naming the CR and the landing held, and the held record stays the only one", async () => {
    boot();
    const key = await seedProject("lost-landing-held-by-record");
    await shipReleaseNaming(key, "9.5.0", ["CR-SHIPPED-1"], "4");
    const first = await postMilestone(key, {
      type: "cr-merged",
      label: "CR-SHIPPED-1",
      commit: "6560e424",
      mergedAt: MERGED_AT,
    });
    expect([200, 201]).toContain(first.status);

    const refused = await postMilestone(key, {
      type: "cr-merged",
      label: "CR-SHIPPED-1",
      commit: "03eae7c6",
      mergedAt: MERGED_AT + 86_400,
    });

    expect(refused.status).toBe(409);
    expect(refused.body.ok).toBe(false);
    expect(refused.body.error).toContain("CR-SHIPPED-1");
    expect(refused.body.error).toMatch(/landing/i);
    expect(refused.body.error).toMatch(/already/i);
    expect(refused.body.help?.length ?? 0).toBeGreaterThan(0);
    expect(said(refused)).toMatch(/cr-merged/);
    const held = await landings(key);
    expect(held.map((record) => [record.label, record.commit])).toEqual([["CR-SHIPPED-1", "6560e424"]]);
  });

  test("a CR no stored release names, with no plan, is refused, naming the CR and that no release names it, and nothing is stored", async () => {
    boot();
    const key = await seedProject("lost-landing-unnamed");
    await shipReleaseNaming(key, "9.5.0", ["CR-SHIPPED-1"], "4");

    const refused = await postMilestone(key, {
      type: "cr-merged",
      label: "CR-AUTH-2",
      commit: "c73ab388",
      mergedAt: MERGED_AT,
    });

    expect(refused.status).toBe(409);
    expect(refused.body.ok).toBe(false);
    expect(refused.body.error).toContain("CR-AUTH-2");
    expect(refused.body.error).toMatch(/release/i);
    expect(refused.body.help?.length ?? 0).toBeGreaterThan(0);
    expect(said(refused)).toMatch(/release/i);
    expect(await landings(key)).toEqual([]);
  });

  test("a CR on a board holding no release at all is refused as one no stored release names, and nothing is stored", async () => {
    boot();
    const key = await seedProject("lost-landing-no-release");

    const refused = await postMilestone(key, {
      type: "cr-merged",
      label: "CR-AUTH-3",
      commit: "b6bba3e4",
      mergedAt: MERGED_AT,
    });

    expect(refused.status).toBe(409);
    expect(refused.body.ok).toBe(false);
    expect(refused.body.error).toContain("CR-AUTH-3");
    expect(refused.body.error).toMatch(/release/i);
    expect(refused.body.help?.length ?? 0).toBeGreaterThan(0);
    expect(await landings(key)).toEqual([]);
  });

  // ── the normal close keeps working ───────────────────────────────────────

  test("the close's own marker is stored: a plan closed with its merge commit, then `cr-merged` for that commit, for a CR no release names", async () => {
    boot();
    const key = await seedProject("lost-landing-close-control");
    await closePlanWithMerge(key, "CR-AUTH-4", "9cce51ff");

    const marker = await postMilestone(key, {
      type: "cr-merged",
      label: "CR-AUTH-4",
      commit: "9cce51ff",
    });

    expect(marker.status).toBe(201);
    expect(marker.body.ok).toBe(true);
    const held = await landings(key);
    expect(held.map((record) => [record.id, record.label, record.commit])).toEqual([
      [marker.body.event!, "CR-AUTH-4", "9cce51ff"],
    ]);
  });

  // ── a closed CR's missing marker, reposted from its merge ──────────────────

  test("a closed CR whose marker is missing records it from its plan's own merge commit — the full sha of the abbreviation the plan holds — though no release names it", async () => {
    boot();
    const key = await seedProject("lost-landing-close-remedy");
    await closePlanWithMerge(key, "CR-AUTH-5", "9cce51ff");
    expect(await landings(key)).toEqual([]);

    const reposted = await postMilestone(key, {
      type: "cr-merged",
      label: "CR-AUTH-5",
      commit: "9cce51ff0123456789abcdef0123456789abcdef",
      mergedAt: MERGED_AT,
    });

    expect(reposted.status).toBe(201);
    expect(reposted.body.ok).toBe(true);
    const held = await landings(key);
    expect(held.map((record) => [record.id, record.label, record.commit, record.mergedAt])).toEqual([
      [reposted.body.event!, "CR-AUTH-5", "9cce51ff0123456789abcdef0123456789abcdef", MERGED_AT],
    ]);
  });

  test("a closed CR's marker reposted a second time from the same merge is refused as a landing the board holds as a `cr-merged` record, and the first stays the only one", async () => {
    boot();
    const key = await seedProject("lost-landing-close-remedy-twice");
    await closePlanWithMerge(key, "CR-AUTH-6", "9cce51ff");
    const first = await postMilestone(key, {
      type: "cr-merged",
      label: "CR-AUTH-6",
      commit: "9cce51ff",
      mergedAt: MERGED_AT,
    });
    expect(first.status).toBe(201);

    const again = await postMilestone(key, {
      type: "cr-merged",
      label: "CR-AUTH-6",
      commit: "9cce51ff",
      mergedAt: MERGED_AT,
    });

    expect(again.status).toBe(409);
    expect(again.body.error).toContain("CR-AUTH-6");
    expect(again.body.error).toContain("a cr-merged record");
    expect((await landings(key)).map((record) => record.id)).toEqual([first.body.event!]);
  });

  // ── malformed, nothing stored ─────────────────────────────────────────────────────

  for (const [name, label] of [
    ["no label", undefined],
    ["an empty label", ""],
  ] as const) {
    test(`a landing posted with ${name} is refused 400 as malformed, naming \`label\`, and nothing is stored`, async () => {
      boot();
      const key = await seedProject("lost-landing-no-label");
      await shipReleaseNaming(key, "9.5.0", ["CR-SHIPPED-1"], "4");

      const refused = await postMilestone(key, {
        type: "cr-merged",
        ...(label !== undefined ? { label } : {}),
        commit: "6560e424",
        mergedAt: MERGED_AT,
      });

      expect(refused.status).toBe(400);
      expect(refused.body.ok).toBe(false);
      expect(refused.body.error).toContain("`label`");
      expect(refused.body.help?.length ?? 0).toBeGreaterThan(0);
      expect(await landings(key)).toEqual([]);
    });
  }

  for (const [name, mergedAt] of [
    ["a string", String(MERGED_AT)],
    ["a negative number", -1],
    ["a fraction", MERGED_AT + 0.5],
    ["null", null],
  ] as const) {
    test(`a landing whose \`mergedAt\` is ${name} is refused 400 as malformed, and nothing is stored — not even a plain marker`, async () => {
      boot();
      const key = await seedProject("lost-landing-malformed-merged-at");
      await shipReleaseNaming(key, "9.5.0", ["CR-SHIPPED-1"], "4");

      const refused = await postMilestone(key, {
        type: "cr-merged",
        label: "CR-SHIPPED-1",
        commit: "6560e424",
        mergedAt,
      });

      expect(refused.status).toBe(400);
      expect(refused.body.ok).toBe(false);
      expect(refused.body.error).toContain("`mergedAt`");
      expect(refused.body.help?.length ?? 0).toBeGreaterThan(0);
      expect(await landings(key)).toEqual([]);
    });
  }

  // ── the landing reads at its merge date ─────────────────────────────────────────

  test("a recorded landing reads at its merge date, behind a marker stored after its merge, on the milestones read and the by-id read", async () => {
    boot();
    const key = await seedProject("lost-landing-time");
    await shipReleaseNaming(key, "9.5.0", ["CR-SHIPPED-1"], "4");
    const recorded = await postMilestone(key, {
      type: "cr-merged",
      label: "CR-SHIPPED-1",
      commit: "6560e424",
      mergedAt: MERGED_AT,
    });
    expect(recorded.status).toBe(201);
    await closePlanWithMerge(key, "CR-AUTH-7", "03eae7c6");
    const marker = await postMilestone(key, { type: "cr-merged", label: "CR-AUTH-7", commit: "03eae7c6" });
    expect(marker.status).toBe(201);

    const held = await landings(key);
    expect(held.map((record) => [record.id, record.timestamp === MERGED_AT * 1000])).toEqual([
      [marker.body.event!, false],
      [recorded.body.event!, true],
    ]);
    const byId = await request("GET", `/api/v2/events/${recorded.body.event!}`);
    expect(byId.status).toBe(200);
    expect((byId.body as unknown as { event: MilestoneWire }).event.timestamp).toBe(MERGED_AT * 1000);
  });

  test("a landing stored at the time it was recorded — as the dev board's nine are — reads at its merge date without being re-recorded", async () => {
    boot();
    const key = await seedProject("lost-landing-stored-earlier");
    await shipReleaseNaming(key, "9.5.0", ["CR-SHIPPED-1"], "4");
    const recorded = await postMilestone(key, {
      type: "cr-merged",
      label: "CR-SHIPPED-1",
      commit: "6560e424",
      mergedAt: MERGED_AT,
    });
    expect(recorded.status).toBe(201);
    // The row as a board before this read stored it: at the post's own instant.
    const recordedAt = RELEASED_AT * 1000 + 86_400_000;
    const db = (store() as unknown as { db: Database }).db;
    expect(
      db.query("UPDATE milestones SET timestamp = ? WHERE id = ?").run(recordedAt, recorded.body.event!).changes,
    ).toBe(1);
    await closePlanWithMerge(key, "CR-AUTH-8", "03eae7c6");
    const marker = await postMilestone(key, { type: "cr-merged", label: "CR-AUTH-8", commit: "03eae7c6" });
    expect(marker.status).toBe(201);

    const held = await landings(key);
    expect(held.map((record) => [record.id, record.timestamp])).toEqual([
      [marker.body.event!, held[0]!.timestamp],
      [recorded.body.event!, MERGED_AT * 1000],
    ]);
    const byId = await request("GET", `/api/v2/events/${recorded.body.event!}`);
    expect((byId.body as unknown as { event: MilestoneWire }).event.timestamp).toBe(MERGED_AT * 1000);
  });

  // ── the closed-plans read answers the recovered landing ────────────────────────

  test("the closed-plans read answers a recovered landing beside the closed plans — its CR, commit and merge date — and not a closed CR's reposted marker", async () => {
    boot();
    const key = await seedProject("lost-landing-closed-read");
    await shipReleaseNaming(key, "9.5.0", ["CR-SHIPPED-1", "CR-SHIPPED-2"], "4");
    const second = await postMilestone(key, {
      type: "cr-merged",
      label: "CR-SHIPPED-2",
      commit: "03eae7c6",
      mergedAt: MERGED_AT + 60,
    });
    const first = await postMilestone(key, {
      type: "cr-merged",
      label: "CR-SHIPPED-1",
      commit: "6560e424",
      mergedAt: MERGED_AT,
    });
    await closePlanWithMerge(key, "CR-AUTH-9", "9cce51ff");
    const reposted = await postMilestone(key, {
      type: "cr-merged",
      label: "CR-AUTH-9",
      commit: "9cce51ff",
      mergedAt: MERGED_AT + 120,
    });
    expect([first.status, second.status, reposted.status]).toEqual([201, 201, 201]);

    const closed = await request("GET", `${projectPath(key)}/plans?status=closed`);
    expect(closed.status).toBe(200);
    expect((closed.body.plans as { cr: string }[]).map((plan) => plan.cr)).toEqual(["CR-AUTH-9"]);
    expect(closed.body.recoveredLandings as RecoveredLandingWire[]).toEqual([
      { cr: "CR-SHIPPED-1", commit: "6560e424", mergedAt: MERGED_AT, event: first.body.event! },
      { cr: "CR-SHIPPED-2", commit: "03eae7c6", mergedAt: MERGED_AT + 60, event: second.body.event! },
    ]);
    const one = await request("GET", `${projectPath(key)}/plans?status=closed&cr=CR-SHIPPED-2`);
    expect(one.body.recoveredLandings as RecoveredLandingWire[]).toEqual([
      { cr: "CR-SHIPPED-2", commit: "03eae7c6", mergedAt: MERGED_AT + 60, event: second.body.event! },
    ]);
  });
});
