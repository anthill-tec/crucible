// The repository root, for tests that locate a shipped file (a vendored
// bundle, the shell, a fixture) relative to the checkout.
import { join } from "node:path";

export const REPO_ROOT = join(import.meta.dir, "..", "..");
