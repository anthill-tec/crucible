"""`gate_from_axi` (`clients/_crucible_axi.py`) keeps each step's findings
count from the no-mistakes snapshot on the posted gate step.

  - An EXPLICIT zero is kept, never dropped: `steps[n]{...}` legitimately
    reports a step that found nothing, and a truthy-style guard would
    silently drop that fact.
  - An ABSENT findings column (a header that never named `findings`) carries
    no `findings` key on the posted step — never a fabricated 0.

PURE: the snapshot is decoded by the client's own TOON reader and mapped in
process; nothing is spawned and nothing reaches a board. Every client's own
`gate-run`/`gate-respond` carrying the counts to the board is
`tests/client/fleet/integration/test_the_gate_step_carries_the_no_mistakes_findings_count.py`.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.unit.test_a_gate_step_carries_its_findings_count
"""

import importlib.util
import unittest

from tests.client import client_script

AXI_MODULE_PATH = client_script("_crucible_axi.py")

INTENT = "carry the findings count onto the ladder"


def _load_module(path, name):
    """Load a client module by file path — the fleet harness idiom."""
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


_AXI = _load_module(AXI_MODULE_PATH, "axi_under_test_step_findings_unit")


class _LadderTestBase(unittest.TestCase):
    def ladder(self, snapshot, final=False):
        decoded = _AXI._decode_axi_snapshot(snapshot)
        self.assertIsInstance(
            decoded, dict,
            "harness: the fixture must decode through the client's own TOON "
            "reader before anything can be asserted about the ladder it "
            "produces; got " + repr(decoded))
        gate, nsteps = _AXI.gate_from_axi(decoded, INTENT, final=final)
        return gate, nsteps

    def step(self, gate, name):
        rows = [s for s in gate["steps"] if s["name"] == name]
        self.assertEqual(
            len(rows), 1,
            "harness: exactly one " + repr(name) + " row on the ladder; got "
            + repr(gate["steps"]))
        return rows[0]


_TWO_STEP_HEAD = (
    'run:\n'
    '  id: "run-findings-ladder-1"\n'
    '  branch: findings-count-ladder\n'
    '  status: {status}\n'
    '  head: abcd1234\n'
    '  findings: 5\n'
)

_INTERIM_SNAPSHOT = (
    _TWO_STEP_HEAD.format(status="running")
    + '  steps[3]{step,status,findings,duration_ms}:\n'
    + '    review,completed,3,500\n'
    + '    test,running,2,300\n'
    + '    lint,pending,0,0\n'
)

_SEALED_SNAPSHOT = (
    _TWO_STEP_HEAD.format(status="completed")
    + '  steps[3]{step,status,findings,duration_ms}:\n'
    + '    review,completed,3,500\n'
    + '    test,completed,2,300\n'
    + '    lint,completed,0,100\n'
    + 'outcome: passed\n'
)

# No `findings` column in the tabular header at all — the shape the TOON
# reader really produces for a header that never named the field.
_NO_FINDINGS_COLUMN_SNAPSHOT = (
    _TWO_STEP_HEAD.format(status="completed")
    + '  steps[2]{step,status,duration_ms}:\n'
    + '    review,completed,500\n'
    + '    test,completed,300\n'
    + 'outcome: passed\n'
)


class GateFromAxiCarriesStepFindingsCountTest(_LadderTestBase):
    def test_an_interim_ladder_carries_each_steps_own_findings_count(self):
        gate, nsteps = self.ladder(_INTERIM_SNAPSHOT, final=False)
        self.assertEqual(nsteps, 3)
        self.assertEqual(self.step(gate, "review").get("findings"), 3)
        self.assertEqual(self.step(gate, "test").get("findings"), 2)

    def test_a_sealed_ladder_carries_each_steps_own_findings_count(self):
        gate, nsteps = self.ladder(_SEALED_SNAPSHOT, final=True)
        self.assertEqual(nsteps, 3)
        self.assertEqual(self.step(gate, "review").get("findings"), 3)
        self.assertEqual(self.step(gate, "test").get("findings"), 2)

    def test_an_explicit_zero_findings_cell_is_kept_not_dropped(self):
        """A truthy-style guard (`if s.get("findings")`) would silently turn
        a reported zero into an absent key — the same defect class
        already removed from step statuses elsewhere in this same mapper.
        `lint` reported ZERO findings; the posted step must say so, not omit
        the field."""
        gate, _ = self.ladder(_SEALED_SNAPSHOT, final=True)
        lint = self.step(gate, "lint")
        self.assertIn(
            "findings", lint,
            "an explicit 0 is a REPORTED fact ('nothing was found at this "
            "step'), not the absence of one — got " + repr(lint))
        self.assertEqual(lint.get("findings"), 0)

    def test_a_header_with_no_findings_column_posts_no_findings_key_at_all(self):
        """Absence in, absence out — never a fabricated 0."""
        gate, nsteps = self.ladder(_NO_FINDINGS_COLUMN_SNAPSHOT, final=True)
        self.assertEqual(nsteps, 2)
        for s in gate["steps"]:
            self.assertNotIn(
                "findings", s,
                "the snapshot's tabular header named no `findings` column "
                "at all, so no count may be invented for any row; got "
                + repr(s))

    def test_the_eight_untouched_fields_of_a_ladder_step_are_unaffected(self):
        """Bound: carrying `findings` may not disturb `name`/`status`."""
        gate, _ = self.ladder(_SEALED_SNAPSHOT, final=True)
        self.assertEqual(
            [(s["name"], s["status"]) for s in gate["steps"]],
            [("review", "passed"), ("test", "passed"), ("lint", "passed")])


if __name__ == "__main__":
    unittest.main()
