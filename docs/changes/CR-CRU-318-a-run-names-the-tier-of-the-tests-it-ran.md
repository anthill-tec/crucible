# CR-CRU-318 — a run names the tier of the tests it ran

**Status:** VOID 2026-12-17 · filed the same day at the review between runs · voided at the gap analysis
(user): it would reverse CR-CRU-111, under which the tier verb states a run's tier and the client never infers it.
A targeted run states its tier with `integration --start-dir <dir> --pattern <file>` (or `unit`), not `test`.
**Type:** patch
**Priority:** normal
**Depends on:** none
**Release:** 1.0.0

## Context

A run given its test files with `--tests` reports `tier: unstated`, even when every file it ran sits in one tier's
declared directory (for example `tests/client/fleet/integration`). Every agent in wave 11 met it. The board then files
an integration run with no tier, and the tier-based reads cannot place it.

## Scope

- When every test a run names belongs to one declared tier, the run reports that tier, on every client.
- When the tests span tiers, or none is declared for them, it stays `unstated` as today.

## Acceptance criteria

- **AC1:** a run given only files from one tier's directory reports that tier, on every client.
- **AC2:** a run given files from two tiers, or from no declared tier, reports `unstated`.

## Estimated size

2 points.
