"""A verb that resolved a NON-DEFAULT board says so in its envelope.

NAMED when the resolved board is not the machine's own -- the install's
declared `url` -- as `context.board`, beside `projectKey`. ABSENT when it IS
that board: `axi_context` omits absent keys rather than emitting empty ones,
so the signal is emitted only as the exception.

"Not the machine's own" is decided against the install's declared `url`, never
against a shipped address. So the class loads the shared module from a scratch
fleet whose install file it writes itself, rather than from the checkout, whose
install file is an operator's own and may name any board.

UNIT: `axi_context()` called in process over files in a scratch fleet; no
socket is bound and no request made. The same property through every client's
real subprocess is
`tests/client/fleet/integration/test_the_envelope_names_the_board_it_posted_to.py`.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.unit.test_the_envelope_names_a_board_that_is_not_the_installs
"""

import os
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tests.client.a_clients_board_is_its_projects_configuration_helpers import (
    AXI_MODULE_PATH,
    CONFIG_NAME,
    UNREACHABLE_BOARD,
    _scratch_fleet,
)
from tests.client.client_fleet_envelope_census_helpers import (
    _load_module,
    declare_board,
)

#: In-process addresses only: building a context makes no request.
INSTALL_BOARD = "http://127.0.0.1:47201"
SHIPPED_STAND_IN = "http://127.0.0.1:47202"

#: The envelope key this criterion is about.
BOARD_KEY = "board"


def _blank_workflow_env():
    """`axi_context` reads WORKFLOW_WAVE and WORKFLOW_ROLE. The orchestrator's
    own session exports both, so a context asserted without blanking them would
    pass or fail by whoever launched the suite."""
    return mock.patch.dict(os.environ, {"WORKFLOW_WAVE": "", "WORKFLOW_ROLE": ""})


class TheContextNamesANonDefaultBoardTest(unittest.TestCase):
    """UNIT -- the shared builder, in process, over no socket.

    `axi_context` is the ONE place the fleet's envelope context is built
    (clients/_crucible_axi.py), and each client reaches it through a thin
    delegator, so a property proven here is a property of all five.
    """

    def setUp(self):
        # A scratch fleet whose install file this class writes: the comparison
        # under test is with the install's declared `url`, the machine's own
        # board. Its shipped data declares a stand-in, so a comparison still
        # made with the shipped data would be caught. The checkout's own
        # install file is operator state and is not what this class is about.
        self.fleet_root = Path(tempfile.mkdtemp(prefix="envelope-board-fleet-"))
        _scripts, shipped_config, install_config = _scratch_fleet(self.fleet_root)
        self.assertFalse(Path(install_config).exists(),
                         "fixture precondition: the scratch install has no file")
        declare_board(shipped_config, SHIPPED_STAND_IN)
        self.install_config = Path(install_config)
        declare_board(self.install_config, INSTALL_BOARD)
        self.axi = _load_module(Path(shipped_config).parent / AXI_MODULE_PATH.name,
                                "envelope_board_unit")
        self.project_dir = Path(tempfile.mkdtemp(prefix="envelope-board-"))
        self.config = self.project_dir / CONFIG_NAME

    def tearDown(self):
        self.axi.bind_project_dir(None)
        shutil.rmtree(self.project_dir, ignore_errors=True)
        shutil.rmtree(self.fleet_root, ignore_errors=True)

    def _context(self, declared):
        declare_board(self.config, declared)
        self.axi.bind_project_dir(str(self.project_dir))
        self.assertEqual(
            self.axi.resolve_base_url(), declared,
            "fixture precondition: the resolver must answer the board this "
            "test declared, or the context under test is about a different "
            "board than the one asserted")
        with _blank_workflow_env():
            return self.axi.axi_context("probe-project-key", agent_id="probe-agent")

    def test_a_board_that_is_not_the_installs_is_named_in_the_context(self):
        # Unreachable on purpose: building a context makes no request, so a
        # board that could not answer one proves the naming is resolution and
        # not an echo of something a server said.
        self.assertNotEqual(UNREACHABLE_BOARD, INSTALL_BOARD)
        context = self._context(UNREACHABLE_BOARD)

        self.assertIn(
            BOARD_KEY, context,
            f"the context names no board: {context!r}. A verb resolving a "
            f"board other than the install's declared one ({INSTALL_BOARD}) "
            f"must say which one, or a run that landed somewhere unexpected "
            f"is legible only on the board that recorded it")
        self.assertEqual(UNREACHABLE_BOARD, context[BOARD_KEY])
        # Beside `projectKey`, not instead of it -- the context's existing
        # contents are untouched by the addition.
        self.assertEqual("probe-project-key", context["projectKey"])
        self.assertEqual("probe-agent", context["agentId"])

    def test_the_installs_own_board_is_omitted_rather_than_named(self):
        context = self._context(INSTALL_BOARD)

        self.assertNotIn(
            BOARD_KEY, context,
            f"the context names {context.get(BOARD_KEY)!r}, which IS the "
            f"install's declared board, the machine's own. A key emitted on "
            f"every exit carries no signal: the whole value of naming the "
            f"target is that an unexpected one stands out, so the machine's "
            f"own is omitted the way every other absent key in this context is")
        self.assertEqual("probe-project-key", context["projectKey"])

    def test_the_shipped_datas_board_is_named_when_the_install_declares_none(self):
        """With no install `url` there is no machine's own board, so a
        project-declared board is always named -- even the value the
        distribution's data file declares. Fails today: the comparison falls
        back to the shipped declaration and omits it."""
        self.install_config.unlink()
        context = self._context(SHIPPED_STAND_IN)

        self.assertEqual(
            SHIPPED_STAND_IN, context.get(BOARD_KEY),
            f"the install declares no board, so the project's is named; got "
            f"{context!r}")

    def test_the_named_board_follows_the_project_the_verb_was_given(self):
        # Point of use, never bound at import: a second project in one process
        # gets its own answer. This is the property the deleted module
        # constants could not have, and the envelope must inherit it or it
        # would name the first project's board for the second project's run.
        first = self._context(UNREACHABLE_BOARD)
        self.assertEqual(UNREACHABLE_BOARD, first.get(BOARD_KEY))

        second_dir = Path(tempfile.mkdtemp(prefix="envelope-board-second-"))
        try:
            other = "http://127.0.0.1:2"
            declare_board(second_dir / CONFIG_NAME, other)
            self.axi.bind_project_dir(str(second_dir))
            with _blank_workflow_env():
                context = self.axi.axi_context("probe-project-key")
            self.assertEqual(other, context[BOARD_KEY])
        finally:
            shutil.rmtree(second_dir, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
