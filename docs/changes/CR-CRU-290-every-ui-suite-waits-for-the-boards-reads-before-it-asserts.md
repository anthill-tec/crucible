# CR-CRU-290 — every UI suite waits for the board's reads before it asserts

**Status:** COMPLETED (shipped 2026-12-04 on develop) · from CR-CRU-285's first pre-merge gate (cycle 1129), filed on the user's ruling of 2026-12-03 ·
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

### §S2 — the suites

- Every suite under `tests/integration/` that calls `mountUi(` (18 today) waits for the board's reads after its mount
  and after every interaction that triggers reads, before it asserts on what those reads render.
  - A test that pins what happens **during** a read keeps asserting there, by an explicit condition wait
    (`waitUntil`) that names what it waits for. An example is `plan-scoping`'s "A's plan never appears even DURING B's
    own scoped fetch".
  - A test that cannot rely on the board going quiet, such as one mounted with the 200 ms test poll, waits for what
    it asserts by a named `waitUntil`. `mountUi` and `settleReads` must not fail merely because a short poll keeps
    the board refreshing.
- One test's late reads never reach the next test: a torn-down mount's reads change no other mount's count and
  never run its app again.
- Suites keep their names, their tests and what each test asserts. Only the waiting changes.

## Acceptance criteria

- **AC1 — under slow reads:** with the read-delay setting at 20 ms, every suite that calls `mountUi(` passes every
  test. VERIFY runs each with the setting, through the client.
- **AC2 — headroom, for information:** VERIFY also runs every mounting suite at 60 ms and reports the result. It is
  not a pass bar.
  - *Amended during GREEN (cycle 1144, 2026-12-04, user ruling):* AC2 required every suite to pass at 60 ms. A
    delay on every read is a way to reveal the races, not a load the gate produces. At 60 ms a refresh of about ten
    reads in a row outlasts the suites' 200 ms test poll, so a polling shell never goes quiet. Meeting that would
    take harness machinery (stretched polls and deadlines) for a made-up load, not for the flake this CR fixes. A
    poll-stretch amendment made earlier in the cycle was reverted.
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

## Close-out (2026-12-04)

Plan 303.

- **Gap analysis:** done by the orchestrator. Every read was delayed on a throwaway copy, and all 18 mounting suites
  failed at 20 ms (`test-reports/work/reports/cr290-gap-report.md`). The user ruled R1(a), R2(a) and R3(a); spec
  `daaa1c76`.
- **Cycle 1143, red-green, the helper:**
  - RED `91f512c7`. Its tests mount happy-dom, which arms a real 1 ms timer that the unit tier's hermetic check
    refuses. The user ruled they move to the integration tier, amended before GREEN (`30338c4b`, `295740b6`).
  - GREEN `aef7cf68`: `mountUi` waits for its reads, `settleReads` names a read that never answers, `actThenSettle`,
    and the `CRUCIBLE_UI_READ_DELAY_MS` setting. Test fix `d3db64d4`: two assertions pinned VanJS's own
    one-second timer.
- **Cycle 1144, red-green, the suites:**
  - RED mapped 80 failures at 20 ms. About half were the helper's: one test's late reads reached the next test, and
    a 200 ms test poll never let the board go quiet.
  - A poll stretch (`3dfdf47d`) was ruled and then reverted (`3456cca0`): it built harness machinery for a made-up
    load. The user ruled instead that 60 ms is reported, not required, and that polling tests wait for what they
    assert (`eb14a06c`, amended during GREEN).
  - GREEN-B: the helper retires a torn-down mount's reads and a wait follows its read chain (`e0bc0126`). Every
    suite waits after its mount and after each read-triggering action (`4cd3dc8d`, `7d9f8421`, `5e459d9b`).
- **Cycle 1145, VERIFY:** REQUEST CHANGES. B1: four poll tests checked what must not change too soon after the
  frame. The user picked B1, S1, S3, S4 and N1.
- **Cycle 1146, FIX:**
  - `3d0b5cec`: a wait ends silently at its deadline only on a polling mount.
  - `69d34c46`: a test proves a torn-down mount's held read never reaches the next mount.
  - `ef5fcd06`: the poll tests flush the render before their absence checks.
  - Results: 193 passed and 0 failed, unset and twice at 20 ms.
- **Pre-merge gate (cycle 1146):** 17,287 passed and 0 failed, in 28m44s (bun 5,408, python unit 4,386, python
  integration 7,493). The gate's lint ingest failed transiently, and lint re-run alone passed.
- **At 60 ms (for information):** VERIFY saw 189 passed and 3 failed. Two are short-poll tests that run past their
  5 s timeout; the third, in `roadmap-wave-room`, has no established cause.
- **Not changed (reported, outside the picked findings):**
  - S2: `inpane-liveness` tears down without `unmountUi`, so its last mount is not retired.
  - The project's `lint` verb runs ruff only, so no TypeScript linter checks the `.ts` tests.
  - The `cycle-timers` per-test assertion counts vary between runs.
