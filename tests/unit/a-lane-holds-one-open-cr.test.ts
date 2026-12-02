// A lane holds at most one open CR: `POST /api/v2/projects/<key>/plans` for a
// CR is refused while ANOTHER CR has an open plan on the requested plan's lane.
//
// The lane:
//   - in a Solo project (its queue declares at most one track), every plan is
//     on the one lane;
//   - in a multi-track project (its queue declares more than one track), a
//     plan's lane is `normalizeTrack(plan.track)`, and a plan with no track, or
//     with the `mainline` role as its track, is on the Mainline lane.
// "Open" is `plans.status = 'open'`; every open plan counts, in any wave, in
// or out of the queue.
//
// The refusal is HTTP 409 with `code` equal to `next`'s own `in-flight` HOLD
// trigger, and a body naming the CR that holds the lane (`openCr`), its plan
// (`openPlanId`) and the lane (`lane`: the normalised track, or null for the
// Solo or Mainline lane). Its help names the two ways to free the lane —
// `cr-close --cr <open> --commit <sha>` and `abort --cr <open> --user-approved`
// — and `next`. Nothing is stored.
//
// Precedence: the wave scope answers first (400 `already-active` /
// `out-of-order`), and re-filing the SAME CR while its plan is open keeps
// `filePlan`'s own 400.
//
// The wave scope's `already-active` help stops recommending what this guard
// refuses: in a Solo project it names no other CR of the active wave to file
// instead; in a multi-track project it says to file a plan for a CR of the
// active wave on a free track — never this plan on another track, since the
// requested CR is in another wave and is refused on every track.
//
// Every board here is in process (no socket) over an in-memory store.
import { describe, test, expect, afterEach } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import type { QueueEntryInput } from "../../src/store.ts";
import { HOLD_TRIGGER_KINDS } from "../../src/next.ts";
import { bootInProcess, send as boardSend } from "../helpers/run-stream-harness.ts";

// `next`'s HOLD triggers, in their fixed precedence: the first is the one it
// answers for a lane that already holds an IN_PROGRESS cr. The refusal reuses
// that word rather than spelling a second one.
const IN_FLIGHT = HOLD_TRIGGER_KINDS[0]!;

interface QueueEntryWire {
  cr: string;
  wave: string;
  status: string;
  track?: string;
  planId?: number;
}

interface PlanWire {
  planId: number;
  cr: string;
  status: string;
  track?: string;
  wave?: string;
  cycles: { id: number; label: string; status: string }[];
}

interface AnyBody {
  ok?: boolean;
  error?: string;
  code?: string;
  help?: string[];
  openCr?: string;
  openPlanId?: number;
  lane?: string | null;
  project?: { key: string };
  entries?: QueueEntryWire[];
  plans?: PlanWire[];
  planId?: number;
  cr?: string;
  status?: string;
  track?: string;
  cycles?: { id: number; label: string; status: string }[];
  plan?: PlanWire;
}

const ORCH = "lane-guard-orchestrator";
const RELEASE = "0.9.0";
const TARGET_AT = 1_788_220_800;

// Digit-free cr ids, so an assertion about a lane or a wave number can only be
// satisfied by the lane or the wave, never by a cr id.
const HOLDER = "CR-LANE-HOLDER-ONE";
const SAME_WAVE = "CR-LANE-SAME-WAVE";
const LATER_WAVE = "CR-LANE-LATER-WAVE";
const UNQUEUED = "CR-LANE-NEVER-QUEUED";
const OTHER_TRACK = "CR-LANE-OTHER-TRACK";
const TRACKLESS = "CR-LANE-TRACKLESS";
const SECOND_TRACKLESS = "CR-LANE-SECOND-TRACKLESS";
const MAINLINE_ROLE = "CR-LANE-MAINLINE-ROLE";
const RELEASED = "CR-LANE-FILED-WITH-RELEASE";
const EARLIER_OPEN = "CR-LANE-EARLIER-OPEN";
const LATER_OPEN = "CR-LANE-LATER-OPEN";

describe("a lane holds one open CR: a second CR's plan is refused while another is open on its lane", () => {
  let handle: BoardHandle | undefined;

  afterEach(() => {
    handle?.stop();
    handle = undefined;
  });

  function boot(): void {
    handle = bootInProcess(":memory:");
  }

  async function send(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: AnyBody }> {
    const res = await boardSend(handle!, path, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const parsed: AnyBody = await res.json();
    return { status: res.status, body: parsed };
  }

  async function seed(name: string): Promise<string> {
    const created = await send("POST", "/api/v2/projects", { name });
    expect(created.status).toBe(200);
    const key = created.body.project!.key;
    const registered = await send("POST", "/api/v2/agents/register", {
      projectKey: key,
      agentId: ORCH,
      role: "ORCHESTRATOR",
    });
    expect(registered.status).toBe(200);
    return key;
  }

  /** The queue this test intends, as a full replace through the writer the
   *  bulk route delegates to. Release-less: membership is not the subject. */
  async function queue(key: string, entries: QueueEntryInput[]): Promise<QueueEntryWire[]> {
    handle!.store.replaceQueue(key, entries);
    return queueEntries(key);
  }

  async function queueEntries(key: string): Promise<QueueEntryWire[]> {
    const res = await send("GET", `/api/v2/projects/${key}/queue`);
    expect(res.status).toBe(200);
    return res.body.entries!;
  }

  function entry(entries: QueueEntryWire[], cr: string): QueueEntryWire | undefined {
    return entries.find((candidate) => candidate.cr === cr);
  }

  /** THE WRITE UNDER TEST — the plans POST, never a store call. */
  async function postPlan(
    key: string,
    cr: string,
    opts: { track?: string; wave?: string; release?: string; title?: string } = {},
  ): Promise<{ status: number; body: AnyBody }> {
    return send("POST", `/api/v2/projects/${key}/plans`, {
      agentId: ORCH,
      cr,
      ...(opts.track === undefined ? {} : { track: opts.track }),
      ...(opts.wave === undefined ? {} : { wave: opts.wave }),
      ...(opts.release === undefined ? {} : { release: opts.release }),
      ...(opts.title === undefined ? {} : { title: opts.title }),
      cycles: [{ label: `${cr} — cycle one`, kind: "red-green" }],
    });
  }

  /** A plan the board MUST accept; answers it. */
  async function openPlan(key: string, cr: string, track?: string): Promise<AnyBody> {
    const filed = await postPlan(key, cr, track === undefined ? {} : { track });
    expect(filed.status, JSON.stringify(filed.body)).toBe(201);
    expect(filed.body.status).toBe("open");
    return filed.body;
  }

  async function allPlans(key: string): Promise<PlanWire[]> {
    const res = await send("GET", `/api/v2/projects/${key}/plans`);
    expect(res.status).toBe(200);
    return res.body.plans!;
  }

  async function plansOf(key: string, cr: string): Promise<PlanWire[]> {
    const res = await send("GET", `/api/v2/projects/${key}/plans?cr=${encodeURIComponent(cr)}`);
    expect(res.status).toBe(200);
    return res.body.plans!;
  }

  async function abortPlan(key: string, planId: number): Promise<void> {
    const res = await send("POST", `/api/v2/projects/${key}/plans/${planId}/abort`, {
      agentId: ORCH,
      userApproved: true,
      reason: "the spec no longer fits this plan",
      cause: "spec-design",
      specRef: "a design note",
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.plan!.status).toBe("aborted");
  }

  /** Take every cycle of an open plan to done, then close it with a merge. */
  async function closePlan(key: string, plan: AnyBody): Promise<void> {
    for (const cycle of plan.cycles!) {
      for (const status of ["active", "done"]) {
        const moved = await send(
          "PATCH",
          `/api/v2/projects/${key}/plans/${plan.planId!}/cycles/${cycle.id}`,
          { agentId: ORCH, status },
        );
        expect(moved.status).toBe(200);
      }
    }
    const closed = await send("PATCH", `/api/v2/projects/${key}/plans/${plan.planId!}`, {
      agentId: ORCH,
      status: "closed",
      merge: { commit: `merge-of-${plan.cr!}` },
    });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    expect(closed.body.plan!.status).toBe("closed");
  }

  /** The refusal's whole contract: 409, `next`'s in-flight word, the holder,
   *  its plan and the lane. */
  function expectInFlight(
    refused: { status: number; body: AnyBody },
    holder: { cr: string; planId: number },
    lane: string | null,
  ): void {
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body.ok).toBe(false);
    expect(refused.body.code).toBe(IN_FLIGHT);
    expect(refused.body.openCr).toBe(holder.cr);
    expect(refused.body.openPlanId).toBe(holder.planId);
    expect("lane" in refused.body).toBe(true);
    expect(refused.body.lane).toEqual(lane);
    expect(typeof refused.body.error).toBe("string");
    expect(refused.body.error!.length).toBeGreaterThan(0);
  }

  // ── a Solo project: every plan is on the one lane ────────────────────────

  describe("in a Solo project every plan is on the one lane", () => {
    test("the refusal's code is next's own in-flight HOLD trigger, spelled in-flight, and never a wave-scope code", async () => {
      expect(IN_FLIGHT).toBe("in-flight");
      boot();
      const key = await seed("lane-code-is-next-word");
      await queue(key, [
        { cr: HOLDER, wave: "6", dependsOn: [] },
        { cr: SAME_WAVE, wave: "6", dependsOn: [] },
      ]);
      await openPlan(key, HOLDER);
      const refused = await postPlan(key, SAME_WAVE);
      expect(refused.body.code).toBe(IN_FLIGHT);
      expect(HOLD_TRIGGER_KINDS).toContain(refused.body.code!);
      expect(["already-active", "out-of-order"]).not.toContain(refused.body.code);
    });

    test("with A open, a plan for B in A's own wave is refused 409 in-flight naming A, its plan id and lane null, and nothing is stored", async () => {
      boot();
      const key = await seed("lane-solo-same-wave");
      await queue(key, [
        { cr: HOLDER, wave: "6", dependsOn: [] },
        { cr: SAME_WAVE, wave: "6", dependsOn: [] },
      ]);
      const holder = await openPlan(key, HOLDER);
      const plansBefore = await allPlans(key);
      const queueBefore = await queueEntries(key);

      const refused = await postPlan(key, SAME_WAVE);
      expectInFlight(refused, { cr: HOLDER, planId: holder.planId! }, null);

      // Nothing stored: the plans list and the queue read back unchanged.
      expect(await allPlans(key)).toEqual(plansBefore);
      expect(await plansOf(key, SAME_WAVE)).toEqual([]);
      const queueAfter = await queueEntries(key);
      expect(queueAfter).toEqual(queueBefore);
      expect(entry(queueAfter, SAME_WAVE)!.status).toBe("PENDING");
      expect(entry(queueAfter, HOLDER)!.status).toBe("IN_PROGRESS");
    });

    test("with A open outside the queue, a plan for B in a later queued wave the wave guard admits is refused in-flight naming A", async () => {
      boot();
      const key = await seed("lane-solo-wave-guard-admits");
      // The wave guard skips a cr the queue does not hold, so with A open
      // outside the queue nothing is IN_PROGRESS and wave 7 is the earliest
      // unfinished wave: the wave scope admits B.
      await queue(key, [{ cr: LATER_WAVE, wave: "7", dependsOn: [] }]);
      const holder = await openPlan(key, UNQUEUED);
      expect((await queueEntries(key)).filter((e) => e.status === "IN_PROGRESS")).toEqual([]);

      const refused = await postPlan(key, LATER_WAVE);
      expectInFlight(refused, { cr: UNQUEUED, planId: holder.planId! }, null);
      expect(await plansOf(key, LATER_WAVE)).toEqual([]);
    });

    test("with A open in the queue, a plan for B outside the queue is refused in-flight naming A — every open plan counts, in or out of the queue", async () => {
      boot();
      const key = await seed("lane-solo-unqueued-b");
      await queue(key, [{ cr: HOLDER, wave: "6", dependsOn: [] }]);
      const holder = await openPlan(key, HOLDER);

      const refused = await postPlan(key, UNQUEUED);
      expectInFlight(refused, { cr: HOLDER, planId: holder.planId! }, null);
      expect(await plansOf(key, UNQUEUED)).toEqual([]);
      expect(entry(await queueEntries(key), UNQUEUED)).toBeUndefined();
    });

    test("a plan filed with a release while A is open is refused in-flight, and neither the plan nor its queue registration is stored", async () => {
      boot();
      const key = await seed("lane-solo-release-path");
      const proposed = await send("POST", `/api/v2/projects/${key}/release-proposals`, {
        agentId: ORCH,
        label: RELEASE,
        targetAt: TARGET_AT,
      });
      expect(proposed.status).toBe(200);
      const holder = await openPlan(key, HOLDER);
      const queueBefore = await queueEntries(key);

      const refused = await postPlan(key, RELEASED, { release: RELEASE, wave: "1", title: "the refused one" });
      expectInFlight(refused, { cr: HOLDER, planId: holder.planId! }, null);
      expect(await plansOf(key, RELEASED)).toEqual([]);
      expect(entry(await queueEntries(key), RELEASED)).toBeUndefined();
      expect(await queueEntries(key)).toEqual(queueBefore);
    });

    test("a plan stored with track mainline and one stored with no track are on the same lane, in either order", async () => {
      boot();
      const first = await seed("lane-solo-mainline-then-none");
      const mainline = await openPlan(first, MAINLINE_ROLE, "mainline");
      const refusedNone = await postPlan(first, TRACKLESS);
      expectInFlight(refusedNone, { cr: MAINLINE_ROLE, planId: mainline.planId! }, null);

      const second = await seed("lane-solo-none-then-mainline");
      const none = await openPlan(second, TRACKLESS);
      const refusedMainline = await postPlan(second, MAINLINE_ROLE, { track: "mainline" });
      expectInFlight(refusedMainline, { cr: TRACKLESS, planId: none.planId! }, null);
    });

    test("a project whose queue declares ONE track is Solo: plans on two different tracks share the one lane and the second is refused with lane null", async () => {
      boot();
      const key = await seed("lane-solo-one-declared-track");
      await queue(key, [
        { cr: HOLDER, wave: "6", dependsOn: [], track: "track-1" },
        { cr: SAME_WAVE, wave: "6", dependsOn: [], track: "track-1" },
      ]);
      const holder = await openPlan(key, HOLDER, "track-1");

      const refused = await postPlan(key, SAME_WAVE, { track: "track-2" });
      expectInFlight(refused, { cr: HOLDER, planId: holder.planId! }, null);
      expect(await plansOf(key, SAME_WAVE)).toEqual([]);
    });

    test("where the board already holds two open plans on the lane, the refusal names the one with the LOWEST plan id", async () => {
      boot();
      const key = await seed("lane-solo-lowest-plan-id");
      // Two open plans on one lane can only predate the guard: they are
      // written past the route, straight into the store.
      const earlier = handle!.store.filePlan(key, {
        cr: EARLIER_OPEN,
        cycles: [{ label: "the earlier one", kind: "red-green" }],
      });
      const later = handle!.store.filePlan(key, {
        cr: LATER_OPEN,
        cycles: [{ label: "the later one", kind: "red-green" }],
      });
      if ("error" in earlier || "error" in later) throw new Error("the store refused a fixture plan");
      expect(earlier.planId).toBeLessThan(later.planId);

      const refused = await postPlan(key, SAME_WAVE);
      expectInFlight(refused, { cr: EARLIER_OPEN, planId: earlier.planId }, null);
      expect(refused.body.openCr).not.toBe(LATER_OPEN);
    });
  });

  // ── the refusal names the moves that free the lane ──────────────────────

  describe("the refusal's help frees the lane", () => {
    test("help names closing the holder (cr-close --cr <open> --commit), aborting it (abort --cr <open> --user-approved) and next", async () => {
      boot();
      const key = await seed("lane-help");
      await queue(key, [
        { cr: HOLDER, wave: "6", dependsOn: [] },
        { cr: SAME_WAVE, wave: "6", dependsOn: [] },
      ]);
      await openPlan(key, HOLDER);

      const refused = await postPlan(key, SAME_WAVE);
      expect(refused.status).toBe(409);
      const help = refused.body.help;
      expect(Array.isArray(help)).toBe(true);
      for (const line of help!) expect(typeof line).toBe("string");
      expect(help!.some((line) => line.includes(`cr-close --cr ${HOLDER} --commit`))).toBe(true);
      expect(help!.some((line) => line.includes(`abort --cr ${HOLDER} --user-approved`))).toBe(true);
      expect(help!.some((line) => /\bnext\b/.test(line))).toBe(true);
      // The help names the holder, never the refused cr, as the one to free.
      expect(help!.join("\n")).not.toContain(`--cr ${SAME_WAVE}`);
    });
  });

  // ── the lane frees when its plan closes or aborts ───────────────────────

  describe("a closed or aborted plan frees its lane", () => {
    test("with A's plan closed, B's plan is accepted", async () => {
      boot();
      const key = await seed("lane-freed-by-close");
      await queue(key, [
        { cr: HOLDER, wave: "6", dependsOn: [] },
        { cr: SAME_WAVE, wave: "6", dependsOn: [] },
      ]);
      const holder = await openPlan(key, HOLDER);
      // Armed on this board: while A is open, B is refused.
      expect((await postPlan(key, SAME_WAVE)).status).toBe(409);

      await closePlan(key, holder);
      const filed = await postPlan(key, SAME_WAVE);
      expect(filed.status, JSON.stringify(filed.body)).toBe(201);
      expect(filed.body.ok).toBe(true);
      expect(filed.body.cr).toBe(SAME_WAVE);
      expect(filed.body.status).toBe("open");
      expect(filed.body.code).toBeUndefined();
    });

    test("with A's plan aborted, B's plan is accepted", async () => {
      boot();
      const key = await seed("lane-freed-by-abort");
      await queue(key, [
        { cr: HOLDER, wave: "6", dependsOn: [] },
        { cr: SAME_WAVE, wave: "6", dependsOn: [] },
      ]);
      const holder = await openPlan(key, HOLDER);
      expect((await postPlan(key, SAME_WAVE)).status).toBe(409);

      await abortPlan(key, holder.planId!);
      const filed = await postPlan(key, SAME_WAVE);
      expect(filed.status, JSON.stringify(filed.body)).toBe(201);
      expect(filed.body.ok).toBe(true);
      expect(filed.body.status).toBe("open");
      expect(filed.body.code).toBeUndefined();
    });
  });

  // ── a multi-track project: a plan's lane is its normalised track ─────────

  describe("in a project whose queue declares track-1 and track-2, a plan's lane is its normalised track", () => {
    async function multiTrack(name: string): Promise<string> {
      const key = await seed(name);
      await queue(key, [
        { cr: HOLDER, wave: "6", dependsOn: [], track: "track-1" },
        { cr: SAME_WAVE, wave: "6", dependsOn: [], track: "track-1" },
        { cr: OTHER_TRACK, wave: "6", dependsOn: [], track: "track-2" },
        { cr: TRACKLESS, wave: "6", dependsOn: [] },
        { cr: SECOND_TRACKLESS, wave: "6", dependsOn: [] },
        { cr: MAINLINE_ROLE, wave: "6", dependsOn: [] },
        { cr: LATER_WAVE, wave: "7", dependsOn: [], track: "track-2" },
      ]);
      return key;
    }

    test("with A open on track-1, B on track-1 — given as track-1, 1 or Track 1 — is refused naming lane track-1", async () => {
      boot();
      const key = await multiTrack("lane-multi-same-track");
      const holder = await openPlan(key, HOLDER, "track-1");

      for (const spelling of ["track-1", "1", "Track 1"]) {
        const refused = await postPlan(key, SAME_WAVE, { track: spelling });
        expectInFlight(refused, { cr: HOLDER, planId: holder.planId! }, "track-1");
      }
      expect(await plansOf(key, SAME_WAVE)).toEqual([]);
    });

    test("with A open on track-1, B on track-2 in the same wave is accepted", async () => {
      boot();
      const key = await multiTrack("lane-multi-other-track");
      await openPlan(key, HOLDER, "track-1");
      // Armed on this board: the same lane is refused.
      expect((await postPlan(key, SAME_WAVE, { track: "track-1" })).status).toBe(409);

      const filed = await postPlan(key, OTHER_TRACK, { track: "track-2" });
      expect(filed.status, JSON.stringify(filed.body)).toBe(201);
      expect(filed.body.ok).toBe(true);
      expect(filed.body.status).toBe("open");
      expect(filed.body.code).toBeUndefined();
    });

    test("a plan with no track is on the Mainline lane: accepted beside a track-1 plan, then refused naming the open trackless plan and lane null", async () => {
      boot();
      const key = await multiTrack("lane-multi-mainline");
      await openPlan(key, HOLDER, "track-1");

      // No trackless plan is open yet: the Mainline lane is free.
      const trackless = await postPlan(key, TRACKLESS);
      expect(trackless.status, JSON.stringify(trackless.body)).toBe(201);
      expect(trackless.body.status).toBe("open");

      // Now the Mainline lane holds it: a second trackless plan is refused…
      const refusedNone = await postPlan(key, SECOND_TRACKLESS);
      expectInFlight(refusedNone, { cr: TRACKLESS, planId: trackless.body.planId! }, null);
      // …and so is a plan carrying the mainline role as its track.
      const refusedMainline = await postPlan(key, MAINLINE_ROLE, { track: "mainline" });
      expectInFlight(refusedMainline, { cr: TRACKLESS, planId: trackless.body.planId! }, null);
    });

    test("a plan on another track in ANOTHER wave is still refused by the wave guard: 400 already-active", async () => {
      boot();
      const key = await multiTrack("lane-multi-other-wave");
      await openPlan(key, HOLDER, "track-1");

      const refused = await postPlan(key, LATER_WAVE, { track: "track-2" });
      expect(refused.status).toBe(400);
      expect(refused.body.ok).toBe(false);
      expect(refused.body.code).toBe("already-active");
      expect(await plansOf(key, LATER_WAVE)).toEqual([]);
    });
  });

  // ── precedence, and the same CR ─────────────────────────────────────────

  describe("the wave scope answers first, and re-filing the same CR keeps filePlan's refusal", () => {
    test("Solo: a plan for a CR in another wave while a wave holds open work still answers 400 already-active, not in-flight", async () => {
      boot();
      const key = await seed("lane-precedence-wave-first");
      await queue(key, [
        { cr: HOLDER, wave: "6", dependsOn: [] },
        { cr: LATER_WAVE, wave: "7", dependsOn: [] },
      ]);
      await openPlan(key, HOLDER);

      const refused = await postPlan(key, LATER_WAVE);
      expect(refused.status).toBe(400);
      expect(refused.body.ok).toBe(false);
      expect(refused.body.code).toBe("already-active");
      expect(refused.body.code).not.toBe(IN_FLIGHT);
      expect(await plansOf(key, LATER_WAVE)).toEqual([]);
    });

    test("re-filing A while A's own plan is open still answers filePlan's 400 with no code, and the board holds one plan for A", async () => {
      boot();
      const key = await seed("lane-same-cr");
      await queue(key, [{ cr: HOLDER, wave: "6", dependsOn: [] }]);
      await openPlan(key, HOLDER);

      const refiled = await postPlan(key, HOLDER);
      expect(refiled.status).toBe(400);
      expect(refiled.body.ok).toBe(false);
      expect(refiled.body.error).toBe(`an open plan already exists for cr: ${HOLDER}`);
      expect(refiled.body.code).toBeUndefined();
      expect(refiled.body.openCr).toBeUndefined();
      expect((await plansOf(key, HOLDER)).length).toBe(1);
    });
  });

  // ── the wave scope's already-active help ─────────────────────────────────

  describe("already-active's help no longer recommends what the lane guard refuses", () => {
    test("in a Solo project it names no other CR of the active wave to file instead, and still names closing or aborting the open one", async () => {
      boot();
      const key = await seed("lane-hint-solo");
      await queue(key, [
        { cr: HOLDER, wave: "6", dependsOn: [] },
        { cr: SAME_WAVE, wave: "6", dependsOn: [] },
        { cr: LATER_WAVE, wave: "7", dependsOn: [] },
      ]);
      await openPlan(key, HOLDER);

      const refused = await postPlan(key, LATER_WAVE);
      expect(refused.body.code).toBe("already-active");
      const help = refused.body.help!;
      expect(help.length).toBeGreaterThan(0);
      const text = help.join("\n");
      // The move the lane guard now refuses: filing for another cr of wave 6.
      expect(text).not.toMatch(/for a cr in wave/i);
      expect(text).not.toMatch(/the active wave$/im);
      expect(text).not.toContain(SAME_WAVE);
      // The move that still frees the wave.
      expect(text).toContain(HOLDER);
      expect(text).toMatch(/clos/i);
      expect(text).toMatch(/abort/i);
    });

    test("in a multi-track project it says to file a plan for a CR of the active wave on a free track, never this plan on another track", async () => {
      boot();
      const key = await seed("lane-hint-multi");
      await queue(key, [
        { cr: HOLDER, wave: "6", dependsOn: [], track: "track-1" },
        { cr: OTHER_TRACK, wave: "6", dependsOn: [], track: "track-2" },
        { cr: LATER_WAVE, wave: "7", dependsOn: [], track: "track-2" },
      ]);
      await openPlan(key, HOLDER, "track-1");

      const refused = await postPlan(key, LATER_WAVE, { track: "track-2" });
      expect(refused.body.code).toBe("already-active");
      const help = refused.body.help!;
      expect(help.some((line) => /a plan for a cr of wave 6 on a free track/i.test(line))).toBe(true);
      // The requested CR is in wave 7, so filing it on any track is refused.
      expect(help.join("\n")).not.toMatch(/this plan on another track/i);
      expect(help.join("\n")).toContain(HOLDER);
    });
  });
});
