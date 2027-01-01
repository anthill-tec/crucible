"""bun's `auto-ingest`, finding no report to ingest, answers in an envelope.

`auto-ingest` sends a junit report a run already produced. When the reports
directory holds none, the verb has nothing to send: it must say so on stdout
as one `ok:false` envelope, the way its python and arduino twins do, carrying
a warning that names the report it looked for and a `help[]` next step, and
exit 1 -- and it must reach no board, since there is nothing to file.

Each drive is the real `bun-crucible.py` as a subprocess, pointed at a scratch
project, an empty scratch reports directory and the census's recording board
double, which records every request it is sent.
"""

import shutil
import tempfile
import unittest
from pathlib import Path

from tests.client.client_fleet_envelope_census_helpers import (
    CLIENT_FILES,
    _build_fake_bin_dir,
    _load_toon_module,
    _make_project_dir,
    _RecordingBoardStub,
    classify_envelope,
    drive_verb,
)
from tests.client.resend_faults import beyond_the_callers_session_read

#: The report bun's `auto-ingest` reads from its reports directory.
MISSING_REPORT = "junit.xml"


def _drive_auto_ingest_with_no_report():
    """One drive of bun `auto-ingest --reports <an empty scratch dir>` against
    a recording board. Answers `(result, emits, axi, requests)`: the raw
    process, whether stdout decodes as an envelope, the decoded `axi`, and
    every request the board received."""
    board = _RecordingBoardStub()
    fake_bin_dir = _build_fake_bin_dir()
    project_dir = _make_project_dir("bun")
    reports_dir = Path(tempfile.mkdtemp(prefix="bun-auto-ingest-no-report-"))
    try:
        result = drive_verb(
            CLIENT_FILES["bun"],
            ["auto-ingest", "--agent", "no-report-probe-agent",
             "--reports", str(reports_dir), "--project-dir", str(project_dir)],
            project_dir, fake_bin_dir, board=board.base_url)
        emits, axi = classify_envelope(result.stdout, _load_toon_module())
        return result, emits, axi, list(board.requests)
    finally:
        board.close()
        shutil.rmtree(reports_dir, ignore_errors=True)
        shutil.rmtree(project_dir, ignore_errors=True)
        shutil.rmtree(fake_bin_dir, ignore_errors=True)


class BunAutoIngestWithNoReportAnswersInAnEnvelopeTest(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        (cls.result, cls.emits, cls.axi,
         cls.requests) = _drive_auto_ingest_with_no_report()

    def _envelope(self):
        self.assertTrue(
            self.emits,
            f"auto-ingest with no {MISSING_REPORT} must answer with a "
            f"decodable envelope on stdout; got exit={self.result.returncode} "
            f"stdout={self.result.stdout!r} stderr={self.result.stderr!r}")
        return self.axi or {}

    def test_stdout_is_exactly_one_failure_envelope_naming_auto_ingest(self):
        axi = self._envelope()
        heads = [line for line in self.result.stdout.splitlines()
                 if line.startswith("axi:")]
        self.assertEqual(
            len(heads), 1,
            f"stdout must carry exactly one envelope; got "
            f"{self.result.stdout!r}")
        self.assertTrue(
            self.result.stdout.lstrip().startswith("axi:"),
            f"the envelope must be the whole of stdout, with no line ahead "
            f"of it; got {self.result.stdout!r}")
        self.assertEqual(axi.get("verb"), "auto-ingest", f"{axi!r}")
        self.assertIs(
            axi.get("ok"), False,
            f"nothing was ingested, so the answer is ok:false; got {axi!r}")
        self.assertIsInstance(
            axi.get("context"), dict,
            f"the envelope carries its context block; got {axi!r}")
        self.assertTrue(axi.get("context"), f"{axi!r}")

    def test_a_warning_names_the_report_it_looked_for(self):
        axi = self._envelope()
        warnings = axi.get("warnings") or []
        naming = [w for w in warnings
                  if isinstance(w, dict) and w.get("code")
                  and MISSING_REPORT in str(w.get("detail") or "")]
        self.assertEqual(
            len(naming), 1,
            f"exactly one coded warning must name the missing "
            f"{MISSING_REPORT}; got warnings={warnings!r}")

    def test_help_offers_a_next_step(self):
        axi = self._envelope()
        help_steps = axi.get("help")
        self.assertIsInstance(help_steps, list, f"{axi!r}")
        self.assertTrue(
            help_steps,
            f"a failure envelope carries a non-empty help[]; got {axi!r}")
        blank = [step for step in help_steps or []
                 if not isinstance(step, str) or not step.strip()]
        self.assertEqual(blank, [], f"every help[] step is a non-blank "
                                    f"instruction; got {help_steps!r}")

    def test_exits_one_with_the_envelope_on_stdout(self):
        # Exit 1 holds today without the envelope too; it is asserted beside
        # the envelope so that an envelope which flips the exit to 0 -- a
        # missing report reported as success -- fails here.
        self._envelope()
        self.assertEqual(
            self.result.returncode, 1,
            f"no report to ingest is an error, exit 1; got "
            f"{self.result.returncode}, stderr={self.result.stderr!r}")

    def test_answers_without_reaching_the_board(self):
        # Asserted beside the envelope for the same reason: an envelope that
        # had to ask the board for anything, or posted an empty run, fails.
        self._envelope()
        self.assertEqual(
            beyond_the_callers_session_read(self.requests), [],
            f"with nothing to ingest, no request but the caller's session read "
            f"may reach the board; the recording board received {self.requests!r}")


if __name__ == "__main__":
    unittest.main()
