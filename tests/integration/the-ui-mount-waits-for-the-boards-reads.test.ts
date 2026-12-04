// The shared UI mount waits for the stubbed board's reads, and a read that
// never answers fails the wait BY NAME at its deadline:
//
//   - a mount whose stubbed board never answers one of its reads rejects with
//     `reads still in flight after <deadline>ms`, rather than resolving with
//     the read still pending;
//   - once a mount has settled, `settleReads()` over a read that never answers
//     rejects with the same message, rather than returning silently;
//   - with the test-only read-delay setting (`CRUCIBLE_UI_READ_DELAY_MS`)
//     unset, a read through the mounted window's fetch is not delayed: it
//     answers before one zero-length tick, and no timer above 0 ms is asked
//     for while it is in flight.
//
// Driven through the real `mountUi` and `settleReads`, the board answered by
// an in-process stub fetch (the mount's own `fetch` option). No server, no
// socket, no spawn. No timer above 0 ms is ever armed: from before the shell
// boots, every `setTimeout` above 0 ms and every `setInterval` the window is
// asked for is recorded and never armed, so the shell's poll, ticks and
// watchdog never run. The waits here are zero-length ticks only.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { settleDom } from "../helpers/dom-settle";
import { mountUi, settleReads, TICK_DEADLINE_MS, uiFetchLog, unmountUi } from "../helpers/ui-mount";

/** Bun's own Response, taken before the window replaces the global with its own. */
const NativeResponse = globalThis.Response;

const READ_DELAY_SETTING = "CRUCIBLE_UI_READ_DELAY_MS";

/** The read every refresh makes first: the one the never-answering board withholds. */
const PROJECTS_READ = "/api/v2/projects";

/** A read the test makes itself, after the mount, that the board never answers. */
const NEVER_ANSWERED_READ = "/api/v2/a-read-the-board-never-answers";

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

function emptyBoardAnswer(): Response {
  return new NativeResponse(JSON.stringify(EMPTY_BOARD), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/** A board that answers every read at once, except `withheld`, which it never answers. */
function boardWithholding(withheld: string): (url: string) => Promise<Response> {
  return async (url: string) => {
    if (url.split("?")[0] === withheld) return new Promise<Response>(() => {});
    return emptyBoardAnswer();
  };
}

/** A board that answers every read at once. */
async function answeringBoard(): Promise<Response> {
  return emptyBoardAnswer();
}

const teardowns: Array<() => void | Promise<void>> = [];
let savedDelaySetting: string | undefined;

beforeEach(() => {
  savedDelaySetting = process.env[READ_DELAY_SETTING];
  delete process.env[READ_DELAY_SETTING];
});

afterEach(async () => {
  for (const teardown of teardowns.splice(0).reverse()) await teardown();
  await unmountUi();
  if (savedDelaySetting === undefined) delete process.env[READ_DELAY_SETTING];
  else process.env[READ_DELAY_SETTING] = savedDelaySetting;
});

/** Every timer delay the window was asked for, in order (intervals included). */
type TimerLog = { timeouts: number[]; intervals: number[] };

/** Record every timer the window is asked for. A 0 ms timeout — a render step
 *  or a tick — is armed; a timeout above 0 ms and every interval are recorded
 *  and never armed, so no real wait is taken and nothing they carry ever runs. */
function holdTimers(): TimerLog {
  const log: TimerLog = { timeouts: [], intervals: [] };
  const realTimeout = globalThis.setTimeout;
  let handle = 0;
  const timeoutSpy = spyOn(globalThis, "setTimeout").mockImplementation(((
    fn: () => void,
    ms?: number,
    ...rest: unknown[]
  ) => {
    const delay = typeof ms === "number" ? ms : 0;
    log.timeouts.push(delay);
    if (delay > 0) {
      handle += 1;
      return handle;
    }
    return realTimeout(fn, 0, ...rest);
  }) as unknown as typeof setTimeout);
  const intervalSpy = spyOn(globalThis, "setInterval").mockImplementation(((_fn: () => void, ms?: number) => {
    log.intervals.push(typeof ms === "number" ? ms : 0);
    handle += 1;
    return handle;
  }) as unknown as typeof setInterval);
  teardowns.push(() => {
    timeoutSpy.mockRestore();
    intervalSpy.mockRestore();
  });
  return log;
}

describe("the UI mount waits for the board's reads", () => {
  test("a mount whose board never answers one of its reads fails naming the reads still in flight at the deadline", async () => {
    let timers: TimerLog = { timeouts: [], intervals: [] };
    const mounting = mountUi({
      fetch: boardWithholding(PROJECTS_READ),
      beforeBoot: () => (timers = holdTimers()),
    });

    await expect(mounting).rejects.toThrow(`reads still in flight after ${TICK_DEADLINE_MS}ms`);
    // The withheld read was really made by the shell, through the stubbed board.
    expect(uiFetchLog).toContain(PROJECTS_READ);
    // The deadline was waited out on zero-length ticks, never on a timer above 0 ms.
    expect(timers.timeouts.filter((ms) => ms === TICK_DEADLINE_MS)).toEqual([]);
  });

  test("after a settled mount, settleReads over a read that never answers fails naming the reads still in flight at the deadline", async () => {
    const board = boardWithholding(NEVER_ANSWERED_READ);
    let timers: TimerLog = { timeouts: [], intervals: [] };
    await mountUi({ fetch: board, beforeBoot: () => (timers = holdTimers()) });

    // Every read the mount made has answered: a settle over them returns.
    await settleReads();
    expect(uiFetchLog).not.toContain(NEVER_ANSWERED_READ);

    // One read through the mounted window's (wrapped) fetch that never answers.
    void globalThis.fetch(NEVER_ANSWERED_READ);
    expect(uiFetchLog[uiFetchLog.length - 1]).toBe(NEVER_ANSWERED_READ);

    await expect(settleReads()).rejects.toThrow(`reads still in flight after ${TICK_DEADLINE_MS}ms`);
    expect(timers.timeouts.filter((ms) => ms === TICK_DEADLINE_MS)).toEqual([]);
  });

  test("with the read-delay setting unset, a read answers before one zero-length tick and arms no timer above 0 ms", async () => {
    expect(process.env[READ_DELAY_SETTING]).toBeUndefined();
    let timers: TimerLog = { timeouts: [], intervals: [] };
    await mountUi({ fetch: answeringBoard, beforeBoot: () => (timers = holdTimers()) });

    const timeoutsBefore = timers.timeouts.length;
    const intervalsBefore = timers.intervals.length;
    let answered = false;
    const read = globalThis.fetch("/api/v2/health").then((response) => {
      answered = true;
      return response;
    });

    await settleDom({ ticks: 1 });

    expect(answered).toBe(true);
    // The read went through the mounted window's stubbed board, and answered with its body.
    expect(uiFetchLog[uiFetchLog.length - 1]).toBe("/api/v2/health");
    const response = await read;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(EMPTY_BOARD);
    // While it was in flight, the only timer asked for was the tick's own 0 ms one.
    expect(timers.timeouts.slice(timeoutsBefore)).toEqual([0]);
    expect(timers.intervals.slice(intervalsBefore)).toEqual([]);
  });
});
