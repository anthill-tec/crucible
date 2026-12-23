-- A store as the build before close-out facts wrote it: its schema and a few real rows.
-- Generated once through that build's own Store and routes and dumped, its schema comments left out; never edited by hand.
PRAGMA user_version = 29;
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
INSERT INTO projects VALUES('5e55107a-0000-4000-8000-00000c105e00','aged-close-out','backend','/tmp/aged-close-out',1797970996736,NULL,NULL,NULL,NULL);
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
INSERT INTO agents VALUES('5e55107a-0000-4000-8000-00000c105e00','orchestrator-1','online','','{}',1797970996737,1797970996739,'ORCHESTRATOR',NULL);
INSERT INTO agents VALUES('5e55107a-0000-4000-8000-00000c105e00','aged-verify','online','','{}',1797970996743,1797970996744,'VERIFY',NULL);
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
INSERT INTO events VALUES('evt-1797970996737-1','5e55107a-0000-4000-8000-00000c105e00','orchestrator-1','lifecycle','unit',NULL,NULL,1797970996737,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'registered',NULL,NULL,'ORCHESTRATOR',0,NULL,NULL,NULL,NULL,NULL,NULL,NULL);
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
        boundary_last_commit TEXT
      );
INSERT INTO plans VALUES(1,'5e55107a-0000-4000-8000-00000c105e00','AGED-CO-1',NULL,NULL,NULL,NULL,'closed','a9ed001',1797970996745,NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO plans VALUES(2,'5e55107a-0000-4000-8000-00000c105e00','AGED-CO-2',NULL,NULL,NULL,NULL,'open',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL);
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
INSERT INTO plan_cycles VALUES('5e55107a-0000-4000-8000-00000c105e00',1,1,'build','red-green','done',1797970996742,1797970996742,0,1.0,NULL,NULL,NULL,NULL);
INSERT INTO plan_cycles VALUES('5e55107a-0000-4000-8000-00000c105e00',2,1,'verify','verify','done',1797970996742,1797970996744,2,2.0,NULL,NULL,NULL,NULL);
INSERT INTO plan_cycles VALUES('5e55107a-0000-4000-8000-00000c105e00',3,2,'build','red-green','done',1797970996745,1797970996745,0,1.0,NULL,NULL,NULL,NULL);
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
INSERT INTO queue_entries VALUES('5e55107a-0000-4000-8000-00000c105e00','AGED-CO-1','story for AGED-CO-1','1','[]',NULL,1797970996740,1001,'9.1.0',NULL,NULL);
INSERT INTO queue_entries VALUES('5e55107a-0000-4000-8000-00000c105e00','AGED-CO-2','story for AGED-CO-2','1','[]',NULL,1797970996741,1002,'9.1.0',NULL,NULL);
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
INSERT INTO queue_declarations VALUES(1,'5e55107a-0000-4000-8000-00000c105e00','AGED-CO-1','cr-plan','{"release":{"from":null,"to":"9.1.0"},"acs":{"from":null,"to":5}}',NULL,'orchestrator-1',1797970996740);
INSERT INTO queue_declarations VALUES(2,'5e55107a-0000-4000-8000-00000c105e00','AGED-CO-2','cr-plan','{"release":{"from":null,"to":"9.1.0"},"acs":{"from":null,"to":5}}',NULL,'orchestrator-1',1797970996741);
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
INSERT INTO milestones VALUES('evt-1797970996739-2','5e55107a-0000-4000-8000-00000c105e00','orchestrator-1','unit',NULL,1797970996739,'release','9.1.0',1788220800,NULL,'{"type":"release","label":"9.1.0","targetAt":1788220800}',NULL,NULL,NULL,NULL,NULL);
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
      last_seen INTEGER
    );
INSERT INTO agent_sessions VALUES('ses-c66a130a-daa7-4b86-aaaf-7a075f9332e2','5e55107a-0000-4000-8000-00000c105e00','aged-verify','VERIFY',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,1797970996743,2,'AGED-CO-1',1797970996744,'done','4 of 5 met',4,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,1797970996743);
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
INSERT INTO sqlite_sequence VALUES('queue_declarations',2);
INSERT INTO sqlite_sequence VALUES('plans',2);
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
CREATE INDEX idx_session_telemetry_project
      ON session_telemetry (project_key, id);
CREATE INDEX idx_session_telemetry_session
      ON session_telemetry (session_id, id);
COMMIT;
