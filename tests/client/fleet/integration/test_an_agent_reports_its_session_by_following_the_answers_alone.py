"""An agent reports its session from start to end by following `help[]`
alone, on every client, and a real board holds the whole of it.

The feature (AC2): an agent that reports its own session needs no other
instruction than the answers it gets. It registers, then runs, each time,
only a command the last answer named, filling in no more than the `<…>`
places that ask for a value only it knows (the spend in dollars): its start,
working, blocked, working again, its spend, its end; and the end names
`unregister`. At the end the board holds one session of the agent, with each
of these reports.

No fake can prove it: that the hints name the session the board started,
that each command runs as it stands against the board's own routes, and that
the board keeps every report, is the board's and the clients' together.

The board is `tests/client/real_board.py`'s (`bun run src/server.ts` over a
temp store on a free port), booted once for the module; each client runs as
a subprocess from a scratch copy of the fleet that declares that board. The
seven clients follow at once, each in a thread of its own, each as an agent
of its own.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_an_agent_reports_its_session_by_following_the_answers_alone
"""

import json
import re
import shutil
import unittest
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from tests.client.command_walk import (
    PLACEHOLDER_VALUES,
    client_verbs,
    missing_required,
    named_commands,
    unknown_flags,
)
from tests.client.project_create_harness import CLIENT_SCRIPTS, ScratchFleet
from tests.client.real_board import RealBoard
from tests.client.session_verbs_harness import drive, make_session_project, why

#: What the agent reports, in order: the verb, and the state a state report
#: gives.
REPORTS = (
    ("session-start", None),
    ("session-state", "working"),
    ("session-state", "blocked"),
    ("session-state", "working"),
    ("session-spend", None),
    ("session-end", None),
)

_PLACEHOLDER = re.compile(r"<[^<>]+>")


def _option(words, flag):
    for index, word in enumerate(words):
        if word == flag and index + 1 < len(words):
            return words[index + 1]
    return None


class Follower:
    """One client's agent, following its answers. `steps` records each
    call as `(argv, exit, envelope)`; `failure` says where it could go no
    further."""

    def __init__(self, stack, script, verbs, root):
        self.stack = stack
        self.script = script
        self.verbs = verbs
        self.root = root
        self.agent = f"follow-{stack}"
        self.steps = []
        self.failure = None

    def call(self, words):
        result, axi = drive(self.script, words[0], self.root, *words[1:])
        self.steps.append((list(words), result.returncode, axi))
        if result.returncode != 0 or axi.get("ok") is not True:
            raise AssertionError(f"`{' '.join(words)}` was not accepted: {why(result, axi)}")
        return axi

    def named(self, axi, verb, state=None):
        """The one command the answer names for `verb` (with `--state
        <state>` for a state report), filled in where it asks for a value."""
        commands = [c for c in named_commands([str(line) for line in axi.get("help") or []],
                                              self.verbs)
                    if c.verb == verb and (state is None or _option(c.words, "--state") == state)]
        if not commands:
            raise AssertionError(f"the answer names no `{verb}`"
                                 f"{f' --state {state}' if state else ''}: help={axi.get('help')!r}")
        command = commands[0]
        words = [str(PLACEHOLDER_VALUES.get(w, w)) for w in command.words]
        left = [w for w in words if _PLACEHOLDER.search(w)]
        if left:
            raise AssertionError(f"`{command.line}` leaves {left} for the agent to find")
        for check, found in (("unknown flags", unknown_flags(command, self.verbs)),
                             ("missing options", missing_required(command, self.verbs))):
            if found:
                raise AssertionError(f"`{command.line}`: {check} {found}")
        return words

    def follow(self):
        try:
            axi = self.call(["register", "--agent", self.agent, "--role", "report"])
            for verb, state in REPORTS:
                axi = self.call(self.named(axi, verb, state))
            self.named(axi, "unregister")
        except AssertionError as failure:
            self.failure = f"{self.stack}: {failure}"
        return self


class AnAgentReportsItsSessionByFollowingTheAnswersAloneTest(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        bun = shutil.which("bun")
        if bun is None:
            raise RuntimeError("bun is required to boot the real board")
        cls.board = RealBoard(bun, "session-follow")
        try:
            cls.fleet = ScratchFleet(cls.board.base)
            cls.root = make_session_project(cls.board.base, cls.board.key)
            followers = [Follower(stack, cls.fleet.script(stack),
                                  client_verbs(stack, cls.fleet.script(stack)), cls.root)
                         for stack in CLIENT_SCRIPTS]
            with ThreadPoolExecutor(max_workers=len(followers)) as pool:
                cls.followers = {f.stack: f for f in pool.map(lambda f: f.follow(), followers)}
        except BaseException:
            cls.tearDownClass()
            raise

    @classmethod
    def tearDownClass(cls):
        if hasattr(cls, "root"):
            shutil.rmtree(cls.root, ignore_errors=True)
        if hasattr(cls, "fleet"):
            cls.fleet.close()
        cls.board.close()

    def read(self, path):
        with urllib.request.urlopen(self.board.base + path, timeout=20) as answer:  # noqa: S310
            return json.loads(answer.read().decode())

    def test_an_agent_reaches_every_report_from_the_answers_alone(self):
        for stack, follower in self.followers.items():
            with self.subTest(client=stack):
                self.assertIsNone(follower.failure, follower.failure)
                self.assertEqual([argv[0] for argv, _code, _axi in follower.steps],
                                 ["register"] + [verb for verb, _state in REPORTS], stack)

    def test_the_board_holds_one_session_of_the_agent_with_each_report(self):
        for stack, follower in self.followers.items():
            with self.subTest(client=stack):
                self.assertIsNone(follower.failure, follower.failure)
                listed = self.read(f"/api/v2/projects/{self.board.key}/sessions"
                                   f"?agentId={follower.agent}")
                sessions = listed.get("sessions") or []
                self.assertEqual(len(sessions), 1, f"{stack}: {listed!r}")
                session = self.read(f"/api/v2/projects/{self.board.key}/sessions/"
                                    f"{sessions[0]['id']}")["session"]
                self.assertEqual(session.get("role"), "report", session)
                self.assertEqual(session.get("endState"), "done", session)
                self.assertEqual(session.get("status"), "ended", session)
                self.assertEqual((session.get("spend") or {}).get("costUsd"),
                                 float(PLACEHOLDER_VALUES["<usd>"]), session)
                states = [entry["state"] for entry in reversed(session.get("telemetry") or [])
                          if entry.get("kind") == "state"]
                self.assertEqual(states, ["working", "blocked", "working"], session)
                spends = [entry for entry in session.get("telemetry") or []
                          if entry.get("kind") == "spend"]
                self.assertEqual(len(spends), 1, session)


if __name__ == "__main__":
    unittest.main()
