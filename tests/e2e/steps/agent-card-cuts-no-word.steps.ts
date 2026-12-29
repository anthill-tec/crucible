// Steps for agent-card-cuts-no-word.feature: an agent's card with a session
// cuts no word, lays nothing over anything else and draws nothing outside
// itself, at the Project pane's narrowest and widest, in each density, with
// this machine's mono font and with DejaVu Sans Mono in its place.
//
// Reuses seeding.steps.ts ("a project named … is registered"),
// pane-scroll.steps.ts ("the viewport is …"), navigation.steps.ts ("I open the
// workspace for that project"), run-lifecycle.steps.ts ("a run is started for
// agent …") and agent-card-keeps-a-long-running-file-inside-it.steps.ts (the
// density, the stream batch, "the board is drawn at density …" and "the
// project pane has no horizontal overflow").
//
// The card's parts are read by the `data-testid`s the page draws:
// `agent-row`, `agent-session`, `agent-heard` (when its agent was last heard),
// `session-state`, `session-role`, `session-cycle`, `session-model`,
// `session-elapsed`, `session-run` (the running line), `session-spend` and
// `session-toggle`; the name is `.app-agent-name-text`. What is measured is
// what the page draws: the text's own rectangles, and the boxes that clip it.
import { expect, type Locator, type Page } from "@playwright/test";
import type { DataTable } from "playwright-bdd";
import { HARNESS_AGENT_ID, registerAgent, transitionCycle, type PlanFileResponse } from "./harness.ts";
import { Step } from "./world.ts";

const TOL = 0.5;

/** The fonts a scenario draws with, as the feature names them. */
const FONTS = ["this machine's font", "DejaVu Sans Mono"] as const;

/** The mono families the page asks for (styles.css `--mono`), each drawn with DejaVu Sans Mono instead. */
const MONO_FAMILIES = ["JetBrains Mono", "Fira Code"];

function projectPane(page: Page): Locator {
  return page.locator('[data-testid="project-pane"]');
}

function cardOf(page: Page, agentId: string): Locator {
  return projectPane(page)
    .locator('[data-testid="agent-row"]')
    .filter({ has: page.locator(".app-agent-id", { hasText: agentId }) });
}

// ── setup ──────────────────────────────────────────────────────────────────

Step("these agents are registered on that project:", async ({ request, world }, table: DataTable) => {
  const projectKey = world.projectKey as string;
  for (const row of table.hashes()) {
    const res = await request.post("/api/v2/agents/register", {
      data: { projectKey, agentId: row.agent, message: "at work", status: "online", role: row.role },
    });
    expect(res.ok(), `${row.agent} registers as ${row.role}: ${await res.text()}`).toBe(true);
  }
});

/** How each spend in the table is reached: whose cost, and its cap. */
const SPENDS: Record<string, { spend?: Record<string, unknown>; capUsd: number }> = {
  "under cap": { spend: { tokens: { input: 1_150_000, output: 50_000 }, contextTokens: 3_100, costUsd: 3.1 }, capUsd: 4 },
  "over cap": { spend: { tokens: { input: 2_300_000, output: 100_000 }, contextTokens: 3_100, costUsd: 5.2 }, capUsd: 4 },
  unknown: { capUsd: 4 },
};

const NINE_FIFTY_NINE_MS = (9 * 60 + 59) * 60_000;

Step("these agents have started live sessions:", async ({ request, world }, table: DataTable) => {
  const projectKey = world.projectKey as string;
  // A session names a cycle of a plan the board holds: the table's cycles
  // are filed as one plan's, in their order, and each reads by its board id.
  // Each cycle is its own CR's plan's one cycle, made active, as a bound
  // session needs.
  const cycleLabels = [...new Set(table.hashes().map((r) => r.work!).filter((w) => w.startsWith("cycle ")))];
  const cycles = new Map<string, { id: number; cr: string }>();
  for (const [i, label] of cycleLabels.entries()) {
    const planCr = `CR-ACME-${String(342 - i)}`;
    await registerAgent(request, projectKey, HARNESS_AGENT_ID, "files the plans");
    const filed = await request.post(`/api/v2/projects/${projectKey}/plans`, {
      data: { cr: planCr, agentId: HARNESS_AGENT_ID, lane: `track-${String(i + 1)}`, cycles: [{ label, kind: "red-green" }] },
    });
    expect(filed.ok(), `${planCr}'s plan is filed: ${await filed.text()}`).toBe(true);
    const plan = (await filed.json()) as PlanFileResponse;
    await transitionCycle(request, projectKey, plan.planId, plan.cycles[0]!.id, "active");
    cycles.set(label, { id: plan.cycles[0]!.id, cr: planCr });
  }
  for (const row of table.hashes()) {
    const how = SPENDS[row.spend!];
    expect(how, `a way to reach the spend ${row.spend}`).toBeDefined();
    const work = /^cycle (\d+)$/.exec(row.work!);
    const cr = /^CR (.+)$/.exec(row.work!);
    expect(work !== null || cr !== null, `the work ${row.work} is a cycle or a CR`).toBe(true);
    expect(["now", "9h 59m ago"], `a start of ${row.started}`).toContain(row.started);
    const start = await request.post("/api/v2/sessions/start", {
      data: {
        projectKey,
        agentId: row.agent,
        role: row.role,
        harness: "pi",
        provider: "anthropic",
        model: row.model,
        effort: "high",
        billing: "pay-per-token",
        cap: { costUsd: how!.capUsd },
        ...(work !== null ? { cycleId: cycles.get(row.work!)!.id, cr: cycles.get(row.work!)!.cr } : { cr: cr![1] }),
        ...(row.started === "now" ? {} : { startedAt: Date.now() - NINE_FIFTY_NINE_MS }),
        ...(how!.spend === undefined ? {} : { spend: how!.spend }),
      },
    });
    expect(start.status(), `${row.agent}'s session starts: ${await start.text()}`).toBe(201);
    const state = await request.post("/api/v2/sessions/state", {
      data: { projectKey, agentId: row.agent, state: "working", message: "gap analysis: the agent card says what is unknown" },
    });
    expect(state.status(), await state.text()).toBe(200);
  }
});

Step(
  "that project's agents go quiet after {int} second and are lost after {int}",
  async ({ request, world }, quiet: number, lost: number) => {
    const res = await request.patch(`/api/v2/projects/${world.projectKey as string}`, {
      data: { liveness: { t1_ms: quiet * 1000, t2_ms: lost * 1000 } },
    });
    expect(res.ok(), await res.text()).toBe(true);
  },
);

Step(
  "the board reads {string} as stale and {string} as tombstoned within {int} seconds",
  async ({ request, world }, quiet: string, lost: string, seconds: number) => {
    const projectKey = world.projectKey as string;
    await expect
      .poll(
        async () => {
          const res = await request.get(`/api/v2/agents?project=${encodeURIComponent(projectKey)}`);
          const body = (await res.json()) as { agents: { agentId: string; liveness: string }[] };
          const of = (id: string) => body.agents.find((a) => a.agentId === id)?.liveness ?? "absent";
          return `${of(quiet)} / ${of(lost)}`;
        },
        { timeout: seconds * 1000 },
      )
      .toBe("stale / tombstoned");
  },
);

Step("the page draws its mono font with {string}", async ({ page, world }, font: string) => {
  expect(FONTS as readonly string[], `a font this feature draws with, not ${font}`).toContain(font);
  world.font = font;
  if (font === "this machine's font") return;
  // The test's own page: each mono family the page asks for is DejaVu Sans
  // Mono, its bold for the bold weights.
  const css = MONO_FAMILIES.flatMap((family) => [
    `@font-face { font-family: "${family}"; src: local("DejaVu Sans Mono"), local("DejaVuSansMono"); font-weight: 100 500; }`,
    `@font-face { font-family: "${family}"; src: local("DejaVu Sans Mono Bold"), local("DejaVuSansMono-Bold"); font-weight: 501 900; }`,
  ]).join("\n");
  // Appended to the page's own style sheet as the page loads it.
  await page.route("**/styles.css", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, body: `${await res.text()}\n${css}\n` });
  });
});

Step("the page's clock reads 9 hours and 59 minutes later than the board's", async ({ page }) => {
  // Date.now on the page only; its timers keep running.
  await page.clock.setFixedTime(Date.now() + NINE_FIFTY_NINE_MS);
});

// ── what the page draws ──────────────────────────────────────────────────

Step("the cards are drawn with {string}", async ({ page }, font: string) => {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const widths = await page.evaluate(async () => {
    const name = document.querySelector('[data-testid="project-pane"] .app-agent-name-text');
    if (name === null) return null;
    const style = getComputedStyle(name);
    // DejaVu Sans Mono itself, by the same local() lookup, as a family of its own.
    const bold = Number(style.fontWeight) > 500;
    const own = new FontFace(
      "probe-dejavu-sans-mono",
      bold ? 'local("DejaVu Sans Mono Bold"), local("DejaVuSansMono-Bold")' : 'local("DejaVu Sans Mono"), local("DejaVuSansMono")',
      { weight: style.fontWeight },
    );
    document.fonts.add(await own.load());
    const probe = (family: string): number => {
      const el = document.createElement("span");
      el.textContent = "MMMMMMMMMMiiiiiiiiii";
      el.style.cssText = `position:absolute;visibility:hidden;white-space:pre;left:0;top:0;font-size:${style.fontSize};font-weight:${style.fontWeight};font-family:${family}`;
      document.body.append(el);
      const w = el.getBoundingClientRect().width;
      el.remove();
      return w;
    };
    return { page: probe(style.fontFamily), dejavu: probe('"probe-dejavu-sans-mono"') };
  });
  expect(widths, "the pane draws an agent's name").not.toBeNull();
  if (font === "DejaVu Sans Mono") {
    const faces = await page.evaluate(async () => {
      const found: string[] = [];
      for (const face of Array.from(document.fonts)) {
        if (face.family.replace(/"/g, "") !== "JetBrains Mono") continue;
        await face.load().catch(() => undefined);
        found.push(`${face.weight} ${face.status}`);
      }
      return found;
    });
    expect(faces, "the page holds the mono font's faces drawn from DejaVu Sans Mono, loaded").toEqual([
      "100 500 loaded",
      "501 900 loaded",
    ]);
    expect(Math.abs(widths!.page - widths!.dejavu), "the card's mono font is drawn as DejaVu Sans Mono").toBeLessThanOrEqual(0.1);
  }
});

Step(
  "the card of {string} reads its run as {string} within {int} seconds",
  async ({ page }, agentId: string, words: string, seconds: number) => {
    const run = cardOf(page, agentId).locator('[data-testid="session-run"]');
    await expect(run).toHaveCount(1, { timeout: seconds * 1000 });
    await expect(run).toHaveText(words);
  },
);

Step(
  "the card of {string} shows its run at {int} of {int} tests within {int} seconds",
  async ({ page }, agentId: string, done: number, total: number, seconds: number) => {
    // Whatever words the line takes, its counts are on the card once the batch is drawn.
    await expect(cardOf(page, agentId)).toContainText(String(done), { timeout: seconds * 1000 });
    await expect(cardOf(page, agentId)).toContainText(String(total));
  },
);

Step("the cards of these agents show their sessions:", async ({ page, world }, table: DataTable) => {
  const agents = table.raw().map((r) => r[0]!);
  for (const agentId of agents) {
    const card = cardOf(page, agentId);
    await expect(card, `one card for ${agentId}`).toHaveCount(1, { timeout: 6000 });
    await expect(card.locator('[data-testid="agent-session"]'), `${agentId}'s card shows its session`).toHaveCount(1, {
      timeout: 6000,
    });
  }
  world.cardAgents = agents;
});

/** The words when it was last heard, in their longer form or with "heard" dropped where there is no room. */
async function heardOf(page: Page, agentId: string): Promise<string> {
  const heard = cardOf(page, agentId).locator('[data-testid="agent-heard"]');
  await expect(heard, `${agentId}'s card says when it was heard`).toHaveCount(1);
  return ((await heard.textContent()) ?? "").replace(/\s+/g, " ").trim();
}

Step("the card of {string} says it was heard {string}", async ({ page }, agentId: string, words: string) => {
  const shown = await heardOf(page, agentId);
  expect([words, words.replace(/^heard /, "")], `${agentId}'s card reads "${shown}"`).toContain(shown);
});

Step(
  "the card of {string} says it was heard in words starting {string}",
  async ({ page }, agentId: string, start: string) => {
    const shown = await heardOf(page, agentId);
    expect(shown.startsWith(start), `${agentId}'s card reads "${shown}"`).toBe(true);
    expect(shown.length, `"${shown}" says for how long`).toBeGreaterThan(start.length);
  },
);

interface CardFaults {
  agentId: string;
  /** Text drawn past a box that clips it, or behind a "…". */
  cut: string[];
  /** Two texts, or a text and the ▾, drawn over each other. */
  overlaid: string[];
  /** Anything drawn past the card's edge. */
  outside: string[];
}

/** What each card with a session draws wrong: a word cut, two things over each other, anything outside it. */
async function faultsOf(page: Page, agentIds: string[]): Promise<CardFaults[]> {
  const faults: CardFaults[] = [];
  for (const agentId of agentIds) {
    const f = await cardOf(page, agentId).evaluate((root, id) => {
      const shown = (el: Element): boolean => el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true });
      const c = root.getBoundingClientRect();
      const cut: string[] = [];
      const overlaid: string[] = [];
      const outside: string[] = [];
      const pieces: { what: string; owner: Node; left: number; right: number; top: number; bottom: number }[] = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
        const text = (n.textContent ?? "").trim();
        if (text === "" || n.parentElement === null || !shown(n.parentElement)) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        for (const r of Array.from(range.getClientRects())) {
          if (r.width <= 0 || r.height <= 0) continue;
          // What of it is drawn: its box, less what the boxes that clip it hide.
          let left = r.left;
          let right = r.right;
          let top = r.top;
          let bottom = r.bottom;
          let clipper = "";
          for (let a: Element | null = n.parentElement; a !== null; a = a === root ? null : a.parentElement) {
            const style = getComputedStyle(a);
            const ar = a.getBoundingClientRect();
            if (style.overflowX !== "visible") {
              if (left < ar.left - 0.5 || right > ar.right + 0.5) clipper ||= `${a.tagName.toLowerCase()}.${a.className}`;
              left = Math.max(left, ar.left);
              right = Math.min(right, ar.right);
            }
            if (style.overflowY !== "visible") {
              if (top < ar.top - 0.5 || bottom > ar.bottom + 0.5) clipper ||= `${a.tagName.toLowerCase()}.${a.className}`;
              top = Math.max(top, ar.top);
              bottom = Math.min(bottom, ar.bottom);
            }
          }
          if (clipper !== "") cut.push(`"${text.slice(0, 48)}" past the edge of its ${clipper}`);
          if (right - left <= 0.5 || bottom - top <= 0.5) continue;
          pieces.push({ what: text.slice(0, 48), owner: n, left, right, top, bottom });
          if (left < c.left - 0.5 || right > c.right + 0.5 || top < c.top - 0.5 || bottom > c.bottom + 0.5) {
            outside.push(`"${text.slice(0, 48)}"`);
          }
        }
      }
      for (const el of Array.from(root.querySelectorAll<HTMLElement>("*"))) {
        if (!shown(el)) continue;
        const style = getComputedStyle(el);
        if (style.textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 0.5) {
          cut.push(`"${(el.textContent ?? "").trim().slice(0, 48)}" behind a "…"`);
        }
        const before = getComputedStyle(el, "::before").content;
        const after = getComputedStyle(el, "::after").content;
        if (before.includes("…") || after.includes("…")) cut.push(`a "…" drawn on ${el.className}`);
      }
      const toggle = root.querySelector('[data-testid="session-toggle"]');
      if (toggle !== null && shown(toggle)) {
        const t = toggle.getBoundingClientRect();
        if (t.left < c.left - 0.5 || t.right > c.right + 0.5 || t.top < c.top - 0.5 || t.bottom > c.bottom + 0.5) {
          outside.push("the ▾");
        }
        for (const p of pieces) {
          if (toggle.contains(p.owner)) continue;
          const w = Math.min(p.right, t.right) - Math.max(p.left, t.left);
          const h = Math.min(p.bottom, t.bottom) - Math.max(p.top, t.top);
          if (w > 0.5 && h > 0.5) overlaid.push(`"${p.what}" under the ▾`);
        }
      }
      for (let i = 0; i < pieces.length; i++) {
        for (let j = i + 1; j < pieces.length; j++) {
          const a = pieces[i]!;
          const b = pieces[j]!;
          if (a.owner === b.owner) continue;
          const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          // Two lines' glyph boxes may touch by a sliver; text over text is more.
          const least = Math.min(a.bottom - a.top, b.bottom - b.top);
          if (w > 0.5 && h > 0.3 * least) overlaid.push(`"${a.what}" over "${b.what}"`);
        }
      }
      return { agentId: id, cut, overlaid, outside };
    }, agentId);
    faults.push(f);
  }
  return faults;
}

async function expectNoFaults(page: Page, agents: string[]): Promise<void> {
  const faults = await faultsOf(page, agents);
  for (const f of faults) {
    expect.soft(f.cut, `${f.agentId}'s card cuts no word`).toEqual([]);
    expect.soft(f.overlaid, `${f.agentId}'s card lays nothing over anything else`).toEqual([]);
    expect.soft(f.outside, `${f.agentId}'s card draws nothing outside itself`).toEqual([]);
  }
}

Step("no card cuts a word, lays one over another, or draws anything outside itself", async ({ page, world }) => {
  await expectNoFaults(page, world.cardAgents as string[]);
});

Step(
  "that card cuts no word, lays nothing over anything else, and draws nothing outside itself, its session toggle included",
  async ({ page, world }) => {
    const agentId = world.sessionAgentId as string;
    await expect(cardOf(page, agentId).locator('[data-testid="session-toggle"]'), "the card has its ▾").toBeVisible();
    await expectNoFaults(page, [agentId]);
  },
);

async function expectWholeNames(page: Page, agents: string[]): Promise<void> {
  for (const agentId of agents) {
    const drawn = await cardOf(page, agentId)
      .locator(".app-agent-name-text")
      .evaluate((el) => {
        const text = el.textContent ?? "";
        const node = Array.from(el.childNodes).find((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "") === text);
        const card = el.closest('[data-testid="agent-row"]')!;
        const cs = getComputedStyle(card);
        const room =
          card.getBoundingClientRect().width -
          Number.parseFloat(cs.paddingLeft) -
          Number.parseFloat(cs.paddingRight) -
          Number.parseFloat(cs.borderLeftWidth) -
          Number.parseFloat(cs.borderRightWidth);
        // The stretch the name may be drawn in: what the boxes that clip it leave.
        let visLeft = -Infinity;
        let visRight = Infinity;
        for (let a: Element | null = el; a !== null; a = a === card ? null : a.parentElement) {
          if (getComputedStyle(a).overflowX === "visible") continue;
          const ar = a.getBoundingClientRect();
          visLeft = Math.max(visLeft, ar.left);
          visRight = Math.min(visRight, ar.right);
        }
        const chars: { left: number; right: number; top: number; width: number }[] = [];
        if (node !== undefined) {
          for (let i = 0; i < text.length; i++) {
            const range = document.createRange();
            range.setStart(node, i);
            range.setEnd(node, i + 1);
            const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0);
            const r = rects[0];
            chars.push(r === undefined ? { left: 0, right: 0, top: -1, width: 0 } : { left: r.left, right: r.right, top: r.top, width: r.width });
          }
        }
        const hidden = chars
          .map((c, i) => ({ c, i }))
          .filter(({ c }) => c.width > 0 && (c.left < visLeft - 0.5 || c.right > visRight + 0.5))
          .map(({ i }) => `${text[i]} at ${i}`);
        return { text, oneNode: node !== undefined, chars, room, hidden };
      });
    expect(drawn.text, `${agentId}'s card draws its whole name as its text`).toBe(agentId);
    expect(drawn.oneNode, `${agentId}'s name is drawn as one run of text`).toBe(true);
    const undrawn = drawn.chars.map((c, i) => ({ c, i })).filter(({ c }) => c.width === 0).map(({ i }) => drawn.text[i]);
    expect.soft(undrawn, `every character of ${agentId} is drawn`).toEqual([]);
    expect.soft(drawn.hidden, `no character of ${agentId} is hidden by a box that clips it`).toEqual([]);
    const breaks: string[] = [];
    for (let i = 1; i < drawn.chars.length; i++) {
      if (Math.abs(drawn.chars[i]!.top - drawn.chars[i - 1]!.top) < TOL) continue;
      if (drawn.text[i - 1] === "-") continue;
      // A part between hyphens wider than the line may break inside itself.
      let from = i;
      while (from > 0 && drawn.text[from - 1] !== "-") from--;
      let to = i;
      while (to < drawn.text.length && drawn.text[to] !== "-") to++;
      const partWidth = drawn.chars.slice(from, to).reduce((sum, c) => sum + c.width, 0);
      if (partWidth <= drawn.room + TOL) {
        breaks.push(`${drawn.text.slice(0, i)} | ${drawn.text.slice(i)} (its part ${drawn.text.slice(from, to)} fits the line)`);
      }
    }
    expect.soft(breaks, `${agentId} goes on to its next line only at a hyphen`).toEqual([]);
  }
}

Step("each card draws its whole name, going on to its next line only at a hyphen", async ({ page, world }) => {
  await expectWholeNames(page, world.cardAgents as string[]);
});

Step("that card draws its whole id, going on to its next line only at a hyphen", async ({ page, world }) => {
  await expectWholeNames(page, [world.sessionAgentId as string]);
});

Step(
  "the card of agent {string} draws its whole id, going on to its next line only at a hyphen",
  async ({ page }, agentId: string) => {
    await expectWholeNames(page, [agentId]);
  },
);

async function expectLineParts(page: Page, agents: string[]): Promise<void> {
    for (const agentId of agents) {
      const parts = await cardOf(page, agentId).evaluate((row) => {
        const outcome: Record<string, { drawn: boolean; text: string }> = {};
        for (const name of ["state", "role", "cycle", "model", "elapsed", "spend"]) {
          const found = Array.from(row.querySelectorAll(`[data-testid="session-${name}"]`)).filter(
            (el) => el.closest('[data-testid="session-detail"]') === null,
          );
          const el = found[0];
          const r = el?.getBoundingClientRect();
          outcome[name] = {
            drawn:
              found.length === 1 &&
              el!.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
              r!.width > 0 &&
              r!.height > 0,
            text: (el?.textContent ?? "").replace(/\s+/g, " ").trim(),
          };
        }
        return outcome;
      });
      for (const name of ["state", "role", "cycle", "spend"]) {
        expect.soft(parts[name]!.drawn, `${agentId}'s card always draws its ${name} ("${parts[name]!.text}")`).toBe(true);
      }
      if (!parts.elapsed!.drawn) {
        expect
          .soft(parts.model!.drawn, `${agentId}'s card gave its time way, so its model went first`)
          .toBe(false);
      }
    }
}

Step(
  "each card draws its state, role and cycle or CR whole, and gives its model way before its time",
  async ({ page, world }) => {
    await expectLineParts(page, world.cardAgents as string[]);
  },
);

Step(
  "that card draws its state, role and cycle or CR whole, and gives its model way before its time",
  async ({ page, world }) => {
    await expectLineParts(page, [world.sessionAgentId as string]);
  },
);
