# CR-CRU-327 — spend is priced, and budgets and plan quota are shown

**Status:** FILED 2026-12-19 · from `docs/research/DN-crucible-agent-activity.md` (approved 2026-12-19)
**Type:** feature
**Depends on:** CR-CRU-323
**Release:** 1.1.0, wave 13
**Points:** 8
**Design reference:** `docs/research/DN-crucible-agent-activity.md`; storyboard `.lavish/crucible-v2-design.html` §telemetry; Model B #1876, #1878, #1893, #1895; Sandesh #1890

## Context

Budgets are in cost and in quota share (the user's ruling). Model B's answers are in #1893, and storyboard F34 is approved.

## Scope

- **A price table per provider and model** in configuration: a shipped default in Crucible's `crucible.toml`,
  which a project or install can override.
  - Cost is derived from tokens by category.
  - On a plan, the cost is notional, at list price, and marked notional.
  - A cost the harness reports itself is kept beside the derived one.
  - The currency is US dollars. The dispatcher converts any other currency before reporting.
- **Budgets.**
  - Per role: the cap the dispatcher reports with each session.
  - Per wave: set at the SCRUM and declared with `wave-sequence --budget`, journalled.
  - A CR's spend is shown against the sum of its sessions' caps.
  - Budgets are shown, never enforced.
- **`quota`, a client verb:** a provider plan's windows (share used, reset time), as reported. Quota is board-wide.
- **The Plans strip (F34)** under the title bar, on every page.
  - One chip per plan, with its windows and the time last reported.
  - A click opens its shares by project, plus *outside tracked projects*, adding up to the vendor's figure.

## Acceptance criteria

- **AC1:** a session's cost is derived from its tokens through the table, marked notional on a plan, and an override changes it;
- **AC2:** a wave budget is declared, journalled and read back; a CR's spend reads against its sessions' caps;
- **AC3:** a quota report shows in the Plans strip on every page, with its time; its shares add up to the vendor's figure;
- **AC4:** spend over a cap is shown and nothing is refused or stopped;
- **AC5:** the help, the RUNBOOK and the shipped configuration describe the table, the budgets and `quota`.

## Non-goals

- enforcing a budget; reading quota from a vendor (the dispatcher does).
