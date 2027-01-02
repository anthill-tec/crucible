// A page mounted by the shared UI mount keeps its mutation observers through a
// garbage collection, as a browser does:
//
//   - an observer on the page's body, with two full collections and a turn of
//     the timers between its `observe` and a change, still hears the change;
//   - an observer that disconnects and observes again hears the next change
//     after the same collections, and hears nothing while disconnected;
//   - a page mounted after another one was unmounted keeps its observers too.
//
// Driven through the real `mountUi` (the real public/app.js in happy-dom), the
// board answered by an in-process stub fetch. No server, no socket, no spawn.
// What is compared is a count of records and the ids of the nodes they added,
// never an element.
import { afterEach, describe, expect, test } from "bun:test";
import { settleDom } from "../helpers/dom-settle";
import { mountUi, unmountUi } from "../helpers/ui-mount";

/** Bun's own Response, taken before the window replaces the global with its own. */
const NativeResponse = globalThis.Response;

/** A body every read of the shell's boot accepts: an empty, healthy board. */
const EMPTY_BOARD = {
  ok: true,
  projects: [],
  agents: [],
  events: [],
  openRuns: [],
  plans: [],
  version: "2.0.0-test",
  counts: { projects: 0, agents: 0, events: 0 },
};

async function emptyBoard(): Promise<Response> {
  return new NativeResponse(JSON.stringify(EMPTY_BOARD), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/** Two full collections with a turn of the timers between, after one that ends the current job. */
async function collectGarbage(): Promise<void> {
  await settleDom({ ticks: 1 });
  Bun.gc(true);
  await settleDom({ ticks: 1 });
  Bun.gc(true);
}

/** What an observer heard: the ids of the nodes its records added, in order. */
function listen(): { heard: string[]; observer: MutationObserver } {
  const heard: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of Array.from(record.addedNodes)) {
        heard.push((node as Element).id);
      }
    }
  });
  return { heard, observer };
}

/** Add a marked node to the page's body, then let the observers' microtasks run. */
async function addToBody(id: string): Promise<void> {
  const node = document.createElement("div");
  node.id = id;
  document.body.append(node);
  await settleDom({ ticks: 1 });
}

afterEach(async () => {
  await unmountUi();
});

describe("a mounted page's observers outlive a garbage collection", () => {
  test("an observer on the body hears a change made after two collections", async () => {
    await mountUi({ fetch: emptyBoard });
    const { heard, observer } = listen();
    observer.observe(document.body, { childList: true, subtree: true });

    await collectGarbage();
    await addToBody("after-the-collection");

    expect(heard).toEqual(["after-the-collection"]);
    observer.disconnect();
  });

  test("an observer that disconnects hears nothing, and observing again hears the next change after two collections", async () => {
    await mountUi({ fetch: emptyBoard });
    const { heard, observer } = listen();
    observer.observe(document.body, { childList: true });
    observer.disconnect();

    await addToBody("while-disconnected");
    observer.observe(document.body, { childList: true });
    await collectGarbage();
    await addToBody("observed-again");

    expect(heard).toEqual(["observed-again"]);
    observer.disconnect();
  });

  test("a page mounted after an unmount keeps its observers through two collections", async () => {
    await mountUi({ fetch: emptyBoard });
    await unmountUi();
    await mountUi({ fetch: emptyBoard });
    const { heard, observer } = listen();
    observer.observe(document.body, { childList: true });

    await collectGarbage();
    await addToBody("on-the-second-page");

    expect(heard).toEqual(["on-the-second-page"]);
    observer.disconnect();
  });
});
