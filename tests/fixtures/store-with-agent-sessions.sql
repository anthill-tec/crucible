-- A store as the build that first kept agent sessions wrote it: its schema and a few real rows.
-- Generated once through that build's own Store and dumped, its schema comments left out; never edited by hand.
PRAGMA user_version = 27;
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
        boundary_last_commit TEXT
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
      cost_usd REAL
    );
INSERT INTO "projects" ("key", "name", "type", "sut_root", "created_at", "liveness", "retention", "archived_at", "allow_run_deletion") VALUES ('5e55107a-0000-4000-8000-0000000b1278', 'built-sessions', 'backend', '/tmp/built-sessions', 1797942309587, NULL, NULL, NULL, NULL);
INSERT INTO "agents" ("project_key", "agent_id", "status", "message", "identity", "first_seen", "last_seen", "role", "bound_cycle_id") VALUES ('5e55107a-0000-4000-8000-0000000b1278', 'built-orchestrator', 'online', '', '{}', 1797942309587, 1797942309587, 'ORCHESTRATOR', NULL);
INSERT INTO "agents" ("project_key", "agent_id", "status", "message", "identity", "first_seen", "last_seen", "role", "bound_cycle_id") VALUES ('5e55107a-0000-4000-8000-0000000b1278', 'built-verify', 'online', '', '{}', 1797942309588, 1797942309588, 'VERIFY', NULL);
INSERT INTO "agents" ("project_key", "agent_id", "status", "message", "identity", "first_seen", "last_seen", "role", "bound_cycle_id") VALUES ('5e55107a-0000-4000-8000-0000000b1278', 'built-red', 'online', '0 ✓ 1 ✗ · ingested', '{}', 1797942309589, 1797942309589, 'RED', 1);
INSERT INTO "events" ("id", "project_key", "agent_id", "kind", "tier", "stack", "codec", "timestamp", "name", "total", "passed", "failed", "pending", "duration_ms", "tree", "coverage", "compile", "context", "action", "first_seen", "payload", "role", "role_inferred", "started_at", "runtime_ms", "status", "retired_at", "cycle_id", "release", "framework") VALUES ('evt-1797942309589-1', '5e55107a-0000-4000-8000-0000000b1278', 'built-red', 'test', 'unit', NULL, NULL, 1797942309589, NULL, 1, 0, 1, 0, 3, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
INSERT INTO "plans" ("plan_id", "project_key", "cr", "title", "orchestrator", "wave", "track", "status", "merge_commit", "closed_at", "abort_reason", "abort_cause", "abort_spec_ref", "boundary_branch", "boundary_first_commit", "boundary_last_commit") VALUES (1, '5e55107a-0000-4000-8000-0000000b1278', 'BUILT-1', NULL, NULL, NULL, NULL, 'open', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
INSERT INTO "plan_cycles" ("project_key", "cycle_id", "plan_id", "label", "kind", "status", "activated_at", "done_at", "active_ms_accumulated", "seq", "change_reason", "change_cause", "change_spec_ref", "change_kind") VALUES ('5e55107a-0000-4000-8000-0000000b1278', 1, 1, 'solo', 'red-green', 'active', 1797942309588, NULL, 0, 1, NULL, NULL, NULL, NULL);
INSERT INTO "run_details" ("event_id", "has_tree", "raw") VALUES ('evt-1797942309589-1', 1, NULL);
INSERT INTO "agent_sessions" ("id", "project_key", "agent_id", "role", "actor", "harness", "provider", "model", "effort", "billing", "cap_cost_usd", "cap_tokens", "started_at", "cycle_id", "cr", "ended_at", "end_state", "verdict", "acs_met", "tokens_input", "tokens_output", "tokens_cache_read", "tokens_cache_creation", "tokens_thinking", "context_tokens", "cost_usd") VALUES ('ses-337fe376-24e4-49e8-aa1f-fc791f5d18f3', '5e55107a-0000-4000-8000-0000000b1278', 'built-verify', 'VERIFY', NULL, NULL, NULL, 'claude-opus-4-5', NULL, NULL, NULL, NULL, 1797942189588, NULL, 'BUILT-1', 1797942249588, 'done', 'PASS', 3, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
INSERT INTO "agent_sessions" ("id", "project_key", "agent_id", "role", "actor", "harness", "provider", "model", "effort", "billing", "cap_cost_usd", "cap_tokens", "started_at", "cycle_id", "cr", "ended_at", "end_state", "verdict", "acs_met", "tokens_input", "tokens_output", "tokens_cache_read", "tokens_cache_creation", "tokens_thinking", "context_tokens", "cost_usd") VALUES ('ses-d5e7631f-18d7-4b58-8f3c-2a4a84a48434', '5e55107a-0000-4000-8000-0000000b1278', 'built-red', 'RED', NULL, 'pi', NULL, 'claude-opus-4-5', NULL, NULL, NULL, NULL, 1797942279588, 1, 'BUILT-1', NULL, NULL, NULL, NULL, 1500, 420, NULL, NULL, NULL, NULL, 0.31);
INSERT INTO "sqlite_sequence" ("name", "seq") VALUES ('plans', 1);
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
