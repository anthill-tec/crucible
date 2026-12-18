"""CR-CRU-111 — what a tier VERB contracts to do: state its own tier on the
wire (AC2).

  * **AC2** — "the tier a run is stamped with is the tier the caller stated,
    asserted on the POST body the client sends (`payload["tier"]`) for each of
    the six values."

WHAT VERIFY MEASURED:

  AC2 had NO test referencing it at all, and could not have had a complete
  one: only five of the six values were observable on the wire, because `bdd`
  was absent from every client's `funcs` map, so no invocation could produce
  `"tier": "bdd"`. That was the visible end of §S6's missing half. Cycle 384
  built declaration detection, `bdd` became producible through a declared
  target (AC14c), and the sixth value became assertable — which is why this
  file could not have been written earlier.

Each of the six `…OnTheWireTest` classes drives one tier verb and asserts its
value on the POST body.

HARNESS: cycle 384's `test_client_tier_declaration_detection.py`, adopted whole
and through ITS instance of cycle 379's modality harness, so this file shares
one set of fake toolchains rather than standing up a second. Only NON-test
names are taken: importing one of its TestCases would run that cycle's suite a
second time under this module. AC2's declared cells reuse that file's own
declaration fixtures rather than building new ones — `module` on rust's
`.config/nextest.toml` profile and `bdd` on bun's `package.json` script are
literally the cells cycle 384 proved detectable.

Invocation:
    python3 -m pytest tests/client/fleet/integration/test_client_tier_verb_contract.py -q
Fallback:
    python3 tests/client/fleet/integration/test_client_tier_verb_contract.py
"""

import importlib.util
import unittest
from pathlib import Path

DECLARATION_PATH = Path(__file__).resolve().parents[2] / "fleet" / "integration" / "test_client_tier_declaration_detection.py"


def _load_module(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# Cycle 384's file, and THROUGH it cycle 379's modality harness — taking the
# modality file directly would build a SECOND scratch bin of fake toolchains
# and a second `_BIN_DIR`, and the fixtures below would then reference the
# wrong one.
_DECL = _load_module(DECLARATION_PATH, "cr111_c9_declaration_harness")

_BunDeclarationCase = _DECL._BunDeclarationCase
_RustDeclarationCase = _DECL._RustDeclarationCase
_MvnModalityCase = _DECL._MvnModalityCase

# The harness's own probe agent id, taken rather than re-spelled: the drive's
# `ingest_payloads` reads the POST bodies carrying THIS id, so a second
# constant here would silently make every assertion measure nothing.
AGENT = _DECL.AGENT


def setUpModule():
    _DECL.setUpModule()


def tearDownModule():
    _DECL.tearDownModule()


# ── AC2: each of the six values, on the wire ───────────────────────────────


class _TierOnTheWire:
    """The one measurement every AC2 case makes: drive a REAL invocation and
    read `payload["tier"]` off the POST body it produced."""

    TIER = ""
    INVOCATION = ""
    METHOD = ""

    def observe(self):
        """`{tier values this invocation put on the wire}`. Separate from the
        test method so `SixTierValuesOnTheWireTest` can drive all six and
        assert the SET, rather than trusting six independent tests to have
        covered the vocabulary between them."""
        raise NotImplementedError

    def tiers_on_the_wire(self, drive):
        self.assertNotEqual(
            drive.code, 2,
            f"AC2 — {self.INVOCATION}: argparse refused this invocation, so "
            f"nothing about the tier was measured: {drive.err[-500:]!r}")
        payloads = self.ingest_payloads(drive)
        self.assertTrue(
            payloads,
            f"AC2 — {self.INVOCATION}: nothing was ingested, so this drive "
            f"observed no tier at all. posted={[p for p, _ in drive.calls]!r} "
            f"exit={drive.code} stderr={drive.err[-1000:]!r}")
        return {payload.get("tier") for payload in payloads}

    def assertStatedOnTheWire(self):
        observed = self.observe()
        self.assertEqual(
            observed, {self.TIER},
            f"AC2 — {self.INVOCATION}: the caller stated {self.TIER!r}, so "
            f"every ingest this run produced must carry that tier and no "
            f"other; the wire carried {sorted(t for t in observed if t)!r}"
            f"{' plus an unstated ingest' if None in observed else ''}.")


class UnitOnTheWireTest(_MvnModalityCase, _TierOnTheWire):
    """AC2, `unit` — PIN. Driven through a TOOLCHAIN-SPLIT cell: maven's
    unscoped surefire run is the split its own lifecycle already makes, so
    nothing is declared and the tier comes from the verb."""

    TIER = "unit"
    INVOCATION = "mvn unit (surefire, a toolchain-split cell)"
    METHOD = "test_a_surefire_unit_run_states_unit_on_the_wire"

    def observe(self):
        self.write_reports()
        return self.tiers_on_the_wire(self.drive(self.mvn_argv("unit")))

    def test_a_surefire_unit_run_states_unit_on_the_wire(self):
        self.assertStatedOnTheWire()


class IntegrationOnTheWireTest(_MvnModalityCase, _TierOnTheWire):
    """AC2, `integration` — PIN. Maven's failsafe half, §S3's split cell."""

    TIER = "integration"
    INVOCATION = "mvn integration (failsafe, a toolchain-split cell)"
    METHOD = "test_a_failsafe_integration_run_states_integration_on_the_wire"

    def observe(self):
        self.write_reports(kind="failsafe", name="TEST-ProbeIT.xml")
        return self.tiers_on_the_wire(self.drive(self.mvn_argv("integration")))

    def test_a_failsafe_integration_run_states_integration_on_the_wire(self):
        self.assertStatedOnTheWire()


class E2eOnTheWireTest(_MvnModalityCase, _TierOnTheWire):
    """AC2, `e2e` — PIN. `mvn clean verify`, the phase failsafe's IT run binds
    to; a split cell and one of the two verbs whose tier was always earned."""

    TIER = "e2e"
    INVOCATION = "mvn e2e (failsafe IT, a toolchain-split cell)"
    METHOD = "test_a_failsafe_it_run_states_e2e_on_the_wire"

    def observe(self):
        # `e2e` runs only a declared profile.
        Path(self.tmpdir, "pom.xml").write_text(
            '<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0'
            '</modelVersion><profiles><profile><id>e2e</id></profile></profiles>'
            '</project>\n')
        self.write_reports(kind="failsafe", name="TEST-ProbeIT.xml")
        return self.tiers_on_the_wire(self.drive(self.mvn_argv("e2e")))

    def test_a_failsafe_it_run_states_e2e_on_the_wire(self):
        self.assertStatedOnTheWire()


class RegressionOnTheWireTest(_MvnModalityCase, _TierOnTheWire):
    """AC2, `regression` — PIN. The other verb whose own NAME is the tier, so
    §S2 leaves its stamp EARNED and standing."""

    TIER = "regression"
    INVOCATION = "mvn regression (the verb whose name is the tier)"
    METHOD = "test_a_regression_run_states_regression_on_the_wire"

    def observe(self):
        self.write_reports()
        return self.tiers_on_the_wire(self.drive(self.mvn_argv("regression")))

    def test_a_regression_run_states_regression_on_the_wire(self):
        self.assertStatedOnTheWire()


class ModuleOnTheWireTest(_RustDeclarationCase, _TierOnTheWire):
    """AC2, `module` — PIN. A DECLARED cell: "Cargo describes no MODULE
    boundary", so rust's `module` is declared as a `.config/nextest.toml`
    profile and RUN through it (AC14, cycle 384). The fixture is that cycle's
    own, not a new one."""

    TIER = "module"
    INVOCATION = "rust module (a DECLARED `.config/nextest.toml` profile)"
    METHOD = "test_a_declared_nextest_profile_states_module_on_the_wire"

    def observe(self):
        extra = self.declare(self.TIER)
        return self.tiers_on_the_wire(self.drive(self.run_argv(self.TIER, extra)))

    def test_a_declared_nextest_profile_states_module_on_the_wire(self):
        self.assertStatedOnTheWire()


class BddOnTheWireTest(_BunDeclarationCase, _TierOnTheWire):
    """AC2, `bdd` — PIN, and the value this whole AC waited on. It was
    unobservable at VERIFY: "only five of the six values could be observed on
    the wire, because `bdd` is absent from every client's `funcs` map — so no
    invocation could produce `"tier": "bdd"`". A declared `package.json`
    script is what makes the sixth value producible (AC14c)."""

    TIER = "bdd"
    INVOCATION = "bun bdd (a DECLARED `package.json` script)"
    METHOD = "test_a_declared_package_json_script_states_bdd_on_the_wire"

    def observe(self):
        extra = self.declare(self.TIER)
        return self.tiers_on_the_wire(self.drive(self.run_argv(self.TIER, extra)))

    def test_a_declared_package_json_script_states_bdd_on_the_wire(self):
        self.assertStatedOnTheWire()


# ── AC16: the eight migrated verbs keep every flag ─────────────────────────


if __name__ == "__main__":
    unittest.main()
