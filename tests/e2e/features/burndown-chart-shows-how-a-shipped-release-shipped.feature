Feature: a shipped release's burndown shows how it shipped, not a forecast
  Once the board records a release's ship date, its forecast answers
  `shipped`, with the ship date (`deliveredAt`) and, against a declared
  target, the outcome by UTC calendar day: `ahead`, `on-time` or `behind`,
  with the number of days. The burndown then ends at the ship date: no
  point after it, no "today" marker and no P50/P80 band, while the target
  line stays. Where an unshipped release reads its forecast (the roadmap's
  release band, the forecast card heading the burndown and the caption
  beneath it), a shipped one reads its ship date and its outcome against
  the target day, or that no target was declared.

  The two analytics reads are mocked with the real shapes the routes answer
  (tests/e2e/steps/burndown-analytics-mock.ts says why), so navigation, the
  pane, uPlot, the draw hook and the texts are the real client code. The
  release shipped three days before the page is read.

  Scenario: a shipped release's burndown ends at its ship date with no today marker and no P50 or P80 band, and keeps its target
    Given a project named "Shipped Burndown Chart Project" is registered
    And an online agent "shipped-burndown-chart-agent" with message "building" is registered on that project
    And a CR queue registering cr "CR-FIX-SHIP-CHART" titled "shipped burndown chart fixture" in wave "1" is posted for that project
    And the viewport is 1280x800
    And the release's burndown and forecast are mocked as shipped 1 day ahead of its target
    When I open the workspace for that project
    And I click the "Roadmap" workspace tab
    And I tap the roadmap release band
    Then the burndown chart draws the target label
    And the burndown chart's actual line ends at the ship date
    And the burndown chart draws no today marker
    And the burndown chart draws no P50 or P80 label
    And the burndown chart hides the P50 and P80 band
    And the burndown chart draws no P50 or P80 trace
    And the burndown chart's accessible name ends with the shipped line, not the forecast band
    And the burndown chart marks its forecast as shipped

  Scenario Outline: a shipped release's roadmap band names the ship date and its outcome against the target day
    Given a project named "<project>" is registered
    And an online agent "<agent>" with message "building" is registered on that project
    And a CR queue registering cr "<cr>" titled "shipped band fixture" in wave "1" is posted for that project
    And the viewport is 1280x800
    And the release's burndown and forecast are mocked as shipped <outcome>
    When I open the workspace for that project
    And I click the "Roadmap" workspace tab
    Then the roadmap release band names the ship date and its outcome

    Examples:
      | project                          | agent                        | cr                      | outcome                   |
      | Shipped Band Ahead Project       | shipped-band-ahead-agent     | CR-FIX-SHIP-BAND-AHEAD  | 1 day ahead of its target |
      | Shipped Band Behind Project      | shipped-band-behind-agent    | CR-FIX-SHIP-BAND-BEHIND | 2 days behind its target  |
      | Shipped Band On Time Project     | shipped-band-on-time-agent   | CR-FIX-SHIP-BAND-ONTIME | on its target day         |
      | Shipped Band No Target Project   | shipped-band-no-target-agent | CR-FIX-SHIP-BAND-NOTGT  | with no target declared   |

  Scenario Outline: a shipped release's burndown forecast card and caption name the ship date and its outcome against the target day
    Given a project named "<project>" is registered
    And an online agent "<agent>" with message "building" is registered on that project
    And a CR queue registering cr "<cr>" titled "shipped pane fixture" in wave "1" is posted for that project
    And the viewport is 1280x800
    And the release's burndown and forecast are mocked as shipped <outcome>
    When I open the workspace for that project
    And I click the "Roadmap" workspace tab
    And I tap the roadmap release band
    Then the burndown forecast card and its caption name the ship date and its outcome

    Examples:
      | project                          | agent                        | cr                      | outcome                   |
      | Shipped Pane Ahead Project       | shipped-pane-ahead-agent     | CR-FIX-SHIP-PANE-AHEAD  | 1 day ahead of its target |
      | Shipped Pane Behind Project      | shipped-pane-behind-agent    | CR-FIX-SHIP-PANE-BEHIND | 2 days behind its target  |
      | Shipped Pane On Time Project     | shipped-pane-on-time-agent   | CR-FIX-SHIP-PANE-ONTIME | on its target day         |
      | Shipped Pane No Target Project   | shipped-pane-no-target-agent | CR-FIX-SHIP-PANE-NOTGT  | with no target declared   |
