// CR-CRU-140 §S1 — the route that answers "what did this cycle record" is
// FINDABLE from the product's own output.
//
// THE DEFECT THIS FILE HOLDS SHUT (measured 2026-09-17). The cycle-evidence
// read has existed since CR-CRU-032 §S1, and every ingest has answered with
// the `event: <id>` of what it stored. An orchestrator still could not find
// either: it hand-queried the database, read `runs` (which holds the OPEN
// streaming row, not the ingested result), and published a false accusation
// against an agent that had filed correctly. Nothing was missing from the
// API. The DISCOVERABLE surface simply never named it — the v2 root's help[]
// listed four routes and this was not one of them, and `cycleId=` appeared
// in no document and no client hint.
//
// NOTHING HERE RETYPES A PATH THE PRODUCT ANSWERS. The CR's own Risk says a
// hint that drifts is worse than no hint, so every route below is READ OUT OF
// the board's own replies and called, never typed here.
//
// SAFETY. Every server here is `bootInProcess()`
// — an ephemeral in-process board (no port). The live
// board is never contacted, and `data/crucible.db` is never opened.
import { afterEach, describe, expect, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, send } from "../helpers/run-stream-harness.ts";

// ── fixtures ──────────────────────────────────────────────────────────────

const JUNIT_ONE_FAIL = [
  '<testsuite name="Suite1" tests="2">',
  '<testcase name="t1" time="0.01"/>',
  '<testcase name="t2" time="0.02"><failure message="boom">trace</failure></testcase>',
  "</testsuite>",
].join("\n");

interface JsonBody {
  [key: string]: unknown;
}

describe("CR-CRU-140 §S1 — the cycle-evidence route is discoverable", () => {
  let handle: BoardHandle | undefined;

  afterEach(() => {
    handle?.stop();
    handle = undefined;
  });

  async function postJson(path: string, body: unknown): Promise<Response> {
    return send(handle!, `${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  async function patchJson(path: string, body: unknown): Promise<Response> {
    return send(handle!, `${path}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  async function readJson(res: Response): Promise<JsonBody> {
    return (await res.json()) as JsonBody;
  }

  async function createProject(name: string): Promise<string> {
    const body = await readJson(await postJson("/api/v2/projects", { name }));
    return (body.project as { key: string }).key;
  }

  async function register(
    projectKey: string,
    agentId: string,
    extra: JsonBody = {},
  ): Promise<void> {
    const res = await postJson("/api/v2/agents/register", {
      projectKey,
      agentId,
      role: "ORCHESTRATOR",
      ...extra,
    });
    expect(res.status).toBe(200);
  }

  /** Files a one-cycle plan through the real routes and activates the cycle. */
  async function activeCycle(projectKey: string, cr: string): Promise<number> {
    const filed = await readJson(
      await postJson(`/api/v2/projects/${projectKey}/plans`, {
        agentId: "fixture-orch",
        cr,
        cycles: [{ label: "solo" }],
      }),
    );
    const planId = filed.planId as number;
    const cycleId = (filed.cycles as Array<{ id: number }>)[0]!.id;
    const activated = await patchJson(
      `/api/v2/projects/${projectKey}/plans/${planId}/cycles/${cycleId}`,
      { agentId: "fixture-orch", status: "active" },
    );
    expect(activated.status).toBe(200);
    return cycleId;
  }

  /**
   * The cycle-evidence read AS THIS REPLY NAMES IT — path and query keys read
   * out of the product's own words, never typed here. Of the hints an evidence
   * reply offers, the reader after "what has this CYCLE recorded" follows the
   * GET whose query speaks of a cycle; the same reply also offers
   * `GET …/events/<id>`, which answers the narrower "what was in THIS run".
   */
  function cycleHintTarget(reply: JsonBody): { path: string; queryKeys: string[] } {
    const help = (reply.help ?? []) as string[];
    const hint = help.find((entry) => /GET\s+\/api\/v2\/\S+\?\S*cycle/i.test(entry));
    expect(hint).toBeDefined();
    const named = /GET\s+(\/api\/v2\/[A-Za-z0-9_\-\/]+)(\?(\S+))?/.exec(hint!);
    expect(named).not.toBeNull();
    const queryKeys = (named![3] ?? "")
      .split("&")
      .filter((pair) => pair.length > 0)
      .map((pair) => pair.split("=")[0]!);
    expect(queryKeys.length).toBeGreaterThan(1);
    return { path: named![1]!, queryKeys };
  }

  /**
   * CR-CRU-140 §S3 — FOLLOW an evidence reply's own hint: call what it names,
   * filling each parameter it names from what the poster already holds. A
   * hint naming a parameter nobody can fill is not followable, and throws
   * here rather than quietly reading the wrong feed.
   */
  async function followCycleHint(
    reply: JsonBody,
    fill: { projectKey: string; cycleId: number },
  ): Promise<JsonBody> {
    const { path, queryKeys } = cycleHintTarget(reply);
    const filled = queryKeys.map((key) => {
      if (/cycle/i.test(key)) return `${key}=${fill.cycleId}`;
      if (/project/i.test(key)) return `${key}=${fill.projectKey}`;
      throw new Error(`the hint names a parameter the caller cannot fill: ${key}`);
    });
    const res = await send(handle!, `${path}?${filled.join("&")}`);
    expect(res.status).toBe(200);
    return readJson(res);
  }

  // ── AC1 ─────────────────────────────────────────────────────────────────

  test("every route GET /api/v2's help[] names is served by this board, and its cycle hint, followed, reaches the cycle's recorded run", async () => {
    handle = bootInProcess();
    const projectKey = await createProject("cr140-orientation");
    await register(projectKey, "fixture-orch");
    const cycleId = await activeCycle(projectKey, "CR-CRU-140-ORIENTATION");
    await register(projectKey, "orientation-red", { role: "RED", cycleId });
    const ingest = await readJson(
      await postJson("/api/v2/runs", {
        projectKey,
        agentId: "orientation-red",
        codec: "junit",
        data: JUNIT_ONE_FAIL,
      }),
    );
    const eventId = ingest.event as string;
    expect(typeof eventId).toBe("string");

    const orientation = await readJson(await send(handle!, `/api/v2`));
    const help = orientation.help as string[];

    // NEGATIVE — call every route the orientation names, by the method it
    // names, with its placeholders filled from what a caller holds. None may
    // answer the board's route-missing 404: a hint that drifts is worse than
    // no hint (CR Risk).
    const named = help
      .map((entry) => /^(GET|POST|PATCH|PUT|DELETE)\s+(\/api\/v2\S*)/.exec(entry))
      .filter((m): m is RegExpExecArray => m !== null);
    expect(named.length).toBeGreaterThan(0);
    const missing: string[] = [];
    for (const [, method, rawPath] of named) {
      const path = rawPath!.replaceAll("<key>", projectKey).replaceAll("<id>", String(cycleId));
      const res = await send(handle!, path, {
        method: method!,
        ...(method === "GET" ? {} : { headers: { "content-type": "application/json" }, body: "{}" }),
      });
      const body = await readJson(res);
      if (res.status === 404 && String(body.error).startsWith("unknown route:")) {
        missing.push(`${method!} ${rawPath!}`);
      }
    }
    expect(missing).toEqual([]);

    // POSITIVE — the orientation's cycle hint, followed with only what the
    // caller holds, answers exactly the cycle's recorded run.
    const answer = await followCycleHint(orientation, { projectKey, cycleId });
    expect(answer.ok).toBe(true);
    const events = answer.events as Array<{ id: string }>;
    expect(events.map((e) => e.id)).toEqual([eventId]);
    expect((answer.cycle as { id: number }).id).toBe(cycleId);
  });

  // ── the evidence-returning routes ─────────────────────────────────────────
  //
  // Every route that hands back an `event: <id>` must, in the same reply, say
  // how to read that evidence back. The five below answer with `event`; the
  // §S3 tests drive each one and follow its own hint back to the evidence.

  interface IngestFixture {
    path: string;
    body: (projectKey: string, agentId: string) => JsonBody;
  }

  const INGEST_ROUTES: IngestFixture[] = [
    {
      path: "/api/v2/runs",
      body: (projectKey, agentId) => ({
        projectKey,
        agentId,
        codec: "junit",
        data: JUNIT_ONE_FAIL,
      }),
    },
    {
      path: "/api/v2/runs/parsed",
      body: (projectKey, agentId) => ({
        projectKey,
        agentId,
        summary: { total: 1, passed: 1, failed: 0, pending: 0, duration_ms: 5 },
        tree: [{ name: "s", status: "pass", children: [] }],
      }),
    },
    {
      path: "/api/v2/runs/compile",
      body: (projectKey, agentId) => ({
        projectKey,
        agentId,
        errors: "error[E0308]: mismatched types\n --> src/lib.rs:12:5",
      }),
    },
    {
      path: "/api/v2/gates",
      body: (projectKey, agentId) => ({
        projectKey,
        agentId,
        gate: { intent: "no-mistakes", outcome: "passed", steps: [] },
      }),
    },
    {
      path: "/api/v2/milestones",
      body: (projectKey, agentId) => ({
        projectKey,
        agentId,
        type: "gap-analysis",
        label: "CR-CRU-140",
      }),
    },
  ];

  // ── AC4 ─────────────────────────────────────────────────────────────────

  test("a reader following ONLY the ingest reply — its returned id, its echoed cycle and its own hint — reaches exactly that cycle's recorded runs", async () => {
    handle = bootInProcess();
    const projectKey = await createProject("cr140-end-to-end");
    await register(projectKey, "fixture-orch");
    const cycleId = await activeCycle(projectKey, "CR-CRU-140-E2E");
    await register(projectKey, "e2e-red", { role: "RED", cycleId });

    // STEP 1 — ingest. Everything the reader gets is in this reply.
    const ingest = await readJson(
      await postJson("/api/v2/runs", {
        projectKey,
        agentId: "e2e-red",
        codec: "junit",
        data: JUNIT_ONE_FAIL,
      }),
    );
    const eventId = ingest.event as string;
    expect(typeof eventId).toBe("string");
    expect((ingest.context as { cycleId: number }).cycleId).toBe(cycleId);

    // STEP 2/3 — read the hint and call what it names, filling each parameter
    // it names from the SAME reply. Nothing below is typed by the test: the
    // path and the query keys come out of the product's own words, and the
    // cycle value out of the product's own echo — so a hint naming a
    // parameter this reply cannot supply is not followable, and fails here.
    const answer = await followCycleHint(ingest, {
      projectKey,
      cycleId: (ingest.context as { cycleId: number }).cycleId,
    });

    // STEP 4 — the id the ingest returned is IN the answer, exactly once, and
    // the answer is this cycle's evidence rather than the whole feed.
    expect(answer.ok).toBe(true);
    const events = answer.events as Array<{ id: string }>;
    expect(events.filter((e) => e.id === eventId)).toHaveLength(1);
    expect(events).toHaveLength(1);
    // The cycle's declared boundary rides along, so the reader can see WHICH
    // cycle answered.
    expect((answer.cycle as { id: number }).id).toBe(cycleId);
  });

  // ── §S3 — a route that advertises a read must be VISIBLE to it ───────────
  //
  // Found by VERIFY, not by design. §S1 makes all five event-id-returning
  // routes advertise the cycle-evidence read; for `/milestones` that
  // advertisement was FALSE in the ordinary case, because `handleMilestones`
  // took its context from `eventContext(body)` alone and never asked the seam
  // its two stamped siblings use. A milestone filed by a registered,
  // cycle-BOUND agent was therefore stored with no cycle and did not appear in
  // the read its own reply named — the reply told the reader where to look and
  // the answer was `events: []`. A hint that lies is the exact failure this CR
  // was filed to end.

  // ── §S3 / AC1 ───────────────────────────────────────────────────────────

  test("§S3 — a milestone filed by a cycle-BOUND agent with NO explicit context is returned by the read its own reply advertises", async () => {
    handle = bootInProcess();
    const projectKey = await createProject("cr140-s3-bound-milestone");
    await register(projectKey, "fixture-orch");
    const cycleId = await activeCycle(projectKey, "CR-CRU-140-S3");
    // The ordinary filer: registered BOUND, exactly as every client registers
    // a TDD agent, and posting the body a client posts — no `context`, because
    // since CR-CRU-094 the SERVER stamps the binding it holds.
    await register(projectKey, "s3-verify", { role: "VERIFY", cycleId });

    const reply = await readJson(
      await postJson("/api/v2/milestones", {
        projectKey,
        agentId: "s3-verify",
        type: "gap-analysis",
        label: "CR-CRU-140",
      }),
    );
    const eventId = reply.event as string;
    expect(typeof eventId).toBe("string");

    // The reader follows the reply's OWN hint — and finds what it was told
    // would be there. This is the call that measured `events: []`.
    const answer = await followCycleHint(reply, { projectKey, cycleId });
    expect(answer.ok).toBe(true);
    const events = answer.events as Array<{ id: string }>;
    expect(events.filter((e) => e.id === eventId)).toHaveLength(1);
  });

  // ── §S3 / AC2 ───────────────────────────────────────────────────────────

  test("§S3 — an explicit body context still WINS on /milestones: its own fields survive the binding stamp, and the milestone lands in the cycle the caller stated", async () => {
    handle = bootInProcess();
    const projectKey = await createProject("cr140-s3-explicit-context");
    await register(projectKey, "fixture-orch");
    const cycleId = await activeCycle(projectKey, "CR-CRU-140-S3-EXPLICIT");
    await register(projectKey, "s3-explicit", { role: "VERIFY", cycleId });

    const reply = await readJson(
      await postJson("/api/v2/milestones", {
        projectKey,
        agentId: "s3-explicit",
        type: "gap-analysis",
        label: "CR-EXPLICIT-1",
        // The caller states its own context, cycle included. The binding is a
        // FALLBACK; it may not flatten what the caller said. The stated `cr` is
        // SYNTHETIC (CR-CRU-097 AC4): the assertion below is ABOUT this value,
        // and a value an assertion is about may not be a real board id, which
        // decays under us.
        context: { cycleId, cr: "CR-EXPLICIT-1" },
      }),
    );
    const eventId = reply.event as string;
    expect(typeof eventId).toBe("string");

    const answer = await followCycleHint(reply, { projectKey, cycleId });
    const events = answer.events as Array<{ id: string; context?: { cycleId?: number; cr?: string } }>;
    const stored = events.filter((e) => e.id === eventId);
    expect(stored).toHaveLength(1);
    // Both halves of what the caller stated survived: the cycle it named, and
    // the field the binding knows nothing about.
    expect(stored[0]!.context?.cycleId).toBe(cycleId);
    expect(stored[0]!.context?.cr).toBe("CR-EXPLICIT-1");
  });

  for (const fixture of INGEST_ROUTES) {
    test(`§S3 — POST ${fixture.path} refuses a body context naming a DIFFERENT cycle than the poster's binding, storing nothing — the stated cycle is never silently re-stamped`, async () => {
      handle = bootInProcess();
      const projectKey = await createProject(`cr140-s3-conflict-${fixture.path.replaceAll("/", "-")}`);
      await register(projectKey, "fixture-orch");
      const cycleId = await activeCycle(projectKey, "CR-CRU-140-S3-CONFLICT");
      await register(projectKey, "s3-conflict", { role: "RED", cycleId });

      const before = (
        (await readJson(await send(handle!, `/api/v2/events?project=${projectKey}`)))
          .events as unknown[]
      ).length;

      const res = await postJson(fixture.path, {
        ...fixture.body(projectKey, "s3-conflict"),
        context: { cycleId: cycleId + 1000 },
      });
      // One answer for all five: the caller named a cycle, the server holds a
      // different binding, and guessing between them is not an option.
      expect(res.status).toBe(409);
      const body = await readJson(res);
      expect(body.ok).toBe(false);
      expect(body.event).toBeUndefined();

      const after = (
        (await readJson(await send(handle!, `/api/v2/events?project=${projectKey}`)))
          .events as unknown[]
      ).length;
      expect(after).toBe(before);
    });
  }

  // ── §S3 / AC4 ───────────────────────────────────────────────────────────

  for (const fixture of INGEST_ROUTES) {
    test(`§S3 — POST ${fixture.path} by a cycle-BOUND agent is VISIBLE in the read its own reply advertises`, async () => {
      handle = bootInProcess();
      const projectKey = await createProject(`cr140-s3-visible-${fixture.path.replaceAll("/", "-")}`);
      await register(projectKey, "fixture-orch");
      const cycleId = await activeCycle(projectKey, "CR-CRU-140-S3-VISIBLE");
      // Bound, and posting the ordinary client body — NO explicit context.
      await register(projectKey, "s3-poster", { role: "RED", cycleId });

      const res = await postJson(fixture.path, fixture.body(projectKey, "s3-poster"));
      expect(res.ok).toBe(true);
      const reply = await readJson(res);
      const eventId = reply.event as string;
      expect(typeof eventId).toBe("string");

      // ADVERTISED (AC2 of §S1) and VISIBLE (this AC) are one property, not
      // two: the route says how to read its evidence back, and the evidence is
      // there when the reader goes. Parameterised over the whole table so the
      // next route to hand back an `event` id cannot advertise a read it is
      // absent from.
      const answer = await followCycleHint(reply, { projectKey, cycleId });
      expect(answer.ok).toBe(true);
      const events = answer.events as Array<{ id: string }>;
      expect(events.filter((e) => e.id === eventId)).toHaveLength(1);
      expect((answer.cycle as { id: number }).id).toBe(cycleId);
    });
  }
});
