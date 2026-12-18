// The roadmap's gate reads a started release as started.
//
// A release's start (its branch cut) is carried on the release-proposals
// read as `startedAt` (epoch SECONDS) and `startCommit`. A proposed release's
// gate in the strip (`roadmap-gate`) with `startedAt` carries
// `data-started="<YYYY-MM-DD>"` and a `roadmap-gate-started` span reading
// `started <MM-DD>`; a release never started reads as it always has, with no
// attribute and no span.
//
// The production shell (public/app.js over public/app-logic.mjs) is mounted in
// happy-dom through the shared mount (tests/helpers/ui-mount.ts), every read
// answered by this file's fixtures. happy-dom has no layout engine, so the
// strip's own measurement (the track and the gate pitch, through
// `getBoundingClientRect`) is given a box model wide enough for every gate
// here, as tests/integration/roadmap-release-strip.test.ts does.
import { describe, test, expect, afterEach } from "bun:test";
import { mountUi, unmountUi } from "../helpers/ui-mount";
import { settleDom } from "../helpers/dom-settle";

interface ReleaseFixture {
  version: string;
  commit?: string;
  releasedAt?: number;
  crs?: string[];
  timestamp: number;
}
interface ProposalFixture {
  label: string;
  targetAt?: number;
  startedAt?: number;
  startCommit?: string;
  timestamp: number;
  waves: string[];
}

const SHIP_050 = 1_787_149_125; // 2026-08-19
/** 2026-12-14T00:30:00Z — half an hour into the UTC day. */
const STARTED_AT = 1_797_208_200;
const TARGET_060 = 1_797_768_000; // 2026-12-20
const TARGET_070 = 1_800_000_000; // 2027-01-15

const SHIPPED_050: ReleaseFixture = {
  version: "0.5.0",
  commit: "c07274c",
  releasedAt: SHIP_050,
  crs: ["CR-A"],
  timestamp: SHIP_050 * 1000,
};

const PROPOSED_060_STARTED: ProposalFixture = {
  label: "0.6.0",
  targetAt: TARGET_060,
  startedAt: STARTED_AT,
  startCommit: "4f1c2ab9e0d7",
  timestamp: 1_797_000_000_000,
  waves: ["7"],
};

const PROPOSED_060: ProposalFixture = {
  label: "0.6.0",
  targetAt: TARGET_060,
  timestamp: 1_797_000_000_000,
  waves: ["7"],
};

const PROPOSED_070: ProposalFixture = {
  label: "0.7.0",
  targetAt: TARGET_070,
  timestamp: 1_797_100_000_000,
  waves: ["8"],
};

const QUEUE = [
  { cr: "CR-A", title: "Alpha", wave: "6", dependsOn: [], status: "COMPLETED", seq: 10, release: "0.5.0" },
  { cr: "CR-B", title: "Beta", wave: "7", dependsOn: [], status: "IN_PROGRESS", seq: 20, release: "0.6.0" },
];

const TRACK = 800;
const PITCH = 100;
const TRACK_LEFT = 150;

function rect(left: number, width: number): DOMRect {
  const box = { x: left, y: 0, left, right: left + width, top: 0, bottom: 0, width, height: 0, toJSON: () => box };
  return box as unknown as DOMRect;
}

/** The strip's box model: a track of eight gate pitches. */
function installLayout(): void {
  const proto = globalThis.Element.prototype as unknown as {
    getBoundingClientRect: (this: Element) => DOMRect;
  };
  proto.getBoundingClientRect = function measured(this: Element): DOMRect {
    const testid = this.getAttribute("data-testid") ?? "";
    if (testid === "roadmap-strip") return rect(0, TRACK_LEFT * 2 + TRACK);
    if (testid === "roadmap-strip-track") return rect(TRACK_LEFT, TRACK);
    if (testid === "roadmap-strip-ruler") return rect(TRACK_LEFT, PITCH);
    if (testid === "roadmap-gate") {
      const parent = this.parentElement;
      const at = parent === null ? 0 : Array.prototype.indexOf.call(parent.children, this);
      return rect(TRACK_LEFT + at * PITCH, PITCH);
    }
    return rect(0, 0);
  };
}

async function mountRoadmap(releases: ReleaseFixture[], proposals: ProposalFixture[]): Promise<void> {
  const key = "gate-started";
  const project = {
    key,
    name: key,
    type: "backend",
    agentsOnline: 0,
    agentsTotal: 0,
    active: true,
    lastActivity: Date.now(),
  };
  const ok = (body: unknown): Response =>
    ({ ok: true, status: 200, json: async () => structuredClone(body) }) as unknown as Response;
  await mountUi({
    pathname: `/p/${key}/roadmap`,
    beforeBoot: installLayout,
    fetch: (url) => {
      // `/release-proposals` before `/releases`, which would swallow it.
      if (/\/api\/v2\/projects\/[^/?]+\/release-proposals/.test(url)) {
        return ok({ ok: true, proposals, totalCount: proposals.length });
      }
      if (/\/api\/v2\/projects\/[^/?]+\/releases/.test(url)) return ok({ ok: true, releases });
      if (/\/api\/v2\/projects\/[^/?]+\/queue/.test(url)) return ok({ ok: true, entries: QUEUE });
      if (/\/api\/v2\/projects\/[^/?]+\/plans/.test(url)) return ok({ ok: true, plans: [] });
      if (/\/api\/v2\/plans(?:\?|$)/.test(url)) return ok({ ok: true, plans: [] });
      if (url.includes("/api/v2/projects")) return ok({ ok: true, projects: [project] });
      if (url.includes("/api/v2/agents")) return ok({ ok: true, agents: [] });
      if (url.includes("/api/v2/events")) return ok({ ok: true, events: [] });
      if (url.includes("/api/v2/health")) return ok({ ok: true, version: "2.0.0-test", counts: { events: 0 } });
      throw new Error(`roadmap-gate-started.test.ts: unexpected fetch url ${url}`);
    },
  });
  // The strip measures on a zero-delay timer after it is attached, then
  // re-renders its window.
  await settleDom({ ticks: 8 });
}

const gates = (): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-testid="roadmap-gate"]'));

function gate(version: string): HTMLElement {
  const el = gates().find((g) => g.getAttribute("data-version") === version);
  if (el === undefined) {
    throw new Error(`no roadmap-gate rendered for ${version}; rendered: ${gates().map((g) => g.getAttribute("data-version")).join(", ")}`);
  }
  return el;
}

const textOf = (el: Element | null | undefined): string => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

afterEach(async () => {
  await unmountUi();
});

describe("the roadmap gate — a started proposed release reads as started", () => {
  test("a proposed gate with startedAt carries data-started with the start's UTC day", async () => {
    await mountRoadmap([SHIPPED_050], [PROPOSED_060_STARTED, PROPOSED_070]);

    expect(gate("0.6.0").getAttribute("data-kind")).toBe("proposed");
    expect(gate("0.6.0").getAttribute("data-started")).toBe("2026-12-14");
  });

  test("a proposed gate with startedAt holds one roadmap-gate-started span reading `started <MM-DD>`", async () => {
    await mountRoadmap([SHIPPED_050], [PROPOSED_060_STARTED, PROPOSED_070]);

    const started = gate("0.6.0").querySelectorAll('[data-testid="roadmap-gate-started"]');
    expect(started.length).toBe(1);
    expect(started[0]!.tagName).toBe("SPAN");
    expect(textOf(started[0])).toBe("started 12-14");
  });

  test("the started gate keeps its declared target as its date", async () => {
    await mountRoadmap([SHIPPED_050], [PROPOSED_060_STARTED]);

    const g = gate("0.6.0");
    expect(g.getAttribute("data-started")).toBe("2026-12-14");
    expect(textOf(g.querySelector('[data-testid="roadmap-gate-date"]'))).toBe("2026-12-20");
  });

  test("only the started release's gate reads started — the unstarted proposal and the shipped gate carry neither", async () => {
    await mountRoadmap([SHIPPED_050], [PROPOSED_060_STARTED, PROPOSED_070]);

    expect(gates().map((g) => g.getAttribute("data-version"))).toEqual(["0.5.0", "0.6.0", "0.7.0"]);
    expect(gates().filter((g) => g.hasAttribute("data-started")).map((g) => g.getAttribute("data-version"))).toEqual([
      "0.6.0",
    ]);
    expect(document.querySelectorAll('[data-testid="roadmap-gate-started"]').length).toBe(1);
    expect(gate("0.7.0").querySelector('[data-testid="roadmap-gate-started"]') === null).toBe(true);
    expect(gate("0.5.0").querySelector('[data-testid="roadmap-gate-started"]') === null).toBe(true);
  });
});

describe("the roadmap gate — a release never started reads as today", () => {
  test("no gate carries data-started or a started span, and each gate's date reads as before", async () => {
    await mountRoadmap([SHIPPED_050], [PROPOSED_060, PROPOSED_070]);

    expect(gates().map((g) => g.getAttribute("data-version"))).toEqual(["0.5.0", "0.6.0", "0.7.0"]);
    expect(gates().filter((g) => g.hasAttribute("data-started"))).toEqual([]);
    expect(document.querySelectorAll('[data-testid="roadmap-gate-started"]').length).toBe(0);
    expect(gates().map((g) => textOf(g.querySelector('[data-testid="roadmap-gate-date"]')))).toEqual([
      "2026-08-19",
      "2026-12-20",
      "2027-01-15",
    ]);
    expect(gates().some((g) => textOf(g).includes("started"))).toBe(false);
  });
});
