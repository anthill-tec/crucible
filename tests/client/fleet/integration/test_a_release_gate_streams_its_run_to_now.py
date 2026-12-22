"""A `release-gate` streams the no-mistakes run it drives to Now, on every
client.

    release-gate --release X.Y.Z --agent <id>

While its `axi run` or `axi respond` is going, the gate follows the run's
ladder through `axi status`, as `gate-run` does:

- each distinct ladder reaches `POST /api/v2/gates` as an in-flight gate
  (`gate.inFlight: true`) for the release (top-level `version`), naming the
  run as `gate.run` `{id, branch, head}`;
- every gate posts under the run identity `<caller>·gate·<run8>`, opened
  before the first snapshot and removed once the gate exits, whatever the
  exit; the caller's own registration is never removed;
- the last gate is the seal, which carries no `inFlight`, so Now clears;
- a parked gate is posted with its held step `awaiting_approval` and its
  findings as `gate.findings`, each `{id, severity, file, action,
  description}`;
- every answer the gate gives at a park is recorded as a gate decision under
  the caller, keyed by the run, as `gate-respond` records one;
- the `release-gate` milestone (History) is filed at each ladder change too,
  with the stages the run had reached.

INTEGRATION: the project is a scratch git-flow repository built by a real
local `git`; the `no-mistakes` on PATH is the recording double, holding each
`axi run` and `axi respond` while `axi status` answers the ladders the test
scripts for it; the board is the scripted fake of `urllib.request.urlopen`,
which records every request. Each client is driven in process through its
real `main()`, on the suite's short poll cadence. No fake of the poll loop
can prove it: the ladder is read from a real child process while another is
still running.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.fleet.integration.test_a_release_gate_streams_its_run_to_now
"""

import unittest

from tests.client.a_release_gate_files_its_record_helpers import (
    FILED,
    RUNNING,
    RecordFilingCase,
    passed_pipeline,
    stage_rows,
)
from tests.client.a_release_gate_reviews_the_release_helpers import (
    AGENT,
    MILESTONES_PATH,
    PROJECT_KEY,
    RELEASE,
    RUN_ID,
    answer,
    board_answers,
    ended_text,
    holding,
    pipeline_steps,
    running_status_text,
)
from tests.client.a_release_start_is_recorded_through_the_client_helpers import (
    ScriptedBoard,
)
from tests.client.client_cadence_settings import SHORT

GATES_PATH = "/api/v2/gates"
HEARTBEAT_PATH = "/api/v2/agents/heartbeat"
UNREGISTER_PATH = "/api/v2/agents/unregister"
GATE_DECISIONS_PATH = "/api/v2/gate-decisions"

#: The run identity the gate's snapshots post under: the caller, U+00B7
#: `gate`, U+00B7 and the run id's first eight characters.
RUN_IDENTITY = f"{AGENT}\u00b7gate\u00b7{RUN_ID[:8]}"

#: The ladders a run moves through while one call is going.
INTENT_RUNNING = pipeline_steps(intent="running")
REVIEW_RUNNING = pipeline_steps(intent="completed", rebase="completed", review="running")
REVIEW_FIXING = pipeline_steps(intent="completed", rebase="completed", review="fixing")
TEST_RUNNING = pipeline_steps(intent="completed", rebase="completed", review="completed",
                              test="running")
DOCUMENT_FIXING = pipeline_steps(intent="completed", rebase="completed", review="completed",
                                 test="completed", document="fixing")
REVIEW_FAILED = pipeline_steps(intent="completed", rebase="completed", review="failed")

#: The ladder of a run parked at its review gate.
PARKED_AT_REVIEW = pipeline_steps(intent="completed", rebase="completed",
                                  review="awaiting_approval")
#: The ladder of a run parked at its document gate.
PARKED_AT_DOCUMENT = pipeline_steps(intent="completed", rebase="completed", review="completed",
                                    test="completed", document="awaiting_approval")

DOC_FINDING = ("readme-stale-greet", "error", "README.md", "auto-fix",
               "README.md still says \"Call `greet(name)`\", but the function is now `hello`.")
USAGE_FINDING = ("doc-usage", "warning", "docs/usage.txt", "auto-fix",
                 "docs/usage.txt names `greet`.")


def gate_ladder(steps):
    """A scripted ladder as a posted gate lists it: each step by name, with
    `completed` posted as `passed` and every other state verbatim."""
    return [(step, "passed" if state == "completed" else state) for step, state in steps]


def posted_ladder(gate):
    return [(s.get("name"), s.get("status"))
            for s in gate.get("steps") or [] if isinstance(s, dict)]


def gate_board():
    """The scripted board: the gate's release reads, the milestone filing,
    and the gate, heartbeat, removal and decision posts, each accepted. A
    heartbeat answers that it created the identity it touched."""
    answers = board_answers()
    answers[("POST", MILESTONES_PATH)] = FILED
    answers[("POST", GATES_PATH)] = (200, {"ok": True, "eventId": 5151})
    answers[("POST", HEARTBEAT_PATH)] = (200, {"ok": True, "changed": True})
    answers[("POST", UNREGISTER_PATH)] = (200, {"ok": True, "changed": True})
    answers[("POST", GATE_DECISIONS_PATH)] = (200, {"ok": True, "decision": "dec-77"})
    return ScriptedBoard(answers)


class StreamingGateCase(RecordFilingCase):
    """A `RecordFilingCase` driving every client on the suite's short poll
    cadence against `gate_board`, with helpers over what reached it."""

    client_settings = {"gate_poll_cadence_seconds": SHORT["gate_poll_cadence_seconds"],
                       "gate_poll_tick_seconds": SHORT["gate_poll_tick_seconds"]}

    def ladder(self, steps):
        """`axi status` of the run going with `steps`."""
        return running_status_text(self.release_branch, self.release_head, steps=steps)

    def drive_streamed(self, client, drive):
        code, axi, err = self.drive_against(client, gate_board(), drive)
        return axi, f"[{client}] code={code} axi={axi!r} stderr={err!r}"

    def posts(self):
        """Every POST the board was sent, as `(path, body)`, in wire order."""
        return [(path, body) for method, path, body in getattr(self.current_board, "requests", [])
                if method == "POST"]

    def gate_posts(self):
        return [body for path, body in self.posts() if path == GATES_PATH]

    def in_flight(self):
        """The gate bodies posted in flight, in order."""
        return [body for body in self.gate_posts()
                if isinstance(body.get("gate"), dict) and body["gate"].get("inFlight") is True]

    def in_flight_ladders(self):
        return [posted_ladder(body["gate"]) for body in self.in_flight()]

    def wire_index(self, path, agent_id=None, *, last=False):
        """Where the first (or `last`) POST to `path` sits on the wire, by
        `agent_id` when given; -1 when there is none."""
        found = [i for i, (p, body) in enumerate(self.posts())
                 if p == path and (agent_id is None
                                   or (isinstance(body, dict) and body.get("agentId") == agent_id))]
        if not found:
            return -1
        return found[-1] if last else found[0]

    def assert_identity_bracket(self, where):
        """Every gate posts under the run identity, which is opened before
        the first one and removed after the last; the caller is never
        removed."""
        gates = self.gate_posts()
        self.assertNotEqual(gates, [], f"{where} no gate reached the board")
        self.assertEqual({body.get("agentId") for body in gates}, {RUN_IDENTITY}, where)
        opened = self.wire_index(HEARTBEAT_PATH, RUN_IDENTITY)
        first_gate = self.wire_index(GATES_PATH)
        last_gate = self.wire_index(GATES_PATH, last=True)
        removed = self.wire_index(UNREGISTER_PATH, RUN_IDENTITY, last=True)
        self.assertGreaterEqual(opened, 0, f"{where} the run identity was never opened")
        self.assertLess(opened, first_gate, where)
        self.assertGreaterEqual(removed, 0, f"{where} the run identity was never removed")
        self.assertGreater(removed, last_gate, where)
        callers = [body for path, body in self.posts()
                   if path == UNREGISTER_PATH and body.get("agentId") == AGENT]
        self.assertEqual(callers, [], f"{where} the caller's registration was removed")


class AGateWhoseRunPassesStreamsItsLadderTest(StreamingGateCase):
    """The run's `axi run` holds while the run goes from intent to review to
    test, then answers the run passed."""

    def drive_passing(self, client):
        axi, where = self.drive_streamed(client, [
            holding(answer(self.ended("passed"), ended=True),
                    self.ladder(INTENT_RUNNING), self.ladder(REVIEW_RUNNING),
                    self.ladder(TEST_RUNNING)),
        ])
        self.assertIs(axi.get("ok"), True, where)
        return f"{where} posts={self.posts()!r}"

    def test_each_ladder_the_run_reaches_is_posted_in_flight_once_in_order(self):
        for client in self.clients:
            with self.subTest(client=client):
                where = self.drive_passing(client)
                self.assertEqual(self.in_flight_ladders(), [
                    gate_ladder(INTENT_RUNNING), gate_ladder(REVIEW_RUNNING),
                    gate_ladder(TEST_RUNNING)], where)

    def test_every_in_flight_gate_names_the_release_and_the_run(self):
        for client in self.clients:
            with self.subTest(client=client):
                where = self.drive_passing(client)
                live = self.in_flight()
                self.assertEqual(len(live), 3, where)
                for body in live:
                    self.assertEqual(body.get("version"), RELEASE, where)
                    self.assertEqual(body.get("projectKey"), PROJECT_KEY, where)
                    self.assertEqual(body["gate"].get("run"), {
                        "id": RUN_ID, "branch": self.release_branch,
                        "head": self.release_head[:8]}, where)

    def test_every_gate_posts_under_the_run_identity_opened_first_and_removed_last(self):
        for client in self.clients:
            with self.subTest(client=client):
                where = self.drive_passing(client)
                self.assert_identity_bracket(where)

    def test_the_last_gate_seals_the_run_for_the_release(self):
        for client in self.clients:
            with self.subTest(client=client):
                where = self.drive_passing(client)
                gates = self.gate_posts()
                self.assertEqual(len(gates), 4, where)
                seal = gates[-1]
                self.assertNotIn("inFlight", seal.get("gate") or {}, where)
                self.assertEqual(seal.get("version"), RELEASE, where)
                self.assertEqual((seal.get("gate") or {}).get("run", {}).get("id"), RUN_ID,
                                 where)

    def test_history_files_the_stages_reached_at_each_ladder_change(self):
        for client in self.clients:
            with self.subTest(client=client):
                where = self.drive_passing(client)
                snapshots = self.snapshots()
                where = f"{where} snapshots={snapshots!r}"
                self.assertGreaterEqual(len(snapshots), 4, where)
                self.assertEqual([stage_rows(s) for s in snapshots[:4]], [
                    [("intent", RUNNING)],
                    [("intent", "passed"), ("rebase", "passed"), ("review", RUNNING)],
                    [("intent", "passed"), ("rebase", "passed"), ("review", "passed"),
                     ("test", RUNNING)],
                    passed_pipeline(),
                ], where)
                self.assertEqual([s.get("outcome") for s in snapshots[:4]], [RUNNING] * 4,
                                 where)
                self.assertEqual({s.get("noMistakesRun") for s in snapshots[:3]}, {RUN_ID},
                                 where)
                self.assertEqual(len({s.get("gateRun") for s in snapshots}), 1, where)


class AGateThatAnswersAParkedRunStreamsEachAnswerTest(StreamingGateCase):
    """The run parks at review with a doc finding, which the gate has fixed;
    the respond holds while review is fixing and test runs, and parks at
    document with another doc finding, which the gate has fixed too; that
    respond holds while document is fixing, then answers the run passed with
    the fix preserved."""

    def drive_parked(self, client):
        _axi, where = self.drive_streamed(client, [
            holding(answer(self.parked("review", "awaiting_approval", [DOC_FINDING])),
                    self.ladder(INTENT_RUNNING), self.ladder(REVIEW_RUNNING)),
            holding(answer(self.parked("document", "awaiting_approval", [USAGE_FINDING])),
                    self.ladder(REVIEW_FIXING), self.ladder(TEST_RUNNING)),
            holding(answer(self.ended("passed", preserved=True), ended=True, preserves=True),
                    self.ladder(DOCUMENT_FIXING)),
        ])
        return f"{where} posts={self.posts()!r}"

    def test_the_parked_gate_is_posted_with_its_held_step_and_its_findings(self):
        doc = dict(zip(("id", "severity", "file", "action", "description"), DOC_FINDING,
                       strict=True))
        for client in self.clients:
            with self.subTest(client=client):
                where = self.drive_parked(client)
                live = self.in_flight()
                parked = [i for i, body in enumerate(live)
                          if posted_ladder(body["gate"]) == gate_ladder(PARKED_AT_REVIEW)]
                fixing = [i for i, body in enumerate(live)
                          if posted_ladder(body["gate"]) == gate_ladder(REVIEW_FIXING)]
                self.assertNotEqual(parked, [], f"{where} no parked gate was posted")
                self.assertEqual(len(fixing), 1, where)
                first_park = [live[i] for i in parked if i < fixing[0]]
                self.assertTrue(1 <= len(first_park) <= 2, where)
                for body in first_park:
                    self.assertEqual(body.get("version"), RELEASE, where)
                    self.assertEqual(body["gate"].get("findings"), [doc], where)

    def test_the_ladders_read_while_each_respond_is_going_are_posted_in_flight(self):
        for client in self.clients:
            with self.subTest(client=client):
                where = self.drive_parked(client)
                ladders = self.in_flight_ladders()
                firsts = []
                for ladder in ladders:
                    if ladder not in firsts:
                        firsts.append(ladder)
                self.assertEqual(firsts, [
                    gate_ladder(INTENT_RUNNING), gate_ladder(REVIEW_RUNNING),
                    gate_ladder(PARKED_AT_REVIEW), gate_ladder(REVIEW_FIXING),
                    gate_ladder(TEST_RUNNING), gate_ladder(PARKED_AT_DOCUMENT),
                    gate_ladder(DOCUMENT_FIXING)], where)
                for streamed in (INTENT_RUNNING, REVIEW_RUNNING, REVIEW_FIXING, TEST_RUNNING,
                                 DOCUMENT_FIXING):
                    self.assertEqual(ladders.count(gate_ladder(streamed)), 1, where)

    def test_every_answer_the_gate_gives_is_recorded_as_a_decision_under_the_caller(self):
        for client in self.clients:
            with self.subTest(client=client):
                where = self.drive_parked(client)
                decisions = [body for path, body in self.posts()
                             if path == GATE_DECISIONS_PATH]
                self.assertEqual([(d.get("projectKey"), d.get("agentId")) for d in decisions],
                                 [(PROJECT_KEY, AGENT)] * 2, where)
                self.assertEqual([d.get("decision") for d in decisions], [
                    {"action": "fix", "step": "review", "findings": [DOC_FINDING[0]],
                     "runId": RUN_ID},
                    {"action": "fix", "step": "document", "findings": [USAGE_FINDING[0]],
                     "runId": RUN_ID},
                ], where)

    def test_the_seal_follows_the_last_answer_and_the_identity_is_removed(self):
        for client in self.clients:
            with self.subTest(client=client):
                where = self.drive_parked(client)
                gates = self.gate_posts()
                self.assertNotEqual(gates, [], where)
                self.assertNotIn("inFlight", gates[-1].get("gate") or {}, where)
                self.assertEqual(gates[-1].get("version"), RELEASE, where)
                self.assertEqual([b for b in gates[:-1] if "inFlight" not in b.get("gate", {})],
                                 [], f"{where} only the last gate seals the run")
                self.assert_identity_bracket(where)


class AGateWhoseRunFailsStillClosesItsStreamTest(StreamingGateCase):
    """The run's `axi run` holds while intent and review run, then answers
    the run failed at review: the gate stops, and Now still clears."""

    def drive_failing(self, client):
        failed = ended_text(self.release_branch, self.release_head, "failed",
                            steps=REVIEW_FAILED)
        axi, where = self.drive_streamed(client, [
            holding(answer(failed, ended=True),
                    self.ladder(INTENT_RUNNING), self.ladder(REVIEW_RUNNING)),
        ])
        self.assertIs(axi.get("ok"), False, where)
        return f"{where} posts={self.posts()!r}"

    def test_the_failed_run_is_streamed_sealed_and_its_identity_removed(self):
        for client in self.clients:
            with self.subTest(client=client):
                where = self.drive_failing(client)
                self.assertEqual(self.in_flight_ladders(), [
                    gate_ladder(INTENT_RUNNING), gate_ladder(REVIEW_RUNNING)], where)
                gates = self.gate_posts()
                self.assertEqual(len(gates), 3, where)
                self.assertNotIn("inFlight", gates[-1].get("gate") or {}, where)
                self.assert_identity_bracket(where)


if __name__ == "__main__":
    unittest.main()
