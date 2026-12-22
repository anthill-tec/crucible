Feature: the burndown starts from everything planned when work began, and the release band reads its pace at phone width

  The burndown's line starts at the release's first cycle, from the points of
  its live CRs then (storyboard F42; DN-crucible-analytics §6). The points
  left are a stepped line; the ideal line runs from those points at the start
  to 0 at the end of the target's day in the board's zone, and there is none
  with no target; a step up of scope added after the start is told apart from
  the rest of the line. A release not started shows its planned points, with
  no line and no error. At 360 px the release band is one tap target: the
  release with its points left of its total on one line, the pace with the
  pace needed on the line beneath, both beside the small chart, all readable
  with no sideways scroll; wide, the band reads them on one row as before; and
  the pane's chart fits the screen (F43).

  The analytics reads are mocked in the routes' own shapes
  (burndown-analytics-mock.ts, velocity-week-mock.ts): no real route can
  backdate a cycle or a merge inside one scenario. Everything after the reads
  is the page's own: the band, the pane, uPlot and the draw hook's description
  of what it drew, on the chart host: `data-actual-line`, `data-ideal-line`
  (the ideal line's drawn vertices, only when one is drawn) and
  `data-added-steps` (one entry per step up of scope added after the start,
  entries separated by `;`, each its two drawn vertices), all in the same CSS
  px space. Colours are not read.

  Scenario: the points left step down at a merge and up at scope added, the ideal line runs from the 60 planned at the start to 0 at the end of the target's day, and the scope added is told apart
    Given a project named "Planned Start Project" is registered
    And a CR queue registering cr "CR-PLANNED-001" titled "planned start fixture" in wave "1" is posted for that project
    And the viewport is 1280x800
    And the release's burndown is mocked as under way from its first cycle with 60 points planned
    When I open the workspace for that project
    And I click the "Roadmap" workspace tab
    And I tap the roadmap release band
    Then the burndown chart draws the points left as a stepped line from the start
    And the burndown chart draws the ideal line from the points at the start to 0 at the end of the target's day
    And the burndown chart tells the scope added after the start apart from the merge

  Scenario: with no target declared the burndown draws the points left with the scope added told apart, and no ideal line
    Given a project named "Planned Start No Target Project" is registered
    And a CR queue registering cr "CR-PLANNED-002" titled "planned start no target fixture" in wave "1" is posted for that project
    And the viewport is 1280x800
    And the release's burndown is mocked as under way from its first cycle with no target declared
    When I open the workspace for that project
    And I click the "Roadmap" workspace tab
    And I tap the roadmap release band
    Then the burndown chart draws the points left as a stepped line from the start
    And the burndown chart tells the scope added after the start apart from the merge
    And the burndown chart draws no ideal line

  Scenario: a release not started shows its 60 planned points with no line and no error
    Given a project named "Planned Not Started Project" is registered
    And a CR queue registering cr "CR-PLANNED-003" titled "planned not started fixture" in wave "1" is posted for that project
    And the viewport is 1280x800
    And the release's burndown is mocked as not started with 60 points planned
    When I open the workspace for that project
    And I click the "Roadmap" workspace tab
    And I tap the roadmap release band
    Then the burndown chart draws no line of points left and no ideal line, and no error
    And the analytics pane shows the release's 60 planned points

  Scenario: at 360 px the release band reads the release and its points left on one line and the pace with the pace needed beneath, beside the small chart, and the pane's chart fits the screen
    Given a project named "Planned Phone Project" is registered
    And a CR queue registering cr "CR-PLANNED-004" titled "planned phone fixture" in wave "1" is posted for that project
    And velocity reads for that project are mocked with the project's week on a Tuesday
    And the release's burndown is mocked as under way from its first cycle with 60 points planned
    And the viewport is 360x780
    When I open the workspace for that project
    And I click the "Roadmap" workspace tab
    Then the roadmap release band renders as one tap target measuring at least 44px on the phone profile
    And the release band reads the pace "4.0" and the pace needed "8.7", each readable inside it
    And the release band reads "0.2.0 · 57 of 65 pts left" on one line and the pace with the pace needed on the line beneath, beside the small chart
    And the release band's text does not scroll sideways
    When I tap the roadmap release band
    Then the burndown chart fits inside 360 px
    And the page body does not scroll horizontally

  Scenario: wide, the release band reads the release and its points left, then the pace with the pace needed, on one row beside the small chart
    Given a project named "Planned Wide Band Project" is registered
    And a CR queue registering cr "CR-PLANNED-005" titled "planned wide band fixture" in wave "1" is posted for that project
    And velocity reads for that project are mocked with the project's week on a Tuesday
    And the release's burndown is mocked as under way from its first cycle with 60 points planned
    And the viewport is 1280x800
    When I open the workspace for that project
    And I click the "Roadmap" workspace tab
    Then the release band reads "0.2.0 · 57 of 65 pts left" and then the pace with the pace needed on one row, beside the small chart
