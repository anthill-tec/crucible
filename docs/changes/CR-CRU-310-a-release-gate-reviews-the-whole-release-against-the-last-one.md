# CR-CRU-310 — a release gate reviews the whole release against the last one

**Status:** COMPLETED 2026-12-15 · filed 2026-12-11 · from `docs/research/DN-crucible-release-gate.md` (approved 2026-12-11)
**Type:** feature
**Priority:** high (the 1.0.0 release runs through it)
**Depends on:** CR-CRU-305 (the release start record); lands after CR-CRU-308
**Release:** 1.0.0
**Design reference:** DN-crucible-release-gate §2–§3 (stages 1–6), §4 (open questions 1, 2, 4, 5)

## Context

At the 0.5.0 release, the no-mistakes gate measured the release branch against develop and reviewed only the
version bump. It also pushed the release branch twice. The design note's rulings give Crucible its own release gate,
a client verb that wraps no-mistakes for the borrowed stages and measures against the previous release.

## Scope

- **§S1 — the verb.** Every client has `release-gate --release X.Y.Z --agent <id>`, built once in the shared module.
  It runs on the release branch and refuses anywhere else, naming the branch it expects.
- **§S2 — the base.** The gate measures `<previous release>..HEAD`, where the previous release is the project's last
  release tag, or `master` when it has none. It is never develop and never a value the operator types. The gate
  states the base it used.
- **§S3 — stages 1–6.** The gate runs no-mistakes' intent, rebase, review, test, document and lint stages, with
  `--base-branch <base>` and `push`, `pr` and `ci` always skipped, whatever `[gate] skip` declares. The intent is
  built from the CRs the board closed for X.Y.Z and the CHANGELOG `[X.Y.Z]` section.
- **§S4 — fixes and stops.**
  - Doc drift and small mechanical defects (doc and help text, formatting, lint) that no-mistakes fixes land on the
    local release branch, each as its own commit. The gate pushes nothing.
  - Any other finding stops the gate. The envelope names the finding and the stage, and says that a defect the user
    rules on becomes a release-fix CR.
  - A stopped gate is never aborted. Running it again resumes where it stopped.
- **§S5 — no no-mistakes.** With no usable no-mistakes installed, the gate is refused before anything runs, naming
  the version it needs and how to install it.

## Acceptance criteria

- **AC1:** on a scratch repository with a previous release tag, the gate's review stage is given exactly the range
  from that tag to the release head. The test reads it from the run no-mistakes reports, or from a recording double.
- **AC2:** whatever the project declares, the gate never runs no-mistakes' push, PR or CI step, and the remote is
  unchanged after a gate.
- **AC3:** a fix the document stage makes is a commit on the local release branch after the gate, and nothing is
  pushed.
- **AC4:** a finding outside doc, help, format and lint stops the gate with `ok: false` naming it. A second run
  resumes, and never starts a fresh pipeline that drops the first run's fix commits.
- **AC5:** off a release branch, or with no no-mistakes, the gate is refused before anything runs.

## Rulings, measurements and contracts (gap analysis, 2026-12-15)

**Measured on no-mistakes v1.106.1,** on scratch repositories, with the probes in `test-reports/work/scratch/nm_*`:

- `--base-branch` takes only a branch that exists on origin. A tag is refused: `remote branch "0.1.0" does not exist
  on origin`.
- With `--skip push,pr,ci`, the pipeline's fix commits stay "preserved in the local gate". They are on neither the
  local branch, the gate repository's branch ref nor origin. `no-mistakes axi sync --recover` brings them onto the
  local branch as a fast-forward, and pushes nothing. `--recover` is refused while the run is active.
- `--yes` fixes every actionable finding, with no escalation, so the gate never uses it.
- A parked gate shows each finding as `{id, severity, file, action, description}`.
- After a fix round, the review re-reports any finding still present (`fix_review`). Answering `--ignore` again loops;
  answering `--action approve` moves the run on. The run then ends `passed-with-override`.

**Rulings:**

- **The "small mechanical" rule (the user's ruling).** A finding is fixed automatically only when its `file` is
  documentation (`*.md`, `docs/**` or `CHANGELOG*`). A finding on any other file, or on none, stops the gate: code,
  tests, and help text inside code alike.
- **CR-CRU-304 (the user's ruling)** is superseded by this CR.

**§S6, the contracts:**

- **The base (§S2, adapted to the measurement).**
  - The base is the project's git-flow production branch: `git config gitflow.branch.master`, defaulting to `master`.
    In git flow it always holds the last release.
  - Before anything runs, the gate checks that origin's base branch tip carries the project's newest release tag
    (`git describe --tags --exact-match origin/<base>`). Otherwise it refuses and names both.
  - With no release tag at all, the check is skipped. The base is still the production branch.
  - The envelope states `base` and `baseTag`.
- **The branch.** The gate runs only on `<gitflow.prefix.release, default release/>X.Y.Z`. Anywhere else it refuses
  and names the branch it expects.
- **The refusals before anything runs** (`ok: false`, exit 1, no no-mistakes call):
  - not on the release branch;
  - the base check failing;
  - no `no-mistakes` on PATH, or a version older than 1.106.1: the refusal names the version and
    `no-mistakes update`;
  - the repository has no `no-mistakes` remote: the refusal names `no-mistakes init`.
- **The intent.** It is a file the gate writes and passes as `--intent-file`. It holds:
  - the release label;
  - each CR the board's `history` lists as completed for X.Y.Z, with its title;
  - the CHANGELOG's `[X.Y.Z]` section, verbatim.
- **The run:** `no-mistakes axi run --base-branch <base> --skip push,pr,ci --intent-file <file>`. Push, PR and CI are
  always skipped, whatever `[gate] skip` declares. It is never given `--yes`.
- **The drive, at every parked gate:**
  - **When any finding is on a documentation file:** answer `respond --action fix --findings <doc ids> --ignore
    <other ids>`.
  - **When only non-doc findings remain:** answer `respond --action approve`.
  - Every non-doc finding is recorded once as a stopping finding: `{id, step, severity, file, description}`.
  - The gate drives until the run ends. It never aborts.
- **Bringing fixes home.** After the run ends, the gate runs `no-mistakes axi sync --recover`. The commits it
  brings onto the local branch are the envelope's `fixes` (sha and subject each). Nothing is pushed.
- **Resuming (AC4).** An active run on the branch is reattached and driven: `axi run` without an intent. A terminal
  run whose commits are still in the gate is recovered first. A new run then starts from the branch with every earlier
  fix commit on it.
- **The envelope.**
  - Verb `release-gate`.
  - Fields: `release`, `branch`, `base`, `baseTag`, `run` (the run id), `outcome` (no-mistakes' outcome), `steps`
    (step and status each), `fixes` and `stopped`.
  - `ok: true` and exit 0 only when `stopped` is empty and the outcome is `passed`.
  - Otherwise `ok: false` and exit 1, with a `help` saying that a stopping finding the user rules on becomes a
    release-fix CR on the release branch, and that `release-gate` is re-run once it lands.
- **Where it lives.** The verb is on every client. Its body is in `clients/_crucible_release.py`, not in
  `_crucible_axi.py`. It files nothing on the board; the board's record is CR-CRU-312.
- **Tests** never run the real no-mistakes: a recording double on `PATH` plays its answers. VERIFY drives the real
  one once, on a scratch repository.
- *Amended during FIX (cycle 1220, VERIFY 1219's picks):*
  - **What is pushed.** Nothing is pushed to origin. The gate repository (the `no-mistakes` remote) does receive the
    submitted branch and a recovery ref: `axi run` submits the branch there. The test double does the same, as the
    real tool does, and only origin is asserted unchanged.
  - **The base check fetches first.** Before reading origin's production branch, the gate runs `git fetch origin
    <base> --tags`. If the fetch fails, the gate refuses, naming the git error and `git fetch origin`, and nothing
    else runs.

## Non-goals

- Stages 7–8 (CR-CRU-311), the board record (CR-CRU-312), and the release driver and docs (CR-CRU-313).

## Estimated size

8 points.

## Close-out (2026-12-15)

Plan 322.

- **Gap analysis:** every open question was measured against no-mistakes v1.106.1 on scratch repositories:
  - with push off, fixes stay in the gate until `axi sync --recover`;
  - a tag is refused as the base;
  - `--yes` fixes everything;
  - the shape of a parked finding.

  The user ruled the doc-file rule, and CR-CRU-304 superseded. The contracts were locked in §S6 (`d8645261`).
- **Cycle 1217, RED/GREEN:**
  - RED `0e1676dc`.
  - GREEN `0edf31c8`: the refusals, the base check, the intent and the invocation.
- **Cycle 1218, RED/GREEN:**
  - RED `26a4dedd`.
  - GREEN `37d7641a`: the drive, recover, resume and the envelope. Docs `ed1b4484`.
- **Cycle 1219, VERIFY:** CHANGES-NEEDED. It drove the real no-mistakes on a scratch project: the README fix came home
  in `fixes`, the code bug was in `stopped`, the gate answered `ok: false`, and origin was untouched. F1: the RUNBOOK
  claimed the gate remote was unchanged.
  - Incident: its first scratch drives wrote to the DEV board (3850), because the scratch `crucible.toml` named no
    `[client] url`. The stray project was removed with the user's approval.
- **Cycle 1220, FIX:** F1, F2 and N3 were fixed (`00bb00bc..52089a4f`).
- **The full pre-merge gate** passed 17,701/0 in 33m55s. It is the last full CR gate: from CR-CRU-317 on, CR gates are
  scoped.

