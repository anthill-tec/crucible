Feature: the Timeline tab's orange line is dragged onto a tick, its row in step

  The orange line's handle, dragged by the mouse, puts the line on a whole
  tick of the project's clock: the smallest of 1 s, 10 s, 1 min, 15 min and
  1 h that is at least three quarters of a pixel wide at that zoom. The row
  under the chart says the line's day, hour and minute in every frame of the
  drag, not only once it is let go. A drag selects no text. The line's label
  stays whole within the chart, on the side with room, and covers no handle.
  With the line over a run, the run still takes the pointer, and with it its
  click and its title.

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

    Examples:
      | run | font                |
      | 1   | this machine's font |
      | 2   | DejaVu Sans Mono    |
