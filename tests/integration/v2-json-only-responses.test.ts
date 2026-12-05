// CR-CRU-132 §S1 — the response gate answers JSON, always. RED phase.
//
// The server still renders every v2 GET as TOON when asked: `reply()`
// (`reply` in `src/v2.ts`) branches on `wantsToon()` and answers `text/toon`.
// §S1 DELETES that branch, `wantsToon`, `truncatedToon`, `jsonVariantUrl`,
// `TOON_MAX_BYTES`, the `toToon` import and `src/toon.ts` itself, and MOVES
// `@toon-format/toon` from `dependencies` to `devDependencies` so the
// server's runtime dependency set becomes empty while the client-emit
// oracle keeps its reference decoder.
//
// HOW EACH TEST BELOW FAILED BEFORE §S1 — stated per test in its own
// comment: the negotiation tests (the server answered `text/toon;
// charset=utf-8`, not JSON), the body-byte-identity test, and the clean
// production-install test (a `bun install --production` of the old tree
// installed `@toon-format/toon`). `?fmt=json` passed then and must keep
// passing: this CR drops an ENCODING, never a payload.
//
// NO TEST HERE ASSERTS A REFUSAL. §S1 makes `?fmt=toon` INERT, not an
// error — each negotiation test pins 200 + `application/json` AND pins
// "not 406", so a future 406 fails here rather than passing as "TOON is
// gone".
import { describe, test, expect, afterEach } from "bun:test";
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../../src/server.ts";
import { REPO_ROOT } from "../helpers/source-scan.ts";

describe("the v2 response gate answers JSON, always (CR-CRU-132 §S1)", () => {
  let handle: ReturnType<typeof startServer> | undefined;
  const scratchDirs: string[] = [];
  // CR-CRU-139 §S1 — every server this suite SPAWNS, killed unconditionally at
  // teardown as well as on its own path. A child that outlives its test does
  // not merely linger: it HOLDS A PORT, and an orphan is how a resolved
  // listener becomes a bound one nobody is tracking.
  const spawnedServers: Array<{ kill(): void }> = [];

  afterEach(() => {
    handle?.stop();
    handle = undefined;
    while (spawnedServers.length > 0) {
      spawnedServers.pop()!.kill();
    }
    while (scratchDirs.length > 0) {
      rmSync(scratchDirs.pop()!, { recursive: true, force: true });
    }
  });

  async function get(path: string, init?: RequestInit): Promise<Response> {
    return fetch(`http://localhost:${handle!.server.port}${path}`, init);
  }

  // ── AC5 + AC6 + AC7 — inert, never refused ───────────────────────────────

  describe("a TOON request is INERT — answered in JSON, never refused", () => {
    test("GET /api/v2/events?fmt=toon answers JSON 200 with content-type application/json, never text/toon", async () => {
      // FAILS IF THE CODE DOES NOTHING: today this route answers
      // `text/toon; charset=utf-8` with a TOON body, so both the
      // content-type assertion and the `res.json()` parse fail.
      handle = startServer({ port: 0, dbPath: ":memory:" });

      const res = await get("/api/v2/events?fmt=toon");

      expect(res.status).toBe(200);
      const contentType = res.headers.get("content-type") ?? "";
      expect(contentType).toContain("application/json");
      // NEGATIVE — inert, not a new refusal: no 406, no error envelope, and
      // not a whiff of the retired media type.
      expect(res.status).not.toBe(406);
      expect(contentType).not.toContain("toon");
      const body = (await res.json()) as { ok: boolean; events: unknown[] };
      expect(body.ok).toBe(true);
      expect(Array.isArray(body.events)).toBe(true);
    });

    test("GET /api/v2 with Accept: text/toon answers JSON 200 with content-type application/json, never text/toon", async () => {
      // FAILS IF THE CODE DOES NOTHING: `wantsToon()` reads the Accept
      // header today and this GET comes back as TOON text.
      handle = startServer({ port: 0, dbPath: ":memory:" });

      const res = await get("/api/v2", { headers: { Accept: "text/toon" } });

      expect(res.status).toBe(200);
      const contentType = res.headers.get("content-type") ?? "";
      expect(contentType).toContain("application/json");
      expect(res.status).not.toBe(406);
      expect(contentType).not.toContain("toon");
      const body = (await res.json()) as { ok: boolean; service: string };
      expect(body.ok).toBe(true);
      expect(body.service).toBe("crucible");
    });

    test("GET /api/v2/agents with Accept listing text/toon among other media types answers JSON 200 — the header-substring path is gone too", async () => {
      // FAILS IF THE CODE DOES NOTHING: `(accept ?? "").includes("toon")`
      // matches this header today and selects TOON.
      handle = startServer({ port: 0, dbPath: ":memory:" });

      const res = await get("/api/v2/agents", {
        headers: { Accept: "text/html, text/toon;q=0.9, */*;q=0.1" },
      });

      expect(res.status).toBe(200);
      const contentType = res.headers.get("content-type") ?? "";
      expect(contentType).toContain("application/json");
      expect(res.status).not.toBe(406);
      expect(contentType).not.toContain("toon");
      const body = (await res.json()) as { ok: boolean; agents: unknown[] };
      expect(body.ok).toBe(true);
      expect(Array.isArray(body.agents)).toBe(true);
    });

    test("the ?fmt=toon body is BYTE-IDENTICAL to the same GET's ordinary JSON body — the parameter changes nothing at all", async () => {
      // FAILS IF THE CODE DOES NOTHING: today the two bodies are different
      // encodings of the same payload (`ok: true\nplans: []` vs
      // `{"ok":true,"plans":[]}`), so the string comparison fails.
      handle = startServer({ port: 0, dbPath: ":memory:" });

      const plain = await (await get("/api/v2/plans")).text();
      const negotiated = await (await get("/api/v2/plans?fmt=toon")).text();

      // POSITIVE — the exact JSON body, both times.
      expect(plain).toBe('{"ok":true,"plans":[]}');
      expect(negotiated).toBe(plain);
    });

    test("GREEN-GUARD — GET /api/v2/events?fmt=json still answers JSON 200, the documented escape hatch callers may have written down", async () => {
      // PASSES TODAY and must keep passing: `?fmt=json` is not retired by
      // this CR, only made redundant. It fails if GREEN over-reaches and
      // starts refusing an unknown `fmt` value.
      handle = startServer({ port: 0, dbPath: ":memory:" });

      const res = await get("/api/v2/events?fmt=json");

      expect(res.status).toBe(200);
      expect(res.headers.get("content-type") ?? "").toContain("application/json");
      const body = (await res.json()) as { ok: boolean };
      expect(body.ok).toBe(true);
    });
  });

  // ── AC3 + AC4 — the dependency moves, it does not leave ──────────────────

  describe("the server's runtime dependency set becomes empty", () => {
    test(
      "a clean `bun install --production` of the staged server tree installs NO runtime dependency, and that tree still boots and serves GET /api/v2/health",
      async () => {
        // FAILS IF THE CODE DOES NOTHING: a production install of today's
        // package.json materialises node_modules/@toon-format, so the first
        // assertion fails right now.
        //
        // AND IT IS THE ONE TEST THAT CATCHES A HALF-DONE §S1: once the
        // dependency has moved, a leftover `import … from
        // "@toon-format/toon"` anywhere in src/ makes the boot below die
        // with a module-resolution error against a tree that genuinely does
        // not have the package — which a `bun test` run inside the repo
        // (where devDependencies ARE installed) can never reveal.
        //
        // Staged copy, never the working checkout: the install writes
        // node_modules and a lockfile, and the boot writes a database.
        const staged = mkdtempSync(join(tmpdir(), "crucible-production-boot-"));
        scratchDirs.push(staged);
        for (const entry of ["package.json", "bun.lock", "src", "bin", "public"]) {
          cpSync(join(REPO_ROOT, entry), join(staged, entry), { recursive: true });
        }

        const install = Bun.spawnSync({
          cmd: ["bun", "install", "--production"],
          cwd: staged,
          stdout: "pipe",
          stderr: "pipe",
        });
        // The install's own failure channel, stated rather than swallowed:
        // a non-zero exit reports bun's stderr here instead of surfacing
        // three assertions later as a confusing "boots fine".
        expect(
          install.exitCode === 0 ? "" : install.stderr.toString().slice(-2000),
        ).toBe("");

        // CR-CRU-139 §S1/§S1b — the listener of a server started as a
        // SUBPROCESS is steered by ITS OWN FILE, never by an export:
        // `$CRUCIBLE_PORT` is retired and no longer read, so a child left to
        // the environment would fall through to the shipped default and bind
        // :3849 — a port reserved on this machine. `serverConfigPath()`
        // resolves `dirname(CRUCIBLE_DB)/crucible.toml`, which is the staged
        // tree, and `port = 0` there is the FILE asking the kernel to choose,
        // so the banner below still reports a real ephemeral port.
        writeFileSync(
          join(staged, "crucible.toml"),
          '[server]\nhost = "127.0.0.1"\nport = 0\n',
        );
        const proc = Bun.spawn({
          cmd: ["bun", "run", "--no-env-file", "src/server.ts"],
          cwd: staged,
          env: {
            ...process.env,
            CRUCIBLE_DB: join(staged, "boot-probe.db"),
          },
          stdout: "pipe",
          stderr: "pipe",
        });
        spawnedServers.push(proc);

        let port = 0;
        let bootFailure = "";
        try {
          port = await Promise.race([
            (async () => {
              const reader = proc.stdout.getReader();
              const decoder = new TextDecoder();
              let seen = "";
              try {
                for (;;) {
                  const { value, done } = await reader.read();
                  if (done) throw new Error(`server exited without a banner: ${seen}`);
                  seen += decoder.decode(value, { stream: true });
                  const match = seen.match(/listening on http:\/\/localhost:(\d+)/);
                  if (match) return Number(match[1]);
                }
              } finally {
                reader.releaseLock();
              }
            })(),
            new Promise<number>((_, reject) =>
              setTimeout(() => reject(new Error("boot timed out after 60s")), 60_000),
            ),
          ]);
        } catch (err) {
          proc.kill();
          const stderr = await new Response(proc.stderr).text();
          bootFailure = `${(err as Error).message}\n${stderr}`.slice(0, 4000);
        }

        // The failure channel, stated rather than swallowed: a boot that
        // dies on a missing module reports the module here.
        expect(bootFailure).toBe("");
        expect(port).toBeGreaterThan(0);

        try {
          const res = await fetch(`http://localhost:${port}/api/v2/health`);
          expect(res.status).toBe(200);
          expect(res.headers.get("content-type") ?? "").toContain("application/json");
          const body = (await res.json()) as { ok: boolean; status: string };
          expect(body.ok).toBe(true);
          expect(typeof body.status).toBe("string");
        } finally {
          proc.kill();
          await proc.exited;
        }

        // THE RED ASSERTION, deliberately LAST so the boot above is really
        // exercised today: the boot half is the post-GREEN half-done-§S1
        // detector, and an assertion placed before it would short-circuit
        // the run and leave that machinery unproven until GREEN lands.
        // POSITIVE — a production install of this tree materialises no
        // runtime dependency whatsoever.
        expect(existsSync(join(staged, "node_modules", "@toon-format"))).toBe(false);
      },
      180_000,
    );
  });
});
