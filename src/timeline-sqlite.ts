// The timeline's data layer on SQLite (`TimelineData`, src/timeline.ts). Every
// statement is standard SQL: positional `?` parameters (a list expanded to as
// many as it holds), no hidden row numbers, JSON functions, pragmas, loose
// typing, or SQLite's own date, conflict or index-hint forms; every order is
// asked for. Each kind of record is found by time, or by CR, through an index,
// in one statement however many records the stretch holds, and no stored
// output (a run's tree, coverage or raw text, a compile's report) is read.
//
// Statements are prepared on the board's connection as each read runs.
import type { Database } from "bun:sqlite";
import { SESSION_ROW_COLUMNS, sessionOf, telemetryEntryOf } from "./agent-sessions.ts";
import type { SessionRow, StatusReading, TelemetryRow } from "./agent-sessions.ts";
import { eventOf, partyRead, projectsNamed } from "./interactions.ts";
import type { EventRow, MappedProject, SandeshRecipient } from "./interactions.ts";
import type {
  TimelineCr,
  TimelineData,
  TimelineExtent,
  TimelineGate,
  TimelineMessage,
  TimelineReach,
  TimelineRecords,
  TimelineWindow,
} from "./timeline.ts";
import { statusReadingOf } from "./timeline.ts";
import type { CycleKind, CycleStatus, LivenessConfig, Project, QueueLifecycle, RunEvent, Tier } from "./types.ts";

/** What the layer reads beside the store: the telemetry cap it judges an eviction by. */
export interface SqliteTimelineOptions {
  telemetryCap: () => number;
}

/** `n` positional parameters, for a list of `n` values. */
function marks(n: number): string {
  return Array.from({ length: n }, () => "?").join(", ");
}

const SESSION_SELECT = `SELECT ${SESSION_ROW_COLUMNS.join(", ")} FROM agent_sessions`;

/** A never-ended session's last sign of life, as the board reads it (`sessionOf`, src/agent-sessions.ts). */
const LAST_SEEN = `COALESCE(last_seen, started_at)`;

/** An orchestrator's session, by its role or its actor kind: the board never takes one for lost. */
const ORCHESTRATORS = `(role = 'ORCHESTRATOR' OR actor = 'orchestrator')`;

/**
 * The instant at or before which a never-ended session's last sign of life
 * has it taken for lost: the board's own rule (`sessionOf`), silent for the
 * project's tombstone time.
 */
function lostBy(reading: StatusReading): number {
  return reading.now - reading.tombstoneAfterMs;
}

/** The kinds of event that are runs. */
const RUN_KINDS = `kind IN ('test', 'compile')`;

/** The project's Sandesh name, as its metadata maps it. */
const SANDESH_NAME = `(SELECT meta_value FROM project_metadata WHERE project_key = ? AND meta_key = 'SANDESH_PROJECT')`;

interface RunRow {
  id: string;
  agent_id: string;
  kind: string;
  tier: string;
  timestamp: number;
  total: number | null;
  passed: number | null;
  failed: number | null;
  pending: number | null;
  duration_ms: number | null;
  status: string | null;
  role: string | null;
  cycle_id: number | null;
  error_count: number | null;
}

interface GateRow {
  id: string;
  agent_id: string;
  timestamp: number;
  label: string | null;
  payload: string | null;
}

interface CycleRow {
  cycle_id: number;
  plan_id: number;
  cr: string;
  label: string;
  kind: string;
  status: string;
  activated_at: number | null;
  done_at: number | null;
}

interface MessageRow {
  store: string;
  id: number;
  in_reply_to: number | null;
  sent_at: string;
  kind: string | null;
  subject: string;
  from_address: string;
  from_project: string;
  recipients: string;
  answered_ms: number | null;
}

function runOf(projectKey: string, row: RunRow): RunEvent {
  return {
    id: row.id,
    projectKey,
    agentId: row.agent_id,
    kind: row.kind as RunEvent["kind"],
    tier: row.tier as Tier,
    timestamp: row.timestamp,
    ...(row.total !== null
      ? {
          summary: {
            total: row.total,
            passed: row.passed ?? 0,
            failed: row.failed ?? 0,
            pending: row.pending ?? 0,
            duration_ms: row.duration_ms ?? 0,
          },
        }
      : {}),
    ...(row.status === "aborted" ? { status: "aborted" as const } : {}),
    ...(row.role !== null ? { role: row.role as RunEvent["role"] } : {}),
    ...(row.cycle_id !== null ? { cycleId: row.cycle_id } : {}),
    ...(row.error_count !== null ? { compile: { errorCount: row.error_count } } : {}),
  };
}

/** The timeline's data layer over the board's connection. */
export function createSqliteTimeline(db: Database, options: SqliteTimelineOptions): TimelineData {
  function project(projectKey: string): Project | null {
    const row = db
      .query<
        {
          key: string;
          name: string;
          type: string;
          sut_root: string;
          created_at: number;
          liveness: string | null;
          retention: number | null;
          allow_run_deletion: number | null;
        },
        [string]
      >(
        `SELECT key, name, type, sut_root, created_at, liveness, retention, allow_run_deletion
           FROM projects WHERE key = ?`,
      )
      .get(projectKey);
    if (row === null) return null;
    const metadata: Record<string, string> = {};
    for (const entry of db
      .query<{ meta_key: string; meta_value: string }, [string]>(
        `SELECT meta_key, meta_value FROM project_metadata WHERE project_key = ? ORDER BY meta_key`,
      )
      .all(projectKey)) {
      metadata[entry.meta_key] = entry.meta_value;
    }
    return {
      key: row.key,
      name: row.name,
      type: row.type as Project["type"],
      sutRoot: row.sut_root,
      createdAt: row.created_at,
      ...(row.liveness !== null ? { liveness: JSON.parse(row.liveness) as Partial<LivenessConfig> } : {}),
      ...(row.retention !== null ? { retention: row.retention } : {}),
      ...(row.allow_run_deletion !== null ? { allowRunDeletion: row.allow_run_deletion === 1 } : {}),
      ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
    };
  }

  function records(projectKey: string, window: TimelineWindow, reading: StatusReading): TimelineRecords {
    const { since, until } = window;
    // Begun in the stretch; begun before it and ended in or after it; begun
    // before it, never ended, and reaching into it. A never-ended session
    // reaches in while the board does not take it for lost (an orchestrator's,
    // or one heard from since `lostBy`), or when it was last heard from after
    // the stretch's start: a lost one ends at its last report. The never-ended
    // are sought by `idx_agent_sessions_project_ended`, and only those
    // reaching in are given, however many lost ones the project holds.
    const sessionRows = db
      .query<SessionRow, [string, number, number, string, number, number, string, number, number]>(
        `${SESSION_SELECT} WHERE project_key = ? AND started_at >= ? AND started_at < ?
         UNION ALL
         ${SESSION_SELECT} WHERE project_key = ? AND ended_at > ? AND started_at < ?
         UNION ALL
         ${SESSION_SELECT} WHERE project_key = ? AND ended_at IS NULL AND started_at < ?
            AND (${LAST_SEEN} > ? OR ${ORCHESTRATORS})`,
      )
      .all(projectKey, since, until, projectKey, since, since, projectKey, since, Math.min(since, lostBy(reading)));
    const sessions = sessionRows.map((row) => sessionOf(row, reading));

    const ids = sessions.map((session) => session.id);
    const telemetry =
      ids.length === 0
        ? []
        : db
            .query<TelemetryRow & { session_id: string }, Array<string | number>>(
              `SELECT t.session_id, t.id, t.kind, t.state, t.message, t.spend_json, t.at
                 FROM session_telemetry t
                WHERE t.session_id IN (${marks(ids.length)}) AND t.project_key = ?
                  AND ((t.at >= ? AND t.at < ?)
                       OR t.id = (SELECT MAX(u.id) FROM session_telemetry u
                                   WHERE u.session_id = t.session_id AND u.kind = 'spend' AND u.at < ?))
                ORDER BY t.id`,
            )
            .all(...ids, projectKey, since, until, since)
            .map((row) => ({ session: row.session_id, entry: telemetryEntryOf(row) }));

    // A run that names no role takes that of its agent's latest session begun
    // by its time, the stretch's or not (an orchestrator's gives none: it
    // stands on no role's lane), sought by `idx_agent_sessions_agent_started`.
    const runs = db
      .query<RunRow, [string, number, number]>(
        `SELECT e.id, e.agent_id, e.kind, e.tier, e.timestamp, e.total, e.passed, e.failed, e.pending,
                e.duration_ms, e.status,
                COALESCE(e.role,
                  (SELECT MAX(CASE WHEN s.role = 'ORCHESTRATOR' OR s.actor = 'orchestrator' THEN NULL ELSE s.role END)
                     FROM agent_sessions s
                    WHERE s.project_key = e.project_key AND s.agent_id = e.agent_id
                      AND s.started_at = (SELECT MAX(u.started_at) FROM agent_sessions u
                                           WHERE u.project_key = e.project_key AND u.agent_id = e.agent_id
                                             AND u.started_at <= e.timestamp))) AS role,
                e.cycle_id, c.error_count
           FROM events e LEFT JOIN run_compiles c ON c.event_id = e.id
          WHERE e.project_key = ? AND e.${RUN_KINDS} AND e.timestamp >= ? AND e.timestamp < ?
          ORDER BY e.timestamp, e.id`,
      )
      .all(projectKey, since, until)
      .map((row) => runOf(projectKey, row));

    const cycles = db
      .query<CycleRow, [string, number, number, string, number, number]>(
        `SELECT c.cycle_id, c.plan_id, p.cr, c.label, c.kind, c.status, c.activated_at, c.done_at
           FROM plan_cycles c JOIN plans p ON p.plan_id = c.plan_id
          WHERE c.project_key = ? AND c.activated_at IS NOT NULL
            AND ((c.activated_at < ? AND (c.done_at IS NULL OR c.done_at > ?))
                 OR c.cycle_id IN (SELECT e.cycle_id FROM events e
                                    WHERE e.project_key = ? AND e.timestamp >= ? AND e.timestamp < ?
                                      AND e.cycle_id IS NOT NULL))
          ORDER BY c.activated_at, c.cycle_id`,
      )
      .all(projectKey, until, since, projectKey, since, until)
      .map((row) => ({
        planId: row.plan_id,
        cr: row.cr,
        cycle: {
          id: row.cycle_id,
          label: row.label,
          kind: row.kind as CycleKind,
          status: row.status as CycleStatus,
          ...(row.activated_at !== null ? { activatedAt: row.activated_at } : {}),
          ...(row.done_at !== null ? { doneAt: row.done_at } : {}),
        },
      }));

    const merges = db
      .query<{ plan_id: number; cr: string; merge_commit: string; closed_at: number }, [string, number, number]>(
        `SELECT plan_id, cr, merge_commit, closed_at FROM plans
          WHERE project_key = ? AND status = 'closed' AND merge_commit IS NOT NULL
            AND closed_at >= ? AND closed_at < ?
          ORDER BY closed_at, plan_id`,
      )
      .all(projectKey, since, until)
      .map((row) => ({ planId: row.plan_id, cr: row.cr, merge: { commit: row.merge_commit }, closedAt: row.closed_at }));

    const events = db
      .query<EventRow, [string, number, number]>(
        `SELECT id, type, reporter, text, at, cycle_id, cr FROM orchestrator_events
          WHERE project_key = ? AND at >= ? AND at < ?
          ORDER BY at, id`,
      )
      .all(projectKey, since, until)
      .map(eventOf);

    // A gate's verdict rides its record's payload, read here rather than by a
    // JSON function.
    const gates = db
      .query<GateRow, [string, number, number]>(
        `SELECT id, agent_id, timestamp, label, payload FROM milestones
          WHERE project_key = ? AND type = 'pre-merge-gate' AND timestamp >= ? AND timestamp < ?
          ORDER BY timestamp, id`,
      )
      .all(projectKey, since, until)
      .flatMap((row): TimelineGate[] => {
        const outcome = row.payload !== null ? (JSON.parse(row.payload) as { outcome?: unknown }).outcome : undefined;
        if (outcome !== "pass" && outcome !== "fail") return [];
        return [
          {
            id: row.id,
            agentId: row.agent_id,
            at: row.timestamp,
            outcome,
            ...(row.label !== null ? { cr: row.label } : {}),
          },
        ];
      });

    return { sessions, telemetry, runs, cycles, merges, events, gates, messages: messages(projectKey, window) };
  }

  /**
   * The messages naming the project's Sandesh name sent in the stretch, each
   * party mapped as the messages read maps it, each with when the first message
   * of its own store that answers it was sent, by the store's reply index.
   */
  function messages(projectKey: string, window: TimelineWindow): TimelineMessage[] {
    const rows = db
      .query<MessageRow, [string, number, number]>(
        `SELECT m.store, m.id, m.in_reply_to, m.sent_at, m.kind, m.subject, m.from_address, m.from_project,
                m.recipients,
                (SELECT MIN(a.sent_ms) FROM sandesh_messages a
                  WHERE a.store = m.store AND a.in_reply_to = m.id) AS answered_ms
           FROM sandesh_message_projects p JOIN sandesh_messages m ON m.seq = p.seq
          WHERE p.project = ${SANDESH_NAME} AND p.sent_ms >= ? AND p.sent_ms < ?
          ORDER BY p.sent_ms, p.seq`,
      )
      .all(projectKey, window.since, window.until);
    const sent = rows.map((row) => ({
      row,
      from: { address: row.from_address, project: row.from_project },
      recipients: JSON.parse(row.recipients) as SandeshRecipient[],
    }));
    const names = [...new Set(sent.flatMap((message) => projectsNamed(message)))];
    const mapping = new Map<string, MappedProject[]>();
    if (names.length > 0) {
      const mapped = db
        .query<
          { project: string; project_key: string; address: string | null; orchestrator: string | null },
          string[]
        >(
          `SELECT sp.meta_value AS project, sp.project_key AS project_key, ad.meta_value AS address,
                  wo.meta_value AS orchestrator
             FROM project_metadata sp
             JOIN projects p ON p.key = sp.project_key
             LEFT JOIN project_metadata ad ON ad.project_key = sp.project_key AND ad.meta_key = 'SANDESH_ADDRESS'
             LEFT JOIN project_metadata wo ON wo.project_key = sp.project_key AND wo.meta_key = 'WORKFLOW_ORCHESTRATOR'
            WHERE sp.meta_key = 'SANDESH_PROJECT' AND sp.meta_value IN (${marks(names.length)})
            ORDER BY p.created_at, p.key`,
        )
        .all(...names);
      for (const row of mapped) {
        const held = mapping.get(row.project) ?? [];
        held.push({ key: row.project_key, address: row.address, orchestrator: row.orchestrator });
        mapping.set(row.project, held);
      }
    }
    return sent.map(({ row, from, recipients }) => ({
      store: row.store,
      id: row.id,
      ...(row.in_reply_to !== null ? { inReplyTo: row.in_reply_to } : {}),
      sentAt: row.sent_at,
      ...(row.kind !== null ? { kind: row.kind } : {}),
      subject: row.subject,
      from: partyRead(from, mapping, projectKey),
      recipients: recipients.map((party) => partyRead(party, mapping, projectKey)),
      ...(row.answered_ms !== null ? { answeredAt: row.answered_ms } : {}),
    }));
  }

  function reach(projectKey: string): TimelineReach {
    // Runs were lost once an evicted one folded into a day's rollup; reports
    // once the project's count reached the cap, which an eviction keeps it at.
    const row = db
      .query<
        { first_at: number | null; runs_since: number | null; telemetry_since: number | null },
        [string, string, string, string, string, string, string, string, string, number]
      >(
        `SELECT
           (SELECT MIN(r.t) FROM (
              SELECT MIN(started_at) AS t FROM agent_sessions WHERE project_key = ?
              UNION ALL SELECT MIN(timestamp) AS t FROM events WHERE project_key = ? AND ${RUN_KINDS}
              UNION ALL SELECT MIN(activated_at) AS t FROM plan_cycles WHERE project_key = ?
              UNION ALL SELECT MIN(at) AS t FROM orchestrator_events WHERE project_key = ?
              UNION ALL SELECT MIN(sent_ms) AS t FROM sandesh_message_projects WHERE project = ${SANDESH_NAME}
            ) AS r) AS first_at,
           (SELECT MIN(timestamp) FROM events
             WHERE project_key = ? AND ${RUN_KINDS}
               AND EXISTS (SELECT 1 FROM rollups WHERE project_key = ?)) AS runs_since,
           (SELECT at FROM session_telemetry
             WHERE id = (SELECT MIN(id) FROM session_telemetry WHERE project_key = ?)
               AND (SELECT held FROM session_telemetry_counts WHERE project_key = ?) >= ?) AS telemetry_since`,
      )
      .get(
        projectKey,
        projectKey,
        projectKey,
        projectKey,
        projectKey,
        projectKey,
        projectKey,
        projectKey,
        projectKey,
        options.telemetryCap(),
      );
    return {
      ...(row?.first_at != null ? { first: row.first_at } : {}),
      wholeSince: {
        ...(row?.runs_since != null ? { runs: row.runs_since } : {}),
        ...(row?.telemetry_since != null ? { telemetry: row.telemetry_since } : {}),
      },
    };
  }

  function extent(projectKey: string, crs: readonly string[], now: number): TimelineExtent | null {
    if (crs.length === 0) return null;
    const held = project(projectKey);
    if (held === null) return null;
    // A session ends at its end; never ended, it reaches now unless the board
    // takes it for lost, when it ends at its last report. One the board may
    // yet take for lost (`seen`, its last sign of life) is told apart from the
    // other records, so a page holding the extent can end it there in time.
    const lost = lostBy(statusReadingOf(held, now));
    const list = marks(crs.length);
    const cyclesOfCrs = `SELECT c.cycle_id FROM plans p JOIN plan_cycles c ON c.plan_id = p.plan_id
                          WHERE p.project_key = ? AND p.cr IN (${list}) AND c.project_key = ?`;
    const row = db
      .query<
        { first_at: number | null; last_at: number | null; seen_at: number | null; rest_at: number | null },
        Array<string | number>
      >(
        `SELECT MIN(r.lo) AS first_at, MAX(r.hi) AS last_at,
                MAX(r.seen) AS seen_at, MAX(CASE WHEN r.seen IS NULL THEN r.hi END) AS rest_at FROM (
           SELECT c.activated_at AS lo, COALESCE(c.done_at, ?) AS hi, NULL AS seen
             FROM plans p JOIN plan_cycles c ON c.plan_id = p.plan_id
            WHERE p.project_key = ? AND p.cr IN (${list}) AND c.project_key = ? AND c.activated_at IS NOT NULL
           UNION ALL
           SELECT started_at AS lo,
                  CASE WHEN ended_at IS NOT NULL THEN ended_at
                       WHEN ${ORCHESTRATORS} OR ${LAST_SEEN} > ? THEN ?
                       ELSE ${LAST_SEEN} END AS hi,
                  CASE WHEN ended_at IS NOT NULL THEN NULL
                       WHEN ${ORCHESTRATORS} THEN NULL
                       WHEN ${LAST_SEEN} > ? THEN ${LAST_SEEN}
                       ELSE NULL END AS seen
             FROM agent_sessions
            WHERE project_key = ? AND cr IN (${list})
           UNION ALL
           SELECT timestamp AS lo, timestamp AS hi, NULL AS seen FROM events
            WHERE project_key = ? AND ${RUN_KINDS} AND cycle_id IN (${cyclesOfCrs})
           UNION ALL
           SELECT at AS lo, at AS hi, NULL AS seen FROM orchestrator_events WHERE project_key = ? AND cr IN (${list})
           UNION ALL
           SELECT closed_at AS lo, closed_at AS hi, NULL AS seen FROM plans
            WHERE project_key = ? AND cr IN (${list}) AND status = 'closed' AND merge_commit IS NOT NULL
         ) AS r`,
      )
      .get(
        now,
        projectKey,
        ...crs,
        projectKey,
        lost,
        now,
        lost,
        projectKey,
        ...crs,
        projectKey,
        projectKey,
        ...crs,
        projectKey,
        projectKey,
        ...crs,
        projectKey,
        ...crs,
      );
    if (row === null || row.first_at === null || row.last_at === null) return null;
    const atWork =
      row.seen_at === null
        ? undefined
        : { lastSeen: row.seen_at, ...(row.rest_at !== null ? { restLast: row.rest_at } : {}) };
    return { first: row.first_at, last: row.last_at, ...(atWork !== undefined ? { atWork } : {}) };
  }

  function queue(projectKey: string): TimelineCr[] {
    return db
      .query<{ cr: string; wave: string; release: string | null; lifecycle_json: string | null }, [string]>(
        `SELECT cr, wave, release, lifecycle_json FROM queue_entries WHERE project_key = ? ORDER BY seq, cr`,
      )
      .all(projectKey)
      .map((row) => ({
        cr: row.cr,
        wave: row.wave,
        ...(row.release !== null ? { release: row.release } : {}),
        ...(row.lifecycle_json !== null ? { lifecycle: JSON.parse(row.lifecycle_json) as QueueLifecycle } : {}),
      }));
  }

  return {
    project: async (projectKey) => project(projectKey),
    records: async (projectKey, window, reading) => records(projectKey, window, reading),
    reach: async (projectKey) => reach(projectKey),
    extent: async (projectKey, crs, now) => extent(projectKey, crs, now),
    queue: async (projectKey) => queue(projectKey),
  };
}
