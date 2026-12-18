// CR-CRU-137 §S1 (C1 RED) — the suite's default per-test budget is the suite's
// OWN figure, chosen here, not inherited from whatever bun ships.
//
// Spec: docs/changes/CR-CRU-137-pipeline-defaults-are-chosen-not-inherited.md
//   §S1 — the default per-test timeout becomes 30000 ms, carried by every
//         invocation path: `clients/bun-crucible.py`'s `_bun_test_cmd` (the
//         local gate), the CI workflow, and `scripts/run-test-target.ts` (the
//         declared tier targets, which the client's `unit`/`integration` verbs
//         reach by running the project's declared script by name). Because
//         the paths cannot share one physical constant, the value is DERIVED,
//         not retyped: the client declares it, the tier runner reads that
//         declaration at run time, and a test asserts the tier runner's figure
//         equals the client's — so changing one alone reddens the suite.
//
//         CI's figure is NOT pinned here. `.github/workflows/release.yml` is
//         configuration, reviewed rather than tested: this file tests only
//         code that runs, so it drives the client and the tier runner and
//         never reads the workflow as text.
//
// Measured defect this closes: two tests failed CI on wall clock alone against
// bun's own 5000 ms default (6245 ms and 5148 ms, on trees whose suites were
// green). `bunfig.toml`'s `[test] timeout` is silently ignored by bun; the CLI
// flag is the only honoured channel, which is why both invocation paths must
// name it.
//
// RED-PHASE STATE on this branch (measured 2026-09-17): `_bun_test_cmd`
// (clients/bun-crucible.py) built `[bun, test, …targets, --reporter=junit,
// --reporter-outfile=…]` with no --timeout — so the two "client emits
// --timeout 30000" tests failed.
import { describe, expect, test } from "bun:test";
import { clientScript } from "../helpers/test-install.ts";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "../..");
const CLIENT_REL = join("clients", "bun-crucible.py");

// The figure §S1 chooses, spelled here ONCE so the two "it is 30000" contract
// tests can name it. The equality test below deliberately does NOT use it — it
// reads both files and compares them to each other.
const REQUIRED_DEFAULT_TIMEOUT_MS = 30000;

/** The value(s) a `--timeout` flag carries in a token list, accepting either
 *  spelling bun honours (`--timeout 30000` / `--timeout=30000`). A list rather
 *  than a single value so "declared exactly once" is assertable. */
function timeoutFlagValues(tokens: string[]): string[] {
  return flagValues(tokens, "--timeout");
}

/** The value(s) one value-taking flag carries in a token list, in either
 *  spelling (`--flag value` / `--flag=value`). */
function flagValues(tokens: string[], flag: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] as string;
    if (token === flag) {
      values.push(tokens[i + 1] ?? "");
      i += 1;
    } else if (token.startsWith(`${flag}=`)) {
      values.push(token.slice(flag.length + 1));
    }
  }
  return values;
}

/** The `bun test` flags that take a separate value: the budget, and the
 *  preload the hermetic unit tier records its dependencies with. Their values
 *  are never path arguments. */
const BUN_TEST_VALUE_FLAGS = new Set(["--timeout", "--preload"]);

/** Where `test` follows the bun executable in a token list — `bun test`
 *  inside a wrapper's command, or a bare argv that starts at `test` — or -1. */
function bunTestAt(tokens: string[]): number {
  return tokens.findIndex(
    (token, i) => token === "test" && (i === 0 || /(?:^|\/)bun$/.test(tokens[i - 1] as string)),
  );
}

/** The path arguments of one `bun test` command — the tokens after `test`,
 *  less every flag and the value `--timeout` or `--preload` carries. Whatever
 *  precedes `bun test` (the hermetic wrapper, its log directory, its `--`, an
 *  `env` assignment) is not the test runner's and is skipped. A tier run names
 *  its tier DIRECTORY here (`./tests/<tier>`, the `./` making it a directory
 *  and not a name filter); a whole-suite run names nothing. */
function bunTestPathArgs(tokens: string[]): string[] {
  const start = bunTestAt(tokens);
  const rest = start === -1 ? tokens : tokens.slice(start + 1);
  const paths: string[] = [];
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i] as string;
    if (BUN_TEST_VALUE_FLAGS.has(token)) {
      i += 1;
    } else if (!token.startsWith("-")) {
      paths.push(token);
    }
  }
  return paths;
}

// ── the client's command builder, DRIVEN (not read as text) ────────────────
//
// `_bun_test_cmd` is the contract under test, so the probe CALLS it — once for
// a targeted file list and once for the whole suite (`targets=None`), the two
// shapes §S1 names — and hands back both commands plus the module's integer
// constants, so "declared as a single named constant" is judged against the
// module namespace rather than against source text. Loaded by file path via
// importlib because the filename is hyphenated — the same technique
// tests/client/bun/integration/test_bun_crucible_gates.py uses.

const PROBE_TARGET_FILE = "tests/example-target.test.ts";
const PROBE_JUNIT_PATH = "/tmp/cr137-probe-junit.xml";
// A value no real budget would hold, so "the flag followed this constant" is
// unambiguous when the probe moves one.
const PROBE_SENTINEL_MS = 7331;

const CLIENT_PROBE = `
import importlib.util, json, sys

spec = importlib.util.spec_from_file_location("bun_crucible_timeout_probe", sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

targeted = module._bun_test_cmd("bun", [${JSON.stringify(PROBE_TARGET_FILE)}], ${JSON.stringify(PROBE_JUNIT_PATH)}, False, None)
suite = module._bun_test_cmd("bun", None, ${JSON.stringify(PROBE_JUNIT_PATH)}, False, None)
constants = {
    name: value
    for name, value in vars(module).items()
    if name.isupper() and isinstance(value, int) and not isinstance(value, bool)
}

# Which constant does the builder SELECT? Move each one to a sentinel, rebuild,
# and let the caller see whose move the emitted flag followed.
sentinel = ${String(PROBE_SENTINEL_MS)}
rebuilt = {}
for name, value in constants.items():
    setattr(module, name, sentinel)
    try:
        rebuilt[name] = module._bun_test_cmd("bun", None, ${JSON.stringify(PROBE_JUNIT_PATH)}, False, None)
    except Exception as error:
        rebuilt[name] = ["<raised>", type(error).__name__]
    finally:
        setattr(module, name, value)

print(json.dumps({"targeted": targeted, "suite": suite, "constants": constants,
                  "sentinel": sentinel, "rebuilt": rebuilt}))
`;

interface ClientProbe {
  targeted: string[];
  suite: string[];
  constants: Record<string, number>;
  /** The value each constant was moved to, one at a time. */
  sentinel: number;
  /** The whole-suite command rebuilt with that constant moved, per constant. */
  rebuilt: Record<string, string[]>;
}

let cachedProbe: ClientProbe | undefined;

function probeClient(): ClientProbe {
  if (cachedProbe !== undefined) return cachedProbe;
  const child = Bun.spawnSync({
    cmd: ["python3", "-c", CLIENT_PROBE, clientScript("bun-crucible.py")],
    cwd: REPO_ROOT,
    env: { ...process.env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = child.stdout.toString();
  const stderr = child.stderr.toString();
  expect(
    child.exitCode,
    `driving ${CLIENT_REL}'s _bun_test_cmd failed (exit ${String(child.exitCode)}):\n${stderr}`,
  ).toBe(0);
  cachedProbe = JSON.parse(stdout) as ClientProbe;
  return cachedProbe;
}

/** The default per-test budget the CLIENT declares, read off the command it
 *  actually builds — the figure CI must match. Never a literal in this file. */
function clientDeclaredTimeoutMs(): number {
  const suite = probeClient().suite;
  const values = timeoutFlagValues(suite);
  expect(
    values.length,
    `${CLIENT_REL}'s _bun_test_cmd built a whole-suite command carrying ${String(values.length)} ` +
      `--timeout flags; §S1 requires exactly one: ${suite.join(" ")}`,
  ).toBe(1);
  const timeoutMs = Number(values[0]);
  expect(
    Number.isInteger(timeoutMs),
    `${CLIENT_REL} emits --timeout ${String(values[0])}, which is not an integer ms figure`,
  ).toBe(true);
  return timeoutMs;
}

describe("§S1 the local gate's own invocations carry the project's default per-test budget", () => {
  test("_bun_test_cmd emits --timeout 30000 in a TARGETED invocation, alongside the targets and the report flags", () => {
    const { targeted } = probeClient();

    // POSITIVE — the specific figure, exactly once.
    expect(timeoutFlagValues(targeted)).toEqual([String(REQUIRED_DEFAULT_TIMEOUT_MS)]);

    // NEGATIVE/bound — the budget is an ADDITION to the command, not a
    // replacement: the targets and CR-CRU-133 §S2's report contract must
    // survive it, or the gate would stop reporting while looking green here.
    expect(targeted.slice(0, 2)).toEqual(["bun", "test"]);
    expect(targeted).toContain(PROBE_TARGET_FILE);
    expect(targeted).toContain("--reporter=junit");
    expect(targeted).toContain(`--reporter-outfile=${PROBE_JUNIT_PATH}`);
  });

  test("_bun_test_cmd emits --timeout 30000 in a WHOLE-SUITE invocation too, with no stray path argument", () => {
    const { suite } = probeClient();

    expect(timeoutFlagValues(suite)).toEqual([String(REQUIRED_DEFAULT_TIMEOUT_MS)]);

    expect(suite.slice(0, 2)).toEqual(["bun", "test"]);
    expect(suite).toContain("--reporter=junit");
    // NEGATIVE — a whole-suite run collects everything: no target may leak in
    // (a filter argument here would silently narrow the regression gate).
    expect(suite).not.toContain(PROBE_TARGET_FILE);
  });
});

// ── the THIRD invocation path: the project's declared tier targets ─────────
//
// `bun-crucible.py`'s `unit`/`integration` verbs build no `bun test` command of
// their own: §S6 ruling 2 has them run the project's DECLARED script BY NAME
// (`bun run test:<tier>`), and that script — `scripts/run-test-target.ts` —
// spawns its own `bun test`. So a THIRD site carries the figure; it is also the
// one a developer reaches by typing `bun run test:unit`.
//
// It is DRIVEN, not read as text: the script is executed with a stub `bun` (and
// a stub `python3`, so the regression target cannot launch the real client
// suite) at the head of PATH, and the assertion reads the argv really spawned.

const STUB_ARG_INDENT = "  ";

/** Runs `scripts/run-test-target.ts <target>` against stub executables and
 *  returns the argv of every `bun` it spawned, argv[0] dropped. */
function bunArgvSpawnedBy(target: string): string[][] {
  const dir = mkdtempSync(join(tmpdir(), "cr137-tier-target-"));
  try {
    const log = join(dir, "argv.log");
    for (const name of ["bun", "python3"]) {
      writeFileSync(
        join(dir, name),
        `#!/bin/sh\n{ echo "${name}"; for arg in "$@"; do echo "${STUB_ARG_INDENT}$arg"; done; } >> "${log}"\nexit 0\n`,
        { mode: 0o755 },
      );
    }
    const child = Bun.spawnSync({
      cmd: [process.execPath, join(REPO_ROOT, "scripts", "run-test-target.ts"), target],
      cwd: REPO_ROOT,
      env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ""}` },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(
      child.exitCode,
      `run-test-target.ts ${target} exited ${String(child.exitCode)} under stub executables:\n` +
        child.stderr.toString(),
    ).toBe(0);

    const commands: string[][] = [];
    for (const line of existsSync(log) ? readFileSync(log, "utf8").split("\n") : []) {
      if (line === "") continue;
      if (line.startsWith(STUB_ARG_INDENT)) {
        (commands[commands.length - 1] as string[]).push(line.slice(STUB_ARG_INDENT.length));
      } else {
        commands.push([line]);
      }
    }
    return commands.filter((argv) => argv[0] === "bun").map((argv) => argv.slice(1));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const cachedTargetCommands = new Map<string, string[]>();

/** The single `bun test` command a declared tier target spawns. */
function bunTestCommandOf(target: string): string[] {
  const cached = cachedTargetCommands.get(target);
  if (cached !== undefined) return cached;
  const spawned = bunArgvSpawnedBy(target);
  const testCommands = spawned.filter((argv) => argv[0] === "test");
  expect(
    testCommands.length,
    `bun run test:${target} spawned ${String(testCommands.length)} \`bun test\` commands; ` +
      `§S1 expects exactly one: ${JSON.stringify(spawned)}`,
  ).toBe(1);
  const argv = testCommands[0] as string[];
  cachedTargetCommands.set(target, argv);
  return argv;
}

/** The default per-test budget a declared tier target declares, read off the
 *  command it actually spawns. Never a literal in this file. */
function targetDeclaredTimeoutMs(target: string): number {
  const argv = bunTestCommandOf(target);
  const values = timeoutFlagValues(argv);
  expect(
    values.length,
    `bun run test:${target}'s own \`bun test\` carries ${String(values.length)} --timeout flags; ` +
      `§S1 requires exactly one: bun ${argv.join(" ")}`,
  ).toBe(1);
  const timeoutMs = Number(values[0]);
  expect(
    Number.isInteger(timeoutMs),
    `bun run test:${target} declares --timeout ${String(values[0])}, which is not an integer ms figure`,
  ).toBe(true);
  return timeoutMs;
}

describe("§S1 the declared tier targets run on the same budget as the gate", () => {
  test("`test:unit`'s own `bun test` runs on the figure the client declares — derived from both, retyped in neither", () => {
    const fromTarget = targetDeclaredTimeoutMs("unit");
    const fromClient = clientDeclaredTimeoutMs();

    expect(
      fromTarget,
      `scripts/run-test-target.ts runs the unit target at ${String(fromTarget)} ms/test while ` +
        `${CLIENT_REL} declares ${String(fromClient)} ms/test — the client's \`unit\` verb REACHES ` +
        `this path (\`bun run test:unit\`), so a tier run would silently use a different budget`,
    ).toBe(fromClient);

    // POSITIVE/bound — the budget is an ADDITION: the target still names what
    // it runs, and what it names is its tier DIRECTORY, `./tests/unit` — never
    // a list of `.test.ts` files picked by classifying their source.
    expect(
      bunTestPathArgs(bunTestCommandOf("unit")),
      `the unit target spawned: bun ${bunTestCommandOf("unit").join(" ")}`,
    ).toEqual(["./tests/unit"]);
  });

  test("`test:regression`'s whole-suite `bun test` carries it too, with no path argument", () => {
    const fromTarget = targetDeclaredTimeoutMs("regression");
    const fromClient = clientDeclaredTimeoutMs();

    expect(
      fromTarget,
      `scripts/run-test-target.ts runs the regression target at ${String(fromTarget)} ms/test while ` +
        `${CLIENT_REL} declares ${String(fromClient)} ms/test`,
    ).toBe(fromClient);

    // NEGATIVE — regression collects the WHOLE suite in one invocation: a path
    // argument here would silently narrow it.
    expect(bunTestCommandOf("regression").filter((arg) => arg.endsWith(".test.ts"))).toEqual([]);
  });
});
