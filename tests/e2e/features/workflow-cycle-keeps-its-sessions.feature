Feature: Workflow's cycles keep their sessions, and a long name never widens the page

  A cycle in the Workflow tab lists its agents' sessions, one line each, and
  a CR lists its own work outside any cycle above its cycles. A line carries
  what an agent reported: its model, and its verdict. Those are any words,
  so a name far longer than the Workflow pane is wide has to stay inside the
  pane, at the desktop band's narrowest screen, and never make the pane or
  the page scroll sideways.

  Everything here is the real board: the plan is filed, and the sessions
  start and end, through the routes a client uses, and the page reads them
  as it reads any session.

  Scenario: at the desktop band's narrowest, a cycle's session and its CR's own work with long unbroken names stay inside the Now pane
    Given a project named "Workflow Sessions Narrow Project" is registered
    And an online agent "workflow-session-agent" with message "writing the code" is registered on that project
    And a cycle plan is filed for cr "WFS-E2E-1" with a cycle labelled "the cycle keeps its sessions"
    And cycle 1 of that plan is activated
    And agent "workflow-session-agent" has a session on that cycle, ended with a verdict, whose model and verdict are long unbroken names
    And agent "workflow-session-agent" has a session on that plan's cr and no cycle, whose model is a long unbroken name
    And the viewport is 1025x800
    When I open the workspace for that project
    Then the active cycle's row lists that session, its long model and its verdict
    And the cr's own work lists that session above the cycle
    And both lines are drawn inside the Now pane, which does not scroll sideways, and the page does not scroll sideways
