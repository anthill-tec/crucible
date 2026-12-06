"""A KiCad netlist is compared by the circuit it holds, never by its bytes.

A stdlib reader reduces a KiCad netlist (the s-expression `export`) to its
canonical form, and the digest is the sha256 of that form serialised in a
fixed order. The canonical form holds

- `components`: `{ref: {"value", "footprint", "lib", "part"}}` -- each
  component's value, footprint and `libsource` lib/part, nothing else;
- `nets`: `{name: the set of "REF.PIN"}`;

and ignores `date`, `source`, `tool`, every `field` (`SKiDL Line` among
them), `tstamps` and `sheet`. So two SKiDL runs a minute apart, and a run
after a comment-only edit (which moves each part's `SKiDL Line`), have one
canonical form and one digest; a changed circuit has another. A text the
reader cannot parse is refused as such, naming the file it came from.

The reader lives twice -- in the eda client (`clients/eda-crucible.py`, for
`check`, which never imports the gate wheel) and in `crucible_gate.perfboard`
(for the capture and the ingest) -- and the two agree, form and digest, on
every committed netlist. Each is driven through its own module path: the
client loaded fresh from the suite's test install, the gate's package source
loaded fresh by file path, with `atexit.register`, `sys.excepthook` and
`sys.modules` patched for the test, so `crucible_gate`'s exit hook is never
registered in the runner's own process.

The entry points, the same in both modules:

- `canonical_netlist(text, source)` -> the canonical form of `text`, a
  netlist read from `source` (a path, used only to name it);
- `netlist_digest(canonical)` -> the sha256 of `canonical`, 64 lowercase hex
  characters;
- `NetlistUnreadable`, a `ValueError`, raised by `canonical_netlist` for a
  text it cannot parse, its message naming `source`.

The netlists are the committed SKiDL 3.0.0 captures of
`tests/fixtures/skidl-netlists/`. Tier: unit -- no process, no socket, no
wait.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.unit.test_a_netlist_is_compared_by_the_circuit_it_holds
"""

import contextlib
import importlib.util
import io
import re
import sys
import unittest
from pathlib import Path
from unittest import mock

from tests.client import load_client
from tests.client.skidl_erc_interpreter import (
    A_MINUTE_LATER_NET,
    CHANGED_CIRCUIT_NET,
    COMMENT_EDIT_NET,
    LED_BOARD_NET,
)

REPO_ROOT = Path(__file__).resolve().parents[3]
GATE_PACKAGE = REPO_ROOT / "packages" / "crucible-gate" / "src" / "crucible_gate"

#: The LED board rewired: R2 in series between R1 and the LED, so its nets differ.
REWIRED_NET = REPO_ROOT / "tests" / "fixtures" / "skidl-netlists" / "led_board-rewired.net"

#: Every committed netlist, by the name a sub-test reports it under.
FIXTURES = {"led_board": LED_BOARD_NET, "a minute later": A_MINUTE_LATER_NET,
            "comment-only edit": COMMENT_EDIT_NET, "changed circuit": CHANGED_CIRCUIT_NET,
            "rewired": REWIRED_NET}
#: The three captures of one circuit.
SAME_CIRCUIT = (LED_BOARD_NET, A_MINUTE_LATER_NET, COMMENT_EDIT_NET)

#: How a project names the netlist a reader is handed.
SOURCE = "boards/led/led_board.net"

_RESISTOR_FOOTPRINT = "Resistor_THT:R_Axial_DIN0207_L6.3mm_D2.5mm_P7.62mm_Horizontal"
#: The LED board's circuit, as its canonical form states it.
LED_BOARD_COMPONENTS = {
    "D1": {"value": "red", "footprint": "LED_THT:LED_D5.0mm", "lib": "Device", "part": "LED"},
    "R1": {"value": "1k", "footprint": _RESISTOR_FOOTPRINT, "lib": "Device", "part": "R"},
}
LED_BOARD_NETS = {"GND": ["D1.1"], "MID": ["D1.2", "R1.2"], "VCC": ["R1.1"]}
#: The changed circuit: R1 is 2k2 and a second resistor, on no net, is added.
CHANGED_COMPONENTS = {
    "D1": LED_BOARD_COMPONENTS["D1"],
    "R1": {"value": "2k2", "footprint": _RESISTOR_FOOTPRINT, "lib": "Device", "part": "R"},
    "R2": {"value": "470", "footprint": _RESISTOR_FOOTPRINT, "lib": "Device", "part": "R"},
}

#: Texts no reader can reduce to a netlist: empty, not an s-expression, an
#: unclosed list, an unterminated string, an extra closing parenthesis, and a
#: well-formed s-expression that is not a netlist `export`.
UNREADABLE = {
    "empty": "",
    "prose": "not a netlist\n",
    "unclosed list": '(export\n  (version "D")\n  (components\n',
    "unterminated string": '(export (version "D) (components) (nets))\n',
    "extra closing parenthesis": '(export (version "D") (components) (nets)))\n',
    "a schematic, not an export": "(kicad_sch (version 20231120) (generator \"eeschema\"))\n",
}

_SHA256_HEX = re.compile(r"[0-9a-f]{64}")


def fixture_text(path):
    return Path(path).read_text(encoding="utf-8")


class _BothReaders(unittest.TestCase):
    """The client's reader and the gate's, each loaded fresh for the test."""

    maxDiff = 8000

    def setUp(self):
        self.enterContext(mock.patch("atexit.register"))
        self.enterContext(mock.patch.dict(sys.modules))
        self.enterContext(mock.patch.object(sys, "excepthook", sys.excepthook))
        self.client = load_client("eda-crucible.py")
        self.gate = self.load_gate_perfboard()
        self.readers = {"eda client": self.client, "crucible_gate.perfboard": self.gate}

    def load_gate_perfboard(self):
        """`crucible_gate.perfboard`, executed fresh from the package source,
        over a fresh `crucible_gate` it imports from."""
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

    def canonical(self, reader, path):
        return reader.canonical_netlist(fixture_text(path), SOURCE)

    def digest(self, reader, path):
        return reader.netlist_digest(self.canonical(reader, path))

    @staticmethod
    def pin_sets(canonical):
        """The canonical form's nets as `{name: sorted pins}`, whatever
        collection holds each net's pins."""
        return {name: sorted(pins) for name, pins in canonical["nets"].items()}


class TheCanonicalFormHoldsOnlyTheCircuitTest(_BothReaders):
    """The LED board's canonical form: its two components, each by value,
    footprint and library part, and its three nets as sets of `REF.PIN`."""

    def test_the_led_boards_canonical_form_is_its_components_and_nets_only(self):
        for name, reader in self.readers.items():
            with self.subTest(reader=name):
                canonical = self.canonical(reader, LED_BOARD_NET)
                self.assertEqual(sorted(canonical), ["components", "nets"],
                                 "the canonical form holds components and nets, nothing else")
                self.assertEqual(canonical["components"], LED_BOARD_COMPONENTS)
                self.assertEqual(self.pin_sets(canonical), LED_BOARD_NETS)

    def test_the_changed_circuits_canonical_form_holds_its_new_value_and_resistor(self):
        for name, reader in self.readers.items():
            with self.subTest(reader=name):
                canonical = self.canonical(reader, CHANGED_CIRCUIT_NET)
                self.assertEqual(canonical["components"], CHANGED_COMPONENTS)
                self.assertEqual(self.pin_sets(canonical), LED_BOARD_NETS,
                                 "R2 is on no net: the nets are the LED board's")

    def test_a_net_holds_each_pin_once_whatever_order_the_netlist_lists_them_in(self):
        for name, reader in self.readers.items():
            with self.subTest(reader=name):
                mid = self.canonical(reader, LED_BOARD_NET)["nets"]["MID"]
                self.assertEqual(sorted(mid), ["D1.2", "R1.2"])
                self.assertEqual(len(mid), 2)


class OneCircuitHasOneDigestTest(_BothReaders):
    """Two runs a minute apart and a comment-only edit: one canonical form
    and one digest; the changed circuit: another."""

    def test_two_runs_a_minute_apart_have_one_canonical_form_and_one_digest(self):
        for name, reader in self.readers.items():
            with self.subTest(reader=name):
                self.assertEqual(self.canonical(reader, A_MINUTE_LATER_NET),
                                 self.canonical(reader, LED_BOARD_NET))
                self.assertEqual(self.digest(reader, A_MINUTE_LATER_NET),
                                 self.digest(reader, LED_BOARD_NET))

    def test_a_comment_only_edit_that_moves_each_skidl_line_keeps_the_digest(self):
        for name, reader in self.readers.items():
            with self.subTest(reader=name):
                self.assertEqual(self.canonical(reader, COMMENT_EDIT_NET),
                                 self.canonical(reader, LED_BOARD_NET))
                self.assertEqual(self.digest(reader, COMMENT_EDIT_NET),
                                 self.digest(reader, LED_BOARD_NET))

    def test_a_changed_circuit_has_another_canonical_form_and_digest(self):
        for name, reader in self.readers.items():
            with self.subTest(reader=name):
                self.assertNotEqual(self.canonical(reader, CHANGED_CIRCUIT_NET),
                                    self.canonical(reader, LED_BOARD_NET))
                changed = self.digest(reader, CHANGED_CIRCUIT_NET)
                for same in SAME_CIRCUIT:
                    self.assertNotEqual(changed, self.digest(reader, same),
                                        f"the changed circuit's digest differs from {same.name}'s")

    def test_the_digest_is_a_sha256_in_lowercase_hex(self):
        for name, reader in self.readers.items():
            for fixture, path in FIXTURES.items():
                with self.subTest(reader=name, fixture=fixture):
                    digest = self.digest(reader, path)
                    self.assertIsInstance(digest, str)
                    self.assertRegex(digest, _SHA256_HEX)
                    self.assertEqual(len(digest), 64)

    def test_the_digest_does_not_depend_on_the_order_the_form_was_built_in(self):
        for name, reader in self.readers.items():
            with self.subTest(reader=name):
                canonical = self.canonical(reader, LED_BOARD_NET)
                reordered = {
                    "nets": dict(reversed(list(canonical["nets"].items()))),
                    "components": {ref: dict(reversed(list(fields.items())))
                                   for ref, fields in reversed(list(canonical["components"].items()))},
                }
                self.assertEqual(reader.netlist_digest(reordered),
                                 reader.netlist_digest(canonical),
                                 "the digest serialises the form in a fixed order")


class TheTwoReadersAgreeTest(_BothReaders):
    """The client's reader and `crucible_gate.perfboard`'s give one canonical
    form and one digest for every committed netlist."""

    def test_the_two_readers_give_one_canonical_form_for_every_fixture(self):
        for fixture, path in FIXTURES.items():
            with self.subTest(fixture=fixture):
                self.assertEqual(self.canonical(self.client, path),
                                 self.canonical(self.gate, path))

    def test_the_two_readers_give_one_digest_for_every_fixture(self):
        for fixture, path in FIXTURES.items():
            with self.subTest(fixture=fixture):
                self.assertEqual(self.digest(self.client, path), self.digest(self.gate, path))


class AnUnreadableTextIsRefusedNamingItsFileTest(_BothReaders):
    """A text neither reader can reduce to a netlist raises
    `NetlistUnreadable` (a `ValueError`) naming the file it came from."""

    def test_each_unreadable_text_is_refused_naming_its_file(self):
        for name, reader in self.readers.items():
            for case, text in UNREADABLE.items():
                with self.subTest(reader=name, text=case):
                    with self.assertRaises(reader.NetlistUnreadable) as caught:
                        reader.canonical_netlist(text, SOURCE)
                    self.assertIn(SOURCE, str(caught.exception),
                                  "the refusal names the netlist's file")

    def test_the_refusal_is_a_value_error(self):
        for name, reader in self.readers.items():
            with self.subTest(reader=name):
                self.assertTrue(issubclass(reader.NetlistUnreadable, ValueError))
                with self.assertRaises(ValueError):
                    reader.canonical_netlist(UNREADABLE["unclosed list"], SOURCE)


del _BothReaders

if __name__ == "__main__":
    unittest.main()
