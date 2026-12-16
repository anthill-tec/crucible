// The release documentation describes the release gate as it behaves, and
// every command it names runs as written.
//
// The contract under test:
//
//   1. every `scripts/release.sh …` command in a fenced code block of
//      RELEASING.md or docs/RUNBOOK.md, its placeholders filled with a scratch
//      label and identity, is accepted by the driver under `--dry-run` on the
//      branch the docs run it from — no unknown subcommand or flag, no usage
//      error, no refusal — and a dry run calls no gate, no git-flow and no gh;
//   2. every client verb the two docs name in a code block (`release-gate`,
//      `release-start`, `release-notes`, …) is one the bun and python clients'
//      parsers accept (`<verb> --help` exits 0), and each flag the docs give
//      it is one that verb's help lists;
//   3. RELEASING.md's "Release at a glance" sequence runs
//      `scripts/release.sh gate X.Y.Z` before `scripts/release.sh finish X.Y.Z`;
//      `finish`'s guard table carries the release gate, between the release
//      notes and the manifest alignment, and names the gate to run as its
//      remedy; and a hotfix is stated to have no release gate;
//   4. the RUNBOOK's "Gating the release branch" names `scripts/release.sh gate`
//      and the read-only `release-gate … --status` read.
//
// INTEGRATION: each driver run builds a throwaway git repository under the
// system temp dir with a real `git` (no global or system git configuration,
// no remote) and spawns the real driver in it. Recording `git-flow` and `gh`
// stubs are first on PATH. The repository's `clients/python-crucible.py`
// answers the gate's status read with a passed run on HEAD and refuses every
// other call; its `clients/bun-crucible.py` only records its argv. No run can
// reach a board or start a real gate. Client verbs are checked through the
// real clients' `--help`, from a scratch working directory.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installPassedReleaseGateClient } from "../helpers/passed-release-gate-client";

const REPO_ROOT = join(import.meta.dir, "../..");
const RELEASE_SH = join(REPO_ROOT, "scripts", "release.sh");
const RELEASING_MD = join(REPO_ROOT, "RELEASING.md");
const RUNBOOK_MD = join(REPO_ROOT, "docs", "RUNBOOK.md");

const LABEL = "1.2.3";
const AGENT = "release-docs-ceremony";
const CLIENTS = ["bun-crucible.py", "python-crucible.py"];

const GIT_IDENTITY_ENV = {
  GIT_AUTHOR_NAME: "release-docs-test",
  GIT_AUTHOR_EMAIL: "release-docs-test@example.invalid",
  GIT_COMMITTER_NAME: "release-docs-test",
  GIT_COMMITTER_EMAIL: "release-docs-test@example.invalid",
};

const DATED_CHANGELOG = `# Changelog\n\n## [${LABEL}] - 2026-12-16\n\n### Fixed\n\n- The release this world cuts.\n`;

// -- reading the docs ---------------------------------------------------------

interface Fence {
  doc: string;
  lines: string[];
}

const FENCE_OPEN = /^\s*```/;

/** Every fenced code block of a markdown text, in order. */
function fencedBlocks(doc: string, text: string): Fence[] {
  const blocks: Fence[] = [];
  let current: string[] | null = null;
  for (const line of text.split("\n")) {
    if (FENCE_OPEN.test(line)) {
      if (current === null) current = [];
      else {
        blocks.push({ doc, lines: current });
        current = null;
      }
    } else if (current !== null) current.push(line);
  }
  return blocks;
}

/**
 * The lines of the section a heading opens, the heading excluded, up to the
 * next heading of the same or a higher level. A `#` line inside a fenced block
 * is code, not a heading.
 */
function section(text: string, heading: RegExp): string[] {
  const out: string[] = [];
  let level = 0;
  let inFence = false;
  for (const line of text.split("\n")) {
    if (FENCE_OPEN.test(line)) inFence = !inFence;
    const h = inFence ? null : /^(#{1,6})\s+(.*)$/.exec(line);
    if (level === 0) {
      if (h !== null && heading.test(h[2].trim())) level = h[1].length;
      continue;
    }
    if (h !== null && h[1].length <= level) break;
    out.push(line);
  }
  return out;
}

/** A code block's shell lines: comments dropped, `\` continuations joined, spaces collapsed. */
function logicalLines(lines: string[]): string[] {
  const out: string[] = [];
  let pending = "";
  for (const raw of lines) {
    const line = raw.replace(/(^|\s)#.*$/, "");
    if (line.trim() === "") continue;
    if (/\\\s*$/.test(line)) {
      pending += `${line.replace(/\\\s*$/, "")} `;
      continue;
    }
    out.push(`${pending}${line}`.trim().replace(/\s+/g, " "));
    pending = "";
  }
  if (pending.trim() !== "") out.push(pending.trim().replace(/\s+/g, " "));
  return out;
}

const DRIVER_PREFIX = /^(?:\.\/)?scripts\/release\.sh(?:\s|$)/;

/** The `scripts/release.sh …` commands of some code blocks, as their argv after the driver. */
function driverCommands(blocks: Fence[]): Array<{ doc: string; written: string; argv: string[] }> {
  const out: Array<{ doc: string; written: string; argv: string[] }> = [];
  for (const block of blocks) {
    for (const line of logicalLines(block.lines)) {
      if (!DRIVER_PREFIX.test(line)) continue;
      if (out.some((c) => c.doc === block.doc && c.written === line)) continue;
      out.push({ doc: block.doc, written: line, argv: line.split(" ").slice(1) });
    }
  }
  return out;
}

/** A documented argument with its placeholders filled; an unknown placeholder is kept, and refused below. */
function fill(arg: string): string {
  if (/^<?X\.Y\.Z>?$/.test(arg) || /^<(label|version|release)>$/i.test(arg)) return LABEL;
  if (/^<(id|agentId|agent)>$/.test(arg)) return AGENT;
  return arg;
}

interface ClientVerb {
  doc: string;
  verb: string;
  flags: string[];
  written: string;
}

const VERB_AFTER_CLIENT = /crucible\.py\s+([a-z][a-z0-9-]*)/g;
const RELEASE_VERB = /(?:^|[\s(`"'])(release-[a-z]+(?:-[a-z]+)*)(?=\s+\[?--)/g;

/** Every client verb a code block names (a `release-*` verb given flags, or a verb after a `*-crucible.py`), with its flags. */
function clientVerbs(blocks: Fence[]): ClientVerb[] {
  const out: ClientVerb[] = [];
  for (const block of blocks) {
    for (const line of block.lines) {
      for (const pattern of [RELEASE_VERB, VERB_AFTER_CLIENT]) {
        for (const m of line.matchAll(pattern)) {
          const verb = m[1];
          const from = (m.index ?? 0) + m[0].indexOf(verb);
          const written = line.slice(from).split(/[)#]/)[0].trim();
          const flags = [...new Set(written.match(/--[a-z][a-z0-9-]*/g) ?? [])];
          if (!out.some((v) => v.doc === block.doc && v.written === written)) {
            out.push({ doc: block.doc, verb, flags, written });
          }
        }
      }
    }
  }
  return out;
}

const RELEASING_TEXT = readFileSync(RELEASING_MD, "utf8");
const RUNBOOK_TEXT = readFileSync(RUNBOOK_MD, "utf8");
const DOC_BLOCKS = [
  ...fencedBlocks("RELEASING.md", RELEASING_TEXT),
  ...fencedBlocks("docs/RUNBOOK.md", RUNBOOK_TEXT),
];
const DRIVER_COMMANDS = driverCommands(DOC_BLOCKS);
const CLIENT_VERBS = clientVerbs(DOC_BLOCKS);

// -- running them -------------------------------------------------------------

interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

function spawn(cmd: string[], cwd: string, env: Record<string, string>): RunResult {
  const res = Bun.spawnSync({ cmd, cwd, env });
  return { stdout: res.stdout.toString(), stderr: res.stderr.toString(), exitCode: res.exitCode };
}

/** The process environment with no Crucible identity, board or git override in it. */
function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = { ...(process.env as Record<string, string>) };
  for (const name of Object.keys(env)) {
    if (name.startsWith("CRUCIBLE_") || name.startsWith("GIT_")) delete env[name];
  }
  return env;
}

/** The first line a refused run printed: an ERROR, an unknown subcommand or flag, or a usage text. */
function refusal(res: RunResult): string | null {
  const text = `${res.stderr}\n${res.stdout}`;
  const line = text
    .split("\n")
    .find((l) => /ERROR:|unknown (subcommand|flag|option)|^Usage:|^usage:/i.test(l));
  return line?.trim() ?? null;
}

describe("the release docs name the release gate, and every command they name runs", () => {
  const scratch: string[] = [];

  afterEach(() => {
    for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  interface World {
    dir: string;
    env: Record<string, string>;
    calls(): string[];
  }

  /** A repository ready to release LABEL, on `branch`, with recording stubs and the passing-gate client. */
  function makeWorld(branch: string): World {
    const root = mkdtempSync(join(tmpdir(), "release-docs-"));
    scratch.push(root);
    const dir = join(root, "repo");
    const bin = join(root, "bin");
    const log = join(root, "calls.log");
    mkdirSync(dir);
    mkdirSync(bin);
    writeFileSync(log, "");
    const gitconfig = join(root, "gitconfig");
    writeFileSync(gitconfig, "");
    for (const tool of ["git-flow", "gh"]) {
      writeFileSync(join(bin, tool), `#!/bin/sh\nprintf '${tool} %s\\n' "$*" >> "${log}"\nexit 0\n`);
      chmodSync(join(bin, tool), 0o755);
    }
    const env: Record<string, string> = {
      ...cleanEnv(),
      ...GIT_IDENTITY_ENV,
      GIT_CONFIG_GLOBAL: gitconfig,
      GIT_CONFIG_NOSYSTEM: "1",
      PATH: [bin, ...(process.env.PATH ?? "").split(":").filter((d) => d.length > 0)].join(":"),
    };
    const git = (args: string[]): void => {
      const res = spawn(["git", ...args], dir, env);
      if (res.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
    };

    git(["init", "-q"]);
    git(["symbolic-ref", "HEAD", "refs/heads/master"]);
    writeFileSync(join(dir, "package.json"), `{\n  "name": "scratch",\n  "version": "${LABEL}"\n}\n`);
    writeFileSync(join(dir, "CHANGELOG.md"), DATED_CHANGELOG);
    mkdirSync(join(dir, "clients"));
    installPassedReleaseGateClient(join(dir, "clients"));
    writeFileSync(
      join(dir, "clients", "bun-crucible.py"),
      `#!/bin/sh\nprintf 'bun-crucible.py %s\\n' "$*" >> "${log}"\nexit 0\n`,
    );
    chmodSync(join(dir, "clients", "bun-crucible.py"), 0o755);
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "initial"]);
    git(["branch", "develop"]);
    git(["checkout", "-q", ...(branch === "develop" ? ["develop"] : ["-b", branch])]);
    git(["config", "gitflow.prefix.versiontag", ""]);

    return {
      dir,
      env,
      calls: () =>
        readFileSync(log, "utf8")
          .split("\n")
          .filter((l) => l.length > 0),
    };
  }

  // -- 1. every scripts/release.sh command the docs name runs ----------------

  test("the docs' code blocks name driver commands to run, the release finish among them", () => {
    expect(DRIVER_COMMANDS.map((c) => c.argv[0])).toContain("finish");
  });

  test.each(DRIVER_COMMANDS.map((c) => [`${c.doc}: ${c.written}`, c] as const))(
    "%s — runs as written under --dry-run, calling no gate, git-flow or gh",
    (_name, command) => {
      const subcommand = command.argv[0];
      // `start` cuts the branch from develop; every other subcommand runs on the release branch.
      const world = makeWorld(subcommand === "start" ? "develop" : `release/${LABEL}`);
      const argv = command.argv.map(fill);
      expect(argv.filter((a) => /^<.*>$/.test(a))).toEqual([]);

      const res = spawn([RELEASE_SH, ...argv, "--dry-run"], world.dir, world.env);

      expect({ exitCode: res.exitCode, refusal: refusal(res) }).toEqual({ exitCode: 0, refusal: null });
      expect(world.calls()).toEqual([]);
    },
  );

  // -- 2. every client verb the docs name is one the clients accept -----------

  test("the docs' code blocks name the release verbs a reader runs from a client", () => {
    const verbs = new Set(CLIENT_VERBS.map((v) => v.verb));
    expect(verbs.has("release-gate")).toBe(true);
    expect(verbs.has("release-notes")).toBe(true);
  });

  test.each(
    CLIENT_VERBS.flatMap((v) => CLIENTS.map((client) => [`${v.doc}: ${v.written} (${client})`, v, client] as const)),
  )("%s — the client's parser accepts the verb and every flag the docs give it", (_name, named, client) => {
    const cwd = mkdtempSync(join(tmpdir(), "release-docs-help-"));
    scratch.push(cwd);

    const res = spawn(["python3", join(REPO_ROOT, "clients", client), named.verb, "--help"], cwd, cleanEnv());

    expect(res.exitCode).toBe(0);
    const unknown = named.flags.filter((flag) => !new RegExp(`(^|[\\s,\\[])${flag}(?![\\w-])`, "m").test(res.stdout));
    expect(unknown).toEqual([]);
  });

  test("a verb no client has is refused by the parser: the verb check can fail", () => {
    const cwd = mkdtempSync(join(tmpdir(), "release-docs-help-"));
    scratch.push(cwd);

    const res = spawn(
      ["python3", join(REPO_ROOT, "clients", "bun-crucible.py"), "release-no-such-verb", "--help"],
      cwd,
      cleanEnv(),
    );

    expect(res.exitCode).not.toBe(0);
  });

  // -- 3. RELEASING.md runs the gate in the release sequence ------------------

  test("RELEASING.md's 'Release at a glance' runs scripts/release.sh gate X.Y.Z before scripts/release.sh finish X.Y.Z", () => {
    const glance = fencedBlocks("RELEASING.md", section(RELEASING_TEXT, /^Release at a glance$/).join("\n"));
    const sequence = driverCommands(glance).map((c) => [c.argv[0], c.argv[1]]);

    expect(sequence.filter(([sub]) => sub === "gate" || sub === "finish")).toEqual([
      ["gate", "X.Y.Z"],
      ["finish", "X.Y.Z"],
    ]);
  });

  test("RELEASING.md's finish guard table carries the release gate after the notes and before the manifest alignment, naming scripts/release.sh gate X.Y.Z as its remedy", () => {
    const cutting = section(RELEASING_TEXT, /^Cutting a release$/);
    const rows = cutting
      .filter((l) => /^\s*\|/.test(l) && !/^\s*\|[\s|:-]+\|\s*$/.test(l))
      .map((l) =>
        l
          .trim()
          .replace(/^\||\|$/g, "")
          .split(/(?<!\\)\|/)
          .map((c) => c.trim()),
      );
    const header = rows.findIndex((r) => r[0] === "Guard");
    expect(header).toBeGreaterThanOrEqual(0);
    const remedyCol = rows[header].indexOf("Remedy");
    const guards = rows.slice(header + 1).filter((r) => r.length === rows[header].length);

    const gateRows = guards.filter((r) => /release[ -]gate/i.test(r[0]));
    expect(gateRows.length).toBe(1);
    expect(gateRows[0][remedyCol]).toContain("scripts/release.sh gate X.Y.Z");

    const at = (pattern: RegExp): number => guards.findIndex((r) => pattern.test(r[0]));
    const order = { notes: at(/notes/i), gate: at(/release[ -]gate/i), manifest: at(/manifest/i) };
    expect(order.notes).toBeGreaterThanOrEqual(0);
    expect(order.gate).toBe(order.notes + 1);
    expect(order.manifest).toBeGreaterThan(order.gate);
  });

  test("RELEASING.md states the hotfix exception: a hotfix runs no release gate", () => {
    const paragraphs = RELEASING_TEXT.split(/\n\s*\n|\n(?=\s*\|)/);
    const stating = paragraphs.filter(
      (p) =>
        /hotfix/i.test(p) &&
        /release[ -]gate|release\.sh gate|\bgate guard\b/i.test(p) &&
        /\b(no|none|not|never|without|skips?|only on)\b/i.test(p),
    );

    expect(stating).not.toEqual([]);
  });

  // -- 4. the RUNBOOK names the driver's gate and the status read ------------

  test("the RUNBOOK's 'Gating the release branch' names scripts/release.sh gate and the read-only release-gate --status", () => {
    const gating = section(RUNBOOK_TEXT, /^Gating the release branch$/).join("\n");

    expect(gating).toMatch(/scripts\/release\.sh gate\b/);
    expect(gating).toMatch(/release-gate\b[^`\n]*--status/);
  });
});
