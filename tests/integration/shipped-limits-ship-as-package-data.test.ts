// CR-CRU-131 §S1c — the SHIPPED defaults are PACKAGE DATA, and the shipped
// declaration and the shipped documentation are ONE datum.
//
// ── What C1 and C2 left, measured 2026-09-14 ──────────────────────────────
//
// `SHIPPED` (a table then in src/limits.ts) is a TypeScript literal and
// `_SHIPPED_LIMITS` (a table then in clients/_crucible_axi.py) is a Python
// literal, so the limit declarations — six then, eight now —
// existed in FOUR places: those two source tables, `data/crucible
// .toml` and the repo-root `crucible.toml` template. That is a drift farm, and
// it means the last resort is still a NUMBER IN A RESOLVER — which §S1c
// forbids in as many words: "the last resort is a DATA FILE in the
// distribution, not a number in a resolver. This is what makes 'no literal in
// source' achievable rather than aspirational."
//
// The same argument that put `min`/`max` beside the value an operator edits
// applies one layer deeper: the file a reader READS and the table the code
// FALLS BACK TO must be the same bytes, or they can disagree with nothing
// saying so.
//
// ── The two things this file proves ─────────────────────────────────────
//
//   1. THE DEFAULTS TRAVEL. A REAL `npm pack` tarball, extracted and asserted
//      to be outside this checkout, carries the `crucible.toml` the server's
//      resolver falls back to.
//   2. ONE DATUM. Mutating that file INSIDE THE STAGED DISTRIBUTION moves the
//      fallback. If the shipped table were a second copy in source, the
//      mutation would move one and not the other — which is the whole point.
//      Same proof shape as C1's widen/narrow pair, one layer down.
//
// …plus §S1c's VERSION-SKEW claim asserted rather than asserted-about: a
// distribution whose data file declares a limit this side does not enforce
// still resolves every limit it owns, and still refuses the foreign one.
//
// ── HOW EACH TEST FAILS IF THE CODE DOES NOTHING ─────────────────────────
//
//   travel        -> no `crucible.toml` in the packed tarball at all
//                    (package.json `files` is ["bin/","src/","public/"]).
//   one datum     -> the mutation is invisible: the probe reads `SHIPPED`,
//                    compiled in, and reports the pre-mutation numbers.
//   version skew  -> unreachable; there is no shipped data file to skew.
//
// ── Safety ────────────────────────────────────────────────────────────────
//
// Nothing here runs `npm publish`, `npm install`, `bun add -g` or `uv tool
// install`, and nothing mutates the developer's installed tooling. `npm pack`
// is a local, network-free tar of the `files` whitelist (the same mechanism
// tests/integration/cr009-release-bundle.test.ts already drives). The tarball, its
// extraction and every mutation live in a fresh OS tmpdir that is removed
// afterwards; the only thing read out of the repo is the checkout itself, and
// `node_modules` is SYMLINKED into the stage rather than installed. No Store
// is opened, `data/crucible.db` is never touched, `data/crucible.toml` is
// never read or written, and nothing talks to the running board.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { SERVER_LIMIT_NAMES } from "../../src/limits.ts";
import { REPO_ROOT } from "../helpers/source-scan.ts";

// ── The two matchers, and why they are EXACT rather than heuristic ────────
//
// A limit DECLARATION is four fields. Two shapes carry it, and both were
// measured across `src/` and `clients/` before this file was written:
//
//   FIELD_LITERAL     `recommended|min|max` assigned a NUMERIC LITERAL.
//                     12 hits today, every one inside the two shipped tables.
//                     ZERO false positives: the resolvers read these fields
//                     (`t.recommended`, `declaration["min"]`) but never assign
//                     a NUMBER to one, and `recommended: number` in the
//                     `LimitDeclaration` interface assigns a TYPE, not a value.
//   NAME_BESIDE_DOC   a declared limit's OWN name with the word `description`
//                     within 200 characters. 6 hits today, one per limit.
//                     ZERO false positives: `retention` is all over
//                     src/store.ts and never lands near a `description`.
//
// RAW TEXT, not a comment-stripped projection, and deliberately — the same
// direction C2's retired-variable scan took. A comment that restates a
// declaration is the very drift this section exists to end: an operator who
// reads a number in a comment and a different number in the file has been told
// two things. (It is also what keeps this scan from needing a SEVENTH walker
// of two grammars — the discipline tests/helpers/source-scan.ts's own header
// states.)
const DOC_WINDOW = 200;

// BUILT PER CALL, never a module constant — the same discipline
// `nameBesideDoc` below already follows, and for a measured reason.
//
// `RegExp.prototype.test` on a `/g` regex READS AND WRITES `lastIndex`, so a
// shared instance carries state from one name, one file and one test into the
// next. With one held at module scope, `namesDeclaredIn` reported a limit as
// UNDECLARED whenever the previous file scanned happened to be longer than the
// current one: the stale offset sat past the end, the first `.test()` returned
// false and reset, and exactly one name was lost per call. Measured on
// 2026-09-14 — the control walked the checkout's data files and left
// `lastIndex` at 4100, the staged 3964-byte `src/crucible.toml` then lost
// `run_abandon_ms`, and the fix by content would have been to trim comments
// until the byte offsets aligned. That makes the comment budget of a shipped
// documentation file load-bearing for a packaging assertion, and green by
// coincidence is worse than red. Constructing per call makes the hazard
// unrepresentable rather than merely managed; a `lastIndex = 0` reset would
// leave shared state that every future caller has to remember to clear.
//
// `declarationHits` was never affected: `String.prototype.matchAll` clones the
// regex it is given, so it neither reads nor writes the original's state.
function fieldLiteral(): RegExp {
  return /["']?\b(?:recommended|min|max)\b["']?\s*[:=]\s*-?\d[\d_]*/g;
}

function nameBesideDoc(name: string): RegExp {
  return new RegExp(`${name}[\\s\\S]{0,${String(DOC_WINDOW)}}?\\bdescription\\b`, "g");
}

/** Which of `names` this text declares AT ALL — the control's measurement. */
function namesDeclaredIn(text: string, names: readonly string[]): string[] {
  return names.filter((name) => nameBesideDoc(name).test(text) && fieldLiteral().test(text));
}

// ══════════════════════════════════════════════════════════════════════════
// The npm distribution — STAGED, never published
// ══════════════════════════════════════════════════════════════════════════
//
// `npm pack` tars exactly the `files` whitelist and contacts no registry
// (tests/integration/cr009-release-bundle.test.ts drives the same command for the same
// reason). The tarball is extracted into a tmpdir; that extraction — NOT this
// checkout — is what every assertion below reads, because the checkout is
// exactly where the file exists anyway.

let stage = "";
let pkgDir = "";
let packStderr = "";
let emptyConfigDir = "";

function run(cmd: string[], cwd: string): { code: number; stdout: string; stderr: string } {
  const res = Bun.spawnSync({ cmd, cwd });
  return {
    code: res.exitCode,
    stdout: res.stdout.toString(),
    stderr: res.stderr.toString(),
  };
}

beforeAll(() => {
  stage = mkdtempSync(join(tmpdir(), "crucible-server-dist-"));
  const packed = run(["npm", "pack", "--pack-destination", stage], REPO_ROOT);
  packStderr = packed.stderr;
  if (packed.code === 0) {
    const tarball = readdirSync(stage).find((n) => n.endsWith(".tgz"));
    if (tarball !== undefined) {
      run(["tar", "-xzf", join(stage, tarball)], stage);
      pkgDir = join(stage, "package");
      // The stage is a DISTRIBUTION, not an install: dependencies are
      // symlinked in rather than fetched, so nothing on this machine is
      // installed, upgraded or otherwise touched.
      const modules = join(pkgDir, "node_modules");
      if (existsSync(pkgDir) && !existsSync(modules)) {
        symlinkSync(join(REPO_ROOT, "node_modules"), modules, "dir");
      }
    }
  }
  // An EMPTY directory standing in for a machine with no operator file at all,
  // so what the probe reads is the distribution's last resort and nothing else.
  emptyConfigDir = mkdtempSync(join(tmpdir(), "crucible-no-operator-file-"));
});

afterAll(() => {
  for (const dir of [stage, emptyConfigDir]) {
    if (dir !== "") rmSync(dir, { recursive: true, force: true });
  }
});

function requireStage(): string {
  expect(
    pkgDir !== "" && existsSync(pkgDir),
    `\`npm pack\` produced no extractable distribution; stderr:\n${packStderr}`,
  ).toBe(true);
  return pkgDir;
}

/** Every `crucible.toml` anywhere inside the staged distribution. */
function stagedDataFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules") continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === "crucible.toml") found.push(full);
    }
  };
  walk(root);
  return found;
}

interface Probe {
  shipped: Record<string, { description: string; recommended: number; min: number; max: number }>;
  resolved: Record<string, number>;
  foreign: string;
}

/**
 * Drive the STAGED distribution's own resolver, in its own tree, with no
 * operator file reachable — so what comes back is the distribution's last
 * resort. `CRUCIBLE_DB` points at an empty tmpdir, which is what makes the
 * server's `crucible.toml` (resolved beside its database) absent.
 */
function probeStage(root: string): Probe {
  const limits = join(root, "src", "limits.ts");
  const script =
    `const m = await import(${JSON.stringify(limits)});\n` +
    `const out = { shipped: m.shippedLimits(), resolved: {}, foreign: "" };\n` +
    `for (const n of m.SERVER_LIMIT_NAMES) out.resolved[n] = m.resolveLimit(n);\n` +
    `try { m.resolveLimit("truncate_field_chars"); out.foreign = "resolved"; }\n` +
    `catch { out.foreign = "refused"; }\n` +
    `console.log("PROBE:" + JSON.stringify(out));\n`;
  const res = Bun.spawnSync({
    cmd: ["bun", "-e", script],
    cwd: root,
    env: { ...process.env, CRUCIBLE_DB: join(emptyConfigDir, "crucible.db") },
  });
  const stdout = res.stdout.toString();
  const line = stdout.split("\n").find((l) => l.startsWith("PROBE:"));
  if (line === undefined) {
    throw new Error(
      `the staged distribution could not resolve its own limits (exit ${String(res.exitCode)}).\n` +
        `stdout:\n${stdout}\nstderr:\n${res.stderr.toString()}`,
    );
  }
  return JSON.parse(line.slice("PROBE:".length)) as Probe;
}

/** Rewrite one `recommended =` line in a staged TOML table. */
function setRecommended(file: string, limit: string, value: number): void {
  const text = readFileSync(file, "utf8");
  const table = new RegExp(`(\\[limits\\.${limit}\\][\\s\\S]*?recommended\\s*=\\s*)-?\\d[\\d_]*`);
  expect(table.test(text), `the staged data file declares no \`${limit}\` to mutate: ${file}`).toBe(
    true,
  );
  writeFileSync(file, text.replace(table, `$1${String(value)}`));
}

describe("CR-CRU-131 §S1c — the server's shipped defaults TRAVEL in its distribution", () => {
  test("a packed @anthill-tec/crucible-server tarball — not this checkout — carries a crucible.toml declaring every server limit, and package.json's `files` list declares it", () => {
    const root = requireStage();

    // NON-VACUITY: prove the thing under assertion really is a DISTRIBUTION.
    // A test that read the checkout would pass on a `files` list that ships no
    // config at all, which is precisely today's state.
    expect(relative(REPO_ROOT, root).startsWith(".."), "the stage must be outside the repo").toBe(
      true,
    );
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      files: string[];
    };
    expect(existsSync(join(root, "src", "limits.ts")), "fixture sanity: the resolver ships").toBe(
      true,
    );

    const shippedFiles = stagedDataFiles(root);
    expect(
      shippedFiles.map((f) => relative(root, f)),
      "§S1c: the shipped defaults must be PACKAGE DATA — a crucible.toml inside the distribution, " +
        "added to the npm `files` list beside src/. An installed server otherwise resolves every " +
        "limit from a file that does not exist.",
    ).not.toEqual([]);

    // The DECLARATION, complete, for every limit this side enforces.
    const declared = new Set<string>();
    for (const file of shippedFiles) {
      for (const name of namesDeclaredIn(readFileSync(file, "utf8"), SERVER_LIMIT_NAMES)) {
        declared.add(name);
      }
    }
    expect([...SERVER_LIMIT_NAMES].filter((n) => !declared.has(n))).toEqual([]);

    // …and the `files` whitelist DECLARES it, which is the line an author
    // editing package.json actually has to get right.
    const relativeNames = shippedFiles.map((f) => relative(root, f));
    expect(
      manifest.files.some((entry) =>
        relativeNames.some((name) => name === entry || name.startsWith(entry)),
      ),
      `package.json \`files\` (${manifest.files.join(", ")}) must name the shipped defaults ` +
        `(${relativeNames.join(", ")})`,
    ).toBe(true);
  });

  test("the shipped file and the shipped documentation are ONE datum: mutating the staged distribution's crucible.toml moves what the resolver falls back to", () => {
    const root = requireStage();
    const files = stagedDataFiles(root);
    expect(files, "there is no shipped data file to mutate").not.toEqual([]);

    // BEFORE — what the distribution falls back to with no operator file.
    const before = probeStage(root);
    for (const name of SERVER_LIMIT_NAMES) {
      expect(before.resolved[name], `\`${name}\` must resolve from the distribution`).toBe(
        before.shipped[name]!.recommended,
      );
    }

    // The operator's file is genuinely absent, so nothing but the shipped data
    // can be supplying these numbers.
    expect(existsSync(join(emptyConfigDir, "crucible.toml"))).toBe(false);

    // THE MUTATION — distinct, in-range, and nothing like the shipped value.
    const moved: Record<string, number> = {
      run_abandon_ms: 777_000,
      project_inactive_ms: 888_000,
      retention: 4_321,
    };
    for (const [name, value] of Object.entries(moved)) {
      expect(before.resolved[name], "the mutation must be distinguishable").not.toBe(value);
      for (const file of files) setRecommended(file, name, value);
    }

    // AFTER — the fallback FOLLOWED the file. Two copies cannot do this: a
    // source table would still be reporting the old numbers.
    const after = probeStage(root);
    for (const [name, value] of Object.entries(moved)) {
      expect(
        after.resolved[name],
        `\`${name}\` still resolves to the number compiled into the resolver, so the shipped ` +
          `declaration and the shipped documentation are TWO copies, not one datum`,
      ).toBe(value);
      expect(after.shipped[name]!.recommended).toBe(value);
      // NEGATIVE — the pre-mutation number is gone, not merely joined.
      expect(after.resolved[name]).not.toBe(before.resolved[name]);
    }
    // The DOCUMENTATION a reader meets is the same datum: descriptions survive
    // the round trip through the file rather than coming from somewhere else.
    for (const name of SERVER_LIMIT_NAMES) {
      expect(after.shipped[name]!.description.length).toBeGreaterThan(40);
    }
  });

  test("VERSION SKEW: a server distribution whose data file declares a limit this side does not enforce still resolves all five it owns, and still refuses the foreign one", () => {
    const root = requireStage();
    const files = stagedDataFiles(root);
    expect(files).not.toEqual([]);

    // The client fleet is a SEPARATE package, installable on another host at
    // an independently resolved version. So the server's own data file must
    // survive meeting a vocabulary from the other side of that boundary — a
    // client limit it does not enforce, and a limit from a future release it
    // has never heard of. This is the property the ownership split exists to
    // guarantee and the one a shared file would have destroyed.
    for (const file of files) {
      writeFileSync(
        file,
        readFileSync(file, "utf8") +
          "\n[limits.truncate_field_chars]\n" +
          'description = "A CLIENT limit, from a client package at another version."\n' +
          "recommended = 200\nmin = 20\nmax = 4000\nvalue = 64\n" +
          "\n[limits.future_server_knob]\n" +
          'description = "A limit from a release this package predates."\n' +
          "recommended = 9\nmin = 1\nmax = 99\nvalue = 7\n",
      );
    }

    const probe = probeStage(root);
    for (const name of SERVER_LIMIT_NAMES) {
      expect(
        probe.resolved[name],
        `\`${name}\` stopped resolving because the data file named a limit from the other ` +
          `package — the two are independently upgradable and this must not happen`,
      ).toBe(probe.shipped[name]!.recommended);
    }
    // NEGATIVE — a foreign limit is not ADOPTED by having been written down.
    expect(
      probe.foreign,
      "a client limit in the server's data file must stay a programming error to resolve, not " +
        "become resolvable by appearing in the file",
    ).toBe("refused");
  });
});
