# CR-CRU-336 — The release notes list a release's noticeable chores

**Status:** FILED 2026-12-20
**Type:** minor
**Depends on:** CR-CRU-334
**Release:** 1.2.0, wave 14
**Points:** 3
**Design reference:** storyboard F39 (APPROVED 2026-12-20); DN-crucible-chores §3 ruling 14, §9, §10, §13 items 4, 6
and 7; Model B #1913; CR-CRU-187 (the drafted notes).

## Context

The drafted release notes (CR-CRU-187) list a release's CRs only. Model B's user ruled (#1913) that a chore belongs
in the notes only when a user of the release would notice it, such as a docs update; the user ruled that a declared
list of paths decides it.

## Scope

- **The declaration:** `[chore] notes = [...]` in `crucible.toml`, git-style globs as `deliverables`.
- **The notes:** `release-notes` adds a `### Maintenance` section after the CR sections, one line per chore of the
  release whose named commits touched a notes path: `- <title> (CHORE-…)`. With none, or none declared, no section.
- **`chore-note --chore …`** writes one chore's title, reason, branch and tasks (with commits and skip reasons) as
  Markdown to stdout or `--out <path>`. Nothing requires it.
- **The housekeeping hint:** `release.sh start` prints a hint naming `chore-plan` for the release's housekeeping
  chore. It files nothing.
- **RELEASING.md** describes the housekeeping chore and the Maintenance section.

## Acceptance criteria

- **AC1:** the drafted notes list, under `### Maintenance`, exactly the release's chores whose commits touched a
  declared notes path, and have no such section when there are none.
- **AC2:** `chore-note` writes a chore's note as Markdown.
- **AC3:** `release.sh start` prints the `chore-plan` hint and files no chore.
- **AC4:** RELEASING.md and the RUNBOOK describe the `notes` declaration, the section and the hint.

## Non-goals

- Filing the release's housekeeping chore automatically.
