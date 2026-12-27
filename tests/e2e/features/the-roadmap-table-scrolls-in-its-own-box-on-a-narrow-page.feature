Feature: the Roadmap's CR table scrolls in its own box on a narrow page

  The Roadmap's CR table carries each CR's ACs, its goal and its repairs both
  ways (storyboard F31). A goal is the project's own words, however long. On a
  narrow page the table scrolls sideways in its own box, by touch and by
  keyboard, and the page itself never scrolls sideways. On a wide page nothing
  in the table needs scrolling, and a long goal never pushes a CR's status out
  of sight. At either width the table is one grid: each column starts at the
  same place in the head and in every row, whatever the row carries.

  The CRs are filed on the real board through cr-plan, each with its goal, the
  CRs it corrects and its approved ACs; one depends on another, they are
  sequenced on two tracks, two have an open plan and so a cycles link, and one
  is voided. The project, its release, the Roadmap and the page are the real
  ones.

  Scenario: at a narrow page the CR table scrolls in its own box, by touch and by keyboard, and the page does not scroll sideways
    Given a project named "Roadmap Table Narrow Project" is registered
    And its release holds CRs declaring long goals, approved ACs and repairs
    And the viewport is 700x900
    When I open the workspace for that project
    And I click the "Roadmap" workspace tab
    Then the roadmap table shows its ACs, goal and repairs columns
    And the roadmap table is wider than its own box, which scrolls sideways
    And a touch drag scrolls the roadmap table's box sideways
    And the keyboard scrolls the roadmap table's box sideways
    And each of the columns cr, title, status, acs, goal and repairs starts at the same place in the head and in every row
    And the page body does not scroll horizontally

  Scenario: at a wide page nothing in the CR table needs scrolling and a long goal leaves each status in sight
    Given a project named "Roadmap Table Wide Project" is registered
    And its release holds CRs declaring long goals, approved ACs and repairs
    And the viewport is 1440x900
    When I open the workspace for that project
    And I click the "Roadmap" workspace tab
    Then the roadmap table shows its ACs, goal and repairs columns
    And nothing in the roadmap table needs scrolling
    And each roadmap row's status stays in sight beside its long goal
    And each of the columns cr, title, status, acs, goal and repairs starts at the same place in the head and in every row
    And the page body does not scroll horizontally
