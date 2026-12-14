// A provenance repair names the release it corrects by that release's commit.
//
// `POST /api/v2/milestones` with `type: "release"` and `repairProvenance: true`
// corrects a release the board already holds. The repair matches only a
// DELIVERED record of its label whose stored `commit` equals the posted
// `commit`, exactly. A repair that matches nothing — no commit posted, or a
// commit none of the label's records carries — is refused with HTTP 409 and
// writes nothing:
//
//   error       `release <label> repair refused: no recorded release of <label>
//               has commit <commit>` (with no commit posted: `has the commit it
//               names (none was given)`), then `; it holds <c1>, <c2>` — the
//               held commits in record order — or `; it holds no delivered
//               release` when the label holds none, or `; it holds <n>
//               delivered release(s), none with a commit` when it holds some
//               but none stores a commit;
//   heldCommits the stored commits of the label's delivered records, in record
//               order, records without a commit left out (possibly empty);
//   help        ["milestone --type release --label <label> --repair-provenance
//               --commit <sha> …"], `<label>` filled in and `<sha>` literal.
//
// A repair posted with no `label` names no recorded release either, and is
// refused the same way: `error` `release repair refused: no label was given,
// so it names no recorded release`, `heldCommits: []`, and the same help with
// `<label>` left literal.
//
// Before this rule a repair that matched nothing fell through to an ordinary
// insert, and the label then held a SECOND record beside the one it meant to
// correct. A repair that DOES match still corrects that record, and an
// ordinary (non-repair) release post still behaves as it did; both are pinned
// at the end, since the matching code is the code that changes.
//
// "Nothing was written" is read off the board's own record read
// (`GET …/milestones?type=release`, every release record, delivered or not),
// compared whole before and after. The fixtures plant a label's records in
// the same order `GET …/releases` answers them (newest ship first), so record
// order is one order here.
//
// Driven through the real router in process (`bootInProcess`, no socket, a
// ":memory:" store, a manual scheduler so no real timer is armed).
import { afterEach, describe, expect, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import type { LiveFrameScheduler } from "../../src/store.ts";
import { bootInProcess, getJson, postJson, readyProject } from "../helpers/run-stream-harness.ts";
import type { Answer } from "../helpers/run-stream-harness.ts";

/** A clock and a timer the test owns: nothing it arms ever fires on its own. */
class ManualScheduler implements LiveFrameScheduler {
  private nextHandle = 1;
  private readonly timers = new Map<number, () => void>();
  now = (): number => 1_800_000_000_000;
  setTimeout = (fn: () => void): number => {
    const handle = this.nextHandle;
    this.nextHandle += 1;
    this.timers.set(handle, fn);
    return handle;
  };
  clearTimeout = (handle: unknown): void => {
    this.timers.delete(handle as number);
  };
}

const CEREMONY = "release-ceremony-1";
const LABEL = "1.0.0";
/** The commit the label's newest-shipped record is held under. */
const NEWER_COMMIT = "a".repeat(40);
/** The commit of a second, older-shipped record of the same label. */
const OLDER_COMMIT = "b".repeat(40);
/** A commit no record of any label carries. */
const UNKNOWN_COMMIT = "c".repeat(40);
const NEWER_SHIP = Date.UTC(2026, 11, 10, 12, 0, 0) / 1000;
const OLDER_SHIP = Date.UTC(2026, 11, 1, 12, 0, 0) / 1000;
const REPAIR_SHIP = Date.UTC(2026, 11, 11, 9, 0, 0) / 1000;
const NEWER_CRS = ["SHIPPED-1", "SHIPPED-2"];
const NEWER_PACKAGES = [{ registry: "npm", name: "subject-pkg", version: LABEL }];

let handle: BoardHandle | undefined;

afterEach(() => {
  handle?.stop();
  handle = undefined;
});

async function boardWithProject(name: string): Promise<{ h: BoardHandle; key: string }> {
  const h = bootInProcess(":memory:", { scheduler: new ManualScheduler() });
  handle = h;
  const key = await readyProject(h, [CEREMONY], name);
  return { h, key };
}

interface ReleaseFields {
  label?: string;
  commit?: string;
  releasedAt?: number;
  targetAt?: number;
  crs?: readonly string[];
  packages?: ReadonlyArray<{ registry: string; name: string; version: string }>;
  repair?: boolean;
}

/** One release post at the board's own milestone route. */
function postRelease(h: BoardHandle, key: string, fields: ReleaseFields): Promise<Answer> {
  return postJson(h, "/api/v2/milestones", {
    projectKey: key,
    agentId: CEREMONY,
    type: "release",
    label: fields.label ?? LABEL,
    ...(fields.commit !== undefined ? { commit: fields.commit } : {}),
    ...(fields.releasedAt !== undefined ? { releasedAt: fields.releasedAt } : {}),
    ...(fields.targetAt !== undefined ? { targetAt: fields.targetAt } : {}),
    ...(fields.crs !== undefined ? { crs: fields.crs } : {}),
    ...(fields.packages !== undefined ? { packages: fields.packages } : {}),
    ...(fields.repair === true ? { repairProvenance: true } : {}),
  });
}

/** Record a release the fixture needs, and prove the board took it. */
async function plant(h: BoardHandle, key: string, fields: ReleaseFields): Promise<void> {
  const answer = await postRelease(h, key, fields);
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
}

interface ReleaseBrief {
  version?: string;
  commit?: string;
  releasedAt?: number;
  crs?: string[];
  packages?: unknown[];
  timestamp: number;
}

async function releases(h: BoardHandle, key: string): Promise<ReleaseBrief[]> {
  const body = await getJson(h, `/api/v2/projects/${key}/releases`);
  return body.releases as ReleaseBrief[];
}

/** Every release record the project holds, delivered or planned, as bytes. */
async function releaseRecords(h: BoardHandle, key: string): Promise<string> {
  const body = await getJson(h, `/api/v2/projects/${key}/milestones?type=release`);
  return JSON.stringify(body.milestones);
}

/** The fixed help a refused repair answers, with the label filled in. */
function repairHelp(label: string): string[] {
  return [`milestone --type release --label ${label} --repair-provenance --commit <sha> …`];
}

/** The refusal's three fields, read off the answer. */
function refusal(answer: Answer): { ok: unknown; error: unknown; heldCommits: unknown; help: unknown } {
  const { ok, error, heldCommits, help } = answer.body;
  return { ok, error, heldCommits, help };
}

describe("a provenance repair that matches no recorded release is refused and writes nothing", () => {
  test("a repair posted with no commit, for a label holding one delivered release, is refused 409 naming that release's commit, and the label keeps its one record", async () => {
    const { h, key } = await boardWithProject("repair-without-commit");
    await plant(h, key, { commit: NEWER_COMMIT, releasedAt: NEWER_SHIP, crs: NEWER_CRS, packages: NEWER_PACKAGES });
    const before = await releaseRecords(h, key);

    const answer = await postRelease(h, key, { releasedAt: REPAIR_SHIP, crs: NEWER_CRS, repair: true });

    expect(answer.status, JSON.stringify(answer.body)).toBe(409);
    expect(refusal(answer)).toEqual({
      ok: false,
      error:
        `release ${LABEL} repair refused: no recorded release of ${LABEL} has the commit it names ` +
        `(none was given); it holds ${NEWER_COMMIT}`,
      heldCommits: [NEWER_COMMIT],
      help: repairHelp(LABEL),
    });
    expect(answer.body.event).toBeUndefined();
    expect(await releaseRecords(h, key)).toBe(before);
    const mine = (await releases(h, key)).filter((r) => r.version === LABEL);
    expect(mine.length).toBe(1);
    expect(mine[0]!.commit).toBe(NEWER_COMMIT);
    expect(mine[0]!.packages).toEqual(NEWER_PACKAGES);
  });

  test("a repair whose commit matches none of a label's two delivered releases is refused, naming both held commits in record order, and writes nothing", async () => {
    const { h, key } = await boardWithProject("repair-unknown-commit");
    await plant(h, key, { commit: NEWER_COMMIT, releasedAt: NEWER_SHIP, crs: NEWER_CRS });
    await plant(h, key, { commit: OLDER_COMMIT, releasedAt: OLDER_SHIP });
    // The precondition record order rests on: the read answers newest ship
    // first, which is also the order the two were recorded in.
    expect((await releases(h, key)).map((r) => r.commit)).toEqual([NEWER_COMMIT, OLDER_COMMIT]);
    const before = await releaseRecords(h, key);

    const answer = await postRelease(h, key, {
      commit: UNKNOWN_COMMIT,
      releasedAt: REPAIR_SHIP,
      crs: NEWER_CRS,
      repair: true,
    });

    expect(answer.status, JSON.stringify(answer.body)).toBe(409);
    expect(refusal(answer)).toEqual({
      ok: false,
      error:
        `release ${LABEL} repair refused: no recorded release of ${LABEL} has commit ${UNKNOWN_COMMIT}; ` +
        `it holds ${NEWER_COMMIT}, ${OLDER_COMMIT}`,
      heldCommits: [NEWER_COMMIT, OLDER_COMMIT],
      help: repairHelp(LABEL),
    });
    expect(await releaseRecords(h, key)).toBe(before);
    expect((await releases(h, key)).filter((r) => r.version === LABEL).length).toBe(2);
  });

  test("a label's record that stores no commit is left out of the commits a refused repair names", async () => {
    const { h, key } = await boardWithProject("repair-commitless-record");
    await plant(h, key, { commit: NEWER_COMMIT, releasedAt: NEWER_SHIP });
    await plant(h, key, { releasedAt: OLDER_SHIP });
    expect((await releases(h, key)).filter((r) => r.version === LABEL).length).toBe(2);
    const before = await releaseRecords(h, key);

    const answer = await postRelease(h, key, { commit: UNKNOWN_COMMIT, releasedAt: REPAIR_SHIP, repair: true });

    expect(answer.status, JSON.stringify(answer.body)).toBe(409);
    expect(refusal(answer)).toEqual({
      ok: false,
      error:
        `release ${LABEL} repair refused: no recorded release of ${LABEL} has commit ${UNKNOWN_COMMIT}; ` +
        `it holds ${NEWER_COMMIT}`,
      heldCommits: [NEWER_COMMIT],
      help: repairHelp(LABEL),
    });
    expect(await releaseRecords(h, key)).toBe(before);
  });

  test("a repair posted with no commit does not match a record that stores no commit either: it is refused with no held commits and writes nothing", async () => {
    const { h, key } = await boardWithProject("repair-commitless-against-commitless");
    await plant(h, key, { releasedAt: OLDER_SHIP, crs: NEWER_CRS });
    const before = await releaseRecords(h, key);

    const answer = await postRelease(h, key, { releasedAt: REPAIR_SHIP, crs: NEWER_CRS, repair: true });

    expect(answer.status, JSON.stringify(answer.body)).toBe(409);
    expect(answer.body.ok).toBe(false);
    expect(answer.body.heldCommits).toEqual([]);
    expect(answer.body.help).toEqual(repairHelp(LABEL));
    expect(String(answer.body.error)).toStartWith(
      `release ${LABEL} repair refused: no recorded release of ${LABEL} has the commit it names (none was given)`,
    );
    expect(await releaseRecords(h, key)).toBe(before);
  });

  test("a repair for a label the project has never recorded is refused with no held commits, says the label holds no delivered release, and records nothing", async () => {
    const { h, key } = await boardWithProject("repair-unrecorded-label");
    // Another label's release: its commit must not leak into this label's refusal.
    await plant(h, key, { commit: NEWER_COMMIT, releasedAt: NEWER_SHIP });
    const before = await releaseRecords(h, key);

    const answer = await postRelease(h, key, {
      label: "2.0.0",
      commit: UNKNOWN_COMMIT,
      releasedAt: REPAIR_SHIP,
      repair: true,
    });

    expect(answer.status, JSON.stringify(answer.body)).toBe(409);
    expect(refusal(answer)).toEqual({
      ok: false,
      error:
        `release 2.0.0 repair refused: no recorded release of 2.0.0 has commit ${UNKNOWN_COMMIT}; ` +
        "it holds no delivered release",
      heldCommits: [],
      help: repairHelp("2.0.0"),
    });
    expect(await releaseRecords(h, key)).toBe(before);
    expect((await releases(h, key)).map((r) => r.version)).toEqual([LABEL]);
  });

  test("a repair for a label held only as an undelivered plan is refused as holding no delivered release, and the plan stays a plan", async () => {
    const { h, key } = await boardWithProject("repair-planned-label");
    const planned = await postRelease(h, key, { label: "3.0.0", targetAt: Date.UTC(2027, 0, 15) / 1000 });
    expect(planned.status, JSON.stringify(planned.body)).toBe(201);
    expect(await releases(h, key)).toEqual([]);
    const before = await releaseRecords(h, key);

    const answer = await postRelease(h, key, {
      label: "3.0.0",
      commit: UNKNOWN_COMMIT,
      releasedAt: REPAIR_SHIP,
      repair: true,
    });

    expect(answer.status, JSON.stringify(answer.body)).toBe(409);
    expect(refusal(answer)).toEqual({
      ok: false,
      error:
        `release 3.0.0 repair refused: no recorded release of 3.0.0 has commit ${UNKNOWN_COMMIT}; ` +
        "it holds no delivered release",
      heldCommits: [],
      help: repairHelp("3.0.0"),
    });
    expect(await releaseRecords(h, key)).toBe(before);
    expect(await releases(h, key)).toEqual([]);
  });
});

describe("a repair that names no label, or whose label holds no release with a commit, is refused in its own words", () => {
  test("a repair posted with no label is refused 409 before anything is written, naming no held commit, its help leaving the label to fill in", async () => {
    const { h, key } = await boardWithProject("repair-without-label");
    await plant(h, key, { commit: NEWER_COMMIT, releasedAt: NEWER_SHIP, crs: NEWER_CRS });
    const before = await releaseRecords(h, key);

    // The commit is the held record's own; with no label it still names none.
    const answer = await postJson(h, "/api/v2/milestones", {
      projectKey: key,
      agentId: CEREMONY,
      type: "release",
      commit: NEWER_COMMIT,
      releasedAt: REPAIR_SHIP,
      crs: NEWER_CRS,
      repairProvenance: true,
    });

    expect(answer.status, JSON.stringify(answer.body)).toBe(409);
    expect(refusal(answer)).toEqual({
      ok: false,
      error: "release repair refused: no label was given, so it names no recorded release",
      heldCommits: [],
      help: repairHelp("<label>"),
    });
    expect(await releaseRecords(h, key)).toBe(before);
    expect((await releases(h, key)).map((r) => r.commit)).toEqual([NEWER_COMMIT]);
  });

  test("a repair for a label whose two delivered releases store no commit is refused as holding two delivered releases none with a commit, and writes nothing", async () => {
    const { h, key } = await boardWithProject("repair-label-without-commits");
    await plant(h, key, { releasedAt: NEWER_SHIP });
    await plant(h, key, { releasedAt: OLDER_SHIP });
    expect((await releases(h, key)).filter((r) => r.version === LABEL)).toHaveLength(2);
    const before = await releaseRecords(h, key);

    const answer = await postRelease(h, key, { commit: UNKNOWN_COMMIT, releasedAt: REPAIR_SHIP, repair: true });

    expect(answer.status, JSON.stringify(answer.body)).toBe(409);
    expect(refusal(answer)).toEqual({
      ok: false,
      error:
        `release ${LABEL} repair refused: no recorded release of ${LABEL} has commit ${UNKNOWN_COMMIT}; ` +
        "it holds 2 delivered release(s), none with a commit",
      heldCommits: [],
      help: repairHelp(LABEL),
    });
    expect(await releaseRecords(h, key)).toBe(before);
  });
});

describe("a repair that matches a recorded release, and an ordinary release post, are unchanged", () => {
  test("a repair naming the older of a label's two held commits corrects that record alone", async () => {
    const { h, key } = await boardWithProject("repair-matches-one-of-two");
    await plant(h, key, { commit: NEWER_COMMIT, releasedAt: NEWER_SHIP, crs: NEWER_CRS });
    await plant(h, key, { commit: OLDER_COMMIT, releasedAt: OLDER_SHIP });
    const untouched = JSON.stringify((await releases(h, key)).find((r) => r.commit === NEWER_COMMIT));

    // A repair writes the packages it carries; it writes no crs.
    const corrected = [{ registry: "npm", name: "subject-pkg", version: "0.9.9" }];
    const answer = await postRelease(h, key, { commit: OLDER_COMMIT, packages: corrected, repair: true });

    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    expect(answer.body.ok).toBe(true);
    expect(answer.body.changed).toBe(true);
    const mine = (await releases(h, key)).filter((r) => r.version === LABEL);
    expect(mine.map((r) => r.commit)).toEqual([NEWER_COMMIT, OLDER_COMMIT]);
    expect(mine[1]!.packages).toEqual(corrected);
    expect(mine[1]!.releasedAt).toBe(OLDER_SHIP);
    expect(JSON.stringify(mine[0])).toBe(untouched);
  });

  test("an ordinary release post whose commit matches no held record still records a second release of the label", async () => {
    const { h, key } = await boardWithProject("ordinary-post-new-commit");
    await plant(h, key, { commit: NEWER_COMMIT, releasedAt: NEWER_SHIP, crs: NEWER_CRS });

    const answer = await postRelease(h, key, { commit: OLDER_COMMIT, releasedAt: OLDER_SHIP });

    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    expect(answer.body.ok).toBe(true);
    expect(answer.body.heldCommits).toBeUndefined();
    const mine = (await releases(h, key)).filter((r) => r.version === LABEL);
    expect(mine.map((r) => r.commit)).toEqual([NEWER_COMMIT, OLDER_COMMIT]);
  });
});
