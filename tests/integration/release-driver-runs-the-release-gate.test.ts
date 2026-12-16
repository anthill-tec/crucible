// `scripts/release.sh gate X.Y.Z` runs the release gate on the release branch.
//
// The contract under test:
//
//   1. on `release/*`, under the ceremony identity (`--agent <id>`, else
//      `$CRUCIBLE_AGENT`), it runs the repository's own bun client once —
//      `<repo>/clients/bun-crucible.py release-gate --release X.Y.Z --agent <id>`
//      — prints what the client prints, and exits with the client's code;
//   2. off `release/*` (a `hotfix/*` branch included: the gate runs only on
//      release branches) or with no identity, it is refused, and no client is
//      called;
//   3. `--dry-run` prints the command and calls nothing; `--help` lists `gate`.
//
// INTEGRATION: each test builds a throwaway git repository under the system
// temp dir with a real `git` (no global or system git configuration) and
// spawns the real driver in it. Every stack's client in the repository's
// `clients/` is a recorder that logs its argv and answers as a scripted gate
// would, so the test does not presuppose which client the driver calls and
// nothing can reach a board.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "../..");
const RELEASE_SH = join(REPO_ROOT, "scripts", "release.sh");

const VERSION = "1.2.3";
const CEREMONY_AGENT = "release-gate-ceremony";
const FLAG_AGENT = "release-gate-from-flag";

const STACK_CLIENTS = [
  "bun-crucible.py",
  "python-crucible.py",
  "rust-crucible.py",
  "mvn-crucible.py",
  "arduino-crucible.py",
  "go-crucible.py",
  "eda-crucible.py",
];

/** The envelope lines the recorder prints for each scripted outcome. */
const PASSED_LINES = ["axi:", "  verb: release-gate", "  ok: true", "  outcome: passed", "  gateRun: gr-recorded-passed"];
const STOPPED_LINES = [
  "axi:",
  "  verb: release-gate",
  "  ok: false",
  "  outcome: stopped",
  "  stoppedAt: review",
  "  gateRun: gr-recorded-stopped",
];

/**
 * The recorder client. Appends `client <name> <argv…>` to $GATE_LOG. Refuses
 * like the real client when no `--agent` is given. With $GATE_OUTCOME=stopped
 * it prints a stopped gate's envelope and exits 1; otherwise a passed gate's,
 * exiting 0.
 */
const CLIENT_RECORDER = `#!/usr/bin/env python3
import os, sys
argv = sys.argv[1:]
with open(os.environ["GATE_LOG"], "a", encoding="utf-8") as fh:
    fh.write("client " + os.path.basename(sys.argv[0]) + " " + " ".join(argv) + "\\n")
if "--agent" not in argv or not argv[argv.index("--agent") + 1:]:
    sys.stderr.write("error: agent-identity-required - supply it with --agent <agentId>\\n")
    sys.exit(2)
if os.environ.get("GATE_OUTCOME") == "stopped":
    print(${JSON.stringify(STOPPED_LINES.join("\n"))})
    sys.exit(1)
print(${JSON.stringify(PASSED_LINES.join("\n"))})
sys.exit(0)
`;

interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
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
  return { stdout: res.stdout.toString(), stderr: res.stderr.toString(), exitCode: res.exitCode };
}

function git(world: World, args: string[]): string {
  const res = spawn(["git", ...args], world.dir, world.env);
  if (res.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
  return res.stdout.trim();
}

function loggedCalls(world: World): string[] {
  return readFileSync(world.log, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

describe("release.sh gate runs the release gate on the release branch", () => {
  const scratchDirs: string[] = [];

  afterEach(() => {
    while (scratchDirs.length > 0) rmSync(scratchDirs.pop()!, { recursive: true, force: true });
  });

  /** A repository with the recorder clients committed, on `branch`. */
  function makeWorld(branch = `release/${VERSION}`): World {
    const root = mkdtempSync(join(tmpdir(), "release-gate-driver-"));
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
      GIT_AUTHOR_NAME: "release-gate-test",
      GIT_AUTHOR_EMAIL: "release-gate-test@example.invalid",
      GIT_COMMITTER_NAME: "release-gate-test",
      GIT_COMMITTER_EMAIL: "release-gate-test@example.invalid",
      CRUCIBLE_AGENT: CEREMONY_AGENT,
      GATE_LOG: log,
    };
    for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GATE_OUTCOME"]) delete env[name];
    const world: World = { dir, log, env };

    git(world, ["init", "-q"]);
    git(world, ["symbolic-ref", "HEAD", "refs/heads/develop"]);
    mkdirSync(join(dir, "clients"));
    for (const name of STACK_CLIENTS) writeExecutable(join(dir, "clients", name), CLIENT_RECORDER);
    writeFileSync(join(dir, "package.json"), `{\n  "name": "scratch",\n  "version": "${VERSION}"\n}\n`);
    git(world, ["add", "-A"]);
    git(world, ["commit", "-q", "-m", "initial"]);
    if (branch !== "develop") git(world, ["checkout", "-q", "-b", branch]);
    return world;
  }

  function gate(world: World, args: string[] = [], env: Record<string, string> = {}): RunResult {
    return spawn([RELEASE_SH, "gate", VERSION, ...args], world.dir, { ...world.env, ...env });
  }

  test("a passed gate: the bun client runs release-gate once under the ceremony identity, its envelope is printed and the exit is 0", () => {
    const world = makeWorld();

    const res = gate(world);

    expect(loggedCalls(world)).toEqual([
      `client bun-crucible.py release-gate --release ${VERSION} --agent ${CEREMONY_AGENT}`,
    ]);
    expect(res.stdout).toContain(PASSED_LINES.join("\n"));
    expect(res.exitCode).toBe(0);
  });

  test("a stopped gate: the client's stopped envelope is printed and the driver exits 1, the client's own code", () => {
    const world = makeWorld();

    const res = gate(world, [], { GATE_OUTCOME: "stopped" });

    expect(loggedCalls(world)).toEqual([
      `client bun-crucible.py release-gate --release ${VERSION} --agent ${CEREMONY_AGENT}`,
    ]);
    expect(res.stdout).toContain(STOPPED_LINES.join("\n"));
    expect(res.exitCode).toBe(1);
  });

  test("an --agent flag is the identity the gate runs under, over $CRUCIBLE_AGENT", () => {
    const world = makeWorld();

    const res = gate(world, ["--agent", FLAG_AGENT]);

    expect(res.exitCode).toBe(0);
    expect(loggedCalls(world)).toEqual([`client bun-crucible.py release-gate --release ${VERSION} --agent ${FLAG_AGENT}`]);
  });

  test("on a hotfix branch the gate is refused, naming release branches as the only place it runs, and no client is called", () => {
    const world = makeWorld(`hotfix/${VERSION}`);

    const res = gate(world);

    expect(res.exitCode).not.toBe(0);
    expect(res.stderr).toContain("ERROR:");
    expect(res.stderr).toContain("release/*");
    expect(res.stderr).not.toContain("release/* or hotfix/*");
    expect(loggedCalls(world)).toEqual([]);
  });

  test("on develop the gate is refused and no client is called", () => {
    const world = makeWorld("develop");

    const res = gate(world);

    expect(res.exitCode).not.toBe(0);
    expect(res.stderr).toContain("ERROR:");
    expect(res.stderr).toContain("release/*");
    expect(loggedCalls(world)).toEqual([]);
  });

  test("with no --agent and no $CRUCIBLE_AGENT the gate is refused, naming both sources, and no client is called", () => {
    const world = makeWorld();
    const env = { ...world.env };
    delete env.CRUCIBLE_AGENT;

    const res = spawn([RELEASE_SH, "gate", VERSION], world.dir, env);

    expect(res.exitCode).not.toBe(0);
    expect(res.stderr).toContain("--agent");
    expect(res.stderr).toContain("CRUCIBLE_AGENT");
    expect(res.stderr).not.toContain("unknown subcommand");
    expect(loggedCalls(world)).toEqual([]);
  });

  test("--dry-run prints the client command it would run and calls nothing", () => {
    const world = makeWorld();

    const res = gate(world, ["--dry-run"]);

    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain(
      `${join(git(world, ["rev-parse", "--show-toplevel"]), "clients", "bun-crucible.py")} release-gate --release ${VERSION} --agent ${CEREMONY_AGENT}`,
    );
    expect(loggedCalls(world)).toEqual([]);
  });

  test("--help lists the gate subcommand", () => {
    const res = spawn([RELEASE_SH, "--help"], REPO_ROOT, { ...(process.env as Record<string, string>) });

    expect(res.exitCode).toBe(0);
    expect(res.stdout).toMatch(/^ {2}gate <X\.Y\.Z>/m);
  });
});
