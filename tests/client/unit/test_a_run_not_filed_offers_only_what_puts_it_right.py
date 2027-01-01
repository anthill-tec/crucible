"""A run the board did not file offers only what puts it right, on every
client.

The feature: a verb that files a run, whose filing was refused (4xx, the
project unknown), met a busy board, lost its answer or never reached the
board, filed nothing. Its answer names no command that follows a filed run:
not the run's read (`run <event>`, `runs`), not a next tier, not the gate,
not `cycle-done` or `cr-close`. Whether the tests themselves passed or failed
changes nothing in it. A project the board does not know is put right by one
line alone: `project-create`, filled in as the client knows it.

`auto-ingest` is the verb that files a run and starts no process, so it is
driven here through each client's real `main()` in process; its transport is
`tests/client/resend_faults.py`'s `FaultyTransport`. No socket is opened.
The same through `test`, on a real board, is in the bun integration files'
unknown-key tests.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.unit.test_a_run_not_filed_offers_only_what_puts_it_right
"""

import shutil
import tempfile
import unittest
from pathlib import Path

from tests.client import TEST_INSTALL_CLIENTS
from tests.client.command_walk import client_verbs, named_commands
from tests.client.fleet_client_table import project_dir_variable
from tests.client.project_create_harness import CLIENT_SCRIPTS
from tests.client.resend_faults import UNIT_FAULTS, FaultyTransport, answered_with
from tests.client.session_report_board import (
    AGENT,
    PROJECT_KEY,
    drive,
    help_lines,
    write_project,
)
from tests.client.stand_in_dispatcher import write_junit

#: The commands that follow a run the board filed: its read, the tiers, the
#: gate and the end of the cycle or the CR.
AFTER_A_FILED_RUN = frozenset({"run", "runs", "unit", "module", "integration", "e2e", "bdd",
                               "regression", "pre-merge-gate", "cycle-done", "cr-close"})

#: The board's refusal of a key it does not hold, its help its own routes.
UNKNOWN_PROJECT = answered_with(404, {
    "ok": False,
    "error": f"unknown project: {PROJECT_KEY}",
    "help": ["GET /api/v2/projects — list registered projects and their keys",
             "POST /api/v2/projects {name} — register a new project (key auto-generated)"],
})

#: The one line that puts an unknown project right, as the client fills it.
PROJECT_CREATE_LINE = (f"project-create --project-dir <dir> --name <name> --token <token> "
                       f"--agent {AGENT} --write-env — the project on the board, by its token")

#: The reports of a run whose tests passed, and of one whose tests failed.
OUTCOMES = {"tests that passed": [("a_test_passes", "pass")],
            "tests that failed": [("a_test_passes", "pass"), ("a_test_fails", "fail")]}


class ARunNotFiledOffersOnlyWhatPutsItRightTest(unittest.TestCase):

    def setUp(self):
        self.tmpdir = tempfile.mkdtemp(prefix="unfiled-run-")
        self.addCleanup(shutil.rmtree, self.tmpdir, True)
        write_project(self.tmpdir)
        self.reports = {name: str(write_junit(Path(self.tmpdir) / name.replace(" ", "-"),
                                              outcomes))
                        for name, outcomes in OUTCOMES.items()}

    def ingest(self, stack, outcome, fault):
        return drive(CLIENT_SCRIPTS[stack], self.tmpdir,
                     ["auto-ingest", "--agent", AGENT, "--reports", self.reports[outcome]],
                     FaultyTransport(fault), project_dir_variable=project_dir_variable(stack))

    def test_no_refusal_of_a_run_names_what_follows_a_filed_one(self):
        faults = {**{name: name for name in UNIT_FAULTS}, "an unknown project": UNKNOWN_PROJECT}
        for stack in CLIENT_SCRIPTS:
            verbs = client_verbs(stack, TEST_INSTALL_CLIENTS / CLIENT_SCRIPTS[stack])
            for outcome in OUTCOMES:
                for name, fault in faults.items():
                    with self.subTest(client=stack, outcome=outcome, fault=name):
                        run = self.ingest(stack, outcome, fault)
                        self.assertIs(run.axi.get("ok"), False, run.where())
                        self.assertEqual(run.axi.get("events"), [], run.where())
                        offered = [named.words[0] for named in
                                   named_commands(help_lines(run.axi), verbs)]
                        self.assertEqual(sorted(set(offered) & AFTER_A_FILED_RUN), [],
                                         run.where())

    def test_a_run_refused_for_an_unknown_project_offers_project_create_alone(self):
        for stack in CLIENT_SCRIPTS:
            for outcome in OUTCOMES:
                with self.subTest(client=stack, outcome=outcome):
                    run = self.ingest(stack, outcome, UNKNOWN_PROJECT)
                    self.assertEqual(help_lines(run.axi), [PROJECT_CREATE_LINE], run.where())


if __name__ == "__main__":
    unittest.main()
