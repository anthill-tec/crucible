Feature: the Timeline tab draws a release far out, CR by CR, and a run close in as long as it took

  Storyboard F45's fourth picture and its third (points 8 and 20): one zoom
  runs from 31 days to five minutes. Far out, where a role's sessions on a CR
  can't be told apart, that role's work on that CR is one shape on its lane,
  over the time it took, with the CRs named above their work. Close in, down
  to five minutes, a run is a bar as long as it took, under its lane, and each
  spend report is a point on the spend.

  The project, its release, its CRs, the page and the board are the real ones.
  The timeline's two reads are answered in the board's own shape from fixed
  records (tests/e2e/steps/timeline-tab-page.ts says why): for far out, a
  release of four CRs weeks apart worked by a planner, a coder and a reviewer
  (tests/helpers/timeline-far-release.ts), so the page knows no role by its
  name; for close in, the CR in progress with a run of 90 seconds, a run whose
  length nobody reported and two spend reports about its middle
  (tests/helpers/timeline-close-records.ts). The page's clock is set to the
  records' day.

  Scenario: far out, each role's work on a CR is one shape over its own time, and the CRs are named above their work
    Given a project named "Timeline Far Project" is registered
    And its release holds four CRs weeks apart
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the release
    Then each role's work on each CR is one shape on its role's lane, from its first session's start to its last one's end
    And each CR's name stands above all of its work, and no CR's name lies over another's

  Scenario: close in, a run is a bar as long as it took and each spend report a point on its spend
    Given a project named "Timeline Close Project" is registered
    And its release holds the CRs whose work the timeline draws, with a run of 90 seconds about the middle of the CR in progress
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the CR in progress
    And I zoom the timeline in as far as it goes
    Then the view shows five minutes
    And the run of 90 seconds is a bar on GREEN's lane from its start to its finish, and the run of no reported length a tick
    And each of GREEN's spend reports in view is a point on its session's spend, at its time
