// `scripts/release.sh start X.Y.Z` cuts the release branch and records the
// start, so a release cut by the driver needs no separate call.
//
// The contract under test:
//
//   1. it runs `git flow release start X.Y.Z`;
//   2. it records the start through the client — `release-start --label X.Y.Z`
//      with `--commit` set to the NEW branch's HEAD.
//
//   If git flow fails, nothing is recorded and the driver exits non-zero. If
//   the record is refused, the branch stays, and the driver prints the refusal
//   and exits non-zero.
//
// INTEGRATION: each test builds a throwaway git repository under the system
// temp dir with a real `git` and the real `git flow` (no global or system git
// configuration), and spawns the real driver in it. The Crucible client the
// driver reaches is the repository's own `clients/<stack>-crucible.py`, here a
// recorder that writes its argv to a log and answers as a scripted board
// would; the scratch project also declares an unreachable board, so nothing
// can reach a live one. The new branch's HEAD is made to differ from
// develop's by a `post-flow-release-start` hook that commits on the new
// branch, so only the new branch's HEAD satisfies the `--commit` assertion.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "../..");
const RELEASE_SH = join(REPO_ROOT, "scripts", "release.sh");

const VERSION = "1.2.3";
const CEREMONY_AGENT = "release-start-ceremony";
const REFUSAL_ERROR = `release ${VERSION} is not proposed; release-propose it first`;
const REFUSAL_HELP = `release-propose --label ${VERSION} --target <YYYY-MM-DD>`;

/** A recorder is dropped for every stack's client, so the test does not
 *  presuppose which one the driver invokes. */
const STACK_CLIENTS = [
  "bun-crucible.py",
  "python-crucible.py",
  "rust-crucible.py",
  "mvn-crucible.py",
  "arduino-crucible.py",
  "go-crucible.py",
  "eda-crucible.py",
];

/**
 * The recorder client. Appends `client <name> <argv…>` to $START_LOG. Refuses
 * like the real client when no `--agent` is given. With $START_REFUSE=1 it
 * answers the board's not-proposed refusal as the real client relays one —
 * an `ok: false` envelope carrying the board's `error` and `help` — and
 * exits 1; otherwise it answers the started release and exits 0.
 */
const CLIENT_RECORDER = `#!/usr/bin/env python3
import os, sys
argv = sys.argv[1:]
with open(os.environ["START_LOG"], "a", encoding="utf-8") as fh:
    fh.write("client " + os.path.basename(sys.argv[0]) + " " + " ".join(argv) + "\\n")
if "--agent" not in argv or not argv[argv.index("--agent") + 1:]:
    sys.stderr.write("error: agent-identity-required - supply it with --agent <agentId>\\n")
    sys.exit(2)
if os.environ.get("START_REFUSE") == "1":
    print("axi:")
    print("  verb: release-start")
    print("  ok: false")
    print('  error: "${REFUSAL_ERROR}"')
    print("  help[1]: ${REFUSAL_HELP}")
    sys.exit(1)
print("axi:")
print("  verb: release-start")
print("  ok: true")
sys.exit(0)
`;

/** Commits on the branch git flow just created, so its HEAD is not develop's. */
const POST_START_HOOK = `#!/bin/sh
git commit -q --allow-empty -m "bump on the new release branch"
`;

interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  combined: string;
}

interface World {
  dir: string;
  log: string;
  env: Record<string, string>;
}

function writeExecutable(path: string, text: string): void {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

function spawn(cmd: string[], cwd: string, env: Record<string, string>): RunResult {
  const res = Bun.spawnSync({ cmd, cwd, env });
  const stdout = res.stdout.toString();
  const stderr = res.stderr.toString();
  return { stdout, stderr, exitCode: res.exitCode, combined: `${stdout}\n${stderr}` };
}

function git(world: World, args: string[]): string {
  const res = spawn(["git", ...args], world.dir, world.env);
  if (res.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
  return res.stdout.trim();
}

function runRelease(world: World, args: string[], extraEnv: Record<string, string> = {}): RunResult {
  return spawn([RELEASE_SH, ...args], world.dir, { ...world.env, ...extraEnv });
}

function branchExists(world: World, branch: string): boolean {
  return spawn(["git", "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], world.dir, world.env)
    .exitCode === 0;
}

function loggedCalls(world: World): string[] {
  return readFileSync(world.log, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** The value following `flag` in a recorded argv line, or undefined. */
function flagValue(line: string, flag: string): string | undefined {
  const words = line.split(" ");
  const at = words.indexOf(flag);
  return at >= 0 ? words[at + 1] : undefined;
}

describe("release.sh start cuts the release branch and records the start", () => {
  const scratchDirs: string[] = [];

  afterEach(() => {
    while (scratchDirs.length > 0) rmSync(scratchDirs.pop()!, { recursive: true, force: true });
  });

  /** A git-flow-initialised repository on develop, with the recorder clients
   *  and an unreachable board committed, and the post-start hook installed. */
  function makeWorld(): World {
    const root = mkdtempSync(join(tmpdir(), "release-start-driver-"));
    scratchDirs.push(root);
    const dir = join(root, "repo");
    mkdirSync(dir);
    const gitconfig = join(root, "gitconfig");
    writeFileSync(gitconfig, "");
    const log = join(root, "argv.log");
    writeFileSync(log, "");
    const env: Record<string, string> = {
      ...(process.env as Record<string, string>),
      GIT_CONFIG_GLOBAL: gitconfig,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "release-start-test",
      GIT_AUTHOR_EMAIL: "release-start-test@example.invalid",
      GIT_COMMITTER_NAME: "release-start-test",
      GIT_COMMITTER_EMAIL: "release-start-test@example.invalid",
      CRUCIBLE_AGENT: CEREMONY_AGENT,
      START_LOG: log,
    };
    for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "START_REFUSE"]) delete env[name];
    const world: World = { dir, log, env };

    git(world, ["init", "-q"]);
    git(world, ["symbolic-ref", "HEAD", "refs/heads/develop"]);
    mkdirSync(join(dir, "clients"));
    for (const name of STACK_CLIENTS) writeExecutable(join(dir, "clients", name), CLIENT_RECORDER);
    writeFileSync(join(dir, "crucible.toml"), '[client]\nurl = "http://127.0.0.1:1"\n');
    writeFileSync(
      join(dir, ".env"),
      "CRUCIBLE_PROJECT_KEY=9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d\nCRUCIBLE_PROJECT_NAME=release-start-driver\n",
    );
    writeFileSync(join(dir, "package.json"), `{\n  "name": "demo-pkg",\n  "version": "1.2.2"\n}\n`);
    git(world, ["add", "-A"]);
    git(world, ["commit", "-q", "--no-gpg-sign", "-m", "initial"]);
    git(world, ["branch", "master"]);
    git(world, ["flow", "init", "-d"]);
    git(world, ["config", "gitflow.prefix.versiontag", ""]);
    git(world, ["config", "commit.gpgsign", "false"]);
    const hooks = git(world, ["config", "--get", "gitflow.path.hooks"]) || join(dir, ".git", "hooks");
    mkdirSync(hooks, { recursive: true });
    writeExecutable(join(hooks, "post-flow-release-start"), POST_START_HOOK);
    expect(git(world, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("develop");
    return world;
  }

  test("start runs git flow release start, then records the start with the NEW branch's HEAD, and exits 0", () => {
    const world = makeWorld();
    const developHead = git(world, ["rev-parse", "develop"]);

    const res = runRelease(world, ["start", VERSION]);

    expect(res.exitCode, res.combined).toBe(0);
    // git flow ran: the release branch exists and is checked out.
    expect(branchExists(world, `release/${VERSION}`)).toBe(true);
    expect(git(world, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe(`release/${VERSION}`);
    const releaseHead = git(world, ["rev-parse", `release/${VERSION}`]);
    // Fixture premise: the hook moved the new branch past develop.
    expect(releaseHead).not.toBe(developHead);

    const starts = loggedCalls(world).filter((line) => line.split(" ").includes("release-start"));
    expect(starts.length, loggedCalls(world).join("\n")).toBe(1);
    const call = starts[0]!;
    expect(flagValue(call, "--label")).toBe(VERSION);
    expect(flagValue(call, "--commit")).toBe(releaseHead);
    expect(flagValue(call, "--commit")).not.toBe(developHead);
  });

  test("a git flow failure records nothing and exits non-zero; once git flow can cut the branch, the same start records it", () => {
    const world = makeWorld();
    // Another release branch already open: git flow refuses a second one.
    git(world, ["flow", "release", "start", "1.2.2"]);
    git(world, ["checkout", "-q", "develop"]);
    expect(loggedCalls(world)).toEqual([]);

    const refused = runRelease(world, ["start", VERSION]);

    expect(refused.exitCode, refused.combined).not.toBe(0);
    expect(branchExists(world, `release/${VERSION}`)).toBe(false);
    // Nothing recorded: the client was never called at all.
    expect(loggedCalls(world)).toEqual([]);

    // The SAME start, with git flow's obstacle removed, cuts and records —
    // so the silence above was the git flow failure, not a start that never
    // records anything.
    git(world, ["branch", "-D", "release/1.2.2"]);
    const cut = runRelease(world, ["start", VERSION]);

    expect(cut.exitCode, cut.combined).toBe(0);
    expect(branchExists(world, `release/${VERSION}`)).toBe(true);
    const starts = loggedCalls(world).filter((line) => line.split(" ").includes("release-start"));
    expect(starts.length, loggedCalls(world).join("\n")).toBe(1);
    expect(flagValue(starts[0]!, "--label")).toBe(VERSION);
    expect(flagValue(starts[0]!, "--commit")).toBe(git(world, ["rev-parse", `release/${VERSION}`]));
  });

  test("a refused record leaves the branch, prints the refusal and exits non-zero", () => {
    const world = makeWorld();

    const res = runRelease(world, ["start", VERSION], { START_REFUSE: "1" });

    expect(res.exitCode, res.combined).not.toBe(0);
    // The branch stays.
    expect(branchExists(world, `release/${VERSION}`)).toBe(true);
    // The record WAS attempted, once, with the new branch's HEAD.
    const starts = loggedCalls(world).filter((line) => line.split(" ").includes("release-start"));
    expect(starts.length, loggedCalls(world).join("\n")).toBe(1);
    expect(flagValue(starts[0]!, "--commit")).toBe(git(world, ["rev-parse", `release/${VERSION}`]));
    // The refusal is printed.
    expect(res.combined).toContain(REFUSAL_ERROR);
  });

});
