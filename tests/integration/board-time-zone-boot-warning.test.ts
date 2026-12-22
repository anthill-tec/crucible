// Feature: a board whose `crucible.toml` sets `[server] time_zone` to a value
// that is no time zone still starts, reads UTC, and says so at boot, naming
// the file and the value — the way it reports an out-of-range limit.
//
// Why no fake proves it: the warning is printed on the real boot path
// (`import.meta.main` in src/server.ts), which only a started process runs.
//
// SAFETY: the server is a child process whose own `crucible.toml` sets
// `port = 0`, so the kernel picks the port; its database is a scratch file
// beside that configuration, removed after each test.
import { describe, test, expect, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

const scratchDirs: string[] = [];
const children: Array<ReturnType<typeof Bun.spawn>> = [];

afterEach(async () => {
  while (children.length > 0) {
    const child = children.pop()!;
    child.kill();
    await child.exited;
  }
  while (scratchDirs.length > 0) rmSync(scratchDirs.pop()!, { recursive: true, force: true });
});

interface Boot {
  /** Everything the process printed, both streams, by the time it was stopped. */
  output: string;
  /** The board's `GET /api/v2/health` answer while it ran. */
  health: Record<string, unknown>;
  file: string;
}

/** The environment a child board gets: this one's, with every `CRUCIBLE_*` variable left out and its database in `dir`. */
function childEnv(dir: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !name.startsWith("CRUCIBLE_")) env[name] = value;
  }
  env.CRUCIBLE_DB = join(dir, "crucible.db");
  return env;
}

async function collect(stream: ReadableStream<Uint8Array>, into: { text: string }): Promise<void> {
  const decoder = new TextDecoder();
  const reader = stream.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    into.text += decoder.decode(value, { stream: true });
  }
}

/** Start the board on a `crucible.toml` holding `timeZoneLine` in its `[server]` table, read its health, then stop it. */
async function bootWith(timeZoneLine: string): Promise<Boot> {
  const dir = mkdtempSync(join(tmpdir(), "crucible-time-zone-boot-"));
  scratchDirs.push(dir);
  const file = join(dir, "crucible.toml");
  writeFileSync(file, `[server]\nhost = "127.0.0.1"\nport = 0\n${timeZoneLine}`);

  const child = Bun.spawn({
    cmd: ["bun", "run", "--no-env-file", "src/server.ts"],
    cwd: REPO_ROOT,
    env: childEnv(dir),
    stdout: "pipe",
    stderr: "pipe",
  });
  children.push(child);
  const out = { text: "" };
  const err = { text: "" };
  const drained = Promise.all([collect(child.stdout, out), collect(child.stderr, err)]);

  const deadline = Date.now() + 30_000;
  let port = 0;
  while (port === 0 && Date.now() < deadline) {
    const match = out.text.match(/listening on http:\/\/localhost:(\d+)/);
    if (match !== null) port = Number(match[1]);
    else await Bun.sleep(25);
  }
  expect(port === 0 ? `the board printed no banner within 30s:\n${out.text}\n${err.text}` : "").toBe("");

  const res = await fetch(`http://127.0.0.1:${port}/api/v2/health`);
  expect(res.status).toBe(200);
  const health = (await res.json()) as Record<string, unknown>;

  child.kill();
  await child.exited;
  await drained;
  return { output: `${out.text}\n${err.text}`, health, file };
}

/** The lines of the boot's output that name the setting. */
function linesNamingTheSetting(output: string): string[] {
  return output.split("\n").filter((line) => line.includes("time_zone"));
}

describe("a time_zone that is no time zone is reported at boot, and the board reads UTC", () => {
  test("a name that is no time zone: the board starts, answers timeZone \"UTC\", and one boot line names the file and the value", async () => {
    const boot = await bootWith('time_zone = "Not/A_Zone"\n');
    expect(boot.health.ok).toBe(true);
    expect(boot.health.timeZone).toBe("UTC");
    const warned = linesNamingTheSetting(boot.output);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain(boot.file);
    expect(warned[0]).toContain("Not/A_Zone");
  }, 60_000);

  test("an empty name: the board starts, answers timeZone \"UTC\", and one boot line names the file", async () => {
    const boot = await bootWith('time_zone = ""\n');
    expect(boot.health.ok).toBe(true);
    expect(boot.health.timeZone).toBe("UTC");
    const warned = linesNamingTheSetting(boot.output);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain(boot.file);
  }, 60_000);

  test("a value that is not a string: the board starts, answers timeZone \"UTC\", and one boot line names the file and the value", async () => {
    const boot = await bootWith("time_zone = 330\n");
    expect(boot.health.ok).toBe(true);
    expect(boot.health.timeZone).toBe("UTC");
    const warned = linesNamingTheSetting(boot.output);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain(boot.file);
    expect(warned[0]!.replace(boot.file, "")).toContain("330");
  }, 60_000);

  test("a real zone is read and draws no warning: time_zone = \"Asia/Kolkata\"", async () => {
    const boot = await bootWith('time_zone = "Asia/Kolkata"\n');
    expect(boot.health.timeZone).toBe("Asia/Kolkata");
    expect(linesNamingTheSetting(boot.output)).toEqual([]);
  }, 60_000);
});
