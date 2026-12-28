Feature: the Indices tab keeps long and odd names inside a narrow page

  The Roadmap's analytics pane has two tabs, Burndown and Indices (storyboard
  F33). Goals, event types, models and roles are drawn as text, however long
  or odd, and at a narrow page nothing on the Indices tab makes the page
  scroll sideways.

  The activity read is answered at the network, in the board's own shape,
  with names far wider than the page: a real board cannot be made to report
  them in a scenario's time without a session, a goal and an event each. The
  project, its release, its CR, the Roadmap, the analytics pane and the page
  itself are the real ones.

  Scenario: at a phone's width the Indices tab draws long names as text and the page does not scroll sideways
    Given a project named "Indices Narrow Project" is registered
    And a CR queue registering cr "CR-INDICES-NARROW" titled "indices narrow fixture" in wave "1" is posted for that project
    And the indices read answers long and odd goals, event types, roles and models for that project
    And the viewport is 375x740
    When I open the workspace for that project
    And I click the "Roadmap" workspace tab
    And I tap the roadmap release band
    And I open the Indices tab
    Then the Indices tab draws each long name as its own text, inside the page's width
    And the page body does not scroll horizontally
    And the Indices tab runs no wider than its own box
