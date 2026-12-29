// Steps for the-roadmap-table-wraps-titles-and-goals-to-read-them-whole.feature.
//
// Reuses seeding.steps.ts ("a project named … is registered"),
// pane-scroll.steps.ts ("the viewport is …", "the page body does not scroll
// horizontally"), navigation.steps.ts ("I open the workspace for that
// project") and workflow.steps.ts ("I click the … workspace tab").
//
// The table's parts are read by what the page draws: `roadmap-table`, its
// `roadmap-table-head`, each `roadmap-row` (`data-cr`) and the row's
// `[data-column]` cells. A cell's text is read whole when nothing of it is
// clipped: neither the cell nor anything inside it holds more than its own box
// shows, the row holding it is as tall as its lines, and the text lies inside
// the cell.
import { expect, type Page } from "@playwright/test";
import { Step } from "./world.ts";

const UNBROKEN_TITLE = `title-${"withnoplacetobreak".repeat(5)}`;
const UNBROKEN_GOAL = `goal-${"unbrokenword".repeat(10)}`;

/** What each CR is filed with; the one with no goal is `NO_GOAL`. */
const FILINGS = [
  {
    cr: "CR-RTW-1",
    title: "the burndown reads every point the release planned, the moved ones and the dropped ones too",
    goal: "an honest board that says what it knows and says that it does not know the rest",
    acs: 5,
  },
  {
    cr: "CR-RTW-2",
    title: "a run refused for want of a cycle is documented in the runbook with the way out of it",
    goal: UNBROKEN_GOAL,
    acs: 3,
  },
  { cr: "CR-RTW-3", title: "a seed", acs: 2 },
  { cr: "CR-RTW-4", title: UNBROKEN_TITLE, goal: "honest board", acs: 4 },
];
const NO_GOAL = "CR-RTW-3";

Step(
  "its release holds CRs with long titles and goals, unbroken words among them, and one with no goal",
  async ({ request, world }) => {
    const projectKey = world.projectKey as string;
    const agentId = "rtw-orchestrator";
    const registered = await request.post("/api/v2/agents/register", {
      data: { projectKey, agentId, message: "files the wrapping table's CRs", status: "online", role: "ORCHESTRATOR" },
    });
    expect(registered.ok()).toBe(true);
    const release = "0.4.0";
    const proposal = await request.post(`/api/v2/projects/${projectKey}/release-proposals`, {
      data: { label: release, agentId, targetAt: 1_798_675_200 },
    });
    expect(proposal.ok()).toBe(true);
    for (const filing of FILINGS) {
      const res = await request.post(`/api/v2/projects/${projectKey}/queue/plan`, {
        data: { agentId, release, wave: "1", ...filing },
      });
      expect(res.ok(), `${filing.cr} is filed: ${await res.text()}`).toBe(true);
    }
    const res = await request.get(`/api/v2/projects/${projectKey}/queue`);
    expect(res.ok()).toBe(true);
    const body = (await res.json()) as { entries: { cr: string; title?: string; goal?: string }[] };
    expect(body.entries.map((e) => e.cr)).toEqual(FILINGS.map((f) => f.cr));
    expect(body.entries.find((e) => e.cr === NO_GOAL)!.goal).toBeUndefined();
  },
);

async function rows(page: Page) {
  const table = page.getByTestId("roadmap-table");
  await expect(table).toBeVisible();
  await expect(page.getByTestId("roadmap-row")).toHaveCount(FILINGS.length);
}

// A read that lands draws the table anew, and a node taken hold of before then
// is off the page: it still holds its rows, and measures nothing. So every
// reading below finds the table on the page in the one evaluation that
// measures it, and is asked again until it holds.
const TABLE = '[data-testid="roadmap-table"]';
const SETTLED = 10_000;
const NO_TABLE = "the page draws no roadmap table";

Step("each roadmap row's title and goal is drawn whole, wrapped inside its cell", async ({ page }) => {
  await rows(page);
  const read = () =>
    page.evaluate(
      ({ selector, filings, noTable }) => {
        const tableEl = document.querySelector(selector);
        if (tableEl === null) return [noTable];
        const clipped = (el: Element) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
        const drawn = Array.from(tableEl.querySelectorAll<HTMLElement>('[data-testid="roadmap-row"]')).flatMap((row) =>
          ["title", "goal"].map((column) => {
            const cell = row.querySelector<HTMLElement>(`[data-column="${column}"]`);
            if (cell === null) return { cr: row.getAttribute("data-cr"), column, text: null as string | null, cut: ["no cell"] };
            const cut: string[] = [];
            for (const el of [cell, ...Array.from(cell.querySelectorAll<HTMLElement>("*"))]) {
              if (clipped(el)) cut.push(`${el === cell ? "the cell" : el.tagName} holds ${el.scrollWidth}x${el.scrollHeight} in ${el.clientWidth}x${el.clientHeight}`);
            }
            // A row may run wider than a narrow page, its box scrolling it along; it never cuts a wrapped line off below.
            if (row.scrollHeight > row.clientHeight + 1) cut.push(`the row holds ${row.scrollHeight}px of height in ${row.clientHeight}px`);
            const range = document.createRange();
            range.selectNodeContents(cell);
            const text = range.getBoundingClientRect();
            const box = cell.getBoundingClientRect();
            if (text.right > box.right + 1 || text.left < box.left - 1) {
              cut.push(`the text runs ${text.left.toFixed(0)}–${text.right.toFixed(0)} past the cell's ${box.left.toFixed(0)}–${box.right.toFixed(0)}`);
            }
            return { cr: row.getAttribute("data-cr"), column, text: (cell.textContent ?? "").replace(/\s+/g, " ").trim(), cut };
          }),
        );
        const out: string[] = [];
        for (const filing of filings) {
          for (const column of filing.goal === undefined ? ["title"] : ["title", "goal"]) {
            const want = column === "title" ? filing.title : filing.goal;
            const got = drawn.find((d) => d.cr === filing.cr && d.column === column)?.text;
            if (got !== want) out.push(`${filing.cr}'s ${column}, in full, reads ${JSON.stringify(got ?? null)}`);
          }
        }
        for (const d of drawn) if (d.cut.length > 0) out.push(`${d.cr} ${d.column}: ${d.cut.join("; ")}`);
        return out;
      },
      { selector: TABLE, filings: FILINGS, noTable: NO_TABLE },
    );
  await expect
    .poll(read, { timeout: SETTLED, message: "each title and goal reads in full, and none is cut" })
    .toEqual([]);
});

Step("the roadmap row with no goal reads a quiet dash", async ({ page }) => {
  await rows(page);
  const read = () =>
    page.evaluate(
      ({ selector, cr }) => {
        const goal = document.querySelector(selector)?.querySelector(`[data-testid="roadmap-row"][data-cr="${cr}"] [data-column="goal"]`) ?? null;
        return goal === null ? null : { state: goal.getAttribute("data-goal-state"), text: (goal.textContent ?? "").trim() };
      },
      { selector: TABLE, cr: NO_GOAL },
    );
  await expect
    .poll(read, { timeout: SETTLED, message: `${NO_GOAL}'s goal reads a quiet dash` })
    .toEqual({ state: "none", text: "—" });
});

const ALIGNED = ["cr", "title", "status", "acs", "goal", "repairs"];

Step(
  "every column of the wrapping roadmap table starts at the same place in the head and in every row",
  async ({ page }) => {
    await rows(page);
    const read = () =>
      page.evaluate(
        ({ selector, columns, noTable }) => {
          const tableEl = document.querySelector(selector);
          if (tableEl === null) return [noTable];
          const origin = tableEl.getBoundingClientRect().left;
          const head = tableEl.querySelector('[data-testid="roadmap-table-head"]');
          if (head === null) return ["the table draws no head"];
          const startOf = (line: Element, column: string) => {
            const cell = line.querySelector(`[data-column="${column}"]`);
            return cell === null ? null : cell.getBoundingClientRect().left - origin;
          };
          const out: string[] = [];
          for (const column of columns) {
            const at = startOf(head, column);
            if (at === null) {
              out.push(`the head draws no ${column}`);
              continue;
            }
            for (const row of tableEl.querySelectorAll('[data-testid="roadmap-row"]')) {
              const start = startOf(row, column);
              if (start === null) out.push(`${row.getAttribute("data-cr")} draws no ${column}`);
              else if (Math.abs(start - at) > 2) {
                out.push(`${row.getAttribute("data-cr")}'s ${column} starts at ${start.toFixed(1)}, the head's at ${at.toFixed(1)}`);
              }
            }
          }
          return out;
        },
        { selector: TABLE, columns: ALIGNED, noTable: NO_TABLE },
      );
    await expect.poll(read, { timeout: SETTLED, message: "every row's columns start where the head's do" }).toEqual([]);
  },
);

Step(
  "the roadmap table's goal column is at least {int} pixels wide in the head and in every row",
  async ({ page }, least: number) => {
    await rows(page);
    const read = async () => {
      const widths = await page.evaluate((selector) => {
        const tableEl = document.querySelector(selector);
        if (tableEl === null) return null;
        return Array.from(tableEl.querySelectorAll('[data-testid="roadmap-table-head"], [data-testid="roadmap-row"]')).map((line) => ({
          line: line.getAttribute("data-cr") ?? "head",
          width: line.querySelector('[data-column="goal"]')?.getBoundingClientRect().width ?? 0,
        }));
      }, TABLE);
      if (widths === null) return [NO_TABLE];
      const out = widths.filter((w) => w.width < least).map((w) => `${w.line}: ${w.width.toFixed(0)}px`);
      if (widths.length !== FILINGS.length + 1) out.push(`the table draws ${widths.length} lines, not ${FILINGS.length + 1}`);
      return out;
    };
    await expect.poll(read, { timeout: SETTLED, message: `the goal column is at least ${least}px wide` }).toEqual([]);
  },
);
