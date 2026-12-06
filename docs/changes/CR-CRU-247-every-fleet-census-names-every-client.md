# CR-CRU-247 — every fleet census names every client, or says why it does not

**Status:** COMPLETED (shipped 2026-12-01 on develop) · NARROWED by the user's rulings, 2026-12-01 (gap analysis `test-reports/work/cr247-gap-report.md`, read-only on `develop` @ `1e6ae8a9`)
**Type:** maintenance
**Priority:** low. It is the wave's test hygiene, sequenced last.
**Depends on:** CR-CRU-243, CR-CRU-244, CR-CRU-245, CR-CRU-248 (CR-CRU-249 dropped 2026-12-01 by the user: it was
never a real dependency — it appears nowhere in this spec but the Depends-on line, and `eda-sim` adds no CLIENT to
`manifest.CLIENT_STACKS`, which is what these lists are about. CR-CRU-249 is DEFERRED.)
**Labels:** tests, census
**Phase:** design
**Design reference:** CR-CRU-195 §S6 (the fleet carries a new client)

## Context

Some of the test suite's closed lists of clients name only the five clients that predate Go: bun,
python, mvn, rust and arduino. Neither go nor eda joined them. Whether each list leaves those two out on
purpose is recorded nowhere. Such a list silently stops checking a contract for every newer client.

## Scope

- **Each list is judged on its own.** Either it names every client in `manifest.CLIENT_STACKS`, or it
  carries a one-line comment stating why a named client is out. For example, a list of clients with
  inline JUnit reports leaves out the streamed ones.
- **A guard keeps it that way.**

### §S1 — the lists

**Python tests:**

- `test_gated_run_bracket_lives_once_and_refused_runs_post_nothing.py`
- `test_the_run_pipeline_lives_in_its_own_shared_module.py` (`CLIENT_FILES`)
- `test_the_console_tee_lives_once_in_the_shared_module.py`
- `test_every_clients_help_says_regression_coverage_is_opt_in.py`
- `test_plan_file_names_the_release_it_plans.py`
- `test_next_lane_carries_release_and_wave.py`
- `test_gate_names_the_release_it_gates.py`
- `test_cr054_axi_context_lift.py`
- `test_cr054_http_core_lift.py`
- `test_cr054_verb_surface_lift.py`
- `test_cr054_fleet_inventory.py`
- `test_cr054_drift_guard.py`
- `test_client_tier_stamping.py`
- `test_a_relative_project_dir_resolves_absolute.py`
- `test_status_speaks_json_to_programs.py`
- `test_every_verb_that_runs_a_test_runner_is_classified.py` (`DECLARED_TIER_CLIENTS`)
- `test_client_tier_run_envelope.py` (its inline five-client check)
- `test_client_limits_resolve_from_configuration.py` (its five-client site)

**TypeScript tests:**

- `project-namespace-tripwire.test.ts` (`CLIENTS`)
- `release-backfill.test.ts` (`STACK_CLIENTS`)
- `release-reporting.test.ts`
- `clients-never-self-register-a-project.test.ts`
- `milestone-vocabulary-has-one-source.test.ts` (`READING_SITES`)
- `junit-reading-is-one-rule-for-every-stack.test.ts` (`EVERY_STACK`)
- `failure-message-attribute-is-stored-trimmed.test.ts` (`EVERY_STACK`)
- `a-streamed-run-equals-its-junit-record.test.ts` (its fixture dirs)

Each list either gains go and eda, or gains an exclusion comment of the form
`# not <stack>: <reason>` / `// not <stack>: <reason>` for each client it leaves out.

### §S2 — no guard: one shared table (user ruling R1, 2026-12-01)

The original §S2 proposed a python test that READS each list from source and fails when a stack is neither listed nor
excused by a comment. **That is refused.** It is a test whose subject is other tests' source, which the user ruled
out on 2026-11-18 ("no tests that test the tests") and again on 2026-11-22 (a test's subject is production code that
runs); CR-CRU-267, 268, 272 and 274 deleted exactly this class of test under those rulings.

Instead the lists in scope are BUILT from one shared table derived from `CLIENT_STACKS`, each list being that table
minus a stated exemption. A new client then joins every list by construction, so there is nothing to police: the
drift this CR exists to stop becomes impossible to express rather than detected after the fact.

### §S3 — what is IN scope (user ruling R8, 2026-12-01: narrow it)

The original §S1 listed 26 entries. The gap analysis found that of those, **6 no longer exist**
(`test_cr054_drift_guard.py`, `test_cr054_fleet_inventory.py`,
`test_every_verb_that_runs_a_test_runner_is_classified.py`, `project-namespace-tripwire.test.ts`, and the run
pipeline's `CLIENT_FILES` and `READING_SITES`), **1 never held a client list** (the console-tee test), and **3 are
already correct** (they read the clients from the directory, or already name go and eda). The §S1 list above is kept
as the historical record; THIS section is the scope.

**In scope — lists with real behaviour behind them:**

- `test_a_relative_project_dir_resolves_absolute.py`
- the `next` list
- the `gate-run` / `gate-report` lists
- `test_plan_file_names_the_release_it_plans.py`'s help check
- **`tests/client/cr054_fleet_inventory_helpers.py:12-18`** — the five-client `CLIENT_FILES` dict the original CR
  MISSED, imported by **11** test modules. Five of them loop every client over `gate-run`, `gate-respond`,
  `project-meta`, `runs` and `run`, all of which go and eda have (user ruling R6: in scope).

**Out of scope, by ruling:**

- **The source-reading tests are DELETED, not widened** (user ruling R2): the gated-run bracket check,
  `clients-never-self-register-a-project.test.ts`, the source-scanning parts of the `plan-file` and `status` tests,
  and the three more the gap report names in its §1b. They are the same class CR-267/268/272/274 removed.
- **Label-only lists keep a comment and nothing more** (R5): the two JUnit `EVERY_STACK` lists and the two release
  `STACK_CLIENTS` lists have no behaviour behind the label.
- **The CR-054 lift tests keep a comment** (R3): go and eda never had the per-client copies those tests lift from,
  so their omission is correct and only needs stating.
- **go's coverage-help gap is CR-CRU-285** (R7), filed 2026-12-01. Adding go to
  `test_every_clients_help_says_regression_coverage_is_opt_in.py` fails until that ships, because
  `clients/go-crucible.py:1698-1705` never states the shared opt-in sentence from `_crucible_axi.py:1419-1421`. This
  CR changes no client, so that list waits for CR-285.

## Acceptance criteria

- [ ] **AC1 — one shared table.** A single table derived from `CLIENT_STACKS` is the source for every list in §S3.
      No list in scope restates the client names literally.
- [ ] **AC2 — a new client joins by construction.** Adding a stack to `CLIENT_STACKS` adds it to every in-scope list
      with no edit to those lists; proven by a test that adds a synthetic stack to the table and sees it appear.
- [ ] **AC3 — an exemption is stated, not implied.** A list that leaves a client out does so through the table's own
      exemption mechanism, carrying the reason; a list cannot silently omit a client.
- [ ] **AC4 — the missed list is covered.** `cr054_fleet_inventory_helpers.py`'s `CLIENT_FILES` is built from the
      table, and the 11 importing modules still pass.
- [ ] **AC5 — the widened lists run their contract.** Every in-scope list now exercises go and eda, and the contract
      it checks holds for them. A failure here is a real client gap and is filed as its own CR, never excluded
      silently.
- [ ] **AC6 — the source-reading tests are gone.** The tests named out-of-scope-by-R2 above are DELETED, and no test
      added by this CR reads another test's source.
- [ ] **AC7 — the out-of-scope lists carry their comment.** The label-only and CR-054 lift lists state why a client
      is absent, in one line each.
- [ ] **AC8 — the suites hold.** The full python client suite and the bun suite pass.
- [ ] **AC9 — no CR id.** Nothing this CR adds carries a CR id literal.

## Decided in implementation

Records of what the implementation does where the criteria were silent, and the one contradiction the user ruled
to accept. No new requirement, no behaviour change. Line references are at `398cd202`.

- **An accepted contradiction (user ruling, 2026-12-01).** The fleet table also feeds SOURCE-SCANNING tests this CR
  never inventoried, so it widened them to go and eda. That runs against ruling R2's "deleted, not widened". The
  user ruled to ACCEPT and RECORD this, not to widen this CR. The affected scans are:
  - `test_plan_file_declares_each_cycle_kind.py:307-320` (`test_every_client_reaches_that_one_registrar_from_its_plan_file`)
    and `:363` (`_all_declared_flag_sites`);
  - `test_cycle_add_targets_the_plan_it_means.py:564` (`_cycle_add_parser_names`), `:581` (`_add_argument_flags`)
    and `:600-640` (`OneSharedRegistrarDeclaresBothFlagsTest`);
  - their readers in `plan_file_names_the_release_it_plans_helpers.py:153-227` (`_plan_file_parser_names` through
    `_shared_functions_declaring`);
  - `Ac7ProjectMetaHelpTest` (`test_project_meta_reads_and_writes_the_map.py`).

  Deleting `Ac7ProjectMetaHelpTest` would delete the `project-meta` exemption with it, so CR-CRU-286 would need a
  printed-help test instead. These are left for a later CR.
- The table lives in the TEST tree (`tests/client/fleet_client_table.py`), not in production.
- Script paths come from the test install via `manifest.build_manifest`, the installer's own mapping.
- `project_dir_variable` is `<STACK>_CRUCIBLE_PROJECT_DIR`. The one override is python's (`PY_CRUCIBLE_PROJECT_DIR`).
- An exemption with a blank reason, or one naming a stack outside `CLIENT_STACKS`, raises `ValueError` naming that
  stack.
- Lists keep `CLIENT_STACKS` order.
- Three fleet-parity fixtures decode through the shared toon codec (`live_run_harness.load_toon()`), not through a
  client's private `_toon()`, which not every client defines. They are the abort, `cycle-add` fix and `cycle-skip`
  fixtures.
- Client counts come from `len(CLIENT_STACKS)`, never from a literal.
- **Nothing flags an exemption that has gone stale.** When a client's gap is fixed, its exemption stays until someone
  removes it by hand. CR-CRU-286's AC must remove the `project-meta` exemption of go and eda.
- CR-CRU-287 is filed for the behavioural gaps the mandated deletions leave.

## Estimated size

2 points narrowed (3 if `cr054_fleet_inventory_helpers.py` proves to need more than a table swap). The gap analysis
prices the original, unnarrowed CR at 5, not the 3 first estimated.

## Note — an invariant nothing enforces

The gap analysis looked for the shared-module size guard several specs cite (`SHARED_MODULE_LINE_BUDGETS`,
`CORE_LINE_LIMIT`, including CR-CRU-249's AC8) and found it in NO code or test — only in `docs/changes/` and git
logs. Measured 2026-12-01: `clients/_crucible_axi.py` is **9,184 lines, above CR-CRU-261's 9,120 ceiling**. So specs
have been citing a budget that is both unenforced and already exceeded. Out of scope here; recorded so it is not lost.

## Risk

- **A widened list may expose a real gap** in go or eda. Such a gap is a new CR, filed on the board. It is
  never excluded silently.

## Non-goals

- Changing any client.
- Lists that already name all clients, or that are derived by glob.

## Close-out (2026-12-01)

Plan 294, four cycles. Filed as the wave's test hygiene, "sequenced last"; it turned out to be the CR that found the
most.

- **What the gap analysis changed.** The original §S1 inventory was badly stale: of 26 entries, 6 no longer existed,
  1 never held a client list, and 3 were already correct — while the BIGGEST five-client list,
  `tests/client/cr054_fleet_inventory_helpers.py`'s `CLIENT_FILES`, was missed entirely. The original §S2 guard — a
  test reading other tests' source — was refused under the user's 2026-11-18 and 2026-11-22 rulings and replaced by
  one shared table, so the drift became unrepresentable instead of policed. The user narrowed the CR to the lists
  with real behaviour behind them (R8) and priced it at 2 points against the original 3 (gap analysis priced the
  unnarrowed form at 5).
- **Cycle 1108 (AC1-AC5):** RED `38ee60c5` (9 tests + 11 modules rewired); GREEN `05809b2e`
  (`tests/client/fleet_client_table.py`). Three orchestrator rulings mid-cycle: the run-order failure was fixed in
  the TEST, not by making the table reuse a stale module copy; the three `len(CLIENTS) == 5` fixtures count
  `CLIENT_STACKS` and run on go and eda; and the 34 `_toon` failures were a FIXTURE defect, not a client gap — the
  agent proved both clients' contracts hold by help and live probe, so an exemption claiming a gap would have been
  false. They decode through the shared codec instead.
- **Cycle 1109 (AC6-AC9), GREEN-ONLY by user ruling:** a RED phase for a deletion could only be a source-scanning
  guard, which the same rulings forbid; the suite staying green is the proof. `398cd202` removed 766 lines — two
  whole files (one `.test.ts` whose 20 tests were all regex sweeps) and four scan classes — and stated why go and eda
  are absent from the label-only and lift lists. The `cmd_status` exemption died with the scan it served.
- **Cycle 1110, VERIFY:** PASS, no blockers. It verified AC2 independently rather than trusting the suite: patching
  `CLIENT_STACKS` before any module loaded, it found 33 module-level client collections, and a synthetic stack grew
  all 33 while removing one shrank all 33. It also judged all seven deletions itself and reconciled both suites'
  arithmetic exactly.
- **Cycle 1111, FIX (orchestrator-scoped):** three test names that said "five" while asserting seven, this spec's
  wrong importer count (24 → 11; the 24 counted `__pycache__`), a stale docstring, the uncommented coverage-help
  list, and these records (`688c1c03`, `35e08e6f`, `639e7c9e`, `e081ec3d`, `396233c6`).
- **Pre-merge gate (cycle 1111):** 16,038 passed, 0 failed, 5 suites, in 27m42s.
- **What this CR uncovered, each filed rather than silently excluded** (the Risk section's own rule):
  - **CR-CRU-285** — go's `regression --coverage` help never states that coverage is opt-in.
  - **CR-CRU-286** — go AND eda omit the sentence warning that the metadata map is openly readable: a safety gap.
  - **CR-CRU-287** — the four contracts whose only fleet-wide claim was a deleted scan.
  - eda's `regression` has no `--coverage` switch at all, which partly answers CR-285's open question.
  - `SHARED_MODULE_LINE_BUDGETS` / `CORE_LINE_LIMIT` are cited by several specs but exist in NO code or test, and
    `clients/_crucible_axi.py` measures 9,184 lines against CR-CRU-261's 9,120 ceiling. Recorded, unfiled.
