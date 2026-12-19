# CR-CRU-322: release-remove keeps a release's only shipped record

**Status:** COMPLETED 2026-12-18 · filed 2026-12-18 (the user's ruling), release 1.0.1, wave 12

## Context

`release-remove` (CR-CRU-316) exists to recover from a misstep: a second record for a version that already has one,
like Model B's duplicate 1.0.0. Today it removes any release record of the project once deletion is allowed and the
user approves it, including a release's only shipped record. Removing that record makes a release that shipped look
unshipped: the board loses its tagged commit, ship date and packages, although its CRs and waves stay.

User ruling (2026-12-18): `release-remove` refuses to remove a release's only shipped record.

## Scope

- The board refuses to remove a shipped record (a delivered `release` milestone) when it is the only shipped record
  of its label. Nothing is removed. The refusal names the label, and says the record is the release's only shipped
  record and that only a duplicate can be removed.
- A shipped record that has a sibling shipped record with the same label is removed as today.
- The client relays the refusal in its envelope and exits non-zero. Without `--id`, its listing still shows every
  record of the label.
- The RUNBOOK and the verb's help say that only a duplicate shipped record can be removed.

## Gap analysis (2026-12-18)

- The refusal belongs in the board's `DELETE …/releases/<id>` (`handleProjectReleaseDelete`, `src/v2.ts`). It is a
  409 carrying `code: only-shipped-record` and a help hint. It runs after the existing checks, so an unknown id still
  answers 404 first.
- "Shipped record" means a record `listReleases` answers. A record carrying no label belongs to no release, so it is
  removable.
- Drift in the client: `_delete_refusal_help` adds the `--user-approved` retry to every HTTP 409, which would tell the
  caller to retry a removal that can never pass. With the new `code`, the client adds no retry. Otherwise the client
  relays the refusal as it does today (`ok: false`, exit 1).

- **Amended during FIX (VERIFY N3, 2026-12-18):** after this refusal, the client's `help` follows the board's help
  with its own list command, `release-remove --label <label> --agent <agentId>`, which lists the label's records.

## Acceptance criteria

- **AC1:** removing the only shipped record of a label is refused, and the record stays.
- **AC2:** with two shipped records of a label, either one can be removed, and then the other one is refused.
- **AC3:** the help and the RUNBOOK state the rule.

## Non-goals

- Proposal records: they are removed as today.
- The other gates (deletion allowed, user approval, the id is a release record): unchanged.

## Close-out (2026-12-18)

Plan 334.

- **RED/GREEN, cycle 1256:**
  - RED `522f61d9`: the board refusal, both orders of two records, the check order, the label-less record, and the
    client's no-retry. One test was migrated to give its record a sibling.
  - GREEN `ae0d7aca`, plus docs `ad06300e`: board 14/14, client 84/84.
- **VERIFY, cycle 1257:** CHANGES-NEEDED, on tests only. The code met every AC.
- **FIX, cycle 1258** (`1d6fe28f..467c2676`):
  - S1 in part: the help is asserted against the hint, and the error prose is not pinned.
  - N1, N2.
  - N3, amended in the spec: the client names its own list command.
  - S2 was declined, because it would have pinned the board's prose in the Python fake.
- **The full pre-merge gate** on cycle 1258, as wave 12's last CR.

