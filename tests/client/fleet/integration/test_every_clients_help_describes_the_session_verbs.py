"""Every client's help lists the four session verbs, and each verb's help covers
its fields, the JSON form of its report and the schema that report follows.

- `<client> --help` names `session-start`, `session-state`, `session-spend` and
  `session-end`.
- `<client> <verb> --help` exits 0 and names every flag of the verb's report,
  `--agent`, `--session` (on the verbs that name a session), `--report` (the
  JSON form) and the session report schema's file name.

Each help is read from a real subprocess of the client in the suite's test
install; nothing here reaches a board.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_every_clients_help_describes_the_session_verbs
"""

import subprocess
import sys
import tempfile
import unittest

from tests.client import client_script
from tests.client.project_create_harness import CLIENT_SCRIPTS
from tests.client.session_verbs_harness import FIELD_FLAGS, SCHEMA_NAME, SESSION_VERBS


def _help(script_name, *argv):
    return subprocess.run(
        [sys.executable, str(client_script(script_name)), *argv, "--help"],
        cwd=tempfile.gettempdir(), capture_output=True, text=True, timeout=60,
        check=False)


class EveryClientsHelpDescribesTheSessionVerbsTest(unittest.TestCase):

    def test_every_clients_help_lists_the_four_verbs(self):
        for client, script_name in CLIENT_SCRIPTS.items():
            with self.subTest(client=client):
                result = _help(script_name)
                self.assertEqual(result.returncode, 0, result.stderr[-800:])
                for verb in SESSION_VERBS:
                    self.assertIn(verb, result.stdout, f"{client} --help lists {verb}")

    def test_each_verbs_help_covers_its_fields_the_json_form_and_the_schema(self):
        for client, script_name in CLIENT_SCRIPTS.items():
            for verb in SESSION_VERBS:
                with self.subTest(client=client, verb=verb):
                    result = _help(script_name, verb)
                    context = (f"{client} {verb} --help: exit={result.returncode} "
                               f"stdout={result.stdout[-1500:]!r} "
                               f"stderr={result.stderr[-800:]!r}")
                    self.assertEqual(result.returncode, 0, context)
                    flags = [flag for flag, _ in FIELD_FLAGS[verb]]
                    flags += ["--agent", "--report"]
                    if verb != "session-start":
                        flags.append("--session")
                    for flag in flags:
                        self.assertIn(flag, result.stdout, f"{flag} missing; {context}")
                    self.assertIn(SCHEMA_NAME, result.stdout,
                                  f"the schema is named; {context}")


if __name__ == "__main__":
    unittest.main()
