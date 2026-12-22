"""An installed fleet, not only the checkout, answers the four session verbs:
the shared module that carries them ships with the clients.

A sandboxed `crucible_axi.install.run_install` lays the fleet down in a scratch
target (`SandboxedInstallMixin`: `[server]` and `[unit]` stubbed, so no
service is installed and no port is probed). Each INSTALLED client then reports
a session's start, state, spend and end, as a subprocess, to a recording
double of the board that its scratch project declares. Before any drive, the
installed shared module is asked in process which board it would post to, so
no drive can reach another board.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_an_installed_fleet_answers_the_session_verbs
"""

import os
import shutil
import unittest
from pathlib import Path

from tests.client.client_fleet_envelope_census_helpers import would_resolve
from tests.client.project_create_harness import CLIENT_SCRIPTS
from tests.client.session_verbs_harness import (
    FULL_REPORTS,
    SESSION_VERBS,
    STARTED_SESSION,
    SandboxedInstallMixin,
    SessionBoard,
    body_for,
    drive,
    flags_for,
    make_session_project,
    why,
)

AGENT = "installed-fleet-agent"


class AnInstalledFleetAnswersTheSessionVerbsTest(SandboxedInstallMixin, unittest.TestCase):

    def setUp(self):
        super().setUp()
        self.board = SessionBoard()
        self.addCleanup(self.board.close)
        self.project = make_session_project(self.board.base_url)
        self.addCleanup(shutil.rmtree, self.project, True)

    def test_every_installed_client_reports_a_session_through_the_four_verbs(self):
        self.install_once()
        installed_axi = Path(self.installed_clients) / "_crucible_axi.py"
        safe, reason = would_resolve(installed_axi, self.project, self.board.base_url)
        self.assertTrue(safe, f"fixture interlock: {reason}")
        for client, script_name in CLIENT_SCRIPTS.items():
            script = Path(self.installed_clients) / script_name
            self.assertTrue(os.path.isfile(script), f"fixture: {script} was installed")
            for verb in SESSION_VERBS:
                with self.subTest(client=client, verb=verb):
                    self.board.reset()
                    report = FULL_REPORTS[verb]
                    result, axi = drive(script, verb, self.project, "--agent", AGENT,
                                        *flags_for(verb, report))
                    context = f"installed {client} {verb}: {why(result, axi)}"
                    self.assertEqual(result.returncode, 0, context)
                    self.assertIs(axi.get("ok"), True, context)
                    self.assertEqual(axi.get("session"), STARTED_SESSION, context)
                    self.assertEqual(self.board.posts(verb),
                                     [body_for(report, {"agentId": AGENT})], context)


if __name__ == "__main__":
    unittest.main()
