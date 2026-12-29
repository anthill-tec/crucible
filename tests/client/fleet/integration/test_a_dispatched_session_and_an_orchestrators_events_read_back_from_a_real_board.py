"""A dispatcher starts an agent's session naming itself, records its own events,
one on the session's cycle and one on a CR alone, and ends the session, each
step through a different client; a real board reads all of it back.

The feature: who dispatched a session, and an orchestrator's own events, are
recorded through the clients. No fake can prove it: that the body the clients
send is the one the board's routes take, and that the reads answer each value
back unchanged (a cycle's event reading its cycle's CR), is the board's own
parsing and storage, which a scripted board would only answer as the test
told it to.

- A session started with its dispatcher reads it back; one started without
  reads none.
- An event of any reporter-named type reads back with its type, text,
  reporter and time unchanged, by the project's read and by its cycle and CR
  filters.
- What the board refuses of an event (an unknown cycle, a CR that is not the
  cycle's) reaches the envelope with the board's own error and help.
- What the client accepts of a dispatcher or an event the board accepts, and
  what the board refuses the client refuses before sending.

The board is `tests/client/real_board.py`'s (`bun run src/server.ts` over a
temp store on a free port), booted once for the module; each client runs as a
subprocess from a scratch copy of the fleet that declares that board.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_a_dispatched_session_and_an_orchestrators_events_read_back_from_a_real_board
"""

import json
import shutil
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request

from tests.client.orchestrator_event_harness import EVENT_ROUTE, EVENT_VERB, event_argv
from tests.client.project_create_harness import ScratchFleet
from tests.client.real_board import RealBoard
from tests.client.session_verbs_harness import (
    REFUSED_EXIT,
    USAGE_EXIT,
    drive,
    make_session_project,
    scratch_dir,
    why,
)

CR = "INTERACT-E2E"
SOLO_CR = "INTERACT-SOLO"
ORCHESTRATOR = "interactions-e2e-orchestrator"
DISPATCHER = "Mainline – Crucible"


def _request(base, method, path, payload=None):
    data = None if payload is None else json.dumps(payload).encode()
    request = urllib.request.Request(  # noqa: S310 -- a loopback scratch board
        base + path, data=data, method=method,
        headers={"content-type": "application/json", "accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=20) as response:  # noqa: S310
            return response.status, json.loads(response.read().decode())
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read().decode())


class ADispatchedSessionAndItsEventsReadBackTest(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        bun = shutil.which("bun")
        if bun is None:
            raise RuntimeError("bun is required to boot the real board")
        cls.board = RealBoard(bun, "interactions-e2e")
        try:
            cls.fleet = ScratchFleet(cls.board.base)
            cls.cycle_id = cls._active_cycle()
        except BaseException:
            if hasattr(cls, "fleet"):
                cls.fleet.close()
            cls.board.close()
            raise

    @classmethod
    def tearDownClass(cls):
        cls.fleet.close()
        cls.board.close()

    @classmethod
    def _active_cycle(cls):
        """A plan for `CR` filed by a registered orchestrator, its one cycle
        made active; answers the cycle id."""
        key, base = cls.board.key, cls.board.base
        status, registered = _request(base, "POST", "/api/v2/agents/register", {
            "projectKey": key, "agentId": ORCHESTRATOR, "role": "ORCHESTRATOR"})
        if not registered.get("ok"):
            raise RuntimeError(f"fixture: orchestrator register refused {status} {registered!r}")
        status, filed = _request(base, "POST", f"/api/v2/projects/{key}/plans", {
            "agentId": ORCHESTRATOR, "cr": CR, "cycles": [{"label": "solo"}]})
        if not filed.get("ok"):
            raise RuntimeError(f"fixture: plan file refused {status} {filed!r}")
        cycle_id = filed["cycles"][0]["id"]
        status, moved = _request(
            base, "PATCH", f"/api/v2/projects/{key}/plans/{filed['planId']}/cycles/{cycle_id}",
            {"agentId": ORCHESTRATOR, "status": "active"})
        if not moved.get("ok"):
            raise RuntimeError(f"fixture: cycle activation refused {status} {moved!r}")
        return cycle_id

    def setUp(self):
        self.root = make_session_project(self.board.base, self.board.key)
        self.addCleanup(shutil.rmtree, self.root, True)
        self.scratch = scratch_dir(self)

    def run_client(self, client, verb, *argv):
        return drive(self.fleet.script(client), verb, self.root, *argv)

    def accepted(self, client, verb, result, axi):
        context = f"{client} {verb}: {why(result, axi)}"
        self.assertEqual(result.returncode, 0, context)
        self.assertEqual(axi.get("verb"), verb, context)
        self.assertIs(axi.get("ok"), True, context)
        return context

    def read_session(self, session_id):
        status, read = _request(self.board.base, "GET",
                                f"/api/v2/projects/{self.board.key}/sessions/{session_id}")
        self.assertEqual(status, 200, f"the session read: {read!r}")
        return read["session"]

    def read_events(self, reporter, **query):
        """The project's events this test's reporter recorded, newest first,
        under `query`'s filters."""
        suffix = f"?{urllib.parse.urlencode(query)}" if query else ""
        status, read = _request(
            self.board.base, "GET",
            f"/api/v2/projects/{self.board.key}/orchestrator-events{suffix}")
        self.assertEqual(status, 200, f"the events read: {read!r}")
        return [event for event in read.get("events") or []
                if event.get("reporter") == reporter]

    def test_a_dispatched_session_its_events_and_its_end_read_back_through_several_clients(self):
        now = int(time.time() * 1000)
        on_cycle_at, on_cr_at = now - 120_000, now - 60_000

        result, axi = self.run_client("python", "session-start",
                                      "--agent", "interact-red", "--role", "RED",
                                      "--cycle", str(self.cycle_id),
                                      "--dispatched-by", DISPATCHER)
        self.accepted("python", "session-start", result, axi)
        dispatched = axi.get("session")

        result, axi = self.run_client("bun", "session-start",
                                      "--agent", "interact-green", "--role", "GREEN")
        self.accepted("bun", "session-start", result, axi)
        undispatched = axi.get("session")

        on_cycle = {"type": "Ruling Asked", "text": "may GREEN widen the schema? – “yes” ✓",
                    "cycleId": self.cycle_id, "at": on_cycle_at}
        result, axi = self.run_client("rust", EVENT_VERB, *event_argv(DISPATCHER, **on_cycle))
        context = self.accepted("rust", EVENT_VERB, result, axi)
        on_cycle_id = axi.get("id")
        self.assertIs(type(on_cycle_id), int, context)

        on_cr = {"type": "gap analysis finished", "text": "no drift found",
                 "cr": SOLO_CR, "at": on_cr_at}
        result, axi = self.run_client("go", EVENT_VERB, *event_argv(DISPATCHER, **on_cr))
        context = self.accepted("go", EVENT_VERB, result, axi)
        on_cr_id = axi.get("id")
        self.assertIs(type(on_cr_id), int, context)

        result, axi = self.run_client("mvn", "session-end", "--agent", "interact-red",
                                      "--end-state", "done", "--verdict", "PASS")
        self.accepted("mvn", "session-end", result, axi)

        session = self.read_session(dispatched)
        self.assertEqual(
            {k: session.get(k) for k in ("dispatchedBy", "agentId", "endState", "status")},
            {"dispatchedBy": DISPATCHER, "agentId": "interact-red",
             "endState": "done", "status": "ended"}, f"the dispatched session {session!r}")
        bare = self.read_session(undispatched)
        self.assertNotIn("dispatchedBy", bare, f"a start without one reads none: {bare!r}")

        recorded_on_cycle = {"id": on_cycle_id, "type": on_cycle["type"],
                             "reporter": DISPATCHER, "text": on_cycle["text"],
                             "at": on_cycle_at, "cycleId": self.cycle_id, "cr": CR}
        recorded_on_cr = {"id": on_cr_id, "type": on_cr["type"], "reporter": DISPATCHER,
                          "text": on_cr["text"], "at": on_cr_at, "cr": SOLO_CR}
        self.assertEqual(self.read_events(DISPATCHER), [recorded_on_cr, recorded_on_cycle])
        self.assertEqual(self.read_events(DISPATCHER, cycleId=self.cycle_id),
                         [recorded_on_cycle])
        self.assertEqual(self.read_events(DISPATCHER, cr=SOLO_CR), [recorded_on_cr])

    def test_the_boards_refusal_of_an_event_reaches_the_envelope_with_its_error_and_help(self):
        cases = (
            ("eda", {"cycleId": 987654}, 400),
            ("arduino", {"cycleId": self.cycle_id, "cr": "NOT-THE-CYCLES"}, 409),
        )
        for client, extra, status in cases:
            with self.subTest(client=client, extra=extra):
                event = {"type": "routing change", "text": "refused", **extra}
                answered, refused = _request(self.board.base, "POST", EVENT_ROUTE, {
                    "projectKey": self.board.key, "reporter": "refused-reporter", **event})
                self.assertEqual(answered, status, f"fixture: the board's own answer {refused!r}")
                result, axi = self.run_client(client, EVENT_VERB,
                                              *event_argv("refused-reporter", **event))
                context = why(result, axi)
                self.assertEqual(result.returncode, REFUSED_EXIT, context)
                self.assertEqual(axi.get("verb"), EVENT_VERB, context)
                self.assertIs(axi.get("ok"), False, context)
                self.assertEqual(axi.get("error"), refused["error"], context)
                # The board's own lines, less any that names an address, then
                # the verb that reads beside the events.
                said = [line for line in refused.get("help") or [] if "/api/" not in line]
                self.assertEqual(axi.get("help"),
                                 [*said, "quota — a provider plan's windows, as reported"],
                                 context)
        self.assertEqual(self.read_events("refused-reporter"), [], "nothing was recorded")

    def test_what_the_client_accepts_of_a_dispatcher_the_board_accepts_and_no_more(self):
        for index, actor in enumerate(("x", DISPATCHER, "", "   ", "\t")):
            with self.subTest(actor=actor):
                status, answer = _request(self.board.base, "POST", "/api/v2/sessions/start", {
                    "projectKey": self.board.key, "agentId": f"edge-board-{index}",
                    "role": "GREEN", "dispatchedBy": actor})
                self.assertIn(status, (201, 400), f"fixture: the board's own answer {answer!r}")
                result, axi = self.run_client("python", "session-start",
                                              "--agent", f"edge-client-{index}",
                                              "--role", "GREEN", "--dispatched-by", actor)
                expected = 0 if status == 201 else USAGE_EXIT
                self.assertEqual(
                    result.returncode, expected,
                    f"the board answered {status} {answer!r}; the client: {why(result, axi)}")
                if status == 201:
                    self.assertEqual(self.read_session(axi.get("session")).get("dispatchedBy"),
                                     actor, why(result, axi))

    def test_what_the_client_accepts_of_an_event_the_board_accepts_and_no_more(self):
        whole = {"reporter": "edge-reporter", "type": "edge", "text": "edge text"}
        for field, flag in (("reporter", "--agent"), ("type", "--type"), ("text", "--text")):
            for value in ("x", "", "   ", "\t"):
                with self.subTest(field=field, value=value):
                    event = {**whole, field: value}
                    status, answer = _request(self.board.base, "POST", EVENT_ROUTE,
                                              {"projectKey": self.board.key, **event})
                    self.assertIn(status, (201, 400),
                                  f"fixture: the board's own answer {answer!r}")
                    reporter = event.pop("reporter")
                    result, axi = self.run_client("python", EVENT_VERB,
                                                  *event_argv(reporter, **event))
                    expected = 0 if status == 201 else USAGE_EXIT
                    self.assertEqual(
                        result.returncode, expected,
                        f"{flag} {value!r}: the board answered {status} {answer!r}; "
                        f"the client: {why(result, axi)}")


if __name__ == "__main__":
    unittest.main()
