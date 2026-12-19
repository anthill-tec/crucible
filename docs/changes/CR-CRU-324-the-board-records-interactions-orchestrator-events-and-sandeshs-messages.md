# CR-CRU-324 — the board records interactions, orchestrator events and Sandesh's messages

**Status:** FILED 2026-12-19 · from `docs/research/DN-crucible-agent-activity.md` (approved 2026-12-19)
**Type:** feature
**Depends on:** CR-CRU-323
**Release:** 1.1.0, wave 13
**Points:** 5
**Design reference:** `docs/research/DN-crucible-agent-activity.md`; storyboard `.lavish/crucible-v2-design.html` §telemetry; Model B #1876, #1878, #1893, #1895; Sandesh #1890

## Context

The timeline draws who dispatched, reported to and wrote to whom. Each tool reports its own: Model B's dispatcher reports dispatches, reports and the orchestrator's own events, and Sandesh reports its messages directly (agreed with Sandesh, #1890; Sandesh 0.5.0 targets 2026-12-26).

## Scope

- **`interaction`, a client verb:** a dispatch or a report between two actors, with its attribution. It is a
  record.
- **`orchestrator-event`, a client verb:** a type named by the reporter (a ruling asked, an override consented, a
  routing change, a gap analysis started or finished, …), with its attribution and a short text. It is a record,
  and Crucible attaches no meaning of its own to the type.
- **`POST /api/v2/messages`**, the contract agreed with Sandesh:
  - the record holds `version`, `store`, `id`, `inReplyTo`, `sentAt`, `kind`, `subject`, `from` (address and
    project) and `recipients` (address, project, role to or cc);
  - it carries no body or summary;
  - it is idempotent on `(store, id)`: 201 for new, 200 with `changed: false` for a repeat, 400 with the reason
    when malformed;
  - it answers before it files.
- **Mapping.** The board maps each address to an actor through each project's metadata (`SANDESH_PROJECT`,
  `SANDESH_ADDRESS`, `WORKFLOW_ORCHESTRATOR`), and files each end into its own project. Any other address or
  project is an external party.
- **The reads.** A project's interactions, messages and orchestrator events, filterable by CR, cycle and time.

## Acceptance criteria

- **AC1:** a dispatch and a report recorded through the client are read back between their two actors;
- **AC2:** an orchestrator event of any reporter-named type is recorded and read back with its type unchanged;
- **AC3:** a Sandesh record posted to the endpoint is filed into each mapped project's own end; a repeat is answered 200 `changed: false` and adds nothing; a malformed record is refused 400 with the reason;
- **AC4:** an address no project maps is recorded as an external party under its own name and project;
- **AC5:** the API doc and the RUNBOOK describe the verbs and the endpoint.

## Non-goals

- message bodies or summaries; reading Sandesh; defining Model B's event types.
