Feature: the Timeline tab's orange line is dragged onto a tick, its row in step

  The orange line's handle, dragged by the mouse, puts the line on a whole
  tick of the project's clock: the smallest of 1 s, 10 s, 1 min, 15 min and
  1 h that is at least three quarters of a pixel wide at that zoom. The row
  under the chart says the line's day, hour and minute in every frame of the
  drag, not only once it is let go. A drag selects no text. The line's label
  stays whole within the chart, on the side with room, and covers no handle.
  With the line over a run, the run still takes the pointer, and with it its
  click and its title. Where the label wraps, no line of it begins with a
  separator: the dot stays at the end of the line before, or goes.

  The scope bar, the switches, the axis, the line's row and the slider stay
  whole in the window, however tall the lanes; the lanes, their labels with
  them, scroll between them (the approved whole screen, Room from top to
  bottom), by the wheel over their labels or by their scroll bar, while the
  wheel over the chart moves it sideways as it always has. A mark the
  keyboard focuses comes into sight, not under the axis. The line's handle
  stands on the axis, between the lanes and the axis's words, touching no
  clock time and no lane's word, at every zoom. The lanes keep at least
  160 px; on a window too low for that, the pane scrolls as a whole.

  It holds with this machine's mono font and with DejaVu Sans Mono, CI's,
  drawn a little smaller, in its place.

  The project, its release, its CRs, the page and the board are the real ones.
  The timeline's two reads are answered in the board's own shape from fixed
  records (tests/helpers/timeline-tab-records.ts, the CR in progress drawing
  CR-C's records).

  Scenario Outline: with <font>, the orange line dragged by the mouse lands on a tick, the row in step in every frame, its label whole within the chart and off its handle
    Given a project named "Timeline Line <run> Project" is registered
    And the page draws its mono font with "<font>"
    And its release holds the CRs whose work the timeline draws
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the CR in progress
    And I bring the orange line over the chart 40 minutes into the records' day
    And I drag the orange line's handle with the mouse in 25 moves to 75 minutes and 3 seconds into the records' day, the page noting the line and its row at every frame
    Then the orange line stands put on the tick of the project's clock nearest where it was let go
    And in every frame of the drag the row said the line's day, hour and minute
    And the drag selected no text
    And the orange line's label is whole within the chart and covers no handle
    When I drag the orange line's handle with the mouse to near the chart's right end
    Then the orange line's label stands on its left, whole within the chart, and covers no handle
    When I drag the orange line's handle with the mouse to near the chart's left end
    Then the orange line's label stands on its right, whole within the chart, and covers no handle
    And with the line let go and the pointer on the GREEN run, the run is what the pointer is over
    When I put the orange line 62 minutes into the records' day by its row
    Then the orange line's label, on more than one line, begins none of its lines with a separator

    Examples:
      | run | font                |
      | 1   | this machine's font |
      | 2   | DejaVu Sans Mono    |

  Scenario Outline: with <font>, on <records>, the bars stay whole in the window while the lanes scroll between them, the line's handle on the axis at every zoom
    Given a project named "Timeline Line Room <run> Project" is registered
    And the page draws its mono font with "<font>"
    And its release holds <records>
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline's view to the cr "<cr>"
    Then the scope bar, the switches, the axis, the orange line's row and the slider are whole within the window
    And with the orange line over the middle of the chart, its handle stands between the lanes and the axis's words, touching no clock time and no lane's word
    When I fit the timeline's view to the release "<release>"
    Then the scope bar, the switches, the axis, the orange line's row and the slider are whole within the window
    And with the orange line over the middle of the chart, its handle stands between the lanes and the axis's words, touching no clock time and no lane's word
    Given the viewport is 1280x720
    When I fit the timeline's view to the cr "<cr>"
    Then the scope bar, the switches, the axis, the orange line's row and the slider are whole within the window
    And with the orange line over the middle of the chart, its handle stands between the lanes and the axis's words, touching no clock time and no lane's word
    And the lanes are taller than their room, which is at least 160 pixels high
    When I turn the wheel down over the lane labels
    Then the lanes have scrolled down, their labels with them, the view shows the same time, and the bars have not moved
    And with the orange line over the middle of the chart, its handle stands between the lanes and the axis's words, touching no clock time and no lane's word
    When I turn the wheel down over the chart, among the lanes
    Then the view shows later time at the zoom it had, and the lanes have not scrolled
    When I scroll the lanes back to their top with their scroll bar
    And I zoom the timeline's view in to five minutes
    Then the scope bar, the switches, the axis, the orange line's row and the slider are whole within the window
    And with the orange line over the middle of the chart, its handle stands between the lanes and the axis's words, touching no clock time and no lane's word
    When I fit the timeline's view to the release "<release>"
    Then the scope bar, the switches, the axis, the orange line's row and the slider are whole within the window
    And with the orange line over the middle of the chart, its handle stands between the lanes and the axis's words, touching no clock time and no lane's word
    Given the viewport is 1280x420
    Then the lanes keep a room at least 160 pixels high, and the pane scrolls as a whole to bring the row and the slider into the window

    Examples:
      | run | font                | records                               | cr       | release |
      | 3   | this machine's font | the CRs whose work the timeline draws | CR-TLS-2 | 0.7.0   |
      | 4   | DejaVu Sans Mono    | the CRs whose work the timeline draws | CR-TLS-2 | 0.7.0   |
      | 5   | this machine's font | the busiest release's records         | CR-TLB-1 | 0.8.0   |
      | 6   | DejaVu Sans Mono    | the busiest release's records         | CR-TLB-1 | 0.8.0   |

  Scenario Outline: with <font>, on the CRs whose work the timeline draws, a mark the keyboard walks to on a lane out of sight comes whole into the lanes' room, above the axis
    Given a project named "Timeline Line Keys <run> Project" is registered
    And the page draws its mono font with "<font>"
    And its release holds the CRs whose work the timeline draws
    And the viewport is 1280x720
    When I open the Timeline's address for that project
    And I fit the timeline's view to the cr "CR-TLS-2"
    And I walk the marks by keyboard down to the lowest lane
    Then the mark that has the focus, on a lane that stood out of sight, is whole in the lanes' room, above the axis

    Examples:
      | run | font                |
      | 7   | this machine's font |
      | 8   | DejaVu Sans Mono    |

  # Closer in, where every lane draws its sessions: far out, a lane of CR
  # shapes holds no mark the keyboard walks to yet.
  Scenario Outline: with <font>, on the busiest release's records closer in, a mark the keyboard walks to on a lane out of sight comes whole into the lanes' room, above the axis
    Given a project named "Timeline Line Keys <run> Project" is registered
    And the page draws its mono font with "<font>"
    And its release holds the busiest release's records
    And the viewport is 1280x720
    When I open the Timeline's address for that project
    And I fit the timeline's view to the cr "CR-TLB-1"
    And I zoom the timeline's view in until every lane draws its sessions
    And I walk the marks by keyboard down to the lowest lane
    Then the mark that has the focus, on a lane that stood out of sight, is whole in the lanes' room, above the axis

    Examples:
      | run | font                |
      | 9   | this machine's font |
      | 10  | DejaVu Sans Mono    |
