# CR-CRU-346 — the dashboard drops the stylesheet it does not use

**Status:** COMPLETED 2026-12-29 · approved by the user the same day · from the red CI on `develop` · 4 of 4 criteria met; that `develop`'s CI is green (AC3) shows at the push after the merge
**Type:** fix
**Depends on:** CR-CRU-329
**Release:** 1.1.0, wave 13
**Points:** 2

## Context

`develop`'s CI is red since CR-CRU-329 merged (run 52320365892): the three scenarios of
`the-timeline-tab-holds-a-busy-release-without-a-long-task` hold tasks of up to 355 ms, over their 250 ms. On the workstation they pass, at 199 to 227 ms.

**What takes the time is not the Timeline** (measured 2026-12-29, Chromium 149, the processor slowed 1.6 times unless said):

- About 85% of each long task is the browser working out styles. One bare `div`, put on any page of the dashboard, costs 22 to 37 µs at full speed. On an empty page it costs 1 µs.
- One stylesheet makes the difference: `public/vendor/daisyui-5.5.19.css`, 969 KB and 3,725 rules. Without it a `div` costs 1 µs again. Without any of the others nothing changes.
- **The page uses none of daisyUI's classes.** All of its own are `app-*`. CR-CRU-235 met the same cost on the Runs tab, and worked round it.
- With both daisyUI sheets left out, the busy release has no task over 120 ms, where it had 39 and 40, and its longest is 79 ms, where it was 288 to 333 ms.
- Drawing in smaller slices is no answer: at 500 nodes a slice the longest was still 263 ms, and the whole drawing took longer.

**What the page still takes from daisyUI** is two declarations on the root: its text colour, and the scrollbar's colour. With those two in `styles.css`, no computed style differed on any of 924 elements, over the
workspace, the Timeline, the Roadmap and its analytics.

## Scope

- `public/index.html` links neither daisyUI sheet, and both files leave `public/vendor/`.
- `public/styles.css` declares the root's text colour and the scrollbar's colour as they were. Its `[data-theme="forge"]` block keeps what something reads; the rest of it goes.
- The PRD's line on the UI stack says what the page is styled with. It names DaisyUI as decided on 2026-07-14; the user approved the change on 2026-12-29.
- The changelog names it.

## Acceptance criteria

- **AC1:** the page links no daisyUI stylesheet, and neither the repository nor the published package holds one;
- **AC2:** the dashboard looks as it did: on the home page, every tab, a drill-in and the analytics, in the desktop, tablet and phone bands, no element's computed style differs from before;
- **AC3:** the three busy-release scenarios hold their 250 ms, unchanged, and `develop`'s CI is green with them;
- **AC4:** the PRD, the comment heading `styles.css` and the changelog no longer say that daisyUI styles the page.

## Non-goals

- the 250 ms limit, or the scenarios that hold it; the Timeline's slices, or how it draws; its faults on real records (CR-CRU-338);
- undoing CR-CRU-235's work on the Runs tab, which stands by itself; the vendored Tailwind sheet; any change of look.
