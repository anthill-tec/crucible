Feature: the Timeline tab makes room for its words

  Storyboard F45, point 26, when there is no room: a word that doesn't fit
  whole in its box is left out, never cut and never run over its neighbour,
  and the cursor on the box still says it. Where two cycles begin close
  together, the later one's name stands a line lower. A summary too long for
  its row wraps by itself: the chips and the zoom buttons keep their places;
  fitted to a release, only the summary wraps, the chips and now →, −, + and
  fit keeping the first row. No line is drawn through words: a merge's line and
  a cycle's cross no shape's words, no CR's name and no flag's. A flag stands
  above its orchestrator's spend, never over it.

  The project, its release, its CRs, the page and the board are the real ones.
  The timeline's two reads are answered in the board's own shape from fixed
  records (tests/helpers/timeline-tab-records.ts), whose CR in progress has a
  session of unknown cost and a last stretch too short for their words, and
  two cycles, 1311 and 1312, that begin minutes apart. The page's clock is set
  to the records' day.

  Scenario: a word too long for its box is left out and said under the cursor, no word lies over another, and the later of two close cycles is named a line lower
    Given a project named "Timeline Words Project" is registered
    And its release holds the CRs whose work the timeline draws
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the CR in progress
    Then each box on a lane holds its word whole or draws none, and a box whose word is left out says it under the cursor
    And no word on the timeline lies over another
    And cycle 1312, begun close after cycle 1311, is named a line lower, both names whole

  Scenario: a summary too long for its row wraps, and the chips and the zoom buttons keep their places
    Given a project named "Timeline Summary Project" is registered
    And its release holds the CRs whose work the timeline draws
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the CR in progress
    And I note where the chips and the zoom buttons stand in the Timeline
    And the viewport is 1100x900
    Then the summary wraps onto more than one line, whole, over neither the chips nor the zoom buttons
    And the chips and the zoom buttons stand where they stood in the Timeline, −, + and fit on one row

  Scenario: fitted to a release, only the summary wraps, and the chips, now, −, + and fit keep the first row
    Given a project named "Timeline Release Summary Project" is registered
    And its release holds four CRs weeks apart
    And the viewport is 1100x900
    When I open the Timeline's address for that project two days after its records' day
    And I fit the timeline to the release
    Then the chips, now →, −, + and fit stand on the first row together, and the summary, wrapped or not, lies over none of them

  Scenario: far out, no merge's line runs through a shape's words or a CR's name
    Given a project named "Timeline Far Lines Project" is registered
    And its release holds four CRs weeks apart
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the release
    Then no cycle's line nor merge's line runs through the words of a shape, a CR's name or a flag

  Scenario: with events on, no cycle's line runs through a flag's words
    Given a project named "Timeline Flag Lines Project" is registered
    And its release holds the CRs whose work the timeline draws
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the CR in progress
    And I turn the Timeline's events on
    Then no cycle's line nor merge's line runs through the words of a shape, a CR's name or a flag

  Scenario: with events on, the flags stand above the orchestrator's spend, never over it
    Given a project named "Timeline Flag Spend Project" is registered
    And its release holds the CRs whose work the timeline draws
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the CR in progress
    And I turn the Timeline's events on
    Then each flag's words stand above the orchestrator's spend, never over it
