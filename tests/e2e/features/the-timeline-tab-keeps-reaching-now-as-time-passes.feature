Feature: the Timeline tab keeps reaching now as time passes, without a poll

  While the Timeline's view reaches now it follows now: as the page's clock
  runs on, the view keeps now in it, and nothing of the timeline is read for
  that alone. A read follows only what the board's change feed says has
  changed; a report is read when it arrives.

  The project, its queue, the page and the board's stream are the real ones.
  The timeline's two reads are answered in the board's own shape from fixed
  records (tests/helpers/timeline-tab-records.ts, with RED's third session
  running now). The page's clock is installed at the records' time and moved
  on by the scenario, never waited for.

  Scenario: an hour passes on the page's clock, the view still reaches now, and nothing of the timeline is read for it
    Given a project named "Timeline Now Project" is registered
    And its release holds a CR whose work runs now
    And the viewport is 1440x900
    When I open the Timeline's address with the page's clock running from the records' time
    Then the timeline's view reaches the page's now
    When an hour passes on the page's clock
    Then the timeline's view still reaches the page's now, and nothing of the timeline was read while the hour passed
