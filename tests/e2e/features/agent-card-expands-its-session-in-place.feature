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

  # The model gives way last on its line: while the state, role or cycle
  # beside it still has room to give, the model is drawn whole; a model too
  # long for the line even once they have given all of it is cut, and nothing
  # leaves the card. What is measured is what the card draws.
  Scenario Outline: at the desktop band's narrowest a model <fit> gives way last on its line, after its state, role and cycle
    Given a project named "<project>" is registered
    And an online agent "<agent>" with message "orchestrating the wave" is registered on that project
    And agent "<agent>" has started a live session on model "<model>" with a long state, role and cycle
    And the viewport is 1025x800
    When I open the workspace for that project
    Then the card of agent "<agent>" shows that session, collapsed
    And that card's model "<model>" can be read
    And that card's model is drawn "<drawn>" on its line
    And that card is three lines, everything on it drawn inside the card, its session toggle included

    Examples:
      | fit                                | project                      | agent            | model                                                  | drawn |
      | that fits once the others give way | Session Card Model Last Fits | model-fits-agent | gpt-6-sol                                              | whole |
      | too long for the line even then    | Session Card Model Last Cut  | model-cut-agent  | gpt-6-sol-ultralongcontextexperimentalpreview-20271219 | cut   |

  # A long agent id is cut at its start, so its cycle and role still show:
  # two agents of one change, whose ids differ only in their cycle and role,
  # read apart. What a card draws of an id is measured character by
  # character as the page draws it, never read off the text, and it reads in
  # the id's own order: an id that starts or ends with a bracket or a dash
  # draws that punctuation where it stands in the id.
  Scenario Outline: at the desktop band's narrowest a long agent id <shape> is cut at its start, so two agents of one change read apart
    Given a project named "<project>" is registered
    And an online agent "<first>" with message "writing the failing tests" is registered on that project
    And agent "<first>" has started a live session on model "opus" whose spend reads "harness's"
    And an online agent "<second>" with message "reviewing the change against its spec" is registered on that project
    And agent "<second>" has started a live session on model "opus" whose spend reads "harness's"
    And the viewport is 1025x800
    When I open the workspace for that project
    Then the card of agent "<first>" shows a session
    And the card of agent "<second>" shows a session
    And the agent id "<first>" is too wide for the room its card gives it
    And the agent id "<second>" is too wide for the room its card gives it
    And the card of agent "<first>" draws the end of its id from "<first tail>", in its own order, on one line inside the card
    And the card of agent "<second>" draws the end of its id from "<second tail>", in its own order, on one line inside the card
    And the cards of agents "<first>" and "<second>" draw different parts of their ids
    And the card of agent "<first>" still holds its whole id
    And the card of agent "<second>" still holds its whole id

    Examples:
      | shape                 | project                    | first                                           | first tail | second                                             | second tail  |
      | as the board names it | Session Card Id Cut Plain  | CR-ACMEROCKETPOWEREDROLLERSKATES-412-2207-RED   | 2207-RED   | CR-ACMEROCKETPOWEREDROLLERSKATES-412-2208-VERIFY   | 2208-VERIFY  |
      | ending in a dash      | Session Card Id Cut Dash   | -CR-ACMEROCKETPOWEREDROLLERSKATES-412-2207-RED- | 2207-RED-  | -CR-ACMEROCKETPOWEREDROLLERSKATES-412-2208-VERIFY- | 2208-VERIFY- |
      | in brackets           | Session Card Id Cut Braced | [CR-ACMEROCKETPOWEREDROLLERSKATES-412-2207-RED] | 2207-RED]  | [CR-ACMEROCKETPOWEREDROLLERSKATES-412-2208-VERIFY] | 2208-VERIFY] |

  # A short agent id is drawn whole, in its own order, where it starts on the
  # card today: right after the liveness dot.
  Scenario Outline: at the desktop band's narrowest a short agent id <shape> is drawn whole, right after its liveness dot
    Given a project named "<project>" is registered
    And an online agent "<agent>" with message "writing the failing tests" is registered on that project
    And agent "<agent>" has started a live session on model "opus" whose spend reads "harness's"
    And the viewport is 1025x800
    When I open the workspace for that project
    Then the card of agent "<agent>" shows a session
    And the card of agent "<agent>" draws its whole id in its own order on one line, right after its liveness dot

    Examples:
      | shape                 | project                      | agent   |
      | as the board names it | Session Card Short Id Plain  | 2-RED   |
      | ending in a dash      | Session Card Short Id Dash   | -2-RED- |
      | in brackets           | Session Card Short Id Braced | [2-RED] |
