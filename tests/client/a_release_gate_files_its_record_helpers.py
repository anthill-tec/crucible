"""Plain helpers for the suites on the record a `release-gate` files on the
board as it goes.

    release-gate --release X.Y.Z --agent <id>

posts `POST /api/v2/milestones` with `type: "release-gate"`, `label` the
release and `releaseGate` a FULL snapshot of the gate run:

    {gateRun, base, baseTag?, noMistakesRun?, outcome,
     stages: [{stage, status, durationMs?, detail?}],
     fixes: [{sha, subject}],
     stopped: [{id, step, severity, file, description}]}

at four moments: after each answer of the no-mistakes run it drives (a
parked gate, or the run's end), after its `release-checks` stage, as its
`verification` stage starts, and at the end. `outcome` is `running` on every
snapshot but the last, which is `passed` or `stopped`. A filing the board
refuses or cannot be reached for is a warning in the envelope; the gate's
outcome stands.

The project, the `no-mistakes` double and the client drive are
`ScriptedGateCase`'s. The board is the scripted fake of
`urllib.request.urlopen` (`ScriptedBoard`), which records every request and
answers the gate's release reads; `filing_board` scripts its answer to the
milestone post. The real board is `tests/client/real_board.py`'s.
"""

import json
import os
import shlex
import sys
import time
from unittest import mock

from tests.client.a_release_gate_reviews_the_release_helpers import (
    _STATUS_NO_RUNS,
    AGENT,
    MILESTONES_PATH,
    NEW_RUN_ID,
    PREVIOUS_TAG,
    RELEASE,
    ScriptedGateCase,
    board_answers,
    redeclare_release_check,
)
from tests.client.a_release_start_is_recorded_through_the_client_helpers import (
    PROJECT_KEY,
    ScriptedBoard,
)

#: The milestone type a gate's record is filed under.
RELEASE_GATE_TYPE = "release-gate"

#: The base the fixture's gate measures against: the production branch.
BASE = "master"
BASE_TAG = PREVIOUS_TAG

#: The record's three outcomes.
RUNNING = "running"
PASSED = "passed"
STOPPED = "stopped"

#: The record's stage names, in their order.
PIPELINE_STAGES = ("intent", "rebase", "review", "test", "document", "lint")
RELEASE_CHECKS = "release-checks"
VERIFICATION = "verification"

#: The run the double plays when no drive is scripted: its id, and the
#: `duration_ms` it gives each of its six stages (push, pr and ci skipped).
OWN_RUN_ID = NEW_RUN_ID
OWN_RUN_DURATIONS = {"intent": 3, "rebase": 39, "review": 55383, "test": 20871,
                     "document": 13392, "lint": 12}

#: The `duration_ms` a scripted run gives each step it reached.
SCRIPTED_STEP_DURATION = 1200

#: How long the gate's own two stages take in these drives, so a measured
#: duration is told from a constant: the declared check and the verification
#: stand-in each work this long.
STAGE_SECONDS = 0.25
STAGE_MS_FLOOR = int(STAGE_SECONDS * 1000)
#: The most a measured stage may say here: anything past it is not this
#: drive's stage.
STAGE_MS_CEILING = 120_000

#: The board's answer to a filing it records.
FILED = (200, {"ok": True, "eventId": 4242})
#: The board's refusals, in its own shapes: an ill-formed record, and a label
#: it holds no release for.
REFUSED_ILL_FORMED_ERROR = "releaseGate.outcome must be one of: running, passed, stopped"
REFUSED_ILL_FORMED = (400, {
    "ok": False, "error": REFUSED_ILL_FORMED_ERROR,
    "help": ["nothing was recorded: a release-gate milestone is refused whole "
             "when its releaseGate is ill-formed"]})
REFUSED_UNKNOWN_LABEL_ERROR = f"no release {RELEASE} in project {PROJECT_KEY}"
REFUSED_UNKNOWN_LABEL = (404, {
    "ok": False, "error": REFUSED_UNKNOWN_LABEL_ERROR,
    "help": ["GET /api/v2/projects/<key>/release-proposals and GET "
             "/api/v2/projects/<key>/releases list the labels a release-gate "
             "record may be filed under"]})


def filing_board(milestone=FILED):
    """A scripted board answering the gate's release reads, and the
    milestone post with `milestone` (`(status, body)`); None leaves the post
    unanswered, as an unreachable board leaves it."""
    answers = board_answers()
    if milestone is not None:
        answers[("POST", MILESTONES_PATH)] = milestone
    return ScriptedBoard(answers)


def sleeping_check():
    """A declared release check that passes after `STAGE_SECONDS`."""
    return (f"{shlex.quote(sys.executable)} -c "
            f"{shlex.quote(f'import time; time.sleep({STAGE_SECONDS})')} {{release}}")


def failing_check():
    """A declared release check that exits 3."""
    return (f"{shlex.quote(sys.executable)} -c "
            f"{shlex.quote('import sys; sys.exit(3)')} {{release}}")


def stage_rows(snapshot):
    """A snapshot's stages as `(stage, status)`, in the order filed."""
    return [(s.get("stage"), s.get("status"))
            for s in snapshot.get("stages") or [] if isinstance(s, dict)]


def stage_entry(snapshot, stage) -> dict:
    """The snapshot's entry for `stage`, or an empty dict when it lists
    none."""
    return next((s for s in snapshot.get("stages") or []
                 if isinstance(s, dict) and s.get("stage") == stage), {})


def passed_pipeline():
    """The six no-mistakes stages, each passed."""
    return [(stage, PASSED) for stage in PIPELINE_STAGES]


def gate_outcome(code, axi):
    """What a filing must never change: the gate's exit code, `ok`,
    `outcome`, its steps as `(step, status, detail)`, its fixes and its
    stopping findings."""
    return {
        "code": code,
        "ok": axi.get("ok"),
        "outcome": axi.get("outcome"),
        "steps": [(s.get("step"), s.get("status"), s.get("detail"))
                  for s in axi.get("steps") or [] if isinstance(s, dict)],
        "fixes": axi.get("fixes"),
        "stopped": axi.get("stopped"),
    }


#: How a parked gate's answer heads its one finding, listed as a table row.
_ONE_FINDING_TABLE = "findings[1]{id,severity,file,action,description}:"


def without_severity_and_description(parked, finding):
    """`parked`, a gate's answer listing the one `finding` as a table row,
    with that finding's `severity` and `description` omitted: findings that
    do not all carry the same fields are listed one object each, as
    no-mistakes lists them."""
    fid, _severity, file, action, _text = finding
    lines = parked.splitlines(keepends=True)
    at = next((i for i, line in enumerate(lines) if line.strip() == _ONE_FINDING_TABLE),
              None)
    if at is None or not lines[at + 1].strip().startswith(f"{fid},"):
        raise ValueError(f"the answer lists no {fid} row: {parked!r}")
    lines[at:at + 2] = [f"  findings[1]:\n    - id: {fid}\n      file: {file}\n"
                        f"      action: {action}\n"]
    return "".join(lines)


class RecordFilingCase(ScriptedGateCase):
    """A `ScriptedGateCase` whose drives name their board, and whose
    verification stand-in notes the snapshots the board had been sent when
    the verification started (`filed_at_verification`, None when it never
    started) and works `verification_seconds` before it passes."""

    #: How long the verification stand-in works.
    verification_seconds = 0.0

    def setUp(self):
        super().setUp()
        self.current_board = None
        self.filed_at_verification: list[dict] | None = None

    def declare_check(self, command):
        """Declare `command` as the project's `[release] check`."""
        redeclare_release_check(self.tmpdir, json.dumps(command))

    def drive_against(self, client, board, drive=None, *, status=None, active=False,
                      preserved=False):
        """Put the project back on the release head and drive `client`
        against `board`. With `drive`, the double plays those answers (from
        `status`, as `ScriptedGateCase.drive_scripted` scripts it); without,
        it plays its own passing run."""
        self.git("checkout", "-q", "-f", self.release_branch)
        self.git("reset", "-q", "--hard", self.release_head)
        if os.path.exists(self.state_path):
            os.remove(self.state_path)
        if drive is not None:
            state = {
                "status": status if status is not None
                else _STATUS_NO_RUNS.format(branch=self.release_branch),
                "current": None, "drive": drive, "index": 0, "active": active,
                "preserved": preserved, "recovered": False,
                "gate": self.gate_clone, "branch": self.release_branch,
            }
            with open(self.state_path, "w", encoding="utf-8") as fh:
                json.dump(state, fh)
        self.current_board = board
        self.filed_at_verification = None
        return self.drive(client, board)

    def verification_stand_in(self, module):
        release = module._axi().cmd_release_gate.__globals__

        def verify(*_args, **_kwargs):
            self.filed_at_verification = self.snapshots()
            if self.verification_seconds:
                time.sleep(self.verification_seconds)
            return 0, {"ok": True, "scope": "full", "suites": []}

        return mock.patch.dict(release, {"run_client_verb": verify})

    def filings(self):
        """Every `release-gate` milestone body the current board was sent,
        in order."""
        board = self.current_board
        return [body for method, path, body in getattr(board, "requests", [])
                if method == "POST" and path == MILESTONES_PATH
                and isinstance(body, dict) and body.get("type") == RELEASE_GATE_TYPE]

    def snapshots(self) -> list[dict]:
        """The `releaseGate` of every filing, in order (an empty dict for a
        filing that carries none)."""
        snapshots: list[dict] = []
        for body in self.filings():
            snapshot = body.get("releaseGate")
            snapshots.append(dict(snapshot) if isinstance(snapshot, dict) else {})
        return snapshots

    def assert_filed_under_the_release(self, client, body):
        """A filing is the gate agent's `release-gate` milestone under the
        release, carrying a whole snapshot."""
        where = f"[{client}] {body!r}"
        self.assertEqual(body.get("type"), RELEASE_GATE_TYPE, where)
        self.assertEqual(body.get("label"), RELEASE, where)
        self.assertEqual(body.get("projectKey"), PROJECT_KEY, where)
        self.assertEqual(body.get("agentId"), AGENT, where)
        snapshot = body.get("releaseGate")
        self.assertIsInstance(snapshot, dict, where)
        self.assertIsInstance(snapshot.get("gateRun"), str, where)
        self.assertNotEqual(snapshot.get("gateRun"), "", where)
        self.assertIn(snapshot.get("outcome"), (RUNNING, PASSED, STOPPED), where)
        for field in ("stages", "fixes", "stopped"):
            self.assertIsInstance(snapshot.get(field), list, f"{where} field={field}")

    def assert_measured(self, client, entry):
        """A stage the gate timed itself: a non-negative integer duration,
        at least the time the stage was made to take."""
        where = f"[{client}] {entry!r}"
        self.assertIn("durationMs", entry, where)
        duration = entry.get("durationMs")
        self.assertIsInstance(duration, int, where)
        self.assertNotIsInstance(duration, bool, where)
        self.assertGreaterEqual(duration, STAGE_MS_FLOOR, where)
        self.assertLessEqual(duration, STAGE_MS_CEILING, where)
