// A lane of the Timeline says one word at a time: no two of its words' spans
// overlap, whichever CRs its sessions belong to. Between two sessions on
// record it is *idle*; *not started* only before the lane's first session or
// run on record in the scope's stretch, whatever it did before the stretch
// began; *done*, *abandoned* or *end unknown* only after its last.
//
// The pure functions of public/app-logic.mjs the lane's words come from:
// `timelineLaneWords` (not started, and the word after the last session) and
// `timelineIdleSpells` (idle between sessions), over the lane's sessions on
// record, and `timelineLaneSays`, every word of the lane one at a time, which
// the chart's lane and the line's word at a moment (`timelineLaneWordAt`)
// both read, so that the two say the same. The first case is a real one: the GREEN lane of `?cr=CR-CRU-342`
// on 29 December, where a session of another CR (CR-CRU-343) ran to 19:47,
// the scope ended at 20:38, and the next session, of CR-CRU-343 again, began
// at 21:14: the lane said *done* and *idle* over the same stretch.
import { describe, expect, test } from "bun:test";
import * as L from "../../public/app-logic.mjs";

interface Session {
  id: string;
  lane: string;
  cr?: string;
  startedAt: number;
  endedAt?: number;
  status: string;
}
interface Word {
  word: string;
  start: number;
  end: number;
}

const laneWords = (sessions: Session[], scope: { first: number; last: number }, now: number, runs: Array<{ at: number }> = []): Word[] =>
  L.timelineLaneWords(sessions as never, scope, now, runs);

/** Every word of the lane within the scope, idle among them, as the chart draws them. */
function lanesWords(sessions: Session[], scope: { first: number; last: number }, now: number, runs: Array<{ at: number }> = []): Word[] {
  const inScope = (w: Word) => w.start < scope.last && w.end > scope.first;
  return L.timelineLaneSays(sessions as never, scope, now, runs).filter(inScope);
}

/** The lane's word at `at` as the chart draws it: null where it says nothing, a session at work. */
function lanesWordAt(sessions: Session[], scope: { first: number; last: number }, at: number, now: number, runs: Array<{ at: number }> = []): string | null {
  const says = lanesWords(sessions, scope, now, runs);
  const idle = says.find((w) => w.word === "idle" && at >= w.start && at < w.end);
  return idle?.word ?? says.find((w) => w.word !== "idle" && at >= w.start && at <= w.end)?.word ?? null;
}

/** The pairs of words whose spans overlap. */
function overlaps(words: Word[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    for (let j = i + 1; j < words.length; j++) {
      const a = words[i]!;
      const b = words[j]!;
      if (a.start < b.end && b.start < a.end) out.push(`${a.word} ${a.start}..${a.end} over ${b.word} ${b.start}..${b.end}`);
    }
  }
  return out;
}

// ── the real case ──────────────────────────────────────────────────────────

/** CR-CRU-342's records, first to last: 29 December 11:43:57.892 to 20:38:41.274 (UTC). */
const CR342 = { first: 1798544637892, last: 1798576721274 };
/** The read was made later that night. */
const READ_AT = 1798590000000;

const green = (id: string, cr: string, startedAt: number, endedAt: number, status: string): Session => ({ id, lane: "role:GREEN", cr, startedAt, endedAt, status });
/** The GREEN lane's sessions on record about CR-CRU-342's stretch, as the board gave them. */
const GREEN_SESSIONS: Session[] = [
  green("ses-4e9edf6e", "CR-CRU-342", 1798552316796, 1798552964718, "done"),
  green("ses-5277745f", "CR-CRU-343", 1798553016628, 1798561607931, "done"),
  green("ses-0b124623", "CR-CRU-342", 1798555513290, 1798556860213, "done"),
  green("ses-c7b29184", "CR-CRU-342", 1798556860688, 1798558002547, "done"),
  green("ses-1fcc9fc9", "CR-CRU-343", 1798562433245, 1798563925938, "done"),
  green("ses-cd08d5f5", "CR-CRU-343", 1798563926050, 1798571613210, "abandoned"),
  green("ses-3547e5e0", "CR-CRU-343", 1798571613450, 1798573620299, "done"),
  green("ses-bb043612", "CR-CRU-343", 1798578882815, 1798580449489, "done"),
];
/** The GREEN lane's runs on record then, by their time. */
const GREEN_RUNS = [
  1798552529140, 1798552562457, 1798552860768, 1798553272692, 1798554334266, 1798554673621, 1798554834031, 1798555000664, 1798555037331, 1798555055652, 1798555114652,
  1798555124643, 1798555154537, 1798555236486, 1798555309225, 1798555353512, 1798555429121, 1798555577521, 1798556098643, 1798556120544, 1798556200220, 1798556261256,
  1798556347687, 1798556629868, 1798556634570, 1798556694964, 1798556744185, 1798557039171, 1798557126257, 1798557212364, 1798557287568, 1798557355129, 1798557474972,
  1798557664962, 1798557727488, 1798557842886, 1798557890223, 1798557915983, 1798557960916, 1798558800987, 1798558921099, 1798559052644, 1798559177429, 1798559195527,
  1798561225388, 1798561495308, 1798562507261, 1798562605129, 1798562865399, 1798564117098, 1798571737135, 1798572728112, 1798572791274, 1798572877959, 1798572998222,
  1798573122696, 1798573143769, 1798573150622, 1798573273312, 1798573397264, 1798573507907, 1798579510626, 1798579516650, 1798579518313, 1798579530479, 1798579558932,
  1798579571048, 1798579584231, 1798579587827, 1798579651436, 1798579652289, 1798579653940, 1798579666049, 1798579667852, 1798579712336, 1798579765265, 1798579831284,
  1798579898332, 1798579962931, 1798580080162, 1798580086265, 1798580116895, 1798580119661, 1798580211979, 1798580215487, 1798580270876, 1798580317104, 1798580409330,
].map((at) => ({ at }));

describe("a lane says one word at a time, whichever CRs its sessions belong to", () => {
  test("the GREEN lane of CR-CRU-342 on 29 December says idle from 19:47 to 21:14 between two sessions on record, and neither done nor any other word over it", () => {
    const words = lanesWords(GREEN_SESSIONS, CR342, READ_AT, GREEN_RUNS);
    expect(overlaps(words), "no two words of the lane overlap").toEqual([]);
    // 19:47:00.299, the end of the last session before the scope's end, to
    // 21:14:42.815, the next one's start.
    expect(words.filter((w) => w.start === 1798573620299), "from 19:47 the lane says one word: idle to 21:14").toEqual([{ word: "idle", start: 1798573620299, end: 1798578882815 }]);
    expect(laneWords(GREEN_SESSIONS, CR342, READ_AT, GREEN_RUNS), "its words beyond idle: not started before its first session on record in the stretch, and nothing after, a session following on record").toEqual([
      { word: "not-started", start: CR342.first, end: 1798552316796 },
    ]);
  });

  test("between a session of the scope's CR and a later one of another CR, the lane says idle, not done, up to the scope's end", () => {
    const sessions = [
      { id: "x", lane: "role:RED", cr: "CR-Y", startedAt: 30, endedAt: 40, status: "done" },
      { id: "y", lane: "role:RED", cr: "CR-X", startedAt: 50, endedAt: 60, status: "done" },
    ];
    const scope = { first: 30, last: 45 };
    expect(overlaps(lanesWords(sessions, scope, 100)), "no two words overlap").toEqual([]);
    expect(laneWords(sessions, scope, 100), "no done: a session follows on record").toEqual([]);
  });

  test("after the lane's last session on record, done runs to the scope's end, alone", () => {
    const sessions = [
      { id: "x", lane: "role:RED", cr: "CR-X", startedAt: 10, endedAt: 20, status: "done" },
      { id: "y", lane: "role:RED", cr: "CR-Y", startedAt: 30, endedAt: 40, status: "abandoned" },
    ];
    const scope = { first: 5, last: 60 };
    const words = lanesWords(sessions, scope, 100);
    expect(overlaps(words)).toEqual([]);
    expect(words, "not started to the first, idle between the two, abandoned after the last").toEqual([
      { word: "not-started", start: 5, end: 10 },
      { word: "idle", start: 20, end: 30 },
      { word: "abandoned", start: 40, end: 60 },
    ]);
  });

  test("a lane whose session of another CR ended before the scope's stretch says not started up to its first session in it, whatever it did before", () => {
    const sessions = [
      { id: "x", lane: "role:RED", cr: "CR-X", startedAt: 0, endedAt: 3, status: "done" },
      { id: "y", lane: "role:RED", cr: "CR-Y", startedAt: 10, endedAt: 40, status: "done" },
    ];
    const scope = { first: 5, last: 40 };
    const words = lanesWords(sessions, scope, 100);
    expect(overlaps(words), "no two words overlap").toEqual([]);
    expect(words, "not started from the scope's start to its first session in the stretch, and nothing more").toEqual([{ word: "not-started", start: 5, end: 10 }]);
  });

  test("the GREEN lane of CR-CRU-342 and the line's word say the same at ten moments of its stretch", () => {
    const moments: Array<readonly [number, string | null]> = [
      [CR342.first + 3_600_000, "not-started"],
      [1798552316796 - 1000, "not-started"],
      [1798552600000, null],
      [1798552990000, "idle"],
      [1798558500000, null],
      [1798562000000, "idle"],
      [1798573620299, "idle"],
      [1798574400000, "idle"],
      [1798576000000, "idle"],
      [CR342.last, "idle"],
    ];
    for (const [at, said] of moments) {
      const line: string | null = L.timelineLaneWordAt(GREEN_SESSIONS as never, CR342, at, READ_AT, GREEN_RUNS);
      expect(line, `at ${new Date(at).toISOString()} the line says ${said}`).toBe(said);
      expect(lanesWordAt(GREEN_SESSIONS, CR342, at, READ_AT, GREEN_RUNS), `at ${new Date(at).toISOString()} the lane says what the line says`).toBe(line);
    }
  });
});
