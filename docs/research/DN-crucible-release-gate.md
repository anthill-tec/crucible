# DN — Crucible's own release gate

**Status:** APPROVED 2026-12-11 (the user's rulings of the same day) · **For:** release 1.0.0, wave 11 (CR-CRU-310 to 313)
**Related:** CR-CRU-013 and CR-CRU-163 (`gate-run`, `[gate] skip`); CR-CRU-304 (`gate-run --base-branch`); CR-CRU-305
(the release start record); `scripts/release.sh` (CR-CRU-041); the git-workflow release rules

## 1. Why

Crucible's release gate today is the no-mistakes pipeline, run through `gate-run`. At the 0.5.0 release
(2026-12-06), it fell short in three ways:

1. **It measured the wrong range.** no-mistakes measures a branch against its PR base, which defaults to the
   repository's default branch, develop. A release branch cut from develop showed it only the version bump, so its
   review read nothing of the release. Only `no-mistakes axi run --base-branch master` reviewed the whole release,
   and `gate-run` cannot pass that flag. A committed `pr.base_branch` was not honoured.
2. **Its git model is not ours.** no-mistakes pushes and opens PRs. Crucible runs no PR and pushes only through git
   flow, so `push`, `pr` and `ci` must always be skipped. A run that pushed anyway pushed the release branch twice
   on 2026-12-06.
3. **The release's own checks sat outside it.** The full regression and `pre-merge-gate --release`, the release
   driver's preflights and the install-guide check were separate manual steps. The board did not show the release
   as started until the first of them ran.

## 2. The rulings (user, 2026-12-11)

| Decision | Ruling |
|---|---|
| The borrowed stages | Crucible **wraps no-mistakes** for intent, rebase, review, test, document and lint. The base is fixed to the previous release; push, PR and CI are always off. |
| Where it lives | **A client verb on every client**, `release-gate --release X.Y.Z`, built once in the shared module. Crucible's `scripts/release.sh` calls it for Crucible itself. |
| Release verification | **Inside the gate**: the full regression and `pre-merge-gate --release` are stages of the gate, not separate steps. |
| Findings | **Doc drift and small mechanical defects are fixed** on the release branch, each as its own commit. **Anything else stops the gate** and goes to the user; a defect the user rules becomes a release-fix CR. |

## 3. The gate

`release-gate --release X.Y.Z --agent <orchestrator>` runs on the release branch, in this order:

| # | Stage | What it does | Source |
|---|---|---|---|
| 1 | intent | The release's intent: the CRs the board closed for X.Y.Z, and the CHANGELOG `[X.Y.Z]` section | no-mistakes `intent`, with the intent Crucible builds |
| 2 | rebase | The release branch is level with develop | no-mistakes `rebase` |
| 3 | review | Code review of the whole release: `<previous release>..release/X.Y.Z` | no-mistakes `review`, base = the previous release |
| 4 | test | The suites run on the release head | no-mistakes `test` |
| 5 | document | The docs and every client's `--help` against the shipped behaviour; the release's doc review | no-mistakes `document` |
| 6 | lint | The project's lint | no-mistakes `lint` |
| 7 | verification | The full `regression --release X.Y.Z` and `pre-merge-gate --release X.Y.Z`, never scoped | Crucible |
| 8 | release checks | The release driver's preflights: a dated CHANGELOG section, aligned versions, the tag prefix. The install guide's marked regions match the code. | Crucible |

After a passed gate, the release continues as today: the rehearsal push through git flow, every CI job read, the
user's go, then `finish`.

**The base** is the previous release: its tag, or `master` when the project releases from master. It is never
develop and never a value the operator types.

**Fixes** land on the local release branch as their own commits. Nothing is pushed by the gate. A stopped gate is
never aborted; it resumes where it stopped.

**The record.** One gate record on the board, filed under the release, holds:

- the base;
- each stage's outcome and duration;
- the fix commits;
- the findings that stopped it.

With CR-CRU-305's start record, the board shows the release in progress from the branch cut to its ship.

## 4. Open questions (for the CRs' gap analyses)

1. **How the borrowed stages' fixes reach the release branch with push off.** no-mistakes works in its own worktree.
   With `push` skipped, the gate must bring the run's fix commits onto the local branch itself (no-mistakes `axi
   sync` moves a branch to a *pushed* head). This needs measuring against the installed no-mistakes.
2. **What counts as "small mechanical".** The proposal: doc and `--help` text, formatting, lint fixes. Any change to
   behaviour, an API or a test's assertion stops the gate.
3. **The "test" stage and the verification stage overlap.** Both run suites. The proposal: no-mistakes' `test` runs
   the project's quick tests, and stage 7 is the full regression that counts.
4. **Which no-mistakes the gate requires,** and what it does when none is installed (refuse, naming the install).
5. **CR-CRU-304** (`gate-run --base-branch`) is overtaken by this gate for releases. Keep it for non-release gates,
   or supersede it?
6. **Model B's skill.** Model B renders a release-gate skill that drives `release-gate`; what Crucible's help and
   envelope must say for it.

## 5. The CRs (wave 11 of 1.0.0, after CR-CRU-308 and 305)

| CR | What | Size (est.) |
|---|---|---|
| CR-CRU-310 | `release-gate`: the verb, the fixed base, stages 1–6 through no-mistakes (push, PR and CI off), fixes brought onto the release branch, stop on findings | 8 |
| CR-CRU-311 | Stages 7–8 inside the gate: the full verification and the release checks | 5 |
| CR-CRU-312 | The board's release-gate record and its view (stages, base, fixes, stops) | 5 |
| CR-CRU-313 | `scripts/release.sh` drives `release-gate`; the RUNBOOK, RELEASING and the help describe the release gate | 3 |

Model B's skill pairs with these once CR-CRU-310 ships.
