# A frozen queue table — the roadmap's live-shape fixture

Copied from the project's queue table as it stood at commit 221df54b; frozen as data. The roadmap
tests read its rows only. It is no record of any board's queue: the board holds that.

| CR | Title | Type | Status | Depends on | Wave |
|---|---|---|---|---|---|
| [CR-CRU-001](CR-CRU-001-domain-core-storage.md) | Domain core + SQLite storage | feature | COMPLETED | — | 1 |
| [CR-CRU-002](CR-CRU-002-codec-layer.md) | Codec translation layer | feature | COMPLETED | 001 | 1 |
| [CR-CRU-003](CR-CRU-003-v1-shim.md) | v1 compatibility shim + contract tests | feature | COMPLETED | 001, 002 | 1 |
| [CR-CRU-004](CR-CRU-004-v2-api.md) | Clean v2 API + SSE | feature | COMPLETED | 003 | 2 |
| [CR-CRU-005](CR-CRU-005-axi-toon.md) | AXI layer: TOON subset + help hints | feature | COMPLETED | 004 | 2 |
| [CR-CRU-006](CR-CRU-006-spa-shell.md) | Dashboard shell (Mission Control + workspace + navigation) | feature | COMPLETED | 004 | 3 |
| [CR-CRU-007](CR-CRU-007-timeline-drill-in.md) | Run timeline + density-adaptive drill-in | feature | COMPLETED | 006 | 3 |
| [CR-CRU-008](CR-CRU-008-cli-fleet-upgrade.md) | crucible-axi CLI + client-fleet upgrade | feature | COMPLETED | 005, 007, 011 | 4 (after 011) |
| [CR-CRU-009](CR-CRU-009-release-0.1.0.md) | Release 0.1.0: distro-agnostic installer + multi-harness skill bundle | feature | COMPLETED | 007, 008, 011, 012, 013, 016 | 4 |
| [CR-CRU-010](CR-CRU-010-codec-path-interface-hardening.md) | Codec path-parsing interface + shim regression hardening | maintenance | COMPLETED | 006 | 3 (after 006, before 007) |
| [CR-CRU-016](CR-CRU-016-inpane-drill-in.md) | In-pane drill-in: run detail inside the Run Timeline pane | feature | COMPLETED | 007 | 4 (first after 007) |
| [CR-CRU-019](CR-CRU-019-patch-workflow-tweaks.md) | Patch: workflow-review tweak accumulator | patch | COMPLETED | 011 | 4 (after 011) |
| [CR-CRU-011](CR-CRU-011-workflow-lens.md) | Cycle plans + workflow lens + agent runtimes | feature | COMPLETED | 007 | 4 (after 016) |
| [CR-CRU-020](CR-CRU-020-patch-workflow-history-refinements.md) | Patch: workflow history view refinements | patch | COMPLETED | 011, 019 | 4 (after 019) |
| [CR-CRU-021](CR-CRU-021-patch-workflow-primary-tab.md) | Patch: Workflow as the primary workspace tab | patch | COMPLETED | 020 | 4 (after 020) |
| [CR-CRU-023](CR-CRU-023-patch-pane-min-width-scroll.md) | Patch: gate-review defects — pane scroll floor · vitals trend chart · timer restart semantics | patch | COMPLETED | 021 | 4 |
| [CR-CRU-012](CR-CRU-012-projects-manager.md) | Projects manager: add + edit project parameters | feature | COMPLETED | 004, 007 | 4 (before 009) |
| [CR-CRU-013](CR-CRU-013-gate-events.md) | Workflow events: gates (no-mistakes) + milestones | feature | COMPLETED | 008, 011 | 4 |
| [CR-CRU-031](CR-CRU-031-wave-classification-fix.md) | Wave-classification fix: server wave-backfill + `plan-file --wave` + CR-021 correction | patch | COMPLETED | 011, 013 | 4 (right after 013) |
| [CR-CRU-030](CR-CRU-030-fleet-toon-axi-compliance.md) | Fleet-wide TOON-AXI conversion + mandatory classification context (all crucible clients) | patch | COMPLETED | 013 | 4 (before 009) |
| [CR-CRU-036](CR-CRU-036-patch-client-axi-transition-fixes.md) | Patch: client TOON-AXI transition fixes (§S9 server-active-cycle + CR-008 test retarget + fleet coverage-uniformity) | patch | COMPLETED | 030 | 4 |
| [CR-CRU-037](CR-CRU-037-patch-workflow-card-correctness.md) | Patch: workflow-card correctness (parallel-agent liveness dimming + plan-title guard/fallback) | patch | COMPLETED | 011, 008 | 4 |
| [CR-CRU-038](CR-CRU-038-patch-run-detail-controls.md) | Patch: run-detail drill-in controls — minimized error tree, raw-output toggle, header-relocated controls | patch | COMPLETED | 016, 034 | 4 |
| [CR-CRU-035](CR-CRU-035-ambient-context-session-hooks.md) | Ambient-context read-path contract (AXI principle 7) — coordinated Crucible↔Model-B | feature | COMPLETED | 030 | 4 |
| [CR-CRU-024](CR-CRU-024-patch-cycle-activation-guards.md) | Patch: plan-cycle activation guards + AXI invalid-action responses | patch | COMPLETED | 011 | 4 |
| [CR-CRU-025](CR-CRU-025-cycle-run-boundary-navigation.md) | Cycle ↔ run-boundary navigation (bidirectional, with locate blink) | feature | COMPLETED | 011, 012 | 4 |
| [CR-CRU-026](CR-CRU-026-patch-workspace-plan-scoping.md) | Patch: workspace plan scoping — navigation refetch + render guard | patch | COMPLETED | 011, 021 | 4 |
| [CR-CRU-027](CR-CRU-027-patch-coverage-trend-fidelity.md) | Patch: coverage-trend mock fidelity (F8 vitals sparkline) | patch | COMPLETED | 023 | 4 |
| [CR-CRU-033](CR-CRU-033-coverage-by-day-series.md) | Date-keyed coverage-by-day series (CR-028 data prerequisite) | feature | COMPLETED | 023, 032 | 4 |
| [CR-CRU-028](CR-CRU-028-patch-coverage-trend-semantics.md) | Coverage trend: auto-coarsening health hierarchy (DN-locked) | feature | COMPLETED | 033, 027 | 4 |
| [CR-CRU-029](CR-CRU-029-patch-dual-axis-scroll-visibility.md) | Patch: dual-axis scroll always operable in narrow viewports | patch | COMPLETED | 023 | 4 |
| [CR-CRU-034](CR-CRU-034-patch-drilldown-dual-axis-scroll.md) | Patch: run-detail drill-down inherits CR-029 dual-axis operability | patch | COMPLETED | 029, 007, 016, 023 | 4 |
| [CR-CRU-032](CR-CRU-032-runs-boundary-anchor-fetch.md) | Patch: Runs-window governance + project-settings integrity | patch | COMPLETED | 025, 012, 008 | 4 |
| [CR-CRU-039](CR-CRU-039-python-regression-discovery.md) | Patch: python-client `regression` discovers 0 tests (silent gate gap) | patch | COMPLETED | 036 | 4 |
| [CR-CRU-040](CR-CRU-040-python-coverage-tooling.md) | Patch: python-client coverage tooling (gate can't produce coverage) | patch | COMPLETED | 039 | 4 |
| [CR-CRU-041](CR-CRU-041-release-mechanism.md) | Release mechanism: branch-gated driver + publishable server package | feature | COMPLETED | 009 | 4 |
| [CR-CRU-042](CR-CRU-042-exit-skills-ownership.md) | Patch: Crucible exits skills (ownership transferred to Model B) | patch | COMPLETED | 009, 035 | 4 |
| [CR-CRU-043](CR-CRU-043-installed-db-path.md) | Patch: installed server misplaces its database (CWD-relative default) | patch | COMPLETED | 009 | 4 |
| [CR-CRU-044](CR-CRU-044-phase-as-first-class-data.md) | Agent phase must be declared data, not an agentId naming convention | patch | COMPLETED | 030, 036 | 4 |
| [CR-CRU-045](CR-CRU-045-coverage-shadow-regression.md) | Patch: the `coverage/` shadow test over-specifies its contract | patch | COMPLETED | 036, 040 | 4 |
| [CR-CRU-046](CR-CRU-046-toon-conformance.md) | Adopt the official TOON libraries on both stacks; retire our hand-written codecs | patch | COMPLETED | 005, 030, 009 | 4 |
| [CR-CRU-047](CR-CRU-047-narration-gate-integrity.md) | Bun gate integrity: narration tests fail deterministically + an unexplained test-count drop | patch | COMPLETED | 038, 039 | 4 |
| [CR-CRU-048](CR-CRU-048-state-derived-help-and-close-guard.md) | AXI `help[]` must be state-derived, and `cr-close` must refuse an incomplete plan | patch | COMPLETED | 011, 024, 030, 036 | 4 |
| [CR-CRU-049](CR-CRU-049-mvn-narration-hardening.md) | Harden `mvn-crucible.py` narration: real-format fixtures + pinned output mode | patch | COMPLETED | 008, 047 | 4 |
| [CR-CRU-050](CR-CRU-050-skip-folds-into-passed.md) | Skipped/todo tests are counted as PASSED in the ingest envelope | patch | COMPLETED | 039, 047 | 4 |
| [CR-CRU-051](CR-CRU-051-files-count-fleet-parity.md) | Propagate the run-envelope `files` count to the other four clients | patch | COMPLETED | 047, 050 | 4 |
| [CR-CRU-052](CR-CRU-052-project-teardown.md) | Projects can be created but never deleted; seeded fixtures leave permanent dead state | feature | COMPLETED | 012, 032 | 4 |
| [CR-CRU-060](CR-CRU-060-e2e-harness-identity-drift.md) | The e2e harness predates the registered-caller hard stop; 19 scenarios fail against it | patch | COMPLETED | 056, 052 | 4 |
| [CR-CRU-061](CR-CRU-061-tag-derived-versioning.md) | Bare-SemVer tags, and the npm version DERIVED from the tag instead of hand-bumped | patch | COMPLETED | 041 | 4 |
| [CR-CRU-062](CR-CRU-062-ci-runs-the-gates.md) | CI publishes but never tests: no workflow runs the suite | feature | COMPLETED | 041, 052, 060 | 4 |
| [CR-CRU-053](CR-CRU-053-retired-mirror-references.md) | Test files still point readers at the retired `~/.claude/scripts` client mirror | patch | COMPLETED | 008, 009, 042 | 4 |
| [CR-CRU-054](CR-CRU-054-client-fleet-dry.md) | The client fleet is 44 functions copy-pasted five times | maintenance | COMPLETED | 030 | 4 |
| [CR-CRU-055](CR-CRU-055-ai-agent-quieting-strip.md) | Patch: bun env-quieting strip misses `AI_AGENT` (narration + failure-marrying die in agent sessions) | patch | COMPLETED | 047, 038 | 4 |
| [CR-CRU-056](CR-CRU-056-ambiguous-auto-attach-throws.md) | Agent registration binds its cycle EXPLICITLY; server-side auto-attach guessing is DELETED | patch | COMPLETED | 036, 024, 044 | 4 |
| [CR-CRU-057](CR-CRU-057-phase-survives-the-agent.md) | Patch: phase must survive the agent — persist it on events, delete the name fallback | patch | COMPLETED | 044, 011 | 4 |
| [CR-CRU-058](CR-CRU-058-rust-axi-envelope-parity.md) | 40 of 118 client verbs emit no TOON-AXI envelope, including the pre-merge gate in all five clients | patch | COMPLETED | 030, 054 | 4 |
| [CR-CRU-059](CR-CRU-059-identity-source-validation.md) | The registration identity contract: rename `phase` → `role` fleet-wide, and validate `identity.source` | patch | COMPLETED | 044, 054, 056, 057 | 4 |
| [CR-CRU-063](CR-CRU-063-ci-provisions-the-toolchain.md) | CI runs the gates but provisions no toolchain: 102 bun + 9 python failures on a real runner | patch | COMPLETED | 062 | 4 |
| [CR-CRU-064](CR-CRU-064-toolchain-starved-runs-emit-no-envelope.md) | A toolchain-starved run emits no envelope: seven no-report fallbacks return an exit code and nothing machine-readable | patch | COMPLETED (0.1.0 · release prerequisite) | 030, 054, 058, 063 | 4 |
| [CR-CRU-065](CR-CRU-065-cause-selection-fits-maven.md) | The no-report cause is selected by "last non-empty line", which fits python and node but not maven | patch | COMPLETED (0.1.0 · release prerequisite) | 064 | 4 |
| [CR-CRU-066](CR-CRU-066-install-provisions-not-runs-plus-serve.md) | `crucible-axi install` hangs (runs the server) and exposes no run command; provision-and-exit + a `serve` verb + bun guarantee | bugfix | COMPLETED (0.1.2 · release blocker) | 009, 041 | 4 |
| [CR-CRU-014](CR-CRU-014-execution-roadmap.md) | Execution roadmap: queue registration + Wave/CR sequence table | feature | COMPLETED (0.2.0) | 011, 013 | 5 (0.2.0) |
| [CR-CRU-015](CR-CRU-015-bdd-harness.md) | the BDD-driven e2e suite reaches the board, with its Gherkin rendered | feature | COMPLETED (0.3.0) | 004, 007 | 7 (0.3.0) |
| [CR-CRU-017](CR-CRU-017-run-lifecycle.md) | Run lifecycle: start/end events + the Aborted state | feature | COMPLETED (0.2.0) | 008, 011 | 5 (0.2.0) |
| [CR-CRU-018](CR-CRU-018-responsive-mobile.md) | Responsive Crucible: mobile + tablet media support | feature | COMPLETED (0.3.0) | 015, 016, 093 | 7 (0.3.0) |
| [CR-CRU-022](CR-CRU-022-roadmap-analytics.md) | Roadmap analytics: SCRUM velocity, burndown and forecast | feature | COMPLETED (0.3.0) | 011, 014, 091 | 7 (0.3.0) |
| [CR-CRU-098](CR-CRU-098-the-plan-pointer-has-no-publisher.md) | the plan pointer has no publisher | feature | COMPLETED (0.3.0) | 095 | 7 (0.3.0) |
| [CR-CRU-068](CR-CRU-068-server-discloses-its-store.md) | The server never says which store it opened | bugfix | COMPLETED (0.2.0) | 043, 066 | 5 (0.2.0) |
| [CR-CRU-069](CR-CRU-069-uninstall-inverts-install.md) | Install has no inverse: `crucible-axi uninstall` + `install.sh` teardown | feature | COMPLETED (0.2.0) | 009, 066 | 5 (0.2.0) |
| [CR-CRU-070](CR-CRU-070-systemd-user-unit.md) | systemd `--user` unit: install script provisions and reverses it | feature | COMPLETED (0.2.0) | 066, 069 | 5 (0.2.0) |
| [CR-CRU-071](CR-CRU-071-in-place-upgrade-safe-migration.md) | In-place upgrade: versioned, backed-up, refusable DB migration | feature | COMPLETED (0.2.0 — incl. AC8 upgrade gate + AC9 daemon restart, absorbed from 072) | 001, 043, 068 | 5 (0.2.0) |
| [CR-CRU-072](CR-CRU-072-installer-upgrades-in-place.md) | The installer cannot upgrade: bare `uv tool install` no-ops on an existing install | bugfix | COMPLETED (0.2.0 — AC5 → 071 AC8, AC7 → 071 AC9) | 066, 069, 071 | 5 (0.2.0) |
| [CR-CRU-074](CR-CRU-074-releases-are-first-class.md) | Crucible has never been told a release happened | feature | COMPLETED (0.2.0) | 013 | 5 (0.2.0) |
| [CR-CRU-073](CR-CRU-073-gate-events-expire-at-release.md) | Finished releases keep showing their gate: no-mistakes events outlive their release | bugfix | COMPLETED (0.2.0) | 013, 071, 074 | 5 (0.2.0) |
| [CR-CRU-076](CR-CRU-076-roadmap-first-tab.md) | Roadmap is first in the workspace tab band | patch | COMPLETED (0.2.0) | 014, 021 | 5 (0.2.0) |
| [CR-CRU-080](CR-CRU-080-release-ceremony-cannot-report.md) | the release ceremony cannot report a release (no agent identity) | bugfix | COMPLETED (0.2.0) | 074 | 5 (0.2.0) |
| [CR-CRU-082](CR-CRU-082-wave-targets-a-release.md) | a wave declares the release it targets | feature | VOID | 014, 074 | 5 (0.2.0) |
| [CR-CRU-081](CR-CRU-081-release-provenance-uses-ancestry.md) | release provenance must use commit ancestry, not merge subjects | bugfix | COMPLETED (0.2.0) | 080 | 5 (0.2.0) |
| [CR-CRU-086](CR-CRU-086-repair-must-not-erase-provenance.md) | the provenance repair must never erase provenance | bugfix | COMPLETED | 081 | 5 |
| [CR-CRU-083](CR-CRU-083-derived-status-cannot-say-done.md) | derived status conflates "never started" with "done before tracking existed" | bugfix | COMPLETED | 014, 081 | 5 |
| [CR-CRU-087](CR-CRU-087-ci-bun-is-unpinned.md) | CI floats to the newest bun, so a format-parsing test flips and blocks every publish | bugfix | COMPLETED (0.2.0) | — | 5 |
| [CR-CRU-088](CR-CRU-088-failure-detail-marries-the-wrong-leaf.md) | a failure detail printed after its own leaf is attributed to the NEXT test | bugfix | COMPLETED | 087 | 5 |
| [CR-CRU-090](CR-CRU-090-install-lays-the-fleet-down.md) | `install` never lays the client fleet down, so every manifest path is dead | hotfix | COMPLETED (0.1.3 · shipped) | — | 5 |
| [CR-CRU-084](CR-CRU-084-release-records-its-packages.md) | a release records the package(s) it delivered | feature | COMPLETED | 080, 081 | 5 |
| [CR-CRU-077](CR-CRU-077-roadmap-graph-is-the-execution-dag.md) | the roadmap graph is the execution DAG, not a relationship web | feature | COMPLETED (0.2.0) | 014, 076, 080, 083, 084 | 5 (0.2.0) |
| [CR-CRU-091](CR-CRU-091-roadmap-registration-is-declared.md) | roadmap registration is declared: release, wave and sequence | feature | COMPLETED (0.2.0) | 014, 084 | 5 (0.2.0) |
| [CR-CRU-092](CR-CRU-092-next-validates-the-sequence.md) | `next`: the orchestrator validates its sequence during execution | feature | COMPLETED (0.2.0) | 091 | 5 (0.2.0) |
| [CR-CRU-078](CR-CRU-078-roadmap-graph-and-table-together.md) | the roadmap is a release-paged flowchart with its scoped table | feature | COMPLETED (0.2.0) | 077, 084, 091 | 5 (0.2.0) |
| [CR-CRU-095](CR-CRU-095-seq-scales-collide.md) | two seq scales collide, so `next` recommends deferred work | patch | COMPLETED (0.2.0) | 091, 092 | 5 (0.2.0) |
| [CR-CRU-096](CR-CRU-096-zone-2-drifts-from-the-approved-design.md) | zone 2 drifts from the approved flowchart design | patch | COMPLETED (0.2.0) | 078, 095 | 5 (0.2.0) |
| [CR-CRU-097](CR-CRU-097-project-independence-is-not-asserted.md) | project independence is claimed but never asserted | patch | COMPLETED (0.2.0) | — | 5 (0.2.0) |
| [CR-CRU-099](CR-CRU-099-a-declared-release-is-dropped-on-queue-post.md) | a declared release is dropped on queue post | bug | COMPLETED (0.2.0) | — | 5 (0.2.0) |
| [CR-CRU-100](CR-CRU-100-a-test-asserts-an-invariant-over-live-data.md) | a test asserts an invariant over live data | bug | COMPLETED (0.2.0) | — | 5 (0.2.0) |
| [CR-CRU-101](CR-CRU-101-suite-integrity-contradicts-scoped-runs.md) | the suite-integrity corroboration contradicts scoped runs | bug | COMPLETED (0.2.0) | — | 5 (0.2.0) |
| [CR-CRU-102](CR-CRU-102-dependency-annotations-return-to-the-designs-bare-form.md) | dependency annotations return to the design's bare form | patch | COMPLETED (0.2.0) | — | 5 (0.2.0) |
| [CR-CRU-103](CR-CRU-103-the-delivered-card-and-the-spine-terminals.md) | the delivered summary card and the spine's terminals follow the design | patch | COMPLETED (0.2.0) | 102 | 5 (0.2.0) |
| [CR-CRU-104](CR-CRU-104-one-membership-rule-two-entry-points.md) | release membership has one rule, not one per entry point | bugfix | COMPLETED (0.2.0) | 099 | 5 (0.2.0) |
| [CR-CRU-106](CR-CRU-106-a-dependency-is-declared-by-its-own-verb.md) | a dependency is declared by its own verb | feature | COMPLETED (0.2.0) | — | 5 (0.2.0) |
| [CR-CRU-107](CR-CRU-107-a-cycle-label-list-refuses-the-wrong-delimiter.md) | a cycle plan is filed one label per flag | bug | COMPLETED (0.2.0) | — | 5 (0.2.0) |
| [CR-CRU-105](CR-CRU-105-the-e2e-scenario-declares-through-the-approved-verb.md) | the e2e scenario declares membership through the approved verb | bug | COMPLETED (0.2.0) | — | 5 (0.2.0) |
| [CR-CRU-079](CR-CRU-079-roadmap-deep-link-and-drill-through.md) | roadmap deep-link parity and active-CR drill-through | feature | COMPLETED (0.2.0) | 078 | 5 (0.2.0) |
| [CR-CRU-085](CR-CRU-085-roadmap-multi-track-lanes.md) | multi-track swimlanes inside a wave | feature | COMPLETED (0.2.0) | 078 | 5 (0.2.0) |
| [CR-CRU-093](CR-CRU-093-project-rail-collapses.md) | the project rail collapses, giving every workspace view its width back | feature | COMPLETED (0.2.0) | 006 | 5 (0.2.0) |
| [CR-CRU-075](CR-CRU-075-queue-file-fleet-parity.md) | queue-file fleet parity + AXI verb-surface census enforcement | patch | COMPLETED (0.2.0) | 014, 091, 092, 095 | 5 (0.2.0) |
| [CR-CRU-094](CR-CRU-094-agent-participation-is-recorded.md) | agent participation is recorded, not inferred | feature | COMPLETED (0.2.0) | 056 | 5 (0.2.0) |
| [CR-CRU-108](CR-CRU-108-one-published-track-fact.md) | one published multi-track fact | patch | COMPLETED (0.2.0) | 085, 092, 097 | 5 (0.2.0) |
| [CR-CRU-109](CR-CRU-109-a-wave-row-annotation-fits-its-box.md) | a wave row's dependency annotation fits the box it is drawn in | patch | COMPLETED (0.2.0) | 096, 102 | 5 (0.2.0) |
| [CR-CRU-110](CR-CRU-110-the-printed-help-test-cannot-be-starved.md) | the printed-help test answers the same way whatever ran before it | bug | COMPLETED (0.2.0) | 097 | 5 (0.2.0) |
| [CR-CRU-111](CR-CRU-111-the-client-can-say-which-tier-it-ran.md) | the client can say which tier it ran | feature | COMPLETED (0.2.0) | 016, 075 | 5 (0.2.0) |
| [CR-CRU-112](CR-CRU-112-the-gate-covers-every-declared-suite.md) | the gate covers every declared suite | patch | COMPLETED (0.2.0) | 047, 111 | 5 (0.2.0) |
| [CR-CRU-116](CR-CRU-116-only-one-wave-is-active.md) | only one wave is active, and Crucible refuses the alternative | feature | COMPLETED (0.2.0) | 091, 104 | 6 (0.2.0) |
| [CR-CRU-114](CR-CRU-114-the-lane-knows-its-release-and-wave.md) | the lane knows its release and wave | feature | COMPLETED (0.2.0) | 091, 092, 116 | 6 (0.2.0) |
| [CR-CRU-115](CR-CRU-115-a-gate-names-the-release-it-gates.md) | a gate names the release it gates, and never seals a run that is still going | bugfix | COMPLETED (0.2.0) | 013, 073 | 6 (0.2.0) |
| [CR-CRU-117](CR-CRU-117-an-in-flight-gate-is-not-a-seal.md) | an in-flight gate is not a seal | bugfix | COMPLETED (0.2.0) | 013, 115 | 6 (0.2.0) |
| [CR-CRU-118](CR-CRU-118-every-cr-names-a-release.md) | every live CR names a release, and every release names its target date | feature | COMPLETED (0.2.0) | 091, 099, 104 | 6 (0.2.0) |
| [CR-CRU-119](CR-CRU-119-a-preserved-position-is-not-a-defaulted-one.md) | a preserved position is not a defaulted one | bugfix | COMPLETED (0.2.0) | 091, 095 | 6 (0.2.0) |
| [CR-CRU-120](CR-CRU-120-an-active-cycles-runs-are-not-reachable.md) | an active cycle's runs are not reachable | bugfix | COMPLETED (0.2.0) | 011, 025, 032 | 6 (0.2.0) |
| [CR-CRU-121](CR-CRU-121-filing-a-plan-should-register-its-release.md) | filing a plan should register its release | feature | COMPLETED (0.2.0) | 011, 091, 118 | 6 (0.2.0) |
| [CR-CRU-122](CR-CRU-122-a-loading-delay-deserves-a-spinner.md) | a loading delay deserves a spinner | feature | COMPLETED (0.2.0) | — | 6 (0.2.0) |
| [CR-CRU-123](CR-CRU-123-the-project-pane-shows-activity-not-a-duplicate-door.md) | the Project pane shows activity, not a duplicate door | feature | COMPLETED (0.2.0) | — | 6 (0.2.0) |
| [CR-CRU-124](CR-CRU-124-cycle-add-cannot-target-the-plan-it-means.md) | `cycle-add` cannot target the plan it means | bugfix | COMPLETED (0.2.0) | 054 | 6 (0.2.0) |
| [CR-CRU-125](CR-CRU-125-history-narrates-a-cr-that-is-still-live.md) | History narrates a CR that is still live | bugfix | COMPLETED (0.2.0) | 020 | 6 (0.2.0) |
| [CR-CRU-126](CR-CRU-126-a-plan-read-scans-every-event-once-per-plan.md) | a plan read scans every event, once per plan | bugfix | COMPLETED (0.2.0) | — | 6 (0.2.0) |
| [CR-CRU-127](CR-CRU-127-a-filed-cycle-declares-its-kind.md) | a filed cycle declares its kind | bugfix | COMPLETED (0.2.0) | 011, 107, 121, 124 | 6 (0.2.0) |
| [CR-CRU-128](CR-CRU-128-every-flag-describes-itself.md) | every flag describes itself | patch | COMPLETED (0.2.0) | 030, 075, 127 | 6 (0.2.0) |
| [CR-CRU-129](CR-CRU-129-a-release-is-a-record-not-an-event.md) | a milestone is a record, not an event | fix | COMPLETED (0.2.0) | 074, 080, 081, 086, 091 | 6 (0.2.0) |
| [CR-CRU-130](CR-CRU-130-a-milestone-is-a-dated-goal.md) | a milestone is a dated goal, and its type is definable | feature | COMPLETED (0.2.0) | 074, 091, 129 | 6 (0.2.0) |
| [CR-CRU-131](CR-CRU-131-a-limit-is-configuration-everywhere.md) | a limit is configuration, everywhere | fix | COMPLETED (0.2.0) | 129 | 6 (0.2.0) |
| [CR-CRU-132](CR-CRU-132-the-server-stops-speaking-toon.md) | the server stops speaking TOON | fix | COMPLETED (0.2.0) | 005, 046 | 6 (0.2.0) |
| [CR-CRU-133](CR-CRU-133-a-declared-target-is-run-on-its-own-terms.md) | a declared target is run on its own terms | fix | COMPLETED (0.2.0) | 046, 131 | 6 (0.2.0) |
| [CR-CRU-134](CR-CRU-134-a-figure-in-prose-is-derived-or-it-drifts.md) | a figure in prose is derived, or it drifts | fix | COMPLETED (0.2.0) | 131 | 6 (0.2.0) |
| [CR-CRU-135](CR-CRU-135-a-tests-warnings-are-not-its-working-directorys.md) | a test's warnings are not its working directory's | fix | COMPLETED (0.2.0) | 030, 131 | 6 (0.2.0) |
| [CR-CRU-136](CR-CRU-136-a-classname-is-decoded-not-guessed.md) | a classname is decoded, not guessed | fix | COMPLETED (0.2.0) | 133 | 6 (0.2.0) |
| [CR-CRU-137](CR-CRU-137-pipeline-defaults-are-chosen-not-inherited.md) | the pipeline's own defaults are chosen, not inherited | hotfix | COMPLETED (0.2.2) | 087, 134, 136 | 7 (0.2.2) |
| [CR-CRU-138](CR-CRU-138-an-installed-deployment-resolves-its-configuration.md) | an installed deployment resolves the configuration it was given | hotfix | COMPLETED (0.2.1) | 131 | 6 (0.2.1) |
| [CR-CRU-139](CR-CRU-139-a-connection-is-configuration-too.md) | a connection is configuration too | feature | COMPLETED (0.3.0) | 131, 138 | 7 (0.3.0) |
| [CR-CRU-140](CR-CRU-140-evidence-a-filer-can-cite.md) | evidence a filer can cite | hotfix | COMPLETED (0.2.2) | — | 7 (0.2.2) |
| [CR-CRU-141](CR-CRU-141-a-ci-run-is-earned-by-what-changed.md) | a CI run is earned by what changed | fix | VOID | 137 | 7 (0.3.0) |
| [CR-CRU-142](CR-CRU-142-the-orchestrators-own-copy-resolves-its-own-package.md) | the orchestrator's own copy resolves its own package, not the install it just wrote | hotfix | COMPLETED (0.2.2) | — | 7 (0.2.2) |
| [CR-CRU-143](CR-CRU-143-a-conditional-key-is-not-an-unexpected-one.md) | a conditional key is not an unexpected one | hotfix | COMPLETED (0.2.2) | 138 | 7 (0.2.2) |
| [CR-CRU-144](CR-CRU-144-a-tier-is-claimed-not-measured.md) | a tier is claimed, never measured | fix | VOID | 111 | 7 (0.3.0) |
| [CR-CRU-145](CR-CRU-145-one-gherkin-renderer-and-an-index.md) | one Gherkin renderer, and the BDD tab is its index | fix | COMPLETED (0.3.0) | 015 | 7 (0.3.0) |
| [CR-CRU-146](CR-CRU-146-the-cycle-row-is-not-clickable-but-looks-it.md) | the history cycle row looks clickable and is not | fix | COMPLETED (0.3.0) | 020, 021, 018 | 7 (0.3.0) |
| [CR-CRU-147](CR-CRU-147-a-voided-cr-is-not-queued-work.md) | a voided CR is not queued work, and its row says so | fix | COMPLETED (0.3.0) | 091, 078 | 7 (0.3.0) |
| [CR-CRU-148](CR-CRU-148-the-phone-compile-pane-collapses-to-zero-height.md) | the phone compile pane collapses to zero height | fix | COMPLETED (0.3.0) | 018 | 7 (0.3.0) |
| [CR-CRU-149](CR-CRU-149-dead-code-the-last-crs-left-behind.md) | dead code the last CRs left behind | chore | COMPLETED (0.3.0) | 145, 146, 147, 150 | 7 (0.3.0) |
| [CR-CRU-150](CR-CRU-150-status-shows-the-work-in-flight.md) | `status` shows the work in flight, not the project's history | feature | COMPLETED (0.3.0) | 030, 035, 094 | 7 (0.3.0) |
| [CR-CRU-154](CR-CRU-154-a-project-carries-its-own-metadata.md) | a project carries its own metadata | feature | COMPLETED (0.3.0) | 091, 130, 150 | 7 (0.3.0) |
| [CR-CRU-155](CR-CRU-155-each-test-run-keeps-its-reports-to-itself.md) | each test run keeps its reports to itself | fix | COMPLETED (0.3.0) | — | 7 (0.3.0) |
| [CR-CRU-156](CR-CRU-156-the-velocity-card-sits-below-vitals.md) | the Velocity card sits below Vitals | fix | COMPLETED | — | 7 (0.3.0) |
| [CR-CRU-159](CR-CRU-159-a-heat-strip-click-brings-its-test-into-view.md) | a heat-strip click brings its test into view | fix | COMPLETED | — | 7 (0.3.0) |
| [CR-CRU-163](CR-CRU-163-a-project-declares-the-gate-steps-it-never-runs.md) | a project declares which gate steps it never runs | feature | COMPLETED | — | 7 (0.3.0) |
| [CR-CRU-165](CR-CRU-165-a-plan-grows-only-by-fix-cycles-and-a-skip-is-a-recorded-failure.md) | a plan grows only by FIX cycles, and a skipped cycle is a recorded failure | feature | COMPLETED | — | 7 (0.3.0) |
| [CR-CRU-162](CR-CRU-162-a-gate-decision-is-recorded.md) | a gate decision is recorded, not lost in the tool's logs | feature | COMPLETED | — | 7 (0.3.0) |
| [CR-CRU-157](CR-CRU-157-the-agent-card-tells-the-truth-about-the-agent.md) | the agent card tells the truth about the agent | fix | COMPLETED | — | 7 (0.3.0) |
| [CR-CRU-158](CR-CRU-158-a-runs-detail-stays-responsive-while-agents-run.md) | a run's detail stays responsive while agents run | fix | COMPLETED | 157 | 7 (0.3.0) |
| [CR-CRU-161](CR-CRU-161-velocity-and-the-forecast-follow-the-release-so-far.md) | velocity follows the flow, not the calendar | feature | COMPLETED | 158 | 7 (0.3.0) |
| [CR-CRU-160](CR-CRU-160-the-burndown-fills-its-pane-and-draws-f16s-projection.md) | the burndown fills its pane and draws F16's projection | fix | COMPLETED | 161 | 7 (0.3.0) |
| [CR-CRU-164](CR-CRU-164-a-releases-verification-runs-are-filed-under-it.md) | a release's verification runs are filed under the release | feature | COMPLETED | 157 | 7 (0.3.0) |
| [CR-CRU-181](CR-CRU-181-the-client-says-what-really-happened-to-a-gate-decision.md) | the client says what really happened to a gate decision and a release | fix | COMPLETED | — | 8 (0.4.0) |
| [CR-CRU-184](CR-CRU-184-a-test-run-interrupted-before-its-runner-starts-leaves-nothing-behind.md) | a test run interrupted outside its runner leaves nothing behind | fix | COMPLETED | 181 | 8 (0.4.0) |
| [CR-CRU-185](CR-CRU-185-a-run-under-a-key-no-project-holds-is-refused.md) | a run under a key no project holds is refused, by every client | fix | COMPLETED | — | 8 (0.4.0) |
| [CR-CRU-186](CR-CRU-186-a-test-run-leaves-nothing-behind.md) | a test run leaves nothing behind | fix | COMPLETED | 184 | 8 (0.4.0) |
| [CR-CRU-188](CR-CRU-188-a-migration-proof-does-not-read-an-aged-live-store.md) | a gate measures the code, a red gate stops the merge, and the clients are lint-clean | fix | COMPLETED | — | 8 (0.4.0) |
| [CR-CRU-189](CR-CRU-189-every-subtest-is-counted-pass-or-fail.md) | every subtest is counted, pass or fail | fix | COMPLETED | — | 8 (0.4.0) |
| [CR-CRU-191](CR-CRU-191-the-clients-are-clean-under-pi-lens.md) | the clients are clean under pi-lens | fix | COMPLETED | — | 8 (0.4.0) |
| [CR-CRU-190](CR-CRU-190-the-0.4.0-follow-ups-list.md) | the 0.4.0 follow-ups list | fix | COMPLETED | 184 | 8 (0.4.0) |
| [CR-CRU-192](CR-CRU-192-a-projects-coverage-config-decides-what-is-measured.md) | a project's coverage config decides what is measured | fix | COMPLETED | — | 8 (0.4.0) |
| [CR-CRU-193](CR-CRU-193-a-runs-coverage-is-shown-file-by-file.md) | a run's coverage is shown file by file | feature | COMPLETED | 152 | 8 (0.4.0) |
| [CR-CRU-194](CR-CRU-194-a-bun-projects-own-runner-runs-a-targeted-test.md) | a bun project's own runner runs a targeted test, and no project is anyone's default | fix | COMPLETED | — | 8 (0.4.0) |
| [CR-CRU-195](CR-CRU-195-a-go-project-reports-to-the-board-through-its-own-client.md) | a Go project reports to the board through its own client | feature | COMPLETED | 152, 200 | 8 (0.4.0) |
| [CR-CRU-196](CR-CRU-196-a-go-project-declares-its-tiers-with-build-tags.md) | a Go project declares its tiers with build tags | feature | COMPLETED | 195 | 8 (0.4.0) |
| [CR-CRU-197](CR-CRU-197-the-python-client-runs-a-pytest-project.md) | the python client runs a pytest project | feature | COMPLETED | — | 8 (0.4.0) |
| [CR-CRU-198](CR-CRU-198-the-python-floor-is-3.14-and-the-scans-report-what-matters.md) | the python floor is 3.14, and the lint and secrets scans report what matters | maintenance | COMPLETED | — | 8 (0.4.0) |
| [CR-CRU-199](CR-CRU-199-a-lint-finding-reaches-the-board-as-a-marked-compile-record.md) | a lint finding reaches the board as a marked compile record, and shows as its own group | feature | COMPLETED | — | 13 (0.4.0) |
| [CR-CRU-253](CR-CRU-253-the-client-modules-type-check-clean-and-installer-tests-stay-off-the-shipped-ports.md) | the client modules type-check clean, and the installer tests stay off the shipped ports | maintenance | COMPLETED | — | 3 (0.4.0) |
| [CR-CRU-254](CR-CRU-254-each-stacks-lint-runs-through-its-client.md) | each stack's lint runs through its client, and the gate runs it after check | feature | COMPLETED | 199, 253 | 13 (0.4.0) |
| [CR-CRU-256](CR-CRU-256-a-filed-lint-run-is-named-in-its-envelopes-events.md) | a filed lint run is named in its envelope's events | fix | COMPLETED | 254 | 8 (0.4.0) |
| [CR-CRU-257](CR-CRU-257-the-doc-tests-read-the-changelog-section-being-written.md) | the doc tests read the changelog section being written | fix | COMPLETED | — | 8 (0.4.0) |
| [CR-CRU-259](CR-CRU-259-a-client-with-no-board-declared-refuses.md) | a client with no board declared refuses | fix | COMPLETED | — | 8 (0.4.0) |
| [CR-CRU-260](CR-CRU-260-the-client-suite-runs-from-its-own-install-and-owns-its-caches.md) | the client suite runs from its own install and owns its caches | fix | COMPLETED | 259 | 8 (0.4.0) |
| [CR-CRU-261](CR-CRU-261-the-suites-declare-their-tiers-by-directory.md) | the suites declare their tiers by directory | fix | COMPLETED | 260 | 8 (0.4.0) |
| [CR-CRU-262](CR-CRU-262-a-live-board-is-kept-for-feature-level-tests.md) | a live board is kept for feature-level tests | fix | COMPLETED | 261 | 8 (0.4.0) |
| [CR-CRU-263](CR-CRU-263-ci-runs-the-suites-hermetically-behind-a-tripwire.md) | CI runs the suites hermetically behind a tripwire | fix | COMPLETED | 262, 264 | 8 (0.4.0) |
| [CR-CRU-264](CR-CRU-264-a-bun-route-test-reaches-the-board-in-process.md) | a bun route test reaches the board in process | fix | COMPLETED | 262 | 8 (0.4.0) |
| [CR-CRU-265](CR-CRU-265-a-test-run-refuses-a-path-that-does-not-exist.md) | a test run refuses a path that does not exist | fix | COMPLETED | — | 8 (0.4.0) |
| [CR-CRU-255](CR-CRU-255-a-gate-whose-only-run-fails-answers-not-ok.md) | a gate whose only run fails answers not ok | fix | COMPLETED | — | 9 (0.5.0) |
| [CR-CRU-258](CR-CRU-258-a-gate-drive-never-stalls-on-the-tools-own-output.md) | a gate drive never stalls on the tool's own output | fix | COMPLETED | — | 9 (0.5.0) |
| [CR-CRU-266](CR-CRU-266-the-source-package-ships-only-what-builds-the-wheel.md) | the source package ships only what builds the wheel | maintenance | COMPLETED | — | 9 (0.5.0) |
| [CR-CRU-267](CR-CRU-267-a-rust-tier-verb-runs-the-tests-its-kind-names.md) | a rust tier verb runs the tests its kind names | maintenance | COMPLETED | — | 9 (0.5.0) |
| [CR-CRU-268](CR-CRU-268-a-maven-tier-verb-runs-the-tests-its-plugin-names.md) | a maven tier verb runs the tests its plugin names | maintenance | COMPLETED | 267 | 9 (0.5.0) |
| [CR-CRU-269](CR-CRU-269-an-arduino-tier-verb-runs-host-or-target-tests-by-its-tier.md) | an arduino tier verb runs host or target tests by its tier | maintenance | COMPLETED | 267 | 9 (0.5.0) |
| [CR-CRU-270](CR-CRU-270-a-run-can-be-hermetic-behind-a-tripwire.md) | a run can be hermetic, behind a tripwire | feature | COMPLETED | 267, 268, 269, 274 | 9 (0.5.0) |
| [CR-CRU-271](CR-CRU-271-the-testpypi-version-check-derives-the-version-it-checks.md) | the TestPyPI version check derives the version it checks | maintenance | COMPLETED | 266 | 9 (0.5.0) |
| [CR-CRU-272](CR-CRU-272-the-board-ui-and-clients-take-their-intervals-as-settings.md) | the board UI and the clients take their intervals as settings | maintenance | COMPLETED | — | 9 (0.5.0) |
| [CR-CRU-273](CR-CRU-273-time-ordered-reads-break-ties-by-insertion-order.md) | time-ordered reads break ties by insertion order | bugfix | COMPLETED | — | 9 (0.5.0) |
| [CR-CRU-274](CR-CRU-274-the-local-gate-checks-the-unit-tiers-as-ci-does.md) | the local gate checks the unit tiers as CI does | maintenance | COMPLETED | — | 9 (0.5.0) |
| [CR-CRU-275](CR-CRU-275-a-multi-track-projects-waves-always-show-their-track.md) | a multi-track project's waves always show their track | feature | COMPLETED | — | 9 (0.5.0) |
| [CR-CRU-200](CR-CRU-200-an-open-run-takes-its-test-stream-and-shows-it-live.md) | an open run takes its test stream and shows it live | feature | COMPLETED | 152, 206 | 8 (0.4.0) |
| [CR-CRU-201](CR-CRU-201-a-bun-project-streams-its-tests-declared-in-one-table.md) | a bun project streams its tests, declared in one table per script | feature | COMPLETED | 200 | 8 (0.4.0) |
| [CR-CRU-202](CR-CRU-202-a-rust-run-streams-its-tests-through-nextest.md) | a rust run streams its tests through nextest | feature | COMPLETED | 200 | 8 (0.4.0) |
| [CR-CRU-203](CR-CRU-203-the-arduino-runner-streams-and-maven-shows-its-console-live.md) | the arduino runner streams its tests, and maven shows its console live | feature | COMPLETED | 200 | 8 (0.4.0) |
| [CR-CRU-187](CR-CRU-187-a-release-drafts-its-notes-from-the-board.md) | a release drafts its notes from the board | feature | COMPLETED | — | 8 (0.4.0) |
| [CR-CRU-182](CR-CRU-182-a-phone-tap-on-a-history-cycle-line-opens-its-runs.md) | a phone tap on a history cycle line opens its runs, not `→ Runs` | fix | COMPLETED | — | 8 (0.4.0) |
| [CR-CRU-183](CR-CRU-183-finish-refuses-a-release-with-no-notes.md) | `finish` refuses a release with no notes, and its report skips voided CRs | fix | COMPLETED | — | 8 (0.4.0) |
| [CR-CRU-151](CR-CRU-151-a-run-says-which-stack-produced-it.md) | a run says which stack produced it, and the board keeps it | fix | COMPLETED | 112 | 8 (0.4.0) |
| [CR-CRU-153](CR-CRU-153-the-arduino-stacks-compile-errors-are-decoded.md) | the arduino stack's compile errors are decoded | feature | COMPLETED | — | 8 (0.4.0) |
| [CR-CRU-152](CR-CRU-152-each-stacks-reports-are-decoded-on-the-server.md) | each stack's reports are decoded on the server | feature | COMPLETED | 151, 205 | 8 (0.4.0) |
| [CR-CRU-205](CR-CRU-205-a-waiting-client-is-recognised-by-its-system-call.md) | a waiting client is recognised by its system call, not a kernel function name | fix | COMPLETED | — | 8 (0.4.0) |
| [CR-CRU-207](CR-CRU-207-an-ingest-is-bounded.md) | an ingest is bounded: its body size and the output a run keeps | feature | COMPLETED | 152 | 8 (0.4.0) |
| [CR-CRU-208](CR-CRU-208-a-runner-that-failed-is-never-filed-as-green.md) | a runner that failed is never filed as green | fix | COMPLETED | — | 8 (0.4.0) |
| [CR-CRU-210](CR-CRU-210-a-scoped-re-run-after-a-red-gate-closes-the-cr-suite-by-suite.md) | a scoped re-run after a red gate closes the CR, suite by suite | fix | COMPLETED | — | 8 (0.4.0) |
| [CR-CRU-213](CR-CRU-213-a-milestone-is-never-drawn-as-a-run.md) | a milestone is never drawn as a run | fix | COMPLETED | — | 8 (0.4.0) |
| [CR-CRU-214](CR-CRU-214-no-test-writes-to-the-live-board.md) | no test writes to the live board | fix | COMPLETED | — | 8 (0.4.0) |
| [CR-CRU-211](CR-CRU-211-an-arduino-agent-runs-only-its-own-native-tests.md) | an arduino agent runs only its own native tests | feature | COMPLETED | — | 8 (0.4.0) |
| [CR-CRU-212](CR-CRU-212-every-clients-regression-runs-the-whole-suite-without-coverage-unless-asked.md) | every client's regression runs the whole suite without coverage unless asked | feature | COMPLETED | — | 8 (0.4.0) |
| [CR-CRU-204](CR-CRU-204-the-bun-and-python-clients-send-their-reports.md) | the bun and python clients send their runners' reports and parse nothing | feature | COMPLETED | 152, 207, 208 | 8 (0.4.0) |
| [CR-CRU-206](CR-CRU-206-the-maven-rust-and-arduino-clients-send-their-reports.md) | the maven, rust and arduino clients send their runners' reports and parse nothing | feature | COMPLETED | 204, 208 | 8 (0.4.0) |
| [CR-CRU-209](CR-CRU-209-repeated-runs-on-the-active-cycle-fold-into-one-chip.md) | repeated runs on the active cycle fold into one chip | fix | COMPLETED | — | 9 (0.5.0) |
| [CR-CRU-241](CR-CRU-241-pytest-path-lives-once-in-the-run-module.md) | the python client's pytest path lives once in the shared run module | maintenance | COMPLETED | 196 | 9 (0.5.0) |
| [CR-CRU-242](CR-CRU-242-an-eda-project-runs-a-pytest-tier-and-files-it.md) | an EDA project runs a pytest tier and files it | feature | COMPLETED | 241 | 9 (0.5.0) |
| [CR-CRU-243](CR-CRU-243-the-fleet-installs-declares-and-counts-the-eda-client.md) | the fleet installs, declares and counts the eda client | feature | COMPLETED | 242 | 9 (0.5.0) |
| [CR-CRU-244](CR-CRU-244-an-eda-gate-script-reports-each-check-through-crucible-gate.md) | the crucible-gate package ships with the fleet | feature | COMPLETED | 243 | 9 (0.5.0) |
| [CR-CRU-276](CR-CRU-276-the-eda-client-runs-declared-gate-scripts.md) | the eda client runs declared gate scripts | feature | COMPLETED | 244 | 9 (0.5.0) |
| [CR-CRU-245](CR-CRU-245-an-eda-projects-skidl-erc-is-its-check.md) | an EDA project's SKiDL ERC is its check, and a failing ERC reaches the board | feature | COMPLETED | 243 | 9 (0.5.0) |
| [CR-CRU-246](CR-CRU-246-an-eda-perfboard-layout-is-captured-once-and-gated-from-its-results.md) | an EDA project's Perfboard Studio layout is captured once into committed results | feature | COMPLETED | 276 | 9 (0.5.0) |
| [CR-CRU-277](CR-CRU-277-an-eda-perfboard-layout-is-gated-from-its-committed-results.md) | an EDA project's Perfboard Studio layout is gated from its committed results | feature | COMPLETED | 246 | 9 (0.5.0) |
| [CR-CRU-278](CR-CRU-278-an-eda-project-declares-its-capabilities-and-each-tools-settings.md) | an EDA project declares its capabilities and each tool's settings | feature | COMPLETED | 245, 277 | 9 (0.5.0) |
| [CR-CRU-248](CR-CRU-248-an-eda-projects-kicad-drc-runs-through-drc.md) | an EDA project's KiCad DRC and ERC run through drc and reach the board | feature | COMPLETED | 245, 278 | 9 (0.5.0) |
| [CR-CRU-279](CR-CRU-279-an-eda-tools-declared-environment-survives-hermetic-runs.md) | an EDA tool's runs get the environment its tool table declares | feature | COMPLETED | 278, 248 | 9 (0.5.0) |
| [CR-CRU-280](CR-CRU-280-a-perfboard-layout-is-checked-against-its-current-netlist.md) | a Perfboard layout is checked against its current netlist | feature | COMPLETED | 278, 279 | 9 (0.5.0) |
| [CR-CRU-281](CR-CRU-281-an-eda-capture-and-run-record-their-tool-versions.md) | an EDA capture and run record their tool versions | feature | COMPLETED | 278, 280 | 9 (0.5.0) |
| [CR-CRU-283](CR-CRU-283-a-perfboard-capture-compares-the-components-a-netlist-names.md) | a Perfboard capture compares the components a netlist names, and a stale gate wheel is named as such | feature | COMPLETED | 280, 281 | 9 (0.5.0) |
| [CR-CRU-247](CR-CRU-247-every-fleet-census-names-every-client.md) | every fleet census names every client, or says why it does not | maintenance | COMPLETED | 243, 244, 245, 248 | 9 (0.5.0) |
| [CR-CRU-282](CR-CRU-282-a-second-cr-is-refused-while-one-is-open-on-its-track.md) | a second CR is refused while one is open on its lane | feature | COMPLETED | — | 9 (0.5.0) |
| [CR-CRU-249](CR-CRU-249-an-eda-projects-ngspice-decks-run-as-integration-entries-against-declared-bounds.md) | an EDA project's ngspice decks run as integration entries against declared bounds | feature | COMPLETED | 278, 279, 248 | 9 (0.5.0) |
| [CR-CRU-284](CR-CRU-284-a-wave-box-draws-as-many-crs-as-it-has-room-for.md) | a wave box draws as many CRs as it has room for, in every lane | patch | COMPLETED | 085, 096 | 9 (0.5.0) |
| [CR-CRU-285](CR-CRU-285-the-go-clients-coverage-help-says-coverage-is-opt-in.md) | the go client's coverage help says coverage is opt-in, like every other client's | fix | COMPLETED | 247 | 9 (0.5.0) |
| [CR-CRU-286](CR-CRU-286-the-go-and-eda-clients-project-meta-help-says-the-map-is-openly-readable.md) | the go and eda clients' project-meta help says the map is openly readable | fix | COMPLETED | 247 | 9 (0.5.0) |
| [CR-CRU-287](CR-CRU-287-the-behaviour-the-deleted-fleet-censuses-described-is-proven-by-running-it.md) | the behaviour the deleted fleet censuses described is proven by running it | test + fix | COMPLETED | 247, 286 | 9 (0.5.0) |
| [CR-CRU-288](CR-CRU-288-the-plan-guard-and-next-agree-on-a-crs-lane.md) | the plan guard and `next` agree on a CR's lane | feature | COMPLETED | 282 | 9 (0.5.0) |
| [CR-CRU-289](CR-CRU-289-a-gate-refused-before-its-suites-ran-records-what-refused-it.md) | a gate refused before its suites ran records nothing | fix | COMPLETED | — | 9 (0.5.0) |
| [CR-CRU-290](CR-CRU-290-every-ui-suite-waits-for-the-boards-reads-before-it-asserts.md) | every UI suite waits for the board's reads before it asserts | fix | COMPLETED | 285 | 9 (0.5.0) |
| [CR-CRU-291](CR-CRU-291-an-eda-run-leaves-no-agent-row-it-created.md) | an eda run leaves no agent row it created | fix | COMPLETED | 287 | 9 (0.5.0) |
| [CR-CRU-292](CR-CRU-292-a-pre-merge-gate-can-be-scoped-to-the-suites-a-change-affects.md) | a pre-merge gate can be scoped to the suites a change affects | feature | COMPLETED | — | 9 (0.5.0) |
| [CR-CRU-293](CR-CRU-293-a-scoped-gate-narrows-by-the-stacks-own-dependency-graph.md) | a scoped gate narrows by the stack's own dependency graph | feature | COMPLETED | 292 | 9 (0.5.0) |
| [CR-CRU-294](CR-CRU-294-an-orchestrator-stays-registered-and-closes-its-own-cr.md) | an orchestrator stays registered and closes its own CR | fix | COMPLETED | — | 9 (0.5.0) |
| [CR-CRU-295](CR-CRU-295-every-verb-of-every-client-answers-in-an-envelope.md) | every verb of every client answers in an envelope | patch | COMPLETED | 030, 064 | 9 (0.5.0) |
| [CR-CRU-296](CR-CRU-296-a-scoped-gate-says-why-it-ran-in-full-and-which-tiers-it-ran.md) | a scoped gate says why it ran in full and which tiers it ran | patch | COMPLETED | 292, 111 | 9 (0.5.0) |
| [CR-CRU-297](CR-CRU-297-each-clients-gate-help-names-the-stages-it-runs.md) | each client's gate help names the stages it runs | patch | COMPLETED | 274, 292 | 9 (0.5.0) |
| [CR-CRU-298](CR-CRU-298-every-clients-regression-and-gate-keep-a-full-log.md) | every client's regression and gate keep a full log | patch | COMPLETED | — | 10 (1.0.0) |
| [CR-CRU-299](CR-CRU-299-a-python-tier-verb-runs-the-suite-its-targets-entry-declares.md) | a python tier verb runs the suite its [targets] entry declares | patch | COMPLETED | — | 10 (1.0.0) |
| [CR-CRU-300](CR-CRU-300-the-declaration-schema-names-buns-stream-codec.md) | the declaration schema names bun's stream codec | patch | COMPLETED | — | 10 (1.0.0) |
| [CR-CRU-301](CR-CRU-301-a-shipped-releases-burndown-shows-how-it-shipped.md) | a shipped release's burndown shows how it shipped, not a forecast | patch | COMPLETED | — | 10 (1.0.0) |
| [CR-CRU-302](CR-CRU-302-the-velocity-day-view-draws-the-last-seven-days.md) | the velocity day view draws the last seven days | patch | COMPLETED | — | 10 (1.0.0) |
| [CR-CRU-303](CR-CRU-303-a-client-says-what-a-change-would-select-without-running-it.md) | a client says what a change would select, without running it | feature | COMPLETED | 292, 293, 296 | 11 (1.0.0) |
| [CR-CRU-304](CR-CRU-304-gate-run-takes-the-branch-a-gate-measures-against.md) | gate-run takes the branch a gate measures against | patch | SUPERSEDED (CR-CRU-310) | — | 11 (1.0.0) |
| [CR-CRU-305](CR-CRU-305-a-release-shows-started-once-its-branch-is-cut.md) | a release shows started once its branch is cut | feature | COMPLETED | — | 11 (1.0.0) |
| [CR-CRU-306](CR-CRU-306-a-run-refused-for-carrying-no-cycle-is-documented.md) | a run refused for carrying no cycle is documented | patch | COMPLETED | — | 11 (1.0.0) |
| [CR-CRU-307](CR-CRU-307-a-usage-refusal-answers-in-the-format-asked-for.md) | a usage refusal answers in the format asked for | patch | COMPLETED | 295 | 11 (1.0.0) |
| [CR-CRU-308](CR-CRU-308-the-shared-client-module-is-back-under-its-size-ceiling.md) | the shared client module is back under its size ceiling | refactor | COMPLETED | — | 11 (1.0.0) |
| [CR-CRU-309](CR-CRU-309-a-shipped-crs-lost-landing-can-be-recorded-from-its-merge.md) | a shipped CR's lost landing can be recorded from its merge | patch | COMPLETED | — | 11 (1.0.0) |
| [CR-CRU-310](CR-CRU-310-a-release-gate-reviews-the-whole-release-against-the-last-one.md) | a release gate reviews the whole release against the last one | feature | COMPLETED | 305, 308 | 11 (1.0.0) |
| [CR-CRU-311](CR-CRU-311-the-release-gate-runs-the-releases-own-verification-and-checks.md) | the release gate runs the release's own verification and checks | feature | COMPLETED | 310 | 11 (1.0.0) |
| [CR-CRU-312](CR-CRU-312-the-board-records-a-release-gate-and-shows-its-stages.md) | the board records a release gate and shows its stages | feature | COMPLETED | 310, 305 | 11 (1.0.0) |
| [CR-CRU-313](CR-CRU-313-the-release-driver-runs-the-release-gate.md) | the release driver runs the release gate | patch | COMPLETED | 310, 311, 312 | 11 (1.0.0) |
| [CR-CRU-314](CR-CRU-314-a-provenance-repair-that-matches-no-release-is-refused.md) | a provenance repair that matches no release is refused | patch | COMPLETED | — | 10 (1.0.0) |
| [CR-CRU-315](CR-CRU-315-the-board-derives-a-releases-crs.md) | the board derives a release's CRs; the ship call carries only what it cannot know | minor | COMPLETED | — | 10 (1.0.0) |
| [CR-CRU-316](CR-CRU-316-a-stray-release-record-can-be-removed-through-the-client.md) | a stray release record can be removed through the client | patch | COMPLETED | — | 10 (1.0.0) |
| [CR-CRU-317](CR-CRU-317-a-cr-closes-on-its-passing-scoped-gate.md) | a CR closes on its passing scoped gate | patch | COMPLETED | — | 11 (1.0.0) |
| [CR-CRU-318](CR-CRU-318-a-run-names-the-tier-of-the-tests-it-ran.md) | a run names the tier of the tests it ran | patch | VOID | — | 11 (1.0.0) |
| [CR-CRU-319](CR-CRU-319-a-python-whole-suite-run-imports-only-the-projects-own-tests.md) | a python whole-suite run imports only the project's own tests | patch | COMPLETED | — | 11 (1.0.0) |
| [CR-CRU-320](CR-CRU-320-cr-close-loose-ends-a-dead-branch-and-a-branch-name-repost.md) | cr-close's loose ends: a dead branch and a branch-name repost | patch | PENDING | — | 11 (1.0.0) |
