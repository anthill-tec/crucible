# CR-CRU-316 — a stray release record can be removed through the client

**Status:** COMPLETED 2026-12-14 · filed 2026-12-13 · on the user's ruling (2026-12-13) answering Model B's report in Sandesh #1855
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
- **§S4 — the contracts** (locked at gap analysis, 2026-12-14):
  - **The board's route:** `DELETE /api/v2/projects/<key>/releases/<id>`, with the JSON body
    `{userApproved: true, agentId}`. The checks run in this order, and nothing is removed unless every one passes:
    1. an unknown project is refused as the other project routes refuse it;
    2. a project whose `allowRunDeletion` is not true is refused with 403 and `hints.deletionDisabled`, the run-deletion
       gate and help;
    3. a body without `userApproved: true` is refused with 409 and `hints.deletionNeedsApproval`;
    4. an `<id>` that is not a release record (a delivered `release` milestone or a proposal) of that project is refused
       with 404 and `error` `no release record <id> in project <key>`. A run, a gate, another milestone type and
       another project's release are all refused the same way.

    On success it answers `{ok: true, removed: {id, version, commit, releasedAt, packages, timestamp}}` (each field as
    `/releases` gives it; an absent one stays absent), and the record is gone from every read.
  - **Finding the id.** Each `/releases` record gains `id`, its event id. `history` does not change, because the verb
    lists the candidates itself. *(Amended at gap analysis: §S2 named `history` too.)* The envelope names no "CR
    count": since CR-CRU-315 a release's CRs are derived per label, not held per record. *(Amended: §S1 named a CR
    count.)*
  - **The client verb, on every client:** `release-remove --label <version> [--id <id>] [--user-approved] --agent
    <id>`.
    - **Without `--id`,** it lists the label's records from `/releases`, each with `id`, `commit`, `releasedAt`,
      `packages` and `timestamp`. It removes nothing, exits 0, and its `help` holds the removal command with
      `--id <id> --user-approved`.
    - **With `--id`,** it sends the DELETE, with `userApproved` set only when `--user-approved` is given. On success
      its envelope carries `removed` as the board gave it, and it exits 0. On a refusal it answers `ok: false` with
      the board's `error` and `help`, and exits 1.
    - **An `--id` that is not one of the label's records** is refused by the client before any DELETE, with `ok:
      false`, an `error` naming the label and the id, exit 1, and the label's ids in `help`.

## Acceptance criteria

- **AC1:** with deletion allowed and approval stated, the verb removes the named release record, and `/releases` no
  longer lists it.
- **AC2:** without either gate, the verb is refused and nothing is removed.
- **AC3:** an id that is not a release record of the project is refused.
- **AC4:** the `/releases` read shows each record's event id, and the verb without `--id` lists the label's records.
- **AC5:** the help and the RUNBOOK say what §S3 says.

## Non-goals

- Removing other milestone types.
- Merging records automatically.

## Estimated size

3 points.

## Close-out (2026-12-14)

Plan 318.

- **Gap analysis:** the contracts were locked in §S4 (`c17552b1`). Two in-scope amendments: `history` is unchanged,
  and the envelope carries no CR count.
- **Cycle 1203, RED/GREEN, both stacks:**
  - RED `bf26c3b7`.
  - GREEN `bf26c3b7..57ec668a`: the gated `DELETE …/releases/<id>`, `/releases` `id`, and `release-remove` on every
    client, with its body in `_crucible_release.py` and no change to `_crucible_axi.py`. One approved test edit,
    `ab39ff6a`.
- **Cycle 1204, VERIFY:** CHANGES-NEEDED on docs. F1 (MUST FIX): the help promised proposals.
- **Cycle 1205, FIX:** F1, F2, F3, N4 and N5 were fixed (`57ec668a..239719d0`).
- **The full pre-merge gate** passed 17,096/0 in 31m29s.

