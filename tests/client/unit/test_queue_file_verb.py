"""RED — CR-CRU-014 §S2: the `queue-file` client verb.

Spec (§S2, verbatim, docs/changes/CR-CRU-014-execution-roadmap.md):
  "`queue-file` parses the project's `docs/changes/README.md` queue table
  (CR, title, depends-on, wave columns) → POST; `--from-file` override."

Acceptance criterion pinned here (verbatim):
  "`queue-file` against this repo's `docs/changes/README.md` registers every
  row of the CR table with correct wave + dependsOn (spot-assert CR-CRU-009's
  five dependencies)."

Contract this file PINS (RED's prerogative, grounded in §S1 server code
src/v2.ts::handleQueuePost + src/store.ts::replaceQueue, already merged):
  * `queue-file` reads `<project>/docs/changes/README.md` by default, parses
    the CR queue Markdown table into `{cr, title, wave, dependsOn}` rows, and
    POSTs the WHOLE set to `/api/v2/projects/<key>/queue` — the §S1
    full-replace endpoint — in ONE request carrying an `entries` array.
  * `--from-file <path>` overrides the source file.
  * Each row's `cr` is the full id from the table link (`CR-CRU-009`); `title`
    is the Title cell; `wave` is the LEADING integer of the Wave cell (cells
    read like `4 (after 011)` / `5 (0.2.0)`); `dependsOn` is the comma list of
    the Depends-on cell normalized to full CR ids (`007` → `CR-CRU-007`), which
    is REQUIRED for the server's `unknownDependencies` join (it compares dep
    strings to the `cr` set — bare numbers would spuriously flag every dep;
    store.ts stores "the verbatim CR-id string list").
  * A malformed table row fails LOUDLY (non-zero exit, nothing POSTed) rather
    than silently mis-registering — the §S1 API is the contract, the parser is
    a convenience (CR Risk section).

RED: `queue-file` is NOT a subcommand of clients/python-crucible.py today
(confirmed by grepping the source: no `queue-file` / `cmd_queue_file` / `queue`
parser), so argparse raises `SystemExit(2)` ("invalid choice: 'queue-file'")
for every test below — a valid RED (missing-SUT-verb), never a fixture bug.

Invocation:
    python3 -m pytest tests/client/unit/test_queue_file_verb.py -q
"""

import contextlib
import importlib.util
import io
import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock
from tests.client import client_script

SCRIPT_PATH = client_script("python-crucible.py")
TOON_PATH = client_script("toon.py")


def _load_module(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run_main(module, argv):
    """Invoke module.main() with sys.argv patched → (code, stdout, stderr).
    Only SystemExit is caught; any other exception propagates so unittest
    reports it as an ERROR (still a valid RED signal)."""
    full_argv = ["python-crucible.py"] + argv
    stdout, stderr = io.StringIO(), io.StringIO()
    with mock.patch.object(sys, "argv", full_argv):
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            try:
                module.main()
                code = 0
            except SystemExit as e:
                if e.code is None:
                    code = 0
                elif isinstance(e.code, int):
                    code = e.code
                else:
                    code = 1
    return code, stdout.getvalue(), stderr.getvalue()


class _QueueFileTestBase(unittest.TestCase):
    PROJECT_KEY = "test-key-queue-file"
    ENV_KEYS = ("WORKFLOW_WAVE", "WORKFLOW_ROLE", "WORKFLOW_CYCLE_ID", "WORKFLOW_CYCLE")
    QUEUE_PATH = f"/api/v2/projects/{PROJECT_KEY}/queue"

    def setUp(self):
        self.module = _load_module(SCRIPT_PATH, "python_crucible_under_test_queuefile")
        self.toon = _load_module(TOON_PATH, "toon_under_test_for_queuefile")
        self.tmpdir = tempfile.mkdtemp(prefix="queue-file-verb-")
        with open(os.path.join(self.tmpdir, ".env"), "w") as f:
            f.write(f"CRUCIBLE_PROJECT_KEY={self.PROJECT_KEY}\n")
        self._saved_env = {k: os.environ.get(k) for k in self.ENV_KEYS}
        for k in self.ENV_KEYS:
            os.environ.pop(k, None)

    def tearDown(self):
        for k, v in self._saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        shutil.rmtree(self.tmpdir, ignore_errors=True)

    def _run_queue_file(self, extra_argv, post_return=None):
        post_return = post_return if post_return is not None else {
            "ok": True, "entries": [], "unknownDependencies": []}
        argv = ["queue-file", "--project-dir", self.tmpdir] + extra_argv
        with mock.patch.object(self.module, "_post", return_value=post_return,
                               create=True) as post_mock, \
             mock.patch.object(self.module, "_get", return_value=None,
                               create=True) as get_mock, \
             mock.patch.object(self.module, "_patch", return_value=None,
                               create=True) as patch_mock:
            code, out, err = _run_main(self.module, argv)
        return code, out, err, post_mock, get_mock, patch_mock

    def _queue_post(self, post_mock):
        for call in post_mock.call_args_list:
            args, kwargs = call
            path = args[0] if args else kwargs.get("path")
            if path == self.QUEUE_PATH:
                return call
        return None

    def _posted_entries(self, post_mock):
        call = self._queue_post(post_mock)
        self.assertIsNotNone(
            call, f"queue-file must POST to {self.QUEUE_PATH}; "
                  f"calls={post_mock.call_args_list!r}")
        payload = call[0][1]
        self.assertIn("entries", payload,
                      f"the queue POST body must carry an `entries` array; got {payload!r}")
        return payload["entries"]

    def _by_cr(self, entries):
        return {e["cr"]: e for e in entries}

    def _decode_axi(self, stdout_text):
        decoded = self.toon.decode(stdout_text)
        self.assertIn("axi", decoded,
                      f"stdout must decode to a TOON-AXI envelope; got {stdout_text!r}")
        return decoded["axi"]


class QueueFileRegistersEveryRowOfATableTest(_QueueFileTestBase):
    """Drives `queue-file --from-file <a scratch queue table>` whose cells
    carry the shapes a real queue table holds: no dependency, one, several
    (with and without spaces after the commas), and Wave cells with a
    parenthetical after the number."""

    _TABLE = (
        "# Queue\n\n"
        "| CR | Title | Type | Status | Depends on | Wave |\n"
        "|---|---|---|---|---|---|\n"
        "| [CR-CRU-701](CR-CRU-701-a.md) | Base layer | feature | MERGED | — | 3 |\n"
        "| [CR-CRU-702](CR-CRU-702-b.md) | Middle layer | feature | PENDING | 701 "
        "| 4 (after 701) |\n"
        "| [CR-CRU-703](CR-CRU-703-c.md) | Release 9.9.9: the whole stack together "
        "| feature | PENDING | 701, 702 | 5 (0.9.0) |\n"
        "| [CR-CRU-704](CR-CRU-704-d.md) | Loose end | chore | PENDING | 701,702,703 | 6 |\n"
    )

    def _run_table(self):
        source = os.path.join(self.tmpdir, "queue-table.md")
        with open(source, "w") as f:
            f.write(self._TABLE)
        return self._run_queue_file(["--from-file", source])

    def test_posts_every_row_to_the_queue_endpoint_in_one_full_replace(self):
        code, out, _err, post_mock, _g, patch_mock = self._run_table()
        self.assertEqual(code, 0, f"queue-file must succeed; stdout={out!r}")
        entries = self._posted_entries(post_mock)
        self.assertEqual(
            len([c for c in post_mock.call_args_list
                 if (c[0][0] if c[0] else None) == self.QUEUE_PATH]), 1,
            "the queue is a FULL REPLACE — exactly one POST to the queue endpoint")
        patch_mock.assert_not_called()
        self.assertEqual(
            [e["cr"] for e in entries],
            ["CR-CRU-701", "CR-CRU-702", "CR-CRU-703", "CR-CRU-704"],
            "every row of the table is registered, once")
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "queue-file")
        self.assertIs(axi.get("ok"), True)

    def test_each_depends_on_cell_becomes_its_full_cr_ids_in_order(self):
        _c, _o, _e, post_mock, _g, _p = self._run_table()
        posted = self._by_cr(self._posted_entries(post_mock))
        self.assertEqual(list(posted["CR-CRU-701"].get("dependsOn", [])), [])
        self.assertEqual(list(posted["CR-CRU-702"].get("dependsOn", [])),
                         ["CR-CRU-701"])
        self.assertEqual(list(posted["CR-CRU-703"].get("dependsOn", [])),
                         ["CR-CRU-701", "CR-CRU-702"])
        self.assertEqual(list(posted["CR-CRU-704"].get("dependsOn", [])),
                         ["CR-CRU-701", "CR-CRU-702", "CR-CRU-703"])

    def test_a_wave_cell_with_a_parenthetical_yields_its_leading_integer(self):
        _c, _o, _e, post_mock, _g, _p = self._run_table()
        posted = self._by_cr(self._posted_entries(post_mock))
        self.assertEqual(
            {cr: str(entry.get("wave")) for cr, entry in posted.items()},
            {"CR-CRU-701": "3", "CR-CRU-702": "4", "CR-CRU-703": "5",
             "CR-CRU-704": "6"})

    def test_a_title_holding_a_colon_reaches_the_board_verbatim(self):
        _c, _o, _e, post_mock, _g, _p = self._run_table()
        posted = self._by_cr(self._posted_entries(post_mock))
        self.assertEqual(posted["CR-CRU-703"].get("title"),
                         "Release 9.9.9: the whole stack together")


class QueueFileSourceSelectionTest(_QueueFileTestBase):
    """Default source path + `--from-file` override behaviour."""

    _FIXTURE = (
        "# Q\n\n"
        "| CR | Title | Type | Status | Depends on | Wave |\n"
        "|---|---|---|---|---|---|\n"
        "| [CR-CRU-501](CR-CRU-501-a.md) | Alpha | feature | PENDING | — | 5 (0.2.0) |\n"
        "| [CR-CRU-502](CR-CRU-502-b.md) | Beta | feature | PENDING | 501 | 6 |\n"
    )

    def test_defaults_to_project_docs_changes_readme(self):
        docs = os.path.join(self.tmpdir, "docs", "changes")
        os.makedirs(docs, exist_ok=True)
        with open(os.path.join(docs, "README.md"), "w") as f:
            f.write(self._FIXTURE)
        code, out, _err, post_mock, _g, _p = self._run_queue_file([])
        self.assertEqual(code, 0, f"stdout={out!r}")
        posted = self._by_cr(self._posted_entries(post_mock))
        self.assertEqual(set(posted), {"CR-CRU-501", "CR-CRU-502"})
        self.assertEqual(str(posted["CR-CRU-501"].get("wave")), "5")
        self.assertEqual(posted["CR-CRU-501"].get("title"), "Alpha")
        self.assertEqual(list(posted["CR-CRU-502"].get("dependsOn", [])),
                         ["CR-CRU-501"])

    def test_from_file_overrides_the_default_source(self):
        # a DIFFERENT (empty-table) default in place, proving --from-file wins
        docs = os.path.join(self.tmpdir, "docs", "changes")
        os.makedirs(docs, exist_ok=True)
        with open(os.path.join(docs, "README.md"), "w") as f:
            f.write("# empty\n\n| CR | Title | Type | Status | Depends on | Wave |\n"
                    "|---|---|---|---|---|---|\n")
        override = os.path.join(self.tmpdir, "custom-queue.md")
        with open(override, "w") as f:
            f.write(self._FIXTURE)
        code, _out, _err, post_mock, _g, _p = self._run_queue_file(
            ["--from-file", override])
        self.assertEqual(code, 0)
        posted = self._by_cr(self._posted_entries(post_mock))
        self.assertEqual(set(posted), {"CR-CRU-501", "CR-CRU-502"},
                         "--from-file must be parsed instead of the default README")


class QueueFileMalformedRowTest(_QueueFileTestBase):
    """A malformed table row must fail loudly, never silently mis-register."""

    _MALFORMED = (
        "# Q\n\n"
        "| CR | Title | Type | Status | Depends on | Wave |\n"
        "|---|---|---|---|---|---|\n"
        "| [CR-CRU-601](CR-CRU-601-a.md) | Good | feature | PENDING | — | 5 |\n"
        # next row is missing the Wave column entirely (5 cells, not 6)
        "| [CR-CRU-602](CR-CRU-602-b.md) | Bad | feature | PENDING | 601 |\n"
    )

    def test_malformed_row_fails_loudly_without_posting(self):
        override = os.path.join(self.tmpdir, "broken.md")
        with open(override, "w") as f:
            f.write(self._MALFORMED)
        code, out, err, post_mock, _g, _p = self._run_queue_file(
            ["--from-file", override])
        self.assertNotEqual(
            code, 0, "a malformed queue row must produce a non-zero exit")
        self.assertIsNone(
            self._queue_post(post_mock),
            "nothing may be POSTed when a row is malformed (no silent "
            "mis-registration)")
        combined = (out + err).lower()
        self.assertNotIn(
            "invalid choice", combined,
            "the failure must name the malformed row, NOT be argparse rejecting "
            "an unknown subcommand")
        self.assertIn(
            "602", combined,
            "the loud failure must identify the offending row (CR-CRU-602)")


if __name__ == "__main__":
    unittest.main()
