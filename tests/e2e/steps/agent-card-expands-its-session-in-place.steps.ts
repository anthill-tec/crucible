// Steps for agent-card-expands-its-session-in-place.feature: an agent's card
// shows its session compact, and ▾ expands it in place, inside the card and
// the Project pane, at the desktop band's narrowest.
//
// Reuses seeding.steps.ts (the project and the agent), pane-scroll.steps.ts
// ("the viewport is …") and navigation.steps.ts ("I open the workspace for
// that project"). The session starts through the board's own session-start
// route; its state through the session-state route.
//
// The card's parts are read by the `data-testid`s the page draws:
// `agent-session` (with `data-session-id`), `session-toggle` (its
// `aria-expanded`) and `session-detail`, the expanded session.
import { expect, type Locator, type Page } from "@playwright/test";
import { Step } from "./world.ts";

/** Unbroken names far longer than the Project pane is wide. */
const LONG_MODEL = `opus-${"verylongmodelname".repeat(6)}-20261219`;
const LONG_HARNESS = `claude-code-${"harnessbuild".repeat(6)}`;

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

function cardOf(page: Page, agentId: string): Locator {
  return page
    .locator('[data-testid="project-pane"] [data-testid="agent-row"]')
    .filter({ has: page.locator(".app-agent-id", { hasText: agentId }) });
}

async function boxOf(locator: Locator): Promise<Box> {
  return locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
  });
}

function toggleOf(card: Locator): Locator {
  return card.locator('[data-testid="session-toggle"]');
}

Step(
  "agent {string} has started a live session whose model and harness are long unbroken names",
  async ({ request, world }, agentId: string) => {
    const projectKey = world.projectKey as string;
    const start = await request.post("/api/v2/sessions/start", {
      data: {
        projectKey,
        agentId,
        role: "GREEN",
        harness: LONG_HARNESS,
        provider: "anthropic",
        model: LONG_MODEL,
        effort: "high",
        billing: "pay-per-token",
        cap: { costUsd: 4 },
        plan: "max-20x",
        spend: { tokens: { input: 150_000, output: 29_000 }, contextTokens: 3_100, costUsd: 1.84 },
      },
    });
    expect(start.status(), await start.text()).toBe(201);
    const body = (await start.json()) as { session: string };
    world.sessionId = body.session;
    world.sessionAgentId = agentId;
    const state = await request.post("/api/v2/sessions/state", {
      data: { projectKey, agentId, state: "working" },
    });
    expect(state.status(), await state.text()).toBe(200);
  },
);

Step(
  "the card of agent {string} shows that session, collapsed",
  async ({ page, world }, agentId: string) => {
    const card = cardOf(page, agentId);
    await expect(card).toHaveCount(1);
    const session = card.locator('[data-testid="agent-session"]');
    await expect(session).toHaveCount(1);
    await expect(session).toHaveAttribute("data-session-id", world.sessionId as string);
    await expect(toggleOf(card)).toHaveCount(1);
    await expect(toggleOf(card)).toHaveAttribute("aria-expanded", "false");
    await expect(card.locator('[data-testid="session-detail"]:visible')).toHaveCount(0);
    world.compactCardBox = await boxOf(card);
    world.paneBox = await boxOf(page.locator('[data-testid="project-pane"]'));
  },
);

Step("I focus that card's session toggle and press {string}", async ({ page, world }, key: string) => {
  const toggle = toggleOf(cardOf(page, world.sessionAgentId as string));
  await toggle.focus();
  // The toggle takes the keyboard's focus itself.
  await expect(toggle).toBeFocused();
  await page.keyboard.press(key);
});

Step("I press {string} on that card's session toggle", async ({ page, world }, key: string) => {
  const toggle = toggleOf(cardOf(page, world.sessionAgentId as string));
  await expect(toggle).toBeFocused();
  await page.keyboard.press(key);
});

Step("that card's session toggle says it is expanded", async ({ page, world }) => {
  const card = cardOf(page, world.sessionAgentId as string);
  await expect(toggleOf(card)).toHaveAttribute("aria-expanded", "true");
  await expect(card.locator('[data-testid="session-detail"]:visible')).toHaveCount(1);
});

Step("that card's session toggle says it is collapsed", async ({ page, world }) => {
  const card = cardOf(page, world.sessionAgentId as string);
  await expect(toggleOf(card)).toHaveAttribute("aria-expanded", "false");
  await expect(card.locator('[data-testid="session-detail"]:visible')).toHaveCount(0);
});

Step("that card's expanded session is drawn inside the card", async ({ page, world }) => {
  const card = cardOf(page, world.sessionAgentId as string);
  const detail = card.locator('[data-testid="session-detail"]');
  await expect(detail).toBeVisible();
  // The long names are in the expanded session.
  await expect(detail).toContainText(LONG_HARNESS);
  const c = await boxOf(card);
  const d = await boxOf(detail);
  expect.soft(d.left, "the expanded session starts inside the card").toBeGreaterThanOrEqual(c.left - 0.5);
  expect.soft(d.right, "the expanded session ends inside the card").toBeLessThanOrEqual(c.right + 0.5);
  expect.soft(d.top).toBeGreaterThanOrEqual(c.top - 0.5);
  expect.soft(d.bottom).toBeLessThanOrEqual(c.bottom + 0.5);
  // Expanded in place: the card grew down, and kept its width.
  const before = world.compactCardBox as Box;
  expect.soft(c.height, "the expanded card is taller than the compact one").toBeGreaterThan(before.height);
  expect.soft(Math.abs(c.width - before.width), "the card kept its width").toBeLessThanOrEqual(0.5);
  expect.soft(Math.abs(c.left - before.left), "the card kept its place").toBeLessThanOrEqual(0.5);
});

Step(
  "the card is drawn inside the Project pane, which is no wider than before and does not scroll sideways",
  async ({ page, world }) => {
    const card = cardOf(page, world.sessionAgentId as string);
    const pane = page.locator('[data-testid="project-pane"]');
    const c = await boxOf(card);
    const p = await boxOf(pane);
    const before = world.paneBox as Box;
    expect.soft(Math.abs(p.width - before.width), "the pane is as wide as before the card expanded").toBeLessThanOrEqual(0.5);
    expect.soft(c.left).toBeGreaterThanOrEqual(p.left - 0.5);
    expect.soft(c.right, "the card ends inside the pane").toBeLessThanOrEqual(p.right + 0.5);
    const scroll = await pane.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
    expect.soft(scroll.scrollWidth, "the pane does not scroll sideways").toBeLessThanOrEqual(scroll.clientWidth);
    const doc = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect.soft(doc.scrollWidth, "the page does not scroll sideways").toBeLessThanOrEqual(doc.clientWidth);
  },
);

Step("that card is as tall as it was before it expanded", async ({ page, world }) => {
  const card = cardOf(page, world.sessionAgentId as string);
  const c = await boxOf(card);
  const before = world.compactCardBox as Box;
  expect(Math.abs(c.height - before.height), "the collapsed card is its compact height again").toBeLessThanOrEqual(0.5);
});

// ── the compact card at the narrowest pane ─────────────────────────────────────────
//
// What is measured is what the card draws: its lines of text, and every part
// of it after the clipping of the parts that hold it. Nothing here names how
// the card is laid out.

/** How each spend label is reached: whose cost, how it is billed, and its cap. */
const SPENDS: Record<string, { provider: string; billing: string; costUsd?: number; capUsd: number }> = {
  // A model the board has no price for: the harness's own figure stands.
  "harness's": { provider: "anthropic", billing: "pay-per-token", costUsd: 1.84, capUsd: 4 },
  // A model the board prices, on a plan: the board's cost, notional.
  notional: { provider: "openai", billing: "plan", capUsd: 400 },
  // The harness's figure past the session's cap.
  "over cap": { provider: "anthropic", billing: "pay-per-token", costUsd: 5.2, capUsd: 4 },
};

Step(
  "agent {string} has started a live session on model {string} whose spend reads {string}",
  async ({ request, world }, agentId: string, model: string, label: string) => {
    const how = SPENDS[label];
    expect(how, `a way to reach the spend label ${label}`).toBeDefined();
    const projectKey = world.projectKey as string;
    const start = await request.post("/api/v2/sessions/start", {
      data: {
        projectKey,
        agentId,
        role: "VERIFY",
        harness: "claude-code",
        provider: how!.provider,
        model,
        effort: "high",
        billing: how!.billing,
        cap: { costUsd: how!.capUsd },
        spend: {
          tokens: { input: 150_000, output: 29_000 },
          contextTokens: 3_100,
          ...(how!.costUsd === undefined ? {} : { costUsd: how!.costUsd }),
        },
      },
    });
    expect(start.status(), await start.text()).toBe(201);
    const body = (await start.json()) as { session: string };
    world.sessionId = body.session;
    world.sessionAgentId = agentId;
    const state = await request.post("/api/v2/sessions/state", {
      data: { projectKey, agentId, state: "working" },
    });
    expect(state.status(), await state.text()).toBe(200);
  },
);

/** A role, and a CR whose name reads in the cycle's place, as long as the board allows. */
const LONG_ROLE = "ORCHESTRATOR";
const LONG_CYCLE = "ACMEROCKETPOWEREDROLLERSKATES-412";

Step(
  "agent {string} has started a live session on model {string} with a long state, role and cycle",
  async ({ request, world }, agentId: string, model: string) => {
    const projectKey = world.projectKey as string;
    const start = await request.post("/api/v2/sessions/start", {
      data: {
        projectKey,
        agentId,
        role: LONG_ROLE,
        harness: "codex",
        provider: "openai",
        model,
        effort: "high",
        billing: "pay-per-token",
        cap: { costUsd: 4 },
        cr: LONG_CYCLE,
        spend: { tokens: { input: 150_000, output: 29_000 }, contextTokens: 3_100, costUsd: 1.84 },
      },
    });
    expect(start.status(), await start.text()).toBe(201);
    const body = (await start.json()) as { session: string };
    world.sessionId = body.session;
    world.sessionAgentId = agentId;
    // The longest state a live session takes.
    const state = await request.post("/api/v2/sessions/state", {
      data: { projectKey, agentId, state: "working" },
    });
    expect(state.status(), await state.text()).toBe(200);
  },
);

Step("that card's spend line reads {string}, inside the card", async ({ page, world }, label: string) => {
  const card = cardOf(page, world.sessionAgentId as string);
  await expect(card.locator('[data-testid="session-spend"]')).toHaveCount(1);
  const drawn = await card.evaluate((root, wanted) => {
    const squash = (el: Element): string => (el.textContent ?? "").replace(/\s+/g, " ").trim();
    const c = root.getBoundingClientRect();
    const figure = root.querySelector('[data-testid="session-spend"]')!.getBoundingClientRect();
    // The part that draws the label: the innermost one whose whole text it is.
    const holders = Array.from(root.querySelectorAll("*")).filter(
      (el) => squash(el) === wanted && !Array.from(el.children).some((k) => squash(k) === wanted),
    );
    return holders.map((el) => {
      const r = el.getBoundingClientRect();
      let left = r.left;
      let right = r.right;
      for (let a = el.parentElement; a !== null && a !== root; a = a.parentElement) {
        if (getComputedStyle(a).overflowX !== "visible") {
          const ar = a.getBoundingClientRect();
          left = Math.max(left, ar.left);
          right = Math.min(right, ar.right);
        }
      }
      return {
        shown: Math.max(0, right - left),
        inside: left >= c.left - 0.5 && right <= c.right + 0.5,
        onTheSpendLine: Math.min(r.bottom, figure.bottom) - Math.max(r.top, figure.top) > 0,
      };
    });
  }, label);
  expect(drawn, `the card draws "${label}" once`).toHaveLength(1);
  const part = drawn[0]!;
  expect.soft(part.onTheSpendLine, `"${label}" is on the spend line`).toBe(true);
  expect.soft(part.shown, `"${label}" is drawn`).toBeGreaterThan(0);
  expect.soft(part.inside, `"${label}" is drawn inside the card`).toBe(true);
});

// ── the agent id as drawn ──────────────────────────────────────────────────────────
//
// Each character of the card's agent id part is measured where the page draws
// it, by a Range over that one character, and counted drawn only when its box
// lies wholly inside the card, the viewport and every box that clips it. What
// the card shows of the id is the characters drawn, read left to right; it is
// never read off the document's text. Nothing here names how the id is cut.

/** One character of the card's agent id part, as drawn. */
interface IdChar {
  ch: string;
  left: number;
  right: number;
  top: number;
  width: number;
  /** The horizontal window it can be drawn in: the card ∩ the viewport ∩ every clipping box. */
  visLeft: number;
  visRight: number;
}

interface IdReading {
  /** The id part's characters in document order, zero-width spaces left out. */
  chars: IdChar[];
  /** The parts drawn in the id part that carry no text (the liveness dot): their right edges. */
  textlessRights: number[];
  /** The whole id's width in the id part's own font. */
  wholeWidth: number;
  text: string;
  title: string;
  label: string;
}

const TOL = 0.5;

async function idReadingOf(page: Page, agentId: string): Promise<IdReading> {
  const id = cardOf(page, agentId).locator(".app-agent-id");
  await expect(id).toHaveCount(1);
  return id.evaluate((el, whole) => {
    const card = el.closest('[data-testid="agent-row"]')!.getBoundingClientRect();
    const clipOf = (node: Node): { left: number; right: number } => {
      let left = Math.max(0, card.left);
      let right = Math.min(document.documentElement.clientWidth, card.right);
      for (let a = node.parentElement; a !== null; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (cs.display === "inline" || cs.display === "contents" || cs.overflowX === "visible") continue;
        const r = a.getBoundingClientRect();
        const l = r.left + a.clientLeft;
        left = Math.max(left, l);
        right = Math.min(right, l + a.clientWidth);
      }
      return { left, right };
    };
    const chars: { ch: string; left: number; right: number; top: number; width: number; visLeft: number; visRight: number }[] = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const data = (node as Text).data;
      const clip = clipOf(node);
      for (let i = 0; i < data.length; i += 1) {
        if (data[i] === "\u200B") continue;
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const r = range.getBoundingClientRect();
        chars.push({ ch: data[i] ?? "", left: r.left, right: r.right, top: r.top, width: r.width, visLeft: clip.left, visRight: clip.right });
      }
    }
    const textlessRights = Array.from(el.querySelectorAll("*"))
      .filter((k) => (k.textContent ?? "").trim() === "" && k.getBoundingClientRect().width > 0)
      .map((k) => k.getBoundingClientRect().right);
    const style = getComputedStyle(el);
    const probe = document.createElement("span");
    probe.textContent = whole;
    probe.style.cssText = "position:absolute;visibility:hidden;white-space:pre;left:0;top:0";
    for (const prop of ["fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing"] as const) {
      probe.style[prop] = style[prop];
    }
    document.body.append(probe);
    const wholeWidth = probe.getBoundingClientRect().width;
    probe.remove();
    return {
      chars,
      textlessRights,
      wholeWidth,
      text: el.textContent ?? "",
      title: el.getAttribute("title") ?? "",
      label: el.getAttribute("aria-label") ?? "",
    };
  }, agentId);
}

/** Wholly drawn: a real box inside its window. */
const idCharDrawn = (c: IdChar): boolean => c.width > 0 && c.left >= c.visLeft - TOL && c.right <= c.visRight + TOL;

/** What the card draws before an id: its glyph, a tombstone, a space or an ellipsis. */
const CHROME = /^[\s⌁⚰…]*$/;

interface ShownId {
  /** Every character drawn, in document order. */
  drawn: IdChar[];
  /** The drawn characters read left to right. */
  read: string;
  /** What is drawn before the id. */
  before: string;
  /** The part of the id drawn: the longest end of the id the drawn characters end with. */
  shown: string;
  /** The drawn characters of `shown`, in document order. */
  shownChars: IdChar[];
}

function shownIdOf(reading: IdReading, agentId: string): ShownId {
  const drawn = reading.chars.filter(idCharDrawn);
  const read = [...drawn].sort((a, b) => a.left - b.left).map((c) => c.ch).join("");
  let k = Math.min(agentId.length, read.length);
  while (k > 0 && !read.endsWith(agentId.slice(agentId.length - k))) k -= 1;
  return {
    drawn,
    read,
    before: read.slice(0, read.length - k),
    shown: agentId.slice(agentId.length - k),
    shownChars: drawn.slice(drawn.length - k),
  };
}

/** The distinct lines the characters are drawn on. */
function idLineTops(chars: readonly IdChar[]): number[] {
  const tops: number[] = [];
  for (const c of chars) if (!tops.some((t) => Math.abs(t - c.top) <= 2)) tops.push(c.top);
  return tops;
}

/** Each drawn character lies right of the one before it in the document: the id reads in its own order. */
function expectOwnOrder(drawn: readonly IdChar[], agentId: string): void {
  const docOrder = drawn.map((c) => c.ch).join("");
  for (let i = 0; i + 1 < drawn.length; i += 1) {
    expect
      .soft(
        drawn[i + 1]!.left,
        `${agentId}: "${drawn[i + 1]!.ch}" is drawn right of "${drawn[i]!.ch}", which comes before it (drawn characters in document order "${docOrder}")`,
      )
      .toBeGreaterThan(drawn[i]!.left + TOL);
  }
}

Step("the card of agent {string} shows a session", async ({ page }, agentId: string) => {
  const card = cardOf(page, agentId);
  await expect(card).toHaveCount(1);
  await expect(card.locator('[data-testid="agent-session"]')).toHaveCount(1);
});

Step(
  "the card of agent {string} draws its whole id in its own order on one line, right after its liveness dot",
  async ({ page }, agentId: string) => {
    const r = await idReadingOf(page, agentId);
    const s = shownIdOf(r, agentId);
    expect.soft(s.shown, `${agentId}'s card draws "${s.read}": the whole id`).toBe(agentId);
    expect.soft(s.before, `${agentId}'s card draws "${s.read}": before the id it draws only its glyphs`).toMatch(CHROME);
    expectOwnOrder(s.drawn, agentId);
    expect.soft(idLineTops(s.shownChars), `the lines ${agentId} is drawn on`).toHaveLength(1);
    // It starts where it starts today: right after the liveness dot.
    expect(r.textlessRights.length, `${agentId}'s card draws its liveness dot`).toBeGreaterThan(0);
    const dotRight = Math.max(...r.textlessRights);
    const first = s.shownChars[0];
    expect(first, `${agentId}'s first character is drawn`).toBeDefined();
    const gap = first!.left - dotRight;
    expect.soft(gap, `${agentId} starts ${String(gap)}px after the liveness dot`).toBeGreaterThanOrEqual(-TOL);
    expect.soft(gap, `${agentId} starts ${String(gap)}px after the liveness dot`).toBeLessThanOrEqual(8);
  },
);
