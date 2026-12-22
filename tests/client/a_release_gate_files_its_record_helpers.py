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
import shlex
import sys
import time
from unittest import mock

from tests.client.a_release_gate_reviews_the_release_helpers import (
    AGENT,
    MILESTONES_PATH,
    NEW_RUN_ID,
    PREVIOUS_TAG,
    PROJECT_MILESTONES_PATH,
    RELEASE,
    RUN_ID,
    VERB,
    ScriptedGateCase,
    answer,
    board_answers,
    flag_values,
    is_recover,
    redeclare_release_check,
)
from tests.client.a_release_start_is_recorded_through_the_client_helpers import (
    PROJECT_KEY,
    ScriptedBoard,
)
from tests.client.client_cadence_settings import SHORT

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


def holding_records(board, snapshots):
    """`board`, its read of the release's gate records serving `snapshots`
    (in the order filed) newest first, as the board does."""
    milestones = [{"id": 4000 + i, "projectKey": PROJECT_KEY, "agentId": AGENT,
                   "type": RELEASE_GATE_TYPE, "label": RELEASE,
                   "timestamp": 1797000000 + i, "releaseGate": snapshot}
                  for i, snapshot in reversed(list(enumerate(snapshots)))]
    board.answers[("GET", PROJECT_MILESTONES_PATH)] = (
        200, {"ok": True, "milestones": milestones, "totalCount": len(milestones)})
    return board


def record_stopping_on(*stopped):
    """The record an earlier gate filed for the run `RUN_ID`, still going,
    with the `stopped` findings that nobody has answered."""
    return {"gateRun": "0d6f4b1c2a3e4f5a8b7c9d0e1f2a3b4c", "base": BASE, "baseTag": BASE_TAG,
            "noMistakesRun": RUN_ID, "outcome": RUNNING,
            "stages": [{"stage": "intent", "status": PASSED, "durationMs": 3},
                       {"stage": "rebase", "status": PASSED, "durationMs": 41},
                       {"stage": "review", "status": RUNNING, "durationMs": 0}],
            "fixes": [], "stopped": list(stopped)}


def stopped_run(case, doc_finding):
    """A run going at its review gate when the gate comes to it: the gate has
    the one `doc_finding` fixed, then fixed again, and the run ends with the
    fix preserved. Answers the `drive_against` arguments that play it. What
    stops the gate is what an earlier gate filed for the run
    (`record_stopping_on`)."""
    parked = case.parked("review", "awaiting_approval", [doc_finding])
    return {"drive": [answer(parked),
                      answer(case.parked("review", "fix_review", [doc_finding])),
                      answer(case.ended("passed-with-override", preserved=True), ended=True,
                             preserves=True)],
            "status": parked, "active": True}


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
        self.reset_project()
        if drive is not None:
            self.script_run(drive, status=status, active=active, preserved=preserved)
        return self.drive_on(client, board)

    def drive_on(self, client, board, *argv):
        """Drive `client`'s `release-gate` with `argv` against `board`, the
        project and the double's run left as they stand."""
        self.current_board = board
        self.filed_at_verification = None
        return self.drive(client, board, *argv)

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


# --- A gate the user answers: what it hands over, and what Now is sent. ---

GATES_PATH = "/api/v2/gates"
GATE_DECISIONS_PATH = "/api/v2/gate-decisions"
_HEARTBEAT_PATH = "/api/v2/agents/heartbeat"
_UNREGISTER_PATH = "/api/v2/agents/unregister"

#: The fields a handed-over finding is listed with.
FINDING_FIELDS = ("id", "severity", "file", "action", "description")


def answering_board():
    """A scripted board answering the gate's release reads and accepting
    every post the gate makes: its records, gates, heartbeats, decisions and
    the removal of its run identity."""
    board = filing_board()
    board.answers[("POST", GATES_PATH)] = (200, {"ok": True, "eventId": 5151})
    board.answers[("POST", _HEARTBEAT_PATH)] = (200, {"ok": True, "changed": True})
    board.answers[("POST", _UNREGISTER_PATH)] = (200, {"ok": True, "changed": True})
    board.answers[("POST", GATE_DECISIONS_PATH)] = (200, {"ok": True, "decision": "dec-77"})
    return board


def listed(finding):
    """A scripted finding row as the gate lists it."""
    return dict(zip(FINDING_FIELDS, finding, strict=True))


#: The board's events read, and the read of one event under it.
EVENTS_PATH = "/api/v2/events"

#: When the first event `holding_decisions` serves was stored, in epoch ms.
_EVENTS_FROM_MS = 1797000000000


def holding_decisions(board, gates, decisions):
    """`board`, its events reads serving the gate snapshots `gates` and the
    gate decisions `decisions` (the bodies of `POST /api/v2/gates` and `POST
    /api/v2/gate-decisions`, in the order posted) as the board stores and
    serves them (`src/v2.ts`):

    - `GET /api/v2/events?...` lists each snapshot newest first as an event
      brief, `kind: "gate"`, with its `gate` (whose `run.id` names the run)
      and its `version`; a brief carries no `runId` and no decisions;
    - `GET /api/v2/events/<id>` answers that event whole: the run id the
      board lifts from `gate.run.id` as `runId`, and the decisions recorded
      for that run, in posting order, as `decisions` (the key absent when
      there are none). Each decision is the one posted, with the board's `id`,
      `projectKey`, `agentId` and `timestamp`.

    None of these snapshots is a seal, so no brief carries a
    `decisionSummary`."""
    recorded = [dict(body.get("decision") or {}, id=f"dec-{_EVENTS_FROM_MS + i}-{i + 1}",
                     projectKey=body.get("projectKey"), agentId=body.get("agentId"),
                     timestamp=_EVENTS_FROM_MS + i)
                for i, body in enumerate(decisions)]
    briefs = []
    for i, body in enumerate(gates):
        gate = body.get("gate") or {}
        run_id = (gate.get("run") or {}).get("id")
        event = {"id": f"evt-{_EVENTS_FROM_MS + i}-{i + 1}",
                 "projectKey": body.get("projectKey"), "agentId": body.get("agentId"),
                 "kind": "gate", "tier": "unit", "codec": "no-mistakes",
                 "timestamp": _EVENTS_FROM_MS + i, "gate": gate}
        if body.get("version"):
            event["version"] = body["version"]
        if isinstance(body.get("context"), dict):
            event["context"] = body["context"]
        briefs.append(dict(event, total=0, passed=0, failed=0, pending=0, duration_ms=0,
                           hasCoverage=False))
        whole = dict(event, runId=run_id) if run_id else dict(event)
        held = [d for d in recorded if run_id and d.get("runId") == run_id]
        if held:
            whole["decisions"] = held
        board.answers[("GET", f"{EVENTS_PATH}/{event['id']}")] = (
            200, {"ok": True, "event": whole})
    board.answers[("GET", EVENTS_PATH)] = (
        200, {"ok": True, "events": list(reversed(briefs)), "openRuns": []})
    return board


class HandoverCase(RecordFilingCase):
    """A `RecordFilingCase` whose run parks for the user: it scripts a run
    (`play`), drives a client's gate on it as many times as a test needs
    (`gate`), and says what a handover is, in the envelope and on the
    board."""

    client_settings = {"gate_poll_cadence_seconds": SHORT["gate_poll_cadence_seconds"],
                       "gate_poll_tick_seconds": SHORT["gate_poll_tick_seconds"]}

    def play(self, *drive, **state):
        """Put the project back on the release head and script the run
        (`script_run`)."""
        self.reset_project()
        self.script_run(list(drive), **state)

    def gate(self, client, *argv, board=None):
        """Drive `client`'s gate with `argv` on the run as it stands: its
        exit code, its envelope, and the evidence of the drive."""
        code, axi, err = self.drive_on(client, board or answering_board(), *argv)
        calls = [c["argv"] for c in self.pipeline_calls()]
        return code, axi, f"[{client}] code={code} axi={axi!r} calls={calls!r} stderr={err!r}"

    def posted(self, path):
        """Every body the current board was posted at `path`, in order."""
        return [body for method, sent, body in getattr(self.current_board, "requests", [])
                if method == "POST" and sent == path]

    def decisions(self):
        return [body.get("decision") for body in self.posted(GATE_DECISIONS_PATH)]

    def runs_started(self):
        """The `axi run` calls that start a run: a reattach gives no intent."""
        return [c["argv"] for c in self.run_calls() if flag_values(c["argv"], "--intent-file")]

    def assert_handed_over(self, client, code, axi, findings, where):
        """The envelope hands every one of `findings` over, and the gate did
        nothing past the parked run."""
        self.assertEqual(axi.get("outcome"), "awaiting", where)
        self.assertIs(axi.get("ok"), False, where)
        self.assertEqual(code, 1, where)
        self.assertEqual(self.envelope_list(client, axi, "findings"),
                         [listed(f) for f in findings], where)
        self.assertEqual(self.envelope_list(client, axi, "stopped"), [], where)
        self.assertEqual([c["argv"] for c in self.calls() if is_recover(c)], [], where)
        self.assertEqual([s.get("step") for s in axi.get("steps") or []
                          if s.get("step") in (RELEASE_CHECKS, VERIFICATION)], [], where)
        self.assertIsNone(self.filed_at_verification, where)
        self.assert_never_aborted(client)

    def assert_left_parked_on_the_board(self, findings, where):
        """Now is left the parked run with `findings`, unsealed and with its
        run identity removed, and History's last record is running."""
        gates = self.posted(GATES_PATH)
        where = f"{where} gates={gates!r} records={self.snapshots()!r}"
        self.assertNotEqual(gates, [], where)
        self.assertEqual([g for g in gates if g["gate"].get("inFlight") is not True], [], where)
        self.assertEqual(gates[-1].get("version"), RELEASE, where)
        self.assertEqual(gates[-1]["gate"].get("findings"), [listed(f) for f in findings], where)
        identity = gates[-1].get("agentId")
        self.assertNotEqual(identity, AGENT, where)
        requests = [(path, (body or {}).get("agentId"))
                    for method, path, body in getattr(self.current_board, "requests", [])
                    if method == "POST"]
        self.assertIn((_UNREGISTER_PATH, identity), requests, where)
        self.assertGreater(requests.index((_UNREGISTER_PATH, identity)),
                           max(i for i, (path, _) in enumerate(requests) if path == GATES_PATH),
                           where)
        snapshots = self.snapshots()
        self.assertNotEqual(snapshots, [], where)
        self.assertEqual(snapshots[-1].get("outcome"), RUNNING, where)
        self.assertEqual(snapshots[-1].get("stopped"), [], where)

    def assert_passed(self, client, code, axi, where):
        """The gate passed with nothing stopped, through its release checks
        and its verification, and filed so."""
        self.assertIs(axi.get("ok"), True, where)
        self.assertEqual(code, 0, where)
        self.assertEqual(self.envelope_list(client, axi, "stopped"), [], where)
        self.assertEqual([(s.get("step"), s.get("status")) for s in axi.get("steps") or []][-2:],
                         [(RELEASE_CHECKS, PASSED), (VERIFICATION, PASSED)], where)
        self.assertIsNotNone(self.filed_at_verification, where)
        self.assertEqual(self.snapshots()[-1].get("outcome"), PASSED, where)
        self.assertEqual(self.snapshots()[-1].get("stopped"), [], where)

    @staticmethod
    def offered(axi, flag):
        """The help lines offering a `release-gate` command for the release
        that carries `flag`, from the flag on."""
        lines = [str(line) for line in axi.get("help") or []]
        return [line.split(flag, 1)[1] for line in lines
                if f"{VERB} --release {RELEASE}" in line and flag in line]
