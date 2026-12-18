"""Every client's `test`, `regression` and `pre-merge-gate` take `--log`, and
the flag reads the same on each of a client's verbs.

The three verbs that run a client's tests all keep the run's output in the
file `--log` names, on every client. Nothing here lists the clients: they are
the `*-crucible.py` scripts the client directory holds, and each is asked, by
its own `--help`, which verbs it offers and which options each verb takes.

  * each client offers `test`, `regression` and `pre-merge-gate`, and each of
    those verbs' `--help` lists `--log`;
  * the help of `--log` on `regression` and on `pre-merge-gate` is the help
    the same client gives `--log` on `test`: one flag, described once.

Every client runs as an OS subprocess from the suite's test install.

Invocation:
    .venv/bin/python clients/python-crucible.py integration \
        --start-dir tests/client/fleet/integration \
        --pattern test_every_clients_run_verbs_take_a_log.py
"""

import os
import re
import subprocess
import sys
import unittest

from tests.client import CLIENT_SOURCE_DIR, client_script
from tests.client.live_run_harness import scrubbed_env

#: The verbs that run a client's tests: the feature under test.
RUN_VERBS = ("test", "regression", "pre-merge-gate")
LOG_FLAG = "--log"
TIMEOUT = 60

#: An option entry of argparse's option list: two spaces, the option strings,
#: then (on the same line or the next ones) its help.
_ENTRY = re.compile(r"^  (-\S.*?)(?:\s{2,}(\S.*))?$")
_CONTINUATION = re.compile(r"^\s{3,}(\S.*)$")
#: The verb choices of a top-level usage: `{a,b,c}`.
_CHOICES = re.compile(r"\{([a-z0-9,-]+)\}")


def clients():
    """Every client the client directory holds, by file name."""
    return sorted(path.name for path in CLIENT_SOURCE_DIR.glob("*-crucible.py"))


def _help(client, *argv):
    env = scrubbed_env(None, COLUMNS="10000")
    result = subprocess.run([sys.executable, str(client_script(client)), *argv, "--help"],
                            cwd=os.path.dirname(str(client_script(client))), env=env,
                            capture_output=True, text=True, timeout=TIMEOUT, check=False)
    if result.returncode != 0:
        raise AssertionError(f"{client} {' '.join(argv)} --help exited "
                             f"{result.returncode}: {result.stderr[-1500:]!r}")
    return result.stdout


def offered_verbs(client):
    """The verbs `client`'s own top-level parser offers."""
    found = _CHOICES.search(_help(client))
    return set(found.group(1).split(",")) if found else set()


def options(client, verb):
    """`verb`'s options on `client`, each spelling mapped to its help text,
    read off the verb's own `--help`."""
    entries = []
    for line in _help(client, verb).splitlines():
        entry = _ENTRY.match(line)
        if entry:
            spellings = [word.split()[0] for word in entry.group(1).split(", ")]
            entries.append((spellings, [entry.group(2)] if entry.group(2) else []))
            continue
        continuation = _CONTINUATION.match(line)
        if continuation and entries:
            entries[-1][1].append(continuation.group(1))
    return {spelling: " ".join(text) for spellings, text in entries
            for spelling in spellings}


class EveryClientsRunVerbsTakeALogTest(unittest.TestCase):
    maxDiff = None

    def test_each_clients_test_regression_and_gate_take_a_log(self):
        self.assertGreater(len(clients()), 1,
                           f"the client directory {CLIENT_SOURCE_DIR} holds the "
                           f"fleet's clients")
        for client in clients():
            verbs = offered_verbs(client)
            for verb in RUN_VERBS:
                with self.subTest(client=client, verb=verb):
                    self.assertIn(verb, verbs,
                                  f"{client} offers `{verb}`; it offers {sorted(verbs)}")
                    self.assertIn(LOG_FLAG, options(client, verb),
                                  f"{client} `{verb} --help` lists {LOG_FLAG}")

    def test_each_clients_log_flag_reads_the_same_on_every_run_verb(self):
        for client in clients():
            described = options(client, RUN_VERBS[0]).get(LOG_FLAG)
            with self.subTest(client=client, verb=RUN_VERBS[0]):
                self.assertTrue(described,
                                f"{client} `{RUN_VERBS[0]}` describes {LOG_FLAG}")
            for verb in RUN_VERBS[1:]:
                with self.subTest(client=client, verb=verb):
                    self.assertEqual(
                        options(client, verb).get(LOG_FLAG), described,
                        f"{client} `{verb}` describes {LOG_FLAG} as its "
                        f"`{RUN_VERBS[0]}` does")


if __name__ == "__main__":
    unittest.main()
