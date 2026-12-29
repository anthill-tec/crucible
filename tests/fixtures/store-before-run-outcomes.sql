-- A store as the build before an agent's row kept its last run's outcome wrote it: its schema and a few real rows.
-- Generated once through that build's own Store and dumped, its schema comments left out; never edited by hand.
PRAGMA user_version = 35;
PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE agent_sessions (
      id TEXT PRIMARY KEY,
      project_key TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      role TEXT NOT NULL,
      actor TEXT,
      harness TEXT,
      provider TEXT,
      model TEXT,
      effort TEXT,
      billing TEXT,
      cap_cost_usd REAL,
      cap_tokens INTEGER,
      started_at INTEGER NOT NULL,
      cycle_id INTEGER,
      cr TEXT,
      plan_id INTEGER,
      ended_at INTEGER,
      end_state TEXT,
      verdict TEXT,
      acs_met INTEGER,
      tokens_input INTEGER,
      tokens_output INTEGER,
      tokens_cache_read INTEGER,
      tokens_cache_creation INTEGER,
      tokens_thinking INTEGER,
      context_tokens INTEGER,
      cost_usd REAL,
      latest_state TEXT,
      latest_message TEXT,
      latest_state_at INTEGER,
      last_seen INTEGER,
      dispatched_by TEXT,
      provider_plan TEXT,
      spend_moved_at INTEGER
    );
CREATE TABLE agents (
        project_key TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        status TEXT NOT NULL,
        message TEXT NOT NULL,
        identity TEXT NOT NULL,
        first_seen INTEGER NOT NULL,
        last_seen INTEGER NOT NULL,
        role TEXT,
        bound_cycle_id INTEGER,
        PRIMARY KEY (project_key, agent_id)
      );
INSERT INTO "agents" VALUES('a9ed0035-0000-4000-8000-00000a9ed035','orchestrator-1','online','','{}',1798531200000,1798531200000,'ORCHESTRATOR',NULL);
INSERT INTO "agents" VALUES('a9ed0035-0000-4000-8000-00000a9ed035','aged-green','online','3 ✓ 1 ✗ · ingested','{}',1798531200000,1798531260000,'GREEN',1);
INSERT INTO "agents" VALUES('a9ed0035-0000-4000-8000-00000a9ed035','aged-said','online','reading the spec','{}',1798531200000,1798531320000,'GREEN',1);
CREATE TABLE events (
        id TEXT PRIMARY KEY,
        project_key TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        tier TEXT NOT NULL,
        stack TEXT,
        codec TEXT,
        timestamp INTEGER NOT NULL,
        name TEXT,
        total INTEGER,
        passed INTEGER,
        failed INTEGER,
        pending INTEGER,
        duration_ms INTEGER,
        tree TEXT,
        coverage TEXT,
        compile TEXT,
        context TEXT,
        action TEXT,
        first_seen INTEGER,
        payload TEXT,
        role TEXT,
        role_inferred INTEGER,
        started_at INTEGER,
        runtime_ms INTEGER,
        status TEXT,
        retired_at INTEGER,
        cycle_id INTEGER,
        release TEXT,
        framework TEXT
      );
INSERT INTO "events" VALUES('evt-1798531200000-1','a9ed0035-0000-4000-8000-00000a9ed035','orchestrator-1','lifecycle','unit',NULL,NULL,1798531200000,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'registered',NULL,NULL,'ORCHESTRATOR',0,NULL,NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO "events" VALUES('evt-1798531200000-2','a9ed0035-0000-4000-8000-00000a9ed035','aged-green','lifecycle','unit',NULL,NULL,1798531200000,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'registered',NULL,NULL,'GREEN',0,NULL,NULL,NULL,NULL,1,NULL,NULL);
INSERT INTO "events" VALUES('evt-1798531200000-3','a9ed0035-0000-4000-8000-00000a9ed035','aged-said','lifecycle','unit',NULL,NULL,1798531200000,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'registered',NULL,NULL,'GREEN',0,NULL,NULL,NULL,NULL,1,NULL,NULL);
INSERT INTO "events" VALUES('evt-1798531260000-4','a9ed0035-0000-4000-8000-00000a9ed035','aged-green','test','unit',NULL,'parsed',1798531260000,NULL,4,3,1,0,4,NULL,NULL,NULL,'{"cycleId":1}',NULL,NULL,NULL,'GREEN',0,NULL,NULL,NULL,NULL,1,NULL,NULL);
INSERT INTO "events" VALUES('evt-1798531260000-5','a9ed0035-0000-4000-8000-00000a9ed035','aged-said','test','unit',NULL,'parsed',1798531260000,NULL,2,2,0,0,2,NULL,NULL,NULL,'{"cycleId":1}',NULL,NULL,NULL,'GREEN',0,NULL,NULL,NULL,NULL,1,NULL,NULL);
CREATE TABLE gate_decisions (
      id TEXT PRIMARY KEY,
      project_key TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      step TEXT,
      action TEXT NOT NULL,
      findings TEXT,
      added_finding TEXT,
      instructions TEXT,
      reason TEXT,
      timestamp INTEGER NOT NULL,
      context TEXT,
      role TEXT,
      cycle_id INTEGER
    );
CREATE TABLE gates (
      id TEXT PRIMARY KEY,
      project_key TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      tier TEXT NOT NULL,
      codec TEXT,
      timestamp INTEGER NOT NULL,
      version TEXT,
      payload TEXT,
      context TEXT,
      role TEXT,
      role_inferred INTEGER,
      retired_at INTEGER,
      cycle_id INTEGER
    );
CREATE TABLE milestones (
      id TEXT PRIMARY KEY,
      project_key TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      tier TEXT NOT NULL,
      codec TEXT,
      timestamp INTEGER NOT NULL,
      type TEXT,
      label TEXT,
      target_at INTEGER,
      delivered_at INTEGER,
      payload TEXT,
      context TEXT,
      role TEXT,
      role_inferred INTEGER,
      retired_at INTEGER,
      cycle_id INTEGER
    );
CREATE TABLE orchestrator_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_key TEXT NOT NULL,
      type TEXT NOT NULL,
      reporter TEXT NOT NULL,
      text TEXT NOT NULL,
      at INTEGER NOT NULL,
      cycle_id INTEGER,
      cr TEXT
    );
CREATE TABLE plan_cycles (
        project_key TEXT NOT NULL,
        cycle_id INTEGER NOT NULL,
        plan_id INTEGER NOT NULL,
        label TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        activated_at INTEGER,
        done_at INTEGER,
        active_ms_accumulated INTEGER,
        seq REAL,
        change_reason TEXT,
        change_cause TEXT,
        change_spec_ref TEXT,
        change_kind TEXT,
        PRIMARY KEY (project_key, cycle_id)
      );
INSERT INTO "plan_cycles" VALUES('a9ed0035-0000-4000-8000-00000a9ed035',1,1,'solo','red-green','active',1798531200000,NULL,0,1.0,NULL,NULL,NULL,NULL);
CREATE TABLE plan_gate_acceptances (
        plan_id INTEGER PRIMARY KEY,
        project_key TEXT NOT NULL,
        reason TEXT NOT NULL
      );
CREATE TABLE plans (
        plan_id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_key TEXT NOT NULL,
        cr TEXT NOT NULL,
        title TEXT,
        orchestrator TEXT,
        wave TEXT,
        track TEXT,
        status TEXT NOT NULL,
        merge_commit TEXT,
        closed_at INTEGER,
        abort_reason TEXT,
        abort_cause TEXT,
        abort_spec_ref TEXT,
        boundary_branch TEXT,
        boundary_first_commit TEXT,
        boundary_last_commit TEXT,
        late_spec_edits INTEGER
      );
INSERT INTO "plans" VALUES(1,'a9ed0035-0000-4000-8000-00000a9ed035','AGED-RUN',NULL,NULL,NULL,NULL,'open',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL);
CREATE TABLE project_metadata (
        project_key TEXT NOT NULL,
        meta_key TEXT NOT NULL,
        meta_value TEXT NOT NULL,
        PRIMARY KEY (project_key, meta_key)
      );
CREATE TABLE project_milestone_types (
        project_key TEXT PRIMARY KEY,
        types_json TEXT NOT NULL
      );
CREATE TABLE projects (
        key TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        sut_root TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        liveness TEXT,
        retention INTEGER,
        archived_at INTEGER,
        allow_run_deletion INTEGER
      );
INSERT INTO "projects" VALUES('a9ed0035-0000-4000-8000-00000a9ed035','aged-outcomes','backend','/tmp/aged-outcomes',1798531200000,NULL,NULL,NULL,NULL);
CREATE TABLE queue_declarations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_key TEXT NOT NULL,
        cr TEXT NOT NULL,
        verb TEXT NOT NULL,
        change_json TEXT NOT NULL,
        points INTEGER,
        author TEXT,
        at INTEGER NOT NULL
      );
CREATE TABLE queue_entries (
        project_key TEXT NOT NULL,
        cr TEXT NOT NULL,
        title TEXT,
        wave TEXT NOT NULL,
        depends_on_json TEXT NOT NULL,
        size TEXT,
        filed_at INTEGER NOT NULL,
        seq INTEGER NOT NULL,
        release TEXT,
        track TEXT,
        lifecycle_json TEXT,
        PRIMARY KEY (project_key, cr)
      );
CREATE TABLE quota_marks (
      report_id INTEGER NOT NULL,
      provider TEXT NOT NULL,
      plan TEXT NOT NULL,
      session_id TEXT NOT NULL,
      project_key TEXT NOT NULL,
      model TEXT,
      session_plan TEXT,
      tokens_input INTEGER,
      tokens_output INTEGER,
      tokens_cache_read INTEGER,
      tokens_cache_creation INTEGER,
      prior_input INTEGER,
      prior_output INTEGER,
      prior_cache_read INTEGER,
      prior_cache_creation INTEGER,
      PRIMARY KEY (report_id, session_id)
    );
CREATE TABLE quota_plans (
      provider TEXT NOT NULL,
      plan TEXT NOT NULL,
      last_report_id INTEGER NOT NULL,
      PRIMARY KEY (provider, plan)
    );
CREATE TABLE quota_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider TEXT NOT NULL,
      plan TEXT NOT NULL,
      project_key TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      reported_at INTEGER NOT NULL
    );
CREATE TABLE quota_windows (
      report_id INTEGER NOT NULL,
      provider TEXT NOT NULL,
      plan TEXT NOT NULL,
      name TEXT NOT NULL,
      position INTEGER NOT NULL,
      used_percent REAL NOT NULL,
      resets_at INTEGER NOT NULL,
      began_report_id INTEGER NOT NULL,
      prior_report_id INTEGER,
      PRIMARY KEY (report_id, name)
    );
CREATE TABLE rollups (
        project_key TEXT NOT NULL,
        bucket TEXT NOT NULL,
        runs INTEGER NOT NULL,
        passed INTEGER NOT NULL,
        failed INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL,
        last_coverage TEXT,
        PRIMARY KEY (project_key, bucket)
      );
CREATE TABLE run_case_steps (
      event_id TEXT NOT NULL,
      suite_position INTEGER NOT NULL,
      case_position INTEGER NOT NULL,
      position INTEGER NOT NULL,
      name TEXT NOT NULL,
      status TEXT NOT NULL,
      duration_ms INTEGER NOT NULL,
      has_failure INTEGER NOT NULL,
      failure_message TEXT,
      failure_type TEXT,
      failure_trace TEXT,
      PRIMARY KEY (event_id, suite_position, case_position, position)
    ) WITHOUT ROWID;
CREATE TABLE run_cases (
      event_id TEXT NOT NULL,
      suite_position INTEGER NOT NULL,
      position INTEGER NOT NULL,
      name TEXT NOT NULL,
      status TEXT NOT NULL,
      duration_ms INTEGER NOT NULL,
      has_failure INTEGER NOT NULL,
      failure_message TEXT,
      failure_type TEXT,
      failure_trace TEXT,
      PRIMARY KEY (event_id, suite_position, position)
    ) WITHOUT ROWID;
INSERT INTO "run_cases" VALUES('evt-1798531260000-4',0,0,'p0','pass',1,0,NULL,NULL,NULL);
INSERT INTO "run_cases" VALUES('evt-1798531260000-4',0,1,'p1','pass',1,0,NULL,NULL,NULL);
INSERT INTO "run_cases" VALUES('evt-1798531260000-4',0,2,'p2','pass',1,0,NULL,NULL,NULL);
INSERT INTO "run_cases" VALUES('evt-1798531260000-4',0,3,'f0','fail',1,0,NULL,NULL,NULL);
INSERT INTO "run_cases" VALUES('evt-1798531260000-5',0,0,'p0','pass',1,0,NULL,NULL,NULL);
INSERT INTO "run_cases" VALUES('evt-1798531260000-5',0,1,'p1','pass',1,0,NULL,NULL,NULL);
CREATE TABLE run_compiles (
      event_id TEXT PRIMARY KEY,
      format TEXT NOT NULL,
      error_count INTEGER NOT NULL,
      warning_count INTEGER NOT NULL,
      raw TEXT NOT NULL
    );
CREATE TABLE run_coverage_files (
      event_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      path TEXT NOT NULL,
      lines_total INTEGER NOT NULL,
      lines_covered INTEGER NOT NULL,
      functions_total INTEGER,
      functions_covered INTEGER,
      PRIMARY KEY (event_id, position)
    ) WITHOUT ROWID;
CREATE TABLE run_details (
      event_id TEXT PRIMARY KEY,
      has_tree INTEGER NOT NULL,
      raw TEXT
    );
INSERT INTO "run_details" VALUES('evt-1798531260000-4',1,NULL);
INSERT INTO "run_details" VALUES('evt-1798531260000-5',1,NULL);
CREATE TABLE run_diagnostics (
      event_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      file TEXT,
      line INTEGER,
      col INTEGER,
      code TEXT,
      message TEXT NOT NULL,
      level TEXT NOT NULL,
      PRIMARY KEY (event_id, position)
    );
CREATE TABLE run_live (
      run_id TEXT PRIMARY KEY,
      codec TEXT NOT NULL,
      completed INTEGER NOT NULL,
      total INTEGER,
      passed INTEGER NOT NULL,
      failed INTEGER NOT NULL,
      pending INTEGER NOT NULL,
      current_file TEXT,
      decoded_offset INTEGER NOT NULL,
      undecodable INTEGER NOT NULL,
      cut INTEGER NOT NULL,
      reader_state TEXT
    );
CREATE TABLE run_live_failures (
      run_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      id TEXT NOT NULL,
      name TEXT NOT NULL,
      suite TEXT NOT NULL,
      file TEXT NOT NULL,
      message TEXT,
      type TEXT,
      browser TEXT,
      PRIMARY KEY (run_id, position)
    );
CREATE TABLE run_stream_batches (
      run_id TEXT NOT NULL,
      start_offset INTEGER NOT NULL,
      text TEXT NOT NULL,
      PRIMARY KEY (run_id, start_offset)
    );
CREATE TABLE run_suites (
      event_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      name TEXT NOT NULL,
      status TEXT NOT NULL,
      browser TEXT,
      feature TEXT,
      total INTEGER NOT NULL,
      passed INTEGER NOT NULL,
      failed INTEGER NOT NULL,
      pending INTEGER NOT NULL,
      PRIMARY KEY (event_id, position)
    ) WITHOUT ROWID;
INSERT INTO "run_suites" VALUES('evt-1798531260000-4',0,'suite','fail',NULL,NULL,4,3,1,0);
INSERT INTO "run_suites" VALUES('evt-1798531260000-5',0,'suite','pass',NULL,NULL,2,2,0,0);
CREATE TABLE run_test_lists (
      run_id TEXT PRIMARY KEY,
      total INTEGER NOT NULL,
      held TEXT NOT NULL
    );
CREATE TABLE runs (
        run_id TEXT PRIMARY KEY,
        project_key TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        tier TEXT,
        stack TEXT,
        context TEXT,
        run_state TEXT NOT NULL,
        settled_at INTEGER,
        abort_reason TEXT,
        event_id TEXT,
        release TEXT,
        total INTEGER,
        framework TEXT
      );
CREATE TABLE sandesh_message_projects (
      project TEXT NOT NULL,
      sent_ms INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      PRIMARY KEY (project, sent_ms, seq)
    ) WITHOUT ROWID;
CREATE TABLE sandesh_messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      store TEXT NOT NULL,
      id INTEGER NOT NULL,
      in_reply_to INTEGER,
      sent_at TEXT NOT NULL,
      sent_ms INTEGER NOT NULL,
      kind TEXT,
      subject TEXT NOT NULL,
      from_address TEXT NOT NULL,
      from_project TEXT NOT NULL,
      recipients TEXT NOT NULL,
      UNIQUE (store, id)
    );
CREATE TABLE session_telemetry (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_key TEXT NOT NULL,
      session_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      state TEXT,
      message TEXT,
      spend_json TEXT,
      at INTEGER NOT NULL
    );
CREATE TABLE session_telemetry_counts (
      project_key TEXT PRIMARY KEY,
      held INTEGER NOT NULL
    );
CREATE TABLE wave_budgets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_key TEXT NOT NULL,
      release TEXT NOT NULL,
      wave TEXT NOT NULL,
      usd REAL,
      author TEXT NOT NULL,
      at INTEGER NOT NULL
    );
CREATE INDEX idx_events_project_timestamp
        ON events (project_key, timestamp);
CREATE INDEX idx_events_project_cycle
        ON events (project_key, cycle_id, timestamp);
CREATE INDEX idx_events_project_release
  ON events (project_key, release, timestamp);
CREATE INDEX idx_runs_open
        ON runs (run_state, started_at);
CREATE INDEX idx_plans_project_cr
        ON plans (project_key, cr);
CREATE INDEX idx_queue_declarations_cr
        ON queue_declarations (project_key, cr, id);
CREATE INDEX idx_milestones_project_type
      ON milestones (project_key, type);
CREATE INDEX idx_gates_project_version
      ON gates (project_key, version);
CREATE INDEX idx_gate_decisions_project_run
      ON gate_decisions (project_key, run_id);
CREATE INDEX idx_run_suites_name
      ON run_suites (event_id, name, browser, position);
CREATE INDEX idx_run_suites_feature
      ON run_suites (event_id, feature, position);
CREATE INDEX idx_agent_sessions_project_started
      ON agent_sessions (project_key, started_at);
CREATE INDEX idx_agent_sessions_project_agent
      ON agent_sessions (project_key, agent_id);
CREATE INDEX idx_agent_sessions_open_agent
      ON agent_sessions (project_key, agent_id) WHERE end_state IS NULL;
CREATE INDEX idx_agent_sessions_verify_counts
      ON agent_sessions (project_key, cr, plan_id, ended_at, acs_met)
      WHERE role = 'VERIFY' AND acs_met IS NOT NULL AND ended_at IS NOT NULL AND cr IS NOT NULL;
CREATE INDEX idx_agent_sessions_spend_moved
      ON agent_sessions (provider, spend_moved_at) WHERE spend_moved_at IS NOT NULL;
CREATE INDEX idx_agent_sessions_agent_started
      ON agent_sessions (project_key, agent_id, started_at);
CREATE INDEX idx_agent_sessions_attribution
      ON agent_sessions (project_key, cycle_id, cr);
CREATE INDEX idx_agent_sessions_project_cr
      ON agent_sessions (project_key, cr);
CREATE INDEX idx_agent_sessions_project_ended
      ON agent_sessions (project_key, ended_at);
CREATE INDEX idx_session_telemetry_project
      ON session_telemetry (project_key, id);
CREATE INDEX idx_session_telemetry_session
      ON session_telemetry (session_id, id);
CREATE INDEX idx_orchestrator_events_project_at
      ON orchestrator_events (project_key, at);
CREATE INDEX idx_orchestrator_events_project_cycle
      ON orchestrator_events (project_key, cycle_id, at);
CREATE INDEX idx_orchestrator_events_project_cr
      ON orchestrator_events (project_key, cr, at);
CREATE INDEX idx_wave_budgets_project_wave
      ON wave_budgets (project_key, release, wave, id);
CREATE INDEX idx_quota_windows_plan_name
      ON quota_windows (provider, plan, name, report_id);
CREATE INDEX idx_quota_marks_plan_report
      ON quota_marks (provider, plan, report_id);
CREATE INDEX idx_quota_marks_plan_session
      ON quota_marks (provider, plan, session_id, report_id);
CREATE INDEX idx_plan_cycles_project_plan
  ON plan_cycles (project_key, plan_id);
DELETE FROM "sqlite_sequence";
INSERT INTO "sqlite_sequence" VALUES('plans',1);
COMMIT;
