Feature: the Timeline tab makes room for its words

  Storyboard F45, point 26, when there is no room: a word that doesn't fit
  whole in its box is left out, never cut and never run over its neighbour,
  and the cursor on the box still says it. Where two cycles begin close
  together, the later one's name stands a line lower. A summary too long for
  its row wraps by itself: the chips and the zoom buttons keep their places;
  fitted to a release, only the summary wraps, the chips and now →, −, + and
  fit keeping the first row. No line is drawn through words: a merge's line and
  a cycle's cross no shape's words, no CR's name and no flag's, and no word on
  a lane (not started, idle, done, a run's words, a spend point's), at every
  zoom. A flag stands above its orchestrator's spend, never over it. A merge's
  name or a flag that would leave the view at its left stands to the right of
  its line, and at its right to the left; one too long for both is left out,
  and the cursor on it says it.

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

  Scenario: fitted to a CR, no cycle's line runs through a word on a lane
    Given a project named "Timeline Lane Words Fit Project" is registered
    And its release holds the CRs whose work the timeline draws, with cycles begun in the middle of lanes' words
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the CR in progress
    Then no cycle's line nor merge's line runs through any word on a lane, a run's words or a spend point's

  Scenario: close in, no cycle's line runs through a run's words or a spend point's
    Given a project named "Timeline Lane Words Close Project" is registered
    And its release holds the CRs whose work the timeline draws, with cycles begun in the middle of lanes' words
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the CR in progress
    And I zoom the timeline in as far as it goes
    Then no cycle's line nor merge's line runs through any word on a lane, a run's words or a spend point's

  Scenario: at the release, no cycle's line nor merge's line runs through a word on a lane
    Given a project named "Timeline Lane Words Release Project" is registered
    And its release holds the CRs whose work the timeline draws, with cycles begun in the middle of lanes' words
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the release
    Then no cycle's line nor merge's line runs through any word on a lane, a run's words or a spend point's

  Scenario Outline: at <width> wide, a merge's name near the view's left edge stands to the right of its line, inside the view
    Given a project named "Timeline Edge Merge <width> Project" is registered
    And its release holds the CRs whose work the timeline draws, with a merge and flags near the edges of the CR in progress's fit and a flag too long for either side
    And the viewport is <width>x900
    When I open the Timeline's address for that project
    And I fit the timeline to the CR in progress
    Then the merge near the view's left edge is named to the right of its line, whole, inside the view

    Examples:
      | width |
      | 1280  |
      | 1440  |

  Scenario Outline: at <width> wide, a flag near the view's edges stays inside the view, and one too long for either side is left out and said under the cursor
    Given a project named "Timeline Edge Flags <width> Project" is registered
    And its release holds the CRs whose work the timeline draws, with a merge and flags near the edges of the CR in progress's fit and a flag too long for either side
    And the viewport is <width>x900
    When I open the Timeline's address for that project
    And I fit the timeline to the CR in progress
    And I turn the Timeline's events on
    Then the flag too long for either side draws no words, and the cursor on it says them
    And each flag near an edge says its words whole inside the view, on the side of its line away from that edge

    Examples:
      | width |
      | 1280  |
      | 1440  |
