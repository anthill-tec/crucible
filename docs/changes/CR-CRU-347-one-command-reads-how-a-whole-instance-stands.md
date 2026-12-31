# CR-CRU-347 — one command reads how a whole board stands

**Status:** FILED 2026-12-29 · its design approved by the user on the monitoring page, 2026-12-29 · asked for by Genesis's mainline (Sandesh #3378), for the user · filed by the user's leave, 2026-12-29
**Type:** feature
**Depends on:** none
**Release:** 1.2.0, wave 14
**Points:** 8, to be scored again at its gap analysis: smaller since the choice between boards left it
**Design reference:** `docs/design/crucible-monitoring.html`, the contract for the answers and the words

## Context

A project that watches others has to ask the board route by route, in each project's folder: a client reads the board its project's `crucible.toml` names, and no command shows all projects.

**Which boards there are, and which to ask, is not Crucible's** (the user, 2026-12-29): Genesis keeps track of Production and Dev and asks each. A command answers for the one board it is asked at. The board already keeps nearly all that is asked for.

## Scope

- **`monitor`,** a read verb of every client. It asks the board its folder's `crucible.toml` names, and needs no project's key. `--project <name>` reads one project closer.
- **Every answer says which board gave it:** address, version, store schema, and when it was read. It is read at that moment, never kept ready.
- **All its projects, one row each:** work active now, the release in progress with its target and forecast, whether the target has passed, failed gates, agents by liveness, and as owner the orchestrator with the agent at work. Server health stands apart from all of these.
- **Every value says what it is:** a figure, zero, *unknown* (nobody reported it), *not supported* by that board's version, or *unreachable*. Every answer carries when it was read and when the board last heard of that project.
- **One word for how a project stands,** by the page's table: working, blocked, complete, idle, inactive, nothing planned, unknown. When a waiting project turns from idle to inactive is a setting of the project, 24 hours where nothing is set.
- TOON by default, `--fields`, `--format json`, and pages for long lists.

## Acceptance criteria

- **AC1:** every answer names its board's address, version, schema and the time it was read, and a board that can't be reached says so and nothing else;
- **AC2:** no call registers, writes a heartbeat, or changes an agent's liveness, a project or a workflow: the store is the same before and after;
- **AC3:** a project with nothing running and release CRs pending reads as idle, or as inactive once its time has passed, and says how much is pending; it never reads as done;
- **AC4:** unknown, zero, empty, not supported and unreachable are five different answers;
- **AC5:** a target that has passed on an open release reads *overdue*, with how long;
- **AC6:** the help of `status`, `plans` and `queue` leads to it;
- **AC7:** each word for how a project stands is given in its case and in no other, the project's own setting for *inactive* included.

## Non-goals

Choosing between boards, or putting the answers of several together (Genesis); acting on anything; a person as owner; a page for it (the view across projects is a design of its own); reading only what changed, which comes with the event record.
