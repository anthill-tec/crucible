// The `skidl` compile format — the stderr of a SKiDL netlist script that runs
// `ERC()`, decoded by `parseCompile` and selected by its hint in `detectFormat`
// (both in src/codecs/compile.ts).
//
// The inputs are the SKiDL 3.0.0 stderr captures under tests/fixtures/skidl/
// (see its README for where each line shape comes from).
//
// The rules under test:
//   - a line `ERC ERROR: <text>` is one `error` diagnostic with message `<text>`;
//     a line `ERC WARNING: <text>` is one `warning`; neither has a file, line
//     or code;
//   - no other line is a diagnostic: not `ERC INFO:`, the netlist's `INFO:` and
//     `WARNING:` lines, the symbol-dir warning or a `SyntaxWarning`;
//   - a report holding a Python traceback decodes it as the `python` format
//     decodes it, beside any ERC ERROR / ERC WARNING diagnostics it holds;
//   - never clean: a report that yields no error diagnostic is one message-only
//     error, its message the report's `ERC INFO:` lines, else its last
//     non-blank line;
//   - the hint `skidl` selects the format; unhinted detection does not move.
//
// How the `ERC INFO:` lines of a message-only error are JOINED is not fixed by
// the format's rules, so those assertions compare the message with its
// whitespace runs collapsed to one space: the lines and their order are
// pinned, the separator is not.
//
// Tests labelled "regression guard" pass today on purpose: they pin behaviour
// the new format must not move.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type CompileDiagnostic, detectFormat, parseCompile } from "../../src/codecs/compile.ts";

const FIXTURE_DIR = join(import.meta.dir, "../fixtures", "skidl");

function fixture(name: string): string {
  return readFileSync(join(FIXTURE_DIR, name), "utf8");
}

/** A message with every whitespace run (newlines included) read as one space. */
function words(message: string): string {
  return message.replace(/\s+/g, " ").trim();
}

const ONE_ERROR = "erc-1-error-17-warnings.txt";
const WARNINGS_ONLY = "erc-0-errors-3-warnings.txt";
const CLEAN = "erc-clean.txt";
const CRASH = "crash-bad-pin-name.txt";
const NO_SUMMARY = "no-erc-summary.txt";

const SCRIPT = "/home/user/hardware/controller-board/board.py";
const SHARED_CONFLICT =
  "Pin conflict on net SHARED, POWER-OUT pin 2/VO of AMS1117-3.3/U1 <==> " +
  "POWER-OUT pin 5/VOUT of AP2112K-3.3/U2 (POWER-OUT connected to POWER-OUT)";

/**
 * The diagnostics a capture's ERC lines stand for, read off the capture in
 * order: `ERC ERROR: <text>` → an error, `ERC WARNING: <text>` → a warning.
 */
function ercLines(text: string): CompileDiagnostic[] {
  const out: CompileDiagnostic[] = [];
  for (const line of text.split("\n")) {
    if (line.startsWith("ERC ERROR: ")) {
      out.push({ message: line.slice("ERC ERROR: ".length), level: "error" });
    } else if (line.startsWith("ERC WARNING: ")) {
      out.push({ message: line.slice("ERC WARNING: ".length), level: "warning" });
    }
  }
  return out;
}

/** Text that only the non-ERC lines of the captures carry. */
const NOISE_MARKERS = [
  "found while running ERC",
  "found while generating netlist",
  "KICAD8_SYMBOL_DIR",
  "Could not load KiCad schematic library",
  "SyntaxWarning",
  "REF_PATTERN",
  "No pins found",
];

describe("the skidl format: each ERC ERROR and ERC WARNING line is one diagnostic", () => {
  test("the 1-error capture decodes as format skidl storing 1 error and 17 warnings", () => {
    const text = fixture(ONE_ERROR);

    const report = parseCompile(text, "skidl");

    expect(report.format).toBe("skidl");
    expect(report.errorCount).toBe(1);
    expect(report.warningCount).toBe(17);
    expect(report.diagnostics).toHaveLength(18);
    expect(report.raw).toBe(text);
  });

  test("the 1-error capture's ERC lines become its diagnostics in order, each carrying only its text and level", () => {
    const text = fixture(ONE_ERROR);
    const expected = ercLines(text);
    // The capture holds exactly 1 ERC ERROR and 17 ERC WARNING lines.
    expect(expected.filter((d) => d.level === "error")).toHaveLength(1);
    expect(expected.filter((d) => d.level === "warning")).toHaveLength(17);

    const report = parseCompile(text, "skidl");

    expect(report.diagnostics).toEqual(expected);
    expect(report.diagnostics[0]).toEqual({ message: SHARED_CONFLICT, level: "error" });
    expect(report.diagnostics[17]).toEqual({
      message:
        "Incorrectly connected pin: NO-CONNECT pin 8/NC of LM358/U4 should not be connected to a net (GND).",
      level: "warning",
    });
    for (const diagnostic of report.diagnostics) {
      expect(diagnostic.file).toBeUndefined();
      expect(diagnostic.line).toBeUndefined();
      expect(diagnostic.code).toBeUndefined();
      expect(diagnostic.message.startsWith("ERC ")).toBe(false);
    }
  });

  test("no ERC INFO, netlist INFO or WARNING, symbol-dir WARNING or SyntaxWarning line of the 1-error capture is a diagnostic", () => {
    const text = fixture(ONE_ERROR);

    const report = parseCompile(text, "skidl");

    expect(report.diagnostics.map((d) => d.message)).toEqual(ercLines(text).map((d) => d.message));
    for (const marker of NOISE_MARKERS) {
      expect(report.diagnostics.filter((d) => d.message.includes(marker))).toEqual([]);
    }
  });
});

describe("the skidl format is never clean: a report with no error diagnostic is one message-only error", () => {
  test("the 0-error 3-warning capture stores its 3 warnings and one error whose message is its ERC INFO lines", () => {
    const text = fixture(WARNINGS_ONLY);

    const report = parseCompile(text, "skidl");

    expect(report.format).toBe("skidl");
    expect(report.errorCount).toBe(1);
    expect(report.warningCount).toBe(3);
    expect(report.diagnostics).toHaveLength(4);
    expect(report.diagnostics.filter((d) => d.level === "warning")).toEqual(ercLines(text));
    const errors = report.diagnostics.filter((d) => d.level === "error");
    expect(errors).toHaveLength(1);
    const only = errors[0] as CompileDiagnostic;
    expect(only.file).toBeUndefined();
    expect(only.line).toBeUndefined();
    expect(only.code).toBeUndefined();
    expect(words(only.message)).toBe(
      "ERC INFO: 3 warnings found while running ERC. ERC INFO: 0 errors found while running ERC.",
    );
  });

  test("the clean capture stores one error whose message is its ERC INFO line, not the netlist's INFO line", () => {
    const text = fixture(CLEAN);

    const report = parseCompile(text, "skidl");

    expect(report.format).toBe("skidl");
    expect(report.errorCount).toBe(1);
    expect(report.warningCount).toBe(0);
    expect(report.diagnostics).toHaveLength(1);
    const only = report.diagnostics[0] as CompileDiagnostic;
    expect(only.level).toBe("error");
    expect(only.file).toBeUndefined();
    expect(only.line).toBeUndefined();
    expect(only.code).toBeUndefined();
    expect(words(only.message)).toBe("ERC INFO: No errors or warnings found while running ERC.");
  });

  test("the capture with no ERC summary stores one error whose message is its last non-blank line", () => {
    const text = fixture(NO_SUMMARY);

    const report = parseCompile(text, "skidl");

    expect(report.format).toBe("skidl");
    expect(report.errorCount).toBe(1);
    expect(report.warningCount).toBe(0);
    expect(report.diagnostics).toEqual([
      { message: "INFO: 0 errors found while generating netlist.", level: "error" },
    ]);
  });

  test("a sys.exit(1)-like report of only warnings and blank lines stores one error whose message is its last non-blank line", () => {
    const symbolDir =
      "WARNING: KICAD8_SYMBOL_DIR environment variable is missing, so the default KiCad symbol libraries " +
      `won't be searched. @ [${SCRIPT}:12=>${SCRIPT}:12]`;
    const text = [
      `${SCRIPT}:31: SyntaxWarning: invalid escape sequence '\\d'`,
      '  REF_PATTERN = "R\\d+"',
      symbolDir,
      "",
      "   ",
      "",
    ].join("\n");

    const report = parseCompile(text, "skidl");

    expect(report.format).toBe("skidl");
    expect(report.errorCount).toBe(1);
    expect(report.warningCount).toBe(0);
    expect(report.diagnostics).toEqual([{ message: symbolDir, level: "error" }]);
  });
});

describe("the skidl format decodes a crashed script's traceback as the python format does", () => {
  test("the bad-pin-name capture stores one error naming the TypeError at the script's last frame", () => {
    const text = fixture(CRASH);

    const report = parseCompile(text, "skidl");

    expect(report.format).toBe("skidl");
    expect(report.errorCount).toBe(1);
    expect(report.warningCount).toBe(0);
    expect(report.diagnostics).toEqual([
      {
        file: SCRIPT,
        line: 22,
        message: "TypeError: unsupported operand type(s) for +=: 'NoneType' and 'Net'",
        level: "error",
      },
    ]);
    // The very records the python format decodes from the same report.
    expect(report.diagnostics).toEqual(parseCompile(text, "python").diagnostics);
  });

  test("a report whose ERC lines are followed by a traceback keeps every ERC diagnostic beside the traceback's error", () => {
    const erc = fixture(ONE_ERROR);
    const crash = fixture(CRASH);
    const text = `${erc}${erc.endsWith("\n") ? "" : "\n"}${crash}`;

    const report = parseCompile(text, "skidl");

    expect(report.format).toBe("skidl");
    expect(report.diagnostics).toEqual([...ercLines(erc), ...parseCompile(crash, "python").diagnostics]);
    expect(report.errorCount).toBe(2);
    expect(report.warningCount).toBe(17);
  });
});

describe("the skidl hint selects the format", () => {
  test("the hint `skidl` selects skidl, whatever the report holds", () => {
    expect(detectFormat(fixture(ONE_ERROR), "skidl")).toBe("skidl");
    expect(detectFormat(fixture(CRASH), "skidl")).toBe("skidl");
    expect(detectFormat("", "skidl")).toBe("skidl");
  });

  test("the hint is read case-insensitively, as every hint is: `SKiDL` selects skidl", () => {
    expect(detectFormat(fixture(CLEAN), "SKiDL")).toBe("skidl");
    expect(parseCompile(fixture(CLEAN), "SKiDL").format).toBe("skidl");
  });
});

describe("regression guard: what the skidl captures decode to without the skidl hint", () => {
  test("unhinted detection reads the ERC captures as raw and the crash as python", () => {
    expect(detectFormat(fixture(ONE_ERROR))).toBe("raw");
    expect(detectFormat(fixture(WARNINGS_ONLY))).toBe("raw");
    expect(detectFormat(fixture(CLEAN))).toBe("raw");
    expect(detectFormat(fixture(NO_SUMMARY))).toBe("raw");
    expect(detectFormat(fixture(CRASH))).toBe("python");
  });

  test("the python format keeps no never-clean rule: the clean capture hinted python stores no diagnostic", () => {
    const report = parseCompile(fixture(CLEAN), "python");

    expect(report.format).toBe("python");
    expect(report.errorCount).toBe(0);
    expect(report.warningCount).toBe(0);
    expect(report.diagnostics).toEqual([]);
  });

  test("the python format decodes the crash capture to the one traceback error", () => {
    const report = parseCompile(fixture(CRASH), "python");

    expect(report.format).toBe("python");
    expect(report.diagnostics).toEqual([
      {
        file: SCRIPT,
        line: 22,
        message: "TypeError: unsupported operand type(s) for +=: 'NoneType' and 'Net'",
        level: "error",
      },
    ]);
  });
});
