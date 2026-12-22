"""What a client accepts of a session report, the board accepts: field by
field through the session report schema, a report at each of the field's
edges is either refused by the client before it is sent (the usage exit) or
sent and accepted by the board, never sent to be refused there.

The edges are the schema's own: each of a field's `values`; for free text the
empty string and one character; for a count or an amount its `min` and just
above it; for an object an empty one, and each of its own fields' edges in
turn. Two fields are left out, since whether the board takes them depends on
what it holds and not on the report's shape: `cycleId` (a cycle the board
must hold, active) and `endedAt` (no earlier than the session's start).

The feature: the client and the board refuse a session report at the same
edges. No fake can prove it: which of these values the board takes is its own
parsing, which a scripted board would only answer as the test told it to.
The board is `tests/client/real_board.py`'s (`bun run src/server.ts` over a
temp store on a free port), booted once for the module. The client is the
python one, a subprocess from a scratch copy of the fleet declaring that
board; the schema and the module checking a report against it are shared by
every client.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_a_session_report_a_client_accepts_the_board_accepts
"""

import json
import shutil
import unittest
import urllib.error
import urllib.request

from tests.client.project_create_harness import ScratchFleet
from tests.client.real_board import RealBoard
from tests.client.session_verbs_harness import (
    SESSION_VERBS,
    USAGE_EXIT,
    drive,
    make_session_project,
    read_schema,
    scratch_dir,
    why,
    write_report,
)

CLIENT = "python"

#: Fields whose acceptance depends on what the board holds, not on the report.
BOARD_STATE_FIELDS = {("cycleId",), ("endedAt",)}

#: Each verb's required fields, as the report gives them when another field is
#: the one at its edge.
REQUIRED = {
    "session-start": {"role": "GREEN"},
    "session-state": {"state": "working"},
    "session-spend": {"spend": {"costUsd": 0.25}},
    "session-end": {"endState": "done"},
}


def edges(descriptor):
    """The values at the descriptor's edges."""
    values = descriptor.get("values")
    if values:
        return list(values)
    kind = descriptor.get("type")
    if kind == "object":
        return [{}]
    if kind == "string":
        return ["", "x"]
    if kind == "integer":
        low = int(descriptor.get("min", 0))
        return [low, low + 1]
    if kind == "number":
        low = descriptor.get("min", 0)
        return [low, low + 0.5]
    return []


def cases(fields, path=()):
    """`(path, value)` for every field's every edge, nested fields included."""
    out = []
    for name, descriptor in fields.items():
        here = path + (name,)
        if here in BOARD_STATE_FIELDS:
            continue
        out += [(here, value) for value in edges(descriptor)]
        out += cases(descriptor.get("fields") or {}, here)
    return out


def nested(path, value):
    """`value` at `path`, inside the objects that lead to it."""
    for key in reversed(path):
        value = {key: value}
    return value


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


class WhatTheClientAcceptsTheBoardAcceptsTest(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        bun = shutil.which("bun")
        if bun is None:
            raise RuntimeError("bun is required to boot the real board")
        cls.board = RealBoard(bun, "session-edges")
        try:
            cls.fleet = ScratchFleet(cls.board.base)
        except BaseException:
            cls.board.close()
            raise

    @classmethod
    def tearDownClass(cls):
        cls.fleet.close()
        cls.board.close()

    def setUp(self):
        self.root = make_session_project(self.board.base, self.board.key)
        self.addCleanup(shutil.rmtree, self.root, True)
        self.scratch = scratch_dir(self)
        self.agents = 0

    def open_session_for(self, agent):
        status, started = _request(self.board.base, "POST", "/api/v2/sessions/start", {
            "projectKey": self.board.key, "agentId": agent, "role": "GREEN"})
        self.assertEqual(status, 201, f"fixture: the session start {started!r}")

    def test_a_report_at_any_edge_of_the_schema_is_refused_by_the_client_or_accepted_by_the_board(self):
        schema = read_schema(self)
        for verb in SESSION_VERBS:
            fields = schema["verbs"][verb]["fields"]
            for path, value in cases(fields):
                field = ".".join(path)
                with self.subTest(verb=verb, field=field, value=value):
                    self.agents += 1
                    agent = f"edge-{verb}-{self.agents}"
                    if verb != "session-start":
                        self.open_session_for(agent)
                    report = {**REQUIRED[verb], **nested(path, value)}
                    document = {"version": schema["version"], **report}
                    report_path = write_report(self.scratch, f"{agent}.json", document)
                    result, axi = drive(self.fleet.script(CLIENT), verb, self.root,
                                        "--agent", agent, "--report", str(report_path))
                    self.assertIn(
                        result.returncode, (0, USAGE_EXIT),
                        f"the client accepted {verb} {field}={json.dumps(value)} "
                        f"and sent it, and the board refused it: {why(result, axi)}")
                    if result.returncode == 0:
                        self.assertIs(axi.get("ok"), True, why(result, axi))


if __name__ == "__main__":
    unittest.main()
