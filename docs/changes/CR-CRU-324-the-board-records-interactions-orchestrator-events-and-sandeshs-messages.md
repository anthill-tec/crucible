# CR-CRU-324 — the board records interactions, orchestrator events and Sandesh's messages

**Status:** COMPLETED 2026-12-23 · filed 2026-12-19 · from `docs/research/DN-crucible-agent-activity.md` (approved 2026-12-19)
**Type:** feature
**Depends on:** CR-CRU-323
**Release:** 1.1.0, wave 13
**Points:** 5
**Design reference:** `docs/research/DN-crucible-agent-activity.md`; storyboard `.lavish/crucible-v2-design.html` §telemetry; Model B #1876, #1878, #1893, #1895; Sandesh #1890

## Context

The timeline draws who dispatched, reported to and wrote to whom. Each tool reports its own: Model B's dispatcher reports agent sessions and the orchestrator's own events, and Sandesh reports its messages directly (agreed with Sandesh, #1890; its side shipped in Sandesh 0.5.0).

## Scope

- **Who dispatched a session:** `session-start --dispatched-by <actor>`.
  - A dispatch is the session's start, from the actor named to the agent. A report is its end as `done`, back to that actor. Neither
    is reported a second time.
  - Not given, it reads unknown. A session abandoned or ended as unknown has no report.
  - The actor is named by its agent id on the board, as is an event's reporter. It is the id `WORKFLOW_ORCHESTRATOR` gives a
    message's orchestrator, so the three meet on one lane.
- **`orchestrator-event`, a client verb:** a type named by the reporter (a ruling asked, an override consented, a
  routing change, a gap analysis started or finished, …), its reporter, a short text, and a cycle, a CR or neither. It is a record,
  and Crucible attaches no meaning of its own to the type. Its cycle may have finished.
- **`POST /api/v2/messages`**, the contract agreed with Sandesh:
  - the record holds `version`, `store`, `id`, `inReplyTo`, `sentAt`, `kind`, `subject`, `from` (address and
    project) and `recipients` (address, project, role to or cc);
  - it carries no body or summary, and the board keeps no field the contract doesn't name;
  - it is idempotent on `(store, id)`: 201 for new, 200 with `changed: false` for a repeat, 400 with the reason
    when malformed;
  - it is bounded, since a message is never deleted: a subject of at most 1,000 characters, at most 100 recipients, and a `sentAt` no
    further ahead than the board allows any report. Anything beyond is malformed;
  - a refusal never repeats an object or a list it was sent;
  - it is filed, then answered, well within Sandesh's one second.
- **Mapping, when read.** The board keeps each record once, as sent. A project reads the messages its `SANDESH_PROJECT`
  metadata names as sender or recipient, those sent before it was recorded included.
  - The project's `SANDESH_ADDRESS` is its orchestrator, `WORKFLOW_ORCHESTRATOR`. Another address of the project, such as a
    Track's, is the project's own, under that address.
  - An address of another project the board maps the same way reads as that project's.
  - An address of a project the board doesn't map is an external party, under its own name and project.
- **The reads.** A project's orchestrator events, by CR, cycle and time; and its messages, by time, since a message names no CR. A session
  reads who dispatched it.

## Acceptance criteria

- **AC1:** a session started with its dispatcher reads back who dispatched it, and one started without reads unknown;
- **AC2:** an orchestrator event of any reporter-named type is recorded and read back with its type unchanged;
- **AC3:** a Sandesh record posted to the endpoint is read by each project it concerns; a repeat is answered 200 `changed: false` and adds nothing; a malformed record is refused 400 with the reason;
- **AC4:** an address of a project the board doesn't map reads as an external party under its own name and project;
- **AC5:** the help and the RUNBOOK describe the flag, the verb and the endpoint (reviewed, not tested).

## Non-goals

- message bodies or summaries; reading Sandesh; defining Model B's event types; drawing any of it (CR-CRU-329).
