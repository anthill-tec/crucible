// Now's gate view lists a parked no-mistakes run's findings, read-only, and
// shows the user's `answer` to a review question among the gate's decisions.
//
// The release gate parks a run for the user (a ladder step
// `awaiting_approval`) and posts its in-flight snapshot with the findings it
// may not answer itself, `gate.findings: [{id, severity, file, action,
// description}]`. The answer is given in the harness, never on the board, so
// the list carries the findings and nothing that answers them.
//
// Fixtures follow the real server (src/v2.ts): the events LIST brief carries
// the posted `gate` object verbatim (`eventBrief`), so `gate.findings` is on
// the list; `decisions` ride only on the single-event DETAIL read
// (`GET /api/v2/events/:id`). The real path, a booted board serving both, is
// driven in tests/integration/now-shows-a-parked-gate-and-its-answer.test.ts.
//
// The test seam: one `data-testid="gate-finding-row"` element per finding,
// inside Now's `gate-pane`. Decisions keep their existing seam
// (`gate-decision-row`, `gate-decision-action`).
//
// Tier: integration — the production shell mounted in happy-dom with a
// scripted fetch, as the sibling Now-pane tests are.
import { describe, test, expect, afterEach } from "bun:test";
import { mountUi, settleReads, SHORT_POLL, unmountUi, waitForPollTick, type UiIntervals } from "../helpers/ui-mount";

const POLL_TEST_TIMEOUT_MS = 5_000;

interface FindingFixture {
  id: string;
  severity: string;
  file: string;
  action: string;
  description: string;
}
interface GatePayloadFixture {
  intent: string;
  outcome: "checks-passed" | "passed" | "failed" | "cancelled";
  steps: { name: string; status: string }[];
  run?: { id: string; branch?: string; head?: string };
  push?: { commit: string; remote: string };
  inFlight?: boolean;
  findings?: FindingFixture[];
}
interface DecisionFixture {
  id: string;
  agentId: string;
  runId: string;
  step?: string;
  action: string;
  findings?: string[];
  instructions?: string;
  timestamp: number;
}
interface GateEventFixture {
  id: string;
  projectKey: string;
  agentId: string;
  kind: "gate";
  codec: "no-mistakes";
  timestamp: number;
  version?: string;
  runId?: string;
  gate: GatePayloadFixture;
  decisions?: DecisionFixture[];
}
interface AgentFixture {
  agentId: string;
  status: "online";
  liveness: "online" | "stale" | "tombstoned";
}
interface FetchCall {
  url: string;
  method: string;
}
interface MountOpts {
  pathname: string;
  key: string;
  events: GateEventFixture[];
  eventDetails: Record<string, GateEventFixture>;
  agents?: AgentFixture[];
  calls?: FetchCall[];
  intervals?: UiIntervals;
}

const RUN_ID = "run-parked-1";
const POSTER = "release-gate-run\u00b7gate";

// Three findings in the order the gate posted them; the second carries no
// file (a review question names none).
const PARKED_FINDINGS: FindingFixture[] = [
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
  {
    id: "doc-usage",
    severity: "warning",
    file: "docs/usage.txt",
    action: "auto-fix",
    description: "usage text names a removed flag",
  },
];

function parkedGate(key: string, id: string, timestamp: number, findings = PARKED_FINDINGS): GateEventFixture {
  return {
    id,
    projectKey: key,
    agentId: POSTER,
    kind: "gate",
    codec: "no-mistakes",
    timestamp,
    version: "1.1.0",
    runId: RUN_ID,
    gate: {
      intent: "release 1.1.0 no-mistakes gate",
      outcome: "checks-passed",
      steps: [
        { name: "intent", status: "passed" },
        { name: "review", status: "awaiting_approval" },
      ],
      run: { id: RUN_ID, branch: "release/1.1.0", head: "abc1234" },
      inFlight: true,
      findings,
    },
  };
}

function runningGate(key: string, id: string, timestamp: number): GateEventFixture {
  return {
    id,
    projectKey: key,
    agentId: POSTER,
    kind: "gate",
    codec: "no-mistakes",
    timestamp,
    version: "1.1.0",
    runId: RUN_ID,
    gate: {
      intent: "release 1.1.0 no-mistakes gate",
      outcome: "checks-passed",
      steps: [
        { name: "intent", status: "passed" },
        { name: "review", status: "running" },
      ],
      run: { id: RUN_ID, branch: "release/1.1.0", head: "abc1234" },
      inFlight: true,
    },
  };
}

function sealedGate(key: string, id: string, timestamp: number): GateEventFixture {
  return {
    id,
    projectKey: key,
    agentId: POSTER,
    kind: "gate",
    codec: "no-mistakes",
    timestamp,
    version: "1.1.0",
    runId: RUN_ID,
    gate: {
      intent: "release 1.1.0 no-mistakes gate",
      outcome: "passed",
      steps: [
        { name: "intent", status: "passed" },
        { name: "review", status: "passed" },
      ],
      run: { id: RUN_ID, branch: "release/1.1.0", head: "abc1234" },
      push: { commit: "feed1234", remote: "origin/main" },
    },
  };
}

function answerDecision(timestamp: number): DecisionFixture {
  return {
    id: "gd-answer-1",
    agentId: "orchestrator-1",
    runId: RUN_ID,
    step: "review",
    action: "answer",
    findings: ["question-7"],
    instructions: "Keep the 1.1.0 docs; only correct the usage text",
    timestamp,
  };
}

function projectFixture(key: string) {
  return {
    key,
    name: key,
    type: "backend",
    agentsOnline: 0,
    agentsTotal: 0,
    active: true,
    lastActivity: Date.now(),
  };
}

async function mountApp(opts: MountOpts): Promise<void> {
  await mountUi({
    pathname: opts.pathname,
    intervals: opts.intervals,
    fetch: async (url: string, init?: RequestInit) => {
      opts.calls?.push({ url, method: (init?.method ?? "GET").toUpperCase() });
      let body: unknown;
      const detail = /\/api\/v2\/events\/([^/?]+)/.exec(url);
      const isList = url.includes("/api/v2/events?") || url.endsWith("/api/v2/events");
      if (detail !== null && !isList) {
        const id = decodeURIComponent(detail[1]!);
        const event = opts.eventDetails[id];
        if (event === undefined) throw new Error(`no event detail fixture for ${id}`);
        body = { ok: true, event };
      } else if (/\/api\/v2\/projects\/[^/]+\/plans/.test(url)) {
        body = { ok: true, plans: [] };
      } else if (url.includes("/api/v2/projects")) {
        body = { ok: true, projects: [projectFixture(opts.key)] };
      } else if (url.includes("/api/v2/agents")) {
        body = { ok: true, agents: opts.agents ?? [] };
      } else if (url.includes("/api/v2/events")) {
        // The list brief: every field but `decisions` (detail-only).
        body = { ok: true, events: opts.events.map(({ decisions: _d, ...brief }) => brief) };
      } else if (url.includes("/api/v2/health")) {
        body = { ok: true, version: "2.0.0-test", counts: { events: 0 } };
      } else {
        throw new Error(`unexpected fetch url ${url}`);
      }
      return { ok: true, status: 200, json: async () => body } as Response;
    },
  });
}

afterEach(async () => {
  await unmountUi();
});

function textOf(el: Element | null): string {
  return (el?.textContent ?? "").replace(/\s+/g, " ").trim();
}

async function openWorkflowTab(): Promise<void> {
  const tab = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="workspace-tab"]')).find(
    (el) => (el.textContent ?? "").trim() === "Workflow",
  );
  expect(tab).toBeDefined();
  tab!.click();
  await settleReads();
}

function nowPane(): Element | null {
  return document.querySelector('[data-testid="workflow-now"]');
}

function findingRowsInNow(): HTMLElement[] {
  const now = nowPane();
  return now === null ? [] : Array.from(now.querySelectorAll<HTMLElement>('[data-testid="gate-finding-row"]'));
}

function expectRowShowsFinding(row: HTMLElement, f: FindingFixture): void {
  const text = textOf(row);
  expect(text).toContain(f.id);
  expect(text).toContain(f.severity);
  if (f.file !== "") expect(text).toContain(f.file);
  expect(text).toContain(f.action);
  expect(text).toContain(f.description);
}

describe("Now lists a parked gate's findings in its gate view", () => {
  test("a held run's findings each show id, severity, file, action and description, one row per finding, in the order posted, inside Now's gate view", async () => {
    const key = "now-findings-listed";
    const id = "evt-parked-listed";
    const parked = parkedGate(key, id, Date.now());
    await mountApp({
      pathname: `/p/${key}`,
      key,
      events: [parked],
      eventDetails: { [id]: { ...parked, decisions: [] } },
    });
    await openWorkflowTab();

    const pane = document.querySelector('[data-testid="gate-pane"]');
    expect(pane).not.toBeNull();
    const rows = findingRowsInNow();
    // POSITIVE + bound — exactly one row per posted finding.
    expect(rows).toHaveLength(3);
    // Every row sits inside the gate view, not elsewhere in Now.
    for (const row of rows) expect(pane!.contains(row)).toBe(true);
    // In the order posted, each with its five parts.
    PARKED_FINDINGS.forEach((f, i) => expectRowShowsFinding(rows[i]!, f));
    // NEGATIVE — a row names only its own finding.
    expect(textOf(rows[0]!)).not.toContain("question-7");
    expect(textOf(rows[2]!)).not.toContain("hello-nameerror");
  });

  test("a finding posted with an empty file still shows its id, severity, action and description, and no placeholder for the missing file", async () => {
    const key = "now-findings-no-file";
    const id = "evt-parked-no-file";
    const question = PARKED_FINDINGS[1]!;
    const parked = parkedGate(key, id, Date.now(), [question]);
    await mountApp({
      pathname: `/p/${key}`,
      key,
      events: [parked],
      eventDetails: { [id]: { ...parked, decisions: [] } },
    });
    await openWorkflowTab();

    const rows = findingRowsInNow();
    expect(rows).toHaveLength(1);
    expectRowShowsFinding(rows[0]!, question);
    const text = textOf(rows[0]!);
    expect(text).not.toContain("undefined");
    expect(text).not.toContain("null");
  });

  test("the findings list is read-only: no control in any row, no row reacts to a click, and clicking every row sends no request that answers a finding", async () => {
    const key = "now-findings-read-only";
    const id = "evt-parked-read-only";
    const parked = parkedGate(key, id, Date.now());
    const calls: FetchCall[] = [];
    await mountApp({
      pathname: `/p/${key}`,
      key,
      events: [parked],
      eventDetails: { [id]: { ...parked, decisions: [] } },
      calls,
    });
    await openWorkflowTab();

    const rows = findingRowsInNow();
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      const nodes = [row, ...Array.from(row.querySelectorAll<HTMLElement>("*"))];
      for (const el of nodes) {
        expect(["BUTTON", "INPUT", "TEXTAREA", "SELECT", "FORM", "A"]).not.toContain(el.tagName);
        expect(el.onclick ?? null).toBeNull();
      }
    }
    const before = calls.length;
    for (const row of rows) row.click();
    await settleReads();
    const after = calls.slice(before);
    // NEGATIVE — nothing was written: no POST/PATCH/PUT/DELETE, and nothing
    // reached the decisions route.
    expect(after.filter((c) => c.method !== "GET")).toEqual([]);
    expect(after.filter((c) => c.url.includes("/api/v2/gate-decisions"))).toEqual([]);
  });
});

describe("the findings list shows only while the run is parked with findings", () => {
  test("a running gate (posting identity online) whose snapshot carries no findings shows the gate view with no findings list", async () => {
    // Passes on today's code: a regression pin against a list drawn for
    // every in-flight gate.
    const key = "now-findings-none-running";
    const id = "evt-running-none";
    const running = runningGate(key, id, Date.now());
    await mountApp({
      pathname: `/p/${key}`,
      key,
      events: [running],
      eventDetails: { [id]: { ...running, decisions: [] } },
      agents: [{ agentId: POSTER, status: "online", liveness: "online" }],
    });
    await openWorkflowTab();

    expect(document.querySelector('[data-testid="gate-pane"]')).not.toBeNull();
    expect(findingRowsInNow()).toHaveLength(0);
  });

  test(
    "once a newer snapshot of the same run carries no findings, the list is gone while the gate view stays",
    async () => {
      const key = "now-findings-newer-none";
      const parkedId = "evt-newer-parked";
      const runningId = "evt-newer-running";
      const now = Date.now();
      const parked = parkedGate(key, parkedId, now);
      const opts: MountOpts = {
        pathname: `/p/${key}`,
        key,
        intervals: SHORT_POLL,
        events: [parked],
        eventDetails: { [parkedId]: { ...parked, decisions: [] } },
        agents: [{ agentId: POSTER, status: "online", liveness: "online" }],
      };
      await mountApp(opts);
      await openWorkflowTab();
      expect(findingRowsInNow()).toHaveLength(3);

      // The user answered in the harness; the run drives on.
      const running = runningGate(key, runningId, now + 5_000);
      opts.events.push(running);
      opts.eventDetails[runningId] = { ...running, decisions: [answerDecision(now + 2_000)] };
      await waitForPollTick();

      expect(document.querySelector('[data-testid="gate-pane"]')).not.toBeNull();
      expect(findingRowsInNow()).toHaveLength(0);
    },
    POLL_TEST_TIMEOUT_MS,
  );

  test(
    "once the run is sealed, Now clears and no findings list remains",
    async () => {
      const key = "now-findings-sealed";
      const parkedId = "evt-sealed-parked";
      const sealedId = "evt-sealed-seal";
      const now = Date.now();
      const parked = parkedGate(key, parkedId, now);
      const opts: MountOpts = {
        pathname: `/p/${key}`,
        key,
        intervals: SHORT_POLL,
        events: [parked],
        eventDetails: { [parkedId]: { ...parked, decisions: [] } },
      };
      await mountApp(opts);
      await openWorkflowTab();
      expect(findingRowsInNow()).toHaveLength(3);

      const sealed = sealedGate(key, sealedId, now + 5_000);
      opts.events.push(sealed);
      opts.eventDetails[sealedId] = { ...sealed, decisions: [] };
      await waitForPollTick();

      expect(document.querySelector('[data-testid="gate-pane"]')).toBeNull();
      expect(textOf(nowPane())).toBe("Nothing running \u2192 Roadmap");
      expect(findingRowsInNow()).toHaveLength(0);
    },
    POLL_TEST_TIMEOUT_MS,
  );
});

describe("an answer decision shows among the gate's decisions", () => {
  function expectAnswerRow(scope: ParentNode): void {
    const rows = Array.from(scope.querySelectorAll<HTMLElement>('[data-testid="gate-decision-row"]'));
    expect(rows).toHaveLength(1);
    const action = rows[0]!.querySelector('[data-testid="gate-decision-action"]');
    expect(textOf(action)).toBe("answer");
    const text = textOf(rows[0]!);
    expect(text).toContain("review");
    expect(text).toContain("question-7");
    expect(text).toContain("Keep the 1.1.0 docs; only correct the usage text");
  }

  test("live: Now's gate view of the parked run shows the answer with the question's id and the answer's text", async () => {
    const key = "now-answer-live";
    const id = "evt-answer-live";
    const now = Date.now();
    const parked = parkedGate(key, id, now);
    await mountApp({
      pathname: `/p/${key}`,
      key,
      events: [parked],
      eventDetails: { [id]: { ...parked, decisions: [answerDecision(now - 1_000)] } },
    });
    await openWorkflowTab();

    const pane = document.querySelector('[data-testid="gate-pane"]');
    expect(pane).not.toBeNull();
    expectAnswerRow(pane!);
  });

  test("sealed: the sealed gate's drill-in shows the answer with the question's id and the answer's text", async () => {
    const key = "now-answer-sealed";
    const id = "evt-answer-sealed";
    const now = Date.now();
    const sealed = sealedGate(key, id, now);
    await mountApp({
      pathname: `/p/${key}/run/${id}`,
      key,
      events: [sealed],
      eventDetails: { [id]: { ...sealed, decisions: [answerDecision(now - 1_000)] } },
    });
    await settleReads();

    expectAnswerRow(document);
  });
});
