Feature: The page's utility styles are a static stylesheet

  The dashboard's utility styles (Tailwind's theme variables, its base reset
  and the two utilities the Roadmap's terminal markers carry) are served as a
  static, vendored stylesheet rather than generated in the page by a runtime.
  The page loads no script that writes a stylesheet, links the static one
  after its own `/styles.css`, and no stylesheet in the document changes while
  a run opens, streams and closes, or when the Roadmap first renders. Every
  view still looks as it did: the computed styles of a named set of elements
  equal a baseline recorded in this browser while the runtime still loaded
  (tests/fixtures/page-computed-styles-baseline.json, which names each
  element's selector, the properties compared, and the viewport, theme and
  density it was taken at).

  The page links no daisyUI stylesheet, and asks the board for none: it used
  none of daisyUI's classes, and what it took from daisyUI (the root's text
  colour, and the scrollbar's colour, which follows each box's own text
  colour) is the page's own. Every stylesheet it links is served and loads.
  So the baseline also holds, for the desktop, tablet and phone bands, the
  root, the boxes that scroll, and an element of the home page, of every
  workspace tab, of the analytics and of a run's drill-in, each with its
  scrollbar's colour, recorded while daisyUI still loaded (the baseline's
  `bands` say at what viewport, theme and density each band was taken).

  Everything here is the real board: runs are ingested through the parsed
  runs route, the run opens through the run-start route, streams through the
  stream route and closes through the runs route, and the Roadmap's release
  and CR are put on the board through the release-proposal and queue routes.

  Scenario: The page loads no stylesheet-generating script and links the static utility stylesheet after its own
    Given a project named "SSL Static Styles Links Project" is registered
    When I open the home page
    Then the page loads no Tailwind runtime script
    And the page links the static Tailwind stylesheet after "/styles.css"

  Scenario: The page links no daisyUI stylesheet, asks the board for none, and every stylesheet it links loads
    Given a project named "SSD No DaisyUI Project" is registered
    When I open the home page
    Then a projects-row badge for "SSD No DaisyUI Project" is visible
    And the page links no daisyUI stylesheet and has asked the board for none
    And every stylesheet the page links is served as CSS and loads its rules

  Scenario: No stylesheet in the document changes while a run opens, streams and closes on the Runs tab
    Given a project named "SSR Static Styles Run Project" is registered
    And a passing 1-test run is ingested for agent "ssr-history" on that project
    And an online agent "ssr-streamer" with message "between runs" is registered on that project
    And agent "ssr-streamer" is the run's streaming agent
    When I open the workspace for that project
    And I click the "Runs" workspace tab
    Then the Runs timeline shows 1 settled run cards within 10 seconds
    When I start watching the document's stylesheets
    And a run is started for agent "ssr-streamer" on that project
    Then the running card for "ssr-streamer" is on the Runs tab within 10 seconds
    When the run streams batch 1 of its five-batch stream through the stream route
    Then the running card for "ssr-streamer" reads "1/5" in "src/batch-1.test.ts" within 10 seconds
    When the run streams batch 2 of its five-batch stream through the stream route
    Then the running card for "ssr-streamer" reads "2/5" in "src/batch-2.test.ts" within 10 seconds
    When the run streams batch 3 of its five-batch stream through the stream route
    Then the running card for "ssr-streamer" reads "3/5" in "src/batch-3.test.ts" within 10 seconds
    When the run streams batch 4 of its five-batch stream through the stream route
    Then the running card for "ssr-streamer" reads "4/5" in "src/batch-4.test.ts" within 10 seconds
    When the run streams batch 5 of its five-batch stream through the stream route
    Then the running card for "ssr-streamer" reads "5/5" in "src/batch-5.test.ts" within 10 seconds
    When the run is closed through POST /api/v2/runs naming the crucible-events codec
    Then the closed run's card heads the Runs timeline of 2 settled run cards and no running card is left within 10 seconds
    And no stylesheet in the document changed while I watched

  Scenario: No stylesheet in the document changes when the Roadmap view first renders
    Given a project named "SSM Static Styles Roadmap Project" is registered
    And an online agent "ssm-roadmap" with message "roadmap runner" is registered on that project
    And a CR queue registering cr "CR-SSM-100" titled "Static styles roadmap" in wave "1" is posted for that project
    When I open the home page
    Then a projects-row badge for "SSM Static Styles Roadmap Project" is visible
    And the page's main thread has been quiet for 500 ms within 10 seconds
    And the page has drawn no Roadmap terminal yet
    When I start watching the document's stylesheets
    And I click the projects-row badge for "SSM Static Styles Roadmap Project"
    Then the "Roadmap" workspace tab is active
    And the roadmap row for "CR-SSM-100" shows status "PENDING" within 5 seconds
    And the Roadmap's start and end terminals are drawn within 5 seconds
    And no stylesheet in the document changed while I watched

  Scenario: The named elements keep the computed styles recorded under the runtime
    Given the viewport is 1280x800
    And a project named "SSB Static Styles Baseline Project" is registered
    And a passing 1-test run is ingested for agent "ssb-history" on that project
    And an online agent "ssb-streamer" with message "between runs" is registered on that project
    And agent "ssb-streamer" is the run's streaming agent
    And a CR queue registering cr "CR-SSB-100" titled "Static styles baseline" in wave "1" is posted for that project
    When I open the home page
    Then the board is drawn at the baseline's viewport, theme and density
    And the baseline's "home timeline card" keeps its recorded computed styles
    And the baseline's "home filter pulldown" keeps its recorded computed styles
    When I click the manage chip
    Then the projects manager is visible
    And the baseline's "manager drawer" keeps its recorded computed styles
    And the baseline's "manager form control" keeps its recorded computed styles
    When I open the workspace for that project
    And I click the "Runs" workspace tab
    And a run is started for agent "ssb-streamer" on that project
    And the run streams batch 1 of its five-batch stream through the stream route
    Then the running card for "ssb-streamer" reads "1/5" in "src/batch-1.test.ts" within 10 seconds
    And the project pane's agent row for "ssb-streamer" reads "running 1/5 · src/batch-1.test.ts" within 10 seconds
    And the baseline's "runs timeline card" keeps its recorded computed styles
    And the baseline's "running card" keeps its recorded computed styles
    And the baseline's "agent card" keeps its recorded computed styles
    When I click the event card for "ssb-history"
    Then the run overlay is visible
    And the baseline's "run detail header" keeps its recorded computed styles
    And the baseline's "run detail back button" keeps its recorded computed styles
    When I click the "← runs" chip
    And I click the "Roadmap" workspace tab
    Then the roadmap row for "CR-SSB-100" shows status "PENDING" within 5 seconds
    And the Roadmap's start and end terminals are drawn within 5 seconds
    And the baseline's "roadmap start terminal" keeps its recorded computed styles
    And the baseline's "roadmap end terminal" keeps its recorded computed styles
    And the baseline recording is complete

  Scenario: On the desktop band the root, the home page, the Workflow, Roadmap and Timeline tabs and the analytics keep the computed styles recorded under daisyUI
    Given the viewport is 1280x800
    And a frontend project named "SSW Desktop Work Styles Project" is registered
    And 24 filler passing runs are ingested on that project
    And an orchestrator "ssw-desktop-orch" is registered on that project
    And a release "0.9.0" is proposed for that project
    And 32 closed CR plans are filed and merged under wave "1" for a long History
    And a cycle plan is filed for cr "CR-SSW-101" with 40 cycles
    And a CR queue registering cr "CR-SSW-100" titled "Desktop work styles" in wave "1" is posted for that project
    When I open the home page
    Then the board is drawn at the baseline's "desktop" band
    And the baseline's "desktop root" keeps its recorded computed styles
    And the baseline's "desktop home feed" is a box that scrolls
    And the baseline's "desktop home feed" keeps its recorded computed styles
    When I open the workspace for that project
    And I click the "Workflow" workspace tab
    Then the baseline's "desktop workflow history" is a box that scrolls
    And the baseline's "desktop workflow history" keeps its recorded computed styles
    And the baseline's "desktop project pane" is a box that scrolls
    And the baseline's "desktop project pane" keeps its recorded computed styles
    When I click the "Roadmap" workspace tab
    Then the roadmap row for "CR-SSW-100" shows status "PENDING" within 5 seconds
    And the baseline's "desktop roadmap pane" keeps its recorded computed styles
    When I tap the roadmap release band
    Then the baseline's "desktop analytics pane" keeps its recorded computed styles
    When I click the "Timeline" workspace tab
    Then the baseline's "desktop timeline box" keeps its recorded computed styles
    And the baseline recording is complete

  Scenario: On the desktop band the Runs, Coverage, Compile and BDD tabs and a run's drill-in keep the computed styles recorded under daisyUI
    Given the viewport is 1280x800
    And a frontend project named "SST Desktop Test Styles Project" is registered
    And 24 filler passing runs are ingested on that project
    And a compile report whose first error carries a 120-character message is ingested for agent "sst-desktop-compile"
    And a playwright BDD run is ingested for agent "sst-desktop-bdd" on that project
    And a green run whose coverage report names one very long file and two short ones is ingested for agent "sst-desktop-coverage"
    When I open the workspace for that project
    And I click the "Runs" workspace tab
    Then the board is drawn at the baseline's "desktop" band
    And the baseline's "desktop runs pane" is a box that scrolls
    And the baseline's "desktop runs pane" keeps its recorded computed styles
    When I click the "Coverage" workspace tab
    Then the baseline's "desktop coverage files" keeps its recorded computed styles
    When I click the "Compile" workspace tab
    Then the baseline's "desktop compile group" keeps its recorded computed styles
    When I click the "BDD" workspace tab
    Then the baseline's "desktop bdd index" keeps its recorded computed styles
    When I open the run overlay directly at its cold URL under the workspace
    Then the run overlay is visible
    And the baseline's "desktop run detail header" keeps its recorded computed styles
    And the baseline recording is complete

  Scenario: On the tablet band the root, the home page, the Workflow and Roadmap tabs and the analytics keep the computed styles recorded under daisyUI
    Given the viewport is 820x1180
    And a frontend project named "SSW Tablet Work Styles Project" is registered
    And 24 filler passing runs are ingested on that project
    And an orchestrator "ssw-tablet-orch" is registered on that project
    And a release "0.9.0" is proposed for that project
    And 32 closed CR plans are filed and merged under wave "1" for a long History
    And a CR queue registering cr "CR-SSW-200" titled "Tablet work styles" in wave "1" is posted for that project
    When I open the home page
    Then the board is drawn at the baseline's "tablet" band
    And the baseline's "tablet root" keeps its recorded computed styles
    And the baseline's "tablet home feed" is a box that scrolls
    And the baseline's "tablet home feed" keeps its recorded computed styles
    When I open the workspace for that project
    And I click the "Workflow" workspace tab
    Then the baseline's "tablet workflow history" is a box that scrolls
    And the baseline's "tablet workflow history" keeps its recorded computed styles
    And the baseline's "tablet project pane" is a box that scrolls
    And the baseline's "tablet project pane" keeps its recorded computed styles
    When I click the "Roadmap" workspace tab
    Then the roadmap row for "CR-SSW-200" shows status "PENDING" within 5 seconds
    And the baseline's "tablet roadmap pane" keeps its recorded computed styles
    When I tap the roadmap release band
    Then the baseline's "tablet analytics pane" keeps its recorded computed styles
    And the baseline recording is complete

  Scenario: On the tablet band the Runs, Coverage, Compile and BDD tabs and a run's drill-in keep the computed styles recorded under daisyUI
    Given the viewport is 820x1180
    And a frontend project named "SST Tablet Test Styles Project" is registered
    And 24 filler passing runs are ingested on that project
    And a compile report whose first error carries a 120-character message is ingested for agent "sst-tablet-compile"
    And a playwright BDD run is ingested for agent "sst-tablet-bdd" on that project
    And a green run whose coverage report names one very long file and two short ones is ingested for agent "sst-tablet-coverage"
    When I open the workspace for that project
    And I click the "Runs" workspace tab
    Then the board is drawn at the baseline's "tablet" band
    And the baseline's "tablet runs pane" is a box that scrolls
    And the baseline's "tablet runs pane" keeps its recorded computed styles
    When I click the "Coverage" workspace tab
    Then the baseline's "tablet coverage files" keeps its recorded computed styles
    When I click the "Compile" workspace tab
    Then the baseline's "tablet compile group" keeps its recorded computed styles
    When I click the "BDD" workspace tab
    Then the baseline's "tablet bdd index" keeps its recorded computed styles
    When I open the run overlay directly at its cold URL under the workspace
    Then the run overlay is visible
    And the baseline's "tablet run detail header" keeps its recorded computed styles
    And the baseline recording is complete

  Scenario: On the phone band the root, the home page, the Workflow's History and the Roadmap tab and the analytics keep the computed styles recorded under daisyUI
    Given the viewport is 390x844
    And a frontend project named "SSW Phone Work Styles Project" is registered
    And 24 filler passing runs are ingested on that project
    And an orchestrator "ssw-phone-orch" is registered on that project
    And a release "0.9.0" is proposed for that project
    And 32 closed CR plans are filed and merged under wave "1" for a long History
    And a CR queue registering cr "CR-SSW-300" titled "Phone work styles" in wave "1" is posted for that project
    When I open the home page
    Then the board is drawn at the baseline's "phone" band
    And the baseline's "phone root" keeps its recorded computed styles
    And the baseline's "phone home feed" is a box that scrolls
    And the baseline's "phone home feed" keeps its recorded computed styles
    When I open the workspace for that project
    And I click the "Workflow" workspace tab
    And I select the "History" sub-tab
    Then the baseline's "phone workflow history" is a box that scrolls
    And the baseline's "phone workflow history" keeps its recorded computed styles
    When I click the "Roadmap" workspace tab
    Then the roadmap row for "CR-SSW-300" shows status "PENDING" within 5 seconds
    And the baseline's "phone roadmap pane" keeps its recorded computed styles
    When I tap the roadmap release band
    Then the baseline's "phone analytics pane" keeps its recorded computed styles
    And the baseline recording is complete

  Scenario: On the phone band the Runs, Coverage, Compile and BDD tabs and a run's drill-in keep the computed styles recorded under daisyUI
    Given the viewport is 390x844
    And a frontend project named "SST Phone Test Styles Project" is registered
    And 24 filler passing runs are ingested on that project
    And a compile report whose first error carries a 120-character message is ingested for agent "sst-phone-compile"
    And a playwright BDD run is ingested for agent "sst-phone-bdd" on that project
    And a green run whose coverage report names one very long file and two short ones is ingested for agent "sst-phone-coverage"
    When I open the workspace for that project
    And I click the "Runs" workspace tab
    Then the board is drawn at the baseline's "phone" band
    And the baseline's "phone runs pane" is a box that scrolls
    And the baseline's "phone runs pane" keeps its recorded computed styles
    When I click the "Coverage" workspace tab
    Then the baseline's "phone coverage files" keeps its recorded computed styles
    When I click the "Compile" workspace tab
    Then the baseline's "phone compile group" keeps its recorded computed styles
    When I click the "BDD" workspace tab
    Then the baseline's "phone bdd index" keeps its recorded computed styles
    When I open the run overlay directly at its cold URL under the workspace
    Then the run overlay is visible
    And the baseline's "phone run detail header" keeps its recorded computed styles
    And the baseline recording is complete
