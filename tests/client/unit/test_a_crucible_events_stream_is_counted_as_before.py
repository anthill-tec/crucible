"""`stream_counts` (the shared run path) reads a `crucible-events` file
exactly as before: `test-end`s, the `run-end` total, the `run-start` total,
and the tests that ran.

PURE: the file is written to a scratch dir and read in process; nothing is
spawned. The unsplit `run_streamed` capture, which spawns a runner, is
`tests/client/fleet/integration/test_the_shared_run_path_reads_every_stack_as_before.py`.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.unit.test_a_crucible_events_stream_is_counted_as_before
"""

import os
import shutil
import tempfile
import unittest
from pathlib import Path

from tests.client.live_run_harness import load_client

AXI = load_client("_crucible_axi.py")

_EVENTS = (
    '{"event": "run-start", "total": 4}\n'
    '{"event": "test-end", "id": "a", "status": "pass"}\n'
    '{"event": "test-end", "id": "b", "status": "fail"}\n'
    '{"event": "test-end", "id": "c", "status": "skip"}\n'
    'not json at all\n'
    '{"event": "run-end", "total": 3}\n'
)


class ACrucibleEventsStreamCountsAsBeforeTest(unittest.TestCase):

    def test_stream_counts_reads_a_crucible_events_file_as_before(self):
        scratch = tempfile.mkdtemp(prefix="shared-run-counts-")
        self.addCleanup(shutil.rmtree, scratch, ignore_errors=True)
        path = os.path.join(scratch, "crucible-events.ndjson")
        Path(path).write_text(_EVENTS)
        self.assertEqual(tuple(AXI.stream_counts(path)), (3, 3, 4, 2),
                         "(test-ends, run-end total, run-start total, ran)")

    def test_stream_counts_of_a_missing_file_holds_nothing(self):
        self.assertEqual(tuple(AXI.stream_counts("/nonexistent/crucible-events.ndjson")),
                         (0, None, None, 0))


if __name__ == "__main__":
    unittest.main()
