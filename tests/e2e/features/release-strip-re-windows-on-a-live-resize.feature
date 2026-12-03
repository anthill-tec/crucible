Feature: the release strip re-windows on a live resize after the Roadmap tab opens
  Zone 1's release strip shows as many whole gates as its MEASURED track
  holds, and states the window it measured as `data-window-size`. Opening the
  Roadmap tab builds the roadmap panel twice in one render flush, and only one
  of the two copies is attached to the page. The strip that is on screen must
  keep its measurer, so a later window resize re-windows it without a reload.

  happy-dom lays nothing out, so only a real engine proves the measurement.

  Background:
    Given a project named "Strip Resize" is registered
    And an orchestrator "strip-resize-orch" is registered on that project
    And a release "0.2.0" is proposed for that project

  Scenario: after the Roadmap tab is opened, narrowing the window narrows the strip's window without a reload
    Given the viewport is 1600x900
    When I open the workspace for that project
    And I click the "Roadmap" workspace tab
    Then the release strip has measured its window within 5 seconds
    When the viewport is 1100x900
    Then the release strip re-measures a smaller window within 5 seconds, without a reload
