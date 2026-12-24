Feature: An agent's card expands its session in place in the Project pane

  An agent's card in the Project pane shows its newest session in three
  short lines. ▾ expands the card in place to the whole session, and
  collapses it again. The Project pane is about a quarter of the workspace,
  at its narrowest on the desktop band's narrowest screen, so the expanded
  session has to fit the card there, and a name too long for the pane must
  not widen it. The toggle opens and closes from the keyboard, and says
  which it is to assistive technology.

  Everything here is the real board: the session starts through the
  session-start route, and the page reads it as it reads any session.

  Scenario: at the desktop band's narrowest the card expands and collapses in place from the keyboard, and a long name does not widen the pane
    Given a project named "Session Card Narrow Project" is registered
    And an online agent "session-card-agent" with message "writing the code" is registered on that project
    And agent "session-card-agent" has started a live session whose model and harness are long unbroken names
    And the viewport is 1025x800
    When I open the workspace for that project
    Then the card of agent "session-card-agent" shows that session, collapsed
    When I focus that card's session toggle and press "Enter"
    Then that card's session toggle says it is expanded
    And that card's expanded session is drawn inside the card
    And the card is drawn inside the Project pane, which is no wider than before and does not scroll sideways
    When I press "Space" on that card's session toggle
    Then that card's session toggle says it is collapsed
    And that card is as tall as it was before it expanded
