"""The eda client's `GATE_API_VERSION` is the `API_VERSION` the gate package
ships: the version the client accepts from an interpreter's `crucible_gate`
is the one the package it lays down states.

Tier: unit. Both modules are imported in-process: the eda client from the
suite's test install (`tests.client.load_client`), the package from its
source in the checkout, with its exit hook and excepthook kept out of this
process.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.unit.test_the_eda_client_speaks_the_gate_helpers_api_version
"""

import importlib.util
import sys
import unittest
from unittest import mock

from tests.client import load_client
from tests.client.gate_wheel_contract import GATE_MODULE_SOURCE


class TheEdaClientSpeaksTheGateHelpersApiVersionTest(unittest.TestCase):

    def load_gate(self):
        """The gate package, imported from its source, with nothing it
        registers outliving the test."""
        self.enterContext(mock.patch("atexit.register"))
        self.enterContext(mock.patch.dict(sys.modules))
        self.enterContext(mock.patch.object(sys, "excepthook", sys.excepthook))
        spec = importlib.util.spec_from_file_location("crucible_gate", GATE_MODULE_SOURCE)
        if spec is None or spec.loader is None:
            self.fail(f"crucible_gate cannot be loaded from {GATE_MODULE_SOURCE}")
        module = importlib.util.module_from_spec(spec)
        sys.modules["crucible_gate"] = module
        spec.loader.exec_module(module)
        return module

    def test_the_clients_gate_api_version_is_the_packages_api_version(self):
        gate = self.load_gate()
        client = load_client("eda-crucible.py")
        if not hasattr(client, "GATE_API_VERSION"):
            self.fail("the eda client states no GATE_API_VERSION: the crucible_gate "
                      "API version it accepts")
        self.assertIsInstance(client.GATE_API_VERSION, int)
        self.assertNotIsInstance(client.GATE_API_VERSION, bool)
        self.assertEqual(client.GATE_API_VERSION, gate.API_VERSION,
                         "the client accepts exactly the API version the package ships")


if __name__ == "__main__":
    unittest.main()
