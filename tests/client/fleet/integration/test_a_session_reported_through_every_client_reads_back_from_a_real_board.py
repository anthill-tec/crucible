"""A dispatcher starts, updates, spends on and ends an agent's session through
every client, and a real board reads the session back with every field it
was given.

The feature: an agent's session is recorded from start to end through the
clients. No fake can prove it: that the body each verb sends is the one the
board's session routes take, field for field, and that the session read
answers every one of those fields back, is the board's own parsing and
storage, which a scripted board would only answer as the test told it to.

- Every client starts a session with every field, bound to an active cycle;
  the agent was never registered, and the start puts it on the board's rail,
  bound to that cycle. It reports a state and a spend, ends the session with
  its verdict and the ACs met, and the read answers each field as given.
  Some clients give the reports by flags, others as JSON from a file or from
  stdin, so both forms reach the board.
- A field never given reads absent; a given 0 reads 0.
- What the board refuses reaches the envelope with the board's own error; its
  help names a command of the client, never the board's address.

The board is `tests/client/real_board.py`'s (`bun run src/server.ts` over a
temp store on a free port), booted once for the module; each client runs as a
subprocess from a scratch copy of the fleet that declares that board.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_a_session_reported_through_every_client_reads_back_from_a_real_board
"""

import json
import shutil
import time
import unittest
import urllib.error
import urllib.request

from tests.client.command_walk import (
    assert_help_names_a_command_and_no_address,
    client_verbs,
)
from tests.client.project_create_harness import CLIENT_SCRIPTS, ScratchFleet
from tests.client.real_board import RealBoard
from tests.client.session_verbs_harness import (
    REFUSED_EXIT,
    drive,
    flags_for,
    json_report,
    make_session_project,
    scratch_dir,
    why,
    write_report,
)

CR = "SESSION-E2E"
ORCHESTRATOR = "session-e2e-orchestrator"

#: How each client gives its reports: by flags, as a JSON file, or as JSON on
#: stdin. Every form is used by more than one client.
FORMS = {"python": "flags", "bun": "file", "rust": "stdin", "mvn": "flags",
         "arduino": "file", "go": "stdin", "eda": "flags"}

SPEND_REPORTED = {
    "tokens": {"input": 1200, "output": 340, "cacheRead": 56000,
               "cacheCreation": 7800, "thinking": 910},
    "contextTokens": 193485,
    "costUsd": 0.42,
}
SPEND_AT_END = {
    "tokens": {"input": 2400, "output": 900, "cacheRead": 112000,
               "cacheCreation": 9100, "thinking": 1500},
    "contextTokens": 193485,
    "costUsd": 1.37,
}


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


class ASessionReadsBackFromARealBoardTest(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        bun = shutil.which("bun")
        if bun is None:
            raise RuntimeError("bun is required to boot the real board")
        cls.board = RealBoard(bun, "session-e2e")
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

    def report(self, client, verb, target, report):
        """Give `report` to `verb` through `client`, in the client's form."""
        script = self.fleet.script(client)
        form = FORMS[client]
        if form == "flags":
            return drive(script, verb, self.root, *target, *flags_for(verb, report))
        document = json_report(self, verb, report)
        if form == "file":
            path = write_report(self.scratch, f"{client}-{verb}.json", document)
            return drive(script, verb, self.root, *target, "--report", str(path))
        return drive(script, verb, self.root, *target, "--report", "-",
                     stdin=json.dumps(document))

    def accepted(self, client, verb, result, axi):
        context = f"{client} {verb} ({FORMS[client]}): {why(result, axi)}"
        self.assertEqual(result.returncode, 0, context)
        self.assertIs(axi.get("ok"), True, context)
        return context

    def read_session(self, session_id):
        status, read = _request(self.board.base, "GET",
                                f"/api/v2/projects/{self.board.key}/sessions/{session_id}")
        self.assertEqual(status, 200, f"the session read: {read!r}")
        return read["session"]

    def rail_row(self, agent):
        status, listed = _request(self.board.base, "GET",
                                  f"/api/v2/agents?project={self.board.key}")
        self.assertEqual(status, 200, listed)
        rows = [row for row in listed.get("agents") or [] if row.get("agentId") == agent]
        self.assertEqual(len(rows), 1, f"{agent} on the rail: {listed!r}")
        return rows[0]

    def test_every_client_records_a_session_from_start_to_end_with_every_field(self):
        now = int(time.time() * 1000)
        for index, client in enumerate(CLIENT_SCRIPTS):
            with self.subTest(client=client, form=FORMS[client]):
                agent = f"session-e2e-{client}-red"
                started_at = now - 600_000 + index * 1000
                ended_at = started_at + 300_000
                start = {
                    "role": "RED", "actor": "agent", "harness": "pi",
                    "provider": "anthropic", "model": "claude-opus-4-5",
                    "effort": "high", "billing": "pay-per-token",
                    "cap": {"costUsd": 4.5, "tokens": 2000000},
                    "startedAt": started_at, "cycleId": self.cycle_id, "cr": CR,
                    "spend": {"tokens": {"input": 100}},
                }
                result, axi = self.report(client, "session-start", ["--agent", agent], start)
                context = self.accepted(client, "session-start", result, axi)
                session_id = axi.get("session")
                self.assertTrue(isinstance(session_id, str) and session_id, context)

                row = self.rail_row(agent)
                self.assertEqual((row.get("role"), row.get("boundCycleId")),
                                 ("RED", self.cycle_id), f"the rail's row: {row!r}")

                state = {"state": "blocked", "message": f"{client} waits on a ruling"}
                result, axi = self.report(client, "session-state", ["--agent", agent], state)
                self.accepted(client, "session-state", result, axi)
                self.assertEqual(axi.get("session"), session_id, why(result, axi))

                spent = {"spend": SPEND_REPORTED}
                result, axi = self.report(client, "session-spend",
                                          ["--session", session_id], spent)
                self.accepted(client, "session-spend", result, axi)

                end = {"endState": "done", "verdict": "PASS with two notes",
                       "acsMet": 5, "endedAt": ended_at, "spend": SPEND_AT_END}
                result, axi = self.report(client, "session-end", ["--agent", agent], end)
                self.accepted(client, "session-end", result, axi)

                session = self.read_session(session_id)
                expected = {
                    "id": session_id, "agentId": agent, "role": "RED", "actor": "agent",
                    "harness": "pi", "provider": "anthropic", "model": "claude-opus-4-5",
                    "effort": "high", "billing": "pay-per-token",
                    "cap": {"costUsd": 4.5, "tokens": 2000000},
                    "startedAt": started_at, "endedAt": ended_at, "endState": "done",
                    "verdict": "PASS with two notes", "acsMet": 5,
                    "spend": SPEND_AT_END,
                    "attribution": {"scope": "cycle", "cycleId": self.cycle_id, "cr": CR},
                    "status": "ended",
                }
                self.assertEqual({k: session.get(k) for k in expected}, expected,
                                 f"{client}: the session read {session!r}")
                latest = session.get("latestState") or {}
                self.assertEqual((latest.get("state"), latest.get("message")),
                                 ("blocked", state["message"]), f"{client}: {session!r}")
                spends = [entry.get("spend") for entry in session.get("telemetry") or []
                          if entry.get("kind") == "spend"]
                self.assertIn(SPEND_REPORTED, spends,
                              f"{client}: the spend report is in the telemetry {session!r}")

    def test_a_field_never_given_reads_absent_and_a_given_zero_reads_zero(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client, form=FORMS[client]):
                agent = f"session-e2e-{client}-bare"
                result, axi = self.report(client, "session-start", ["--agent", agent],
                                          {"role": "GREEN"})
                self.accepted(client, "session-start", result, axi)
                session_id = axi.get("session")
                end = {"endState": "done", "acsMet": 0,
                       "spend": {"tokens": {"output": 0}, "costUsd": 0}}
                result, axi = self.report(client, "session-end", ["--agent", agent], end)
                self.accepted(client, "session-end", result, axi)

                session = self.read_session(session_id)
                for absent in ("actor", "harness", "provider", "model", "effort",
                               "billing", "cap", "verdict"):
                    self.assertNotIn(absent, session, f"{client}: {session!r}")
                self.assertEqual(session.get("acsMet"), 0, f"{client}: {session!r}")
                self.assertEqual(session.get("spend"),
                                 {"tokens": {"output": 0}, "costUsd": 0},
                                 f"{client}: {session!r}")
                self.assertEqual(session.get("attribution"), {"scope": "project"},
                                 f"{client}: {session!r}")

    def test_the_boards_refusal_reaches_the_envelope_with_its_error_and_a_command_not_its_address(self):
        agent = "session-e2e-never-started"
        status, refused = _request(self.board.base, "POST", "/api/v2/sessions/end", {
            "projectKey": self.board.key, "agentId": agent, "endState": "done"})
        self.assertEqual(status, 409, f"fixture: the board's own answer {refused!r}")
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                result, axi = drive(self.fleet.script(client), "session-end", self.root,
                                    "--agent", agent, "--end-state", "done")
                context = why(result, axi)
                self.assertEqual(result.returncode, REFUSED_EXIT, context)
                self.assertEqual(axi.get("verb"), "session-end", context)
                self.assertIs(axi.get("ok"), False, context)
                self.assertEqual(axi.get("error"), refused["error"], context)
                assert_help_names_a_command_and_no_address(
                    self, axi, client_verbs(client, self.fleet.script(client)), context)


if __name__ == "__main__":
    unittest.main()
