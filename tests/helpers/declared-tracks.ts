// A project is multi-track only when its queue declares more than one track
// (`declaredTracks`, src/store.ts). In a multi-track project a plan's lane is
// its own normalised track, so two CRs can hold open plans at once when they
// sit on different tracks; in a project whose queue declares at most one
// track, every plan shares the one lane.
//
// `declareQueueTracks` makes a fixture project multi-track without touching
// the CRs it files: one wave-less placeholder queue entry per track. A
// wave-less entry never blocks a wave and is never named as a wave's blocker,
// so the wave scope reads the board exactly as it did before.
import type { Store } from "../../src/store.ts";

/** The placeholder cr that declares `track` on the queue. */
export function trackHolderCr(track: string): string {
  return `LANE-HOLDER-${track}`;
}

/**
 * Write one wave-less placeholder entry per track into `projectKey`'s queue.
 * `replaceQueue` is a full replace, so this runs on an EMPTY queue only —
 * call it before anything else writes the queue.
 */
export function declareQueueTracks(
  store: Pick<Store, "listQueue" | "replaceQueue">,
  projectKey: string,
  tracks: readonly string[],
): void {
  const held = store.listQueue(projectKey);
  if (held.length > 0) {
    throw new Error(
      `declareQueueTracks needs an empty queue; ${projectKey} already holds ${held.map((e) => e.cr).join(", ")}`,
    );
  }
  store.replaceQueue(
    projectKey,
    tracks.map((track) => ({ cr: trackHolderCr(track), wave: "", dependsOn: [], track })),
  );
}
