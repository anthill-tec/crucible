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

  # In the narrowest pane the compact card is still three lines, everything
  # on it inside the card, ▾ included: a real agent id too long for the pane
  # is cut to its one line with its whole text still to be had, and the model
  # keeps room to be read whichever of the harness's figure, a notional cost
  # or being over its cap the spend line carries.
  Scenario Outline: at the desktop band's narrowest a card whose spend reads <label> is three lines, everything on it inside the card
    Given a project named "<project>" is registered
    And an online agent "<agent>" with message "reviewing the change against its spec" is registered on that project
    And agent "<agent>" has started a live session on model "<model>" whose spend reads "<label>"
    And the viewport is 1025x800
    When I open the workspace for that project
    Then the card of agent "<agent>" shows that session, collapsed
    And that card is three lines, everything on it drawn inside the card, its session toggle included
    And that card's agent id is cut to its one line, the whole id still to be had
    And that card's model "<model>" can be read
    And that card's spend line reads "<label>", inside the card

    Examples:
      | project                         | agent                            | model     | label     |
      | Session Card Narrowest Harness  | CR-ACME-412-2207-VERIFY-reviewer | opus      | harness's |
      | Session Card Narrowest Notional | CR-ACME-412-2208-GREEN-builder   | gpt-6-sol | notional  |
      | Session Card Narrowest Over Cap | CR-ACME-412-2209-FIX-reworker    | opus      | over cap  |
