Feature: the Timeline tab draws its arrows where they belong

  Each start, report back and message is an arrow whose head stands at the
  lane of who received it, on its session's row where the lane has several.
  Arrows of the same kind between the same two lanes join whichever way they
  point: one both ways has a head on each of its lanes and beside each the
  number that arrive there. A joined arrow's numbers can be read: nothing
  covers them, and they cover no head and no other number. The folded lane of
  other projects stands at least 90 px under the lane above it, from line to
  line, so the numbers at both ends have air. An arrow never takes a click
  meant for a run beneath it. Over nine hours with 105 message arrows,
  folded and unfolded, no two arrows of the same kind between the same two
  lanes stand within 14 px of each other in either direction, and their
  numbers with the lone arrows add up to 105. An open scope list
  hangs from its own chip, its left edge at the chip's, or as near as keeps
  it whole within the window. An address from outside that ends in a
  right-to-left override turns none of the board's own words around it in
  its arrow's card: they stand in the order they are written.

  The arrows hold with this machine's mono font and with DejaVu Sans Mono,
  CI's, drawn a little smaller, in its place.

  The project, its release, its CRs, the page and the board are the real ones.
  The timeline's two reads are answered in the board's own shape from fixed
  records (tests/helpers/timeline-links-records.ts,
  tests/helpers/timeline-nine-hours.ts, tests/helpers/timeline-far-release.ts).

  Scenario Outline: with <font>, each head stands at its receiver's lane, each number is legible, and an arrow takes no click meant for a run
    Given a project named "Timeline Arrows <run> Project" is registered
    And the page draws its mono font with "<font>"
    And its release holds the CR whose work moved between lanes, with messages to and from four other projects
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the CR in progress
    And I switch the timeline's agent links on
    Then each arrow's head stands at its receiver's lane, on its session's row
    And each joined arrow's number is legible, covered by nothing
    And the exchange both ways with Genesis is one arrow, a head on each of its lanes and beside each the number that arrive there, legible and covered by nothing
    And the folded lane of other projects stands at least 90 px under the lane above it, from line to line
    And where the VERIFY start passes over the GREEN run, the run takes the click

    Examples:
      | run | font                |
      | 1   | this machine's font |
      | 2   | DejaVu Sans Mono    |

  Scenario: over nine hours with 105 message arrows, folded and unfolded, no two arrows of the same kind between the same two lanes stand within 14 px of each other in either direction
    Given a project named "Timeline Nine Hours Project" is registered
    And its release holds a CR of nine hours with 105 message arrows
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the CR in progress
    Then no two arrows of the same kind between the same two lanes stand within 14 px of each other in either direction, and their numbers with the lone arrows add up to 105
    And the folded lane of other projects stands at least 90 px under the lane above it, from line to line
    When I open the timeline's folded other projects
    Then no two arrows of the same kind between the same two lanes stand within 14 px of each other in either direction, and their numbers with the lone arrows add up to 105

  Scenario: each scope chip's list hangs from its own chip
    Given a project named "Timeline Scope Chips Project" is registered
    And its release holds six CRs weeks apart, two of them built before sessions were kept
    And the viewport is 1280x900
    When I open the Timeline's address for that project two days after its records' day
    And I fit the timeline to the release
    Then at 1280 and 1920 wide, the release's, the wave's and the CR's list each hangs from its own chip, its left edge at the chip's or as near as keeps it whole

  Scenario: an address that ends in a right-to-left override turns none of the board's words in its arrow's card
    Given a project named "Timeline Isolated Address Project" is registered
    And its release holds the CR whose work moved between lanes, with a message from an address that ends in a right-to-left override
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the CR in progress
    Then the card of that message's arrow keeps the board's own words in their order: from, the address, then its project in brackets
