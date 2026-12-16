// `scripts/release.sh finish X.Y.Z --dry-run` on a release branch reads the
// release gate's newest run from a LIVE board through the repository's REAL
// client, and finishes only on the HEAD that run passed on.
//
// The contract under test, end to end:
//
//   - the board holds a proposed release X.Y.Z and `release-gate` milestones
//     filed under it through its own API (`POST /api/v2/milestones`), each
//     carrying the commit it was filed on as `releaseGate.head`;
//   - `finish` asks the real `clients/python-crucible.py release-gate
//     --release X.Y.Z --status --format json` for the newest run, and:
//       passed on HEAD          → accepted: the dry run prints its git-flow plan;
//       stopped                 → refused, naming the stage it stopped at;
//       passed on another commit → refused, naming both commits;
//     a refusal names `scripts/release.sh gate X.Y.Z` and changes nothing.
//
// The halves `release-finish-needs-a-passed-gate.test.ts` (finish against a
// client that answers a fixed JSON object) and the client's own status read
// each prove one side of the seam; this file drives both sides at once.
//
// SAFETY: the board is in process on an OS-assigned port (`port: 0`) over a
// per-test throwaway db — never port 3849/3850, never a real board's db —
// stopped through its own handle. The repository is a scratch git repo on a
// `release/X.Y.Z` branch with no remote; every finish is `--dry-run`, so no
// git-flow, no push and no gh is run, and nothing runs a real no-mistakes.
// Its `clients/` entries are symlinks to the checkout's real clients, so the
// client's install dir is the scratch repo, whose own `crucible.toml` names
// the board (proven through the fleet's resolver by `declareClientBoard`).
//
// The finish is spawned ASYNCHRONOUSLY: a synchronous spawn blocks the event
// loop, and the in-process board could never answer the client's read.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer, type ServerHandle } from "../../src/server.ts";
import { declareClientBoard } from "../helpers/client-board.ts";
import { CLIENT_SOURCE_DIR } from "../helpers/test-install.ts";

const REPO_ROOT = join(import.meta.dir, "../..");
const RELEASE_SH = join(REPO_ROOT, "scripts", "release.sh");

const VERSION = "9.9.9";
const AGENT_ID = "release-gate-e2e-1";
const GATE_COMMAND = `scripts/release.sh gate ${VERSION}`;
const FLOW_PLAN = `git flow release finish -m "Release ${VERSION}" ${VERSION}`;

/** A commit the scratch repo never holds. */
const OTHER_HEAD = "0123456789abcdef0123456789abcdef01234567";

const STAGES = ["intent", "rebase", "review", "test", "document", "lint", "release-checks", "verification"];

interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

interface Repo {
  root: string;
  env: Record<string, string>;
  git(args: string[]): string;
}

describe("finish reads the release gate from a live board through the real client", () => {
  let handle: ServerHandle | undefined;
  const scratch: string[] = [];

  afterEach(() => {
    handle?.stop();
    handle = undefined;
    for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** An in-process board on an OS-assigned port over a throwaway db. */
  function boot(): string {
    const dir = mkdtempSync(join(tmpdir(), "release-gate-e2e-db-"));
    scratch.push(dir);
    handle = startServer({ port: 0, dbPath: join(dir, "crucible.db") });
    return `http://localhost:${handle.server.port}`;
  }

  async function postJson(base: string, path: string, body: unknown): Promise<Response> {
    return fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  /** A project, its registered orchestrator, and release VERSION proposed. */
  async function seedRelease(base: string): Promise<string> {
    const created = await postJson(base, "/api/v2/projects", { name: "release-gate-e2e" });
    expect(created.status).toBe(200);
    const key = ((await created.json()) as { project: { key: string } }).project.key;
    const reg = await postJson(base, "/api/v2/agents/register", { projectKey: key, agentId: AGENT_ID, role: "ORCHESTRATOR" });
    expect(reg.status).toBe(200);
    const proposed = await postJson(base, `/api/v2/projects/${key}/release-proposals`, {
      projectKey: key,
      agentId: AGENT_ID,
      label: VERSION,
      targetAt: 1_798_761_600,
    });
    expect(proposed.status).toBe(200);
    return key;
  }

  /** Files one `release-gate` snapshot under VERSION through the board's API. */
  async function fileGate(
    base: string,
    key: string,
    gate: { outcome: "passed" | "stopped"; head: string; failedStage?: string },
  ): Promise<void> {
    const failedAt = gate.failedStage === undefined ? STAGES.length : STAGES.indexOf(gate.failedStage);
    const stages = STAGES.slice(0, Math.min(failedAt + 1, STAGES.length)).map((stage, i) => ({
      stage,
      status: i === failedAt ? "failed" : "passed",
      durationMs: 1_000,
    }));
    const res = await postJson(base, "/api/v2/milestones", {
      projectKey: key,
      agentId: AGENT_ID,
      type: "release-gate",
      label: VERSION,
      releaseGate: {
        gateRun: "gr-e2e-1",
        base: "master",
        head: gate.head,
        outcome: gate.outcome,
        stages,
        fixes: [],
        stopped: [],
      },
    });
    expect(res.status).toBe(201);
  }

  /** A scratch git repo on `release/VERSION`, its notes and manifest committed
   *  for VERSION, its `clients/` the real clients, pointed at `base`'s `key`. */
  function makeRepo(base: string, key: string): Repo {
    const root = mkdtempSync(join(tmpdir(), "release-gate-e2e-repo-"));
    scratch.push(root);
    const home = join(root, ".home");
    mkdirSync(home);
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? "",
      HOME: home,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Release E2E",
      GIT_AUTHOR_EMAIL: "release-e2e@example.invalid",
      GIT_COMMITTER_NAME: "Release E2E",
      GIT_COMMITTER_EMAIL: "release-e2e@example.invalid",
      CRUCIBLE_AGENT: AGENT_ID,
      PY_CRUCIBLE_PROJECT_DIR: root,
    };
    const git = (args: string[]): string => {
      const res = Bun.spawnSync({ cmd: ["git", ...args], cwd: root, env, stdout: "pipe", stderr: "pipe" });
      if (res.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${res.stderr.toString()}`);
      return res.stdout.toString().trim();
    };

    git(["init", "-q", "-b", "master"]);
    git(["config", "gitflow.prefix.versiontag", ""]);
    writeFileSync(join(root, ".gitignore"), ".home/\nclients/\n.env\ncrucible.toml\n");
    writeFileSync(join(root, "package.json"), `{\n  "name": "scratch",\n  "version": "${VERSION}"\n}\n`);
    writeFileSync(
      join(root, "CHANGELOG.md"),
      `# Changelog\n\n## [${VERSION}] - 2026-12-01\n\n### Fixed\n\n- The release this repo finishes.\n`,
    );
    git(["add", ".gitignore", "package.json", "CHANGELOG.md"]);
    git(["commit", "-q", "-m", "scratch release"]);
    git(["checkout", "-q", "-b", `release/${VERSION}`]);

    const clients = join(root, "clients");
    mkdirSync(clients);
    for (const entry of readdirSync(CLIENT_SOURCE_DIR)) symlinkSync(join(CLIENT_SOURCE_DIR, entry), join(clients, entry));
    writeFileSync(join(root, ".env"), `CRUCIBLE_PROJECT_KEY=${key}\n`);
    declareClientBoard(base, root);
    return { root, env, git };
  }

  /** `release.sh finish VERSION --dry-run` in the repo, spawned async. */
  async function finish(repo: Repo): Promise<RunResult> {
    const proc = Bun.spawn({
      cmd: ["bash", RELEASE_SH, "finish", VERSION, "--dry-run"],
      cwd: repo.root,
      env: repo.env,
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdout = await new Response(proc.stdout).text();
    const stderr = await new Response(proc.stderr).text();
    return { exitCode: await proc.exited, stdout, stderr };
  }

  /** The repo's refs and tree, to prove a refusal changed nothing. */
  function state(repo: Repo): string {
    return [repo.git(["show-ref"]), repo.git(["tag"]), repo.git(["status", "--porcelain"])].join("\n--\n");
  }

  test("a gate that passed on HEAD is accepted: the dry run prints its git-flow plan", async () => {
    const base = boot();
    const key = await seedRelease(base);
    const repo = makeRepo(base, key);
    const head = repo.git(["rev-parse", "HEAD"]);
    await fileGate(base, key, { outcome: "passed", head });

    const res = await finish(repo);

    expect(res.stderr).not.toContain(GATE_COMMAND);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain(FLOW_PLAN);
    expect(repo.git(["rev-parse", "HEAD"])).toBe(head);
  });

  test("a gate that stopped is refused, naming the stage it stopped at, and nothing changes", async () => {
    const base = boot();
    const key = await seedRelease(base);
    const repo = makeRepo(base, key);
    const head = repo.git(["rev-parse", "HEAD"]);
    await fileGate(base, key, { outcome: "stopped", head, failedStage: "review" });
    const before = state(repo);

    const res = await finish(repo);

    expect(res.exitCode).not.toBe(0);
    expect(res.stderr).toContain("stopped at review");
    expect(res.stderr).toContain(GATE_COMMAND);
    expect(res.stdout).not.toContain(FLOW_PLAN);
    expect(state(repo)).toBe(before);
  });

  test("a gate that passed on another commit is refused, naming both commits, and nothing changes", async () => {
    const base = boot();
    const key = await seedRelease(base);
    const repo = makeRepo(base, key);
    const head = repo.git(["rev-parse", "HEAD"]);
    await fileGate(base, key, { outcome: "passed", head: OTHER_HEAD });
    const before = state(repo);

    const res = await finish(repo);

    expect(res.exitCode).not.toBe(0);
    expect(res.stderr).toContain(OTHER_HEAD.slice(0, 7));
    expect(res.stderr).toContain(head.slice(0, 7));
    expect(res.stderr).toContain(GATE_COMMAND);
    expect(res.stdout).not.toContain(FLOW_PLAN);
    expect(state(repo)).toBe(before);
  });
});
