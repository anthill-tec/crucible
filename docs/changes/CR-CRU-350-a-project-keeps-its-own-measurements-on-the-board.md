# CR-CRU-350 — a project keeps its own measurements on the board

**Status:** FILED 2026-12-29 · asked for by Model B (Sandesh #3410, #3412, #3454) · approved for 1.2.0 by the user, by Genesis's register Q05 (#3513) · its form agreed with Model B, 2026-12-29 (#3529)
**Type:** feature
**Depends on:** CR-CRU-349
**Release:** 1.2.0, wave 14
**Points:** 5, an estimate, to be scored at its gap analysis
**Design reference:** `docs/research/DN-crucible-agent-activity.md`; the form, once agreed, stands in a design note of its own

## Context

Some of what a project measures only it can count: duplicated code, the largest module, test lines for each production line. It has no place on the board, so nobody sees it beside the CR it belongs to.

## Scope

- **A measurement** is a name in the project's own words, a number, its unit, and what it was measured at: a commit, a run or a release. It hangs on a CR or a release, and names who reported it and when. It may carry **a short label** in one line, such as the file it is about, which is shown beside it and never counted or put together.
- **One command** reports one or a list of them, on all seven clients. The same measurement sent again changes nothing; a new value for the same name and place is a new measurement, and the older one stays.
- **Read back** for a CR, a wave and a release, by name: each value with its unit and where it was measured. Only values of the same name, unit and definition are put together (Genesis, #3518); the rest stand side by side.
- **A correction is a later value for the same item** (the same name, CR or release, and place of measuring) with a word why, its reporter and its time. The one corrected stays readable; a reader takes the last.
- **The board gives a name no meaning.** It doesn't say whether more is better, compares with no target, and works out no average that wasn't asked for.
- **Open to a CR's class later:** each hangs on its CR, so it can be read by class without being stored anew.

## Agreed with Model B (#3515, #3529)

- **A wave** has no measurements of its own: it reads those of its CRs together.
- **Many values:** each is shown, and a median only when it is asked for by name. A figure of the whole code base stands on the release itself.
- **Names aren't declared first.** The answer lists the names in use, so that a misspelt one is seen.
- **Counts, not ratios,** are what Model B will send (such as `test-lines` and `production-lines`), so that a ratio or a median is worked out honestly.
- **Before and after:** the same names on one CR, measured at two commits, the one its branch began at and its merge.

## Acceptance criteria

- **AC1:** a measurement reported by any of the seven clients reads back the same, on its CR, its wave and its release;
- **AC2:** sent twice it is there once; a second value stands beside the first, and both are told apart by time and place;
- **AC3:** one without a number, a unit or a place is refused with its reason, and nothing of its list is kept;
- **AC4:** an upgrade keeps them, and clearing old runs removes none;
- **AC5:** a later value for the same item is taken only with a word why, and read as its correction; a label is given back as it was sent and is never put together; a sum or a median over values that can't be compared is refused, saying which.

## Non-goals

Counting anything itself; targets, thresholds, colours; a CR's class, and quality by model or effort (put off until there is evidence, #3482).
