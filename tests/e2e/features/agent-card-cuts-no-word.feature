Feature: An agent's card cuts no word, at the Project pane's narrowest and widest

  An agent's card with a session reads, from the top: the name and when its
  agent was last heard; its state, role, cycle or CR, model and time so far;
  a line of its own while a run is going; and its spend, with the ▾ that
  opens it. On the card a word is whole or is not there: the model gives way
  first, then the time so far, and the state, role and cycle or CR always
  stay. A name too long for its line goes on to the next at a hyphen, and is
  broken elsewhere only where a part of it between hyphens is wider than the
  line. When it was last heard may drop its "heard" where the longer form has
  no room. Nothing on a card is laid over anything else, and nothing is drawn
  outside it.

  Design: storyboard F27, its part "The card says what is unknown, and cuts
  no word", which draws the cards at 360 and 246 px. The Project pane has no
  resizer: its width follows the screen. The desktop band's narrowest screen,
  1025 px, gives the narrowest pane; a 1440 px screen gives the pane of the
  drawing's widest card. Each is checked in the board's three densities, and
  with two fonts: this machine's, and DejaVu Sans Mono in the mono font's
  place, the font CI draws with. The tablet and phone bands are not drawn
  here.

  Everything here is the real board: the agents register, their sessions
  start and the run streams through the board's own routes. The silent
  agents are made silent by their project's own liveness thresholds, and the
  page's clock is set later so their silence reads in hours.

  Scenario Outline: at <width> px in <density> density with <font>, cards at work cut no word
    Given a project named "No Word Cut At Work <width> <density> <font>" is registered
    And these agents are registered on that project:
      | agent                                    | role         |
      | vidushi-CRU                              | ORCHESTRATOR |
      | chore-20261222-tmp-git-RED               | report       |
      | CR-ACMEROCKETS-412-2207-VERIFY-reviewers | report       |
      | ACMEROCKETPOWEREDROLLERSKATESVERIFYAGENT | report       |
    And these agents have started live sessions:
      | agent                                    | role         | work          | model                                    | started    | spend     |
      | vidushi-CRU                              | ORCHESTRATOR | CR CR-ACME-342 | gpt-6-sol-ultralongcontextpreview-202712 | 9h 59m ago | over cap  |
      | chore-20261222-tmp-git-RED               | RED          | cycle 1327    | claude-opus-5-6                          | 9h 59m ago | under cap |
      | CR-ACMEROCKETS-412-2207-VERIFY-reviewers | VERIFY       | cycle 1327    | gpt-6-sol-ultralongcontextpreview-202712 | now        | over cap  |
      | ACMEROCKETPOWEREDROLLERSKATESVERIFYAGENT | GREEN        | CR CR-ACME-342 | claude-opus-5-6                          | now        | unknown   |
    And a run is started for agent "chore-20261222-tmp-git-RED" on that project
    And that run's first stream batch lands for agent "chore-20261222-tmp-git-RED" with 212 of 415 tests done, the last in the long file
    And the board's row density is "<density>"
    And the page draws its mono font with "<font>"
    And the viewport is <width>x900
    When I open the workspace for that project
    Then the board is drawn at density "<density>"
    And the cards are drawn with "<font>"
    And the cards of these agents show their sessions:
      | vidushi-CRU                              |
      | chore-20261222-tmp-git-RED               |
      | CR-ACMEROCKETS-412-2207-VERIFY-reviewers |
      | ACMEROCKETPOWEREDROLLERSKATESVERIFYAGENT |
    And the card of "chore-20261222-tmp-git-RED" shows its run at 212 of 415 tests within 6 seconds
    And no card cuts a word, lays one over another, or draws anything outside itself
    And each card draws its whole name, going on to its next line only at a hyphen
    And each card draws its state, role and cycle or CR whole, and gives its model way before its time
    And the project pane has no horizontal overflow
    And the card of "chore-20261222-tmp-git-RED" reads its run as "running 212 of 415" within 6 seconds
    And the card of "vidushi-CRU" says it was heard "heard just now"

    Examples:
      | width | density     | font                    |
      | 1025  | comfortable | this machine's font     |
      | 1025  | compact     | this machine's font     |
      | 1025  | ultra       | this machine's font     |
      | 1440  | comfortable | this machine's font     |
      | 1440  | compact     | this machine's font     |
      | 1440  | ultra       | this machine's font     |
      | 1025  | comfortable | DejaVu Sans Mono        |
      | 1025  | compact     | DejaVu Sans Mono        |
      | 1025  | ultra       | DejaVu Sans Mono        |
      | 1440  | comfortable | DejaVu Sans Mono        |
      | 1440  | compact     | DejaVu Sans Mono        |
      | 1440  | ultra       | DejaVu Sans Mono        |

  Scenario Outline: at <width> px in <density> density with <font>, a quiet orchestrator and a lost worker cut no word
    Given a project named "No Word Cut Silent <width> <density> <font>" is registered
    And that project's agents go quiet after 1 second and are lost after 2
    And these agents are registered on that project:
      | agent                                    | role         |
      | vidushi-CRU                              | ORCHESTRATOR |
      | CR-ACMEROCKETS-412-2207-VERIFY-reviewers | report       |
    And these agents have started live sessions:
      | agent                                    | role         | work          | model                                    | started | spend     |
      | vidushi-CRU                              | ORCHESTRATOR | CR CR-ACME-342 | claude-opus-5-6                          | now     | over cap  |
      | CR-ACMEROCKETS-412-2207-VERIFY-reviewers | RED          | cycle 1327    | gpt-6-sol-ultralongcontextpreview-202712 | now     | under cap |
    And the board reads "vidushi-CRU" as stale and "CR-ACMEROCKETS-412-2207-VERIFY-reviewers" as tombstoned within 10 seconds
    And the board's row density is "<density>"
    And the page draws its mono font with "<font>"
    And the page's clock reads 9 hours and 59 minutes later than the board's
    And the viewport is <width>x900
    When I open the workspace for that project
    Then the board is drawn at density "<density>"
    And the cards are drawn with "<font>"
    And the cards of these agents show their sessions:
      | vidushi-CRU                              |
      | CR-ACMEROCKETS-412-2207-VERIFY-reviewers |
    And no card cuts a word, lays one over another, or draws anything outside itself
    And each card draws its whole name, going on to its next line only at a hyphen
    And each card draws its state, role and cycle or CR whole, and gives its model way before its time
    And the project pane has no horizontal overflow
    And the card of "vidushi-CRU" says it was heard in words starting "quiet for "
    And the card of "CR-ACMEROCKETS-412-2207-VERIFY-reviewers" says it was heard in words starting "not heard for "

    Examples:
      | width | density     | font                    |
      | 1025  | comfortable | this machine's font     |
      | 1025  | compact     | this machine's font     |
      | 1025  | ultra       | this machine's font     |
      | 1440  | comfortable | this machine's font     |
      | 1440  | compact     | this machine's font     |
      | 1440  | ultra       | this machine's font     |
      | 1025  | comfortable | DejaVu Sans Mono        |
      | 1025  | compact     | DejaVu Sans Mono        |
      | 1025  | ultra       | DejaVu Sans Mono        |
      | 1440  | comfortable | DejaVu Sans Mono        |
      | 1440  | compact     | DejaVu Sans Mono        |
      | 1440  | ultra       | DejaVu Sans Mono        |
