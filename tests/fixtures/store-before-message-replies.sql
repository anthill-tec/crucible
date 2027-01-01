-- A store as the build before the messages' reply index wrote it: its schema and a few real rows.
-- Generated once through that build's own Store and dumped, its schema comments left out; never edited by hand.
PRAGMA user_version = 36;
PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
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
INSERT INTO projects VALUES('a9ed0036-0000-4000-8000-00000a9ed036','aged-replies','backend','/tmp/aged-replies',1798704000000,NULL,NULL,NULL,NULL);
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
        last_outcome TEXT,
        last_outcome_at INTEGER,
        PRIMARY KEY (project_key, agent_id)
      );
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
CREATE TABLE project_milestone_types (
        project_key TEXT PRIMARY KEY,
        types_json TEXT NOT NULL
      );
CREATE TABLE project_metadata (
        project_key TEXT NOT NULL,
        meta_key TEXT NOT NULL,
        meta_value TEXT NOT NULL,
        PRIMARY KEY (project_key, meta_key)
      );
INSERT INTO project_metadata VALUES('a9ed0036-0000-4000-8000-00000a9ed036','SANDESH_PROJECT','Crucible');
INSERT INTO project_metadata VALUES('a9ed0036-0000-4000-8000-00000a9ed036','SANDESH_ADDRESS','Mainline - Crucible');
INSERT INTO project_metadata VALUES('a9ed0036-0000-4000-8000-00000a9ed036','WORKFLOW_ORCHESTRATOR','aged-orch');
CREATE TABLE plan_gate_acceptances (
        plan_id INTEGER PRIMARY KEY,
        project_key TEXT NOT NULL,
        reason TEXT NOT NULL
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
CREATE TABLE run_details (
      event_id TEXT PRIMARY KEY,
      has_tree INTEGER NOT NULL,
      raw TEXT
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
CREATE TABLE run_compiles (
      event_id TEXT PRIMARY KEY,
      format TEXT NOT NULL,
      error_count INTEGER NOT NULL,
      warning_count INTEGER NOT NULL,
      raw TEXT NOT NULL
    );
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
CREATE TABLE run_stream_batches (
      run_id TEXT NOT NULL,
      start_offset INTEGER NOT NULL,
      text TEXT NOT NULL,
      PRIMARY KEY (run_id, start_offset)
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
CREATE TABLE run_test_lists (
      run_id TEXT PRIMARY KEY,
      total INTEGER NOT NULL,
      held TEXT NOT NULL
    );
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
INSERT INTO sandesh_messages VALUES(1,'5a7d3e1f-2b4c-4d6e-8f01-a2b3c4d5e6f7',501,NULL,'2026-12-31T08:01:00Z',1798704060000,'request','message 501','Mainline - Genesis','Genesis','[{"address":"Mainline - Crucible","project":"Crucible","role":"to"}]');
INSERT INTO sandesh_messages VALUES(2,'5a7d3e1f-2b4c-4d6e-8f01-a2b3c4d5e6f7',503,501,'2026-12-31T08:05:00Z',1798704300000,'reply','message 503','Mainline - Crucible','Crucible','[{"address":"Mainline - Genesis","project":"Genesis","role":"to"}]');
INSERT INTO sandesh_messages VALUES(3,'5a7d3e1f-2b4c-4d6e-8f01-a2b3c4d5e6f7',502,501,'2026-12-31T08:03:00Z',1798704180000,'reply','message 502','Mainline - Crucible','Crucible','[{"address":"Mainline - Genesis","project":"Genesis","role":"to"}]');
INSERT INTO sandesh_messages VALUES(4,'0b7e5d2c-9a41-4c3f-8e6d-1f2a3b4c5d6e',501,NULL,'2026-12-31T08:02:00Z',1798704120000,'request','message 501','Mainline - Genesis','Genesis','[{"address":"Mainline - Crucible","project":"Crucible","role":"to"}]');
INSERT INTO sandesh_messages VALUES(5,'5a7d3e1f-2b4c-4d6e-8f01-a2b3c4d5e6f7',504,NULL,'2026-12-31T08:06:00Z',1798704360000,'request','message 504','Mainline - Genesis','Genesis','[{"address":"Mainline - Crucible","project":"Crucible","role":"to"}]');
CREATE TABLE sandesh_message_projects (
      project TEXT NOT NULL,
      sent_ms INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      PRIMARY KEY (project, sent_ms, seq)
    ) WITHOUT ROWID;
INSERT INTO sandesh_message_projects VALUES('Crucible',1798704060000,1);
INSERT INTO sandesh_message_projects VALUES('Crucible',1798704120000,4);
INSERT INTO sandesh_message_projects VALUES('Crucible',1798704180000,3);
INSERT INTO sandesh_message_projects VALUES('Crucible',1798704300000,2);
INSERT INTO sandesh_message_projects VALUES('Crucible',1798704360000,5);
INSERT INTO sandesh_message_projects VALUES('Genesis',1798704060000,1);
INSERT INTO sandesh_message_projects VALUES('Genesis',1798704120000,4);
INSERT INTO sandesh_message_projects VALUES('Genesis',1798704180000,3);
INSERT INTO sandesh_message_projects VALUES('Genesis',1798704300000,2);
INSERT INTO sandesh_message_projects VALUES('Genesis',1798704360000,5);
CREATE TABLE wave_budgets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_key TEXT NOT NULL,
      release TEXT NOT NULL,
      wave TEXT NOT NULL,
      usd REAL,
      author TEXT NOT NULL,
      at INTEGER NOT NULL
    );
CREATE TABLE quota_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider TEXT NOT NULL,
      plan TEXT NOT NULL,
      project_key TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      reported_at INTEGER NOT NULL
    );
CREATE TABLE quota_plans (
      provider TEXT NOT NULL,
      plan TEXT NOT NULL,
      last_report_id INTEGER NOT NULL,
      PRIMARY KEY (provider, plan)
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
PRAGMA writable_schema=ON;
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
PRAGMA writable_schema=OFF;
DELETE FROM sqlite_sequence;
INSERT INTO sqlite_sequence VALUES('sandesh_messages',5);
COMMIT;
