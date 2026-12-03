// `next` and the plans route's lane guard agree on a CR's lane.
//
// The plans route refuses a second CR's plan 409 `in-flight` while another
// CR's plan is open on the lane the new plan would take (`openLaneHolder`,
// src/store.ts). `next`'s own `in-flight` HOLD must name exactly that holder:
// for every project shape below, `GET …/next` answers HOLD with
// `trigger {kind: "in-flight", cr: <holder>}` exactly when filing the plan of
// the CR it names, from the same lane, is refused 409 `in-flight` naming the
// holder; otherwise it answers NEXT for that CR, and the filing succeeds.
//
// The lane asked about is `next`'s `track`, or none; the plan for the second
// CR is filed with that same `track`, or none. A Solo or one-track project has
// one lane. A queue entry that derives IN_PROGRESS while its plan sits on
// another lane holds nothing on its queue track.
//
// Each test drives one shape and one scope on a fresh in-process board: the
// queue is written through the writer the bulk queue route delegates to, the
// holder's plan is filed through `POST …/plans`, `next` is read, then the
// second CR's plan is filed through `POST …/plans` (the guard).
//
// Every fixture is synthetic.
import { describe, test, expect, afterEach } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import type { QueueEntryInput } from "../../src/store.ts";
import { bootInProcess, send as boardSend } from "../helpers/run-stream-harness.ts";

interface AnyBody {
  ok?: boolean;
  error?: string;
  code?: string;
  decision?: string;
  cr?: string;
  reason?: string;
  trigger?: Record<string, unknown>;
  openCr?: string;
  openPlanId?: number;
  lane?: string | null;
  planId?: number;
  status?: string;
  project?: { key: string };
  entries?: Array<{ cr: string; status: string; track?: string }>;
  plans?: Array<{ planId: number; cr: string; status: string; track?: string }>;
  [key: string]: unknown;
}

const ORCH = "next-lane-agreement-orchestrator";

// Digit-free ids: a lane or a wave can only be matched by the lane or the wave.
const HOLDER = "LANE-AGREE-HOLDER";
const SECOND = "LANE-AGREE-SECOND";
const SIBLING = "LANE-AGREE-SIBLING";
const UNQUEUED = "LANE-AGREE-NEVER-QUEUED";

type Scope = { track?: string; release?: string; wave?: string };

/** What `next` and the guard each answer, reduced to the agreement's terms. */
interface Outcome {
  next: { decision: string | undefined; cr: string | undefined; trigger: Record<string, unknown> | null };
  guard: { status: number; code: string | null; openCr: string | null };
}

/** The agreed outcome when the holder holds the lane asked about. */
function holds(second: string, holder: string): Outcome {
  return {
    next: { decision: "HOLD", cr: second, trigger: { kind: "in-flight", cr: holder } },
    guard: { status: 409, code: "in-flight", openCr: holder },
  };
}

/** The agreed outcome when the lane asked about is free. */
function free(second: string): Outcome {
  return {
    next: { decision: "NEXT", cr: second, trigger: null },
    guard: { status: 201, code: null, openCr: null },
  };
}

function e(cr: string, seq: number, extra: { track?: string; release?: string; wave?: string } = {}): QueueEntryInput {
  return {
    cr,
    wave: extra.wave ?? "1",
    dependsOn: [],
    seq,
    ...(extra.track === undefined ? {} : { track: extra.track }),
    ...(extra.release === undefined ? {} : { release: extra.release }),
  };
}

describe("next holds exactly when the lane guard refuses the plan of the CR it names", () => {
  let handle: BoardHandle | undefined;

  afterEach(() => {
    handle?.stop();
    handle = undefined;
  });

  async function send(method: string, path: string, body?: unknown): Promise<{ status: number; body: AnyBody }> {
    const res = await boardSend(handle!, path, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as AnyBody };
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

  async function postPlan(key: string, cr: string, track: string | undefined): Promise<{ status: number; body: AnyBody }> {
    return send("POST", `/api/v2/projects/${key}/plans`, {
      agentId: ORCH,
      cr,
      ...(track === undefined ? {} : { track }),
      cycles: [{ label: `${cr} — cycle one`, kind: "red-green" }],
    });
  }

  async function readNext(key: string, scope: Scope): Promise<{ status: number; body: AnyBody }> {
    const query = new URLSearchParams();
    if (scope.track !== undefined) query.set("track", scope.track);
    if (scope.release !== undefined) query.set("release", scope.release);
    if (scope.wave !== undefined) query.set("wave", scope.wave);
    const qs = query.toString();
    return send("GET", `/api/v2/projects/${key}/next${qs === "" ? "" : `?${qs}`}`);
  }

  /**
   * One shape, one scope: queue the entries, file the holder's plan on
   * `holderTrack`, read `next` in `scope`, then file `second`'s plan from the
   * lane asked about (`scope.track`, or none). Answers both sides.
   */
  async function drive(shape: {
    name: string;
    entries: QueueEntryInput[];
    holder: string;
    holderTrack?: string;
    scope: Scope;
    second: string;
  }): Promise<{ outcome: Outcome; holderPlanId: number; guardBody: AnyBody }> {
    handle = bootInProcess(":memory:");
    const key = await seed(shape.name);
    handle.store.replaceQueue(key, shape.entries);

    const holderPlan = await postPlan(key, shape.holder, shape.holderTrack);
    expect(holderPlan.status, JSON.stringify(holderPlan.body)).toBe(201);
    expect(holderPlan.body.status).toBe("open");

    const next = await readNext(key, shape.scope);
    expect(next.status, JSON.stringify(next.body)).toBe(200);

    const filed = await postPlan(key, shape.second, shape.scope.track);
    return {
      outcome: {
        next: {
          decision: next.body.decision,
          cr: next.body.cr,
          trigger: next.body.trigger ?? null,
        },
        guard: {
          status: filed.status,
          code: filed.body.code ?? null,
          openCr: filed.body.openCr ?? null,
        },
      },
      holderPlanId: holderPlan.body.planId!,
      guardBody: filed.body,
    };
  }

  // ── Solo: one lane ────────────────────────────────────────────────────────

  test("in a Solo project, with the holder and the second CR in one wave, next holds on the holder and the second CR's plan is refused", async () => {
    const { outcome, holderPlanId, guardBody } = await drive({
      name: "lane-agree-solo",
      entries: [e(HOLDER, 1), e(SECOND, 2)],
      holder: HOLDER,
      scope: {},
      second: SECOND,
    });
    expect(outcome).toEqual(holds(SECOND, HOLDER));
    expect(guardBody.openPlanId).toBe(holderPlanId);
  });

  // ── one declared track: still one lane ────────────────────────────────────

  test("in a one-track project with a trackless holder, next with no track holds on the holder and the second CR's plan is refused", async () => {
    const { outcome } = await drive({
      name: "lane-agree-one-track-trackless-holder-unscoped",
      entries: [e(HOLDER, 1), e(SECOND, 2, { track: "track-1" })],
      holder: HOLDER,
      scope: {},
      second: SECOND,
    });
    expect(outcome).toEqual(holds(SECOND, HOLDER));
  });

  test("in a one-track project with a trackless holder, next --track track-1 holds on the holder, because the guard refuses the second CR's track-1 plan", async () => {
    const { outcome } = await drive({
      name: "lane-agree-one-track-trackless-holder-track-1",
      entries: [e(HOLDER, 1), e(SECOND, 2, { track: "track-1" })],
      holder: HOLDER,
      scope: { track: "track-1" },
      second: SECOND,
    });
    expect(outcome).toEqual(holds(SECOND, HOLDER));
  });

  test("in a one-track project with both CRs on track-1, next with no track holds on the holder and the second CR's plan is refused", async () => {
    const { outcome } = await drive({
      name: "lane-agree-one-track-both-unscoped",
      entries: [e(HOLDER, 1, { track: "track-1" }), e(SECOND, 2, { track: "track-1" })],
      holder: HOLDER,
      holderTrack: "track-1",
      scope: {},
      second: SECOND,
    });
    expect(outcome).toEqual(holds(SECOND, HOLDER));
  });

  test("in a one-track project with both CRs on track-1, next --track track-1 holds on the holder and the second CR's plan is refused", async () => {
    const { outcome } = await drive({
      name: "lane-agree-one-track-both-track-1",
      entries: [e(HOLDER, 1, { track: "track-1" }), e(SECOND, 2, { track: "track-1" })],
      holder: HOLDER,
      holderTrack: "track-1",
      scope: { track: "track-1" },
      second: SECOND,
    });
    expect(outcome).toEqual(holds(SECOND, HOLDER));
  });

  // ── multi-track: the plan's own track places it ───────────────────────────

  test("in a multi-track project, a holder queued on track-1 whose plan is filed on track-2 holds next --track track-2, as the guard refuses the second CR there", async () => {
    const { outcome, guardBody } = await drive({
      name: "lane-agree-multi-plan-on-other-track",
      entries: [e(HOLDER, 1, { track: "track-1" }), e(SECOND, 2, { track: "track-2" })],
      holder: HOLDER,
      holderTrack: "track-2",
      scope: { track: "track-2" },
      second: SECOND,
    });
    expect(outcome).toEqual(holds(SECOND, HOLDER));
    expect(guardBody.lane).toBe("track-2");
  });

  test("in a multi-track project, a holder queued on track-2 whose plan is filed on track-1 holds nothing on track-2: next --track track-2 answers NEXT and the second CR's plan is filed", async () => {
    const { outcome } = await drive({
      name: "lane-agree-multi-queued-entry-holds-nothing",
      entries: [
        e(HOLDER, 1, { track: "track-2" }),
        e(SECOND, 2, { track: "track-2" }),
        e(SIBLING, 3, { track: "track-1" }),
      ],
      holder: HOLDER,
      holderTrack: "track-1",
      scope: { track: "track-2" },
      second: SECOND,
    });
    expect(outcome).toEqual(free(SECOND));
  });

  test("in a multi-track project, a holder queued on track-2 whose plan is filed on track-1 holds next --track track-1, as the guard refuses the track-1 CR there", async () => {
    const { outcome } = await drive({
      name: "lane-agree-multi-plan-holds-its-own-track",
      entries: [
        e(HOLDER, 1, { track: "track-2" }),
        e(SECOND, 2, { track: "track-2" }),
        e(SIBLING, 3, { track: "track-1" }),
      ],
      holder: HOLDER,
      holderTrack: "track-1",
      scope: { track: "track-1" },
      second: SIBLING,
    });
    expect(outcome).toEqual(holds(SIBLING, HOLDER));
  });

  test("in a multi-track project, a holder queued on track-1 whose plan is filed with no track sits on the Mainline lane: next --track track-1 answers NEXT and the second CR's track-1 plan is filed", async () => {
    const { outcome } = await drive({
      name: "lane-agree-multi-trackless-holder-plan",
      entries: [
        e(HOLDER, 1, { track: "track-1" }),
        e(SECOND, 2, { track: "track-1" }),
        e(SIBLING, 3, { track: "track-2" }),
      ],
      holder: HOLDER,
      scope: { track: "track-1" },
      second: SECOND,
    });
    expect(outcome).toEqual(free(SECOND));
  });

  // ── holders next cannot see in the queue ──────────────────────────────────

  test("a holder outside the queue holds next, as the guard refuses the queued CR's plan", async () => {
    const { outcome, holderPlanId, guardBody } = await drive({
      name: "lane-agree-holder-outside-the-queue",
      entries: [e(SECOND, 1)],
      holder: UNQUEUED,
      scope: {},
      second: SECOND,
    });
    expect(outcome).toEqual(holds(SECOND, UNQUEUED));
    expect(guardBody.openPlanId).toBe(holderPlanId);
  });

  test("a holder in another release holds next with no scope, and the second CR's plan is refused", async () => {
    const { outcome } = await drive({
      name: "lane-agree-other-release-unscoped",
      entries: [e(HOLDER, 1, { release: "0.4.0" }), e(SECOND, 2, { release: "0.5.0" })],
      holder: HOLDER,
      scope: {},
      second: SECOND,
    });
    expect(outcome).toEqual(holds(SECOND, HOLDER));
  });

  test("a holder in another release holds next --release of the second CR's release, as the guard refuses its plan", async () => {
    const { outcome } = await drive({
      name: "lane-agree-other-release-release",
      entries: [e(HOLDER, 1, { release: "0.4.0" }), e(SECOND, 2, { release: "0.5.0" })],
      holder: HOLDER,
      scope: { release: "0.5.0" },
      second: SECOND,
    });
    expect(outcome).toEqual(holds(SECOND, HOLDER));
  });

  test("a holder in another release holds next --release --wave of the second CR's release and wave, as the guard refuses its plan", async () => {
    const { outcome } = await drive({
      name: "lane-agree-other-release-release-wave",
      entries: [e(HOLDER, 1, { release: "0.4.0" }), e(SECOND, 2, { release: "0.5.0" })],
      holder: HOLDER,
      scope: { release: "0.5.0", wave: "1" },
      second: SECOND,
    });
    expect(outcome).toEqual(holds(SECOND, HOLDER));
  });

  // ── a free lane, and next writes nothing ──────────────────────────────────

  test("with no open plan at all, next answers NEXT for the first queued CR and its plan is filed", async () => {
    handle = bootInProcess(":memory:");
    const key = await seed("lane-agree-free-lane");
    handle.store.replaceQueue(key, [e(SECOND, 1), e(SIBLING, 2)]);
    const next = await readNext(key, {});
    expect(next.status).toBe(200);
    expect(next.body.decision).toBe("NEXT");
    expect(next.body.cr).toBe(SECOND);
    expect(next.body).not.toHaveProperty("trigger");
    const filed = await postPlan(key, SECOND, undefined);
    expect(filed.status, JSON.stringify(filed.body)).toBe(201);
  });

  test("reading next while a holder's plan is open writes nothing: the plans and the queue read the same before and after", async () => {
    handle = bootInProcess(":memory:");
    const key = await seed("lane-agree-next-is-read-only");
    handle.store.replaceQueue(key, [e(HOLDER, 1), e(SECOND, 2)]);
    const holderPlan = await postPlan(key, HOLDER, undefined);
    expect(holderPlan.status).toBe(201);

    const plansBefore = (await send("GET", `/api/v2/projects/${key}/plans`)).body.plans;
    const queueBefore = (await send("GET", `/api/v2/projects/${key}/queue`)).body.entries;
    const first = await readNext(key, {});
    const again = await readNext(key, {});
    const plansAfter = (await send("GET", `/api/v2/projects/${key}/plans`)).body.plans;
    const queueAfter = (await send("GET", `/api/v2/projects/${key}/queue`)).body.entries;

    expect(plansAfter).toEqual(plansBefore!);
    expect(plansAfter!.length).toBe(1);
    expect(queueAfter).toEqual(queueBefore!);
    expect(again.body).toEqual(first.body);
  });
});
