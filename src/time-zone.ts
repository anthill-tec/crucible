// The board's time zone: `time_zone` in the `[server]` table of the board's
// own `crucible.toml` (the file beside its database, {@link serverConfigPath}),
// an IANA name such as `Asia/Kolkata`, for every project on the board.
//
// Times are stored, answered by the API and computed in UTC. The zone decides
// only what a page prints, and where a local day begins. Unset, the board reads
// UTC. A value that is no time zone is refused: the board reads UTC and says so
// at boot, naming the file and the value, the way it reports a limit it refuses.
//
// Read at the point of use, like the limits (src/limits.ts): every call reads
// the file again, so a corrected file is seen without a restart.

import { readFileSync } from "node:fs";
import { serverConfigPath } from "./limits.ts";

/** The zone a board with no usable `time_zone` reads in. */
export const DEFAULT_TIME_ZONE = "UTC";

interface TimeZoneRead {
  /** The file the board reads, whether or not it is there. */
  file: string;
  /** Whether the `[server]` table names `time_zone` at all. */
  declared: boolean;
  /** The value as the file states it, when declared. */
  raw: unknown;
}

/** One read of the file's `[server] time_zone`. An absent or unparseable file declares nothing. */
function readTimeZone(): TimeZoneRead {
  const file = serverConfigPath();
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return { file, declared: false, raw: undefined };
  }
  let parsed: { server?: unknown };
  try {
    parsed = Bun.TOML.parse(text) as { server?: unknown };
  } catch {
    return { file, declared: false, raw: undefined };
  }
  const table = parsed?.server;
  if (typeof table !== "object" || table === null || !("time_zone" in table)) {
    return { file, declared: false, raw: undefined };
  }
  return { file, declared: true, raw: (table as Record<string, unknown>).time_zone };
}

/** Whether `name` is an IANA time zone this runtime knows. */
function isTimeZone(name: unknown): name is string {
  if (typeof name !== "string" || name === "") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

/**
 * The board's time zone: the `[server] time_zone` its `crucible.toml` sets,
 * as written, when that names a time zone; `UTC` when it is unset, when the
 * file is absent or does not parse, and when the value is no time zone.
 */
export function resolveTimeZone(): string {
  const { raw } = readTimeZone();
  return isTimeZone(raw) ? raw : DEFAULT_TIME_ZONE;
}

/**
 * The boot line a declared `time_zone` that is no time zone owes its operator,
 * naming the file and the value; `null` when the setting is unset or valid.
 */
export function timeZoneDisclosure(): string | null {
  const { file, declared, raw } = readTimeZone();
  if (!declared || isTimeZone(raw)) return null;
  return (
    `[crucible] WARNING: ${file} sets \`time_zone\` to ${JSON.stringify(raw)}, which is no ` +
    `IANA time zone — the value is REFUSED, so the board reads ${DEFAULT_TIME_ZONE} until the ` +
    `file is corrected.`
  );
}
