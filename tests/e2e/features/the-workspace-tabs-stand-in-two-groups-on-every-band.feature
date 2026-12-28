Feature: the project's tabs stand in two labelled groups on every band

  The workspace's tabs stand in two groups (storyboard F44, A): work
  (Roadmap, Workflow, Timeline) and tests (Runs, Coverage, Compile, BDD), each
  named to the eye by a label inside it and to a screen reader as a group of
  that name. The phone and tablet bands don't offer the Timeline, so there
  the work group holds two.

  Everything here is the real board and the real page.

  Scenario Outline: on the <band> band the work group holds <work> and the tests group the four test tabs, each group named
    Given a project named "Tab Groups <band> Project" is registered
    And the viewport is <width>x<height>
    When I open the workspace for that project
    Then the workspace's tab group "work" is named and holds "<work>"
    And the workspace's tab group "tests" is named and holds "Runs, Coverage, Compile, BDD"

    Examples:
      | band    | width | height | work                        |
      | desktop | 1440  | 900    | Roadmap, Workflow, Timeline |
      | tablet  | 820   | 1180   | Roadmap, Workflow           |
      | phone   | 390   | 844    | Roadmap, Workflow           |
