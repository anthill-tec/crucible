"""A netlist's tool string never moves its circuit digest: the canonical form
and the digest of every committed netlist are the ones every committed `/2`
capture was made with, whatever SKiDL or KiCad tool the header names.

A capture with `--netlist` records the `.net` header's tool string as
`netlist_tool`, read by a helper of its own, never as part of
`canonical_netlist`: adding `tool` to the canonical form would change every
digest and turn every committed `/2` netlist capture stale. So:

- `canonical_netlist` and `netlist_digest` of each of the five
  `tests/fixtures/skidl-netlists/*.net` are pinned here as LITERAL values --
  the ones computed before tool strings were recorded -- in both readers (the
  eda client's and `crucible_gate.perfboard`'s), so neither can drift with
  the implementation;
- the canonical form holds `components` and `nets` and nothing else (no
  `tool`, no SKiDL version);
- a netlist whose header names another tool (an older SKiDL, KiCad's
  Eeschema) and is otherwise the same has the same canonical form and digest;
- every committed `/2` capture's recorded `netlist_digest` is the digest its
  netlist holds today: none goes stale.

Tier: unit. Both readers are loaded fresh (the client from the suite's test
install, the gate's package source by file path) with `atexit.register`,
`sys.excepthook` and `sys.modules` patched; no process, no socket, no wait.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \\
        tests.client.unit.test_a_netlists_tool_string_never_moves_its_circuit_digest
"""

import contextlib
import importlib.util
import io
import json
import sys
import unittest
from pathlib import Path
from unittest import mock

from tests.client import load_client

REPO_ROOT = Path(__file__).resolve().parents[3]
GATE_PACKAGE = REPO_ROOT / "packages" / "crucible-gate" / "src" / "crucible_gate"
NETLISTS = REPO_ROOT / "tests" / "fixtures" / "skidl-netlists"
PERFBOARD_FIXTURES = REPO_ROOT / "tests" / "fixtures" / "perfboard"

#: How a project names the netlist a reader is handed.
SOURCE = "layout/led_board.net"

#: The digest of each committed netlist, as every committed `/2` capture
#: records it. Literal: computed before any tool string was recorded.
DIGESTS = {
    "led_board.net": "b6ab7be8b9fe7ef33796159a9c5b3f2318c206426815edf1e0ee6e9c0510d31e",
    "led_board-a-minute-later.net": "b6ab7be8b9fe7ef33796159a9c5b3f2318c206426815edf1e0ee6e9c0510d31e",
    "led_board-comment-edit.net": "b6ab7be8b9fe7ef33796159a9c5b3f2318c206426815edf1e0ee6e9c0510d31e",
    "led_board-changed-circuit.net": "80d27946e97e3793a6a2b1a420079cd22dc2efa80cdac5ee81cf59b927e7905d",
    "led_board-rewired.net": "3ad3c8dc51698506debd75e003c7aff35e4133ed2e0e096fed934bb1a0d32d1e",
}

#: The LED board's canonical form, serialised with sorted keys and no
#: whitespace: byte for byte what it was before tool strings were recorded.
LED_BOARD_CANONICAL = (
    '{"components":{"D1":{"footprint":"LED_THT:LED_D5.0mm","lib":"Device","part":"LED",'
    '"value":"red"},"R1":{"footprint":"Resistor_THT:R_Axial_DIN0207_L6.3mm_D2.5mm_P7.62mm_Horizontal",'
    '"lib":"Device","part":"R","value":"1k"}},"nets":{"GND":["D1.1"],"MID":["D1.2","R1.2"],'
    '"VCC":["R1.1"]}}'
)

#: The tool string every committed fixture's header names.
SKIDL_TOOL_LINE = '(tool "SKiDL (3.0.0)")'
#: Other tools a header may name.
OTHER_TOOLS = {"an older SKiDL": "SKiDL (1.2.0)", "a newer SKiDL": "SKiDL (3.1.0)",
               "KiCad's Eeschema": "Eeschema 8.0.4"}

#: Each committed capture made with a netlist, and the netlist it records.
COMMITTED_NETLIST_CAPTURES = {
    "led_board_from_netlist-results": "led_board.net",
    "led_board_from_netlist-results-not-reimported": "led_board-rewired.net",
}


def _serialised(canonical):
    """`canonical` with every net's pins sorted, serialised with sorted keys
    and no whitespace."""
    fixed = {"components": canonical["components"],
             "nets": {name: sorted(pins) for name, pins in canonical["nets"].items()}}
    return json.dumps(fixed, sort_keys=True, separators=(",", ":"))


class _BothReaders(unittest.TestCase):

    maxDiff = 8000

    def setUp(self):
        self.enterContext(mock.patch("atexit.register"))
        self.enterContext(mock.patch.dict(sys.modules))
        self.enterContext(mock.patch.object(sys, "excepthook", sys.excepthook))
        self.readers = {"eda client": load_client("eda-crucible.py"),
                        "crucible_gate.perfboard": self.load_gate_perfboard()}

    def load_gate_perfboard(self):
        package = self.load_source("crucible_gate", GATE_PACKAGE / "__init__.py")
        stream = getattr(package, "_stream", None)
        if stream is not None:
            self.addCleanup(stream.close)
        with contextlib.redirect_stdout(io.StringIO()):
            return self.load_source("crucible_gate.perfboard", GATE_PACKAGE / "perfboard.py")

    def load_source(self, name, path):
        spec = importlib.util.spec_from_file_location(name, path)
        if spec is None or spec.loader is None:
            self.fail(f"{path} cannot be loaded as a module")
        module = importlib.util.module_from_spec(spec)
        sys.modules[name] = module
        spec.loader.exec_module(module)
        return module

    @staticmethod
    def text(name):
        return (NETLISTS / name).read_text(encoding="utf-8")

    def with_tool(self, name, tool):
        """`name`'s text, its header naming `tool` instead of SKiDL 3.0.0."""
        text = self.text(name)
        self.assertEqual(text.count(SKIDL_TOOL_LINE), 1, f"fixture broken: {name}")
        return text.replace(SKIDL_TOOL_LINE, f'(tool "{tool}")')


class EveryCommittedNetlistKeepsItsDigestTest(_BothReaders):
    """AC10: the five digests, pinned as literals, in both readers."""

    def test_there_are_exactly_the_five_committed_netlists_pinned_here(self):
        self.assertEqual(sorted(path.name for path in NETLISTS.glob("*.net")), sorted(DIGESTS))

    def test_each_committed_netlist_has_its_pinned_digest_in_both_readers(self):
        for reader_name, reader in self.readers.items():
            for name, digest in DIGESTS.items():
                with self.subTest(reader=reader_name, netlist=name):
                    canonical = reader.canonical_netlist(self.text(name), SOURCE)
                    self.assertEqual(reader.netlist_digest(canonical), digest)

    def test_the_led_boards_canonical_form_is_byte_identical_in_both_readers(self):
        for reader_name, reader in self.readers.items():
            with self.subTest(reader=reader_name):
                canonical = reader.canonical_netlist(self.text("led_board.net"), SOURCE)
                self.assertEqual(_serialised(canonical), LED_BOARD_CANONICAL)

    def test_the_canonical_form_holds_components_and_nets_and_no_tool(self):
        for reader_name, reader in self.readers.items():
            for name in DIGESTS:
                with self.subTest(reader=reader_name, netlist=name):
                    canonical = reader.canonical_netlist(self.text(name), SOURCE)
                    self.assertEqual(sorted(canonical), ["components", "nets"])
                    self.assertNotIn("SKiDL", json.dumps(canonical))


class AnotherToolInTheHeaderKeepsTheDigestTest(_BothReaders):
    """AC10/AC12: the header's tool string is no part of the circuit."""

    def test_a_header_naming_another_tool_has_the_same_canonical_form_and_digest(self):
        for reader_name, reader in self.readers.items():
            original = reader.canonical_netlist(self.text("led_board.net"), SOURCE)
            for label, tool in OTHER_TOOLS.items():
                with self.subTest(reader=reader_name, tool=label):
                    rewritten = reader.canonical_netlist(self.with_tool("led_board.net", tool), SOURCE)
                    self.assertEqual(rewritten, original)
                    self.assertEqual(reader.netlist_digest(rewritten), DIGESTS["led_board.net"])

    def test_the_rewired_circuit_under_another_tool_keeps_its_own_digest(self):
        for reader_name, reader in self.readers.items():
            with self.subTest(reader=reader_name):
                rewritten = reader.canonical_netlist(
                    self.with_tool("led_board-rewired.net", OTHER_TOOLS["an older SKiDL"]), SOURCE)
                self.assertEqual(reader.netlist_digest(rewritten), DIGESTS["led_board-rewired.net"])


class NoCommittedCaptureGoesStaleTest(_BothReaders):
    """AC10: every committed `/2` capture still names its netlist's digest."""

    def test_every_committed_netlist_capture_records_the_digest_its_netlist_holds(self):
        gate = self.readers["crucible_gate.perfboard"]
        for results, netlist in COMMITTED_NETLIST_CAPTURES.items():
            files = sorted((PERFBOARD_FIXTURES / results).glob("*.json"))
            self.assertEqual(len(files), 6, f"fixture broken: {results} holds {files}")
            holds = gate.netlist_digest(gate.canonical_netlist(self.text(netlist), SOURCE))
            self.assertEqual(holds, DIGESTS[netlist])
            for path in files:
                with self.subTest(results=results, file=path.name):
                    record = json.loads(path.read_text(encoding="utf-8"))
                    self.assertEqual(record["format"], "crucible-perfboard-result/2")
                    self.assertEqual(record["netlist_digest"], holds)


if __name__ == "__main__":
    unittest.main()
