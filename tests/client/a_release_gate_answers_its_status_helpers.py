"""Plain helpers for the suites on what a release gate's record says once it
is filed: the commit each snapshot names, and the gate's read-only status.

    release-gate --release X.Y.Z --agent <id>
    release-gate --release X.Y.Z --status [--format json]

Every snapshot the gate files carries `head`, the project's `git rev-parse
HEAD` at the moment it is filed. `--status` runs nothing: it reads

    GET /api/v2/projects/<key>/milestones?type=release-gate&label=X.Y.Z

(newest first) and answers the newest run's newest snapshot: `release`,
`gateRun`, `outcome`, `head`, `stoppedAt` (the first failed stage, else the
first stopping finding's step; absent when there is none) and `filedAt` (the
milestone's timestamp), with exit 0 whatever the outcome.

The boards here are the scripted fake of `urllib.request.urlopen`
(`ScriptedBoard`), each recording a little more: the full URL of every
request, or the project's HEAD at each filing.
"""

import json
import subprocess
import urllib.parse
from unittest import mock

from tests.client.a_release_gate_reviews_the_release_helpers import (
    MILESTONES_PATH,
    RELEASE,
    RUN_ID,
    VERB,
)
from tests.client.a_release_gate_reviews_the_release_helpers import (
    PROJECT_MILESTONES_PATH as PROJECT_MILESTONES_PATH,
)
from tests.client.a_release_start_is_recorded_through_the_client_helpers import (
    PROJECT_KEY,
    ScriptedBoard,
)
from tests.client.plan_file_names_the_release_it_plans_helpers import (
    _load_module_by_path,
    _run_main,
)

#: The flag that asks the gate for its last result, and the record type.
STATUS_FLAG = "--status"
RELEASE_GATE_TYPE = "release-gate"

#: The commits the scripted records name: two runs, the second on two heads.
OLDER_RUN = "5f0c3b1e9a7d4e2c8b6a0f1d3e5c7a9b"
NEWER_RUN = "c4e1a8f27b3d4c9e8a1f0b2d6e4c8a7f"
OLDER_HEAD = "1b3d5f7091a2c4e6f8091a2b3c4d5e6f7a8b9c0d"
NEWER_FIRST_HEAD = "2c4e6081a2b3c4d5e6f708192a3b4c5d6e7f8091"
NEWER_LAST_HEAD = "3d5f7092b3c4d5e6f708192a3b4c5d6e7f8091a2"

#: A stopping finding, as the record holds it.
REVIEW_FINDING = {"id": "nameerror-nam", "step": "review", "severity": "error",
                  "file": "greet.py",
                  "description": "greet.py renames `greet` to `hello`, but the body "
                                 "still calls `greet(name)`."}

PIPELINE = ("intent", "rebase", "review", "test", "document", "lint")


def stages(*rows):
    """`(stage, status)` rows as the record's stage entries."""
    return [{"stage": stage, "status": status, "durationMs": 1200} for stage, status in rows]


def passed_through(*extra):
    """The six no-mistakes stages passed, then `extra` rows."""
    return stages(*[(stage, "passed") for stage in PIPELINE], *extra)


def snapshot(gate_run, outcome, head, stage_entries, stopped=(), fixes=()):
    """One `releaseGate` snapshot, every field filled."""
    return {"gateRun": gate_run, "base": "master", "baseTag": "0.2.0",
            "noMistakesRun": RUN_ID, "head": head, "outcome": outcome,
            "stages": list(stage_entries), "fixes": list(fixes), "stopped": list(stopped)}


def gate_milestone(event_id, timestamp, record, label=RELEASE):
    """A `release-gate` milestone as the board's milestone read serves it."""
    return {"id": event_id, "projectKey": PROJECT_KEY, "agentId": "release-gate-agent",
            "type": RELEASE_GATE_TYPE, "label": label, "timestamp": timestamp,
            "releaseGate": record}


def milestones_answer(milestones):
    """The board's answer to the milestone read."""
    return (200, {"ok": True, "milestones": list(milestones),
                  "totalCount": len(milestones)})


class UrlRecordingBoard(ScriptedBoard):
    """A `ScriptedBoard` that also keeps every request's method and full
    URL, query included."""

    def __init__(self, answers):
        super().__init__(answers)
        self.urls = []

    def __call__(self, request, *args, **kwargs):
        self.urls.append((request.get_method(), request.full_url))
        return super().__call__(request, *args, **kwargs)

    def queries(self, method, path):
        """The parsed query of every `method` request to `path`, in order."""
        found = []
        for sent, url in self.urls:
            parts = urllib.parse.urlsplit(url)
            if sent == method and parts.path == path:
                found.append(urllib.parse.parse_qs(parts.query, keep_blank_values=True))
        return found


class HeadAtFilingBoard(ScriptedBoard):
    """A `ScriptedBoard` that notes the project's `git rev-parse HEAD` at
    the moment each `release-gate` milestone is posted, before answering."""

    def __init__(self, answers, project_dir):
        super().__init__(answers)
        self.project_dir = project_dir
        self.heads = []

    def __call__(self, request, *args, **kwargs):
        path = urllib.parse.urlsplit(request.full_url).path
        body = json.loads(request.data.decode()) if request.data else None
        if (request.get_method() == "POST" and path == MILESTONES_PATH
                and isinstance(body, dict) and body.get("type") == RELEASE_GATE_TYPE):
            self.heads.append(subprocess.run(
                ["git", "rev-parse", "HEAD"], cwd=self.project_dir, check=True,
                capture_output=True, text=True).stdout.strip())
        return super().__call__(request, *args, **kwargs)


def run_status(case, client, board, *extra, release=RELEASE):
    """Drive `client`'s `release-gate --release <release> --status` in
    process against `board`, with no `--agent`, any `extra` flags after it.
    Answers `(code, stdout, stderr)`."""
    module = _load_module_by_path(
        case.clients[client], f"release_gate_status_under_test_{client.replace('-', '_')}")
    with mock.patch("urllib.request.urlopen", board):
        return _run_main(module, [VERB, "--release", release, STATUS_FLAG, *extra,
                                  "--project-dir", case.tmpdir])


def decode_status(case, client, code, out, err):
    """The TOON envelope of a status run, failing the test when stdout
    carries none."""
    decoded = case.toon.decode(out) if out.strip() else {}
    case.assertIn("axi", decoded,
                  f"[{client}] stdout must be a TOON-AXI envelope; code={code} "
                  f"stdout={out!r} stderr={err!r}")
    return decoded["axi"]


def names_the_board(axi, url):
    """Whether the envelope names the board at `url`: in its error, its
    help, or its context."""
    said = " ".join([str(axi.get("error") or ""),
                     *[str(line) for line in axi.get("help") or []]])
    context = axi.get("context") if isinstance(axi.get("context"), dict) else {}
    return url in said or context.get("board") == url
