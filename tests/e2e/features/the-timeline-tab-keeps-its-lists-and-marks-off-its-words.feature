Feature: the Timeline tab keeps its lists and its marks off its words

  Opening the list of releases, of waves or of CRs from their chips moves,
  narrows, covers and wraps nothing of the summary beside the chips, at every
  desktop width from 1280 to 1920, with the longest summary the page writes:
  the list lies over the chart, and is whole within the window. A state's
  mark never touches a word of the chart (a CR's name, a cycle's, idle, done,
  abandoned, a cost, a duration) at any zoom, far out included; close in, the
  mark gives way, moving within its lane and never away from its own time by
  more than its own width.

  Both hold with this machine's mono font and with DejaVu Sans Mono, CI's,
  drawn a little smaller, in its place.

  The project, its release, its CRs, the page and the board are the real ones.
  The timeline's two reads are answered in the board's own shape from fixed
  records (tests/helpers/timeline-far-release.ts, tests/helpers/timeline-close-records.ts).

  Scenario Outline: with <font>, opening each scope chip's list leaves the summary as it was, at every desktop width, and the list lies over the chart, whole
    Given a project named "Timeline Scope Lists <run> Project" is registered
    And the page draws its mono font with "<font>"
    And its release holds six CRs weeks apart, two of them built before sessions were kept
    And the viewport is 1280x900
    When I open the Timeline's address for that project two days after its records' day
    And I fit the timeline to the release
    Then at 1280, 1440, 1600 and 1920 wide, opening the release's, the wave's and the CR's list moves, narrows, covers and wraps nothing of the summary, and the list lies over the chart, whole within the window

    Examples:
      | run | font                |
      | 1   | this machine's font |
      | 2   | DejaVu Sans Mono    |

  Scenario Outline: with <font>, no state's mark touches a word of the chart at any zoom, and close in it gives way near its own time
    Given a project named "Timeline State Marks <run> Project" is registered
    And the page draws its mono font with "<font>"
    And its release holds the CRs whose work the timeline draws, with states changed inside a run of 90 seconds
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the CR in progress
    Then no state's mark touches a word of the chart
    When I zoom the timeline in as far as it goes
    Then no state's mark touches a word of the chart
    And each state's mark stands within its lane, no further from its own time than its own width
    When I zoom the timeline out as far as it goes
    Then no state's mark touches a word of the chart

    Examples:
      | run | font                |
      | 1   | this machine's font |
      | 2   | DejaVu Sans Mono    |
