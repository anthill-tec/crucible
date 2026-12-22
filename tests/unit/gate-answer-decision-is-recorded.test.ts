// The board records a user's answer to a no-mistakes review question as a
// gate decision with action `answer`: the question's id in `findings`, the
// answer's text in `instructions`, the step it was given at in `step`. The
// server accepts `answer` beside `approve`, `fix` and `skip`, and still
// refuses any other action.
//
// Drives the real production router in process (`bootInProcess`): the
// decision is posted to POST /api/v2/gate-decisions and read back where the
// board serves it — the gate's single-event detail read (`decisions`) and,
// for a sealed gate, the events list's `decisionSummary`.
import { describe, test, expect, afterEach } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, send } from "../helpers/run-stream-harness.ts";

interface DecisionWire {
  id?: string;
  agentId?: string;
  runId?: string;
  step?: string;
  action?: string;
  findings?: string[];
  instructions?: string;
  reason?: string;
  [key: string]: unknown;
}

interface DecisionSummaryWire {
  decisions: number;
  fixed: number;
  added: number;
  declined: number;
  approvedWithReason: number;
}

interface EventBrief {
  id: string;
  decisionSummary?: DecisionSummaryWire;
  [key: string]: unknown;
}

const POSTER = "orchestrator-1";
const QUESTION = "question-7";
const ANSWER_TEXT = "Keep the 1.1.0 docs; only correct the usage text";

describe("POST /api/v2/gate-decisions — a review question's answer is recorded as an `answer` decision", () => {
  let handle: BoardHandle | undefined;

  afterEach(() => {
    handle?.stop();
    handle = undefined;
  });

  async function postJson(path: string, body: unknown): Promise<Response> {
    return send(handle!, path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  async function bootWithProject(name: string): Promise<string> {
    handle = bootInProcess();
    const res = await postJson("/api/v2/projects", { name });
    const key = ((await res.json()) as { project: { key: string } }).project.key;
    const reg = await postJson("/api/v2/agents/register", { projectKey: key, agentId: POSTER, role: "ORCHESTRATOR" });
    expect(reg.status).toBe(200);
    return key;
  }

  async function postGate(key: string, gate: Record<string, unknown>): Promise<string> {
    const res = await postJson("/api/v2/gates", { projectKey: key, agentId: POSTER, version: "1.1.0", gate });
    expect(res.status).toBe(201);
    return ((await res.json()) as { event: string }).event;
  }

  function parkedGate(runId: string): Record<string, unknown> {
    return {
      intent: "release 1.1.0 no-mistakes gate",
      outcome: "checks-passed",
      inFlight: true,
      run: { id: runId },
      steps: [
        { name: "intent", status: "passed" },
        { name: "review", status: "awaiting_approval", findings: 2 },
      ],
      findings: [
        { id: QUESTION, severity: "info", file: "", action: "ask-user", description: "Keep the 1.1.0 docs?" },
        { id: "doc-usage", severity: "warning", file: "docs/usage.txt", action: "auto-fix", description: "stale flag" },
      ],
    };
  }

  function postDecision(key: string, decision: Record<string, unknown>): Promise<Response> {
    return postJson("/api/v2/gate-decisions", { projectKey: key, agentId: POSTER, decision });
  }

  function answer(runId: string): Record<string, unknown> {
    return { runId, step: "review", action: "answer", findings: [QUESTION], instructions: ANSWER_TEXT };
  }

  async function decisionsOf(eventId: string): Promise<DecisionWire[]> {
    const res = await send(handle!, `/api/v2/events/${eventId}`);
    expect(res.status).toBe(200);
    const event = ((await res.json()) as { event: { decisions?: DecisionWire[] } }).event;
    return event.decisions ?? [];
  }

  test("an `answer` decision is accepted (201) and served back on the gate's decisions with its step, the question's id and the answer's text", async () => {
    const key = await bootWithProject("answer-recorded");
    const gateId = await postGate(key, parkedGate("run-answer-1"));

    const res = await postDecision(key, answer("run-answer-1"));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { ok: boolean; decision?: unknown };
    expect(body.ok).toBe(true);
    expect(typeof body.decision).toBe("string");

    const decisions = await decisionsOf(gateId);
    expect(decisions).toHaveLength(1);
    const d = decisions[0]!;
    expect(d.id).toBe(body.decision as string);
    expect(d.agentId).toBe(POSTER);
    expect(d.runId).toBe("run-answer-1");
    expect(d.action).toBe("answer");
    expect(d.step).toBe("review");
    expect(d.findings).toEqual([QUESTION]);
    expect(d.instructions).toBe(ANSWER_TEXT);
    // NEGATIVE — nothing the decision did not carry is fabricated.
    expect("reason" in d).toBe(false);
    expect("addedFinding" in d).toBe(false);
  });

  test("an `answer` is kept beside approve, fix and skip, each recorded as posted, in posting order", async () => {
    const key = await bootWithProject("answer-beside-the-three");
    const runId = "run-answer-mixed";
    const gateId = await postGate(key, parkedGate(runId));

    const posted: Record<string, unknown>[] = [
      { runId, step: "review", action: "fix", findings: ["doc-usage"], instructions: "drop the flag" },
      answer(runId),
      { runId, step: "review", action: "approve", reason: "the rest is accepted" },
      { runId, step: "test", action: "skip" },
    ];
    for (const decision of posted) {
      const res = await postDecision(key, decision);
      expect({ action: decision.action, status: res.status }).toEqual({ action: decision.action, status: 201 });
    }

    const decisions = await decisionsOf(gateId);
    expect(decisions.map((d) => d.action)).toEqual(["fix", "answer", "approve", "skip"]);
    expect(decisions[0]!.findings).toEqual(["doc-usage"]);
    expect(decisions[0]!.instructions).toBe("drop the flag");
    expect(decisions[1]!.findings).toEqual([QUESTION]);
    expect(decisions[1]!.instructions).toBe(ANSWER_TEXT);
    expect(decisions[2]!.reason).toBe("the rest is accepted");
    expect(decisions[3]!.step).toBe("test");
  });

  test("any other unknown action is still refused with a 400 naming action, and nothing is recorded", async () => {
    // Passes on today's code: a regression pin against accepting `answer`
    // by accepting every action.
    const key = await bootWithProject("answer-unknown-still-refused");
    const runId = "run-answer-unknown";
    const gateId = await postGate(key, parkedGate(runId));

    for (const action of ["answered", "ANSWER", "respond", ""]) {
      const res = await postDecision(key, { runId, step: "review", action, findings: [QUESTION] });
      expect({ action, status: res.status }).toEqual({ action, status: 400 });
      const err = (await res.json()) as { ok: boolean; error: string };
      expect(err.ok).toBe(false);
      expect(err.error).toContain("action");
    }
    expect(await decisionsOf(gateId)).toEqual([]);
  });

  test("a sealed gate's decisionSummary counts an `answer` as a decision, and it changes no other count", async () => {
    const key = await bootWithProject("answer-in-the-summary");
    const runId = "run-answer-sealed";
    await postGate(key, parkedGate(runId));

    const fix = await postDecision(key, {
      runId,
      step: "review",
      action: "fix",
      findings: ["doc-usage"],
    });
    expect(fix.status).toBe(201);
    const answered = await postDecision(key, answer(runId));
    expect(answered.status).toBe(201);

    const sealedId = await postGate(key, {
      intent: "release 1.1.0 no-mistakes gate",
      outcome: "passed",
      run: { id: runId },
      steps: [
        { name: "intent", status: "passed" },
        { name: "review", status: "passed", findings: 2 },
      ],
      push: { commit: "feed1234", remote: "origin/main" },
    });

    const res = await send(handle!, `/api/v2/events?project=${key}`);
    expect(res.status).toBe(200);
    const events = ((await res.json()) as { events: EventBrief[] }).events;
    const sealed = events.find((e) => e.id === sealedId);
    expect(sealed?.decisionSummary).toEqual({
      decisions: 2,
      fixed: 1,
      added: 0,
      declined: 0,
      approvedWithReason: 0,
    });
  });
});
