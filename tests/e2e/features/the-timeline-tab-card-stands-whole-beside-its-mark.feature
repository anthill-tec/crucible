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

  A card stays within the chart, between the switches' row and the axis:
  never over the scope bar, the switches, the key, the axis, the line's row
  or the slider. It stands below its mark where there is room there, else
  above, else beside; for an icon or a mark of the top lane that is below.
  It is at most as high as that room, and scrolls within itself beyond it.
  The pointer still reaches the card from its mark.

  A turn of the wheel over a card does what it does over the chart: a plain
  turn moves the view, and a card that isn't pinned goes with it, while a
  pinned one stays by its mark; over a card whose own list can still scroll
  that way, it scrolls the list; with Ctrl, it zooms the view.

  Events join by what they draw: no icon or number touches another, at the
  release's fit of ten days with 90 rulings and 23 gates, and two zooms in.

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

  Scenario Outline: with <font>, a card stays within the chart, below its mark where there is room, else above, and scrolls within itself beyond its room
    Given a project named "Timeline Cards Room <run> Project" is registered
    And the page draws its mono font with "<font>"
    And its release holds the CR whose work moved between lanes, runs at its ends, an event alone and forty events at one moment
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I turn the Timeline's events on
    And I fit the timeline to the CR in progress
    Then the card of the event alone on the top lane stands below its icon, within the chart
    And the pointer moved from that icon down onto its card keeps the card
    And the card of the forty events stands below their icon within the chart, no higher than the room below it, and scrolls within itself to the fortieth
    And the card of the lowest mark on the lowest lane in sight stands below it where there is room, else above it, within the chart
    And the cards of the runs at the chart's left and right ends stand within the chart, off their marks

    Examples:
      | run | font                |
      | 1   | this machine's font |
      | 2   | DejaVu Sans Mono    |

  Scenario Outline: with <font>, at ten days of 90 rulings and 23 gates no event's icon or number touches another's, at the release's fit and two zooms in
    Given a project named "Timeline Cards Icons <run> Project" is registered
    And the page draws its mono font with "<font>"
    And its release holds ten days of 90 rulings and 23 gates on the orchestrator's lane
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I turn the Timeline's events on
    And I fit the timeline to the release
    Then no event's icon or number touches another's, at the release's fit and two zooms in

    Examples:
      | run | font                |
      | 1   | this machine's font |
      | 2   | DejaVu Sans Mono    |

  Scenario Outline: with <font>, a turn of the wheel over a card moves the view as over the chart, scrolls the card's list while it can scroll, and zooms with Ctrl
    Given a project named "Timeline Cards Wheel <run> Project" is registered
    And the page draws its mono font with "<font>"
    And its release holds the CR whose work moved between lanes, runs at its ends, an event alone and forty events at one moment
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I turn the Timeline's events on
    And I fit the timeline to the CR in progress
    Then a plain turn of the wheel over a run's card moves the view as the same turn over the chart does, and the card, not pinned, goes with it
    And a card pinned by a click stays by its mark when a turn of the wheel over it moves the view
    And over the forty events' card a turn down scrolls its list while it can scroll, the view left where it was, and at the list's end moves the view
    And a turn of the wheel with Ctrl over a run's card zooms the view in, as over the chart

    Examples:
      | run | font                |
      | 1   | this machine's font |
      | 2   | DejaVu Sans Mono    |
