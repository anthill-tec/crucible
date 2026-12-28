Feature: the Timeline tab draws the board's own records, each at its time and on its lane

  AC1 end to end: the records reach the page through the board's own read,
  with no stand-in for it. A scratch board is seeded through the board's own
  routes alone: a CR filed and planned, its red-green cycle begun, an
  orchestrator's session, a RED session that files a run and ends, a GREEN
  session that reports its spend and ends, an event the orchestrator reports,
  the cycle done and the plan closed with its merge, and a VERIFY session that
  reports once and falls silent until the board takes it for lost (the
  project takes a silent agent for lost after a fifth of a second). The page
  reads the board's timeline as it stands; every time it is checked against is
  the board's own, as its other reads give it.

  An agent the board takes for lost is drawn to its last report and no
  further, then abandoned.

  Scenario: two roles, a run, a cycle, an event, a merge and a lost agent, each at its own time on its own lane
    Given a project named "Timeline Own Records Project" is registered
    And the board holds a CR's records, filed through its own routes, with a lost VERIFY agent
    And the viewport is 1440x900
    When I open the Timeline's address for that project on the board's own clock
    And I fit the timeline to that CR
    And I turn the Timeline's events on
    Then RED's and GREEN's sessions are drawn on their roles' lanes from their starts to their ends, and the orchestrator's on its own lane
    And the run stands on RED's lane at the time the board filed it
    And the cycle is drawn from the time it began, and the merge at the time its plan closed
    And the event stands on the orchestrator's lane at the time it was reported
    And the lost VERIFY agent is drawn to its last report and no further, then abandoned
