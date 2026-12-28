# CR-CRU-345 — the Timeline on a phone and an iPad

**Status:** FILED 2026-12-28 · the look approved and the release ruled by the user, 2026-12-28
**Type:** feature
**Depends on:** CR-CRU-338, CR-CRU-340
**Release:** 1.2.0, wave 14
**Points:** 5
**Design reference:** storyboard F45, its part *On a phone and on an iPad* (APPROVED 2026-12-28); `docs/research/DN-crucible-responsive-model.md`

## Context

In 1.1.0 the phone and tablet bands don't offer the Timeline. An iPad on its side is wide enough for the desktop's page, but that page is made for a mouse. The user wants the view on
both, working correctly, in 1.2.0.

## Scope

- **The same picture, by the responsive model's rules:** time runs from left to right on every band, and no lane, level, switch or figure is left out. The desktop's page with a mouse is
  as it was.
- **Phone:** each lane's label stands above its lane, so that the chart has the whole width. What the orange line says stands beneath the chart, with its day, hour and minute. SCRUM and
  every track but one are folded to a line that keeps their shapes; opening one folds the other. The project strip stays at the foot.
- **Phone, a whole release:** CRs are named by their number, and a list beneath the chart gives each CR on show with its title, cost, runs and failures. It follows the chart, and a tap
  on a row goes to that CR.
- **iPad upright:** the desktop's picture with short labels, the project panel folded beneath it. **On its side:** the desktop's page whole on one screen.
- **By finger,** wherever the pointer is coarse, whatever the width: one finger sideways moves through time, up and down scrolls the lanes; two fingers zoom about their middle; a tap sets
  the orange line, and its handle can be dragged; a tap on a mark, an arrow or a name opens its card from the foot of the screen, with a way on to what it stands for. Nothing is said by
  hovering alone. Every target is at least 44 pixels, and the day opens the device's own calendar.
- **Turned over,** a device keeps the time, the zoom, the switches and what was open.

## Acceptance criteria

- **AC1:** on a phone, and on an iPad upright and on its side, the view looks as F45 draws it for a CR, a wave and a release, and the page never slides sideways;
- **AC2:** every gesture does what the scope says, on Safari's engine and on Chrome's, and each has a control that does the same without a gesture;
- **AC3:** every figure and mark of the desktop is reached on each band, and the list's figures agree with the queue's;
- **AC4:** a busy release opens, moves and zooms on a phone's slower processor with no main-thread task over 250 ms;
- **AC5:** the desktop's scenarios pass unchanged;
- **AC6:** the user has tried it on a phone and an iPad of their own before the release.

## Non-goals

- a native app; use without a connection; other tabs than the Timeline.
