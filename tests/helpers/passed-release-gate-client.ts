// A repository's `clients/python-crucible.py` for scratch worlds that drive
// `scripts/release.sh finish` on a release branch: `finish` reads the release
// gate's result through `release-gate --release X.Y.Z --status --format json`
// before it writes anything, and refuses a release whose newest gate run did
// not pass on the HEAD it finishes.
//
// This client answers that read with a passed run on the repository's own
// HEAD (`git rev-parse HEAD`, asked when the read is made), so a world whose
// subject is another guard or the report reaches it. Every other call is
// either handed to a real client (`delegate`, by exec, with its argv
// unchanged) or refused the way a missing client file is (exit 2, nothing on
// stdout).
import { chmodSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const CLIENT_NAME = "python-crucible.py";

export interface PassedGateClientOptions {
  /** The real client every call but the status read is handed to; absent, those calls exit 2. */
  delegate?: string;
}

/** The Python source of the client. */
export function passedReleaseGateClient(opts: PassedGateClientOptions = {}): string {
  const delegate = opts.delegate === undefined ? "None" : JSON.stringify(opts.delegate);
  return `#!/usr/bin/env python3
import json, os, subprocess, sys
argv = sys.argv[1:]
DELEGATE = ${delegate}
if argv[:1] == ["release-gate"] and "--status" in argv:
    release = argv[argv.index("--release") + 1] if "--release" in argv[:-1] else ""
    head = subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    print(json.dumps({"ok": True, "release": release, "gateRun": "gr-scratch-passed", "outcome": "passed",
                      "head": head, "filedAt": 1797768000000}))
    sys.exit(0)
if DELEGATE is not None:
    os.execv(sys.executable, [sys.executable, DELEGATE, *argv])
sys.stderr.write("python-crucible.py: this scratch client answers only release-gate --status\\n")
sys.exit(2)
`;
}

/** Writes the client as `<clientsDir>/python-crucible.py`, executable. */
export function installPassedReleaseGateClient(clientsDir: string, opts: PassedGateClientOptions = {}): string {
  const path = join(clientsDir, CLIENT_NAME);
  writeFileSync(path, passedReleaseGateClient(opts));
  chmodSync(path, 0o755);
  return path;
}

/**
 * Makes `clientsDir` a copy of the real client directory `realDir` (each entry
 * a symlink to its real file), except `python-crucible.py`: that one answers
 * the gate's status read and hands every other call to the real one.
 */
export function linkRealClientsPassingTheGate(realDir: string, clientsDir: string): void {
  mkdirSync(clientsDir, { recursive: true });
  for (const entry of readdirSync(realDir)) {
    if (entry !== CLIENT_NAME) symlinkSync(join(realDir, entry), join(clientsDir, entry));
  }
  installPassedReleaseGateClient(clientsDir, { delegate: join(realDir, CLIENT_NAME) });
}
