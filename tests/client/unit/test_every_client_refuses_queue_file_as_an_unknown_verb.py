"""`queue-file` is not a verb on any client: the board holds the workflow's
state, so no client parses a markdown queue table into it.

Every client is driven in process — its real `main()` with `sys.argv`
patched — so the verb surface measured is the one each client really builds.
A call to `queue-file` is a usage refusal: one `ok:false` envelope naming it
as an unknown verb, exit 2. The client's `--help` does not list it, and no
verb's help names `docs/changes/README.md` as where the queue lives.

Nothing here reaches a board: `urllib.request.urlopen` refuses every call and
each test asserts it was never called. The `queue-file` drive names an absent
`--from-file` in a scratch project, so even a client that still offered the
verb would read nothing and post nothing.
"""

import contextlib
import io
import os
import re
import shutil
import sys
import tempfile
import unittest
import urllib.error
from unittest import mock

from tests.client.client_fleet_envelope_census_helpers import (
    CLIENT_FILES,
    _load_module,
    _load_toon_module,
    classify_envelope,
    enumerate_verbs,
)

RETIRED_VERB = "queue-file"
README_QUEUE = "docs/changes/README.md"

#: The board verbs that declare what the retired verb used to bulk-load.
BOARD_VERBS = ("cr-depends", "wave-sequence")

_NO_BOARD = urllib.error.URLError(ConnectionRefusedError(111, "Connection refused"))


def _run_main(module, script_name, argv):
    """`module.main()` with `sys.argv` patched and the environment restored.
    Answers `(code, stdout, stderr)`; only SystemExit is caught."""
    stdout, stderr = io.StringIO(), io.StringIO()
    with mock.patch.object(sys, "argv", [script_name] + argv), \
            mock.patch.dict(os.environ), \
            contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
        try:
            module.main()
            code = 0
        except SystemExit as e:
            code = e.code if isinstance(e.code, int) else (0 if e.code is None else 1)
    return code, stdout.getvalue(), stderr.getvalue()


def _listed_verbs(help_text):
    """The verbs the top-level `--help` lists: the `{a,b,c}` choice group of
    its usage line."""
    match = re.search(r"\{([a-z0-9,-]+)\}", help_text)
    return set(match.group(1).split(",")) if match else set()


class EveryClientRefusesQueueFileAsAnUnknownVerbTest(unittest.TestCase):

    def setUp(self):
        self.project_dir = tempfile.mkdtemp(prefix="retired-queue-file-")
        self.addCleanup(shutil.rmtree, self.project_dir, True)
        self.toon = _load_toon_module()
        urlopen = mock.patch("urllib.request.urlopen", side_effect=_NO_BOARD)
        self.urlopen = urlopen.start()
        self.addCleanup(urlopen.stop)

    def _clients(self):
        self.assertGreater(len(CLIENT_FILES), 0,
                           "no client script was discovered; nothing measured")
        return CLIENT_FILES.items()

    def test_queue_file_is_a_usage_refusal_naming_it_as_an_unknown_verb_on_every_client(self):
        absent = os.path.join(self.project_dir, "absent-queue.md")
        for client_key, script_path in self._clients():
            with self.subTest(client=client_key):
                module = _load_module(script_path, f"retired_queue_file_{client_key}")
                code, out, err = _run_main(
                    module, script_path.name,
                    [RETIRED_VERB, "--project-dir", self.project_dir,
                     "--from-file", absent])
                self.assertNotIn(
                    "could not read queue file", out + err,
                    f"{client_key}: `{RETIRED_VERB}` must not run at all — it "
                    f"tried to read a queue file; stdout={out!r} stderr={err!r}")
                self.assertEqual(
                    code, 2,
                    f"{client_key}: an unknown verb is a usage refusal (exit 2); "
                    f"got exit {code}; stdout={out!r} stderr={err!r}")
                emits, axi = classify_envelope(out, self.toon)
                self.assertTrue(
                    emits, f"{client_key}: a refused verb answers with one "
                           f"envelope on stdout; stdout={out!r} stderr={err!r}")
                assert axi is not None
                self.assertEqual(axi.get("verb"), RETIRED_VERB)
                self.assertIs(axi.get("ok"), False, f"{client_key}: {axi!r}")
                self.assertIn(
                    f"invalid choice: '{RETIRED_VERB}'", str(axi.get("error", "")),
                    f"{client_key}: the refusal names `{RETIRED_VERB}` as a verb "
                    f"the client does not offer; got {axi!r}")
        self.urlopen.assert_not_called()

    def test_the_top_level_help_does_not_list_queue_file_but_lists_the_board_verbs(self):
        for client_key, script_path in self._clients():
            with self.subTest(client=client_key):
                module = _load_module(script_path, f"retired_queue_file_help_{client_key}")
                code, out, err = _run_main(module, script_path.name, ["--help"])
                self.assertEqual(code, 0, f"{client_key}: stderr={err!r}")
                listed = _listed_verbs(out)
                for verb in BOARD_VERBS:
                    self.assertIn(
                        verb, listed,
                        f"{client_key}: `--help` lists the board verb `{verb}`; "
                        f"listed={sorted(listed)!r}")
                self.assertNotIn(
                    RETIRED_VERB, listed,
                    f"{client_key}: `--help` must not list `{RETIRED_VERB}`; "
                    f"listed={sorted(listed)!r}")
                self.assertNotIn(
                    README_QUEUE, out,
                    f"{client_key}: `--help` must not name {README_QUEUE}")
        self.urlopen.assert_not_called()

    def test_no_verb_on_any_client_names_the_changes_readme_in_its_help(self):
        for client_key, script_path in self._clients():
            with self.subTest(client=client_key):
                verbs = enumerate_verbs(client_key, script_path)
                self.assertFalse(
                    RETIRED_VERB in verbs,
                    f"{client_key}: the parser still registers `{RETIRED_VERB}`")
                for verb in BOARD_VERBS:
                    self.assertIn(verb, verbs, f"{client_key}: `{verb}` is a verb")
                naming = sorted(verb for verb, parser in verbs.items()
                                if README_QUEUE in parser.format_help())
                self.assertEqual(
                    naming, [],
                    f"{client_key}: no verb's help names {README_QUEUE}; "
                    f"these do: {naming!r}")
        self.urlopen.assert_not_called()


if __name__ == "__main__":
    unittest.main()
