Feature: a wave box deals every track's head within the room its viewport gives it
  Zone 2's wave box draws as many CRs as its MEASURED room holds, dealt
  evenly across its lanes. The room is a CSS-owned share of the viewport's
  height, realised on a hidden probe; the row, lane and pointer pitches are
  realised on probes beside it. happy-dom lays nothing out, so every probe
  measures 0 there: only a real engine proves the measurement itself, which is
  what this feature is for.

  The wave below is the production case: four tracks, queued so that ALL of
  track-1's CRs come first. A deal in queue order would fill the box with
  track-1 alone; the even deal draws every track's head of queue first, then
  deals round-robin while the box still fits its room, and the single
  `+N more` pointer states the scheduled rest.

  Every number asserted is read from the engine — the box's published
  `data-room-height`, `data-row-pitch` and `data-row-budget`, the probes' and
  the box's own rendered sizes, and the lanes' computed gaps — never restated
  from the stylesheet.

  Background:
    Given a project named "Wave Room" is registered
    And an orchestrator "wave-room-orch" is registered on that project
    And a release "0.2.0" is proposed for that project
    And wave "5" of release "0.2.0" queues these pending CRs, track by track, with track-1's first:
      | track   | crs                    |
      | track-1 | T1-A, T1-B, T1-C, T1-D |
      | track-2 | T2-A, T2-B, T2-C, T2-D |
      | track-3 | T3-A, T3-B, T3-C, T3-D |
      | track-4 | T4-A, T4-B, T4-C, T4-D |

  Scenario: in a room that holds fewer rows than the wave's scheduled members, every lane draws its own track's head of queue and the pointer states the rest
    Given the viewport is 1280x700
    When I open the workspace for that project
    And I click the "Roadmap" workspace tab
    Then the wave box for wave "5" has dealt its measured room within 5 seconds
    And the wave box draws fewer rows than the wave's scheduled members
    And every lane of the wave box draws its own track's head of queue first, then only its own track's CRs in queue order
    And the wave box's single pointer states the scheduled members it did not draw

  Scenario: a taller viewport deals more rows and the pointer counts fewer; a shorter one deals fewer and the pointer counts more
    Given the viewport is 1280x900
    When I open the workspace for that project
    And I click the "Roadmap" workspace tab
    Then the wave box for wave "5" has dealt its measured room within 5 seconds
    And the wave box's room and rows are noted
    When the viewport is 1280x1200
    Then the wave box re-deals a larger room with more rows and a smaller pointer count within 5 seconds
    And every lane of the wave box draws its own track's head of queue first, then only its own track's CRs in queue order
    When the viewport is 1280x700
    Then the wave box re-deals a smaller room with fewer rows and a larger pointer count within 5 seconds
    And every lane of the wave box draws its own track's head of queue first, then only its own track's CRs in queue order

  Scenario Outline: at a <height>px-tall viewport, a wave box drawing its pointer fits its room and has no room left for one more row
    Given the viewport is 1280x<height>
    When I open the workspace for that project
    And I click the "Roadmap" workspace tab
    Then the wave box for wave "5" has dealt its measured room within 5 seconds
    And the wave box's single pointer states the scheduled members it did not draw
    And the wave box's rendered height fits its room, and one more row would not

    Examples:
      | height |
      | 700    |
      | 900    |
      | 1200   |
