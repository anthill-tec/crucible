Feature: An agent's card expands its session in place in the Project pane

  An agent's card in the Project pane shows its newest session in a few
  short lines, and cuts no word on them (storyboard F27). ▾ expands the card in place to the whole session, and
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

  # Storyboard F27, "The card says what is unknown, and cuts no word": in the
  # narrowest pane a word on the card is whole or is not there, ▾ included,
  # and nothing leaves the card. A real agent id too long for its line goes
  # on to the next at a hyphen; the spend line carries the harness's figure,
  # a notional cost or being over its cap, whole.
  Scenario Outline: at the desktop band's narrowest a card whose spend reads <label> cuts no word, everything on it inside the card
    Given a project named "<project>" is registered
    And an online agent "<agent>" with message "reviewing the change against its spec" is registered on that project
    And agent "<agent>" has started a live session on model "<model>" whose spend reads "<label>"
    And the viewport is 1025x800
    When I open the workspace for that project
    Then the card of agent "<agent>" shows that session, collapsed
    And that card cuts no word, lays nothing over anything else, and draws nothing outside itself, its session toggle included
    And that card draws its whole id, going on to its next line only at a hyphen
    And that card draws its state, role and cycle or CR whole, and gives its model way before its time
    And that card's spend line reads "<label>", inside the card

    Examples:
      | project                         | agent                            | model     | label     |
      | Session Card Narrowest Harness  | CR-ACME-412-2207-VERIFY-reviewer | opus      | harness's |
      | Session Card Narrowest Notional | CR-ACME-412-2208-GREEN-builder   | gpt-6-sol | notional  |
      | Session Card Narrowest Over Cap | CR-ACME-412-2209-FIX-reworker    | opus      | over cap  |

  # Storyboard F27: what gives way on the session's line is the model first,
  # then the time so far; its state, role and CR always stay, whole. A model
  # is drawn whole or not at all, never cut.
  Scenario Outline: at the desktop band's narrowest a model <fit> is drawn whole or gives way first, and its state, role and CR stay whole
    Given a project named "<project>" is registered
    And an online agent "<agent>" with message "orchestrating the wave" is registered on that project
    And agent "<agent>" has started a live session on model "<model>" with a long state, role and cycle
    And the viewport is 1025x800
    When I open the workspace for that project
    Then the card of agent "<agent>" shows that session, collapsed
    And that card draws its state, role and cycle or CR whole, and gives its model way before its time
    And that card cuts no word, lays nothing over anything else, and draws nothing outside itself, its session toggle included

    Examples:
      | fit                       | project                      | agent            | model                                                  |
      | short enough for the line | Session Card Model First Fit | model-fits-agent | gpt-6-sol                                              |
      | too long for the line     | Session Card Model First Cut | model-cut-agent  | gpt-6-sol-ultralongcontextexperimentalpreview-20271219 |

  # Storyboard F27: a long agent id is drawn whole, going on to the next line
  # at a hyphen, so two agents of one change, whose ids differ only in their
  # cycle and role, read apart. What a card draws of an id is measured
  # character by character as the page draws it, and it reads in the id's own
  # order: an id that starts or ends with a bracket or a dash draws that
  # punctuation where it stands in the id.
  Scenario Outline: at the desktop band's narrowest a long agent id <shape> is drawn whole, so two agents of one change read apart
    Given a project named "<project>" is registered
    And an online agent "<first>" with message "writing the failing tests" is registered on that project
    And agent "<first>" has started a live session on model "opus" whose spend reads "harness's"
    And an online agent "<second>" with message "reviewing the change against its spec" is registered on that project
    And agent "<second>" has started a live session on model "opus" whose spend reads "harness's"
    And the viewport is 1025x800
    When I open the workspace for that project
    Then the card of agent "<first>" shows a session
    And the card of agent "<second>" shows a session
    And the card of agent "<first>" draws its whole id, going on to its next line only at a hyphen
    And the card of agent "<second>" draws its whole id, going on to its next line only at a hyphen

    Examples:
      | shape                 | project                    | first                                           | second                                             |
      | as the board names it | Session Card Id Whole Plain  | CR-ACMEROCKETPOWEREDROLLERSKATES-412-2207-RED   | CR-ACMEROCKETPOWEREDROLLERSKATES-412-2208-VERIFY   |
      | ending in a dash      | Session Card Id Whole Dash   | -CR-ACMEROCKETPOWEREDROLLERSKATES-412-2207-RED- | -CR-ACMEROCKETPOWEREDROLLERSKATES-412-2208-VERIFY- |
      | in brackets           | Session Card Id Whole Braced | [CR-ACMEROCKETPOWEREDROLLERSKATES-412-2207-RED] | [CR-ACMEROCKETPOWEREDROLLERSKATES-412-2208-VERIFY] |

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
