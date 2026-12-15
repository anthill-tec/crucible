# CR-CRU-311 — the release gate runs the release's own verification and checks

**Status:** COMPLETED 2026-12-16 · filed 2026-12-11 · from `docs/research/DN-crucible-release-gate.md` (approved 2026-12-11) · amended at the
gap analysis on the user's rulings (2026-12-15, `test-reports/work/reports/cr311-gap-report.md`, Q1–Q4)
**Type:** feature
**Priority:** high
**Depends on:** CR-CRU-310
**Release:** 1.0.0
**Design reference:** DN-crucible-release-gate §3 (stages 7–8), §4.3

## Context

At 0.5.0 the release's full regression, its `pre-merge-gate --release`, the release driver's preflights and the
install-guide check were separate manual steps. The user ruled on 2026-12-11 that the release verification runs
inside the release gate.

**Amended at the gap analysis (user, 2026-12-15).**

- `release-gate` is a verb on every client, but the version, tag-prefix and install-guide checks are Crucible's. So the
  shared gate makes the one generic check itself, and **a project declares its own release checks as a command** (Q1).
- The gate **stops on a version source behind the release** and names the bump (Q2).
- Verification is **the full `pre-merge-gate --release` alone**. It already runs every declared suite and files each
  one under the release (CR-CRU-164), so a separate `regression --release` would rerun suites the gate ran (Q3).
- **The checks run before verification**: they take seconds, and verification takes about 35 minutes (Q4).

The stages are numbered in the order they run, so the DN's 7 and 8 swap: **stage 7 is the release checks, stage 8 is
verification.**

## Scope

### §S1: stage 7, the release checks

They run after stages 1–6 pass and their fixes are brought home.

1. **The CHANGELOG** (shared, every client). `CHANGELOG.md` at `HEAD` must hold a dated `## [X.Y.Z] - YYYY-MM-DD`
   section with notes under it, as `scripts/release.sh`'s `guard_release_notes` requires.
2. **The project's declared check.**
   - A project may declare `[release] check` in `crucible.toml`: a command line in which `{release}` stands for the
     label.
   - The gate runs it in the project directory. A non-zero exit stops the gate, and the gate shows the command's own
     output.
   - A project that declares none passes stage 7 on the CHANGELOG alone, and the envelope says no release check is
     declared.
3. **Crucible's own check.**
   - Crucible declares `check = "scripts/release.sh check {release}"`.
   - `scripts/release.sh check X.Y.Z` runs, in one place, the guards `finish` runs before it merges:
     - the dated release notes;
     - the tag prefix (`gitflow.prefix.versiontag` set and empty);
     - the committed version source, `package.json`, stating X.Y.Z;
     - the install guide.
   - `finish` calls the same guards.
   - **The version check fails** on a manifest behind the release and names `scripts/release.sh set-version X.Y.Z`.
     `finish` still aligns the manifest itself before its own check.
   - **The install guide.** In each `<!-- install-guide:… -->` region of the README, every command whose program is the
     project's own CLI (`crucible-axi <verb> …`) must be one the CLI's parser accepts. Commands of other tools (`uv`,
     `curl`, `pip`) are not checked.
     - The parser is the repository's own `crucible_axi.cli`, imported from the repository root. The command is parsed,
       never run. An unknown verb and an unknown option are both refused.
     - A README with no marked region, or no README, has nothing to check.
     - The README is read as committed at `HEAD`, like the notes and the version, so a fix not yet committed does not
       pass. (User, at VERIFY 1226, finding N2)
   - **Like every driver subcommand,** `check` runs only on a `release/*` or `hotfix/*` branch. It needs no agent, since
     it writes nothing. It exits non-zero on the first failing check and names that check and why on stderr.

### §S2: stage 8, verification

After stage 7 passes, the gate runs the full `pre-merge-gate --release X.Y.Z` through the client, never scoped and
never with `--suites`. It files every suite it runs under the release. No separate `regression --release` runs.

### §S3: stops

- A failed check or a failing verification stops the gate.
- The stop names the stage and the failure: for a check, which check and why; for verification, the red suites.
- These stages make no fix and no commit.
- A rerun after a stop runs from stage 1 again (310's resume). A fix is a commit, so the release must be reviewed
  again.

### §S4: the envelope

The envelope lists stages 7 and 8 with their outcomes after no-mistakes' steps, so CR-CRU-312 can file them. `ok` is
true only when every stage passed.

- **Each entry** in `steps` has the shape `{step, status, detail}`:
  - stage 7's `step` is `release-checks`, and stage 8's is `verification`;
  - `status` is `passed` or `failed`;
  - `detail` names what failed: the check and why, or the red suites. On a pass of stage 7 with no declared check, it
    says no release check is declared. Otherwise it is absent.
- **A stage is listed only once it runs.** A gate stopped in stages 1–6 lists no-mistakes' steps alone. A gate stopped
  at stage 7 lists no `verification` entry.
- **What `ok` means has changed.** A passed no-mistakes run alone no longer makes the gate `ok`. Existing tests whose
  subject is stages 1–6 (the fixes, the fetch, the resume) assert that those stages passed, that nothing stopped, and
  that the gate went on to stage 7. The gate's `ok` and exit 0 are asserted where stages 7 and 8 can pass. (Mainline,
  at cycle 1225's RED escalation.)

## Acceptance criteria

- **AC1.** A passing gate files one full pre-merge gate under the release, and the board's release reads show it. No
  `regression --release` runs.
- **AC2.** A gate stops at stage 7, naming the check, when the release has any of these:
  - an undated or empty CHANGELOG section;
  - a `package.json` not at X.Y.Z (the help names `set-version`);
  - a tag prefix that is not empty;
  - an install-guide `crucible-axi` command the CLI refuses.

  Stage 8 does not run.
- **AC3.** A failing suite stops the gate at stage 8, naming the red suites.
- **AC4.** On a project that declares no `[release] check`, the gate passes stage 7 on the CHANGELOG alone, and the
  envelope says no check is declared. On a project that declares one, a non-zero exit stops the gate.
- **AC5.** `scripts/release.sh finish` makes the same checks through the same function `check` uses.

## Answered at the gap analysis

- **The overlap with no-mistakes' `test` step (DN §4.3).** There is none to remove. No test command is configured, so
  the `test` step is an agent's quick check: 85 s on the last release run. Verification is the run that counts.

## Non-goals

- Stages 1–6 (CR-CRU-310).
- The board's gate record and view (CR-CRU-312).
- `release.sh gate` and the RELEASING and RUNBOOK release walk-through, including `set-version` becoming required
  before the gate (CR-CRU-313).
- Per-stack version knowledge in the shared module: each project declares its own check.

## Estimated size

5 points.

## Close-out (2026-12-16)

Plan 325.

- **Gap analysis** (`test-reports/work/reports/cr311-gap-report.md`): the stage-8 checks were Crucible's while the
  verb is on every client.
  - The user ruled Q1–Q4, all option A:
    - a declared `[release] check`;
    - the gate stops on a version behind, naming `set-version`;
    - `pre-merge-gate --release` alone;
    - the checks before verification.
  - The stages were renumbered: 7 is the checks, 8 is verification. No-mistakes' `test` step is an agent's quick check
    (85 s), so it does not overlap verification.
- **Cycle 1224, RED/GREEN (bun):**
  - RED `5dc62045`.
  - GREEN `ed290896`: `scripts/release.sh check` and the shared `release_checks`, which `finish` calls after aligning.
    A standard-library `scripts/install-guide-check.py` parses the install guide's `crucible-axi` commands with the
    CLI's own parser.
- **Cycle 1225, RED/GREEN (python):**
  - RED `3599900d` escalated once. Mainline ruled the `{step, status, detail}` entries, that a stage is listed only
    once it runs, and that the four stages-1–6 tests migrate.
  - GREEN escalated a fixture recursion: a suite-less project's stage 8 discovered the repository's own `tests`. The
    user ruled the stage-8 stand-in for stages-1–6 tests, `06697959`.
  - GREEN `09f0ea0c`: stage 8 runs in process through the client's own `main`. Docs `dc200c82`.
- **Cycle 1226, VERIFY:** APPROVE. It ran the real `release.sh check` on a scratch clone.
  - SF1: no-shell was untested.
  - SF2: the stage-7 refusals were untested.
  - N2: the README was read from the working tree.
- **Cycle 1227, FIX:**
  - `524e5a44..8ebc070e`: the user-approved SF1, SF2 and N2.
  - **The first scoped CR gate** (34m32s) selected all 12 suites and went red: 23 `finish` tests in
    `test:integration`. Three files' fake `git` answered `show HEAD:package.json` with empty success.
  - FIX2 `bae2ad98..93b5a0d7`: the fake answers like git, and a broken committed `package.json` is refused by name.
  - The `--suites test:integration` re-run passed 5,473/0 in 5m00s.
- **Left for later:**
  - CR-CRU-313: a fresh clone has no `[release] check`, because the root `crucible.toml` is untracked operator state.
  - The review between runs: the scope map has no `scripts/**`, and the python whole-suite fallback can import an
    inherited `tests` package.
