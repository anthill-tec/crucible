# CR-CRU-290 — every UI suite waits for the board's reads before it asserts

**Status:** PENDING · from CR-CRU-285's first pre-merge gate (cycle 1129), filed on the user's ruling of 2026-12-03 ·
revised after gap analysis, 2026-12-04 (rulings R1(a), R2(a), R3(a))
**Type:** fix
**Priority:** medium. Every UI integration suite can fail under the gate's load for no fault in the code it tests.
**Depends on:** CR-CRU-285 (shipped; it fixed the one suite that failed)
**Labels:** tests, ui, flake
**Phase:** design
**Design reference:** CR-CRU-285 "After the gate" and AC7; `tests/helpers/ui-mount.ts` (`mountUi`, `settleReads`,
`waitUntil`, `waitForPollTick`)

## Context

`mountUi` (`tests/helpers/ui-mount.ts`) boots the app in happy-dom and then settles a fixed eight zero-length ticks. It
never waits for the stubbed board's reads to answer. `settleReads()` in the same helper does wait, but it gives up
silently at its 1000 ms deadline, and a suite must remember to call it.

On 2026-12-03 CR-CRU-285's pre-merge gate failed one test in `tests/integration/roadmap-wave-room.test.ts`: under the
gate's load the roadmap had not answered within those eight ticks. CR-CRU-285's cycle 1130 fixed that suite alone.

### Gap analysis (2026-12-04)

The orchestrator did the analysis; the report is `test-reports/work/reports/cr290-gap-report.md`. The baseline is the
18 mounting suites, 189 passed and 0 failed.

**The reproduction.** A throwaway copy of the repo answers every read of the stubbed board after a delay
(`test-reports/work/scratch/cr290_read_delay_probe.sh`).

- At 0 ms all 18 suites that call `mountUi(` pass.
- At 20 ms all 18 fail at least one test. That includes the five the filing counted as waiting, and
  `roadmap-wave-room`, which CR-285 had fixed.
- A slow read stands in for the gate's load: Bun's `Response` body reads become slow under load.

**Not only at mount.** With `mountUi` waiting for its reads by default (`cr290_default_wait_probe.sh`), three suites
pass at 20 ms and most still fail. The failures come after an interaction that makes new reads: a click on a project
badge, navigation between workspaces, a toggle, a PATCH followed by a refetch, opening a tab. Each test asserts after a
fixed number of ticks.

**A read that never answers.** With `settleReads` failing by name at its deadline, all 18 suites still pass at 0 ms.
No suite relies on a read that is meant to stay pending.

### Rulings

- **R1 (a):** mount and every interaction, across all 18 suites.
- **R2 (a):** `settleReads` fails by name at its deadline.
- **R3 (a):** `ui-mount.ts` keeps a test-only read-delay setting, off by default. VERIFY runs every mounting suite with
  it at 20 ms and at 60 ms. There is no standing extra tier.

## Scope

### §S1 — the shared helper (`tests/helpers/ui-mount.ts`)

- `mountUi` ends by waiting until the stubbed board's reads have settled (`settleReads`), so no suite asserts before
  the mount's reads have answered.
- `settleReads` fails by name at its deadline (`… reads still in flight after <n>ms`) instead of returning silently.
  It keeps its `performance.now()` deadline and never sleeps out a duration.
- One shared way to act and then settle: a helper that runs an interaction (a click, a navigation, an event) and
  waits for the reads it caused before returning. Suites use it, or `settleReads()` directly after the action, rather
  than counting ticks.
- **The test-only read-delay setting:** when set (an environment variable, off by default), the stubbed fetch answers
  each read after that many milliseconds. It changes nothing when unset.
  - When it is set, a mount's poll interval is stretched with it to at least eight times the delay
    (`max(pollMs, 8 × delay)`), so a refresh, which is several reads in a row, still ends before the next poll
    tick. Normal-speed runs keep their intervals.
  - *Amended during GREEN (cycle 1144, 2026-12-04, user ruling):* with a 200 ms test poll and every read 60 ms
    late, a refresh (at least four reads in a row) outlasts the poll. Refreshes then run back to back, and no wait
    can tell a refresh a poll queued from one a click queued.
  - Observation: the same holds under real load whenever a refresh outlasts the test poll. This CR does not change
    the 200 ms short poll the suites use at normal speed.

### §S2 — the suites

- Every suite under `tests/integration/` that calls `mountUi(` (18 today) waits for the board's reads after its mount
  and after every interaction that triggers reads, before it asserts on what those reads render.
  - A test that pins what happens **during** a read keeps asserting there, by an explicit condition wait
    (`waitUntil`) that names what it waits for. An example is `plan-scoping`'s "A's plan never appears even DURING B's
    own scoped fetch".
- Suites keep their names, their tests and what each test asserts. Only the waiting changes.

## Acceptance criteria

- **AC1 — under slow reads:** with the read-delay setting at 20 ms, every suite that calls `mountUi(` passes every
  test. VERIFY runs each with the setting, through the client.
- **AC2 — headroom:** the same at 60 ms.
- **AC3 — normal speed:** with the setting unset, the 18 suites pass as on develop (189 tests or more), and the bun
  unit and integration tiers stay green.
- **AC4 — the deadline names itself:** a `settleReads` whose reads do not settle by its deadline fails with an error
  naming the wait. A test in the integration tier proves it, with a stub read that never answers.
- **AC5 — the setting is inert when unset:** with the setting unset, no read is delayed. A test in the integration
  tier proves it.
- *Amended before GREEN (2026-12-04, user ruling):* AC4 and AC5 said "a unit test". Both tests mount the UI in
  happy-dom, which arms a real 1 ms timer whenever it builds or tears down a window, and the unit tier's hermetic
  check fails any timer above 0 ms. As the project already records, a happy-dom mount is integration, so the tests
  live in `tests/integration/`.
- **AC6 — no test lost its assertion:** each suite's test names and count are unchanged, apart from any test AC4 or AC5
  add. VERIFY compares the suites' assertions with develop's; they must say what they said before.

## Estimated size

5 points (gap analysis: 18 suites and every read-triggering interaction, not 12 mounts).

## Non-goals

- The app's own render or measurement timing: this CR changes the tests' waiting, not production code.
- The e2e (Playwright) suites, which already wait on locators.
- A standing delayed re-run in the gate or CI (R3).
