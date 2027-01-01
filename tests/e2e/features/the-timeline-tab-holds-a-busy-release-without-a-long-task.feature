Feature: the Timeline tab holds the busiest release without a long main-thread task

  With the records of the busiest release the board is likely to hold on show
  (some 1,700 sessions, 2,600 runs and 8,000 state changes over ten days, and
  the same over two months, a release longer than any one read),
  opening the Timeline, scrolling it, zooming it and a live report arriving
  hold no main-thread task over 250 ms: the Runs tab's bar while a run streams.

  The page's main thread is watched through the browser's own long-task
  entries (a PerformanceObserver on `longtask`), as the Runs tab's
  responsiveness feature watches it, and from the watch's start to its read
  the steps reach the page only through the browser's own protocol, so the
  checks cost the page nothing the watch would count. The project, its queue,
  the page and the board's stream are the real ones; the timeline's two reads
  are answered in the board's own shape from the busy release's records
  (tests/helpers/timeline-busy-release.ts). Chromium only, as the long-task
  entries are.

  Scenario: opening, scrolling and zooming the busy release, and a report arriving, hold no task over 250 ms
    Given a project named "Timeline Busy Project" is registered
    And its release holds the busiest release's records
    And the viewport is 1440x900
    When I open the workspace with the page's clock at the busy release's day
    Then the page's main thread has been quiet for 500 ms within 30 seconds
    When I start watching the page's main-thread tasks
    And I open the Timeline tab on the busy release through the page's own protocol
    And I scroll the busy timeline back and on through the page's own protocol
    And I zoom the busy timeline in and out through the page's own protocol
    And a report arrives on the board and the busy timeline reads it
    Then no main-thread task the page ran while the busy release was on show took longer than 250 ms

  Scenario: the busy release far out, zoomed to five minutes and back to the whole release, pulled and switched, holds no task over 250 ms
    Given a project named "Timeline Busy Zoom Project" is registered
    And its release holds the busiest release's records
    And the viewport is 1440x900
    When I open the workspace with the page's clock at the busy release's day
    Then the page's main thread has been quiet for 500 ms within 30 seconds
    When I start watching the page's main-thread tasks
    And I open the Timeline tab on the busy release through the page's own protocol
    And I fit the busy timeline to its release through the page's own protocol
    And I zoom the busy timeline in to five minutes and back out to the whole release through the page's own protocol
    And I pull the busy timeline back and on with the mouse held through the page's own protocol
    And I switch the busy timeline's events on, and its spend off and on again, through the page's own protocol
    Then no main-thread task the page ran while the busy release was on show took longer than 250 ms

  Scenario: the orange line dragged a hundred moves over the busy release holds no task over 250 ms
    Given a project named "Timeline Busy Line Project" is registered
    And its release holds the busiest release's records
    And the viewport is 1440x900
    When I open the workspace with the page's clock at the busy release's day
    Then the page's main thread has been quiet for 500 ms within 30 seconds
    When I start watching the page's main-thread tasks
    And I open the Timeline tab on the busy release through the page's own protocol
    And I fit the busy timeline to its release through the page's own protocol
    And I drag the busy timeline's orange line a hundred moves with the mouse through the page's own protocol
    Then no main-thread task the page ran while the busy release was on show took longer than 250 ms

  Scenario: cards at the busy release, and the keyboard's walk from its top lane to its lowest and back, hold no task over 250 ms
    Given a project named "Timeline Busy Cards Project" is registered
    And its release holds the busiest release's records
    And the viewport is 1440x900
    When I open the workspace with the page's clock at the busy release's day
    Then the page's main thread has been quiet for 500 ms within 30 seconds
    When I start watching the page's main-thread tasks
    And I open the Timeline tab on the busy release through the page's own protocol
    And I fit the busy timeline to its release through the page's own protocol
    And I point at five of the busy timeline's CR shapes in turn with the mouse through the page's own protocol, a card standing at each
    And I walk the busy timeline's lanes from the top to the lowest and back by keyboard through the page's own protocol, a card standing at each
    Then no main-thread task the page ran while the busy release was on show took longer than 250 ms

  Scenario: a busy release of two months, with many CRs, opens whole, zooms and scrolls with no task over 250 ms
    Given a project named "Timeline Busy Two Months Project" is registered
    And its release holds a busy release of two months with many CRs
    And the viewport is 1440x900
    When I open the workspace with the page's clock at the busy release's day
    Then the page's main thread has been quiet for 500 ms within 30 seconds
    When I start watching the page's main-thread tasks
    And I open the Timeline tab on the busy release through the page's own protocol
    And I open the busy timeline on its whole release through the page's own protocol, timing how long it takes
    And I zoom the busy timeline in to five minutes and back out to the whole release through the page's own protocol
    And I scroll the busy timeline back and on through the page's own protocol
    Then no main-thread task the page ran while the busy release was on show took longer than 250 ms
