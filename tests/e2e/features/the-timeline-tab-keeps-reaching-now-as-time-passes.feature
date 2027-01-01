Feature: the Timeline tab keeps reaching now as time passes, without a poll

  While the Timeline's view reaches now it follows now: as the page's clock
  runs on, the view keeps now in it, and nothing of the timeline is read for
  that alone. A read follows only what the board's change feed says has
  changed; a report is read when it arrives.

  Fitted to a scope whose work runs now, the view is fitted anew as the clock
  runs on, and the lanes drawn again: a mark that has the focus, however it
  took it, keeps it, with its own card, and the lanes stay scrolled where the
  reader left them. It holds with this machine's mono font and with DejaVu
  Sans Mono, CI's.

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

  Scenario Outline: with <font>, a mark clicked on the lowest lane, the lanes scrolled down to it, keeps the focus and its card as the fitted view follows now, and the lanes stay where they were scrolled
    Given a project named "Timeline Now Focus <run> Project" is registered
    And the page draws its mono font with "<font>"
    And its release holds a CR whose work runs now
    And the viewport is 1280x560
    When I open the Timeline's address with the page's clock running from the records' time
    Then the timeline's view reaches the page's now
    When I scroll the lanes down to the lowest lane with a session and click that session
    And I move the pointer off the chart, the session's card standing by its focus
    And a minute passes on the page's clock
    Then the view was fitted anew, and the session clicked still has the focus and its own card, the lanes scrolled where they were

    Examples:
      | run | font                |
      | 1   | this machine's font |
      | 2   | DejaVu Sans Mono    |
