// The checks a reported body's fields are held to, shared by every report the
// board records: an agent's session (src/agent-sessions.ts) and the project's
// interactions (src/interactions.ts). Each check names the field it refuses.

/** A parse that either holds its value or names the field it refused. */
export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

export function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** The most characters of a text a refusal quotes; a longer text is quoted cut short. */
const QUOTED_TEXT_MAX = 60;

/**
 * A value as a refusal quotes it: an object or a list only by its kind, never
 * what it holds, and a long text cut short.
 */
export function got(value: unknown): string {
  if (value === undefined) return "nothing";
  if (Array.isArray(value)) return "a list";
  if (typeof value === "object" && value !== null) return "an object";
  if (typeof value === "string") {
    const characters = [...value];
    if (characters.length > QUOTED_TEXT_MAX) {
      return `${JSON.stringify(characters.slice(0, QUOTED_TEXT_MAX).join(""))}… (${characters.length} characters)`;
    }
  }
  return JSON.stringify(value);
}

/** `{[key]: value}`, or nothing when the value is null: a fact never given reads absent. */
export function present<K extends string, V>(key: K, value: V | null): { [P in K]?: V } {
  return (value === null ? {} : { [key]: value }) as { [P in K]?: V };
}

/**
 * The refusal of the first key of `raw` that is not one of `allowed`, naming
 * it by its path under `prefix`; null when every key is allowed.
 */
export function unknownField(
  raw: Record<string, unknown>,
  allowed: readonly string[],
  prefix: string,
  what: string,
): { ok: false; error: string } | null {
  const extra = Object.keys(raw).find((key) => !allowed.includes(key));
  if (extra === undefined) return null;
  return {
    ok: false,
    error: `${prefix}${extra} is not a field of ${what}, which has ${allowed.map((key) => prefix + key).join(", ")}`,
  };
}

/** An optional non-empty string field. */
export function optionalText(body: Record<string, unknown>, field: string): Parsed<string | undefined> {
  const value = body[field];
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== "string" || value.length === 0) {
    return { ok: false, error: `${field} must be a non-empty string (got ${got(value)})` };
  }
  return { ok: true, value };
}

/** An optional text field holding more than blanks; kept as given. */
export function optionalWords(body: Record<string, unknown>, field: string): Parsed<string | undefined> {
  const value = body[field];
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== "string" || value.trim().length === 0) {
    return { ok: false, error: `${field} must be a text of more than blanks (got ${got(value)})` };
  }
  return { ok: true, value };
}

/** A required text field holding more than blanks; kept as given. */
export function requiredWords(body: Record<string, unknown>, field: string): Parsed<string> {
  if (body[field] === undefined) return { ok: false, error: `${field} is required, a text of more than blanks` };
  const parsed = optionalWords(body, field);
  if (!parsed.ok) return parsed;
  return { ok: true, value: parsed.value! };
}

/**
 * How far ahead of the board's clock a reported time may be: a caller's clock
 * a little ahead is accepted, one further ahead is refused, so no stored
 * session ends before it starts and no message is dated in the future. Every
 * reported time is held to it: a session's, an event's and a message's.
 */
export const REPORT_CLOCK_SKEW_MS = 5 * 60_000;

/** An optional instant in epoch milliseconds, no further ahead of the board's clock than the skew. */
export function optionalInstant(body: Record<string, unknown>, field: string): Parsed<number | undefined> {
  const value = body[field];
  if (value === undefined) return { ok: true, value: undefined };
  if (!isCount(value)) {
    return { ok: false, error: `${field} must be an instant in epoch milliseconds (got ${got(value)})` };
  }
  const now = Date.now();
  if (value > now + REPORT_CLOCK_SKEW_MS) {
    return {
      ok: false,
      error:
        `${field} ${value} is more than ${REPORT_CLOCK_SKEW_MS / 60_000} minutes ahead of the board's clock (${now}); ` +
        `report it on a clock within that of the board's, or leave it out for the board's own`,
    };
  }
  return { ok: true, value };
}

/** An optional integer field, a cycle id; null and every non-integer are refused. */
export function optionalInteger(body: Record<string, unknown>, field: string, what: string): Parsed<number | undefined> {
  const value = body[field];
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== "number" || !Number.isInteger(value)) {
    return { ok: false, error: `${field} must be an integer ${what} (got ${got(value)})` };
  }
  return { ok: true, value };
}
