"""A client's transport failure names where the board it posts to comes from.

The board a client posts to is `[client] url` in `crucible.toml`, resolved from
the project's file, then the install's -- and the FIRST file that DECLARES a
non-empty `[client] url` wins; a client with no board declared REFUSES: there
is no shipped last resort.

`TheTransportsFailureMessagesNameTheBoardConfigurationTest`
    The shared transport (`http_request` in `clients/_crucible_axi.py`) is
    driven for real: once against a port nothing listens on (a refused
    connection) and once against a listener that accepts and never answers (a
    read-phase timeout). Both failure messages name `[client] url` and the
    resolution order, name no shipped layer, and both still name the address
    they tried.
"""

import re
import socket
import unittest

from tests.client.client_fleet_envelope_census_helpers import (
    _load_module,
)
from tests.client import TEST_INSTALL_CLIENTS

CLIENTS_DIR = TEST_INSTALL_CLIENTS
AXI_MODULE_PATH = CLIENTS_DIR / "_crucible_axi.py"

#: The configuration key the board is declared under, exactly as an operator
#: writes it in `crucible.toml`.
CLIENT_URL_KEY = "[client] url"

#: The two layers of the resolution chain, in precedence order.
RESOLUTION_ORDER = ("project", "install")

#: The ways a text describes a shipped board as the chain's last resort. No
#: help and no transport message may still say any of them. (A bare
#: "shipped" is not one: bun's help rightly names its shipped reporters.)
SHIPPED_BOARD_WORDING = re.compile(
    r"last\s+resort|shipped\s+(?:one|default|declaration|address|board|value|url)",
    re.IGNORECASE)

#: A port nothing listens on without root: loopback refuses it instantly.
UNREACHABLE_BOARD = "http://127.0.0.1:1"

#: A deliberately short read bound for the timeout drive.
SHORT_TIMEOUT = 0.3


def names_layers_in_order(text):
    """True iff `text` names the project, then the install, then the shipped
    layer -- each found AFTER the one before it."""
    lowered = text.lower()
    position = -1
    for layer in RESOLUTION_ORDER:
        position = lowered.find(layer, position + 1)
        if position < 0:
            return False
    return True


def _load_axi():
    return _load_module(AXI_MODULE_PATH, "board_configuration_help_axi")


class TheTransportsFailureMessagesNameTheBoardConfigurationTest(unittest.TestCase):
    """The shared transport's connection-failure and timeout messages say
    where the address they tried came from."""

    def setUp(self):
        self.axi = _load_axi()

    def refused_connection_error(self):
        result = self.axi.http_request(UNREACHABLE_BOARD, "GET",
                                       "/api/v2/health", timeout=2)
        self.assertEqual(result.get("ok"), False,
                         f"a refused connection must be ok:false; got {result!r}")
        error = result.get("error", "")
        self.assertTrue(
            error.startswith("connection failed:"),
            f"a refused connection is reported as a connection failure; "
            f"got {error!r}")
        self.assertIn(UNREACHABLE_BOARD, error,
                      "the message must still name the address it tried")
        return error

    def timed_out_error(self):
        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.addCleanup(listener.close)
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        board = f"http://127.0.0.1:{listener.getsockname()[1]}"
        result = self.axi.http_request(board, "GET", "/api/v2/health",
                                       timeout=SHORT_TIMEOUT)
        self.assertEqual(result.get("ok"), False,
                         f"a timed-out request must be ok:false; got {result!r}")
        error = result.get("error", "")
        self.assertTrue(
            error.startswith(f"request timed out after {SHORT_TIMEOUT}s"),
            f"a board that accepts and never answers is reported as a "
            f"timeout naming its bound; got {error!r}")
        self.assertIn(board, error,
                      "the message must still name the address it tried")
        return error

    def test_a_refused_connection_message_names_the_client_url_key(self):
        error = self.refused_connection_error()
        self.assertIn(
            CLIENT_URL_KEY, error,
            f"the connection-failure message must name `{CLIENT_URL_KEY}`, "
            f"the key the address was read from; got {error!r}")

    def test_a_refused_connection_message_names_project_then_install_and_no_shipped_board(self):
        error = self.refused_connection_error()
        self.assertTrue(
            CLIENT_URL_KEY in error and names_layers_in_order(error),
            "the connection-failure message must name the key and the order "
            f"it resolves in -- project, then install; got {error!r}")
        self.assertIsNone(
            SHIPPED_BOARD_WORDING.search(error),
            f"the message may name no shipped board layer; got {error!r}")
        self.assertNotIn("shipped", error.lower(),
                         f"the chain has no shipped layer; got {error!r}")

    def test_a_timed_out_request_message_names_the_client_url_key(self):
        error = self.timed_out_error()
        self.assertIn(
            CLIENT_URL_KEY, error,
            f"the timeout message must name `{CLIENT_URL_KEY}`, the key the "
            f"address was read from; got {error!r}")

    def test_a_timed_out_request_message_names_project_then_install_and_no_shipped_board(self):
        error = self.timed_out_error()
        self.assertTrue(
            CLIENT_URL_KEY in error and names_layers_in_order(error),
            "the timeout message must name the key and the order it resolves "
            f"in -- project, then install; got {error!r}")
        self.assertNotIn("shipped", error.lower(),
                         f"the chain has no shipped layer; got {error!r}")


if __name__ == "__main__":
    unittest.main()
