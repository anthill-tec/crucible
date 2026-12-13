Feature: the Velocity card's day view draws the last seven days of a long release

  The day view draws one bar per day for the last seven days of the focused
  release, ending today, while the figure and the dashed line stay the
  release's own rate since it started. Each drawn bar is read in a real
  browser at the card's normal width (the workspace on a desktop viewport),
  and each has a rendered width greater than zero.

  Measured before the change: a 105-day release draws 105 bars in a flex row
  with a fixed 4 px gap; the 104 gaps take more than the card is wide, so
  every bar is drawn with no width and the day view shows only the dashed
  line.

  Scenario: a 105-day release draws seven day bars for its last seven days, each with a visible width
    Given a project named "Seven Days Velocity Project" is registered
    And a CR queue registering cr "SEVEN-DAYS-001" titled "seven days velocity fixture" in wave "1" is posted for that project
    And velocity reads for that project are mocked with a 105-day release ending today
    When I open the workspace for that project
    Then the Velocity card's day view draws exactly 7 bars
    And the drawn day bars are the last 7 days of the release, in order
    And each drawn day bar has a rendered width greater than zero

  Scenario: a release whose rate is above every drawn day draws its dashed line wholly inside the bars' box
    Given a project named "Rate Above Days Velocity Project" is registered
    And a CR queue registering cr "RATE-ABOVE-001" titled "rate above days velocity fixture" in wave "1" is posted for that project
    And velocity reads for that project are mocked with a 30-day release whose rate is above each of its last seven days
    When I open the workspace for that project
    Then the Velocity card's day view draws exactly 7 bars
    And the dashed line's rendered top edge is at or below the top edge of the day bars
    And the dashed line sits at the release's rate on the bars' scale, within 1 px
