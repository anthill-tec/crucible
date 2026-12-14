// A release record a pre-board backfill wrote STORES its own `crs` list on its
// payload. No release post stores a list any more, and no repair rewrites one,
// so a fixture that needs a stored list — or a narrower one — writes it the way
// such a record holds it: on the shipped record's stored payload, the field the
// store reads it back from.
import { expect } from "bun:test";
import type { Database } from "bun:sqlite";
import type { Store } from "../../src/store.ts";

/**
 * Set the release record `recordId`'s stored `crs` to `crs`, replacing any list
 * it held, and assert exactly one record changed.
 */
export function storeLegacyList(store: Store, recordId: string, crs: readonly string[]): void {
  const written = (store as unknown as { db: Database }).db
    .query(`UPDATE milestones SET payload = json_set(payload, '$.crs', json(?)) WHERE id = ?`)
    .run(JSON.stringify(crs), recordId);
  expect(written.changes).toBe(1);
}
