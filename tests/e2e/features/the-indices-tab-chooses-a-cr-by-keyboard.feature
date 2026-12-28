Feature: the Indices tab's CR chip chooses a CR by keyboard alone

  The Indices tab's CR chip offers the CRs neither voided nor superseded,
  filtered by number or title as the reader types (storyboard F33). The whole
  choice is made with the keyboard: the chip opened, the filter typed into, the
  CR reached and chosen. Nothing is read until a CR is chosen; then that CR's
  indices are read.

  The CRs are filed on the real board through cr-plan; one is voided and one
  superseded, both with titles the filter would otherwise match. The project,
  its release, the Indices tab and the page are the real ones.

  Scenario: the reader opens the CR chip, types part of a title and chooses the one live CR it matches, all by keyboard
    Given a project named "Indices Keyboard Project" is registered
    And its release holds live, voided and superseded CRs whose titles share a word
    And the viewport is 1280x900
    When I open the Indices tab's address for that project
    And I open the CR chip and type "wraps" into its filter by keyboard
    Then the CR chip offers the one live CR whose title holds "wraps", and nothing has been read for a CR
    When I reach that CR by keyboard and press Enter
    Then the Indices tab reads that CR once and its chip names it
