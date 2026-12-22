Feature: the Velocity card reads the project's week, on a desktop and at phone width

  The card's main number is the project's points this week, drawn Monday to
  Sunday over last week's days, or as the last six weeks (storyboard F40,
  F41). Read in a real browser: at the card's normal width each bar drawn has
  a rendered size, and a day still to come draws none; at 360 px the card fits
  with no sideways scroll and every part of it is readable, and the Project
  band's foot strip reads the project's week (F43's phone).

  The velocity read is mocked in the route's own answer shape: 8 points this
  week on a Tuesday, last week's 86, and the focused release's line.

  Scenario: the days view draws Monday to Sunday, this week's days over last week's, each drawn bar with a visible size
    Given a project named "Week Velocity Project" is registered
    And a CR queue registering cr "WEEK-VELOCITY-001" titled "project week velocity fixture" in wave "1" is posted for that project
    And velocity reads for that project are mocked with the project's week on a Tuesday
    When I open the workspace for that project
    Then the Velocity card reads "8 pts this week"
    And the Velocity card's days view draws the seven days from Monday to Sunday
    And each of last week's days with points draws an outlined bar with a visible size
    And Tuesday draws a bar with a visible size, and the days still to come draw none

  Scenario: at 360 px the foot strip reads the project's week, and the card fits with every part readable in both views
    Given a project named "Week Velocity Phone Project" is registered
    And a CR queue registering cr "WEEK-VELOCITY-002" titled "project week phone fixture" in wave "1" is posted for that project
    And velocity reads for that project are mocked with the project's week on a Tuesday
    And the viewport is 360x780
    When I open the workspace for that project
    Then the project band foot strip reads "8 pts this week"
    When I tap the project band foot strip
    Then the Velocity card fits inside 360 px with no sideways scroll
    And every part of the Velocity card is readable inside it
    When I choose the weeks view on the Velocity card
    Then the Velocity card fits inside 360 px with no sideways scroll
    And every part of the Velocity card is readable inside it
    And the page body does not scroll horizontally
