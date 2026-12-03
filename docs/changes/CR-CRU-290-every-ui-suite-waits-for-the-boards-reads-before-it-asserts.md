# CR-CRU-290 — every UI suite waits for the board's reads before it asserts

**Status:** PENDING · from CR-CRU-285's first pre-merge gate (cycle 1129), filed on the user's ruling of 2026-12-03 ·
Pre-review: not started
**Type:** fix
**Priority:** medium. Twelve integration suites can fail under the gate's load for no fault in the code they test.
**Depends on:** CR-CRU-285 (shipped; it fixed the one suite that failed)
**Labels:** tests, ui, flake
**Phase:** design
**Design reference:** CR-CRU-285 "After the gate" and AC7; `tests/helpers/ui-mount.ts` (`mountUi`, `settleReads`,
`waitUntil`)

## Context

`mountUi` (`tests/helpers/ui-mount.ts`) boots the app in happy-dom and then settles a fixed eight zero-length ticks. It
never waits for the stubbed board's reads to answer. `settleReads()` in the same helper does wait, but it gives up
silently at its 1000 ms deadline, and a suite must remember to call it.

On 2026-12-03 CR-CRU-285's pre-merge gate failed one test in `tests/integration/roadmap-wave-room.test.ts`, a suite
CR-CRU-284 added. Under the gate's load the roadmap had not answered within those eight ticks, so no wave box was
drawn when the test asserted. The suite passed alone three times out of three. CR-CRU-285's cycle 1130 (`fe081fd0`)
fixed that suite alone: its `mount()` now waits on `settleReads()` and on a named `waitUntil` for what it asserts.

Twelve more suites call `mountUi(` and never call `settleReads` or `waitUntil` (listed by CR-CRU-285's FIX agent,
`test-reports/work/reports/cr285-1130-fix-report.md`), all under `tests/integration/`:

- `agent-card-idle-and-refusal` :63
- `agent-runtime-pane` :71
- `gate-decision-trail` :202
- `home-marker-parity` :162
- `inpane-liveness` :155
- `plan-scoping` :161
- `roadmap-selection-durability` :357
- `run-timeline-accordion` :125
- `workflow-gate-widget` :162
- `workflow-history-refinements` :130
- `workflow-now-pane` :197
- `workflow-tab` :117

Each asserts on data the board answers, so each can fail the same way under load.

## Open questions (for the gap analysis and the user)

1. **Where the wait lives:** in `mountUi` itself, so that every suite waits by default and none can forget, or in each
   suite's own mount?
2. **A wait that never ends:** should `settleReads()` fail by name at its deadline instead of returning silently? Some
   suites may mount with reads that are meant to stay pending (a stalled-read or liveness test). Which ones, and how do
   they opt out?
3. **Which of the twelve really race:** a suite whose first assertion already waits on its own condition may not. Count
   them, and check whether the five suites that do wait cover every mount in their files.
4. **How to prove it:** is there a way to reproduce gate-level load for one suite, short of running the whole gate?

## Specification

To be written after the gap analysis answers the questions above.

## Estimated size

3 points, provisional until the gap analysis. A shared default wait in `mountUi` plus its opt-out for deliberately
pending reads is about 2 points; reviewing and re-running the twelve suites is the rest.

## Non-goals

- The app's own render or measurement timing: this CR changes the tests' waiting, not production code.
- The e2e (Playwright) suites, which already wait on locators.
