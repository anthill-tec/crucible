// `scripts/release.sh finish X.Y.Z` on a release branch refuses a release
// whose newest release gate did not pass on the HEAD it finishes.
//
// The contract under test:
//
//   - `finish` reads the gate's result through the repository's own client:
//     `<repo>/clients/python-crucible.py release-gate --release X.Y.Z --status
//     --format json`, answered as one JSON object `{ok, outcome, head,
//     stoppedAt, …}`;
//   - it reads it after the identity and notes guards, and before it commits
//     the aligned package.json;
//   - it goes on only when `ok` is true, `outcome` is `passed` and `head` is
//     `git rev-parse HEAD`;
//   - otherwise it refuses — non-zero, no commit, no git-flow call, under
//     `--dry-run` too — naming `scripts/release.sh gate X.Y.Z`: no record; a
//     run that stopped (named by its `stoppedAt`) or is still running; a run
//     that passed on another commit (both shas named) or recorded no commit
//     (said so); a client that fails,
//     cannot reach the board or answers nothing readable (fail closed);
//   - on a `hotfix/*` branch there is no gate to read: no status call is made
//     and the finish is not refused for it.
//
// INTEGRATION: each test builds a throwaway git repository under the system
// temp dir with a real `git`, and spawns the real driver in it. A recording
// `git-flow` stub is first on PATH and the repository has no remote, so no
// finish leaves the machine. The repository's `clients/python-crucible.py` is
// committed with it — a scripted status reader that logs each call (its argv
// and the HEAD it was made at) and answers the outcome $GATE_STATUS names.
// Its package.json is one version behind, so the alignment WOULD commit if it
// ran: "no new commit" is a real observation.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "../..");
const RELEASE_SH = join(REPO_ROOT, "scripts", "release.sh");

const VERSION = "1.2.3";
const STALE_VERSION = "1.2.2";
const CEREMONY_AGENT = "release-finish-gate-test";
/** A commit the gate passed on that is not the release branch's HEAD. */
const OTHER_HEAD = "5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f";
const GATE_COMMAND = `scripts/release.sh gate ${VERSION}`;
const STATUS_ARGV = ["release-gate", "--release", VERSION, "--status", "--format", "json"];

const GIT_IDENTITY_ENV = {
  GIT_AUTHOR_NAME: "release-finish-gate-test",
  GIT_AUTHOR_EMAIL: "release-finish-gate-test@example.invalid",
  GIT_COMMITTER_NAME: "release-finish-gate-test",
  GIT_COMMITTER_EMAIL: "release-finish-gate-test@example.invalid",
};

const MODES: ReadonlyArray<readonly [string, string[]]> = [
  ["a real finish", []],
  ["a --dry-run finish", ["--dry-run"]],
];

const DATED_CHANGELOG = `# Changelog\n\n## [${VERSION}] - 2026-12-16\n\n### Fixed\n\n- The release this world finishes.\n`;
const UNDATED_CHANGELOG = `# Changelog\n\n## [${VERSION}]\n\n### Fixed\n\n- The release this world finishes.\n`;

/**
 * The scripted status reader. Appends one JSON line {argv, head} per call to
 * $GATE_LOG, then answers by $GATE_STATUS:
 *   passed / stopped / running — `ok: true`, that outcome, on HEAD;
 *   elsewhere   — `ok: true`, passed, on OTHER_HEAD;
 *   headless    — `ok: true`, passed, no `head` (a record filed before gate
 *                 records carried one);
 *   none        — `ok: false`, no record for the release, exit 1;
 *   unreachable — `ok: false`, the board cannot be reached, exit 1;
 *   crash       — nothing on stdout, a traceback on stderr, exit 1;
 *   garbage     — text that is not JSON, exit 0.
 */
const STATUS_CLIENT = `#!/usr/bin/env python3
import json, os, subprocess, sys
argv = sys.argv[1:]
head = subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
with open(os.environ["GATE_LOG"], "a", encoding="utf-8") as fh:
    fh.write(json.dumps({"argv": argv, "head": head}) + "\\n")
release = argv[argv.index("--release") + 1] if "--release" in argv[:-1] else ""
status = os.environ.get("GATE_STATUS", "passed")
run = {"ok": True, "release": release, "gateRun": "gr-scripted-1", "filedAt": 1797768000000}
if status in ("passed", "running"):
    print(json.dumps({**run, "outcome": status, "head": head}))
elif status == "stopped":
    print(json.dumps({**run, "outcome": "stopped", "head": head, "stoppedAt": "review"}))
elif status == "elsewhere":
    print(json.dumps({**run, "outcome": "passed", "head": ${JSON.stringify(OTHER_HEAD)}}))
elif status == "headless":
    print(json.dumps({**run, "outcome": "passed"}))
elif status == "none":
    print(json.dumps({"ok": False, "error": "no release-gate record for release " + release,
                      "help": ["release-gate --release " + release + " --agent <id>"]}))
    sys.exit(1)
elif status == "unreachable":
    print(json.dumps({"ok": False, "error": "cannot reach the board at http://127.0.0.1:1"}))
    sys.exit(1)
elif status == "crash":
    sys.stderr.write("Traceback (most recent call last):\\n  RuntimeError: scripted crash\\n")
    sys.exit(1)
else:
    print("this is not json")
sys.exit(0)
`;

interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

interface Snapshot {
  branch: string;
  head: string;
  master: string;
  tags: string;
  porcelain: string;
  packageJson: string;
}

interface StatusCall {
  argv: string[];
  head: string;
}

interface WorldSpec {
  branch?: string;
  changelog?: string;
  /** Commit no `clients/python-crucible.py` at all. */
  noClient?: boolean;
}

interface World {
  dir: string;
  snapshot(): Snapshot;
  flowCalls(): string[];
  statusCalls(): StatusCall[];
  finish(args: string[], opts?: { status?: string; agent?: string | null }): RunResult;
  git(args: string[]): string;
}

function packageJsonText(version: string): string {
  return `{\n  "name": "scratch",\n  "version": "${version}"\n}\n`;
}

function lines(path: string): string[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l.length > 0);
}

describe("finish refuses a release whose newest gate did not pass on its HEAD", () => {
  const scratch: string[] = [];

  afterEach(() => {
    for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function makeWorld(spec: WorldSpec = {}): World {
    const root = mkdtempSync(join(tmpdir(), "release-finish-gate-"));
    scratch.push(root);
    const dir = join(root, "repo");
    const bin = join(root, "bin");
    const flowLog = join(root, "git-flow.log");
    const statusLog = join(root, "status.log");
    mkdirSync(dir);
    mkdirSync(bin);
    writeFileSync(flowLog, "");
    writeFileSync(statusLog, "");
    const gitconfig = join(root, "gitconfig");
    writeFileSync(gitconfig, "");
    writeFileSync(join(bin, "git-flow"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${flowLog}"\nexit 0\n`);
    chmodSync(join(bin, "git-flow"), 0o755);
    const pathDirs = [bin, ...(process.env.PATH ?? "").split(":").filter((d) => d.length > 0)];
    const baseEnv: Record<string, string> = {
      ...(process.env as Record<string, string>),
      ...GIT_IDENTITY_ENV,
      // No global or system git configuration: no remote, no url rewrite.
      GIT_CONFIG_GLOBAL: gitconfig,
      GIT_CONFIG_NOSYSTEM: "1",
      PATH: pathDirs.join(":"),
      GATE_LOG: statusLog,
    };
    for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "CRUCIBLE_AGENT", "GATE_STATUS"]) {
      delete baseEnv[name];
    }

    const git = (args: string[]): string => {
      const res = Bun.spawnSync({ cmd: ["git", ...args], cwd: dir, env: baseEnv });
      if (res.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr.toString()}`);
      return res.stdout.toString();
    };

    git(["init", "-q"]);
    git(["symbolic-ref", "HEAD", "refs/heads/master"]);
    writeFileSync(join(dir, "package.json"), packageJsonText(STALE_VERSION));
    writeFileSync(join(dir, "CHANGELOG.md"), spec.changelog ?? DATED_CHANGELOG);
    if (spec.noClient !== true) {
      mkdirSync(join(dir, "clients"));
      writeFileSync(join(dir, "clients", "python-crucible.py"), STATUS_CLIENT);
      chmodSync(join(dir, "clients", "python-crucible.py"), 0o755);
    }
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "initial"]);
    git(["checkout", "-q", "-b", spec.branch ?? `release/${VERSION}`]);
    git(["config", "gitflow.prefix.versiontag", ""]);

    return {
      dir,
      git,
      snapshot(): Snapshot {
        return {
          branch: git(["rev-parse", "--abbrev-ref", "HEAD"]).trim(),
          head: git(["rev-parse", "HEAD"]).trim(),
          master: git(["rev-parse", "refs/heads/master"]).trim(),
          tags: git(["tag", "--list"]),
          porcelain: git(["status", "--porcelain"]),
          packageJson: readFileSync(join(dir, "package.json"), "utf8"),
        };
      },
      flowCalls: () => lines(flowLog),
      statusCalls: () => lines(statusLog).map((l) => JSON.parse(l) as StatusCall),
      finish(args, opts = {}): RunResult {
        const env: Record<string, string> = { ...baseEnv, GATE_STATUS: opts.status ?? "passed" };
        const agent = opts.agent === undefined ? CEREMONY_AGENT : opts.agent;
        if (agent !== null) env.CRUCIBLE_AGENT = agent;
        const res = Bun.spawnSync({ cmd: [RELEASE_SH, "finish", VERSION, ...args], cwd: dir, env });
        return { stdout: res.stdout.toString(), stderr: res.stderr.toString(), exitCode: res.exitCode };
      },
    };
  }

  /** A gate refusal: non-zero, naming the gate to run, and nothing written, merged or run. */
  function expectGateRefusal(world: World, before: Snapshot, res: RunResult): void {
    expect(res.exitCode).not.toBe(0);
    expect(res.stderr).toContain("ERROR:");
    expect(res.stderr).toContain(GATE_COMMAND);
    expect(res.stdout).not.toContain("git flow");
    expect(res.stdout).not.toContain("git push");
    expect(world.snapshot()).toEqual(before);
    expect(world.snapshot().packageJson).toBe(packageJsonText(STALE_VERSION));
    expect(world.flowCalls()).toEqual([]);
  }

  // -- a gate that passed on HEAD --------------------------------------------

  test("a gate passed on HEAD: the status is read once, before the package.json commit, and the dry-run finish prints its plan", () => {
    const world = makeWorld();
    const before = world.snapshot();

    const res = world.finish(["--dry-run"]);

    expect(world.statusCalls()).toEqual([{ argv: STATUS_ARGV, head: before.head }]);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain(`git flow release finish -m "Release ${VERSION}" ${VERSION}`);
    expect(res.stderr).not.toContain(GATE_COMMAND);
    expect(world.flowCalls()).toEqual([]);
  });

  // -- refusals ---------------------------------------------------------------

  test.each(MODES)("%s is refused when the board holds no release gate for the release", (_mode, args) => {
    const world = makeWorld();
    const before = world.snapshot();

    const res = world.finish(args, { status: "none" });

    expectGateRefusal(world, before, res);
    expect(world.statusCalls()).toEqual([{ argv: STATUS_ARGV, head: before.head }]);
  });

  test.each(MODES)("%s is refused when the newest gate stopped, naming the stage it stopped at", (_mode, args) => {
    const world = makeWorld();
    const before = world.snapshot();

    const res = world.finish(args, { status: "stopped" });

    expectGateRefusal(world, before, res);
    expect(res.stderr).toContain("review");
    expect(world.statusCalls().length).toBe(1);
  });

  test.each(MODES)("%s is refused when the newest gate is still running", (_mode, args) => {
    const world = makeWorld();
    const before = world.snapshot();

    const res = world.finish(args, { status: "running" });

    expectGateRefusal(world, before, res);
    expect(world.statusCalls().length).toBe(1);
  });

  test.each(MODES)("%s is refused when the gate passed on another commit, naming both commits", (_mode, args) => {
    const world = makeWorld();
    const before = world.snapshot();

    const res = world.finish(args, { status: "elsewhere" });

    expectGateRefusal(world, before, res);
    expect(res.stderr).toContain(OTHER_HEAD.slice(0, 7));
    expect(res.stderr).toContain(before.head.slice(0, 7));
  });

  test.each(MODES)("%s is refused when the passed gate recorded no commit, saying so", (_mode, args) => {
    const world = makeWorld();
    const before = world.snapshot();

    const res = world.finish(args, { status: "headless" });

    expectGateRefusal(world, before, res);
    expect(res.stderr).toContain("recorded no commit");
    expect(res.stderr).not.toContain("None");
  });

  test.each(MODES)("%s is refused when the client cannot reach the board", (_mode, args) => {
    const world = makeWorld();
    const before = world.snapshot();

    const res = world.finish(args, { status: "unreachable" });

    expectGateRefusal(world, before, res);
  });

  test.each(MODES)("%s is refused when the client fails with nothing on stdout", (_mode, args) => {
    const world = makeWorld();
    const before = world.snapshot();

    const res = world.finish(args, { status: "crash" });

    expectGateRefusal(world, before, res);
  });

  test.each(MODES)("%s is refused when the client answers something that is not JSON", (_mode, args) => {
    const world = makeWorld();
    const before = world.snapshot();

    const res = world.finish(args, { status: "garbage" });

    expectGateRefusal(world, before, res);
  });

  test.each(MODES)("%s is refused when the repository has no client to read the gate through", (_mode, args) => {
    const world = makeWorld({ noClient: true });
    const before = world.snapshot();

    const res = world.finish(args);

    expectGateRefusal(world, before, res);
  });

  // -- the guard's place among the guards -------------------------------------

  test("the gate is read only once the identity guard passes", () => {
    const world = makeWorld();
    const before = world.snapshot();

    const refused = world.finish(["--dry-run"], { agent: null });

    expect(refused.exitCode).not.toBe(0);
    expect(refused.stderr).toContain("--agent");
    expect(world.statusCalls()).toEqual([]);
    expect(world.snapshot()).toEqual(before);

    const accepted = world.finish(["--dry-run"]);

    expect(accepted.exitCode).toBe(0);
    expect(world.statusCalls()).toEqual([{ argv: STATUS_ARGV, head: before.head }]);
  });

  test("the gate is read only once the notes guard passes", () => {
    const world = makeWorld({ changelog: UNDATED_CHANGELOG });
    const before = world.snapshot();

    const refused = world.finish(["--dry-run"]);

    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain("CHANGELOG.md");
    expect(refused.stderr).not.toContain(GATE_COMMAND);
    expect(world.statusCalls()).toEqual([]);
    expect(world.snapshot()).toEqual(before);

    writeFileSync(join(world.dir, "CHANGELOG.md"), DATED_CHANGELOG);
    world.git(["commit", "-q", "-am", "date the notes"]);
    const dated = world.snapshot();

    const accepted = world.finish(["--dry-run"]);

    expect(accepted.exitCode).toBe(0);
    expect(world.statusCalls()).toEqual([{ argv: STATUS_ARGV, head: dated.head }]);
  });

  // -- hotfixes ---------------------------------------------------------------

  test("a hotfix finish reads no gate and is not refused for one: its dry run prints the hotfix plan", () => {
    const world = makeWorld({ branch: `hotfix/${VERSION}` });

    const res = world.finish(["--dry-run"], { status: "none" });

    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain(`git flow hotfix finish -m "Release ${VERSION}" ${VERSION}`);
    expect(res.stderr).not.toContain(GATE_COMMAND);
    expect(world.statusCalls()).toEqual([]);
  });
});
