// What the Timeline's e2e steps share: the timeline's two reads answered in the
// board's own shape from fixed records, the CRs filed on the real board's
// queue, the view read off the page, and a way into the page through the
// browser's own protocol that costs the page nothing a main-thread watch would
// count. No step is defined here.
//
// WHY THE TIMELINE'S TWO READS ARE ANSWERED HERE, NOT BY THE BOARD: the board
// stamps every session with its own clock when the session starts, and no
// route backdates one, so a release's work spread over days cannot be made
// live inside a scenario (the reason the Timeline's first e2e gives, in
// the-timeline-tab-scrolls-zooms-and-fits-with-its-labels-pinned.steps.ts).
// Everything else (the project, its release, its queue, the page, its stream)
// is the real code; only the JSON of …/timeline?since=&until= and
// …/timeline/extent is replaced, from records the page suites share.
import { expect, type APIRequestContext, type CDPSession, type Page, type Route } from "@playwright/test";
import { stretchAsked, stretchOf, type Records } from "../../helpers/timeline-tab-records.ts";

export interface Stretch {
  since: number;
  until: number;
}

export interface TimelineAnswers {
  /** Every stretch the page has read, in order. */
  reads: Stretch[];
  /** The records the reads are answered from: a step may add to them. */
  records: Records;
}

function scopeKey(url: URL): string {
  const cr = url.searchParams.get("cr");
  const release = url.searchParams.get("release");
  const wave = url.searchParams.get("wave");
  if (cr !== null) return `cr:${cr}`;
  return wave !== null ? `release:${release}/wave:${wave}` : `release:${release}`;
}

/**
 * Answer the timeline's reads from `records`, each scope's extent from
 * `scopes` (`cr:<cr>`, `release:<r>/wave:<w>`, `release:<r>`), and log each
 * stretch read. A span still open reaches the end of the stretch asked for.
 */
export async function answerTimeline(page: Page, records: Records, scopes: Record<string, Stretch | { first: number; last: number }>): Promise<TimelineAnswers> {
  const answers: TimelineAnswers = { reads: [], records };
  await page.route(/\/api\/v2\/projects\/[^/]+\/timeline(\/extent)?(\?.*)?$/, async (route: Route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/extent")) {
      const key = scopeKey(url);
      const extent = scopes[key];
      if (extent === undefined) {
        await route.fulfill({ status: 404, json: { ok: false, error: `no records scope: ${key}` } });
        return;
      }
      await route.fulfill({ status: 200, json: { ok: true, scope: Object.fromEntries(url.searchParams), extent } });
      return;
    }
    const asked = stretchAsked(url);
    answers.reads.push(asked);
    await route.fulfill({ status: 200, json: stretchOf(answers.records, asked.since, asked.until, asked.until) });
  });
  return answers;
}

/** File `crs` on the project's queue in `release`'s one wave, `release` proposed first. */
export async function fileQueue(
  request: APIRequestContext,
  projectKey: string,
  release: string,
  wave: string,
  crs: ReadonlyArray<readonly [string, string]>,
): Promise<void> {
  const agentId = `${projectKey}-orchestrator`.slice(0, 60);
  const registered = await request.post("/api/v2/agents/register", {
    data: { projectKey, agentId, message: "files the timeline's CRs", status: "online", role: "ORCHESTRATOR" },
  });
  expect(registered.ok()).toBe(true);
  const proposal = await request.post(`/api/v2/projects/${projectKey}/release-proposals`, {
    data: { label: release, agentId, targetAt: 1_798_675_200 },
  });
  expect(proposal.ok()).toBe(true);
  for (const [cr, title] of crs) {
    const res = await request.post(`/api/v2/projects/${projectKey}/queue/plan`, {
      data: { agentId, release, wave, points: 2, cr, title },
    });
    expect(res.ok(), `${cr} is filed: ${await res.text()}`).toBe(true);
  }
}

/** The view's stretch and its box on the page. */
export async function viewOf(page: Page): Promise<Stretch & { x: number; width: number; right: number }> {
  const view = page.getByTestId("timeline-view");
  await expect(view).toBeVisible();
  return view.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return {
      since: Number(el.getAttribute("data-since")),
      until: Number(el.getAttribute("data-until")),
      x: box.x,
      width: box.width,
      right: box.right,
    };
  });
}

const protocolSessions = new WeakMap<Page, CDPSession>();

/** The page's own protocol session, opened on first use; the trace recorder does not snapshot what goes through it. */
export async function protocolSession(page: Page): Promise<CDPSession> {
  const open = protocolSessions.get(page);
  if (open !== undefined) return open;
  const session = await page.context().newCDPSession(page);
  protocolSessions.set(page, session);
  return session;
}

/**
 * Runs `fn(...args)` in the page's main world through `Runtime.evaluate` and
 * returns its (awaited) value. `fn` is sent as source, so it must be
 * self-contained; every argument must survive JSON.
 */
export async function inThePage<T>(page: Page, fn: (...args: never[]) => T | Promise<T>, ...args: readonly unknown[]): Promise<T> {
  const session = await protocolSession(page);
  const passed = args.map((a) => JSON.stringify(a)).join(", ");
  const { result, exceptionDetails } = await session.send("Runtime.evaluate", {
    expression: `(${fn.toString()})(${passed})`,
    awaitPromise: true,
    returnByValue: true,
  });
  if (exceptionDetails !== undefined) {
    throw new Error(`the page threw: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
  }
  return result.value as T;
}

/** Wait, in the page, until `probe(arg)` is true or `timeoutMs` passes; true when it held. `probe` is self-contained. */
export async function untilInThePage<A>(page: Page, probe: (arg: A) => boolean, arg: A, timeoutMs: number): Promise<boolean> {
  const session = await protocolSession(page);
  const expression = `new Promise((resolve) => {
    const check = (${probe.toString()});
    const arg = ${JSON.stringify(arg)};
    const deadline = performance.now() + ${String(timeoutMs)};
    const tick = () => {
      let ok = false;
      try { ok = check(arg) === true; } catch { ok = false; }
      if (ok) resolve(true);
      else if (performance.now() >= deadline) resolve(false);
      else setTimeout(tick, 100);
    };
    tick();
  })`;
  const { result, exceptionDetails } = await session.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (exceptionDetails !== undefined) throw new Error(`the page threw: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
  return result.value === true;
}
