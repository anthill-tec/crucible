Feature: the Timeline tab's card stands whole beside its mark, and the way back is to the very pixel

  A card under the cursor stands whole within the window and never over its
  own mark, at the chart's left and right ends and on its top and lowest
  lanes. The pointer may move from the mark onto the card, which stays, so
  its text can be selected. A message's subject of a thousand characters
  stands whole in its card, the card whole within the window, scrolling
  inside itself if it must. Every card has the look of the orange line's
  label: its ground, its border, its first line's colour and the rest's.
  A click on a run opens it in Runs, and ← timeline brings the chart back to
  the very pixel it was left at: the same marks at the same places, the lanes
  scrolled as they were, the orange line where it was put. The line's handle,
  put at the view's very right end, stands whole, none of it under the lanes'
  scroll bar, and so at its left end.

  It holds with this machine's mono font and with DejaVu Sans Mono, CI's,
  drawn a little smaller, in its place.

  The project, its release, its CRs, the page and the board are the real ones.
  The timeline's two reads are answered in the board's own shape from fixed
  records (tests/helpers/timeline-links-records.ts).

  Scenario Outline: with <font>, each card stands whole beside its mark, takes the pointer, holds a long subject, looks as the label does, and the way back is to the very pixel
    Given a project named "Timeline Cards <run> Project" is registered
    And the page draws its mono font with "<font>"
    And its release holds the CR whose work moved between lanes, runs at its ends and a message of a thousand characters
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the CR in progress
    Then the card of each run at the chart's left and right ends and on its top and lowest lanes stands whole within the window, off its mark
    And the pointer moved from a run onto its card keeps the card, and its text can be selected
    And the thousand-character message's card stands whole within the window, its subject whole in it
    And each card has the look of the orange line's label
    And the orange line's handle put at the view's right end stands whole, none of it under the lanes' scroll bar, and so at its left end
    And a click on a run opens Runs, and ← timeline brings the chart back to the very pixel

    Examples:
      | run | font                |
      | 1   | this machine's font |
      | 2   | DejaVu Sans Mono    |
