Feature: the Timeline tab makes room for its words

  Storyboard F45, point 26, when there is no room: a word that doesn't fit
  whole in its box is left out, never cut and never run over its neighbour,
  and the cursor on the box still says it. Where two cycles begin close
  together, the later one's name stands a line lower. A summary too long for
  its row wraps by itself: the chips and the zoom buttons keep their places.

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
