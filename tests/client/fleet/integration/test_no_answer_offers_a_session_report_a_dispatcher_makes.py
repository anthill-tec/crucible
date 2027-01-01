"""No answer offers a session report that a dispatcher makes, and no answer
offers `session-start` to an agent whose session is open or when the board
can't say: on every verb of every client, on a real board.

The feature (AC7):

- With `CRUCIBLE_SESSION_WRITER=dispatcher` in its environment, no answer of
  any verb (the home view and refusals included) names `session-start`,
  `session-state`, `session-spend` or `session-end`, and none warns of
  silence, though the agent's session is open and silent.
- Without it, no answer names `session-start` while the caller's session is
  open; and every accepted answer to the agent, but the session commands',
  warns it of the silence it was answered after.
- When the board's session read fails, answers rubbish, or hangs past its
  bound, `register` and the home view offer no `session-start`, and the call
  is answered within a few seconds all the same.

Every verb's answers are the walk's (`tests/client/command_walk.py`): every
client, from the home view, through every state the walk builds, following
every command the answers name. Here each walk's projects hold an open
session for its orchestrator and its agent, made silent before every call by
setting the session rows' `last_seen` in the scratch board's own store (a
session the walk ends is started again). No fake can prove it: the walk's
answers are the clients' real answers in each state on the board's own
routes.

The board is `tests/client/real_board.py`'s, booted once for the module; the
two walks run at once, each client in a thread of its own.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_no_answer_offers_a_session_report_a_dispatcher_makes
"""

import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from tests.client import client_fleet_envelope_census_helpers as census
from tests.client.command_walk import (
    AGENT,
    ORCHESTRATOR,
    REPORTS,
    ClientWalk,
    client_verbs,
    read_envelope,
)
from tests.client.fleet_client_table import project_dir_variable
from tests.client.project_create_harness import CLIENT_SCRIPTS, ScratchFleet
from tests.client.real_board import DROP, RealBoard, RecordingProxy
from tests.client.session_verbs_harness import STRIPPED_ENV, make_session_project

SESSION_VERBS = ("session-start", "session-state", "session-spend", "session-end")
WRITER = {"CRUCIBLE_SESSION_WRITER": "dispatcher"}
SILENT_S = 300 // 2 + 30

#: The silent agent's own calls: its registration, a run it files, the home
#: view given its id, and its unregistration.
AGENT_PROBES = (
    ("register", "--agent", AGENT, "--role", "report"),
    ("auto-ingest", "--agent", AGENT, "--reports", REPORTS),
    ("--agent", AGENT),
    ("unregister", "--agent", AGENT),
)

#: How long the hanging read holds its answer, and how long the call it
#: belongs to may take in all: the read's bound, a few seconds, and the
#: client's own start.
HANG_S = 40
ANSWERED_WITHIN_S = 15


def _words(line):
    return str(line).partition(" — ")[0].split()


def session_verbs_named(axi):
    return [_words(line)[0] for line in axi.get("help") or []
            if _words(line)[:1] and _words(line)[0] in SESSION_VERBS]


def silence_warnings(axi):
    texts = [" ".join(str(v) for v in w.values()) if isinstance(w, dict) else str(w)
             for w in axi.get("warnings") or []]
    return [t for t in texts if "session-state" in t and "--state working" in t.replace("`", " ")]


class SessionHeldWalk(ClientWalk):
    """The walk, in projects whose orchestrator and agent each hold an open
    session, silent `SILENT_S` before every call the walk reads."""

    _store_lock = threading.Lock()

    def project(self, label, board_url=None):
        ctx = super().project(label, board_url)
        self.hold_sessions(ctx)
        return ctx

    def read(self, state, identity, ctx, called, argv, followed=True, repair=False):
        self.hold_sessions(ctx)
        return super().read(state, identity, ctx, called, argv, followed, repair)

    def read_stood_in(self, state, ctx, command, argv):
        self.hold_sessions(ctx)
        return super().read_stood_in(state, ctx, command, argv)

    def hold_sessions(self, ctx):
        # The project the folder's `.env` names now: a fresh state's
        # `project-create`, run as printed, brings the folder onto a project
        # of its own.
        env = Path(ctx["dir"]) / ".env"
        named = re.search(r"^CRUCIBLE_PROJECT_KEY=(\S+)", env.read_text(encoding="utf-8"),
                          re.M) if env.exists() else None
        key = named.group(1) if named else ctx["key"]
        for agent, role in ((ORCHESTRATOR, "ORCHESTRATOR"), (AGENT, "RED")):
            listed = self.board.http(f"/api/v2/projects/{key}/sessions?newestOf={agent}")
            sessions = listed.get("sessions") or []
            if not sessions or sessions[0].get("status") == "ended":
                started = self.board.http("/api/v2/sessions/start",
                                          {"projectKey": key, "agentId": agent, "role": role})
                if not started.get("ok"):
                    raise RuntimeError(f"fixture: no session started for {agent}: {started!r}")
        at = int(time.time() * 1000) - SILENT_S * 1000
        with self._store_lock:
            db = sqlite3.connect(os.path.join(self.board.tmpdir, "crucible.db"), timeout=30)
            try:
                db.execute("UPDATE agent_sessions SET last_seen = ?, "
                           "started_at = MIN(started_at, ?) "
                           "WHERE project_key = ? AND end_state IS NULL", (at, at, key))
                db.commit()
            finally:
                db.close()


class NoAnswerOffersASessionReportADispatcherMakesTest(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        bun = shutil.which("bun")
        if bun is None:
            raise RuntimeError("bun is required to boot the real board")
        cls.board = RealBoard(bun, "session-writer-walk")
        cls.cleanups = [cls.board.close]
        try:
            cls._walk()
        except BaseException:
            cls._clean()
            raise

    @classmethod
    def _walk(cls):
        started = time.monotonic()
        cls.fleet = ScratchFleet(cls.board.base)
        cls.cleanups.append(cls.fleet.close)
        fake_bin = census._build_fake_bin_dir()
        cls.cleanups.append(lambda: shutil.rmtree(fake_bin, ignore_errors=True))
        cls.dispatched, cls.reported = {}, {}
        for stack in CLIENT_SCRIPTS:
            script = cls.fleet.script(stack)
            verbs = client_verbs(stack, script)
            cls.dispatched[stack] = SessionHeldWalk(stack, script, verbs, cls.board, fake_bin,
                                                    extra_env=WRITER)
            cls.reported[stack] = SessionHeldWalk(stack, script, verbs, cls.board, fake_bin)
        walks = [*cls.dispatched.values(), *cls.reported.values()]
        cls.cleanups += [w.close for w in walks]
        jobs = [w.run for w in walks]
        jobs += [lambda w=w: cls.agent_probes.update({w.stack: w.probe(
            "the silent agent", AGENT_PROBES, identity=AGENT)[1]})
            for w in cls.reported.values()]
        cls.agent_probes = {}
        with ThreadPoolExecutor(max_workers=len(jobs)) as pool:
            for future in [pool.submit(job) for job in jobs]:
                future.result()
        cls.seconds = time.monotonic() - started
        refused = [r for w in walks for r in w.refused_setups]
        if refused:
            raise RuntimeError("fixture: a state could not be set up:\n" + "\n".join(refused))

    @classmethod
    def _clean(cls):
        for cleanup in reversed(cls.cleanups):
            cleanup()

    @classmethod
    def tearDownClass(cls):
        cls._clean()

    def answered(self, walk):
        return [a for a in walk.answers if a.axi]

    # -- under the variable ---------------------------------------------------

    def test_under_the_variable_no_answer_of_any_verb_offers_a_session_report(self):
        for stack, walk in self.dispatched.items():
            with self.subTest(client=stack):
                answers = self.answered(walk)
                self.assertGreater(len({a.called[:1] for a in answers}), 10,
                                   f"{stack}: the walk read the answers of many verbs")
                offering = [f"{a.where()}: {session_verbs_named(a.axi)}" for a in answers
                            if session_verbs_named(a.axi)]
                self.assertEqual(offering, [], "\n".join(offering[:20]))

    def test_under_the_variable_no_answer_warns_of_silence(self):
        for stack, walk in self.dispatched.items():
            with self.subTest(client=stack):
                warning = [f"{a.where()}: {silence_warnings(a.axi)}" for a in self.answered(walk)
                           if silence_warnings(a.axi)]
                self.assertEqual(warning, [], "\n".join(warning[:20]))

    # -- without it -------------------------------------------------------------

    def test_no_answer_offers_session_start_while_the_callers_session_is_open(self):
        for stack, walk in self.reported.items():
            with self.subTest(client=stack):
                answers = self.answered(walk)
                offering = [a.where() for a in answers
                            if "session-start" in session_verbs_named(a.axi)]
                self.assertEqual(offering, [], "\n".join(offering[:20]))

    def test_each_answer_to_the_silent_agent_warns_it(self):
        # The walk follows each verb once, mostly as the orchestrator, whose
        # session is never warned: the agent's own calls are probed.
        for stack, answers in self.agent_probes.items():
            for answer in answers:
                with self.subTest(client=stack, call=" ".join(answer.called[:1]) or "home"):
                    self.assertEqual(answer.exit, 0, answer.where())
                    self.assertEqual(len(silence_warnings(answer.axi)), 1, answer.where())
                    self.assertNotIn("session-start", session_verbs_named(answer.axi),
                                     answer.where())


class NoSessionStartIsOfferedWhenTheBoardCannotSayTest(unittest.TestCase):
    """The session read refused, answered with rubbish, dropped, or held past
    the read's bound, by a proxy in front of the real board that answers
    every other request as the board does."""

    MODES = ("refused", "rubbish", "dropped", "hangs")

    @classmethod
    def setUpClass(cls):
        bun = shutil.which("bun")
        if bun is None:
            raise RuntimeError("bun is required to boot the real board")
        cls.board = RealBoard(bun, "session-read-fails")
        cls.cleanups = [cls.board.close]
        try:
            cls.proxies, cls.roots = {}, {}
            for mode in cls.MODES:
                proxy = RecordingProxy(cls.board.base, intercept=cls._intercept(mode))
                cls.cleanups.append(proxy.close)
                cls.proxies[mode] = proxy
                root = make_session_project(proxy.url, cls.board.key)
                cls.cleanups.append(lambda r=root: shutil.rmtree(r, ignore_errors=True))
                cls.roots[mode] = root
            cls.fleet = ScratchFleet(cls.board.base)
            cls.cleanups.append(cls.fleet.close)
            started = cls.board.http("/api/v2/sessions/start", {
                "projectKey": cls.board.key, "agentId": "read-fails-open", "role": "report"})
            if not started.get("ok"):
                raise RuntimeError(f"fixture: no session started: {started!r}")
            jobs = [(stack, mode, call) for stack in CLIENT_SCRIPTS for mode in cls.MODES
                    for call in ("register", "home view")]
            with ThreadPoolExecutor(max_workers=16) as pool:
                cls.calls = dict(zip(jobs, pool.map(lambda job: cls._call(*job), jobs),
                                     strict=True))
        except BaseException:
            cls._clean()
            raise

    @classmethod
    def _clean(cls):
        for cleanup in reversed(cls.cleanups):
            cleanup()

    @classmethod
    def tearDownClass(cls):
        cls._clean()

    @staticmethod
    def _intercept(mode):
        def intercept(method, path, _raw):
            if method != "GET" or "/sessions" not in path or "newestOf=" not in path:
                return None
            if mode == "refused":
                return 500, json.dumps({"ok": False, "error": "the store could not be read"}).encode()
            if mode == "rubbish":
                return 200, b"<html><body>a proxy's page</body></html>"
            if mode == "dropped":
                return DROP
            time.sleep(HANG_S)
            return 500, b'{"ok":false,"error":"too late"}'
        return intercept

    @classmethod
    def _call(cls, stack, mode, call):
        agent = f"read-{mode}-{stack}"
        root = cls.roots[mode]
        env = {k: v for k, v in os.environ.items() if k not in STRIPPED_ENV}
        env[project_dir_variable(stack)] = str(root)
        script = str(cls.fleet.script(stack))
        argv = (["register", "--agent", agent, "--role", "report", "--project-dir", str(root)]
                if call == "register" else ["--agent", agent])
        started = time.monotonic()
        result = subprocess.run([sys.executable, script, *argv], cwd=str(root), env=env,
                                capture_output=True, text=True, timeout=HANG_S + 60,
                                check=False)
        return result, read_envelope(result.stdout), time.monotonic() - started

    def test_no_session_start_is_offered_when_the_read_fails_answers_rubbish_or_hangs(self):
        for (stack, mode, call), (result, axi, seconds) in self.calls.items():
            with self.subTest(client=stack, read=mode, call=call):
                where = (f"exit={result.returncode} {seconds:.1f}s envelope={axi!r} "
                         f"stderr={result.stderr[-400:]!r}")
                self.assertEqual(result.returncode, 0, where)
                self.assertEqual(axi.get("verb"), "register" if call == "register" else "status",
                                 where)
                self.assertNotIn("session-start", session_verbs_named(axi), where)

    def test_a_hanging_read_is_given_up_within_a_few_seconds(self):
        for (stack, mode, call), (result, axi, seconds) in self.calls.items():
            if mode != "hangs":
                continue
            with self.subTest(client=stack, call=call):
                self.assertLess(seconds, ANSWERED_WITHIN_S,
                                f"{stack} {call}: answered after {seconds:.1f}s: {axi!r}")
                self.assertEqual(result.returncode, 0, f"{axi!r}")

    def test_the_read_was_asked_of_the_board(self):
        for mode, proxy in self.proxies.items():
            with self.subTest(read=mode):
                asked = [path for method, path in proxy.requests
                         if method == "GET" and "newestOf=" in path]
                self.assertGreaterEqual(len(asked), len(CLIENT_SCRIPTS), proxy.requests[:10])


if __name__ == "__main__":
    unittest.main()
