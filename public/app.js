/* CR-CRU-006 §S2–§S5 + CR-CRU-007 §S5 — Crucible v2 app shell (VanJS + VanX,
   no build step), board-design-iteration final form: title bar + projects row
   + collective timeline on home; workspace Project pane with ⌁-nested agents;
   Health Pill fidelity on both surfaces.
   `van` / `vanX` are globals from the vendored nomodule bundles; pure app
   logic lives in app-logic.mjs and arrives here as `window.CrucibleLogic`
   (the module script sets it before deferred scripts would normally need it,
   but boot guards on its presence anyway). */
/* global van, vanX */
(() => {
  "use strict";

  function main(L) {
    const { a, b, bdi, button, div, h4, input, label, option, pre, select, span } = van.tags;

    // ── State ───────────────────────────────────────────────────────────
    const state = vanX.reactive({
      projects: [],
      agents: [],
      events: [],
      plans: [], // CR-CRU-011 §S3 — the workspace project's cycle plans
      // CR-CRU-014 §S3 — the Roadmap tab's data slices: the execution queue
      // (GET /api/v2/projects/<key>/queue, §S1) and the release ledger
      // (GET /api/v2/projects/<key>/releases, CR-CRU-074). vanX reactive
      // arrays, refetched over the same cadence as plans while a workspace
      // is open, so the roadmap table + live overlay stay current.
      queue: [],
      releases: [],
      // CR-CRU-078 §S9 — the release strip's SECOND read: the LIVE release
      // proposals (GET /api/v2/projects/<key>/release-proposals, CR-CRU-091
      // §S8, answering `{ok, proposals:[{label, targetAt?, timestamp,
      // waves[]}], totalCount}`). Held SEPARATELY from `releases` and
      // concatenated only at render: CR-091 §S1 fixed the two reads' sort
      // directions deliberately opposite — `listReleases` newest-first,
      // `listReleaseProposals` ascending by version — so a consumer appends
      // "shipped, then proposed" with NO reversal, and merging them here
      // would throw that away. Records are held VERBATIM: `targetAt` is
      // optional (an absent target must stay absent, never 0/1970) and in
      // epoch SECONDS like `releasedAt`, `waves` is joined server-side so
      // five clients cannot join it differently, and there is no `status` —
      // every returned proposal is live by construction.
      releaseProposals: [],
      // CR-CRU-017 §S3 — the runs opened through /runs/start that have NOT
      // settled yet, as served by the additive `openRuns` field on
      // GET /api/v2/events. Each one is painted as a live "running…" card and
      // leaves this slice the moment its ingest (or the server's auto-abort)
      // turns it into a real event — which is what makes the card resolve IN
      // PLACE with no reload. A vanX reactive array, replaced wholesale on
      // every refetch tick exactly like `events`.
      openRuns: [],

      health: null,
      selectedProject: null, // home filter pulldown (null = all projects)
      selectedAgent: null, // agent sub-row click filter (null = all)
      route: L.routeParse(location.pathname),
      // null = the project's landing tab is not decided yet: it waits for
      // the scope's first plans + events reads (see `settleLanding`), and
      // until then no tab is on and no pane paints, so the page never shows
      // Workflow and then jumps to Roadmap.
      workspaceTab: null,
      backendUp: true,
      lastSynced: null,
      // CR-CRU-025 §S2b — the Run Timeline accordion's per-cycleId collapse
      // set (cycleIds whose declared-marker is currently collapsed). Pure UI
      // session state: default EMPTY (everything expanded), no URL/persistence,
      // and untouched by refetchEvents/refetchPlans — so a poll/SSE re-render
      // naturally preserves it. A vanX reactive array so a toggle re-runs the
      // Runs feed binding (mutated via vanX.replace, like state.events).
      collapsedCycles: [],
      // CR-CRU-032 §S3 — the cycleId whose `→ Runs` anchor-fetch resolved
      // empty with NO `cycle` field (server-confirmed truly-pruned boundary),
      // so the Runs pane can surface explicit "pruned" feedback instead of a
      // silent tab-switch-and-nothing. null = no pending feedback.
      anchorFeedback: null,
      // CR-CRU-032 §S3 (VERIFY 1B) — the set of cycleIds whose `→ Runs`
      // anchor-fetch came back server-confirmed truly-pruned (empty events,
      // NO `cycle` field). Unlike the transient `anchorFeedback` (cleared on
      // the next click), this is a STORED, permanent per-cycle verdict: once
      // a boundary is confirmed pruned its `→ Runs` pill renders DIM for good.
      // A vanX reactive array (mutated via vanX.replace, like collapsedCycles)
      // so the Workflow binding re-runs and the pill flips dim on confirm.
      prunedCycles: [],
      // CR-CRU-028 §S2 — the OPEN coverage-trend drill PATH: the representative
      // `day` of the open bucket at each depth (index 0 = the top-level bar,
      // index 1 = the revealed bar unfolded inside it, …), so the drill-down
      // CASCADES month→week→day→heat strip (DN §3.3). Accordion PER DEPTH: at
      // most one branch open at each depth (opening a sibling at depth d
      // truncates the path to d and drops anything deeper). [] = nothing
      // unfolded. A reactive array (reassigned wholesale, like a scalar) so a
      // click re-renders the CoverageTrendCard.
      coverageDrillPath: [],
      // The release the Runs tab is filtered to — the `?release=` query of
      // the workspace URL, so Back, reload and deep links keep it; null =
      // the unfiltered feed.
      runsRelease: releaseInSearch(location.search),
    });

    // The Plans strip's reads: every plan the board holds, as last read
    // (GET /api/v2/quota, replaced wholesale), a tick bumped when a window's
    // reset passes so it turns unknown without a read, and at the turn of
    // each minute while the strip is drawn, so its times stay right; and the plan whose
    // shares are open (`provider\u0000plan`, null when none).
    const quotaPlans = van.state([]);
    const quotaClock = van.state(0);
    const openPlanKey = van.state(null);
    // The spot the Timeline was left at, on the page a run or a cycle was
    // opened on from it (its history entry keeps it, over a reload too); and
    // the spot ← timeline is bringing back.
    const tlBack = van.state(history.state?.timelineBack ?? null);
    let tlComingBack = null;
    const tlBackLands = (route) => {
      const back = tlBack.val;
      if (back !== null && route.page === "workspace" && route.projectKey === back.projectKey && route.timeline !== true && route.roadmap !== true) state.workspaceTab = back.tab;
    };

    // CR-CRU-014 §S3 — a cold /p/<key>/roadmap deep-link lands on the Roadmap
    // tab (mirrors how a /run/<id> deep-link lands the run overlay); every
    // other workspace entry waits for the project's landing tab (Workflow
    // when it has work running, Roadmap when it is idle; see
    // `landingTab`).
    if (state.route.roadmap === true) state.workspaceTab = "Roadmap";
    timelineTabFollows(state.route);
    runsTabFollows(state.route);
    tlBackLands(state.route);

    // Bumped on every wholesale replacement of `state.openRuns` and of
    // `state.agents`. A binding subscribes only to the fields it read when it
    // last ran, so one that read an absent key (a run's `live`, an agent's
    // `idleLine`), or a run list that did not yet hold its run, is left
    // subscribed to nothing a later read changes. The agent card's line and
    // its streaming mark read these counters too, so every replacement
    // re-evaluates them whatever they read before.
    const openRunsReplaced = van.state(0);
    const agentsReplaced = van.state(0);

    // The newest session of each agent the workspace shows, as last read
    // (`projectKey\u0000agentId` → session, replaced wholesale on every read);
    // the sessions whose card is expanded, by session id, held here rather
    // than in the card, which is rebuilt on every replacement of the agents;
    // and each expanded session's reported events, newest first, by id.
    const agentSessions = van.state(new Map());
    // Workflow's sessions, as last read for what it shows: by cycle id, and
    // by CR for a CR's work outside any cycle (null until a read lands).
    const workflowSessions = van.state(null);
    const expandedSessions = van.state(new Set());
    const sessionTelemetry = van.state(new Map());

    // CR-CRU-022 §S5 — the analytics reads (DN-crucible-analytics §10). Velocity
    // (the release's pace so far), burndown and forecast all belong to the
    // FOCUSED release; burndown + forecast are held as one pair keyed by that
    // release, so a band can never pair one release's burndown with another's
    // forecast, and velocity names its own release. Out of the vanX tree on
    // purpose: each is replaced wholesale, and only when its JSON changed, so
    // an SSE tick carrying no analytics change re-renders nothing (and never
    // redraws the chart).
    const velocityData = van.state(null);
    const releaseAnalytics = van.state(null);
    // The Runs tab's filtered feed: `{projectKey, release, events}` as the
    // by-release read answered it, or null while unfiltered or unread.
    const releaseRuns = van.state(null);
    // The Workflow tab's History, told by release: `{projectKey, releases}` as
    // the history read answered it, or null while unread. Replaced only when
    // its JSON changed, so a frame changing nothing redraws nothing.
    const historyReleases = van.state(null);
    // The analytics pane's Indices tab: the scope chosen (null: the release in
    // focus), the grouping of its spend table, the chip whose choices are
    // open, and the last activity read as `{key, read}` or `{key, error}`,
    // keyed by the project, scope and grouping it was asked for. Kept while
    // the page is open, never in the address.
    const indicesScope = van.state(null);
    const indicesBy = van.state("role");
    // The project's goals as `GET …/goals` answers them (`{goals, undescribed}`),
    // read with its queue; null until they have come, or where that read failed.
    const goalsRead = van.state(null);
    const indicesPicker = van.state(null);
    const indicesHeld = van.state(null);
    // The project whose queue, releases and proposals have been read since
    // its scope was entered (null: none yet), so the Timeline opens on the
    // work they hold only once they are known.
    const roadmapLanded = van.state(null);
    const setIfChanged = (holder, value) => {
      if (JSON.stringify(holder.val) !== JSON.stringify(value)) holder.val = value;
    };

    // ── Routing (§S2 — hash-free History routing, parse in app-logic) ───
    // CR-CRU-016 §S1 — the run detail is a PANE STATE of the ACTIVE central
    // pane (home timeline / workspace Runs / Compile / Coverage). The pane's
    // OWN scroller position is captured when a detail opens and restored
    // when it closes — the window never scrolls (styles.css app frame).
    let savedPaneScroll = 0;

    // The active central pane's scroller element: the home timeline pane on
    // "/", else whichever tab pane currently fills the workspace body.
    // CR-CRU-029 §S1 — the active pane's SCROLLER is now the bounded
    // `[data-testid="pane-scroll"]` box itself (mechanism a), not the outer
    // `.app-center` wrapper (which no longer scrolls). Exactly one pane-scroll
    // renders per route, so its scrollTop is the reading position CR-016 AC2
    // saves/restores.
    function activePaneEl() {
      return document.querySelector('[data-testid="pane-scroll"]');
    }

    // CR-CRU-016 §S1 / CR-CRU-022 §S5 — a route that swaps the active pane
    // for one of its STATES: a run detail, or the Roadmap's analytics pane.
    function paneStateOpen(route) {
      return route.overlay !== undefined || route.analytics === true;
    }

    function navigate(pathname, search = "") {
      tlBack.val = null;
      const next = L.routeParse(pathname);
      // CR-CRU-016 AC2 — opening a detail: remember the ACTIVE pane's own
      // scrollTop so closing can restore the feed at its exact position.
      // CR-CRU-022 §S5 — the Roadmap's analytics state is the SAME kind of
      // pane state, so it rides this one save/restore rule.
      const opening = paneStateOpen(next) && !paneStateOpen(state.route);
      if (opening) {
        const pane = activePaneEl();
        savedPaneScroll = pane === null ? 0 : pane.scrollTop;
      }
      // ONE RULE (CR-CRU-016 §S1, user-approved 2026-07-16) — navigation
      // within the SAME surface (detail open/close, tab-owned pane swaps)
      // never touches the active workspace tab or the agent filter; only a
      // surface change (home↔workspace, project→project) lands on the
      // project's landing tab, the role Workflow held as the CR-CRU-021 §S1
      // primary tab: it is left undecided (null) here, because the scope's
      // data was just cleared, and `settleLanding` decides it once the first
      // plans + events reads land. ONE CARVED EXCEPTION (CR-CRU-079
      // §S1): the Roadmap tab is the only ROUTED tab (/p/<key>/roadmap), so
      // it FOLLOWS the route — see roadmapTabFollows — on every same-surface
      // move too; Runs/Coverage/Compile/BDD have no route segment and keep
      // the state swap.
      const sameSurface =
        next.page === state.route.page &&
        (next.page !== "workspace" || next.projectKey === state.route.projectKey);
      history.pushState(null, "", pathname + search);
      state.route = next;
      state.runsRelease = releaseInSearch(search);
      if (!sameSurface) {
        state.workspaceTab = null;
        state.selectedAgent = null;
        scopeChanged();
      }
      roadmapTabFollows(next);
      timelineTabFollows(next);
      runsTabFollows(next);
      if (sameSurface) followReleaseRuns();
      // The Indices tab reads when it is shown; a scope change reads it anyway.
      if (sameSurface && next.indices === true) void refetchIndices();
    }

    // CR-CRU-079 §S1 — the route is the source of truth for the Roadmap tab
    // and the tab FOLLOWS it, on navigate() AND popstate: whenever the route
    // is (re)parsed on the workspace surface, Roadmap is active iff
    // `route.roadmap` is set. Leaving the segment lands on the project's
    // landing tab (`landingTab`, in the role of the CR-CRU-021 §S1 primary
    // tab); a tab-strip exit then sets its own tab.
    // Roadmap-specific by design — it is the only tab with a URL to follow.
    function roadmapTabFollows(route) {
      if (route.page !== "workspace") return;
      if (route.roadmap === true) state.workspaceTab = "Roadmap";
      else if (state.workspaceTab === "Roadmap") {
        // Decided now from the data on screen when this scope's reads have
        // landed; otherwise (a Back across projects) left for
        // `settleLanding`, like any other entry.
        state.workspaceTab = landedProject === route.projectKey ? landingTab() : null;
      }
    }

    // The Timeline tab has an address of its own (/p/<key>/timeline) and
    // follows it as the Roadmap does: on it, the Timeline is shown; leaving
    // it lands on the project's landing tab, which a tab-strip exit then sets.
    function timelineTabFollows(route) {
      if (route.page !== "workspace") return;
      if (route.timeline === true) state.workspaceTab = "Timeline";
      else if (state.workspaceTab === "Timeline") {
        state.workspaceTab = landedProject === route.projectKey ? landingTab() : null;
      }
    }

    // The landing tab: Workflow when the routed project has work running (an
    // open plan, or a release's workflow — `runningGate`), Roadmap when it is
    // idle. Read from the same scoped selectors Now paints from, so no extra
    // read, and the landing and Now never disagree.
    function landingTab() {
      const busy = scopedPlans().some((p) => p.status === "open") || runningGate() !== null;
      return busy ? "Workflow" : "Roadmap";
    }

    // The project whose first plans + events reads have landed since the
    // last scope change (null = none yet).
    let landedProject = null;

    // Called once a refresh has read the routed project's events and plans.
    // Decides the landing tab only while it is still undecided: a route that
    // names a tab, or a tab the user picked, already decided it, and a
    // project that turns busy or idle while it is open never moves the tab.
    function settleLanding(projectKey) {
      if (state.route.page !== "workspace" || state.route.projectKey !== projectKey) return;
      landedProject = projectKey;
      if (state.workspaceTab === null) state.workspaceTab = landingTab();
    }

    // The Runs tab's release filter is route state too: a workspace URL that
    // carries `?release=` lands on Runs, filtered, and its runs are read.
    function releaseInSearch(search) {
      const release = new URLSearchParams(search).get("release");
      return release === null || release === "" ? null : release;
    }
    function runsTabFollows(route) {
      if (route.page !== "workspace" || route.roadmap === true || route.timeline === true || state.runsRelease === null) return;
      state.workspaceTab = "Runs";
    }
    // Reads the filtered feed when the held one is not the URL's release.
    function followReleaseRuns() {
      if (state.route.page !== "workspace" || state.runsRelease === null) return;
      const held = releaseRuns.val;
      if (held === null || held.projectKey !== state.route.projectKey || held.release !== state.runsRelease) {
        void refetchReleaseRuns();
      }
    }
    // Leaving the filter: the URL loses `?release=` (pushed, so Back returns
    // to the filtered list; replaced when a tab swap drops it, since tab
    // swaps are not history entries) and the feed is the whole window again.
    function clearRunsRelease(push) {
      if (state.runsRelease === null) return;
      if (push) history.pushState(null, "", location.pathname);
      else history.replaceState(null, "", location.pathname);
      state.runsRelease = null;
      releaseRuns.val = null;
    }

    // CR-CRU-079 §S1 — BOTH doors (tab strip + 🗺 chip) route to
    // /p/<key>/roadmap through navigate() (pushState, so Back/Forward work —
    // AC2c), and routing IN requires routing OUT: from the Roadmap route,
    // every exit (another tab, the row drill-through) returns the pathname
    // to /p/<key> first, so the address bar never claims `roadmap` while
    // another pane is on screen (AC2b). A repeat click on the current route
    // pushes nothing.
    function workspacePath(suffix) {
      return `/p/${encodeURIComponent(state.route.projectKey)}${suffix}`;
    }
    function selectWorkspaceTab(name) {
      const onRoadmap = state.route.roadmap === true;
      if (name === "Roadmap") {
        // CR-CRU-022 §S5 — from the analytics state the tab is a way back.
        if (!onRoadmap || state.route.analytics === true) navigate(workspacePath("/roadmap"));
        return;
      }
      if (name === "Timeline") {
        if (state.route.timeline !== true) {
          clearRunsRelease(false);
          navigate(workspacePath("/timeline"));
        }
        return;
      }
      if (onRoadmap || state.route.timeline === true) navigate(workspacePath(""));
      if (name !== "Runs") clearRunsRelease(false);
      state.workspaceTab = name;
    }

    // CR-CRU-026 §S1 — a scope-changing transition (home↔workspace,
    // project→project; click-driven OR popstate) synchronously removes the
    // previous scope's plan data — no frame may paint another project's
    // plans — and, when landing on a workspace, immediately fires the scoped
    // plans fetch plus the core refetch slice. SSE/poll stays the
    // steady-state refresh; navigation no longer depends on it.
    function scopeChanged() {
      landedProject = null;
      vanX.replace(state.plans, () => []);
      vanX.replace(state.queue, () => []);
      vanX.replace(state.releases, () => []);
      // CR-CRU-078 §S9 — the proposals slice is cleared with `releases`, in
      // the same synchronous scope-change step: a project switch whose
      // proposals read then fails or lags must not leave the previous
      // project's plan painted under this one's shipped gates.
      vanX.replace(state.releaseProposals, () => []);
      // CR-CRU-022 §S5 — analytics are per project, cleared in the same step.
      velocityData.val = null;
      releaseAnalytics.val = null;
      releaseRuns.val = null;
      historyReleases.val = null;
      // The Indices tab's scope and read are the project's; its grouping is the page's.
      indicesScope.val = null;
      indicesPicker.val = null;
      indicesHeld.val = null;
      goalsRead.val = null;
      roadmapLanded.val = null;
      // CR-CRU-028 §S2 — bucket keys (YYYY-MM-DD / week-N / month-YYYY-MM) are
      // deterministic and collide across projects, so a leftover open drill
      // path would render a row pre-unfolded on the newly-navigated project.
      // Reset the coverage drill closed on every scope change (both click-nav
      // and popstate route here), symmetric with the plan-data clear above.
      state.coverageDrillPath = [];
      // CR-CRU-026 §S3.2 — refetchPlans is surface-aware (home → the global
      // route, workspace → the scoped one), so EVERY scope change refetches
      // the landing surface's plan slice. CR-CRU-032 §S4 made state.events
      // surface-scoped (refetchEvents REPLACES the shared feed with a
      // surface-scoped set), so the core slice must ALSO refetch on EVERY
      // scope change, symmetric with refetchPlans: a home landing re-fetches
      // the global ?limit=50 feed to restore the collective marker
      // vocabulary (CR-026 §S0 equivalence), not just a workspace landing.
      // Through the single-flight gate: a refresh already in flight finishes
      // first, then exactly one reads the landing surface's slices.
      refetch();
    }

    // CR-CRU-016 AC2 — close the detail back to the underlying surface path
    // (strip the /run/<id> suffix); the pane's saved scrollTop is restored
    // by paneSwap when the feed re-mounts (also covers browser-back).
    // CR-CRU-022 §S5 — the analytics pane closes through this SAME path
    // (`← roadmap`, Escape): it strips `/analytics` back to the roadmap route.
    function closeDetail() {
      if (!paneStateOpen(state.route)) return;
      // CR-CRU-038 §S3 — drop the shared RunDetailBody so a reopen builds a
      // fresh body (fresh ?depth=suites fetch + fresh showRaw/expand state).
      openDetailKey = undefined;
      openDetailBody = null;
      const base =
        location.pathname.replace(/\/run\/[^/]+\/?$/, "").replace(/\/analytics(\/indices)?\/?$/, "") || "/";
      // A run opened from the release-filtered Runs list returns to it.
      history.pushState(null, "", base + location.search);
      state.route = L.routeParse(base);
    }

    window.addEventListener("popstate", () => {
      // CR-CRU-026 §S1 — popstate parity: back/forward across scopes gets
      // the same clear + scoped-refetch treatment as navigate().
      const prev = state.route;
      const next = L.routeParse(location.pathname);
      state.route = next;
      state.runsRelease = releaseInSearch(location.search);
      const sameSurface =
        next.page === prev.page &&
        (next.page !== "workspace" || next.projectKey === prev.projectKey);
      if (!sameSurface) {
        // Across projects (or home to a workspace) the landing tab is decided
        // afresh, exactly as `navigate` does; same-project history keeps it.
        state.workspaceTab = null;
        scopeChanged();
      }
      // CR-CRU-079 §S1 — Back/Forward across /p/<key>/roadmap re-lands the
      // pane, not just the URL.
      roadmapTabFollows(next);
      timelineTabFollows(next);
      runsTabFollows(next);
      tlBack.val = history.state?.timelineBack ?? null;
      tlBackLands(next);
      if (sameSurface) followReleaseRuns();
      if (sameSurface && next.indices === true && prev.indices !== true) void refetchIndices();
    });

    // CR-CRU-012 §S2 — close the Projects manager slide-over back to home
    // (history-consistent: same pushState + route-state shape as closeDetail).
    function closeManager() {
      if (state.route.manage !== true) return;
      history.pushState(null, "", "/");
      state.route = L.routeParse("/");
    }

    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (openPlanKey.val !== null) openPlanKey.val = null;
      else if (paneStateOpen(state.route)) closeDetail();
      else if (state.route.manage === true) closeManager();
    });

    // ── Data plumbing (§S5 — v2 surface only) ───────────────────────────
    async function getJson(url) {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url} -> ${res.status}`);
      return res.json();
    }

    // Single-flight refresh: at most one refresh is in flight per page. A
    // trigger arriving while one runs only marks the page stale, remembering
    // the union of the slices those triggers asked for, and exactly one
    // trailing refresh of that union runs when the in-flight one finishes —
    // a burst of stream frames costs at most two refreshes, never a pile-up
    // of overlapping ones that keeps the server pinned.
    //
    // A refresh reads only the slices it names: "projects", "agents",
    // "health", and "events" — the events list plus plans, the roadmap and
    // the analytics. The events list is a workspace's whole retention window,
    // the one read too heavy to repeat on every frame, so only the triggers
    // that can have changed it ask for it. A bare `refetch()` (boot, the poll
    // timer, watchdog recovery, a reconnect, a mutation, a scope change)
    // reads every slice.
    const ALL_SLICES = ["projects", "agents", "health", "events"];
    // What each stream frame kind can have changed. An "agents" frame (a
    // heartbeat or registration) moves the agents, the projects' online
    // counts and the server's health; only an "events" frame can announce a
    // run, merge, plan or queue change (the store emits all of those as
    // "events"). "hello", and a frame with no parseable type, read nothing.
    const FRAME_SLICES = {
      agents: ["projects", "agents", "health"],
      projects: ["projects"],
      events: ["projects", "events"],
      // A session's report: the shown agents' sessions, and nothing else.
      sessions: ["sessions"],
    };
    let refreshInFlight = false;
    let refreshStale = null; // null | Set of slice names

    function refetch(slices = ALL_SLICES) {
      if (refreshInFlight) {
        if (refreshStale === null) refreshStale = new Set();
        for (const slice of slices) refreshStale.add(slice);
        return;
      }
      void runRefresh(new Set(slices));
    }

    async function runRefresh(slices) {
      refreshInFlight = true;
      // The surface this refresh reads for. A scope change while it runs
      // queues a full refresh of the new surface (scopeChanged), so this one
      // stops at its next step rather than read the new surface's slices
      // ahead of that refresh, which would read each of them twice.
      const page = state.route.page;
      const projectKey = state.route.projectKey;
      const scopeMoved = () =>
        state.route.page !== page || state.route.projectKey !== projectKey;
      try {
        // CR-CRU-032 §S4 — projects FIRST: the workspace events window is
        // sized from the routed project's `retention`.
        if (slices.has("projects")) await refetchProjects();
        if (scopeMoved()) return;
        await Promise.all([
          slices.has("agents") ? refetchAgents() : null,
          slices.has("events") ? refetchEvents() : null,
          slices.has("health") ? refetchHealth() : null,
        ]);
        // CR-CRU-223 §S3 — an open live drill-in reads what finished since.
        if (slices.has("events") && !scopeMoved()) await refetchLive();
        if (slices.has("events") && !scopeMoved()) {
          if (state.runsRelease !== null) await refetchReleaseRuns();
          await refetchPlans();
          // History re-reads on the frames that refresh its plans while the
          // tab is open; the tab's opening reads it (below), the landing too.
          const onWorkflow = state.workspaceTab === "Workflow";
          if (!scopeMoved()) settleLanding(projectKey);
          if (!scopeMoved() && onWorkflow) await refetchHistory();
          if (!scopeMoved()) await refetchRoadmap();
        }
        // The agents read again may show other agents: their sessions follow.
        if ((slices.has("sessions") || slices.has("agents")) && !scopeMoved()) await refetchSessions();
        // A run, a merge or a session's report may change what the Indices tab shows.
        if ((slices.has("events") || slices.has("sessions")) && !scopeMoved()) await refetchIndices();
      } finally {
        refreshInFlight = false;
      }
      if (refreshStale !== null) {
        const next = refreshStale;
        refreshStale = null;
        refetch(next);
      }
    }

    // CR-CRU-223 §S3 — the live drill-in's read: GET /api/v2/runs/<runId>/live
    // ?from=<n>, n the failures already shown. An answer that lands after the
    // route has moved off this drill-in (closed, Back, settled) is discarded.
    // `ended` / `aborted` settles the drill-in; an open answer is applied.
    async function readLive(body) {
      const runId = body.runId;
      const from = body.failures.val.length;
      let answer;
      try {
        answer = await getJson(`/api/v2/runs/${encodeURIComponent(runId)}/live?from=${from}`);
      } catch (err) {
        // Nothing shown yet: say why; otherwise keep the last-known live view.
        if (body.counts.val === null && openDetailBody === body) {
          body.loadError.val = `live run unavailable — ${String(err)}`;
        }
        return;
      }
      if (state.route.overlay !== runId || openDetailBody !== body) return;
      if (answer.state === "ended" || answer.state === "aborted") settleLive(answer.eventId);
      else if (answer.state === "open") body.apply(answer);
    }

    // A refresh's live read: only while a live drill-in is open.
    async function refetchLive() {
      const runId = state.route.overlay;
      if (!isLiveRunId(runId) || openDetailKey !== runId || openDetailBody?.live !== true) return;
      await readLive(openDetailBody);
    }

    // CR-CRU-223 §S3 — the run settled: the drill-in REPLACES its history entry
    // with the settled run's /run/<eventId> (so Back never returns to a dead
    // live view) and the run detail opens on that event.
    function settleLive(eventId) {
      if (typeof eventId !== "string" || eventId.length === 0) return;
      openDetailKey = undefined;
      openDetailBody = null;
      const path = location.pathname.replace(/\/run\/[^/]+\/?$/, `/run/${encodeURIComponent(eventId)}`);
      history.replaceState(null, "", path + location.search);
      state.route = L.routeParse(path);
    }

    // A slice read landed: the server answered.
    function markSynced() {
      state.backendUp = true;
      state.lastSynced = Date.now();
    }

    // CR-CRU-026 §S1 — the core slices (projects/agents/events/health), each
    // read on its own so a frame refreshes only the ones it can have changed.
    // Each keeps its last-known data visible when its read fails:
    // reachability is owned by the watchdog below.
    async function refetchProjects() {
      try {
        const projects = await getJson("/api/v2/projects");
        vanX.replace(state.projects, () => projects.projects ?? []);
        markSynced();
        planThresholdRead();
      } catch {
        // Keep the last-known projects visible.
      }
    }

    async function refetchAgents() {
      try {
        const agents = await getJson("/api/v2/agents");
        vanX.replace(state.agents, () => agents.agents ?? []);
        agentsReplaced.val += 1;
        markSynced();
        planThresholdRead();
      } catch {
        // Keep the last-known agents visible.
      }
    }

    // A page left open asks the board again when the next of its projects'
    // thresholds passes for an agent (quiet, not heard, removed) or for its
    // session (abandoned). The board says what each then is; the page works
    // out only when to ask. That moment is worked out as the agents, their
    // sessions or the projects' thresholds arrive, and the tick only looks
    // whether it has come. A threshold stays due until the board's answer
    // agrees with it (`L.thresholdAsks`); one it does not yet agree with is
    // asked again 5 s later, then 10, 20, 40 s, doubling, so a read that
    // fails, or a clock ahead of the board's, makes no loop. A threshold
    // read asks the agents with their projects and sessions, once for every
    // agent then due. What is kept of the asks goes with the threshold: a
    // report, an agreeing answer or the agent gone. A hidden tab asks nothing.
    let thresholdAsked = new Map();
    let plannedThresholds = [];
    let nextThresholdRead = Infinity;
    function planThresholdRead() {
      const windows = new Map(
        state.projects.map((p) => [p.key, { ...MANAGER_LIVENESS_DEFAULTS, ...(p.liveness ?? {}) }]),
      );
      const windowOf = (projectKey) => windows.get(projectKey) ?? MANAGER_LIVENESS_DEFAULTS;
      const sessionOf = (agent) => agentSessions.val.get(sessionKey(agent.projectKey, agent.agentId));
      const { thresholds, next } = L.thresholdAsks(state.agents, sessionOf, windowOf, thresholdAsked);
      const kept = new Map();
      for (const { key } of thresholds) if (thresholdAsked.has(key)) kept.set(key, thresholdAsked.get(key));
      thresholdAsked = kept;
      plannedThresholds = thresholds;
      nextThresholdRead = next;
    }
    function readAtThreshold() {
      const now = Date.now();
      if (now < nextThresholdRead || document.visibilityState === "hidden") return;
      for (const { key, askAt } of plannedThresholds) {
        if (askAt <= now) thresholdAsked.set(key, { tries: (thresholdAsked.get(key)?.tries ?? 0) + 1, last: now });
      }
      // Asked again by the doubling if this read fails; the read that lands plans anew.
      planThresholdRead();
      refetch(FRAME_SLICES.agents);
    }
    document.addEventListener("visibilitychange", readAtThreshold);

    // The newest session of each agent a workspace shows, in one read naming
    // them all; no agent shown, or no workspace, reads nothing. A read that
    // fails, or answers no sessions, keeps what the cards last showed. An
    // expanded card's reported events are read again with it.
    // The same read also asks for the sessions of the cycles and CRs Workflow
    // shows open (`workflowSessionSelection`), so it stays one request.
    async function refetchSessions() {
      if (state.route.page !== "workspace") return;
      const projectKey = state.route.projectKey;
      const ids = visibleAgents().map((a) => a.agentId);
      const shownWork = workflowSessionSelection();
      if (typeof projectKey !== "string") return;
      if (ids.length === 0 && shownWork.cycles.size === 0 && shownWork.crs.size === 0) return;
      const query = new URLSearchParams();
      for (const id of ids) query.append("newestOf", id);
      for (const id of shownWork.cycles) query.append("ofCycle", String(id));
      for (const cr of shownWork.crs) query.append("ofCr", cr);
      let body;
      try {
        body = await getJson(`/api/v2/projects/${encodeURIComponent(projectKey)}/sessions?${query}`);
      } catch {
        return; // Keep the last-known sessions visible.
      }
      if (!Array.isArray(body?.sessions)) return;
      if (state.route.page !== "workspace" || state.route.projectKey !== projectKey) return;
      holdWorkflowSessions(projectKey, shownWork, body.sessions, true);
      markSynced();
      if (ids.length === 0) return;
      const next = new Map();
      for (const s of body.sessions) {
        if (s === null || typeof s !== "object" || !ids.includes(s.agentId)) continue;
        const key = sessionKey(projectKey, s.agentId);
        const held = next.get(key);
        if (held === undefined || s.startedAt > held.startedAt) next.set(key, s);
      }
      agentSessions.val = next;
      markSynced();
      planThresholdRead();
      const shown = new Set([...next.values()].map((s) => s.id));
      await Promise.all(
        [...expandedSessions.val].filter((id) => shown.has(id)).map((id) => readSessionTelemetry(projectKey, id)),
      );
    }

    const sessionKey = (projectKey, agentId) => `${projectKey}\u0000${agentId}`;

    // What Workflow shows open, whose sessions it lists: every cycle of Now's
    // open plans and their CRs, and each CR opened in History with the cycles
    // of its plans there. A folded CR is not asked for.
    function workflowSessionSelection() {
      const cycles = new Set();
      const crs = new Set();
      const plans = scopedPlans();
      for (const plan of plans.filter((p) => p.status === "open")) {
        crs.add(plan.cr);
        for (const c of plan.cycles ?? []) cycles.add(c.id);
      }
      const held = historyReleases.val;
      if (held !== null && held.projectKey === state.route.projectKey) {
        for (const release of held.releases) {
          for (const wave of release.waves ?? []) {
            for (const cr of wave.crs ?? []) {
              if (!lensOpenKeys.has(lensKey("cr", cr))) continue;
              const own = historyCrSelection(cr);
              for (const id of own.cycles) cycles.add(id);
              crs.add(cr);
            }
          }
        }
      }
      return { cycles, crs };
    }

    // One History CR's own selection: the cycles of its plans History draws
    // (an open plan's are Now's), and its work outside them.
    function historyCrSelection(cr) {
      const cycles = new Set();
      for (const plan of scopedPlans()) {
        if (plan.cr !== cr || plan.status === "open") continue;
        for (const c of plan.cycles ?? []) cycles.add(c.id);
      }
      return { cycles, crs: new Set([cr]) };
    }

    // Files a sessions answer by attribution, under only what was asked for:
    // a session lists on its cycle, or on its CR when it names no cycle. A
    // whole read replaces what was held, apart from what Workflow opened
    // while it was out and it did not ask for; a CR's own read adds to it.
    function holdWorkflowSessions(projectKey, asked, sessions, whole) {
      const prior = workflowSessions.val;
      const same = prior !== null && prior.projectKey === projectKey;
      const byCycle = new Map(same && !whole ? prior.byCycle : []);
      const byCr = new Map(same && !whole ? prior.byCr : []);
      if (same && whole) {
        const shown = workflowSessionSelection();
        for (const [id, held] of prior.byCycle) if (shown.cycles.has(id) && !asked.cycles.has(id)) byCycle.set(id, held);
        for (const [cr, held] of prior.byCr) if (shown.crs.has(cr) && !asked.crs.has(cr)) byCr.set(cr, held);
      }
      for (const id of asked.cycles) byCycle.set(id, []);
      for (const cr of asked.crs) byCr.set(cr, []);
      for (const s of sessions) {
        if (s === null || typeof s !== "object") continue;
        const at = s.attribution;
        if (at?.scope === "cycle" && asked.cycles.has(at.cycleId)) byCycle.get(at.cycleId).push(s);
        else if (at?.scope === "cr" && asked.crs.has(at.cr)) byCr.get(at.cr).push(s);
      }
      workflowSessions.val = { projectKey, byCycle, byCr };
    }

    // A CR opened in History: its cycles' sessions and its own work, read once.
    async function readHistoryCrSessions(cr) {
      if (state.route.page !== "workspace") return;
      const projectKey = state.route.projectKey;
      const asked = historyCrSelection(cr);
      const query = new URLSearchParams();
      for (const id of asked.cycles) query.append("ofCycle", String(id));
      query.append("ofCr", cr);
      let body;
      try {
        body = await getJson(`/api/v2/projects/${encodeURIComponent(projectKey)}/sessions?${query}`);
      } catch {
        return;
      }
      if (!Array.isArray(body?.sessions) || state.route.projectKey !== projectKey) return;
      holdWorkflowSessions(projectKey, asked, body.sessions, false);
    }

    // The sessions Workflow holds for a cycle, or for a CR's own work.
    function heldSessions(kind, id) {
      const held = workflowSessions.val;
      if (held === null || held.projectKey !== state.route.projectKey) return [];
      return (kind === "cycle" ? held.byCycle.get(id) : held.byCr.get(id)) ?? [];
    }

    function shownSession(agentId) {
      return agentSessions.val.get(sessionKey(state.route.projectKey, agentId)) ?? null;
    }

    // One session's reported events, newest first. A failed read keeps what
    // the expanded card last showed.
    async function readSessionTelemetry(projectKey, sessionId) {
      let body;
      try {
        body = await getJson(
          `/api/v2/projects/${encodeURIComponent(projectKey)}/sessions/${encodeURIComponent(sessionId)}`,
        );
      } catch {
        return;
      }
      const telemetry = body?.session?.telemetry;
      if (!Array.isArray(telemetry)) return;
      sessionTelemetry.val = new Map(sessionTelemetry.val).set(sessionId, telemetry);
    }

    function toggleSession(session) {
      const next = new Set(expandedSessions.val);
      if (next.has(session.id)) next.delete(session.id);
      else {
        next.add(session.id);
        const projectKey = state.route.projectKey;
        if (typeof projectKey === "string") void readSessionTelemetry(projectKey, session.id);
      }
      expandedSessions.val = next;
    }

    // The quota read is its own single flight, outside the slices: the page
    // reads it when it opens and when the stream announces a report, and
    // nothing else. A failed read keeps what the strip last showed, each chip
    // saying when that was reported.
    let quotaInFlight = false;
    let quotaStale = false;
    let quotaResetTimer = null;

    async function refetchQuota() {
      if (quotaInFlight) {
        quotaStale = true;
        return;
      }
      quotaInFlight = true;
      try {
        const body = await getJson("/api/v2/quota");
        if (Array.isArray(body?.plans)) {
          quotaPlans.val = body.plans;
          scheduleQuotaReset();
        }
      } catch {
        // Keep the last-read plans visible.
      } finally {
        quotaInFlight = false;
      }
      if (quotaStale) {
        quotaStale = false;
        await refetchQuota();
      }
    }

    // One timer, at the next reset of a window that still shows a figure: it
    // bumps the tick, so that window reads unknown, and waits for the next.
    function scheduleQuotaReset() {
      if (quotaResetTimer !== null) clearTimeout(quotaResetTimer);
      quotaResetTimer = null;
      const now = Date.now();
      const next = Math.min(
        ...quotaPlans.val.flatMap((p) =>
          (p.windows ?? [])
            .filter((w) => typeof w.usedPercent === "number" && w.resetsAt > now)
            .map((w) => w.resetsAt),
        ),
      );
      scheduleQuotaMinute();
      if (!Number.isFinite(next)) return;
      quotaResetTimer = setTimeout(() => {
        quotaClock.val += 1;
        scheduleQuotaReset();
      }, Math.min(next - now + 50, 2 ** 31 - 1));
    }

    // One timer, at the turn of the next minute, while the strip is drawn (a
    // plan is held): it bumps the tick, so a reset's countdown and the day
    // beside a time last reported stay right on a page left open. No plan, no
    // strip, and nothing ticks.
    let quotaMinuteTimer = null;
    function scheduleQuotaMinute() {
      if (quotaMinuteTimer !== null) clearTimeout(quotaMinuteTimer);
      quotaMinuteTimer = null;
      if (quotaPlans.val.length === 0) return;
      quotaMinuteTimer = setTimeout(() => {
        quotaMinuteTimer = null;
        quotaClock.val += 1;
        scheduleQuotaMinute();
      }, 60_000 - (Date.now() % 60_000) + 50);
    }

    async function refetchHealth() {
      try {
        state.health = await getJson("/api/v2/health");
        markSynced();
      } catch {
        // Keep the last-known health visible.
      }
    }

    async function refetchEvents() {
      try {
        // Surface-aware events fetch (mirrors refetchPlans' §S3.2 split): a
        // WORKSPACE scopes the call to its project and caps it at that
        // project's `retention` (falling back to MANAGER_RETENTION_DEFAULT
        // when unset or not yet loaded); HOME keeps the unchanged collective
        // recent-50 call byte-for-byte.
        let eventsUrl = "/api/v2/events?limit=50";
        if (state.route.page === "workspace") {
          const key = state.route.projectKey;
          const routed = state.projects.find((p) => p.key === key);
          const retention = routed?.retention ?? MANAGER_RETENTION_DEFAULT;
          eventsUrl = `/api/v2/events?project=${encodeURIComponent(key)}&limit=${retention}`;
        }
        const events = await getJson(eventsUrl);
        vanX.replace(state.events, () => events.events ?? []);
        // CR-CRU-017 §S3 — same feed, same tick: the running cards and the
        // settled cards can never disagree about a run, because one response
        // carries both. A server without the field degrades to no running
        // cards, never to a stale one.
        // Every open run is held with a `live` slot: the board omits `live`
        // until a run's first batch lands, and a binding that reads an absent
        // key subscribes to nothing, so the agent row and the running card
        // would never follow the first batch. An empty slot (null) reads as
        // "no batch yet" everywhere, and it also clears the counts a settled
        // run left in the slot a new run now takes. The same holds one level
        // down: a run's `live` omits its total and its current file until the
        // runner gives them, so each is held empty (null) too, and an answer
        // that first adds either reaches the row and the card even when the
        // done count has not moved. An empty total or file reads as absent.
        // A run's cycle is held the same way: its `context` carries a
        // `cycleId` slot (null when the board serves none), so the active
        // cycle's span names a run whose cycle a later read first serves.
        // Only `context.cycleId` is read from an open run, and null reads as
        // no cycle.
        vanX.replace(state.openRuns, () =>
          (events.openRuns ?? []).map((run) => ({
            ...run,
            context: { ...run.context, cycleId: run.context?.cycleId ?? null },
            live:
              run.live === undefined || run.live === null
                ? null
                : {
                    ...run.live,
                    total: run.live.total ?? null,
                    currentFile: run.live.currentFile ?? null,
                  },
          })),
        );
        openRunsReplaced.val += 1;
        markSynced();
      } catch {
        // Keep the last-known feed visible.
      }
    }

    // The workspace's anchored reads of one project's runs — by `cycleId`
    // (the `→ Runs` boundary) and by `release` (the release band's count and
    // the Runs tab's release filter) — share the one events route.
    function anchoredEventsUrl(projectKey, anchor, value) {
      return `/api/v2/events?project=${encodeURIComponent(projectKey)}&${anchor}=${encodeURIComponent(value)}`;
    }

    // The Runs tab's release-filtered feed: exactly the runs filed under the
    // URL's release. A failed read keeps the last answer for the SAME release.
    async function refetchReleaseRuns() {
      const projectKey = state.route.projectKey;
      const release = state.runsRelease;
      if (state.route.page !== "workspace" || release === null) return;
      let body;
      try {
        body = await getJson(anchoredEventsUrl(projectKey, "release", release));
      } catch {
        return;
      }
      if (state.route.projectKey !== projectKey || state.runsRelease !== release) return;
      setIfChanged(releaseRuns, { projectKey, release, events: Array.isArray(body.events) ? body.events : [] });
    }

    // The Workflow tab's History: the project's releases, each with its
    // release workflow and the ids of its waves' CRs, read while the tab is
    // open on the same frames that refresh its plans. A failed read keeps the
    // last answer for the SAME project.
    async function refetchHistory() {
      const projectKey = state.route.projectKey;
      if (state.route.page !== "workspace") return;
      let body;
      try {
        body = await getJson(`/api/v2/projects/${encodeURIComponent(projectKey)}/history`);
      } catch {
        return;
      }
      if (state.route.projectKey !== projectKey) return;
      setIfChanged(historyReleases, {
        projectKey,
        releases: Array.isArray(body.releases) ? body.releases : [],
        // Every CR the project closed over a red pre-merge gate, with the
        // reason its closer gave — shown on that CR's row.
        acceptedFailingGates: Array.isArray(body.acceptedFailingGates) ? body.acceptedFailingGates : [],
      });
    }
    // Whichever way the Workflow tab opens — its tab, the landing, a jump
    // from another tab — History is read as it opens.
    van.derive(() => {
      if (state.route.page === "workspace" && state.workspaceTab === "Workflow") void refetchHistory();
    });

    // CR-CRU-011 §S3 — the Workflow tab's plan slice (the C1 project-scoped
    // route). Fetched on every refetch tick while a workspace is open, so the
    // active todo view refreshes over the SAME SSE/poll cadence as the feed.
    // Guarded separately from the core slice: a plans failure never poisons
    // projects/agents/events, and reachability stays the watchdog's concern.
    // CR-CRU-026 §S3.2 — surface-aware: a workspace stays on the C1
    // project-scoped route; every other surface (home) reads the additive
    // global `GET /api/v2/plans` (all non-archived projects' plans), so the
    // home timeline gets declared plan data over the same refetch cadence.
    async function refetchPlans() {
      const url =
        state.route.page === "workspace"
          ? `/api/v2/projects/${encodeURIComponent(state.route.projectKey)}/plans`
          : "/api/v2/plans";
      try {
        const body = await getJson(url);
        vanX.replace(state.plans, () => body.plans ?? []);
      } catch {
        // Keep the last-known plans visible while the route is unreachable.
      }
    }

    // CR-CRU-014 §S3 — the Roadmap tab's queue + releases slices, plus
    // CR-CRU-078 §S9's release-proposals slice. Only a workspace has a scoped
    // queue/release ledger; on home all three stay empty.
    // Guarded independently of core/plans so a queue hiccup never poisons
    // the rest of the surface, and the last-known table survives a blip.
    async function refetchRoadmap() {
      if (state.route.page !== "workspace") {
        vanX.replace(state.queue, () => []);
        vanX.replace(state.releases, () => []);
        vanX.replace(state.releaseProposals, () => []);
        return;
      }
      const key = encodeURIComponent(state.route.projectKey);
      let goalsDone = null;
      try {
        const body = await getJson(`/api/v2/projects/${key}/queue`);
        vanX.replace(state.queue, () => body.entries ?? []);
        goalsDone = refetchGoals(state.route.projectKey, body.entries ?? []);
      } catch {
        // Keep the last-known queue visible while the route is unreachable.
      }
      try {
        const body = await getJson(`/api/v2/projects/${key}/releases`);
        vanX.replace(state.releases, () => body.releases ?? []);
      } catch {
        // Keep the last-known releases visible while the route is unreachable.
      }
      try {
        // CR-CRU-078 §S9 / CR-CRU-091 §S8 — the strip's second read, on the
        // SAME path and cadence as the ledger above so the two halves of one
        // sequence can never be a tick apart. Its own try/catch: the reads
        // fail INDEPENDENTLY, and shipped gates with proposals unavailable is
        // a legitimate degraded strip (never the AC19 empty state, which
        // means nothing is registered at all).
        const body = await getJson(`/api/v2/projects/${key}/release-proposals`);
        vanX.replace(state.releaseProposals, () => body.proposals ?? []);
      } catch {
        // Degraded, not broken: keep the last-known proposals and leave
        // state.releases entirely alone. No sentinel, no error state — this
        // cycle renders nothing, and a banner over working data is precisely
        // what §S9 forbids.
      }
      if (state.route.page === "workspace" && encodeURIComponent(state.route.projectKey) === key) {
        roadmapLanded.val = state.route.projectKey;
      }
      await refetchAnalytics();
      await goalsDone;
    }

    // The project's goals, read once with a queue that names one, and so again
    // whenever the queue is read anew; never goal by goal. An answer that lands
    // after the page moved to another project is dropped.
    async function refetchGoals(projectKey, entries) {
      if (!entries.some((entry) => typeof entry?.goal === "string" && entry.goal.trim() !== "")) return;
      let read = null;
      try {
        const body = await getJson(`/api/v2/projects/${encodeURIComponent(projectKey)}/goals`);
        if (Array.isArray(body?.goals)) read = { goals: body.goals, undescribed: Array.isArray(body.undescribed) ? body.undescribed : [] };
      } catch {
        // A failed read is shown, not hidden: each card says its summary can't be read now.
        read = null;
      }
      if (state.route.page !== "workspace" || state.route.projectKey !== projectKey) return;
      goalsRead.val = read;
    }

    // CR-CRU-022 §S5 — the release the Roadmap focuses, by the strip's own
    // rule (the user's pick, else the release in progress). Read here, off the
    // same two slices the strip joins, so band and strip cannot disagree.
    function focusedReleaseLabel() {
      const gates = L.releaseStripGates(
        Array.from(state.releases),
        Array.from(state.releaseProposals),
      );
      const at = L.releaseStripFocusIndex(gates, roadmapFocusedVersion());
      return at >= 0 && gates[at].version !== "" ? gates[at].version : undefined;
    }

    // CR-CRU-022 §S2–§S5 — the three analytics reads. Each body is accepted
    // only when it has the shape its route answers, so a degraded or foreign
    // response draws nothing rather than a band of undefineds. A failed read
    // keeps the last-known value for the SAME release; a different release
    // never inherits another's numbers. The velocity read answers the
    // project's week with or without a release: with no release in focus a
    // body holding the week alone is a good answer.
    const isVelocityBody = (body, release) => {
      if (body === null || typeof body !== "object") return false;
      if (release === undefined) return body.week !== null && typeof body.week === "object";
      return body.release === release && Array.isArray(body.days) && typeof body.sampleDays === "number";
    };
    // The project's part of a velocity answer, with no release's figure in it:
    // what the card keeps while a new release's read is under way, or failed.
    const projectVelocity = (body) =>
      body === null
        ? null
        : {
            week: body.week,
            lastWeek: body.lastWeek,
            weeks: body.weeks,
            inProgress: body.inProgress,
            flow: body.flow,
          };
    const isBurndownBody = (body, release) =>
      body !== null && typeof body === "object" && body.release === release &&
      typeof body.committedPoints === "number" && Array.isArray(body.points);
    const isForecastBody = (body, release) =>
      body !== null && typeof body === "object" && body.release === release &&
      typeof body.status === "string";

    // The newest release-gate snapshot filed under `release`, by its
    // timestamp; null when the read holds none for it.
    const newestReleaseGate = (body, release) => {
      const rows = Array.isArray(body?.milestones) ? body.milestones : [];
      let newest = null;
      for (const row of rows) {
        if (row?.label !== release || row.releaseGate === null || typeof row.releaseGate !== "object") continue;
        if (newest === null || (row.timestamp ?? 0) > (newest.timestamp ?? 0)) newest = row;
      }
      return newest === null ? null : newest.releaseGate;
    };

    async function refetchAnalytics() {
      if (state.route.page !== "workspace") {
        velocityData.val = null;
        releaseAnalytics.val = null;
        return;
      }
      const projectKey = state.route.projectKey;
      const base = `/api/v2/projects/${encodeURIComponent(projectKey)}/analytics`;
      const release = focusedReleaseLabel();
      // The project's week is read whatever the focus; a release in focus adds
      // its line. When the focus moves, the last release's figures go at once,
      // and the project's week stays while the new read is under way.
      const heldVelocity = velocityData.val;
      const sameVelocity = heldVelocity !== null && heldVelocity.release === release;
      if (heldVelocity !== null && !sameVelocity) setIfChanged(velocityData, projectVelocity(heldVelocity));
      let velocity = sameVelocity ? heldVelocity : projectVelocity(heldVelocity);
      try {
        const body = await getJson(
          release === undefined ? `${base}/velocity` : `${base}/velocity?release=${encodeURIComponent(release)}`,
        );
        if (isVelocityBody(body, release)) velocity = release === undefined ? projectVelocity(body) : body;
        else velocity = projectVelocity(velocity);
      } catch {
        // Unreachable: keep the last-known velocity of the SAME release, and of
        // another release only the project's week.
      }
      if (release === undefined) {
        if (state.route.projectKey !== projectKey || focusedReleaseLabel() !== undefined) return;
        setIfChanged(velocityData, velocity);
        releaseAnalytics.val = null;
        return;
      }
      const query = `release=${encodeURIComponent(release)}`;
      const held = releaseAnalytics.val;
      const same = held !== null && held.projectKey === projectKey && held.release === release;
      let burndown = same ? held.burndown : null;
      let forecast = same ? held.forecast : null;
      try {
        const body = await getJson(`${base}/burndown?${query}`);
        burndown = isBurndownBody(body, release) ? body : null;
      } catch {
        // Unreachable, or no CR was ever planned into this release (404).
      }
      try {
        const body = await getJson(`${base}/forecast?${query}`);
        forecast = isForecastBody(body, release) ? body : null;
      } catch {
        // Same as above: the band states only what was answered.
      }
      // How many runs verify the release: the by-release read, counted.
      let verifiedRuns = same ? held.verifiedRuns : null;
      try {
        const body = await getJson(anchoredEventsUrl(projectKey, "release", release));
        verifiedRuns = Array.isArray(body.events) ? body.events.length : null;
      } catch {
        // Keep the last-known count of the SAME release while unreachable.
      }
      // The release's gate: the newest release-gate snapshot filed under it,
      // read by its label so the answer holds this release's records alone.
      let gate = same ? held.gate : null;
      try {
        const body = await getJson(
          `/api/v2/projects/${encodeURIComponent(projectKey)}/milestones?type=release-gate&label=${encodeURIComponent(release)}`,
        );
        gate = newestReleaseGate(body, release);
      } catch {
        // Keep the last-known gate of the SAME release while unreachable.
      }
      if (state.route.projectKey !== projectKey || focusedReleaseLabel() !== release) return;
      setIfChanged(velocityData, velocity);
      setIfChanged(releaseAnalytics, { projectKey, release, burndown, forecast, verifiedRuns, gate });
    }

    // The Indices tab's scope: the one chosen, else the release in focus;
    // null when there is neither.
    function indicesScopeShown() {
      const chosen = indicesScope.val;
      if (chosen !== null) return chosen;
      const release = focusedReleaseLabel();
      return release === undefined ? null : { kind: "release", release };
    }

    // The activity read's query for a scope and a grouping (`by` is always
    // sent: without it the board answers no groups).
    function indicesQuery(scope, by) {
      const q = new URLSearchParams();
      if (scope.kind === "cr") q.set("cr", scope.cr);
      else {
        q.set("release", scope.release);
        if (scope.kind === "wave") q.set("wave", scope.wave);
      }
      q.set("by", by);
      return q.toString();
    }

    // What the Indices tab shows now, as the key its read is held under; null
    // while the tab is not shown or has no scope.
    function indicesKey() {
      if (state.route.page !== "workspace" || state.route.indices !== true) return null;
      const scope = indicesScopeShown();
      return scope === null ? null : `${state.route.projectKey}?${indicesQuery(scope, indicesBy.val)}`;
    }

    const isActivityBody = (body) =>
      body !== null && typeof body === "object" &&
      body.indices !== null && typeof body.indices === "object" &&
      body.spend !== null && typeof body.spend === "object";

    // The Indices tab's one read: its scope's indices and its spend by the
    // chosen grouping. Only while the tab is shown; an answer that lands after
    // the scope or grouping moved on is dropped, and a failed read says so.
    let indicesAsked = null;
    async function refetchIndices() {
      const key = indicesKey();
      if (key === null) return;
      const projectKey = state.route.projectKey;
      const query = indicesQuery(indicesScopeShown(), indicesBy.val);
      indicesAsked = key;
      let next;
      try {
        const body = await getJson(`/api/v2/projects/${encodeURIComponent(projectKey)}/analytics/activity?${query}`);
        next = isActivityBody(body) ? { key, read: body } : { key, error: "the board's answer held no indices" };
      } catch (err) {
        next = { key, error: err instanceof Error ? err.message : String(err) };
      }
      if (indicesAsked !== key || indicesKey() !== key) return;
      setIfChanged(indicesHeld, next);
    }

    // SSE client with watchdog (§S5): data frames (hello/changes) prove
    // liveness via onopen/onmessage; the server's comment keep-alives never
    // reach EventSource handlers, so during quiet periods liveness rests on
    // the watchdog probing /api/v2/health after >20s of silence — only a
    // failing probe flips the pill. Poll fallback every 5s when SSE is
    // unavailable.
    let lastFrameAt = Date.now();
    let sse = null;
    let pollTimer = null;
    let streamErrored = false; // the stream has failed at least once

    function connectStream() {
      if (sse !== null) return; // one live EventSource, however many callers race
      if (typeof EventSource === "undefined") {
        startPolling();
        return;
      }
      sse = new EventSource("/api/stream");
      sse.onopen = () => {
        lastFrameAt = Date.now();
        stopPolling();
        // The stream's first open follows the boot refresh, which already
        // read every slice: reading them again would read each resource
        // twice per load. An open after an error is a reconnect — frames may
        // have been missed while the stream was down — so it reads them all.
        if (streamErrored) refetch();
      };
      sse.onmessage = (event) => {
        lastFrameAt = Date.now();
        const type = streamFrameType(event);
        timelineOnFrame(type, streamFrameProject(event));
        if (type === "quota") {
          void refetchQuota();
          return;
        }
        const slices = FRAME_SLICES[type];
        if (slices !== undefined) refetch(slices);
      };
      sse.onerror = () => {
        streamErrored = true;
        startPolling(); // §S5 poll fallback while SSE is down
        if (sse !== null && sse.readyState === EventSource.CLOSED) {
          sse.close();
          sse = null;
          setTimeout(connectStream, L.intervals.reconnectMs); // auto-recover on reconnect
        }
      };
    }

    // The `type` of a stream frame's `data: {"type":…}` line, or undefined when
    // the frame carries no parseable type.
    function streamFrameType(event) {
      return streamFrameOf(event)?.type;
    }

    // The project a stream frame names, or undefined when it names none.
    function streamFrameProject(event) {
      const key = streamFrameOf(event)?.projectKey;
      return typeof key === "string" ? key : undefined;
    }

    function streamFrameOf(event) {
      try {
        const frame = JSON.parse(event.data);
        return frame !== null && typeof frame === "object" ? frame : undefined;
      } catch {
        return undefined; // Not a typed frame: it names nothing to refresh.
      }
    }

    function startPolling() {
      if (pollTimer !== null) return;
      pollTimer = setInterval(refetch, L.intervals.pollMs);
    }

    function stopPolling() {
      if (pollTimer !== null) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    }

    async function watchdogTick() {
      if (Date.now() - lastFrameAt <= L.intervals.silenceMs) return;
      try {
        const res = await fetch("/api/v2/health");
        if (res.ok) {
          lastFrameAt = Date.now();
          if (!state.backendUp) {
            state.backendUp = true; // auto-recover
            refetch();
            if (sse === null) connectStream();
          }
          return;
        }
        state.backendUp = false;
      } catch {
        state.backendUp = false;
      }
    }

    // ── Helpers ─────────────────────────────────────────────────────────
    const rel = (ts) => L.relativeTime(ts, Date.now());

    function syncedStamp() {
      return state.lastSynced === null
        ? "never synced"
        : `last synced ${rel(state.lastSynced)}`;
    }

    function greyed(cls) {
      return () => (state.backendUp ? cls : `${cls} greyed`);
    }

    function activeFilters() {
      const projectKey =
        state.route.page === "workspace" ? state.route.projectKey : state.selectedProject;
      return { projectKey, agentId: state.selectedAgent };
    }

    function visibleEvents() {
      // CR-CRU-011 §S1/§S2 (DRIFT-4) — lifecycle events are data for runtime
      // computation and the workflow lens, never Runs-timeline cards.
      return L.filterEvents(state.events, activeFilters()).filter(
        (e) => e.kind !== "lifecycle",
      );
    }

    function visibleAgents() {
      // Agents carry projectKey/agentId too — same filter shape applies.
      return L.filterEvents(state.agents, { projectKey: activeFilters().projectKey });
    }

    function currentProject() {
      return state.projects.find((p) => p.key === state.route.projectKey) ?? null;
    }

    function uptimeLabel(seconds) {
      const s = Math.max(0, Math.floor(seconds));
      if (s < 60) return `${s}s`;
      if (s < 3600) return `${Math.floor(s / 60)}m`;
      return `${Math.floor(s / 3600)}h`;
    }

    // ── Components ──────────────────────────────────────────────────────
    // §S5.4 (CR-CRU-007) — server-liveness fidelity on BOTH surfaces:
    // healthy·live / healthy·up <duration>, unreachable·retrying… — never
    // version or event counts.
    const HealthPill = () =>
      span(
        {
          "data-testid": "health-pill",
          class: () => `app-chip app-health${state.backendUp ? "" : " down"}`,
        },
        span({ class: () => `app-dot ${state.backendUp ? "g" : "r"}` }),
        () => {
          if (!state.backendUp) return "server unreachable · retrying…";
          const up = state.health?.uptime_s;
          return typeof up === "number"
            ? `server healthy · up ${uptimeLabel(up)}`
            : "server healthy · live";
        },
      );

    // ── §S4.6 (CR-CRU-007) — density toggle: comfortable / compact / ultra,
    // independent of the drill-in's Detail↔Density switch. Persisted under
    // localStorage "crucible.density.mode"; the root class
    // `app-density-<mode>` on <html> drives row spacing (styles.css).
    const DENSITY_MODES = ["comfortable", "compact", "ultra"];
    const DENSITY_STORAGE_KEY = "crucible.density.mode";
    const storedDensity = window.localStorage.getItem(DENSITY_STORAGE_KEY);
    const densityMode = van.state(
      DENSITY_MODES.includes(storedDensity) ? storedDensity : "comfortable",
    );

    van.derive(() => {
      const root = document.documentElement;
      for (const known of DENSITY_MODES) root.classList.remove(`app-density-${known}`);
      root.classList.add(`app-density-${densityMode.val}`);
    });

    const DensityToggle = () =>
      button(
        {
          "data-testid": "density-toggle",
          "data-density": () => densityMode.val,
          class: "app-chip app-density-toggle",
          title: "row density",
          onclick: () => {
            const next =
              DENSITY_MODES[(DENSITY_MODES.indexOf(densityMode.val) + 1) % DENSITY_MODES.length];
            densityMode.val = next;
            window.localStorage.setItem(DENSITY_STORAGE_KEY, next);
          },
        },
        () => `density: ${densityMode.val}`,
      );

    // CR-CRU-122 §S1 — the ONE loading spinner in the app: a single element,
    // spun by the `app-spin` keyframes in styles.css, rendered inline wherever
    // a user-initiated wait on the backend is in flight (run detail's first
    // fetch, a suite's lazy-load, and the three project-manager actions).
    // It FOLLOWS `app-run-pulse`'s convention — a semantic class plus its own
    // keyframes — without reusing it: a pulse says "this is happening live",
    // a spinner says "wait, this is loading". Defined once and called at every
    // site; a per-site copy would be a second source of the same signal.
    const Spinner = () => span({ "data-testid": "spinner", class: "app-spinner" });

    // The run detail's loading line: the spinner beside its words. A run's
    // page shows it while its detail is read, and a run's coverage file table
    // shows the same line while its files are read.
    const RunLoadingLine = () => div({ class: "app-empty" }, Spinner(), " loading run detail…");

    // Shared app logo — the workspace top bar renders the SAME element/class/
    // text as home (§S5 fidelity #6).
    const Logo = () =>
      a(
        {
          class: "app-logo",
          href: "/",
          onclick: (e) => {
            e.preventDefault();
            navigate("/");
          },
        },
        "⚒ Crucible ",
        span("v2"),
      );

    // §S5.1 — title bar: logo + slogan + Health Pill ONLY (no project chips,
    // no density toggle — §S5 fidelity #3: the toggle lives in pane headers).
    const TopBar = () =>
      div(
        { "data-testid": "app-topbar", class: "app-top" },
        Logo(),
        span({ class: "app-slogan" }, "where agentic TDD forges green"),
        HealthPill(),
      );

    // §S5.1 — projects row: canonical badge (name + type badge + liveness
    // dot); click drills down to /p/<key>, never filters.
    const ProjectBadge = (project) =>
      button(
        {
          "data-testid": "project-badge",
          class: `app-chip app-badge ${project.active === false ? "inactive" : "active"}`,
          onclick: () => navigate(`/p/${encodeURIComponent(project.key)}`),
        },
        span({ class: `app-dot ${project.active === false ? "o" : "g"}` }),
        project.name || project.key,
        span({ class: "app-type-badge" }, project.type),
      );

    const ProjectsRow = () =>
      div(
        { "data-testid": "projects-row", class: "app-top app-projects-row" },
        () =>
          div(
            { class: "app-badge-flow" },
            L.orderProjects([...state.projects]).map(ProjectBadge),
          ),
        // ⚙ manage chip — opens the Projects manager slide-over (CR-CRU-012
        // §S2, F12) at /manage.
        button(
          {
            "data-testid": "manage-chip",
            class: "app-chip",
            title: "manage projects",
            onclick: () => navigate("/manage"),
          },
          "⚙",
        ),
      );

    // §S5.1 — filter pulldown lives in the timeline pane's own header and
    // filters the collective home timeline in place (route stays "/").
    const FilterPulldown = () =>
      select(
        {
          "data-testid": "filter-pulldown",
          class: "app-filter",
          onchange: (e) => {
            state.selectedProject = e.target.value === "" ? null : e.target.value;
          },
        },
        option({ value: "", selected: state.selectedProject === null }, "All projects"),
        [...state.projects].map((p) =>
          option({ value: p.key, selected: state.selectedProject === p.key }, p.name || p.key),
        ),
      );

    // Card treatment (user-directed polish): agent rows share the project-card
    // family. §S5.2 — every agent row is a ⌁-marked (heat-amber) sub-row now,
    // rendered only inside the workspace Project pane; click filters the
    // visible timeline to that agent, in place.
    const AgentRow = (agent) => {
      const glyph = L.livenessGlyph(agent);
      const busy = agent.liveness === "online" && agent.status === "busy";
      return div(
        {
          "data-testid": "agent-row",
          // CR-CRU-123 §S1 — the streaming join is read INSIDE this reactive
          // binding, deliberately not hoisted beside `busy` above: both would
          // satisfy the AC today (the rows rebuild on every poll), but only
          // the binding re-runs when the `openRuns` slice itself changes.
          // Reading `openRunsReplaced` re-evaluates the mark on every
          // replacement of the open-run slice, whatever the join read before.
          class: () => {
            void openRunsReplaced.val;
            return `app-agent-row app-card app-agent-subrow${glyph.tombstone ? " tombstoned" : ""}${
              state.selectedAgent === agent.agentId ? " on" : ""
            }${isStreamingAgent(agent) ? " app-agent-streaming" : ""}${
              shownSession(agent.agentId) !== null ? " app-agent-has-session" : ""
            }`;
          },
          onclick: () => {
            state.selectedAgent =
              state.selectedAgent === agent.agentId ? null : agent.agentId;
          },
        },
        span(
          { class: "app-agent-id" },
          span({ class: "app-agent-glyph" }, "⌁ "),
          glyph.tombstone
            ? span("⚰ ")
            : span({ class: `app-dot ${busy ? "r" : glyph.cls}` }),
          // The name, the runtime and the last-seen line each re-read on every
          // replacement of the agents, so a key the agent's record did not
          // hold when the card was built is shown once a read serves it.
          // On a card with a session the name is drawn whole: too long for its
          // line, it goes on to the next at a hyphen (`fitAgentCard`).
          span(
            { class: "app-agent-name" },
            span({ class: "app-agent-name-text" }, () => {
              void agentsReplaced.val;
              return agent.identity?.displayName ?? agent.agentId;
            }),
          ),
        ),
        // Storyboard F27 — a card with a session says, beside the name, when
        // its agent was last heard; its message and running time move into
        // the opened card.
        // Spaces keep the card's words apart in its text; a grid draws none.
        " ",
        () => (shownSession(agent.agentId) === null ? "" : AgentHeard(agent)),
        " ",
        // Between runs the server serves the agent's composed idle line (role,
        // binding, last run and its age); while a run is open it serves none,
        // and the row reads the agent's own message. CR-CRU-200 §S4 — while
        // the agent's newest live-carrying open run streams, the row reads its
        // `running …` line instead, re-read as `events` frames move the slice.
        // A card with a session draws none of it (storyboard F27).
        () => shownSession(agent.agentId) !== null ? "" : span(
          { class: "app-agent-rest" },
          span(
            { class: "app-agent-msg" },
            // Reading both counters re-evaluates the line on every replacement
            // of the open-run slice and of the agents, so a key the records did
            // not hold when the line last ran is still read once it arrives.
            // A line whose text is unchanged keeps its node, so its hover title
            // and a selection in it survive the frame.
            (dom) => {
              void openRunsReplaced.val;
              void agentsReplaced.val;
              const line = agentLiveLine(agent) ?? agent.idleLine ?? (agent.message || "—");
              return keepSameLine(dom, line);
            },
          ),
          // CR-CRU-011 §S2 — server-computed runtime: live rows tick with each
          // refetched runtime_ms; tombstoned rows render the sealed value.
          // An absent runtime or last seen binds an empty text node, never null:
          // a binding that returns null drops its node for good. The figure is
          // its own box, so it is drawn whole or not at all.
          () => {
            void agentsReplaced.val;
            return typeof agent.runtime_ms === "number"
              ? span(
                  { "data-testid": "agent-runtime", class: "app-card-meta" },
                  span({ class: "app-figure" }, fmtDuration(agent.runtime_ms)),
                )
              : "";
          },
        ),
        // Small last-seen / died-ago line (card-meta family), on a card
        // without a session; a card with one says when it was heard instead.
        () => {
          void agentsReplaced.val;
          if (shownSession(agent.agentId) !== null) return "";
          return glyph.tombstone
            ? span({ class: "app-card-meta" }, `died ${glyph.diedAgo}`)
            : agent.lastSeen !== undefined
              ? span({ class: "app-card-meta" }, `seen ${rel(agent.lastSeen)}`)
              : "";
        },
        // The agent's newest session, once a read has served one; a session
        // read again unchanged keeps its node, so the focus on its toggle
        // survives the read. A changed session is drawn anew, and its toggle
        // takes back the keyboard's focus the old one held, once the new block
        // is in place and only if nothing else has taken it meanwhile.
        (dom) => {
          const session = shownSession(agent.agentId);
          if (session === null) return "";
          const key = JSON.stringify(session);
          if (dom?.nodeType === 1 && sessionBlockKeys.get(dom) === key) return dom;
          const focused = document.activeElement;
          const toggleHadFocus =
            dom?.nodeType === 1 &&
            focused !== null &&
            dom.contains(focused) &&
            focused.matches('[data-testid="session-toggle"]');
          const block = SessionBlock(session, agent);
          sessionBlockKeys.set(block, key);
          scheduleCardFit(block);
          if (toggleHadFocus) {
            // The old block leaves the page once this binding returns.
            queueMicrotask(() => {
              const now = document.activeElement;
              if (now !== null && now !== document.body && now !== focused) return;
              block.querySelector('[data-testid="session-toggle"]')?.focus({ preventScroll: true });
            });
          }
          return block;
        },
      );
    };

    // ── An agent's session on its card ─────────────────────────────────────
    // Compact: its state, role, cycle, model and time so far; then its tokens
    // and cost against its cap. ▾ expands it in place to the whole session.
    // What nobody reported is named: `state unknown`, `model unknown`, …
    // (storyboard F27). Reported text is drawn as text.
    const sessionBlockKeys = new WeakMap();
    const UNKNOWN = "unknown";
    const unknownOf = (fact) => `${fact} unknown`;

    // Storyboard F27 — when the agent of a card with a session was last
    // heard: `heard just now`, `heard 12s ago` (`12s ago` where the longer
    // form has no room); `quiet for 7m` for an agent the board reads stale,
    // in full ink; `not heard for 7m` for one it has lost.
    const AgentHeard = (agent) => {
      const kind = () => (agent.liveness === "tombstoned" ? "lost" : agent.liveness === "stale" ? "quiet" : "heard");
      // Its card is fitted again only when the words change in kind or length.
      let shape = null;
      let heard = null;
      heard = span(
        { "data-testid": "agent-heard", class: () => {
          void agentsReplaced.val;
          return `app-agent-heard app-agent-heard-${kind()}`;
        } },
        () => {
          void agentsReplaced.val;
          void runTickNow.val;
          const k = kind();
          if (agent.lastSeen === undefined) return "";
          const words =
            k === "lost"
              ? `not heard for ${fmtLength(Date.now() - agent.lastSeen)}`
              : k === "quiet"
                ? `quiet for ${fmtLength(Date.now() - agent.lastSeen)}`
                : rel(agent.lastSeen);
          if (`${k} ${words.length}` !== shape) {
            shape = `${k} ${words.length}`;
            scheduleCardFit(() => heard);
          }
          return k === "heard" ? span(span({ class: "app-agent-heard-word" }, "heard "), words) : words;
        },
      );
      return heard;
    };
    const fmtUsd = (usd) => `$${usd.toFixed(2)}`;

    // How a cost is billed, by one rule on the agent's card, its cycle and the
    // indices: "true" for a plan's notional cost, "false" for billed work (and
    // every figure a harness reported), and "unknown" when nobody said how the
    // work is billed. The words a cost's dollars carry follow the same rule.
    const costBilling = (cost) =>
      cost.source === "harness" || cost.notional === false ? "false" : cost.notional === true ? "true" : "unknown";
    const costBillingWords = (cost) => {
      const billing = costBilling(cost);
      if (billing === "true") return span({ class: "app-session-faint" }, " notional");
      if (billing === "unknown") return span({ class: "app-session-faint" }, " billing unknown");
      return "";
    };
    const costWords = (cost) => [
      costBillingWords(cost),
      cost.source === "harness" ? span({ class: "app-session-faint" }, " harness's") : "",
    ];
    const costTitle = (cost) => (cost.source === "board" ? "the board's cost" : "the cost the harness reported");

    function fmtTokens(n) {
      if (n < 1000) return String(Math.round(n));
      if (n < 10_000) return `${(n / 1000).toFixed(1)}k`;
      if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
      return `${(n / 1_000_000).toFixed(1)}M`;
    }

    function sessionStateText(s) {
      if (s.status === "abandoned") return "abandoned";
      if (s.status === "ended") return s.endState ?? "ended";
      return s.latestState?.state ?? unknownOf("state");
    }

    function sessionCycleText(s) {
      const at = s.attribution;
      if (at?.scope === "cycle") return String(at.cycleId);
      if (at?.scope === "cr") return String(at.cr);
      return "project";
    }

    // Time so far: to now while open, to its end once ended, and to its last
    // sign of life once abandoned.
    function sessionElapsed(s) {
      if (s.status === "open") {
        let last = null;
        let elapsed = null;
        elapsed = span({ "data-testid": "session-elapsed" }, () => {
          void runTickNow.val;
          const words = fmtLength(Date.now() - s.startedAt);
          // Its card is fitted again only when the words change in length.
          if (words.length !== last) scheduleCardFit(() => elapsed);
          last = words.length;
          return words;
        });
        return elapsed;
      }
      const end = s.status === "ended" ? (s.endedAt ?? s.lastSeen) : s.lastSeen;
      return span({ "data-testid": "session-elapsed" }, fmtLength(end - s.startedAt));
    }

    // The cost, whose figure it is, and whether it is notional.
    function sessionSpend(cost) {
      if (cost === null) return span({ "data-testid": "session-spend" }, unknownOf("spend"));
      return span(
        {
          "data-testid": "session-spend",
          class: "app-session-cost",
          "data-cost-source": cost.source,
          "data-notional": costBilling(cost),
          title: costTitle(cost),
        },
        span({ class: "app-figure" }, fmtUsd(cost.usd)),
        costWords(cost),
      );
    }

    // The newest streaming run of an agent, while one goes; else null.
    function agentLiveRun(agent) {
      let newest = null;
      for (const run of state.openRuns) {
        if (run.projectKey !== state.route.projectKey || run.agentId !== agent.agentId) continue;
        if (run.live === undefined || run.live === null) continue;
        if (newest === null || run.startedAt > newest.startedAt) newest = run;
      }
      return newest;
    }
    const liveRunFile = (live) =>
      typeof live.currentFile === "string" && live.currentFile !== "" ? live.currentFile : null;
    const liveOfWords = (live) =>
      liveHasTotal(live) ? `${live.completed} of ${live.total}` : `${live.completed} done`;

    const SessionBlock = (s, agent) => {
      const cost = L.sessionCost(s);
      const tokens = L.sessionTokens(s);
      const capUsd = s.cap?.costUsd;
      const sep = () => span({ class: "app-session-sep" }, "·");
      // Each part of the session's line is one box with the dot before it, so
      // the line wraps only between parts and a part that gives way takes its
      // dot with it (`fitAgentCard`).
      const part = (cls, ...children) => span({ class: `app-session-part ${cls}` }, ...children);
      return div(
        { "data-testid": "agent-session", "data-session-id": s.id, class: "app-session" },
        div(
          { class: "app-session-line app-session-who" },
          part("", span({ "data-testid": "session-state", class: "app-session-state" }, sessionStateText(s))),
          part("", sep(), span({ "data-testid": "session-role" }, s.role ?? unknownOf("role"))),
          part("", sep(), span({ "data-testid": "session-cycle" }, sessionCycleText(s))),
          part(
            "app-session-part-model",
            sep(),
            span({ "data-testid": "session-model", title: s.model ?? unknownOf("model") }, s.model ?? unknownOf("model")),
          ),
          part("app-session-part-time", sep(), sessionElapsed(s)),
        ),
        // Only while a run of its agent streams: its count, on a line of its
        // own; the file it is at is in its title and in the opened card.
        () => {
          void openRunsReplaced.val;
          const run = agentLiveRun(agent);
          if (run === null) return "";
          const file = liveRunFile(run.live);
          return div(
            {
              "data-testid": "session-run",
              class: "app-session-line app-session-run",
              ...(file === null ? {} : { title: file }),
            },
            `running ${liveOfWords(run.live)}`,
          );
        },
        div(
          { class: "app-session-line app-session-spend-line" },
          tokens !== null
            ? span({ class: "app-session-tokens" }, span({ class: "app-figure" }, fmtTokens(tokens.total)), " tok")
            : "",
          // The cost, its cap and over cap are one part: it goes on to the
          // next line whole, with its figure.
          span(
            { class: "app-session-part app-session-cost-part" },
            tokens !== null ? sep() : "",
            sessionSpend(cost),
            Number.isFinite(capUsd)
              ? span(span({ class: "app-session-faint" }, " / "), span({ "data-testid": "session-cap" }, fmtUsd(capUsd)))
              : "",
            cost?.over === true
              ? span({ "data-testid": "session-over-cap", class: "app-session-over" }, " over cap")
              : "",
          ),
          button(
            {
              type: "button",
              "data-testid": "session-toggle",
              class: "app-session-toggle",
              "aria-label": () => (expandedSessions.val.has(s.id) ? "hide the session" : "show the whole session"),
              title: () => (expandedSessions.val.has(s.id) ? "hide the session" : "show the whole session"),
              "aria-expanded": () => (expandedSessions.val.has(s.id) ? "true" : "false"),
              onclick: (e) => {
                // ▾ opens the session, never selects the agent.
                e.stopPropagation();
                toggleSession(s);
              },
            },
            () => (expandedSessions.val.has(s.id) ? "▴" : "▾"),
          ),
        ),
        () => (expandedSessions.val.has(s.id) ? SessionDetail(s, cost, tokens, agent) : ""),
      );
    };

    // A recent reported event: start, a state change, a run, a spend report, or end.
    function sessionActionText(entry) {
      if (entry.kind === "start") return "started";
      if (entry.kind === "end") return `ended ${entry.endState ?? ""}`.trim();
      if (entry.kind === "state") {
        return `${entry.state ? `state: ${entry.state}` : unknownOf("state")}${entry.message ? ` — ${entry.message}` : ""}`;
      }
      // A spend report is the running total so far, shown once in the spend
      // row, so the action says only that one arrived.
      if (entry.kind === "spend") return "spend reported";
      return String(entry.kind);
    }

    const SessionDetail = (s, cost, tokens, agent) => {
      // A part of a row is one box: a row that goes on to a second line
      // breaks between its parts, never inside one (`effort unknown` stays
      // whole). A part wider than the whole row still wraps inside it.
      const piece = (...children) => span({ class: "app-session-piece" }, ...children);
      const field = (name, value) =>
        span({ "data-testid": `session-${name}`, class: "app-session-value app-session-piece" }, value ?? unknownOf(name));
      const row = (label, ...parts) =>
        div({ class: "app-session-row" }, span({ class: "app-session-label" }, label), span(...parts));
      // The dot goes with the part after it, so no line starts with a dot.
      const sepd = (...children) => [" ", piece(span({ class: "app-session-sep" }, "·"), " ", ...children)];
      const capUsd = s.cap?.costUsd;
      let detail = null;
      scheduleCardFit(() => detail);
      detail = div(
        { "data-testid": "session-detail", class: "app-session-detail" },
        row(
          "session",
          field("harness", s.harness),
          sepd(field("provider", s.provider)),
          sepd(field("model", s.model)),
          sepd(field("effort", s.effort)),
        ),
        row("plan", field("plan", s.plan)),
        // What the session's last report said, and how long ago.
        row(
          "said last",
          span({ "data-testid": "session-said-last" }, () => {
            void tickNow.val;
            const said = s.latestState;
            return typeof said?.message === "string" && said.message !== ""
              ? span(`${said.message}, `, piece(rel(said.at)))
              : "nothing yet";
          }),
        ),
        row("recent", () => {
          const reported = sessionTelemetry.val.get(s.id) ?? [];
          const actions = [
            ...reported.filter((e) => e !== null && typeof e === "object" && Number.isFinite(e.at)),
            { kind: "start", at: s.startedAt },
            ...(Number.isFinite(s.endedAt) ? [{ kind: "end", at: s.endedAt, endState: s.endState }] : []),
          ].sort((x, y) => y.at - x.at);
          return div(
            { class: "app-session-actions" },
            actions.map((e) =>
              div(
                { "data-testid": "session-action", "data-kind": String(e.kind), class: "app-session-action" },
                sessionActionText(e),
                " ",
                span({ class: "app-session-faint app-session-piece" }, `· ${rel(e.at)}`),
              ),
            ),
          );
        }),
        // The run going, while one streams: its count and the file it is at.
        () => {
          void openRunsReplaced.val;
          const run = agentLiveRun(agent);
          if (run === null) return "";
          const file = liveRunFile(run.live);
          // Drawn anew: its card is fitted again, and no other.
          const line = row("run", piece(liveOfWords(run.live)), file === null ? "" : sepd(file));
          scheduleCardFit(line);
          return line;
        },
        row(
          "spend",
          tokens === null && cost === null ? piece(unknownOf("spend")) : "",
          tokens !== null ? piece(`${fmtTokens(tokens.total)} tok`) : "",
          tokens !== null && cost === null ? sepd(unknownOf("spend")) : "",
          // The cost, its billing words, its cap and over cap are one part.
          cost !== null
            ? (tokens !== null ? sepd : piece)(
                fmtUsd(cost.usd),
                costWords(cost),
                Number.isFinite(capUsd) ? ` of ${fmtUsd(capUsd)}` : "",
                cost.over === true ? span({ class: "app-session-over" }, " over cap") : "",
              )
            : "",
          cost?.source === "board" && Number.isFinite(s.spend?.costUsd)
            ? [
                " ",
                span(
                  { "data-testid": "session-harness-cost", class: "app-session-faint app-session-piece" },
                  `· harness's own ${fmtUsd(s.spend.costUsd)}`,
                ),
              ]
            : "",
        ),
        row(
          "context",
          span(
            { "data-testid": "session-context" },
            tokens !== null
              ? [piece(`start ${fmtTokens(tokens.context)}`), sepd(`work ${fmtTokens(tokens.work)}`)]
              : piece(unknownOf("context")),
          ),
        ),
        // The agent's total running time since it registered.
        row(
          "running",
          span({ "data-testid": "session-running" }, () => {
            void agentsReplaced.val;
            return typeof agent.runtime_ms === "number"
              ? span(piece(`${fmtLength(agent.runtime_ms)} in all`), ", ", piece("since it registered"))
              : "not reported yet";
          }),
        ),
      );
      return detail;
    };

    // Storyboard F27 — a card with a session cuts no word. What gives way is
    // decided by the room the card has, measured once for each change of its
    // width or of its words, never while it is hidden:
    //  - when it was heard drops its "heard" where the longer form has no
    //    room beside the name, and goes on to a line of its own where even the
    //    shorter one has none, so the name breaks only at a hyphen;
    //  - the session's line gives up its model, then its time so far, and
    //    its state, role and cycle or CR go on to a second line, between two
    //    parts, where the three can't share one.
    function fitAgentCard(card) {
      if (!card.isConnected) return;
      if (card.offsetWidth === 0) {
        // Hidden (a folded pane): fitted once it is shown again, whatever its width then.
        cardWidths.delete(card);
        return;
      }
      const id = card.querySelector(":scope > .app-agent-id");
      const heard = card.querySelector(':scope > [data-testid="agent-heard"]');
      const name = id?.querySelector(".app-agent-name-text") ?? null;
      if (id !== null && heard !== null && name !== null) {
        // The forms in their order: beside the name, beside it without its
        // "heard", and, for a lost agent, on a line of its own below the
        // session's line. The first that keeps the name on one line, else
        // the first in which no piece of the name is wider than its line,
        // else a line of its own.
        const forms = heard.classList.contains("app-agent-heard-heard")
          ? [[], ["app-heard-short"]]
          : heard.classList.contains("app-agent-heard-lost")
            ? [[], ["app-heard-own-line"]]
            : [[]];
        if (forms[forms.length - 1][0] !== "app-heard-own-line") forms.push(["app-heard-own-line"]);
        const set = (form) => {
          card.classList.remove("app-heard-short", "app-heard-own-line");
          card.classList.add(...form);
        };
        card.classList.add("app-name-measure");
        const read = forms.map((form) => {
          set(form);
          return { form, fits: id.scrollWidth <= id.clientWidth + 0.5, oneLine: name.getClientRects().length === 1 };
        });
        card.classList.remove("app-name-measure");
        // A line of its own is a last resort for an agent that is heard or
        // quiet: only when no piece of the name fits beside it.
        const lost = heard.classList.contains("app-agent-heard-lost");
        const beside = lost ? read : read.slice(0, -1);
        const chosen =
          beside.find((r) => r.fits && r.oneLine) ?? read.find((r) => r.fits) ?? read[read.length - 1];
        set(chosen.form);
      }
      const line = card.querySelector(".app-session-who");
      if (line === null) return;
      line.classList.remove("app-session-no-model", "app-session-no-time");
      const parts = Array.from(line.children);
      for (const p of parts) p.classList.remove("app-session-part-lead");
      const shown = () => parts.filter((p) => p.offsetWidth > 0);
      const oneRow = () => shown().every((p, _i, all) => p.offsetTop === all[0].offsetTop);
      if (!oneRow()) line.classList.add("app-session-no-model");
      if (!oneRow()) line.classList.add("app-session-no-time");
      // A part that starts a row of its own draws no dot before it.
      markLeads(shown());
      const spend = card.querySelector(".app-session-spend-line");
      if (spend !== null) {
        const spendParts = Array.from(spend.children);
        for (const p of spendParts) p.classList.remove("app-session-part-lead");
        markLeads(spendParts.filter((p) => p.offsetWidth > 0));
      }
      // In the opened card, a part that goes on to a new line of its row
      // draws no dot before it.
      const detail = card.querySelector('[data-testid="session-detail"]');
      if (detail !== null) {
        const dotted = Array.from(detail.querySelectorAll(".app-session-piece")).filter((p) =>
          p.firstElementChild?.classList.contains("app-session-sep"),
        );
        for (const p of dotted) p.classList.remove("app-session-part-lead");
        for (const p of dotted) {
          const before = p.previousElementSibling;
          if (before !== null && before.offsetTop !== p.offsetTop) p.classList.add("app-session-part-lead");
        }
      }
    }
    function markLeads(drawn) {
      for (let i = 1; i < drawn.length; i++) {
        if (drawn[i].offsetTop !== drawn[i - 1].offsetTop) drawn[i].classList.add("app-session-part-lead");
      }
    }

    // A card with a session is fitted once its width changes, and once after
    // its own words change, in the next frame; a font that loads fits them
    // all. A card shown again at the width it had stands as it was fitted.
    const cardWidths = new WeakMap();
    const cardResize =
      typeof ResizeObserver === "function"
        ? new ResizeObserver((entries) => {
            for (const e of entries) {
              const width = e.contentRect.width;
              if (width === 0 || cardWidths.get(e.target) === width) continue;
              cardWidths.set(e.target, width);
              fitAgentCard(e.target);
            }
          })
        : null;
    // What the next frame fits: the cards holding these nodes (each a node,
    // or a function answering one once it is drawn), or every card.
    const cardFitTargets = new Set();
    let cardFitAll = false;
    let cardFitPending = false;
    function scheduleCardFit(target) {
      if (typeof requestAnimationFrame !== "function") return;
      if (target === undefined) cardFitAll = true;
      else cardFitTargets.add(target);
      if (cardFitPending) return;
      cardFitPending = true;
      requestAnimationFrame(() => {
        cardFitPending = false;
        const all = cardFitAll;
        const targets = [...cardFitTargets];
        cardFitAll = false;
        cardFitTargets.clear();
        const cards = Array.from(document.querySelectorAll(".app-agent-row.app-agent-has-session"));
        // A card not watched yet is fitted by the watch's first answer.
        for (const card of cards) cardResize?.observe(card);
        const fit = all
          ? cards
          : new Set(
              targets
                .map((t) => (typeof t === "function" ? t() : t))
                .map((node) => (node?.isConnected ? node.closest(".app-agent-row.app-agent-has-session") : null))
                .filter((card) => card !== null),
            );
        for (const card of fit) fitAgentCard(card);
      });
    }
    document.fonts?.addEventListener?.("loadingdone", () => scheduleCardFit());

    // The card's line as its binding returns it: the node it already shows
    // when the new line reads the same — the same running line, or the same
    // text — else the new line (a running-line element, or text).
    function keepSameLine(dom, line) {
      if (typeof line === "string") {
        return dom?.nodeType === 3 && dom.data === line ? dom : line;
      }
      return dom?.nodeType === 1 &&
        dom.classList.contains("app-agent-live") &&
        dom.textContent === line.textContent
        ? dom
        : line;
    }

    // ── §S1 (CR-CRU-007) — run card anatomy ─────────────────────────────
    // Storyboard F27 — a length of time on an agent's card: `40s`, from a
    // minute `12m`, from an hour `9h 59m`.
    function fmtLength(ms) {
      const s = Math.max(0, Math.floor(ms / 1000));
      if (s < 60) return `${s}s`;
      const m = Math.floor(s / 60);
      return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
    }

    function fmtDuration(ms) {
      const n = Math.max(0, Math.floor(ms));
      if (n < 1000) return `${n}ms`;
      const s = Math.floor(n / 1000);
      if (s < 60) return `${s}s`;
      return `${Math.floor(s / 60)}m ${s % 60}s`;
    }

    // CR-CRU-022 §S5 — the analytics copy. Points print whole when whole;
    // dates go through the ONE date formatter the roadmap uses (app-logic
    // `formatReleaseDate`, epoch seconds): this surface constructs no date of
    // its own (CR-CRU-078 AC30). An instant's day is read in the board's own
    // time zone (`boardZone`), never the browser's; a declared target is a
    // calendar date and is read as declared (`calendarDay`).
    const fmtPoints = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
    const boardZone = () => state.health?.timeZone ?? undefined;
    const isoDay = (ms) => L.formatReleaseDate(ms / 1000, boardZone());
    const shortDay = (ms) => isoDay(ms).slice(5);
    const calendarDay = (ms) => L.formatReleaseDate(ms / 1000);
    const shortCalendarDay = (ms) => calendarDay(ms).slice(5);
    // The charts draw a declared target at the end of its day in the board's
    // zone, and the ideal line reaches 0 there; the answer carries the target
    // date's first UTC instant.
    const targetEndMs = (bd) => L.targetDayEnd(bd.target, boardZone());
    const drawnIdeal = (bd) => {
      const ideal = Array.isArray(bd.ideal) ? bd.ideal : [];
      if (typeof bd.target !== "number") return ideal;
      const end = targetEndMs(bd);
      return ideal.map((p) => (p.ts === bd.target * 1000 ? { ...p, ts: end } : p));
    };
    const fmtFlowMs = (ms) => {
      const minutes = Math.round(ms / 60000);
      if (minutes < 1) return `${Math.round(ms / 1000)}s`;
      return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
    };
    // The project's points merged this week, local time, whatever the release.
    const weekFigure = () => {
      const points = velocityData.val?.week?.points;
      return typeof points === "number" ? fmtPoints(points) : "—";
    };

    // CR-CRU-021 §S3 — cycle-timer format: OWN zero-padded-seconds form
    // (`⏱ 4m 05s`, F13 contract), deliberately NOT fmtDuration (which
    // renders `4m 5s`).
    function fmtCycleTimer(ms) {
      const s = Math.max(0, Math.floor(ms / 1000));
      return `⏱ ${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
    }

    // §S3 (cycle 18, live-review defect) — the ACTIVE badge must SELF-TICK:
    // recomputing `Date.now()` only at render time froze the badge whenever
    // no poll/SSE tick observed changed data. A SINGLETON module-level 10s
    // interval bumps `tickNow`; each active badge's text is a van-derived
    // binding on it, so ONLY the timer text re-derives — never a whole-pane
    // rebuild, and no per-mount/per-row interval accumulation across pane
    // swaps (created exactly once here, at module init).
    // The same tick moves a page left open to the new day: the tick that sees
    // the board's local date change reads the analytics again, so the week and
    // its days follow the board's midnight with nothing changed on the board.
    const tickNow = van.state(Date.now());
    let tickDay = isoDay(tickNow.val);
    setInterval(() => {
      tickNow.val = Date.now();
      timelineFollowClock();
      const day = isoDay(tickNow.val);
      if (day !== tickDay) {
        tickDay = day;
        void refetchAnalytics();
      }
    }, L.intervals.cycleTickMs);

    // CR-CRU-017 §S3 — a RUN's elapsed timer needs SECOND resolution: a run is
    // over in seconds, so the cycle badge's 10s cadence would render a card
    // that looks frozen for most of its life. Its own singleton 1s interval,
    // created once at module init for the same reason `tickNow` is: the ticking
    // text is a van-derived binding, so a tick with no running card mounted
    // re-derives nothing at all.
    const runTickNow = van.state(Date.now());
    setInterval(() => {
      runTickNow.val = Date.now();
      readAtThreshold();
    }, L.intervals.runTickMs);

    // §S3 — active-cycle timer: an ACTIVE cycle ticks `now − activatedAt`
    // (ember badge; `tickNow` supplies the visible updating at a ≤10s
    // cadence, on top of the poll/SSE refetch cadence);
    // a terminal cycle shows the sealed `doneAt − activatedAt` (dim, never
    // advancing). Cycles predating the timestamp migration (no activatedAt,
    // or terminal without doneAt) render NO timer — never a fabricated value.
    const CycleTimer = (cycle) => {
      if (cycle.activatedAt === undefined) return null;
      if (cycle.status === "active") {
        // CR-CRU-023 §S3 (a) — the ticking badge derives from the SERVER-fed
        // accumulated attention time (`activeMs`, restart-resume semantics),
        // advanced locally by `tickNow` from the render instant between
        // polls — NEVER from wall-clock-since-activatedAt (which reads
        // downtime as attention). Pre-epoch payloads without `activeMs`
        // fall back to the wall-clock base, which reduces this derivation
        // exactly to the previous `tickNow − activatedAt` behavior.
        const renderedAt = Date.now();
        const baseMs =
          cycle.activeMs !== undefined ? cycle.activeMs : renderedAt - cycle.activatedAt;
        return span(
          { "data-testid": "cycle-timer", class: "app-cycle-timer-slot app-cycle-timer-ember" },
          () => fmtCycleTimer(baseMs + (tickNow.val - renderedAt)),
        );
      }
      if (cycle.doneAt === undefined) return null;
      return span(
        {
          "data-testid": "cycle-timer",
          class: "app-card-meta app-cycle-timer-slot app-cycle-timer-sealed",
        },
        fmtCycleTimer(cycle.doneAt - cycle.activatedAt),
      );
    };

    // Ratio pill — UNIVERSAL status palette (user-corrected 2026-07-15):
    // `N/N` pass-green / `F ✗ of N` fail-red / compile `E errors` fail-red
    // when E>0 and pass-green when clean (compile cards NEVER show a
    // test-ratio shape; the amber compile pill is retired).
    // A lint record is a compile-kind event carrying the linter's name.
    const isLintRecord = (e) =>
      e.kind === "compile" && typeof e.lint === "string" && e.lint !== "";

    const RatioPill = (e) => {
      if (isLintRecord(e)) {
        // A lint record's pill says lint, never a bare error count.
        const errors = e.errors ?? 0;
        return span(
          {
            "data-testid": "ratio-pill",
            class: `app-pill ${errors > 0 ? "app-ratio-fail" : "app-ratio-pass"}`,
          },
          errors === 1 ? "1 lint error" : errors > 0 ? `${errors} lint errors` : "lint clean",
        );
      }
      if (e.kind === "compile") {
        const errors = e.errors ?? 0;
        return span(
          {
            "data-testid": "ratio-pill",
            class: `app-pill ${errors > 0 ? "app-ratio-fail" : "app-ratio-pass"}`,
          },
          `${errors} errors`,
        );
      }
      if (e.failed > 0) {
        return span(
          { "data-testid": "ratio-pill", class: "app-pill app-ratio-fail" },
          `${e.failed} ✗ of ${e.total}`,
        );
      }
      return span(
        { "data-testid": "ratio-pill", class: "app-pill app-ratio-pass" },
        `${e.passed}/${e.total}`,
      );
    };

    // AC1 — context badges (branch@shortcommit + wave) render ONLY when the
    // event carries a context; a context-less card renders an empty badge
    // area (no placeholder text).
    const CardBadges = (e) =>
      div(
        { "data-testid": "card-badges", class: "app-card-badges" },
        e.context?.git !== undefined
          ? span(
              { "data-testid": "context-badge", class: "app-pill app-ctx-badge" },
              `${e.context.git.branch}@${String(e.context.git.commit).slice(0, 7)}`,
            )
          : null,
        e.context?.wave !== undefined && e.context?.wave !== null
          ? span(
              { "data-testid": "wave-badge", class: "app-pill app-ctx-badge" },
              `W${e.context.wave}`,
            )
          : null,
      );

    // Compile cards preview the first 2 diagnostics inline (`file:line — msg`).
    const DiagPreview = (e) =>
      e.kind === "compile" && Array.isArray(e.diagnostics) && e.diagnostics.length > 0
        ? div(
            { "data-testid": "diag-preview", class: "app-diag-preview" },
            e.diagnostics
              .slice(0, 2)
              .map((d) =>
                div(
                  { "data-testid": "diag-line", class: "app-diag-line" },
                  L.diagnosticLine(d, false),
                ),
              ),
          )
        : null;

    // §S3 — a run card opens its drill-in: /run/<id> from home,
    // /p/<key>/run/<id> from the workspace (the overlay route suffix).
    function openDrillin(eventId) {
      const prefix =
        state.route.page === "workspace"
          ? `/p/${encodeURIComponent(state.route.projectKey)}`
          : "";
      navigate(`${prefix}/run/${encodeURIComponent(eventId)}`, prefix === "" ? "" : location.search);
    }

    // CR-CRU-016 §S4 F7 (user defect 2026-07-16) — regression-run
    // differentiation on the CARD: a `regression`-tier event whose brief
    // carries `coverageLines` reads codec `<codec>+lcov` and renders an
    // inline mini coverage meter. Gated on tier:"regression", not merely
    // coverage presence (a unit run's coverage never decorates its card).
    const cardCoverage = (e) =>
      e.tier === "regression" && typeof e.coverageLines === "number"
        ? e.coverageLines
        : null;

    // F7 card meter — same `.app-meter` anatomy as the Project pane's
    // coverage meter, inline on the card, fill width = lines percent.
    const CardCoverageMeter = (percent) =>
      div(
        { "data-testid": "card-coverage-meter", class: "app-meter app-card-meter" },
        div({
          class: "app-meter-fill",
          style: `width:${Math.min(100, percent)}%;`,
        }),
      );

    // CR-CRU-044 §S2 / CR-CRU-057 §S2 — an event is tinted by a STORED role,
    // never by the shape of its agentId. A LIVE agent's declaration wins (it is
    // resolved off the `state.agents` slice by agentId); once that agent
    // unregisters its record is gone, so classification falls through to the
    // role stamped onto the EVENT itself at ingest time (§S1), which outlives
    // the agent. Neither present -> the event is simply unclassified.
    const eventRoleDecl = (e) => {
      const live = state.agents.find((a) => a.agentId === e.agentId)?.role;
      if (live !== undefined && live !== null) return { role: live, inferred: false };
      const stored = e.role;
      if (stored === undefined || stored === null) return { role: null, inferred: false };
      // §S4 — a role recovered by the one-time backfill is DOM-distinguishable
      // from a declared one, so backfilled history is never read as declared.
      return { role: stored, inferred: e.roleInferred === true };
    };

    const eventRole = (e) => L.agentRole({ agentId: e.agentId, role: eventRoleDecl(e).role });

    // The tintable card-icon wrapper, shared by every run-entry render site.
    const eventIconProps = (e) => {
      const { inferred } = eventRoleDecl(e);
      const role = eventRole(e);
      const props = {
        "data-testid": "card-icon",
        "data-icon-tintable": "true",
        class: `app-card-icon${role !== null ? ` app-role-${role}` : ""}`,
      };
      if (inferred) props["data-role-inferred"] = "true";
      return props;
    };

    const EventCard = (e) =>
      div(
        {
          "data-testid": "event-card",
          // CR-CRU-019 §P1 AC-3 — the card is addressable by its run id, so
          // declared-span membership is assertable against real ingested runs.
          "data-run-id": e.id,
          class: "app-evt",
          onclick: () => openDrillin(e.id),
        },
        // §S1 — the kind icon is tinted by the agent's declared role (RED red /
        // GREEN green / VERIFY purple / FIX yellow); roleless stays neutral.
        // CR-CRU-044 §S2 / CR-CRU-057 §S2 — the tint comes from a stored
        // role only: the live agent's, else the event's own stamped one.
        // Tintable-icon contract: the wrapper carries the role color; the
        // glyph is a monochrome CSS-mask child painted `currentColor` —
        // never color-emoji text, which CSS `color` cannot tint.
        span(
          eventIconProps(e),
          span({
            "data-testid": "icon-glyph",
            class: "app-icon-mask",
            "data-kind": isLintRecord(e) ? "lint" : e.kind === "compile" ? "compile" : "test",
          }),
        ),
        div(
          { class: "app-evt-body" },
          div(
            { class: "app-evt-line" },
            span({ class: "app-agent-id" }, e.agentId),
            span({ "data-testid": "tier-badge", class: "app-pill app-tier-badge" }, e.tier),
            // A lint card names its linter where a run names its codec.
            isLintRecord(e)
              ? span({ "data-testid": "lint-tool", class: "app-pill app-codec-badge" }, e.lint)
              : e.codec !== undefined && e.codec !== null
              ? span(
                  { "data-testid": "codec-badge", class: "app-pill app-codec-badge" },
                  // §S4 F7 — the +lcov suffix marks a coverage-bearing
                  // regression run's codec.
                  cardCoverage(e) !== null ? `${e.codec}+lcov` : e.codec,
                )
              : null,
            CardBadges(e),
          ),
          div(
            { class: "app-evt-line app-card-meta" },
            span({ "data-testid": "card-time" }, rel(e.timestamp)),
            e.kind === "test"
              ? span({ "data-testid": "card-duration" }, fmtDuration(e.duration_ms ?? 0))
              : null,
          ),
          cardCoverage(e) !== null ? CardCoverageMeter(cardCoverage(e)) : null,
          DiagPreview(e),
        ),
        RatioPill(e),
      );

    // ── CR-CRU-017 §S3 — the run lifecycle's two extra presentations ─────
    //
    // A RUNNING card and an ABORTED card sit BESIDE the pass/fail/pending
    // palette, never inside it: an open run has no result yet, and an aborted
    // run ended for non-test reasons (§S2), so neither may borrow a ratio pill
    // or a pass/fail tint. Both are additive — `EventCard` above is unchanged
    // for every run that passed, failed or is pending.

    /** The live `⏱ 0m 07s` since `startedAt`, re-derived once a second. */
    const RunningElapsed = (startedAt) =>
      span(
        { "data-testid": "running-elapsed", class: "app-running-elapsed" },
        () => fmtCycleTimer(runTickNow.val - startedAt),
      );

    // CR-CRU-223 §S1 — a live state's done-of-total: `412/1280`, or `412 done`
    // when the runner gave no total (or gave 0), shared by the running card
    // and the live drill-in's header.
    const liveHasTotal = (live) => typeof live.total === "number" && live.total > 0;
    const liveCountText = (live) =>
      liveHasTotal(live) ? `${live.completed}/${live.total}` : `${live.completed} done`;

    // CR-CRU-223 §S2 — the progress bar at completed/total, clamped at 100 %
    // (a runner can finish more tests than it announced); none without a total.
    const RunningProgress = (live) =>
      liveHasTotal(live)
        ? div(
            { "data-testid": "running-progress", class: "app-running-progress" },
            div({
              "data-testid": "running-progress-fill",
              class: "app-running-progress-fill",
              style: `width:${Math.min(100, (live.completed / live.total) * 100)}%;`,
            }),
          )
        : null;

    // §S3 — the open run's card: pulsing, elapsed timer off the SERVER's
    // `startedAt`. CR-CRU-223 §S2 narrows CR-CRU-017's "not clickable" rule to
    // a run with NO live state: that card has NO `onclick` handler at all, so
    // no drill-in exists to fire, and its class carries the default cursor. A
    // run whose brief carries `live` shows its progress — the failures so far
    // beside the agent id, the bar, then done of total, the current file and
    // the timer on one line — and opens its live drill-in at /run/<runId>
    // with the pointer cursor (`app-evt-running-live`). Either resolves in
    // place because the next refetch drops this run from `state.openRuns` in
    // the same tick the settled event enters `state.events`. A live card's
    // progress line ends, after the timer, in F25's faint `› open` hint; the
    // card's own click opens the drill-in, so the hint carries no handler.
    const RunningCard = (run) => {
      const live = run.live !== undefined && run.live !== null ? run.live : null;
      return div(
        {
          "data-testid": "running-card",
          "data-run-id": run.runId,
          class: `app-evt app-evt-running${live !== null ? " app-evt-running-live" : ""}`,
          ...(live !== null ? { onclick: () => openDrillin(run.runId) } : {}),
        },
        span(
          eventIconProps(run),
          span({
            "data-testid": "icon-glyph",
            class: "app-icon-mask",
            "data-kind": "test",
          }),
        ),
        div(
          { class: "app-evt-body" },
          div(
            { class: "app-evt-line" },
            span({ class: "app-agent-id" }, run.agentId),
            run.tier !== undefined && run.tier !== null
              ? span({ "data-testid": "tier-badge", class: "app-pill app-tier-badge" }, run.tier)
              : null,
            live !== null && live.failed > 0
              ? span({ "data-testid": "running-failed", class: "app-running-failed" }, `${live.failed} ✗`)
              : null,
          ),
          live !== null ? RunningProgress(live) : null,
          live !== null
            ? div(
                { class: "app-evt-line app-card-meta app-running-line" },
                span({ "data-testid": "running-count", class: "app-running-count" }, liveCountText(live)),
                live.currentFile !== undefined && live.currentFile !== null
                  ? span({ "data-testid": "running-file", class: "app-running-file" }, live.currentFile)
                  : null,
                RunningElapsed(run.startedAt),
                span({ "data-testid": "running-open-hint", class: "app-running-open-hint" }, "› open"),
              )
            : div(
                { class: "app-evt-line app-card-meta" },
                span({ "data-testid": "running-label", class: "app-running-label" }, "running…"),
                RunningElapsed(run.startedAt),
              ),
        ),
      );
    };

    // §S3 — the ABORTED run's card: struck/grey, carrying the reason, and
    // clickable (its drill-in shows that reason plus whatever partial context
    // the run left behind). Its own testid, not `event-card`: an abort is a
    // fourth state, and every existing surface that counts run cards is asking
    // about runs that produced a result.
    const AbortedCard = (e) =>
      div(
        {
          "data-testid": "aborted-card",
          "data-run-id": e.id,
          class: "app-evt app-evt-aborted",
          onclick: () => openDrillin(e.id),
        },
        span(
          eventIconProps(e),
          span({
            "data-testid": "icon-glyph",
            class: "app-icon-mask",
            "data-kind": "test",
          }),
        ),
        div(
          { class: "app-evt-body" },
          div(
            { class: "app-evt-line" },
            span({ class: "app-agent-id" }, e.agentId),
            span({ "data-testid": "tier-badge", class: "app-pill app-tier-badge" }, e.tier),
            CardBadges(e),
          ),
          div(
            { class: "app-evt-line app-card-meta" },
            span({ "data-testid": "card-time" }, rel(e.timestamp)),
            // The RUN's wall-clock runtime is the only duration an aborted run
            // has: it never reported a tool duration, because it never finished.
            typeof e.runtime_ms === "number"
              ? span({ "data-testid": "card-duration" }, fmtDuration(e.runtime_ms))
              : null,
          ),
        ),
        span(
          { "data-testid": "abort-reason", class: "app-pill app-abort-reason" },
          `aborted — ${e.abortReason ?? "reason unrecorded"}`,
        ),
      );

    /** §S3 — an event whose RUN was aborted (never a plan's abort — §S2). */
    const isAbortedRun = (e) => e.status === "aborted";

    // The open runs this surface should paint, under the SAME project/agent
    // filters the event feed obeys, so a filtered timeline never shows a
    // running card it would not show a finished card for.
    function visibleOpenRuns() {
      const { projectKey, agentId } = activeFilters();
      return state.openRuns.filter(
        (run) =>
          (projectKey === null || projectKey === undefined || run.projectKey === projectKey) &&
          (agentId === null || agentId === undefined || run.agentId === agentId),
      );
    }

    // CR-CRU-123 §S1 — the THIRD predicate over the open-run slice, beside
    // `visibleOpenRuns()` (project/agent filters) and `runningRunsFor()`
    // (cycle): is THIS agent mid-run? An open run naming the agent is the
    // signal, gated on liveness — `sweepOpenRuns` settles stale open runs on
    // read, so a run CAN still name a dead agent in the window before the
    // next sweep, and a tombstone has nothing in flight (AC6).
    //
    // AC8 — the join is scoped to the CURRENT project as well as the agent,
    // the same `run.projectKey === state.route.projectKey` term
    // `runningRunsFor()` already carries. Agent ids are REUSED across projects
    // on this board (`vidushi` orchestrates all three), so an agentId-only
    // join would light this pane's row for another project's run — the exact
    // dishonest signal this CR exists to remove.
    function isStreamingAgent(agent) {
      if (agent.liveness === "tombstoned") return false;
      return state.openRuns.some(
        (run) =>
          run.projectKey === state.route.projectKey && run.agentId === agent.agentId,
      );
    }

    // CR-CRU-200 §S4 — the agent's line while it streams, composed here from
    // `state.openRuns`: the newest open run of the agent in this project that
    // carries `live` (a newer run without it is passed over) gives the line as
    // an element of parts reading `running <done of total> · <currentFile>`, the
    // separator and file parts absent without one. Nothing (null) when no such
    // run is open, and the row reads its own line.
    //
    // The line is drawn in parts so the count stays whole and a file too long
    // for the card is clipped from its start behind a `…` (its name stays in
    // view); the file part carries the whole path as its hover title, and its
    // text stays the whole path, so the line still reads the full file.
    function agentLiveLine(agent) {
      const newest = agentLiveRun(agent);
      if (newest === null) return null;
      const live = newest.live;
      const file = liveRunFile(live);
      return span(
        { class: "app-agent-live" },
        span({ class: "app-agent-live-count" }, `running ${liveCountText(live)}`),
        file === null
          ? null
          : [
              span({ class: "app-agent-live-sep" }, " · "),
              span(
                { class: "app-agent-live-file", title: file },
                span({ class: "app-agent-live-path" }, file),
              ),
            ],
      );
    }

    // ── §S2 (CR-CRU-007) — RED→GREEN transition markers (= Cycles) ──────
    // `RED f/t ➜ GREEN t/t · Cycle: "<label>" · <stem> · <tier> · closed in
    // <duration>` — the Cycle segment ONLY when the GREEN run's context.cycle
    // is present. Click opens the GREEN run's drill-in.
    function markerLabel(m) {
      const red = m.redEvent;
      const green = m.greenEvent;
      const parts = [`RED ${red.failed}/${red.total} ➜ GREEN ${green.passed}/${green.total}`];
      const cycle = green.context?.cycle;
      if (typeof cycle === "string" && cycle.length > 0) parts.push(`Cycle: "${cycle}"`);
      parts.push(m.stem);
      if (green.tier !== undefined) parts.push(green.tier);
      parts.push(`closed in ${fmtDuration(green.timestamp - red.timestamp)}`);
      return parts.join(" · ");
    }

    // CR-CRU-016 §S1 (C5) — markers open through the SAME workspace-aware
    // path as cards (openDrillin): a workspace marker opens the GREEN run
    // in-pane at /p/<key>/run/<id>; home markers keep /run/<id>.
    const TransitionMarkerRow = (m) =>
      div(
        {
          "data-testid": "transition-marker",
          class: "app-transition-marker",
          onclick: () => openDrillin(m.greenEvent.id),
        },
        markerLabel(m),
      );

    // CR-CRU-011 §S0b — declared plan boundaries on the Runs timeline. The
    // ACTIVE cycle's linked runs collect under an open-span header; a `done`
    // cycle renders a declared marker row (same structural weight as the
    // heuristic marker) with the active→done span from the §S0b timestamps.
    const KIND_GLYPHS = { "red-green": "⟲", verify: "☑", fix: "✚" };

    // CR-CRU-120 §S1 — the open span carries its cycle id, mirroring
    // `declared-marker` (CR-CRU-025 §S1), so the reveal can locate an ACTIVE
    // cycle's own boundary by cycleId. Purely additive: rendered content is
    // byte-unchanged, and the row still mounts only when `timelineRows` finds
    // a linked event (CR-CRU-011 §S6 #3's no-container-when-empty rule).
    const CycleSpanOpenRow = (cycle, plan) =>
      div(
        {
          "data-testid": "cycle-span-open",
          "data-cycle-id": cycle.id,
          class: "app-cycle-span-open",
        },
        `${KIND_GLYPHS[cycle.kind] ?? KIND_GLYPHS["red-green"]} Cycle · ${cycle.label} · ${plan.cr} · active`,
      );

    // CR-CRU-025 §S2b — the Run Timeline accordion's collapse predicate +
    // toggle. Reading the reactive `state.collapsedCycles` inside the Runs feed
    // binding subscribes it, so a toggle re-runs the feed. The toggle mutates
    // via vanX.replace (the reactive-array convention used for state.events),
    // which both persists the flag on `state` (surviving poll re-renders) and
    // re-renders the timeline. Only a declared (done) cycle's marker ever calls
    // the toggle, so the ACTIVE cycle's id can never enter the set.
    const isCycleCollapsed = (cycleId) => state.collapsedCycles.includes(cycleId);
    const toggleCycleCollapsed = (cycleId) => {
      const next = state.collapsedCycles.includes(cycleId)
        ? state.collapsedCycles.filter((id) => id !== cycleId)
        : [...state.collapsedCycles, cycleId];
      vanX.replace(state.collapsedCycles, () => next);
    };

    const DeclaredMarkerRow = (cycle, plan) => {
      const parts = [
        `${KIND_GLYPHS[cycle.kind] ?? KIND_GLYPHS["red-green"]} Cycle done`,
        cycle.label,
        plan.cr,
      ];
      if (cycle.activatedAt !== undefined && cycle.doneAt !== undefined) {
        parts.push(`closed in ${fmtDuration(cycle.doneAt - cycle.activatedAt)}`);
      }
      // CR-CRU-025 §S2b — the marker body is the accordion handle. Collapsed:
      // this cycle's linked run cards are omitted from the feed (runFeed) and a
      // `▸ <N> runs` cue renders here. The nested `boundary-to-cycle` badge
      // already stopPropagation's (C2), so it never trips this toggle.
      const collapsed = isCycleCollapsed(cycle.id);
      return div(
        {
          "data-testid": "declared-marker",
          // CR-CRU-025 §S1 — carry the declared cycle id (mirrors the
          // `data-run-id`/`data-cr` convention) so cycle→Runs navigation can
          // match the boundary by cycleId.
          "data-cycle-id": cycle.id,
          class: `app-transition-marker${collapsed ? " app-accordion-collapsed" : ""}`,
          onclick: () => toggleCycleCollapsed(cycle.id),
        },
        parts.join(" · "),
        // CR-CRU-025 §S2 — the trailing "⚑ Cycle" affordance that jumps back
        // to this cycle's row in the Workflow pane (inverse of §S1's
        // "→ Runs"). A SEPARATE trailing node; the heuristic RED➜GREEN
        // `transition-marker` never routes through here, so it stays badge-less.
        " ",
        BoundaryToCycleBadge(cycle, plan),
        // CR-CRU-025 §S2b — collapsed cue: exact `▸ <N> runs`, N = this cycle's
        // current linked-run count. Absent when expanded.
        collapsed
          ? span(
              {
                "data-testid": "accordion-collapsed-cue",
                class: "app-accordion-collapsed-cue app-card-meta",
              },
              `▸ ${linkedRunsFor(cycle.id).length} runs`,
            )
          : null,
      );
    };

    // CR-CRU-013 §S2/§S3/§S4 — gate + milestone timeline rows. Gate events
    // seal a wave's no-mistakes run as a full-width cycle-done marker (never a
    // run card); milestone events narrate design/process beats and CR merges.
    const shortCommit = (c) => String(c ?? "").slice(0, 7);

    // Outcome-conditioned class stem: passed/checks-passed → pass, failed →
    // fail, cancelled → a distinct grey/cancel token (never pass/fail).
    const gateOutcomeClass = (outcome) => {
      const o = String(outcome ?? "");
      if (/cancel/i.test(o)) return "cancel";
      if (/fail/i.test(o)) return "fail";
      return "pass";
    };

    // CR-CRU-117 §S1 — the mark, read here exactly as `workflowLens` and
    // `runningGate` read it: `gate.inFlight === true`, a key INSIDE the gate
    // object (settled 2026-09-10, DN-crucible-wave-track-release D3).
    //
    // The cards are the THIRD reader, and the only one that shows a gate to a
    // human rather than deriving a verdict from it, so it LABELS instead of
    // excluding: the feed is history, and dropping a real event from it would
    // be the worse lie. An in-flight snapshot must carry `checks-passed` (the
    // server's vocabulary has no word for "in progress"), so without the
    // qualification below the card reads — and, via `gateOutcomeClass`, paints
    // — as the green seal that never happened.
    const gateInFlight = (g) => g?.inFlight === true;
    const gateInFlightClause = (g) => (gateInFlight(g) ? " · in flight" : "");
    // The step an in-flight run is held at for a decision, or null.
    const gateHeldStep = (g) =>
      gateInFlight(g)
        ? ((g.steps ?? []).find((s) => s.status === "awaiting_approval") ?? null)
        : null;
    // F21's held banner: ` · <step> awaiting your decision`, naming the step.
    const gateHeldClause = (g) => {
      const held = gateHeldStep(g);
      return held === null ? "" : ` · ${held.name} awaiting your decision`;
    };
    // The class stem an in-flight gate takes INSTEAD of pass/fail/cancel: it is
    // not a verdict, so it may not borrow a verdict's colour.
    const gateClassStem = (g) => (gateInFlight(g) ? "inflight" : gateOutcomeClass(g?.outcome));

    // §S2 exact seal text: 🛡 Wave <n> gate · no-mistakes <outcome> · <N>
    // steps · <fixed> findings fixed · pushed <shortcommit>. `<fixed>` is the
    // gate's decision-derived fixed figure (`decisionSummary.fixed`, counted by
    // the server off the run's decision records) when the brief carries one,
    // so the clause agrees with the decision-summary line beneath it;
    // otherwise the SUM of every submitted step's findings.fixed.
    const gateCardText = (e) => {
      const g = e.gate ?? {};
      const steps = g.steps ?? [];
      const fixed =
        e.decisionSummary?.fixed ?? steps.reduce((n, s) => n + (s.findings?.fixed ?? 0), 0);
      // CR-CRU-117 §S1 — the `pushed` clause is dropped when there is no
      // commit to name (every in-flight gate): `pushed ` with nothing after it
      // claims a push that has not happened. A seal always carries one, so its
      // text is unchanged.
      const commit = shortCommit(g.push?.commit);
      return `🛡 Wave ${e.context?.wave ?? ""} gate · no-mistakes ${g.outcome}${gateInFlightClause(g)} · ${steps.length} steps · ${fixed} findings fixed${commit ? ` · pushed ${commit}` : ""}`;
    };

    // §S2 — full-width gate seal (workspace). The trailing ⊙ Detail badge and,
    // on a sealed gate with recorded decisions, the decision-summary line are
    // the drill affordances; the card body itself is a bound no-op.
    const GateCardRow = (e) =>
      div(
        {
          "data-testid": "gate-card",
          class: `app-transition-marker app-gate-card app-gate-${gateClassStem(e.gate)}`,
        },
        // §S2 — the exact seal text is isolated in its own child so the
        // whole-card textContent (which also carries the ⊙ Detail badge) never
        // over-constrains the seal string.
        span({ "data-testid": "gate-seal", class: "app-gate-seal" }, gateCardText(e)),
        span(
          {
            "data-testid": "gate-detail-badge",
            class: "app-pill app-gate-detail-badge",
            onclick: (ev) => {
              ev.stopPropagation();
              openDrillin(e.id);
            },
          },
          "⊙ Detail",
        ),
        GateDecisionSummaryLine(e, "gate-decision-summary", "app-gate-decision-summary"),
      );

    // The sealed gate's decision-summary line — ONE renderer for both places it
    // shows (the gate card above and the History wave row), so the words are
    // identical (`gateDecisionSummaryText`). No line for an in-flight gate or
    // one without recorded decisions. A click opens the gate's drill-in.
    function GateDecisionSummaryLine(e, testid, cls) {
      const text = L.gateDecisionSummaryText(e?.decisionSummary);
      if (text === null || gateInFlight(e.gate)) return null;
      return div(
        {
          "data-testid": testid,
          class: `app-card-meta app-decision-summary ${cls}`,
          onclick: (ev) => {
            ev.stopPropagation();
            openDrillin(e.id);
          },
        },
        text,
      );
    }

    // §S4b/§S4c — home compact gate one-liner (distinct testid). CR-CRU-117
    // §S1 — same mark, same suppression as the full card: home shows the row,
    // qualified, and never a dangling ` · ` where a commit would be.
    const gateCompactText = (e) => {
      const g = e.gate ?? {};
      const commit = shortCommit(g.push?.commit);
      return `🛡 no-mistakes ${g.outcome}${gateInFlightClause(g)}${commit ? ` · ${commit}` : ""}`;
    };

    const GateCardCompact = (e) =>
      div(
        {
          "data-testid": "gate-card-compact",
          class: `app-gate-compact app-gate-${gateClassStem(e.gate)}`,
          onclick: () => openDrillin(e.id),
        },
        gateCompactText(e),
      );

    // §S4b — slim workspace milestone row: ◇ glyph · type · label · CR badge
    // (only when context.cr) · relative time.
    const MilestoneEntryRow = (e) => {
      const hasLabel = e.label !== undefined && e.label !== null;
      const hasCr = e.context?.cr !== undefined && e.context.cr !== null;
      return div(
        { "data-testid": "milestone-entry", class: "app-milestone-entry app-tree-line" },
        span({ class: "app-milestone-glyph" }, "◇"),
        " ",
        span({ class: "app-milestone-type" }, e.type),
        hasLabel ? " · " : null,
        hasLabel ? span({ class: "app-milestone-label" }, e.label) : null,
        hasCr ? " · " : null,
        hasCr
          ? span(
              { "data-testid": "milestone-cr-badge", class: "app-pill app-milestone-cr-badge" },
              e.context.cr,
            )
          : null,
        " · ",
        span({ class: "app-card-meta" }, rel(e.timestamp)),
      );
    };

    // §S4c — cycles count via the CR-CRU-011 plans.cr linkage: the plan
    // sharing this merge's `cr` (context.cr ?? label) supplies cycles.length.
    const mergeCycles = (e) => {
      const cr = e.context?.cr ?? e.label;
      const plan = (state.plans ?? []).find((p) => p.cr === cr);
      return plan !== undefined ? (plan.cycles ?? []).length : null;
    };

    const mergeCr = (e) => e.context?.cr ?? e.label ?? "";

    // §S4c — full-width ⚑ merge break row (same structural weight as the
    // RED→GREEN transition marker).
    const MergeMarkerRow = (e) => {
      const parts = [`⚑ ${mergeCr(e)} merged`];
      const cycles = mergeCycles(e);
      if (cycles !== null) parts.push(`${cycles} cycles`);
      parts.push(shortCommit(e.commit));
      return div(
        {
          "data-testid": "merge-marker",
          class: "app-transition-marker app-merge-marker",
          onclick: () => openDrillin(e.id),
        },
        parts.join(" · "),
      );
    };

    // §S4c — home compact merge one-liner (distinct testid).
    const MergeMarkerCompact = (e) =>
      div(
        {
          "data-testid": "merge-marker-compact",
          class: "app-merge-compact",
          onclick: () => openDrillin(e.id),
        },
        `⚑ ${mergeCr(e)} · ${shortCommit(e.commit)}`,
      );

    // Feed rows: each Cycle's marker renders directly above its pair — i.e.
    // immediately before the GREEN run's card in the (newest-first) feed.
    // §S0b — the row plan is pure (app-logic timelineRows): cycleId-linked
    // runs suppress the streak heuristic and carry declared boundaries;
    // unlinked runs / planless projects keep the heuristic byte-identical.
    // CR-CRU-013 §S4b — `surface` ("home" | "workspace") scopes gate/merge to
    // compact on home, and milestone-entries to workspace only.
    // It draws settled history only and takes no open runs: those are drawn by
    // `RunningCards`, so no caller can make the timeline read them.
    function runFeed(events, surface) {
      const home = surface === "home";
      const rows = [];
      for (const row of L.timelineRows(events, state.plans)) {
        if (row.kind === "marker") rows.push(TransitionMarkerRow(row.marker));
        else if (row.kind === "cycle-span-open") rows.push(CycleSpanOpenRow(row.cycle, row.plan));
        else if (row.kind === "declared-marker") rows.push(DeclaredMarkerRow(row.cycle, row.plan));
        else if (row.event.kind === "gate")
          rows.push(home ? GateCardCompact(row.event) : GateCardRow(row.event));
        else if (row.event.kind === "milestone") {
          if (row.event.type === "cr-merged")
            rows.push(home ? MergeMarkerCompact(row.event) : MergeMarkerRow(row.event));
          else if (!home) rows.push(MilestoneEntryRow(row.event));
          // home + non-merge milestone: workspace-only, render nothing.
        } else {
          // CR-CRU-025 §S2b — a run card linked to a COLLAPSED declared cycle
          // is omitted from the DOM entirely (mirrors OpenSpan's no-container
          // convention, never CSS-hidden). Only that cycle's linked cards are
          // affected; unlinked cards (no context.cycleId) always render, and
          // the active cycle's id can never be in the collapse set.
          const cid = row.event.context?.cycleId;
          if (cid !== undefined && cid !== null && isCycleCollapsed(cid)) continue;
          rows.push(isAbortedRun(row.event) ? AbortedCard(row.event) : EventCard(row.event));
        }
      }
      return rows;
    }

    // The running cards live in a container of their own, beside the timeline,
    // that stays in place while runs open, stream and close: a streamed batch
    // changes only the container's contents, so the timeline (which reads no
    // open run) is never re-rendered and no sibling of it is replaced. With no
    // run open the container holds what `idle` draws (the empty state), and
    // while `hidden` holds it holds nothing.
    // CR-CRU-017 §S3 — a run that is happening NOW belongs at the head of a
    // newest-first feed, above every settled row. Open runs live outside
    // `timelineRows` on purpose: an open run has no event, so it takes part in
    // no transition pair, no declared span and no rollup — it is a card, not
    // history.
    // CR-CRU-017 §S3 — a live run is content: while one is running the feed
    // has something to show, so the "no runs yet" face yields to it — `idle`
    // is drawn only while no run is open (the no-projects face is unaffected —
    // there is no project to run under).
    const RunningCards = (idle, hidden = () => false) =>
      div({ class: "app-running-cards" }, () => {
        if (hidden()) return span();
        const open = visibleOpenRuns();
        return open.length > 0 ? div(open.map((run) => RunningCard(run))) : idle();
      });

    const EmptyState = () => {
      const empty = L.emptyStates({ projects: state.projects, events: state.events });
      if (empty === null) return null;
      return div(
        { class: "app-empty" },
        empty.kind === "no-projects"
          ? "no projects registered — register a project to light the forge"
          : "no runs yet — ingest a run to light the forge",
      );
    };

    // CR-CRU-016 §S1 tabs-hide + tab-in-header (user decisions 2026-07-16,
    // gate review) — the detail header is the single navigation context and
    // NAMES where back goes: the back chip carries the ACTIVE workspace
    // tab's name (`← runs` / `← coverage` / `← compile`, the one-rule's
    // preserved workspaceTab); home (no tabs) stays `← timeline`. Until a
    // project's landing tab is decided (`settleLanding`) it names no tab.
    const backChipLabel = () =>
      state.route.page === "workspace"
        ? state.workspaceTab === null
          ? "←"
          : `← ${String(state.workspaceTab).toLowerCase()}`
        : "← timeline";

    // Shared detail-header content: back chip · RUN DETAIL · density chip.
    // The chip closes exactly like Escape (same closeDetail — same
    // route/pane-scroll restore). §S4.0 FINAL — no mode switch here (or
    // anywhere): presentation is purely tier-contextual.
    // CR-CRU-038 §S3 — `controls` (RunDetailBody.headerControls) mounts the
    // failure-jump + raw-toggle as SIBLINGS of the density chip in the header
    // (retired from the body's FailuresFooter). Absent for headers with no
    // body handle (the visible home band); the drill-in suites scope the
    // controls to the overlay's inhead copy / the workspace header.
    // CR-CRU-223 §S3 — the live drill-in's header:
    // `← · Run detail · live · <done of total> · <passed> ✓ <failed> ✗`, with
    // `<pending> ⏭` when above zero, following each live read.
    const LiveHeadContent = (body) => [
      button({ class: "app-chip", onclick: () => closeDetail() }, () => backChipLabel()),
      span({ class: "app-rail-title" }, () => body.title()),
    ];

    const DetailHeadContent = (eventId, controls) => [
      button({ class: "app-chip", onclick: () => closeDetail() }, () => backChipLabel()),
      span({ class: "app-rail-title" }, `Run detail · ${eventId}`),
      // §S5 fidelity #3 — the density toggle renders in the drill-in header.
      DensityToggle(),
      ...(controls ?? []),
    ];

    // CR-CRU-016 §S1 — pane-state swap: a central pane renders EITHER its
    // CR-CRU-029 §S1 — the CR-CRU-016 AC2 scroll runway, RELOCATED from the
    // pane-scroll box itself onto its CONTENT: a single wrapper inside the
    // now-bounded pane-scroll reserving `calc(100% + 260px)` (styles.css
    // `.app-pane-content > .app-pane-runway`) so a restored reading position
    // stays reachable however short the feed. It is also the CR-CRU-023 660px
    // floor child (`.app-pane-content > *`). Central FEED panes wrap their
    // content in it; the run detail (opens at top, no restore) does not.
    const paneRunway = (...children) => div({ class: "app-pane-runway" }, ...children);

    // own feed content or the run detail, never both. The pane CONTAINER
    // node stays mounted (marker/no-remount contract); only its content
    // swaps. The scroll discipline lives here so it runs exactly when the
    // swapped content is actually in the DOM (a microtask after VanJS
    // mounts the new child): the detail opens at the top of its pane; the
    // feed returns at its exact prior scrollTop (AC2).
    const paneSwap = (Feed) => {
      let showingDetail = false;
      return () => {
        if (state.route.overlay !== undefined) {
          const detailDom = RunDetail(state.route.overlay);
          if (!showingDetail) {
            showingDetail = true;
            queueMicrotask(() => {
              // CR-CRU-029 §S1 — the detail's OWN pane-scroll box is the
              // scroller now; open it at the top.
              const sc = detailDom.querySelector('[data-testid="pane-scroll"]');
              if (sc !== null) sc.scrollTop = 0;
            });
          }
          return detailDom;
        }
        const feedDom = Feed();
        if (showingDetail) {
          showingDetail = false;
          queueMicrotask(() => {
            // CR-CRU-029 §S1 — Feed() returns the pane-scroll box itself (the
            // bounded scroller); restore its exact prior scrollTop (AC2).
            feedDom.scrollTop = savedPaneScroll;
          });
        }
        return feedDom;
      };
    };

    // §S5.1 — home body: the collective all-projects timeline, interleaved
    // newest-first (server order), filter pulldown in this pane's header.
    const TimelineFeed = () =>
      div(
        { "data-testid": "pane-scroll", class: "app-pane-content" },
        paneRunway(
          div(
            { class: "app-timeline-head" },
            // §S5 fidelity #4 — "Run timeline — <scope>": all projects, or the
            // filter pulldown's selected project.
            div({ "data-testid": "pane-heading", class: "app-rail-title" }, () => {
              const selected = state.projects.find((p) => p.key === state.selectedProject);
              return selected !== undefined
                ? `Run timeline — ${selected.name || selected.key}`
                : "Run timeline — all projects";
            }),
            // §S5 fidelity #3 — density toggle next to the filter pulldown.
            div({ class: "app-pane-controls" }, DensityToggle(), () => FilterPulldown()),
          ),
          () =>
            state.backendUp ? span() : span({ class: "app-synced" }, syncedStamp()),
          RunningCards(() => EmptyState() ?? span()),
          () => {
            const runs = visibleEvents();
            return runs.length === 0 ? span() : div(runFeed(runs, "home"));
          },
        ),
      );

    const Timeline = () =>
      div({ "data-testid": "timeline", class: greyed("app-center") }, paneSwap(TimelineFeed));

    // CR-CRU-038 §S3 — ONE shared RunDetailBody per open detail, keyed by
    // eventId (mirrors paneSwap's showingDetail memo idiom). Home's VISIBLE
    // pinned band and RunDetail()'s body/inhead both consume the SAME
    // instance, so the relocated header controls (failure-jump/raw-toggle)
    // are wired to one body state — no duplicate build, no second
    // ?depth=suites fetch, no stale showRaw/expand between the band and the
    // body. closeDetail() clears it so a reopen builds fresh.
    let openDetailKey;
    let openDetailBody = null;
    // CR-CRU-223 §S3 — an open run's id (`run-` prefix; an event id never
    // carries it) opens the run detail in its LIVE mode (`LiveRunBody`).
    const detailBodyFor = (eventId) => {
      if (openDetailBody === null || openDetailKey !== eventId) {
        openDetailKey = eventId;
        openDetailBody = isLiveRunId(eventId) ? LiveRunBody(eventId) : RunDetailBody(eventId);
      }
      return openDetailBody;
    };

    // The detail header for either mode: the live one names its counts.
    const DetailHead = (eventId) =>
      isLiveRunId(eventId)
        ? LiveHeadContent(detailBodyFor(eventId))
        : DetailHeadContent(eventId, detailBodyFor(eventId).headerControls);

    // CR-CRU-016 §S1 header-always-visible — with a detail open, home pins
    // the detail header ABOVE the timeline pane's scroller in its own band;
    // scrolling a long drill-down never moves it. Closed: the band is empty.
    const Home = () =>
      div(
        { class: "app-main app-home" },
        () =>
          state.route.overlay !== undefined
            ? div(
                { class: "app-drillin-head app-top" },
                // CR-CRU-038 §S3 — thread the SHARED body's headerControls
                // into the VISIBLE band (failure-jump + raw-toggle sit beside
                // the density chip here, not only in the hidden inhead copy).
                DetailHead(state.route.overlay),
              )
            : "",
        Timeline(),
      );

    // ── CR-CRU-012 §S2 — Projects manager slide-over (/manage, F12) ─────
    // Its OWN scrim/slide-over contract (the CR-016 in-pane refactor retired
    // the run-detail sheet; styles.css notes /manage is a separate contract).
    // List + parameters + edit-in-place + add; archive UI is cycle 28's.
    // Defaults are client-render-time facts mirroring the server's
    // omit-when-unset Project shape (src/types.ts DEFAULT_LIVENESS 60s/300s/
    // 1h, DEFAULT_RETENTION 100) — F12 mock text verbatim.
    const MANAGER_LIVENESS_DEFAULTS = {
      staleAfterMs: 60000,
      tombstoneAfterMs: 300000,
      pruneAfterMs: 3600000,
    };
    const MANAGER_RETENTION_DEFAULT = 100;

    // F12's short durations: whole hours as h, whole minutes as m, seconds
    // otherwise (100s · 5m · 1h). The edit form stays in seconds.
    const fmtLivenessMs = (ms) => {
      const s = Math.round(ms / 1000);
      if (s >= 3600 && s % 3600 === 0) return `${s / 3600}h`;
      if (s >= 60 && s % 60 === 0) return `${s / 60}m`;
      return `${s}s`;
    };

    // The card's agents line, "agents: stale after 100s · tombstoned after 5m
    // · removed after 1h": the EFFECTIVE thresholds (defaults merged with any
    // override), named by what happens to the agent, with no defaults marker
    // in either state (F12's redraw).
    function livenessLabel(project) {
      const v = { ...MANAGER_LIVENESS_DEFAULTS, ...(project.liveness ?? {}) };
      return (
        `agents: stale after ${fmtLivenessMs(v.staleAfterMs)}` +
        ` · tombstoned after ${fmtLivenessMs(v.tombstoneAfterMs)}` +
        ` · removed after ${fmtLivenessMs(v.pruneAfterMs)}`
      );
    }

    // CR-CRU-012 §S2 (cycle 28) — archive/unarchive UI state, shared across
    // manager rows: at most ONE row holds a pending archive confirm at a
    // time (any row's trigger click claims it, resetting the others), and
    // the archived list backs the bottom "archived (N)" fold.
    const managerArchivePending = van.state(null); // project key awaiting confirm
    const managerArchivedOpen = van.state(false); // fold expanded?
    const managerArchived = van.state([]); // archived projects (?archived=true)

    async function refetchArchived() {
      try {
        const body = await getJson("/api/v2/projects?archived=true");
        // Copy: a same-reference (mutated-in-place) payload must still
        // propagate — van only re-renders on a reference CHANGE.
        managerArchived.val = [...(body.projects ?? [])];
      } catch {
        // Reachability is the watchdog's concern; keep stale data visible.
      }
    }

    // POST /api/v2/projects/<key>/archive | /unarchive ({} body — §S1b),
    // then refetch BOTH slices: the core refetch updates the home projects
    // row live (same contract the SSE projects frame drives), and the
    // archived refetch keeps the fold count/rows tracking the move.
    //
    // CR-CRU-122 §S4 — `pending` is the CALLER'S flag (one per row, created
    // beside the row's other states) rather than a shared one: two rows may
    // be mid-POST at once and neither may spin the other. It is raised here
    // and lowered in the `finally`, so a POST that never arrives leaves no
    // permanently spinning, permanently disabled control behind.
    async function postProjectLifecycle(key, action, pending) {
      pending.val = true;
      try {
        await fetch(`/api/v2/projects/${encodeURIComponent(key)}/${action}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        });
      } catch {
        // Reachability is the watchdog's concern; keep stale data visible.
      } finally {
        pending.val = false;
      }
      refetch();
      refetchArchived();
    }

    // Display view — canonical name + type badge + ✎ edit chip + archive
    // trigger (confirm-gated: the first click only reveals the in-row
    // confirm; only that second click POSTs), parameters line beneath
    // (sutRoot · liveness · retention · immutable key as TEXT, never bound
    // to an input).
    const ManagerRowView = (project, startEdit, archivePending) =>
      div(
        div(
          { class: "app-manager-row-head" },
          // The canonical name renders in a DIV on purpose: the storyboard's
          // "✎ edit" chip is found by text, and a project NAMED "Edit …"
          // must never shadow the row's real edit trigger.
          div({ class: "app-card-name" }, project.name || project.key),
          span({ class: "app-type-badge" }, project.type),
          button({ class: "app-chip app-manager-edit", onclick: startEdit }, "✎ edit"),
          button(
            {
              "data-testid": "manager-archive",
              class: "app-chip app-manager-archive",
              onclick: () => (managerArchivePending.val = project.key),
            },
            "archive",
          ),
          () =>
            managerArchivePending.val === project.key
              ? button(
                  {
                    "data-testid": "manager-archive-confirm",
                    class: "app-chip app-manager-archive-confirm",
                    // CR-CRU-122 §S4 — disabled for the whole POST: a
                    // disabled button dispatches no click at all, which is
                    // what closes the double-submit gap this CR's audit found.
                    disabled: archivePending,
                    onclick: async () => {
                      // The confirm used to be dismissed HERE, before the POST
                      // was even sent, which unmounted the very control that
                      // must show the wait. The dismissal MOVED into the
                      // settle path (CR-CRU-122's implementation note): the
                      // control stays mounted, disabled and spinning until the
                      // POST completes — failure included, since
                      // postProjectLifecycle swallows it and returns.
                      await postProjectLifecycle(project.key, "archive", archivePending);
                      managerArchivePending.val = null;
                    },
                  },
                  () => (archivePending.val ? Spinner() : ""),
                  "confirm archive",
                )
              : "",
        ),
        // F12's redraw: each fact on its OWN line; a long path or key wraps
        // instead of widening the drawer.
        div(
          { class: "app-card-meta app-manager-params app-manager-wrap" },
          `sutRoot ${project.sutRoot ?? ""}`,
        ),
        div({ class: "app-card-meta app-manager-params" }, livenessLabel(project)),
        div(
          { class: "app-card-meta app-manager-params" },
          // §S4 (CR-CRU-008) — the run-deletion gate reads on|off in the
          // card's run-history line, in either state.
          `keeps the last ${project.retention ?? MANAGER_RETENTION_DEFAULT} runs` +
            ` · agents may delete runs: ${project.allowRunDeletion === true ? "on" : "off"}`,
        ),
        div(
          { class: "app-card-meta app-manager-params app-manager-key app-manager-wrap" },
          `key ${project.key} (immutable)`,
        ),
      );

    // Edit-in-place — name/type/sutRoot + liveness overrides (t1/t2/t3,
    // edited in seconds, wired as ms) + retention; PATCH carries ONLY the
    // fields the user actually changed and NEVER the immutable key (§S1, the
    // `projectKey` guard in `handleProjectPatch` (src/v2.ts) — an echoed key
    // would 400 against the live server).
    // PATCH doesn't echo the updated project, so refetch to observe the edit.
    //
    // Cycle-28 fix (pre-existing cycle-27 defect): the name/type/sutRoot
    // states used to be CREATED here, inside the view/edit-swapping binding
    // that ManagerProjectRow wraps this component in — so that binding's
    // dependency tracking captured their `.val` reads (`value: name.val`),
    // and every input tick re-ran the scope and REBUILT the form with fresh
    // states, resetting the field before save() could read it. The states
    // now live in ManagerProjectRow (created once per row, next to
    // `editing`) and are handed in as `edit`; the inputs bind them as STATE
    // props (`value: edit.name`), never `.val`-reads, so the swapping
    // binding tracks only `editing` and typed values survive ticks.
    const ManagerRowEdit = (project, editing, edit) => {
      const { name, type, sutRoot, t1, t2, t3, retention, allowDeletion } = edit;
      // Diff baseline: the same effective values the fields were seeded with.
      const eff = { ...MANAGER_LIVENESS_DEFAULTS, ...(project.liveness ?? {}) };
      const effRetention = project.retention ?? MANAGER_RETENTION_DEFAULT;
      // Non-numeric input never PATCHes: a native number input sanitizes
      // junk to "" — empty (or unparseable) counts as UNCHANGED.
      const numOr = (raw) => {
        const s = String(raw).trim();
        if (s === "") return undefined;
        const n = Number(s);
        return Number.isFinite(n) ? n : undefined;
      };
      // CR-CRU-122 §S4 — the PATCH, in flight.
      const savePending = van.state(false);
      const save = async () => {
        const body = {};
        if (name.val !== (project.name ?? "")) body.name = name.val;
        if (type.val !== project.type) body.type = type.val;
        if (sutRoot.val !== (project.sutRoot ?? "")) body.sutRoot = sutRoot.val;
        // Liveness: seconds in the form, ms on the wire; ONLY changed keys
        // (the server partial-merges — unchanged siblings must be omitted).
        const liveness = {};
        const t1s = numOr(t1.val);
        if (t1s !== undefined && t1s * 1000 !== eff.staleAfterMs) liveness.t1_ms = t1s * 1000;
        const t2s = numOr(t2.val);
        if (t2s !== undefined && t2s * 1000 !== eff.tombstoneAfterMs) liveness.t2_ms = t2s * 1000;
        const t3s = numOr(t3.val);
        if (t3s !== undefined && t3s * 1000 !== eff.pruneAfterMs) liveness.t3_ms = t3s * 1000;
        if (Object.keys(liveness).length > 0) body.liveness = liveness;
        const ret = numOr(retention.val);
        if (ret !== undefined && ret !== effRetention) body.retention = ret;
        // §S4 (CR-CRU-008) — changed-keys-only, like every field above: the
        // danger toggle PATCHes only when it differs from the project's
        // current effective value (absent counts as false).
        if (allowDeletion.val !== (project.allowRunDeletion === true)) {
          body.allowRunDeletion = allowDeletion.val;
        }
        if (Object.keys(body).length > 0) {
          savePending.val = true;
          try {
            await fetch(`/api/v2/projects/${encodeURIComponent(project.key)}`, {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            });
          } catch {
            // Reachability is the watchdog's concern; keep stale data visible.
          } finally {
            savePending.val = false;
          }
        }
        // CR-CRU-122 §S4 — the form closes in the SETTLE path, never before
        // it: `editing` is lowered only once the PATCH above has come back
        // (or failed), so the save control the user pressed stays mounted,
        // disabled and spinning for the whole wait instead of vanishing with
        // its own request still on the wire.
        editing.val = false;
        refetch();
      };
      // F12's redraw: a caption, the field in seconds (or runs) and, beside
      // it, what the setting does. The label still WRAPS its field (the
      // association the labels tests pin); `display: contents` lets the
      // caption and the field sit in the row's grid columns.
      const settingRow = (testid, caption, control, unit, explain) =>
        div(
          { class: "app-manager-setting" },
          label(
            { "data-testid": `${testid}-label`, class: "app-manager-edit-label app-manager-setting-label" },
            span({ class: "app-manager-setting-caption" }, caption),
            span({ class: "app-manager-setting-value" }, control, span({ class: "app-manager-unit" }, unit)),
          ),
          span({ class: "app-card-meta app-manager-setting-explain" }, explain),
        );
      const numberInput = (testid, st) =>
        input({
          "data-testid": testid,
          type: "number",
          value: st,
          oninput: (e) => (st.val = e.target.value),
        });
      const d = MANAGER_LIVENESS_DEFAULTS;
      return div(
        { class: "app-manager-edit-form" },
        div(
          { class: "app-manager-row-head" },
          div({ class: "app-card-name" }, project.name || project.key),
          span({ class: "app-type-badge" }, project.type),
          span({ class: "app-chip on app-manager-editing" }, "editing…"),
        ),
        div({ class: "app-manager-group-head" }, "Project"),
        div(
          { class: "app-manager-project-grid" },
          label(
            { "data-testid": "manager-edit-name-label", class: "app-manager-edit-label" },
            "Name",
            input({
              "data-testid": "manager-edit-name",
              value: name,
              oninput: (e) => (name.val = e.target.value),
            }),
          ),
          label(
            { "data-testid": "manager-edit-type-label", class: "app-manager-edit-label" },
            "Type",
            select(
              {
                "data-testid": "manager-edit-type",
                onchange: (e) => (type.val = e.target.value),
              },
              option({ value: "backend", selected: project.type === "backend" }, "backend"),
              option({ value: "frontend", selected: project.type === "frontend" }, "frontend"),
            ),
          ),
          label(
            {
              "data-testid": "manager-edit-sutroot-label",
              class: "app-manager-edit-label app-manager-span-all",
            },
            "SUT root",
            input({
              "data-testid": "manager-edit-sutroot",
              value: sutRoot,
              oninput: (e) => (sutRoot.val = e.target.value),
            }),
          ),
        ),
        div(
          { class: "app-manager-group-head" },
          "Agent liveness ",
          span(
            { class: "app-card-meta" },
            "— how long an agent may stay silent; any call it makes counts as a heartbeat",
          ),
        ),
        settingRow(
          "manager-edit-t1",
          "Shown as stale after",
          numberInput("manager-edit-t1", t1),
          "s",
          "its card turns amber",
        ),
        settingRow(
          "manager-edit-t2",
          "Tombstoned after",
          numberInput("manager-edit-t2", t2),
          "s",
          ["greyed; its open runs are aborted ", span({ class: "app-manager-em" }, "agent died")],
        ),
        settingRow(
          "manager-edit-t3",
          "Removed after",
          numberInput("manager-edit-t3", t3),
          "s",
          "dropped from the agents list",
        ),
        div(
          { class: "app-card-meta app-manager-footnote" },
          "each must be longer than the one before; leave a field empty to keep its current value " +
            `(board defaults: ${d.staleAfterMs / 1000} s · ${d.tombstoneAfterMs / 1000} s · ${d.pruneAfterMs / 1000} s)`,
        ),
        div(
          { class: "app-manager-group-head" },
          "Run history ",
          span({ class: "app-card-meta" }, "— this one is about events, not agents"),
        ),
        settingRow(
          "manager-edit-retention",
          "Keep the last",
          numberInput("manager-edit-retention", retention),
          "runs",
          "older runs are evicted; the Runs timeline shows up to this many",
        ),
        // §S4 (CR-CRU-008) — the guarded-deletion DANGER toggle: enabling it
        // lets agents delete runs (with per-call user approval), so it wears
        // the destructive styling.
        label(
          {
            "data-testid": "manager-edit-allow-deletion-label",
            class: "app-manager-edit-label app-manager-danger-label",
          },
          input({
            "data-testid": "manager-edit-allow-deletion",
            type: "checkbox",
            class: "app-manager-danger-toggle",
            checked: allowDeletion,
            onchange: (e) => (allowDeletion.val = e.target.checked),
          }),
          " allow agents to delete runs ",
          span({ class: "app-card-meta" }, "(guarded · per-call approval)"),
        ),
        div(
          { class: "app-manager-actions" },
          button(
            {
              "data-testid": "manager-edit-save",
              class: "app-chip on",
              // CR-CRU-122 §S4 — no second PATCH while the first is in flight.
              disabled: savePending,
              onclick: save,
            },
            () => (savePending.val ? Spinner() : ""),
            "save",
          ),
          button({ class: "app-chip", onclick: () => (editing.val = false) }, "cancel"),
        ),
        div(
          { class: "app-card-meta app-manager-params app-manager-key app-manager-wrap" },
          `key ${project.key} (immutable)`,
        ),
      );
    };

    const ManagerProjectRow = (project) => {
      const editing = van.state(false);
      // CR-CRU-122 §S4 — this row's archive POST, in flight. Created HERE,
      // beside `editing` and outside the swapping binding below, for the same
      // reason the edit-field states are: a state created INSIDE that binding
      // is rebuilt every time it re-runs, so a view↔edit swap mid-POST would
      // reset the flag and drop both the spinner and the disabled guard.
      //
      // What that buys, exactly, and what it does NOT (measured, not assumed):
      // it survives the BINDING, not the row. `ManagerProjectRow` is itself
      // re-invoked by the manager pane's own binding,
      // `() => div([...state.projects].map(ManagerProjectRow))`, on every
      // projects refresh — the 5s poll, or an SSE projects frame — and each
      // re-invocation makes a FRESH `van.state(false)`, just as it discards
      // `editing`. A refresh landing mid-POST therefore DOES lose the spinner
      // and the disabled guard for the rest of that request. That is inherited
      // from how the manager list rebuilds, it is a race only against a
      // sub-second POST, and closing it is not this CR's business.
      // `ManagerArchivedRow` carries the same limit through
      // `archived.map(ManagerArchivedRow)`; `ManagerAddForm` does not — it is
      // invoked ONCE, eagerly, as a static child of the pane, so its
      // `submitPending` really does live as long as the manager is mounted.
      const archivePending = van.state(false);
      // Edit-field states live HERE — outside the swapping binding below —
      // so input ticks never rebuild the form (see ManagerRowEdit's note).
      // startEdit re-seeds them from the project on every ✎ edit click, so
      // a cancel-then-re-edit never shows stale draft values.
      // Liveness fields edit in SECONDS (the wire is ms — save() converts);
      // prefill is the current EFFECTIVE value: defaults merged with any
      // project.liveness override (§S2 verify fix round, cycle 29).
      const effLiveness = () => ({ ...MANAGER_LIVENESS_DEFAULTS, ...(project.liveness ?? {}) });
      const edit = {
        name: van.state(project.name ?? ""),
        type: van.state(project.type),
        sutRoot: van.state(project.sutRoot ?? ""),
        t1: van.state(String(effLiveness().staleAfterMs / 1000)),
        t2: van.state(String(effLiveness().tombstoneAfterMs / 1000)),
        t3: van.state(String(effLiveness().pruneAfterMs / 1000)),
        retention: van.state(String(project.retention ?? MANAGER_RETENTION_DEFAULT)),
        // §S4 (CR-CRU-008) — guarded-deletion config gate; absent = false.
        allowDeletion: van.state(project.allowRunDeletion === true),
      };
      const startEdit = () => {
        const eff = effLiveness();
        edit.name.val = project.name ?? "";
        edit.type.val = project.type;
        edit.sutRoot.val = project.sutRoot ?? "";
        edit.t1.val = String(eff.staleAfterMs / 1000);
        edit.t2.val = String(eff.tombstoneAfterMs / 1000);
        edit.t3.val = String(eff.pruneAfterMs / 1000);
        edit.retention.val = String(project.retention ?? MANAGER_RETENTION_DEFAULT);
        edit.allowDeletion.val = project.allowRunDeletion === true;
        editing.val = true;
      };
      return div(
        {
          "data-testid": "manager-project-row",
          "data-project-key": project.key,
          class: "app-manager-row",
        },
        () =>
          editing.val
            ? ManagerRowEdit(project, editing, edit)
            : ManagerRowView(project, startEdit, archivePending),
      );
    };

    // "archived (N)" fold row — the project's name + type + the unarchive
    // action (POST …/unarchive, then the same refetch pair brings the home
    // badge back live).
    const ManagerArchivedRow = (project) => {
      // CR-CRU-122 §S4 — this archived row's own unarchive POST, in flight.
      const unarchivePending = van.state(false);
      return div(
        {
          "data-testid": "manager-archived-row",
          "data-project-key": project.key,
          class: "app-manager-row app-manager-archived-row",
        },
        div(
          { class: "app-manager-row-head" },
          div({ class: "app-card-name" }, project.name || project.key),
          span({ class: "app-type-badge" }, project.type),
          button(
            {
              "data-testid": "manager-unarchive",
              class: "app-chip",
              disabled: unarchivePending,
              onclick: () => postProjectLifecycle(project.key, "unarchive", unarchivePending),
            },
            () => (unarchivePending.val ? Spinner() : ""),
            "unarchive",
          ),
        ),
      );
    };

    // The fold itself: header text EXACTLY `archived (N)`, ABSENT at N=0
    // (never "archived (0)"), collapsed by default; rows render only while
    // expanded. Bound as a function child so it tracks managerArchived.
    const ManagerArchivedFold = () => {
      const archived = managerArchived.val;
      if (archived.length === 0) return "";
      return div(
        { class: "app-manager-archived" },
        button(
          {
            "data-testid": "manager-archived-fold",
            class: "app-manager-fold",
            onclick: () => (managerArchivedOpen.val = !managerArchivedOpen.val),
          },
          `archived (${archived.length})`,
        ),
        () => (managerArchivedOpen.val ? div(archived.map(ManagerArchivedRow)) : ""),
      );
    };

    // + Add project — exactly name/type/sutRoot (never a key field); POST
    // /api/v2/projects, then refetch so the new badge appears in the
    // projects row without reload (the SSE projects frame drives the same
    // refetch when a change arrives from elsewhere).
    const ManagerAddForm = () => {
      const name = van.state("");
      const type = van.state("backend");
      const sutRoot = van.state("");
      // CR-CRU-122 §S4 — the POST, in flight: while it is, the add control
      // spins and refuses a second click (a doubled add is how the same
      // project gets created twice), and the `finally` guarantees the form
      // comes back to life even when the POST never arrives.
      const submitPending = van.state(false);
      const submit = async () => {
        submitPending.val = true;
        try {
          await fetch("/api/v2/projects", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name: name.val, type: type.val, sutRoot: sutRoot.val }),
          });
        } catch {
          // Reachability is the watchdog's concern; keep stale data visible.
        } finally {
          submitPending.val = false;
        }
        refetch();
      };
      return div(
        { "data-testid": "manager-add-form", class: "app-manager-add" },
        span({ class: "app-rail-title" }, "+ Add project"),
        // F12's redraw: the row stacks — name and type together, sutRoot
        // on its own line beneath them.
        div(
          { class: "app-manager-add-line app-manager-add-name-type" },
          input({
            "data-testid": "manager-add-name",
            placeholder: "name",
            oninput: (e) => (name.val = e.target.value),
          }),
          select(
            { "data-testid": "manager-add-type", onchange: (e) => (type.val = e.target.value) },
            option({ value: "backend" }, "backend"),
            option({ value: "frontend" }, "frontend"),
          ),
        ),
        div(
          { class: "app-manager-add-line" },
          input({
            "data-testid": "manager-add-sutroot",
            placeholder: "sutRoot",
            oninput: (e) => (sutRoot.val = e.target.value),
          }),
        ),
        button(
          {
            "data-testid": "manager-add-submit",
            class: "app-chip on",
            disabled: submitPending,
            onclick: submit,
          },
          () => (submitPending.val ? Spinner() : ""),
          "add",
        ),
      );
    };

    // The slide-over layer: scrim (click-to-close) + dark right sheet with
    // the ← home chip; home stays mounted beneath (route composes exactly
    // like the run-detail overlay — same surface, no chrome rebuild).
    const ProjectsManager = () => {
      // Fresh open: no dangling pending confirm, fold collapsed, and pull
      // the archived slice so the fold count is honest without a click.
      managerArchivePending.val = null;
      managerArchivedOpen.val = false;
      refetchArchived();
      return div(
        { class: "app-manager-layer" },
        div({
          "data-testid": "manager-scrim",
          class: "app-manager-scrim",
          onclick: () => closeManager(),
        }),
        div(
          { "data-testid": "projects-manager", class: "app-manager" },
          div(
            { class: "app-manager-head" },
            button({ class: "app-chip", onclick: () => closeManager() }, "← home"),
            span({ class: "app-rail-title" }, "Projects manager · /manage"),
          ),
          // The manager's OWN content box: the shared pane-scroll class would
          // pull in the workspace panes' `> *` width floor and push the
          // drawer sideways.
          div(
            { class: "app-manager-content" },
            () => div([...state.projects].map(ManagerProjectRow)),
            ManagerAddForm(),
            ManagerArchivedFold,
          ),
        ),
      );
    };

    // ── Workspace (§S4 header/tabs/runs + §S5.2 Project pane) ───────────
    // §S5.4 + fidelity #6 — the workspace top bar's locked composition:
    // logo FIRST (same element as home), then ← projects chip, then the
    // current project chip (name + type badge), then the Health Pill —
    // nothing else (no density toggle, no agent-count chip).
    const WorkspaceHeader = () =>
      div(
        { "data-testid": "workspace-header", class: "app-top" },
        Logo(),
        button({ class: "app-chip", onclick: () => navigate("/") }, "← projects"),
        () => {
          const p = currentProject();
          return span(
            { class: "app-chip on" },
            p ? p.name || p.key : state.route.projectKey,
            span({ class: "app-type-badge" }, p ? p.type : ""),
          );
        },
        HealthPill(),
      );

    // CR-CRU-016 §S1 tabs-hide (user decision 2026-07-16: "the
    // Runs/Coverage/Compile/BDD row is incongruent at the same level as the
    // drill-down — the navigation conflicts") — while a detail is open the
    // tabs ROW is retired from the surface: its `workspace-tabs` handle is
    // parked and the row hidden. The tab BUTTONS stay mounted so the active
    // tab's `on` state survives the detail (the one-rule's preserved tab
    // state) and every close path (chip / Escape / popstate) restores the
    // row with the same tab still selected.
    const WorkspaceTabs = () =>
      div(
        {
          "data-testid": () =>
            state.route.overlay === undefined ? "workspace-tabs" : "workspace-tabs-parked",
          class: () =>
            `app-top${state.route.overlay === undefined ? "" : " app-tabs-parked"}`,
        },
        () => {
        const project = currentProject();
        // §S1 addendum — pass the coverage field through so the Coverage tab
        // gates until the project has green-regression coverage.
        // The Timeline is offered on the desktop band only.
        const tabs = L.workspaceTabs({
          type: project?.type ?? "backend",
          latestCoverageEventId: project?.latestCoverageEventId,
        }).filter((t) => t.name !== "Timeline" || isDesktopBand());
        // The tabs stand in two labelled groups (storyboard F44, A), each
        // named to the eye by its label and to a screen reader as a group.
        const tabButton = (t) =>
            button(
              {
                "data-testid": "workspace-tab",
                // Reactive class — the tab BUTTON node stays mounted while
                // the active tab flips (CR-CRU-016: switching tabs or
                // opening a detail must not rebuild the tabs row).
                class: () =>
                  `app-chip${state.workspaceTab === t.name ? " on" : ""}${
                    t.disabled ? " disabled" : ""
                  }`,
                disabled: t.disabled,
                title: t.hint ?? "",
                // CR-CRU-079 §S1 — the Roadmap tab is a ROUTE (both doors
                // navigate, every exit routes back); the rest stay a swap.
                onclick: () => {
                  if (!t.disabled) selectWorkspaceTab(t.name);
                },
              },
              t.name,
            );
        return div(
          { class: "app-tab-groups" },
          L.TAB_GROUPS.map((g) =>
            div(
              {
                "data-testid": "workspace-tab-group",
                "data-group": g.name,
                role: "group",
                "aria-label": g.name,
                class: "app-tab-group",
              },
              span({ class: "app-tab-group-label", "aria-hidden": "true" }, g.name),
              tabs.filter((t) => g.tabs.includes(t.name)).map(tabButton),
            ),
          ),
        );
      });

    const WorkspaceRunsFeed = () =>
      div(
        { "data-testid": "pane-scroll", class: "app-pane-content" },
        paneRunway(
          div(
            { class: "app-timeline-head" },
            // §S5 fidelity #4 — workspace Runs pane label; #3 — density toggle
            // in this pane's header.
            div({ "data-testid": "pane-heading", class: "app-rail-title" }, () => {
              const p = currentProject();
              return `Run timeline — ${p ? p.name || p.key : state.route.projectKey}`;
            }),
            div({ class: "app-pane-controls" }, DensityToggle()),
          ),
          // The release filter shows settled runs only, so no running card.
          // CR-CRU-017 §S3 — a project whose FIRST run is still running has
          // no events yet, and "no runs yet" would be a lie: the run is right
          // there. The empty state is therefore about having nothing at all,
          // open or settled.
          RunningCards(
            () =>
              visibleEvents().length === 0
                ? div({ class: "app-empty" }, "no runs yet — ingest a run to light the forge")
                : span(),
            () => state.runsRelease !== null,
          ),
          () => {
            const filtered = ReleaseRunsFeed();
            if (filtered !== null) return filtered;
            const runs = visibleEvents();
            return runs.length === 0 ? span() : div(runFeed(runs, "workspace"));
          },
        ),
      );

    // CR-CRU-016 §S1 (C5) — the workspace detail is hosted by WorkspaceBody
    // (see WorkspaceRunDetail), so the tab panes render their feeds
    // directly; only the home timeline still paneSwaps.
    // CR-CRU-032 §S3 — explicit, accurate feedback when a `→ Runs` click's
    // anchor-fetch confirmed the boundary is truly pruned (empty events, no
    // `cycle`). A real DOM node in the Runs pane, never a silent no-op or the
    // old inaccurate `title` channel. Reactive on state.anchorFeedback.
    // CR-CRU-120 §S4 — the slot now carries `{cycleId, kind}`: a boundary the
    // server could not resolve at all is `pruned` (CR-CRU-032's verbatim
    // wording, unchanged), while a cycle it DID resolve with zero linked runs
    // is `empty` — an honest, materially different verdict, since nothing has
    // been lost and the pill keeps its live state. Both `cycleId` and `kind`
    // are read here, so a new verdict on the same cycle re-renders this node.
    const ANCHOR_FEEDBACK_TEXT = {
      pruned:
        "This cycle's Runs boundary has been pruned from the retained timeline — nothing to jump to.",
      empty: "No runs have been recorded for this cycle yet — nothing to jump to.",
    };

    const AnchorFetchFeedback = () => {
      const fb = state.anchorFeedback;
      if (fb === null || fb === undefined) return null;
      const text = ANCHOR_FEEDBACK_TEXT[fb.kind];
      if (text === undefined) return null;
      return div(
        {
          "data-testid": "anchor-fetch-feedback",
          class: "app-anchor-fetch-feedback app-card-meta",
          "data-cycle-id": fb.cycleId,
        },
        text,
      );
    };

    // The Runs tab filtered to one release (`?release=`): a banner naming it,
    // with the way back to the whole feed, over exactly the runs the
    // by-release read answered — settled runs only, as event cards.
    const ReleaseFilterBanner = () => {
      const release = state.runsRelease;
      if (release === null) return null;
      return div(
        { "data-testid": "runs-release-filter", class: "app-anchor-fetch-feedback app-card-meta" },
        `filtered to the runs filed under release ${release} `,
        button(
          { "data-testid": "runs-release-filter-clear", class: "app-chip", onclick: () => clearRunsRelease(true) },
          "← all runs",
        ),
      );
    };

    function ReleaseRunsFeed() {
      const release = state.runsRelease;
      if (release === null) return null;
      const held = releaseRuns.val;
      if (held === null || held.projectKey !== state.route.projectKey || held.release !== release) {
        return div({ class: "app-empty" }, `reading the runs filed under ${release}…`);
      }
      const runs = L.filterEvents(held.events, activeFilters()).filter((e) => e.kind !== "lifecycle");
      return runs.length === 0
        ? div({ class: "app-empty" }, `no runs filed under ${release}`)
        : div(runFeed(runs, "workspace"));
    }

    const WorkspaceRuns = () =>
      div(
        { "data-testid": "workspace-runs", class: greyed("app-center") },
        // Always yield a node (empty placeholder when no feedback) so VanJS
        // keeps this reactive binding alive — a `null`-first derived child is
        // GC'd and never re-renders (same guard as the home feed at §S0b).
        TimelineBack("Runs"),
        () => AnchorFetchFeedback() ?? span({ "aria-hidden": "true" }),
        () => ReleaseFilterBanner() ?? span({ "aria-hidden": "true" }),
        WorkspaceRunsFeed(),
      );

    // §S5 fidelity #5 + §S5.2 F8 anatomy (user defect 2026-07-15) — Vitals.
    // Both cards follow the F8 label-over-value hierarchy: a dim uppercase
    // label ABOVE a bright/600 value line. CYCLE HEALTH renders from
    // transition pairs alone, independent of coverage; the coverage-trend
    // card renders ONLY when coverage actually exists, with one bar per
    // green-coverage point from the already-loaded timeline slice.
    function medianMs(values) {
      if (values.length === 0) return 0;
      const sorted = [...values].sort((x, y) => x - y);
      const mid = Math.floor(sorted.length / 2);
      return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    }

    const CycleHealthCard = () => {
      const pairs = L.pairTransitions(
        L.filterEvents(state.events, { projectKey: state.route.projectKey }),
      );
      return div(
        { "data-testid": "cycle-health-card", class: "app-card app-vitals-card" },
        div(
          { "data-testid": "vitals-card-label", class: "app-vitals-label" },
          "CYCLE HEALTH (7d)",
        ),
        div(
          { "data-testid": "vitals-card-value", class: "app-vitals-value" },
          pairs.length === 0
            ? "no cycles yet"
            : [
                `${pairs.length} `,
                // §S5.2 (f) — the RED/GREEN tokens carry the SAME status
                // classes the timeline uses, never neutral dim ink.
                span({ class: "app-ratio-fail" }, "RED"),
                "→",
                span({ class: "app-ratio-pass" }, "GREEN"),
                ` · median ${fmtDuration(
                  medianMs(pairs.map((m) => m.greenEvent.timestamp - m.redEvent.timestamp)),
                )}`,
              ],
        ),
      );
    };

    // CR-CRU-023 §S2 — trend points come from the DURABLE server-side
    // rollup series (project.coverageTrend), NOT the transient state.events
    // feed (retention pruning collapsed that slice — the §S2 regression).
    const CoverageTrendCard = () => {
      const project = currentProject();
      const percent = project?.latestGreenCoverage?.lines?.percent;
      if (typeof percent !== "number") return null;
      // CR-CRU-028 §S1 — auto-coarsen the date-keyed { day, percent }[] series
      // (CR-CRU-033 §S3) into ≤16 zoom-level bucket bars: day/week/month width
      // hints, orange/yellow/green level color, latest bucket emphasized. The
      // caption reads the first/last BUCKET percent so text and bars agree.
      const buckets = L.coarsenCoverageTrend(project?.coverageTrend ?? []);
      const projectKey = project?.key;
      const points = project?.coverageTrend ?? [];
      const caption =
        buckets.length >= 2
          ? `${buckets[0].percent} → ${buckets[buckets.length - 1].percent}% lines`
          : `latest green coverage ${buckets.length === 1 ? buckets[0].percent : percent}%`;
      // CR-CRU-028 §S2 — a DAY bar with no matching within-retention regression
      // coverage event is retention-dimmed (DN §3.4): its rollup value still
      // renders, but the drill affordance is gone (no dead heat strip).
      const dayIsDim = (b) =>
        b.level === "day" &&
        L.coverageHeatSlices(state.events, projectKey, b.day).length === 0;
      // §S2 — accordion PER DEPTH over a drill PATH (state.coverageDrillPath):
      // path[d] is the representative `day` of the open bucket at depth d.
      // Clicking a bar at depth d opens it (path truncated to d, then this
      // node appended — replacing any sibling at d and dropping deeper), or
      // toggles it shut when it is already the open node at d. A reactive
      // array reassigned wholesale, so the card re-renders on change.
      const toggleAt = (depth, nodeDay) => {
        const p = state.coverageDrillPath;
        state.coverageDrillPath =
          p[depth] === nodeDay ? p.slice(0, depth) : [...p.slice(0, depth), nodeDay];
      };
      // The top-level open bucket (depth 0), keyed by its representative day
      // (unique per bucket). null = nothing unfolded.
      const openTop =
        state.coverageDrillPath.length === 0
          ? null
          : buckets.find((b) => b.day === state.coverageDrillPath[0]) ?? null;
      // §S2/§3.4 — a day bar (top OR revealed) with no matching within-
      // retention event unfolds no heat strip; used both to dim the affordance
      // and to suppress a dead strip.
      const heatStrip = (day) => {
        const slices = L.coverageHeatSlices(state.events, projectKey, day);
        if (slices.length === 0) return null;
        return div(
          { "data-testid": "coverage-drill-row", class: "app-drill-row" },
          div(
            { "data-testid": "coverage-heat-strip", class: "app-cov-heat-strip" },
            slices.map((s) =>
              div({
                "data-testid": "coverage-heat-slice",
                "data-event-id": s.eventId,
                class: `app-cov-heat-slice app-heat-slice-${s.level}`,
                onclick: () => openDrillin(s.eventId),
              }),
            ),
          ),
        );
      };
      // §S2 — the open drill row for the bucket/bar at `depth`, rendered
      // BENEATH the top bars (a sibling of the bars container, so its inner
      // bars are never counted as top-level bars). A day node unfolds a per-run
      // heat strip; a month/week node unfolds its finer bars — and each revealed
      // bar CASCADES one level deeper (month→week→day→heat strip, DN §3.3) by
      // re-scoping onto the `members` the unfold carries. Accordion per depth:
      // the child open below is whichever finer bar's day matches
      // coverageDrillPath[depth + 1].
      const DrillNode = (node, depth) => {
        if (node.level === "day") return heatStrip(node.day);
        const finer =
          depth === 0
            ? L.unfoldCoverageBucket(points, node.bucketKey, node.level)
            : L.unfoldCoverageSubset(node.members, node.level);
        const childDay = state.coverageDrillPath[depth + 1];
        const childNode =
          childDay === undefined ? null : finer.find((f) => f.day === childDay) ?? null;
        return div(
          { "data-testid": "coverage-drill-row", class: "app-drill-row" },
          div(
            { class: "app-trend-bars app-drill-bars" },
            finer.map((f) => {
              const dim = dayIsDim(f);
              const attrs = {
                "data-testid": "coverage-trend-bar",
                class: `app-trend-bar app-trend-bar-${f.level} app-trend-bar-${L.coverageLevelClass(
                  f.percent,
                )}${dim ? " app-trend-bar-retention-dim" : ""}`,
                style: `height:${f.percent}%;`,
              };
              // A revealed DAY bar with no within-retention event is inert
              // (dim + aria-disabled, no onclick, no heat strip) — same rule as
              // the top day bars (DN §3.4). Every other revealed bar drills one
              // level deeper.
              if (dim) attrs["aria-disabled"] = "true";
              else attrs.onclick = () => toggleAt(depth + 1, f.day);
              return div(attrs);
            }),
          ),
          childNode === null ? null : DrillNode(childNode, depth + 1),
        );
      };
      return div(
        { "data-testid": "coverage-trend-card", class: "app-card app-vitals-card" },
        div(
          { "data-testid": "vitals-card-label", class: "app-vitals-label" },
          "COVERAGE TREND (green regressions)",
        ),
        // §S1 — bars render whenever the series coarsens to ≥1 bucket.
        buckets.length > 0
          ? div(
              { "data-testid": "coverage-trend-bars", class: "app-trend-bars" },
              buckets.map((b) => {
                const dim = dayIsDim(b);
                const attrs = {
                  "data-testid": "coverage-trend-bar",
                  class: `app-trend-bar app-trend-bar-${b.level} app-trend-bar-${L.coverageLevelClass(
                    b.percent,
                  )}${b.isLatest ? " app-trend-bar-latest" : ""}${
                    dim ? " app-trend-bar-retention-dim" : ""
                  }`,
                  style: `height:${b.percent}%;`,
                };
                // §S2 — a dimmed day bar is inert (aria-disabled, no onclick):
                // clicking it never opens a drill row or a dead heat strip.
                if (dim) attrs["aria-disabled"] = "true";
                else attrs.onclick = () => toggleAt(0, b.day);
                return div(attrs);
              }),
            )
          : null,
        () => (openTop === null ? null : DrillNode(openTop, 0)) ?? span(),
        div({ "data-testid": "vitals-card-value", class: "app-vitals-value" }, caption),
      );
    };

    const VitalsRail = () =>
      div(
        { "data-testid": "vitals-rail", class: "app-rail-section" },
        div(
          { "data-testid": "pane-section-title", class: "app-pane-section-title" },
          "Vitals",
        ),
        () => CycleHealthCard(),
        () => CoverageTrendCard() ?? span(),
      );

    // §S5.2 — coverage meter on the project card (latest green coverage).
    // Integration AC (§nav table): clicking the meter opens the drill-in of
    // the project's latest-green-coverage event; without one there is no
    // meter (and nothing clickable), just "no coverage yet".
    const CoverageMeter = (project) => {
      const percent = project.latestGreenCoverage?.lines?.percent;
      if (typeof percent !== "number") {
        return div({ class: "app-card-meta" }, "no coverage yet");
      }
      const eventId = project.latestCoverageEventId;
      const props = { "data-testid": "coverage-meter", class: "app-coverage" };
      if (eventId !== undefined && eventId !== null) {
        props.class = "app-coverage clickable";
        props.onclick = () =>
          navigate(
            `/p/${encodeURIComponent(project.key)}/run/${encodeURIComponent(eventId)}`,
          );
      }
      // §S5.2 (c) — the caption carries BOTH metrics when functions coverage
      // exists: `cov <lines>% lines · fn <functions>%`.
      const fnPercent = project.latestGreenCoverage?.functions?.percent;
      const caption =
        typeof fnPercent === "number"
          ? `cov ${percent}% lines · fn ${fnPercent}%`
          : `cov ${percent}% lines`;
      return div(
        props,
        div({ class: "app-card-meta" }, caption),
        div(
          { class: "app-meter" },
          div({ class: "app-meter-fill", style: `width:${Math.min(100, percent)}%;` }),
        ),
      );
    };

    // §S5.2 (f) — the latest-run status line carries the universal status
    // palette (pass-green when passing / fail-red when failing), never only
    // neutral dim ink. Its tone comes from the same decision as its words: a
    // compile result with errors is a failure, a clean one a pass, and an
    // aborted run is neither.
    const ProjectStatusLine = (project) => {
      const { tone } = L.projectStatus(project);
      const statusCls = tone === null ? "" : ` app-ratio-${tone}`;
      return div(
        {
          "data-testid": "project-status-line",
          class: `app-card-meta app-status-line${statusCls}`,
        },
        () => L.projectRollupLabel(project),
      );
    };

    const ProjectPaneCard = (project) =>
      div(
        { class: "app-card app-pane-card" },
        div({ class: "app-card-name" }, project.name || project.key),
        div(
          { class: "app-card-meta" },
          `${project.type} · ${project.agentsOnline}/${project.agentsTotal} agents online`,
        ),
        ProjectStatusLine(project),
        CoverageMeter(project),
      );

    // CR-CRU-093 §S3 — the rail's collapsed flag is keyed OUTSIDE the render
    // tree, on the `lensOpenKeys` shape: a holder, a van.state rev beside it,
    // a predicate that reads the rev to subscribe its enclosing binding, and a
    // toggle that flips the holder and bumps the rev. The shell re-renders on
    // every SSE frame and on the 5s poll fallback, so a mount-local flag would
    // silently re-expand the rail on the next tick (the CR-CRU-077 bug).
    // CR-CRU-093 §S4/AC5 — the flag is a persisted workspace preference,
    // stored exactly like the density mode above: ONE key, a closed value set,
    // read HERE — in `main`'s body, before the first render — so the very
    // first frame the pane paints on already has the stored width. Applying it
    // from an effect or a post-mount callback paints an expanded flash first.
    // AC6 — an `includes` guard over the closed set, so absent, empty,
    // whitespace, wrongly-typed and wrongly-cased values all mean "expanded",
    // silently; and a storage accessor that throws (privacy mode, storage
    // disabled) costs the preference, never the boot.
    const RAIL_STORAGE_KEY = "crucible.rail.collapsed";
    const RAIL_STATES = ["collapsed", "expanded"];
    let storedRail = null;
    try {
      storedRail = window.localStorage.getItem(RAIL_STORAGE_KEY);
    } catch {
      storedRail = null;
    }
    let railCollapsed =
      (RAIL_STATES.includes(storedRail) ? storedRail : "expanded") === "collapsed";
    // The Timeline's own choice, under a key of its own: folded at first, by
    // itself; opened there, open there from then on. Neither tab's choice
    // moves the other's.
    const TIMELINE_RAIL_KEY = "crucible.timeline.rail";
    let storedTimelineRail = null;
    try {
      storedTimelineRail = window.localStorage.getItem(TIMELINE_RAIL_KEY);
    } catch {
      storedTimelineRail = null;
    }
    let timelineRailCollapsed = (RAIL_STATES.includes(storedTimelineRail) ? storedTimelineRail : "collapsed") === "collapsed";
    const onTimelineRoute = () => state.route.page === "workspace" && state.route.timeline === true;
    const railCollapsedRev = van.state(0);
    // CR-CRU-018 DN decisions 3 + 9 — the VIEWPORT trigger of this SAME
    // collapse (one mechanism, two triggers). The band is read from the
    // `--band` token styles.css publishes, and the boundary to watch from its
    // `--bp-phone-max` token — neither is re-declared here as a pixel value.
    // A MediaQueryList fires only when the phone boundary is crossed (never
    // on every resize frame). On the phone band the pane is collapsed to its
    // foot strip unless the user has opened it as a sheet; that open flag is
    // EPHEMERAL — a plain holder that is never stored — so a phone visit
    // never writes RAIL_STORAGE_KEY, and leaving the phone band hands the
    // pane straight back to the user's stored `railCollapsed` choice.
    const rootTokens = () => window.getComputedStyle(document.documentElement);
    const readPhoneBand = () => rootTokens().getPropertyValue("--band").trim() === "phone";
    const phoneBand = van.state(readPhoneBand());
    let bandSheetOpen = false;
    const phoneMax = rootTokens().getPropertyValue("--bp-phone-max").trim();
    if (phoneMax !== "" && typeof window.matchMedia === "function") {
      window.matchMedia(`(width <= ${phoneMax})`).addEventListener("change", () => {
        const phone = readPhoneBand();
        if (phone === phoneBand.val) return;
        bandSheetOpen = false;
        phoneBand.val = phone;
      });
    }
    const isPhoneBand = () => phoneBand.val;
    // The desktop band, read from the same `--band` token: the Timeline is
    // offered only there. No token at all (no sheet) reads as desktop.
    const readDesktopBand = () => {
      const band = rootTokens().getPropertyValue("--band").trim();
      return band !== "phone" && band !== "tablet";
    };
    const desktopBand = van.state(readDesktopBand());
    const tabletMax = rootTokens().getPropertyValue("--bp-tablet-max").trim();
    if (tabletMax !== "" && typeof window.matchMedia === "function") {
      window.matchMedia(`(width <= ${tabletMax})`).addEventListener("change", () => {
        desktopBand.val = readDesktopBand();
      });
    }
    const isDesktopBand = () => desktopBand.val;
    const isRailCollapsed = () => {
      railCollapsedRev.val; // subscribe the enclosing binding to toggle flips
      if (isPhoneBand()) return !bandSheetOpen;
      return onTimelineRoute() ? timelineRailCollapsed : railCollapsed;
    };
    const isBandSheetOpen = () => {
      railCollapsedRev.val;
      return isPhoneBand() && bandSheetOpen;
    };
    const toggleRailCollapsed = () => {
      if (isPhoneBand()) {
        // The viewport trigger's toggle: flips the ephemeral sheet, and
        // deliberately writes NOTHING to storage (DN decision 3).
        bandSheetOpen = !bandSheetOpen;
        railCollapsedRev.val += 1;
        return;
      }
      const timeline = onTimelineRoute();
      if (timeline) timelineRailCollapsed = !timelineRailCollapsed;
      else railCollapsed = !railCollapsed;
      railCollapsedRev.val += 1;
      try {
        if (timeline) window.localStorage.setItem(TIMELINE_RAIL_KEY, timelineRailCollapsed ? "collapsed" : "expanded");
        else window.localStorage.setItem(RAIL_STORAGE_KEY, railCollapsed ? "collapsed" : "expanded");
      } catch {
        // A full or disabled store loses the preference, not the toggle.
      }
    };
    // CR-CRU-093 §S2/AC9 — the collapsed modifier composes INTO `greyed()`'s
    // reactive closure instead of replacing it: ONE binding reads both the rev
    // and `state.backendUp`, so a liveness flip cannot drop the modifier and a
    // collapse cannot drop `greyed`. An imperative classList write would be
    // wiped by the next flip.
    const railClass = () =>
      greyed(
        isRailCollapsed()
          ? "app-pane app-pane-collapsed"
          : isBandSheetOpen()
            ? "app-pane app-band-sheet"
            : "app-pane",
      )();

    // CR-CRU-018 DN decision 9 — the phone band's collapsed form: a foot
    // strip that still states what the pane holds (project name, live-agent
    // count, and the project's health dot — the SAME liveness dot its badge
    // carries in the projects row, so no new visual channel is drawn). A tap
    // is the collapse mechanism's own toggle, opening the pane as a sheet.
    const ProjectBandFoot = (project) =>
      button(
        {
          "data-testid": "project-band-foot",
          class: "app-band-foot",
          "aria-expanded": "false",
          onclick: toggleRailCollapsed,
        },
        span({ class: `app-dot ${project.active === false ? "o" : "g"}` }),
        span({ class: "app-card-name" }, project.name || project.key),
        span(
          { class: "app-card-meta" },
          `${project.agentsOnline}/${project.agentsTotal} agents online`,
        ),
        // On the phone band the project's week rides the foot strip.
        span(
          { "data-testid": "project-band-velocity", class: "app-card-meta" },
          () => `${weekFigure()} pts this week`,
        ),
        span({ class: "app-band-foot-open" }, "open"),
      );

    // The Project band's Velocity card (storyboard F40, F41): the project's
    // points merged this week, local time, whatever the release, as its main
    // number; Monday to Sunday over last week's days, or the last six weeks;
    // the points in progress on their own line, in no total; the focused
    // release's pace beside the pace it needs; then the secondary FLOW line
    // (exec · gate per cycle), never summed into velocity. It draws the
    // velocity answer as answered: which day is today, which week is open and
    // what a release needs all come from it. It rides the Project pane and is
    // the same on every tab. Its heading is a plain section title, not a
    // `pane-section-title` handle: the pane's two named sections (Project,
    // Vitals) are unchanged.
    const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    const WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
    // A `YYYY-MM-DD` date as the card prints it: `27 Dec`; `27` alone.
    const cardDate = (iso) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;
    const cardDay = (iso) => String(Number(iso.slice(8, 10)));
    // Calendar arithmetic on a `YYYY-MM-DD` date: no zone enters it.
    const addIsoDays = (iso, n) =>
      new Date(
        Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)) + n),
      )
        .toISOString()
        .slice(0, 10);
    const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
    // The card reads by days or by weeks, through a days | weeks switch on the
    // card. The choice is a persisted preference, stored like the density mode
    // and the rail flag: ONE key, a closed value set, an `includes` guard
    // (anything else means "day"), and a storage accessor that throws costs
    // the preference, never the boot. It changes this card's bars only.
    const VELOCITY_VIEW_STORAGE_KEY = "crucible.velocity.view";
    const VELOCITY_VIEWS = ["day", "week"];
    const VELOCITY_VIEW_LABELS = { day: "days", week: "weeks" };
    let storedVelocityView = null;
    try {
      storedVelocityView = window.localStorage.getItem(VELOCITY_VIEW_STORAGE_KEY);
    } catch {
      storedVelocityView = null;
    }
    const velocityView = van.state(
      VELOCITY_VIEWS.includes(storedVelocityView) ? storedVelocityView : "day",
    );
    const chooseVelocityView = (view) => {
      velocityView.val = view;
      try {
        window.localStorage.setItem(VELOCITY_VIEW_STORAGE_KEY, view);
      } catch {
        // A full or disabled store loses the preference, not the switch.
      }
    };
    // The switch's options bind `aria-pressed` and their class to the view, so
    // a flip updates them in place (the card itself is not rebuilt).
    const VelocityViewToggle = () =>
      span(
        { "data-testid": "velocity-view-toggle", class: "app-velocity-toggle", role: "group" },
        VELOCITY_VIEWS.map((view) =>
          button(
            {
              "data-testid": `velocity-view-${view}`,
              type: "button",
              class: () => (velocityView.val === view ? "app-velocity-view on" : "app-velocity-view"),
              "aria-pressed": () => String(velocityView.val === view),
              onclick: () => chooseVelocityView(view),
            },
            VELOCITY_VIEW_LABELS[view],
          ),
        ),
      );
    // A bar's height on the card's one scale, in percent of the bars' box.
    const barHeight = (points, top) => `height:${((points / top) * 100).toFixed(2)}%;`;
    const slotFoot = (points, label) => [
      div({ class: "app-velocity-slot-points" }, points),
      div({ class: "app-velocity-slot-label" }, label),
    ];
    // Days: Monday to Sunday, this week's points over last week's days
    // outlined, on one scale. The answer's `week.days` runs Monday to today; a
    // day past it is still to come, and draws no bar and no number.
    const VelocityDays = (week, lastWeek) => {
      const thisDays = week.days ?? [];
      const lastDays = lastWeek?.days ?? [];
      const top = Math.max(1, ...thisDays.map((d) => d.points), ...lastDays.map((d) => d.points));
      return div(
        {
          "data-testid": "velocity-bars",
          class: "app-velocity-bars",
          role: "img",
          "aria-label": "points merged each day this week, Monday to Sunday, over last week's days outlined",
        },
        WEEKDAYS.map((name, i) => {
          const today = thisDays[i];
          const last = lastDays[i];
          return div(
            { "data-testid": "velocity-day-slot", class: "app-velocity-slot", "data-day": addIsoDays(week.start, i) },
            div(
              { class: "app-velocity-slot-bars" },
              div({
                "data-testid": "velocity-day-last",
                class: "app-velocity-last",
                style: barHeight(last?.points ?? 0, top),
              }),
              today === undefined
                ? null
                : div({ "data-testid": "velocity-day-bar", class: "app-velocity-bar", style: barHeight(today.points, top) }),
            ),
            ...slotFoot(
              span({ "data-testid": "velocity-day-points" }, today === undefined ? "" : fmtPoints(today.points)),
              name,
            ),
          );
        }),
      );
    };
    // Weeks: the last six by their Mondays, the open one outlined.
    const VelocityWeeks = (weeks, openStart) => {
      const top = Math.max(1, ...weeks.map((w) => w.points));
      return div(
        {
          "data-testid": "velocity-bars",
          class: "app-velocity-bars",
          role: "img",
          "aria-label": "points merged in each of the last six weeks, this week outlined",
        },
        weeks.map((w) => {
          const open = w.start === openStart;
          return div(
            { "data-testid": "velocity-week-slot", class: "app-velocity-slot", "data-week": w.start, "data-open": String(open) },
            div(
              { class: "app-velocity-slot-bars" },
              div({ class: open ? "app-velocity-bar app-velocity-bar-open" : "app-velocity-bar", style: barHeight(w.points, top) }),
            ),
            ...slotFoot(
              span({ "data-testid": "velocity-week-points" }, fmtPoints(w.points)),
              span({ "data-testid": "velocity-week-label" }, cardDate(w.start)),
            ),
          );
        }),
      );
    };
    // `Mon 21 – Tue 22 Dec · last week 86, 46 by Tuesday`.
    const weekSpanText = (week, lastWeek) => {
      const thisDays = week.days ?? [];
      const at = Math.max(0, thisDays.length - 1);
      const today = thisDays.length > 0 ? thisDays[at].day : week.start;
      const first = today.slice(0, 7) === week.start.slice(0, 7) ? cardDay(week.start) : cardDate(week.start);
      const span = at === 0 ? `Mon ${cardDate(week.start)}` : `Mon ${first} – ${WEEKDAYS[at]} ${cardDate(today)}`;
      if (lastWeek === undefined || lastWeek === null) return span;
      const byNow = (lastWeek.days ?? []).slice(0, at + 1).reduce((sum, d) => sum + d.points, 0);
      return `${span} · last week ${fmtPoints(lastWeek.points)}, ${fmtPoints(byNow)} by ${WEEKDAY_NAMES[at]}`;
    };
    // `5 full weeks before it · average 79`: the weeks before the open one.
    const weeksAverageText = (weeks, openStart) => {
      const full = weeks.filter((w) => w.start !== openStart);
      if (full.length === 0) return "no full week before it";
      const average = Math.round(full.reduce((sum, w) => sum + w.points, 0) / full.length);
      return `${plural(full.length, "full week")} before it · average ${average}`;
    };
    // The points in progress, in no total: one CR by name, several by count,
    // each with its cycles done of planned; an unpointed CR is named.
    const inProgressText = (inProgress) => {
      const crs = Array.isArray(inProgress?.crs) ? inProgress.crs : [];
      if (crs.length === 0) return "nothing in progress";
      const points = `${fmtPoints(inProgress.points ?? 0)} pts in progress`;
      const done = crs.reduce((sum, c) => sum + c.cyclesDone, 0);
      const planned = crs.reduce((sum, c) => sum + c.cyclesPlanned, 0);
      const unpointed = crs.filter((c) => typeof c.points !== "number").map((c) => c.cr);
      const parts = [points, crs.length === 1 ? crs[0].cr : `${crs.length} CRs`, `${done} of ${planned} cycles done`];
      if (unpointed.length > 0) parts.push(crs.length === 1 ? "unpointed" : `unpointed: ${unpointed.join(", ")}`);
      return parts.join(" · ");
    };
    // The focused release's line, by its stage.
    const releaseOutcomeText = (v) => {
      if (v.outcome === "ahead") return `${plural(v.outcomeDays ?? 0, "day")} early`;
      if (v.outcome === "behind") return `${plural(v.outcomeDays ?? 0, "day")} late`;
      if (v.outcome === "on-time") return "on time";
      return "no target";
    };
    const releaseDetailText = (v) => {
      if (v.stage === "not-started") return "not started · the clock starts at its first cycle";
      if (v.stage === "shipped") {
        const merged = (v.days ?? []).reduce((sum, d) => sum + d.points, 0);
        const shipped = typeof v.deliveredAt === "number" ? ` · shipped ${cardDate(isoDay(v.deliveredAt * 1000))}` : "";
        return `${fmtPoints(merged)} pts in ${plural(v.sampleDays, "day")}${shipped}, ${releaseOutcomeText(v)}`;
      }
      const parts = [`${fmtPoints(v.pointsLeft ?? 0)} of ${fmtPoints(v.totalPoints ?? 0)} left`, `day ${v.sampleDays}`];
      if (typeof v.target !== "number") parts.push("no target");
      else if (typeof v.daysLeft === "number") {
        parts.push(`${plural(v.daysLeft, "day")} to ${cardDate(calendarDay(v.target * 1000))}, today included`);
      } else parts.push(`target ${cardDate(calendarDay(v.target * 1000))} passed`);
      return parts.join(" · ");
    };
    const ReleaseLine = (v) => {
      if (typeof v.release !== "string") {
        return div({ "data-testid": "velocity-release", class: "app-velocity-release" }, "no release in focus");
      }
      const pace = typeof v.pointsPerDay === "number" ? v.pointsPerDay.toFixed(1) : "—";
      // A release not started has no needed pace, whatever the answer carries.
      const needed =
        typeof v.paceNeeded === "number" && v.stage !== "not-started"
          ? [
              " · needs ",
              b(
                {
                  "data-testid": "velocity-release-needed",
                  class: "app-velocity-needed",
                  "data-tone": (v.pointsPerDay ?? 0) < v.paceNeeded ? "amber" : "green",
                },
                v.paceNeeded.toFixed(1),
              ),
            ]
          : [];
      return div(
        { "data-testid": "velocity-release", class: "app-velocity-release", "data-stage": v.stage ?? "" },
        div(
          { class: "app-velocity-release-pace" },
          `${v.release} · `,
          b({ "data-testid": "velocity-release-pace" }, pace),
          " pts / day",
          ...needed,
        ),
        " ",
        div({ class: "app-velocity-release-detail" }, releaseDetailText(v)),
      );
    };
    const VelocityCard = () => {
      const v = velocityData.val ?? {};
      const week = v.week !== null && typeof v.week === "object" ? v.week : null;
      const weeks = Array.isArray(v.weeks) ? v.weeks : [];
      const isWeek = () => velocityView.val === "week";
      const flow = v.flow ?? {};
      const flowText =
        typeof flow.execMsPerCycle === "number" && typeof flow.gateMsPerCycle === "number"
          ? `flow · exec ${fmtFlowMs(flow.execMsPerCycle)} · gate ${fmtFlowMs(
              flow.gateMsPerCycle,
            )} per cycle`
          : "flow · no timed cycles yet";
      return div(
        { class: "app-rail-section app-velocity" },
        div({ class: "app-pane-section-title" }, "Velocity"),
        div(
          { "data-testid": "project-velocity", class: "app-card app-velocity-card" },
          div(
            { class: "app-velocity-head" },
            div(
              { "data-testid": "velocity-this-week", class: "app-velocity-value" },
              b(week === null ? "—" : fmtPoints(week.points)),
              " pts this week",
            ),
            VelocityViewToggle(),
          ),
          week === null
            ? div({ class: "app-velocity-sub" }, "no week read yet")
            : () =>
                isWeek()
                  ? div(
                      div({ "data-testid": "velocity-weeks-average", class: "app-velocity-sub" }, weeksAverageText(weeks, week.start)),
                      VelocityWeeks(weeks, week.start),
                      div({ class: "app-velocity-note" }, "weeks start on Monday · outlined = this week, still open"),
                    )
                  : div(
                      div({ "data-testid": "velocity-week-span", class: "app-velocity-sub" }, weekSpanText(week, v.lastWeek)),
                      VelocityDays(week, v.lastWeek),
                    ),
          div(
            {
              "data-testid": "velocity-in-progress",
              class: (v.inProgress?.crs ?? []).length > 0 ? "app-velocity-note app-velocity-busy" : "app-velocity-note",
            },
            inProgressText(v.inProgress),
          ),
          ReleaseLine(v),
          div({ "data-testid": "velocity-flow", class: "app-card-meta app-velocity-flow" }, flowText),
        ),
      );
    };

    // DN decision 9 — the sheet's backdrop: tapping it closes the sheet
    // through the same toggle. It sits OUTSIDE the pane (a fixed pane is its
    // own stacking context, so a backdrop inside it could not sit beneath it).
    const ProjectBandBackdrop = () =>
      isBandSheetOpen()
        ? div({
            "data-testid": "project-band-backdrop",
            class: "app-band-backdrop",
            onclick: toggleRailCollapsed,
          })
        : "";

    // §S5.2 — the workspace's right rail: project card, then the project's
    // agents (live + tombstoned) as ⌁-marked indented sub-rows, then Vitals,
    // then Velocity (Velocity sits below Vitals).
    // This pane exists ONLY inside the workspace.
    const ProjectPane = () =>
      div(
        {
          // DN decision 9 — on the phone band the EXPANDED pane is the sheet;
          // its handle says so, as the parked tabs row's does (WorkspaceTabs).
          "data-testid": () => (isBandSheetOpen() ? "project-band-sheet" : "project-pane"),
          class: railClass,
        },
        () => {
          if (!isPhoneBand() || !isRailCollapsed()) return "";
          const p = currentProject();
          return p === null ? "" : ProjectBandFoot(p);
        },
        // §S5.2 (a) — F8 section title above the project card (uppercase
        // mono, ember accent, wide letter-spacing — styles.css).
        // CR-CRU-093 §S2 — the title now heads a ROW that also carries the
        // collapse control, so the control lives ON the pane and the collapsed
        // sliver keeps it on screen (design §14.1). Collapsed, the row swaps
        // the title for the rotated `Project · Vitals` label.
        div(
          { class: "app-pane-head" },
          div(
            { "data-testid": "pane-section-title", class: "app-pane-section-title" },
            "Project",
          ),
          button(
            {
              "data-testid": "rail-toggle",
              class: "app-rail-toggle",
              // AC10 — the accessible name rides on `aria-label` so the glyph
              // cannot pollute it, and `aria-expanded` tracks every step (the
              // shell's first).
              "aria-label": () =>
                isRailCollapsed() ? "expand project rail" : "collapse project rail",
              "aria-expanded": () => (isRailCollapsed() ? "false" : "true"),
              onclick: toggleRailCollapsed,
            },
            () => (isRailCollapsed() ? "»" : "«"),
          ),
          () =>
            isRailCollapsed()
              ? span({ class: "app-rail-sliver-label" }, "Project · Vitals")
              : "",
        ),
        () => {
          const p = currentProject();
          return p === null ? div() : ProjectPaneCard(p);
        },
        // CR-CRU-123 §S2 — a 🗺 shortcut stood HERE and is retired (user
        // ruling, 2026-09-12). It shipped under CR-CRU-014 §S3 as a second
        // door onto the /p/<key>/roadmap route; CR-CRU-076 then made Roadmap
        // the LEFTMOST tab of the strip two inches away, and a duplicate door
        // beside the original stopped earning its space. The surviving door is
        // the tab, unchanged — CR-CRU-079 §S1's pathname/pushState contract is
        // now driven through it. Nothing was removed from the stylesheet with
        // it: the class it carried was styled nowhere.
        div({ class: "app-agent-subrows" }, () =>
          visibleAgents().length === 0
            ? div({ class: "app-empty" }, "no agents yet")
            : div(visibleAgents().map(AgentRow)),
        ),
        VitalsRail(),
        () => VelocityCard(),
      );

    // ── A run's coverage files ──────────────────────────────────────────
    // One table lists a run's coverage file by file, on the Coverage tab and
    // on the run's own page. What a surface shows of a run is that run's
    // state, kept here by event id: the files read, whether every file was
    // asked for, a read in flight, a failure. A surface drawn again for the
    // same run finds the state and reads nothing.
    //
    // A state's value is one of:
    //   { phase: "loading" }                       the first read is in flight
    //   { phase: "failed" }                        the first read failed
    //   { phase: "ready", count, root, stack, files, more }
    // where `more` is the read of every file: "idle", "loading" or "failed".
    const COVERAGE_FILES_OPENING = 50;
    const COVERAGE_FILES_FAILED = "could not read this run's files";
    const coverageFiles = new Map();

    // What a read of a run's files answered, or null when the answer does not
    // carry them (an answer without the file keys).
    const coverageFilesAnswer = (body) => {
      const ev = body !== null && typeof body === "object" ? body.event : undefined;
      if (ev === undefined || ev === null || typeof ev !== "object") return null;
      if (typeof ev.coverageFileCount !== "number" || !Array.isArray(ev.coverageFiles)) return null;
      return {
        count: ev.coverageFileCount,
        root: typeof ev.coverageRoot === "string" ? ev.coverageRoot : "",
        stack: ev.stack,
        files: ev.coverageFiles,
      };
    };

    // Read a run's files: its first 50, or every one of them when `all`. The
    // answer is the run's; one that arrives after the run's state was dropped
    // is discarded.
    async function readCoverageFiles(eventId, all) {
      let entry = coverageFiles.get(eventId);
      if (entry === undefined) {
        entry = van.state({ phase: "loading" });
        coverageFiles.set(eventId, entry);
      } else if (all) {
        entry.val = { ...entry.val, more: "loading" };
      } else {
        entry.val = { phase: "loading" };
      }
      let answer = null;
      try {
        const limit = all ? "" : `&files=${COVERAGE_FILES_OPENING}`;
        const res = await fetch(
          `/api/v2/events/${encodeURIComponent(eventId)}?depth=coverage${limit}`,
        );
        if (res.ok === true) answer = coverageFilesAnswer(await res.json());
      } catch {
        // A read that never answered is a failed read: the table says so.
        answer = null;
      }
      if (coverageFiles.get(eventId) !== entry) return;
      if (answer !== null) entry.val = { phase: "ready", ...answer, more: "idle" };
      else if (all) entry.val = { ...entry.val, more: "failed" };
      else entry.val = { phase: "failed" };
    }

    // A file's name as its row shows it: without the directories every file
    // of the run shares, and with a break opportunity (a zero-width space)
    // after each `/` for the media that wrap it. Where the name stays on one
    // line the opportunity is never taken.
    const coverageFileName = (path, root) => {
      const name = root !== "" && path.startsWith(root) ? path.slice(root.length) : path;
      return name.replace(/\/(?=.)/g, "/\u200B");
    };

    const CoverageFileRow = (file, root) => {
      const lines = file.lines;
      const fns = file.functions;
      return div(
        { "data-testid": "coverage-file-row", class: "app-coverage-file", title: file.path },
        span(
          { class: "app-coverage-file-name" },
          span({ class: "app-coverage-file-path" }, coverageFileName(file.path, root)),
        ),
        span({ class: "app-coverage-file-lines" }, `${lines.covered}/${lines.total}`),
        div(
          { class: "app-meter app-coverage-file-meter" },
          div({ class: "app-meter-fill", style: `width:${lines.percent}%;` }),
        ),
        span({ class: "app-coverage-file-percent" }, `${lines.percent}%`),
        span(
          { class: "app-coverage-file-functions" },
          fns !== undefined && fns !== null ? `${fns.covered}/${fns.total} · ${fns.percent}%` : "",
        ),
      );
    };

    const CoverageNoFiles = () =>
      div({ class: "app-card-meta app-coverage-no-files" }, "no per-file coverage for this run");

    // The table of a run's files, drawn from the run's state: the loading
    // line while the first read is in flight, the failure line when it
    // failed, one line for a run that kept no file, and otherwise the heading,
    // the rows and, while files are left to list, the control that lists them.
    const CoverageFilesBody = (eventId) => {
      const s = coverageFiles.get(eventId)?.val;
      if (s === undefined || s.phase === "loading") return RunLoadingLine();
      if (s.phase === "failed") return div({ class: "app-empty" }, COVERAGE_FILES_FAILED);
      if (s.count === 0) return CoverageNoFiles();
      return div(
        { "data-testid": "coverage-files", class: "app-coverage-files" },
        div({ class: "app-rail-title app-coverage-files-title" }, `Files · ${s.count}`),
        div(
          { class: "app-coverage-file app-coverage-file-head" },
          span({ class: "app-coverage-file-name" }, s.stack === "mvn" ? "class" : "file"),
          span("lines"),
          span(),
          span(),
          span({ class: "app-coverage-file-functions" }, "functions"),
        ),
        s.files.map((file) => CoverageFileRow(file, s.root)),
        s.more === "loading"
          ? RunLoadingLine()
          : [
              s.more === "failed" ? div({ class: "app-empty" }, COVERAGE_FILES_FAILED) : null,
              s.files.length < s.count
                ? button(
                    {
                      "data-testid": "coverage-files-show-all",
                      class: "app-chip app-coverage-files-all",
                      onclick: () => readCoverageFiles(eventId, true),
                    },
                    `show all ${s.count}`,
                  )
                : null,
            ],
      );
    };

    // The run whose files the Coverage tab last showed. When the project's
    // latest coverage run moves on, the tab no longer shows the older run:
    // its state is dropped, and with it any read of it still in flight.
    let coverageTabEventId = null;
    const coverageTabFiles = (eventId) => {
      if (coverageTabEventId !== null && coverageTabEventId !== eventId) {
        coverageFiles.delete(coverageTabEventId);
      }
      coverageTabEventId = eventId;
      if (!coverageFiles.has(eventId)) readCoverageFiles(eventId, false);
      return () => CoverageFilesBody(eventId);
    };

    // §S5.5 (user defect 2026-07-15) — the Coverage tab renders the real
    // latest-green-coverage panel: lines + functions meter rows and a
    // `view run` control opening the latest coverage event's drill-in (same
    // wiring as the §nav coverage-meter click). Gating unchanged.
    // Beneath them, the table of that run's files.
    const CoveragePanelBody = () => {
      const p = currentProject();
      const cov = p?.latestGreenCoverage;
      const lines = cov?.lines;
      const fns = cov?.functions;
      const eventId = p?.latestCoverageEventId;
      return div(
        { "data-testid": "pane-scroll", class: "app-pane-content" },
        paneRunway(
          div(
            { "data-testid": "coverage-panel", class: "app-coverage-panel" },
            div({ class: "app-rail-title" }, "Coverage — latest green regression"),
            lines !== undefined && lines !== null
              ? div(
                  { class: "app-coverage-row" },
                  `lines ${lines.covered}/${lines.total} · ${lines.percent}%`,
                )
              : null,
            fns !== undefined && fns !== null
              ? div(
                  { class: "app-coverage-row" },
                  `functions ${fns.covered}/${fns.total} · ${fns.percent}%`,
                )
              : null,
            eventId !== undefined && eventId !== null
              ? button(
                  {
                    "data-testid": "coverage-view-run",
                    class: "app-chip",
                    onclick: () =>
                      navigate(
                        `/p/${encodeURIComponent(p.key)}/run/${encodeURIComponent(eventId)}`,
                      ),
                  },
                  "view run",
                )
              : null,
            eventId !== undefined && eventId !== null ? coverageTabFiles(eventId) : null,
          ),
        ),
      );
    };

    // CR-CRU-016 ONE RULE — coverage-view-run / coverage-meter clicks never
    // switch the tab; the detail replaces this pane via WorkspaceBody.
    const CoveragePanel = () =>
      div({ class: greyed("app-center") }, () => CoveragePanelBody());

    // §S5.5 — F5 COMPILE PANEL: the workspace timeline filtered to compile
    // events, identical card anatomy/testids as Runs.
    const CompileFeed = () =>
      div(
        { "data-testid": "pane-scroll", class: "app-pane-content" },
        paneRunway(
          div(
            { class: "app-timeline-head" },
            div({ class: "app-rail-title" }, () => {
              const p = currentProject();
              return `Compile — ${p ? p.name || p.key : state.route.projectKey}`;
            }),
          ),
          () => {
            // Compile records and lint records sit in their own groups,
            // compile first; a group with no records is not drawn.
            const records = visibleEvents().filter((e) => e.kind === "compile");
            if (records.length === 0) return div({ class: "app-empty" }, "no compile events yet");
            const groups = [
              { key: "compile", name: "Compile", cards: records.filter((e) => !isLintRecord(e)) },
              { key: "lint", name: "Lint", cards: records.filter(isLintRecord) },
            ];
            return div(
              groups
                .filter((g) => g.cards.length > 0)
                .map((g) =>
                  div(
                    { "data-testid": "compile-group", "data-group": g.key, class: "app-compile-group" },
                    div(
                      { "data-testid": "compile-group-heading", class: "app-compile-group-heading" },
                      `${g.name} · ${g.cards.length}`,
                    ),
                    g.cards.map(EventCard),
                  ),
                ),
            );
          },
        ),
      );

    // CR-CRU-016 ONE RULE — a Compile-tab card swaps the content region to
    // the detail (via WorkspaceBody); the tab stays "Compile".
    const CompilePanel = () =>
      div({ class: greyed("app-center") }, CompileFeed());

    // CR-CRU-097 §S1/§S4 — the empty state states the CAPABILITY, not the
    // plan: it names no CR and no release version, because a backlog is the
    // builder's and a shipped string does not move when the plan does.
    const BDD_EMPTY =
      "No BDD run has been ingested for this project yet — a run's features, " +
      "scenarios and steps render here once one arrives, and every run also " +
      "reaches the Runs timeline.";

    // The BDD tab is an INDEX: which BDD runs exist and whose evidence each
    // is, newest first. A row hands off to the run detail through the SAME
    // openDrillin route the Runs pane and the Workflow chain use (so the back
    // chip reads `← bdd`); the tab draws no tree and no Runs-timeline card of
    // its own, and reads only the briefs `visibleEvents()` already holds.
    const BddIndexRow = (row) =>
      div(
        {
          "data-testid": "bdd-index-row",
          "data-run-id": row.id,
          class: `app-bdd-index-row ${row.verdict}`,
          onclick: () => openDrillin(row.id),
        },
        span(
          {
            "data-testid": "bdd-index-glyph",
            "data-verdict": row.verdict,
            class: `app-bdd-index-glyph app-count-${row.verdict}`,
          },
          drillinLeafGlyph(row.verdict),
        ),
        span({ "data-testid": "bdd-index-when", class: "app-card-meta" }, rel(row.timestamp)),
        span({ "data-testid": "bdd-index-who", class: "app-agent-id" }, row.agentId),
        span(
          {
            "data-testid": "bdd-index-cycle",
            class: `app-bdd-index-cycle${row.cycle === null ? " unbound" : ""}`,
          },
          row.cycle ?? "unbound",
        ),
        span(
          { "data-testid": "bdd-index-verdict", class: "app-suite-counts" },
          span({ class: "app-count-pass" }, `${row.passed} ✓`),
          row.failed > 0 ? [" ", span({ class: "app-count-fail" }, `${row.failed} ✗`)] : null,
          row.pending > 0 ? ` ${row.pending} ⏭` : null,
        ),
      );

    // `greyed(...)` is the UNIVERSAL backend-down dimmer, never an "unbuilt"
    // marker: a dimmed index is a STALE index, its rows still rendered.
    const BddPanel = () =>
      div(
        { "data-testid": "workspace-bdd", class: greyed("app-center") },
        div(
          { "data-testid": "pane-scroll", class: "app-pane-content" },
          paneRunway(() => {
            const rows = L.bddIndexRows(visibleEvents());
            return rows.length === 0
              ? div({ class: "app-empty" }, BDD_EMPTY)
              : div({ "data-testid": "bdd-index", class: "app-bdd-index" }, rows.map(BddIndexRow));
          }),
        ),
      );

    // ── CR-CRU-014 §S3, re-scoped by CR-CRU-078 §S1 — the Roadmap tab's ZONE 3:
    // the table over the execution queue. It is one of three zones that render
    // together (RoadmapPanel below); the exclusive table|graph toggle it once
    // shared the surface with is retired (AC1).

    // CR-CRU-078 §S6 — the authored order is CARRIED, never re-derived. There
    // is deliberately no ordering helper here: `listQueue` publishes the ONE
    // canonical order (`compareQueueOrder`, CR-CRU-095 §S1: wave, release,
    // seq), so the payload arrives in the orchestrator's own order and the render's
    // whole duty is to leave it alone. What stood here was `roadmapTopoOrder`,
    // a depends-on DFS that pulled any CR whose dependency sat later in `seq`
    // forward — discarding the assigned order under a comment claiming to
    // preserve it, and shredding the wave-contiguous authoring into the live
    // board's repeated `Wave 1,2,3,4,3,4,5,6,5,6,5`. Topology VALIDATES now:
    // an inversion is flagged where it stands (`roadmapLateDeps`) and never
    // reshuffled, the same commitment CR-CRU-091 §S5 makes on the write path.

    // The plan's live cycle position — `cycle a/b` where a is the 1-based
    // index of the single active cycle and b the cycle count. null when no
    // cycle is currently active.
    const roadmapCyclePosition = (plan) => {
      const cycles = plan.cycles ?? [];
      const idx = cycles.findIndex((c) => c.status === "active");
      return idx >= 0 ? `cycle ${idx + 1}/${cycles.length}` : null;
    };

    // A plan filed with no track names its lane `no track`, the words the
    // multi-track queue uses for a CR with no track.
    const roadmapLaneText = (plan) => {
      const lane = plan.track ? plan.track : "no track";
      const pos = roadmapCyclePosition(plan);
      return pos === null ? `${lane} ▶` : `${lane} ▶ ${pos}`;
    };

    // CR-CRU-083 §S2 — a derived status whose wire value is not readable copy.
    // Only COMPLETED_UNTRACKED is re-worded; every other status renders its raw
    // wire value, so the badge stays a faithful echo of the queue.
    const ROADMAP_STATUS_LABELS = { COMPLETED_UNTRACKED: "completed · tracking absent" };
    const roadmapStatusLabel = (status) => ROADMAP_STATUS_LABELS[status] ?? status;

    // CR-CRU-078 §S6/AC15 — the dependencies of `entry` the AUTHORING places
    // after it. A dependency outside the rendered region is not an inversion:
    // it is either unqueued (already named in the write path's
    // `unknownDependencies`, CR-CRU-091 §S5) or simply not in view.
    const roadmapLateDeps = (entry, positionOf, at) =>
      (entry.dependsOn ?? []).filter((dep) => {
        const depAt = positionOf.get(dep);
        return depAt !== undefined && depAt > at;
      });

    // §S5 — the row's COLUMN HEADS. `wave` and `track` appear only when
    // `roadmapTableColumns` says the region spans more than one (AC12), so the
    // head and every cell are driven by ONE list and cannot disagree.
    const ROADMAP_COLUMN_LABELS = {
      cr: "CR",
      title: "title",
      deps: "depends on",
      status: "status",
      acs: "ACs",
      goal: "goal",
      repairs: "repairs",
      wave: "wave",
      track: "track",
    };

    // A CR's ACs as the row reads them: met of approved once VERIFY reported a
    // count; the approved count alone while the CR is still to merge; an
    // unknown met of the approved count once it merged with no count; and a
    // dash before any spec is approved. Only `met` ever states a met count.
    const roadmapAcsReading = (entry) => {
      const approved = entry.acs;
      if (typeof approved !== "number" || !Number.isFinite(approved)) {
        return { state: "unapproved", text: "—" };
      }
      if (typeof entry.acsMet === "number" && Number.isFinite(entry.acsMet)) {
        return { state: "met", text: `${entry.acsMet}/${approved}` };
      }
      if (entry.status === "COMPLETED") {
        return { state: "unknown", text: `unknown of ${approved}` };
      }
      return { state: "awaiting", text: `${approved} approved` };
    };

    // CR-CRU-018 phone AC8: each re-flowed field's own testid on a roadmap
    // card, keyed by the SAME column names the table's cells use.
    const ROADMAP_CARD_FIELD_TESTIDS = {
      cr: "roadmap-card-id",
      title: "roadmap-card-title",
      deps: "roadmap-card-deps",
      status: "roadmap-card-status",
      wave: "roadmap-card-wave",
      track: "roadmap-card-track",
    };

    const RoadmapTableHead = (columns) =>
      div(
        { "data-testid": "roadmap-table-head", class: "app-roadmap-row app-roadmap-head" },
        columns.map((column) =>
          span(
            { "data-column": column, class: `app-roadmap-cell app-roadmap-${column}` },
            ROADMAP_COLUMN_LABELS[column] ?? column,
          ),
        ),
      );

    // ── A goal's button and its card, wherever a goal is named ─────────────
    // A goal a CR names is a button. Under the mouse or the focus its title
    // says the promise in one line; a click, Enter, Space or a tap opens its
    // card beside it: one card for the page, outside the table, made once and
    // filled (`goalCard`, app-logic). Escape, a press elsewhere, a second
    // click, another goal's opening and leaving the tab close it. Its words
    // reach a screen reader by a polite live region, so the focus stays on the
    // button and nothing is trapped; the card holds nothing to focus.
    const GOAL_CARD_ID = "goal-card";
    const GOAL_CARD_GAP_PX = 6;
    const GOAL_CARD_EDGE_PX = 8;
    // The open card as `{ key, goal, facts, anchor }`: `key` names one button
    // (the same goal on another row is another opening), `facts` says what its
    // card says, `anchor` is the button drawn for it now.
    const goalCardOpen = van.state(null);
    let goalCardEl = null;
    let goalCardLive = null;
    // While a card is open, every redraw of the page is watched: one that takes
    // its goal's button away closes it in the same frame, with no scroll.
    const goalCardWatch = new MutationObserver(() => {
      const open = goalCardOpen.rawVal;
      if (open !== null && !open.anchor.isConnected) goalCardClose();
    });

    const goalCardLiveRegion = () => {
      if (goalCardLive === null) goalCardLive = div({ class: "app-sr-only", "aria-live": "polite" });
      if (!goalCardLive.isConnected) document.body.append(goalCardLive);
      return goalCardLive;
    };

    const goalCardFill = () => {
      const open = goalCardOpen.rawVal;
      if (open === null || goalCardEl === null) return;
      const f = open.facts();
      const part = (name, ...children) => div({ "data-testid": `goal-card-${name}`, class: `app-goal-card-${name}` }, ...children);
      goalCardEl.setAttribute("data-goal", f.goal);
      goalCardEl.setAttribute("data-summary", f.summary);
      goalCardEl.replaceChildren(
        ...[
          part("name", bdi(f.goal)),
          f.withdrawn ? part("withdrawn", "withdrawn") : null,
          part("promise", f.summary === "registered" ? bdi(f.promise) : f.promise),
          f.under === null ? null : part("under", bdi(f.under)),
          part("figures", f.figures),
        ].filter((n) => n !== null),
      );
      goalCardLiveRegion().replaceChildren(
        ...[f.goal, f.withdrawn ? "withdrawn" : null, f.promise, f.under, f.figures].filter((t) => t !== null).map((t) => div(t)),
      );
    };

    // Beside its goal: below where there is room, else above, else on the
    // roomier side scrolling within itself; whole within the window and no
    // taller than half of it, its right edge by the goal's where it fits.
    const goalCardPlace = () => {
      const open = goalCardOpen.rawVal;
      if (open === null || goalCardEl === null) return;
      if (!open.anchor.isConnected) {
        goalCardClose();
        return;
      }
      const card = goalCardEl;
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 800;
      card.style.maxWidth = `${Math.max(0, vw - 2 * GOAL_CARD_EDGE_PX)}px`;
      card.style.maxHeight = `${Math.floor(vh / 2)}px`;
      const r = open.anchor.getBoundingClientRect();
      let c = card.getBoundingClientRect();
      const below = vh - GOAL_CARD_EDGE_PX - (r.bottom + GOAL_CARD_GAP_PX);
      const above = r.top - GOAL_CARD_GAP_PX - GOAL_CARD_EDGE_PX;
      const side = c.height <= below ? "below" : c.height <= above ? "above" : below >= above ? "below" : "above";
      const room = Math.max(0, side === "below" ? below : above);
      if (c.height > room) {
        card.style.maxHeight = `${Math.floor(Math.min(room, vh / 2))}px`;
        c = card.getBoundingClientRect();
      }
      const top = side === "below" ? r.bottom + GOAL_CARD_GAP_PX : r.top - GOAL_CARD_GAP_PX - c.height;
      const left = Math.min(Math.max(GOAL_CARD_EDGE_PX, r.right - c.width), Math.max(GOAL_CARD_EDGE_PX, vw - GOAL_CARD_EDGE_PX - c.width));
      card.setAttribute("data-side", side);
      card.style.left = `${Math.round(left)}px`;
      card.style.top = `${Math.round(top)}px`;
    };

    function goalCardClose(focusBack = false) {
      const open = goalCardOpen.rawVal;
      if (open === null) return;
      open.anchor.removeAttribute("aria-controls");
      goalCardOpen.val = null;
      goalCardWatch.disconnect();
      window.removeEventListener("resize", goalCardPlace);
      document.removeEventListener("scroll", goalCardPlace, true);
      goalCardEl?.remove();
      goalCardLive?.replaceChildren();
      if (focusBack && open.anchor.isConnected) open.anchor.focus();
    }

    const goalCardShow = (key, goal, facts, anchor) => {
      goalCardClose();
      if (goalCardEl === null) goalCardEl = div({ id: GOAL_CARD_ID, "data-testid": "goal-card", class: "app-goal-card" });
      goalCardOpen.val = { key, goal, facts, anchor };
      anchor.setAttribute("aria-controls", GOAL_CARD_ID);
      // Kept beside its goal while the page scrolls or the window changes.
      window.addEventListener("resize", goalCardPlace);
      document.addEventListener("scroll", goalCardPlace, true);
      document.body.append(goalCardEl);
      goalCardWatch.observe(document.body, { childList: true, subtree: true });
      goalCardEl.scrollTop = 0;
      goalCardFill();
      goalCardPlace();
    };

    // The goal button. `key` names this place of the goal; `facts` answers its
    // card's facts (`goalCard`) for the release on show. A card is this
    // button's while its place names the same goal: a place redrawn with
    // another goal is another button, and the card of the one it lost closes.
    const GoalButton = (goal, key, facts) => {
      goalCardLiveRegion();
      const isOpenHere = (open) => open !== null && open !== undefined && open.key === key && open.goal === goal;
      const opened = () => isOpenHere(goalCardOpen.val);
      const el = button(
        {
          type: "button",
          "data-testid": "goal-button",
          "data-goal": goal,
          "aria-label": goal,
          "aria-expanded": () => String(opened()),
          title: () => facts().title,
          class: () => `app-goal-button${opened() ? " open" : ""}`,
          onclick: (ev) => {
            // A goal is never also a click on its row.
            ev.stopPropagation();
            if (isOpenHere(goalCardOpen.rawVal)) goalCardClose();
            else goalCardShow(key, goal, facts, ev.currentTarget);
          },
        },
        bdi(goal),
      );
      // Drawn again while its card is open, the card keeps to its new self.
      const open = goalCardOpen.rawVal;
      if (isOpenHere(open)) {
        open.anchor = el;
        open.facts = facts;
        el.setAttribute("aria-controls", GOAL_CARD_ID);
        queueMicrotask(() => {
          goalCardFill();
          goalCardPlace();
        });
      }
      return el;
    };

    // The goals read anew: an open card says what they say now.
    van.derive(() => {
      void goalsRead.val;
      if (goalCardOpen.rawVal !== null) goalCardFill();
    });
    // Leaving the tab, or the page, closes the card.
    let goalCardWhere = null;
    van.derive(() => {
      const where = [state.route.page, state.route.projectKey, state.workspaceTab, state.route.indices === true].join("|");
      if (where === goalCardWhere) return;
      goalCardWhere = where;
      goalCardClose();
    });
    document.addEventListener(
      "keydown",
      (e) => {
        const open = goalCardOpen.rawVal;
        if (e.key !== "Escape" || open === null) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        // The focus comes back to the goal only from nothing or from the
        // goal itself; moved on anywhere else, it stays where it is.
        const focus = document.activeElement;
        goalCardClose(focus === null || focus === document.body || focus === open.anchor);
      },
      true,
    );
    document.addEventListener(
      "pointerdown",
      (e) => {
        const open = goalCardOpen.rawVal;
        if (open === null) return;
        if (e.target instanceof Node && (goalCardEl?.contains(e.target) || open.anchor.contains(e.target))) return;
        goalCardClose();
      },
      true,
    );

    // The CRs of `release` by the Roadmap's own membership rule; the whole
    // queue where no release is named.
    const goalCardEntriesOf = (release) => {
      const entries = Array.from(state.queue, (entry) => ({ ...entry }));
      if (release === undefined || release === null) return entries;
      const releases = Array.from(state.releases);
      const gate = L.releaseStripGates(releases, Array.from(state.releaseProposals)).find((g) => g.version === release);
      return gate === undefined
        ? entries.filter((entry) => entry.release === release)
        : L.focusedReleaseView(gate, releases, entries).members;
    };

    // §S5 — the row grammar: CR id + BRIEF title + bare depends-on + status +
    // cycle overlay, plus AC12's two conditional columns and AC27's lifecycle.
    // The full title used to ride every row, which §S5 calls out as bloat —
    // the identifier competed with a sentence, and the id was already in the
    // column beside it.
    const RoadmapRow = (entry, opts) => {
      const active = entry.status === "IN_PROGRESS";
      // CR-CRU-018 DN decision 10 / phone AC8: the SAME row, re-flowed as
      // a stacked CARD on the phone band (a six-column table cannot honour
      // "no page-level horizontal scroll" at 640px). One function, so the card
      // keeps the row's every column, badge, selection and drill-through.
      const card = opts.card === true;
      const deps = entry.dependsOn ?? [];
      const lateDeps = opts.lateDeps ?? [];
      const columns = opts.columns;
      // AC27 — the SECOND axis. "What happened to the work" and "is the work
      // still wanted" are different questions (CR-CRU-091 §S2), so the entry's
      // derived `status` is never rewritten. A dead row's STATUS cell DISPLAYS
      // the lifecycle in its place (VOID, or SUPERSEDED → successor); the data
      // underneath is untouched.
      const lifecycle = L.lifecycleBadge(entry.lifecycle, boardZone());
      // The dead row's reason is the status badge's tooltip and never row
      // text: one bubble per dead entry, rendered BESIDE the row rather than in
      // it (so nothing it says can widen a cell or the table), closed until
      // the badge is hovered (desktop), tapped (phone band) or focused
      // (keyboard), then fixed under the badge, wrapped, at most the viewport's
      // width. Closed is visually hidden, never `hidden`: the bubble stays in
      // the accessibility tree, so `aria-describedby` still announces the
      // reason (ruling 7).
      const tip =
        lifecycle === null
          ? null
          : span(
              {
                id: `roadmap-status-tip-${entry.cr.replace(/[^A-Za-z0-9_-]/g, "_")}`,
                role: "tooltip",
                "data-testid": "roadmap-status-tooltip",
                class: "app-roadmap-status-tip",
              },
              span({ class: "app-roadmap-status-tip-head" }, lifecycle.tip.head),
              lifecycle.tip.reason === null
                ? null
                : span({ class: "app-roadmap-status-tip-reason" }, lifecycle.tip.reason),
            );
      let tipHovered = false;
      const openTip = (badge) => {
        const at = badge.getBoundingClientRect();
        const width = Math.min(360, window.innerWidth - 16);
        tip.style.width = `${width}px`;
        tip.style.left = `${Math.max(8, Math.min(at.right - width, window.innerWidth - width - 8))}px`;
        tip.classList.add("open");
        const below = at.bottom + 6;
        const fitsBelow = below + tip.offsetHeight <= window.innerHeight - 8;
        tip.style.top = `${fitsBelow ? below : Math.max(8, at.top - 6 - tip.offsetHeight)}px`;
      };
      const closeTip = () => {
        tip.classList.remove("open");
        tip.style.removeProperty("width");
        tip.style.removeProperty("left");
        tip.style.removeProperty("top");
      };
      const statusBadgeProps = {
        "data-testid": "roadmap-status-badge",
        class: `app-badge app-roadmap-status ${(lifecycle === null ? entry.status : lifecycle.state).toLowerCase()}`,
      };
      if (lifecycle !== null) {
        Object.assign(statusBadgeProps, {
          "data-lifecycle": lifecycle.state,
          "aria-describedby": tip.id,
          tabindex: "0",
          // A mouse opens it on hover; a touch opens it on the tap's click
          // (touch pointerenter is ignored, so the tap cannot open-then-close
          // it); the keyboard opens it on focus and closes it on blur. The
          // click stays on the badge: a tap reads the reason and does not also
          // drill the row away.
          onpointerenter: (ev) => {
            if (ev.pointerType !== "mouse") return;
            tipHovered = true;
            openTip(ev.currentTarget);
          },
          onpointerleave: (ev) => {
            if (ev.pointerType !== "mouse") return;
            tipHovered = false;
            if (document.activeElement !== ev.currentTarget) closeTip();
          },
          onclick: (ev) => {
            ev.stopPropagation();
            openTip(ev.currentTarget);
          },
          onfocus: (ev) => {
            openTip(ev.currentTarget);
          },
          onblur: () => {
            if (!tipHovered) closeTip();
          },
        });
      }
      const laneBadge =
        active && opts.multiTrack && opts.plan
          ? span(
              { "data-testid": "roadmap-lane-badge", class: "app-roadmap-lane" },
              roadmapLaneText(opts.plan),
            )
          : null;
      // AC15 — an authoring error is REPORTED, never silently repaired: the row
      // stays exactly where the orchestrator put it and says what is wrong.
      const orderWarning =
        lateDeps.length === 0
          ? null
          : span(
              {
                "data-testid": "roadmap-order-warning",
                class: "app-roadmap-order-warning",
                title: `authored before its dependency ${lateDeps.join(", ")}`,
              },
              "⚠ before its dependency",
            );
      // AC18 — a row that HAS somewhere to go says so before it is clicked.
      const drillSource = roadmapDrillable(entry.status);
      // AC17 — the ROW's own binding, for the reason the node's carries one.
      const selected = () => roadmapSelectedCr() === entry.cr;
      const props = {
        "data-testid": card ? "roadmap-cr-card" : "roadmap-row",
        "data-cr": entry.cr,
        "data-active": active ? "true" : "false",
        "data-selected": () => (selected() ? "true" : "false"),
        class: () =>
          `${card ? "app-roadmap-card" : "app-roadmap-row"}${active ? " on" : ""}${selected() ? " selected" : ""}`,
        // §S7 — one click, two effects. It SELECTS, which is what highlights
        // the flowchart node for the same entry (AC17), and it drills: a
        // ROUTE-OUT to /p/<key> (CR-CRU-079 §S1 — every Roadmap exit routes;
        // CR-078's "one-rule tab swap" wording is superseded), no overlay,
        // the SAME gate the flowchart node uses — an open (IN_PROGRESS) row
        // lands on the Workflow tab at that CR's active section; a COMPLETED
        // row lands on its Workflow history group; a PENDING or
        // COMPLETED_UNTRACKED row is inert (neither tab nor pathname moves,
        // no history entry — AC6), there is no plan to land on. The selection
        // outlives the route because it is held outside the render tree,
        // which is what makes the highlight readable for the rows a user
        // clicks most.
        onclick: () => {
          roadmapSelectOn(entry.cr);
          roadmapDrillIn(entry);
        },
      };
      // CR-CRU-091/AC18 — the STORED position, verbatim, omitted when absent.
      if (typeof entry.seq === "number" && Number.isFinite(entry.seq)) {
        props["data-seq"] = String(entry.seq);
      }
      if (drillSource) props["data-drill-source"] = "true";
      if (lifecycle !== null) props["data-lifecycle"] = lifecycle.state;
      // §S2 — a dead row keeps the live row's cells; its id and title are
      // struck through (and its points, below), and its depends-on chips fade.
      const deadMark =
        lifecycle !== null ? (column) => (column === "cr" || column === "title" ? " dead" : "") : () => "";
      const cellWith = (column, attrs, ...children) => {
        if (card) {
          // The phone's cards keep the fields they had: a CR's ACs, goal and
          // repairs are the table's.
          if (column === "acs" || column === "goal" || column === "repairs") return null;
          // A card states EVERY column the table has, wave included whatever
          // AC12 decides for the table's head: a card has no head to carry it,
          // so nothing is dropped to fit. Each field names its column, because
          // a re-flowed value no longer sits under a column label.
          if (column === "track" && !columns.includes("track")) return null;
          return span(
            {
              "data-testid": ROADMAP_CARD_FIELD_TESTIDS[column],
              "data-column": column,
              class: `app-roadmap-card-field app-roadmap-${column}${deadMark(column)}`,
            },
            column === "cr" || column === "title"
              ? null
              : span({ class: "app-roadmap-card-label" }, ROADMAP_COLUMN_LABELS[column]),
            ...children,
          );
        }
        return columns.includes(column)
          ? span(
              {
                ...attrs,
                "data-column": column,
                class: `app-roadmap-cell app-roadmap-${column}${deadMark(column)}`,
              },
              ...children,
            )
          : null;
      };
      const cell = (column, ...children) => cellWith(column, {}, ...children);
      const acs = roadmapAcsReading(entry);
      const goal = typeof entry.goal === "string" && entry.goal.trim() !== "" ? entry.goal : null;
      // A repair reaches its CR as a click on that CR's own row does, wherever
      // the CR is in the queue, and is never also a click on this row.
      const repairLink = (direction, target) =>
        button(
          {
            type: "button",
            "data-testid": "roadmap-repair",
            "data-repair": direction,
            "data-cr": target,
            class: "app-roadmap-repair",
            title: target,
            onclick: (ev) => {
              ev.stopPropagation();
              roadmapSelectOn(target);
              const reached = (opts.queue ?? []).find((other) => other.cr === target);
              if (reached !== undefined) roadmapDrillIn(reached);
            },
          },
          `${direction === "corrects" ? "corrects" : "repaired by"} ${L.bareDependencyId(entry.cr, target)}`,
        );
      const repairs = [
        ...(entry.corrects ?? []).map((target) => repairLink("corrects", target)),
        ...(entry.correctedBy ?? []).map((target) => repairLink("corrected-by", target)),
      ];
      const row = div(
        props,
        cell("cr", entry.cr),
        // AC11 — the brief title, the row's one required new column.
        cell("title", L.briefCrTitle(entry.title, entry.cr)),
        // CR-CRU-022 §S5 — the CR's story points, beside its title (F16); an
        // unpointed CR shows none, never a default.
        typeof entry.points === "number"
          ? span(
              {
                "data-testid": "roadmap-points",
                class: `app-roadmap-points${lifecycle === null ? "" : " dead"}`,
              },
              `${entry.points} pts`,
            )
          : null,
        cell(
          "deps",
          // AC20 — dependency is stated HERE and nowhere else on this surface.
          //
          // CR-CRU-102 §S1/AC2 — in the same BARE form zone 2's annotation
          // slot writes, from the same rule and with the same two arguments:
          // §S5's row grammar has always said "bare depends-on", and one rule
          // with two callers is what keeps node and row from writing a
          // dependency two ways. `entry.dependsOn` is untouched — AC3's
          // consumers, `orderWarning` above among them, read the full ids.
          deps.map((d) =>
            span(
              {
                "data-testid": "roadmap-depends-chip",
                class: `app-chip app-roadmap-dep${lifecycle === null ? "" : " faded"}`,
              },
              L.bareDependencyId(entry.cr, d),
            ),
          ),
        ),
        cell(
          "status",
          span(
            statusBadgeProps,
            lifecycle === null ? roadmapStatusLabel(entry.status) : lifecycle.label,
          ),
        ),
        cellWith("acs", { "data-acs-state": acs.state }, acs.text),
        cellWith(
          "goal",
          { "data-goal-state": goal === null ? "none" : "declared" },
          goal === null
            ? "—"
            : GoalButton(goal, `roadmap|${entry.cr}`, () =>
                L.goalCard(goal, goalsRead.val, opts.goalScope.entries, opts.goalScope.release),
              ),
        ),
        cell("repairs", repairs),
        cell("wave", entry.wave),
        cell("track", entry.track ?? ""),
        orderWarning,
        laneBadge,
        // AC18 — the drill-through source, stated in WORDS beside the row's
        // data: the mark has to be readable without clicking, and it names
        // where the click goes. Whether the destination is that CR's own
        // cycles or the tab's active section is CR-CRU-079's to settle; this
        // is the source marker its AC5 will come back to.
        drillSource
          ? span(
              { "data-testid": "roadmap-drill-source", class: "app-roadmap-drill" },
              "↗ cycles",
            )
          : null,
      );
      // The tooltip rides beside its row, so the zone places both.
      return tip === null ? row : [row, tip];
    };

    // CR-CRU-078 §S5/AC10 — ZONE 3's body: the FOCUSED release's CRs and
    // nothing else, never the whole project. The pane wrapper belongs to
    // RoadmapPanel: all three zones share ONE scrolling pane, so this returns
    // its own content and nothing around it.
    const RoadmapTableZone = (view, entries) => {
      if (entries.length === 0) {
        return div(
          {
            "data-testid": "roadmap-empty",
            // AC19 — SCOPED, because "the queue is empty while a release
            // exists" and "nothing is registered at all" are different facts
            // that used to render as the same indistinguishable node. This is
            // the queue's own state; the board's is RoadmapPanel's.
            "data-scope": "queue",
            class: "app-empty",
          },
          // The imperative names the tool exactly as §S3 pins it — a
          // LITERAL `<key>` placeholder, the orchestrator's own copy.
          "No execution queue registered yet — register one via " +
            "POST /projects/<key>/queue",
        );
      }
      // The rows are the focused release's MEMBERSHIP. With no release
      // registered at all there is no container to scope by, so the whole
      // queue stands: hiding a registered queue behind a release nobody has
      // declared would lose the board entirely, and §S5 is silent on that
      // state — it describes what the table does once a release is focused.
      // (AC19's empty state — no queue AND no releases — is the BOARD's, and
      // RoadmapPanel renders it instead of these three zones.)
      const rows = view === null ? entries : view.members;
      // AC12 — one decision, made from the rows, for the head and the cells.
      // The PROJECT's tracks (`view.projectTracks`) go in with them, so the
      // `track` column's project-level rule is decided in that one call too.
      const columns = L.roadmapTableColumns(
        rows,
        view === null ? undefined : view.projectTracks,
      );
      // AC13 — the rendered order IS the published order. No sort, no walk.
      const plans = Array.from(state.plans);
      const openPlans = plans.filter((p) => p.status === "open");
      const multiTrack = openPlans.length > 1;
      const planFor = (entry) =>
        entry.planId === undefined
          ? undefined
          : plans.find((p) => String(p.planId) === String(entry.planId));
      // CR-CRU-018 DN decision 10 / phone AC8: on the phone band the zone is
      // a stacked CARD list instead of the table. A card labels each of its
      // own fields, so the list carries no column head.
      const cards = isPhoneBand();
      const children = cards ? [] : [RoadmapTableHead(columns)];
      // AC16 — each wave heads its rows AT MOST ONCE inside this region. The
      // divider used to fire on every wave CHANGE, which repeated a wave the
      // moment the authoring was not wave-contiguous; a re-appearance now adds
      // no second heading, and the rows stay where they were authored either
      // way. A wave with no name is no heading, and a region carrying a single
      // wave carries no information — the SAME condition that withholds the
      // wave column, read off the one column list so the two cannot drift.
      const waveOf = (entry) =>
        entry.wave === undefined || entry.wave === null || String(entry.wave).trim() === ""
          ? undefined
          : String(entry.wave);
      const waveChrome = columns.includes("wave");
      const headed = new Set();
      // AC15 — the authored POSITION of every CR in view, for the inversion
      // check. A dependency outside the focused release is not an inversion:
      // it is not in this region. Last row wins on a duplicated id: a repeated
      // CR is a queue defect this render neither hides nor adjudicates.
      const positionOf = new Map(rows.map((entry, at) => [entry.cr, at]));
      // A goal's figures are those of the release on show, of all releases where none is.
      const goalScope = { entries: rows, release: view === null || view.version === "" ? null : view.version };
      rows.forEach((entry, at) => {
        const wave = waveOf(entry);
        if (waveChrome && wave !== undefined && !headed.has(wave)) {
          headed.add(wave);
          children.push(
            div(
              { "data-testid": "roadmap-wave-divider", class: "app-roadmap-divider" },
              `Wave ${wave}`,
            ),
          );
        }
        children.push(
          RoadmapRow(entry, {
            columns,
            card: cards,
            multiTrack,
            plan: planFor(entry),
            queue: entries,
            goalScope,
            lateDeps: roadmapLateDeps(entry, positionOf, at),
          }),
        );
      });
      // AC25 — the ZONE's own identity, stated as its ordinal. `data-testid`
      // names what a zone IS; `data-zone` says WHERE it stands in the
      // sequence the DN declares (strip, flowchart, table), which is what
      // makes "exactly three zones, in this order" checkable on the surface
      // rather than inferred from the render function's argument order.
      return div(
        cards
          ? { "data-testid": "roadmap-cards", "data-zone": "3", class: "app-roadmap-cards" }
          : {
              "data-testid": "roadmap-table",
              "data-zone": "3",
              class: "app-roadmap-table",
              // The table scrolls sideways in its own box on a narrow page,
              // and the keyboard reaches that box.
              tabindex: "0",
            },
        children,
      );
    };

    // ── CR-CRU-078 §S4 — ZONE 2: the FOCUSED release's flowchart ───────────
    //
    // What stood here was CR-CRU-077's composition: a dependency-composed
    // whole-project DAG mounted into a Cytoscape canvas and laid out by
    // cytoscape-dagre — 94 nodes and 208 edges on the live board, 160 of them
    // `dependsOn`, which is the relationship web this surface exists to
    // eliminate. It is REPLACED, not adjusted (spec Problem + AC20):
    //
    //   • CR-CRU-078 AC20 — zero DEPENDENCY edges are drawn. Dependency is
    //     stated once, as the table's column; nothing below draws a relation
    //     between two CRs, and the dagre web that did is gone.
    //
    //     CR-CRU-096 AC20a — read that as the DEPENDENCY prohibition it was,
    //     never as "no line may exist". The two ACs share a number across two
    //     CRs by accident: CR-CRU-096 AC20 REQUIRES the axis connectors below
    //     (`RoadmapFlowConnector`, the approved artifact's own `div.arrow`),
    //     which join `Start → wave → gate → End` and carry no CR identity at
    //     all. Deleting them to satisfy this bullet would be a regression.
    //   • AC26 — no layout engine decides position. Position IS the declared
    //     containment (release ⊃ wave ⊃ CR, DN §9) and the authored `seq`, so
    //     dagre's crossing minimisation has nothing left to decide.
    //   • AC23 — every state is legible as TEXT, which a <canvas> cannot be:
    //     nodes are DOM, so a greyscale reading still resolves them.
    //
    // Only the FOCUSED release is drawn. In flight it is
    // `Start → wave container(s) → ◇gate → End`; shipped, it states what it
    // DELIVERED and reconstructs no waves at all — the Workflow history view
    // owns those, and duplicating them here is an explicit non-goal (§S4/AC8).

    // CR-CRU-083 AC7 — the Workflow drill, status-gated: only a CR with a
    // plan to land on is landable, so a PENDING or COMPLETED_UNTRACKED node
    // is inert. Node and row share the predicate because they are two
    // renderings of one entry, and they must not disagree about it.
    //
    // §S7/AC18 — and the MARK is read off the SAME predicate, so a row can
    // never advertise a drill-through it will not perform. Where the jump
    // LANDS (that CR's own cycles, and the `← roadmap` way back) is
    // CR-CRU-079's AC; what this CR owes is a source that is identifiable
    // before it is clicked.
    const roadmapDrillable = (status) => status === "IN_PROGRESS" || status === "COMPLETED";

    // CR-CRU-079 §S1 — the drill is a ROUTE-OUT, not a tab swap: it leaves
    // the Roadmap route through the same door as any other exit, and the
    // tab follows the route onto Workflow.
    //
    // CR-CRU-079 §S2 — and it CARRIES its CR. The target is hoisted
    // addressed state (project-keyed Map + rev, exactly `roadmapSelectedCrs`
    // below, and for the same reason: this click unmounts the pane). The
    // landing ADDS the target's `cr:` key to the Workflow pane's own
    // `lensOpenKeys` — the one expansion holder, never an "expand all" — and
    // the Workflow pane marks the ONE element it lands on with
    // `data-drill-target` (the mirror of the row's `data-drill-source`) and
    // scrolls it into view. A closed plan lands on its history `cr-group`;
    // an OPEN plan has no history group (CR-CRU-020 §S1.3), so an
    // IN_PROGRESS CR lands on its ACTIVE root — "that CR's active cycles",
    // DN decision 7c.
    const roadmapDrillTargets = new Map();
    const roadmapDrillRev = van.state(0);
    const roadmapDrillTarget = () =>
      roadmapDrillRev.val >= 0 ? roadmapDrillTargets.get(state.route.projectKey) : undefined;
    const roadmapDrillIn = (entry) => {
      if (!roadmapDrillable(entry.status)) return;
      roadmapDrillTargets.set(state.route.projectKey, entry.cr);
      roadmapDrillRev.val += 1;
      const crKey = lensKey("cr", entry.cr);
      lensOpenOn(crKey);
      selectWorkspaceTab("Workflow");
      void readHistoryCrSessions(entry.cr);
      revealDrillTarget(entry.cr);
    };
    // §S2 — `← roadmap`: the target is consumed and the roadmap is re-entered
    // by ROUTE (§S1). `roadmapFocusVersions` and `roadmapStripOffsets` are
    // not touched, so the focused release and page window the user left are
    // the ones they return to (AC5).
    const roadmapDrillOut = () => {
      roadmapDrillTargets.delete(state.route.projectKey);
      roadmapDrillRev.val += 1;
      selectWorkspaceTab("Roadmap");
    };

    // §S7/AC17 — the SELECTED CR: ONE value, two renderings. Zone 2's node and
    // zone 3's row are the same entry drawn twice, so selecting on either side
    // highlights the other by reading the same holder — never by one zone
    // notifying the other, which is the desynchronised highlight the CR's Risk
    // section names.
    //
    // Held OUTSIDE the render tree, keyed by project, exactly like
    // `roadmapFocusVersions` and `roadmapStripOffsets` below — for §S8's
    // reason and one more that is specific to this click: the same click also
    // performs CR-CRU-083's tab swap for a drillable row, which UNMOUNTS this
    // pane, so a mount-local selection would be gone before the user could see
    // what they picked. §S8 names the focused release and the page window and
    // is silent on selection; this is the same scope for a strictly stronger
    // reason.
    const roadmapSelectedCrs = new Map();
    const roadmapSelectRev = van.state(0);
    // Reading `rev` is what subscribes a binding to the out-of-tree Map; the
    // comparison keeps that read honest rather than discarded.
    const roadmapSelectedCr = () =>
      roadmapSelectRev.val >= 0 ? roadmapSelectedCrs.get(state.route.projectKey) : undefined;
    const roadmapSelectOn = (cr) => {
      roadmapSelectedCrs.set(state.route.projectKey, cr);
      roadmapSelectRev.val += 1;
    };

    const RoadmapFlowTerminal = (which) =>
      span(
        {
          "data-testid": "roadmap-flow-terminal",
          "data-terminal": which,
          class: `app-flow-terminal ${which}`,
        },
        which === "start" ? "Start" : "End",
      );

    // AC11 — the node states its id and its terse status and NEVER its title:
    // a node box carrying a sentence buries the identifier, and the title has
    // exactly one home, the table's column.
    //
    // CR-CRU-096 AC9b — the node's lifecycle badge STAYS, and renders
    // wherever a node renders. AC9a trims the dispositioned PENDING ROW out
    // of a wave box, but it does NOT make this badge unreachable: the loose
    // group draws its membership UNTRIMMED (AC18a, the `app-flow-loose`
    // branch of `RoadmapFlowWave` below) and AC9's union is
    // on STATUS, so a running CR is drawn whatever its `lifecycle` (AC9c).
    // On both paths dropping the span would leave the disposition published
    // as the `data-lifecycle` ATTRIBUTE alone — colour and CSS with no TEXT,
    // which is exactly what §S8 forbids. Zone 3's status badge (its words and
    // its tooltip) is the DETAIL surface, not a substitute for the node's word.
    // An entry with no `lifecycle` key still gets no attribute and no span:
    // absent, never defaulted.
    const RoadmapFlowNode = (entry, marked, untracked) => {
      const lifecycle = L.lifecycleBadge(entry.lifecycle, boardZone());
      // AC17 — read on the NODE's own binding rather than the panel's: a
      // selection paints one outline, and must not rebuild the strip above it
      // (nor re-run its measurement) to do so.
      const selected = () => roadmapSelectedCr() === entry.cr;
      const props = {
        "data-testid": "roadmap-node",
        "data-cr": entry.cr,
        "data-status": entry.status,
        "data-selected": () => (selected() ? "true" : "false"),
        class: () =>
          `app-flow-node ${String(entry.status).toLowerCase()}${selected() ? " selected" : ""}`,
        // §S7 — one click does both: it SELECTS (which is what highlights the
        // row beside it) and it drills, for an entry that has somewhere to go.
        onclick: () => {
          roadmapSelectOn(entry.cr);
          roadmapDrillIn(entry);
        },
      };
      // CR-CRU-091/AC18 — the STORED position, published verbatim and OMITTED
      // when the payload carries none. Nothing here SORTS on it: the payload
      // is already in `listQueue`'s canonical order (`compareQueueOrder`,
      // CR-CRU-095 §S1), consumed verbatim, so the position is observable
      // rather than load-bearing, and `?? 0` would invent one the queue never authored.
      if (typeof entry.seq === "number" && Number.isFinite(entry.seq)) {
        props["data-seq"] = String(entry.seq);
      }
      // AC18 — the drill-through source, marked on the node too: node and row
      // are one entry drawn twice and must not disagree about it. The node's
      // LABEL stays id + status (AC11), so the mark is the attribute C5 styles
      // and the row is where the affordance is stated in words.
      if (roadmapDrillable(entry.status)) props["data-drill-source"] = "true";
      if (lifecycle !== null) props["data-lifecycle"] = lifecycle.state;
      // CR-CRU-096 §S4 — the row's ANNOTATION SLOT, the approved artifact's
      // own `<span class="t"><b>next</b> · deps 091, 092</span>`: the
      // scheduling fact first, the declared dependencies after it, both as
      // visible text on the row's right-hand side.
      //
      // AC12/AC12b — `next` marks the ONE row the VIEW named (`nextCr`, a fact
      // about the whole zone and not about this box), emphasised by WEIGHT
      // alone: never `▸` (§5 reserves it), never the ember and never motion,
      // which stay with the CR that is actually running (CR-078 AC24). The row
      // keeps its PENDING styling — being next adds a word, not a state.
      //
      // AC13 — the slot names the row's declared dependencies, BOUNDED by
      // CR-CRU-109 §S1's cap: the first `DEPENDENCY_ANNOTATION_CAP` in
      // authored order and then ` +N`, the COUNT of the rest. §S1 supersedes
      // AC13's completeness claim for zone 2 by user ruling ("cap wins") —
      // the unbounded list measured 332.4px against the design's ~300px wave
      // box, and the two ACs could not both hold. Completeness MOVES rather
      // than disappearing: zone 3's `deps` column (`RoadmapRow`) still states
      // the whole set for the same row. The remainder is a NUMBER and never
      // an ellipsis or an `and N more`, so a reader can tell four declared
      // dependencies from seven without opening the table, and a row
      // declaring the cap or fewer renders exactly as before — never a `+0`.
      // AC13 states the slot for a PENDING row, which is the row whose
      // declared dependencies are still a constraint; a merged or running
      // member's are settled or moot, so the slot stays empty for it.
      //
      // HOW each one is WRITTEN is `bareDependencyId`, and CR-CRU-102 §S1
      // SUPERSEDES the full-id decision that stood here. The reasoning that
      // decision rested on is intact and is why the rule looks the way it
      // does: CR-CRU-096's `AC13a` ruled the artifact's `deps 091, 092` out
      // because stripping `CR-CRU-` is knowledge of one backlog's shape, and
      // `AC29` forbids a criterion that only holds while our own backlog has
      // a given shape. That conflict was real and the ruling was correct.
      // §S1 resolves it in favour of BOTH by deriving the abbreviation from
      // the DATA: the row's own id and the dependency id are COMPARED, their
      // common leading text trimmed back to the last non-digit, and the
      // remainder rendered only if it is entirely digits. This surface knows
      // no prefix — it hands two strings to one rule (`bareDependencyId`,
      // public/app-logic.mjs), which zone 3's depends-on chip
      // (`RoadmapRow`) calls with the same two arguments, so node and row
      // cannot write the same dependency two ways.
      //
      // AC3 — this is the ONLY thing that abbreviates. `entry.dependsOn`
      // still carries full ids, and every consumer that RESOLVES one reads
      // them: `roadmapSelectOn`/`roadmapDrillIn` off `entry.cr`,
      // `roadmapLateDeps`'s inversion check, and the order warning that names
      // the offending pair.
      //
      // AC14 — it is VISIBLE TEXT: no `title`, no `aria-describedby`, no
      // tooltip machinery. AC15 — and it takes no handler of its own, so a
      // click that lands ON it bubbles to the row and still selects (and still
      // drills, for a row that has somewhere to go).
      const deps =
        entry.status === "PENDING" && Array.isArray(entry.dependsOn)
          ? entry.dependsOn.filter((dep) => typeof dep === "string" && dep !== "")
          : [];
      const annotation = [];
      if (marked === true) annotation.push(span({ class: "app-flow-node-next" }, "next"));
      // An untracked row of a multi-track project (`box.untrackedRows`) carries
      // the `no track` marker IN PLACE of its `deps` part: the box's width
      // budget holds one or the other, and zone 3's table still lists the
      // dependencies. The marker is the node's own child, beside the
      // annotation and never inside it, with no handler of its own, so a
      // click on it bubbles to the row and selects it like any other click.
      if (deps.length > 0 && untracked !== true) {
        // CR-CRU-109 §S1 — the cap bounds the TEXT and nothing else: `deps` is
        // sliced for rendering while `entry.dependsOn` above is read whole by
        // every consumer that resolves an id.
        const stated = deps
          .slice(0, L.DEPENDENCY_ANNOTATION_CAP)
          .map((dep) => L.bareDependencyId(entry.cr, dep));
        const withheld = deps.length - L.DEPENDENCY_ANNOTATION_CAP;
        annotation.push(`deps ${stated.join(", ")}${withheld > 0 ? ` +${withheld}` : ""}`);
      }
      return div(
        props,
        span({ class: "app-flow-node-cr" }, entry.cr),
        span(
          { "data-testid": "roadmap-node-status", class: "app-flow-node-status" },
          L.crStatusMark(entry.status),
        ),
        lifecycle === null
          ? null
          : span(
              {
                "data-testid": "roadmap-node-lifecycle",
                class: `app-flow-node-lifecycle ${lifecycle.state.toLowerCase()}`,
              },
              lifecycle.text,
            ),
        untracked === true
          ? span(
              {
                "data-testid": "roadmap-node-no-track",
                class: "app-flow-node-no-track",
                title: "no track — this CR falls to Mainline until it is given one",
              },
              "no track",
            )
          : null,
        // AC13's second half is an ABSENCE: a row that is neither marked nor
        // declares a dependency renders NO slot at all, never an empty one.
        annotation.length === 0
          ? null
          : span(
              { "data-testid": "roadmap-node-annotation", class: "app-flow-node-annotation" },
              annotation.flatMap((part, at) => (at === 0 ? [part] : [" · ", part])),
            ),
      );
    };

    // AC9/AC16 — one container per wave, in first-appearance order, holding
    // that wave's CRs in the order they were AUTHORED. A wave interleaved by
    // the authoring opens exactly one container, and a member declaring no
    // wave has no container to head: its nodes are drawn bare rather than
    // under a heading reading `Wave `.
    // CR-CRU-096 §S4/AC12b — `nextCr` is passed IN, not derived here: the
    // marker is one fact about the whole zone (`focusedReleaseView`'s
    // view-level answer), so a box states it only when the row it names is one
    // of the box's own, and every other box states none.
    const RoadmapFlowWave = (box, nextCr, version) =>
      box.wave === null
        ? // AC18a — the loose group takes AC8's ROW ARRANGEMENT (a column, by
          // stylesheet) but NOT the trim: it renders no header, so it has
          // nowhere to state whole membership and no anchor for a `+N more`
          // pointer. The view publishes that: `box.rows` here IS the whole
          // membership and `hiddenCount` is 0, so this branch reads the same
          // `rows` every box reads — ONE answer to "what does this box draw".
          //
          // AC12c — and it is ELIGIBLE for the marker like any other group: a
          // release whose only actionable work is unwaved is the case it exists for.
          div(
            { class: "app-flow-loose" },
            box.rows.map((entry) =>
              RoadmapFlowNode(entry, nextCr === entry.cr, box.untrackedRows.includes(entry)),
            ),
          )
        : div(
            {
              "data-testid": "roadmap-wave",
              "data-wave": box.wave,
              "data-cr-count": String(box.entries.length),
              // CR-CRU-116 §S4 (2026-09-09) — "active" is a per-WAVE fact:
              // this wave, not merely its release, is the one holding work in
              // flight (`focusedReleaseView` stamps the box whose membership
              // holds an `IN_PROGRESS` member, and only that box). A focused
              // release with nothing running marks no wave at all, which is a
              // state and not an error. Motion stays reserved for the CR that
              // is actually running (CR-078 AC24), so the second channel here
              // is the border only.
              "data-active": box.active === true ? "true" : "false",
              // What the box measured and how many scheduled rows its room
              // dealt, as zone 1's strip publishes its own measured window.
              "data-room-height": () => String(roadmapFlowMetrics.val.room),
              // The row pitch is one row plus the gap after it.
              "data-row-pitch": () => {
                const metrics = roadmapFlowMetrics.val;
                return String(metrics.rowHeight + metrics.rowGap);
              },
              "data-row-budget": () => String(roadmapWaveDeal(box, version).budget),
              class: "app-flow-wave",
            },
            // §S2/AC2/AC3 — the header states both facts the design's
            // `<h4><span>Wave 5 · active</span><span>28</span></h4>` states:
            // the wave's identity plus its active marker as a WORD (§S8 —
            // colour is never the only channel), and the wave's OWN whole
            // membership, the same `box.entries.length` published above rather
            // than a second derivation that could drift from it.
            h4(
              { "data-testid": "roadmap-wave-header", class: "app-flow-wave-header" },
              // CR-CRU-085 §S1/AC8 — the design's THIRD segment, `Wave 5 ·
              // active · 2 tracks`: the wave's track count stated in WORDS
              // (§S8 — the lanes' dashed dividers are decoration, never the
              // only channel), under exactly the lanes' own condition and from
              // the SAME published `box.lanes` the body draws, never a second
              // count that could disagree with them. A wave that draws no
              // lanes carries no segment at all, and the header's other facts
              // — identity, the active marker, the whole-membership count —
              // are untouched (AC4).
              //
              // It is a SEGMENT OF THE IDENTITY PHRASE, not a third child: the
              // design's header is two spans (`<span>Wave 5 · active · 2
              // tracks</span><span>20</span>`), so the count belongs inside
              // the label the phrase is already written in. Singular for ONE
              // lane, which a multi-track project draws for a wave on a
              // single track (`· 1 track`), plural otherwise.
              span(
                { class: "app-flow-wave-label" },
                `Wave ${box.wave}${box.active === true ? " · active" : ""}${box.lanes.length > 0 ? ` · ${box.lanes.length} ${box.lanes.length === 1 ? "track" : "tracks"}` : ""}`,
              ),
              span(
                { "data-testid": "roadmap-wave-count", class: "app-flow-wave-count" },
                String(box.entries.length),
              ),
            ),
            // §S3/AC5 — the wave states its merged work as ONE LINE: a count
            // plus the phrase saying that work is not yet tagged, the approved
            // artifact's `<div class="wsum">21 merged ✓ · awaiting the tag</div>`.
            //
            // AC5c — a SIBLING of the header, inside the box, after the header
            // and before every row: §S3 says "inside the wave header block",
            // and a `div` inside an `h4` is invalid HTML, so the artifact's
            // placement is that phrase's only valid reading.
            //
            // AC5a — ABSENT when the wave has nothing merged, exactly as
            // `+N more` is absent with no remainder: `0 merged` would be
            // chrome reporting the absence of content.
            //
            // AC5b — the phrase is the SAME for every proposed gate state.
            // Within zone 2 the focused release is always in flight (a shipped
            // focus draws no wave box at all, AC21), so merged work in a wave
            // is in every case merged but not yet tagged, and that is the
            // whole fact stated. The roll-up renders NO DATE: the gate's own
            // resolved date and state are rendered once, on the gate
            // (`RoadmapFlowGate`), and a second date renderer is what
            // CR-078 AC30 forbids.
            //
            // AC5d — the artifact's `✓` is drawn as decoration only; §S8's
            // greyscale invariant is carried by the WORD `merged`.
            //
            // AC7 — and it is NOT a CR rectangle: no `roadmap-node` test id,
            // no `data-cr`, no `data-status`, no click handler and no
            // CR-node class, so nothing selects it, drills it or counts it.
            box.mergedCount > 0
              ? div(
                  { "data-testid": "roadmap-wave-rollup", class: "app-flow-wave-rollup" },
                  `${box.mergedCount} merged ✓ · awaiting the tag`,
                )
              : null,
            // The body draws what the box's MEASURED room holds: every running
            // member and the scheduled rows `dealWaveRows` deals evenly across
            // the lanes, never the whole inventory — zone 3's table is the
            // detail surface. The header above still states whole membership,
            // so the two facts stay distinct. It is the box's only binding on
            // the measurement, so a changed room re-renders the body alone;
            // an unmeasured box draws its lane labels and no row and no
            // pointer.
            () => {
              const deal = roadmapWaveDeal(box, version);
              const drawn = new Set(deal.rows);
              const isDrawn = (entry) => drawn.has(entry);
              return div(
                { class: "app-flow-wave-body" },
                // CR-CRU-085 §S2/AC1/AC5 — the SWIMLANES, when the box
                // publishes any: design §4's `div.lanes` grid of `label cell ·
                // row` PAIRS, one pair per track, the two cells SIBLINGS under
                // the container in that order because that is what a
                // two-column grid is — a wrapper per lane would not be it. Each
                // lane draws the rows the view already assigned it, by the same
                // `RoadmapFlowNode` under the same one marking rule, so laning
                // partitions the box's rows and re-derives nothing.
                //
                // AC2/AC6 — with no lanes published (one reported track, or
                // none) the body is exactly what CR-CRU-078/CR-CRU-096 draw:
                // the flat node list, the `+N more` its sibling, and no lane
                // chrome and no message standing in for it.
                box.lanes.length > 0
                  ? div(
                      { "data-testid": "roadmap-wave-lanes", class: "app-flow-wave-lanes" },
                      box.lanes.flatMap((lane) => [
                        div(
                          {
                            "data-testid": "roadmap-wave-lane-label",
                            "data-track": lane.track,
                            class: "app-flow-wave-lane-label",
                          },
                          lane.track,
                        ),
                        div(
                          {
                            "data-testid": "roadmap-wave-lane",
                            "data-track": lane.track,
                            class: "app-flow-wave-lane",
                          },
                          lane.rows
                            .filter(isDrawn)
                            .map((entry) => RoadmapFlowNode(entry, nextCr === entry.cr)),
                        ),
                      ]),
                    )
                  : null,
                // CR-CRU-085 §S3/AC9 — the IMPLICIT SOLO LANE
                // (`DN-model-b-language.md`, LOCKED: "`track` absent = implicit
                // solo lane (no UI noise, byte-identical lens output)"): a
                // member declaring no track is drawn HERE, in the body beside
                // the grid, with no lane, no label and no divider —
                // byte-identical to the arrangement CR-CRU-078 gives it. The
                // grid above and these rows are the box's `rows` entire
                // (`soloRows` is the published remainder), so the box draws
                // every node it counts. With no lanes published `soloRows` IS
                // `box.rows`, so this one line is also CR-CRU-078's flat list,
                // unchanged (AC2/AC6). In a multi-track project an untracked
                // row here carries the `no track` marker (`box.untrackedRows`);
                // a solo project publishes none, so its rows draw exactly as
                // before.
                box.soloRows
                  .filter(isDrawn)
                  .map((entry) =>
                    RoadmapFlowNode(entry, nextCr === entry.cr, box.untrackedRows.includes(entry)),
                  ),
                // §S5.4/AC16 — a static POINTER at that detail surface, and by
                // §S8 deliberately NOT a node: no `roadmap-node` test id, no
                // `data-cr`, no `data-status`, no `data-drill-source` and no
                // click handler, so nothing selects it, drills it, or counts it
                // as a CR. It states the SCHEDULED remainder and renders only
                // when one exists — `+0 more` is the defect AC16 forbids.
                deal.hiddenCount > 0
                  ? div(
                      { "data-testid": "roadmap-wave-more", class: "app-flow-wave-more" },
                      `+${deal.hiddenCount} more — see the table below`,
                    )
                  : null,
              );
            },
          );

    const RoadmapPackage = (pkg) =>
      span(
        { "data-testid": "roadmap-package", class: "app-flow-package" },
        `${pkg.registry} · ${pkg.name} ${pkg.version}`,
      );

    // AC8 — what a SHIPPED release delivered: its CR count, the waves it
    // spanned, its ship date and its packages. CR-CRU-084 kept `packages`
    // EMPTY and `packages` ABSENT distinguishable on the wire because they are
    // different facts, so they stay distinguishable here on
    // `data-packages-state` — but NEITHER may read as an apparently complete
    // release, so both say in words that no package was recorded.
    const RoadmapDelivered = (view) => {
      // CR-CRU-096 §S7/AC22 — the LABEL COUNT the noun is keyed on. It is not
      // the run count: a release that spanned waves 1 and 2 spanned two waves
      // and states `waves 1–2`, however few runs that compresses to.
      const waves = view.waves.map((box) => box.wave).filter((wave) => wave !== null);
      return div(
        { "data-testid": "roadmap-delivered", class: "app-flow-delivered" },
        span(
          { "data-testid": "roadmap-delivered-crs", class: "app-flow-delivered-crs" },
          `${view.crCount} ${view.crCount === 1 ? "CR" : "CRs"}`,
        ),
        span(
          { "data-testid": "roadmap-delivered-waves", class: "app-flow-delivered-waves" },
          waves.length === 0
            ? "no wave recorded"
            : `${waves.length === 1 ? "wave" : "waves"} ${view.waveRuns.join(", ")}`,
        ),
        span(
          { "data-testid": "roadmap-delivered-date", class: "app-flow-delivered-date" },
          // AC30 — `resolveGateDate`'s own answer, carried through the gate.
          view.dateState === "dated"
            ? `shipped ${view.date}`
            : (ROADMAP_GATE_NO_DATE[`shipped:${view.dateState}`] ?? ""),
        ),
        div(
          {
            "data-testid": "roadmap-delivered-packages",
            "data-packages-state": view.packagesState,
            class: `app-flow-packages ${view.packagesState}`,
          },
          view.packagesState === "listed"
            ? view.packages.map(RoadmapPackage)
            : span({ class: "app-flow-no-package" }, "no package recorded"),
        ),
      );
    };

    // The focused release's own gate, drawn INSIDE its flowchart: the same
    // release zone 1 shows, stated once more where the flow ends, with the
    // same date and the same dashed-when-proposed grammar.
    const RoadmapFlowGate = (view) =>
      div(
        {
          "data-testid": "roadmap-flow-gate",
          "data-version": view.version,
          "data-kind": view.kind,
          "data-date-state": view.dateState,
          class: `app-flow-gate ${view.kind}`,
        },
        // AC21 — a release gate is a DIAMOND: a square rotated 45°, so its
        // label rides in a counter-rotated child or the version would read on
        // the diagonal. The design artifact's own construction
        // (`.gate > span { transform: rotate(-45deg) }`).
        // CR-CRU-096 §S7/AC23/AC23a — and it states its own STATE in words,
        // inside the shape: `shipped` for a tag, `planned` for a release in
        // flight, the approved artifact's own `<span>0.1.0<br><b>shipped</b>
        // </span>` and `<span>0.2.0<br><b>planned</b></span>`. Both cases,
        // because §S8 forbids a channel with no text beside it: the dashed
        // border alone says "proposed" in shape only, and the caption below
        // the diamond is a SIBLING of the shape, so a word rendered there
        // would not be the word this states. The word rides in the
        // COUNTER-rotated label with the version, or it would read on the
        // diagonal.
        span(
          { class: "app-flow-gate-version" },
          span(
            { class: "app-flow-gate-label" },
            view.version,
            span(
              { class: "app-flow-gate-state" },
              view.kind === "shipped" ? "shipped" : "planned",
            ),
          ),
        ),
        span(
          { class: `app-flow-gate-date ${view.dateState}` },
          view.dateState === "dated"
            ? view.date
            : (ROADMAP_GATE_NO_DATE[`${view.kind}:${view.dateState}`] ?? ""),
        ),
      );

    // CR-CRU-096 §S6/AC20/AC20a — the AXIS connector, the approved artifact's
    // own `div.arrow`: `flex: 0 0 24px; height: 2px; background: var(--line)`
    // with a CSS triangle in `::after`. It joins two STAGES and states
    // nothing — CR-CRU-078 AC20's ban is on DEPENDENCY edges, a relation
    // between two CRs, and this is not one.
    //
    // §S8 — so it is deliberately BARE: no `data-cr`, no `data-status`, no
    // `data-drill-source`, no `data-wave`, no `title` and no handler. A
    // connector that published any of those would read as a CR rectangle,
    // and nothing may select it, drill it or count it as a node.
    const RoadmapFlowConnector = () =>
      div({ "data-testid": "roadmap-flow-connector", class: "app-flow-connector" });

    const RoadmapFlowZone = (view) => {
      // No release registered at all draws NO chrome — no terminals, no gate,
      // no wave box. AC19's one definitive empty state is C4's, and the two
      // orphan terminals the old graph drew over an empty board are exactly
      // what it fails.
      if (view === null) return null;
      const flow = div(
        {
          "data-testid": "roadmap-flow",
          "data-zone": "2",
          "data-version": view.version,
          "data-kind": view.kind,
          "data-cr-count": String(view.crCount),
          class: `app-roadmap-flow ${view.kind}`,
        },
        // §S6/AC19b/AC20 — ONE axis, ALWAYS four stages and three connectors:
        // `Start → wave → gate → End`, or `Start → delivered → gate → End`
        // when the focus has shipped (AC24 — the shipped path takes the same
        // axis). AC19b — a multi-wave release's boxes are wrapped in the ONE
        // wave stage rather than becoming stages themselves, so the spine's
        // shape does not depend on how many waves the board happens to hold.
        RoadmapFlowTerminal("start"),
        RoadmapFlowConnector(),
        view.kind === "shipped"
          ? RoadmapDelivered(view)
          : div(
              { class: "app-flow-waves" },
              // AC12b — the view's ONE `nextCr` is handed to every box, so the
              // marker lands on exactly one drawn row in the whole zone.
              view.waves.map((box) => RoadmapFlowWave(box, view.nextCr, view.version)),
              RoadmapFlowProbes(),
            ),
        RoadmapFlowConnector(),
        RoadmapFlowGate(view),
        RoadmapFlowConnector(),
        RoadmapFlowTerminal("end"),
      );
      observeRoadmapFlow(flow);
      return flow;
    };

    // The room and the heights a box spends, realised by the stylesheet on
    // hidden, out-of-flow probes. Each probe's own height is one quantity of
    // the box's height model, and each is built from the real rules of what
    // it stands for, so no size is restated. They sit in the wave stage, the
    // only stage that deals rows, so the axis itself carries no extra piece.
    const RoadmapFlowProbes = () =>
      div(
        { class: "app-flow-probes", "aria-hidden": "true" },
        div({ "data-testid": "roadmap-flow-room", class: "app-flow-room-probe" }),
        // One real row.
        div(
          { "data-testid": "roadmap-flow-row-ruler" },
          div(
            { class: "app-flow-node" },
            span({ class: "app-flow-node-cr" }, "\u00a0"),
            span({ class: "app-flow-node-status" }, "\u00a0"),
          ),
        ),
        // Two empty items under the body's own column rule: the gap between
        // two rows, which a lane's rows share.
        div({ "data-testid": "roadmap-flow-row-gap-ruler", class: "app-flow-row-gap-ruler" }, div(), div()),
        // One empty real lane as a grid's last lane: its padding, no divider.
        div(
          { "data-testid": "roadmap-flow-lane-ruler" },
          div({ class: "app-flow-wave-lanes" }, div({ class: "app-flow-wave-lane" })),
        ),
        // A real lane that is not a grid's last, its padding taken away: its
        // divider alone.
        div(
          { "data-testid": "roadmap-flow-lane-divider-ruler", class: "app-flow-lane-divider-ruler" },
          div({ class: "app-flow-wave-lane" }),
        ),
        // A real lane grid of two empty label-and-lane pairs: the gap between
        // two lanes.
        div(
          { "data-testid": "roadmap-flow-lane-gap-ruler" },
          div({ class: "app-flow-wave-lanes" }, div(), div(), div(), div()),
        ),
        // The real pointer's own line.
        div(
          { "data-testid": "roadmap-flow-more-ruler" },
          div({ class: "app-flow-wave-more" }, "\u00a0"),
        ),
        // An EMPTY box under the real box's own rules: its height is the
        // box's vertical padding plus border, which every box spends too.
        div({ "data-testid": "roadmap-flow-box-ruler", class: "app-flow-wave app-flow-box-ruler" }),
      );

    // ── Zone 2's measured room ─────────────────────────────────────────────────────
    //
    // Zone 1's precedent: every input MEASURED (the room probe, the rulers,
    // the empty box's own chrome, and each box's own head and lane labels),
    // held OUTSIDE the render tree so a poll or SSE re-render draws from the
    // last measurement instead of flashing an unmeasured box. `boxes` is keyed
    // by release and wave and holds the focused release's boxes only; a box
    // with no entry yet is unmeasured and draws no row.
    const ROADMAP_FLOW_RULERS = {
      room: "roadmap-flow-room",
      rowHeight: "roadmap-flow-row-ruler",
      rowGap: "roadmap-flow-row-gap-ruler",
      laneChrome: "roadmap-flow-lane-ruler",
      laneDivider: "roadmap-flow-lane-divider-ruler",
      laneGap: "roadmap-flow-lane-gap-ruler",
      pointerHeight: "roadmap-flow-more-ruler",
    };
    const roadmapFlowMetrics = van.state({
      ...Object.fromEntries(Object.keys(ROADMAP_FLOW_RULERS).map((key) => [key, 0])),
      boxes: new Map(),
    });

    // The mounted zone's measurement listeners, or null — each mount retires
    // the previous one's.
    let roadmapFlowTeardown = null;

    const roadmapWaveKey = (version, wave) => `${version}\u0000${wave}`;

    const roadmapBoxHeight = (el) => {
      if (el === null || el === undefined) return 0;
      const height = el.getBoundingClientRect().height;
      return typeof height === "number" && Number.isFinite(height) && height > 0 ? height : 0;
    };

    // ONE wave box's deal under the held measurement. Reading the state here
    // is what binds the box's body and attributes to it.
    const roadmapWaveDeal = (box, version) => {
      const metrics = roadmapFlowMetrics.val;
      const own = metrics.boxes.get(roadmapWaveKey(version, box.wave));
      if (own === undefined) return { rows: [], hiddenCount: 0, budget: 0 };
      return L.dealWaveRows(
        { entries: box.entries, laneTracks: box.lanes.map((lane) => lane.track) },
        {
          room: metrics.room,
          head: own.head,
          rowHeight: metrics.rowHeight,
          rowGap: metrics.rowGap,
          laneChrome: metrics.laneChrome,
          laneDivider: metrics.laneDivider,
          laneGap: metrics.laneGap,
          laneMinHeight: own.laneMinHeight,
          pointerHeight: metrics.pointerHeight,
        },
      );
    };

    const measureRoadmapFlow = (flow) => {
      const probe = (testid) => roadmapBoxHeight(flow.querySelector(`[data-testid="${testid}"]`));
      const now = roadmapFlowMetrics.val;
      const next = { boxes: now.boxes };
      let changed = false;
      for (const [key, testid] of Object.entries(ROADMAP_FLOW_RULERS)) {
        next[key] = probe(testid);
        if (now[key] !== next[key]) changed = true;
      }
      // The box's own padding and border, spent by every box on top of its
      // header and roll-up.
      const boxChrome = probe("roadmap-flow-box-ruler");
      const version = flow.getAttribute("data-version") ?? "";
      const shown = new Set();
      for (const el of flow.querySelectorAll('[data-testid="roadmap-wave"]')) {
        const key = roadmapWaveKey(version, el.getAttribute("data-wave") ?? "");
        shown.add(key);
        const head =
          boxChrome +
          roadmapBoxHeight(el.querySelector('[data-testid="roadmap-wave-header"]')) +
          roadmapBoxHeight(el.querySelector('[data-testid="roadmap-wave-rollup"]'));
        const laneMinHeight = Math.max(
          0,
          ...Array.from(el.querySelectorAll('[data-testid="roadmap-wave-lane-label"]'), roadmapBoxHeight),
        );
        const held = next.boxes.get(key);
        if (held === undefined || held.head !== head || held.laneMinHeight !== laneMinHeight) {
          if (next.boxes === now.boxes) next.boxes = new Map(now.boxes);
          next.boxes.set(key, { head, laneMinHeight });
          changed = true;
        }
      }
      // Only the boxes on screen are held, so refocusing release after
      // release never grows the held measurement.
      for (const key of next.boxes.keys()) {
        if (shown.has(key)) continue;
        if (next.boxes === now.boxes) next.boxes = new Map(now.boxes);
        next.boxes.delete(key);
        changed = true;
      }
      // Guarded: an unchanged measurement must not notify, or every re-render
      // would re-render itself.
      if (changed) roadmapFlowMetrics.val = next;
    };

    // The listeners are bound on ATTACHMENT, not on build. One render flush
    // can build the zone twice — an outer binding re-renders the pane, then
    // the pane's own binding, already queued, rebuilds a copy that is never
    // attached. Binding at build let that discarded copy retire the mounted
    // zone's listeners, so a live resize re-measured nothing on screen. A
    // build that is not in the document by the first pass binds nothing and
    // retires nothing.
    const observeRoadmapFlow = (flow) => {
      const remeasure = () => {
        if (flow.isConnected) measureRoadmapFlow(flow);
      };
      // The first pass waits for attachment: a detached probe measures 0.
      setTimeout(() => {
        if (!flow.isConnected) return;
        if (roadmapFlowTeardown !== null) roadmapFlowTeardown();
        roadmapFlowTeardown = null;
        const observer = typeof ResizeObserver === "function" ? new ResizeObserver(remeasure) : null;
        if (observer !== null) {
          // The room probe follows the viewport; the flow follows its boxes'
          // heads (a roll-up appearing, a header wrapping).
          observer.observe(flow);
          const room = flow.querySelector('[data-testid="roadmap-flow-room"]');
          if (room !== null) observer.observe(room);
        }
        window.addEventListener("resize", remeasure);
        roadmapFlowTeardown = () => {
          window.removeEventListener("resize", remeasure);
          if (observer !== null) observer.disconnect();
        };
        remeasure();
      }, 0);
    };

    // ── CR-CRU-078 §S2 — ZONE 1: the paged release strip ───────────────────
    //
    // The strip is the release SEQUENCE, `Start → ◇release … → End`. It is the
    // only zone that grows without bound and it does NOT scroll: the window
    // holds floor(track width / gate pitch) gates and NEVER a fraction of one
    // (AC3), and the remainder becomes the clickable tag on each side that is
    // both the hidden count and the affordance (AC4).
    //
    // Both inputs are MEASURED — the gate track's own box, and the pitch of the
    // CSS-owned ruler the strip renders inside that track. A constant would
    // satisfy every fixture and still be wrong the moment the project rail
    // collapses (CR-093), so nothing here carries a width: the stylesheet owns
    // the pitch (`--app-strip-gate-pitch`) and the strip publishes what it
    // measured (`data-track-width`, `data-gate-pitch`, `data-window-size`).
    const roadmapStripMetrics = van.state({ width: 0, pitch: 0 });

    // §S8 — the page window lives OUTSIDE the render tree, keyed by project
    // exactly like `state.collapsedCycles` and `lensOpenKeys`: the roadmap
    // body re-runs on every queue/plans/releases frame, so a mount-local
    // offset would page itself back to the landing window on the next SSE
    // tick. `rev` is the reactive handle a paging click flips, since a Map
    // cannot notify a binding.
    const roadmapStripOffsets = new Map();
    const roadmapStripRev = van.state(0);

    // §S8 — and so does the FOCUSED release, for exactly the same reason and
    // in exactly the same shape. CR-CRU-077's release expansion had to be
    // hoisted for this precise bug, and CR-CRU-093 then had to add its own
    // §S3/§S4 after it bit the project rail too: a mount-local holder
    // re-defaults the user's choice on the very next SSE tick. Keyed by
    // PROJECT so one workspace's focus cannot surface in another's strip.
    // Undefined until the user clicks a gate — landing still focuses the
    // release in progress (§S5), because the DEFAULT is a fallback rather
    // than a stored value.
    const roadmapFocusVersions = new Map();
    const roadmapFocusRev = van.state(0);
    // Reading `rev` is what subscribes a binding to the out-of-tree Map; the
    // comparison keeps that read honest rather than discarded.
    const roadmapFocusedVersion = () =>
      roadmapFocusRev.val >= 0 ? roadmapFocusVersions.get(state.route.projectKey) : undefined;
    const roadmapFocusOn = (version) => {
      roadmapFocusVersions.set(state.route.projectKey, version);
      roadmapFocusRev.val += 1;
      // CR-CRU-022 §S5 — the release band follows the focus at once.
      void refetchAnalytics();
    };

    // The mounted strip's measurement listeners, or null — each mount retires
    // the previous mount's listeners instead of stacking another one onto a
    // dead element.
    let roadmapStripTeardown = null;

    const roadmapBoxWidth = (el) => {
      if (el === null || el === undefined) return 0;
      const width = el.getBoundingClientRect().width;
      return typeof width === "number" && Number.isFinite(width) && width > 0 ? width : 0;
    };

    const measureRoadmapStrip = (strip) => {
      const width = roadmapBoxWidth(strip.querySelector('[data-testid="roadmap-strip-track"]'));
      const pitch = roadmapBoxWidth(strip.querySelector('[data-testid="roadmap-strip-ruler"]'));
      const now = roadmapStripMetrics.val;
      // Guarded: an unchanged measurement must not notify, or every re-render
      // would re-render itself.
      if (now.width !== width || now.pitch !== pitch) roadmapStripMetrics.val = { width, pitch };
    };

    // Bound on ATTACHMENT, as zone 2's measurer is (`observeRoadmapFlow`): one
    // render flush can build the strip twice, and a copy that is never
    // attached must not retire the mounted strip's listeners. A build that is
    // not in the document by the first pass binds nothing and retires nothing.
    const observeRoadmapStrip = (strip) => {
      const remeasure = () => {
        if (strip.isConnected) measureRoadmapStrip(strip);
      };
      // The first pass waits for ATTACHMENT: a detached box measures 0, which
      // is a strip with no window at all.
      setTimeout(() => {
        if (!strip.isConnected) return;
        if (roadmapStripTeardown !== null) roadmapStripTeardown();
        roadmapStripTeardown = null;
        // A rail collapse (CR-093) changes the TRACK's box while the window's
        // stays put, so the observer is the honest trigger; the resize
        // listener is the portable half.
        const observer = typeof ResizeObserver === "function" ? new ResizeObserver(remeasure) : null;
        if (observer !== null) observer.observe(strip);
        window.addEventListener("resize", remeasure);
        roadmapStripTeardown = () => {
          window.removeEventListener("resize", remeasure);
          if (observer !== null) observer.disconnect();
        };
        remeasure();
      }, 0);
    };

    // §S3/AC6/AC7 — what a gate says when it has no usable date. `absent` is
    // AC6's declared empty state (an undeclared target, an undated legacy tag);
    // `unusable` is a data defect and must not read as a plan nobody authored.
    // No entry here is a forecast: AC7 forbids one while CR-022 is unshipped.
    // Shared by zone 1's gate and zone 2's: one release, one wording.
    const ROADMAP_GATE_NO_DATE = {
      "shipped:absent": "no ship date recorded",
      "shipped:unusable": "ship date unreadable",
      "proposed:absent": "no target declared",
      "proposed:unusable": "target unreadable",
    };

    // AC10 — the gate is the FOCUS affordance: a click refocuses zones 2 and 3
    // on that release, and the strip says which one they are following. Focus
    // is the strip's, so nothing below it decides again.
    const RoadmapGate = (gate, focused) =>
      div(
        {
          "data-testid": "roadmap-gate",
          "data-version": gate.version,
          "data-kind": gate.kind,
          "data-date-state": gate.dateState,
          ...(gate.started !== undefined ? { "data-started": gate.started } : {}),
          ...(focused === true ? { "data-focused": "true" } : {}),
          class: `app-strip-gate ${gate.kind}${focused === true ? " on" : ""}`,
          onclick: () => roadmapFocusOn(gate.version),
        },
        // AC21 — the diamond's label, counter-rotated. See RoadmapFlowGate.
        span(
          { class: "app-strip-gate-version" },
          span({ class: "app-strip-gate-label" }, gate.version),
        ),
        span(
          { "data-testid": "roadmap-gate-date", class: `app-strip-gate-date ${gate.dateState}` },
          // AC30 — the date is `resolveGateDate`'s own answer, carried
          // verbatim. Nothing on this surface constructs one.
          gate.dateState === "dated"
            ? gate.date
            : (ROADMAP_GATE_NO_DATE[`${gate.kind}:${gate.dateState}`] ?? ""),
        ),
        // A proposal whose branch is cut says the day it started.
        gate.started !== undefined
          ? span(
              { "data-testid": "roadmap-gate-started", class: "app-strip-gate-started" },
              L.releaseStartedText(gate.startedAt, boardZone()),
            )
          : null,
      );

    const RoadmapStripTag = (side, count, onclick) =>
      button(
        {
          "data-testid": `roadmap-strip-${side}`,
          "data-hidden-count": String(count),
          class: `app-strip-tag ${side}`,
          onclick,
        },
        side === "earlier" ? `◀ ${count} earlier` : `${count} later ▶`,
      );

    const RoadmapStripTerminal = (which) =>
      span(
        {
          "data-testid": "roadmap-strip-terminal",
          "data-terminal": which,
          class: `app-strip-terminal ${which}`,
        },
        which === "start" ? "Start" : "End",
      );

    // The gate SEQUENCE and the focused index are RoadmapPanel's — this zone
    // owns the window, not the data (AC28's concatenation happens once, there).
    const RoadmapStripZone = (gates, focusIndex) => {
      // Nothing registered draws NO chrome — no strip, no terminals. AC19's
      // one definitive empty state is C4's, and skeleton chrome would be
      // exactly what it fails.
      if (gates.length === 0) return null;
      // `focusIndex` is the panel's answer; the landing window is the page
      // that CONTAINS it (AC5), so a click on a visible gate never pages.
      const projectKey = state.route.projectKey;
      const windowSize = () => {
        const metrics = roadmapStripMetrics.val;
        return L.stripWindowSize(metrics.width, metrics.pitch);
      };
      // Reading `rev` is what subscribes a binding to the out-of-tree offset;
      // the comparison keeps that read honest rather than discarded.
      const pageNow = () =>
        L.releaseStripPage({
          count: gates.length,
          size: windowSize(),
          focusIndex,
          offset: roadmapStripRev.val >= 0 ? roadmapStripOffsets.get(projectKey) : undefined,
        });
      // AC4 — one click moves a WHOLE window. The resolved (snapped, clamped)
      // offset is what gets stored, so a click at either end is idempotent
      // instead of drifting into offsets no window occupies.
      const pageBy = (windows) => {
        const size = windowSize();
        if (size === 0) return;
        const next = L.releaseStripPage({
          count: gates.length,
          size,
          focusIndex,
          offset: pageNow().offset + windows * size,
        });
        roadmapStripOffsets.set(projectKey, next.offset);
        roadmapStripRev.val += 1;
      };
      const strip = div(
        {
          "data-testid": "roadmap-strip",
          "data-zone": "1",
          class: "app-roadmap-strip",
          "data-gate-count": String(gates.length),
          // What the strip MEASURED and what it derived from it — the paging
          // arithmetic is observable rather than asserted.
          "data-track-width": () => String(roadmapStripMetrics.val.width),
          "data-gate-pitch": () => String(roadmapStripMetrics.val.pitch),
          "data-window-size": () => String(windowSize()),
          "data-window-offset": () => String(pageNow().offset),
          "data-hidden-earlier": () => String(pageNow().earlier),
          "data-hidden-later": () => String(pageNow().later),
        },
        RoadmapStripTerminal("start"),
        // The tag SLOT is always laid out; the tag itself exists only when
        // something is hidden behind it (AC4 — absent, never disabled).
        // Reserving the space is what stops the window size oscillating: the
        // window is measured from the track, and a tag that changed the track's
        // width would change the count that decides whether the tag exists.
        //
        // The RAIL is what the binding produces, never the tag: a binding that
        // returns null yields no node for van to reconnect, so the next
        // measurement would never reach it and the tag would stay missing.
        () => {
          const page = pageNow();
          return div(
            { class: "app-strip-rail earlier" },
            page.earlier === 0 ? null : RoadmapStripTag("earlier", page.earlier, () => pageBy(-1)),
          );
        },
        div(
          { "data-testid": "roadmap-strip-track", class: "app-strip-track" },
          // The pitch PROBE — out of flow, so it takes no width from the track
          // it is measured inside.
          span({ "data-testid": "roadmap-strip-ruler", class: "app-strip-ruler" }),
          () => {
            const page = pageNow();
            return div(
              { class: "app-strip-gates" },
              gates
                .slice(page.offset, page.offset + page.size)
                .map((gate, at) => RoadmapGate(gate, page.offset + at === focusIndex)),
            );
          },
        ),
        () => {
          const page = pageNow();
          return div(
            { class: "app-strip-rail later" },
            page.later === 0 ? null : RoadmapStripTag("later", page.later, () => pageBy(1)),
          );
        },
        RoadmapStripTerminal("end"),
      );
      observeRoadmapStrip(strip);
      return strip;
    };

    // AC1/AC2 — every zone renders, in order, inside ONE scrolling pane: the
    // strip, then the focused release's flowchart, then its table. There is no
    // view state left to select one of them.
    //
    // The three zones share ONE notion of focus, resolved HERE and handed
    // down. The strip owns which release is focused (§S2/§S4/§S5); zones 2 and
    // 3 are told and never re-decide, because two derivations of "the focused
    // release" is precisely the desynchronised surface the CR's Risk section
    // names — and a second `releaseStripGates` call would be a second
    // sequence, one SSE frame away from disagreeing with the first.
    // AC19 — nothing registered AT ALL is ONE definitive state for the whole
    // board, and the board draws no chrome behind it.
    //
    // Observed 2026-08-28 on the cleared board, and it is the failure this
    // replaces: the table said "No execution queue registered yet …" while the
    // graph drew two orphan terminals — a `Start` and an `End` bubble, 2 nodes
    // and 0 edges — with no message at all. The terminals went with the
    // composed whole-project DAG this CR replaced (AC20's negative source scan
    // is why its builder is not named here); what was left was still the
    // TABLE's queue-scoped message standing in for a board-wide fact, naming
    // one of the two things that are missing.
    //
    // Both verbs, because both reads are empty: §S3's queue registration and
    // CR-CRU-091 §S3's `release-propose`, each with the LITERAL `<key>`
    // placeholder the orchestrator sees in the tool. And no error — an empty
    // board is a registration state, which is also why AC33's degraded strip
    // can never reach this branch: a failed proposals read beside shipped
    // releases still yields gates.
    // ── CR-CRU-022 §S5 — the release band and the analytics pane (F16, F14¾) ──
    //
    // The band sits in zone 3's header, above the focused release's table; a
    // tap swaps the Roadmap pane to its analytics STATE (/p/<key>/roadmap/
    // analytics), which closes through closeDetail like every pane state.
    // A forecast that refuses (`insufficient_history`, `unpointed`) prints no
    // date anywhere: it says why it has none instead.

    // A forecast is DATED only when it answered `ok` with both percentiles.
    const forecastDated = (fc) =>
      fc !== null &&
      fc !== undefined &&
      fc.status === "ok" &&
      typeof fc.p50Ts === "number" &&
      typeof fc.p80Ts === "number";

    // A SHIPPED forecast answers how the release shipped, not when it will:
    // its ship date (`deliveredAt`, epoch seconds) and its outcome.
    const forecastShipped = (fc) =>
      fc !== null && fc !== undefined && fc.status === "shipped" && typeof fc.deliveredAt === "number";

    // The one line every place reads a shipped release by.
    const shippedText = (bd, fc) => L.shippedOutcomeText(fc, bd.target, boardZone());

    // The steps the chart draws: a shipped release's end at its ship date,
    // where the line stops; an unshipped one's run on to now.
    const chartPoints = (bd, fc) =>
      forecastShipped(fc) ? bd.points.filter((p) => p.ts <= fc.deliveredAt * 1000) : bd.points;

    // DN §7 — how many days a dated forecast rests on (`sampleDays`).
    const forecastDays = (fc) => `${fc.sampleDays} day${fc.sampleDays === 1 ? "" : "s"}`;

    // DN §7 — the confidence gate: the forecast samples the project's last 14
    // days (fewer for a younger project) and is dated once a pointed CR of the
    // project merged in them; before that it refuses, saying so.
    const forecastRefusal = (fc) => {
      if (fc === null || fc === undefined) return "no forecast";
      if (fc.status === "insufficient_history") return "no forecast · no pointed CR merged lately";
      if (fc.status === "unpointed") return "no forecast · unpointed CRs";
      return "no forecast";
    };

    const forecastRefusalLong = (fc, bd) => {
      if (fc === null || fc === undefined) return "No forecast was answered for this release.";
      if (fc.status === "insufficient_history") {
        return typeof fc.sampleDays === "number" && fc.sampleDays > 0
          ? `No forecast yet: no pointed CR of the project merged in its last ${forecastDays(fc)}.`
          : "No forecast yet: no pointed CR of the project has merged.";
      }
      if (fc.status === "unpointed") {
        const names = fc.unpointed ?? bd.unpointed ?? [];
        return `No forecast while a remaining CR is unpointed: ${names.join(", ")}.`;
      }
      return "No forecast was answered for this release.";
    };

    // Points remaining NOW: the burndown's own last step, else the forecast's
    // figure, else the commitment itself (a release nothing has moved yet).
    const burndownRemaining = (bd, fc) => {
      const last = bd.points.length > 0 ? bd.points[bd.points.length - 1].remaining : undefined;
      if (typeof last === "number") return last;
      if (typeof fc?.remainingPoints === "number") return fc.remainingPoints;
      return bd.committedPoints;
    };

    // A release is NOT STARTED while its burndown has no step: no cycle of it
    // has begun, so there is no line yet, only its planned points.
    const burndownStarted = (bd) => bd.points.length > 0;
    // The velocity answer for this release, when it is the one answered.
    const releaseVelocity = (release) => {
      const v = velocityData.val;
      return v !== null && v !== undefined && v.release === release ? v : null;
    };
    // Not started: the burndown has no step, and the velocity answer, when
    // there is one, agrees.
    const releaseNotStarted = (bd) => {
      if (burndownStarted(bd)) return false;
      const v = releaseVelocity(bd.release);
      return v === null || v.stage === "not-started";
    };

    // The points left as the stepped line the charts draw, `{ ts, remaining }`
    // vertices in drawing order: level until each step, upright at it, on to
    // the ship for a shipped release, else to `now`. Empty when not started.
    const remainingLine = (bd, fc, now) => {
      const points = chartPoints(bd, fc);
      const vertices = [];
      for (const p of points) {
        if (vertices.length > 0) vertices.push({ ts: p.ts, remaining: vertices[vertices.length - 1].remaining });
        vertices.push({ ts: p.ts, remaining: p.remaining });
      }
      const end = forecastShipped(fc) ? fc.deliveredAt * 1000 : now;
      const last = vertices[vertices.length - 1];
      if (last !== undefined && last.ts < end) vertices.push({ ts: end, remaining: last.remaining });
      return vertices;
    };

    // The steps up of scope added after the start, each its two ends: the
    // points left before it and after it. The merges are not among them.
    const addedSteps = (bd, fc) => {
      const points = chartPoints(bd, fc);
      return points.flatMap((p, i) =>
        i > 0 && p.event !== "start" && p.delta > 0
          ? [[{ ts: p.ts, remaining: points[i - 1].remaining }, { ts: p.ts, remaining: p.remaining }]]
          : [],
      );
    };

    const svg = van.tags("http://www.w3.org/2000/svg");

    // The band's small burndown (F42): the points left as a stepped line, the
    // ideal line, and each step up of scope added drawn thicker, in the large
    // chart's colours. Each line carries `data-line`, its vertices in drawing
    // order as `<epoch ms>,<points>`. A release not started draws no line.
    const BurndownThumb = (bd, fc) => {
      const W = 100;
      const H = 30;
      const line = remainingLine(bd, fc, Date.now());
      const ideal = burndownStarted(bd) && Array.isArray(bd.ideal) && bd.ideal.length > 1 ? drawnIdeal(bd) : [];
      const added = addedSteps(bd, fc);
      const all = [...line, ...ideal];
      const first = all.length > 0 ? Math.min(...all.map((v) => v.ts)) : 0;
      const extent = all.length > 0 ? Math.max(1, Math.max(...all.map((v) => v.ts)) - first) : 1;
      const top = Math.max(1, bd.committedPoints, ...all.map((v) => v.remaining));
      const xy = (v) => `${((v.ts - first) / extent) * W},${H - (v.remaining / top) * (H - 2) - 1}`;
      const drawn = (testid, vertices) =>
        svg.polyline({
          "data-testid": testid,
          class: testid,
          "data-line": vertices.map((v) => `${v.ts},${v.remaining}`).join(" "),
          points: vertices.map(xy).join(" "),
          fill: "none",
          "vector-effect": "non-scaling-stroke",
        });
      return div(
        {
          "data-testid": "roadmap-progress-thumb",
          class: "app-burn-thumb",
          role: "img",
          "aria-label": `${bd.release} burndown thumbnail`,
        },
        svg.svg(
          { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none", class: "app-burn-thumb-plot" },
          ideal.length > 0 ? drawn("roadmap-progress-thumb-ideal", ideal) : null,
          line.length > 0 ? drawn("roadmap-progress-thumb-remaining", line) : null,
          added.map((step) => drawn("roadmap-progress-thumb-added", step)),
        ),
      );
    };

    // The release's pace beside the pace it needs, both from the velocity
    // answer for this release: the needed pace only when it is answered, amber
    // when the release runs slower than it, green when it does not.
    const ReleasePace = (v) => {
      const pace = typeof v?.pointsPerDay === "number" ? v.pointsPerDay.toFixed(1) : "—";
      const needed =
        typeof v?.paceNeeded === "number"
          ? [
              " · needs ",
              b(
                {
                  "data-testid": "roadmap-progress-needed",
                  class: "app-roadmap-progress-needed",
                  "data-tone": (v.pointsPerDay ?? 0) < v.paceNeeded ? "amber" : "green",
                },
                v.paceNeeded.toFixed(1),
              ),
            ]
          : [];
      return span(
        { class: "app-roadmap-progress-text app-roadmap-progress-pace" },
        b({ "data-testid": "roadmap-progress-pace" }, pace),
        " pts / day",
        ...needed,
      );
    };

    const openAnalytics = () => navigate(workspacePath("/roadmap/analytics"));

    // The focused release's verification runs, one tap from their list: the
    // count the analytics read answered, and no chip for none. Its own tap
    // never reaches the band's (which opens the analytics pane).
    const VerifiedRunsChip = () => {
      const held = releaseAnalytics.val;
      if (held === null || held.projectKey !== state.route.projectKey) return null;
      const count = held.verifiedRuns;
      if (typeof count !== "number" || count === 0) return null;
      const release = held.release;
      return button(
        {
          "data-testid": "roadmap-verified-chip",
          class: "app-chip app-roadmap-progress-chip",
          title: `open the runs filed under ${release}`,
          onclick: (e) => {
            e.stopPropagation();
            navigate(workspacePath(""), `?release=${encodeURIComponent(release)}`);
          },
          onkeydown: (e) => e.stopPropagation(),
        },
        `verified · ${count} ${count === 1 ? "run" : "runs"} ↗`,
      );
    };

    const RoadmapProgressBand = (version) => {
      const held = releaseAnalytics.val;
      if (
        held === null ||
        held.projectKey !== state.route.projectKey ||
        held.release !== version ||
        held.burndown === null
      ) {
        return "";
      }
      const bd = held.burndown;
      const fc = held.forecast;
      const dated = forecastDated(fc);
      const unpointed = bd.unpointed ?? [];
      const v = releaseVelocity(version);
      const notStarted = releaseNotStarted(bd);
      // The band's total is the release's live total; an older board that
      // answers no `totalPoints` falls back to the start total.
      const total = typeof bd.totalPoints === "number" ? bd.totalPoints : bd.committedPoints;
      // The band is where the chart's pane is one tap away: fetch uPlot now, so
      // the pane draws at once. A failed warm-up is not an error here — the
      // pane's own draw retries the load and states its failure in the chart box.
      loadUplot().catch(() => undefined);
      return div(
        {
          "data-testid": "roadmap-progress",
          class: "app-roadmap-progress",
          role: "button",
          tabindex: "0",
          title: `open the ${version} burndown`,
          onclick: openAnalytics,
          onkeydown: (e) => {
            if (e.key !== "Enter" && e.key !== " ") return;
            e.preventDefault();
            openAnalytics();
          },
        },
        BurndownThumb(bd, fc),
        // The release with its points left, then its pace: one row wide, two
        // lines beside the small chart on a phone (F43).
        span(
          { class: "app-roadmap-progress-lines" },
          notStarted
            ? span(
                { "data-testid": "roadmap-progress-remaining", class: "app-roadmap-progress-text" },
                b(version),
                " · not started · ",
                b(fmtPoints(bd.committedPoints)),
                " pts planned",
              )
            : span(
                { "data-testid": "roadmap-progress-remaining", class: "app-roadmap-progress-text" },
                b(version),
                " · ",
                b(fmtPoints(burndownRemaining(bd, fc))),
                ` of ${fmtPoints(total)} pts left`,
              ),
          notStarted ? null : ReleasePace(v),
        ),
        span(
          { "data-testid": "roadmap-forecast-chip", class: "app-chip app-roadmap-progress-chip" },
          dated
            ? `P50 ${shortDay(fc.p50Ts)} · P80 ${shortDay(fc.p80Ts)}`
            : forecastShipped(fc)
              ? shippedText(bd, fc)
              : forecastRefusal(fc),
        ),
        // The schedule-health chip only against a DECLARED target.
        dated && typeof fc.scheduleHealth === "string" && typeof bd.target === "number"
          ? span(
              {
                "data-testid": "roadmap-health-chip",
                class: `app-chip app-roadmap-progress-chip app-roadmap-health ${fc.scheduleHealth}`,
              },
              `${fc.scheduleHealth} vs ${shortCalendarDay(bd.target * 1000)}`,
            )
          : null,
        // The phone band has no room for it: there it rides the analytics
        // pane the band's tap opens.
        isPhoneBand() ? null : VerifiedRunsChip(),
        held.gate !== null && held.gate !== undefined
          ? span(
              { "data-testid": "roadmap-release-gate-chip", class: "app-chip app-roadmap-progress-chip" },
              L.releaseGateChipText(held.gate),
            )
          : null,
        unpointed.length === 0
          ? null
          : span(
              { "data-testid": "roadmap-unpointed", class: "app-roadmap-progress-text app-roadmap-unpointed" },
              `unpointed: ${unpointed.join(", ")}`,
            ),
        span({ class: "app-roadmap-progress-open" }, "tap for detail ›"),
      );
    };

    // uPlot 1.6.32 (public/vendor, DN-crucible-analytics §10) is loaded on the
    // pane's FIRST open rather than from index.html: the shell's script list is
    // pinned (CR-CRU-078 AC26), and a chart only this pane draws need not load
    // on every board. One load, shared; a failed one may be retried.
    let uplotLoading = null;
    function loadUplot() {
      if (typeof window.uPlot === "function") return Promise.resolve(window.uPlot);
      if (uplotLoading !== null) return uplotLoading;
      uplotLoading = new Promise((resolve, reject) => {
        const css = document.createElement("link");
        css.rel = "stylesheet";
        css.href = "/vendor/uplot-1.6.32.min.css";
        document.head.appendChild(css);
        const script = document.createElement("script");
        script.src = "/vendor/uplot-1.6.32.iife.min.js";
        script.async = true;
        script.onload = () =>
          typeof window.uPlot === "function"
            ? resolve(window.uPlot)
            : reject(new Error("uPlot loaded without its global"));
        script.onerror = () => reject(new Error("uPlot failed to load"));
        document.head.appendChild(script);
      });
      uplotLoading.catch(() => {
        uplotLoading = null;
      });
      return uplotLoading;
    }

    // Colours are read from the theme's CSS variables AT DRAW TIME (uPlot calls
    // these per redraw), so the chart follows the theme like the DOM does.
    const cssToken = (name) =>
      window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    const withAlpha = (color, alpha) => {
      const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color);
      if (hex === null) return color;
      const h = hex[1].length === 3 ? hex[1].replace(/./g, "$&$&") : hex[1];
      const [red, green, blue] = [0, 2, 4].map((at) => parseInt(h.slice(at, at + 2), 16));
      return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
    };

    // The chart's aligned data: one x (epoch SECONDS, uPlot's time unit) for
    // every step, ideal point and forecast point; each series is null where it
    // has no value and spans the gap. Columns: actual, ideal, P50, P80.
    const burndownData = (bd, fc, now) => {
      const sec = (ms) => ms / 1000;
      const actual = new Map();
      const points = chartPoints(bd, fc);
      for (const p of points) actual.set(sec(p.ts), p.remaining);
      const last = points.length > 0 ? points[points.length - 1] : undefined;
      // A shipped release's line ends at its ship date; an unshipped one's at now.
      const shipped = forecastShipped(fc);
      const end = shipped ? fc.deliveredAt * 1000 : now;
      const remaining = shipped
        ? (last?.remaining ?? bd.committedPoints)
        : burndownRemaining(bd, fc);
      // A release not started draws no line: `now` only holds the x axis.
      if (last === undefined) actual.set(sec(end), null);
      else if (last.ts < end) actual.set(sec(end), remaining);
      const ideal = new Map(drawnIdeal(bd).map((p) => [sec(p.ts), p.remaining]));
      const p50 = new Map();
      const p80 = new Map();
      if (forecastDated(fc)) {
        p50.set(sec(now), remaining);
        p50.set(sec(fc.p50Ts), 0);
        p50.set(sec(fc.p80Ts), 0);
        p80.set(sec(now), remaining);
        p80.set(sec(fc.p80Ts), 0);
      }
      const xs = [...new Set([...actual.keys(), ...ideal.keys(), ...p50.keys(), ...p80.keys()])].sort(
        (x, y) => x - y,
      );
      const column = (m) => xs.map((x) => (m.has(x) ? m.get(x) : null));
      return [xs, column(actual), column(ideal), column(p50), column(p80)];
    };

    // Every label the chart prints stays inside the plot and overprints no
    // other. Boxes are CSS px local to the canvas's top-left corner, in whole
    // pixels (so containment and overlap are exact integer sums); the plot box
    // they are held to is uPlot's own, rounded inward.
    const BURNDOWN_LABEL_H = 11;
    const boxInside = (b, plot) =>
      b.x >= plot.l && b.y >= plot.t && b.x + b.w <= plot.r && b.y + b.h <= plot.b;
    const boxesOverlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    const labelBox = (at, w, h) => ({ x: Math.round(at.x), y: Math.round(at.y), w, h });
    const clampBox = (b, plot) => ({
      ...b,
      x: Math.max(plot.l, Math.min(b.x, plot.r - b.w)),
      y: Math.max(plot.t, Math.min(b.y, plot.b - b.h)),
    });
    // The first preferred spot that lies wholly inside the plot and clear of
    // every box already placed; null when none does (the label is not drawn).
    const placeIfFree = (placed, plot, w, h, prefs, clear = () => true) =>
      prefs
        .map((at) => labelBox(at, w, h))
        .find((b) => boxInside(b, plot) && !placed.some((r) => boxesOverlap(b, r)) && clear(b)) ?? null;
    // A label that is always drawn: a free preferred spot, else each preferred
    // spot held inside the plot and lifted a line at a time toward its top until
    // clear — never pushed below it — else the first spot, held inside the plot.
    const placeAlways = (placed, plot, w, h, prefs) => {
      const free = placeIfFree(placed, plot, w, h, prefs);
      if (free !== null) return free;
      for (const at of prefs) {
        const held = clampBox(labelBox(at, w, h), plot);
        for (let y = held.y; y >= plot.t; y -= h) {
          const b = { ...held, y };
          if (!placed.some((r) => boxesOverlap(b, r))) return b;
        }
      }
      return clampBox(labelBox(prefs[0], w, h), plot);
    };
    // The actual line as uPlot draws it (`stepped({ align: 1 })`): level until
    // the next point, then straight to it. Vertices in CSS px local to the
    // canvas, read from the chart's own series data at draw time.
    const steppedVertices = (u, series, px) => {
      const xs = u.data[0];
      const ys = u.data[series];
      const vertices = [];
      for (let i = 0; i < xs.length; i++) {
        if (ys[i] === null || ys[i] === undefined) continue;
        const x = u.valToPos(xs[i], "x", true) / px;
        const y = u.valToPos(ys[i], "y", true) / px;
        if (vertices.length > 0) vertices.push({ x, y: vertices[vertices.length - 1].y });
        vertices.push({ x, y });
      }
      return vertices;
    };
    // A forecast trace as uPlot drew it (a straight line through its points,
    // gaps spanned), from its first point to the first where it reaches zero;
    // null when that series is not drawn this time (hidden or unstroked).
    // Vertices in CSS px local to the canvas, read from the chart's own series
    // data at draw time.
    const traceVertices = (u, series, px) => {
      const s = u.series[series];
      if (s === undefined || s.show === false || !s.stroke) return null;
      const xs = u.data[0];
      const ys = u.data[series];
      const vertices = [];
      for (let i = 0; i < xs.length; i++) {
        if (ys[i] === null || ys[i] === undefined) continue;
        vertices.push({ x: u.valToPos(xs[i], "x", true) / px, y: u.valToPos(ys[i], "y", true) / px });
        if (ys[i] === 0) break;
      }
      return vertices.length > 1 ? vertices : null;
    };
    // The ideal line as uPlot drew it, straight through its points; null when
    // there is none.
    const idealVertices = (u, px) => {
      const xs = u.data[0];
      const ys = u.data[2];
      const vertices = [];
      for (let i = 0; i < xs.length; i++) {
        if (ys[i] === null || ys[i] === undefined) continue;
        vertices.push({ x: u.valToPos(xs[i], "x", true) / px, y: u.valToPos(ys[i], "y", true) / px });
      }
      return vertices.length > 1 ? vertices : null;
    };
    // A box crosses a line when any of its segments comes within `gap` px of
    // it (the stroke's half-width, its pixel snapping, and a little air).
    const BURNDOWN_LINE_GAP = 2;
    const boxCrossesLine = (b, line) =>
      line.some(
        (v, i) =>
          i > 0 &&
          Math.min(v.x, line[i - 1].x) <= b.x + b.w + BURNDOWN_LINE_GAP &&
          Math.max(v.x, line[i - 1].x) >= b.x - BURNDOWN_LINE_GAP &&
          Math.min(v.y, line[i - 1].y) <= b.y + b.h + BURNDOWN_LINE_GAP &&
          Math.max(v.y, line[i - 1].y) >= b.y - BURNDOWN_LINE_GAP,
      );
    // At most the K largest moves compete for a step label, so the chart reads
    // like F18 §3's few-labels drawing: one per 60 CSS px of plot width, never
    // more than 8 (the 1280 × 800 desktop band), never fewer than 1.
    const BURNDOWN_STEP_LABEL_MAX = 8;
    const BURNDOWN_STEP_LABEL_SPAN = 60;
    const stepLabelBudget = (plotWidth) =>
      Math.max(1, Math.min(BURNDOWN_STEP_LABEL_MAX, Math.floor(plotWidth / BURNDOWN_STEP_LABEL_SPAN)));
    // Greedy word wrap to a CSS-px width, measured on the drawing context.
    const wrapWords = (text, maxW, measure) => {
      const lines = [];
      for (const word of text.split(" ")) {
        const last = lines.length > 0 ? lines[lines.length - 1] : null;
        if (last !== null && measure(`${last} ${word}`) <= maxW) lines[lines.length - 1] = `${last} ${word}`;
        else lines.push(word);
      }
      return lines;
    };

    const burndownOptions = (UPlot, bd, fc, now, size, describe) => {
      const dated = forecastDated(fc);
      const remaining = burndownRemaining(bd, fc);
      const px = window.devicePixelRatio || 1;
      const mono = cssToken("--mono") || "monospace";
      const axis = {
        stroke: () => cssToken("--ink-faint"),
        grid: { stroke: () => cssToken("--line"), width: 1 },
        ticks: { stroke: () => cssToken("--line"), width: 1 },
        font: `9px ${mono}`,
      };
      // Every step that moved the line, named by its CR and what moved it.
      const shipped = forecastShipped(fc);
      const added = addedSteps(bd, fc);
      const steps = chartPoints(bd, fc)
        .filter((p) => p.event !== "start" && p.delta !== 0)
        .map((p) => ({
          p,
          text: `${p.delta > 0 ? "+" : "−"}${fmtPoints(Math.abs(p.delta))} · ${p.cr} ${p.event}`,
        }));
      // The axis places and names its days in the board's zone, UTC when it
      // sets none, never the browser's.
      const zone = boardZone() ?? "UTC";
      return {
        width: size.width,
        height: size.height,
        legend: { show: false },
        cursor: { show: false },
        select: { show: false },
        tzDate: (ts) => UPlot.tzDate(new Date(ts * 1000), zone),
        scales: {
          x: {
            time: true,
            // A little air either side, so the first step and the target are
            // never drawn on the frame.
            range: (_u, min, max) => {
              const hi = Math.max(max, min + 86400);
              const pad = Math.max((hi - min) * 0.04, 3600);
              return [min - pad, hi + pad];
            },
          },
          y: { range: (_u, _min, max) => [0, Math.max(1, max) * 1.12] },
        },
        axes: [axis, { ...axis, label: "pts left", labelFont: `9px ${mono}`, labelSize: 14, size: 40 }],
        series: [
          {},
          {
            label: "remaining",
            stroke: () => cssToken("--ember"),
            width: 2.2,
            paths: UPlot.paths.stepped({ align: 1 }),
            spanGaps: true,
            points: { show: false },
          },
          {
            label: "ideal",
            stroke: () => cssToken("--ink-faint"),
            width: 1.2,
            dash: [5, 4],
            spanGaps: true,
            points: { show: false },
          },
          {
            label: "P50",
            stroke: () => cssToken("--pass"),
            width: 1.2,
            dash: [4, 3],
            spanGaps: true,
            points: { show: false },
          },
          {
            label: "P80",
            stroke: () => cssToken("--heat"),
            width: 1.2,
            dash: [4, 3],
            spanGaps: true,
            points: { show: false },
          },
        ],
        // The P50/P80 band: the area between the two projections.
        bands: dated ? [{ series: [4, 3], fill: () => withAlpha(cssToken("--pass"), 0.16) }] : [],
        hooks: {
          draw: [
            (u) => {
              const ctx = u.ctx;
              const top = u.bbox.top;
              const bottom = u.bbox.top + u.bbox.height;
              // The plot box in CSS px local to the canvas, and the whole-pixel
              // box every label is held inside.
              const plotCss = {
                left: u.bbox.left / px,
                top: top / px,
                right: (u.bbox.left + u.bbox.width) / px,
                bottom: bottom / px,
              };
              const plot = {
                l: Math.ceil(plotCss.left),
                t: Math.ceil(plotCss.top),
                r: Math.floor(plotCss.right),
                b: Math.floor(plotCss.bottom),
              };
              const at = (ms, value) => ({
                x: u.valToPos(ms / 1000, "x", true) / px,
                y: u.valToPos(value, "y", true) / px,
              });
              const h = BURNDOWN_LABEL_H;
              ctx.save();
              // Each step up of scope added after the start, drawn over the line
              // thicker, in the heat colour.
              const addedLines = added.map((step) => step.map((v) => at(v.ts, v.remaining)));
              ctx.strokeStyle = cssToken("--heat");
              ctx.lineWidth = 4 * px;
              ctx.setLineDash([]);
              for (const [from, to] of addedLines) {
                ctx.beginPath();
                ctx.moveTo(from.x * px, from.y * px);
                ctx.lineTo(to.x * px, to.y * px);
                ctx.stroke();
              }
              ctx.font = `${Math.round(9 * px)}px ${mono}`;
              // uPlot leaves the axes' alignment on the context; labels read
              // left, from the top of their box.
              ctx.textAlign = "left";
              ctx.textBaseline = "top";
              const measure = (text) => Math.ceil(ctx.measureText(text).width / px);
              const placed = [];
              const items = [];
              // Today, the projection and the target are placed first and always
              // drawn; `prefs` gives their preferred spots for a box `w` wide.
              const always = (kind, text, color, prefs, w = measure(text), boxH = h) => {
                const box = placeAlways(placed, plot, w, boxH, prefs(w));
                placed.push(box);
                const item = { kind, text, color, box };
                items.push(item);
                return item;
              };
              // The declared target, a vertical rule at the end of
              // its day in the board's zone. Its date is printed only beside a
              // dated forecast.
              const targetX = typeof bd.target === "number" ? u.valToPos(targetEndMs(bd) / 1000, "x", true) : null;
              if (targetX !== null) {
                ctx.strokeStyle = cssToken("--heat");
                ctx.lineWidth = px;
                ctx.setLineDash([2 * px, 3 * px]);
                ctx.beginPath();
                ctx.moveTo(targetX, top);
                ctx.lineTo(targetX, bottom);
                ctx.stroke();
                ctx.setLineDash([]);
              }
              // A shipped release's line ends at its ship date: it draws no
              // today marker and no forecast, only its target.
              if (!shipped) {
                // Today, on the actual line.
                const today = at(now, remaining);
                ctx.fillStyle = cssToken("--ember");
                ctx.beginPath();
                ctx.arc(today.x * px, today.y * px, 3 * px, 0, 2 * Math.PI);
                ctx.fill();
                always("today", `\u2190 today \u00b7 ${fmtPoints(remaining)} pts`, cssToken("--ink"), (w) => [
                  { x: today.x + 5, y: today.y - 6 - h },
                  { x: today.x - 5 - w, y: today.y - 6 - h },
                ]);
                if (dated) {
                  const p50 = at(fc.p50Ts, 0);
                  const p80 = at(fc.p80Ts, 0);
                  always("p50", `P50 ${shortDay(fc.p50Ts)}`, cssToken("--pass"), (w) => [
                    { x: p50.x - 3 - w, y: plot.b - 4 - h },
                  ]);
                  always("p80", `P80 ${shortDay(fc.p80Ts)}`, cssToken("--heat"), (w) => [
                    { x: p80.x + 3, y: plot.b - 4 - 2 * h },
                  ]);
                } else {
                  // A refused forecast draws no traces: the plot states why, in
                  // the forecast card's own words, boxed where the traces would be.
                  const pad = 6;
                  const lineH = 13;
                  const text = forecastRefusalLong(fc, bd);
                  const lines = wrapWords(text, Math.max(40, Math.min(300, plot.r - plot.l - 2 * pad - 8)), measure);
                  const w = Math.max(...lines.map(measure)) + 2 * pad;
                  const boxH = lines.length * lineH + 2 * pad - (lineH - h);
                  const note = always(
                    "refusal",
                    text,
                    cssToken("--ink-faint"),
                    () => [
                      { x: today.x + 12, y: today.y - boxH / 2 },
                      { x: today.x - 12 - w, y: today.y - boxH / 2 },
                    ],
                    w,
                    boxH,
                  );
                  note.lines = lines;
                  note.pad = pad;
                  note.lineH = lineH;
                }
              }
              if (targetX !== null) {
                const x = targetX / px;
                always("target", dated ? `target ${shortCalendarDay(bd.target * 1000)}` : "target", cssToken("--heat"), (w) => [
                  { x: x + 4, y: plot.t + 2 },
                  { x: x - 4 - w, y: plot.t + 2 },
                ]);
              }
              // The `+ N more` note's spot is held before any step is placed, so
              // the steps left unlabelled are always counted inside the plot.
              let moreSlot = null;
              if (steps.length > 0) {
                const w = measure(`+ ${steps.length} more`);
                const spots = [];
                for (let y = plot.t + 4; y + h <= plot.b; y += h) spots.push({ x: plot.l + 4, y });
                for (let y = plot.t + 4; y + h <= plot.b; y += h) spots.push({ x: plot.r - 4 - w, y });
                moreSlot =
                  placeIfFree(placed, plot, w, h, spots) ?? placeAlways(placed, plot, w, h, [{ x: plot.l + 4, y: plot.t + 4 }]);
                placed.push(moreSlot);
              }
              // Steps, largest move first, each only where its box fits inside the
              // plot clear of every box already placed and of the actual line:
              // right of its point, else below-left (under the falling line),
              // else left. Only the K largest moves compete; the rest are counted.
              const actualLine = steppedVertices(u, 1, px);
              const budget = stepLabelBudget(plot.r - plot.l);
              const offLine = (b) => !boxCrossesLine(b, actualLine);
              const boxes = new Map();
              const points = new Map(steps.map((s) => [s, at(s.p.ts, s.p.remaining)]));
              const largestFirst = steps.slice().sort((a, b) => Math.abs(b.p.delta) - Math.abs(a.p.delta));
              largestFirst.forEach((s, rank) => {
                const point = points.get(s);
                const w = measure(s.text);
                const box =
                  rank < budget
                    ? placeIfFree(
                        placed,
                        plot,
                        w,
                        h,
                        [
                          { x: point.x + 3, y: point.y - 4 - h },
                          { x: point.x - 3 - w, y: point.y + 4 },
                          { x: point.x - 3 - w, y: point.y - 4 - h },
                        ],
                        offLine,
                      )
                    : null;
                if (box !== null) placed.push(box);
                boxes.set(s, box);
              });
              let unlabelled = 0;
              for (const s of steps) {
                const box = boxes.get(s);
                if (box === null) unlabelled += 1;
                items.push({
                  kind: "step",
                  text: s.text,
                  color: s.p.delta < 0 ? cssToken("--pass") : cssToken("--heat"),
                  box,
                  point: points.get(s),
                });
              }
              if (moreSlot !== null && unlabelled > 0) {
                const text = `+ ${unlabelled} more`;
                items.push({ kind: "more", text, color: cssToken("--ink-faint"), box: { ...moreSlot, w: measure(text) } });
              }
              for (const item of items) {
                const box = item.box;
                if (box === null) continue;
                if (item.kind === "refusal") {
                  ctx.fillStyle = "rgba(148, 163, 184, 0.08)";
                  ctx.strokeStyle = cssToken("--line");
                  ctx.lineWidth = px;
                  ctx.beginPath();
                  ctx.rect(box.x * px, box.y * px, box.w * px, box.h * px);
                  ctx.fill();
                  ctx.stroke();
                  ctx.fillStyle = item.color;
                  item.lines.forEach((line, i) => {
                    ctx.fillText(line, (box.x + item.pad) * px, (box.y + item.pad + i * item.lineH + 1) * px);
                  });
                  continue;
                }
                ctx.fillStyle = item.color;
                ctx.fillText(item.text, box.x * px, (box.y + 1) * px);
              }
              ctx.restore();
              if (typeof describe === "function") {
                // What uPlot drew this time for each forecast trace and the band.
                const p50Line = traceVertices(u, 3, px);
                const p80Line = traceVertices(u, 4, px);
                const band = u.bands.length > 0 && p50Line !== null && p80Line !== null;
                describe(u, plotCss, items, actualLine, {
                  p50Line,
                  p80Line,
                  band,
                  idealLine: idealVertices(u, px),
                  addedLines,
                });
              }
            },
          ],
        },
      };
    };

    // One live chart: a redraw retires the previous instance (its listeners
    // and its resize observer with it) before drawing the next. The draw waits
    // for its host to be in the DOM; a host that never lands is dropped. The
    // chart takes its host's content box, and follows it: one ResizeObserver,
    // tied to the live chart, resizes the plot in place (uPlot's `setSize`)
    // when the host resizes, and retires the chart once the host leaves the
    // DOM (the pane closed or the route changed).
    let burndownPlot = null;
    let burndownObserver = null;
    const retireBurndown = () => {
      if (burndownObserver !== null) burndownObserver.disconnect();
      burndownObserver = null;
      if (burndownPlot !== null) burndownPlot.destroy();
      burndownPlot = null;
    };
    const burndownHostSize = (host) => ({
      width: Math.max(1, Math.floor(host.clientWidth)),
      height: Math.max(1, Math.floor(host.clientHeight)),
    });
    // The chart's DOM description, rebuilt on every draw: the host carries the
    // forecast's state, the plot box, the actual line's drawn vertices, the
    // ideal line's and each forecast trace's (only when drawn), each step up of
    // scope added after the start (`data-added-steps`, `;` between steps) and
    // whether the band was drawn; one list beside the canvas names every
    // label the draw decided about (kind, full text, drawn or not, its box).
    // Each step is also an invisible, focusable target over its point; resting
    // the pointer on one, or focusing it, shows its full label in ONE reused
    // tooltip. Listeners sit on the list, never on its items.
    const burndownDescriber = (chart) => {
      let layer = null;
      let tip = null;
      const showTip = (target) => {
        tip.textContent = target.getAttribute("data-label-text");
        tip.hidden = false;
        const room = layer.clientWidth - tip.offsetWidth - 2;
        const above = target.offsetTop - tip.offsetHeight - 2;
        tip.style.left = `${Math.max(0, Math.min(target.offsetLeft + 14, room))}px`;
        tip.style.top = `${above >= 0 ? above : target.offsetTop + 14}px`;
      };
      const stepOf = (e) => (e.target instanceof Element ? e.target.closest('[data-label-kind="step"]') : null);
      const enter = (e) => {
        const target = stepOf(e);
        if (target !== null) showTip(target);
      };
      const leave = (e) => {
        if (stepOf(e) !== null) tip.hidden = true;
      };
      return (u, plot, items, actualLine, drawn) => {
        const line = (vertices) =>
          vertices.map((v) => `${Math.round(v.x * 100) / 100},${Math.round(v.y * 100) / 100}`).join(" ");
        chart.setAttribute("data-plot-left", String(plot.left));
        chart.setAttribute("data-plot-top", String(plot.top));
        chart.setAttribute("data-plot-right", String(plot.right));
        chart.setAttribute("data-plot-bottom", String(plot.bottom));
        chart.setAttribute("data-actual-line", line(actualLine));
        chart.setAttribute("data-added-steps", drawn.addedLines.map(line).join(";"));
        for (const [name, vertices] of [
          ["data-p50-line", drawn.p50Line],
          ["data-p80-line", drawn.p80Line],
          ["data-ideal-line", drawn.idealLine],
        ]) {
          if (vertices === null) chart.removeAttribute(name);
          else chart.setAttribute(name, line(vertices));
        }
        chart.setAttribute("data-burndown-band", drawn.band ? "shown" : "hidden");
        if (layer === null) {
          layer = div({ "data-testid": "burndown-chart-labels", class: "app-burndown-labels" });
          tip = div({ "data-testid": "burndown-chart-tooltip", class: "app-burndown-tooltip", hidden: true });
          layer.addEventListener("mouseover", enter);
          layer.addEventListener("mouseout", leave);
          layer.addEventListener("focusin", enter);
          layer.addEventListener("focusout", leave);
          // A sibling of the canvas, so its boxes share the canvas's corner.
          u.over.parentNode.append(layer, tip);
        }
        tip.hidden = true;
        layer.replaceChildren(
          ...items.map((item) => {
            const drawn = item.box !== null;
            const step = item.kind === "step";
            const el = span({
              class: step ? "app-burndown-target" : "app-burndown-label",
              "data-label-kind": item.kind,
              "data-label-text": item.text,
              "data-label-drawn": String(drawn),
            });
            if (drawn) {
              el.setAttribute("data-label-x", String(item.box.x));
              el.setAttribute("data-label-y", String(item.box.y));
              el.setAttribute("data-label-w", String(item.box.w));
              el.setAttribute("data-label-h", String(item.box.h));
            }
            if (step) {
              el.tabIndex = 0;
              el.setAttribute("aria-label", item.text);
              el.style.left = `${item.point.x}px`;
              el.style.top = `${item.point.y}px`;
            }
            return el;
          }),
        );
      };
    };
    const drawBurndown = (chart, host, bd, fc) => {
      const attempt = (tries) => {
        loadUplot()
          .then((UPlot) => {
            if (!host.isConnected) {
              if (tries < 20) setTimeout(() => attempt(tries + 1), 16);
              return;
            }
            retireBurndown();
            const now = Date.now();
            const plot = new UPlot(
              burndownOptions(UPlot, bd, fc, now, burndownHostSize(host), burndownDescriber(chart)),
              burndownData(bd, fc, now),
              host,
            );
            burndownPlot = plot;
            if (typeof ResizeObserver === "function") {
              burndownObserver = new ResizeObserver(() => {
                if (burndownPlot !== plot) return;
                if (!host.isConnected) {
                  retireBurndown();
                  return;
                }
                const size = burndownHostSize(host);
                if (size.width !== plot.width || size.height !== plot.height) plot.setSize(size);
              });
              burndownObserver.observe(host);
            }
          })
          .catch((err) => {
            if (host.isConnected) {
              host.setAttribute("data-chart-state", "unavailable");
              host.textContent = `chart unavailable — ${err.message}`;
            }
          });
      };
      attempt(0);
    };

    const burndownCaption = (bd, fc) => {
      if (releaseNotStarted(bd)) {
        return `Not started: ${fmtPoints(bd.committedPoints)} pts planned. The line starts when the release's first cycle begins.`;
      }
      const ideal =
        Array.isArray(bd.ideal) && bd.ideal.length > 0
          ? `Dashed grey: the ideal line from the ${fmtPoints(bd.committedPoints)} pts planned when the first cycle began to 0 on the target. `
          : "No target is declared, so there is no ideal line. ";
      const actual =
        "Orange: points actually remaining; it drops when a CR merges, and a thicker amber step up is scope " +
        "added after work began. Every step carries its event label.";
      let band = "";
      if (forecastDated(fc)) {
        band = ` From today, the band projects the remaining points forward by sampling the project's last ${forecastDays(fc)} (P50 green, P80 amber).`;
      } else if (forecastShipped(fc)) {
        band = ` The line ends where the release shipped: ${shippedText(bd, fc)}.`;
      }
      return ideal + actual + band;
    };

    // The points the draws work through: those left in the releases ahead
    // first, when there are any, then the release's own.
    const forecastWorkText = (fc) => {
      const own = `${fmtPoints(fc.remainingPoints)} pts left`;
      const ahead = Array.isArray(fc.releasesAhead) ? fc.releasesAhead : [];
      if (ahead.length === 0 || typeof fc.pointsAhead !== "number") return `the ${own}`;
      return `the ${fmtPoints(fc.pointsAhead)} pts left in ${ahead.join(", ")} ahead, then its own ${own}`;
    };

    const AnalyticsForecast = (bd, fc) => {
      const dated = forecastDated(fc);
      return div(
        { "data-testid": "analytics-forecast", class: "app-card app-analytics-forecast" },
        div({ class: "app-card-name" }, `Forecast · ${bd.release}`),
        dated
          ? div(
              { class: "app-card-meta" },
              "P50 ",
              b(isoDay(fc.p50Ts)),
              " · P80 ",
              b(isoDay(fc.p80Ts)),
              typeof bd.target === "number" ? ` · target ${calendarDay(bd.target * 1000)}` : "",
              typeof fc.scheduleHealth === "string"
                ? [" → ", b({ class: `app-analytics-health ${fc.scheduleHealth}` }, fc.scheduleHealth)]
                : "",
            )
          : div({ class: "app-card-meta" }, forecastShipped(fc) ? shippedText(bd, fc) : forecastRefusalLong(fc, bd)),
        dated
          ? div(
              { class: "app-card-meta" },
              `1,000 draws of the project's last ${forecastDays(fc)} against ${forecastWorkText(fc)}`,
            )
          : null,
      );
    };

    const AnalyticsBody = () => {
      const held = releaseAnalytics.val;
      if (held === null || held.projectKey !== state.route.projectKey) {
        return div({ class: "app-empty" }, "loading the release burndown…");
      }
      if (held.burndown === null) {
        return div({ class: "app-empty" }, `No burndown for ${held.release}: no CR was ever planned into it.`);
      }
      const bd = held.burndown;
      const fc = held.forecast;
      const host = div({ class: "app-burndown-canvas" });
      const dated = forecastDated(fc);
      const shipped = forecastShipped(fc);
      // A shipped release has no forecast band: its chart names how it shipped,
      // in the same line the caption and the forecast card read.
      const chart = div(
        {
          "data-testid": "burndown-chart",
          "data-burndown-forecast": shipped ? "shipped" : dated ? "dated" : "refused",
          "data-burndown-band": "hidden",
          class: "app-burndown-chart",
          role: "img",
          "aria-label": `${bd.release} SCRUM burndown: story points remaining, the ideal line, the actual line with each step's event, ${shipped ? shippedText(bd, fc) : "and the forecast band"}`,
        },
        host,
      );
      drawBurndown(chart, host, bd, fc);
      return div(
        { class: "app-analytics-body" },
        chart,
        div({ class: "app-card-meta app-burndown-caption" }, burndownCaption(bd, fc)),
        AnalyticsForecast(bd, fc),
      );
    };

    // F14¾ — the pane: `← roadmap` (closeDetail, like Escape and Back) above
    // its own scroller; velocity is NOT repeated here (it is the Project
    // band's). The detail-column shape is the run detail's, so on the phone
    // band it fills the viewport exactly as a drill-in does.
    const AnalyticsPane = () =>
      div(
        { "data-testid": "analytics-pane", class: "app-drillin app-inpane app-detail-col" },
        div(
          { class: "app-drillin-head app-top" },
          button({ class: "app-chip", onclick: () => closeDetail() }, "← roadmap"),
          span({ class: "app-rail-title" }, () => {
            if (state.route.indices === true) return "indices · counted from the records";
            const held = releaseAnalytics.val;
            return held === null
              ? "burndown · story points remaining"
              : `${held.release} burndown · story points remaining`;
          }),
          () => (isPhoneBand() ? VerifiedRunsChip() : null) ?? span({ "aria-hidden": "true" }),
        ),
        AnalyticsTabs(),
        div(
          { class: greyed("app-center") },
          // The shown tab's panel is the pane's own scroller.
          div(
            {
              "data-testid": "pane-scroll",
              class: "app-pane-content",
              role: "tabpanel",
              id: () => analyticsPanelId(analyticsTabShown()),
              "aria-labelledby": () => analyticsTabId(analyticsTabShown()),
            },
            () => (state.route.indices === true ? IndicesTab() : AnalyticsBody()),
          ),
        ),
      );

    // F33 — the pane's two tabs: Burndown at /p/<key>/roadmap/analytics, and
    // Indices at …/analytics/indices, so either can be reloaded or shared.
    const ANALYTICS_TABS = [
      { name: "burndown", label: "Burndown", suffix: "/roadmap/analytics" },
      { name: "indices", label: "Indices", suffix: "/roadmap/analytics/indices" },
    ];
    const analyticsTabShown = () => ANALYTICS_TABS[state.route.indices === true ? 1 : 0];
    const analyticsTabId = (tab) => `analytics-tab-${tab.name}`;
    const analyticsPanelId = (tab) => `analytics-panel-${tab.name}`;

    // As the ARIA tabs pattern has it: the shown tab is the one in the tab
    // order; ArrowRight and ArrowLeft move the focus to the next and the
    // previous tab, wrapping, Home and End to the first and the last, and
    // Enter or Space shows the focused tab. The tabs are drawn once, their
    // state bound, so a tab keeps the focus while its panel is shown.
    const moveAnalyticsTabFocus = (event, index) => {
      const steps = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: ANALYTICS_TABS.length - 1 };
      if (!(event.key in steps)) return;
      event.preventDefault();
      const next = ANALYTICS_TABS[(steps[event.key] + ANALYTICS_TABS.length) % ANALYTICS_TABS.length];
      document.getElementById(analyticsTabId(next))?.focus();
    };

    const AnalyticsTabs = () =>
      div(
        { "data-testid": "analytics-tabs", role: "tablist", class: "app-analytics-tabs" },
        ANALYTICS_TABS.map((tab, index) => {
          const on = () => analyticsTabShown() === tab;
          return button(
            {
              "data-testid": "analytics-tab",
              "data-tab": tab.name,
              id: analyticsTabId(tab),
              role: "tab",
              "aria-selected": () => String(on()),
              "aria-controls": analyticsPanelId(tab),
              tabindex: () => (on() ? "0" : "-1"),
              class: () => (on() ? "app-chip on" : "app-chip"),
              onclick: () => {
                if (!on()) navigate(workspacePath(tab.suffix));
              },
              onkeydown: (event) => moveAnalyticsTabFocus(event, index),
            },
            tab.label,
          );
        }),
      );

    // ── F33 — the Indices tab: plain figures from the records, no targets ──
    // Each index says how many of the scope's CRs it rests on; a figure the
    // read left out reads unknown, never 0; the kinds of cost stay apart, said
    // by the same rule as the agent's card and its cycle; entries are in the
    // board's order or by name, never best first; reported names are text.

    const fmtCount = (n) => String(Math.round(n * 100) / 100);
    const isFigure = (n) => typeof n === "number" && Number.isFinite(n);
    const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

    // A count agrees with its noun: 1 CR, 2 CRs.
    const noun = L.noun;

    const IndexFigure = (name, value, fmt = fmtCount) =>
      span(
        {
          "data-testid": "indices-figure",
          "data-figure": name,
          class: isFigure(value) ? "app-figure" : "app-figure app-indices-unknown",
        },
        isFigure(value) ? fmt(value) : UNKNOWN,
      );

    // The figure an index leads with, large, its words beneath it.
    const headline = (...parts) => div({ class: "app-indices-headline" }, ...parts);
    // A known figure with its unit; an unknown one alone, and quiet.
    const unitOf = (value, unit) => (isFigure(value) ? ` ${unit}` : "");
    // What a figure reads against: the CRs it rests on.
    const against = (figure, base, word) =>
      isFigure(base) ? [figure, " / ", span({ class: "app-figure" }, fmtCount(base)), ` ${word}`] : [figure, ` ${word}`];

    const IndexCosts = (name, costs) => {
      const known = (Array.isArray(costs) ? costs : []).filter((c) => c !== null && typeof c === "object" && isFigure(c.usd));
      return span(
        {
          "data-testid": "indices-figure",
          "data-figure": name,
          class: known.length === 0 ? "app-indices-costs app-indices-unknown" : "app-indices-costs",
        },
        known.length === 0
          ? UNKNOWN
          : known.flatMap((c, i) => [
              i > 0 ? " · " : "",
              span(
                {
                  "data-testid": "indices-cost",
                  "data-cost-source": c.source,
                  "data-notional": costBilling(c),
                  title: costTitle(c),
                },
                span({ class: "app-figure" }, fmtUsd(c.usd)),
                costWords(c),
              ),
            ]),
      );
    };

    const IndexRestsOn = (idx) =>
      div(
        { "data-testid": "indices-rests-on", class: "app-card-meta" },
        isFigure(idx?.restsOn) && isFigure(idx?.of)
          ? `rests on ${idx.restsOn} of ${idx.of} ${noun(idx.of, "CR")}`
          : `rests on ${UNKNOWN} CRs`,
      );

    const IndexRow = (key, attrs, ...figures) =>
      div(
        { "data-testid": "indices-row", class: "app-indices-row", ...attrs },
        span({ "data-testid": "indices-row-key", class: "app-indices-key" }, key),
        span({ class: "app-indices-row-figures" }, ...figures),
      );

    const IndexCard = (name, title, idx, ...body) =>
      div(
        { "data-testid": "indices-index", "data-index": name, class: "app-card app-indices-card" },
        div({ class: "app-card-name" }, title),
        ...body,
        IndexRestsOn(idx),
      );

    const meta = (...parts) => div({ class: "app-card-meta" }, ...parts);

    // How many of the sessions a cost per AC is summed over are unpriced;
    // nothing where none is.
    const IndexUnpriced = (n) =>
      isFigure(n) && n > 0
        ? span({ "data-testid": "indices-unpriced", class: "app-indices-unpriced" }, ` · ${fmtCount(n)} ${noun(n, "session")} unpriced`)
        : "";

    // No session under the cost per AC, a part's or a group's: none, not unknown.
    // `unpriced` counts the unpriced sessions under the cost per AC.
    const isNonePerAc = (tokensPerAc, costsPerAc, unpriced) =>
      tokensPerAc === 0 && Array.isArray(costsPerAc) && costsPerAc.length === 0 && unpriced === 0;
    const NonePerAc = () => span({ class: "app-indices-none" }, "none");

    const SPEND_PARTS = [
      { part: "build", label: "build" },
      { part: "check", label: "check (VERIFY)" },
      { part: "rework", label: "rework (FIX)" },
      { part: "outside", label: "outside any cycle" },
    ];

    const IndicesCards = (read) => {
      const ix = read.indices;
      const acs = ix.acsDelivered ?? {};
      const fpy = ix.firstPassYield ?? {};
      const repair = ix.repairRate ?? {};
      const spend = ix.spendPerAcceptedAc ?? {};
      const events = ix.eventsPerCr ?? {};
      const sizing = ix.pointsAgainstAcs ?? {};
      const goals = ix.workByGoal ?? {};
      const types = Object.keys(events.byType ?? {}).sort(byName);
      const goalNames = Object.keys(goals.byGoal ?? {}).sort(byName);
      return div(
        { class: "app-indices-cards" },
        IndexCard(
          "acsDelivered",
          "ACs delivered",
          acs,
          headline(IndexFigure("met", acs.met), unitOf(acs.met, noun(acs.met, "AC"))),
          meta("met by the merged CRs, of ", IndexFigure("approved", acs.approved), " approved"),
        ),
        IndexCard(
          "firstPassYield",
          "First-pass yield",
          fpy,
          headline(
            isFigure(fpy.firstPass)
              ? against(IndexFigure("firstPass", fpy.firstPass), fpy.restsOn, "first pass")
              : IndexFigure("firstPass", fpy.firstPass),
          ),
          meta("merged CRs that needed no fix cycle and no late spec edit"),
        ),
        IndexCard(
          "repairRate",
          "Repair rate",
          repair,
          headline(
            isFigure(repair.repaired) && isFigure(repair.restsOn)
              ? [IndexFigure("repaired", repair.repaired), " of ", span({ class: "app-figure" }, fmtCount(repair.restsOn))]
              : IndexFigure("repaired", repair.repaired),
          ),
          meta(
            isFigure(repair.restsOn) ? `${noun(repair.restsOn, "CR")} that another CR says it corrects` : "CRs that another CR says it corrects",
          ),
        ),
        IndexCard(
          "spendPerAcceptedAc",
          "Spend per accepted AC",
          spend,
          headline(IndexFigure("tokensPerAc", spend.tokensPerAc, fmtTokens), unitOf(spend.tokensPerAc, "tok / AC")),
          meta(
            IndexCosts("costsPerAc", spend.costsPerAc),
            " per accepted AC, over ",
            IndexFigure("acceptedAcs", spend.acceptedAcs),
            ` accepted ${noun(spend.acceptedAcs, "AC")}`,
            IndexUnpriced(spend.unpriced),
          ),
          meta(IndexCosts("costsPerPoint", spend.costsPerPoint), " per point"),
          SPEND_PARTS.map(({ part, label }) => {
            const p = spend.parts?.[part] ?? {};
            const none = isNonePerAc(p.tokensPerAc, p.costsPerAc, p.unpriced);
            return div(
              {
                "data-testid": "indices-part",
                "data-part": part,
                ...(none ? { "data-part-state": "none" } : {}),
                class: "app-card-meta app-indices-part",
              },
              span({ class: "app-indices-key" }, label),
              " ",
              none
                ? NonePerAc()
                : [
                    IndexFigure("tokensPerAc", p.tokensPerAc, fmtTokens),
                    " tokens and ",
                    IndexCosts("costsPerAc", p.costsPerAc),
                    " per AC",
                    IndexUnpriced(p.unpriced),
                  ],
            );
          }),
        ),
        IndexCard(
          "eventsPerCr",
          "Events per CR",
          events,
          meta("The orchestrator's events, by the type they were reported with"),
          events.byType === null || typeof events.byType !== "object"
            ? meta(IndexFigure("count", events.byType), " events: there is no CR to count them over")
            : types.length === 0
            ? meta("no event reported")
            : types.map((t) =>
                IndexRow(
                  t,
                  {},
                  IndexFigure("count", events.byType[t]),
                  ` ${noun(events.byType[t], "event")} · `,
                  IndexFigure("perCr", events.perCr?.[t]),
                  " per CR",
                ),
              ),
        ),
        IndexCard(
          "pointsAgainstAcs",
          "Points against ACs",
          sizing,
          (Array.isArray(sizing.rows) ? sizing.rows : []).map((r) =>
            IndexRow(
              r.cr,
              {},
              IndexFigure("points", r.points),
              ` ${noun(r.points, "point")} · `,
              IndexFigure("acs", r.acs),
              ` ${noun(r.acs, "AC")}`,
            ),
          ),
        ),
        IndexCard(
          "workByGoal",
          "Work by goal",
          goals,
          goalNames.map((g) =>
            IndexRow(
              GoalButton(g, `indices|${g}`, () => {
                const release = indicesScopeRelease(indicesScopeShown()) ?? null;
                return L.goalCard(g, goalsRead.val, goalCardEntriesOf(release), release);
              }),
              {},
              IndexFigure("count", goals.byGoal[g]),
              ` ${noun(goals.byGoal[g], "CR")}`,
            ),
          ),
          IndexRow(
            "no goal declared",
            { "data-no-goal": "true" },
            IndexFigure("count", goals.noGoal),
            ` ${noun(goals.noGoal, "CR")}`,
          ),
        ),
      );
    };

    const GROUPINGS = ["role", "harness", "provider", "model"];

    const chooseIndicesGrouping = (by) => {
      if (indicesBy.val === by) return;
      indicesBy.val = by;
      void refetchIndices();
    };

    const IndicesGroups = (read) => {
      const rows = Array.isArray(read.groups) ? read.groups : [];
      const head = (text) => span({ class: "app-indices-head" }, text);
      return div(
        { "data-testid": "indices-groups", class: "app-indices-groups" },
        div(
          { class: "app-indices-group app-indices-group-head" },
          head(indicesBy.val),
          head("sessions"),
          head("tokens"),
          head("tokens per AC"),
          head("cost per AC"),
        ),
        rows.length === 0
          ? meta("no session in this scope")
          : rows.map((g) => {
              const none = isNonePerAc(g.tokensPerAc, g.costsPerAc, g.perAcUnpriced);
              return div(
                {
                  "data-testid": "indices-row",
                  ...(none ? { "data-group-state": "none" } : {}),
                  class: "app-indices-group",
                },
                span({ "data-testid": "indices-row-key", class: "app-indices-key" }, g.key ?? UNKNOWN),
                IndexFigure("sessions", g.sessions),
                IndexFigure("tokens", g.tokens, fmtTokens),
                none ? NonePerAc() : IndexFigure("tokensPerAc", g.tokensPerAc, fmtTokens),
                none ? NonePerAc() : span({}, IndexCosts("costsPerAc", g.costsPerAc), IndexUnpriced(g.perAcUnpriced)),
              );
            }),
      );
    };

    const IndicesSpend = (held) =>
      div(
        { class: "app-indices-spend" },
        div(
          { class: "app-indices-chips" },
          span({ class: "app-card-meta" }, "spend by"),
          GROUPINGS.map((g) =>
            button(
              {
                "data-testid": "indices-grouping-chip",
                "data-grouping": g,
                "aria-pressed": String(indicesBy.val === g),
                class: indicesBy.val === g ? "app-chip on" : "app-chip",
                onclick: () => chooseIndicesGrouping(g),
              },
              g,
            ),
          ),
        ),
        held !== null && held.read !== undefined ? IndicesGroups(held.read) : "",
      );

    // The release a scope sits in: its own, its CR's, else the release in focus.
    const indicesScopeRelease = (scope) => {
      if (scope === null) return focusedReleaseLabel();
      if (scope.kind !== "cr") return scope.release;
      return Array.from(state.queue).find((r) => r.cr === scope.cr)?.release ?? focusedReleaseLabel();
    };

    // What each chip can choose: what the board holds. The CR chip offers the
    // CRs neither voided nor superseded, those whose number or title holds
    // `filter`, in either case.
    const indicesChoices = (kind, scope, filter = "") => {
      const queue = Array.from(state.queue);
      if (kind === "cr") {
        const wanted = filter.trim().toLowerCase();
        const seen = new Set();
        const choices = [];
        for (const r of queue) {
          if (seen.has(r.cr) || L.isDeadCr(r)) continue;
          seen.add(r.cr);
          const title = typeof r.title === "string" ? r.title : "";
          if (wanted !== "" && !`${r.cr}\n${title}`.toLowerCase().includes(wanted)) continue;
          choices.push({ kind, cr: r.cr, value: r.cr, label: r.cr, title });
        }
        return choices;
      }
      if (kind === "release") {
        const gates = L.releaseStripGates(Array.from(state.releases), Array.from(state.releaseProposals));
        const held = [...gates.map((g) => g.version), ...queue.map((r) => r.release)];
        return [...new Set(held.filter((v) => typeof v === "string" && v !== ""))].map((release) => ({
          kind,
          release,
          value: release,
          label: release,
        }));
      }
      const release = indicesScopeRelease(scope);
      const waves = queue.filter((r) => r.release === release && typeof r.wave === "string" && r.wave !== "");
      return [...new Set(waves.map((r) => r.wave))].map((wave) => ({ kind, release, wave, value: wave, label: `wave ${wave}` }));
    };

    const chooseIndicesScope = (choice) => {
      indicesPicker.val = null;
      const scope = scopeOfChoice(choice);
      const shown = indicesScopeShown();
      if (shown !== null && indicesQuery(shown, "") === indicesQuery(scope, "")) return;
      indicesScope.val = scope;
      void refetchIndices();
    };

    // The scope a chip's choice names.
    const scopeOfChoice = (choice) =>
      choice.kind === "cr"
        ? { kind: "cr", cr: choice.cr }
        : choice.kind === "wave"
          ? { kind: "wave", release: choice.release, wave: choice.wave }
          : { kind: "release", release: choice.release };

    const SCOPE_KINDS = [
      { kind: "cr", label: "CR", value: (s) => s.cr },
      { kind: "wave", label: "wave", value: (s) => s.wave },
      { kind: "release", label: "release", value: (s) => s.release },
    ];

    // The scope chips, shared by the Indices tab and the Timeline: `prefix`
    // names their test ids, `picker` holds the chip whose choices are open,
    // `shown` the scope on show, and `choose` takes a choice. The chips are
    // drawn once, their state bound, so a chip keeps the focus as it opens and
    // closes.
    const ScopeChips = ({ prefix, picker, shown, choose, look }) => {
      const id = (part) => `${prefix}-scope-${part}`;
      // Up and down the open chip's choices by keyboard: ArrowDown from the
      // filter reaches the first, ArrowUp from the first returns to the filter.
      const moveOptionFocus = (event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        const region = event.currentTarget.closest(".app-indices-options");
        if (region === null) return;
        const stops = Array.from(region.querySelectorAll(`[data-testid="${id("filter")}"], [data-testid="${id("option")}"]`));
        const at = stops.indexOf(event.currentTarget);
        const next = stops[at + (event.key === "ArrowDown" ? 1 : -1)];
        if (next === undefined) return;
        event.preventDefault();
        next.focus();
      };
      const Option = (choice) =>
        button(
          {
            "data-testid": id("option"),
            "data-scope-kind": choice.kind,
            "data-value": choice.value,
            ...(choice.kind === "wave" ? { "data-release": choice.release } : {}),
            class: "app-chip",
            onclick: () => {
              // A choice made by keyboard leaves the focus on its chip, which stays.
              if (document.activeElement?.closest?.(".app-indices-options")) {
                document.querySelector(`[data-testid="${id("chip")}"][data-scope-kind="${choice.kind}"]`)?.focus();
              }
              choose(choice);
            },
            onkeydown: moveOptionFocus,
          },
          choice.label,
          choice.title ? span({ class: "app-indices-option-title" }, ` ${choice.title}`) : "",
        );
      // The open CR chip: its filter, drawn once while the chip is open so the
      // typing keeps its focus, and the CRs it matches beneath it. Typing reads
      // nothing; only a choice does.
      const CrOptions = () => {
        const filter = van.state("");
        return div(
          { class: "app-indices-chips app-indices-options" },
          input({
            "data-testid": id("filter"),
            type: "search",
            class: "app-indices-filter",
            placeholder: "CR number or title",
            "aria-label": "Filter the CRs by number or title",
            autocomplete: "off",
            oninput: (e) => (filter.val = e.target.value),
            onkeydown: moveOptionFocus,
          }),
          () => {
            const choices = indicesChoices("cr", shown(), filter.val);
            return choices.length === 0
              ? span({ "data-testid": id("none"), class: "app-card-meta" }, "no live CR matches")
              : span({ class: "app-indices-chips" }, choices.map(Option));
          },
        );
      };
      // The Timeline's open list hangs from its own chip: its left edge at the
      // chip's, or as near as keeps it whole within the window.
      const hang = (list, kind) => {
        if (look !== "timeline") return list;
        queueMicrotask(() => {
          const chip = document.querySelector(`[data-testid="${id("chip")}"][data-scope-kind="${kind}"]`);
          const bar = list.offsetParent;
          if (!list.isConnected || chip === null || bar === null) return;
          const width = list.getBoundingClientRect().width;
          const left = Math.max(0, Math.min(chip.getBoundingClientRect().left, window.innerWidth - width));
          list.style.left = `${left - bar.getBoundingClientRect().left}px`;
        });
        return list;
      };
      return div(
        { class: "app-indices-scope" },
        div(
          { class: "app-indices-chips" },
          look === "timeline" ? "" : span({ class: "app-card-meta" }, "scope"),
          SCOPE_KINDS.map(({ kind, label, value }) => {
            const on = () => {
              const scope = shown();
              return scope !== null && scope.kind === kind;
            };
            // The Timeline's chips: the one picked reads its value and opens
            // with ▾; with a CR picked, the others read its wave and release.
            const timelineWords = () => {
              const scope = shown();
              if (on()) return `${kind === "cr" ? scope.cr : `${label} ${value(scope)}`} ▾`;
              if (scope !== null && scope.kind === "cr" && kind !== "cr") {
                const row = Array.from(state.queue).find((r) => r.cr === scope.cr);
                const held = row === undefined ? undefined : row[kind];
                if (typeof held === "string" && held !== "") return `${label} ${held}`;
              }
              return label;
            };
            return button(
              {
                "data-testid": id("chip"),
                "data-scope-kind": kind,
                "aria-pressed": () => String(on()),
                "aria-expanded": () => String(picker.val === kind),
                class: () => (on() ? "app-chip on" : "app-chip"),
                onclick: () => {
                  picker.val = picker.val === kind ? null : kind;
                },
              },
              () => (look === "timeline" ? timelineWords() : on() ? `${label} ${value(shown())}` : label),
            );
          }),
        ),
        () => {
          const open = picker.val;
          if (open === null) return span();
          return hang(open === "cr" ? CrOptions() : div({ class: "app-indices-chips app-indices-options" }, indicesChoices(open, shown()).map(Option)), open);
        },
      );
    };

    const IndicesScopeChips = () =>
      ScopeChips({ prefix: "indices", picker: indicesPicker, shown: indicesScopeShown, choose: chooseIndicesScope });

    const IndicesBody = () => {
      const key = indicesKey();
      const held = indicesHeld.val;
      const shown = held !== null && held.key === key ? held : null;
      let status = null;
      if (key === null) status = div({ class: "app-empty" }, "No release in focus: choose a CR, a wave or a release.");
      else if (shown === null) status = div({ class: "app-empty" }, "reading the indices…");
      else if (shown.error !== undefined) {
        status = div({ "data-testid": "indices-error", class: "app-empty" }, `The indices couldn't be read: ${shown.error}`);
      }
      return div(
        { class: "app-indices-body" },
        status ?? IndicesCards(shown.read),
        IndicesSpend(shown),
      );
    };

    const IndicesTab = () =>
      div(
        { "data-testid": "indices-pane", class: "app-indices" },
        IndicesScopeChips(),
        () => IndicesBody(),
      );

    // ── The Timeline tab (storyboard F45) ─────────────────────────────────────
    // Every agent's work along one timeline: a lane per role and per
    // orchestrator, each with its sessions, idle spells, runs, state changes,
    // events and messages, its spend rising against its caps, and its label
    // pinned at the left; across the lanes, the cycles and the merges. The view
    // is a stretch of time: it scrolls sideways without end, zooms from minutes
    // to 31 days, and the scope chips (the Indices tab's) fit it to a CR, a
    // wave or a release. It reads only while shown, each stretch once, and
    // draws only what the view shows.

    // What the Timeline holds of the project it was opened on: each scope's
    // extent by its query (null: no record; "reading"; {error}), every stretch
    // asked for with its status, and the records read, each once by its key.
    const freshTimeline = (projectKey) => ({
      projectKey,
      extents: new Map(),
      // How many reads of each scope's extent were asked for, by its query:
      // an answer that comes after a newer one was asked for is dropped.
      extentAsks: new Map(),
      asked: [],
      sessions: new Map(),
      runs: new Map(),
      states: new Map(),
      cycles: new Map(),
      merges: new Map(),
      events: new Map(),
      gates: new Map(),
      messages: new Map(),
      lanes: new Map(),
      reach: null,
      // The project's own time of silence after which the board takes a
      // session for lost, as the read gives it; null until one does.
      lostAfterMs: null,
      // Live: up to when the records are known, whether the view follows
      // now, whether a frame came while it didn't, and the newest stretch's
      // read, one at a time.
      knownUntil: null,
      following: false,
      missed: false,
      liveScheduled: false,
      liveReading: false,
      liveAgain: false,
      // What lies ahead of the newest read while the view follows now: no
      // record yet, until a frame says one came.
      ahead: null,
      // The mark the focus is on, by its key, however it took it; and the one
      // the arrows went to off the view, brought into sight once it is drawn.
      focusKey: null,
      focusReveal: null,
      // The links drawn, as marks of the keyboard's walk on their receivers' lanes.
      linkMarks: [],
      flagMarks: [],
    });
    let tl = freshTimeline(null);
    const tlView = van.state(null);
    const tlScope = van.state(null);
    const tlPicker = van.state(null);
    const tlNothing = van.state(false);
    const tlRev = van.state(0);
    // The orange line: put at a moment (by its handle, its keys, its row), of
    // the records it was put on; else under the pointer over the chart, the
    // moment to a whole second; else at now.
    const tlLinePut = van.state(null);
    const tlLineHover = van.state(null);
    // A hand on the line beside the pointer: the focus on its handle or in its row.
    const tlLineHeld = van.state(false);
    let tlLineDragging = false;
    // The lanes as the chart last drew them, top to bottom.
    let tlLanesDrawn = [];

    // The layers, each on its own switch: spend, runs and cycles on at first,
    // events off; then the links, agent links off and other projects on. The
    // choice is kept on this browser, for every project; a storage that can't
    // be read or holds no choice gives the first one, and a kept choice that
    // names a layer not reads it as at first.
    const TL_LAYERS = ["spend", "runs", "cycles", "events", "agent links", "other projects"];
    const TL_LAYERS_FIRST = { spend: true, runs: true, cycles: true, events: false, "agent links": false, "other projects": true };
    // The two switches of the links, offered only while no CR on show is one shape.
    const TL_LINK_LAYERS = new Set(["agent links", "other projects"]);
    const TL_LAYERS_KEY = "crucible.timeline.layers";
    const tlLayersKept = () => {
      let kept = null;
      try {
        kept = window.localStorage.getItem(TL_LAYERS_KEY);
      } catch {
        kept = null;
      }
      const layers = { ...TL_LAYERS_FIRST };
      if (kept === null) return layers;
      for (const part of kept.split(",")) {
        const [name, on] = part.split(":");
        if (TL_LAYERS.includes(name) && (on === "on" || on === "off")) layers[name] = on === "on";
      }
      return layers;
    };
    const tlLayers = van.state(tlLayersKept());
    // The lanes of more than two other projects: folded into one at first;
    // opened or folded again, this browser remembers it.
    const TL_PROJECTS_KEY = "crucible.timeline.projects";
    const tlProjectsKept = () => {
      try {
        return window.localStorage.getItem(TL_PROJECTS_KEY) === "open";
      } catch {
        return false;
      }
    };
    const tlProjectsOpen = van.state(tlProjectsKept());
    const tlProjectsToggle = () => {
      tlProjectsOpen.val = !tlProjectsOpen.val;
      try {
        window.localStorage.setItem(TL_PROJECTS_KEY, tlProjectsOpen.val ? "open" : "folded");
      } catch {
        // A storage that can't be written costs the choice on the next load, never this one.
      }
    };
    const tlLayerToggle = (name) => {
      const next = { ...tlLayers.val, [name]: !tlLayers.val[name] };
      tlLayers.val = next;
      try {
        window.localStorage.setItem(TL_LAYERS_KEY, TL_LAYERS.map((n) => `${n}:${next[n] ? "on" : "off"}`).join(","));
      } catch {
        // A storage that can't be written costs the choice on the next load, never this one.
      }
    };

    // The board's releases, each once, in the queue's order.
    const tlReleases = () => [
      ...new Set(
        Array.from(state.queue)
          .map((r) => r.release)
          .filter((r) => typeof r === "string" && r !== ""),
      ),
    ];
    // A release's extent once it has been read; null while it hasn't, or holds none.
    const tlReleaseExtent = (release) => {
      const extent = tl.extents.get(tlScopeQuery({ kind: "release", release }));
      return extent !== null && typeof extent === "object" && extent.error === undefined ? L.timelineExtentAt(extent, Date.now()) : null;
    };
    // The widest view where the view stands: the whole release its middle is
    // in, fitted, however long; null where it is in no release read, whose
    // widest is 31 days.
    const tlWidestView = () => tlWidestRelease()?.fitted ?? null;
    // The release the view's middle is in, with its extent and its fit; null
    // where it is in no release read.
    const tlWidestRelease = () => {
      const view = tlView.val;
      if (view === null) return null;
      const middle = (view.since + view.until) / 2;
      for (const release of tlReleases()) {
        const extent = tlReleaseExtent(release);
        if (extent === null) continue;
        const fitted = L.timelineFitView(extent);
        if (fitted.since <= middle && middle <= fitted.until) return { release, extent, fitted };
      }
      return null;
    };
    const tlWidest = () => {
      const widest = tlWidestView();
      return widest === null ? L.TIMELINE_MOST_MS : widest.until - widest.since;
    };
    // The extents of the releases not read yet, read once each, so that
    // zooming out knows which release the view is in.
    async function timelineReadReleases() {
      const store = tl;
      const unread = tlReleases().filter((release) => !store.extents.has(tlScopeQuery({ kind: "release", release })));
      if (unread.length === 0) return;
      for (const release of unread) store.extents.set(tlScopeQuery({ kind: "release", release }), "reading");
      const read = await Promise.all(unread.map((release) => timelineReadExtent(store, tlScopeQuery({ kind: "release", release }))));
      if (tl !== store) return;
      unread.forEach((release, i) => store.extents.set(tlScopeQuery({ kind: "release", release }), read[i]));
      tlRev.val += 1;
    }

    const timelineShown = () =>
      state.route.page === "workspace" &&
      state.route.timeline === true &&
      state.route.overlay === undefined &&
      isDesktopBand();

    const tlScopeQuery = (scope) => {
      const q = new URLSearchParams();
      if (scope.kind === "cr") q.set("cr", scope.cr);
      else {
        q.set("release", scope.release);
        if (scope.kind === "wave") q.set("wave", scope.wave);
      }
      return q.toString();
    };
    const tlScopeWords = (scope) =>
      scope.kind === "cr" ? scope.cr : scope.kind === "wave" ? `wave ${scope.wave} of ${scope.release}` : `release ${scope.release}`;

    // Where the Timeline opens: the CR in progress; with several, the current
    // wave, theirs (the earliest of theirs when they span more than one);
    // with none, the latest wave of the release in focus; null when the board
    // holds neither.
    function timelineOpeningScope() {
      const queue = Array.from(state.queue);
      const running = queue.filter((r) => r.status === "IN_PROGRESS" && !L.isDeadCr(r));
      if (running.length === 1) return { kind: "cr", cr: running[0].cr };
      if (running.length > 1) {
        const waved = running.filter((r) => typeof r.release === "string" && typeof r.wave === "string" && r.wave !== "");
        if (waved.length === 0) return { kind: "cr", cr: running[0].cr };
        const current = waved.reduce((a, b) => (b.wave.localeCompare(a.wave, undefined, { numeric: true }) < 0 ? b : a));
        return { kind: "wave", release: current.release, wave: current.wave };
      }
      const release = focusedReleaseLabel() ?? queue.at(-1)?.release;
      const waves = queue
        .filter((r) => r.release === release && typeof r.wave === "string" && r.wave !== "")
        .map((r) => r.wave);
      if (waves.length === 0) return null;
      const latest = waves.reduce((a, b) => (b.localeCompare(a, undefined, { numeric: true }) > 0 ? b : a));
      return { kind: "wave", release, wave: latest };
    }

    // Called whenever the Timeline may have come on show: a project of its
    // own is held afresh, the view opens where the work is once the queue is
    // known, and what the view shows and has not been read is read.
    function timelineEnsure() {
      if (!timelineShown()) return;
      const key = state.route.projectKey;
      if (tl.projectKey !== key) {
        tl = freshTimeline(key);
        tlView.val = null;
        tlScope.val = null;
        tlPicker.val = null;
        tlNothing.val = false;
        tlRev.val += 1;
      }
      // Come back by ← timeline: the spot it was left at, as it was.
      if (tlComingBack !== null && tlComingBack.projectKey === key) {
        const back = tlComingBack;
        tlComingBack = null;
        tlScope.val = back.scope;
        tlNothing.val = false;
        tlView.val = back.view;
        tlLinePut.val = back.line === null ? null : { store: tl, at: back.line };
        tlRoomTop = back.scroll;
        tl.addressRead = true;
        tlRev.val += 1;
        if (back.scope !== null) void timelineFit(back.scope, true);
        timelineReadView();
        return;
      }
      if (tlScope.val !== null || tlNothing.val || tlView.val !== null) {
        timelineReadView();
        return;
      }
      if (roadmapLanded.val !== key) return;
      // Opened at an address: what it names, once; nonsense as if none.
      if (tl.addressRead !== true) {
        tl.addressRead = true;
        const read = L.timelineAddressRead(location.search, Array.from(state.queue));
        if (read !== null && "scope" in read) {
          void timelineFit(read.scope);
          return;
        }
        if (read !== null && "view" in read) {
          tlView.val = read.view;
          tlRev.val += 1;
          timelineReadView();
          return;
        }
      }
      const scope = timelineOpeningScope();
      if (scope === null) tlNothing.val = true;
      else void timelineFit(scope);
    }

    async function timelineReadExtent(store, query) {
      try {
        const res = await fetch(`/api/v2/projects/${encodeURIComponent(store.projectKey)}/timeline/extent?${query}`);
        if (res.status === 404) return null;
        if (!res.ok) return { error: `the board answered ${res.status}` };
        const body = await res.json();
        const extent = body?.extent;
        if (extent === null || typeof extent !== "object" || !Number.isFinite(extent.first) || !Number.isFinite(extent.last)) return null;
        const atWork = body.atWork;
        const working =
          atWork !== null && typeof atWork === "object" && Number.isFinite(atWork.lastSeen) && Number.isFinite(atWork.lostAfterMs)
            ? {
                atWork: {
                  lastSeen: atWork.lastSeen,
                  lostAfterMs: atWork.lostAfterMs,
                  ...(Number.isFinite(atWork.restLast) ? { restLast: atWork.restLast } : {}),
                  // Lost or not as the board's answer says it now; only a read says it anew.
                  lost: Date.now() - atWork.lastSeen >= atWork.lostAfterMs,
                },
              }
            : {};
        return { first: extent.first, last: extent.last, ...working };
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
      }
    }

    // A chip's shortcut: the view fitted to the scope's records, its extent
    // read once and kept.
    async function timelineFit(scope, keepView = false) {
      tlScope.val = scope;
      tlNothing.val = false;
      tlPicker.val = null;
      const store = tl;
      const query = tlScopeQuery(scope);
      let extent = store.extents.get(query);
      if (extent === "reading") return;
      if (extent === undefined) {
        store.extents.set(query, "reading");
        tlRev.val += 1;
        const asked = tlAskExtent(store, query);
        extent = await timelineReadExtent(store, query);
        if (tl !== store) return;
        // A newer read's answer, come first, stands.
        if (store.extentAsks.get(query) === asked || store.extents.get(query) === "reading") store.extents.set(query, extent);
        else extent = store.extents.get(query);
        tlRev.val += 1;
      }
      if (tlScope.val === null || tlScopeQuery(tlScope.val) !== query) return;
      if (extent === null || extent.error !== undefined || keepView) return;
      tlView.val = L.timelineFitView(tlExtentNow(scope, extent, Date.now()));
      store.fitView = tlView.val;
      timelineReadView();
    }

    // The Timeline's address says what is on show: replaced, never pushed,
    // at most four times a second, the last of a burst always written.
    const TL_ADDRESS_EVERY_MS = 250;
    let tlAddressAt = Number.NEGATIVE_INFINITY;
    let tlAddressTimer = null;
    const tlAddressWrite = () => {
      clearTimeout(tlAddressTimer);
      tlAddressTimer = null;
      if (state.route.page !== "workspace" || state.route.timeline !== true || state.route.projectKey !== tl.projectKey) return;
      const view = tlView.rawVal;
      const scope = tlScope.rawVal;
      const fitted = scope !== null && view !== null && (view === tl.fitView || tlIsFitted(view, tlScopeExtent()));
      const search = L.timelineAddressOf({ view, scope, fitted });
      if (search === "" || search === location.search) return;
      tlAddressAt = performance.now();
      history.replaceState(history.state, "", `${location.pathname}${search}`);
    };
    const tlAddressSoon = () => {
      if (tlAddressTimer !== null) return;
      tlAddressTimer = setTimeout(tlAddressWrite, Math.max(0, TL_ADDRESS_EVERY_MS - (performance.now() - tlAddressAt)));
    };
    van.derive(() => {
      void tlView.val;
      void tlScope.val;
      tlAddressSoon();
    });

    // Read what the view shows, and half its width either side, that has not
    // been asked for yet. A fit that grows with the clock (`growing`) reads
    // only once the view itself shows time not asked for: its margins are
    // read with it then, never at each tick.
    function timelineReadView(growing = false) {
      const view = tlView.val;
      if (!timelineShown() || view === null) return;
      const now = Date.now();
      const toMake = L.timelineReadsToMake(tl.asked, view);
      const shows = toMake.some((s) => s.since < view.until && s.until > view.since);
      for (const s of growing && !shows ? [] : toMake) {
        const stretch = { since: s.since, until: s.until, status: "reading" };
        tl.asked.push(stretch);
        if (s.since <= now && s.until >= now) tl.knownUntil = Math.max(tl.knownUntil ?? now, now);
        void timelineReadStretch(tl, stretch);
      }
      // A view that reaches now follows it; one that comes back to now reads
      // what was reported while it was away.
      tl.following = tlReachesNow(view, now);
      if (!tl.following) tl.ahead = null;
      const failedLately = Number.isFinite(tl.lostFailedAt) && now - tl.lostFailedAt < L.TIMELINE_ASK_AGAIN_MS;
      if (tl.following && tl.missed && !failedLately) {
        tl.missed = false;
        timelineLiveSoon();
      }
    }

    const tlReachesNow = (view, now) => view !== null && view.since <= now && now <= view.until;

    // How far back a live read reaches before what is known, for a report
    // stamped a little before the board said so.
    const TL_LIVE_SLACK_MS = 5 * 60_000;
    const TL_LIVE_FRAMES = new Set(["events", "sessions"]);

    // A stream frame: one that can have changed the timeline's records is
    // read while the view follows now or stands fitted to its scope (whose
    // records may come to reach now again), and noted while it doesn't.
    function timelineOnFrame(type, projectKey) {
      if (!TL_LIVE_FRAMES.has(type) || tl.projectKey === null) return;
      if (projectKey !== undefined && projectKey !== tl.projectKey) return;
      const fitted = tlScope.val !== null && tlView.val !== null && tl.fitView === tlView.val;
      if (!timelineShown() || !(tl.following || fitted)) {
        tl.missed = true;
        return;
      }
      timelineLiveSoon();
    }

    // Frames close together cost one read: those of one turn are read once,
    // and those that come while it is read cost one read after it.
    function timelineLiveSoon() {
      if (tl.liveScheduled) return;
      tl.liveScheduled = true;
      const store = tl;
      queueMicrotask(() => {
        store.liveScheduled = false;
        if (tl === store) void timelineLiveRead(store);
      });
    }

    // A read of a scope's extent asked for: its number among them.
    const tlAskExtent = (store, query) => {
      const asked = (store.extentAsks.get(query) ?? 0) + 1;
      store.extentAsks.set(query, asked);
      return asked;
    };

    // The extent of the scope on show read again, taken as a first read is.
    // An answer that comes for a scope no longer on show, or after a newer
    // one was asked for, is dropped; one that fails leaves what is held.
    async function timelineRereadExtent(store, scope) {
      const query = tlScopeQuery(scope);
      const asked = tlAskExtent(store, query);
      const extent = await timelineReadExtent(store, query);
      if (extent !== null && extent.error !== undefined) return false;
      if (tl !== store || store.extentAsks.get(query) !== asked) return true;
      if (tlScope.val === null || tlScopeQuery(tlScope.val) !== query) return true;
      store.extents.set(query, extent);
      tlRev.val += 1;
      timelineRefit();
      return true;
    }

    // The newest stretch alone, from a little before what is known to now,
    // and the extent of the scope on show again.
    async function timelineLiveRead(store) {
      if (store.liveReading) {
        store.liveAgain = true;
        return;
      }
      store.liveReading = true;
      const now = Date.now();
      let failed = false;
      const scope = tlScope.val;
      const extentRead = scope === null ? null : timelineRereadExtent(store, scope);
      const from = (store.knownUntil ?? now) - TL_LIVE_SLACK_MS;
      const until = now + 60_000;
      for (let since = from; since < until; since += L.TIMELINE_MOST_MS) {
        const stretch = { since, until: Math.min(until, since + L.TIMELINE_MOST_MS), status: "reading" };
        await timelineReadStretch(store, stretch);
        if (tl !== store) return;
        // A read that failed stands with the others, its retry beside it.
        if (stretch.status === "failed") {
          failed = true;
          store.asked.push(stretch);
          store.missed = true;
          tlRev.val += 1;
        }
      }
      if ((await extentRead) === false) failed = true;
      if (tl !== store) return;
      // A read that failed ends nobody; the next ask waits a little.
      store.lostFailedAt = failed ? now : null;
      if (!store.missed) store.knownUntil = now;
      store.liveReading = false;
      if (store.liveAgain) {
        store.liveAgain = false;
        void timelineLiveRead(store);
      }
    }

    // When a session's or the scope's time to be lost comes, the page asks
    // the board before it ends anything: one read of the stretch about now and
    // one of the scope's extent, for all whose time passes then; the board's
    // answer decides. `L.timelineLostAskDue` alone says when. A hidden tab
    // asks when it is shown again.
    function timelineAskIfDue(now) {
      if (tl.projectKey === null || !timelineShown() || document.visibilityState === "hidden") return;
      const scope = tlScope.val;
      const extent = scope === null ? undefined : tl.extents.get(tlScopeQuery(scope));
      const atWork = extent !== null && typeof extent === "object" ? extent.atWork : undefined;
      const sessions = [...tl.sessions.values()].filter((s) => tlLaneOf(s.lane).kind !== "orchestrator");
      if (L.timelineLostAskDue(sessions, tl.lostAfterMs, atWork, now, tl.lostFailedAt)) timelineLiveSoon();
    }

    // A view fitted to its scope stays fitted, as a tab opened fresh fits it:
    // following now while the scope's records reach it, standing at their
    // extent once they no longer do. What the fit brings in ahead of what is
    // known is the stream's to bring, with no read. It is fitted anew only
    // once an edge would move by half a pixel or more at its width: short of
    // that the chart would be drawn again to move nothing on screen.
    function timelineRefit(now = Date.now()) {
      const view = tlView.val;
      if (view === null || tlScope.val === null || tl.fitView !== view) return;
      const extent = tlScopeExtent();
      if (extent === null) return;
      const next = L.timelineFitView(extent);
      const halfPx = (view.until - view.since) / tlViewPx / 2;
      if (Math.abs(next.since - view.since) < halfPx && Math.abs(next.until - view.until) < halfPx) return;
      if (tlReachesNow(next, now)) {
        const reach = next.until + Math.floor((next.until - next.since) / 2);
        if (tl.ahead === null) {
          tl.ahead = { since: tl.knownUntil ?? now, until: reach, status: "read" };
          tl.asked.push(tl.ahead);
        } else tl.ahead.until = Math.max(tl.ahead.until, reach);
      }
      tl.fitView = next;
      tlView.val = next;
      timelineReadView(true);
    }

    // As time passes, a view that follows now keeps it in view, with no
    // read: what comes is brought by the stream's frames.
    function timelineFollowClock() {
      const now = Date.now();
      timelineAskIfDue(now);
      const view = tlView.val;
      if (!timelineShown() || view === null) return;
      // No frame since means nothing came: what is known reaches now.
      if (tl.following && !tl.missed && !tl.liveReading && !tl.liveScheduled) tl.knownUntil = now;
      if (tlScope.val !== null && tl.fitView === view) {
        timelineRefit(now);
        return;
      }
      if (!tl.following) return;
      const width = view.until - view.since;
      const edge = view.until - Math.floor(width / 10);
      if (now <= edge) return;
      const shift = now - edge;
      const next = { since: view.since + shift, until: view.until + shift };
      const reach = next.until + Math.floor(width / 2);
      if (tl.ahead === null) {
        tl.ahead = { since: tl.knownUntil ?? now, until: reach, status: "read" };
        tl.asked.push(tl.ahead);
      } else tl.ahead.until = Math.max(tl.ahead.until, reach);
      tlView.val = next;
      timelineReadView();
    }
    // A tab shown again asks at once what its time to be lost asks.
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "hidden") timelineFollowClock();
    });

    async function timelineReadStretch(store, stretch) {
      const url = `/api/v2/projects/${encodeURIComponent(store.projectKey)}/timeline?since=${stretch.since}&until=${stretch.until}`;
      let body = null;
      let error = null;
      try {
        const res = await fetch(url);
        body = res.ok ? await res.json() : null;
        if (body === null || body.ok !== true) error = `the board answered ${res.status}`;
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
      if (tl !== store) return;
      if (error === null) timelineHold(store, body);
      stretch.status = error === null ? "read" : "failed";
      stretch.error = error;
      tlRev.val += 1;
    }

    function timelineRetry(stretch) {
      stretch.status = "reading";
      stretch.error = null;
      tlRev.val += 1;
      void timelineReadStretch(tl, stretch);
    }

    // A stretch's records, each held once by its own key: a session read in
    // more than one stretch is one session, its spend reports joined.
    function timelineHold(store, body) {
      for (const s of body.sessions ?? []) {
        const held = store.sessions.get(s.id);
        const spend = held === undefined ? [] : [...held.spend];
        for (const p of s.spend ?? []) if (!spend.some((q) => q.at === p.at)) spend.push(p);
        const next = { ...held, ...s, spend };
        // An end, or a last sign of life, the newest read no longer gives is gone.
        if (s.endedAt === undefined) delete next.endedAt;
        if (s.lastSeen === undefined) delete next.lastSeen;
        store.sessions.set(s.id, next);
      }
      if (Number.isFinite(body.lostAfterMs)) store.lostAfterMs = body.lostAfterMs;
      for (const r of body.runs ?? []) store.runs.set(r.id, r);
      for (const x of body.states ?? []) store.states.set(`${x.session}@${x.at}@${x.state}`, x);
      for (const c of body.cycles ?? []) store.cycles.set(c.cycleId, c);
      for (const m of body.merges ?? []) store.merges.set(`${m.cr}@${m.at}`, m);
      for (const e of body.events ?? []) store.events.set(e.id, e);
      for (const g of body.gates ?? []) store.gates.set(g.id, g);
      for (const m of body.messages ?? []) store.messages.set(`${m.store}:${m.id}`, m);
      for (const lane of body.lanes ?? []) store.lanes.set(lane.id, lane);
      if (body.reach !== null && typeof body.reach === "object") store.reach = body.reach;
      timelineSettleLost(store, Date.now());
    }

    // What the board takes for lost by `now`, by the facts the read just made
    // gave: a held session never ended ends at its last sign of life,
    // abandoned (an orchestrator's never). Run on each answer of the board,
    // never by the clock alone; an extent is lost as its own read said.
    function timelineSettleLost(store, now) {
      for (const [id, s] of store.sessions) {
        if (!L.timelineSessionLost(s, tlLaneOf(s.lane).kind === "orchestrator", store.lostAfterMs, now)) continue;
        store.sessions.set(id, { ...s, endedAt: s.lastSeen, status: "abandoned" });
      }
    }

    const tlLaneOf = (id) =>
      id === "unknown"
        ? { id, kind: "unknown" }
        : id.startsWith("orchestrator:")
          ? { id, kind: "orchestrator", orchestrator: id.slice("orchestrator:".length) }
          : id.startsWith("address:")
            ? { id, kind: "address", address: id.slice("address:".length) }
            : id.startsWith("project:")
              ? { id, kind: "project", address: id.slice("project:".length) }
              : { id, kind: "role", role: id.replace(/^role:/, "") };

    // An orchestrator's place: the address the project's metadata gives the
    // orchestrator it names, less its " - <project>"; null for any other.
    const tlPlaceOf = (orchestrator) => {
      const md = currentProject()?.metadata;
      if (md === null || typeof md !== "object" || md.WORKFLOW_ORCHESTRATOR !== orchestrator) return null;
      const address = md.SANDESH_ADDRESS;
      if (typeof address !== "string" || address === "") return null;
      const suffix = typeof md.SANDESH_PROJECT === "string" && md.SANDESH_PROJECT !== "" ? ` - ${md.SANDESH_PROJECT}` : null;
      return suffix !== null && address.endsWith(suffix) ? address.slice(0, -suffix.length) : address;
    };
    // Text from outside (an address, a project's name, a subject) stands
    // isolated beside the page's own words, so that a right-to-left mark in it
    // turns none of them around: `tlOutside` marks it FSI … PDI where the page
    // writes its words, which a title or an aria-label keeps as they are, and
    // `tlText` draws each marked stretch in the page's text as a <bdi> of its
    // words alone. Every place that writes such text goes through the two.
    const TL_FSI = "\u2068";
    const TL_PDI = "\u2069";
    const tlOutside = (text) => `${TL_FSI}${text}${TL_PDI}`;
    const TL_OUTSIDE = /\u2068([^\u2068\u2069]*)\u2069/g;
    const tlText = (words) => {
      if (typeof words !== "string" || !words.includes(TL_FSI)) return words;
      const out = [];
      let from = 0;
      for (const m of words.matchAll(TL_OUTSIDE)) {
        if (m.index > from) out.push(words.slice(from, m.index));
        out.push(bdi(m[1]));
        from = m.index + m[0].length;
      }
      if (from < words.length) out.push(words.slice(from));
      return out;
    };
    // The words as read, the isolates taken out: for measuring them.
    const tlPlain = (words) => words.replace(/[\u2068\u2069]/g, "");
    const tlLaneName = (lane) => {
      if (lane.kind === "unknown") return "unknown agent";
      if (lane.kind === "role") return lane.role;
      if (lane.kind === "address" || lane.kind === "project") return tlOutside(lane.address);
      if (lane.kind === "projects") return "other projects";
      const place = tlPlaceOf(lane.orchestrator);
      return place === null ? lane.orchestrator : `${lane.orchestrator} · ${tlOutside(place)}`;
    };

    const TL_OUTCOME_WORDS = { passed: "passed", failed: "failed", aborted: "cancelled" };
    const TL_STATE_WORDS = { running: "running", done: "done", abandoned: "abandoned", unknown: "end unknown" };
    const TL_LANE_WORDS = { "not-started": "not started", done: "done", abandoned: "abandoned", "end-unknown": "end unknown" };

    // A lane's geometry: the names of the cycles and merges stand in a band
    // above the lanes; each lane has a dashed line per row of its sessions,
    // its words and spend above a line and its runs just under it; the axis
    // stands beneath the lanes.
    const TL_TOP_PX = 26;
    const TL_AXIS_PX = 40;
    const TL_LINE_TOP_PX = 36;
    const TL_LINE_GAP_PX = 46;
    const TL_LINE_FOOT_PX = 40;
    // Under the last line, room for its runs' ticks and state marks; close
    // in, for a run's bar and its words.
    const TL_LINE_FOOT_TICKS_PX = 28;

    // Whether the view is fitted to an extent: exactly the fit it makes.
    const tlIsFitted = (view, extent) => {
      if (view === null || extent === null) return false;
      const fitted = L.timelineFitView(extent);
      return fitted.since === view.since && fitted.until === view.until;
    };
    // Whether the view is the one the page fitted to the scope on show, by its
    // own record of that fit: a scope that reaches now has moved on by the
    // time a fit is drawn, so a fit made again then is never the same.
    const tlFittedByRecord = (view) => view !== null && tlScope.val !== null && view === tl.fitView;

    // The extent of the scope on show, when it has been read.
    const tlScopeExtent = () => {
      const scope = tlScope.val;
      if (scope === null) return null;
      const extent = tl.extents.get(tlScopeQuery(scope));
      return extent !== null && typeof extent === "object" && extent.error === undefined ? tlExtentNow(scope, extent, Date.now()) : null;
    };

    // A scope's extent as a read made `now` would give it. Its sessions at
    // work are lost as the board's last answer said (`atWork.lost`); what
    // else of it the board has reach the moment of its read (a session of it
    // the board never takes for lost, an orchestrator's, or a cycle of it
    // still open) reaches now while the page holds it open.
    const tlExtentNow = (scope, extent, now) => {
      const at = L.timelineExtentAt(extent, now, extent.atWork?.lost);
      const crs =
        scope.kind === "cr"
          ? new Set([scope.cr])
          : new Set(
              Array.from(state.queue)
                .filter((r) => r.release === scope.release && (scope.kind === "release" || r.wave === scope.wave))
                .map((r) => r.cr),
            );
      const open =
        [...tl.sessions.values()].some((s) => s.endedAt === undefined && crs.has(s.cr) && tlLaneOf(s.lane).kind === "orchestrator") ||
        [...tl.cycles.values()].some((c) => c.endedAt === undefined && crs.has(c.cr));
      return open ? { first: at.first, last: Math.max(at.last, now) } : at;
    };

    // What the view shows of what is held.
    const tlOnShow = (view, now) => {
      const { since, until } = view;
      const spanIn = (start, end) => start < until && (end ?? now) > since;
      const pointIn = (at) => at >= since && at < until;
      return {
        sessions: [...tl.sessions.values()].filter((s) => spanIn(s.startedAt, s.endedAt)),
        runs: [...tl.runs.values()].filter((r) => pointIn(r.at)),
        states: [...tl.states.values()].filter((r) => pointIn(r.at)).sort((a, b) => a.at - b.at),
        events: [...tl.events.values()].filter((r) => pointIn(r.at)),
        gates: [...tl.gates.values()].filter((r) => pointIn(r.at)),
        cycles: [...tl.cycles.values()].filter((c) => spanIn(c.startedAt, c.endedAt)),
        merges: [...tl.merges.values()].filter((m) => pointIn(m.at)),
      };
    };

    // Far out, the CRs whose work is short beside the view, each drawn one
    // shape per role, and those shapes in view; the same for the chart, the
    // switches and the key while the records and the view stay as they are.
    let tlFarMemo = null;
    const tlFarOf = (view, now) => {
      const key = `${Math.floor(now / 60_000)}|${view.since}|${view.until}|${tl.sessions.size}|${tl.runs.size}|${tl.cycles.size}|${tl.states.size}`;
      if (tlFarMemo !== null && tlFarMemo.store === tl && tlFarMemo.rev === tlRev.rawVal && tlFarMemo.key === key) return tlFarMemo.value;
      const stretchMs = view.until - view.since;
      const spanIn = (start, end) => start < view.until && (end ?? now) > view.since;
      const heldSessions = [...tl.sessions.values()];
      const heldRuns = [...tl.runs.values()];
      const heldStates = [...tl.states.values()];
      const onShow = heldSessions.filter((s) => spanIn(s.startedAt, s.endedAt)).length;
      const far = L.timelineFarCrs({ sessions: heldSessions, runs: heldRuns, cycles: [...tl.cycles.values()], states: heldStates }, stretchMs, now, onShow);
      const works = L.timelineCrWork(heldSessions, heldRuns, far, now, heldStates).filter((g) => spanIn(g.startedAt, g.endedAt));
      const value = { far, works };
      tlFarMemo = { store: tl, rev: tlRev.rawVal, key, value };
      return value;
    };

    // The links the switches let on show, and what stands for them: every
    // start, report back and message of the records held, in time order;
    // those of the scope picked (of the view while none is read), which say
    // which lanes stand for them so none comes and goes as the reader
    // scrolls; the other projects a message of the scope reaches, in order
    // of their first; and whether more than two are folded into one lane.
    // Far out, while any CR on show is one shape, none.
    const tlLinksOf = (view, now) => {
      const layers = tlLayers.val;
      const folded = tlProjectsOpen.val === false;
      if (tlFarOf(view, now).works.length > 0 || (!layers["agent links"] && !layers["other projects"])) {
        return { far: true, all: [], scopeLinks: [], parties: [], folded: false };
      }
      const messages = [...tl.messages.values()];
      const all = L.timelineLinks({ sessions: [...tl.sessions.values()], messages }, tl.projectKey).filter((l) =>
        l.among === "agents" ? layers["agent links"] : layers["other projects"],
      );
      const extent = tlScopeExtent();
      const within = extent === null ? (at) => at >= view.since && at < view.until : (at) => at >= extent.first && at <= extent.last;
      const scopeLinks = all.filter((l) => within(l.at));
      const parties = layers["other projects"] ? L.timelineOtherProjects(messages.filter((m) => within(m.at)), tl.projectKey) : [];
      return { far: false, all, scopeLinks, parties, folded: folded && parties.length > 2 };
    };

    // When each lane began work: its first session within the scope picked,
    // else its first run there; a lane with neither after them all, by its
    // first record held. Read from all that is held, so no lane moves as the
    // view does.
    const tlLaneBegan = (extent, now) => {
      const began = new Map();
      const note = (lane, at) => {
        if (typeof lane === "string" && (!began.has(lane) || at < began.get(lane))) began.set(lane, at);
      };
      const later = new Map();
      const noteLater = (lane, at) => {
        if (typeof lane === "string" && (!later.has(lane) || at < later.get(lane))) later.set(lane, at);
      };
      for (const s of tl.sessions.values()) {
        if (extent !== null && s.startedAt < extent.last && (s.endedAt ?? now) > extent.first) note(s.lane, Math.max(s.startedAt, extent.first));
        else noteLater(s.lane, s.startedAt);
      }
      const withSession = new Set(began.keys());
      for (const r of tl.runs.values()) {
        if (extent !== null && r.at >= extent.first && r.at <= extent.last && !withSession.has(r.lane)) note(r.lane, r.at);
        else noteLater(r.lane, r.at);
      }
      const after = Math.max(0, ...began.values()) + 1;
      for (const [lane, at] of later) if (!began.has(lane)) began.set(lane, after + (at - Math.min(...later.values())));
      return began;
    };

    // A lane's sessions on the scope picked, in view or not: those of its CRs,
    // and, of no CR, those within its extent; the ones in view while the
    // scope gives none.
    const tlScopeSessions = (held, scope, extent, inView) => {
      const ofScope = tlOfScope(held, scope, extent);
      return ofScope.length > 0 ? ofScope : inView;
    };
    // Those of a lane's sessions on the scope picked, in view or not; none
    // while no scope is picked.
    const tlOfScope = (held, scope, extent) => {
      if (scope === null || extent === null) return [];
      const crs =
        scope.kind === "cr"
          ? new Set([scope.cr])
          : new Set(
              Array.from(state.queue)
                .filter((r) => r.release === scope.release && (scope.kind === "release" || r.wave === scope.wave))
                .map((r) => r.cr),
            );
      const now = Date.now();
      return held.filter((s) => (typeof s.cr === "string" ? crs.has(s.cr) : s.startedAt <= extent.last && (s.endedAt ?? now) >= extent.first));
    };

    // The lane's label: its role (an orchestrator's id and place), then its
    // models and its spend against its caps with a slash, red and over past
    // them.
    const TimelineLaneLabel = (lane, sessions, height) => {
      const spend = L.timelineLaneSpend(sessions);
      const parts = [];
      if (lane.kind === "unknown") parts.push("runs only");
      // An address of this project that isn't its registered one: its links alone.
      else if (lane.kind === "address") parts.push(span({ class: "app-session-faint" }, "an address of this project"));
      // A lane standing for records without a session: their cost unknown.
      else if (sessions.length === 0) parts.push(span({ class: "app-session-faint" }, "cost unknown"));
      else {
        parts.push(L.timelineModelWords(sessions), " · ");
        if (spend.costs.length === 0) parts.push("cost unknown");
        else {
          spend.costs.forEach((c, i) =>
            parts.push(
              i > 0 ? " · " : "",
              span(
                {
                  "data-testid": "timeline-lane-cost",
                  "data-cost-source": c.source,
                  "data-notional": costBilling(c),
                  title: costTitle(c),
                },
                span({ class: "app-figure" }, fmtUsd(c.usd)),
                costBillingWords(c),
              ),
            ),
          );
          parts.push(
            " / ",
            spend.capUsd === undefined ? "—" : span({ "data-testid": "timeline-lane-cap" }, fmtUsd(spend.capUsd)),
          );
          if (spend.over) parts.push(span({ "data-testid": "timeline-lane-over", class: "app-tl-over" }, " over"));
          if (spend.unpriced > 0) parts.push(span({ "data-testid": "timeline-lane-unpriced" }, ` · ${spend.unpriced} unpriced`));
        }
      }
      return div(
        {
          "data-testid": "timeline-lane-label",
          "data-lane": lane.id,
          class: `app-tl-label${spend.over ? " app-tl-label-over" : ""}`,
          style: `height:${height}px`,
        },
        div({ class: "app-tl-label-name", title: tlLaneName(lane) }, tlText(tlLaneName(lane))),
        " ",
        div({ class: "app-tl-label-spend" }, parts),
      );
    };

    // The lanes of other projects: one each, named by the address, its
    // project of this board a link to that project's Timeline (↗), one known
    // only through Sandesh no link (⊘) whose title says why; more than two
    // fold into one lane, whose name, or the first lane's while they are
    // open, folds and opens them.
    const TL_PROJECT_LANE_PX = 46;
    const TL_PROJECT_LINE_PX = 30;
    const TL_FOLD_PX = 20;
    // The folded lane stands lower, at least 90 px from the line above it to
    // its own, so the numbers at both ends of its arrows have air.
    const TL_FOLDED_ROOM_PX = 34;
    const TimelineProjectName = (p) => {
      if (p.projectKey !== undefined) {
        const said = `${tlOutside(p.address)}: open ${tlOutside(p.project)}'s Timeline at this stretch`;
        const pathname = `/p/${encodeURIComponent(p.projectKey)}/timeline`;
        // The stretch on show goes with it.
        const v = tlView.rawVal;
        const search = v === null ? "" : `?since=${Math.round(v.since)}&until=${Math.round(v.until)}`;
        return a(
          {
            "data-testid": "timeline-project-name",
            class: "app-tl-project-name app-tl-project-link",
            href: `${pathname}${search}`,
            title: said,
            "aria-label": said,
            onclick: (e) => {
              if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              navigate(pathname, search);
            },
          },
          span({ class: "app-tl-project-mark", "aria-hidden": "true" }, "↗"),
          span({ class: "app-tl-project-address" }, tlText(tlOutside(p.address))),
        );
      }
      const said = `${tlOutside(p.address)} (${tlOutside(p.project)}): known only through Sandesh: no project on this board has this address`;
      return span(
        { "data-testid": "timeline-project-name", class: "app-tl-project-name app-tl-project-far", tabindex: "0", title: said, "aria-label": said },
        span({ class: "app-tl-project-mark", "aria-hidden": "true" }, "⊘"),
        span({ class: "app-tl-project-address" }, tlText(tlOutside(p.address))),
      );
    };
    const TimelineProjectsFold = (count) => {
      const open = tlProjectsOpen.val;
      const said = `${count} other projects: ${open ? "fold their lanes into one" : "open a lane for each"}`;
      return button(
        {
          "data-testid": "timeline-projects-fold",
          class: "app-tl-fold",
          "aria-expanded": String(open),
          title: said,
          "aria-label": said,
          onclick: tlProjectsToggle,
          onkeydown: (e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            tlProjectsToggle();
          },
        },
        span({ class: "app-tl-fold-mark", "aria-hidden": "true" }, open ? "▾" : "▸"),
        `${count} other projects`,
      );
    };
    const TimelineProjectLabel = (lane, height) =>
      div(
        {
          "data-testid": "timeline-lane-label",
          "data-lane": lane.id,
          class: `app-tl-label app-tl-label-project${lane.head > 0 ? " app-tl-label-project-head" : ""}`,
          style: `height:${height}px${lane.kind === "projects" ? `;padding-top:${11 + lane.head}px` : ""}`,
        },
        lane.kind === "projects"
          ? [
              div({ class: "app-tl-label-name" }, TimelineProjectsFold(lane.parties.length)),
              div(
                { class: "app-tl-label-spend app-tl-project-names", title: lane.parties.map((p) => tlOutside(p.address)).join(", ") },
                tlText(lane.parties.map((p) => tlOutside(p.address)).join(", ")),
              ),
            ]
          : [
              lane.head > 0 ? div({ class: "app-tl-project-head" }, TimelineProjectsFold(lane.of)) : "",
              div({ class: "app-tl-label-name" }, TimelineProjectName(lane.party)),
              div({ class: "app-tl-label-spend" }, "another project"),
            ],
      );

    // A priced session's spend as a rising area over its span: green up to
    // its cap and red above it, its cap a dashed line once passed.
    let tlGradientSeq = 0;
    // A session's spend at `t`, along its rise.
    const tlSpendAt = (s, t, now) => {
      const { points } = L.timelineSpendRise(s, now, tl.reach?.wholeSince?.telemetry);
      if (points.length === 0 || t < points[0].at) return 0;
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1];
        const b = points[i];
        if (t <= b.at) return b.at === a.at ? b.usd : a.usd + ((b.usd - a.usd) * (t - a.at)) / (b.at - a.at);
      }
      return points.at(-1).usd;
    };
    // Close in, a lane's spend is scaled to the highest of it in view, from
    // nothing spent, so that the rise in view can be seen. A spend that
    // doesn't rise in view stands on its foot from what it had spent, so it
    // is a line at the lane's foot, never a block, and sets no scale.
    const tlCloseScale = (sessions, view, now) => {
      const inView = (s) => {
        const first = tlSpendAt(s, Math.max(view.since, s.startedAt), now);
        const last = tlSpendAt(s, Math.min(view.until, s.endedAt ?? now), now);
        return { first, last, rises: last - first > 1e-9 };
      };
      const highest = sessions
        .filter((s) => s.cost !== undefined && s.cost !== null)
        .map(inView)
        .filter((v) => v.rises)
        .map((v) => v.last);
      const footOf = (s) => {
        const v = inView(s);
        return v.rises ? 0 : v.first;
      };
      return { range: Math.max(0.01, ...highest), footOf };
    };

    const TimelineSpend = (s, now, x, clip, top, scaleFloor, pointsIn = null, closeScale = null) => {
      const rise = L.timelineSpendRise(s, now, tl.reach?.wholeSince?.telemetry);
      const end = s.endedAt ?? now;
      const c0 = clip(s.startedAt);
      const c1 = Math.max(clip(end), c0 + 1);
      const close = closeScale !== null;
      const scale = close ? closeScale.range : Math.max(rise.capUsd ?? scaleFloor, s.cost.usd, 0.01);
      const foot = close ? closeScale.footOf(s) : 0;
      const reach = close ? 100 : 90;
      const heightPx = close ? TL_CLOSE_SPEND_PX : TL_SPEND_PX;
      const px = (t) => (((t - c0) / (c1 - c0)) * 1000).toFixed(1);
      const py = (usd) => (100 - Math.min(1, Math.max(0, (usd - foot) / scale)) * reach).toFixed(1);
      const line = rise.points.map((p) => `L${px(p.at)} ${py(p.usd)}`).join(" ");
      const d = `M${px(rise.points[0].at)} 100 ${line} L${px(rise.points.at(-1).at)} 100 Z`;
      const capY = rise.over ? py(rise.capUsd) : null;
      const gradient = `tl-spend-${(tlGradientSeq += 1)}`;
      const words = `spend ${fmtUsd(s.cost.usd)}${rise.capUsd === undefined ? "" : ` of ${fmtUsd(rise.capUsd)} cap`}${rise.over ? ", over" : ""}`;
      return div(
        {
          "data-testid": "timeline-spend",
          "data-session-id": s.id,
          "data-start": s.startedAt,
          ...(s.endedAt !== undefined ? { "data-end": s.endedAt } : {}),
          "data-over": String(rise.over),
          "data-rise": rise.rise,
          class: `app-tl-spend${rise.over ? " app-tl-spend-over" : ""}`,
          title: words,
          style: `left:${x(c0)}%;width:${x(c1) - x(c0)}%;top:${top - (heightPx - TL_SPEND_PX)}px;height:${heightPx}px`,
        },
        svg.svg(
          { viewBox: "0 0 1000 100", preserveAspectRatio: "none", "aria-hidden": "true" },
          svg.defs(
            capY === null
              ? svg.linearGradient(
                  { id: gradient, x1: "0", y1: "0", x2: "0", y2: "1" },
                  svg.stop({ offset: "0", class: "app-tl-spend-stop-top" }),
                  svg.stop({ offset: "1", class: "app-tl-spend-stop-foot" }),
                )
              : svg.linearGradient(
                  { id: gradient, gradientUnits: "userSpaceOnUse", x1: "0", y1: "0", x2: "0", y2: "100" },
                  svg.stop({ offset: `${capY}%`, class: "app-tl-spend-over-stop" }),
                  svg.stop({ offset: `${capY}%`, class: "app-tl-spend-stop" }),
                ),
            capY === null
              ? ""
              : svg.linearGradient(
                  { id: `${gradient}-edge`, gradientUnits: "userSpaceOnUse", x1: "0", y1: "0", x2: "0", y2: "100" },
                  svg.stop({ offset: `${capY}%`, class: "app-tl-spend-over-edge" }),
                  svg.stop({ offset: `${capY}%`, class: "app-tl-spend-edge" }),
                ),
          ),
          svg.path({
            d,
            class: "app-tl-spend-area",
            fill: `url(#${gradient})`,
            // The class gives the edge its colour; over its cap, the edge follows the fill.
            ...(capY === null ? {} : { style: `stroke:url(#${gradient}-edge)` }),
          }),
          capY === null ? "" : svg.line({ x1: "0", x2: "1000", y1: capY, y2: capY, class: "app-tl-spend-cap" }),
        ),
        // Close in, each spend report in view is a point on the spend, with its amount.
        pointsIn === null
          ? ""
          : (s.spend ?? [])
              .filter((p) => p.at >= pointsIn.since && p.at < pointsIn.until && p.at >= c0 && p.at <= c1 && Number.isFinite(p.cost?.usd))
              .map((p) =>
                span(
                  {
                    "data-testid": "timeline-spend-point",
                    "data-session-id": s.id,
                    "data-at": p.at,
                    class: "app-tl-spend-point",
                    title: `${fmtUsd(p.cost.usd)} spent by ${tlAt(p.at, now)}`,
                    style: `left:${(px(p.at) / 10).toFixed(2)}%;top:${((Number(py(p.cost.usd)) * heightPx) / 100).toFixed(1)}px`,
                  },
                  span({ class: "app-tl-spend-point-words" }, fmtUsd(p.cost.usd)),
                ),
              ),
      );
    };

    const tlAt = (ms, now) => L.clockTime(ms, now, boardZone());

    // ── A mark's card ───────────────────────────────────────────────────
    // One card for every mark, outside the view, made once and filled only
    // when it is asked for: 120 ms after the pointer came onto a mark, at once
    // under the keyboard's focus. It stays while the pointer is on the mark or
    // on the card, or the focus on the mark; a click or Enter on an event's
    // icon pins it until Escape, a click elsewhere or a second click. It has
    // the look of the orange line's label, which gives way while it stands,
    // and never stands over its own mark. Each mark is given the maker of
    // its card's contents as it is drawn; every word from outside is text.
    const TL_CARD_SHOW_MS = 120;
    const TL_CARD_LEAVE_MS = 150;
    const TL_CARD_MOST_PX = 420;
    const TL_CARD_GAP_PX = 9;
    const TL_CARD_EDGE_PX = 4;
    // Under this the chart's room is too low for any card; a card on a side
    // with less than this room below and above stands beside its mark.
    const TL_CARD_LEAST_ROOM_PX = 160;
    const TL_CARD_LEAST_PX = 60;
    const TL_CARD_SQUEEZE_PX = 16;
    const tlCardFills = new WeakMap();
    const tlCardFor = (el, fill) => {
      tlCardFills.set(el, fill);
      return el;
    };
    // `setBack`: the focus being set back on a mark drawn again, which brings
    // up no card that was not standing.
    const tlCard = { el: null, body: null, mark: null, key: null, pinned: false, onMark: false, onCard: false, focus: false, setBack: false, showTimer: null, leaveTimer: null };
    const tlCardUp = () => tlCard.el !== null && tlCard.el.isConnected && !tlCard.el.hidden;
    // The mark a node of the view stands in, when it has a card.
    const tlCardMarkOf = (node) => {
      for (let n = node; n !== null && n !== undefined && n.nodeType === 1; n = n.parentNode) {
        if (tlCardFills.has(n)) return n;
        if (n.getAttribute?.("data-testid") === "timeline-view") return null;
      }
      return null;
    };
    const tlCardClear = () => {
      clearTimeout(tlCard.showTimer);
      clearTimeout(tlCard.leaveTimer);
      tlCard.showTimer = null;
      tlCard.leaveTimer = null;
    };
    // The line's label gives way while a card stands.
    const tlCardLabels = (up) => {
      for (const l of document.querySelectorAll('[data-testid="timeline-line-label"]')) l.hidden = up;
    };
    // The time of a card, in the project's zone with its day.
    const tlCardAt = (at) => {
      if (!Number.isFinite(at)) return "unknown";
      const p = L.timelineLineParts(at, boardZone());
      return `${p.day.slice(5)} ${tlPad2(p.hour)}:${tlPad2(p.minute)}`;
    };
    const tlCardCost = (c) => (c === null || c === undefined ? "cost unknown" : `cost ${tlCostSaid(c)}`);
    // The card's first line, its parts apart, and a line of the rest.
    const tlCardHead = (...parts) =>
      div({ "data-testid": "timeline-card-head", class: "app-tl-orange-head app-tl-card-head" }, tlText(parts.filter((p) => p !== "" && p !== null).join(" · ")));
    const tlCardLine = (...children) => div({ class: "app-tl-card-line" }, ...children.map(tlText));
    const tlCardFaint = (text) => div({ class: "app-tl-card-line app-tl-card-faint" }, tlText(text));
    // A card laid out of words as a title gave them: its first part the head.
    const tlCardOfWords = (head, ...lines) => [tlCardHead(...[].concat(head)), ...lines.filter((l) => l !== "" && l !== null).map((l) => tlCardLine(l))];

    const tlCardBox = () => {
      const pane = document.querySelector('[data-testid="timeline-pane"]');
      if (pane === null) return null;
      if (tlCard.el === null || tlCard.el.parentNode !== pane) {
        tlCard.body = div({ class: "app-tl-card-body" });
        tlCard.el = div({ "data-testid": "timeline-card", class: "app-tl-card", role: "tooltip", hidden: true }, tlCard.body);
        tlCard.el.addEventListener("pointerenter", () => {
          tlCard.onCard = true;
          clearTimeout(tlCard.leaveTimer);
        });
        tlCard.el.addEventListener("pointerover", () => {
          tlCard.onCard = true;
          clearTimeout(tlCard.leaveTimer);
        });
        tlCard.el.addEventListener("pointerleave", () => {
          tlCard.onCard = false;
          tlCardLeaveSoon();
        });
        tlCard.el.addEventListener("wheel", tlCardWheel, { passive: false });
        pane.append(tlCard.el);
      }
      return tlCard.el;
    };
    // The wheel over a card does what it does over the chart, a card that
    // isn't pinned going with the view it moves; a plain turn over a list of
    // the card's own that can still scroll that way scrolls the list.
    const tlScrollsThatWay = (el, sideways, by) => {
      const style = getComputedStyle(el);
      const overflow = sideways ? style.overflowX : style.overflowY;
      if (overflow !== "auto" && overflow !== "scroll") return false;
      const at = sideways ? el.scrollLeft : el.scrollTop;
      const most = sideways ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight;
      return most > 1 && (by < 0 ? at > 0 : at < most - 1);
    };
    const tlCardWheel = (e) => {
      const viewEl = tlViewEl();
      if (viewEl === null) return;
      if (!e.ctrlKey) {
        const sideways = Math.abs(e.deltaX) > Math.abs(e.deltaY);
        const by = sideways ? e.deltaX : e.deltaY;
        for (let n = e.target; n instanceof Element && tlCard.el.contains(n); n = n.parentElement) {
          if (tlScrollsThatWay(n, sideways, by)) return;
        }
      }
      tlWheelOn(viewEl, e);
      if (!tlCard.pinned) tlCardHide();
    };
    // The chart's room for a card: from the foot of the switches' row (the
    // key with it) to the top of the axis, across the pane; never over the
    // scope bar, the switches, the key, the axis, the line's row or the
    // slider. A room too low for any card reaches past the foot, never the top.
    const tlCardRoom = () => {
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 800;
      const bar = document.querySelector(".app-tl-bar-key")?.getBoundingClientRect();
      const axis = document.querySelector(".app-tl-axis")?.getBoundingClientRect();
      const pane = document.querySelector('[data-testid="timeline-pane"]')?.getBoundingClientRect();
      const top = (bar?.bottom ?? 0) + TL_CARD_EDGE_PX;
      const foot = (axis?.top ?? vh) - TL_CARD_EDGE_PX;
      return {
        top,
        bottom: foot - top < TL_CARD_LEAST_ROOM_PX ? vh - TL_CARD_EDGE_PX : foot,
        left: Math.max(0, pane?.left ?? 0) + TL_CARD_EDGE_PX,
        right: Math.min(vw, pane?.right ?? vw) - TL_CARD_EDGE_PX,
      };
    };
    // The card stands by `mark`, whole within the chart, never over it:
    // below where there is room, else above, else beside; where none holds it
    // whole, on the roomier of below and above, scrolling within itself.
    const tlCardPlace = (mark) => {
      const card = tlCard.el;
      const vh = window.innerHeight || 800;
      const room = tlCardRoom();
      const bodyMost = (px) => {
        tlCard.body.style.maxHeight = `${Math.max(0, Math.floor(Math.min(px, vh / 2)) - 2)}px`;
      };
      card.style.maxWidth = `${Math.max(0, Math.min(TL_CARD_MOST_PX, room.right - room.left))}px`;
      bodyMost(room.bottom - room.top);
      const r = mark.getBoundingClientRect();
      let c = card.getBoundingClientRect();
      const w = c.width;
      let h = c.height;
      const mid = r.left + r.width / 2;
      const across = (x) => Math.min(Math.max(x, room.left), Math.max(room.left, room.right - w));
      const down = (y) => Math.min(Math.max(y, room.top), Math.max(room.top, room.bottom - h));
      const belowRoom = room.bottom - (r.bottom + TL_CARD_GAP_PX);
      const aboveRoom = r.top - TL_CARD_GAP_PX - room.top;
      // A card a few pixels higher than its side's room is held to it, so it
      // still stands there, scrolling that little within itself.
      let side;
      if (h <= belowRoom + TL_CARD_SQUEEZE_PX) side = "below";
      else if (h <= aboveRoom + TL_CARD_SQUEEZE_PX) side = "above";
      else if (Math.max(belowRoom, aboveRoom) >= TL_CARD_LEAST_PX) side = belowRoom >= aboveRoom ? "below" : "above";
      else if (r.right + TL_CARD_GAP_PX + w <= room.right) side = "right";
      else side = "left";
      if ((side === "below" || side === "above") && h > (side === "below" ? belowRoom : aboveRoom)) {
        bodyMost(side === "below" ? belowRoom : aboveRoom);
        c = card.getBoundingClientRect();
        h = c.height;
      }
      let left;
      let top;
      if (side === "below") {
        top = r.bottom + TL_CARD_GAP_PX;
        left = across(mid - 20);
      } else if (side === "above") {
        top = r.top - TL_CARD_GAP_PX - h;
        left = across(mid - 20);
      } else if (side === "right") {
        left = r.right + TL_CARD_GAP_PX;
        top = down(r.top + r.height / 2 - 20);
      } else {
        left = Math.max(room.left, r.left - TL_CARD_GAP_PX - w);
        top = down(r.top + r.height / 2 - 20);
      }
      card.setAttribute("data-side", side);
      card.style.left = `${Math.round(left)}px`;
      card.style.top = `${Math.round(top)}px`;
      // The little point towards the mark.
      const point = side === "above" || side === "below" ? Math.min(Math.max(mid - left, 10), Math.max(10, w - 10)) : Math.min(Math.max(r.top + r.height / 2 - top, 10), Math.max(10, h - 10));
      card.style.setProperty("--tl-card-point", `${Math.round(point)}px`);
    };
    const tlCardShow = (mark, pinned = false) => {
      const fill = tlCardFills.get(mark);
      const card = tlCardBox();
      if (fill === undefined || card === null) return;
      tlCardClear();
      if (!tlCardUp() || tlCard.mark !== mark) {
        tlCard.body.replaceChildren(...fill().filter((n) => n !== "" && n !== null));
        tlCard.body.scrollTop = 0;
      }
      tlCard.mark = mark;
      tlCard.key = tlMarkKeyOf(mark);
      tlCard.pinned = pinned;
      card.setAttribute("data-pinned", String(pinned));
      card.hidden = false;
      tlCardPlace(mark);
      tlCardLabels(true);
    };
    const tlCardHide = () => {
      tlCardClear();
      tlCard.mark = null;
      tlCard.key = null;
      tlCard.pinned = false;
      tlCard.onCard = false;
      if (tlCard.el !== null) {
        tlCard.el.hidden = true;
        tlCard.body.replaceChildren();
      }
      tlCardLabels(false);
    };
    const tlCardLeaveSoon = () => {
      clearTimeout(tlCard.leaveTimer);
      tlCard.leaveTimer = setTimeout(() => {
        tlCard.leaveTimer = null;
        if (!tlCard.pinned && !tlCard.onMark && !tlCard.onCard && !tlCard.focus) tlCardHide();
      }, TL_CARD_LEAVE_MS);
    };
    // The view's pointer and focus, read for the marks' cards.
    const tlCardPointerOver = (e) => {
      const mark = tlCardMarkOf(e.target);
      if (mark === null) return;
      tlCard.onMark = true;
      clearTimeout(tlCard.leaveTimer);
      if (tlCardUp() && tlCard.mark === mark) return;
      if (tlCard.pinned && tlCardUp()) return;
      clearTimeout(tlCard.showTimer);
      tlCard.showTimer = setTimeout(() => {
        tlCard.showTimer = null;
        if (mark.isConnected) tlCardShow(mark);
      }, TL_CARD_SHOW_MS);
    };
    const tlCardPointerOut = (e) => {
      const mark = tlCardMarkOf(e.target);
      if (mark === null) return;
      if (e.relatedTarget instanceof Node && mark.contains(e.relatedTarget)) return;
      tlCard.onMark = false;
      clearTimeout(tlCard.showTimer);
      tlCard.showTimer = null;
      if (tlCardUp()) tlCardLeaveSoon();
    };
    const tlCardFocus = (e) => {
      const mark = tlCardMarkOf(e.target);
      if (mark === null) return;
      tlCard.focus = true;
      if (tlCardUp() && tlCard.mark === mark) return;
      // The mark drawn again and its focus set back: its card, pinned or not,
      // is the one standing, kept to its new self.
      if (tlCardUp() && tlCard.mark !== null && !tlCard.mark.isConnected && tlCard.key === tlMarkKeyOf(mark)) {
        tlCard.mark = mark;
        tlCardPlace(mark);
        return;
      }
      if (tlCard.setBack) return;
      tlCardShow(mark);
    };
    const tlCardBlur = (e) => {
      const mark = tlCardMarkOf(e.target);
      if (mark === null) return;
      tlCard.focus = false;
      if (e.relatedTarget instanceof Node && tlCard.el !== null && tlCard.el.contains(e.relatedTarget)) return;
      // A mark taken away by a redraw loses the focus as it goes: its card is
      // left to the redraw, which keeps it to the mark's new self or lets it go.
      queueMicrotask(() => {
        if (!mark.isConnected) return;
        if (tlCard.mark === mark && !tlCard.pinned && !tlCard.onMark && !tlCard.onCard && !tlCard.focus) tlCardHide();
      });
    };
    // A click or Enter on an icon pins its card; a second click lets it go.
    const tlCardPin = (mark) => {
      if (tlCardUp() && tlCard.pinned && tlCard.mark === mark) tlCardHide();
      else tlCardShow(mark, true);
    };
    // Drawn again, the card keeps to its mark's new self, or goes.
    const tlCardAfterDraw = (viewEl) => {
      if (!tlCardUp() || tlCard.mark === null || tlCard.mark.isConnected) return;
      const again = Array.from(viewEl.querySelectorAll(TL_MARK_SELECTOR)).find((m) => tlMarkKeyOf(m) === tlCard.key);
      if (again === undefined || !tlCardFills.has(again)) {
        tlCardHide();
        return;
      }
      tlCard.mark = again;
      tlCardPlace(again);
    };
    // Escape first closes a card, then what it would close without one; a
    // press elsewhere than the card and its mark closes it.
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Escape" || !tlCardUp()) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        tlCardHide();
      },
      true,
    );
    document.addEventListener(
      "pointerdown",
      (e) => {
        if (!tlCardUp()) return;
        const t = e.target;
        if (t instanceof Node && (tlCard.el.contains(t) || (tlCard.mark !== null && tlCard.mark.contains(t)))) return;
        tlCardHide();
      },
      true,
    );

    // A run opens in Runs, a cycle in Workflow; the page opened keeps, in its
    // history entry, the spot the Timeline was left at, so that ← timeline,
    // after a reload too, returns to it: the time and zoom, the scope, the
    // lanes' scroll and where the line was put. The switches and the folded
    // lanes are this browser's, and stay as they were.
    // ← timeline, on the page a run or a cycle was opened on from the
    // Timeline: back to the spot it was left at.
    const TimelineBack = (tab) => () => {
      const back = tlBack.val;
      if (back === null || back.tab !== tab || state.workspaceTab !== tab || state.route.projectKey !== back.projectKey || state.route.overlay !== undefined) {
        return span({ "aria-hidden": "true" });
      }
      return button(
        {
          "data-testid": "timeline-back",
          class: "app-chip app-tl-back",
          onclick: () => {
            tlComingBack = back;
            navigate(`/p/${encodeURIComponent(back.projectKey)}/timeline`, L.timelineAddressOf({ view: back.view, scope: back.scope, fitted: false }));
            queueMicrotask(timelineEnsure);
          },
        },
        "← timeline",
      );
    };
    const tlSpotLeft = (tab) => {
      tlAddressWrite();
      const put = tlLinePutAt();
      return { projectKey: tl.projectKey, tab, view: tlView.rawVal, scope: tlScope.rawVal, line: put, scroll: tlRoomTop };
    };
    const tlLeaveFor = (tab) => {
      const back = tlSpotLeft(tab);
      tlCardHide();
      selectWorkspaceTab(tab);
      history.replaceState({ ...(history.state ?? {}), timelineBack: back }, "", location.pathname + location.search);
      tlBack.val = back;
    };
    const tlOpenRun = (r) => {
      tlLeaveFor("Runs");
      setTimeout(() => {
        const card = Array.from(document.querySelectorAll('[data-testid="event-card"]')).find((el) => el.getAttribute("data-run-id") === r.id);
        card?.scrollIntoView?.({ block: "center" });
      }, 0);
    };
    const tlOpenCycle = (c) => {
      tlLeaveFor("Workflow");
      revealCycleRow(c.cycleId, c.cr);
    };
    // What each kind of mark's card says.
    const tlPlural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    const tlCardOfRun = (r) => () => {
      const f = L.timelineRunFacts(r);
      const counted =
        f.total === null ? "tests unknown" : f.failed === null ? `${f.total} tests, passes and failures unknown` : `${f.passed} passed, ${f.failed} failed of ${f.total}`;
      return [
        tlCardHead(tlCardAt(r.at), `${f.suite} run ${TL_OUTCOME_WORDS[f.outcome] ?? f.outcome}`),
        tlCardLine(counted),
        tlCardLine(f.lengthMs === null ? "length unknown" : `took ${L.timelineDurationWords(f.lengthMs)}`),
        tlCardLine(`by ${f.agentId}`),
        tlCardFaint(`${f.cycleId === null ? "cycle unknown" : `cycle ${f.cycleId}`} · ${f.cr ?? "CR unknown"}`),
      ];
    };
    const tlCardOfSession = (s) => () => {
      const f = L.timelineSessionFacts(s, [...tl.runs.values()], Date.now());
      const cap = f.capUsd === null ? ", no cap" : ` of a ${fmtUsd(f.capUsd)} cap`;
      return [
        tlCardHead(`${f.role} session`, f.agentId),
        tlCardLine(f.model ?? "model unknown"),
        tlCardLine(`${tlCardAt(f.startedAt)} – ${f.endedAt === null ? "running" : tlCardAt(f.endedAt)}`),
        tlCardLine(f.ended === "running" ? "still running" : `ended ${TL_STATE_WORDS[f.ended] ?? f.ended}`),
        tlCardLine(`${tlCardCost(f.cost)}${cap}`),
        tlCardLine(`${tlPlural(f.runs, "run", "runs")}, ${f.failed} failed`),
        s.cr === undefined ? "" : tlCardFaint(`${s.cycleId === undefined ? "" : `cycle ${s.cycleId} · `}${s.cr}`),
      ];
    };
    const tlCardOfState = (st) => () => {
      const s = tl.sessions.get(st.session);
      return [tlCardHead(tlCardAt(st.at), `state ${st.state}`), tlCardLine(s === undefined ? "session unknown" : `${s.role} session ${s.agentId}`)];
    };
    const tlCardOfEvent = (e) => () => [
      tlCardHead(tlCardAt(e.at), e.type, e.cr ?? ""),
      tlCardLine(typeof e.text === "string" && e.text !== "" ? e.text : "no words"),
      tlCardFaint(e.reporter ?? "reporter unknown"),
    ];
    const tlCardOfGate = (g) => () => [tlCardHead(tlCardAt(g.at), `gate ${g.outcome}`, g.cr ?? ""), tlCardLine(g.cr === undefined ? "CR unknown" : `of ${g.cr}`)];
    const tlCardOfCycle = (c) => () => [
      tlCardHead(`cycle ${c.cycleId}`, c.kind),
      tlCardLine(`of ${c.cr}`),
      tlCardLine(`${tlCardAt(c.startedAt)} – ${c.endedAt === undefined ? "running" : tlCardAt(c.endedAt)}`),
      tlCardFaint("a click opens it in Workflow"),
    ];
    const tlCardOfMerge = (m) => () => [tlCardHead(`${m.cr} merged`), tlCardLine(tlCardAt(m.at)), tlCardFaint(`commit ${m.commit ?? "unknown"}`)];
    // A far CR's shape: the words its title gave, laid out.
    const tlCardOfCrWork = (head, lines) => () => tlCardOfWords(head, ...lines);
    // A party of a message, by address and project.
    const tlPartyWords = (p) => `${tlOutside(p.address)} (${tlOutside(p.project)})`;
    const tlCardOfMessage = (ref) => () => {
      const held = [...tl.messages.values()];
      const m = tl.messages.get(`${ref.store}:${ref.id}`);
      if (m === undefined) return [tlCardHead("message"), tlCardLine("no longer held")];
      const f = L.timelineMessageFacts(m, held);
      const v = tlView.val;
      const keys = new Map();
      for (const p of [m.from, ...(m.recipients ?? [])]) {
        if (p.external !== true && typeof p.projectKey === "string" && p.projectKey !== tl.projectKey && !keys.has(p.projectKey)) keys.set(p.projectKey, p);
      }
      const links = v === null ? [] : [...keys.entries()].map(([key, p]) => {
        const pathname = `/p/${encodeURIComponent(key)}/timeline`;
        const search = `?since=${Math.round(v.since)}&until=${Math.round(v.until)}`;
        return tlCardLine(
          a(
            {
              "data-testid": "timeline-card-project",
              class: "app-tl-card-link",
              href: `${pathname}${search}`,
              onclick: (e) => {
                if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                tlCardHide();
                navigate(pathname, search);
              },
            },
            tlText(`${tlOutside(p.project)}'s Timeline at this time ↗`),
          ),
        );
      });
      return [
        tlCardHead(tlCardAt(f.at), "message"),
        div({ "data-testid": "timeline-card-subject", class: "app-tl-card-line app-tl-card-subject" }, f.subject),
        tlCardLine(`from ${tlPartyWords(f.from)}`),
        tlCardLine(f.to.length === 0 ? "to nobody named" : `to ${f.to.map(tlPartyWords).join(", ")}`),
        f.cc.length === 0 ? "" : tlCardLine(`copy to ${f.cc.map(tlPartyWords).join(", ")}`),
        f.answers === null ? "" : tlCardLine(f.answers.subject === null ? "answers an earlier message" : `answers "${tlOutside(f.answers.subject)}"`),
        tlCardLine(f.answeredAt === null ? "no answer on record" : `first answered ${tlCardAt(f.answeredAt)}`),
        ...links,
        tlCardFaint("the board keeps no message's text"),
      ];
    };
    const tlCardOfHandoff = (link) => () => {
      const f = L.timelineHandoffFacts(link, [...tl.sessions.values()]);
      const name = (id) => tlLaneName(tlLaneOf(id));
      if (f.kind === "start") {
        return [tlCardHead(tlCardAt(f.at), "start"), tlCardLine(`${name(f.who)} starts ${f.whom ?? "an agent unknown"}`), tlCardLine(`as ${f.role ?? "a role unknown"}`)];
      }
      return [
        tlCardHead(tlCardAt(f.at), "report back"),
        tlCardLine(`${f.who ?? "an agent unknown"} reports to ${name(f.whom)}`),
        tlCardLine(`ended ${f.ended === null ? "unknown" : (TL_STATE_WORDS[f.ended] ?? f.ended)}`),
        tlCardLine(f.lengthMs === null ? "length unknown" : `ran ${L.timelineDurationWords(f.lengthMs)}`),
        tlCardLine(tlCardCost(f.cost)),
      ];
    };
    const tlCardOfLinks = (g, folded) => () => {
      const f = L.timelineLinkFacts(g);
      const name = (id) => tlLinkLaneName(id, folded);
      return [
        tlCardHead(`${f.toCount} to ${name(f.to)}`, f.fromCount > 0 ? `${f.fromCount} to ${name(f.from)}` : ""),
        tlCardLine(`${TL_LINK_KINDS_WORDS[f.kind] ?? f.kind}, ${tlCardAt(f.first)} – ${tlCardAt(f.last)}`),
        div(
          { class: "app-tl-card-items" },
          f.items.map((i) =>
            div(
              { "data-testid": "timeline-card-item", "data-at": i.at, class: "app-tl-card-item" },
              tlText(`${tlCardAt(i.at)} → ${name(i.to)}${i.subject === null ? "" : `: ${tlOutside(i.subject)}`}`),
            ),
          ),
        ),
        tlCardFaint("a click on the arrow parts them"),
      ];
    };

    // The events' icons, as the storyboard draws them: each on a 16 × 16
    // ground, drawn with lines so that the shape alone tells the kind.
    const TL_ICONS = {
      "gate-failed": ["#f87171", ["M8 1.5 13.5 3.6V8c0 3.4-2.4 5.6-5.5 6.6C4.9 13.6 2.5 11.4 2.5 8V3.6Z", "M5.9 5.9 10.1 10.1M10.1 5.9 5.9 10.1"]],
      question: ["#fbbf24", ["M2 2.5H14V11H7.5L4.5 14V11H2Z", "M6.3 5.5C6.3 3.8 9.7 3.9 9.7 5.7 9.7 6.9 8 6.8 8 8", "M8 9.3V9.5"]],
      ruling: ["#ff7a1a", ["M6.2 2 10.8 6.6M4.6 3.6 9.2 8.2M5.4 2.8 8.2 0.9 12 4.7 10 7.4", "M8.5 6 14 12.6", "M1.5 14.5H9"]],
      decision: ["#ff7a1a", ["M8 14.5V9L3.2 4.2M8 9 12.8 4.2", "M3 7.2V4H6.2M9.8 4H13V7.2"]],
      "gate-passed": ["#4ade80", ["M8 1.5 13.5 3.6V8c0 3.4-2.4 5.6-5.5 6.6C4.9 13.6 2.5 11.4 2.5 8V3.6Z", "M5.4 8 7.3 9.9 10.7 6"]],
      note: ["#94a3b8", ["M3.5 1.5H9.5L12.5 4.5V14.5H3.5Z", "M5.7 7H10.3M5.7 9.5H10.3M5.7 12H8.5"]],
      other: ["#94a3b8", ["M4 14.5V2H12L10 5 12 8H4"]],
    };
    const TL_ICON_WORDS = {
      "gate-failed": "gate failed",
      question: "question asked",
      ruling: "ruling",
      decision: "decision",
      "gate-passed": "gate passed",
      note: "note",
      other: "any other word",
    };
    // As wide as the join's reach, so icons that stand apart never overlap.
    const TL_ICON_PX = L.TIMELINE_ICON_PX;
    // A lane with events is one line of icons higher.
    const TL_ICON_LINE_PX = 20;
    const tlIconColour = (icon) => (TL_ICONS[icon] ?? TL_ICONS.other)[0];
    const TimelineIcon = (icon, size = TL_ICON_PX) => {
      const [colour, paths] = TL_ICONS[icon] ?? TL_ICONS.other;
      return svg.svg(
        {
          class: "app-tl-icon-svg",
          width: size,
          height: size,
          viewBox: "0 0 16 16",
          fill: "none",
          stroke: colour,
          "stroke-width": "1.5",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          "aria-hidden": "true",
        },
        paths.map((d) => svg.path({ d })),
      );
    };
    // A flag's kind in a card: an event's type as it was given, a gate's outcome.
    const tlFlagKind = (f) => (f.kind === "gate" ? `gate ${f.outcome}` : f.type);
    const tlCardOfFlags = (group) => () => [
      tlCardHead(`${group.flags.length} events`, `${tlCardAt(group.at)} – ${tlCardAt(group.last)}`),
      div(
        { class: "app-tl-card-items" },
        group.flags.map((f) => {
          const icon = L.timelineFlagIcon(f);
          return div(
            { "data-testid": "timeline-card-item", "data-at": f.at, "data-icon": icon, class: "app-tl-card-item app-tl-card-flag" },
            TimelineIcon(icon, 12),
            span({ class: "app-tl-card-flag-when", style: `color:${tlIconColour(icon)}` }, `${tlCardAt(f.at)} · ${tlFlagKind(f)}`),
            f.kind === "event" && typeof f.text === "string" && f.text !== "" ? span({ class: "app-tl-card-flag-words" }, ` ${f.text}`) : "",
          );
        }),
      ),
      button(
        {
          "data-testid": "timeline-card-zoom",
          class: "app-tl-card-zoom",
          onclick: () => {
            tlCardHide();
            tlFitFlags(group);
          },
        },
        "zoom in to part them",
      ),
    ];
    // The view fitted to a joined icon's events, never under the closest zoom.
    const tlFitFlags = (group) => {
      const width = Math.max(L.TIMELINE_LEAST_MS, Math.round((group.last - group.at) * 2));
      const since = Math.round((group.at + group.last) / 2 - width / 2);
      tlView.val = { since, until: since + width };
      timelineReadView();
    };

    // A run: a tick under its session's line where it finished, its outcome
    // in words.
    const TimelineRunTick = (r, now, left, top) => {
      const words = `${r.kind} run ${TL_OUTCOME_WORDS[r.outcome] ?? r.outcome} at ${tlAt(r.at, now)}, ${r.agentId}`;
      return tlCardFor(
        span({
          "data-testid": "timeline-run",
          "data-run-id": r.id,
          "data-at": r.at,
          "data-kind": r.kind,
          "data-outcome": r.outcome,
          class: `app-tl-run app-tl-${r.outcome}`,
          style: `left:${left}%;top:${top}px`,
          "aria-label": words,
          role: "link",
          onclick: () => tlOpenRun(r),
        }),
        tlCardOfRun(r),
      );
    };

    // A point on a lane's line, centred on its time.
    const TimelinePoint = (attrs, cls, glyph, words, left, top) =>
      span({ ...attrs, class: `app-tl-point ${cls}`, style: `left:${left}%;top:${top}px`, "aria-label": words, role: "img" }, glyph);

    // By keyboard the view is one stop, a mark; the arrows walk the marks a
    // lane holds, in time order, and from lane to lane; a mark reached off
    // the view brings the view to it. A mark is known by its key, which
    // survives a redraw.
    const TL_MARK_SELECTOR = ["timeline-session", "timeline-run", "timeline-state", "timeline-event", "timeline-gate", "timeline-flags", "timeline-link", "timeline-cr-work"]
      .map((t) => `[data-testid="${t}"]`)
      .join(",");
    const tlStateKey = (session, at, st) => `${session}@${at}@${st}`;
    const tlMarkKeyOf = (el) => {
      const testid = el.getAttribute("data-testid");
      if (testid === "timeline-link") {
        return tlLinkKey(el.getAttribute("data-kind"), el.getAttribute("data-from"), el.getAttribute("data-to"), el.getAttribute("data-at"));
      }
      if (testid === "timeline-state") {
        return `${testid}|${tlStateKey(el.getAttribute("data-session-id"), el.getAttribute("data-at"), el.getAttribute("data-state"))}`;
      }
      if (testid === "timeline-flags" || testid === "timeline-cr-work") {
        const lane = el.closest('[data-testid="timeline-lane"]')?.getAttribute("data-lane") ?? "";
        return testid === "timeline-flags" ? tlFlagsKey(lane, el.getAttribute("data-at")) : tlCrWorkKey(lane, el.getAttribute("data-cr"), el.getAttribute("data-start"));
      }
      const id = el.getAttribute("data-session-id") ?? el.getAttribute("data-run-id") ?? el.getAttribute("data-event-id") ?? el.getAttribute("data-gate-id");
      return `${testid}|${id}`;
    };
    const tlFlagsKey = (lane, at) => `timeline-flags|${lane}|${at}`;
    const tlCrWorkKey = (lane, cr, start) => `timeline-cr-work|${lane}|${cr}|${start}`;
    // The marks a lane holds, drawn or not, in time order.
    // Far out, a far CR's work is walked by its shapes alone; the events by
    // their icons as drawn.
    const tlLaneMarks = (laneId, now) => {
      const out = [];
      const view = tlView.val;
      const { far, works } = view === null ? { far: new Set(), works: [] } : tlFarOf(view, now);
      const crOf = (sessionId) => tl.sessions.get(sessionId)?.cr;
      for (const s of tl.sessions.values()) {
        if (s.lane === laneId && !far.has(s.cr)) out.push({ key: `timeline-session|${s.id}`, at: s.startedAt, end: s.endedAt ?? now });
      }
      for (const r of tl.runs.values()) if (r.lane === laneId && !far.has(r.cr)) out.push({ key: `timeline-run|${r.id}`, at: r.at, end: r.at });
      for (const x of tl.states.values()) {
        if (x.lane === laneId && !far.has(crOf(x.session))) out.push({ key: `timeline-state|${tlStateKey(x.session, x.at, x.state)}`, at: x.at, end: x.at });
      }
      for (const g of works) if (g.lane === laneId) out.push({ key: tlCrWorkKey(laneId, g.cr, g.startedAt), at: g.startedAt, end: g.endedAt });
      for (const f of tl.flagMarks ?? []) if (f.lane === laneId) out.push({ key: f.key, at: f.at, end: f.at });
      for (const l of tl.linkMarks) if (l.lane === laneId) out.push({ key: l.key, at: l.at, end: l.end });
      return out.sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    };
    // The mark with `key` takes the focus: in place when the view shows it,
    // else once the view is brought to it.
    const tlFocusMark = (viewEl, mark) => {
      tl.focusKey = mark.key;
      const view = tlView.val;
      if (view === null) return;
      const shown = mark.end > mark.at ? mark.at < view.until && mark.end > view.since : mark.at >= view.since && mark.at <= view.until;
      if (shown) {
        const el = Array.from(viewEl.querySelectorAll(TL_MARK_SELECTOR)).find((m) => tlMarkKeyOf(m) === mark.key);
        if (el !== undefined) {
          for (const m of viewEl.querySelectorAll('[tabindex="0"]')) m.setAttribute("tabindex", "-1");
          el.setAttribute("tabindex", "0");
          el.focus();
          return;
        }
      }
      const width = view.until - view.since;
      const centre = mark.at > view.until ? mark.at : mark.end < view.since ? mark.end : mark.at;
      const since = centre - Math.floor(width / 2);
      tl.focusReveal = mark.key;
      tlView.val = { since, until: since + width };
      timelineReadView();
    };
    // A mark that takes the focus, however it came (a click, Tab, focus(), the
    // arrows), is the one the focus is on, and the view's one stop; the view
    // itself taking it is on none.
    const tlMarkFocus = (e) => {
      const viewEl = e.currentTarget;
      if (e.target === viewEl) {
        tl.focusKey = null;
        return;
      }
      const mark = e.target instanceof Element ? e.target.closest(TL_MARK_SELECTOR) : null;
      if (mark === null || !viewEl.contains(mark)) return;
      tl.focusKey = tlMarkKeyOf(mark);
      for (const m of viewEl.querySelectorAll(TL_MARK_SELECTOR)) if (m !== mark && m.getAttribute("tabindex") === "0") m.setAttribute("tabindex", "-1");
      mark.setAttribute("tabindex", "0");
    };
    const tlOnKeydown = (e) => {
      const viewEl = e.currentTarget;
      const target = e.target instanceof Element ? e.target.closest(TL_MARK_SELECTOR) : null;
      const view = tlView.val;
      if (view === null) return;
      const width = view.until - view.since;
      const scroll = (by) => {
        tlView.val = { since: view.since + by, until: view.until + by };
        timelineReadView();
      };
      if (e.key === "PageDown") scroll(Math.round(width * 0.8));
      else if (e.key === "PageUp") scroll(-Math.round(width * 0.8));
      else if (e.key === "+" || e.key === "=") void timelineZoom("in");
      else if (e.key === "-" || e.key === "_" || e.key === "−") void timelineZoom("out");
      else if (e.key === "Enter" && target !== null) {
        // Enter does what a click does: an icon pins its card, a far CR's
        // shape fits the view to its CR, a run opens in Runs.
        const testid = target.getAttribute("data-testid");
        if (["timeline-event", "timeline-gate", "timeline-flags"].includes(testid)) tlCardPin(target);
        else if (testid === "timeline-cr-work") void timelineFit({ kind: "cr", cr: target.getAttribute("data-cr") });
        else if (testid === "timeline-run" && tl.runs.has(target.getAttribute("data-run-id"))) tlOpenRun(tl.runs.get(target.getAttribute("data-run-id")));
        else return;
      } else if (target !== null && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
        const now = Date.now();
        // A link is walked on its receiver's lane.
        const laneEl = target.closest('[data-testid="timeline-lane"]');
        const lane = laneEl !== null ? laneEl.getAttribute("data-lane") : target.getAttribute("data-testid") === "timeline-link" ? target.getAttribute("data-to") : null;
        if (lane === null) return;
        const key = tlMarkKeyOf(target);
        const marks = tlLaneMarks(lane, now);
        const here = marks.findIndex((m) => m.key === key);
        const at = here >= 0 ? marks[here].at : Number(target.getAttribute("data-at") ?? target.getAttribute("data-start"));
        let next = null;
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          const i = here + (e.key === "ArrowLeft" ? -1 : 1);
          if (here >= 0 && i >= 0 && i < marks.length) next = marks[i];
        } else {
          // From lane to lane the view stays put where it can: the nearest
          // mark in view to where the focus stood in it, else the nearest.
          const lanes = Array.from(viewEl.querySelectorAll('[data-testid="timeline-lane"]')).map((l) => l.getAttribute("data-lane"));
          const step = e.key === "ArrowUp" ? -1 : 1;
          const from = Math.min(Math.max(at, view.since), view.until);
          const inView = (m) => m.at < view.until && m.end >= view.since;
          const distance = (m) => (inView(m) ? 0 : 1e15) + Math.abs(Math.min(Math.max(from, m.at), m.end) - from);
          for (let i = lanes.indexOf(lane) + step; i >= 0 && i < lanes.length && next === null; i += step) {
            for (const m of tlLaneMarks(lanes[i], now)) if (next === null || distance(m) < distance(next)) next = m;
          }
        }
        e.preventDefault();
        if (next !== null) tlFocusMark(viewEl, next);
        return;
      } else return;
      e.preventDefault();
    };
    // The view's one stop: the mark the focus was on when drawn, else the
    // first drawn. When the focus was in the view, it is set back on that
    // mark, or, the mark gone, on the view itself, never on another mark; set
    // back, it scrolls nothing, the lanes staying where the reader left them.
    // A mark the arrows went to off the view alone is brought into sight.
    const tlSetStop = (viewEl, hadFocus, final) => {
      const marks = Array.from(viewEl.querySelectorAll(TL_MARK_SELECTOR));
      for (const m of marks) m.setAttribute("tabindex", "-1");
      const kept = marks.find((m) => tlMarkKeyOf(m) === tl.focusKey);
      const stop = kept ?? marks[0];
      if (stop !== undefined) stop.setAttribute("tabindex", "0");
      // Until the last slice is drawn, the mark the focus was on may be
      // still to come.
      if (!hadFocus || (kept === undefined && !final)) return;
      const reveal = kept !== undefined && tl.focusReveal === tl.focusKey;
      if (final || reveal) tl.focusReveal = null;
      if (kept === undefined) tl.focusKey = null;
      const target = kept ?? viewEl;
      const refocus = (again) => {
        if (target.isConnected) {
          // A mark the arrows went to takes the focus now for the first time, its card with it.
          tlCard.setBack = !reveal;
          try {
            target.focus({ preventScroll: !reveal });
          } finally {
            tlCard.setBack = false;
          }
        } else if (again) setTimeout(() => refocus(false), 0);
      };
      queueMicrotask(() => refocus(true));
    };

    // The nodes one task draws: a view that holds more is drawn in slices,
    // one task each, so the page never stops for long; a slice of a view
    // drawn again since is dropped.
    const TL_DRAW_SLICE = 2000;
    let tlDrawGen = 0;
    const tlDrawMarks = (viewEl, draws, hadFocus) => {
      const gen = (tlDrawGen += 1);
      const slice = (from) => {
        if (gen !== tlDrawGen) return;
        // Each slice stands in a box of its own on each lane it draws on, so
        // what a lane already holds is not styled again.
        const boxes = new Map();
        let to = from;
        for (let drawn = 0; to < draws.length && drawn < TL_DRAW_SLICE; to++) {
          const { laneEl, make, weight } = draws[to];
          if (!boxes.has(laneEl)) boxes.set(laneEl, div({ class: "app-tl-slice" }));
          boxes.get(laneEl).append(make());
          drawn += weight;
        }
        for (const [laneEl, box] of boxes) laneEl.append(box);
        const final = to >= draws.length;
        tlSetStop(viewEl, hadFocus, final);
        // Each slice is styled and laid out in its own task, read here,
        // so a frame is left only its paint.
        if (viewEl.isConnected) void viewEl.offsetHeight;
        if (!final) setTimeout(() => slice(to), 0);
        else if (viewEl.isConnected) tlAfterDraw(viewEl);
        else setTimeout(() => tlAfterDraw(viewEl), 0);
      };
      slice(0);
    };

    // Far out, one role's work on one CR: a rising shape as long as it
    // worked, as tall as it spent against the most any shape in view spent,
    // its cost, its runs and how many failed in words beneath; a flat grey
    // box with a dashed edge where none of its cost is known. A shape is
    // never narrower than a few pixels, its start kept true.
    // A cost said in plain words, its billing and its source with it.
    const tlCostSaid = (c) => {
      const billing = costBilling(c);
      return `${fmtUsd(c.usd)}${billing === "true" ? " notional" : billing === "unknown" ? " billing unknown" : ""}${c.source === "harness" ? " harness's" : ""}`;
    };
    const TimelineCrWork = (g, now, x, clip, top, tallest) => {
      const spend = L.timelineLaneSpend(g.sessions);
      const usd = spend.costs.reduce((sum, c) => sum + c.usd, 0);
      const priced = spend.costs.length > 0;
      const c0 = clip(g.startedAt);
      const c1 = Math.max(clip(g.endedAt), c0 + 1);
      const height = priced ? Math.max(8, Math.round((usd / Math.max(tallest, 0.01)) * 30)) : 22;
      const laneName = tlLaneName(tlLaneOf(g.lane));
      const costSaid = `${priced ? spend.costs.map(tlCostSaid).join(" · ") : "cost unknown"}${priced && spend.unpriced > 0 ? ", some cost unknown" : ""}`;
      const runsSaid = `${g.runs} ${g.runs === 1 ? "run" : "runs"}${g.failed > 0 ? `, ${g.failed} failed` : ""}`;
      const statesSaid = Object.entries(g.states ?? {}).map(([st, n]) => `${n} ${st}`);
      const span_ = `${tlAt(g.startedAt, now)} – ${tlAt(g.endedAt, now)}`;
      const words = `${g.cr}, ${laneName}: ${span_}, ${costSaid}, ${runsSaid}${statesSaid.map((s) => `, ${s}`).join("")}`;
      // Filled only while the role was at work: each stretch of it rises by
      // its share of the cost, and a pause between them is empty and level.
      const shapeMs = Math.max(1, g.endedAt - g.startedAt);
      const within = (t) => ((Math.min(Math.max(t, g.startedAt), g.endedAt) - g.startedAt) / shapeMs) * 100;
      const worked = L.timelineWorkedStretches(g.sessions, now);
      const pxPerPct = tlViewPx / 100;
      const pauses = [];
      const areas = [];
      let reached = 0;
      worked.forEach((w, i) => {
        const rise = w.share;
        areas.push(`M${within(w.since)} 100 L${within(w.since)} ${100 - reached * 100} L${within(w.until)} ${100 - (reached + rise) * 100} L${within(w.until)} 100 Z`);
        reached += rise;
        const next = worked[i + 1];
        if (next !== undefined && (x(clip(next.since)) - x(clip(w.until))) * pxPerPct >= 1) pauses.push({ since: w.until, until: next.since, level: reached });
      });
      const el = div(
        {
          "data-testid": "timeline-cr-work",
          "data-cr": g.cr,
          "data-start": g.startedAt,
          "data-end": g.endedAt,
          class: `app-tl-cr-work${priced ? "" : " app-tl-cr-work-unknown"}`,
          "aria-label": words,
          role: "button",
          tabindex: "-1",
          onclick: () => void timelineFit({ kind: "cr", cr: g.cr }),
          style: `left:${x(c0)}%;width:max(4px, ${x(c1) - x(c0)}%);top:${top}px`,
        },
        priced
          ? svg.svg(
              { class: "app-tl-cr-work-rise", viewBox: "0 0 100 100", preserveAspectRatio: "none", "aria-hidden": "true", style: `height:${height}px` },
              areas.map((d) => svg.path({ d, class: "app-tl-cr-work-area" })),
            )
          : div({ class: "app-tl-cr-work-box", "aria-hidden": "true" }),
        pauses.map((p) =>
          div({
            "data-testid": "timeline-cr-work-pause",
            "data-start": p.since,
            "data-end": p.until,
            class: `app-tl-cr-work-pause${priced ? "" : " app-tl-cr-work-pause-unknown"}`,
            "aria-hidden": "true",
            style: `left:${within(p.since)}%;width:${within(p.until) - within(p.since)}%;height:${priced ? Math.round(p.level * height) : 22}px`,
          }),
        ),
        div(
          { class: "app-tl-cr-work-words" },
          spend.costs.map((c) =>
            div(
              { "data-testid": "timeline-cr-work-cost", "data-cost-source": c.source, "data-notional": costBilling(c), class: "app-tl-cr-work-cost", title: costTitle(c) },
              fmtUsd(c.usd),
            ),
          ),
          spend.unpriced > 0
            ? div({ "data-testid": "timeline-cr-work-unpriced", "data-count": spend.unpriced, class: "app-tl-cr-work-unpriced" }, "cost unknown")
            : // A shape of runs alone, no session of it kept: its cost unknown too.
              g.sessions.length === 0
              ? div({ "data-testid": "timeline-cr-work-cost-unknown", class: "app-tl-cr-work-unpriced" }, "cost unknown")
              : "",
          div({ "data-testid": "timeline-cr-work-runs", "data-count": g.runs }, `${g.runs} ${g.runs === 1 ? "run" : "runs"}`),
          g.failed > 0 ? div({ "data-testid": "timeline-cr-work-failed", "data-count": g.failed, class: "app-tl-failed" }, `${g.failed} failed`) : "",
        ),
      );
      return tlCardFor(el, tlCardOfCrWork([g.cr, laneName], [span_, costSaid, runsSaid, ...statesSaid, "a click fits the view to it"]));
    };

    // How many characters wide a shape's words stand.
    const tlCrWorkChars = (g) => {
      const spend = L.timelineLaneSpend(g.sessions);
      const widest = spend.costs.map((c) => fmtUsd(c.usd).length);
      return Math.max(12, `${g.runs} runs`.length, ...widest);
    };

    // Close in, a run whose length was reported: a bar from its start to its
    // finish, its suite and result in words beneath and how long it took.
    const TimelineRunBar = (r, now, x, top) => {
      const start = L.timelineRunStart(r);
      const result = L.timelineRunResultWords(r) ?? `${r.kind} run ${TL_OUTCOME_WORDS[r.outcome] ?? r.outcome}`;
      const length = L.timelineDurationWords(r.durationMs);
      const words = `${result}, ${length}, ${tlAt(start, now)} – ${tlAt(r.at, now)}, ${r.agentId}`;
      const el = div(
        {
          "data-testid": "timeline-run",
          "data-run-id": r.id,
          "data-at": r.at,
          "data-start": start,
          "data-duration-ms": r.durationMs,
          "data-kind": r.kind,
          "data-outcome": r.outcome,
          class: `app-tl-run-bar app-tl-${r.outcome}`,
          style: `left:${x(start)}%;width:${x(r.at) - x(start)}%;top:${top}px`,
          "aria-label": words,
          role: "link",
          onclick: () => tlOpenRun(r),
        },
        div({ class: "app-tl-run-bar-words" }, div({ class: "app-tl-run-bar-result" }, result), div({ class: "app-tl-run-bar-length" }, length)),
      );
      return tlCardFor(el, tlCardOfRun(r));
    };

    // Events on one line above their lane: an icon alone for each, those too
    // close to tell apart one icon with their number, the most pressing of
    // them shown. A click or Enter pins its card.
    const TimelineFlags = (group, now, left, top) => {
      const one = group.flags.length === 1 ? group.flags[0] : null;
      const words =
        one !== null
          ? `${tlFlagWords(one)}, at ${tlAt(one.at, now)}${one.cr === undefined ? "" : `, ${one.cr}`}`
          : `${group.flags.length} events, ${tlAt(group.at, now)} – ${tlAt(group.last, now)}: ${TL_ICON_WORDS[group.icon]} the most pressing`;
      const attrs =
        one === null
          ? { "data-testid": "timeline-flags", "data-at": group.at, "data-count": group.flags.length }
          : one.kind === "gate"
            ? { "data-testid": "timeline-gate", "data-gate-id": one.id, "data-at": one.at, "data-outcome": one.outcome }
            : { "data-testid": "timeline-event", "data-event-id": one.id, "data-at": one.at };
      const el = div(
        {
          ...attrs,
          "data-icon": group.icon,
          class: `app-tl-icon app-tl-icon-${group.icon}`,
          style: `left:${left}%;top:${top}px`,
          "aria-label": words,
          role: "button",
          tabindex: "-1",
          onclick: (e) => tlCardPin(e.currentTarget),
        },
        TimelineIcon(group.icon),
        one === null
          ? span({ "data-testid": "timeline-flags-count", class: "app-tl-icon-count", style: `color:${tlIconColour(group.icon)}` }, L.timelineFlagsNumber(group.flags.length))
          : "",
      );
      return tlCardFor(el, one === null ? tlCardOfFlags(group) : one.kind === "gate" ? tlCardOfGate(one) : tlCardOfEvent(one));
    };

    // A link: an arrow from its sender's row to its receiver's, its head at
    // who received it and its foot at who sent it. A start is orange and
    // solid, a report back blue and dashed, both bending gently from the
    // sender's moment to the receiver's; a message purple and dotted,
    // straight. Arrows too close to tell apart are one, at the first's place,
    // their number beside its head; a click or Enter fits the view to them.
    // Joined both ways, it has a head at each end and no foot, beside each
    // head the number that arrive there. Only the line and the heads take
    // the pointer.
    const TL_LINK_BEND_PX = 10;
    const TL_LINK_PAD_PX = 8;
    const TL_LINK_HEAD_PX = 7;
    const TL_LINK_KINDS_WORDS = { start: "starts", report: "reports back", message: "messages" };
    const TL_LINK_SUBJECTS = 10;
    const tlLinkKey = (kind, from, to, at) => `timeline-link|${kind}|${from}|${to}|${at}`;
    // A lane as the page names it: the folded lane of other projects by its
    // number, as its fold says.
    const tlLinkLaneName = (id, folded) => (id === "projects" ? `${folded} other projects` : tlLaneName(tlLaneOf(id)));
    // How many of a group arrive at its first's receiver, and how many at
    // its sender: a group both ways has some at each.
    const tlLinkArrivals = (g) => {
      const atTo = g.links.filter((l) => l.to === g.to).length;
      return { atTo, atFrom: g.links.length - atTo };
    };
    const tlLinkWords = (g, now, folded) => {
      const first = g.links[0].link;
      const n = g.links.length;
      const name = (id) => tlLinkLaneName(id, folded);
      if (n === 1) {
        const from = name(first.from);
        const to = name(first.to);
        const at = tlAt(first.at, now);
        if (first.kind === "start") return `start: ${from} starts an agent on ${to} at ${at}`;
        if (first.kind === "report") return `report back from ${from} to ${to} at ${at}`;
        return `message from ${from} to ${to}${first.cc === true ? ", in copy," : ""} at ${at}: ${first.subject === undefined || first.subject === null ? "" : tlOutside(first.subject)}`;
      }
      const { atTo, atFrom } = tlLinkArrivals(g);
      const more = (count) => (count > TL_LINK_SUBJECTS ? `; and ${count - TL_LINK_SUBJECTS} more` : "");
      if (atFrom > 0) {
        // Both ways: how many arrive at each end, then each subject with the
        // lane it went to.
        const subjects = g.kind === "message" ? g.links.map((l) => `→ ${name(l.to)}: ${l.link.subject === undefined || l.link.subject === null ? "" : tlOutside(l.link.subject)}`) : [];
        return `${atTo} to ${name(g.to)}, ${atFrom} to ${name(g.from)}, ${TL_LINK_KINDS_WORDS[g.kind]} both ways, ${tlAt(g.at, now)} to ${tlAt(g.last, now)}${
          subjects.length > 0 ? `: ${subjects.slice(0, TL_LINK_SUBJECTS).join("; ")}${more(subjects.length)}` : ""
        }; open to part them`;
      }
      const subjects = g.kind === "message" ? g.links.map((l) => (l.link.subject === undefined || l.link.subject === null ? "" : tlOutside(l.link.subject))) : [];
      const named = subjects.slice(0, TL_LINK_SUBJECTS).join("; ");
      return `${n} ${TL_LINK_KINDS_WORDS[g.kind]} from ${name(g.from)} to ${name(g.to)}, ${tlAt(g.at, now)} – ${tlAt(g.last, now)}${
        subjects.length > 0 ? `: ${named}${more(subjects.length)}` : ""
      }; open to part them`;
    };
    // The view fitted to a joined arrow's own span, with room at both sides,
    // never under the closest zoom; one no zoom parts stays as it is.
    const tlFitLinks = (g) => {
      if (g.links.length < 2 || g.last <= g.at) return;
      const width = Math.max(L.TIMELINE_LEAST_MS, Math.round((g.last - g.at) * 2));
      const since = Math.round((g.at + g.last) / 2 - width / 2);
      tlView.val = { since, until: since + width };
      timelineReadView();
    };
    const TimelineLink = (g, fromGeom, toGeom, now, pxOf, folded) => {
      const first = g.links[0].link;
      const count = g.links.length;
      const { atTo, atFrom } = tlLinkArrivals(g);
      const both = atFrom > 0;
      const session = first.kind === "message" ? undefined : first.session;
      const fromLine = fromGeom.top + fromGeom.lineOf(first.kind === "report" ? session : undefined, g.at);
      const toLine = toGeom.top + toGeom.lineOf(first.kind === "start" ? session : undefined, g.at);
      const down = toLine > fromLine;
      // A session's box stands from 24 px above its line to 6 px below it:
      // the foot leaves its edge, the head reaches the other's.
      const edge = (geom, line, leaving) => (!geom.boxed ? line : leaving === down ? line + 6 : line - 24);
      const y0 = edge(fromGeom, fromLine, true);
      const y1 = edge(toGeom, toLine, false);
      const headX = pxOf(g.at) + (first.kind === "report" ? TL_LINK_BEND_PX : 0);
      const tailX = first.kind === "message" ? headX : headX - TL_LINK_BEND_PX;
      const left = Math.min(headX, tailX) - TL_LINK_PAD_PX;
      const top = Math.min(y0, y1) - TL_LINK_PAD_PX;
      const width = Math.abs(headX - tailX) + 2 * TL_LINK_PAD_PX;
      const height = Math.abs(y1 - y0) + 2 * TL_LINK_PAD_PX;
      const [ax, ay, bx, by] = [tailX - left, y0 - top, headX - left, y1 - top];
      const dir = down ? 1 : -1;
      const tip = by;
      const neck = tip - dir * TL_LINK_HEAD_PX;
      // Both ways, the sender's end is a head too, pointing back at it.
      const tail = both ? ay + dir * TL_LINK_HEAD_PX : ay;
      const midY = (tail + neck) / 2;
      const d = first.kind === "message" ? `M${ax} ${tail} L${bx} ${neck}` : `M${ax} ${tail} C${ax} ${midY} ${bx} ${midY} ${bx} ${neck}`;
      const words = tlLinkWords(g, now, folded);
      const joined = count > 1;
      const reach = Math.abs(by - ay);
      // A number beside a head, saying how many arrive there.
      const countAt = (lane, x, y, towards, n) =>
        span(
          {
            "data-testid": "timeline-link-count",
            "data-lane": lane,
            class: "app-tl-link-count",
            "data-dir": towards,
            "data-reach": reach,
            style: `left:${x + 6}px;top:${y - towards * 4 - 8}px`,
          },
          String(n),
        );
      const card = joined ? tlCardOfLinks(g, folded) : first.kind === "message" ? tlCardOfMessage(first.message) : tlCardOfHandoff(first);
      const el = div(
        {
          "data-testid": "timeline-link",
          "data-kind": g.kind,
          "data-among": g.among,
          "data-from": g.from,
          "data-to": g.to,
          "data-at": g.at,
          "data-count": count,
          ...(session !== undefined ? { "data-link-session": session } : {}),
          ...(first.message !== undefined ? { "data-message": `${first.message.store}:${first.message.id}`, "data-cc": String(first.cc === true) } : {}),
          class: `app-tl-link app-tl-link-${g.kind}${joined ? " app-tl-link-joined" : ""}`,
          style: `left:${left}px;top:${top}px;width:${width}px;height:${height}px`,
          "aria-label": words,
          role: joined ? "button" : "img",
          tabindex: "-1",
          onclick: () => tlFitLinks(g),
          onkeydown: (e) => {
            if (e.key !== "Enter" || !joined) return;
            e.preventDefault();
            tlFitLinks(g);
          },
        },
        svg.svg(
          { class: "app-tl-link-svg", width, height, viewBox: `0 0 ${width} ${height}`, "aria-hidden": "true" },
          svg.path({ class: "app-tl-link-hit", d }),
          svg.path({ class: "app-tl-link-line", d }),
          both
            ? svg.polygon({
                "data-testid": "timeline-link-head",
                "data-lane": g.from,
                class: "app-tl-link-head",
                points: `${ax},${ay} ${ax - 4.5},${tail} ${ax + 4.5},${tail}`,
              })
            : svg.circle({ "data-testid": "timeline-link-foot", class: "app-tl-link-foot", cx: ax, cy: ay, r: 2 }),
          svg.polygon({
            "data-testid": "timeline-link-head",
            "data-lane": g.to,
            class: "app-tl-link-head",
            points: `${bx},${tip} ${bx - 4.5},${neck} ${bx + 4.5},${neck}`,
          }),
        ),
        joined ? countAt(g.to, bx, neck, dir, atTo) : "",
        both ? countAt(g.from, ax, tail, -dir, atFrom) : "",
      );
      return tlCardFor(el, card);
    };

    // The width the view was last drawn at, so the names above the lanes can
    // be set on lines before they are drawn; and a word that doesn't fit its
    // box whole is left out, the cursor on the box still saying it.
    let tlViewPx = 1100;
    // How far the lanes' room is scrolled down, kept as the chart is drawn again.
    let tlRoomTop = 0;
    const TL_CHAR_PX = L.TIMELINE_CHAR_PX;
    // No line is drawn through words: each cycle's and merge's line, where
    // words stand across it, is drawn in parts that leave them clear: a
    // shape's words, a CR's name, a cycle's or a merge's name (one near the
    // right edge stands back over the lines before it), a flag's, a lane's
    // own word, a run's words and a spend point's.
    const TL_WORDS =
      ".app-tl-cr-work-words, .app-tl-cr-name, .app-tl-cycle-tag, .app-tl-merge-tag, .app-tl-icon, .app-tl-word-text, .app-tl-run-bar-words, .app-tl-spend-point-words";
    const TL_LINE_CLEAR_PX = 2;
    const tlCutLines = (viewEl) => {
      const lines = Array.from(viewEl.querySelectorAll(".app-tl-cycle, .app-tl-merge"));
      if (lines.length === 0) return;
      // Every box is read before anything is written, so the page is laid
      // out once, not once a line.
      const words = Array.from(viewEl.querySelectorAll(TL_WORDS), (w) => w.getBoundingClientRect())
        .filter((b) => b.width > 0 && b.height > 0)
        .sort((a, b) => a.left - b.left);
      const read = lines.map((line) => {
        const box = line.getBoundingClientRect();
        const bottom = line.classList.contains("app-tl-line-cut") ? box.top + Number(line.dataset.lineHeight) : box.bottom;
        return { line, top: box.top, bottom, left: box.left, right: box.right };
      });
      for (const { line, top, bottom, left, right } of read) {
        const across = [];
        for (const w of words) {
          if (w.left > right + TL_LINE_CLEAR_PX) break;
          if (w.right >= left - TL_LINE_CLEAR_PX && w.bottom > top && w.top < bottom) across.push(w);
        }
        for (const part of line.querySelectorAll(":scope > .app-tl-line-part")) part.remove();
        if (across.length === 0) {
          line.classList.remove("app-tl-line-cut");
          continue;
        }
        across.sort((a, b) => a.top - b.top);
        const parts = [];
        let from = top;
        for (const w of across) {
          const to = w.top - TL_LINE_CLEAR_PX;
          if (to > from) parts.push([from, to]);
          from = Math.max(from, w.bottom + TL_LINE_CLEAR_PX);
        }
        if (bottom > from) parts.push([from, bottom]);
        line.dataset.lineHeight = String(bottom - top);
        line.classList.add("app-tl-line-cut");
        for (const [a, b] of parts) line.append(div({ class: "app-tl-line-part", "aria-hidden": "true", style: `top:${a - top}px;height:${b - a}px` }));
      }
    };
    // The parts of the chart that say words, a state's mark kept off them.
    const TL_WORD_PARTS = [
      "timeline-cr-name",
      "timeline-cycle",
      "timeline-merge",
      "timeline-idle",
      "timeline-not-started",
      "timeline-done",
      "timeline-abandoned",
      "timeline-end-unknown",
      "timeline-spend-unknown",
      "timeline-spend-point",
      "timeline-cr-work",
      "timeline-run",
    ]
      .map((t) => `[data-testid="${t}"]`)
      .join(",");
    // The boxes of the text an element says, each line its own.
    const tlTextBoxes = (el) => {
      const boxes = [];
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        if ((node.textContent ?? "").trim() === "") continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const r of Array.from(range.getClientRects())) if (r.width > 0 && r.height > 0) boxes.push(r);
      }
      return boxes;
    };
    const tlTouches = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    // A state's mark that touches a word gives way within its lane: up or
    // down first, then aside by its own width at most; never hidden, and its
    // place among the marks for the keyboard kept. Only the marks on show
    // are weighed, each against the words beside it.
    const tlStatesGiveWay = (viewEl) => {
      const marks = Array.from(viewEl.querySelectorAll('[data-testid="timeline-state"]'));
      if (marks.length === 0) return;
      for (const el of marks) el.style.translate = "";
      const named = Array.from(viewEl.querySelectorAll('[data-testid="timeline-cr-name"], [data-testid="timeline-cycle"], [data-testid="timeline-merge"]'));
      const wordsOf = new Map();
      const moves = [];
      for (const el of marks) {
        const laneEl = el.closest('[data-testid="timeline-lane"]');
        if (laneEl === null) continue;
        const box = el.getBoundingClientRect();
        if (!(box.width > 0 && box.height > 0)) continue;
        const lane = laneEl.getBoundingClientRect();
        if (!wordsOf.has(laneEl)) {
          const parts = [...laneEl.querySelectorAll(TL_WORD_PARTS), ...named];
          wordsOf.set(
            laneEl,
            parts.flatMap(tlTextBoxes).filter((w) => w.bottom > lane.top && w.top < lane.bottom),
          );
        }
        const words = wordsOf.get(laneEl).filter((w) => w.right > box.left - box.width && w.left < box.right + box.width);
        const clear = (dx, dy) => {
          const at = { left: box.left + dx, right: box.right + dx, top: box.top + dy, bottom: box.bottom + dy };
          return at.top >= lane.top && at.bottom <= lane.bottom && !words.some((w) => tlTouches(at, w));
        };
        if (clear(0, 0)) continue;
        const rises = [];
        for (let d = 1; d <= lane.height; d += 1) rises.push(-d, d);
        const asides = [0];
        for (let d = 1; d <= Math.floor(box.width); d += 1) asides.push(-d, d);
        let found = null;
        for (const dx of asides) {
          const dy = rises.find((r) => clear(dx, r));
          if (dy !== undefined) {
            found = { dx, dy };
            break;
          }
        }
        if (found !== null) moves.push({ el, ...found });
      }
      for (const { el, dx, dy } of moves) el.style.translate = `${dx}px ${dy}px`;
    };
    // A joined arrow's number never covers a word, another number or another
    // arrow's head: it moves back along its arrow, towards its other end,
    // until it is free, then on its arrow's left side the same way, and stays
    // beside its head where nothing is free. Every box is
    // read before any number moves.
    const TL_COUNT_STEP_PX = 4;
    const tlPlaceCounts = (viewEl) => {
      const counts = Array.from(viewEl.querySelectorAll('[data-testid="timeline-link-count"]'));
      if (counts.length === 0) return;
      const words = Array.from(viewEl.querySelectorAll(TL_WORDS), (w) => w.getBoundingClientRect()).filter((b) => b.width > 0 && b.height > 0);
      const heads = Array.from(viewEl.querySelectorAll('[data-testid="timeline-link-head"]'), (h) => ({
        link: h.closest('[data-testid="timeline-link"]'),
        lane: h.getAttribute("data-lane"),
        box: h.getBoundingClientRect(),
      }));
      const read = counts.map((c) => {
        c.style.translate = "";
        return { c, link: c.closest('[data-testid="timeline-link"]'), box: c.getBoundingClientRect() };
      });
      const placed = [];
      const moved = [];
      for (const { c, link, box } of read) {
        const dir = Number(c.dataset.dir) || 1;
        const reach = Math.max(0, Number(c.dataset.reach) - box.height);
        const free = (b) =>
          !words.some((w) => tlTouches(b, w)) &&
          !placed.some((p) => tlTouches(b, p)) &&
          !heads.some((h) => (h.link !== link || h.lane !== c.dataset.lane) && tlTouches(b, h.box));
        // Right of its arrow first; where nothing there is free, left of it.
        let by = 0;
        let side = 0;
        search: for (const dx of [0, -(box.width + 12)]) {
          for (let step = 0; step <= reach; step += TL_COUNT_STEP_PX) {
            const at = { left: box.left + dx, right: box.right + dx, top: box.top - dir * step, bottom: box.bottom - dir * step };
            if (free(at)) {
              by = step;
              side = dx;
              break search;
            }
          }
        }
        placed.push({ left: box.left + side, right: box.right + side, top: box.top - dir * by, bottom: box.bottom - dir * by });
        moved.push([c, by === 0 && side === 0 ? "" : `${side}px ${-dir * by}px`]);
      }
      for (const [c, translate] of moved) c.style.translate = translate;
    };
    const tlAfterDraw = (viewEl) => {
      if (!viewEl.isConnected) return;
      // A word left out is taken out of its box, its title still saying it;
      // each is put back first and read again, every box read before any is
      // written, so the page is laid out once.
      const fits = [];
      for (const el of viewEl.querySelectorAll(".app-tl-fit")) {
        const text = el.querySelector(".app-tl-word-text");
        if (text === null) continue;
        if (text.dataset.word !== undefined) text.textContent = text.dataset.word;
        fits.push({ el, text });
      }
      const unfit = fits.map(({ el, text }) => {
        // A word that wraps stands on several lines, each of which must fit.
        const widest = Math.max(0, ...Array.from(text.getClientRects(), (r) => r.width));
        return widest > el.clientWidth + 0.5 || text.getBoundingClientRect().height > el.clientHeight + 0.5;
      });
      fits.forEach(({ el, text }, i) => {
        el.classList.toggle("app-tl-unfit", unfit[i]);
        if (unfit[i]) {
          text.dataset.word = text.textContent ?? "";
          text.textContent = "";
        }
      });
      tlCutLines(viewEl);
      tlStatesGiveWay(viewEl);
      tlPlaceCounts(viewEl);
      tlCardAfterDraw(viewEl);
      const width = viewEl.getBoundingClientRect().width;
      if (width > 0 && Math.abs(width - tlViewPx) > 2) {
        tlViewPx = width;
        tlRev.val += 1;
      }
    };

    // Held, the chart is pulled: left for later, right for earlier, by the
    // time its pixels stand for. A pull that began on a name opens nothing.
    const tlPullFrom = (e) => {
      if (e.button !== 0 || e.target.closest?.("button:not(.app-tl-cr-name), .app-tl-stretch-error") != null) return;
      const viewEl = e.currentTarget;
      const width = viewEl.getBoundingClientRect().width;
      const v = tlView.val;
      if (!(width > 0) || v === null) return;
      const startX = e.clientX;
      const msPerPx = (v.until - v.since) / width;
      let pulled = false;
      const move = (m) => {
        const dx = m.clientX - startX;
        if (!pulled && Math.abs(dx) < 3) return;
        pulled = true;
        tlMoveTo(v.since - dx * msPerPx);
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        if (!pulled) return;
        // Only the click the pull's own release makes is swallowed; one a
        // page gives itself meanwhile is not.
        const swallow = (c) => {
          if (!c.isTrusted) return;
          window.removeEventListener("click", swallow, { capture: true });
          c.stopPropagation();
          c.preventDefault();
        };
        window.addEventListener("click", swallow, { capture: true });
        setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
        setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    };

    // The wheel over the chart: turned down, later; up, earlier; sideways as
    // it goes. With Ctrl it zooms about the cursor: away from you, in.
    const tlOnWheel = (e) => tlWheelOn(e.currentTarget, e);
    const tlWheelOn = (viewEl, e) => {
      const box = viewEl.getBoundingClientRect();
      const v = tlView.val;
      if (!(box.width > 0) || v === null) return;
      e.preventDefault();
      const stretch = v.until - v.since;
      if (e.ctrlKey) {
        if (e.deltaY === 0) return;
        const about = v.since + ((e.clientX - box.left) / box.width) * stretch;
        void timelineZoom(e.deltaY < 0 ? "in" : "out", about);
        return;
      }
      const sideways = Math.abs(e.deltaX) > Math.abs(e.deltaY);
      const shift = Math.round(((sideways ? e.deltaX : e.deltaY) / box.width) * stretch);
      if (shift !== 0) tlMoveTo(v.since + shift);
    };

    const TL_CLOSE_MS = 15 * 60_000;
    // A flag's words: a gate's outcome, or an event's kind, then what it said.
    const tlFlagWords = (f) =>
      f.kind === "gate" ? (f.outcome === "passed" ? "gate passed" : "gate failed") : typeof f.text === "string" && f.text !== "" ? `${f.type}: ${f.text}` : f.type;
    // A spend's height: far and fitted, and close in, where it takes more of its lane.
    const TL_SPEND_PX = 30;
    const TL_CLOSE_SPEND_PX = 40;
    const TL_FAR_GAP_PX = 92;
    const TL_NAME_LINE_PX = 18;

    // ── The orange line ──────────────────────────────────────────────────
    const TL_LINE_LABEL_MOST_PX = 420;
    const TL_LINE_LABEL_CHAR_PX = 6.7;
    const TL_LINE_LABEL_LINES = 2;
    const tlPad2 = (n) => String(n).padStart(2, "0");
    const tlSecondsOf = (at) => ((at % 60_000) + 60_000) % 60_000;
    const tlLineFirst = (now) => Math.min(now, Number.isFinite(tl.reach?.first) ? tl.reach.first : Number.NEGATIVE_INFINITY);
    // Where it was put, while it is put on these records.
    const tlLinePutAt = () => {
      const put = tlLinePut.val;
      return put !== null && put.store === tl ? put.at : null;
    };
    // The line's moment: where it was put, else under the pointer, else now.
    const tlLineAt = () => {
      const put = tlLinePutAt();
      if (put !== null) return put;
      void tickNow.val;
      const now = Date.now();
      return L.timelineLineClamp(tlLineHover.val ?? now, tlLineFirst(now), now);
    };
    // The same, read without following it: for what is drawn with the chart.
    const tlLineAtRaw = () => {
      const put = tlLinePut.rawVal;
      if (put !== null && put.store === tl) return put.at;
      const now = Date.now();
      return L.timelineLineClamp(tlLineHover.rawVal ?? now, tlLineFirst(now), now);
    };
    const tlLinePutTo = (at) => {
      const now = Date.now();
      const next = L.timelineLineClamp(at, tlLineFirst(now), now);
      tlLinePut.val = { store: tl, at: next };
      tlLinePaint();
      return next;
    };
    const tlLineFree = () => {
      tlLinePut.val = null;
      tlLinePaint();
    };
    const tlViewEl = () => document.querySelector('[data-testid="timeline-pane"] [data-testid="timeline-view"]');
    const tlViewWidth = () => {
      const width = tlViewEl()?.getBoundingClientRect().width ?? 0;
      return width > 0 ? width : tlViewPx;
    };
    // Where the line stands across the view, 0 to 1; outside it, off the screen.
    const tlLinePlace = (view, at) => (at - view.since) / (view.until - view.since);
    // The line's time: HH:MM, with the day once the view is over a day long.
    const tlLineTimeWords = (at, stretchMs) => {
      const p = L.timelineLineParts(at, boardZone());
      const clock = `${tlPad2(p.hour)}:${tlPad2(p.minute)}`;
      return stretchMs > 24 * 3_600_000 ? `${p.day.slice(5)} ${clock}` : clock;
    };
    const tlLineWords = (at) => {
      const p = L.timelineLineParts(at, boardZone());
      return `orange line at ${p.day} ${tlPad2(p.hour)}:${tlPad2(p.minute)}`;
    };

    // The pointer over the chart brings a line that is not put under it.
    const tlLineHoverFrom = (e) => {
      if (tlLineDragging) return;
      const v = tlView.val;
      const box = e.currentTarget.getBoundingClientRect();
      if (v === null || !(box.width > 0)) return;
      const at = v.since + ((e.clientX - box.left) / box.width) * (v.until - v.since);
      tlLineHover.val = Math.round(at / 1_000) * 1_000;
      tlLinePaint();
    };
    const tlLineLeave = (e) => {
      if (e.relatedTarget?.closest?.('[data-testid="timeline-line-handle"]') != null) return;
      tlLineHover.val = null;
      tlLinePaint();
    };

    const tlLineStyle = (p) => (p < 0 || p > 1 ? "display:none" : `left:${p * 100}%;bottom:0`);
    // The handle stands whole on its track: within its half width of either
    // end, where the line it holds is at the very edge, and at the nearer
    // end while the line is off the view, so it can always be taken.
    const tlHandleStyle = (p) => `left:clamp(${TL_HANDLE_HALF_PX}px, ${Math.min(Math.max(p, 0), 1) * 100}%, calc(100% - ${TL_HANDLE_HALF_PX}px))`;
    const TL_HANDLE_HALF_PX = 11;
    // The line, its handle and the row's boxes painted in the same task that
    // moves them, so no frame shows the row and the line apart, a box being
    // typed in left alone; the label with the page's next update.
    // Their one writer, so no binding's memory of a place it drew is stale.
    let tlHandleEl = null;
    let tlRowPaint = null;
    const tlLinePaint = () => {
      const v = tlView.val;
      const at = tlLineAt();
      const put = tlLinePutAt() !== null;
      if (tlHandleEl === null) return;
      if (v === null) {
        tlHandleEl.setAttribute("style", "display:none");
        return;
      }
      const p = tlLinePlace(v, at);
      tlHandleEl.setAttribute("style", tlHandleStyle(p));
      tlHandleEl.setAttribute("data-off", String(p < 0 || p > 1));
      const lineEl = tlHandleEl.closest('[data-testid="timeline-pane"]')?.querySelector('[data-testid="timeline-line"]') ?? null;
      if (lineEl !== null) {
        lineEl.setAttribute("data-at", String(at));
        lineEl.setAttribute("data-put", String(put));
        lineEl.setAttribute("style", tlLineStyle(p));
      }
      tlRowPaint?.(at);
    };

    // The line, over the lanes; it takes no pointer.
    // Drawn where it stands; tlLinePaint moves it, its one writer after that.
    const TimelineLine = (view) => {
      const at = tlLineAtRaw();
      return div({
        "data-testid": "timeline-line",
        "data-at": String(at),
        "data-put": String(tlLinePut.rawVal?.store === tl),
        class: "app-tl-orange",
        "aria-hidden": "true",
        style: tlLineStyle(tlLinePlace(view, at)),
      });
    };

    // Words laid on at most `lines` lines of `chars`; those left over counted.
    const tlLineFit = (items, chars, lines) => {
      const SEP = 3;
      const MORE = 14;
      let line = 0;
      let used = 0;
      let shown = 0;
      for (const [i, item] of items.entries()) {
        const room = i < items.length - 1 && line === lines - 1 ? chars - MORE : chars;
        const len = item.text.length + (used > 0 ? SEP : 0);
        if (used + len <= room || (used === 0 && line < lines)) {
          used += len;
          shown += 1;
          continue;
        }
        line += 1;
        if (line >= lines) break;
        used = item.text.length;
        shown += 1;
      }
      return shown;
    };
    // The label's parts, each kept on one line, with the dot at its end but
    // the last's: where the label wraps, no line begins with a dot.
    const tlLineParted = (parts) =>
      parts.flatMap((p, i) => [i > 0 ? " " : "", span({ class: "app-tl-orange-item" }, ...p, i < parts.length - 1 ? " ·" : "")]);
    const tlSpendWords = (spent) => (spent === null ? "cost unknown" : `${spent.approx ? "~" : ""}${fmtUsd(spent.usd)}`);

    // The line's label: the time and the spend by then of the scope on show;
    // for a CR, each lane then; for a wave or a release, the CRs at work.
    // It comes with a hand on the line (the pointer over the chart, a put
    // line, the focus on its handle or in its row) and goes with it: at rest
    // the line stands with its handle alone. Only the label is drawn again,
    // never a lane. `top` is where it stands from the view's top, below the
    // top lane's line of icons where it has one.
    const TL_LINE_LABEL_TOP_PX = 40;
    const TimelineLineLabel = (view, top = TL_LINE_LABEL_TOP_PX) => {
      void tlRev.val;
      const hand = tlLineHover.val !== null || tlLinePutAt() !== null || tlLineHeld.val;
      if (!hand) return span();
      const at = tlLineAt();
      const place = tlLinePlace(view, at);
      const scope = tlScope.val;
      const extent = tlScopeExtent();
      if (place < 0 || place > 1 || scope === null) return span();
      const now = Date.now();
      const whole = tl.reach?.wholeSince?.telemetry;
      const held = [...tl.sessions.values()];
      const ofScope = tlOfScope(held, scope, extent);
      const sum = L.timelineSpendSumAt(ofScope, at, now, whole);
      const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
      const headParts = [[span({ "data-testid": "timeline-line-time", class: "app-tl-orange-time" }, tlLineTimeWords(at, view.until - view.since))]];
      const headPart = (...el) => headParts.push(el);
      const items = [];
      if (scope.kind === "cr") {
        const words = extent === null ? null : { first: extent.first, last: Math.max(extent.last, at) };
        for (const lane of tlLanesDrawn) {
          const laneHeld = held.filter((s) => s.lane === lane.id);
          const working = L.timelineAtWork(tlOfScope(laneHeld, scope, extent), at, now);
          let text;
          if (working.length > 0) {
            const each = working.map((s) => [s.cycleId !== undefined ? `on ${s.cycleId}` : "", tlSpendWords(L.timelineSpendAt(s, at, now, whole))].filter((w) => w !== "").join(" "));
            text = `${tlLaneName(lane)} ${each.join(", ")}`;
          } else {
            const runs = [...tl.runs.values()].filter((r) => r.lane === lane.id);
            const word = words === null ? null : L.timelineLaneWordAt(laneHeld, words, at, now, runs);
            // The unknown agent's lane, of runs alone, says so within the scope.
            const within = words !== null && at >= words.first && at <= words.last;
            const said = word === "idle" ? "idle" : (TL_LANE_WORDS[word] ?? (lane.kind === "unknown" && within ? "runs only" : null));
            // A lane with nothing to say at the line's moment is left out.
            if (said === null) continue;
            text = `${tlLaneName(lane)} ${said}`;
          }
          items.push({ text: tlPlain(text), el: () => span({ "data-testid": "timeline-line-lane", "data-lane": lane.id }, tlText(text)) });
        }
      } else {
        const crs = L.timelineCrsAtWork(ofScope, at, now);
        headPart(span({ "data-testid": "timeline-line-crs", "data-count": crs.length }, `${plural(crs.length, "CR", "CRs")} at work`));
        for (const c of crs) {
          const text = `${c.roles.join(", ")} on ${c.cr}`;
          items.push({ text, el: () => span({ "data-testid": "timeline-line-cr", "data-cr": c.cr }, text) });
        }
      }
      sum.costs.forEach((c, i) =>
        headPart(
          span(
            { "data-testid": "timeline-line-cost", "data-cost-source": c.source, "data-approx": String(c.approx), title: costTitle(c) },
            `${c.approx ? "~" : ""}${fmtUsd(c.usd)}`,
            costWords(c),
          ),
          i === sum.costs.length - 1 ? " so far" : "",
        ),
      );
      if (sum.unpriced > 0) {
        headPart(span({ "data-testid": "timeline-line-unpriced", "data-count": sum.unpriced }, `${plural(sum.unpriced, "cost", "costs")} unknown`));
      }
      // Each part with the dot after it but the last, so no line begins with a dot.
      const head = tlLineParted(headParts);
      // No wider than 420 px or half the chart, on the side with room.
      const widthPx = tlViewPx;
      const most = Math.max(120, Math.min(TL_LINE_LABEL_MOST_PX, widthPx / 2 - 12));
      const chars = Math.floor((most - 18) / TL_LINE_LABEL_CHAR_PX);
      // The time's line wraps between its parts when long, and takes a line of the two.
      const headChars = head.map((part) => (typeof part === "string" ? part : (part.textContent ?? ""))).join("").length;
      const shown = tlLineFit(items, chars, headChars > chars ? TL_LINE_LABEL_LINES - 1 : TL_LINE_LABEL_LINES);
      const rest = items.length - shown;
      const right = place * widthPx + 10 + most <= widthPx;
      const side = right ? `left:calc(${place * 100}% + 10px)` : `right:calc(${(1 - place) * 100}% + 10px)`;
      const bodyParts = items.slice(0, shown).map((item) => [item.el()]);
      if (rest > 0) bodyParts.push([span({ "data-testid": "timeline-line-more", "data-count": rest }, `and ${rest} more`)]);
      const body = tlLineParted(bodyParts);
      return div(
        {
          "data-testid": "timeline-line-label",
          class: "app-tl-orange-label",
          "data-side": right ? "right" : "left",
          style: `${side};max-width:${most}px;top:${top}px`,
          hidden: tlCardUp(),
        },
        div({ class: "app-tl-orange-head" }, head),
        body.length > 0 ? div({ class: "app-tl-orange-body" }, body) : "",
      );
    };

    const TimelineChart = (view) => {
      const now = Date.now();
      // Where the lanes' room stands scrolled, read from the room itself: the
      // browser scrolls it at once and says so with a later frame, and a chart
      // drawn again in between keeps the turn.
      const heldRoom = typeof document === "undefined" ? null : document.querySelector('[data-testid="timeline-pane"] .app-tl-room');
      if (heldRoom !== null) tlRoomTop = heldRoom.scrollTop;
      const active = typeof document === "undefined" ? null : document.activeElement;
      const hadFocus = active !== null && active.closest?.('[data-testid="timeline-view"]') != null;
      const { since, until } = view;
      const stretchMs = until - since;
      const x = (t) => ((t - since) / stretchMs) * 100;
      // Long spans are drawn to a view's width beyond either edge, no further.
      const clip = (t) => Math.min(Math.max(t, since - stretchMs), until + stretchMs);
      const spanIn = (start, end) => start < until && (end ?? now) > since;
      const pointIn = (at) => at >= since && at < until;
      const layers = tlLayers.val;
      const closeIn = stretchMs <= TL_CLOSE_MS;
      const { sessions, runs, states, events, gates, cycles, merges } = tlOnShow(view, now);
      const scope = tlScope.val;
      const extent = tlScopeExtent();
      const lanes = new Map(tl.lanes);
      for (const r of [...sessions, ...runs, ...states, ...events]) {
        if (typeof r.lane === "string" && !lanes.has(r.lane)) lanes.set(r.lane, tlLaneOf(r.lane));
      }
      // The unknown agent's lane stands only while runs stand on it: any held,
      // so it keeps its place as the view moves.
      if (![...tl.runs.values()].some((r) => r.lane === "unknown")) lanes.delete("unknown");
      const onLane = (list, id) => list.filter((r) => r.lane === id);
      const heldOnLane = (id) => [...tl.sessions.values()].filter((s) => s.lane === id);
      const scaleFloor = Math.max(0, ...sessions.map((s) => s.cap?.costUsd).filter((c) => Number.isFinite(c)));

      // Far out, the CRs whose work is short beside the view are drawn one
      // shape per role, in place of their sessions and runs.
      const heldSessions = [...tl.sessions.values()];
      const heldRuns = [...tl.runs.values()];
      const { far, works } = tlFarOf(view, now);
      // A far CR's states are summed in its shapes' cards, never marked.
      const crOfSession = new Map(heldSessions.map((s) => [s.id, s.cr]));
      const nearStates = states.filter((st) => !far.has(crOfSession.get(st.session)));
      const tallest = Math.max(0.01, ...works.map((g) => L.timelineLaneSpend(g.sessions).costs.reduce((sum, c) => sum + c.usd, 0)));
      const farOut = works.length > 0;

      // The names above the lanes, each on the first line where it lies over
      // no other: the CRs' far out, the cycles' and the merges'.
      const pxOf = (t) => (x(t) / 100) * tlViewPx;
      const names = [];
      const crSpans = new Map();
      for (const g of works) {
        const held = crSpans.get(g.cr);
        crSpans.set(g.cr, held === undefined ? { first: g.startedAt, last: g.endedAt } : { first: Math.min(held.first, g.startedAt), last: Math.max(held.last, g.endedAt) });
      }
      for (const [cr, s] of crSpans) {
        // A name near the view's right edge stands back from it, whole.
        const wide = cr.length * TL_CHAR_PX + 4;
        const left = Math.max(0, Math.min(pxOf(Math.max(s.first, since)), tlViewPx - wide));
        names.push({ kind: "cr", cr, left, right: left + wide });
      }
      if (layers.cycles) {
        for (const c of cycles) {
          if (!pointIn(c.startedAt) || far.has(c.cr)) continue;
          const tag = `${c.cycleId} ${c.kind}`;
          // A name near the view's right edge stands back from it, whole, its
          // line where it was; `back` is how far it stands back.
          const at = pxOf(c.startedAt);
          const wide = 4 + tag.length * TL_CHAR_PX;
          const back = Math.max(0, Math.min(at, at + wide - (tlViewPx - 2)));
          names.push({ kind: "cycle", c, at: c.startedAt, back, left: at - back, right: at + wide - back });
        }
      }
      for (const m of merges) {
        if (far.has(m.cr)) {
          names.push({ kind: "merge", m, at: m.at, left: pxOf(m.at), right: pxOf(m.at), quiet: true });
          continue;
        }
        // A merge is named left of its line, or right of it where the name
        // would leave the view at its left.
        const tag = `✓ ${m.cr} merged`;
        const wide = tag.length * TL_CHAR_PX + 4;
        const flip = pxOf(m.at) - wide < 0;
        const right = flip ? pxOf(m.at) + wide : pxOf(m.at) + 4;
        const back = Math.max(0, right - (tlViewPx - 2));
        names.push({ kind: "merge", m, at: m.at, flip, back, left: (flip ? pxOf(m.at) - 4 : pxOf(m.at) - wide) - back, right: right - back });
      }
      names.sort((a, b) => a.left - b.left);
      const worded = names.filter((n) => n.quiet !== true);
      const lineOf = new Map(L.timelineNameLines(worded).map((line, i) => [worded[i], line]));
      const nameLines = Math.max(1, ...[...lineOf.values()].map((l) => l + 1));
      const topPx = TL_TOP_PX + (nameLines - 1) * TL_NAME_LINE_PX;

      const labels = [];
      const rows = [];
      const draws = [];
      tl.flagMarks = [];
      // The line's label stands below the top lane's line of icons, where it has one.
      let lineLabelTop = TL_LINE_LABEL_TOP_PX;
      // A lane stands while something of it is on show, whatever the layers
      // say, or while it has a session in the scope picked; its words alone
      // keep it up never. The unknown agent's keeps its own rule above.
      const shownLanes = new Set([...sessions, ...runs, ...nearStates, ...events, ...gates, ...works].map((r) => r.lane));
      // The links' lanes stand by the links of the scope picked: a
      // dispatcher's own, an address of this project's, and under the
      // orchestrators the other projects', one each or, more than two
      // folded, one for them all.
      const linkState = tlLinksOf(view, now);
      const linkLanes = new Set();
      for (const l of linkState.scopeLinks) {
        for (const id of [l.from, l.to]) {
          if (id.startsWith("project:")) continue;
          linkLanes.add(id);
          if (!lanes.has(id)) lanes.set(id, tlLaneOf(id));
        }
      }
      const projectLanes = linkState.folded
        ? [{ id: "projects", kind: "projects", parties: linkState.parties, head: TL_FOLDED_ROOM_PX }]
        : linkState.parties.map((p, i) => ({
            id: p.lane,
            kind: "project",
            party: p,
            of: linkState.parties.length,
            head: i === 0 && linkState.parties.length > 2 ? TL_FOLD_PX : 0,
          }));
      const standing = [...lanes.values()].filter(
        (lane) => lane.id === "unknown" || shownLanes.has(lane.id) || linkLanes.has(lane.id) || tlOfScope(heldOnLane(lane.id), scope, extent).length > 0,
      );
      const ordered = L.timelineLaneOrder(standing, tlLaneBegan(extent, now));
      const atTop = (lane) => lane.kind === "orchestrator" || lane.kind === "address";
      // Where each lane stands, for the links drawn between them: its top in
      // the lanes, and the line of a row, by the session on it.
      const laneGeom = new Map();
      let laneTop = 0;
      tlLanesDrawn = [...ordered.filter(atTop), ...projectLanes, ...ordered.filter((l) => !atTop(l))];
      for (const lane of tlLanesDrawn) {
        if (lane.kind === "project" || lane.kind === "projects") {
          const height = lane.head + TL_PROJECT_LANE_PX;
          const line = lane.head + TL_PROJECT_LINE_PX;
          labels.push(TimelineProjectLabel(lane, height));
          rows.push(
            div({ "data-testid": "timeline-lane", "data-lane": lane.id, class: "app-tl-lane app-tl-lane-project", style: `height:${height}px` }, div({ class: "app-tl-line", style: `top:${line}px` })),
          );
          laneGeom.set(lane.id, { top: laneTop, lineOf: () => line, boxed: false });
          laneTop += height;
          continue;
        }
        const laneSessions = onLane(sessions, lane.id);
        const nearSessions = laneSessions.filter((s) => !far.has(s.cr));
        const laneWorks = onLane(works, lane.id);
        // A shape's words take room beside it, so a shape whose words would
        // reach the next one stands on a line of its own.
        const msPerPx = stretchMs / tlViewPx;
        const roomy = laneWorks.map((g) => ({ ...g, endedAt: Math.max(g.endedAt, g.startedAt + (tlCrWorkChars(g) * TL_CHAR_PX + 12) * msPerPx) }));
        const laid = L.timelineSessionRows([...nearSessions, ...roomy], now);
        const gap = laneWorks.length > 0 ? TL_FAR_GAP_PX : TL_LINE_GAP_PX;
        // The events on a lane, one line of icons above the spend, never over
        // it: the lane is that one line higher while it holds any, however
        // many, at every zoom.
        const flags = layers.events ? [...onLane(events, lane.id).map((e) => ({ ...e, kind: "event" })), ...onLane(gates, lane.id).map((g) => ({ ...g, kind: "gate" }))] : [];
        const flagGroups = L.timelineJoinFlags(flags, view, tlViewPx);
        const holdsFlags = layers.events && ([...tl.events.values()].some((e) => e.lane === lane.id) || [...tl.gates.values()].some((g) => g.lane === lane.id));
        const spendAbove = (closeIn ? TL_CLOSE_SPEND_PX : TL_SPEND_PX) - 6;
        const lineTop = holdsFlags ? TL_LINE_TOP_PX + TL_ICON_LINE_PX : TL_LINE_TOP_PX;
        const baseOf = (row) => lineTop + row * gap;
        const height = lineTop + (laid.count - 1) * gap + (laneWorks.length > 0 ? TL_FAR_GAP_PX - 30 : closeIn ? TL_LINE_FOOT_PX : TL_LINE_FOOT_TICKS_PX);
        const iconTop = Math.max(0, baseOf(0) - spendAbove - 2 - TL_ICON_PX);
        if (laneTop === 0 && holdsFlags) lineLabelTop = Math.max(lineLabelTop, topPx + iconTop + TL_ICON_PX + 4);
        const rowOf = (sessionId) => (sessionId === undefined ? 0 : (laid.rows.get(sessionId) ?? 0));
        // A link reaches its session's row; with none named, the row of the
        // lane's session at its time, else the first.
        const linkRowOf = (sessionId, at) => {
          if (sessionId !== undefined) return rowOf(sessionId);
          const at_ = laneSessions.find((s) => s.startedAt <= at && at <= (s.endedAt ?? now));
          return rowOf(at_?.id);
        };
        laneGeom.set(lane.id, { top: laneTop, lineOf: (sessionId, at) => baseOf(linkRowOf(sessionId, at)), boxed: true });
        laneTop += height;
        labels.push(TimelineLaneLabel(lane, tlScopeSessions(heldOnLane(lane.id), scope, extent, laneSessions), height));
        const words = [];
        // Far out, a lane says no idle spell nor its words: its shapes say it.
        if (!farOut) {
          // A role's lane within a scope says what the line's word says at each
          // moment, one word at a time; another lane, its idle spells.
          if (lane.kind === "role" && extent !== null) {
            for (const w of L.timelineLaneSays(heldOnLane(lane.id), extent, now, onLane(heldRuns, lane.id))) if (spanIn(w.start, w.end)) words.push(w);
          } else {
            for (const i of L.timelineIdleSpells(laneSessions, now)) if (spanIn(i.start, i.end)) words.push({ word: "idle", start: i.start, end: i.end });
          }
          if (lane.kind === "orchestrator") {
            const started = [...tl.sessions.values()].filter((s) => s.dispatchedBy === lane.orchestrator);
            for (const i of L.timelineOrchestratorIdle(laneSessions, started, now, tl.reach?.wholeSince?.telemetry)) {
              if (spanIn(i.start, i.end)) words.push({ word: "idle", start: i.start, end: i.end });
            }
          }
        }
        const laneEl = div(
          { "data-testid": "timeline-lane", "data-lane": lane.id, class: "app-tl-lane", style: `height:${height}px` },
          Array.from({ length: laid.count }, (_, row) => div({ class: "app-tl-line", style: `top:${baseOf(row)}px` })),
        );
        rows.push(laneEl);
        // The lane's words and marks, each drawn by its own maker: at once,
        // or in slices when the view holds more than one task can draw.
        const mark = (make, weight = 1) => draws.push({ laneEl, make, weight });
        for (const w of words) {
          mark(() => {
            const left = Math.max(0, x(w.start));
            const right = Math.min(100, x(w.end));
            const said = w.word === "idle" ? "idle" : TL_LANE_WORDS[w.word];
            return div(
              {
                "data-testid": `timeline-${w.word}`,
                "data-start": w.start,
                "data-end": w.end,
                class: `app-tl-word app-tl-fit${w.word === "not-started" ? " app-tl-word-faint" : ""}${
                  ["done", "abandoned", "end-unknown"].includes(w.word) ? " app-tl-word-after" : ""
                }`,
                title: `${said} ${tlAt(w.start, now)} – ${tlAt(w.end, now)}`,
                style: `left:${left}%;width:${Math.max(0, right - left)}%;top:${baseOf(0) - 26}px`,
              },
              span({ class: "app-tl-word-text" }, said),
            );
          }, 2);
        }
        for (const g of laneWorks) mark(() => TimelineCrWork(g, now, x, clip, baseOf(rowOf(g.id)) - 30, tallest), 8);
        if (layers.spend) {
          const closeScale = closeIn ? tlCloseScale(nearSessions.filter((s) => spanIn(s.startedAt, s.endedAt)), view, now) : null;
          for (const s of nearSessions) {
            // A spend is drawn as some seven nodes.
            if (s.cost !== undefined && s.cost !== null) {
              mark(() => TimelineSpend(s, now, x, clip, baseOf(rowOf(s.id)) - 24, scaleFloor, closeIn ? { since, until } : null, closeScale), 7);
            }
          }
        }
        for (const s of nearSessions) {
          mark(() => {
            const end = s.endedAt ?? now;
            const stateWords = TL_STATE_WORDS[s.status] ?? s.status;
            const priced = s.cost !== undefined && s.cost !== null;
            const words = `${s.role} session ${s.agentId}: ${stateWords}, ${tlAt(s.startedAt, now)} – ${
              s.endedAt === undefined ? "now" : tlAt(s.endedAt, now)
            }${s.cr === undefined ? "" : `, ${s.cr}`}${priced ? "" : ", cost unknown"}`;
            const sessionEl = div(
              {
                "data-testid": "timeline-session",
                "data-session-id": s.id,
                "data-start": s.startedAt,
                ...(s.endedAt !== undefined ? { "data-end": s.endedAt } : {}),
                "data-state": s.status,
                class: `app-tl-session app-tl-session-${s.status}${layers.spend || !priced ? "" : " app-tl-session-flat"}`,
                "aria-label": words,
                style: `left:${x(clip(s.startedAt))}%;width:${x(clip(end)) - x(clip(s.startedAt))}%;top:${baseOf(rowOf(s.id)) - 24}px`,
              },
              priced
                ? ""
                : span({ "data-testid": "timeline-spend-unknown", "data-session-id": s.id, class: "app-tl-spend-unknown app-tl-fit" }, span({ class: "app-tl-word-text" }, "cost unknown")),
            );
            return tlCardFor(sessionEl, tlCardOfSession(s));
          });
        }
        if (layers.runs) {
          for (const r of onLane(runs, lane.id)) {
            if (far.has(r.cr)) continue;
            const top = baseOf(rowOf(r.session)) + 11;
            mark(() => (closeIn && Number.isFinite(r.durationMs) && r.durationMs > 0 ? TimelineRunBar(r, now, x, top - 4) : TimelineRunTick(r, now, x(r.at), top)));
          }
        }
        for (const st of onLane(nearStates, lane.id)) {
          mark(() =>
            tlCardFor(
              TimelinePoint(
                { "data-testid": "timeline-state", "data-session-id": st.session, "data-at": st.at, "data-state": st.state },
                "app-tl-state",
                "",
                `state ${st.state} at ${tlAt(st.at, now)}`,
                x(st.at),
                baseOf(rowOf(st.session)) + 10,
              ),
              tlCardOfState(st),
            ),
          );
        }
        for (const group of flagGroups) {
          const one = group.flags.length === 1 ? group.flags[0] : null;
          const key = one === null ? tlFlagsKey(lane.id, group.at) : one.kind === "gate" ? `timeline-gate|${one.id}` : `timeline-event|${one.id}`;
          tl.flagMarks.push({ key, lane: lane.id, at: group.at });
          mark(() => TimelineFlags(group, now, x(group.at), iconTop), 2);
        }
      }

      // The links on show, each between its two lanes, those too close to
      // tell apart one arrow: over the lanes' boxes, under every word.
      const linksEl = div({ class: "app-tl-links" });
      tl.linkMarks = [];
      if (!linkState.far) {
        const fold = (id) => (linkState.folded && id.startsWith("project:") ? "projects" : id);
        const onShowLinks = linkState.all.filter((l) => pointIn(l.at)).map((l) => ({ ...l, from: fold(l.from), to: fold(l.to), link: l }));
        for (const g of L.timelineJoinLinks(onShowLinks, view, tlViewPx)) {
          const from = laneGeom.get(g.from);
          const to = laneGeom.get(g.to);
          if (from === undefined || to === undefined || g.from === g.to) continue;
          tl.linkMarks.push({ key: tlLinkKey(g.kind, g.from, g.to, g.at), lane: g.to, at: g.at, end: g.at });
          draws.push({ laneEl: linksEl, make: () => TimelineLink(g, from, to, now, pxOf, linkState.parties.length), weight: 3 });
        }
      }

      const reach = tl.reach;
      const overlays = [];
      // The cycles', merges' and CRs' names, drawn with the marks.
      const named = [];
      for (const n of names) {
        const line = lineOf.get(n) ?? 0;
        const lineTop = 22 + line * TL_NAME_LINE_PX;
        if (n.kind === "cr") {
          named.push(
            button(
              {
                "data-testid": "timeline-cr-name",
                "data-cr": n.cr,
                class: "app-tl-cr-name",
                title: `${n.cr}: fit the view to it`,
                style: `left:${n.left}px;top:${lineTop - 20}px`,
                onclick: () => void timelineFit({ kind: "cr", cr: n.cr }),
              },
              n.cr,
            ),
          );
        } else if (n.kind === "cycle") {
          const c = n.c;
          named.push(
            tlCardFor(
              div(
                {
                  "data-testid": "timeline-cycle",
                  "data-cycle-id": c.cycleId,
                  "data-start": c.startedAt,
                  ...(c.endedAt !== undefined ? { "data-end": c.endedAt } : {}),
                  class: "app-tl-cycle",
                  "aria-label": `cycle ${c.cycleId} (${c.kind}) of ${c.cr}: ${tlAt(c.startedAt, now)} – ${c.endedAt === undefined ? "now" : tlAt(c.endedAt, now)}`,
                  style: `left:${x(c.startedAt)}%;top:${lineTop}px`,
                  role: "link",
                  tabindex: "-1",
                  onclick: () => tlOpenCycle(c),
                  onkeydown: (e) => {
                    if (e.key !== "Enter") return;
                    e.preventDefault();
                    tlOpenCycle(c);
                  },
                },
                span({ class: "app-tl-cycle-tag", ...(n.back > 0 ? { style: `left:${4 - n.back}px` } : {}) }, `${c.cycleId} ${c.kind}`),
              ),
              tlCardOfCycle(c),
            ),
          );
        } else {
          const m = n.m;
          named.push(
            tlCardFor(
              div(
                {
                  "data-testid": "timeline-merge",
                  "data-cr": m.cr,
                  "data-at": m.at,
                  class: `app-tl-merge${n.flip === true ? " app-tl-merge-flip" : ""}`,
                  "aria-label": `${m.cr} merged ${tlAt(m.at, now)}`,
                  style: `left:${x(m.at)}%;top:${n.quiet === true ? 22 : lineTop}px`,
                },
                n.quiet === true
                  ? ""
                  : span(
                      { class: "app-tl-merge-tag", ...(n.back > 0 ? { style: n.flip === true ? `left:${4 - n.back}px` : `right:${n.back - 4}px` } : {}) },
                      `✓ ${m.cr} merged`,
                    ),
              ),
              tlCardOfMerge(m),
            ),
          );
        }
      }
      if (reach !== null && Number.isFinite(reach.first) && pointIn(reach.first)) {
        overlays.push(
          div(
            { class: "app-tl-before app-tl-fit", style: `left:0;width:${x(reach.first)}%`, title: `no records before ${tlAt(reach.first, now)}` },
            span({ class: "app-tl-word-text" }, "no records before this"),
          ),
          div({ "data-testid": "timeline-records-begin", "data-at": reach.first, class: "app-tl-edge", style: `left:${x(reach.first)}%`, title: `the board's records begin ${tlAt(reach.first, now)}` }),
        );
      }
      const REACH_WORDS = { runs: "runs are whole from here", telemetry: "state and spend reports are whole from here" };
      for (const kind of ["runs", "telemetry"]) {
        const at = reach?.wholeSince?.[kind];
        if (!Number.isFinite(at) || !pointIn(at)) continue;
        overlays.push(
          div(
            { "data-testid": "timeline-reach", "data-kind": kind, "data-at": at, class: "app-tl-edge app-tl-reach", style: `left:${x(at)}%` },
            span({ class: "app-tl-edge-tag" }, REACH_WORDS[kind]),
          ),
        );
      }
      for (const st of tl.asked.filter((s) => s.status === "failed" && s.since < until && s.until > since)) {
        const from = Math.max(st.since, since);
        const to = Math.min(st.until, until);
        overlays.push(
          div(
            {
              "data-testid": "timeline-stretch-error",
              "data-since": st.since,
              "data-until": st.until,
              class: "app-tl-stretch-error",
              style: `left:${x(from)}%;width:${x(to) - x(from)}%`,
            },
            span({}, `${tlAt(st.since, now)} – ${tlAt(st.until, now)} couldn't be read${st.error ? `: ${st.error}` : ""}`),
            button({ "data-testid": "timeline-retry", class: "app-chip", onclick: () => timelineRetry(st) }, "read it again"),
          ),
        );
      }

      // Within the CR picked, a tick says the time since it began over its
      // clock; past its edges, and for a wave or a release, the clock and the
      // day.
      // While one CR is fitted, the minutes run all the way across.
      const crExtent = scope !== null && scope.kind === "cr" ? extent : null;
      const crFitted = crExtent !== null && (tlFittedByRecord(view) || tlIsFitted(view, crExtent));
      const ticks = L.timelineAxisTicks(since, until, boardZone(), crExtent?.first);
      const Tick = (t) => {
        const within = crExtent !== null && t.at >= crExtent.first && (crFitted || t.at <= crExtent.last);
        const pos = x(t.at);
        const align = pos < 4 ? " app-tl-tick-start" : pos > 96 ? " app-tl-tick-end" : "";
        let top = "";
        if (within) top = span({ "data-testid": "timeline-axis-elapsed", class: "app-tl-tick-elapsed" }, L.timelineElapsed(t.at - crExtent.first));
        else if (t.clock !== null && (crExtent !== null || t.dayNamed)) top = span({ class: "app-tl-tick-day" }, t.day);
        return span(
          { "data-testid": "timeline-axis-tick", "data-at": t.at, class: `app-tl-tick${align}`, style: `left:${pos}%` },
          top,
          span({ class: "app-tl-tick-clock" }, t.clock ?? t.day),
        );
      };
      const overlaysEl = div({ class: "app-tl-overlays" }, overlays);
      const viewEl = div(
        {
          "data-testid": "timeline-view",
          "data-since": since,
          "data-until": until,
          class: "app-tl-view",
          onwheel: tlOnWheel,
          onpointerdown: tlPullFrom,
          onpointermove: tlLineHoverFrom,
          onpointerleave: tlLineLeave,
          onpointerover: tlCardPointerOver,
          onpointerout: tlCardPointerOut,
          onkeydown: tlOnKeydown,
          // It takes the focus when the mark that had it is drawn no more.
          tabindex: "-1",
          "aria-label": "The timeline: the arrows walk its marks, Page Up and Page Down scroll, + and − zoom",
        },
        // The line's label stays at the top of the lanes in sight as they scroll.
        div({ class: "app-tl-orange-pin" }, () => TimelineLineLabel(view, lineLabelTop)),
        div({ class: "app-tl-lanes", style: `margin-top:${topPx}px` }, rows, linksEl),
        overlaysEl,
        TimelineLine(view),
      );
      viewEl.addEventListener("focus", tlMarkFocus, true);
      viewEl.addEventListener("focus", tlCardFocus, true);
      viewEl.addEventListener("blur", tlCardBlur, true);
      for (const n of named) draws.push({ laneEl: overlaysEl, make: () => n, weight: 2 });
      // The lanes and their labels scroll in a room of their own; the axis
      // stands below it, in sight however tall the lanes. Drawn again, the
      // room keeps where it was scrolled to, before a mark the keyboard was
      // on takes the focus again and brings itself into sight.
      const roomEl = div(
        { class: "app-tl-room", onscroll: (e) => (tlRoomTop = e.currentTarget.scrollTop) },
        div(
          { class: "app-tl-room-body" },
          div({ class: "app-tl-labels" }, div({ class: "app-tl-top-gap", style: `height:${topPx}px` }), labels),
          viewEl,
        ),
      );
      queueMicrotask(() => {
        if (roomEl.isConnected && roomEl.scrollTop !== tlRoomTop) roomEl.scrollTop = tlRoomTop;
      });
      tlDrawMarks(viewEl, draws, hadFocus);
      return div(
        { class: "app-tl-chart" },
        roomEl,
        div(
          { class: "app-tl-axis-row" },
          div({ class: "app-tl-axis-gap" }),
          div({ class: "app-tl-axis", style: `height:${TL_AXIS_PX}px` }, ticks.map(Tick)),
        ),
      );
    };

    const TimelineBody = () => {
      void tlRev.val;
      if (tlNothing.val) {
        return div({ "data-testid": "timeline-nothing", class: "app-empty" }, "Nothing on record yet: no CR is in progress and no wave is planned.");
      }
      const scope = tlScope.val;
      // A stretch opened by its address stands with no scope lit.
      if (scope === null) return tlView.val === null ? div({ class: "app-empty" }, "reading where the work is…") : TimelineChart(tlView.val);
      const extent = tl.extents.get(tlScopeQuery(scope));
      if (extent === null) {
        return div({ "data-testid": "timeline-empty", class: "app-empty" }, `Nothing on record for ${tlScopeWords(scope)} yet.`);
      }
      if (extent !== undefined && extent !== "reading" && extent.error !== undefined) {
        return div({ class: "app-empty" }, `Where ${tlScopeWords(scope)} lies couldn't be read: ${extent.error}`);
      }
      const view = tlView.val;
      if (view === null) return div({ class: "app-empty" }, "reading the timeline…");
      return TimelineChart(view);
    };

    // The scope's state: done once its CRs have merged, running until then.
    const tlScopeDone = (scope) => {
      const queue = Array.from(state.queue);
      const merged = (cr) => [...tl.merges.values()].some((m) => m.cr === cr) || ["COMPLETED", "COMPLETED_UNTRACKED"].includes(queue.find((r) => r.cr === cr)?.status);
      if (scope.kind === "cr") return merged(scope.cr);
      const rows = queue.filter((r) => r.release === scope.release && (scope.kind === "release" || r.wave === scope.wave) && !L.isDeadCr(r));
      return rows.length > 0 && rows.every((r) => merged(r.cr));
    };

    // One line above the lanes: the scope's state, how long it has run, the
    // actors on show, their spend against their caps, each kind apart, and
    // how many of their costs are unknown.
    // A CR this long or longer is summed up by its days.
    const TL_DAYS_SUMMARY_MS = 2 * 24 * 3_600_000;
    // Whether an orchestrator's session is idle through the whole view.
    const tlIdleThrough = (session, view, now) => {
      const lane = tlLaneOf(session.lane);
      if (lane.kind !== "orchestrator") return false;
      const started = [...tl.sessions.values()].filter((s) => s.dispatchedBy === lane.orchestrator);
      return L.timelineOrchestratorIdle([session], started, now, tl.reach?.wholeSince?.telemetry).some((i) => i.start <= view.since && i.end >= view.until);
    };
    const TimelineSummary = () => {
      void tlRev.val;
      // It tells the time: it goes on with the clock, the view moved or not.
      void tickNow.val;
      const view = tlView.val;
      const scope = tlScope.val;
      const extent = tlScopeExtent();
      if (view === null || scope === null || extent === null) return span();
      const now = Date.now();
      const { sessions, runs } = tlOnShow(view, now);
      const spend = L.timelineLaneSpend(sessions);
      const actors = new Set(sessions.map((s) => s.agentId)).size;
      // What is on show: the scope fitted; the whole release, zoomed out to
      // it; else the part of the scope in view, or the view where none is.
      const widest = tlWidestRelease();
      const scopeFitted = tlFittedByRecord(view) || tlIsFitted(view, extent);
      const asRelease = !scopeFitted && widest !== null && widest.fitted.since === view.since && widest.fitted.until === view.until;
      const shownScope = asRelease ? { kind: "release", release: widest.release } : scope;
      const fitted = asRelease || scopeFitted;
      const reach = asRelease ? widest.extent : extent;
      const inView = { first: Math.max(view.since, reach.first), last: Math.min(view.until, reach.last) };
      const shown = fitted ? reach : inView.last > inView.first ? inView : { first: view.since, last: view.until };
      const done = tlScopeDone(shownScope);
      const lengthMs = shown.last - shown.first;
      const scopeMs = reach.last - reach.first;
      const stretchMs = view.until - view.since;
      const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
      // The CRs on show of which no session is on record: their actors and
      // spend can't be known. With none known at all the summary says so; with
      // some, it counts those it knows and how many CRs are without sessions.
      const withSessions = new Set([...tl.sessions.values()].map((s) => s.cr));
      const crsShown = new Set([...sessions, ...runs].map((r) => r.cr).filter((cr) => typeof cr === "string"));
      if (shownScope.kind === "cr") crsShown.add(shownScope.cr);
      const unknownCrs = [...crsShown].filter((cr) => !withSessions.has(cr)).length;
      const actorsPart = () =>
        actors === 0 && unknownCrs > 0
          ? [span({ "data-testid": "timeline-summary-actors", "data-unknown": "true" }, "actors unknown"), " · ", span({ "data-testid": "timeline-summary-cost-unknown" }, "cost unknown")]
          : [
              span({ "data-testid": "timeline-summary-actors", "data-count": actors }, plural(actors, "actor", "actors")),
              ...(unknownCrs > 0 && shownScope.kind !== "cr"
                ? [" · ", span({ "data-testid": "timeline-summary-unknown-crs", "data-count": unknownCrs }, `${plural(unknownCrs, "CR", "CRs")} without sessions`)]
                : []),
            ];
      const parts = [span({ "data-testid": "timeline-summary-state" }, done ? "done" : "running"), " · "];
      if (stretchMs <= TL_CLOSE_MS) {
        // Close in: the minutes on show of the scope's, the runs in view, and
        // the agents at work in it, an orchestrator idle throughout not counted.
        const atWork = new Set(sessions.filter((s) => !tlIdleThrough(s, view, now)).map((s) => s.agentId)).size;
        parts.push(
          span(
            { "data-testid": "timeline-summary-length", "data-ms": lengthMs },
            `${plural(Math.round(stretchMs / 60_000), "minute", "minutes")} of ${Math.round(scopeMs / 60_000)}`,
          ),
          " · ",
          span({ "data-testid": "timeline-summary-runs", "data-count": runs.length }, plural(runs.length, "run", "runs")),
          " · ",
          span({ "data-testid": "timeline-summary-actors", "data-count": atWork }, `${plural(atWork, "agent", "agents")} at work`),
        );
      } else if (shownScope.kind !== "cr" || scopeMs >= TL_DAYS_SUMMARY_MS) {
        // A wave, a release or a long CR: its days on show, by the board's own, and the CRs on show.
        const days = L.timelineDays(shown.first, shown.last, boardZone()).length;
        const crs = new Set([...sessions, ...runs].map((r) => r.cr).filter((cr) => typeof cr === "string")).size;
        parts.push(
          span({ "data-testid": "timeline-summary-length", "data-ms": lengthMs }, plural(days, "day", "days")),
          " · ",
          span({ "data-testid": "timeline-summary-crs", "data-count": crs }, plural(crs, "CR", "CRs")),
          " · ",
          ...actorsPart(),
        );
      } else {
        parts.push(span({ "data-testid": "timeline-summary-length", "data-ms": lengthMs }, L.timelineLengthWords(lengthMs)), " · ", ...actorsPart());
      }
      if (spend.costs.length > 0) {
        parts.push(" · ");
        spend.costs.forEach((c, i) =>
          parts.push(
            i > 0 ? " · " : "",
            span(
              { "data-testid": "timeline-summary-cost", "data-cost-source": c.source, "data-notional": costBilling(c), title: costTitle(c) },
              fmtUsd(c.usd),
              costWords(c),
            ),
          ),
        );
        if (spend.capUsd !== undefined) parts.push(" of ", span({ "data-testid": "timeline-summary-cap" }, fmtUsd(spend.capUsd)));
      }
      if (spend.unpriced > 0) {
        parts.push(
          " · ",
          span(
            { "data-testid": "timeline-summary-unpriced", "data-count": spend.unpriced },
            `${spend.unpriced} ${spend.unpriced === 1 ? "cost" : "costs"} unknown`,
          ),
        );
      }
      return span({ "data-testid": "timeline-summary", class: "app-tl-summary" }, parts);
    };

    // The key: one item per kind of mark on show, each only while one is drawn.
    const TL_KEY = [
      { mark: "run-passed", words: "run passed", shows: (o) => o.runs.some((r) => r.outcome === "passed") },
      { mark: "run-failed", words: "run failed", shows: (o) => o.runs.some((r) => r.outcome === "failed") },
      { mark: "run-cancelled", words: "run cancelled", shows: (o) => o.runs.some((r) => r.outcome === "aborted") },
      { mark: "state", words: "blocked, or working again", shows: (o) => o.states.length > 0 },
      { mark: "link-start", words: "starts an agent", shows: (o) => o.links.some((l) => l.kind === "start") },
      { mark: "link-report", words: "reports back", shows: (o) => o.links.some((l) => l.kind === "report") },
      { mark: "link-message", words: "message", shows: (o) => o.links.some((l) => l.kind === "message") },
      // The events' icons on show, in their order of rank.
      ...L.TIMELINE_FLAG_RANK.map((icon) => ({
        mark: `flag-${icon}`,
        words: TL_ICON_WORDS[icon],
        icon,
        shows: (o) => o.flags.some((f) => L.timelineFlagIcon(f) === icon),
      })),
    ];
    const TimelineKey = () => {
      void tlRev.val;
      const view = tlView.val;
      const layers = tlLayers.val;
      const now = Date.now();
      const held = view === null ? null : tlOnShow(view, now);
      // A mark whose layer is off is not on show, and the key names it not;
      // nor a link the switches leave off, or one far out.
      const links = view === null ? [] : tlLinksOf(view, now).all.filter((l) => l.at >= view.since && l.at < view.until);
      const flags = held === null || !layers.events ? [] : [...held.events.map((e) => ({ ...e, kind: "event" })), ...held.gates.map((g) => ({ ...g, kind: "gate" }))];
      const onShow = held === null ? null : { ...held, runs: layers.runs ? held.runs : [], links, flags };
      return div(
        { "data-testid": "timeline-key", class: "app-tl-key", "aria-label": "What the marks are" },
        onShow === null
          ? ""
          : TL_KEY.filter((k) => k.shows(onShow)).map((k) =>
              span(
                { "data-testid": "timeline-key-item", "data-mark": k.mark, class: "app-tl-key-item" },
                k.icon !== undefined ? TimelineIcon(k.icon, 14) : span({ class: `app-tl-key-glyph app-tl-key-${k.mark}`, "aria-hidden": "true" }),
                k.words,
              ),
            ),
      );
    };

    // One step in or out about `about`; out, it stops at the whole release
    // the view is in, drawn whole.
    const timelineZoom = async (which, about) => {
      if (which === "out") await timelineReadReleases();
      const view = tlView.val;
      const most = tlWidest();
      if (view === null || !L.timelineCanZoom(view, which, most)) return;
      const next = L.timelineZoomView(view, which, most, about);
      const widest = tlWidestView();
      tlView.val = which === "out" && widest !== null && next.until - next.since >= most ? widest : next;
      timelineReadView();
    };
    const TimelineZoomButton = (which, glyph, words) => {
      const off = () => {
        void tlRev.val;
        return tlView.val === null || !L.timelineCanZoom(tlView.val, which, tlWidest());
      };
      return button(
        {
          "data-testid": `timeline-zoom-${which}`,
          class: "app-chip",
          disabled: off,
          "aria-disabled": () => String(off()),
          "aria-label": words,
          title: words,
          onclick: () => void timelineZoom(which),
        },
        glyph,
      );
    };
    // fit: lit while the view is the one fitted to the scope picked; a click fits it again.
    const TimelineFitButton = () => {
      const lit = () => {
        void tlRev.val;
        return tlFittedByRecord(tlView.val);
      };
      return button(
        {
          "data-testid": "timeline-fit",
          class: () => (lit() ? "app-chip on" : "app-chip"),
          "aria-pressed": () => String(lit()),
          title: "Fit the view to what is picked",
          onclick: () => {
            if (tlScope.val !== null) void timelineFit(tlScope.val);
          },
        },
        "fit",
      );
    };

    // now: offered only while the view does not reach now; it brings now
    // back into the view, at the zoom it has, and the view follows it again.
    const timelineToNow = () => {
      const view = tlView.val;
      if (view === null) return;
      const width = view.until - view.since;
      const until = Date.now() + Math.floor(width / 10);
      tlView.val = { since: until - width, until };
      timelineReadView();
    };
    const TimelineNowButton = () => {
      void tickNow.val;
      const view = tlView.val;
      if (view === null || tlReachesNow(view, Date.now())) return span();
      return button(
        { "data-testid": "timeline-now", class: "app-chip on", title: "Bring now into the view, and follow it", onclick: timelineToNow },
        "now →",
      );
    };

    // Escape lets a put line go, from its handle, the chart's marks or its row,
    // once anything nearer has had it.
    const tlLineEscape = (e) => {
      if (e.key !== "Escape" || e.defaultPrevented || tlLinePutAt() === null) return;
      e.preventDefault();
      e.stopPropagation();
      tlLineFree();
    };

    // The handle, dragged, puts the line on whole ticks of the project's clock;
    // a press with no move lets a put line go. Either gives it the focus.
    const TL_LINE_DRAG_PX = 2;
    const tlLineGrab = (e) => {
      if (e.button !== 0) return;
      const v = tlView.val;
      const box = tlViewEl()?.getBoundingClientRect();
      if (v === null || box === undefined || !(box.width > 0)) return;
      e.preventDefault();
      const handle = e.currentTarget;
      handle.focus();
      const tick = L.timelineLineTick(v.until - v.since, box.width);
      const startX = e.clientX;
      let moved = false;
      tlLineDragging = true;
      document.body.classList.add("app-tl-dragging");
      const move = (m) => {
        if (!moved && Math.abs(m.clientX - startX) < TL_LINE_DRAG_PX) return;
        moved = true;
        const at = v.since + ((m.clientX - box.left) / box.width) * (v.until - v.since);
        tlLinePutTo(L.timelineLineSnap(at, tick, boardZone()));
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
        tlLineDragging = false;
        document.body.classList.remove("app-tl-dragging");
        if (!moved && tlLinePutAt() !== null) tlLineFree();
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    };
    // With the focus: the left and right keys move it a tick, Home and End to
    // the view's edges, each putting it.
    const tlLineKey = (e) => {
      const v = tlView.val;
      if (v === null) return;
      const at = tlLineAt();
      const tick = L.timelineLineTick(v.until - v.since, tlViewWidth());
      const to = { ArrowRight: at + tick, ArrowLeft: at - tick, Home: v.since, End: v.until }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      tlLinePutTo(to);
    };
    // It stands outside the chart, over the axis at the line's foot.
    const TimelineLineHandle = () => {
      tlHandleEl = div(
        {
          "data-testid": "timeline-line-handle",
          class: "app-tl-orange-handle",
          role: "slider",
          tabindex: "0",
          "aria-label": "The orange line",
          "aria-valuenow": () => tlLineAt(),
          "aria-valuetext": () => tlLineWords(tlLineAt()),
          title: () =>
            tlLinePutAt() !== null
              ? "The orange line is put here: Escape, or a click on this handle, lets it follow the pointer again"
              : "The orange line follows the pointer: drag this handle to put it",
          style: "display:none",
          onpointerdown: tlLineGrab,
          onkeydown: tlLineKey,
          onfocus: () => {
            tlLineHeld.val = true;
          },
          onblur: () => {
            tlLineHeld.val = false;
          },
        },
        span({ class: "app-tl-orange-grip", "aria-hidden": "true" }, span(), span(), span()),
      );
      return tlHandleEl;
    };

    // Under the chart, the row: the line's day, hour and minute, each with a
    // back and an on arrow. A number typed is taken on Enter or on leaving
    // its box; a moment off the screen slides the view to it.
    const TL_LINE_UNITS = ["day", "hour", "minute"];
    const TL_LINE_UNIT_MOST = { hour: 23, minute: 59 };
    const TimelineLineRow = () => {
      const boxes = {};
      const typed = new Set();
      const sync = (all, at = tlLineAt()) => {
        const p = L.timelineLineParts(at, boardZone());
        const values = { day: p.day, hour: tlPad2(p.hour), minute: tlPad2(p.minute) };
        for (const unit of TL_LINE_UNITS) {
          if (all || !typed.has(unit)) boxes[unit].value = values[unit];
        }
        if (all) typed.clear();
      };
      const putTo = (at) => {
        const put = tlLinePutTo(at);
        const v = tlView.val;
        if (v !== null && (put < v.since || put > v.until)) tlMoveTo(put - (v.until - v.since) / 2);
        sync(true);
      };
      const take = (unit) => {
        const at = tlLineAt();
        const p = L.timelineLineParts(at, boardZone());
        const value = boxes[unit].value.trim();
        let parts = null;
        if (unit === "day") {
          if (/^\d{4}-\d{2}-\d{2}$/.test(value)) parts = { ...p, day: value };
        } else if (/^\d{1,2}$/.test(value) && Number(value) <= TL_LINE_UNIT_MOST[unit]) {
          parts = { ...p, [unit]: Number(value) };
        }
        if (parts === null) {
          sync(true);
          return;
        }
        putTo(L.timelineLineFromParts(parts, boardZone()) + tlSecondsOf(at));
      };
      const offAt = (unit, by) => {
        void tlRev.val;
        const now = Date.now();
        const to = L.timelineLineStep(tlLineAt(), unit, by, boardZone());
        return to < tlLineFirst(now) || to > now;
      };
      const arrow = (unit, which) => {
        const by = which === "on" ? 1 : -1;
        const words = `${which === "on" ? "One" : "Back one"} ${unit}${which === "on" ? " on" : ""}`;
        return button(
          {
            "data-testid": `timeline-line-${unit}-${which}`,
            class: "app-tl-orange-arrow",
            "aria-label": words,
            title: words,
            disabled: () => offAt(unit, by),
            onclick: () => putTo(L.timelineLineStep(tlLineAt(), unit, by, boardZone())),
          },
          which === "on" ? "▸" : "◂",
        );
      };
      for (const unit of TL_LINE_UNITS) {
        const day = unit === "day";
        boxes[unit] = input({
          "data-testid": `timeline-line-${unit}`,
          class: `app-tl-orange-box app-tl-orange-${unit}`,
          type: day ? "date" : "text",
          "aria-label": `The orange line's ${unit}`,
          ...(day
            ? {
                min: () => {
                  void tlRev.val;
                  const first = tl.reach?.first;
                  return Number.isFinite(first) ? L.timelineLineParts(first, boardZone()).day : "";
                },
                max: () => {
                  void tickNow.val;
                  return L.timelineLineParts(Date.now(), boardZone()).day;
                },
              }
            : { inputmode: "numeric", maxlength: "2" }),
          oninput: () => {
            if (!day) typed.add(unit);
          },
          onchange: () => take(unit),
          onkeydown: (e) => {
            if (e.key === "Enter" && !day) take(unit);
          },
        });
      }
      // The boxes are painted with the line, by its one writer.
      tlRowPaint = (at) => sync(false, at);
      // The line, its handle and the row follow every change of the line, the view or the records.
      van.derive(() => {
        void tlRev.val;
        tlLinePaint();
      });
      const rowEl = div(
        {
          "data-testid": "timeline-line-row",
          class: "app-tl-orange-row",
          style: () => (tlView.val === null ? "display:none" : ""),
          onkeydown: tlLineEscape,
        },
        span({ class: "app-tl-orange-row-word" }, "orange line at"),
        TL_LINE_UNITS.map((unit) => span({ class: "app-tl-orange-group" }, arrow(unit, "back"), boxes[unit], arrow(unit, "on"))),
      );
      rowEl.addEventListener("focusin", () => {
        tlLineHeld.val = true;
      });
      rowEl.addEventListener("focusout", (e) => {
        if (e.relatedTarget instanceof Node && rowEl.contains(e.relatedTarget)) return;
        tlLineHeld.val = false;
      });
      return rowEl;
    };

    const TimelinePane = () =>
      div(
        { "data-testid": "timeline-pane", class: "app-tl" },
        div(
          { class: "app-tl-bar app-tl-bar-top" },
          ScopeChips({
            prefix: "timeline",
            picker: tlPicker,
            shown: () => tlScope.val,
            choose: (c) => void timelineFit(scopeOfChoice(c)),
            look: "timeline",
          }),
          div(
            { class: "app-tl-bar-end" },
            () => TimelineSummary(),
            () => TimelineNowButton(),
            TimelineZoomButton("out", "−", "Zoom out: show more time"),
            TimelineZoomButton("in", "+", "Zoom in: show less time"),
            TimelineFitButton(),
          ),
        ),
        div({ class: "app-tl-bar app-tl-bar-key" }, TimelineSwitches(), () => TimelineKey()),
        div(
          { class: "app-tl-chart-wrap", onkeydown: tlLineEscape },
          () => TimelineBody(),
          // The handle's foot: between the lanes and the axis's words, as wide as the view.
          div(
            { class: "app-tl-orange-foot", style: () => (tlView.val === null ? "display:none" : "") },
            div({ class: "app-tl-axis-gap" }),
            div({ class: "app-tl-orange-track" }, TimelineLineHandle()),
          ),
        ),
        TimelineLineRow(),
        () => TimelineStrip(),
      );

    // The view moved to `since`, at the zoom it has, and what it comes to read.
    const tlMoveTo = (since) => {
      const v = tlView.val;
      if (v === null) return;
      const at = Math.round(since);
      if (at === v.since) return;
      tlView.val = { since: at, until: at + (v.until - v.since) };
      timelineReadView();
    };

    // Under the chart, the strip: from the first day on record to now, its
    // days named, its handle the part on show. The handle is dragged, a day
    // clicked brings it to the middle of the view, and the arrows move the
    // view back or on by half its width.
    const TL_HANDLE_LEAST_PX = 24;
    const TimelineStrip = () => {
      void tlRev.val;
      void tickNow.val;
      const v = tlView.val;
      const first = tl.reach?.first;
      if (v === null || !Number.isFinite(first)) return span();
      const now = Date.now();
      const days = L.timelineDays(first, now, boardZone());
      const since = days[0].at;
      const until = Math.max(now, since + 1);
      const pos = (t) => ((t - since) / (until - since)) * 100;
      const step = Math.max(1, Math.ceil(days.length / 12));
      const width = v.until - v.since;
      const handleEl = div({
        "data-testid": "timeline-strip-handle",
        "data-since": v.since,
        "data-until": v.until,
        class: "app-tl-strip-handle",
        title: `${tlAt(v.since, now)} – ${tlAt(v.until, now)}`,
        // Drawn within the track, however far past either end the view goes,
        // and never narrower than a hand can take hold of.
        style: (() => {
          const left = Math.max(0, Math.min(100, pos(v.since)));
          const wide = Math.max(0, Math.min(100, pos(v.until)) - left);
          return `left:min(${left}%, calc(100% - max(${TL_HANDLE_LEAST_PX}px, ${wide}%)));width:${wide}%`;
        })(),
        onpointerdown: (e) => {
          const track = e.currentTarget.parentElement;
          const trackPx = track.getBoundingClientRect().width;
          if (!(trackPx > 0)) return;
          e.preventDefault();
          e.stopPropagation();
          const startX = e.clientX;
          const startSince = v.since;
          const msPerPx = (until - since) / trackPx;
          const move = (m) => tlMoveTo(startSince + (m.clientX - startX) * msPerPx);
          const up = () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
          };
          window.addEventListener("pointermove", move);
          window.addEventListener("pointerup", up);
        },
      },
        // Its grip: three small upright lines in its middle.
        span({ class: "app-tl-strip-grip", "aria-hidden": "true" }, span(), span(), span()),
      );
      return div(
        { "data-testid": "timeline-strip", "data-since": since, "data-until": now, class: "app-tl-strip" },
        span({ class: "app-tl-strip-word" }, "scroll: drag the handle"),
        button(
          { "data-testid": "timeline-strip-back", class: "app-tl-strip-arrow", "aria-label": "Earlier", title: "Earlier", onclick: () => tlMoveTo(v.since - width / 2) },
          "◀",
        ),
        div(
          { class: "app-tl-strip-track" },
          days.map((d, i) =>
            button(
              {
                "data-testid": "timeline-strip-day",
                "data-at": d.at,
                class: `app-tl-strip-day${i % step === 0 && pos(d.at) < 94 ? "" : " app-tl-strip-day-quiet"}`,
                style: `left:${pos(d.at)}%`,
                title: d.day,
                onclick: () => tlMoveTo(d.at + 12 * 3_600_000 - width / 2),
              },
              span({ class: "app-tl-strip-day-word" }, d.day),
            ),
          ),
          handleEl,
          span({ class: "app-tl-strip-now", style: "left:100%" }, "now"),
        ),
        button(
          { "data-testid": "timeline-strip-on", class: "app-tl-strip-arrow", "aria-label": "Later", title: "Later", onclick: () => tlMoveTo(v.since + width / 2) },
          "▶",
        ),
      );
    };

    // The layers' switches, above the lanes: each turns only its own layer.
    const TimelineSwitches = () =>
      div(
        { class: "app-tl-switches", role: "group", "aria-label": "What the timeline shows" },
        span({ class: "app-tl-switches-word" }, "show"),
        // Far out, while any CR on show is one shape, the links' switches are
        // not offered; they come back as they were set.
        () => {
          void tlRev.val;
          const view = tlView.val;
          const far = view !== null && tlFarOf(view, Date.now()).works.length > 0;
          return span(
            { class: "app-tl-switches-set" },
            TL_LAYERS.filter((name) => !far || !TL_LINK_LAYERS.has(name)).map((name) =>
              button(
                {
                  "data-testid": "timeline-switch",
                  "data-switch": name,
                  class: () => (tlLayers.val[name] ? "app-chip on" : "app-chip"),
                  "aria-pressed": () => String(tlLayers.val[name]),
                  onclick: () => tlLayerToggle(name),
                },
                name,
              ),
            ),
          );
        },
      );

    const TimelinePanel = () =>
      div(
        { "data-testid": "workspace-timeline", class: greyed("app-center") },
        div(
          { "data-testid": "pane-scroll", class: "app-pane-content" },
          () =>
            isDesktopBand()
              ? TimelinePane()
              : div({ "data-testid": "timeline-not-offered", class: "app-empty" }, "The Timeline is drawn on a wide screen; it isn't offered on this one."),
        ),
      );

    // The Timeline reads only while on show: coming on show (by its address,
    // a tab, Back, or the queue landing) is the one way in.
    van.derive(() => {
      if (timelineShown() && roadmapLanded.val !== undefined) queueMicrotask(timelineEnsure);
    });


    const RoadmapBoardEmpty = () =>
      div(
        { "data-testid": "roadmap-empty", "data-scope": "board", class: "app-empty" },
        "Nothing registered on this roadmap yet — register the execution queue via " +
          "POST /projects/<key>/queue, and declare a release via release-propose " +
          "(POST /projects/<key>/release-proposals).",
      );

    const RoadmapPanel = () =>
      div({ class: greyed("app-center") }, () => {
        const releases = Array.from(state.releases);
        const proposals = Array.from(state.releaseProposals);
        // Each entry is read as a SHALLOW COPY: the spread reads the entry's
        // key set, so a key that ARRIVES on a refetch (a `lifecycle` written
        // after the page loaded) re-renders the board. A plain read of a key
        // the reactive entry does not hold yet subscribes to nothing, and the
        // row would keep its live look until an unrelated field changed.
        const entries = Array.from(state.queue, (entry) => ({ ...entry }));
        // AC28 — ONE monotonic sequence: the ledger's shipped rows in ascending
        // ship order, then the proposals read's live proposals ascending by
        // version. The two state slices stay separate and are joined by
        // `releaseStripGates` and nowhere else; the shipped leg's reversal lives
        // there too, so this surface has exactly one notion of the order.
        const gates = L.releaseStripGates(releases, proposals, boardZone());
        const focusIndex = L.releaseStripFocusIndex(gates, roadmapFocusedVersion());
        const focused = focusIndex >= 0 ? gates[focusIndex] : undefined;
        const view =
          focused === undefined ? null : L.focusedReleaseView(focused, releases, entries);
        return div(
          { "data-testid": "pane-scroll", class: "app-pane-content" },
          paneRunway(
            div(
              { "data-testid": "roadmap-zones", class: "app-roadmap-zones" },
              // AC19 — with nothing registered the three zones are not called
              // at all: skeleton chrome over an empty project is exactly what
              // the AC fails, so there is no strip, no terminal and no wave
              // box to render empty.
              gates.length === 0 && entries.length === 0
                ? RoadmapBoardEmpty()
                : [
                    RoadmapStripZone(gates, focusIndex),
                    RoadmapFlowZone(view),
                    // CR-CRU-022 §S5 — zone 3's header: the focused release's
                    // band, above its table, and only over a table.
                    focused === undefined || entries.length === 0
                      ? ""
                      : () => RoadmapProgressBand(focused.version),
                    RoadmapTableZone(view, entries),
                  ],
            ),
          ),
        );
      });

    // ── CR-CRU-011 §S3 — Workflow tab: ACTIVE view (per-CR todo over the
    // open plan) + gate-pane placeholder. The HISTORY lens lands in C4.
    // Cycle-status glyphs: active ▶ / done ✓ / failed ✗ are the CR's literal
    // glyphs; pending ○ / skipped ⊘ are the distinct text-only markers.
    const CYCLE_GLYPHS = {
      pending: "○",
      active: "▶",
      done: "✓",
      skipped: "⊘",
      failed: "✗",
    };

    // CR-CRU-020 §S1.2/§S2 — expand/collapse state for CR groups and
    // cycle rows. Keyed OUTSIDE the render tree
    // (surface-keyed — the CR-016 one-rule precedent) so poll-tick
    // re-renders and the detail pane swap never reset an expansion. Each KEY
    // owns its own van.state rev and each slot's OWN child binding reads only
    // its key's rev, so a toggle re-renders only that slot — row/group element
    // identity is preserved across clicks. (One shared rev re-rendered EVERY
    // lens binding on any toggle, remounting a CR group's cycle rows beneath
    // the very row being clicked — CR-CRU-018 DN decision 11, where the row
    // itself is the toggle.)
    const lensOpenKeys = new Set();
    const lensOpenRevs = new Map();
    const lensRev = (key) => {
      let rev = lensOpenRevs.get(key);
      if (rev === undefined) {
        rev = van.state(0);
        lensOpenRevs.set(key, rev);
      }
      return rev;
    };
    const lensKey = (kind, id) => `${kind}:${state.route.projectKey}:${id}`;
    const lensOpen = (key) => {
      lensRev(key).val; // subscribe the enclosing binding to THIS key's flips
      return lensOpenKeys.has(key);
    };
    const lensToggle = (key) => {
      if (!lensOpenKeys.delete(key)) lensOpenKeys.add(key);
      lensRev(key).val += 1;
    };
    // Opens `key` when closed, never closes it (the drill-through landings).
    const lensOpenOn = (key) => {
      if (lensOpenKeys.has(key)) return;
      lensOpenKeys.add(key);
      lensRev(key).val += 1;
    };
    // ▸/▾ — the drill-in tree's expand affordance (design language: rows
    // stay text-color only; the glyph is the visual cue).
    const ToggleGlyph = (key) =>
      span({ class: "app-toggle-glyph" }, () => (lensOpen(key) ? "▾" : "▸"));

    // Runs linked to a cycle via the §S0 `context.cycleId` passthrough.
    // §S6 #3 (re-baselined 2026-07-17) — CHRONOLOGICAL, latest LAST: run
    // lists inside a cycle sort by timestamp ascending regardless of the
    // events array's arrival order (latest-first stays EXCLUSIVELY the
    // History section's wave/CR-group ordering).
    const linkedRunsFor = (cycleId) =>
      state.events
        .filter(
          (e) =>
            e.projectKey === state.route.projectKey &&
            L.isTestRun(e) &&
            e.context?.cycleId === cycleId,
        )
        .sort((a, b) => a.timestamp - b.timestamp);

    // CR-CRU-016 binding — a linked run opens as a pane state of the
    // WORKFLOW pane through the SAME openDrillin path as cards/markers
    // (one-rule: no tab switch, tabs-hide, `← workflow` back chip).
    // CR-CRU-021 §S6 #3 — the run entry carries the CR-007 mask-icon (never
    // the mock's literal 🧪 emoji) and the PLAIN `P/T` ratio for pass AND
    // fail, colored via class only.
    const LinkedRunRow = (e) =>
      div(
        {
          "data-testid": "linked-run-row",
          "data-run-id": e.id,
          class: "app-linked-run-row",
          onclick: () => openDrillin(e.id),
        },
        span(
          eventIconProps(e),
          span({
            "data-testid": "icon-glyph",
            class: "app-icon-mask",
            "data-kind": "test",
          }),
        ),
        span({ class: "app-agent-id" }, e.agentId),
        span(
          { class: e.failed > 0 ? "app-ratio-fail" : "app-ratio-pass" },
          `${e.passed}/${e.total}`,
        ),
        span({ class: "app-card-meta" }, rel(e.timestamp)),
      );

    // §S6 #3 (cycle 13, gap 1) — the ACTIVE cycle's open span renders its
    // linked runs as ONE INLINE FLOW: `<icon> <agent> <ratio> · … · awaiting
    // orchestrator confirm`. Inline-level entries (span, `app-inline-run`),
    // literal `·` text-node separators, NO per-run age stamp (the mock has
    // none — the stacked block rows with "ago" were the drift this fixes).
    // A repeated run folds into one chip: `count` is how many consecutive
    // repeats the chip stands for, `e` the latest of them (its id, colour and
    // click). A count of two or more appends `×<n>` and the latest run's
    // clock time (not an age) and carries `data-run-count`; a count of one
    // renders the plain entry.
    const InlineRunEntry = (e, count = 1) =>
      span(
        {
          "data-testid": "linked-run-row",
          "data-run-id": e.id,
          ...(count > 1 ? { "data-run-count": String(count) } : {}),
          class: "app-inline-run",
          onclick: () => openDrillin(e.id),
        },
        span(
          eventIconProps(e),
          span({
            "data-testid": "icon-glyph",
            class: "app-icon-mask",
            "data-kind": "test",
          }),
        ),
        span({ class: "app-agent-id" }, e.agentId),
        " ",
        // An aborted run never reached a verdict: it says so, uncoloured,
        // instead of a ratio it never had.
        isAbortedRun(e)
          ? span({ class: "app-card-meta" }, "aborted")
          : span(
              { class: e.failed > 0 ? "app-ratio-fail" : "app-ratio-pass" },
              `${e.passed}/${e.total}`,
            ),
        count > 1
          ? span(
              { class: "app-card-meta" },
              ` ×${count} ${L.clockTime(e.timestamp, Date.now(), boardZone())}`,
            )
          : null,
      );

    // CR-CRU-017 §S3 — the same inline entry for a run that is STILL RUNNING:
    // agent + live elapsed timer instead of a ratio it does not have, and no
    // click handler (the not-clickable-while-running rule holds wherever a
    // running run is rendered, not just on the timeline card).
    const InlineRunningEntry = (run) =>
      span(
        {
          "data-testid": "open-span-running-entry",
          "data-run-id": run.runId,
          class: "app-inline-run app-inline-run-running",
        },
        span(
          eventIconProps(run),
          span({
            "data-testid": "icon-glyph",
            class: "app-icon-mask",
            "data-kind": "test",
          }),
        ),
        span({ class: "app-agent-id" }, run.agentId),
        " ",
        RunningElapsed(run.startedAt),
      );

    /** §S3 — this cycle's currently-running runs, from the open-run slice. */
    const runningRunsFor = (cycleId) =>
      state.openRuns.filter(
        (run) =>
          run.projectKey === state.route.projectKey && run.context?.cycleId === cycleId,
      );

    // §S6 #3 (cycle 18, live-review) — the open-span row exists only WITH
    // linked runs; with ZERO cycleId-linked runs there is nothing awaiting
    // confirm, so NO container (and no annotation) renders at all.
    // CR-CRU-017 §S3 — a currently-RUNNING run counts as content for the same
    // reason: the active cycle's span must show it live. So the span renders
    // when there is either a settled linked run or a running one.
    // Consecutive repeated settled runs fold into one chip with a count and
    // the latest run's clock time; running entries never fold.
    const OpenSpan = (cycleId) => {
      const runs = linkedRunsFor(cycleId);
      const running = runningRunsFor(cycleId);
      if (runs.length === 0 && running.length === 0) return null;
      const parts = [];
      for (const chip of L.foldRepeatedRuns(runs)) {
        parts.push(InlineRunEntry(chip.run, chip.count), " · ");
      }
      // Running entries come LAST in this chronological flow: they started
      // after everything already settled in the span.
      for (const run of running) {
        parts.push(InlineRunningEntry(run), " · ");
      }
      parts.push(
        span(
          {
            "data-testid": "open-span-annotation",
            class: "app-card-meta app-open-span-annotation",
          },
          "awaiting orchestrator confirm",
        ),
      );
      return div({ "data-testid": "open-span", class: "app-open-span" }, parts);
    };

    // CR-CRU-021 §S6 #2 (re-baselined 2026-07-17) — DONE rows are BARE: the
    // ✓ glyph IS the done signal, no status narration at all (the removed
    // "done — GREEN confirmed[ by X]" / "done — report accepted" forms; the
    // orchestrator identity stamps the CR ROOT instead). ACTIVE keeps
    // `· ACTIVE`; pending/skipped/failed keep their status word.
    const cycleNarration = (cycle) => {
      if (cycle.status === "active") return "ACTIVE";
      if (cycle.status === "done") return null;
      return cycle.status;
    };

    // CR-CRU-025 §S1 — shared 10s locate-blink. Adds a marker CSS class to a
    // target element and schedules a JS timer that removes it after EXACTLY
    // 10s ("CSS animation with a JS-cleared marker class"). Re-triggering
    // resets the clock: any prior timer is cleared first so the blink never
    // stacks. Reusable — C2 drives the inverse (run→cycle) direction through
    // this same helper.
    const LOCATE_BLINK_CLASS = "app-locate-blink";
    let locateBlinkTimer = null;
    let locateBlinkTarget = null;
    const locateBlink = (el) => {
      if (locateBlinkTimer !== null) {
        clearTimeout(locateBlinkTimer);
        locateBlinkTimer = null;
      }
      if (locateBlinkTarget !== null && locateBlinkTarget !== el) {
        locateBlinkTarget.classList.remove(LOCATE_BLINK_CLASS);
      }
      locateBlinkTarget = el;
      el.classList.add(LOCATE_BLINK_CLASS);
      locateBlinkTimer = setTimeout(() => {
        el.classList.remove(LOCATE_BLINK_CLASS);
        locateBlinkTimer = null;
        locateBlinkTarget = null;
      }, 10000);
    };

    // CR-CRU-032 §S3 (VERIFY 1B) — the accurate reason a `→ Runs` pill wears
    // once its boundary is server-confirmed pruned, shared by the render-time
    // dim (fresh re-mounts) and the imperative reflect on the clicked pill.
    const PRUNED_PILL_REASON =
      "This cycle's Runs boundary has been pruned from the retained timeline";

    // §S3 (VERIFY 1B) — reflect the confirmed-pruned verdict onto the exact
    // `→ Runs` element the user activated. The stored state.prunedCycles below
    // dims every FRESH render of this cycle's pill; this reflects the same
    // verdict on the ALREADY-rendered node that triggered the anchor-fetch
    // (the tab has swapped to Runs by now, detaching that node from the live
    // tree — VanJS no longer rebinds it, so the clicked control updates itself
    // directly). Idempotent; mirrors the render-time dim styling exactly.
    const reflectPrunedPill = (pillEl) => {
      if (pillEl === null || pillEl === undefined) return;
      pillEl.classList.add("app-pill-dim");
      pillEl.setAttribute("aria-disabled", "true");
      pillEl.setAttribute("title", PRUNED_PILL_REASON);
      pillEl.setAttribute("aria-label", PRUNED_PILL_REASON);
    };

    // CR-CRU-025 §S1 — after the one-rule tab swap to Runs, the declared
    // boundary for `cycleId` re-renders asynchronously; retry (real timers,
    // never the 10s blink delay) until it mounts, then scroll it into view
    // and blink it. `pillEl` (CR-CRU-032 §S3) is the clicked `→ Runs` node,
    // threaded through so a confirmed-pruned anchor-fetch can reflect the dim
    // verdict back onto it.
    const revealDeclaredMarker = (cycleId, attempts = 0, anchored = false, pillEl = null) => {
      // CR-CRU-120 §S3 — a cycle's Runs boundary is its `declared-marker` once
      // it has closed and its `cycle-span-open` header while it is still
      // ACTIVE (both emitted by `timelineRows`, both carrying `data-cycle-id`).
      // Either match scrolls + blinks identically; this function never needs to
      // know which kind it found (same comma-selector shape as revealCycleRow).
      const marker = document.querySelector(
        `[data-testid="declared-marker"][data-cycle-id="${cycleId}"], ` +
          `[data-testid="cycle-span-open"][data-cycle-id="${cycleId}"]`,
      );
      if (marker !== null) {
        marker.scrollIntoView();
        locateBlink(marker);
        return;
      }
      if (attempts < 30) {
        setTimeout(() => revealDeclaredMarker(cycleId, attempts + 1, anchored, pillEl), 5);
        return;
      }
      // CR-CRU-032 §S2 — the marker never mounted from the loaded window: this
      // cycle's boundary is beyond the loaded feed (not necessarily pruned).
      // Anchor-fetch it ONCE (`anchored` guards against a fetch loop) — a
      // beyond-window boundary comes back with events to merge, a truly-pruned
      // one comes back empty and surfaces §S3 feedback. Never a silent give-up.
      if (!anchored) anchorFetchRuns(cycleId, pillEl);
    };

    // CR-CRU-032 §S2/§S3 — the beyond-window resolver behind `revealDeclaredMarker`.
    // Issues the §S1 anchored route `GET /api/v2/events?project=<key>&cycleId=<id>`
    // (`{events, cycle?}`): a non-empty `events` payload is merged into the Runs
    // feed (sufficient on its own for `timelineRows` to mount the declared
    // marker) and the reveal is retried; an EMPTY payload with NO `cycle` field
    // is the server's "truly pruned" signal, surfaced as explicit feedback.
    const anchorFetchRuns = async (cycleId, pillEl = null) => {
      const key = state.route.projectKey;
      if (key === undefined || key === null) return;
      let body;
      try {
        body = await getJson(anchoredEventsUrl(key, "cycleId", cycleId));
      } catch {
        return;
      }
      const fetched = Array.isArray(body.events) ? body.events : [];
      if (fetched.length > 0) {
        const seen = new Set(state.events.map((e) => e.id));
        const additions = fetched.filter((e) => !seen.has(e.id));
        if (additions.length > 0) {
          const merged = state.events.concat(additions);
          vanX.replace(state.events, () => merged);
        }
        // Re-reveal with a fresh retry budget; `anchored` blocks a second fetch.
        revealDeclaredMarker(cycleId, 0, true);
        return;
      }
      // CR-CRU-120 §S4 — zero events with the cycle RESOLVED server-side is a
      // different fact from a pruned boundary: this cycle exists and simply has
      // ingested no runs yet (routine now that §S2 offers the affordance to an
      // ACTIVE cycle, which has zero runs by construction). Honest feedback, and
      // emphatically NOT the permanent pruned verdict — nothing has been lost.
      if (body.cycle !== undefined && body.cycle !== null) {
        state.anchorFeedback = { cycleId, kind: "empty" };
        return;
      }
      // Empty events + absent `cycle` field ⇒ server confirms the boundary is
      // truly gone (mirrors the §S1 "unknown cycleId" case). Surface §S3 feedback.
      state.anchorFeedback = { cycleId, kind: "pruned" };
      // §S3 (VERIFY 1B) — record the PERMANENT pruned verdict for this
      // cycle so its `→ Runs` pill dims and STAYS dim across later renders
      // and other pills' clicks (do NOT clear this the way anchorFeedback
      // is cleared — the feedback text is transient, the dim is permanent).
      if (!state.prunedCycles.includes(cycleId)) {
        vanX.replace(state.prunedCycles, () => [...state.prunedCycles, cycleId]);
      }
      // Reflect the same verdict onto the clicked pill (now tab-detached).
      reflectPrunedPill(pillEl);
    };

    // CR-CRU-025 §S1/§S0 — the trailing "→ Runs" affordance on a COMPLETED
    // cycle row. A SEPARATE node from the history `cycle-toggle` (never a
    // rebinding). Clicking flips the workspace tab to Runs (the one-rule
    // `state.workspaceTab` swap, NOT a navigate() pathname change), scrolls the
    // matching `declared-marker` (by cycleId) into view, and blinks it 10s.
    // CR-CRU-032 §S3 — the badge is LIVE for EVERY completed cycle: a boundary
    // absent from the loaded window is beyond-window (reachable via §S2's
    // anchor-fetch), NOT pruned. The old `linkedRunsFor(...).length > 0` dim
    // gate conflated the two and lied — a cycle earns the pruned verdict only
    // AFTER a click's anchor-fetch comes back empty (state.anchorFeedback),
    // never at static render time.
    // The pill and the phone band's row are one control in two shapes: `tag`,
    // `testid`, `baseClass` and `content` vary; the navigation and the pruned
    // dim below are shared.
    const CycleToRunsControl = (cycleId, tag, testid, baseClass, content) => {
      const live = cycleId !== undefined && cycleId !== null;
      // §S3 (VERIFY 1B) — a cycle earns the DIM/pruned state ONLY after its
      // own click's anchor-fetch confirmed the boundary is truly gone
      // (membership in the stored, reactive state.prunedCycles). Never at
      // static render time, and never for a boundary that merely isn't in the
      // loaded window (that's beyond-window/reachable — AC1/AC3 stay LIVE).
      // `pruned` is a plain boolean read ONCE here from the durable reactive
      // store state.prunedCycles (the same way state.collapsedCycles is read);
      // the dim attributes below are STATIC per render — NOT `() => …` reactive
      // attribute bindings. Dim is achieved by TWO cooperating mechanisms:
      //   (b) durable store — any FRESH render of this pill (initial mount, a
      //   poll refresh, or returning to the Workflow tab, which fully
      //   unmounts/remounts WorkspaceBody via its reactive `() => WorkspaceBody()`
      //   child) re-invokes CycleToRunsBadge, re-reads state.prunedCycles, and
      //   renders dim when this cycleId carries the pruned verdict. This is the
      //   real, durable UX (proven by AC6, which dims a brand-new node the
      //   reflection never touched).
      //   (a) reflection — the node the user JUST clicked is detached by the
      //   state.workspaceTab = "Runs" swap ~150ms BEFORE the async anchor-fetch
      //   resolves, so no re-render can reach it; reflectPrunedPill imperatively
      //   dims that exact detached node so its own click reflects the pruned
      //   outcome immediately.
      const pruned = live && state.prunedCycles.includes(cycleId);
      return tag(
        {
          "data-testid": testid,
          class: pruned ? `${baseClass} app-pill-dim` : baseClass,
          "aria-disabled": pruned ? "true" : "false",
          title: pruned ? PRUNED_PILL_REASON : "Jump to this cycle's Runs boundary",
          ...(pruned ? { "aria-label": PRUNED_PILL_REASON } : {}),
          onclick: (ev) => {
            ev.stopPropagation();
            if (!live) return;
            // A pruned pill is NOT a silent no-op — re-run the reveal so the
            // anchor-fetch re-confirms and the §S3 anchor-fetch-feedback text
            // resurfaces. It simply never pretends to be a normal live jump.
            // Clear any stale pruned feedback from a prior cycle's click.
            state.anchorFeedback = null;
            state.workspaceTab = "Runs";
            revealDeclaredMarker(cycleId, 0, false, ev.currentTarget);
          },
        },
        content,
      );
    };

    const CycleToRunsBadge = (cycleId) =>
      CycleToRunsControl(cycleId, span, "cycle-to-runs", "app-pill app-cycle-to-runs", "→ Runs");

    // At the phone band `→ Runs` leaves the history line and ends the line's
    // expanded runs as a row of its own, a full-width touch target that
    // navigates and dims exactly as the pill does.
    const CycleToRunsRow = (cycleId) =>
      CycleToRunsControl(
        cycleId,
        div,
        "cycle-to-runs-row",
        "app-cycle-to-runs-row",
        span({ class: "app-pill" }, "→ Runs"),
      );

    // CR-CRU-025 §S2 — the inverse of `revealDeclaredMarker`: after the
    // one-rule tab swap to Workflow, the target cycle row re-renders
    // asynchronously (and, in History, only once its collapsed cr-group has
    // been expanded). Wait until the ACTIVE `cycle-row` OR the HISTORY
    // `lens-cycle-row` for `cycleId` mounts, then scroll it into view and
    // blink it through the SAME shared util.
    // CR-CRU-179 §S1 — for a closed CR (`cr` set) each try also unfolds the
    // History release and wave that hold it (`unfoldHistoryTo`), level by
    // level as each one draws. A MutationObserver lands the row in the same
    // frame it mounts, whether that follows a tab swap, a route to another
    // project (its plans and History are read after the move) or an unfold;
    // the retry chain (real timers, never the 10s blink delay) backs it up
    // and bounds the wait at REVEAL_CYCLE_ROW_MS. A newer jump supersedes one
    // still waiting, so only the last one lands.
    const REVEAL_CYCLE_ROW_MS = 5000;
    let revealCycleRowJob = 0;
    const revealCycleRow = (cycleId, cr = null) => {
      revealCycleRowJob += 1;
      const job = revealCycleRowJob;
      const unfolded = new Set();
      const deadline = Date.now() + REVEAL_CYCLE_ROW_MS;
      let observer = null;
      let done = false;
      const finish = () => {
        done = true;
        if (observer !== null) observer.disconnect();
      };
      const tryLand = () => {
        if (done) return true;
        if (job !== revealCycleRowJob) {
          finish();
          return true;
        }
        const row = document.querySelector(
          `[data-testid="cycle-row"][data-cycle-id="${cycleId}"], ` +
            `[data-testid="lens-cycle-row"][data-cycle-id="${cycleId}"]`,
        );
        if (row === null) {
          if (cr !== null) unfoldHistoryTo(cr, unfolded);
          return false;
        }
        finish();
        row.scrollIntoView();
        locateBlink(row);
        return true;
      };
      const retry = () => {
        if (tryLand()) return;
        if (Date.now() < deadline) setTimeout(retry, 1);
        else finish();
      };
      if (tryLand()) return;
      observer = new MutationObserver(() => {
        tryLand();
      });
      observer.observe(document.body, { childList: true, subtree: true });
      setTimeout(retry, 1);
    };

    // The cycle jump's unfold: opens the History release and wave whose CR
    // ids (the held `/history` read) name `cr`, then the CR group itself. A
    // release or wave is toggled only while it draws folded, and at most once
    // per jump (`unfolded`), so a frame that has not yet repainted never folds
    // it back.
    const unfoldHistoryTo = (cr, unfolded) => {
      const crKey = lensKey("cr", cr);
      lensOpenOn(crKey);
      // The CR's sessions are read once per jump, as its own toggle reads them.
      if (!unfolded.has(crKey)) {
        unfolded.add(crKey);
        void readHistoryCrSessions(cr);
      }
      const held = historyReleases.val;
      if (held === null || held.projectKey !== state.route.projectKey) return;
      const release = held.releases.find((r) => (r.waves ?? []).some((w) => (w.crs ?? []).includes(cr)));
      if (release === undefined) return;
      const label = release.labels[0] ?? "";
      const wave = release.waves.find((w) => (w.crs ?? []).includes(cr));
      const releaseEl = Array.from(document.querySelectorAll('[data-testid="history-release"]')).find(
        (el) => el.getAttribute("data-release") === label,
      );
      if (releaseEl === undefined) return;
      const unfold = (el, key) => {
        if (el.getAttribute("data-open") === "false" && !unfolded.has(key)) {
          unfolded.add(key);
          lensToggle(key);
        }
      };
      unfold(releaseEl, lensKey("release", label));
      const waveEl = Array.from(releaseEl.querySelectorAll('[data-testid="wave-group"]')).find(
        (el) => el.getAttribute("data-wave") === wave.wave,
      );
      if (waveEl !== undefined) unfold(waveEl, lensKey("wave", `${label}:${wave.wave}`));
    };

    // CR-CRU-079 §S2 — the drill-through's landing scroll, the same retry
    // shape as `revealCycleRow` above: the Workflow pane mounts its marked
    // target asynchronously after the route-out, so wait for the ONE element
    // wearing `data-drill-target` for this CR, then scroll + blink it.
    const revealDrillTarget = (cr, attempts = 0) => {
      const el = document.querySelector(`[data-drill-target="true"][data-cr="${cr}"]`);
      if (el !== null) {
        el.scrollIntoView();
        locateBlink(el);
        return;
      }
      if (attempts < 30) {
        setTimeout(() => revealDrillTarget(cr, attempts + 1), 5);
      }
    };

    // CR-CRU-025 §S2 — the trailing "⚑ Cycle" badge on a declared boundary
    // marker. A SEPARATE node from the marker body; clicking it (and ONLY it —
    // stopPropagation keeps the click off C3's future accordion body) flips the
    // workspace tab to Workflow (the one-rule swap, inverse of §S1), expands
    // the containing COLLAPSED history cr-group when the plan is closed, then
    // scrolls+blinks the exact cycle row matched by cycleId. From any other
    // surface (All Projects) or project it routes to the plan's own project
    // first, and it opens the History release and wave that hold a closed CR,
    // not only its group.
    const BoundaryToCycleBadge = (cycle, plan) => {
      const cycleId = cycle.id;
      const isHistory = plan.status === "closed";
      return span(
        {
          "data-testid": "boundary-to-cycle",
          class: "app-pill app-boundary-to-cycle",
          title: "Jump to this cycle in Workflow",
          onclick: (ev) => {
            ev.stopPropagation();
            if (state.route.page !== "workspace" || state.route.projectKey !== plan.projectKey) {
              navigate(`/p/${encodeURIComponent(plan.projectKey)}`);
            }
            state.workspaceTab = "Workflow";
            revealCycleRow(cycleId, isHistory ? plan.cr : null);
          },
        },
        "⚑ Cycle",
      );
    };

    // Completed cycles (done/skipped/failed) carry the §S1 navigation badge.
    const cycleIsCompleted = (cycle) =>
      cycle.status === "done" || cycle.status === "skipped" || cycle.status === "failed";

    // CR-CRU-120 §S2 — which cycles are OFFERED the `→ Runs` recovery
    // affordance: every completed one (CR-CRU-025 §S1, unchanged) PLUS the
    // ACTIVE one, whose runs are just as capable of sitting outside the loaded
    // window. A `pending` cycle was never activated and so has zero runs by
    // construction — the affordance exists only where runs could plausibly be.
    // Defined ONCE and called identically at both `CycleToRunsBadge` render
    // sites (`CycleRow`, `LensCycleRow`) so the two can never drift apart again
    // — the Integration AC's whole point; never inline a status test at a site.
    const cycleHasRunsBoundary = (cycle) =>
      cycleIsCompleted(cycle) || cycle.status === "active";

    // CR-CRU-018 DN decision 11 / CR-CRU-146 §S1 — THE ROW IS THE TOGGLE. The
    // cycle row's line is built HERE for both the active section (`CycleRow`)
    // and history (`LensCycleRow`), so the hit area is decided in exactly one
    // place: given a toggle, the WHOLE `.app-cycle-line` carries the ONE
    // handler — the `▸` glyph, the label, the timer and the `▸ N runs` hint
    // all reach it by bubbling, so there is never a second, per-target toggle
    // state to disagree with it. Nested affordances (`→ Runs`) keep their own
    // behaviour by `stopPropagation`. `null` = no toggle: the active section's
    // ruling (a) renders the active cycle's open span inline, always.
    // Same CR, §S2 — the affordance is decided alongside the handler: a
    // toggleable line also carries `.app-lens-toggle` (the CR-group row's
    // pointer affordance); a line with no toggle does not.
    const CycleLine = (toggle, ...children) =>
      div(
        toggle === null
          ? { class: "app-cycle-line" }
          : { class: "app-cycle-line app-lens-toggle", onclick: toggle },
        ...children,
      );

    // §S3 — a filed plan's recorded changes are a defect signal. A record
    // reads `reason: <r> · cause: <c> · spec: <ref>` (the board's " · "
    // idiom); a skip or abort that predates the record carries none of the
    // three and reads `reason unrecorded` (the AbortedCard wording) — never
    // blank, never guessed.
    const changeRecordText = (rec) =>
      rec.reason !== undefined && rec.cause !== undefined && rec.specRef !== undefined
        ? `reason: ${rec.reason} · cause: ${rec.cause} · spec: ${rec.specRef}`
        : "reason unrecorded";

    // §S2/§S1 — every skipped cycle, and every cycle a recorded change
    // touched, carries its record on its row; an ordinary cycle carries none.
    // F23 — the record is its OWN dim line BENEATH the cycle line (a sibling
    // after `CycleLine`, never a child of it), indented to the label and
    // wrapping, so its length never crowds the line's label, timer or badge.
    const cycleChangeRecord = (cycle) =>
      cycle.status === "skipped" || cycle.changeKind !== undefined
        ? div(
            { "data-testid": "cycle-change-record", class: "app-card-meta app-cycle-change-record" },
            changeRecordText(cycle),
          )
        : null;

    // §S3 — the plan's summary line: `<n> skipped` when any cycle is (no
    // element at all at zero), and an aborted plan's own record.
    const planChangeSummary = (plan) => {
      const skipped = (plan.cycles ?? []).filter((c) => c.status === "skipped").length;
      return [
        ...(skipped > 0
          ? [" · ", span({ "data-testid": "plan-skip-count", class: "app-plan-skip-count" }, `${skipped} skipped`)]
          : []),
        ...(plan.status === "aborted"
          ? [
              " · ",
              span(
                { "data-testid": "plan-abort-reason", class: "app-plan-abort-reason" },
                changeRecordText(plan),
              ),
            ]
          : []),
      ];
    };

    // F30 — how a listed session ended: running while it is open, abandoned
    // once its agent went silent, else its reported end (end unknown when none).
    function sessionEndText(s) {
      if (s.status === "open") return "running";
      if (s.status === "abandoned") return "abandoned";
      return s.endState === "done" || s.endState === "abandoned" ? s.endState : "end unknown";
    }

    // F30 — one session's line, under its cycle or its CR: role · model · how
    // it ended · its verdict, when it has one · its time (to its end, to its
    // last sign of life once abandoned, so far while it runs).
    const SessionLine = (s) => {
      const sep = () => span({ class: "app-session-sep" }, "·");
      const end = s.status === "ended" ? (s.endedAt ?? s.lastSeen) : s.lastSeen;
      const verdict = typeof s.verdict === "string" && s.verdict !== "" ? s.verdict : null;
      return div(
        { "data-testid": "session-line", "data-session-id": s.id, class: "app-session-entry" },
        span({ "data-testid": "session-line-role" }, s.role ?? "role unknown"),
        sep(),
        span({ "data-testid": "session-line-model" }, s.model ?? "model unknown"),
        sep(),
        span({ "data-testid": "session-line-end" }, sessionEndText(s)),
        ...(verdict !== null ? [sep(), span({ "data-testid": "session-line-verdict" }, verdict)] : []),
        sep(),
        s.status === "open"
          ? span({ "data-testid": "session-line-time" }, () => {
              void runTickNow.val;
              return fmtDuration(Date.now() - s.startedAt);
            })
          : span({ "data-testid": "session-line-time" }, fmtDuration(end - s.startedAt)),
      );
    };

    const byStart = (a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0);

    // F30 — a cycle's sessions summed: their tokens, each kind of cost apart
    // (a plan's notional cost marked), how many had no price, and which spend
    // it is by the cycle's kind.
    const CycleSpend = (sessions, cycleKind) => {
      const kind = L.cycleSpendKind(cycleKind);
      const sum = L.sumSessionSpend(sessions);
      const parts = [];
      if (sum.tokens !== null) {
        parts.push(span({ "data-testid": "cycle-spend-tokens" }, `${fmtTokens(sum.tokens)} tok`));
      }
      for (const cost of sum.costs) {
        parts.push(
          span(
            {
              "data-testid": "cycle-spend-cost",
              "data-cost-source": cost.source,
              "data-notional": costBilling(cost),
              title: costTitle(cost),
            },
            fmtUsd(cost.usd),
            costWords(cost),
          ),
        );
      }
      if (sum.unpriced > 0) {
        parts.push(span({ "data-testid": "cycle-spend-unpriced" }, `${sum.unpriced} unpriced`));
      }
      if (kind !== null) parts.push(span({ class: "app-cycle-spend-kind" }, kind));
      return div(
        {
          "data-testid": "cycle-spend",
          ...(kind !== null ? { "data-spend-kind": kind } : {}),
          class: "app-cycle-spend app-card-meta",
        },
        parts.flatMap((p, i) => (i === 0 ? [p] : [" · ", p])),
      );
    };

    // A cycle's kind, from the plan that holds it (History's rows carry none).
    const cycleKindOf = (cycleId) =>
      scopedPlans()
        .flatMap((p) => p.cycles ?? [])
        .find((c) => c.id === cycleId)?.kind;

    // F30 — beneath a cycle's line: its sessions' sum, then a line for each.
    // A cycle with no session draws nothing at all.
    const CycleSessions = (cycleId, cycleKind) => () => {
      const sessions = heldSessions("cycle", cycleId);
      if (sessions.length === 0) return "";
      return div(
        { class: "app-cycle-sessions" },
        CycleSpend(sessions, cycleKind),
        [...sessions].sort(byStart).map(SessionLine),
      );
    };

    // F30 — a CR's work that names no cycle (a gap analysis, say), apart
    // from its cycles and above them.
    const CrSessions = (cr) => () => {
      const sessions = heldSessions("cr", cr);
      if (sessions.length === 0) return "";
      return div(
        { "data-testid": "cr-sessions", "data-cr": cr, class: "app-cr-sessions" },
        div({ class: "app-card-meta" }, "outside its cycles"),
        [...sessions].sort(byStart).map(SessionLine),
      );
    };

    // One todo row per cycle: `<glyph> cycle <n> · "<label>" · <status>`
    // (§S6 #2, label QUOTED, ACTIVE row bold, inline `[<kind>]` badge for
    // non-default kinds, §S6 #4). RULED (a) — the ACTIVE cycle's open span
    // renders its linked runs ALWAYS inline (no toggle element at all; the
    // toggle contract narrows to History), trailed by the dim
    // `awaiting orchestrator confirm` annotation (§S6 #3).
    const CycleRow = (cycle, ordinal) => {
      // §S3 — ember badge inline after `· ACTIVE`, before the open span;
      // dim sealed timer trailing the bare done label. Null when the cycle
      // predates the timestamp migration (F13 fixtures stay byte-identical).
      const timer = CycleTimer(cycle);
      const narration = cycleNarration(cycle);
      const lineParts = [
        `cycle ${ordinal} · "${cycle.label}"`,
        ...(cycle.kind !== undefined && cycle.kind !== "red-green"
          ? [
              " [",
              span(
                { "data-testid": "cycle-kind-badge", class: "app-cycle-kind-badge" },
                cycle.kind,
              ),
              "]",
            ]
          : []),
        ...(narration !== null ? [` · ${narration}`] : []),
      ];
      return div(
        {
          "data-testid": "cycle-row",
          "data-status": cycle.status,
          // CR-CRU-025 §S2 — carry the cycle id (mirrors §S1's
          // `declared-marker`) so a Runs boundary → cycle jump can match this
          // active row by cycleId.
          "data-cycle-id": cycle.id,
          class: `app-cycle-row cycle-status-${cycle.status}`,
        },
        CycleLine(
          null,
          span(
            { "data-testid": "cycle-glyph", class: "app-cycle-glyph" },
            CYCLE_GLYPHS[cycle.status] ?? CYCLE_GLYPHS.pending,
          ),
          cycle.status === "active"
            ? b({ class: "app-cycle-text" }, ...lineParts)
            : span({ class: "app-cycle-text" }, ...lineParts),
          ...(timer !== null ? [" ", timer] : []),
          // CR-CRU-025 §S1 / CR-CRU-120 §S2 — trailing Runs-boundary
          // affordance, AFTER the timer, on every row whose cycle could have
          // runs (a separate node — never rebinding). ONE shared predicate.
          ...(cycleHasRunsBoundary(cycle) ? [" ", CycleToRunsBadge(cycle.id)] : []),
        ),
        cycleChangeRecord(cycle),
        CycleSessions(cycle.id, cycle.kind),
        cycle.status === "active" ? OpenSpan(cycle.id) : null,
      );
    };

    // §S6 #1 — `Active workflow — <cr> · <track> · wave <n>` (track segment
    // omitted when absent — solo model; wave segment likewise).
    const activeHeaderText = (plan) =>
      ["Active workflow — " + plan.cr]
        .concat(plan.track !== undefined ? [plan.track] : [])
        .concat(plan.wave !== undefined ? [`wave ${plan.wave}`] : [])
        .join(" · ");

    // CR-CRU-026 §S2 — STRICT render guard: the Workflow lens paints ONLY
    // plans DECLARING the routed project's key (defense in depth over the
    // §S1 clear — even if stale data survives a race, a plan tagged for
    // another project, or one with NO projectKey at all, never renders
    // here). C1's undefined-tolerance is dropped (sanctioned follow-up).
    const scopedPlans = () =>
      state.plans.filter((p) => p.projectKey === state.route.projectKey);

    // CR-CRU-079 §S2 — the OPEN plan's root is the drill-through target for
    // an IN_PROGRESS CR (it has no history group to land on), so it wears
    // the mark when the hoisted target names it.
    const crRootProps = (cr) => {
      const props = { "data-testid": "workflow-cr-root", "data-cr": cr, class: "app-cr-root" };
      if (roadmapDrillTarget() === cr) props["data-drill-target"] = "true";
      return props;
    };

    // Now's plan section (F13): mounted only while a plan is open — with
    // nothing running, Now's own empty line (`WorkflowNow`) stands instead.
    const WorkflowActive = (openPlans) =>
      div(
        { "data-testid": "workflow-active", class: "app-workflow-active" },
        openPlans.map((plan) =>
          div(
            { class: "app-workflow-plan" },
            div(
              {
                "data-testid": "workflow-active-header",
                class: "app-pane-section-title",
              },
              activeHeaderText(plan),
            ),
            // §S6 #11 (re-baselined 2026-07-17) — the CR ROOT:
            // heat-highlighted id, ` · <title>` when the plan carries
            // one, ` — <orchestrator>` when stamped (each segment
            // independently omitted when absent), the cycle rows
            // INDENTED beneath it.
            div(
              crRootProps(plan.cr),
              span(
                { "data-testid": "cr-root-id", class: "app-heat-ink" },
                plan.cr,
              ),
              plan.title !== undefined ? ` · ${plan.title}` : null,
              plan.title !== undefined && plan.orchestrator !== undefined
                ? ` — ${plan.orchestrator}`
                : null,
              ...planChangeSummary(plan),
            ),
            CrSessions(plan.cr),
            div(
              { class: "app-cr-root-cycles" },
              (plan.cycles ?? []).map((cycle, i) => CycleRow(cycle, i + 1)),
            ),
          ),
        ),
      );

    // F21's run line: `run <id> · branch <b> · head <h>`, each part omitted
    // when the gate's `run` lacks it, the whole line when it carries none.
    const gateRunLine = (g) => {
      const run = g.run ?? {};
      const parts = [];
      if (run.id !== undefined && run.id !== null) parts.push(`run ${run.id}`);
      if (run.branch !== undefined && run.branch !== null) parts.push(`branch ${run.branch}`);
      if (run.head !== undefined && run.head !== null) parts.push(`head ${run.head}`);
      return parts.length === 0
        ? null
        : div({ "data-testid": "gate-run-line", class: "app-gate-run-line" }, parts.join(" · "));
    };

    // CR-CRU-013 §S4 — shared no-mistakes gate rendering body (ONE form,
    // reused by both the §S3 timeline drill-in GateBody AND Now's gate view
    // below): outcome banner, carrying the run line (F21) inside its own box
    // under its text → one step-row per
    // submitted step → one fix-row per submitted fix → the push/PR line, only
    // when the gate pushed something (an in-flight run has pushed nothing) →
    // (§S2, frame F21) the run's recorded decisions, beneath the step rows,
    // in posting order — absent when the run recorded none.
    const gateBodyContent = (g, decisions) => {
      const steps = g.steps ?? [];
      const fixes = g.fixes ?? [];
      const push = g.push;
      return [
        div(
          {
            "data-testid": "gate-outcome-banner",
            class: `app-pill app-gate-banner app-gate-${gateClassStem(g)}`,
          },
          // CR-CRU-117 §S1 — the drill-in banner is the same claim in bigger
          // type, so it carries the same qualification: an in-flight ladder is
          // shown as one, never as the verdict its `checks-passed` would read.
          `no-mistakes ${g.outcome}${gateInFlightClause(g)}${gateHeldClause(g)}`,
          gateRunLine(g),
        ),
        steps.map((s) =>
          div(
            { "data-testid": "gate-step-row", class: "app-gate-step-row app-tree-line" },
            span({ class: "app-gate-step-name" }, s.name),
            " · ",
            span({ class: "app-gate-step-status" }, s.status),
            s.findings !== undefined && s.findings !== null ? " · " : null,
            s.findings !== undefined && s.findings !== null
              ? span(
                  { class: "app-gate-step-findings" },
                  // A client-posted step carries the count as a number; an
                  // older event carries the `{total}` object.
                  `${typeof s.findings === "number" ? s.findings : s.findings.total} findings`,
                )
              : null,
          ),
        ),
        fixes.map((f) =>
          div(
            { "data-testid": "gate-fix-row", class: "app-gate-fix-row app-tree-line" },
            span({ class: "app-gate-fix-id" }, f.id),
            " · ",
            span({ class: "app-gate-fix-file" }, f.file),
            " · ",
            span({ class: "app-gate-fix-desc" }, f.description),
          ),
        ),
        push === undefined || push === null
          ? null
          : div(
              { "data-testid": "gate-push-line", class: "app-gate-push-line" },
              `pushed ${shortCommit(push.commit)} → ${push.remote ?? ""}${
                g.pr ? ` · ${g.pr}` : ""
              }`,
            ),
        GateDecisions(decisions),
      ];
    };

    // §S2 (F21 b) — what one decision carried: the finding ids it selected,
    // an added finding, the instructions or the reason. Only the parts the
    // decision actually carries are shown.
    const gateDecisionCarried = (d) => {
      const parts = [];
      if (Array.isArray(d.findings) && d.findings.length > 0) {
        parts.push(`findings ${d.findings.join(", ")}`);
      }
      if (d.addedFinding !== undefined && d.addedFinding !== null) {
        const added = d.addedFinding.description ?? d.addedFinding.id ?? "";
        parts.push(`added 1 finding: “${added}”`);
      }
      if (d.instructions !== undefined && d.instructions !== "") {
        parts.push(`“${d.instructions}”`);
      }
      if (d.reason !== undefined && d.reason !== "") {
        parts.push(`reason: “${d.reason}”`);
      }
      return parts.join(" · ");
    };

    // §S2 (F21 a–c) — the DECISIONS section: one row per decision, kept in
    // the order the server answered (posting order, never re-sorted): time ·
    // agent · step · action · what it carried. The time is the clock time
    // then the relative age (`14:02 · 3m ago`), the clock dated when the
    // decision is not from today. The action's class carries
    // the fix (heat) / approve (green) / skip (dim) / answer (ink) distinction.
    const GateDecisions = (decisions) => {
      if (!Array.isArray(decisions) || decisions.length === 0) return null;
      const now = Date.now();
      return div(
        { "data-testid": "gate-decisions-section", class: "app-gate-decisions" },
        div({ class: "app-pane-section-title" }, "Decisions"),
        decisions.map((d) =>
          div(
            { "data-testid": "gate-decision-row", class: "app-gate-decision-row app-tree-line" },
            span(
              { class: "app-gate-decision-time" },
              `${L.clockTime(d.timestamp, now, boardZone())} · ${L.relativeTime(d.timestamp, now)}`,
            ),
            " · ",
            span({ class: "app-agent-id" }, d.agentId ?? "an unknown agent"),
            d.step !== undefined ? " · " : null,
            d.step !== undefined ? span({ class: "app-gate-decision-step" }, d.step) : null,
            " · ",
            span(
              {
                "data-testid": "gate-decision-action",
                class: `app-gate-decision-action app-gate-decision-${d.action}`,
              },
              d.action,
            ),
            gateDecisionCarried(d) !== "" ? " · " : null,
            gateDecisionCarried(d) !== ""
              ? span({ class: "app-gate-decision-carried" }, gateDecisionCarried(d))
              : null,
          ),
        ),
      );
    };

    // §S4 — scoped gate events for the routed project (kind:"gate" only).
    const scopedGateEvents = () =>
      state.events.filter(
        (e) => e.projectKey === state.route.projectKey && e.kind === "gate",
      );

    // CR-CRU-117 §S1's mark — a gate marked `gate.inFlight === true` is a
    // snapshot of a run still going, not a verdict. A release's workflow is
    // RUNNING when the routed project's NEWEST scoped gate carries the mark,
    // never when ANY gate does: every interim snapshot of a finished run stays
    // on the board, sealed by a later event. The one selector for "running" —
    // the landing tab and Now both read it. Null when nothing is running; a
    // sealed newest gate belongs to History, so it mounts nothing here.
    // In flight is not enough on its own: the run must be DRIVEN (the identity
    // that posted the snapshot is online, by the same liveness the agent cards
    // read) or HELD for a decision (a ladder step `awaiting_approval`, with no
    // process alive). A run that died mid-step is neither, so it is not running.
    const runningGate = () => {
      const newest = scopedGateEvents().reduce(
        (latest, e) => (latest === null || e.timestamp > latest.timestamp ? e : latest),
        null,
      );
      if (newest === null || !gateInFlight(newest.gate)) return null;
      return gateRunDriven(newest) || gateHeldStep(newest.gate) !== null ? newest : null;
    };

    // The gate's run is being driven: its posting identity is online on the
    // agents slice (a row from another project never counts).
    const gateRunDriven = (event) =>
      state.agents.some(
        (a) =>
          a.agentId === event.agentId &&
          (a.projectKey === undefined || a.projectKey === event.projectKey) &&
          a.liveness === "online",
      );

    // F21's header: `Gate · release <X> · no-mistakes`, the release segment
    // omitted when the snapshot names none.
    const gateViewHeaderText = (event) =>
      ["Gate"]
        .concat(event.version !== undefined && event.version !== null ? [`release ${event.version}`] : [])
        .concat(["no-mistakes"])
        .join(" · ");

    // Now's view of a running release workflow (F21), mounted under the
    // `gate-pane` testid with the shared gate body, so its outcome banner,
    // run line and step ladder carry the drill-in's testids. §S2 — the brief
    // events list carries no `decisions`, so they come off the gate's
    // single-event detail read, keyed by the NEWEST snapshot's id: a newer
    // snapshot of the run re-reads them; a re-render of the same one does not.
    const GateView = (event) => {
      const decisions = gateWidgetDecisions(event.id);
      return div(
        { "data-testid": "gate-pane", class: "app-gate-pane" },
        div(
          { "data-testid": "gate-view-header", class: "app-pane-section-title" },
          gateViewHeaderText(event),
        ),
        () =>
          div(
            { class: "app-drillin-gate" },
            gateBodyContent(event.gate ?? {}, decisions.val),
          ),
        GateFindings(event.gate?.findings),
      );
    };

    // The parked run's findings, read-only, off the running gate's own
    // snapshot: one row per finding in posted order, `id · severity · file ·
    // action · description`, the file left out when the finding names none.
    // The answer is given in the harness, so a row holds no control. Absent
    // when the snapshot carries no findings.
    const GateFindings = (findings) => {
      if (!Array.isArray(findings) || findings.length === 0) return null;
      const present = (v) => v !== undefined && v !== null && v !== "";
      return div(
        { "data-testid": "gate-findings-section", class: "app-gate-findings" },
        div({ class: "app-pane-section-title" }, "Findings"),
        findings.map((f) => {
          const parts = [
            present(f.id) ? span({ class: "app-gate-finding-id" }, f.id) : null,
            present(f.severity) ? span({ class: "app-gate-finding-severity" }, f.severity) : null,
            present(f.file) ? span({ class: "app-gate-finding-file" }, f.file) : null,
            present(f.action) ? span({ class: "app-gate-finding-action" }, f.action) : null,
            present(f.description)
              ? span({ class: "app-gate-finding-desc" }, f.description)
              : null,
          ].filter((p) => p !== null);
          return div(
            { "data-testid": "gate-finding-row", class: "app-gate-finding-row app-tree-line" },
            parts.flatMap((p, i) => (i === 0 ? [p] : [" · ", p])),
          );
        }),
      );
    };

    const gateWidgetDecisionsById = new Map();
    const gateWidgetDecisions = (eventId) => {
      const held = gateWidgetDecisionsById.get(eventId);
      if (held !== undefined) return held;
      const decisions = van.state(undefined);
      gateWidgetDecisionsById.set(eventId, decisions);
      (async () => {
        try {
          const body = await getJson(`/api/v2/events/${encodeURIComponent(eventId)}`);
          const ev = body !== null && typeof body === "object" ? body.event : undefined;
          decisions.val = Array.isArray(ev?.decisions) ? ev.decisions : [];
        } catch {
          // Unreachable: the widget keeps its step ladder and shows no
          // decisions — the drill-in's own detail read still lists them.
        }
      })();
      return decisions;
    };

    // Now (F22): what is running, and only that — the open plan's section,
    // the running release workflow's gate view, or both, plan first. With
    // nothing running, the single line `Nothing running → Roadmap`, whose
    // arrow selects the Roadmap tab.
    const WorkflowNow = () => {
      const openPlans = scopedPlans().filter((p) => p.status === "open");
      const gate = runningGate();
      if (openPlans.length === 0 && gate === null) {
        return div(
          { "data-testid": "workflow-now", class: "app-workflow-now app-workflow-now-empty" },
          "Nothing running ",
          button(
            { class: "app-chip app-now-roadmap", onclick: () => selectWorkspaceTab("Roadmap") },
            "→ Roadmap",
          ),
        );
      }
      return div(
        { "data-testid": "workflow-now", class: "app-workflow-now" },
        openPlans.length > 0 ? WorkflowActive(openPlans) : null,
        gate !== null ? GateView(gate) : null,
      );
    };

    // ── §S3 history lens — Wave → [Track] → CR → Cycle (C4) ─────────────
    // Grouping is pure (app-logic workflowLens); this is the render layer.
    // Rows are text-color only; chips/badges are the boxed elements.

    // CR-CRU-020 §S2.1 — history cycle rows own a DISTINCT toggle level for
    // their linked runs (collapsed by default); done + active rows are the
    // expandable ones. Inferred cycles carry no id — key on cr + label.
    // At the phone band every line with a runs boundary expands (failed and
    // skipped too), since the Runs pill is never on the line there.
    const LensCycleRow = (cycle, crName) => {
      const phone = isPhoneBand();
      const expandable = phone
        ? cycleHasRunsBoundary(cycle)
        : cycle.status === "done" || cycle.status === "active";
      const key = lensKey("cycle", cycle.id ?? `${crName}:${cycle.label}`);
      // §S3 — history rows show the SAME sealed `doneAt − activatedAt`
      // timer as the active section (null when timestamps predate C4).
      const timer = CycleTimer(cycle);
      return div(
        {
          "data-testid": "lens-cycle-row",
          "data-status": cycle.status,
          // CR-CRU-025 §S2 — carry the cycle id (mirrors §S1's
          // `declared-marker`) so a Runs boundary → cycle jump can match this
          // history row by cycleId.
          "data-cycle-id": cycle.id,
          class: `app-cycle-row cycle-status-${cycle.status}`,
        },
        CycleLine(
          expandable ? () => lensToggle(key) : null,
          expandable
            ? span(
                {
                  "data-testid": "cycle-toggle",
                  class: "app-cycle-toggle",
                },
                ToggleGlyph(key),
              )
            : null,
          span(
            { class: "app-cycle-glyph" },
            CYCLE_GLYPHS[cycle.status] ?? CYCLE_GLYPHS.pending,
          ),
          span({ class: "app-cycle-label" }, cycle.label),
          ...(timer !== null ? [" ", timer] : []),
          // CR-CRU-025 §S1/§S0 / CR-CRU-120 §S2 — the Runs-boundary badge, a
          // SEPARATE node from the existing `cycle-toggle` drill-down glyph,
          // on every row whose cycle could have runs. The SAME shared
          // predicate as `CycleRow`, called identically. At the phone band
          // the pill moves into the expanded runs as their last row.
          ...(cycleHasRunsBoundary(cycle) ? (phone ? [] : [" ", CycleToRunsBadge(cycle.id)]) : []),
          // CR-CRU-021 §S6 #8 — collapsed rows hint at their linked runs.
          expandable
            ? () =>
                !lensOpen(key) && cycle.runs.length > 0
                  ? span(
                      { class: "app-card-meta app-run-count-hint" },
                      `▸ ${cycle.runs.length} run${cycle.runs.length === 1 ? "" : "s"}`,
                    )
                  : ""
            : null,
        ),
        cycleChangeRecord(cycle),
        cycle.id !== undefined ? CycleSessions(cycle.id, cycleKindOf(cycle.id)) : null,
        // A done cycle is a CLOSED span wrapping its linked runs; the active
        // cycle keeps collecting its runs live (open span, §S3). Both sit
        // behind the row's own toggle (§S2.1/§S2.2 drill-down).
        expandable
          ? () => {
              if (!lensOpen(key)) return "";
              // The phone band's Runs row ends the expanded runs, decided by
              // the same shared predicate as the pill on the line.
              const toRunsRow = phone && cycleHasRunsBoundary(cycle) ? CycleToRunsRow(cycle.id) : null;
              return cycle.status === "done"
                ? div(
                    { "data-testid": "cycle-span-closed", class: "app-cycle-span-closed" },
                    cycle.runs.map(LinkedRunRow),
                    toRunsRow,
                  )
                : cycle.runs.length > 0 || toRunsRow !== null
                  ? div({ class: "app-cycle-runs" }, cycle.runs.map(LinkedRunRow), toRunsRow)
                  : "";
            }
          : null,
      );
    };

    // The reason a CR closed over a red pre-merge gate, from the held
    // `/history` read, or null when it closed over none.
    const acceptedFailingGateReason = (cr) => {
      const held = historyReleases.val;
      if (held === null || held.projectKey !== state.route.projectKey) return null;
      const accepted = (held.acceptedFailingGates ?? []).filter((entry) => entry.cr === cr);
      return accepted.length > 0 ? accepted[accepted.length - 1].reason : null;
    };

    const LensCrGroup = (node) => {
      const key = lensKey("cr", node.cr);
      const props = {
        "data-testid": "cr-group",
        "data-cr": node.cr,
        "data-status": node.status ?? "inferred",
        class: "app-cr-group",
      };
      // CR-CRU-079 §S2 — the closed plan's group is the drill-through target
      // for a COMPLETED CR; the landing already opened `key`.
      if (roadmapDrillTarget() === node.cr) props["data-drill-target"] = "true";
      return div(
        props,
        // CR-CRU-020 §S1.2 — the existing header row IS the toggle; only the
        // cycle list collapses (by default) beneath it. CR-CRU-021 §S6 #6/#9
        // — the collapsed form is INLINE DIM TEXT, not pill-chips:
        // `▸ [<track> › ]<cr> · <n> cycles ✓ · merged <sha>` (no `@`).
        // CR-CRU-023 §S4 #2 — the hidden `.app-hidden-data` cr-rollup
        // compatibility span is retired; the visible rollup form carries
        // the done/total figures.
        div(
          {
            "data-testid": "cr-group-toggle",
            class: "app-cr-line app-lens-toggle app-card-meta",
            onclick: () => {
              lensToggle(key);
              if (lensOpenKeys.has(key)) void readHistoryCrSessions(node.cr);
            },
          },
          ToggleGlyph(key),
          " ",
          node.track !== undefined
            ? [
                span({ "data-testid": "track-badge", class: "app-cr-track" }, node.track),
                " › ",
              ]
            : null,
          span({ class: "app-cr-name" }, node.cr),
          node.source === "unplanned"
            ? null
            : node.rollup.total > 0 && node.rollup.done === node.rollup.total
              ? ` · ${node.rollup.total} cycles ✓`
              : ` · ${node.rollup.done}/${node.rollup.total} cycles`,
          node.merge !== undefined
            ? [
                " · ",
                span(
                  { "data-testid": "cr-merge-commit", class: "app-cr-merge" },
                  `merged ${node.merge.commit}`,
                ),
              ]
            : null,
          () => {
            const reason = acceptedFailingGateReason(node.cr);
            return reason === null
              ? ""
              : span(
                  { "data-testid": "cr-accepted-failing-gate", class: "app-cr-accepted-failing-gate" },
                  ` · closed over a red gate: ${reason}`,
                );
          },
          ...(node.source === "declared" ? planChangeSummary(node) : []),
        ),
        () =>
          lensOpen(key)
            ? div(
                { class: "app-cr-cycles" },
                // The CR's own work shows on one of its groups only.
                node.ownsCrWork === true ? CrSessions(node.cr) : null,
                node.cycles.map((c) => LensCycleRow(c, node.cr)),
              )
            : "",
        // CR-CRU-179 §S2 — no agents block: the group carries no `N agents`
        // pill and no per-agent runtime rows (they named only agents still
        // registered, with their current session's runtime). Who ran what
        // stays on the Runs tab and each cycle's `→ Runs`.
      );
    };

    // CR-CRU-021 §S6 #5 — ONE combined header line per wave:
    // `History — Wave <n> · lanes: <chips> · <state>` (wave, lane chips and
    // boundary state inline — never separate rows).
    const WaveHeader = (wave) => {
      const chips = wave.state?.chips ?? [];
      return div(
        { "data-testid": "wave-header", class: "app-wave-header" },
        span({ class: "app-pane-section-title" }, `History — Wave ${wave.wave}`),
        chips.length > 0
          ? [
              " · lanes: ",
              ...chips.flatMap((chip, i) => [
                i > 0 ? " · " : null,
                span({ "data-testid": "lane-chip", class: "app-lane-chip" }, chip),
              ]),
              span({ class: "app-card-meta" }, ` · ${wave.state.label}`),
            ]
          : wave.state !== null
            ? span({ class: "app-card-meta" }, ` · ${wave.state.label}`)
            : null,
      );
    };

    // The wave's latest sealed gate (`waveLatestSealedGate`) carries its
    // decision-summary line beneath the header — the header's own wording
    // is unchanged. A wave folds as F22 draws it: folded, it is its header
    // line alone, and a tap on that line opens it to the decisions line and
    // its CRs. `key` is its own fold key, `expanded` whether it starts open.
    const WaveGroup = (wave, events, key, expanded) => {
      const open = () => lensOpen(key) !== expanded;
      return div(
        {
          "data-testid": "wave-group",
          "data-wave": wave.wave,
          "data-source": wave.source,
          "data-open": () => String(open()),
          class: "app-wave-group",
        },
        div(
          {
            "data-testid": "history-wave-toggle",
            class: "app-history-wave-line app-lens-toggle",
            onclick: () => lensToggle(key),
          },
          span({ class: "app-toggle-glyph" }, () => (open() ? "▾" : "▸")),
          WaveHeader(wave),
          span({ "data-testid": "wave-counts", class: "app-card-meta" }, ` ${historyWaveCounts(wave)}`),
        ),
        () =>
          open()
            ? div(
                { class: "app-history-wave-body" },
                GateDecisionSummaryLine(
                  L.waveLatestSealedGate(events, wave.wave),
                  "wave-decision-summary",
                  "app-wave-decision-summary",
                ),
                wave.tracks !== null
                  ? wave.tracks.map((t) =>
                      div(
                        { "data-testid": "track-group", "data-track": t.track, class: "app-track-group" },
                        t.crs.map(LensCrGroup),
                      ),
                    )
                  : null,
                wave.crs.map(LensCrGroup),
              )
            : "",
      );
    };

    // CR-CRU-020 §S1.4 (corrected at the 2026-07-16 gate review) — the
    // Workflow view renders plan/cycle structure ONLY: no ungrouped run
    // listing of any form. Unlinked runs remain fully visible on the Runs
    // timeline (the never-hidden rule lives there).
    // History told by release: the release rows the history read answered,
    // latest first, each opening to its release workflow (on top: it came
    // last) and then to the waves that led up to it, each wave holding only
    // that release's CRs and opening to their cycles as the lens draws them.
    // A CR's own work shows once on the page: in Now while it has an open
    // plan, else on one of its History groups, the first not aborted (an
    // aborted plan and the one filed again share one fold).
    const markCrWorkOwners = (lens, plans) => {
      const nodes = lens.waves.flatMap((w) => [...(w.tracks ?? []).flatMap((t) => t.crs), ...w.crs]);
      const seen = new Set(plans.filter((p) => p.status === "open").map((p) => p.cr));
      const pick = (node) => {
        if (seen.has(node.cr)) return;
        seen.add(node.cr);
        node.ownsCrWork = true;
      };
      for (const node of nodes) if (node.status !== "aborted") pick(node);
      for (const node of nodes) pick(node);
    };

    const WorkflowHistory = () => {
      const events = state.events.filter((e) => e.projectKey === state.route.projectKey);
      const plans = scopedPlans();
      const lens = L.workflowLens({
        plans, // CR-CRU-026 §S2 — same guard as Active
        events,
      });
      markCrWorkOwners(lens, plans);
      const held = historyReleases.val;
      const releases = held !== null && held.projectKey === state.route.projectKey ? held.releases : null;
      return div(
        // The pane's `History` header bar sits ABOVE this box, outside it
        // (WorkflowPaneHeader); each release row names its release.
        { "data-testid": "workflow-history", class: "app-workflow-history" },
        releases === null
          ? ""
          : releases.length === 0
            ? div({ class: "app-empty" }, "no workflow history yet")
            : releases.map((release, i) => HistoryRelease(release, i === 0, lens, events, plans)),
      );
    };

    // The open release is the newest one: it starts expanded and every other
    // release starts folded, until its row is tapped. Inside it only its open
    // wave — the latest — starts expanded; every other wave, in it or in a
    // release opened later, is one line until tapped (F22).
    const HistoryRelease = (release, newest, lens, events, plans) => {
      const label = release.labels[0] ?? "";
      const key = lensKey("release", label);
      const open = () => lensOpen(key) !== newest;
      return div(
        {
          "data-testid": "history-release",
          "data-release": label,
          "data-open": () => String(open()),
          class: "app-history-release",
        },
        div(
          {
            "data-testid": "history-release-toggle",
            class: "app-history-release-line app-lens-toggle",
            onclick: () => lensToggle(key),
          },
          span({ class: "app-toggle-glyph" }, () => (open() ? "▾" : "▸")),
          " 🚀 ",
          b({ class: "app-history-release-name" }, `release ${label}`),
          span({ class: "app-card-meta" }, () => ` · ${historyReleaseSummary(release, open())}`),
        ),
        () =>
          open()
            ? div(
                { class: "app-history-release-body" },
                HistoryReleaseWorkflow(release),
                historyWaveOrder(release.waves, lens)
                  .map((wave) => historyWave(wave, lens, plans))
                  .filter((wave) => wave.crs.length > 0 || wave.tracks !== null)
                  .map((wave, i) =>
                    WaveGroup(wave, events, lensKey("wave", `${label}:${wave.wave}`), newest && i === 0),
                  ),
              )
            : "",
      );
    };

    // A release row's one line: its state (and when it shipped), tag,
    // commit, CR count, target and how far off, and, while it is folded, the
    // waves it holds (an open release shows its waves below its line, F22).
    const historyReleaseSummary = (release, open) => {
      const parts = [release.state];
      if (release.shippedAt !== undefined) {
        const at = release.shippedAt * 1000;
        parts[0] = `shipped ${shortDay(at)} ${L.clockTime(at, at, boardZone())}`;
      }
      if (release.tag !== undefined) parts.push(`tag ${release.tag}`);
      if (release.commit !== undefined) parts.push(release.commit.slice(0, 7));
      parts.push(`${release.crCount} ${release.crCount === 1 ? "CR" : "CRs"} completed`);
      if ((release.pendingCount ?? 0) > 0) parts.push(`${release.pendingCount} pending`);
      const target = historyTarget(release);
      if (target !== "") parts.push(target);
      if (!open && release.waves.length > 0) {
        const waves = release.waves.map((w) => w.wave).filter((w) => w !== "");
        if (waves.length > 0) parts.push(`${waves.length === 1 ? "wave" : "waves"} ${waves.join(", ")}`);
      }
      const gated = (release.workflows ?? []).some(
        (wf) => (wf.gateRuns ?? []).length > 0 || (wf.releaseGate ?? []).length > 0,
      );
      if (!gated && (release.state === "shipped" || release.state === "ship not recorded")) {
        parts.push("no gate recorded");
      }
      return parts.join(" · ");
    };

    // The release's target and how far off, as the forecast judges it: the
    // target is a calendar date, compared with the ship's day in the board's
    // zone, whole days apart. An unshipped release is behind only once the
    // target's day is over in that zone.
    const historyTarget = (release) => {
      if (release.targetAt === undefined) return "";
      const targetDate = calendarDay(release.targetAt * 1000);
      const day = targetDate.slice(5);
      if (day === "") return "";
      if (release.shippedAt !== undefined) {
        const shipDate = isoDay(release.shippedAt * 1000);
        const days = L.calendarDaysBetween(targetDate, shipDate);
        if (days === 0) return `target ${day}, on target`;
        return `target ${day}, ${days > 0 ? "+" : "−"}${Math.abs(days)} ${Math.abs(days) === 1 ? "day" : "days"}`;
      }
      return isoDay(Date.now()) > targetDate ? `target ${day} (behind)` : `target ${day}`;
    };

    // A release's workflow: its gate runs, its verification and what it
    // shipped — or, for one not shipped with none of them yet, that it has
    // not started.
    const HistoryReleaseWorkflow = (release) => {
      const workflows = release.workflows ?? [];
      // "Nothing filed" is read from the workflows alone: no gate runs, no
      // verification runs, no packages.
      const filed = workflows.some(
        (wf) =>
          (wf.gateRuns ?? []).length > 0 ||
          (wf.releaseGate ?? []).length > 0 ||
          (wf.verificationRuns ?? 0) > 0 ||
          wf.packages !== undefined,
      );
      const started = release.state === "shipped" || release.state === "ship not recorded" || filed;
      // A release whose branch is cut reads as started, on the day it started,
      // in every state but shipped — never as not started — with whatever it
      // has filed beneath.
      const startedText = L.releaseStartedText(release.startedAt, boardZone());
      const bodies = () =>
        workflows.map((wf) =>
          div(
            { class: "app-history-workflow-body" },
            (wf.releaseGate ?? []).length > 0 ? HistoryReleaseGate(wf.releaseGate) : null,
            (wf.gateRuns ?? []).map(HistoryGateRun),
            HistoryVerificationLine(wf),
            wf.packages !== undefined ? HistoryPackages(wf.packages) : null,
          ),
        );
      return div(
        { "data-testid": "history-release-workflow", class: "app-history-workflow" },
        release.state !== "shipped" && startedText !== ""
          ? [
              div(
                { "data-testid": "history-workflow-started", class: "app-card-meta" },
                `release workflow · ${startedText}`,
              ),
              ...(filed ? bodies() : []),
            ]
          : started
          ? [div({ class: "app-card-meta" }, "release workflow"), ...bodies()]
          : div(
              { "data-testid": "history-workflow-not-started", class: "app-card-meta" },
              "release workflow · not started — it runs after the last wave: gate · verification · ship",
            ),
      );
    };

    // The release's gate, its runs newest first: the newest in full (its
    // stages in order, then the base, the fixes and the findings that stopped
    // it, each list capped), then each earlier run as one line.
    const RELEASE_GATE_CAP = 5;
    const HistoryReleaseGate = (runs) => {
      const [newest, ...earlier] = runs;
      const capped = (items, testid, moreTestid, render) => [
        ...items.slice(0, RELEASE_GATE_CAP).map((item) => div({ "data-testid": testid, class: "app-card-meta" }, render(item))),
        items.length > RELEASE_GATE_CAP
          ? div({ "data-testid": moreTestid, class: "app-card-meta" }, `and ${items.length - RELEASE_GATE_CAP} more`)
          : null,
      ];
      return div(
        { "data-testid": "history-release-gate", "data-outcome": newest.outcome, class: "app-history-gate-run" },
        div({ "data-testid": "history-release-gate-outcome" }, `🛡 release gate ${newest.outcome}`),
        (newest.stages ?? []).map((s) =>
          div(
            {
              "data-testid": "history-release-gate-stage",
              "data-stage": s.stage,
              "data-status": s.status,
              class: "app-card-meta",
            },
            `${s.stage} · ${s.status}`,
            typeof s.durationMs === "number" ? ` · ${fmtDuration(s.durationMs)}` : "",
            typeof s.detail === "string" && s.detail !== "" ? ` · ${s.detail}` : "",
          ),
        ),
        div(
          { "data-testid": "history-release-gate-base", class: "app-card-meta" },
          `base ${newest.base}`,
          typeof newest.baseTag === "string" ? ` (${newest.baseTag})` : "",
        ),
        capped(newest.fixes ?? [], "history-release-gate-fix", "history-release-gate-fixes-more", (f) =>
          `fix ${f.sha.slice(0, 7)} ${f.subject}`,
        ),
        capped(newest.stopped ?? [], "history-release-gate-finding", "history-release-gate-findings-more", (f) =>
          `${f.step} · ${f.severity}${f.file !== "" ? ` · ${f.file}` : ""} · ${f.description}`,
        ),
        earlier.map((run) => {
          const stage = run.outcome === "stopped" ? L.releaseGateStopStage(run) : undefined;
          const day = typeof run.filedAt === "number" ? shortDay(run.filedAt) : "";
          return div(
            { "data-testid": "history-release-gate-earlier", "data-outcome": run.outcome, class: "app-card-meta" },
            [`earlier run ${run.outcome}`, stage !== undefined ? `stopped at ${stage}` : null, day !== "" ? day : null]
              .filter((part) => part !== null)
              .join(" · "),
          );
        }),
      );
    };

    // One no-mistakes run of the release's gate: its outcome, the step that
    // stopped it, its fix rounds and duration, and `→ gate` to its drill-in;
    // its decisions line beneath (the same words the gate card uses).
    const HistoryGateRun = (run) => {
      const decisions = L.gateDecisionSummaryText(run.decisionSummary);
      return div(
        {
          "data-testid": "history-gate-run",
          "data-event-id": run.eventId,
          "data-outcome": run.outcome,
          class: "app-history-gate-run",
        },
        div(
          { class: "app-history-gate-run-line" },
          span({ "data-testid": "history-gate-run-outcome" }, `🛡 gate ${run.outcome}`),
          run.stopStep !== undefined
            ? [" · ", span({ "data-testid": "history-gate-run-stop-step" }, `stopped at ${run.stopStep}`)]
            : null,
          " · ",
          span(
            { "data-testid": "history-gate-run-fix-rounds", class: "app-card-meta" },
            `${run.fixRounds} fix ${run.fixRounds === 1 ? "round" : "rounds"}`,
          ),
          " · ",
          span({ "data-testid": "history-gate-run-duration", class: "app-card-meta" }, fmtDuration(run.durationMs)),
          run.pushedCommit !== undefined
            ? span({ class: "app-card-meta" }, ` · pushed ${run.pushedCommit.slice(0, 7)}`)
            : null,
          " ",
          button(
            {
              "data-testid": "history-gate-run-link",
              class: "app-chip app-history-gate-link",
              onclick: (e) => {
                e.stopPropagation();
                openDrillin(run.eventId);
              },
            },
            "→ gate",
          ),
        ),
        decisions !== null
          ? div(
              {
                "data-testid": "history-gate-run-decisions",
                class: "app-card-meta app-decision-summary",
                onclick: () => openDrillin(run.eventId),
              },
              decisions,
            )
          : null,
      );
    };

    // The release's verification: the runs filed under it, opening the Runs
    // tab filtered to it — or that none were filed.
    const HistoryVerificationLine = (wf) => {
      const count = wf.verificationRuns ?? 0;
      if (count === 0) {
        return div(
          { "data-testid": "history-verification-line", class: "app-card-meta" },
          "verified · no runs filed under the release",
        );
      }
      return button(
        {
          "data-testid": "history-verification-line",
          class: "app-chip app-history-verification",
          title: `open the runs filed under ${wf.label}`,
          onclick: () => navigate(workspacePath(""), `?release=${encodeURIComponent(wf.label)}`),
        },
        `verified · ${count} ${count === 1 ? "run" : "runs"} filed under the release ↗`,
      );
    };

    // What the release shipped: the packages its record names.
    const HistoryPackages = (packages) =>
      div(
        { "data-testid": "history-workflow-packages", class: "app-history-packages" },
        "📦 shipped · ",
        packages.length === 0
          ? span({ class: "app-card-meta" }, "no packages recorded")
          : packages.flatMap((pkg, i) => [
              i > 0 ? " · " : null,
              span({ "data-testid": "history-package", class: "app-flow-package" }, `${pkg.registry} · ${pkg.name} ${pkg.version}`),
            ]),
      );

    // A release's waves latest first, in the order the lens draws waves; a
    // wave the lens does not draw (no plan of it here) follows, in the order
    // the history read gave it.
    const historyWaveOrder = (waves, lens) => {
      const at = new Map(lens.waves.map((w, i) => [w.wave, i]));
      return waves
        .map((wave, i) => ({ wave, rank: at.get(wave.wave) ?? lens.waves.length + i }))
        .sort((a, b) => a.rank - b.rank)
        .map((entry) => entry.wave);
    };

    // One of the release's waves as the lens draws it, holding only the CRs
    // the release names; a CR no plan tracks still has its line, while a live
    // CR stays in Now alone. A wave left with no CR line draws nothing.
    const historyWave = (wire, lens, plans) => {
      const ids = new Set(wire.crs);
      const drawn = lens.waves.find((w) => w.wave === wire.wave);
      const keep = (nodes) => nodes.filter((node) => ids.has(node.cr));
      const tracks =
        drawn?.tracks != null
          ? drawn.tracks.map((t) => ({ ...t, crs: keep(t.crs) })).filter((t) => t.crs.length > 0)
          : [];
      const crs = drawn !== undefined ? keep(drawn.crs) : [];
      const shown = new Set([...crs, ...tracks.flatMap((t) => t.crs)].map((node) => node.cr));
      const untracked = wire.crs
        .filter((cr) => !shown.has(cr) && !plans.some((plan) => plan.cr === cr))
        .map((cr) => ({ cr, source: "unplanned", ownsCrWork: true, cycles: [], rollup: { done: 0, total: 0 } }));
      return {
        wave: wire.wave,
        source: drawn?.source ?? "declared",
        state: drawn?.state ?? null,
        tracks: tracks.length > 0 ? tracks : null,
        crs: [...crs, ...untracked],
        merged: wire.crs.length,
        pendingCount: wire.pendingCount ?? 0,
      };
    };

    // A History wave's counts beside its header, which already names the
    // wave: `· <m> merged · <p> pending`, the pending part omitted at
    // 0. Only its completed CRs are rows; the pending ones are this count.
    const historyWaveCounts = (wave) =>
      `· ${wave.merged} merged${wave.pendingCount > 0 ? ` · ${wave.pendingCount} pending` : ""}`;

    // CR-CRU-021 §S6 #10 — NO `Workflow — <project>` rail-title above the
    // active header: the F13 header structure is the pane's whole top.
    // CR-CRU-079 §S2 — `← roadmap`, the DN's own words: the way back from a
    // drill-through landing, rendered only while a target is held.
    const WorkflowBackToRoadmap = () =>
      roadmapDrillTarget() === undefined
        ? ""
        : button(
            {
              "data-testid": "workflow-back-to-roadmap",
              class: "app-chip",
              onclick: () => roadmapDrillOut(),
            },
            "← roadmap",
          );

    // F22 \u2014 the Workflow tab is two panes: Now above History (styles.css
    // `.app-workflow-panes`), Now growing with its content and never
    // scrolling, History taking the rest with its own scroll. On the phone band they become two sub-tabs whose rows are the
    // toggles (F15d), Now selected on entry: the sub-tab is held per mount, so
    // every entry to the tab starts on Now, and the class on the pane-scroll
    // box shows the selected pane and hides the other.
    const WorkflowSubTab = (selected, name) =>
      button(
        {
          "data-testid": "workflow-subtab",
          role: "tab",
          "aria-selected": () => String(selected.val === name),
          class: () => `app-workflow-subtab${selected.val === name ? " on" : ""}`,
          onclick: () => {
            selected.val = name;
          },
        },
        name,
      );

    const WorkflowSubTabs = (selected) =>
      isPhoneBand()
        ? div(
            { "data-testid": "workflow-subtabs", class: "app-workflow-subtabs", role: "tablist" },
            WorkflowSubTab(selected, "Now"),
            WorkflowSubTab(selected, "History"),
          )
        : "";

    // F24·B — each pane's header bar, ABOVE its own box and outside it: the
    // pane's mark (Now's live dot, History's clock glyph), its name (kept
    // under the F22 title testid, shown uppercase by style) and one line
    // saying what it holds, a sibling of the name.
    const WorkflowPaneHeader = (name, mark, line) => {
      const key = name.toLowerCase();
      return div(
        { "data-testid": `workflow-${key}-header`, class: "app-workflow-pane-header" },
        mark,
        span({ "data-testid": `workflow-${key}-title`, class: "app-workflow-pane-title" }, name),
        span(
          { "data-testid": `workflow-${key}-subtitle`, class: "app-workflow-pane-subtitle" },
          `· ${line}`,
        ),
      );
    };

    // Now's live dot: lit while Now holds an open plan or a running gate (the
    // same reads Now paints from), dim while Now reads `Nothing running`.
    const WorkflowNowDot = () =>
      span({
        "data-testid": "workflow-now-dot",
        class: "app-workflow-now-dot",
        "data-live": () =>
          String(scopedPlans().some((p) => p.status === "open") || runningGate() !== null),
      });

    // F24·B — on desktop the two panes are one card split in two: Now on a
    // raised band under its header bar, a hatched divider, then History's
    // header bar and its own scrolling box. On the phone band the sub-tab
    // rows are the titles, so neither header bar nor the divider renders
    // there; the selected pane shows as its own card (styles.css).
    const WorkflowSplitCard = () =>
      div(
        { "data-testid": "workflow-panes-card", class: "app-workflow-card" },
        div(
          { "data-testid": "workflow-now-band", class: "app-workflow-now-band" },
          WorkflowPaneHeader("Now", WorkflowNowDot(), "what is running"),
          div({ class: "app-workflow-cols" }, () => WorkflowNow()),
        ),
        div({
          "data-testid": "workflow-panes-divider",
          class: "app-workflow-panes-divider",
          "aria-hidden": "true",
        }),
        WorkflowPaneHeader(
          "History",
          span({ class: "app-workflow-history-glyph", "aria-hidden": "true" }, "◷"),
          "only what is past",
        ),
        // §S3 history lens — the grouped Wave → [Track] → CR → Cycle tree.
        () => WorkflowHistory(),
      );

    const WorkflowFeed = () => {
      const subtab = van.state("Now");
      return div(
        {
          "data-testid": "pane-scroll",
          class: () =>
            `app-pane-content app-workflow-panes${
              isPhoneBand() ? ` app-workflow-show-${subtab.val.toLowerCase()}` : ""
            }`,
        },
        paneRunway(
          () => WorkflowBackToRoadmap(),
          () => WorkflowSubTabs(subtab),
          () =>
            isPhoneBand()
              ? div({ class: "app-workflow-cols" }, () => WorkflowNow())
              : WorkflowSplitCard(),
          // §S3 history lens — the grouped Wave → [Track] → CR → Cycle tree.
          () => (isPhoneBand() ? WorkflowHistory() : ""),
        ),
      );
    };

    const WorkflowPanel = () =>
      div({ class: greyed("app-center") }, TimelineBack("Workflow"), WorkflowFeed());

    // CR-CRU-016 §S1 (C5) — the workspace detail: run-overlay wraps the
    // detail header AND the detail's own scroller, so the header (back chip ·
    // RUN DETAIL · density) sits ABOVE the scrolling content and never moves
    // with it (header-always-visible), while the overlay container still
    // carries the chip/anatomy for the drill-in contracts.
    const WorkspaceRunDetail = (eventId) => {
      // CR-CRU-034 §S1 — the pane-scroll box owns the run-detail body's
      // vertical scroll AND sources §S4.4 virtualization (onscroll).
      // CR-CRU-038 §S3 — build the body FIRST so the header can mount its
      // failure-jump + raw-toggle controls (wired to this body's state).
      // CR-CRU-223 §S3 — an open run's live body is the shared cached one, so
      // a re-render keeps what the live reads have filled in.
      const live = isLiveRunId(eventId);
      const detailBody = live ? detailBodyFor(eventId) : RunDetailBody(eventId);
      return div(
        { "data-testid": "run-overlay", class: "app-drillin app-inpane app-detail-col" },
        div(
          { class: "app-drillin-head app-top" },
          ...(live ? LiveHeadContent(detailBody) : DetailHeadContent(eventId, detailBody.headerControls)),
        ),
        div(
          { "data-testid": "workspace-runs", class: greyed("app-center") },
          // CR-CRU-023 §S1 — the in-pane run detail renders inside the SAME
          // shared pane-content wrapper as every other central pane, so the
          // horizontal scroll floor is one mechanism, not a per-pane one-off.
          div(
            {
              "data-testid": "pane-scroll",
              class: "app-pane-content",
              onscroll: detailBody.handlePaneScroll,
            },
            detailBody.body,
          ),
        ),
      );
    };

    // AC2 — the feed pane returns at its exact prior scrollTop after a
    // detail closes (same discipline as home's paneSwap, hoisted to the
    // body slot because the detail replaces the whole tab pane here).
    let wsShowingDetail = false;
    const WorkspaceBody = () => {
      // ONE RULE — the detail is a state of WHICHEVER tab pane is active;
      // no tab switching happens on open or close.
      if (state.route.overlay !== undefined) {
        wsShowingDetail = true;
        return WorkspaceRunDetail(state.route.overlay);
      }
      // CR-CRU-022 §S5 — the Roadmap pane's analytics state (F14¾), under the
      // same one rule: it replaces the pane, and closing it restores the
      // roadmap at its saved scroll position below.
      if (state.route.analytics === true && state.workspaceTab === "Roadmap") {
        wsShowingDetail = true;
        return AnalyticsPane();
      }
      // The landing tab is not decided yet (`settleLanding`): paint an empty
      // pane rather than a guess, so no pane flashes before the right one.
      if (state.workspaceTab === null) return div({ class: "app-center" });
      const pane =
        state.workspaceTab === "Workflow"
          ? WorkflowPanel()
          : state.workspaceTab === "Coverage"
            ? CoveragePanel()
            : state.workspaceTab === "Compile"
              ? CompilePanel()
              : state.workspaceTab === "Roadmap"
                ? RoadmapPanel()
                : state.workspaceTab === "BDD"
                  ? BddPanel()
                  : state.workspaceTab === "Timeline"
                    ? TimelinePanel()
                    : WorkspaceRuns();
      if (wsShowingDetail) {
        wsShowingDetail = false;
        queueMicrotask(() => {
          // CR-CRU-029 §S1 — the pane's `[data-testid="pane-scroll"]` box is
          // the scroller now (not the `.app-center` wrapper); restore onto it.
          const sc = pane.querySelector('[data-testid="pane-scroll"]');
          if (sc !== null) sc.scrollTop = savedPaneScroll;
        });
      }
      return pane;
    };

    // §S5 fidelity #1 — the workspace has NO left rail: the tabs row is a
    // full-width horizontal strip directly beneath the top bar, and the body
    // is exactly [main content | right Project pane], same on every tab.
    const Workspace = () =>
      div(
        { "data-testid": "workspace", class: "app-main" },
        WorkspaceTabs(),
        div(
          { "data-testid": "workspace-body", class: "app-workspace-body" },
          () => WorkspaceBody(),
          ProjectPane(),
          () => ProjectBandBackdrop(),
        ),
      );

    // ── §S3 (CR-CRU-007) — codec-aware drill-in, in-pane (CR-CRU-016) ───
    // Test body: suite→test tree, suites-first (§S4.5 progressive payload —
    // ?depth=suites first, ?suite=<name> on expand; the server side landed
    // in CR-CRU-004 §S4, consumed here). F4 anatomy: flat mono TREE LINES
    // (▾/▸ suite headers with fail-first colored counts, colored leaf
    // glyphs), failing suites auto-expand, failed leaves show their failure
    // box inline (Detail), failures-footer with jump + raw toggle. Compile
    // body: diagnostics grouped by file + raw-output toggle.
    // §S4.0 FINAL — presentation is purely tier-contextual
    // (L.drillinDefaultMode(tier)): regression/e2e render Density,
    // unit/module/integration render Detail; NO mode switch exists.
    function drillinLeafGlyph(status) {
      if (status === "fail") return "✗";
      if (status === "pending") return "⏭";
      return "✓";
    }

    function countsOfLeaves(leaves) {
      const counts = { passed: 0, failed: 0, pending: 0 };
      for (const leaf of leaves ?? []) {
        if (leaf.status === "pass") counts.passed += 1;
        else if (leaf.status === "fail") counts.failed += 1;
        else counts.pending += 1;
      }
      return counts;
    }

    // §S4.4 — virtualized tree window: fixed row-count window over a suite's
    // (digested) entry list, positioned by scrollTop / row-height. Mounted
    // suite-row + leaf-row nodes stay well under 200 at any leaf count.
    const VIRT_ROW_HEIGHT = 28;
    const VIRT_WINDOW = 120;
    // CR-CRU-223 §S3 — a live failure row's fixed height (name line + message
    // line), which drives its window exactly as VIRT_ROW_HEIGHT drives a tree's.
    const LIVE_ROW_HEIGHT = 40;

    /** CR-CRU-223 §S3 — an open run's id carries the `run-` prefix; an event id never does. */
    function isLiveRunId(id) {
      return typeof id === "string" && id.startsWith("run-");
    }

    // A live failure's one explaining line: its message's first line, else its type.
    const liveFailureLine = (f) =>
      typeof f.message === "string" && f.message.length > 0 ? f.message.split("\n")[0] : (f.type ?? "");

    const LiveFailureRow = (f) =>
      div(
        { "data-testid": "live-failure-row", class: "app-live-failure" },
        div(
          { class: "app-live-failure-head" },
          span({ class: "app-live-glyph" }, "✗"),
          span({ "data-testid": "live-failure-name", class: "app-live-failure-name" }, f.name),
          // The project a Playwright test ran under: one test failing in two
          // browsers reads as two rows. A failure stated with none draws none.
          typeof f.browser === "string" && f.browser.length > 0
            ? span({ class: "app-live-failure-browser app-card-meta" }, `· ${f.browser}`)
            : null,
          span({ class: "app-live-failure-file" }, f.file),
        ),
        div({ "data-testid": "live-failure-message", class: "app-live-failure-message" }, liveFailureLine(f)),
      );

    // CR-CRU-223 §S3 — the run detail's LIVE mode, for an open run: every
    // failure so far, oldest first, through the same VIRT_WINDOW windowing as
    // the run detail's tree, then ONE passed row with its count (it does not
    // expand). Filled by `readLive` — on open, and on each refresh after it.
    const LiveRunBody = (runId) => {
      const counts = van.state(null);
      const failures = van.state([]);
      const loadError = van.state(null);
      const windowStart = van.state(0);

      const title = () => {
        const c = counts.val;
        if (c === null) return "Run detail · live";
        const pending = c.pending > 0 ? ` ${c.pending} ⏭` : "";
        return `Run detail · live · ${liveCountText(c)} · ${c.passed} ✓ ${c.failed} ✗${pending}`;
      };

      // An open answer: the counts replace the held ones, and the failures
      // from `failuresFrom` replace what is held from there on (an answer
      // repeating rows already shown never shows them twice).
      const apply = (answer) => {
        const from = typeof answer.failuresFrom === "number" ? answer.failuresFrom : 0;
        const held = failures.val;
        if (from <= held.length) {
          failures.val = held.slice(0, from).concat(Array.isArray(answer.failures) ? answer.failures : []);
        }
        if (answer.live !== null && typeof answer.live === "object") counts.val = answer.live;
        loadError.val = null;
      };

      const body = div({ class: "app-drillin-body app-live-body" }, () => {
        const c = counts.val;
        if (c === null) {
          return loadError.val !== null
            ? div({ class: "app-empty" }, loadError.val)
            : div({ class: "app-empty" }, Spinner(), " loading live run…");
        }
        const list = failures.val;
        const total = list.length;
        const start = Math.max(0, Math.min(windowStart.val, Math.max(0, total - VIRT_WINDOW)));
        const end = Math.min(total, start + VIRT_WINDOW);
        return div(
          div(
            { "data-testid": "live-failure-list", class: "app-live-failures" },
            div({ class: "app-virt-spacer", style: `height:${start * LIVE_ROW_HEIGHT}px;` }),
            list.slice(start, end).map(LiveFailureRow),
            div({ class: "app-virt-spacer", style: `height:${(total - end) * LIVE_ROW_HEIGHT}px;` }),
          ),
          div({ "data-testid": "live-passed-row", class: "app-live-passed" }, `✓ ${c.passed} passed`),
        );
      });

      // The pane scroller moves the window, as the tree's handlePaneScroll does.
      const handlePaneScroll = (e) => {
        const pane = e.target;
        if (pane === null || pane === undefined) return;
        const list = pane.querySelector('[data-testid="live-failure-list"]');
        if (list === null) return;
        const into = (pane.scrollTop ?? 0) - (list.offsetTop ?? 0);
        const start = Math.max(0, Math.floor(into / LIVE_ROW_HEIGHT));
        if (windowStart.val !== start) windowStart.val = start;
      };

      const handle = {
        live: true,
        runId,
        counts,
        failures,
        loadError,
        apply,
        title,
        body,
        handlePaneScroll,
        headerControls: [],
      };
      void readLive(handle);
      return handle;
    };

    // "A scenario's identity is (name, browser)": a playwright scenario run
    // under two browsers is two same-named nodes, each with its own steps, so
    // every per-scenario state below is keyed by this, never by name alone.
    // A node with no browser keys by its name, exactly as before.
    const suiteKeyOf = (suite) =>
      typeof suite?.browser === "string" && suite.browser.length > 0
        ? `${suite.name} [${suite.browser}]`
        : suite.name;

    // A test run of framework playwright-bdd opens as a SPECIFICATION
    // (feature → scenario → step): one suite per feature and browser, a
    // test per scenario, its Gherkin steps under it. Every other run keeps
    // the plain test tree.
    const isSpecRun = (d) => d?.kind === "test" && d?.framework === "playwright-bdd";

    // On open, the first feature (failures-first order) shows its failing
    // scenarios plus its first SPEC_FIRST_OPEN scenarios; the rest of its
    // scenarios load as they scroll into view.
    const SPEC_FIRST_OPEN = 2;

    // Body factory shared by BOTH detail containers (home in-pane form and
    // the workspace's WorkspaceRunDetail wrapper): owns the fetch/suite
    // state and renders the codec-aware body.
    const RunDetailBody = (eventId) => {
      const detail = van.state(null); // suites-depth event detail
      const loadError = van.state(null);
      // suiteName -> a state holding that suite's leaves (undefined until its
      // ?suite= read lands). One state PER SUITE, never one map: everything
      // drawn from a suite's leaves (its rows, its heat cells) is a binding
      // that reads that suite's state alone, so a suite's load replaces only
      // its own nodes and every other suite's rows and cells stay put.
      const suiteLeaves = new Map();
      const leavesState = (key) => {
        let state = suiteLeaves.get(key);
        if (state === undefined) {
          state = van.state(undefined);
          suiteLeaves.set(key, state);
        }
        return state;
      };
      const leavesOf = (key) => leavesState(key).val;
      // CR-CRU-122 §S3 — suiteName -> true while THAT suite's ?suite= fetch is
      // in flight. It mirrors suiteLeaves' shape on purpose: one flag covers
      // BOTH trigger paths (the suite row's own toggle and SynthHeatCell's
      // click call the same loadSuite), and keying by suite keeps concurrent
      // loads independent — one suite arriving never clears another's spinner.
      const suiteLoading = van.state({});
      const focusedLeaf = van.state(null); // "suite::leaf" — failure focus
      const openGroups = van.state({}); // §S4.3 — "suite::message" -> true
      const suiteWindow = van.state({}); // §S4.4 — suiteName -> window start index
      // Spec runs: feature title -> a state holding whether that feature is
      // unfolded. One state PER FEATURE (suiteLeaves' shape): each feature is
      // its own binding reading its own state, so folding or unfolding one
      // replaces only that feature's nodes, never the body's.
      const featureOpen = new Map();
      const featureOpenState = (title) => {
        let open = featureOpen.get(title);
        if (open === undefined) {
          open = van.state(false);
          featureOpen.set(title, open);
        }
        return open;
      };
      const openStacks = van.state({}); // spec runs: leaf key -> true while its stack shows
      const showRaw = van.state(false);
      const coverageOpen = van.state(false); // the run's coverage files are unfolded
      // The run's raw output text: the suite reads carry only its byte length
      // (`rawBytes`), so the text is read with the full read the first time
      // the raw panel opens, and kept from then on. Null until it arrives.
      const rawText = van.state(null);
      let rawRequested = false; // the one full read has been started
      // The heat-strip reveal's located row "leaf:<suite>::<leaf>" or
      // "suite:<suite>", rendered by the row carrying that key as the shared
      // LOCATE_BLINK_CLASS. Held as STATE, not a classList mark on one node
      // (locateBlink's way): the scroll that follows moves suiteWindow
      // (handlePaneScroll), which redraws that suite's rows, and a class on the
      // replaced node would go with it.
      const located = van.state(null);
      let locatedTimer = null;
      let jumpPos = -1; // failure-jump cursor: the walk index it last opened
      // The failure-jump's own walk: how many presses it has made, how many
      // failing leaves it holds once loaded, and where it last landed. Row
      // clicks never touch it, so the label speaks for the jump alone.
      const jumpWalk = van.state({ presses: 0, total: 0, pos: -1 });

      // §S4.0 FINAL — purely tier-contextual presentation.
      const presentationOf = (ev) =>
        ev !== null && ev !== undefined && ev.kind === "test"
          ? L.drillinDefaultMode(ev.tier)
          : "Detail";

      // §S4.5 — the FIRST fetch is ?depth=suites (never the full leaf tree).
      (async () => {
        try {
          const res = await fetch(
            `/api/v2/events/${encodeURIComponent(eventId)}?depth=suites`,
          );
          const body = await res.json();
          const ev =
            body !== null && typeof body === "object" ? body.event : undefined;
          if (ev === undefined || ev === null) {
            loadError.val = "run detail unavailable";
            return;
          }
          detail.val = ev;
          if (isSpecRun(ev)) openProgressively(ev);
          // CR-CRU-038 §S1 — an error run opens MINIMIZED: NO suite (failing
          // or not) is auto-expanded/fetched on open. Every suite renders as
          // a collapsed header (▸) carrying its inline ✗/✓ counts; leaves
          // load only on an explicit suite-row click or when the failure-jump
          // walks to a failing leaf. All-pass runs are unchanged (they never
          // had a failing suite to auto-expand).
        } catch (err) {
          loadError.val = `run detail failed to load — ${String(err)}`;
        }
      })();

      // §S4.5 — a suite's leaves arrive only via ?suite=<name>.
      async function loadSuite(suite) {
        const name = suite.name;
        const key = suiteKeyOf(suite);
        if (leavesOf(key) !== undefined) return;
        // CR-CRU-122 §S3 — raised before the fetch, lowered in the `finally`
        // below: a flag cleared only on the success path would leave a
        // permanently spinning row behind every failed load.
        suiteLoading.val = { ...suiteLoading.val, [key]: true };
        try {
          // A browser-carrying node is read by (name, browser): the same-named
          // node of another browser is never the answer.
          const browserParam =
            key === name ? "" : `&browser=${encodeURIComponent(suite.browser)}`;
          const res = await fetch(
            `/api/v2/events/${encodeURIComponent(eventId)}?suite=${encodeURIComponent(name)}${browserParam}`,
          );
          const body = await res.json();
          const match = (body?.event?.tree ?? []).find((s) => suiteKeyOf(s) === key);
          leavesState(key).val = match?.children ?? [];
        } catch (err) {
          loadError.val = `suite "${name}" failed to load — ${String(err)}`;
        } finally {
          suiteLoading.val = { ...suiteLoading.val, [key]: false };
        }
      }

      // F4 — suite-row click expands (fetches) a collapsed suite; clicking
      // an already-expanded suite keeps it expanded (auto-expanded failing
      // suites stay open — status lives in the ▾/▸ affordance).
      async function expandSuite(suite) {
        if (leavesOf(suiteKeyOf(suite)) !== undefined) return;
        await loadSuite(suite);
      }

      // A spec run's scenarios grouped by feature, features failures-first.
      // The failing set is L.foldSuites' (the drill-in's own failures-float
      // rule), keyed by (name, browser) so two browsers never merge. Within a
      // feature its failing scenarios float too; otherwise report order.
      let specCache = null;
      function specFeaturesOf(d) {
        if (specCache !== null && specCache.d === d) return specCache.features;
        const tree = d.tree ?? [];
        const failing = new Set(
          L.foldSuites(tree.map((s) => ({ name: suiteKeyOf(s), status: s.status }))),
        );
        const byTitle = new Map();
        for (const node of tree) {
          // A suite IS its feature, whole, never split.
          const title = typeof node.name === "string" ? node.name : "";
          if (!byTitle.has(title)) byTitle.set(title, []);
          byTitle.get(title).push({ node, failing: failing.has(suiteKeyOf(node)) });
        }
        const features = [...byTitle.entries()].map(([title, entries]) => {
          const scenarios = [
            ...entries.filter((e) => e.failing),
            ...entries.filter((e) => !e.failing),
          ];
          // A feature counts its scenarios over every browser's suite.
          const sum = (k) => scenarios.reduce((n, e) => n + (e.node.counts?.[k] ?? 0), 0);
          return {
            title,
            scenarios,
            failed: sum("failed"),
            passed: sum("passed"),
            browsers: new Set(scenarios.map((e) => e.node.browser)).size,
          };
        });
        const ordered = [
          ...features.filter((f) => f.failed > 0),
          ...features.filter((f) => f.failed === 0),
        ];
        specCache = { d, features: ordered };
        return ordered;
      }

      // Progressive expansion: every failing feature opens, then the first
      // SPEC_FIRST_OPEN features (failures-first); an open feature reads each
      // of its browsers' suites, which answer its scenarios and steps. Every
      // other feature stays folded and unread until it is clicked.
      function openProgressively(d) {
        specFeaturesOf(d).forEach((feature, i) => {
          if (feature.failed > 0 || i < SPEC_FIRST_OPEN) openFeature(feature);
        });
      }

      // Unfold a feature, reading its suites as it opens.
      function openFeature(feature) {
        featureOpenState(feature.title).val = true;
        for (const entry of feature.scenarios) void loadSuite(entry.node);
      }

      function toggleFeature(feature) {
        const open = featureOpenState(feature.title);
        if (open.val) open.val = false;
        else openFeature(feature);
      }

      // A heat-cell reveal first opens the feature holding its scenario:
      // SpecFeatures mounts none of a folded feature's scenarios, so the
      // target has no row until it opens. Only that feature's state is set,
      // so every other open feature stays open.
      function unfoldFeatureOf(suiteName) {
        const d = detail.val;
        if (!isSpecRun(d)) return;
        const feature = specFeaturesOf(d).find((f) =>
          f.scenarios.some((entry) => suiteKeyOf(entry.node) === suiteName),
        );
        if (feature === undefined) return;
        openFeature(feature);
      }

      // F4 — a failed leaf's failure box: inline (no click) in Detail until
      // the user focuses a leaf; after any leaf click only the focused
      // failed leaf shows its box. Density starts with boxes closed —
      // heat-cell / leaf clicks focus-open them.
      function failureBoxVisible(key, presentation) {
        const focused = focusedLeaf.val;
        if (focused === null) return presentation === "Detail";
        return focused === key;
      }

      // The failure box of the failure keyed `key`. §S3 failure-box
      // degradation (user defect 2026-07-15): the box NEVER renders empty —
      // message → else failure.type → else `test failed`; when the message
      // is absent a dim reporter note is appended; the trace block renders
      // only when a trace exists. A spec run's box keeps its stored stack
      // behind `stack ▸`.
      const FailureBox = (key, failure, spec) => {
        const hasMessage =
          typeof failure?.message === "string" && failure.message.length > 0;
        const hasType = typeof failure?.type === "string" && failure.type.length > 0;
        const messageLine = hasMessage
          ? failure.message
          : hasType
            ? failure.type
            : "test failed";
        const hasTrace = typeof failure?.trace === "string" && failure.trace.length > 0;
        const noteLine = hasMessage
          ? null
          : div(
              { class: "app-failure-note" },
              "no failure detail captured by the reporter",
            );
        if (!spec) {
          return div(
            { "data-testid": "failure-box", class: "app-failure-box" },
            div({ class: "app-failure-message" }, messageLine),
            noteLine,
            hasTrace ? div({ class: "app-failure-trace" }, failure.trace) : null,
          );
        }
        const stackOpen = openStacks.val[key] === true;
        return div(
          { "data-testid": "failure-box", class: "app-failure-box app-step-failure" },
          div({ class: "app-failure-message" }, messageLine),
          noteLine,
          hasTrace
            ? button(
                {
                  "data-testid": "stack-toggle",
                  class: "app-chip app-stack-toggle",
                  onclick: (e) => {
                    e.stopPropagation();
                    const next = { ...openStacks.val };
                    if (next[key] === true) delete next[key];
                    else next[key] = true;
                    openStacks.val = next;
                  },
                },
                stackOpen ? "stack ▾" : "stack ▸",
              )
            : null,
          hasTrace && stackOpen
            ? pre(
                { "data-testid": "stack-trace", class: "app-failure-trace app-stack-trace" },
                failure.trace,
              )
            : null,
        );
      };

      // One leaf row (+ its failure box when visible).
      const LeafRows = (suiteName, leaf, presentation) => {
        const key = `${suiteName}::${leaf.name}`;
        const failed = leaf.status === "fail";
        // A spec run's failing step carries its message AT the step, inside
        // its own row, always shown.
        const spec = isSpecRun(detail.val);
        const failure = leaf.failure ?? null;
        const nodes = [
          div(
            {
              "data-testid": "leaf-row",
              "data-leaf-key": key, // §S4.4 — stable identity for the window
              class: `app-leaf-row app-tree-line app-leaf-${leaf.status} ${leaf.status}${spec ? " app-leaf-step" : ""}${located.val === `leaf:${key}` ? ` ${LOCATE_BLINK_CLASS}` : ""}`,
              onclick: () => {
                focusedLeaf.val = key;
              },
            },
            // A spec run's step line stays the verbatim Gherkin stored for its
            // playwright-bdd scenario: its glyph and duration are CSS-drawn
            // from attributes.
            spec
              ? span(
                  { class: "app-leaf-name", "data-glyph": drillinLeafGlyph(leaf.status) },
                  leaf.name,
                )
              : span({ class: "app-leaf-name" }, `${drillinLeafGlyph(leaf.status)} ${leaf.name}`),
            spec
              ? span({
                  class: "app-card-meta app-leaf-duration",
                  "data-duration": fmtDuration(leaf.duration_ms ?? 0),
                })
              : span({ class: "app-card-meta" }, fmtDuration(leaf.duration_ms ?? 0)),
            spec && failed ? FailureBox(key, failure, true) : null,
          ),
        ];
        if (!spec && failed && failureBoxVisible(key, presentation)) {
          nodes.push(FailureBox(key, failure, false));
        }
        return nodes;
      };

      // §S4.3 — failure digest: identical-message failed leaves collapse to
      // one digest row + "+N identical" expander (Density mode only; the
      // grouping itself is L.digestFailures).
      const DigestRows = (suiteName, group, presentation) => {
        const groupKey = `${suiteName}::${group.message}`;
        const expanded = openGroups.val[groupKey] === true;
        const nodes = [
          div(
            { "data-testid": "digest-row", class: "app-digest-row" },
            span({ class: "app-digest-message" }, `✗ ${group.message}`),
            button(
              {
                "data-testid": "digest-expander",
                class: "app-chip app-digest-expander",
                onclick: () => {
                  const next = { ...openGroups.val };
                  if (next[groupKey] === true) delete next[groupKey];
                  else next[groupKey] = true;
                  openGroups.val = next;
                },
              },
              `+${group.extraCount} identical`,
            ),
          ),
        ];
        if (expanded) {
          for (const leaf of group.leaves) {
            nodes.push(...LeafRows(suiteName, leaf, presentation));
          }
        }
        return nodes;
      };

      // §S4.4 — one suite's (digested) entry list inside its virtualized
      // scroll container: only the VIRT_WINDOW entries at the current scroll
      // position mount; spacer divs keep the scrollbar honest.
      // The entry list a suite's leaves render as: in Density the failure
      // digest's (L.digestFailures — its one call site), else one entry per
      // leaf. SuiteLeafList windows over it; the heat strip windows from it.
      const leafEntriesOf = (leaves, presentation) =>
        presentation === "Density"
          ? L.digestFailures(leaves)
          : leaves.map((leaf) => ({ kind: "leaf", leaf }));

      const SuiteLeafList = (suiteName, leaves, presentation) => {
        const entries = leafEntriesOf(leaves, presentation);
        const total = entries.length;
        const start = Math.max(
          0,
          Math.min(suiteWindow.val[suiteName] ?? 0, Math.max(0, total - VIRT_WINDOW)),
        );
        const end = Math.min(total, start + VIRT_WINDOW);
        const rows = [];
        for (let i = start; i < end; i++) {
          const entry = entries[i];
          if (entry.kind === "group") {
            rows.push(...DigestRows(suiteName, entry, presentation));
          } else {
            rows.push(...LeafRows(suiteName, entry.leaf, presentation));
          }
        }
        return div(
          {
            "data-testid": "tree-scroll",
            "data-suite": suiteName, // §S1 — window offset lookup off pane-scroll
            class: "app-tree-scroll app-leaf-list",
          },
          div({ class: "app-virt-spacer", style: `height:${start * VIRT_ROW_HEIGHT}px;` }),
          rows,
          div({ class: "app-virt-spacer", style: `height:${(total - end) * VIRT_ROW_HEIGHT}px;` }),
        );
      };

      // §S4.2 — heat-strip minimap: one cell per test, any run size. Loaded
      // suites contribute identity-bearing cells (click scrolls to + expands
      // that test); folded suites synthesize cells from their counts (click
      // loads the suite).
      //
      // A leaf's place in the list SuiteLeafList windows over (leafEntriesOf):
      // in Density (the only presentation with a heat strip) a whole group of
      // identical failures is ONE entry, so the entry index is not the leaf's
      // raw index. Leaf -> entry index.
      const entryIndexOf = (leaves) => {
        const index = new Map();
        leafEntriesOf(leaves, "Density").forEach((entry, i) => {
          for (const leaf of entry.kind === "group" ? entry.leaves : [entry.leaf]) {
            index.set(leaf, i);
          }
        });
        return index;
      };

      const windowAround = (entryIndex) => Math.max(0, entryIndex - Math.floor(VIRT_WINDOW / 2));

      // A row that has no layout box is never judged in view, so it is
      // scrolled to rather than silently skipped.
      const fullyInView = (row, pane) => {
        const r = row.getBoundingClientRect();
        const top = pane.getBoundingClientRect().top + pane.clientTop;
        const height = pane.clientHeight;
        return r.height > 0 && height > 0 && r.top >= top && r.bottom <= top + height;
      };

      // The settled scroll shared by the footer's next-failure jump
      // (jumpToNextFailure) and the heat-strip reveal: setting state only
      // SCHEDULES VanJS's render, so retry on a bounded real-timer loop,
      // re-querying the fresh row each attempt, and act only once `settled`
      // says the render has landed; past the cap, act best-effort so neither
      // can silently stall.
      function scrollWhenSettled(findRow, settled, act, attempts = 0) {
        const row = findRow();
        if (!settled(row) && attempts < 30) {
          setTimeout(() => scrollWhenSettled(findRow, settled, act, attempts + 1), 5);
          return;
        }
        if (row !== null) act(row);
      }

      // The heat-strip reveal. Marks `target` located (the blink, cleared after
      // the same 10s locateBlink uses) and, once the render that mounts it has
      // landed, brings the row's top to the top of `pane` (the pane-scroll
      // holding the clicked cell, just below the pinned header) through the
      // footer jump's settled scroll, scrollWhenSettled. A row already fully in
      // view is only blinked. scrollIntoView moves every scrollable ancestor,
      // so every ancestor above the pane is put back: only the pane moves.
      function reveal(target, pane) {
        if (locatedTimer !== null) clearTimeout(locatedTimer);
        located.val = target;
        locatedTimer = setTimeout(() => {
          locatedTimer = null;
          located.val = null;
        }, 10000);
        const sep = target.indexOf(":");
        const kind = target.slice(0, sep);
        const key = target.slice(sep + 1);
        // A leaf key sits on a leaf row, or on a scenario row (ScenarioGroup).
        const selector = kind === "leaf" ? "[data-leaf-key]" : '[data-testid="suite-row"]';
        const attr = kind === "leaf" ? "data-leaf-key" : "data-suite-key";
        const findRow = () => {
          for (const row of (pane ?? document).querySelectorAll(selector)) {
            if (row.getAttribute(attr) === key) return row;
          }
          return null;
        };
        // The located class is drawn by the same render as every other state
        // change of the click, so the row wearing it is the settled one.
        const settled = (row) => row !== null && row.classList.contains(LOCATE_BLINK_CLASS);
        const scroll = (row) => {
          if (pane === null || fullyInView(row, pane)) return;
          const held = [];
          for (let el = pane.parentElement; el !== null; el = el.parentElement) {
            held.push([el, el.scrollTop, el.scrollLeft]);
          }
          if (typeof row.scrollIntoView === "function") row.scrollIntoView({ block: "start" });
          for (const [el, top, left] of held) {
            if (el.scrollTop !== top) el.scrollTop = top;
            if (el.scrollLeft !== left) el.scrollLeft = left;
          }
        };
        // Queued after the click's own state changes, so after VanJS's render.
        setTimeout(() => scrollWhenSettled(findRow, settled, scroll), 0);
      }

      const paneOf = (e) => e.currentTarget?.closest?.('[data-testid="pane-scroll"]') ?? null;

      // "index" is the leaf's entry index (entryIndexOf), never its raw
      // position in the suite's leaves.
      const HeatCell = (suiteName, leaf, index) =>
        span({
          "data-testid": "heat-cell",
          class: `app-heat-cell app-heat-${leaf.status === "fail" ? "fail" : leaf.status === "pending" ? "pending" : "pass"}`,
          title: `${suiteName} › ${leaf.name}`,
          onclick: (e) => {
            suiteWindow.val = {
              ...suiteWindow.val,
              [suiteName]: windowAround(index),
            };
            if (leaf.status === "fail" && leaf.failure !== undefined) {
              openGroups.val = {
                ...openGroups.val,
                [`${suiteName}::${leaf.failure.message}`]: true,
              };
              focusedLeaf.val = `${suiteName}::${leaf.name}`;
            }
            unfoldFeatureOf(suiteName);
            reveal(`leaf:${suiteName}::${leaf.name}`, paneOf(e));
          },
        });

      const SynthHeatCell = (suite, status) => {
        const suiteName = suiteKeyOf(suite);
        return span({
          "data-testid": "heat-cell",
          class: `app-heat-cell app-heat-${status}`,
          title: suiteName,
          onclick: async (e) => {
            // CR-CRU-038 §S1 — a heat cell on a suite that is still collapsed
            // (the minimized-error-run default) is synthetic. Clicking it
            // EXPANDS the suite (loads its leaves); a red cell additionally
            // focus-opens the suite's first failing leaf's failure box (the
            // CR-016 one-box focus model), so the click takes the user
            // straight to that failure instead of just unfolding the tree.
            // A green or pending cell reveals the suite's own (now expanded)
            // row; a red one reveals that failing leaf. A spec run draws no
            // suite row: its green or pending cell reveals the suite's first
            // scenario's row.
            const pane = paneOf(e);
            unfoldFeatureOf(suiteName);
            await loadSuite(suite);
            const leaves = leavesOf(suiteName) ?? [];
            const failAt = status === "fail" ? leaves.findIndex((l) => l.status === "fail") : -1;
            const failIdx = failAt < 0 && isSpecRun(detail.val) && leaves.length > 0 ? 0 : failAt;
            if (failIdx < 0) {
              reveal(`suite:${suiteName}`, pane);
              return;
            }
            const leaf = leaves[failIdx];
            suiteWindow.val = {
              ...suiteWindow.val,
              [suiteName]: windowAround(entryIndexOf(leaves).get(leaf) ?? 0),
            };
            if (leaf.failure !== undefined) {
              openGroups.val = {
                ...openGroups.val,
                [`${suiteName}::${leaf.failure.message}`]: true,
              };
            }
            focusedLeaf.val = `${suiteName}::${leaf.name}`;
            reveal(`leaf:${suiteName}::${leaf.name}`, pane);
          },
        });
      };

      // One suite's cells: real per-leaf cells once its leaves are loaded,
      // else synthesized from its counts. A binding per suite, reading only
      // that suite's leaves, so a load swaps that suite's cells alone. The
      // wrapper is `display: contents`: the cells stay the strip's flex items.
      const SuiteHeatCells = (suite) => {
        const key = suiteKeyOf(suite);
        const leaves = leavesOf(key);
        const cells = [];
        if (leaves !== undefined) {
          const entryIndex = entryIndexOf(leaves);
          leaves.forEach((leaf) => cells.push(HeatCell(key, leaf, entryIndex.get(leaf) ?? 0)));
        } else {
          const c = suite.counts ?? {};
          for (let i = 0; i < (c.failed ?? 0); i++) cells.push(SynthHeatCell(suite, "fail"));
          for (let i = 0; i < (c.pending ?? 0); i++) cells.push(SynthHeatCell(suite, "pending"));
          for (let i = 0; i < (c.passed ?? 0); i++) cells.push(SynthHeatCell(suite, "pass"));
        }
        return span({ class: "app-heat-suite" }, cells);
      };

      const HeatStrip = (d) =>
        div(
          { "data-testid": "heat-strip", class: "app-heat-strip" },
          (d.tree ?? []).map((suite) => () => SuiteHeatCells(suite)),
        );

      // F4½ — Density status chips row, above the heat-strip.
      const StatusChips = (d) => {
        const s = d.summary ?? {};
        return div(
          { "data-testid": "density-status-chips", class: "app-density-chips" },
          span({ class: "app-count-fail" }, `✗ failures ${s.failed ?? 0}`),
          " · ",
          span({ class: "app-count-pending" }, `⏭ pending ${s.pending ?? 0}`),
          " · ",
          span({ class: "app-count-pass" }, `✓ passed ${s.passed ?? 0}`),
        );
      };

      // F4 — suite-header inline counts: fail-first, per-status colored
      // spans (`F ✗ [P ⏭] P ✓`); a folded all-pass Density suite compacts
      // to its `✓N` counted row (§S4.1 green folds).
      const SuiteCountSpans = (counts, foldedAllPass) => {
        if (foldedAllPass) {
          return span(
            { class: "app-suite-counts app-count-pass" },
            `✓${counts.passed ?? 0}`,
          );
        }
        const parts = [
          span(
            { "data-testid": "suite-count-fail", class: "app-count-fail" },
            `${counts.failed ?? 0} ✗`,
          ),
          " ",
        ];
        if ((counts.pending ?? 0) > 0) {
          parts.push(
            span(
              { "data-testid": "suite-count-pending", class: "app-count-pending" },
              `${counts.pending} ⏭`,
            ),
            " ",
          );
        }
        parts.push(
          span(
            { "data-testid": "suite-count-pass", class: "app-count-pass" },
            `${counts.passed ?? 0} ✓`,
          ),
        );
        return span({ class: "app-suite-counts" }, parts);
      };

      // F4 — failures-footer (test events with ≥1 failure): jump advances to
      // the next failing leaf; the raw toggle reveals the stored raw output.
      function failingLeafKeys(d) {
        const keys = [];
        for (const suite of d.tree ?? []) {
          const leaves = leavesOf(suiteKeyOf(suite));
          if (leaves === undefined) continue;
          for (const leaf of leaves) {
            if (leaf.status === "fail") keys.push(`${suiteKeyOf(suite)}::${leaf.name}`);
          }
        }
        return keys;
      }

      // §S2 focus-model contract (CR-CRU-016) — the footer jump ADVANCES to
      // the next failing leaf and FOCUSES it: exactly that leaf's failure
      // box opens (focusedLeaf keeps ONE box open at a time — repeated
      // jumps move the box, they never accumulate) and its row scrolls
      // into the pane's viewport.
      async function jumpToNextFailure(d) {
        // CR-CRU-038 §S1 — from the minimized default the failing suites'
        // leaves aren't loaded yet, so failingLeafKeys() would be empty. Load
        // (and thereby expand ▾) the failing suites on demand so the walk can
        // reach every failing leaf; then advance the one-box focus cursor.
        const byKey = new Map((d.tree ?? []).map((s) => [suiteKeyOf(s), s]));
        const keyed = (d.tree ?? []).map((s) => ({ name: suiteKeyOf(s), status: s.status }));
        for (const key of L.foldSuites(keyed)) await loadSuite(byKey.get(key));
        const keys = failingLeafKeys(d);
        if (keys.length === 0) return;
        jumpPos = (jumpPos + 1) % keys.length;
        jumpWalk.val = {
          presses: jumpWalk.val.presses + 1,
          total: keys.length,
          pos: jumpPos,
        };
        const target = keys[jumpPos];
        const sep = target.indexOf("::");
        const suiteName = target.slice(0, sep);
        const leafName = target.slice(sep + 2);
        const leaf = (leavesOf(suiteName) ?? []).find((l) => l.name === leafName);
        if (typeof leaf?.failure?.message === "string") {
          // A digest-grouped target expands its group so the row is visible.
          openGroups.val = {
            ...openGroups.val,
            [`${suiteName}::${leaf.failure.message}`]: true,
          };
        }
        // A scenario row mounts only in an unfolded feature.
        unfoldFeatureOf(suiteName);
        focusedLeaf.val = target;
        // CR-CRU-034 §S1 — DEFER **and CONVERGE** the row scroll until AFTER
        // VanJS has actually finished re-rendering. Setting focusedLeaf/
        // openGroups above only SCHEDULES an async VanJS render: the
        // previously-focused failure box (mounted ABOVE the target) is removed
        // and the target's own box opens directly below its row, which shifts
        // every offsetTop below the old box. A single requestAnimationFrame
        // RACES that render — it can fire before VanJS flushes and scroll the
        // STALE pre-render layout, leaving the focused row stuck above the
        // pane top (a longer fixed delay "fixes" it only by luck). Polling on
        // offsetTop-stability is unsafe too: the stale offsetTop reads
        // "stable" until the render lands. So, like `revealDeclaredMarker`,
        // retry on a bounded real-timer loop, re-querying the fresh
        // `[data-leaf-key]` row each attempt, and only scroll ONCE the render
        // has SETTLED — detected by the target row's OWN failure box being
        // mounted as its next sibling. The CR-016 one-box-at-a-time focus
        // model guarantees that signal flips false→true exactly when the old
        // box has been removed and the layout is final, so the scroll always
        // measures the settled positions regardless of VanJS's scheduler
        // timing. A bounded attempt cap falls back to a best-effort scroll so
        // the jump can never silently stall. scrollIntoView still fires on the
        // target row (block:"start") into the SAME bounded pane-scroll
        // viewport, exactly once.
        const findTargetRow = () => {
          const rows = document.querySelectorAll("[data-leaf-key]");
          for (const r of rows) {
            if (r.getAttribute("data-leaf-key") === target) return r;
          }
          return null;
        };
        // CR-CRU-034 §S1 — the focus collapse is COMPLETE only when exactly
        // ONE `[data-testid="failure-box"]` remains in the run-overlay AND it
        // is the TARGET's own box (its `previousElementSibling` is the target
        // `[data-leaf-key]` row). The old signal ("the target row has a
        // failure-box next sibling") is TRUE too early: in tier-"unit" Detail
        // mode every failing leaf renders its box while nothing is focused, so
        // the target's own box already sits below its row BEFORE VanJS removes
        // the OTHER boxes. Scrolling then measures the STALE tall content and
        // the scrollTop is CLAMPED away once the collapse shrinks the content
        // to its final height. Waiting for the single-box terminal state
        // guarantees the content is at its final height, so scrollIntoView
        // lands (and is not clamped). Holds for the one-box→one-box move
        // (old box removed, new mounted) and the multi-suite case alike.
        const focusSettled = (row) => {
          const overlay = document.querySelector('[data-testid="run-overlay"]');
          const boxes = (overlay ?? document).querySelectorAll(
            '[data-testid="failure-box"]',
          );
          return row !== null && boxes.length === 1 && boxes[0].previousElementSibling === row;
        };
        const scrollFocusedRowIntoView = () =>
          scrollWhenSettled(findTargetRow, focusSettled, (row) => {
            if (typeof row.scrollIntoView === "function") {
              row.scrollIntoView({ block: "start" });
            }
          });
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(() => scrollFocusedRowIntoView());
        } else {
          queueMicrotask(() => scrollFocusedRowIntoView());
        }
      }

      // CR-CRU-038 §S2 — the raw output to surface is the run's own, once its
      // full read has answered (null until then, or when it is empty). The
      // raw-toggle control is withheld entirely when the run has none (no
      // `rawBytes`) — no "toggle that reveals nothing".
      function resolveRaw() {
        const raw = rawText.val;
        return typeof raw === "string" && raw.length > 0 ? raw : null;
      }

      // A run has raw output when its suites read says so (`rawBytes`).
      const hasRaw = (d) => typeof d.rawBytes === "number" && d.rawBytes > 0;

      // Read the run's raw output with the full read — once: a later toggle or
      // suite load never reads it again. A failed read may be retried.
      function readRaw() {
        if (rawRequested) return;
        rawRequested = true;
        (async () => {
          try {
            const res = await fetch(`/api/v2/events/${encodeURIComponent(eventId)}`);
            const body = await res.json();
            const raw = body?.event?.raw;
            rawText.val = typeof raw === "string" ? raw : "";
          } catch (err) {
            rawRequested = false;
            loadError.val = `raw output failed to load — ${String(err)}`;
          }
        })();
      }

      // The failure-jump label: the failures the walk has not yet opened —
      // the run's failed count before the first press, then the walk's own
      // failing-leaf count — and, once every one has been opened, the place
      // in walk order of the failure the walk has open.
      const moreFailures = (n) => `▸ ${n} more failure${n === 1 ? "" : "s"}`;
      function failureJumpLabel(failed) {
        const walk = jumpWalk.val;
        if (walk.presses === 0) return moreFailures(failed);
        const unopened = walk.total - walk.presses;
        if (unopened > 0) return moreFailures(unopened);
        return `▸ failure ${walk.pos + 1} of ${walk.total}`;
      }

      // CR-CRU-038 §S3 — the failure-jump + raw-toggle relocate to the drill-in
      // HEADER (siblings of the density chip via DetailHeadContent's `controls`
      // slot); the FailuresFooter that used to carry them in the body is
      // retired. Each control is an independent reactive child so both sit
      // directly under the header container. failure-jump: test kind, ≥1
      // failure. raw-toggle: only when raw content EXISTS (§S2).
      const headerControls = [
        // CR-CRU-038 §S3 — each control is a standalone reactive child of the
        // header; it must return "" (not null) when withheld — a null-returning
        // derived child is dropped as static and never re-renders when detail
        // loads (matches the App-level `manage ? … : ""` idiom).
        () => {
          const d = detail.val;
          if (d === null || d.kind !== "test") return "";
          const failed = d.summary?.failed ?? 0;
          if (failed < 1) return "";
          return button(
            {
              "data-testid": "failure-jump",
              class: "app-chip app-drillin-headchip",
              onclick: () => jumpToNextFailure(d),
            },
            () => failureJumpLabel(failed),
          );
        },
        () => {
          const d = detail.val;
          if (d === null || d.kind !== "test") return "";
          if (!hasRaw(d)) return "";
          return button(
            {
              "data-testid": "raw-toggle",
              class: "app-chip app-drillin-headchip",
              onclick: () => {
                showRaw.val = !showRaw.val;
                if (showRaw.val) readRaw();
              },
            },
            "toggle raw output",
          );
        },
        // CR-CRU-200 §S3 — a run whose stream could not be trusted states why,
        // in the fail colour, beside an aborted run's abort banner.
        () => {
          const d = detail.val;
          if (d === null || typeof d.incomplete !== "string") return "";
          return span(
            { "data-testid": "run-incomplete", class: "app-run-incomplete" },
            `incomplete — ${d.incomplete}`,
          );
        },
      ];

      // One suite (a spec run's scenario) row + its leaves. The plain tree and
      // the spec's feature groups both draw their suites through this, so a
      // spec run's scenario is the same collapse/counts/digest/virtualization.
      // Mounted as its own binding (SuiteBinding): it reads only this suite's
      // leaves, so another suite's load never redraws it.
      const SuiteGroup = (suite, presentation, density) => {
        const key = suiteKeyOf(suite);
        const leaves = leavesOf(key);
        const expanded = leaves !== undefined;
        const counts = suite.counts ?? countsOfLeaves(leaves ?? suite.children);
        const foldedAllPass = density && !expanded && (counts.failed ?? 0) === 0;
        const rowProps = {
          "data-testid": "suite-row",
          // Every suite row carries its key, so the heat-strip reveal has one
          // handle in a plain run and a spec run alike.
          "data-suite-key": key,
          class: `app-suite-row app-tree-line ${suite.status}${located.val === `suite:${key}` ? ` ${LOCATE_BLINK_CLASS}` : ""}`,
          onclick: () => expandSuite(suite),
        };
        return div(
          { class: "app-suite-group" },
          div(
            rowProps,
            span(
              { "data-testid": "tree-toggle", class: "app-tree-toggle" },
              expanded ? "▾" : "▸",
            ),
            span({ class: "app-suite-name" }, suite.name),
            key === suite.name
              ? null
              : span({ class: "app-suite-browser app-card-meta" }, `· ${suite.browser}`),
            SuiteCountSpans(counts, foldedAllPass),
            // CR-CRU-122 §S3 — this suite's own lazy-load, on this suite's
            // own row, whichever path started it.
            () => (suiteLoading.val[key] === true ? Spinner() : ""),
          ),
          expanded ? SuiteLeafList(key, leaves, presentation) : null,
        );
      };

      const SuiteBinding = (suite, presentation, density) => () =>
        SuiteGroup(suite, presentation, density);

      // A spec run's byline: who filed it, when (the board's relative-time
      // idiom), and its cycle — or that it is unbound.
      const RunByline = (d) => {
        const parts = [`recorded ${L.relativeTime(d.timestamp, Date.now())} by ${d.agentId ?? "an unknown agent"}`];
        const cycleId = d.context?.cycleId ?? d.cycleId;
        const cycle = d.context?.cycle;
        if (typeof cycleId === "number") parts.push(`cycle ${cycleId}`);
        if (typeof cycle === "string" && cycle.length > 0) parts.push(cycle);
        if (parts.length === 1) parts.push("unbound");
        return div({ "data-testid": "run-byline", class: "app-run-byline app-card-meta" }, parts.join(" · "));
      };

      // A spec run's features: each its own heading (its own counts, its own
      // ▾/▸), failures first; a folded feature mounts none of its scenarios.
      // Each feature is its own binding on its own open state, so a fold
      // replaces that feature's nodes alone.
      const SpecFeatures = (d, presentation) =>
        specFeaturesOf(d).map((feature) => () => FeatureGroup(feature, presentation));

      const FeatureGroup = (feature, presentation) => {
        const open = featureOpenState(feature.title).val;
        const status = feature.failed > 0 ? "fail" : "pass";
        return div(
          {
            "data-testid": "feature-group",
            class: `app-feature-group ${status}`,
            "data-feature-name": feature.title,
            "data-feature-status": status,
            "data-feature-passed": String(feature.passed),
            "data-feature-failed": String(feature.failed),
          },
          div(
            {
              "data-testid": "feature-heading",
              class: `app-feature-heading app-tree-line ${status}`,
              onclick: () => toggleFeature(feature),
            },
            span({ "data-testid": "feature-toggle", class: "app-tree-toggle" }, open ? "▾" : "▸"),
            span(
              { class: "app-feature-name" },
              feature.title === "" ? "Scenarios" : `Feature: ${feature.title}`,
            ),
            span(
              { class: "app-suite-counts" },
              span({ class: "app-count-pass" }, `${feature.passed} ✓`),
              feature.failed > 0 ? [" ", span({ class: "app-count-fail" }, `${feature.failed} ✗`)] : null,
            ),
          ),
          open
            ? div(
                { class: "app-feature-scenarios" },
                feature.scenarios.map((entry) => () =>
                  ScenarioRows(entry.node, feature.browsers > 1, presentation),
                ),
              )
            : null,
        );
      };

      // The scenario shape: one browser's suite of a feature, read whole by
      // its ?suite=&browser= read — each scenario (failing first) with its
      // steps. A binding per suite, reading only that suite's state.
      const ScenarioRows = (node, namesBrowser, presentation) => {
        const key = suiteKeyOf(node);
        const scenarios = leavesOf(key);
        if (scenarios === undefined) return div({ class: "app-empty" }, Spinner());
        const ordered = [
          ...scenarios.filter((s) => s.status === "fail"),
          ...scenarios.filter((s) => s.status !== "fail"),
        ];
        const browser = namesBrowser ? node.browser : null;
        return div(ordered.map((s) => ScenarioGroup(key, s, browser, presentation)));
      };

      // One scenario row and its steps. The row is a leaf of its suite, keyed
      // `<suiteKey>::<scenario>` as a leaf row is, so the heat-strip reveal and
      // the failure jump reach it, and a click focuses the scenario. A scenario
      // that failed with no failing step (a Before hook) carries its own
      // failure box below its row, shown as a leaf's box is (failureBoxVisible).
      const ScenarioGroup = (key, scenario, browser, presentation) => {
        const steps = scenario.steps ?? [];
        const leafKey = `${key}::${scenario.name}`;
        const ownFailure = scenario.status === "fail" && !steps.some((s) => s.status === "fail");
        return div(
          { class: "app-suite-group" },
          div(
            {
              "data-testid": "suite-row",
              "data-suite-key": key,
              "data-leaf-key": leafKey,
              class: `app-suite-row app-tree-line ${scenario.status}${located.val === `leaf:${leafKey}` ? ` ${LOCATE_BLINK_CLASS}` : ""}`,
              onclick: () => {
                focusedLeaf.val = leafKey;
              },
            },
            span({ class: "app-suite-name" }, `${drillinLeafGlyph(scenario.status)} ${scenario.name}`),
            browser === null || browser === undefined
              ? null
              : span({ class: "app-suite-browser app-card-meta" }, `· ${browser}`),
            span({ class: "app-card-meta" }, fmtDuration(scenario.duration_ms ?? 0)),
          ),
          ownFailure && failureBoxVisible(leafKey, presentation)
            ? FailureBox(leafKey, scenario.failure ?? null, true)
            : null,
          steps.map((step) => LeafRows(`${key} › ${scenario.name}`, step, presentation)),
        );
      };

      // Suite tree — §S4.0 FINAL: the tier decides everything. Detail (unit/
      // module/integration) renders the plain tree; Density (regression/e2e)
      // adds the status chips (F4½), heat-strip (§S4.2), failure digest
      // (§S4.3) and failures-float folding (§S4.1). Virtualization (§S4.4)
      // applies in BOTH presentations. A playwright-bdd run draws the same suites
      // grouped under their features (SpecFeatures), under its byline.
      // The run's coverage, above its test tree: one line with its percents
      // and how many files it has, folded when the page opens. A click unfolds
      // the run's file table beneath the line, reading the files the first
      // time (and again after a read that failed); a second click folds it. A
      // run that kept coverage and no file shows its percents and says so,
      // with nothing to unfold; a run with no coverage shows nothing.
      const RunCoverage = (d) => {
        const lines = d.coverage?.lines;
        if (lines === undefined || lines === null) return null;
        const fns = d.coverage.functions;
        const count = typeof d.coverageFileCount === "number" ? d.coverageFileCount : 0;
        const words = [`lines ${lines.percent}%`];
        if (fns !== undefined && fns !== null) words.push(`functions ${fns.percent}%`);
        if (count === 0) {
          return [
            div(
              { "data-testid": "run-coverage", class: "app-run-coverage" },
              span({ class: "app-run-coverage-title" }, "Coverage"),
              ` · ${words.join(" · ")}`,
            ),
            CoverageNoFiles(),
          ];
        }
        words.push(`${count} ${count === 1 ? "file" : "files"}`);
        const toggle = () => {
          const opening = !coverageOpen.val;
          const kept = coverageFiles.get(eventId);
          if (opening && (kept === undefined || kept.val.phase === "failed")) {
            readCoverageFiles(eventId, false);
          }
          coverageOpen.val = opening;
        };
        return [
          button(
            { "data-testid": "run-coverage", class: "app-run-coverage", onclick: toggle },
            span({ class: "app-tree-toggle" }, () => (coverageOpen.val ? "▾" : "▸")),
            span({ class: "app-run-coverage-title" }, "Coverage"),
            ` · ${words.join(" · ")}`,
          ),
          () => (coverageOpen.val ? CoverageFilesBody(eventId) : ""),
        ];
      };

      const TestBody = (d) => {
        const presentation = presentationOf(d);
        const density = presentation === "Density";
        const spec = isSpecRun(d);
        return div(
          { class: "app-drillin-tree" },
          spec ? RunByline(d) : null,
          RunCoverage(d),
          density ? StatusChips(d) : null,
          density ? HeatStrip(d) : null,
          spec
            ? SpecFeatures(d, presentation)
            : (d.tree ?? []).map((suite) => SuiteBinding(suite, presentation, density)),
          // CR-CRU-038 §S2/§S3 — the failure-jump + raw-toggle moved to the
          // header; only the raw <pre> OUTPUT stays in the body scroller,
          // showing the run's raw output once its full read has answered.
          // Its own binding, reading only the raw state: read here in the
          // body it would redraw every suite whenever the raw arrived.
          // "" (not null) when withheld, so the binding stays live.
          () =>
            showRaw.val && resolveRaw() !== null
              ? pre({ "data-testid": "raw-output", class: "app-raw-output" }, resolveRaw())
              : "",
        );
      };

      // Compile body — §S3 (user defect 2026-07-15): a status line ALWAYS
      // renders first (`<format> · N errors · M warnings`, pass-green when
      // errorCount is 0, fail-red otherwise), then diagnostics grouped by
      // file (level-colored lines) when present, else the empty-state line
      // `clean compile — no diagnostics`; the raw-output toggle renders
      // ONLY when a non-empty raw is stored. No mode switch renders for
      // compile events.
      const CompileBody = (d) => {
        const compile = d.compile ?? {};
        const errorCount = compile.errorCount ?? 0;
        const warningCount = compile.warningCount ?? 0;
        const format = compile.format ?? "compile";
        const hasRaw = typeof compile.raw === "string" && compile.raw.length > 0;
        // A lint record shows each finding's rule code and its own empty line.
        const lint = typeof d.lint === "string" && d.lint !== "";
        const groups = new Map();
        for (const diag of compile.diagnostics ?? []) {
          const file = diag.file ?? "(unknown file)";
          if (!groups.has(file)) groups.set(file, []);
          groups.get(file).push(diag);
        }
        return div(
          { class: "app-drillin-diags" },
          div(
            {
              "data-testid": "compile-status",
              class: `app-pill app-compile-status ${
                errorCount > 0 ? "app-ratio-fail" : "app-ratio-pass"
              }`,
            },
            // A lint record is headed by its tool, never by the decoder it went through.
            `${lint ? `${d.lint} lint` : format} · ${errorCount} errors · ${warningCount} warnings`,
          ),
          groups.size === 0
            ? div(
                { class: "app-empty" },
                lint ? "clean lint — no findings" : "clean compile — no diagnostics",
              )
            : [...groups.entries()].map(([file, lines]) =>
                div(
                  { "data-testid": "diag-group", class: "app-diag-group" },
                  div({ class: "app-diag-file" }, file),
                  lines.map((diag) =>
                    div(
                      {
                        "data-testid": "diag-line",
                        class: `app-diag-line app-diag-${diag.level}`,
                      },
                      lint && typeof diag.code === "string" && diag.code !== ""
                        ? span({ "data-testid": "diag-code", class: "app-chip app-diag-code" }, diag.code)
                        : null,
                      L.diagnosticLine(diag, true),
                    ),
                  ),
                ),
              ),
          hasRaw
            ? button(
                {
                  "data-testid": "raw-toggle",
                  class: "app-chip app-raw-toggle",
                  onclick: () => {
                    showRaw.val = !showRaw.val;
                  },
                },
                showRaw.val ? "hide raw output" : "show raw output",
              )
            : null,
          showRaw.val && hasRaw
            ? pre(
                { "data-testid": "raw-output", class: "app-raw-output" },
                compile.raw,
              )
            : null,
        );
      };

      // CR-CRU-013 §S3 — GateBody drill-in (codec-aware, single form like
      // compile: no Detail/Density switch). Outcome banner → one step-row per
      // submitted step (name + status; the review step shows its findings
      // count) → one fix-row per submitted fix (id/file/description) → the
      // push/PR line. A gate event never falls through to TestBody's
      // suite/leaf anatomy.
      const GateBody = (d) =>
        div({ class: "app-drillin-gate" }, gateBodyContent(d.gate ?? {}, d.decisions));

      // CR-CRU-034 §S1 — virtualization re-sourced off the bounded pane
      // scroller. The retired per-suite `.app-tree-scroll` no longer owns a
      // scroll listener; instead the ONE `[data-testid="pane-scroll"]` box
      // (this body's ancestor) drives every expanded suite's window. Each
      // suite's window start = the pane's scroll depth INTO that suite
      // (pane.scrollTop − the suite list's offsetTop within the pane), in
      // rows; SuiteLeafList clamps it to the suite's own bounds.
      const handlePaneScroll = (e) => {
        const pane = e.target;
        if (pane === null || pane === undefined) return;
        const scrollTop = pane.scrollTop ?? 0;
        const lists = pane.querySelectorAll('[data-testid="tree-scroll"]');
        let next = null;
        for (const list of lists) {
          const name = list.getAttribute("data-suite");
          if (name === null) continue;
          const into = scrollTop - (list.offsetTop ?? 0);
          const start = Math.max(0, Math.floor(into / VIRT_ROW_HEIGHT));
          if ((suiteWindow.val[name] ?? 0) !== start) {
            if (next === null) next = { ...suiteWindow.val };
            next[name] = start;
          }
        }
        if (next !== null) suiteWindow.val = next;
      };

      // CR-CRU-017 §S3 — an aborted run's drill-in leads with WHY it was
      // aborted, above whatever partial context the run left behind. It is a
      // banner, not a replacement body: the run's suites/leaves (if it produced
      // any before dying) still render underneath, which is exactly the
      // "whatever partial context exists" the CR asks for.
      const AbortBanner = (d) =>
        div(
          { class: "app-drillin-abort" },
          span(
            { "data-testid": "abort-reason", class: "app-pill app-abort-reason" },
            `aborted — ${d.abortReason ?? "reason unrecorded"}`,
          ),
          typeof d.runtimeMs === "number"
            ? span(
                { "data-testid": "abort-runtime", class: "app-card-meta" },
                `ran for ${fmtDuration(d.runtimeMs)} before it was aborted`,
              )
            : null,
        );

      const body = div({ class: "app-drillin-body" }, () => {
        if (loadError.val !== null)
          return div({ class: "app-empty" }, loadError.val);
        const d = detail.val;
        if (d === null)
          // CR-CRU-122 §S2 — the ?depth=suites fetch is still in flight: the
          // words stay, the spinner joins them (plain text alone read as a
          // stalled surface, not as work in progress).
          return RunLoadingLine();
        if (d.kind === "gate") return GateBody(d);
        if (d.kind === "compile") return CompileBody(d);
        return d.status === "aborted"
          ? div(AbortBanner(d), TestBody(d))
          : TestBody(d);
      });

      return { body, handlePaneScroll, headerControls };
    };

    // CR-CRU-016 §S1 — home's pane-state container: the detail renders
    // INSIDE the timeline pane. The scrim + right slide-over sheet are
    // RETIRED (no fixed positioning, no backdrop — /manage and /roadmap
    // overlays are unaffected). The `run-overlay` testid is kept as the
    // detail container's stable handle (RED's deliberate compatibility
    // choice — the drill-in/density anatomy suites scope by it), and the
    // in-overlay head is a hidden COMPAT copy of the same contract (chip +
    // title + density) for the pre-C5 overlay-scoped assertions — the
    // VISIBLE home header is the band Home() pins above this pane's
    // scroller (§S1 header-always-visible).
    const RunDetail = (eventId) => {
      // CR-CRU-034 §S1 — the pane-scroll box owns the run-detail body's
      // vertical scroll AND sources §S4.4 virtualization (onscroll).
      // CR-CRU-038 §S3 — SHARED instance: the home visible band consumes the
      // same body's headerControls, so this build happens once per open.
      const detailBody = detailBodyFor(eventId);
      return div(
        { "data-testid": "run-overlay", class: "app-drillin app-inpane" },
        div({ class: "app-drillin-inhead" }, DetailHead(eventId)),
        // CR-CRU-023 §S1 — same shared pane-content wrapper as the
        // workspace's WorkspaceRunDetail form: the run detail is one of the
        // seven floored pane surfaces wherever it renders. Post CR-CRU-029
        // §S1/§S2, paneSwap's scroll save/restore reads the run-detail's OWN
        // inner `pane-scroll` box (detailDom.querySelector('[data-testid=
        // "pane-scroll"]')) — this wrapper — not the outer timeline
        // `.app-center` (see the paneSwap comment at ~1059-1063).
        div(
          {
            "data-testid": "pane-scroll",
            class: "app-pane-content",
            onscroll: detailBody.handlePaneScroll,
          },
          detailBody.body,
        ),
      );
    };

    // ── Plans strip (storyboard F34) ────────────────────────────────────
    // A provider plan's quota, as last reported, in its own row under the
    // title bar on every page; not drawn until the board holds a plan. Each
    // chip opens its plan's shares by project, one plan at a time.
    const planKeyOf = (plan) => `${plan.provider}\u0000${plan.plan}`;
    // A window past its reset has no figure, whatever the last read said.
    const windowFigure = (w, now) =>
      typeof w.usedPercent === "number" && w.resetsAt > now ? Math.round(w.usedPercent) : null;
    const projectNameOf = (key) => {
      const p = state.projects.find((x) => x.key === key);
      return p?.name || "a project not on this board";
    };

    const PlanWindow = (w, now) => {
      const figure = windowFigure(w, now);
      return span(
        { "data-testid": "plan-window", class: "app-plan-window" },
        `${w.name} `,
        figure === null
          ? span({ class: "app-plan-unknown" }, "unknown")
          : [`${figure}%`, span({ class: "app-plan-meta" }, ` \u00b7 ${L.quotaResetText(w.resetsAt, now)}`)],
      );
    };

    const PlanChip = (plan, now) => {
      const key = planKeyOf(plan);
      const windows = plan.windows ?? [];
      return button(
        {
          "data-testid": "plan-chip",
          class: () => `app-chip app-plan-chip${openPlanKey.val === key ? " on" : ""}`,
          "aria-expanded": () => String(openPlanKey.val === key),
          onclick: () => {
            openPlanKey.val = openPlanKey.val === key ? null : key;
          },
        },
        `${plan.provider} ${plan.plan}`,
        windows.flatMap((w) => [" \u00b7 ", PlanWindow(w, now)]),
        span(
          { "data-testid": "plan-reported", class: "app-plan-meta" },
          ` \u00b7 as of ${L.clockTime(plan.reportedAt, now, boardZone())}`,
        ),
      );
    };

    // One window's shares: its parts largest first, then what is outside
    // tracked projects, each a whole percent, adding up to the figure shown.
    const PlanSharesWindow = (w, figure) => {
      const shares = w.shares;
      const projects = [...(shares.projects ?? [])].sort((x, y) => y.usedPercent - x.usedPercent);
      const rounded = L.roundSharesTo(figure, [
        ...projects.map((p) => p.usedPercent),
        shares.outside ?? 0,
      ]);
      const parts = projects
        .map((p, i) => ({ name: projectNameOf(p.projectKey), value: rounded[i] }))
        .filter((p) => p.value > 0);
      const outside = rounded[rounded.length - 1];
      const tones = ["ember", "heat", "pass"];
      return div(
        { "data-testid": "plan-shares-window", class: "app-plan-shares-window" },
        span({ class: "app-plan-shares-name" }, w.name),
        " ",
        span({ "data-testid": "plan-shares-figure" }, `${figure}%`),
        " used: ",
        parts.flatMap((p, i) => [
          i === 0 ? "" : " \u00b7 ",
          span({ "data-testid": "plan-share" }, `${p.name} ${p.value}%`),
        ]),
        outside > 0
          ? [
              parts.length === 0 ? "" : " \u00b7 ",
              span(
                { "data-testid": "plan-share-outside", class: "app-plan-meta" },
                `outside tracked projects ${outside}%`,
              ),
            ]
          : "",
        shares.unpriced > 0
          ? span(
              { "data-testid": "plan-shares-unpriced", class: "app-plan-meta" },
              ` \u00b7 ${shares.unpriced} ${shares.unpriced === 1 ? "session" : "sessions"} couldn't be priced`,
            )
          : "",
        div(
          { class: "app-plan-bar" },
          parts.map((p, i) =>
            van.tags.i({ class: `app-plan-bar-${tones[i % tones.length]}`, style: `width:${p.value}%` }),
          ),
          outside > 0 ? van.tags.i({ class: "app-plan-bar-outside", style: `width:${outside}%` }) : "",
        ),
      );
    };

    const PlanShares = (plan, now) => {
      const windows = (plan.windows ?? [])
        .map((w) => ({ w, figure: windowFigure(w, now) }))
        .filter(({ w, figure }) => figure !== null && w.shares !== undefined);
      return div(
        { "data-testid": "plan-shares", class: "app-plan-shares" },
        div(
          { class: "app-plan-meta" },
          `${plan.provider} ${plan.plan}: shares by project are estimates`,
        ),
        windows.map(({ w, figure }) => PlanSharesWindow(w, figure)),
      );
    };

    const PlansStrip = () => {
      const hasPlans = van.derive(() => quotaPlans.val.length > 0);
      return () =>
        hasPlans.val
          ? div(
              { "data-testid": "plans-strip", class: "app-plans-strip" },
              () => {
                void quotaClock.val;
                const now = Date.now();
                return div(
                  { class: "app-plans-row" },
                  span({ class: "app-plans-label" }, "Plans"),
                  quotaPlans.val.map((plan) => PlanChip(plan, now)),
                );
              },
              () => {
                void quotaClock.val;
                const open = quotaPlans.val.find((p) => planKeyOf(p) === openPlanKey.val);
                return open === undefined ? "" : PlanShares(open, Date.now());
              },
            )
          : "";
    };

    // §S5.1/§S5.3 — home chrome is title bar + projects row; the workspace
    // swaps in its own top bar (← projects + project chip + Health Pill).
    const HomeChrome = () => div(TopBar(), PlansStrip(), ProjectsRow());

    // CR-CRU-016 AC1 — surface stability: while the surface identity (home,
    // or workspace + projectKey) is unchanged, the SAME chrome/surface DOM
    // nodes are returned (VanJS keeps an identical node in place), so
    // opening/closing a run detail never remounts the Project pane, the
    // topbar, or the projects row. A surface change rebuilds fresh DOM.
    const surfaceKeyOf = () =>
      state.route.page === "workspace"
        ? `workspace:${state.route.projectKey}`
        : "home";
    let chromeKey = null;
    let chromeDom = null;
    let surfaceKey = null;
    let surfaceDom = null;

    const App = () =>
      div(
        () => {
          const key = surfaceKeyOf();
          if (chromeKey !== key) {
            chromeKey = key;
            chromeDom =
              state.route.page === "workspace"
                ? div(WorkspaceHeader(), PlansStrip())
                : HomeChrome();
          }
          return chromeDom;
        },
        () => {
          const key = surfaceKeyOf();
          if (surfaceKey !== key) {
            surfaceKey = key;
            surfaceDom = state.route.page === "workspace" ? Workspace() : Home();
          }
          return surfaceDom;
        },
        // CR-CRU-012 §S2 — /manage slide-over ABOVE the home surface (the
        // surface key stays "home", so chrome/surface DOM never rebuild).
        () => (state.route.manage === true ? ProjectsManager() : ""),
      );

    // ── Boot ────────────────────────────────────────────────────────────
    van.add(document.getElementById("app"), App());
    refetch();
    void refetchQuota();
    connectStream();
    setInterval(watchdogTick, L.intervals.watchdogMs);
  }

  // app.js is a deferred classic script; app-logic.mjs is a module script.
  // Both run after parsing, but guard on window.CrucibleLogic anyway and
  // retry a tick if the module hasn't evaluated yet.
  function boot() {
    if (typeof window !== "undefined" && window.CrucibleLogic !== undefined) {
      main(window.CrucibleLogic);
    } else {
      setTimeout(boot, 0);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
