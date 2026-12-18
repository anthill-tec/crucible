// `scripts/release.sh check X.Y.Z` runs, in one place, the checks `finish`
// makes before it merges a release:
//
// - the release notes: a dated `## [X.Y.Z] - YYYY-MM-DD` section with notes
//   under it, in CHANGELOG.md as committed at HEAD;
// - the tag prefix: `gitflow.prefix.versiontag` set, and empty;
// - the version source: package.json, as committed, stating X.Y.Z;
// - the install guide: in each `<!-- install-guide:… -->` region of the
//   README, every `crucible-axi …` command is one the repository's own
//   `crucible_axi.cli` parser accepts (parsed, never run). Other tools'
//   commands are not checked, and a README with no region, or no README, has
//   nothing to check.
//
// `check` writes nothing, so it needs no agent. Like every driver subcommand
// it runs only on a release/* or hotfix/* branch, and it exits non-zero on the
// first failing check, naming the check and why on stderr. `finish` makes the
// same checks; for a package.json behind the release it still aligns the
// manifest itself first.
//
// Every test drives the real script by its absolute path against a throwaway
// git repository: a `release/9.9.9` branch carrying a ready release (dated
// notes, package.json at 9.9.9, the empty tag prefix, a README whose marked
// regions name only commands the parser accepts) and a copy of this
// repository's `crucible_axi` package, which the install-guide check imports
// from the repository root. Each failing case spoils exactly one check. A
// recording `git-flow` stub sits first on PATH, so no `finish` ever runs
// git-flow for real; `finish` runs only under --dry-run here.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { installPassedReleaseGateClient } from "../helpers/passed-release-gate-client.ts";

const REPO_ROOT = join(import.meta.dir, "../..");
const RELEASE_SH = join(REPO_ROOT, "scripts", "release.sh");
const CRUCIBLE_AXI_PACKAGE = join(REPO_ROOT, "crucible_axi");

/** The release every world is ready to ship. */
const VERSION = "9.9.9";
/** A manifest version behind the release. */
const STALE_VERSION = "0.0.1";
/** The identity a `finish` reports under; `check` is never given one. */
const CEREMONY_AGENT = "release-check-test";
/** Scripts and subprocesses spawn several interpreters per run. */
const TIMEOUT_MS = 30_000;

const GIT_IDENTITY_ENV = {
  GIT_AUTHOR_NAME: "release-check-test",
  GIT_AUTHOR_EMAIL: "release-check-test@example.com",
  GIT_COMMITTER_NAME: "release-check-test",
  GIT_COMMITTER_EMAIL: "release-check-test@example.com",
};

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const EARLIER_SECTION = `## [${STALE_VERSION}] - 2026-09-01\n\n### Fixed\n\n- An earlier release.\n`;
const DATED_SECTION = `## [${VERSION}] - 2026-10-21\n\n### Fixed\n\n- The release being checked.\n`;

const CHANGELOG_READY = `# Changelog\n\n${DATED_SECTION}\n${EARLIER_SECTION}`;
const CHANGELOG_WITHOUT_SECTION = `# Changelog\n\n${EARLIER_SECTION}`;
const CHANGELOG_UNDATED = `# Changelog\n\n## [${VERSION}]\n\n### Fixed\n\n- The release being checked.\n\n${EARLIER_SECTION}`;
const CHANGELOG_EMPTY_SECTION = `# Changelog\n\n## [${VERSION}] - 2026-10-21\n${EARLIER_SECTION}`;

function packageJsonText(version: string): string {
  return `{\n  "name": "demo-pkg",\n  "private": true,\n  "version": "${version}"\n}\n`;
}

/** One marked install-guide region holding a shell block of `commands`. */
function region(name: string, commands: string[]): string {
  return [
    `<!-- install-guide:${name} -->`,
    "",
    "```sh",
    ...commands,
    "```",
    "",
    `<!-- /install-guide:${name} -->`,
  ].join("\n");
}

/** A README of prose and the given marked regions, in order. */
function readme(...regions: string[]): string {
  return ["# Demo", "", "A scratch project for the release check.", "", ...regions.flatMap((r) => [r, ""])].join("\n");
}

/** Commands of the project's own CLI that its parser accepts. */
const ACCEPTED_INSTALL = [
  "crucible-axi install",
  "crucible-axi install --target-dir /opt/crucible-demo --force --no-service",
];
const ACCEPTED_SERVE = ["crucible-axi serve --host 127.0.0.1 --port 3999", "crucible-axi uninstall --purge"];

/** Other tools' commands, some with arguments no parser of ours would accept. */
const OTHER_TOOLS = [
  "curl -fsSL https://example.invalid/install.sh | sh",
  "uv tool install crucible-axi --python 3.14",
  "uv frobnicate --no-such-uv-flag",
  "pip install --no-such-pip-flag crucible-axi",
];

const README_READY = readme(region("install", [...OTHER_TOOLS, ...ACCEPTED_INSTALL]), region("serve", ACCEPTED_SERVE));

/** The ready README with `bad` added to its SECOND region, so every region is read. */
function readmeWithBadCommand(bad: string): string {
  return readme(region("install", [...OTHER_TOOLS, ...ACCEPTED_INSTALL]), region("serve", [...ACCEPTED_SERVE, bad]));
}

const UNKNOWN_VERB_COMMAND = "crucible-axi frobnicate";
const UNKNOWN_OPTION_COMMAND = "crucible-axi install --bogus-flag";

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

function runGit(args: string[], cwd: string): RunResult {
  const res = Bun.spawnSync({ cmd: ["git", ...args], cwd, env: { ...process.env, ...GIT_IDENTITY_ENV } });
  return { stdout: res.stdout.toString(), stderr: res.stderr.toString(), exitCode: res.exitCode };
}

function git(args: string[], cwd: string): string {
  const res = runGit(args, cwd);
  if (res.exitCode !== 0) throw new Error(`scratch setup: git ${args.join(" ")} failed: ${res.stderr}`);
  return res.stdout;
}

/** Everything a check must leave exactly as it found it. */
interface Snapshot {
  branch: string;
  head: string;
  tags: string;
  porcelain: string;
  packageJson: string;
  changelog: string | null;
  readme: string | null;
}

interface WorldSpec {
  /** release/9.9.9 unless stated. */
  branch?: string;
  /** The committed CHANGELOG.md; `null` commits none. Ready notes unless stated. */
  changelog?: string | null;
  /** The committed package.json version; 9.9.9 unless stated. */
  manifestVersion?: string;
  /** The committed README.md; `null` commits none. The ready README unless stated. */
  readme?: string | null;
  /** `gitflow.prefix.versiontag`: `null` leaves it unset. Empty unless stated. */
  tagPrefix?: string | null;
}

interface World {
  dir: string;
  snapshot(): Snapshot;
  flowCalls(): string[];
  /** `release.sh check 9.9.9`, with no --agent and no $CRUCIBLE_AGENT. */
  check(): RunResult;
  /** `release.sh finish 9.9.9 --dry-run`, under the ceremony identity. */
  finishDryRun(): RunResult;
}

function readOrNull(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

describe("release.sh check runs the release's checks in one place, writing nothing", () => {
  const scratch: string[] = [];

  afterEach(() => {
    for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function makeWorld(spec: WorldSpec = {}): World {
    const root = mkdtempSync(join(tmpdir(), "release-check-"));
    scratch.push(root);
    const dir = join(root, "repo");
    const bin = join(root, "bin");
    const flowLog = join(root, "git-flow.log");
    mkdirSync(dir);
    mkdirSync(bin);
    writeFileSync(flowLog, "");
    writeFileSync(join(bin, "git-flow"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${flowLog}"\nexit 0\n`);
    chmodSync(join(bin, "git-flow"), 0o755);

    const branch = spec.branch ?? `release/${VERSION}`;
    const changelog = spec.changelog === undefined ? CHANGELOG_READY : spec.changelog;
    const readmeText = spec.readme === undefined ? README_READY : spec.readme;
    const tagPrefix = spec.tagPrefix === undefined ? "" : spec.tagPrefix;

    git(["init", "-q"], dir);
    git(["symbolic-ref", "HEAD", "refs/heads/master"], dir);
    // The repository's own CLI package, imported from the repository root.
    cpSync(CRUCIBLE_AXI_PACKAGE, join(dir, "crucible_axi"), {
      recursive: true,
      filter: (src) => basename(src) !== "__pycache__",
    });
    // As in the real repository: an interpreter's byte-code cache is not a
    // change to the release.
    writeFileSync(join(dir, ".gitignore"), "__pycache__/\n");
    writeFileSync(join(dir, "package.json"), packageJsonText(spec.manifestVersion ?? VERSION));
    if (changelog !== null) writeFileSync(join(dir, "CHANGELOG.md"), changelog);
    if (readmeText !== null) writeFileSync(join(dir, "README.md"), readmeText);
    // The repository's client answers that the release gate passed on HEAD, so
    // a `finish` reaches the checks it shares with `check`.
    mkdirSync(join(dir, "clients"));
    installPassedReleaseGateClient(join(dir, "clients"));
    git(["add", "-A"], dir);
    git(["commit", "-q", "-m", "initial"], dir);
    git(["checkout", "-q", "-b", branch], dir);
    if (tagPrefix !== null) git(["config", "gitflow.prefix.versiontag", tagPrefix], dir);

    const pathDirs = [bin, ...(process.env.PATH ?? "").split(":").filter((d) => d.length > 0)];

    function run(args: string[], agent: string | null): RunResult {
      const env: Record<string, string | undefined> = { ...process.env, ...GIT_IDENTITY_ENV, PATH: pathDirs.join(":") };
      delete env.CRUCIBLE_AGENT;
      if (agent !== null) env.CRUCIBLE_AGENT = agent;
      const res = Bun.spawnSync({ cmd: [RELEASE_SH, ...args], cwd: dir, env });
      return { stdout: res.stdout.toString(), stderr: res.stderr.toString(), exitCode: res.exitCode };
    }

    return {
      dir,
      snapshot(): Snapshot {
        return {
          branch: git(["rev-parse", "--abbrev-ref", "HEAD"], dir).trim(),
          head: git(["rev-parse", "HEAD"], dir).trim(),
          tags: git(["tag", "--list"], dir),
          porcelain: git(["status", "--porcelain"], dir),
          packageJson: readFileSync(join(dir, "package.json"), "utf8"),
          changelog: readOrNull(join(dir, "CHANGELOG.md")),
          readme: readOrNull(join(dir, "README.md")),
        };
      },
      flowCalls(): string[] {
        return readFileSync(flowLog, "utf8")
          .split("\n")
          .filter((l) => l.length > 0);
      },
      check(): RunResult {
        return run(["check", VERSION], null);
      },
      finishDryRun(): RunResult {
        return run(["finish", VERSION, "--dry-run"], CEREMONY_AGENT);
      },
    };
  }

  /** A passing check: exit 0, no refusal, nothing written or committed. */
  function expectPassed(world: World, before: Snapshot, res: RunResult): void {
    expect({ exitCode: res.exitCode, stderr: res.stderr }).toEqual({ exitCode: 0, stderr: expect.any(String) });
    expect(res.stderr).not.toContain("ERROR:");
    expect(world.snapshot()).toEqual(before);
    expect(world.flowCalls()).toEqual([]);
  }

  /** A failed check: non-zero through the driver's error(), not its branch
   *  refusal, and nothing written or committed. */
  function expectRefused(world: World, before: Snapshot, res: RunResult): void {
    expect(res.exitCode).not.toBe(0);
    expect(res.stderr).toContain("ERROR:");
    expect(res.stderr).not.toContain("must be run on a release/* or hotfix/* branch");
    expect(res.stderr).not.toContain("unknown subcommand");
    expect(world.snapshot()).toEqual(before);
    expect(world.flowCalls()).toEqual([]);
  }

  // -- a ready release passes ------------------------------------------------

  test(
    "check 9.9.9 passes a ready release on release/9.9.9 and leaves HEAD and the working tree exactly as they were",
    () => {
      const world = makeWorld();
      const before = world.snapshot();
      expect(before.porcelain).toBe("");
      expectPassed(world, before, world.check());
    },
    TIMEOUT_MS,
  );

  test(
    "check 9.9.9 passes a ready release on hotfix/9.9.9 too",
    () => {
      const world = makeWorld({ branch: `hotfix/${VERSION}` });
      const before = world.snapshot();
      expect(before.branch).toBe(`hotfix/${VERSION}`);
      expectPassed(world, before, world.check());
    },
    TIMEOUT_MS,
  );

  // -- the release notes -----------------------------------------------------

  test.each([
    ["has no 9.9.9 section", CHANGELOG_WITHOUT_SECTION],
    ["has an undated 9.9.9 heading", CHANGELOG_UNDATED],
    ["has a dated 9.9.9 heading with no notes under it", CHANGELOG_EMPTY_SECTION],
  ])(
    "check 9.9.9 refuses a release whose committed CHANGELOG.md %s, naming the release notes",
    (_case, changelog) => {
      const world = makeWorld({ changelog });
      const before = world.snapshot();
      const res = world.check();
      expectRefused(world, before, res);
      expect(res.stderr).toContain("CHANGELOG.md");
      expect(res.stderr).toContain(`## [${VERSION}] - `);
    },
    TIMEOUT_MS,
  );

  test(
    "check 9.9.9 refuses a release with no CHANGELOG.md committed, naming the release notes",
    () => {
      const world = makeWorld({ changelog: null });
      const before = world.snapshot();
      const res = world.check();
      expectRefused(world, before, res);
      expect(res.stderr).toContain("CHANGELOG.md");
      expect(res.stderr).toContain(`## [${VERSION}] - `);
    },
    TIMEOUT_MS,
  );

  test(
    "check 9.9.9 refuses dated notes that are only in the working tree, not committed, and leaves the edit uncommitted",
    () => {
      const world = makeWorld({ changelog: CHANGELOG_WITHOUT_SECTION });
      writeFileSync(join(world.dir, "CHANGELOG.md"), CHANGELOG_READY);
      const before = world.snapshot();
      expect(before.porcelain).toBe(" M CHANGELOG.md\n");
      const res = world.check();
      expectRefused(world, before, res);
      expect(res.stderr).toContain("CHANGELOG.md");
      expect(res.stderr).toContain(`## [${VERSION}] - `);
      expect(git(["show", "HEAD:CHANGELOG.md"], world.dir)).toBe(CHANGELOG_WITHOUT_SECTION);
    },
    TIMEOUT_MS,
  );

  // -- the version source ----------------------------------------------------

  test(
    "check 9.9.9 refuses a package.json behind the release, naming `scripts/release.sh set-version 9.9.9`, and neither aligns nor commits it",
    () => {
      const world = makeWorld({ manifestVersion: STALE_VERSION });
      const before = world.snapshot();
      const res = world.check();
      expectRefused(world, before, res);
      expect(res.stderr).toContain("package.json");
      expect(res.stderr).toContain(`scripts/release.sh set-version ${VERSION}`);
      expect(world.snapshot().packageJson).toBe(packageJsonText(STALE_VERSION));
      expect(git(["show", "HEAD:package.json"], world.dir)).toBe(packageJsonText(STALE_VERSION));
    },
    TIMEOUT_MS,
  );

  test(
    "check 9.9.9 refuses a package.json at 9.9.9 only in the working tree while the committed one is behind",
    () => {
      const world = makeWorld({ manifestVersion: STALE_VERSION });
      writeFileSync(join(world.dir, "package.json"), packageJsonText(VERSION));
      const before = world.snapshot();
      expect(before.porcelain).toBe(" M package.json\n");
      const res = world.check();
      expectRefused(world, before, res);
      expect(res.stderr).toContain("package.json");
      expect(res.stderr).toContain(`scripts/release.sh set-version ${VERSION}`);
    },
    TIMEOUT_MS,
  );

  // -- the tag prefix --------------------------------------------------------

  test(
    "check 9.9.9 refuses an unset gitflow.prefix.versiontag, naming it and the fix",
    () => {
      const world = makeWorld({ tagPrefix: null });
      const before = world.snapshot();
      const res = world.check();
      expectRefused(world, before, res);
      expect(res.stderr).toContain("gitflow.prefix.versiontag");
      expect(res.stderr).toContain('git config gitflow.prefix.versiontag ""');
      expect(runGit(["config", "--get", "gitflow.prefix.versiontag"], world.dir).exitCode).toBe(1);
    },
    TIMEOUT_MS,
  );

  test(
    "check 9.9.9 refuses a gitflow.prefix.versiontag that is not empty, naming it and the fix",
    () => {
      const world = makeWorld({ tagPrefix: "v" });
      const before = world.snapshot();
      const res = world.check();
      expectRefused(world, before, res);
      expect(res.stderr).toContain("gitflow.prefix.versiontag");
      expect(res.stderr).toContain('git config gitflow.prefix.versiontag ""');
      expect(git(["config", "--get", "gitflow.prefix.versiontag"], world.dir)).toBe("v\n");
    },
    TIMEOUT_MS,
  );

  // -- the install guide -----------------------------------------------------

  test(
    "check 9.9.9 refuses a README region naming `crucible-axi frobnicate`, an unknown verb, naming the install guide and the command",
    () => {
      const world = makeWorld({ readme: readmeWithBadCommand(UNKNOWN_VERB_COMMAND) });
      const before = world.snapshot();
      const res = world.check();
      expectRefused(world, before, res);
      expect(res.stderr).toMatch(/install[- ]guide/i);
      expect(res.stderr).toContain(UNKNOWN_VERB_COMMAND);
    },
    TIMEOUT_MS,
  );

  test(
    "check 9.9.9 refuses a README region naming `crucible-axi install --bogus-flag`, a known verb with an unknown option, naming the install guide and the option",
    () => {
      const world = makeWorld({ readme: readmeWithBadCommand(UNKNOWN_OPTION_COMMAND) });
      const before = world.snapshot();
      const res = world.check();
      expectRefused(world, before, res);
      expect(res.stderr).toMatch(/install[- ]guide/i);
      expect(res.stderr).toContain("--bogus-flag");
    },
    TIMEOUT_MS,
  );

  test(
    "check 9.9.9 passes a README whose only marked region names other tools' commands (uv, curl | sh, pip), however their arguments read",
    () => {
      const world = makeWorld({ readme: readme(region("install", OTHER_TOOLS)) });
      const before = world.snapshot();
      expectPassed(world, before, world.check());
    },
    TIMEOUT_MS,
  );

  test(
    "check 9.9.9 passes a README with no marked region, even one whose shell block names an unknown crucible-axi verb",
    () => {
      const text = ["# Demo", "", "```sh", UNKNOWN_VERB_COMMAND, "```", ""].join("\n");
      const world = makeWorld({ readme: text });
      const before = world.snapshot();
      expectPassed(world, before, world.check());
    },
    TIMEOUT_MS,
  );

  test(
    "check 9.9.9 passes a README whose marked regions are clean while an unknown crucible-axi verb sits outside them",
    () => {
      const outside = ["```sh", UNKNOWN_VERB_COMMAND, "```"].join("\n");
      const world = makeWorld({ readme: readme(region("install", ACCEPTED_INSTALL), outside) });
      const before = world.snapshot();
      expectPassed(world, before, world.check());
    },
    TIMEOUT_MS,
  );

  test(
    "check 9.9.9 passes a release with no README at all",
    () => {
      const world = makeWorld({ readme: null });
      const before = world.snapshot();
      expect(before.readme).toBeNull();
      expectPassed(world, before, world.check());
    },
    TIMEOUT_MS,
  );

  test(
    "check 9.9.9 refuses a README whose committed install guide names an unknown crucible-axi verb, fixed only in the working tree, and leaves the fix uncommitted",
    () => {
      const world = makeWorld({ readme: readmeWithBadCommand(UNKNOWN_VERB_COMMAND) });
      writeFileSync(join(world.dir, "README.md"), README_READY);
      const before = world.snapshot();
      expect(before.porcelain).toBe(" M README.md\n");
      const res = world.check();
      expectRefused(world, before, res);
      expect(res.stderr).toMatch(/install[- ]guide/i);
      expect(res.stderr).toContain(UNKNOWN_VERB_COMMAND);
      expect(git(["show", "HEAD:README.md"], world.dir)).toBe(readmeWithBadCommand(UNKNOWN_VERB_COMMAND));
    },
    TIMEOUT_MS,
  );

  test(
    "check 9.9.9 passes once the install guide's fix of an unknown crucible-axi verb is committed",
    () => {
      const world = makeWorld({ readme: readmeWithBadCommand(UNKNOWN_VERB_COMMAND) });
      writeFileSync(join(world.dir, "README.md"), README_READY);
      git(["commit", "-q", "-am", "the install guide, fixed"], world.dir);
      const before = world.snapshot();
      expect(before.porcelain).toBe("");
      expectPassed(world, before, world.check());
    },
    TIMEOUT_MS,
  );

  // -- where it runs ---------------------------------------------------------

  test(
    "check 9.9.9 on develop is refused with the driver's branch refusal, exit 2, and runs no check",
    () => {
      const world = makeWorld({ branch: "develop", changelog: CHANGELOG_WITHOUT_SECTION });
      const before = world.snapshot();
      const res = world.check();
      expect(res.exitCode).toBe(2);
      expect(res.stderr).toContain("must be run on a release/* or hotfix/* branch (current: develop)");
      // The notes are missing too: the branch refusal comes first and alone.
      expect(res.stderr).not.toContain("CHANGELOG.md");
      expect(world.snapshot()).toEqual(before);
    },
    TIMEOUT_MS,
  );

  test(
    "check 9.9.9 needs no --agent and no $CRUCIBLE_AGENT: a ready release passes with neither, and no identity refusal is printed",
    () => {
      const world = makeWorld();
      const before = world.snapshot();
      const res = world.check();
      expectPassed(world, before, res);
      expect(res.stderr).not.toContain("no Crucible identity");
    },
    TIMEOUT_MS,
  );

  // -- finish makes the same checks ------------------------------------------

  describe("finish --dry-run makes the same checks", () => {
    /** A refused dry-run finish: non-zero, no plan printed, nothing committed. */
    function expectFinishRefused(world: World, before: Snapshot, res: RunResult): void {
      expect(res.exitCode).not.toBe(0);
      expect(res.stderr).toContain("ERROR:");
      expect(res.stdout).not.toContain("git flow");
      expect(res.stdout).not.toContain("git push");
      expect(world.snapshot()).toEqual(before);
      expect(world.flowCalls()).toEqual([]);
    }

    test(
      "finish 9.9.9 --dry-run refuses a README region naming an unknown crucible-axi verb, naming the install guide and the command",
      () => {
        const world = makeWorld({ readme: readmeWithBadCommand(UNKNOWN_VERB_COMMAND) });
        const before = world.snapshot();
        const res = world.finishDryRun();
        expectFinishRefused(world, before, res);
        expect(res.stderr).toMatch(/install[- ]guide/i);
        expect(res.stderr).toContain(UNKNOWN_VERB_COMMAND);
      },
      TIMEOUT_MS,
    );

    test(
      "finish 9.9.9 --dry-run refuses a README region naming a known crucible-axi verb with an unknown option",
      () => {
        const world = makeWorld({ readme: readmeWithBadCommand(UNKNOWN_OPTION_COMMAND) });
        const before = world.snapshot();
        const res = world.finishDryRun();
        expectFinishRefused(world, before, res);
        expect(res.stderr).toMatch(/install[- ]guide/i);
        expect(res.stderr).toContain("--bogus-flag");
      },
      TIMEOUT_MS,
    );

    test(
      "finish 9.9.9 --dry-run still refuses a tag prefix that is not empty",
      () => {
        const world = makeWorld({ tagPrefix: "v" });
        const before = world.snapshot();
        const res = world.finishDryRun();
        expectFinishRefused(world, before, res);
        expect(res.stderr).toContain("gitflow.prefix.versiontag");
        expect(res.stderr).toContain('git config gitflow.prefix.versiontag ""');
      },
      TIMEOUT_MS,
    );

    test(
      "finish 9.9.9 --dry-run still refuses missing release notes",
      () => {
        const world = makeWorld({ changelog: CHANGELOG_WITHOUT_SECTION });
        const before = world.snapshot();
        const res = world.finishDryRun();
        expectFinishRefused(world, before, res);
        expect(res.stderr).toContain("CHANGELOG.md");
        expect(res.stderr).toContain(`## [${VERSION}] - `);
      },
      TIMEOUT_MS,
    );

    test(
      "finish 9.9.9 --dry-run still aligns a package.json behind the release, commits only that, passes the version check and prints its plan",
      () => {
        const world = makeWorld({ manifestVersion: STALE_VERSION });
        const before = world.snapshot();
        const res = world.finishDryRun();
        expect({ exitCode: res.exitCode, refused: res.stderr.includes("ERROR:") }).toEqual({
          exitCode: 0,
          refused: false,
        });
        expect(res.stderr).not.toContain("set-version");
        expect(res.stdout).toContain(`git flow release finish -m "Release ${VERSION}" ${VERSION}`);
        expect(res.stdout).toContain("git push origin master develop --tags");
        expect(world.flowCalls()).toEqual([]);
        // The one write: the manifest aligned and committed on top of the start.
        expect(world.snapshot().packageJson).toBe(packageJsonText(VERSION));
        expect(git(["rev-parse", "HEAD~1"], world.dir).trim()).toBe(before.head);
        expect(git(["show", "--name-only", "--pretty=format:", "HEAD"], world.dir).trim()).toBe("package.json");
        expect(world.snapshot().porcelain).toBe("");
      },
      TIMEOUT_MS,
    );

    test(
      "finish 9.9.9 --dry-run passes a ready release whose README regions name only accepted commands, and prints its plan",
      () => {
        const world = makeWorld();
        const before = world.snapshot();
        const res = world.finishDryRun();
        expect(res.exitCode).toBe(0);
        expect(res.stderr).not.toContain("ERROR:");
        expect(res.stdout).toContain(`git flow release finish -m "Release ${VERSION}" ${VERSION}`);
        expect(world.snapshot()).toEqual(before);
        expect(world.flowCalls()).toEqual([]);
      },
      TIMEOUT_MS,
    );
  });

  test(
    "check 9.9.9 refuses a committed package.json that is not JSON with a named refusal naming package.json at HEAD, never a traceback",
    () => {
      const world = makeWorld();
      writeFileSync(join(world.dir, "package.json"), `{\n  "name": "demo-pkg",\n  "version": \n`);
      git(["commit", "-q", "-am", "a broken manifest"], world.dir);
      const before = world.snapshot();
      expect(before.porcelain).toBe("");
      const res = world.check();
      expectRefused(world, before, res);
      expect(res.stderr).toContain("package.json at HEAD");
      expect(res.stderr).not.toContain("Traceback");
    },
    TIMEOUT_MS,
  );
});
