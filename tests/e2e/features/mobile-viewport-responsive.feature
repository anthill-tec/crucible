Feature: CR-CRU-018 §S1/§S2/§S3 — phone-band responsive layout
  BDD layer expression of CR-CRU-018's phone-profile acceptance criteria
  (docs/changes/CR-CRU-018-responsive-mobile.md), governed by
  docs/research/DN-crucible-responsive-model.md (bands, collapse
  persistence, touch-vs-density precedence, the 660px floor's scope).
  Phone band: viewport width ≤ 640px (DN decision 1).

  Runs under the dedicated `chromium-mobile` Playwright project
  (devices["Pixel 7"], playwright.config.ts), matched to THIS file only via
  `testMatch` — never a second pass of the whole suite body. Carries
  `grepInvert: /@empty-db/` per the CR's own ordering note, so
  shell-storyboard.feature's F1 empty-DB precondition (its own
  `chromium-empty-db` project) is never re-run by this project.

  RED phase — expected to fail against current production, which has ZERO
  `@media` rules anywhere in public/styles.css (only the vendor files carry
  any) and no viewport-driven JS branch at all: every assertion below that
  depends on band-specific arrangement (single column, tab wrapping inside
  its own container without a page scrollbar, the project pane rendering as
  a foot strip, a ≥44px touch floor, the ephemeral collapse, the 660px
  floor's absence, roadmap cards, larger coverage heat cells) currently has
  no code path producing it.

  Every project/agent name below is namespaced "MOB …" to stay clear of
  other features sharing the webServer/DB instance. Results are ingested
  with tier "e2e" by the orchestrator's ingest step, not by this suite.

  Scenario: AC1 — home renders single-column with no page-level horizontal scroll at any routed surface, including an open drill-in
    Given a project named "MOB Overflow Project" is registered
    And an online agent "mob-overflow-agent" with message "building" is registered on that project
    And a passing 1-test run is ingested for agent "mob-overflow-runner" on that project
    When I open the home page
    Then the page body does not scroll horizontally
    And the main content region is visible at a usable width
    And the home timeline renders as a single column on the phone profile
    When I open the workspace for that project
    Then the page body does not scroll horizontally
    And the main content region is visible at a usable width
    And the workspace renders as a single column on the phone profile
    When I click the "Runs" workspace tab
    Then the page body does not scroll horizontally
    And the main content region is visible at a usable width
    When I click the event card for "mob-overflow-runner"
    Then the run overlay is visible
    And the page body does not scroll horizontally
    And the main content region is visible at a usable width
    When I click the "← runs" chip
    Then the run overlay and its scrim are gone
    When I click the "Workflow" workspace tab
    Then the page body does not scroll horizontally
    And the main content region is visible at a usable width
    When I click the "Roadmap" workspace tab
    Then the page body does not scroll horizontally
    And the main content region is visible at a usable width

  Scenario: AC2 — the workspace tabs row stays inside its own container, the Project pane renders as a collapsed foot strip that expands to a sheet on tap, and an in-pane drill-in fills the viewport with the back chip visible unscrolled
    Given a project named "MOB Workspace Project" is registered
    And an online agent "mob-ws-agent" with message "building the widget" is registered on that project
    And a passing 1-test run is ingested for agent "mob-ws-runner" on that project
    When I open the workspace for that project
    Then the workspace tabs row does not force the page to scroll horizontally
    And the project band renders as a foot strip stating the project name, the live-agent count, and the health dot
    When I tap the project band foot strip
    Then the project band expands as a sheet over the content
    And the sheet's backdrop is visible
    When I tap the project band sheet's backdrop
    Then the project band collapses back to the foot strip
    When I click the "Runs" workspace tab
    And I click the event card for "mob-ws-runner"
    Then the run overlay is visible
    And the "← runs" chip is visible without scrolling the page
    And the run overlay's bounding box spans at least 95% of the viewport height

  Scenario: AC3/AC4 — every interactive chip/row/card measures at least 44px in one dimension on the phone profile, at every density, and density defaults to comfortable
    Given a project named "MOB Touch Project" is registered
    And an online agent "mob-touch-agent" with message "building" is registered on that project
    And a passing 1-test run is ingested for agent "mob-touch-runner" on that project
    When I open the workspace for that project
    And I click the "Runs" workspace tab
    Then the density toggle reads "comfortable" with no stored preference
    And every sampled interactive control measures at least 44px in some dimension at density "comfortable"
    When I cycle the density toggle to "compact"
    Then every sampled interactive control measures at least 44px in some dimension at density "compact"
    When I cycle the density toggle to "ultra"
    Then every sampled interactive control measures at least 44px in some dimension at density "ultra"

  Scenario: AC5 — a phone-width pane collapse is ephemeral and never writes RAIL_STORAGE_KEY; the user's own stored choice survives the trip
    Given a project named "MOB Ephemeral Project" is registered
    And the desktop rail is expanded and the user has stored that preference
    When I open the workspace for that project
    Then the project band renders as a foot strip stating the project name, the live-agent count, and the health dot
    And the RAIL_STORAGE_KEY preference is still exactly "expanded"
    When the viewport is 1280x800
    Then the project pane renders expanded, matching the user's stored preference

  Scenario: AC6 — the 660px pane-content floor is absent on the phone profile
    Given a project named "MOB Floor Project" is registered
    And 3 filler passing runs are ingested on that project
    When I open the workspace for that project
    And I click the "Runs" workspace tab
    Then the workspace Runs pane's content child does NOT carry the 660px min-width floor

  Scenario: AC8 — the roadmap release-scoped table renders as cards carrying id, status, wave and dependencies, the same fields as the desktop table
    Given a project named "MOB Roadmap Project" is registered
    And a CR queue registering cr "CR-MOB-1" titled "mobile roadmap card fixture" in wave "1" is posted for that project
    When I open the workspace for that project
    And I click the "Roadmap" workspace tab
    Then the roadmap release table renders as cards, not a table, on the phone profile
    And the roadmap card for "CR-MOB-1" shows its id, status, wave and dependencies fields

  # CR-CRU-147 \u00a7S2 (cycle 526, C4) \u2014 the reason bubble on the phone band: no
  # hover exists here, so a TAP on the status badge must open the same
  # tooltip hovering opens at desktop width (roadmap.feature). Reuses AC8's
  # own registration idiom, then voids the CR through the real route exactly
  # as the desktop scenario does.
  Scenario: CR-CRU-147 \u00a7S2 AC3 \u2014 on the phone band, tapping a voided CR's status badge opens the same reason tooltip hovering opens at desktop width
    Given a project named "MOB Dead CR Project" is registered
    And a CR queue registering cr "CR-MOB-VOID" titled "mobile dead cr fixture" in wave "1" is posted for that project
    When I open the workspace for that project
    And I click the "Roadmap" workspace tab
    Then the roadmap release table renders as cards, not a table, on the phone profile
    And the status badge for "CR-MOB-VOID" shows no lifecycle tooltip yet
    When cr "CR-MOB-VOID" is voided with reason "Voided on the phone-band fixture: this reason must open on TAP, with no pointer hover available at all on a touch-only profile."
    Then the roadmap row for "CR-MOB-VOID" shows status "VOID" within 3 seconds
    When I tap the status badge for "CR-MOB-VOID"
    Then its lifecycle tooltip states the reason "this reason must open on TAP"

  # BORN GREEN, deliberately — a regression rail (CR-CRU-018 C5 F3). This
  # scenario PASSED at RED (9efb9ed): replayed by restoring that commit's
  # public/styles.css + public/app.js and running it alone on chromium-mobile.
  # It is NOT proof of new CR-CRU-018 behaviour. The pre-existing mechanism
  # satisfies it at phone width: the CR-CRU-016 §S1 app frame (body
  # `height: 100%; overflow: hidden`, the flex-column #app, and `.app-main`
  # `min-height: 0; overflow: hidden`) keeps the document at the viewport
  # height, while the CR-CRU-029 §S1 pane-scroll box (`.app-pane-content`,
  # flex-filled with `min-height: 0` and `overflow: auto` on both axes;
  # CR-CRU-034 §S1 adds `position: relative`) owns the overflow. It guards
  # §S3 ("scroll stays contained") at phone width against a later
  # regression.
  Scenario: AC10 — compile diagnostics scroll inside their own container with the page unscrolled
    Given a project named "MOB Compile Project" is registered
    And a rustc compile error report with 40 diagnostics is ingested for agent "mob-compile-agent"
    When I open the workspace for that project
    And I click the "Compile" workspace tab
    Then the page body does not scroll horizontally
    And the compile diagnostics container is the element that scrolls, not the page

  Scenario: AC10 — the coverage/regression run detail's heat-strip cells render larger on the phone profile than at desktop width for the SAME leaf count
    Given a project named "MOB Heatcell Project" is registered
    And a 60-leaf regression run is ingested for agent "mob-heatcell-agent"
    When I open the workspace for that project
    And I click the "Runs" workspace tab
    And I click the event card for "mob-heatcell-agent"
    Then the run overlay is visible
    And the heat-strip is visible with exactly 60 heat cells
    And the heat-strip cell size on the phone profile is larger than the same run's heat-strip cell size at desktop width

  # CR-CRU-022 \u00a7S5 (last AC) + DN-crucible-analytics.md \u00a710 "Phone" decision
  # \u2014 reusing THIS two-engine harness (CR-CRU-018) rather than building a new
  # one, per CR-CRU-022's own gap-analysis coupling note and its \u00a7S5 AC block's
  # last bullet. RED phase, re-confirmed in this pass: `grep -a` over `public/`
  # for `roadmap-progress` / `analytics-pane` / `burndown-chart` returns ZERO
  # hits (same baseline tests/integration/cr022-analytics-ui.test.ts's header records), so
  # every assertion below currently has no code path producing it \u2014 the
  # release band, the pane and its chart do not exist at any viewport yet, let
  # alone a phone-specific collapse of them.
  Scenario: CR-CRU-022 AC \u2014 at the phone band the release band collapses to one \u226544px line, velocity rides the Project band's foot strip, and the analytics pane's chart scrolls inside its own container with the page unscrolled
    Given a project named "MOB Analytics Project" is registered
    And an online agent "mob-analytics-agent" with message "building" is registered on that project
    And a CR queue registering cr "CR-MOB-ANALYTICS" titled "phone analytics band fixture" in wave "1" is posted for that project
    When I open the workspace for that project
    And I click the "Roadmap" workspace tab
    Then the roadmap release band renders as one tap target measuring at least 44px on the phone profile
    And velocity appears on the project band foot strip
    When I tap the roadmap release band
    Then the page body does not scroll horizontally
    And the analytics pane's chart scrolls inside its own container, not the page

  # CR-CRU-146 (VERIFY F1) — DN-crucible-responsive-model.md decision 11
  # ("cycle rows go full-width and the row is the toggle") is PER BAND, so the
  # hit-area proof cycle-run-navigation.feature makes at desktop width is made
  # here at the phone band too, under every phone project (chromium-mobile,
  # webkit-iphone) with a real touch tap. The tapped point is the line's widest
  # gap, proven by elementFromPoint to resolve to the line itself, outside
  # every child, before each tap.
  Scenario: CR-CRU-146 — at the phone band a history cycle line spans at least 90% of its row, and a tap on its own empty space opens its linked runs and a second tap closes them
    Given a project named "MOB Cycle Line Project" is registered
    And an orchestrator "mob-orch-146" is registered on that project
    And a release "0.173.637" is proposed for that project
    And a cycle plan is filed for cr "CR-MOB-146" with a cycle labelled "c1 phone line"
    And cycle 1 of that plan is activated
    And a fail(2/5) run linked to that cycle is ingested for agent "mob-cycleline-red"
    And a pass(5/5) run linked to that cycle is ingested for agent "mob-cycleline-green"
    And cycle 1 of that plan is marked done
    And the plan is closed with merge commit "mob00146"
    When I open the workspace for that project
    And I click the "Workflow" workspace tab
    And I select the "History" sub-tab
    And I expand the cr group for "CR-MOB-146"
    Then the history cycle line for that cycle measures at least 90% of its row's width
    And tapping the history cycle line for that cycle in its empty space opens then closes its linked runs

  # CR-CRU-164 \u00a7S2 \u2014 the verified-runs chip is part of the band's phone-band
  # collapse: the one-line band has no room for it (CR-CRU-022 \u00a7S5's own
  # ≥44px one-line rule), so it rides the analytics pane instead, the same
  # relocation pattern CR-CRU-022's own phone scenario already established
  # for velocity (the Project band's foot strip) \u2014 here the destination is
  # the pane the band's own tap already opens.
  Scenario: CR-CRU-164 \u00a7S2 \u2014 on the phone band the verified-runs chip does not render in the one-line release band but does render in the analytics pane
    Given a project named "MOB Verify Chip Project" is registered
    And an online agent "mob-verify-chip-agent" with message "building" is registered on that project
    And a CR queue registering cr "CR-MOB-VCHIP" titled "mobile verified chip fixture" in wave "1" is posted for that project
    And 2 passing runs are filed under that release
    When I open the workspace for that project
    And I click the "Roadmap" workspace tab
    Then the roadmap release band does not show the verified-runs chip
    When I tap the roadmap release band
    Then the analytics pane shows the verified-runs chip reading "verified · 2 runs ↗"

  # The phone band's history cycle line keeps every tap. Its `→ Runs` pill is
  # not on the line here — WebKit, like Safari under a real finger, moves a
  # tap's click onto a clickable node near the touch, so a pill beside a
  # narrow gap steals the tap — and `→ Runs` instead ends the expanded runs as
  # a row of its own. The label is long enough to wrap under the phone width,
  # which is when the line's empty space narrows to thin gaps; the scenario
  # fails if it does not wrap. Every gap wider than 0 px, the label and the
  # timer are each tapped open and tapped closed, each point proven by
  # elementFromPoint before its tap.
  Scenario: at the phone band a history cycle line whose label wraps carries no → Runs, and a tap in each of its gaps, on its label and on its timer opens its runs on Workflow and a second tap closes them
    Given a project named "MOB Line Taps Project" is registered
    And an orchestrator "mob-orch-taps" is registered on that project
    And a release "0.173.637" is proposed for that project
    And a cycle plan is filed for cr "MOB-TAPS" with a cycle labelled "c1 a phone history cycle line whose label is long enough to wrap onto a second line"
    And cycle 1 of that plan is activated
    And a fail(2/5) run linked to that cycle is ingested for agent "mob-taps-red"
    And a pass(5/5) run linked to that cycle is ingested for agent "mob-taps-green"
    And cycle 1 of that plan is marked done
    And the plan is closed with merge commit "mobtaps1"
    When I open the workspace for that project
    And I click the "Workflow" workspace tab
    And I select the "History" sub-tab
    And I expand the cr group for "MOB-TAPS"
    Then the history cycle line for that cycle wraps its label onto more than one line
    And the closed history cycle line for that cycle shows no → Runs
    And tapping the history cycle line for that cycle in each of its gaps, on its label and on its timer opens its runs on Workflow and a second tap closes them

  # The `→ Runs` row that ends a phone history line's expanded runs is a
  # full-width touch target, and it navigates as the pill does: to the Runs
  # tab, with the cycle's declared boundary scrolled into view and blinking.
  # The filler runs sit above the boundary in the newest-first feed, so the
  # boundary is in view only because the tap scrolled it there.
  Scenario: at the phone band a history cycle line's expanded runs end with a → Runs row at least 44px tall and their full width, and a tap on it shows the Runs tab with the boundary in view
    Given a project named "MOB Runs Row Project" is registered
    And an orchestrator "mob-orch-row" is registered on that project
    And a release "0.173.637" is proposed for that project
    And a cycle plan is filed for cr "MOB-ROW" with a cycle labelled "c1 phone row"
    And cycle 1 of that plan is activated
    And a fail(2/5) run linked to that cycle is ingested for agent "mob-row-red"
    And a pass(5/5) run linked to that cycle is ingested for agent "mob-row-green"
    And cycle 1 of that plan is marked done
    And the plan is closed with merge commit "mobrow01"
    And 20 filler passing runs are ingested on that project
    When I open the workspace for that project
    And I click the "Workflow" workspace tab
    And I select the "History" sub-tab
    And I expand the cr group for "MOB-ROW"
    Then the closed history cycle line for that cycle shows no → Runs
    When I tap the label of the history cycle line for that cycle
    Then the expanded runs for that cycle end with the → Runs row
    And the → Runs row for that cycle measures at least 44px tall and the expanded runs' full width
    When I tap the → Runs row for that cycle
    Then the "Runs" tab is selected
    And the declared marker for that cycle sits inside the viewport and blinks

  # The `→ Runs` pill is a touch target on touch media. At the phone band it
  # stays on Now's cycle line (only History's line gives it up for the
  # expanded runs' row), so on this coarse-pointer profile Now's pill must
  # be at least 44px tall. The page is first proven to match
  # `(pointer: coarse)`, so the floor is measured where it applies.
  Scenario: at the phone band on a coarse pointer Now's active cycle line carries a → Runs pill that is at least 44px tall
    Given a project named "MOB Now Pill Project" is registered
    And an orchestrator "mob-orch-nowpill" is registered on that project
    And a release "0.173.637" is proposed for that project
    And a cycle plan is filed for cr "MOB-NOWPILL" with a cycle labelled "c1 now pill"
    And cycle 1 of that plan is activated
    When I open the workspace for that project
    And I click the "Workflow" workspace tab
    And I select the "Now" sub-tab
    Then the page matches the coarse-pointer media query
    And Now's → Runs pill for that cycle is at least 44px tall

  # The touch floor must not cost the pill its shape: on this coarse-pointer
  # profile Now's pill is at least 44px tall with horizontal padding on each
  # side of at least half that height, so it still reads as a pill. The page
  # is first proven to match
  # `(pointer: coarse)`, so the shape is measured where the floor applies.
  Scenario: at the phone band on a coarse pointer Now's active cycle line carries a → Runs pill that is at least 44px tall with horizontal padding on each side of at least half that height
    Given a project named "MOB Now Pill Shape Project" is registered
    And an orchestrator "mob-orch-nowshape" is registered on that project
    And a release "0.173.637" is proposed for that project
    And a cycle plan is filed for cr "MOB-NOWSHAPE" with a cycle labelled "c1 now pill shape"
    And cycle 1 of that plan is activated
    When I open the workspace for that project
    And I click the "Workflow" workspace tab
    And I select the "Now" sub-tab
    Then the page matches the coarse-pointer media query
    And Now's → Runs pill for that cycle is at least 44px tall with horizontal padding on each side of at least half that height


  # CR-CRU-223 — an open run with a live state on the phone band. The run is
  # real (POST /api/v2/runs/start); only its two live reads are stubbed
  # (run-live-mock.ts), because the live state is filled by CR-CRU-200. At
  # 390px the card keeps its failure count and timer in view and truncates its
  # file on the one line it shares with the count, ends that line with F25's
  # `› open` hint after the timer without pushing either out of the card, the
  # card keeps the 44px touch floor, and the live drill-in fills the viewport.
  Scenario: CR-CRU-223 — at the phone band a running card with a live state keeps its failure count and timer in view, truncates its file, and opens a live drill-in that fills the viewport
    Given a project named "MOB Live Run Project" is registered
    And an online agent "mob-live-runner" with message "streaming run" is registered on that project
    And a run is started for agent "mob-live-runner" on that project
    And the board holds a live state for that run: 412 of 1280 finished in "tests/integration/relay/a_rather_long_directory_name/test_relay_acknowledges_every_batch.py" with 3 failures
    And the viewport is 390x844
    When I open the workspace for that project
    And I click the "Runs" workspace tab
    Then a running card for "mob-live-runner" becomes visible within 2 seconds
    And that running card's open hint "› open" follows its timer on the same line, inside the card
    And that running card's failure count and timer stay inside the card
    And that running card's file truncates on one line beside its count
    And that running card is at least 44px tall
    And the page body does not scroll horizontally
    When I open that running card's live drill-in
    Then the URL is the live drill-in of that run in the workspace
    And the run overlay is visible
    And the live drill-in's header reads "live · 412/1280 · 409 ✓ 3 ✗"
    And the live drill-in lists the failures "test_acks_each_batch", "test_close_sends_the_rest" and "test_run_end_totals" in order
    And the run overlay's bounding box spans at least 95% of the viewport height
    And the page body does not scroll horizontally

  Scenario: at the phone band a coverage file row draws its functions beneath the file's name, and the coverage file table stays inside its pane
    Given a project named "MOB Coverage Files Project" is registered
    And a green run whose coverage report names one very long file and two short ones is ingested for agent "mob-cov-files-agent"
    When I open the workspace for that project
    And I click the "Coverage" workspace tab
    Then the coverage file table lists 3 files
    And every coverage file row draws its functions figure beneath its file's name
    And the coverage file table is no wider than its pane
    And the page body does not scroll horizontally

  Scenario: at the phone band on touch a long coverage file name is drawn whole, without the directory its files share, wrapped after a slash
    Given a project named "MOB Coverage Names Project" is registered
    And a green run whose coverage report names one very long file and two short ones is ingested for agent "mob-cov-names-agent"
    When I open the workspace for that project
    And I click the "Coverage" workspace tab
    Then the coverage file table lists 3 files
    And the long coverage file name is drawn whole, without the directory its files share
    And the long coverage file name is wrapped over more than one line, breaking only after a "/"
    And the long coverage file's row carries its whole name as its title

  Scenario: at the phone band on touch a run page's coverage file line and its show all control are at least 44px tall
    Given a project named "MOB Coverage Fold Project" is registered
    And a green run whose coverage report names 60 files is ingested for agent "mob-cov-fold-agent"
    When I open the run overlay directly at its cold URL under the workspace
    Then the run overlay is visible
    And the run's coverage line is at least 44px tall
    When I tap the run's coverage line
    Then the coverage file table lists 50 files
    And the coverage file table's show all control is at least 44px tall
    And the coverage file table is no wider than its pane
