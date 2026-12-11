# CR-CRU-310 — a release gate reviews the whole release against the last one

**Status:** FILED 2026-12-11 · from `docs/research/DN-crucible-release-gate.md` (approved 2026-12-11)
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

## Open for the gap analysis

- How the run's fix commits reach the local branch with push off (DN §4.1).
- The exact boundary of "small mechanical" (DN §4.2).
- Whether CR-CRU-304 is kept for non-release gates or superseded (DN §4.5).

## Non-goals

- Stages 7–8 (CR-CRU-311), the board record (CR-CRU-312), and the release driver and docs (CR-CRU-313).

## Estimated size

8 points.
