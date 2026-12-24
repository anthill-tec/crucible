# CR-CRU-327 — spend is priced, and budgets and plan quota are shown

**Status:** COMPLETED 2026-12-24 · filed 2026-12-19 · from `docs/research/DN-crucible-agent-activity.md` (approved 2026-12-19)
**Type:** feature
**Depends on:** CR-CRU-323
**Release:** 1.1.0, wave 13
**Points:** 8
**Design reference:** `docs/research/DN-crucible-agent-activity.md`; storyboard `.lavish/crucible-v2-design.html` §telemetry; Model B #1876, #1878, #1893, #1895; Sandesh #1890

## Context

The user chooses each role's model and plan by what the work costs, and nothing shows that cost. Model B's answers are in #1893, and storyboard F34 is approved.

## Scope

- **A price table per provider and model** in configuration: a shipped default beside the shipped limits, which the board's own
  `crucible.toml` can override or add to. Each shipped price is the vendor's published one, with its source and date.
  - A session's cost is derived when it is read, from its tokens by category: input, output, cache read and cache creation.
    Thinking tokens are part of output and are never added to it.
  - On a plan, the cost is notional, at list price, and marked notional. When nobody said how it is billed, that reads unknown.
  - A model without a price, a session without tokens, or tokens of a category the table has no price for, has an unknown cost, never 0.
  - A model whose price rises with a long prompt is priced at its base price, and its entry says so: a session's totals don't tell how long
    each prompt was.
  - A cost the harness reports itself is kept beside the derived one.
  - The currency is US dollars. The dispatcher converts any other currency before reporting.
- **Budgets,** in dollars. They are shown, never enforced.
  - Per role: the cap the dispatcher reports with each session (CR-CRU-323).
  - Per wave: `wave-sequence --release <r> --wave <w> --budget <dollars>`, with or without `--crs`, journalled with its author and time. A
    budget can be changed or withdrawn.
  - A CR's spend is the sum of its sessions' costs, read against the sum of their caps; a wave's is its CRs', against its budget. Each says how
    many sessions it couldn't price or found without a cap.
  - Spend over a cap or a budget reads as over. The card and the lanes draw it (CR-CRU-326, CR-CRU-329).
  - A CR is over when the sessions that have a cap cost more than their caps. A session without one counts in the CR's spend, never in
    whether it is over; the read gives the capped sessions' cost beside the whole.
- **`quota`, a client verb:** a provider plan's windows (name, share used, reset time), as reported, by a project's agent. Quota is
  board-wide. Every report is kept. A window past its reset reads unknown until it is reported again.
  - `session-start --plan <name>` says which plan a session uses. Not given, it is the provider's only plan, or unknown.
- **Shares by project.** The vendor gives one figure for the whole login, so a project's share is an estimate, and says so. What a window
  grew by between two reports goes to the projects whose sessions on that plan spent in between, by their cost; growth with none is
  *outside tracked projects*, as is what was used before the first report. The parts add up to the vendor's figure.
- **The Plans strip (F34)** under the title bar, on every page; absent until a plan is reported.
  - One chip per plan, with its windows and the time last reported. Its times stay right on a page left open, past midnight included.
  - A click opens its shares by project.
  - On a narrow screen it scrolls in its own row and never widens the page. Its phone form comes with the bands (F35).
- **Folded in** (the user, 2026-12-23):
  - a report that arrives while another process holds the store waits briefly for it, and isn't lost. When the wait runs out, the answer
    says that the board was busy and to send it again. A request answered so has stored nothing, however many things it writes, and sent
    again it ends as if it had been sent once;
  - the source passes the typecheck of TypeScript 7 as well as the pinned version.

## Acceptance criteria

- **AC1:** a session's cost is derived from its tokens through the table, marked notional on a plan, unknown without a price, and an override changes it;
- **AC2:** a wave budget is declared, journalled and read back; a CR's spend reads against its sessions' caps;
- **AC3:** a quota report shows in the Plans strip on every page, with its time; its shares by project, marked as estimates, add up to the vendor's figure;
- **AC4:** spend over a cap or a budget reads as over, and nothing is refused or stopped;
- **AC5:** the help, the RUNBOOK and the shipped configuration describe the table, the budgets and `quota` (reviewed, not tested).

## Non-goals

- enforcing a budget; a budget in quota share; a price per project; prices by context length or time of day; reading quota from a vendor (the dispatcher does); the agent card (CR-CRU-326) and the Timeline (CR-CRU-329).
