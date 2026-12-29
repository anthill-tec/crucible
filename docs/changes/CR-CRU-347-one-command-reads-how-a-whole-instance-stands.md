# CR-CRU-347 — one command reads how a whole instance stands

**Status:** FILED 2026-12-29 · asked for by Genesis's mainline (Sandesh #3378), for the user · filed by the user's leave, 2026-12-29
**Type:** feature
**Depends on:** none
**Release:** 1.2.0, wave 14
**Points:** 8, to be scored again at its gap analysis

## Context

A project that watches others has to ask the board route by route, in each project's folder: a client reads the board its project's `crucible.toml` names, and no command shows all projects. The board already keeps nearly all that is asked for.

## Scope

- **`monitor`,** a read verb of every client, usable outside any project's folder.
- **The instance is chosen by name,** `--instance <name>`, from addresses declared in the install's configuration. None is guessed; with several declared and none named it refuses and lists them. The answer names the instance, its address, version and
  store schema.
- **All its projects, one row each:** work active now, the release in progress with its target and forecast, whether the target has passed, open waits, failed gates, agents by liveness. Server health stands apart from all of these.
- **Every value says what it is:** a figure, zero, *unknown* (nobody reported it), *not supported* by that board's version, or *unreachable*. Every answer carries when it was read and when the board last heard of that project.
- TOON by default, `--fields`, `--format json`, and pages for long lists.

## Acceptance criteria

- **AC1:** two instances are read independently in the same session, and one being down changes nothing in the other's answer but its own *unreachable*;
- **AC2:** no call registers, writes a heartbeat, or changes an agent's liveness, a project or a workflow: the store is the same before and after;
- **AC3:** a project with nothing running and release CRs pending reads as idle with work pending, never as inactive or as done;
- **AC4:** unknown, zero, empty, not supported and unreachable are five different answers;
- **AC5:** a target that has passed on an open release reads *overdue*, with how long;
- **AC6:** the help of `status`, `plans` and `queue` leads to it.

## Non-goals

Acting on anything; a page for it (the view across projects is a design of its own); message subjects, unless the user allows them.
