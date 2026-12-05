// CR-CRU-043 §S1-§S3 — DB path resolution order, `resolveDbPath`
// (src/server.ts) driven directly as the pure resolver it is.
//
// Resolution order, first match wins:
//   1. explicit opts.dbPath (":memory:" included — the whole suite depends on it)
//   2. CRUCIBLE_DB env var
//   3. an already-existing ./data/crucible.db relative to CWD (ADOPT ONLY, never create)
//   4. $XDG_DATA_HOME/crucible/crucible.db, falling back to
//      ~/.local/share/crucible/crucible.db when XDG_DATA_HOME is unset
//
// The boot path's wiring of it is proven in
// tests/integration/db-path-resolution.test.ts.
//
// SAFETY: every test here uses a fresh os.tmpdir() scratch directory for the
// "CWD" side of the story. Nothing here ever writes to the real ~/.local/share,
// and nothing here touches this repo's own data/crucible.db.
import { describe, test, expect, afterAll, afterEach } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { resolveDbPath } from "../../src/server.ts";

/** Every scratch directory `freshTmpDir()` made — removed after each test
 *  (and once more after the file), whether the test passed or failed. */
const scratchDirs: string[] = [];

function removeScratchDirs(): void {
  for (const dir of scratchDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

afterEach(removeScratchDirs);
afterAll(removeScratchDirs);

function freshTmpDir(): string {
  // NEVER inside the repo — a fresh OS tmpdir per test.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "crucible-dbpath-test-"));
  scratchDirs.push(dir);
  return dir;
}

describe("resolveDbPath — pure resolution logic (§S1-§S3)", () => {
  test("precedence: explicit opts.dbPath wins over CRUCIBLE_DB, an existing ./data/crucible.db, and XDG", () => {
    const cwd = freshTmpDir();
    fs.mkdirSync(path.join(cwd, "data"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "data", "crucible.db"), "existing");

    const result = resolveDbPath({
      cwd,
      dbPath: "/explicit/path/x.db",
      env: { CRUCIBLE_DB: "/env/path/y.db", XDG_DATA_HOME: "/xdg" },
    });

    expect(result).toBe("/explicit/path/x.db");
  });

  test("precedence: CRUCIBLE_DB wins over an existing ./data/crucible.db and the XDG default", () => {
    const cwd = freshTmpDir();
    fs.mkdirSync(path.join(cwd, "data"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "data", "crucible.db"), "existing");

    const result = resolveDbPath({
      cwd,
      env: { CRUCIBLE_DB: "/env/path/y.db", XDG_DATA_HOME: "/xdg" },
    });

    expect(result).toBe("/env/path/y.db");
  });

  test("precedence: an existing ./data/crucible.db wins over the XDG default when no override is set", () => {
    const cwd = freshTmpDir();
    fs.mkdirSync(path.join(cwd, "data"), { recursive: true });
    const existing = path.join(cwd, "data", "crucible.db");
    fs.writeFileSync(existing, "existing");

    const result = resolveDbPath({ cwd, env: { XDG_DATA_HOME: "/xdg" } });

    expect(result).toBe(existing);
  });

  test("adopt-only: a data/ directory with no crucible.db file inside it never wins — falls through to XDG", () => {
    const cwd = freshTmpDir();
    fs.mkdirSync(path.join(cwd, "data"), { recursive: true }); // dir exists, file does not

    const result = resolveDbPath({ cwd, env: { XDG_DATA_HOME: "/xdg-home" } });

    expect(result).toBe(path.join("/xdg-home", "crucible", "crucible.db"));
    expect(result).not.toBe(path.join(cwd, "data", "crucible.db"));
  });

  test("falls through to $XDG_DATA_HOME/crucible/crucible.db when nothing else matches", () => {
    const cwd = freshTmpDir(); // no data/crucible.db here, no env overrides

    const result = resolveDbPath({ cwd, env: { XDG_DATA_HOME: "/xdg-home" } });

    expect(result).toBe(path.join("/xdg-home", "crucible", "crucible.db"));
  });

  test("XDG_DATA_HOME unset falls back to <HOME>/.local/share/crucible/crucible.db, never touching the real home", () => {
    const cwd = freshTmpDir(); // no data/crucible.db
    const fakeHome = "/fake/home/for/crucible/testing/only";

    const result = resolveDbPath({ cwd, env: { HOME: fakeHome } });

    expect(result).toBe(path.join(fakeHome, ".local", "share", "crucible", "crucible.db"));
    // Purely a string computation — nothing should exist on disk from it.
    expect(fs.existsSync(fakeHome)).toBe(false);
  });

  test(":memory: as explicit dbPath is returned unchanged, ignoring CRUCIBLE_DB and any existing data/crucible.db", () => {
    const cwd = freshTmpDir();
    fs.mkdirSync(path.join(cwd, "data"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "data", "crucible.db"), "existing");

    const result = resolveDbPath({
      cwd,
      dbPath: ":memory:",
      env: { CRUCIBLE_DB: "/should/be/ignored" },
    });

    expect(result).toBe(":memory:");
  });
});
