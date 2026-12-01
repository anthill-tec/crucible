"""A Perfboard ingest compares the components the board's document holds with
the components its declared netlist names, and fails `lvs-matches-schematic`
when they disagree.

The comparison runs at the GATE, over committed files only: the parts are read
from the `.perf` document the ingest already reads for its `document_sha256`
(`{"formatVersion", "components": [{"ref", "value", "anchor", ...}], ...}`),
NEVER from `open_document.json` (whose `status.components` is a count), and are
compared with `canonical_netlist(...)["components"]` of the declared netlist.
No Perfboard Studio call, no capture change, no format bump. So:

- a part the netlist names and the document lacks fails
  `lvs-matches-schematic`, naming it -- also when it sits on NO net, which the
  net comparison cannot see;
- a part missing AND on a net: the net fault and the part are named in ONE
  message, and the check fails once;
- a differing value fails, naming the part and both values, compared as PLAIN
  STRINGS (`1k` vs `2k2`, `2200` vs `2k2`): no unit normalisation, no
  direction or ordering wording;
- an extra part the netlist does not name is a PASSING step naming it;
- a part present but UNPLACED (no `anchor`) counts as missing;
- the parts a failure lists are capped at `ISSUE_LIMIT` (10) with an
  "and N more" remainder, as `_lvs_matches` caps its issues;
- a `.perf` whose SHAPE cannot be read (no `components` list of objects with a
  string `ref`) fails `lvs-matches-schematic` naming the document; a healthy
  document of another `formatVersion`, with fields this gate does not know,
  is read;
- a component fault fails `lvs-matches-schematic` ALONE: the other six
  verdicts are unchanged, seven checks are reported, and the fault replaces
  the installed-version step exactly as a net fault does;
- a board declaring no netlist gets no component check; a capture of another
  circuit is all-seven stale, the component check never reached;
- nothing committed moves: the five netlist digests, the canonical form and
  the `/2` result format.

The end-to-end proof is the REAL capture `tests/fixtures/perfboard/
led_board_from_netlist-results-changed-components/` (Perfboard Studio 0.23.0,
`--netlist layout/led_board-changed-circuit.net`, FRESH: its digest is the
changed circuit's): the netlist names `D1` red, `R1` `2k2`, `R2` `470`; the
document holds `D1` red and `R1` `1k`. Every one of the seven checks passes
over it before this comparison exists. The rewired capture
(`led_board_from_netlist-results-not-reimported/`, `R2` on two nets) is the
part-missing-on-a-net case.

The comparator is exercised as a PURE FUNCTION too:
`perfboard._compare_components(document_components, netlist_components)`,
the document's `components` list and `canonical_netlist`'s `components`
dict, returning the module's `_Finding` -- `(ok, detail, steps)`: `ok` False
when a part is missing or unplaced or a value differs, `detail` naming them
(capped), `steps` the passing steps naming the extra parts (None or empty
when there are none). Synthetic inputs to a pure function are not fixtures.

Tier: unit. As in the version-comparison suite beside this one, the gate's
package source is loaded fresh by file path under a patched
`importlib.metadata.version` that plays the installed `perfboard-studio`,
with `atexit.register`, `sys.excepthook` and `sys.modules` patched. Each
ingest lays the committed document, captures and netlists into its own temp
project dir, works in it, and drives the real command-line entry
(`perfboard.main(["ingest", ...])`) with `CRUCIBLE_STREAM` naming a temp
file. A fault case edits its own temp copy (a document copy's parts, and the
`document_sha256` its copied results are bound to); no committed file is
touched. What is asserted is the `crucible-events` `test-end` lines with
their `failure` and `steps`, the exit status and an empty stderr.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \\
        tests.client.unit.test_a_perfboard_ingest_compares_the_documents_components_with_its_netlists
"""

import contextlib
import copy
import hashlib
import importlib.metadata
import importlib.util
import io
import json
import os
import re
import shutil
import sys
import tempfile
import unittest
import warnings
from pathlib import Path
from unittest import mock

from tests.client import load_client

REPO_ROOT = Path(__file__).resolve().parents[3]
GATE_PACKAGE = REPO_ROOT / "packages" / "crucible-gate" / "src" / "crucible_gate"
PERFBOARD_SOURCE = GATE_PACKAGE / "perfboard.py"

FIXTURE_DIR = REPO_ROOT / "tests" / "fixtures" / "perfboard"
NETLIST_FIXTURES = REPO_ROOT / "tests" / "fixtures" / "skidl-netlists"

RESULT_FORMAT = "crucible-perfboard-result/2"

#: The board made from a netlist, as every capture of it records it.
DOCUMENT = "layout/led_board_from_netlist.perf"
DOCUMENT_NAME = "led_board_from_netlist.perf"
#: Its three real captures, and the netlist each was captured with.
MATCHING_RESULTS = "layout/led_board_from_netlist-results"
NOT_REIMPORTED_RESULTS = "layout/led_board_from_netlist-results-not-reimported"
CHANGED_RESULTS = "layout/led_board_from_netlist-results-changed-components"
LED_NET = "layout/led_board.net"
REWIRED_NET = "layout/led_board-rewired.net"
CHANGED_NET = "layout/led_board-changed-circuit.net"
#: The hand-drawn board, captured without a netlist under a 21.6 mm limit.
PLAIN_DOCUMENT = "layout/led_board.perf"
PLAIN_RESULTS = "layout/led_board-results"
PLAIN_LIMIT = "21.6"

#: The circuit digest of each committed netlist (CR-281's literals: every
#: committed capture records them).
DIGESTS = {
    "led_board.net": "b6ab7be8b9fe7ef33796159a9c5b3f2318c206426815edf1e0ee6e9c0510d31e",
    "led_board-a-minute-later.net": "b6ab7be8b9fe7ef33796159a9c5b3f2318c206426815edf1e0ee6e9c0510d31e",
    "led_board-comment-edit.net": "b6ab7be8b9fe7ef33796159a9c5b3f2318c206426815edf1e0ee6e9c0510d31e",
    "led_board-changed-circuit.net": "80d27946e97e3793a6a2b1a420079cd22dc2efa80cdac5ee81cf59b927e7905d",
    "led_board-rewired.net": "3ad3c8dc51698506debd75e003c7aff35e4133ed2e0e096fed934bb1a0d32d1e",
}

#: The LED board's canonical form, serialised with sorted keys and no
#: whitespace: byte for byte what it was before this comparison existed.
LED_BOARD_CANONICAL = (
    '{"components":{"D1":{"footprint":"LED_THT:LED_D5.0mm","lib":"Device","part":"LED",'
    '"value":"red"},"R1":{"footprint":"Resistor_THT:R_Axial_DIN0207_L6.3mm_D2.5mm_P7.62mm_Horizontal",'
    '"lib":"Device","part":"R","value":"1k"}},"nets":{"GND":["D1.1"],"MID":["D1.2","R1.2"],'
    '"VCC":["R1.1"]}}'
)

#: The version every committed capture records.
CAPTURED = "0.23.0"
#: Another installed version, so CR-281's step would appear.
OTHER_INSTALLED = "0.24.0"

STREAM_VAR = "CRUCIBLE_STREAM"

#: The seven checks, in the order the ingest reports them.
CHECKS = ["lvs-matches-schematic", "lvs-no-opens", "lvs-no-shorts",
          "lvs-no-floating-copper", "drc-no-errors", "erc-no-errors",
          "heights-under-limit"]
LVS = "lvs-matches-schematic"
OTHER_SIX = CHECKS[1:]

#: The most parts one failure lists (the module's ISSUE_LIMIT).
ISSUE_LIMIT = 10

#: Words that would claim a direction or an ordering between two values.
DIRECTION_WORDS = re.compile(
    r"\b(newer|older|upgrade[ds]?|downgrade[ds]?|later|earlier|ahead|behind|outdated|"
    r"out of date|greater|lesser|higher|lower|bigger|smaller|larger)\b",
    re.IGNORECASE)


def word(text):
    """A pattern for `text` as a whole token (`R1` never matches `R10`)."""
    return re.compile(rf"(?<![\w.]){re.escape(text)}(?![\w])")


def load_source(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise ImportError(f"{path} cannot be loaded as a module")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def committed_components():
    """The committed board's `components` list, read from the `.perf`."""
    document = json.loads((FIXTURE_DIR / DOCUMENT_NAME).read_text(encoding="utf-8"))
    return document["components"]


class _ProjectIngest(unittest.TestCase):
    """One ingest in a temp project dir holding the committed boards, their
    captures and the netlists they were captured with."""

    maxDiff = 8000

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="perfboard-components-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        layout = self.tmp / "layout"
        layout.mkdir()
        for name in (DOCUMENT_NAME, "led_board.perf"):
            shutil.copyfile(FIXTURE_DIR / name, layout / name)
        for results in (MATCHING_RESULTS, NOT_REIMPORTED_RESULTS, CHANGED_RESULTS, PLAIN_RESULTS):
            shutil.copytree(FIXTURE_DIR / Path(results).name, self.tmp / results)
        for net in (LED_NET, REWIRED_NET, CHANGED_NET):
            shutil.copyfile(NETLIST_FIXTURES / Path(net).name, self.tmp / net)
        self.stream = self.tmp / "stream.ndjson"
        self.out = io.StringIO()
        self.err = io.StringIO()
        self.enterContext(mock.patch.dict(os.environ))
        os.environ[STREAM_VAR] = str(self.stream)
        self.enterContext(contextlib.chdir(self.tmp))
        self.enterContext(mock.patch("atexit.register"))
        self.enterContext(mock.patch.dict(sys.modules))
        self.enterContext(mock.patch.object(sys, "excepthook", sys.excepthook))

    # -- the temp copies ---------------------------------------------------

    def record(self, results, tool):
        return json.loads((self.tmp / results / f"{tool}.json").read_text(encoding="utf-8"))

    def rewrite_document(self, document, text):
        """Write `text` as the temp copy of `document`, and bind every result
        file of every temp capture of it to the new bytes' sha256, so the
        capture stays fresh and only the document's parts differ."""
        path = self.tmp / document
        path.write_text(text, encoding="utf-8")
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        results_dirs = ((MATCHING_RESULTS, NOT_REIMPORTED_RESULTS, CHANGED_RESULTS)
                        if document == DOCUMENT else (PLAIN_RESULTS,))
        for results in results_dirs:
            files = sorted((self.tmp / results).glob("*.json"))
            self.assertGreaterEqual(len(files), 5, f"fixture broken: {files}")
            for file in files:
                record = json.loads(file.read_text(encoding="utf-8"))
                self.assertEqual(record["document"], document, f"fixture broken: {file}")
                record["document_sha256"] = digest
                file.write_text(json.dumps(record, indent=2, sort_keys=True) + "\n", encoding="utf-8")

    def edit_document(self, document, edit):
        """Apply `edit` to the parsed temp copy of `document` and write it
        back (as `rewrite_document`)."""
        parsed = json.loads((self.tmp / document).read_text(encoding="utf-8"))
        edit(parsed)
        self.rewrite_document(document, json.dumps(parsed, indent=2) + "\n")

    def component(self, parsed, ref):
        found = [c for c in parsed["components"] if c.get("ref") == ref]
        self.assertEqual(len(found), 1, f"fixture broken: {ref} in {parsed['components']}")
        return found[0]

    # -- the drive ---------------------------------------------------------

    def installed(self, version):
        """`importlib.metadata.version`'s stand-in: `perfboard-studio` at
        `version` (None: absent); nothing else is installed."""
        def version_of(name):
            if name == "perfboard-studio" and version is not None:
                return version
            raise importlib.metadata.PackageNotFoundError(name)
        return mock.Mock(side_effect=version_of)

    def ingest(self, results, netlist=None, *, document=DOCUMENT, limit=None,
               installed=CAPTURED):
        self.ingested_results = results
        arguments = ["--document", document, "--results", results]
        if netlist is not None:
            arguments += ["--netlist", netlist]
        if limit is not None:
            arguments += ["--height-limit-mm", limit]
        with warnings.catch_warnings(record=True) as self.python_warnings, \
                mock.patch("importlib.metadata.version", self.installed(installed)), \
                contextlib.redirect_stdout(self.out), contextlib.redirect_stderr(self.err):
            warnings.simplefilter("always")
            self.gate = load_source("crucible_gate", GATE_PACKAGE / "__init__.py")
            self.addCleanup(self.gate._stream.close)
            perfboard = load_source("crucible_gate.perfboard", PERFBOARD_SOURCE)
            self.exit_status = perfboard.main(["ingest", *arguments])
        self.gate._stream.close()

    # -- what the board decodes --------------------------------------------

    def checks(self):
        """The `test-end` events by check name, after asserting there are
        exactly the seven, once each, in their order."""
        lines = self.stream.read_text(encoding="utf-8").splitlines() if self.stream.exists() else []
        events = [json.loads(line) for line in lines if line.strip()]
        ends = [event for event in events if event.get("event") == "test-end"]
        self.assertEqual([event["name"] for event in ends], CHECKS,
                         f"the run reports the seven checks once each, in order; stream: {events}")
        return {event["name"]: event for event in ends}

    def failure(self, check):
        event = self.checks()[check]
        self.assertEqual(event["status"], "fail", f"{check} fails: {event}")
        return event.get("failure", {}).get("message", "")

    def drc_warning_steps(self):
        record = self.record(self.ingested_results, "run_drc")
        steps = [{"name": f"{v['rule']}: {v['message']}", "status": "pass"}
                 for v in record["result"]["violations"] if v.get("severity") == "warning"]
        return steps or None

    def assert_other_six_pass_as_before(self):
        """The six checks other than `lvs-matches-schematic` pass, carrying no
        failure and no step but `drc-no-errors`' one per DRC warning."""
        checks = self.checks()
        for name in OTHER_SIX:
            with self.subTest(check=name):
                self.assertEqual(checks[name]["status"], "pass", f"{name}: {checks[name]}")
                self.assertNotIn("failure", checks[name])
                if name == "drc-no-errors":
                    self.assertEqual(checks[name].get("steps"), self.drc_warning_steps())
                else:
                    self.assertNotIn("steps", checks[name], f"{name}: {checks[name]}")

    def assert_lvs_fails_alone(self, *offenders):
        """`lvs-matches-schematic` fails, its one message naming every
        offender (a pattern); the other six pass as before; exit 1; nothing
        on stderr."""
        message = self.failure(LVS)
        for offender in offenders:
            self.assertRegex(message, offender, f"{LVS}'s failure names {offender.pattern}")
        self.assert_other_six_pass_as_before()
        at_exit = self.gate.atexit.register.call_args.args[0]
        with mock.patch.object(self.gate.os, "_exit") as process_exit:
            at_exit()
        process_exit.assert_called_once_with(1)
        self.assertEqual((self.gate._run.passed, self.gate._run.failed, self.gate._run.pending),
                         (6, 1, 0))
        self.assertEqual(self.err.getvalue(), "", "the ingest says nothing on stderr")
        return message

    def assert_all_seven_pass(self):
        checks = self.checks()
        self.assertEqual({n: e["status"] for n, e in checks.items()}, dict.fromkeys(CHECKS, "pass"),
                         f"every check passes; {checks}")
        self.assert_other_six_pass_as_before()
        self.assertEqual(self.exit_status, 0)
        self.assertEqual(self.err.getvalue(), "", "the ingest says nothing on stderr")


# ---------------------------------------------------------------------------
# AC1 / AC3 -- the real capture re-captured against changed components
# ---------------------------------------------------------------------------


class ABoardReCapturedButNeverFixedFailsLvsTest(_ProjectIngest):
    """AC1, AC3, AC8: the real changed-components capture -- fresh against
    its netlist, every check passing today -- fails `lvs-matches-schematic`
    alone, naming the part the board lacks and the part whose value differs."""

    def test_the_capture_is_fresh_and_its_net_comparison_matched(self):
        """Guard: the fixture is the N3 case, not a stale one."""
        for tool in ("run_lvs", "netlist_import"):
            record = self.record(CHANGED_RESULTS, tool)
            self.assertEqual(record["netlist"], CHANGED_NET)
            self.assertEqual(record["netlist_digest"], DIGESTS["led_board-changed-circuit.net"])
        self.assertEqual(self.record(CHANGED_RESULTS, "netlist_import")["result"],
                         {"matches": True, "missing": [], "extra": [], "changed": []})

    def test_a_part_the_netlist_names_on_no_net_and_the_document_lacks_fails_lvs_naming_it(self):
        self.ingest(CHANGED_RESULTS, CHANGED_NET)
        self.assert_lvs_fails_alone(word("R2"))

    def test_a_differing_value_fails_lvs_naming_the_part_and_both_values(self):
        self.ingest(CHANGED_RESULTS, CHANGED_NET)
        message = self.assert_lvs_fails_alone(word("R1"), word("1k"), word("2k2"))
        self.assertNotRegex(message, DIRECTION_WORDS,
                            "two values are compared as plain strings, never ordered")

    def test_the_part_that_matches_is_not_reported(self):
        self.ingest(CHANGED_RESULTS, CHANGED_NET)
        message = self.assert_lvs_fails_alone(word("R2"))
        self.assertNotRegex(message, word("D1"), "D1 is red in both: it is not a fault")

    def test_the_fault_replaces_the_installed_version_step(self):
        """AC8: with another `perfboard-studio` installed, the component fault
        fails the check with no step at all, as a net fault does."""
        self.ingest(CHANGED_RESULTS, CHANGED_NET, installed=OTHER_INSTALLED)
        self.assert_lvs_fails_alone(word("R2"), word("R1"))
        self.assertNotIn("steps", self.checks()[LVS],
                         "the component fault replaces CR-281's version step")


# ---------------------------------------------------------------------------
# AC2 -- missing AND on a net: one message, one failure
# ---------------------------------------------------------------------------


class APartMissingOnANetIsNamedWithTheNetsInOneMessageTest(_ProjectIngest):
    """AC2, AC11: the real rewired capture (`R2` on `MID` and `LED_A`, absent
    from the document; a pre-283 capture, never re-captured) names the nets
    and the part in ONE failure of `lvs-matches-schematic`."""

    def test_the_capture_predates_the_component_check_and_recorded_the_net_mismatch(self):
        """Guard: no re-capture; the capture holds no `netlist_tool`."""
        record = self.record(NOT_REIMPORTED_RESULTS, "netlist_import")
        self.assertNotIn("netlist_tool", record)
        self.assertEqual(record["result"], {"matches": False, "missing": ["LED_A"],
                                            "extra": [], "changed": ["MID"]})

    def test_the_nets_and_the_missing_part_are_named_in_one_failure(self):
        self.ingest(NOT_REIMPORTED_RESULTS, REWIRED_NET)
        self.assert_lvs_fails_alone(word("LED_A"), word("MID"), word("R2"))


# ---------------------------------------------------------------------------
# AC4 / AC5 / AC11 -- through the ingest, a fault in a temp copy
# ---------------------------------------------------------------------------


class TheComponentCheckReachesEveryCaptureThroughTheIngestTest(_ProjectIngest):
    """AC4, AC5, AC11: the pre-283 matching capture, its document's temp copy
    edited (and its results re-bound to the copy), gets the check with no
    re-capture."""

    def test_the_matching_capture_passes_all_seven_with_no_lvs_step(self):
        """Control: the document and `led_board.net` agree."""
        self.ingest(MATCHING_RESULTS, LED_NET)
        self.assert_all_seven_pass()
        self.assertNotIn("steps", self.checks()[LVS])

    def test_a_value_differing_in_a_pre_283_capture_fails_lvs_naming_it(self):
        self.assertNotIn("netlist_tool", self.record(MATCHING_RESULTS, "run_lvs"))
        self.edit_document(DOCUMENT, lambda d: self.component(d, "R1").update(value="2k2"))
        self.ingest(MATCHING_RESULTS, LED_NET)
        self.assert_lvs_fails_alone(word("R1"), word("1k"), word("2k2"))

    def test_an_extra_part_is_a_passing_step_naming_it_and_no_check_fails(self):
        def add_test_point(parsed):
            extra = copy.deepcopy(self.component(parsed, "R1"))
            extra.update(id="cmp-3", ref="TP1", value="", anchor={"col": 12, "row": 4})
            parsed["components"].append(extra)
        self.edit_document(DOCUMENT, add_test_point)
        self.ingest(MATCHING_RESULTS, LED_NET)
        self.assert_all_seven_pass()
        steps = self.checks()[LVS].get("steps") or []
        self.assertEqual([s["status"] for s in steps], ["pass"],
                         f"exactly one passing step for the one extra part: {steps}")
        self.assertRegex(steps[0]["name"], word("TP1"))

    def test_an_unplaced_part_counts_as_missing_and_fails_lvs_naming_it(self):
        self.edit_document(DOCUMENT, lambda d: self.component(d, "R1").pop("anchor"))
        self.ingest(MATCHING_RESULTS, LED_NET)
        self.assert_lvs_fails_alone(word("R1"))


# ---------------------------------------------------------------------------
# AC7 -- a document whose shape cannot be read
# ---------------------------------------------------------------------------


class ADocumentWhoseShapeCannotBeReadFailsLvsNamingItTest(_ProjectIngest):
    """AC7, AC8: the shape is checked -- a `components` list of objects with a
    string `ref` -- never `formatVersion`."""

    SHAPES = {
        "no components key": lambda d: d.pop("components"),
        "components not a list": lambda d: d.update(components={"D1": {"value": "red"}}),
        "a component not an object": lambda d: d["components"].append("R2"),
        "a component without a ref": lambda d: d["components"][1].pop("ref"),
        "a component whose ref is a number": lambda d: d["components"][1].update(ref=2),
    }

    def test_each_unreadable_shape_fails_lvs_alone_naming_the_document(self):
        for shape, edit in self.SHAPES.items():
            with self.subTest(shape=shape):
                self.setUp()
                self.edit_document(DOCUMENT, edit)
                self.ingest(MATCHING_RESULTS, LED_NET)
                self.assert_lvs_fails_alone(re.compile(re.escape(DOCUMENT_NAME)))

    def test_a_document_that_is_a_json_list_fails_lvs_alone_naming_it(self):
        self.rewrite_document(DOCUMENT, json.dumps(committed_components()) + "\n")
        self.ingest(MATCHING_RESULTS, LED_NET)
        self.assert_lvs_fails_alone(re.compile(re.escape(DOCUMENT_NAME)))

    def test_a_document_that_is_not_json_fails_lvs_alone_naming_it(self):
        self.rewrite_document(DOCUMENT, "PERFBOARD binary v9\n")
        self.ingest(MATCHING_RESULTS, LED_NET)
        self.assert_lvs_fails_alone(re.compile(re.escape(DOCUMENT_NAME)))

    def test_a_healthy_document_of_another_format_version_with_unknown_fields_passes(self):
        """Pin: an upgrade that adds fields does not fail a healthy board."""
        def upgrade(parsed):
            parsed["formatVersion"] = 2
            parsed["layers"] = [{"name": "top"}]
            for component in parsed["components"]:
                component["pinNames"] = {"1": "A", "2": "K"}
                component["symbol"] = "generic"
        self.edit_document(DOCUMENT, upgrade)
        self.ingest(MATCHING_RESULTS, LED_NET)
        self.assert_all_seven_pass()
        self.assertNotIn("steps", self.checks()[LVS])


# ---------------------------------------------------------------------------
# AC8 / AC9 / AC10 -- the boundaries (pins)
# ---------------------------------------------------------------------------


class TheComponentCheckKeepsToItsBoundariesTest(_ProjectIngest):
    """AC8, AC9, AC10: regression pins; each passes before the comparison
    exists, and fails against an implementation that crosses its boundary."""

    def test_with_no_component_fault_the_installed_version_step_still_attaches(self):
        """Pin (AC8): only a FAULT replaces the version step."""
        self.ingest(MATCHING_RESULTS, LED_NET, installed=OTHER_INSTALLED)
        self.assert_all_seven_pass()
        steps = self.checks()[LVS].get("steps") or []
        self.assertEqual([s["status"] for s in steps], ["pass"], f"one version step: {steps}")
        self.assertIn(OTHER_INSTALLED, steps[0]["name"])

    def test_a_board_declaring_no_netlist_reads_no_components_from_its_document(self):
        """Pin (AC9): a netlist-less board whose document has no readable
        `components` still passes all seven -- no reader ran."""
        self.edit_document(PLAIN_DOCUMENT, lambda d: d.pop("components"))
        self.ingest(PLAIN_RESULTS, document=PLAIN_DOCUMENT, limit=PLAIN_LIMIT)
        self.assert_all_seven_pass()
        self.assertNotIn("steps", self.checks()[LVS])

    def test_the_changed_capture_ingested_with_no_netlist_passes_all_seven(self):
        """Pin (AC9): no declared netlist, nothing to compare with."""
        self.ingest(CHANGED_RESULTS)
        self.assert_all_seven_pass()

    def test_a_capture_of_another_circuit_is_all_seven_stale_and_names_no_part(self):
        """Pin (AC10): the declared path holds another circuit (the rewired
        one, which lacks a part the document holds no copy of); every check
        fails as stale, and the run_lvs checks carry the same stale message,
        no component named."""
        shutil.copyfile(NETLIST_FIXTURES / "led_board-rewired.net", self.tmp / CHANGED_NET)
        self.ingest(CHANGED_RESULTS, CHANGED_NET)
        checks = self.checks()
        self.assertEqual({n: e["status"] for n, e in checks.items()}, dict.fromkeys(CHECKS, "fail"))
        lvs = checks[LVS]["failure"]["message"]
        self.assertIn("captured from another circuit", lvs)
        self.assertEqual(lvs, checks["lvs-no-opens"]["failure"]["message"],
                         "the component check is not reached: the stale message alone")
        for part in ("R1", "R2", "D1"):
            self.assertNotRegex(lvs, word(part))


# ---------------------------------------------------------------------------
# AC11 -- nothing committed moves (pins)
# ---------------------------------------------------------------------------


class NothingCommittedMovesTest(unittest.TestCase):
    """AC11 pins: the canonical form, the five digests and the `/2` format."""

    def setUp(self):
        self.enterContext(mock.patch("atexit.register"))
        self.enterContext(mock.patch.dict(sys.modules))
        self.enterContext(mock.patch.object(sys, "excepthook", sys.excepthook))
        with contextlib.redirect_stdout(io.StringIO()):
            gate = load_source("crucible_gate", GATE_PACKAGE / "__init__.py")
            self.perfboard = load_source("crucible_gate.perfboard", PERFBOARD_SOURCE)
        stream = getattr(gate, "_stream", None)
        if stream is not None:
            self.addCleanup(stream.close)

    def canonical(self, name):
        text = (NETLIST_FIXTURES / name).read_text(encoding="utf-8")
        return self.perfboard.canonical_netlist(text, f"layout/{name}")

    def test_every_committed_netlist_keeps_its_digest(self):
        self.assertEqual(sorted(p.name for p in NETLIST_FIXTURES.glob("*.net")), sorted(DIGESTS))
        for name, digest in DIGESTS.items():
            with self.subTest(netlist=name):
                self.assertEqual(self.perfboard.netlist_digest(self.canonical(name)), digest)

    def test_the_led_boards_canonical_form_is_byte_identical(self):
        self.assertEqual(json.dumps(self.canonical("led_board.net"), sort_keys=True,
                                    separators=(",", ":")), LED_BOARD_CANONICAL)

    def test_the_result_format_stays_two_in_the_gate_and_the_client(self):
        self.assertEqual(self.perfboard.RESULT_FORMAT, RESULT_FORMAT)
        self.assertEqual(load_client("eda-crucible.py")._PERFBOARD_RESULT_FORMAT, RESULT_FORMAT)


# ---------------------------------------------------------------------------
# AC3 / AC4 / AC5 / AC6 -- the comparator, a pure function
# ---------------------------------------------------------------------------


class TheComponentComparatorTest(unittest.TestCase):
    """`_compare_components(document_components, netlist_components)` ->
    `(ok, detail, steps)`, over the committed document's parts and the
    committed netlists' canonical components, and synthetic lists."""

    def setUp(self):
        self.enterContext(mock.patch("atexit.register"))
        self.enterContext(mock.patch.dict(sys.modules))
        self.enterContext(mock.patch.object(sys, "excepthook", sys.excepthook))
        with contextlib.redirect_stdout(io.StringIO()):
            gate = load_source("crucible_gate", GATE_PACKAGE / "__init__.py")
            self.perfboard = load_source("crucible_gate.perfboard", PERFBOARD_SOURCE)
        stream = getattr(gate, "_stream", None)
        if stream is not None:
            self.addCleanup(stream.close)

    # -- inputs ------------------------------------------------------------

    def netlist(self, name):
        text = (NETLIST_FIXTURES / name).read_text(encoding="utf-8")
        return self.perfboard.canonical_netlist(text, f"layout/{name}")["components"]

    @staticmethod
    def placed(ref, value, col=1):
        return {"id": f"cmp-{ref}", "ref": ref, "value": value, "footprintId": "r-axial-3",
                "anchor": {"col": col, "row": 1}, "rotation": 0, "mirrored": False,
                "locked": False}

    @staticmethod
    def wanted(value):
        return {"value": value, "footprint": "Resistor_THT:R_Axial", "lib": "Device", "part": "R"}

    def compare(self, document, netlist):
        compare = getattr(self.perfboard, "_compare_components", None)
        if compare is None:
            self.fail("perfboard has no `_compare_components`")
        found = compare(copy.deepcopy(document), copy.deepcopy(netlist))
        self.assertIsInstance(found, tuple)
        self.assertEqual(len(found), 3, f"a `_Finding` (ok, detail, steps): {found!r}")
        ok, detail, steps = found
        self.assertIsInstance(ok, bool)
        return ok, detail, list(steps or [])

    def assert_fails_naming(self, document, netlist, *offenders):
        ok, detail, _steps = self.compare(document, netlist)
        self.assertIs(ok, False, f"the comparison fails: {detail!r}")
        self.assertIsInstance(detail, str)
        for offender in offenders:
            self.assertRegex(detail, word(offender))
        return detail

    # -- matching ----------------------------------------------------------

    def test_the_committed_document_matches_the_netlist_it_was_imported_from(self):
        ok, detail, steps = self.compare(committed_components(), self.netlist("led_board.net"))
        self.assertIs(ok, True, detail)
        self.assertEqual(steps, [], "no extra part, no step")

    # -- AC1 / AC3: the real pair ------------------------------------------

    def test_the_committed_document_against_the_changed_circuit_names_r2_and_r1s_values(self):
        detail = self.assert_fails_naming(committed_components(),
                                          self.netlist("led_board-changed-circuit.net"),
                                          "R2", "R1", "1k", "2k2")
        self.assertNotRegex(detail, word("D1"))
        self.assertNotRegex(detail, DIRECTION_WORDS)

    def test_values_are_compared_as_plain_strings_with_no_unit_normalisation(self):
        for document_value, netlist_value in (("2200", "2k2"), ("2.2k", "2k2"), ("1K", "1k"),
                                              ("1k", "1k0")):
            with self.subTest(document=document_value, netlist=netlist_value):
                detail = self.assert_fails_naming([self.placed("R1", document_value)],
                                                  {"R1": self.wanted(netlist_value)}, "R1")
                self.assertRegex(detail, word(netlist_value))
                self.assertRegex(detail, word(document_value))
                self.assertNotRegex(detail, DIRECTION_WORDS)

    def test_an_equal_value_string_passes(self):
        ok, detail, steps = self.compare([self.placed("R1", "2k2")], {"R1": self.wanted("2k2")})
        self.assertIs(ok, True, detail)
        self.assertEqual(steps, [])

    # -- AC4: extras -------------------------------------------------------

    def test_an_extra_part_passes_with_one_passing_step_naming_it(self):
        document = committed_components() + [self.placed("TP1", "", col=12)]
        ok, detail, steps = self.compare(document, self.netlist("led_board.net"))
        self.assertIs(ok, True, f"an extra part never fails: {detail!r}")
        self.assertEqual(len(steps), 1, f"one step: {steps!r}")
        name, passed = steps[0]
        self.assertIs(passed, True)
        self.assertRegex(name, word("TP1"))
        self.assertNotRegex(name, word("R1"))
        self.assertNotRegex(name, word("D1"))

    def test_every_extra_part_is_named_by_a_passing_step(self):
        document = committed_components() + [self.placed("TP1", "", col=12),
                                             self.placed("H1", "M3", col=14)]
        ok, detail, steps = self.compare(document, self.netlist("led_board.net"))
        self.assertIs(ok, True, detail)
        self.assertTrue(steps, "the extras are named")
        self.assertEqual({passed for _name, passed in steps}, {True}, f"all pass: {steps!r}")
        named = " ".join(name for name, _passed in steps)
        for ref in ("TP1", "H1"):
            self.assertRegex(named, word(ref))

    def test_an_extra_part_beside_a_missing_one_does_not_hide_the_missing_one(self):
        document = [self.placed("D1", "red"), self.placed("TP1", "", col=12)]
        detail = self.assert_fails_naming(document, self.netlist("led_board.net"), "R1")
        self.assertNotRegex(detail, word("D1"))

    # -- AC1 / AC5: missing and unplaced -----------------------------------

    def test_a_part_the_document_lacks_fails_naming_it(self):
        detail = self.assert_fails_naming([self.placed("D1", "red")],
                                          self.netlist("led_board.net"), "R1")
        self.assertNotRegex(detail, word("D1"))

    def test_an_unplaced_part_counts_as_missing_and_fails_naming_it(self):
        for how, unplace in (("no anchor", lambda c: c.pop("anchor")),
                             ("anchor null", lambda c: c.update(anchor=None))):
            with self.subTest(unplaced=how):
                document = committed_components()
                unplace(next(c for c in document if c["ref"] == "R1"))
                detail = self.assert_fails_naming(document, self.netlist("led_board.net"), "R1")
                self.assertNotRegex(detail, word("D1"))

    def test_an_unplaced_part_fails_even_when_its_value_matches(self):
        document = [self.placed("R1", "2k2")]
        del document[0]["anchor"]
        self.assert_fails_naming(document, {"R1": self.wanted("2k2")}, "R1")

    # -- a ref the document holds twice --------------------------------------

    def test_a_ref_held_twice_fails_naming_it_even_when_both_copies_match(self):
        document = committed_components() + [self.placed("R1", "1k", col=12)]
        ok, detail, steps = self.compare(document, self.netlist("led_board.net"))
        self.assertIs(ok, False, f"a duplicated ref fails: {detail!r}")
        self.assertRegex(detail, word("R1"))
        self.assertNotRegex(detail, word("D1"))
        self.assertEqual(steps, [], "a fault carries no step")

    def test_a_good_copy_never_hides_a_bad_one_whichever_comes_first(self):
        good = self.placed("R1", "2k2")
        for how, bad in (("wrong value", self.placed("R1", "1k", col=5)),
                         ("unplaced", {**self.placed("R1", "2k2", col=5), "anchor": None})):
            for order, document in (("good first", [good, bad]), ("bad first", [bad, good])):
                with self.subTest(copy=how, order=order):
                    self.assert_fails_naming(document, {"R1": self.wanted("2k2")}, "R1")

    def test_a_ref_the_netlist_does_not_name_held_twice_fails_naming_it(self):
        document = committed_components() + [self.placed("TP1", "", col=12),
                                             self.placed("TP1", "", col=14)]
        ok, detail, steps = self.compare(document, self.netlist("led_board.net"))
        self.assertIs(ok, False, f"a duplicated extra part fails too: {detail!r}")
        self.assertRegex(detail, word("TP1"))
        self.assertNotRegex(detail, word("R1"))
        self.assertNotRegex(detail, word("D1"))
        self.assertEqual(steps, [], "a fault carries no step")

    def test_a_ref_held_once_beside_a_duplicated_one_is_not_reported(self):
        document = [self.placed("R1", "2k2"), self.placed("D1", "red", col=3),
                    self.placed("D1", "red", col=5)]
        detail = self.assert_fails_naming(document, {"R1": self.wanted("2k2"),
                                                     "D1": self.wanted("red")}, "D1")
        self.assertNotRegex(detail, word("R1"))

    # -- AC6: the cap ------------------------------------------------------

    def refs(self, count):
        return [f"R{100 + n}" for n in range(1, count + 1)]

    def named(self, detail, refs):
        return [ref for ref in refs if word(ref).search(detail)]

    def test_twelve_missing_parts_name_ten_and_two_more(self):
        refs = self.refs(12)
        detail = self.assert_fails_naming([], {ref: self.wanted("1k") for ref in refs})
        self.assertEqual(len(self.named(detail, refs)), ISSUE_LIMIT, detail)
        self.assertRegex(detail, r"\band 2 more\b")

    def test_ten_missing_parts_are_all_named_with_no_remainder(self):
        refs = self.refs(ISSUE_LIMIT)
        detail = self.assert_fails_naming([], {ref: self.wanted("1k") for ref in refs})
        self.assertEqual(len(self.named(detail, refs)), ISSUE_LIMIT, detail)
        self.assertNotRegex(detail, r"\bmore\b")

    def test_twelve_differing_values_name_ten_and_two_more(self):
        refs = self.refs(12)
        document = [self.placed(ref, "1k", col=n) for n, ref in enumerate(refs)]
        detail = self.assert_fails_naming(document, {ref: self.wanted("2k2") for ref in refs})
        self.assertEqual(len(self.named(detail, refs)), ISSUE_LIMIT, detail)
        self.assertRegex(detail, r"\band 2 more\b")


if __name__ == "__main__":
    unittest.main()
