Feature: a goal's card stands whole beside its goal and moves nothing on the page

  A goal a CR names is a button, underlined with dots; a click opens its card
  beside it (storyboard F31, *A goal says what it means*). The card stands
  below its goal where there is room, else above, whole within the window,
  over the table, no taller than half the window, and scrolls within itself
  beyond that. Opening it moves nothing on the page. Open, the goal is framed
  in orange, and so is its card.

  On a phone's width the Roadmap's cards name no goal, and a goal of *Work by
  goal* on the Indices tab opens its card within the window. The tap itself is
  proven in process (tests/integration/a-goal-in-work-by-goal-opens-its-card.test.ts).

  It holds with this machine's mono font and with DejaVu Sans Mono, CI's,
  drawn in its place. The project, its release, its CRs, its goals, the page
  and the board are the real ones.

  Scenario Outline: with <font>, on the desktop, a goal's card stands whole at the table's last row and right edge, moves nothing, and is framed in orange
    Given a project named "Goal Card Desk <run> Project" is registered
    And the page draws its mono font with "<font>"
    And its release holds CRs whose goals are registered, the last row's with the longest promise and what is under it
    And the viewport is 1440x900
    When I open the workspace for that project
    And I click the "Roadmap" workspace tab
    Then each goal in the Roadmap's table is underlined with dots
    And the card of the goal on the table's last row stands whole within the window, over the table, no taller than half the window
    And the card of the goal on the table's first row stands below it, whole within the window
    And opening a goal's card moves nothing on the page
    And an open goal and its card are framed in orange

    Examples:
      | run | font                |
      | 1   | this machine's font |
      | 2   | DejaVu Sans Mono    |

  Scenario Outline: with <font>, at a phone's width, the Roadmap names no goal on its cards, and a goal of Work by goal opens its card within the window
    Given a project named "Goal Card Phone <run> Project" is registered
    And the page draws its mono font with "<font>"
    And its release holds CRs whose goals are registered, the last row's with the longest promise and what is under it
    And the viewport is 375x740
    When I open the workspace for that project
    And I click the "Roadmap" workspace tab
    Then the Roadmap's cards name no goal
    When I tap the roadmap release band
    And I open the Indices tab
    Then the card of each goal of Work by goal stands whole within the window, no taller than half the window
    And the page body does not scroll horizontally

    Examples:
      | run | font                |
      | 1   | this machine's font |
      | 2   | DejaVu Sans Mono    |
