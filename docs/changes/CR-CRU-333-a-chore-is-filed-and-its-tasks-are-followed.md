# CR-CRU-333 — A chore is filed and its tasks are followed

**Status:** FILED 2026-12-20
**Type:** minor
**Depends on:** none
**Release:** 1.2.0, wave 14
**Points:** 8
**Design reference:**

- DN-crucible-chores (APPROVED 2026-12-20) §3 rulings 1, 2, 7–13, §4–§6, §13;
- storyboard F36 (the chore row in its wave), F37 (the open chore holds its lane).

## Context

A chore today leaves no trace on the board except loose commits. While one runs, Now reads "Nothing running", and
`next`, the waves and the lane guard see only CRs. The DN models a chore as a plan without a CR: a queue entry of kind
`chore` whose tasks are cycle rows of kind `task`, so runs, bindings and sessions attach to a task as they do to a
cycle.

## Scope

- **The store (schema v27):** a queue entry and a plan carry a `kind`, `cr` or `chore`. A chore entry carries its
  reason, branch and listed tasks. A cycle may be of kind `task`. Existing rows read as `cr`.
- **Filing:** `chore-plan --chore CHORE-<PRJ>-NNN --title … --reason … --branch develop|release/X|hotfix/X
  --release X [--wave N | --unplanned] --task "…" [--task "…" …]`.
  - The entry is PENDING; no plan is open yet.
  - An id not shaped `CHORE-<PRJ>-NNN` is refused; `cr-plan` refuses an id starting `CHORE-`.
  - A feature branch is refused. `release/X` or `hotfix/X` must match `--release X`.
  - `--unplanned` places it in its release's Unplanned row, outside the waves.
- **Following the tasks:** `task-activate`, `task-done --commit <sha> [--commit …] | --no-commit`, and
  `task-skip --reason …`, in order, one active at a time.
  - The first `task-activate` opens the chore's plan from its tasks; the entry is IN_PROGRESS.
  - `task-add --chore … --task "…"` appends a task to an open chore.
  - `chore-void --reason …` drops a chore never started.
  - A task's commits are recorded with it.
- **A task works as a cycle:** an agent bound to it, a run filed against it, the refusal of an unattributed run while
  it is active.
- **One open item per lane:** an open chore refuses a CR's `plan-file` on its lane, and an open CR refuses a chore's
  first `task-activate`, each naming the open item.
- **`next` and the waves:** `next` returns the first actionable entry in seq order, CR or chore; for a chore its help
  names `task-activate`. Unplanned chores are never returned. A pending planned chore keeps its wave unfinished.
- **Who files:** the verbs are orchestrator verbs, as `cr-plan` is.
- **The verbs** live in a sibling client module, registered once for every client. `_crucible_axi.py` stays under its
  size ceiling.

## Acceptance criteria

- **AC1:** `chore-plan` files a pending chore with its tasks, in its wave or its release's Unplanned row; a malformed
  id, a `CHORE-` id given to `cr-plan`, a feature branch, or a release branch that disagrees with `--release` is
  refused.
- **AC2:** the tasks are activated, done with their commits, or skipped with a reason, in order; `task-add` appends
  one; `chore-void` drops an unstarted chore.
- **AC3:** a run filed while a task is active is attributed to that task, and an agent can bind to it.
- **AC4:** a lane holds one open item: an open chore refuses a CR's plan-file, and an open CR refuses a chore's start.
- **AC5:** `next` returns a planned chore in seq order with `task-activate` as its help, never an unplanned one, and a
  pending planned chore keeps its wave unfinished.
- **AC6:** a store from before v27 opens with every entry as a CR.
- **AC7:** the RUNBOOK and `clients/STATUS-CONTRACT.md` describe filing and following a chore and the lane rule.

## Non-goals

- A gate, RED/GREEN/VERIFY or points for a chore.
- Closing a chore and its flag (CR-CRU-334), the board's views (CR-CRU-335), the notes (CR-CRU-336).
