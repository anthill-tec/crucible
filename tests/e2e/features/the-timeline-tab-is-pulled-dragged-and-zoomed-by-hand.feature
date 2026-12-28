Feature: the Timeline tab is pulled, dragged and zoomed by hand

  Storyboard F45, points 10 and 12. The mouse held on the chart and moved
  pulls it left or right, by as much time as the pull's length stands for,
  and a pull is no click; the wheel turned over the chart moves it sideways
  too, down going later and up going back. − and + zoom about the middle of the view, and Ctrl with the wheel about
  the cursor, the wheel turned away zooming in as a pinch outward does. fit is lit only while the view is fitted. Under the chart a
  strip runs from the first day on record to now; its handle is the part on
  show, dragging it moves the view, and it is never too small to take hold of.

  The project, its release, its CRs, the page and the board are the real ones.
  The timeline's two reads are answered in the board's own shape from fixed
  records (tests/e2e/steps/timeline-tab-page.ts says why); the page's clock is
  set to the records' day.

  Scenario: the mouse held on the chart pulls it back and on, by as much time as it moved, and fit goes dark
    Given a project named "Timeline Pull Project" is registered
    And its release holds the CRs whose work the timeline draws
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the CR in progress
    And I pull the chart 300 pixels to the right with the mouse held
    Then the view shows earlier time, by as much as 300 pixels of it stand for, at the zoom it had
    And fit is no longer lit
    When I pull the chart 300 pixels to the left with the mouse held
    Then the view shows later time, by as much as 300 pixels of it stand for, at the zoom it had
    When I press fit
    Then the view is fitted to that CR and every lane label is in view
    And fit stands beside − and +, lit while the view is fitted

  Scenario: a pull that begins on a CR's name moves the view and opens no CR
    Given a project named "Timeline Pull Far Project" is registered
    And its release holds four CRs weeks apart
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the release
    And I pull the chart 200 pixels to the left from a CR's name with the mouse held
    Then the view shows later time, by as much as 200 pixels of it stand for, at the zoom it had
    And the view is still on the release, and no CR was opened

  Scenario: the wheel turned down over the chart moves it later, and turned up moves it back, at the zoom it has
    Given a project named "Timeline Wheel Project" is registered
    And its release holds the CRs whose work the timeline draws
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the CR in progress
    And I turn the wheel down over the chart
    Then the wheel has moved the view to later time, at the zoom it had
    When I turn the wheel up over the chart
    Then the wheel has moved the view to earlier time, at the zoom it had

  Scenario: − and + zoom about the middle of the view, and Ctrl with the wheel about the cursor
    Given a project named "Timeline Cursor Zoom Project" is registered
    And its release holds the CRs whose work the timeline draws
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the CR in progress
    And I press +
    Then the view shows less time about the same middle
    When I press −
    Then the view shows more time about the same middle
    When I turn the wheel away from me with Ctrl held, a quarter of the way across the view
    Then the view shows less time, and the time under the cursor is still under it
    When I turn the wheel toward me with Ctrl held, a quarter of the way across the view
    Then the view shows more time, and the time under the cursor is still under it

  Scenario: dragging the strip's handle moves the view, and the handle stays big enough to take hold of
    Given a project named "Timeline Strip Project" is registered
    And its release holds the CRs whose work the timeline draws
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the CR in progress
    Then the strip stands under the chart, its handle over the part of it the view shows
    When I drag the strip's handle 80 pixels to the left
    Then the view shows earlier time, by as much as 80 pixels of the strip stand for, at the zoom it had, and the handle follows it
    When I zoom the timeline in as far as it goes
    Then the strip's handle is at least 24 pixels wide
    When I drag the strip's handle 80 pixels to the right
    Then the view shows later time, at the zoom it had, and the handle follows it
