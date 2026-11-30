// The `kicad` compile format — a kicad-cli `pcb drc` or `sch erc` JSON report,
// decoded by `parseCompile` and selected by its hint in `detectFormat` (both in
// src/codecs/compile.ts).
//
// The inputs are the kicad-cli 10.0.8 captures under tests/fixtures/kicad/ (see
// its README for each command, exit code and count). A case the captures do not
// hold (a non-root sheet, an exclusion, a shape fault) is derived in memory from
// a capture; the committed files are never edited.
//
// The rules under test:
//   - every item of `violations[]`, `unconnected_items[]`, `schematic_parity[]`
//     and each `sheets[].violations[]` is a diagnostic: `level` its severity
//     (`error` or `warning`; an `exclusion` item is no diagnostic), `code` its
//     `type`, `file` the declared source (the `source` guard) or else the
//     report's own `source`, with a non-root sheet's `path` after a colon;
//   - `message` is the item's description, then `; `, then each sub-item's
//     description with `@ (<x>, <y>) <coordinate_units>`, joined by `; `;
//   - never clean, never raw, never thrown: a kicad text always stores at least
//     one error. A text that is not JSON is one message-only error, its message
//     the first non-blank line that is not a wx `Debug:` line, cut at 1000
//     characters, else `kicad report holds no error item`. A JSON report that
//     yields no error diagnostic is one message-only error,
//     `kicad report holds no error item`. A JSON text with a shape fault (not
//     an object, none of the arrays, a non-array report array, an item that is
//     not an object, a non-array `items`, a missing `pos`) is one message-only
//     error, `kicad report is not in the expected shape`;
//   - the hint `kicad` (any case) selects the format; unhinted detection does
//     not move.
//
// Tests labelled "regression guard" pass today on purpose: they pin behaviour
// the new format must not move.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type CompileDiagnostic, detectFormat, parseCompile } from "../../src/codecs/compile.ts";

const FIXTURE_DIR = join(import.meta.dir, "../fixtures", "kicad");

function fixture(name: string): string {
  return readFileSync(join(FIXTURE_DIR, name), "utf8");
}

/** A capture parsed (untyped JSON), to derive a variant the captures do not hold. */
function fixtureJson(name: string): any {
  return JSON.parse(fixture(name));
}

/** A derived report, printed as kicad-cli prints its own (4-space indent). */
function printed(report: unknown): string {
  return JSON.stringify(report, null, 4);
}

const PCB = "arduino-mega-pcb-drc.json";
const SCH = "arduino-mega-sch-erc.json";
const PCB_ALL = "arduino-mega-pcb-drc-severity-all.json";
const CLEAN_PCB = "eurocard-pcb-drc.json";
const CLEAN_SCH = "eurocard-sch-erc.json";
const EXIT_3 = "missing-pcb-exit-3.txt";

const PCB_SOURCE = "Arduino_Mega.kicad_pcb";
const SCH_SOURCE = "Arduino_Mega.kicad_sch";
const NO_ERROR_ITEM = "kicad report holds no error item";
const NOT_IN_SHAPE = "kicad report is not in the expected shape";

const MISSING = "Missing connection between items";
const pcbMessage = (a: string, b: string): string => `${MISSING}; ${a} mm; ${b} mm`;

/** The 8 error `unconnected_items` of the PCB capture, in the capture's order, filed under `file`. */
function pcbDiagnostics(file: string): CompileDiagnostic[] {
  return [
    pcbMessage("PTH pad 4 [GND] of J2 @ (126.416, 49.2)", "PTH pad 6 [GND] of J1 @ (140.64, 97.46)"),
    pcbMessage("PTH pad 6 [GND] of J1 @ (140.64, 97.46)", "PTH pad 7 [GND] of J1 @ (143.18, 97.46)"),
    pcbMessage("PTH pad 7 [GND] of J1 @ (143.18, 97.46)", "PTH pad 1 [GND] of J7 @ (193.98, 92.38)"),
    pcbMessage("PTH pad 2 [GND] of J7 @ (196.52, 92.38)", "PTH pad 1 [GND] of J7 @ (193.98, 92.38)"),
    pcbMessage("PTH pad 35 [+5V] of J7 @ (193.98, 49.2)", "PTH pad 5 [+5V] of J1 @ (138.1, 97.46)"),
    pcbMessage("PTH pad 36 [+5V] of J7 @ (196.52, 49.2)", "PTH pad 35 [+5V] of J7 @ (193.98, 49.2)"),
    pcbMessage("PTH pad 2 [/SDA/20] of J2 @ (121.336, 49.2)", "PTH pad 7 [/SDA/20] of J6 @ (183.82, 49.2)"),
    pcbMessage("PTH pad 1 [/SCL/21] of J2 @ (118.796, 49.2)", "PTH pad 8 [/SCL/21] of J6 @ (186.36, 49.2)"),
  ].map((message) => ({ file, code: "unconnected_items", message, level: "error" }));
}

const POWER = "Input Power pin not driven by any Output Power pins";

/** The 4 error `power_pin_not_driven` items of the schematic capture's root sheet, filed under `file`. */
function schDiagnostics(file: string): CompileDiagnostic[] {
  return [
    "Symbol #PWR01 Pin 1 [Power input, Line] @ (26.67, 26.67) mm",
    "Symbol #PWR02 Pin 1 [Power input, Line] @ (29.21, 26.67) mm",
    "Symbol #PWR03 Pin 1 [Power input, Line] @ (31.75, 26.67) mm",
    "Symbol #PWR04 Pin 1 [Power input, Line] @ (31.75, 52.07) mm",
  ].map((item) => ({ file, code: "power_pin_not_driven", message: `${POWER}; ${item}`, level: "error" }));
}

const footprintMismatch = (name: string, item: string): string =>
  `Footprint '${name}' does not match copy in library 'Connector_PinSocket_2.54mm'; ${item} mm`;
const SILK = "Silkscreen clipped by board edge";

/** The 9 warning `violations` of the `--severity-all` capture, in the capture's order. */
function pcbWarnings(file: string): CompileDiagnostic[] {
  const mismatch = [
    footprintMismatch("PinSocket_2x18_P2.54mm_Vertical", "Footprint J7 @ (193.98, 92.38)"),
    footprintMismatch("PinSocket_1x08_P2.54mm_Vertical", "Footprint J1 @ (127.94, 97.46)"),
    footprintMismatch("PinSocket_1x08_P2.54mm_Vertical", "Footprint J3 @ (150.8, 97.46)"),
    footprintMismatch("PinSocket_1x08_P2.54mm_Vertical", "Footprint J5 @ (173.66, 97.46)"),
    footprintMismatch("PinSocket_1x10_P2.54mm_Vertical", "Footprint J2 @ (118.796, 49.2)"),
    footprintMismatch("PinSocket_1x08_P2.54mm_Vertical", "Footprint J4 @ (145.72, 49.2)"),
    footprintMismatch("PinSocket_1x08_P2.54mm_Vertical", "Footprint J6 @ (168.58, 49.2)"),
  ].map((message): CompileDiagnostic => ({ file, code: "lib_footprint_mismatch", message, level: "warning" }));
  const silk = [
    `${SILK}; Segment on Edge.Cuts @ (196.52, 46.66) mm; Segment of J7 on F.Silkscreen @ (197.85, 47.87) mm`,
    `${SILK}; Segment on Edge.Cuts @ (196.52, 46.66) mm; Segment of J7 on F.Silkscreen @ (197.85, 93.71) mm`,
  ].map((message): CompileDiagnostic => ({ file, code: "silk_edge_clearance", message, level: "warning" }));
  return [...mismatch, ...silk];
}

/** The one message-only error a never-clean `kicad` text decodes to. */
function expectMessageOnly(text: string, message: string, guards?: Parameters<typeof parseCompile>[2]): void {
  const report = parseCompile(text, "kicad", guards);
  expect(report.format).toBe("kicad");
  expect(report.errorCount).toBe(1);
  expect(report.warningCount).toBe(0);
  expect(report.diagnostics).toEqual([{ message, level: "error" }]);
  expect(report.raw).toBe(text);
}

describe("the kicad format decodes a pcb drc report", () => {
  test("the exit-5 capture yields its 8 unconnected items as error diagnostics filed under the declared source", () => {
    const text = fixture(PCB);
    const report = parseCompile(text, "kicad", { source: "boards/main.kicad_pcb" });

    expect(report.format).toBe("kicad");
    expect(report.errorCount).toBe(8);
    expect(report.warningCount).toBe(0);
    expect(report.diagnostics).toEqual(pcbDiagnostics("boards/main.kicad_pcb"));
    expect(report.raw).toBe(text);
  });

  test("without a source guard each diagnostic is filed under the report's own source", () => {
    const report = parseCompile(fixture(PCB), "kicad");

    expect(report.format).toBe("kicad");
    expect(report.errorCount).toBe(8);
    expect(report.diagnostics).toEqual(pcbDiagnostics(PCB_SOURCE));
  });

  test("each diagnostic's message carries every sub-item's position in the report's coordinate units", () => {
    const report = parseCompile(fixture(PCB), "kicad");

    expect(report.diagnostics[0]?.message).toBe(
      "Missing connection between items; PTH pad 4 [GND] of J2 @ (126.416, 49.2) mm; " +
        "PTH pad 6 [GND] of J1 @ (140.64, 97.46) mm",
    );
  });

  test("an error item in violations[] and schematic_parity[] is a diagnostic beside the unconnected items", () => {
    const report = fixtureJson(PCB);
    const violation = structuredClone(report.unconnected_items[0]);
    violation.type = "clearance";
    violation.description = "Clearance violation";
    const parity = structuredClone(report.unconnected_items[1]);
    parity.type = "missing_footprint";
    parity.description = "Missing footprint";
    parity.items = [parity.items[0]];
    report.violations = [violation];
    report.schematic_parity = [parity];

    const decoded = parseCompile(printed(report), "kicad", { source: "boards/main.kicad_pcb" });

    expect(decoded.format).toBe("kicad");
    expect(decoded.errorCount).toBe(10);
    expect(decoded.diagnostics).toHaveLength(10);
    expect(decoded.diagnostics).toContainEqual({
      file: "boards/main.kicad_pcb",
      code: "clearance",
      message:
        "Clearance violation; PTH pad 4 [GND] of J2 @ (126.416, 49.2) mm; PTH pad 6 [GND] of J1 @ (140.64, 97.46) mm",
      level: "error",
    });
    expect(decoded.diagnostics).toContainEqual({
      file: "boards/main.kicad_pcb",
      code: "missing_footprint",
      message: "Missing footprint; PTH pad 6 [GND] of J1 @ (140.64, 97.46) mm",
      level: "error",
    });
  });
});

describe("the kicad format decodes an sch erc report", () => {
  test("the exit-5 capture yields its 4 power_pin_not_driven items as errors filed under the declared source", () => {
    const report = parseCompile(fixture(SCH), "kicad", { source: "boards/main.kicad_sch" });

    expect(report.format).toBe("kicad");
    expect(report.errorCount).toBe(4);
    expect(report.warningCount).toBe(0);
    expect(report.diagnostics).toEqual(schDiagnostics("boards/main.kicad_sch"));
  });

  test("without a source guard the root sheet's items are filed under the report's own source, with no sheet path", () => {
    const report = parseCompile(fixture(SCH), "kicad");

    expect(report.diagnostics).toEqual(schDiagnostics(SCH_SOURCE));
    for (const diagnostic of report.diagnostics) {
      expect(diagnostic.file).not.toContain(":/");
    }
  });

  test("an item on a non-root sheet is filed under the source, a colon and the sheet's path", () => {
    const report = fixtureJson(SCH);
    const root = report.sheets[0];
    report.sheets.push({
      path: "/power/",
      uuid_path: `${root.uuid_path}/0b5e1a3c-2f4d-4e6a-9c8b-7d1e2f3a4b5c`,
      violations: [structuredClone(root.violations[0])],
    });

    const declared = parseCompile(printed(report), "kicad", { source: "boards/main.kicad_sch" });
    expect(declared.format).toBe("kicad");
    expect(declared.errorCount).toBe(5);
    expect(declared.diagnostics).toEqual([
      ...schDiagnostics("boards/main.kicad_sch"),
      { ...schDiagnostics("boards/main.kicad_sch:/power/")[0] },
    ]);

    const undeclared = parseCompile(printed(report), "kicad");
    expect(undeclared.diagnostics[4]?.file).toBe(`${SCH_SOURCE}:/power/`);
    expect(undeclared.diagnostics[0]?.file).toBe(SCH_SOURCE);
  });
});

describe("the kicad format reads the severity of each item", () => {
  test("the --severity-all capture yields its 8 errors and 9 warnings, each warning at level warning", () => {
    const report = parseCompile(fixture(PCB_ALL), "kicad");

    expect(report.format).toBe("kicad");
    expect(report.errorCount).toBe(8);
    expect(report.warningCount).toBe(9);
    expect(report.diagnostics).toHaveLength(17);
    expect(report.diagnostics.filter((d) => d.level === "error")).toEqual(pcbDiagnostics(PCB_SOURCE));
    expect(report.diagnostics.filter((d) => d.level === "warning")).toEqual(pcbWarnings(PCB_SOURCE));
  });

  test("an exclusion item is no diagnostic, whether it sits among the warnings or the errors", () => {
    // The capture holds no exclusion (see the fixture README): one warning and
    // one error are marked excluded here.
    const report = fixtureJson(PCB_ALL);
    report.violations[0].severity = "exclusion";
    report.unconnected_items[0].severity = "exclusion";

    const decoded = parseCompile(printed(report), "kicad");

    expect(decoded.format).toBe("kicad");
    expect(decoded.errorCount).toBe(7);
    expect(decoded.warningCount).toBe(8);
    expect(decoded.diagnostics).toHaveLength(15);
    expect(decoded.diagnostics.filter((d) => d.level === "error")).toEqual(pcbDiagnostics(PCB_SOURCE).slice(1));
    expect(decoded.diagnostics.filter((d) => d.level === "warning")).toEqual(pcbWarnings(PCB_SOURCE).slice(1));
    for (const diagnostic of decoded.diagnostics) {
      expect(["error", "warning"]).toContain(diagnostic.level);
    }
  });
});

describe("a kicad text is never clean, never raw and never thrown", () => {
  test("the clean pcb drc capture (no error item) is one message-only error, the no-error-item line", () => {
    expectMessageOnly(fixture(CLEAN_PCB), NO_ERROR_ITEM);
  });

  test("the clean sch erc capture (an empty root sheet) is one message-only error, the no-error-item line, even with a source guard", () => {
    expectMessageOnly(fixture(CLEAN_SCH), NO_ERROR_ITEM, { source: "boards/main.kicad_sch" });
  });

  test("a report holding warnings and no error item still yields exactly one error, the no-error-item line", () => {
    const report = fixtureJson(PCB_ALL);
    report.unconnected_items = [];

    const decoded = parseCompile(printed(report), "kicad");

    expect(decoded.format).toBe("kicad");
    expect(decoded.errorCount).toBe(1);
    expect(decoded.diagnostics.filter((d) => d.level === "error")).toEqual([{ message: NO_ERROR_ITEM, level: "error" }]);
  });

  test("the exit-3 capture (wx Debug lines only) is one error whose message is the no-error-item line", () => {
    const text = fixture(EXIT_3);
    expect(text.split("\n").filter((line) => line.trim() !== "")).toHaveLength(12);

    expectMessageOnly(text, NO_ERROR_ITEM);
    expectMessageOnly(text, NO_ERROR_ITEM, { source: "boards/main.kicad_pcb" });
  });

  test("an empty text is one error whose message is the no-error-item line", () => {
    expectMessageOnly("", NO_ERROR_ITEM);
    expectMessageOnly("\n   \n\t\n", NO_ERROR_ITEM);
  });

  test("a non-JSON text is one error whose message is its first non-blank line that is not a wx Debug line", () => {
    const line = "kicad-cli pcb drc exited 3 on boards/main.kicad_pcb (error)";
    expectMessageOnly(`${fixture(EXIT_3)}\n   \n${line}\nFailed to load board\n`, line);
    expectMessageOnly(`${line}\n${fixture(EXIT_3)}`, line);
  });

  test("a message-only error's message is cut at 1000 characters", () => {
    const long = `Error: ${"x".repeat(1500)}`;
    const report = parseCompile(`${fixture(EXIT_3)}${long}\n`, "kicad");

    expect(report.format).toBe("kicad");
    expect(report.errorCount).toBe(1);
    expect(report.diagnostics).toEqual([{ message: long.slice(0, 1000), level: "error" }]);
    expect(report.diagnostics[0]?.message).toHaveLength(1000);
  });

  test("a JSON text holding none of the report arrays is one message-only error, the not-in-shape line", () => {
    const text = '{"kicad_version": "10.0.8", "source": "Arduino_Mega.kicad_pcb", "coordinate_units": "mm"}';
    expectMessageOnly(text, NOT_IN_SHAPE);
  });

  test("a JSON text that is not an object is one message-only error, the not-in-shape line", () => {
    expectMessageOnly("[]", NOT_IN_SHAPE);
    expectMessageOnly("null", NOT_IN_SHAPE);
    expectMessageOnly("42", NOT_IN_SHAPE);
    expectMessageOnly('"Missing connection between items"', NOT_IN_SHAPE);
  });

  test("a shape fault — an item that is not an object — degrades to one message-only error, the not-in-shape line", () => {
    const report = fixtureJson(PCB);
    report.unconnected_items[3] = "Missing connection between items";
    expectMessageOnly(printed(report), NOT_IN_SHAPE, { source: "boards/main.kicad_pcb" });
  });

  test("a shape fault — a sub-item list that is not an array — degrades to one message-only error, the not-in-shape line", () => {
    const report = fixtureJson(PCB);
    report.unconnected_items[2].items = "PTH pad 7 [GND] of J1";
    expectMessageOnly(printed(report), NOT_IN_SHAPE);
  });

  test("a shape fault — a sub-item with no pos — degrades to one message-only error, the not-in-shape line", () => {
    const report = fixtureJson(SCH);
    delete report.sheets[0].violations[1].items[0].pos;
    expectMessageOnly(printed(report), NOT_IN_SHAPE);
  });

  test("a shape fault — a report array that is not an array — degrades to one message-only error, the not-in-shape line", () => {
    const report = fixtureJson(PCB);
    report.unconnected_items = { count: 8 };
    expectMessageOnly(printed(report), NOT_IN_SHAPE);
  });
});

describe("the kicad hint", () => {
  test("selects the kicad format in any case", () => {
    expect(detectFormat("", "kicad")).toBe("kicad");
    expect(detectFormat("", "KiCad")).toBe("kicad");
    expect(detectFormat("", "KICAD")).toBe("kicad");
    expect(parseCompile(fixture(PCB), "KiCad").format).toBe("kicad");
    expect(parseCompile(fixture(PCB), "KiCad").errorCount).toBe(8);
  });

  test("regression guard: an unhinted kicad report is not detected as kicad", () => {
    expect(detectFormat(fixture(PCB))).toBe("raw");
    expect(detectFormat(fixture(SCH))).toBe("raw");
    expect(detectFormat(fixture(EXIT_3))).toBe("raw");
  });

  test("regression guard: an unhinted kicad report still decodes as raw", () => {
    const report = parseCompile(fixture(PCB));
    expect(report.format).toBe("raw");
    expect(report.diagnostics).toEqual([]);
  });
});
