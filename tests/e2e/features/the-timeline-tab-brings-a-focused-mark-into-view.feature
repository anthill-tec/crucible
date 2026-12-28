Feature: the Timeline tab brings a mark that has the keyboard's focus into view

  By keyboard the Timeline's view is one stop on the way through the page, and
  the arrows walk its marks within it: ArrowLeft and ArrowRight along a lane
  in time order, ArrowUp and ArrowDown from lane to lane. A mark that takes
  the focus is brought into the view, on screen, wherever it stood.

  The project, its release, its CRs, the page and the board are the real ones;
  the timeline's two reads are answered in the board's own shape from fixed
  records, as the Timeline's scrolling feature answers them. The page's clock
  is set to the records' day.

  Scenario: walking RED's lane by keyboard, zoomed in past its first marks, brings each mark reached into the view
    Given a project named "Timeline Keys Project" is registered
    And its release holds the CRs whose work the timeline draws
    And the viewport is 1440x900
    When I open the Timeline's address for that project
    And I fit the timeline to the CR in progress
    And I zoom the timeline in once
    And I zoom the timeline in once
    And I walk RED's lane by keyboard from its last mark to its first
    Then every mark the keyboard reached stood in the view on screen, one of them from before the view's start
