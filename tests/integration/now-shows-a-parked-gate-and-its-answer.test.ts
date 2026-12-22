// The real path, end to end: a release gate parks its no-mistakes run for the
// user and posts the in-flight snapshot with its findings; the user's answer
// to a review question is recorded as an `answer` decision; the poster's
// identity is then gone (the gate is held, not driven). The production shell,
// mounted against that same board, shows the run in Now's gate view with the
// parked findings listed and the answer among its decisions.
//
// Feature: Now shows a parked release gate's findings and the decisions given
// so far. Why no fake proves it: the list's findings ride the events list and
// the decisions ride the gate's detail read, each as the server stores and
// serves them; only a real board shows both reach the page.
//
// SAFETY: the board is in process (no socket) on ":memory:".
import { describe, test, expect, afterEach } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, postJson, readyProject } from "../helpers/run-stream-harness.ts";
import { mountServedApp, restoreRealFetch, settleServedApp } from "../helpers/served-app.ts";

const POSTER = "release-gate-run\u00b7gate";
const RUN_ID = "run-real-parked-1";
const ANSWER_TEXT = "Keep the 1.1.0 docs; only correct the usage text";

const FINDINGS = [
  {
    id: "hello-nameerror",
    severity: "error",
    file: "greet.py",
    action: "ask-user",
    description: "greet() calls an undefined name",
  },
  {
    id: "question-7",
    severity: "info",
    file: "",
    action: "ask-user",
    description: "Should the 1.1.0 docs stay in this release?",
  },
];

function textOf(el: Element | null): string {
  return (el?.textContent ?? "").replace(/\s+/g, " ").trim();
}

describe("Now shows a parked release gate's findings and the user's answer, from a real board", () => {
  let handle: BoardHandle | undefined;

  afterEach(async () => {
    await restoreRealFetch();
    handle?.stop();
    handle = undefined;
  });

  test("a parked gate posted with its findings and an `answer` decision: Now's gate view lists every finding in order and shows the answer with the question's id and text", async () => {
    handle = bootInProcess();
    const key = await readyProject(handle, [POSTER], "parked-gate-real-path");

    const gate = await postJson(handle, "/api/v2/gates", {
      projectKey: key,
      agentId: POSTER,
      version: "1.1.0",
      gate: {
        intent: "release 1.1.0 no-mistakes gate",
        outcome: "checks-passed",
        inFlight: true,
        run: { id: RUN_ID, branch: "release/1.1.0", head: "abc1234" },
        steps: [
          { name: "intent", status: "passed" },
          { name: "review", status: "awaiting_approval", findings: 2 },
        ],
        findings: FINDINGS,
      },
    });
    expect(gate.status).toBe(201);

    const answered = await postJson(handle, "/api/v2/gate-decisions", {
      projectKey: key,
      agentId: POSTER,
      decision: {
        runId: RUN_ID,
        step: "review",
        action: "answer",
        findings: ["question-7"],
        instructions: ANSWER_TEXT,
      },
    });

    // release-gate exits: the poster's identity is removed, the run is held.
    const gone = await postJson(handle, "/api/v2/agents/unregister", { projectKey: key, agentId: POSTER });
    expect(gone.status).toBe(200);

    await mountServedApp(handle, `/p/${key}`);
    const tab = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="workspace-tab"]')).find(
      (el) => (el.textContent ?? "").trim() === "Workflow",
    );
    expect(tab).toBeDefined();
    tab!.click();
    await settleServedApp();

    const now = document.querySelector('[data-testid="workflow-now"]');
    const pane = now?.querySelector('[data-testid="gate-pane"]') ?? null;
    expect(pane).not.toBeNull();

    // The parked findings, in the order posted, each with its parts.
    const rows = Array.from(pane!.querySelectorAll<HTMLElement>('[data-testid="gate-finding-row"]'));
    expect(rows).toHaveLength(2);
    FINDINGS.forEach((f, i) => {
      const text = textOf(rows[i]!);
      expect(text).toContain(f.id);
      expect(text).toContain(f.severity);
      if (f.file !== "") expect(text).toContain(f.file);
      expect(text).toContain(f.action);
      expect(text).toContain(f.description);
    });

    // The board accepted the answer, and the gate view shows it.
    expect(answered.status).toBe(201);
    const decisionRows = Array.from(pane!.querySelectorAll<HTMLElement>('[data-testid="gate-decision-row"]'));
    expect(decisionRows).toHaveLength(1);
    expect(textOf(decisionRows[0]!.querySelector('[data-testid="gate-decision-action"]'))).toBe("answer");
    expect(textOf(decisionRows[0]!)).toContain("question-7");
    expect(textOf(decisionRows[0]!)).toContain(ANSWER_TEXT);
  });
});
