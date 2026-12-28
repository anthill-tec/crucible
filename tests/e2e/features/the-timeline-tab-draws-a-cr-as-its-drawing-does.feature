Feature: the Timeline tab draws one CR as its drawing does, every word whole and clear of the marks

  Storyboard F45's first picture: one CR as the timeline opens. Each role's
  work is its rising spend, each run a tick under it at its finish, the axis
  beneath the lanes, and fit beside − and +, lit while the view is fitted. No
  word is cut in the middle, and none lies over a mark.

  The project, its release, its CRs, the page and the board are the real ones.
  The timeline's two reads are answered in the board's own shape from fixed
  records (tests/helpers/timeline-tab-records.ts), as the Timeline's other
  scenarios answer them; the page's clock is set to the records' day.

  Scenario: the CR in progress, as F45 draws it
    Given a project named "Timeline Drawing Project" is registered
    And its release holds the CRs whose work the timeline draws
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the CR in progress
    Then the time axis stands beneath every lane
    And each run is a tick under its session's spend, at its own time
    And no word on the timeline is cut, and none lies over a run, a state change or a spend
    And fit stands beside − and +, lit while the view is fitted
    When I zoom the timeline in once
    Then fit is no longer lit
