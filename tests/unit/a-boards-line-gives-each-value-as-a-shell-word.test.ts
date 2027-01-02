// A line the board offers in `help[]` names the caller's own values (a CR, a
// release, a wave, a goal) as the clients do, so that it runs as printed in a
// POSIX shell: a plain word bare, any other value in single quotes, and a value
// that begins with a dash given as `--flag=<value>`, which no parser takes for
// an option of its own. One helper does it (`shellOption`, src/hints.ts), and
// every hint that names such a value in a command goes through it.
//
// The builders are pure; the one line a route writes itself, release-start's
// refusal of a release nobody proposed, is read from a board in process on a
// ":memory:" store, with no socket.
import { afterEach, describe, expect, test } from "bun:test";
import { goalHints, laneHints, milestoneHints, nextHints, roadmapHints, shellOption } from "../../src/hints.ts";
import { postJson } from "../helpers/run-stream-harness.ts";
import { restoreServerLimitsFixture } from "../helpers/server-limits-fixture.ts";
import { ORCH, budgetBoard } from "../helpers/wave-budgets.ts";

afterEach(() => {
  restoreServerLimitsFixture();
});

describe("a value given to an option", () => {
  const cases: Array<[string, string]> = [
    ["CR-CRU-7", "--cr CR-CRU-7"],
    ["1.1.0", "--cr 1.1.0"],
    ["a/b:c@d+e,f=g%h_i", "--cr a/b:c@d+e,f=g%h_i"],
    ["café", "--cr café"],
    ["my cr", "--cr 'my cr'"],
    ["a$HOME", "--cr 'a$HOME'"],
    ["`id`", "--cr '`id`'"],
    ["a;b", "--cr 'a;b'"],
    ["it's", `--cr 'it'"'"'s'`],
    ['say "so"', `--cr 'say "so"'`],
    ["a#b", "--cr 'a#b'"],
    ["*", "--cr '*'"],
    ["-x", "--cr=-x"],
    ["--x", "--cr=--x"],
    ["-x y", "--cr='-x y'"],
    ["", "--cr ''"],
  ];
  for (const [value, option] of cases) {
    test(`${JSON.stringify(value)} is given as ${option}`, () => {
      expect(shellOption("--cr", value)).toBe(option);
    });
  }
});

/** The values each builder is given, and how a line names them after its flag. */
const VALUES: Array<[string, string]> = [
  ["CR-7", " CR-7"],
  ["my cr", " 'my cr'"],
  ["-x", "=-x"],
  ["a$b", " 'a$b'"],
];

/** Every line of `lines` that is a command: the text before ` — `. */
const commands = (lines: string[]): string[] => lines.map((line) => line.split(" — ")[0]!);

const builders: Array<[string, string, (value: string) => string[]]> = [
  ["the lane's in-flight refusal", "--cr", (v) => laneHints.inFlight(v)],
  ["a provenance repair that matched nothing", "--label", (v) => milestoneHints.unmatchedRepair(v)],
  ["a release nobody proposed", "--label", (v) => roadmapHints.unproposedRelease(v)],
  ["a CR not filed", "--cr", (v) => roadmapHints.unfiledCr(v)],
  ["a shipped CR that stands", "--cr", (v) => roadmapHints.shippedCrStands(v)],
  ["a CR unmerged in a shipped release", "--cr", (v) => roadmapHints.unmergedInShippedRelease(v)],
  ["a CR sequenced but never planned", "--cr", (v) => roadmapHints.unsequenceableCr(v, undefined, "1.1.0/13")],
  ["a CR sequenced from another wave", "--cr", (v) => roadmapHints.unsequenceableCr(v, "1.1.0/12", "1.1.0/13")],
  ["a dependency cycle", "--cr", (v) => roadmapHints.dependencyCycle([v, "CR-8"])],
  ["a lifecycle verb on a CR never registered", "--cr", (v) => roadmapHints.unregisteredCr(v)],
  ["a goal never registered", "--id", (v) => goalHints.unknownGoal(v)],
  ["next's start", "--cr", (v) => nextHints.start(v, "13")],
  ["next's start, its wave", "--wave", (v) => nextHints.start("CR-7", v)],
  ["next held by a CR in flight", "--cr", (v) => nextHints.hold({ kind: "in-flight", cr: v })],
  ["next held by a dependency nobody planned", "--cr", (v) => nextHints.hold({ kind: "unknown-dependency", cr: v })],
  ["next held by its dependencies", "--cr", (v) => nextHints.hold({ kind: "dependency", blockedBy: [{ cr: v }] })],
  ["a drained lane, the wave that opens next", "--wave", (v) => nextHints.drained("wave-complete", [], v)],
];

describe("a hint that names a value in a command names it as a shell word", () => {
  for (const [what, flag, lines] of builders) {
    for (const [value, after] of VALUES) {
      test(`${what}, given ${JSON.stringify(value)}, offers ${flag}${after}`, () => {
        const offered = commands(lines(value));
        expect(offered.some((command) => command.includes(`${flag}${after} `) || command.endsWith(`${flag}${after}`)), JSON.stringify(offered)).toBe(true);
      });
    }
  }

  test("a placeholder stands as it is: a drained lane with no wave published offers --wave <n>", () => {
    expect(commands(nextHints.drained("wave-complete", []))).toContain("wave-sequence --release <v> --wave <n> --crs <a,b,c> --agent <agentId>");
  });
});

describe("release-start of a release nobody proposed offers its proposing, the label as a shell word", () => {
  for (const [label, after] of [["9.9.9", " 9.9.9"], ["-rc 1", "='-rc 1'"], ["a$b", " 'a$b'"]] as const) {
    test(`for ${JSON.stringify(label)} it offers release-propose --label${after}`, async () => {
      const b = await budgetBoard("release-start-lines");
      const res = await postJson(b.h, `/api/v2/projects/${b.key}/release-proposals/${encodeURIComponent(label)}/start`, {
        agentId: ORCH,
        commit: "abc1234",
      });
      expect(res.status, JSON.stringify(res.body)).toBe(404);
      expect(res.body.help).toEqual([`release-propose --label${after} --target <YYYY-MM-DD>`]);
    });
  }
});
