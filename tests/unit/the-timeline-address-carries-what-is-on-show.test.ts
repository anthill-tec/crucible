// The Timeline's address carries what is on show, and an address is read back
// into what it names, as pure functions of public/app-logic.mjs (the contract
// this suite sets):
//
//   timelineAddressOf({ view, scope, fitted })
//     `view` {since, until} (epoch ms) or null; `scope` the scope lit
//     ({kind: "cr", cr} | {kind: "wave", release, wave} | {kind: "release",
//     release}) or null; `fitted` true while the view is that scope's fit.
//     → the address's search: "" with no view; while a scope is fitted, that
//     scope alone (`?cr=…`, `?release=…&wave=…`, `?release=…`); once the
//     reader has moved from the fit, or with no scope, the stretch on show
//     (`?since=<ms>&until=<ms>`, whole milliseconds).
//   timelineAddressRead(search, queue)
//     `search` as location.search gives it; `queue` the board's queue rows
//     ({cr, release, wave}).
//     → {scope} for a CR, a wave or a release the queue holds; {view:
//     {since, until}} for a stretch; null for none and for nonsense (letters,
//     `since` not before `until`, a CR, wave or release the queue doesn't
//     hold). A stretch over 31 days is cut to 31 days, one under five minutes
//     widened to five, each within or around what was asked.
//
// Each function is looked up by name, so each test fails on its own while it
// is missing.
import { describe, expect, test } from "bun:test";
import * as logic from "../../public/app-logic.mjs";

type Scope = { kind: "cr"; cr: string } | { kind: "wave"; release: string; wave: string } | { kind: "release"; release: string };
interface Stretch {
  since: number;
  until: number;
}
interface QueueRow {
  cr: string;
  release: string | null;
  wave: string;
}
type Read = { scope: Scope } | { view: Stretch } | null;
interface AddressLogic {
  timelineAddressOf(shown: { view: Stretch | null; scope: Scope | null; fitted: boolean }): string;
  timelineAddressRead(search: string, queue: readonly QueueRow[]): Read;
}
const L = logic as unknown as AddressLogic;
const addressOf: AddressLogic["timelineAddressOf"] = (...a) => L.timelineAddressOf(...a);
const addressRead: AddressLogic["timelineAddressRead"] = (...a) => L.timelineAddressRead(...a);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const T = Date.UTC(2026, 11, 28, 6, 0, 0);

const QUEUE: QueueRow[] = [
  { cr: "CR-OLD", release: "0.9.0", wave: "1" },
  { cr: "CR-A", release: "1.1.0", wave: "12" },
  { cr: "CR-C", release: "1.1.0", wave: "13" },
  { cr: "CR-loose", release: null, wave: "" },
];

/** The address's parameters, as a page reading it back would see them. */
function paramsOf(search: string): Record<string, string> {
  expect(search === "" || search.startsWith("?"), `an address's search: ${search}`).toBe(true);
  return Object.fromEntries(new URLSearchParams(search));
}

describe("the address says what is on show", () => {
  test("a CR fitted is the CR alone, with no stretch", () => {
    const search = addressOf({ view: { since: T, until: T + HOUR }, scope: { kind: "cr", cr: "CR-C" }, fitted: true });
    expect(paramsOf(search)).toEqual({ cr: "CR-C" });
  });

  test("a wave fitted is its release and its wave, a release fitted its release alone", () => {
    const wave = addressOf({ view: { since: T, until: T + DAY }, scope: { kind: "wave", release: "1.1.0", wave: "13" }, fitted: true });
    expect(paramsOf(wave)).toEqual({ release: "1.1.0", wave: "13" });
    const release = addressOf({ view: { since: T, until: T + 9 * DAY }, scope: { kind: "release", release: "1.1.0" }, fitted: true });
    expect(paramsOf(release)).toEqual({ release: "1.1.0" });
  });

  test("once the reader has moved from the fit, the stretch on show in whole milliseconds, the scope no longer named", () => {
    const search = addressOf({ view: { since: T + 1_234.6, until: T + HOUR + 5_678.2 }, scope: { kind: "cr", cr: "CR-C" }, fitted: false });
    const params = paramsOf(search);
    expect(Object.keys(params).sort()).toEqual(["since", "until"]);
    expect(Number(params.since)).toBe(Math.round(T + 1_234.6));
    expect(Number(params.until)).toBe(Math.round(T + HOUR + 5_678.2));
    expect(params.since).toMatch(/^\d+$/);
  });

  test("with no scope lit, the stretch on show", () => {
    expect(paramsOf(addressOf({ view: { since: T, until: T + HOUR }, scope: null, fitted: false }))).toEqual({ since: String(T), until: String(T + HOUR) });
  });

  test("with no view yet, nothing", () => {
    expect(addressOf({ view: null, scope: null, fitted: false })).toBe("");
  });

  test("a name with characters an address must escape comes back whole", () => {
    const search = addressOf({ view: { since: T, until: T + HOUR }, scope: { kind: "wave", release: "1.1.0 & more", wave: "13/b" }, fitted: true });
    expect(paramsOf(search)).toEqual({ release: "1.1.0 & more", wave: "13/b" });
  });
});

describe("an address is read back into what it names", () => {
  test("a CR, a wave and a release the queue holds are read as scopes", () => {
    expect(addressRead("?cr=CR-C", QUEUE)).toEqual({ scope: { kind: "cr", cr: "CR-C" } });
    expect(addressRead("?release=1.1.0&wave=12", QUEUE)).toEqual({ scope: { kind: "wave", release: "1.1.0", wave: "12" } });
    expect(addressRead("?release=0.9.0", QUEUE)).toEqual({ scope: { kind: "release", release: "0.9.0" } });
  });

  test("a CR of no release is read as a scope too", () => {
    expect(addressRead("?cr=CR-loose", QUEUE)).toEqual({ scope: { kind: "cr", cr: "CR-loose" } });
  });

  test("a stretch is read as a view, to the millisecond", () => {
    expect(addressRead(`?since=${T}&until=${T + 3 * HOUR}`, QUEUE)).toEqual({ view: { since: T, until: T + 3 * HOUR } });
  });

  test("each of the address's own forms reads back as what it was made from", () => {
    const shown: Array<[Parameters<AddressLogic["timelineAddressOf"]>[0], Read]> = [
      [{ view: { since: T, until: T + HOUR }, scope: { kind: "cr", cr: "CR-A" }, fitted: true }, { scope: { kind: "cr", cr: "CR-A" } }],
      [{ view: { since: T, until: T + DAY }, scope: { kind: "wave", release: "1.1.0", wave: "13" }, fitted: true }, { scope: { kind: "wave", release: "1.1.0", wave: "13" } }],
      [{ view: { since: T, until: T + 2 * DAY }, scope: { kind: "release", release: "1.1.0" }, fitted: true }, { scope: { kind: "release", release: "1.1.0" } }],
      [{ view: { since: T - DAY, until: T + 2 * HOUR }, scope: { kind: "release", release: "1.1.0" }, fitted: false }, { view: { since: T - DAY, until: T + 2 * HOUR } }],
    ];
    for (const [state, read] of shown) expect(addressRead(addressOf(state), QUEUE), JSON.stringify(state)).toEqual(read);
  });

  test("no address, and an address of nothing the Timeline knows, read as none", () => {
    expect(addressRead("", QUEUE)).toBeNull();
    expect(addressRead("?", QUEUE)).toBeNull();
    expect(addressRead("?tab=runs", QUEUE)).toBeNull();
  });

  test("nonsense reads as none: letters, since after until, since at until, half a stretch", () => {
    const nonsense = [
      `?since=abc&until=${T}`,
      `?since=${T}&until=later`,
      `?since=${T}x&until=${T + HOUR}`,
      `?since=${T + HOUR}&until=${T}`,
      `?since=${T}&until=${T}`,
      `?since=${T}`,
      `?until=${T}`,
      `?since=&until=`,
      `?since=Infinity&until=Infinity`,
    ];
    for (const search of nonsense) expect(addressRead(search, QUEUE), search).toBeNull();
  });

  test("a CR, a wave or a release the board doesn't hold reads as none", () => {
    for (const search of ["?cr=CR-NONE", "?cr=", "?release=9.9.9", "?release=1.1.0&wave=99", "?release=0.9.0&wave=12", "?release=&wave=13"]) {
      expect(addressRead(search, QUEUE), search).toBeNull();
    }
  });

  test("a stretch over 31 days is cut to 31 days, within what was asked", () => {
    const since = T - 40 * DAY;
    const until = T;
    const read = addressRead(`?since=${since}&until=${until}`, QUEUE);
    expect(read !== null && "view" in read, JSON.stringify(read)).toBe(true);
    const view = (read as { view: Stretch }).view;
    expect(view.until - view.since).toBe(31 * DAY);
    expect(view.since).toBeGreaterThanOrEqual(since);
    expect(view.until).toBeLessThanOrEqual(until);
  });

  test("a stretch of exactly 31 days and one of exactly five minutes stand as asked", () => {
    expect(addressRead(`?since=${T}&until=${T + 31 * DAY}`, QUEUE)).toEqual({ view: { since: T, until: T + 31 * DAY } });
    expect(addressRead(`?since=${T}&until=${T + 5 * MINUTE}`, QUEUE)).toEqual({ view: { since: T, until: T + 5 * MINUTE } });
  });

  test("a stretch under five minutes is widened to five, around what was asked", () => {
    const since = T + 10 * MINUTE;
    const until = since + 30_000;
    const read = addressRead(`?since=${since}&until=${until}`, QUEUE);
    expect(read !== null && "view" in read, JSON.stringify(read)).toBe(true);
    const view = (read as { view: Stretch }).view;
    expect(view.until - view.since).toBe(5 * MINUTE);
    expect(view.since).toBeLessThanOrEqual(since);
    expect(view.until).toBeGreaterThanOrEqual(until);
  });
});
