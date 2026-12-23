Feature: The Plans strip sits under the title bar and scrolls in its own row
  A provider plan's quota shows in a strip directly under the title bar, on
  the home page above the projects row and in a workspace above its tabs
  (storyboard F34). On a narrow screen the strip scrolls sideways in its own
  row and never widens the page; its folded phone form comes with the bands
  (F35) and is not part of this feature.

  The quota read is answered in the board's own shape by a route mock
  (tests/e2e/steps/plans-strip.steps.ts): quota is board-wide and every report
  is kept, so a report sent to the shared e2e board would reach every later
  feature. The board's answer is proved by its own route tests.

  Scenario: on the home page the strip sits between the title bar and the projects row
    Given the board has reported 2 plans
    And the viewport is 1280x800
    When I open the home page
    Then the plans strip shows 2 chips
    And the plans strip sits between the title bar and the projects row

  Scenario: in a workspace the strip sits between the workspace header and its tabs
    Given a project named "PLANSTRIP Workspace Project" is registered
    And the board has reported 2 plans
    And the viewport is 1280x800
    When I open the workspace for that project
    Then the plans strip shows 2 chips
    And the plans strip sits between the workspace header and the tabs row

  Scenario: at the tablet width (820x1180) many plans scroll in the strip's own row and the page never widens
    Given the board has reported 8 plans
    And the viewport is 820x1180
    When I open the home page
    Then the plans strip shows 8 chips
    And the plans strip holds its chips in one row
    And the plans strip scrolls sideways within itself
    And nothing outside the plans strip is widened by it

  Scenario: at the phone width (412x839) many plans scroll in the strip's own row and the page never widens
    Given the board has reported 8 plans
    And the viewport is 412x839
    When I open the home page
    Then the plans strip shows 8 chips
    And the plans strip holds its chips in one row
    And the plans strip scrolls sideways within itself
    And nothing outside the plans strip is widened by it

  Scenario: in a workspace at the phone width the strip scrolls in its own row and the page never widens
    Given a project named "PLANSTRIP Phone Workspace Project" is registered
    And the board has reported 8 plans
    And the viewport is 412x839
    When I open the workspace for that project
    Then the plans strip shows 8 chips
    And the plans strip holds its chips in one row
    And the plans strip scrolls sideways within itself
    And nothing outside the plans strip is widened by it
