// Feature: a board whose own `crucible.toml` holds a bad price (a negative
// one, a text, or a table where a number belongs) still starts and keeps
// answering, and says so at boot, naming the file, the entry and the field,
// the way it reports an out-of-range limit. A good price draws no such line.
// What the bad price leaves running (the shipped price of that field) is
// proven in process by the session-cost suite.
//
// Why no fake proves it: the disclosure is printed on the real boot path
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

const MODEL = "claude-opus-5-5";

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

/** Start the board on a `crucible.toml` whose opus entry holds `priceLines`, read its health, then stop it. */
async function bootWith(priceLines: string): Promise<Boot> {
  const dir = mkdtempSync(join(tmpdir(), "crucible-price-boot-"));
  scratchDirs.push(dir);
  const file = join(dir, "crucible.toml");
  writeFileSync(file, `[server]\nhost = "127.0.0.1"\nport = 0\n\n[prices.anthropic."${MODEL}"]\n${priceLines}`);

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

/** The lines of the boot's output that name the priced model. */
function linesNamingTheEntry(output: string): string[] {
  return output.split("\n").filter((line) => line.includes(MODEL));
}

describe("a bad price is reported at boot, and the board starts", () => {
  test("a negative price: the board starts, and one boot line names the file, the entry, the field and the value", async () => {
    const boot = await bootWith("input = -4.0\n");
    expect(boot.health.ok).toBe(true);
    const warned = linesNamingTheEntry(boot.output);
    expect(warned, boot.output).toHaveLength(1);
    expect(warned[0]).toContain(boot.file);
    const rest = warned[0]!.replace(boot.file, "");
    expect(rest).toContain("input");
    expect(rest).toContain("-4");
  }, 60_000);

  test("a text where a price belongs: the board starts, and one boot line names the file, the entry, the field and the value", async () => {
    const boot = await bootWith('output = "twenty"\n');
    expect(boot.health.ok).toBe(true);
    const warned = linesNamingTheEntry(boot.output);
    expect(warned, boot.output).toHaveLength(1);
    expect(warned[0]).toContain(boot.file);
    const rest = warned[0]!.replace(boot.file, "");
    expect(rest).toContain("output");
    expect(rest).toContain("twenty");
  }, 60_000);

  test("a table where a price belongs: the board starts, and one boot line names the file, the entry and the field", async () => {
    const boot = await bootWith("cache_read = { usd = 0.2 }\n");
    expect(boot.health.ok).toBe(true);
    const warned = linesNamingTheEntry(boot.output);
    expect(warned, boot.output).toHaveLength(1);
    expect(warned[0]).toContain(boot.file);
    expect(warned[0]!.replace(boot.file, "")).toContain("cache_read");
  }, 60_000);

  test("good prices draw no line: input = 8.0, output = 40.0", async () => {
    const boot = await bootWith("input = 8.0\noutput = 40.0\n");
    expect(boot.health.ok).toBe(true);
    expect(linesNamingTheEntry(boot.output)).toEqual([]);
  }, 60_000);
});
