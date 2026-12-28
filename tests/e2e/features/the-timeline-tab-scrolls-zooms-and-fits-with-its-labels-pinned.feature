Feature: the Timeline tab scrolls past any CR's edges, zooms and fits, its lane labels pinned

  The workspace's Timeline tab draws every agent's work along one timeline
  (storyboard F32, as the design note's rulings of 2026-12-28 revise it). The
  view scrolls sideways to any time, past a CR's edges in both directions,
  reading what it comes to; it zooms, and its scope chips fit it to a CR, a
  wave or a release. Each lane's label stays pinned while the view moves. A
  lane's sessions stand end to end, and those that overlap on rows of their
  own; every mark stands at its own time. The phone and tablet bands don't
  offer the tab, and its address there says so.

  The project, its release, its CRs, the page and the board are the real ones.
  The timeline's two reads are answered in the board's own shape from fixed
  records (tests/helpers/timeline-tab-records.ts): the board stamps every
  session with its own clock, and no route backdates one, so a CR's work an
  hour or a day back cannot be made live inside a scenario. The page's clock
  is set to the records' day.

  Scenario: the view scrolls back past a CR's start and on past its end, reading the time it comes to, its labels pinned
    Given a project named "Timeline Scroll Project" is registered
    And its release holds the CRs whose work the timeline draws
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the CR in progress
    Then the view is fitted to that CR and every lane label is in view
    When I scroll the timeline back past the CR's start
    Then the view shows time before the CR's start, read once, and the lane labels have not moved
    When I scroll the timeline on past the CR's end
    Then the view shows time after the CR's end, read once, and the lane labels have not moved

  Scenario: a lane's sessions stand end to end, those that overlap on rows of their own, and every mark at its own time at any zoom
    Given a project named "Timeline Rows Project" is registered
    And its release holds the CRs whose work the timeline draws
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the CR in progress
    Then the RED sessions stand end to end on one row and the GREEN sessions that overlap on rows of their own
    And every session and run stands at its own time in the view
    When I zoom the timeline in once
    Then the view shows less time, a session is drawn wider by as much, and every session and run stands at its own time in the view

  Scenario: the scope chips fit the view to a wave and to a release, the lane labels pinned
    Given a project named "Timeline Fit Project" is registered
    And its release holds the CRs whose work the timeline draws
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the CR in progress
    And I note where the lane labels are
    When I fit the timeline to the release's wave
    Then the view is fitted to the wave and the lane labels have not moved
    When I fit the timeline to the release
    Then the view is fitted to the release and the lane labels have not moved

  Scenario Outline: the <band> band doesn't offer the Timeline, and its address there says so
    Given a project named "Timeline <band> Project" is registered
    And its release holds the CRs whose work the timeline draws
    And the viewport is <width>x<height>
    When I open the workspace for that project
    Then the workspace band offers no Timeline tab
    When I open the Timeline's address for that project
    Then the page says the Timeline is not offered here, and reads no timeline

    Examples:
      | band   | width | height |
      | phone  | 390   | 844    |
      | tablet | 820   | 1180   |
