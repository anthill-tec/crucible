# CR-CRU-316 — a stray release record can be removed through the client

**Status:** FILED 2026-12-13 · on the user's ruling (2026-12-13) answering Model B's report in Sandesh #1855
**Type:** patch
**Priority:** normal
**Depends on:** none
**Release:** 1.0.0
**Design reference:** CR-CRU-052 (gated deletion); the run-deletion gate (`allowRunDeletion`, `userApproved`)

## Context

A wrong release record can reach the board. On 2026-12-13, Model B's board gained a second `1.0.0` record through a
repair that matched nothing (CR-CRU-314). Today the only way to remove such a record is a raw
`DELETE /api/v2/events/<id>`, behind the run-deletion gate. No client verb does it, and nothing checks that the event
is a release.

## Scope

- **§S1 — the verb.** Every client gains a verb that removes one release record by its event id:
  - it is gated exactly as run deletion is: the project allows deletion, and the call states the user's approval;
  - it refuses an id that is not a release record of that project;
  - it answers in an envelope naming the removed record (label, commit, CR count).
- **§S2 — finding the id.** The release records the board answers on its existing reads (`history`, `/releases`)
  carry their event id, so the caller can name the one to remove.
- **§S3 — docs.** The RUNBOOK and the verb's help describe the gate and when to use the verb.

## Acceptance criteria

- **AC1:** with deletion allowed and approval stated, the verb removes the named release record, and `/releases` no
  longer lists it.
- **AC2:** without either gate, the verb is refused and nothing is removed.
- **AC3:** an id that is not a release record of the project is refused.
- **AC4:** the release reads show each record's event id.
- **AC5:** the help and the RUNBOOK say what §S3 says.

## Non-goals

- Removing other milestone types.
- Merging records automatically.

## Estimated size

3 points.
