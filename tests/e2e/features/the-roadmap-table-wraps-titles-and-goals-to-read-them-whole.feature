Feature: the Roadmap's CR table wraps its titles and goals so each reads whole

  A CR's title and its goal are the project's own words, however long (storyboard
  F31). In the Roadmap's CR table they wrap inside their cells instead of being
  cut, so each is read whole, with no hover, tap or key, at every width that
  draws the table; a word with no place to break is broken. The goal column has
  room to be read on a desktop page, a CR with no goal reads a quiet dash, and
  the table stays one grid: each column starts at the same place in the head
  and in every row.

  The CRs are filed on the real board through cr-plan, with long titles, long
  goals, a title and a goal that are each one unbroken word, and one CR with no
  goal. The project, its release, the Roadmap and the page are the real ones.

  Scenario Outline: at <width> pixels each title and goal wraps inside its cell and is read whole
    Given a project named "Roadmap Wrap <width> Project" is registered
    And its release holds CRs with long titles and goals, unbroken words among them, and one with no goal
    And the viewport is <width>x900
    When I open the workspace for that project
    And I click the "Roadmap" workspace tab
    Then each roadmap row's title and goal is drawn whole, wrapped inside its cell
    And the roadmap row with no goal reads a quiet dash
    And every column of the wrapping roadmap table starts at the same place in the head and in every row
    And the page body does not scroll horizontally

    Examples:
      | width |
      | 700   |
      | 1280  |
      | 1440  |

  Scenario Outline: at <width> pixels the goal column has room to be read
    Given a project named "Roadmap Goal Room <width> Project" is registered
    And its release holds CRs with long titles and goals, unbroken words among them, and one with no goal
    And the viewport is <width>x900
    When I open the workspace for that project
    And I click the "Roadmap" workspace tab
    Then the roadmap table's goal column is at least 160 pixels wide in the head and in every row

    Examples:
      | width |
      | 1280  |
      | 1440  |
