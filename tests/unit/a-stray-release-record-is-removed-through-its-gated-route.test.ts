// A stray release record is removed through the board's own gated route,
// `DELETE /api/v2/projects/<key>/releases/<id>`, and the release read names
// each record's event id so the caller can name the one to remove.
//
// The route is gated exactly as run deletion is, and its checks run in one
// order, nothing removed unless every one passes:
//   1. an unknown project is refused as the other project routes refuse it;
//   2. a project whose `allowRunDeletion` is not true: 403, the run-deletion
//      help (`hints.deletionDisabled`);
//   3. a body without `userApproved: true`: 409, `hints.deletionNeedsApproval`;
//   4. an id that is not a release record (a delivered `release` milestone or a
//      proposal) of that project: 404, `error` `no release record <id> in
//      project <key>` — a run, a gate, another milestone type and another
//      project's release alike.
// On success it answers `{ok: true, removed: {id, version, commit, releasedAt,
// packages, timestamp}}` (each field as `GET …/releases` gives it, an absent
// one absent), and the record is gone from every read.
//
// Every board is `:memory:` and in process (no socket): each request is handed
// to the board's own `fetch`. Releases are recorded through the board's own
// milestone route; the run and the gate, which only need to EXIST as
// non-release events, are written through the store.
import { afterEach, describe, expect, test } from "bun:test";
import { hints } from "../../src/hints.ts";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, postJson, readyProject, send } from "../helpers/run-stream-harness.ts";

const AGENT = "release-remover";
const LABEL = "1.0.0";

interface PackageRef {
  registry: string;
  name: string;
  version: string;
}

interface ReleaseRecord {
  id?: string;
  version?: string;
  commit?: string;
  releasedAt?: number;
  packages?: PackageRef[];
  crs?: string[];
  timestamp: number;
}

interface Answer {
  status: number;
  body: Record<string, unknown>;
}

const PACKAGES: PackageRef[] = [{ registry: "npm", name: "@crucible/board", version: LABEL }];

let handle: BoardHandle | undefined;

afterEach(() => {
  handle?.stop();
  handle = undefined;
});

function board(): BoardHandle {
  handle = bootInProcess();
  return handle;
}

/** A project with the remover registered; deletion allowed only when asked. */
async function project(h: BoardHandle, name: string, allowDeletion: boolean): Promise<string> {
  const key = await readyProject(h, [AGENT], name);
  if (allowDeletion) {
    const res = await send(h, `/api/v2/projects/${key}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ allowRunDeletion: true }),
    });
    expect(res.status, "allowing deletion on the project").toBe(200);
  }
  return key;
}

/** One delivered release, posted at the board's own milestone route; answers its event id. */
async function recordRelease(
  h: BoardHandle,
  key: string,
  fields: { label: string; commit: string; releasedAt?: number; packages?: PackageRef[] },
): Promise<string> {
  const res = await postJson(h, "/api/v2/milestones", {
    projectKey: key,
    agentId: AGENT,
    type: "release",
    label: fields.label,
    commit: fields.commit,
    ...(fields.releasedAt !== undefined ? { releasedAt: fields.releasedAt } : {}),
    ...(fields.packages !== undefined ? { packages: fields.packages } : {}),
  });
  expect(res.status, `recording release ${fields.label}@${fields.commit}: ${JSON.stringify(res.body)}`).toBe(201);
  expect(typeof res.body.event).toBe("string");
  return res.body.event as string;
}

async function releases(h: BoardHandle, key: string): Promise<ReleaseRecord[]> {
  const res = await send(h, `/api/v2/projects/${key}/releases`);
  expect(res.status).toBe(200);
  const body = (await res.json()) as { ok: boolean; releases: ReleaseRecord[] };
  expect(body.ok).toBe(true);
  return body.releases;
}

async function proposals(h: BoardHandle, key: string): Promise<Array<{ label: string; timestamp: number }>> {
  const res = await send(h, `/api/v2/projects/${key}/release-proposals`);
  expect(res.status).toBe(200);
  return ((await res.json()) as { proposals: Array<{ label: string; timestamp: number }> }).proposals;
}

async function removeRelease(
  h: BoardHandle,
  key: string,
  id: string,
  body: Record<string, unknown>,
): Promise<Answer> {
  const res = await send(h, `/api/v2/projects/${key}/releases/${id}`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    parsed = { unparsed: text };
  }
  return { status: res.status, body: parsed };
}

const APPROVED = { userApproved: true, agentId: AGENT };

/** Two records of one label — the stray second one is the shape this route exists to clean up. */
async function twoRecordsOfOneLabel(h: BoardHandle, key: string): Promise<{ kept: string; stray: string }> {
  const kept = await recordRelease(h, key, {
    label: LABEL,
    commit: "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0",
    releasedAt: 1_765_000_000,
    packages: PACKAGES,
  });
  const stray = await recordRelease(h, key, {
    label: LABEL,
    commit: "ffffeeeeddddccccbbbbaaaa9999888877776666",
    releasedAt: 1_765_100_000,
    packages: PACKAGES,
  });
  return { kept, stray };
}

/** Both records still stand: on the release read, and on the by-id read. */
async function expectBothStand(h: BoardHandle, key: string, ids: { kept: string; stray: string }): Promise<void> {
  const commits = (await releases(h, key)).map((r) => r.commit).sort();
  expect(commits).toEqual([
    "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0",
    "ffffeeeeddddccccbbbbaaaa9999888877776666",
  ]);
  expect(h.store.getEvent(ids.kept)).not.toBeNull();
  expect(h.store.getEvent(ids.stray)).not.toBeNull();
}

describe("the release read names each record's event id", () => {
  test("every record on GET …/releases carries the id its milestone was recorded under", async () => {
    const h = board();
    const key = await project(h, "release-ids", false);
    const { kept, stray } = await twoRecordsOfOneLabel(h, key);
    const other = await recordRelease(h, key, { label: "0.9.0", commit: "0909090909090909090909090909090909090909" });

    const byCommit = new Map((await releases(h, key)).map((r) => [r.commit, r.id]));

    expect(byCommit.size).toBe(3);
    expect(byCommit.get("a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0")).toBe(kept);
    expect(byCommit.get("ffffeeeeddddccccbbbbaaaa9999888877776666")).toBe(stray);
    expect(byCommit.get("0909090909090909090909090909090909090909")).toBe(other);
  });
});

describe("a release record is removed with deletion allowed and the user's approval stated", () => {
  test("removing one of two records of a label answers the removed record and leaves the other", async () => {
    const h = board();
    const key = await project(h, "release-remove-one-of-two", true);
    const { kept, stray } = await twoRecordsOfOneLabel(h, key);
    const before = (await releases(h, key)).find((r) => r.commit === "ffffeeeeddddccccbbbbaaaa9999888877776666");
    expect(before).toBeDefined();

    const res = await removeRelease(h, key, stray, APPROVED);

    expect(res.status >= 200 && res.status < 300, `status ${res.status}: ${JSON.stringify(res.body)}`).toBe(true);
    expect(res.body.ok).toBe(true);
    expect(res.body.removed).toEqual({
      id: stray,
      version: LABEL,
      commit: "ffffeeeeddddccccbbbbaaaa9999888877776666",
      releasedAt: 1_765_100_000,
      packages: PACKAGES,
      timestamp: before!.timestamp,
    });

    const after = await releases(h, key);
    expect(after.map((r) => r.commit)).toEqual(["a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0"]);
    expect(after[0]!.id).toBe(kept);
    expect(h.store.getEvent(stray)).toBeNull();
    expect(h.store.getEvent(kept)).not.toBeNull();
  });

  test("a record that carries no ship date and no packages is answered without either", async () => {
    const h = board();
    const key = await project(h, "release-remove-bare", true);
    const id = await recordRelease(h, key, { label: "0.1.0", commit: "0101010101010101010101010101010101010101" });
    const before = (await releases(h, key))[0]!;

    const res = await removeRelease(h, key, id, APPROVED);

    expect(res.status >= 200 && res.status < 300, `status ${res.status}: ${JSON.stringify(res.body)}`).toBe(true);
    expect(res.body.ok).toBe(true);
    expect(res.body.removed).toEqual({
      id,
      version: "0.1.0",
      commit: "0101010101010101010101010101010101010101",
      timestamp: before.timestamp,
    });
    const removed = res.body.removed as Record<string, unknown>;
    expect("releasedAt" in removed).toBe(false);
    expect("packages" in removed).toBe(false);
    expect(await releases(h, key)).toEqual([]);
  });

  test("a proposal is a release record of the project and is removed the same way", async () => {
    const h = board();
    const key = await project(h, "release-remove-proposal", true);
    const { event } = h.store.recordReleaseProposal(key, AGENT, { label: "2.0.0", targetAt: 1_800_000_000 });
    const proposed = (await proposals(h, key)).find((p) => p.label === "2.0.0");
    expect(proposed).toBeDefined();

    const res = await removeRelease(h, key, event.id, APPROVED);

    expect(res.status >= 200 && res.status < 300, `status ${res.status}: ${JSON.stringify(res.body)}`).toBe(true);
    expect(res.body.ok).toBe(true);
    expect(res.body.removed).toEqual({ id: event.id, version: "2.0.0", timestamp: proposed!.timestamp });
    expect((await proposals(h, key)).map((p) => p.label)).toEqual([]);
    expect(h.store.getEvent(event.id)).toBeNull();
  });
});

describe("a release record is not removed unless both gates are open", () => {
  test("a project that does not allow deletion is refused with 403 and the run-deletion help", async () => {
    const h = board();
    const key = await project(h, "release-remove-disabled", false);
    const ids = await twoRecordsOfOneLabel(h, key);

    const res = await removeRelease(h, key, ids.stray, APPROVED);

    expect(res.status).toBe(403);
    expect(res.body.ok).toBe(false);
    expect(res.body.help).toEqual(hints.deletionDisabled);
    await expectBothStand(h, key, ids);
  });

  test("a call that does not state the user's approval is refused with 409 and the approval help", async () => {
    const h = board();
    const key = await project(h, "release-remove-unapproved", true);
    const ids = await twoRecordsOfOneLabel(h, key);

    for (const body of [{ agentId: AGENT }, { userApproved: false, agentId: AGENT }, { userApproved: "true", agentId: AGENT }]) {
      const res = await removeRelease(h, key, ids.stray, body);

      expect(res.status, JSON.stringify(body)).toBe(409);
      expect(res.body.ok).toBe(false);
      expect(res.body.help).toEqual(hints.deletionNeedsApproval);
    }
    await expectBothStand(h, key, ids);
  });

  test("with deletion disallowed and no approval stated, the deletion gate answers first: 403", async () => {
    const h = board();
    const key = await project(h, "release-remove-both-gates", false);
    const ids = await twoRecordsOfOneLabel(h, key);

    const res = await removeRelease(h, key, ids.stray, { agentId: AGENT });

    expect(res.status).toBe(403);
    expect(res.body.help).toEqual(hints.deletionDisabled);
    await expectBothStand(h, key, ids);
  });

  test("both gates answer before the id is looked at: an unknown id is 403, then 409, never 404", async () => {
    const h = board();
    const closed = await project(h, "release-remove-gate-before-id-403", false);
    const unknown = "no-such-event-id";

    const disabled = await removeRelease(h, closed, unknown, APPROVED);
    expect(disabled.status).toBe(403);
    expect(disabled.body.help).toEqual(hints.deletionDisabled);

    const open = await project(h, "release-remove-gate-before-id-409", true);
    const unapproved = await removeRelease(h, open, unknown, { agentId: AGENT });
    expect(unapproved.status).toBe(409);
    expect(unapproved.body.help).toEqual(hints.deletionNeedsApproval);
  });

  test("an unknown project is refused as the other project routes refuse it", async () => {
    const h = board();
    const key = await project(h, "release-remove-known", true);
    const ids = await twoRecordsOfOneLabel(h, key);
    const stranger = crypto.randomUUID();

    const res = await removeRelease(h, stranger, ids.stray, APPROVED);

    expect(res.status).toBe(404);
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toBe(`unknown project: ${stranger}`);
    expect(res.body.help).toEqual(hints.unknownProject);
    await expectBothStand(h, key, ids);
  });
});

describe("an id that is not a release record of the project is refused with 404", () => {
  test("a run, a gate, another milestone type, another project's release and an unknown id are each refused", async () => {
    const h = board();
    const key = await project(h, "release-remove-not-a-release", true);
    const other = await project(h, "release-remove-other-project", true);
    const ids = await twoRecordsOfOneLabel(h, key);

    const run = h.store.recordTestEvent(
      key,
      AGENT,
      { summary: { total: 1, passed: 1, failed: 0, pending: 0, duration_ms: 4 }, tree: [] },
      { tier: "unit" },
    );
    const gate = h.store.recordGateEvent(key, AGENT, { intent: "ship", outcome: "pass", steps: [] });
    const milestone = await postJson(h, "/api/v2/milestones", {
      projectKey: key,
      agentId: AGENT,
      type: "gap-analysis",
      label: LABEL,
    });
    expect(milestone.status, JSON.stringify(milestone.body)).toBe(201);
    const otherMilestoneType = milestone.body.event as string;
    const foreignRelease = await recordRelease(h, other, {
      label: LABEL,
      commit: "abababababababababababababababababababab",
    });

    const cases: Array<[string, string]> = [
      ["a run", run.id],
      ["a gate", gate.id],
      ["another milestone type", otherMilestoneType],
      ["another project's release", foreignRelease],
      ["an unknown id", "no-such-event-id"],
    ];
    for (const [name, id] of cases) {
      const res = await removeRelease(h, key, id, APPROVED);

      expect(res.status, `${name}: ${JSON.stringify(res.body)}`).toBe(404);
      expect(res.body.ok, name).toBe(false);
      expect(res.body.error, name).toBe(`no release record ${id} in project ${key}`);
    }

    expect(h.store.getEvent(run.id)).not.toBeNull();
    expect(h.store.getEvent(gate.id)).not.toBeNull();
    expect(h.store.getEvent(otherMilestoneType)).not.toBeNull();
    expect(h.store.getEvent(foreignRelease)).not.toBeNull();
    expect((await releases(h, other)).map((r) => r.commit)).toEqual(["abababababababababababababababababababab"]);
    await expectBothStand(h, key, ids);
  });
});
