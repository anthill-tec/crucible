// A release gate's record: the `releaseGate` object a `release-gate` milestone
// carries, validated whole, and its runs as the History reads them.
import type { ReleaseGateFinding, ReleaseGateRecord, ReleaseGateStage, RunEvent } from "./types.ts";
import { RELEASE_GATE_STAGES } from "./types.ts";

const OUTCOMES: readonly string[] = ["running", "passed", "stopped"];
const STATUSES: readonly string[] = ["passed", "failed", "skipped", "running"];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/** One stage entry, or the error naming its bad field. `after` is the index of the stage before it. */
function stageOf(raw: unknown, after: number): { stage: ReleaseGateStage; index: number } | string {
  if (!isObject(raw)) return "releaseGate.stages entries must be objects {stage, status, durationMs?, detail?}";
  const index = RELEASE_GATE_STAGES.indexOf(raw.stage as ReleaseGateStage["stage"]);
  if (index < 0) return `releaseGate.stages[].stage must be one of: ${RELEASE_GATE_STAGES.join(", ")}`;
  if (index <= after) return "releaseGate.stages[].stage must follow the stage order, with no repeat";
  if (typeof raw.status !== "string" || !STATUSES.includes(raw.status)) {
    return `releaseGate.stages[].status must be one of: ${STATUSES.join(", ")}`;
  }
  const { durationMs, detail } = raw;
  if (durationMs !== undefined && !(typeof durationMs === "number" && Number.isInteger(durationMs) && durationMs >= 0)) {
    return "releaseGate.stages[].durationMs must be a non-negative integer";
  }
  if (detail !== undefined && typeof detail !== "string") return "releaseGate.stages[].detail must be a string";
  return {
    index,
    stage: {
      stage: RELEASE_GATE_STAGES[index]!,
      status: raw.status as ReleaseGateStage["status"],
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(detail !== undefined ? { detail } : {}),
    },
  };
}

/**
 * The `releaseGate` object of a post, or the error naming its first bad field.
 * Nothing in it is coerced: a field of the wrong kind refuses the whole object.
 */
export function releaseGateRecord(raw: unknown): ReleaseGateRecord | string {
  if (!isObject(raw)) return "releaseGate is required: an object {gateRun, base, outcome, stages, fixes, stopped}";
  if (!isNonEmpty(raw.gateRun)) return "releaseGate.gateRun must be a non-empty string";
  if (!isNonEmpty(raw.base)) return "releaseGate.base must be a non-empty string";
  for (const field of ["baseTag", "noMistakesRun"] as const) {
    if (raw[field] !== undefined && typeof raw[field] !== "string") return `releaseGate.${field} must be a string, or absent`;
  }
  if (raw.head !== undefined && !isNonEmpty(raw.head)) return "releaseGate.head must be a non-empty string, or absent";
  if (typeof raw.outcome !== "string" || !OUTCOMES.includes(raw.outcome)) {
    return `releaseGate.outcome must be one of: ${OUTCOMES.join(", ")}`;
  }
  if (!Array.isArray(raw.stages)) return "releaseGate.stages must be a list";
  const stages: ReleaseGateStage[] = [];
  let after = -1;
  for (const entry of raw.stages) {
    const read = stageOf(entry, after);
    if (typeof read === "string") return read;
    stages.push(read.stage);
    after = read.index;
  }
  if (!Array.isArray(raw.fixes)) return "releaseGate.fixes must be a list of {sha, subject}";
  for (const fix of raw.fixes) {
    if (!isObject(fix) || !isNonEmpty(fix.sha)) return "releaseGate.fixes[].sha must be a non-empty string";
    if (!isNonEmpty(fix.subject)) return "releaseGate.fixes[].subject must be a non-empty string";
  }
  if (!Array.isArray(raw.stopped)) return "releaseGate.stopped must be a list of {id, step, severity, file, description}";
  for (const finding of raw.stopped) {
    if (!isObject(finding)) return "releaseGate.stopped entries must be objects {id, step, severity, file, description}";
    for (const field of ["id", "step", "severity", "file", "description"] as const) {
      if (typeof finding[field] !== "string") return `releaseGate.stopped[].${field} must be a string`;
    }
  }
  return {
    gateRun: raw.gateRun,
    base: raw.base,
    ...(raw.baseTag !== undefined ? { baseTag: raw.baseTag as string } : {}),
    ...(raw.noMistakesRun !== undefined ? { noMistakesRun: raw.noMistakesRun as string } : {}),
    ...(raw.head !== undefined ? { head: raw.head as string } : {}),
    outcome: raw.outcome as ReleaseGateRecord["outcome"],
    stages,
    fixes: (raw.fixes as ReleaseGateRecord["fixes"]).map(({ sha, subject }) => ({ sha, subject })),
    stopped: (raw.stopped as ReleaseGateFinding[]).map(({ id, step, severity, file, description }) => ({
      id,
      step,
      severity,
      file,
      description,
    })),
  };
}

/** One gate run as the History reads it: its newest snapshot, and when that was filed (epoch ms). */
export type ReleaseGateRun = ReleaseGateRecord & { filedAt: number };

/**
 * Every release's gate runs, keyed by label, newest run first, each as its
 * newest snapshot. `records` are the `release-gate` milestones, newest first.
 */
export function releaseGateRuns(records: RunEvent[]): Map<string, ReleaseGateRun[]> {
  const byLabel = new Map<string, ReleaseGateRun[]>();
  const seen = new Set<string>();
  for (const record of records) {
    const gate = record.releaseGate;
    if (record.label === undefined || gate === undefined) continue;
    const runKey = `${record.label}\u0000${gate.gateRun}`;
    if (seen.has(runKey)) continue;
    seen.add(runKey);
    byLabel.set(record.label, [...(byLabel.get(record.label) ?? []), { ...gate, filedAt: record.timestamp }]);
  }
  return byLabel;
}
