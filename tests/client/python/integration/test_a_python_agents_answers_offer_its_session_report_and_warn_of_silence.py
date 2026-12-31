"""A python agent's answers, on a real board, offer the session report that
is due and warn it when its session has gone quiet.

The feature, end to end through the python client and the board's own
session store:

- After `register`, a run, a check and a gate, the answer offers the report
  that is due: `session-start` when the board confirms the agent has no open
  session, `session-state … --state working` when it has one.
- A session silent for half the time after which the board takes it for
  lost (the project's `tombstoneAfterMs`) is warned by the agent's next
  answer, with the `session-state` command that puts it right; under half,
  never. A project with thresholds of its own is read by them. Past the
  whole time the board has taken the session for lost, and the command the
  warning names brings it back.
- Running the command the warning names puts it right: the answer after it
  warns no more.
- The silence warned of is the session's before the call: a run, whose own
  reports are a sign of life to the board, is still warned of the silence
  before it.

No fake can prove it: the session the client reads, its `lastSeen` and its
status, are the board's own reading of its store, and the report that puts
it right is the board's own route.

The board is `tests/client/real_board.py`'s, booted once for the module. A
session is made silent by setting its row's `last_seen` in the scratch
board's own store, the way the lost-landing suite sets its rows: no clock is
slept on. Each test works in a project of its own on that board.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.python.integration.test_a_python_agents_answers_offer_its_session_report_and_warn_of_silence
"""

import itertools
import json
import os
import shlex
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from tests.client.project_create_harness import ScratchFleet, decode_envelope
from tests.client.real_board import RealBoard
from tests.client.session_verbs_harness import STRIPPED_ENV, why

SESSION_VERBS = ("session-start", "session-state", "session-spend", "session-end")
DEFAULT_LOST_AFTER_S = 300
HALF_S = DEFAULT_LOST_AFTER_S // 2

_COUNTER = itertools.count(1)

_TEST_MODULE = '''import unittest


class TinyTest(unittest.TestCase):
    def test_passes(self):
        self.assertEqual(1 + 1, 2)
'''


def _option(words, flag):
    for index, word in enumerate(words):
        if word == flag and index + 1 < len(words):
            return words[index + 1]
    return None


def _words(line):
    return str(line).partition(" — ")[0].split()


def session_commands(axi):
    """`[words]` of each help line naming a session command."""
    return [_words(line) for line in axi.get("help") or []
            if _words(line)[:1] and _words(line)[0] in SESSION_VERBS]


def warning_texts(axi):
    return [" ".join(str(v) for v in w.values()) if isinstance(w, dict) else str(w)
            for w in axi.get("warnings") or []]


def silence_warnings(axi, session):
    wanted = ["session-state", "--session", session, "--state", "working"]
    found = []
    for text in warning_texts(axi):
        words = text.replace("`", " ").split()
        if any(words[i:i + len(wanted)] == wanted for i in range(len(words))):
            found.append(text)
    return found


class APythonAgentsAnswersOfferItsSessionReportAndWarnOfSilenceTest(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        bun = shutil.which("bun")
        if bun is None:
            raise RuntimeError("bun is required to boot the real board")
        cls.board = RealBoard(bun, "session-silence")
        try:
            cls.fleet = ScratchFleet(cls.board.base)
            cls.script = cls.fleet.script("python")
        except BaseException:
            cls.board.close()
            raise

    @classmethod
    def tearDownClass(cls):
        cls.fleet.close()
        cls.board.close()

    # -- the board ------------------------------------------------------------

    def request(self, method, path, payload=None):
        data = None if payload is None else json.dumps(payload).encode()
        request = urllib.request.Request(  # noqa: S310 -- the loopback scratch board
            self.board.base + path, data=data, method=method,
            headers={"content-type": "application/json"})
        try:
            with urllib.request.urlopen(request, timeout=20) as answer:  # noqa: S310
                return json.loads(answer.read().decode())
        except urllib.error.HTTPError as refused:
            return json.loads(refused.read().decode())

    def new_project(self, liveness=None):
        """A project of its own on the board, and a directory that declares it
        and holds one passing test module."""
        created = self.request("POST", "/api/v2/projects",
                               {"name": f"silence-{next(_COUNTER)}"})
        self.assertTrue(created.get("ok"), created)
        key = created["project"]["key"]
        if liveness is not None:
            patched = self.request("PATCH", f"/api/v2/projects/{key}", {"liveness": liveness})
            self.assertTrue(patched.get("ok"), patched)
        root = Path(tempfile.mkdtemp(prefix="session-silence-project-"))
        self.addCleanup(shutil.rmtree, root, True)
        (root / ".env").write_text(f"CRUCIBLE_PROJECT_KEY={key}\n", encoding="utf-8")
        (root / "crucible.toml").write_text(f'[client]\nurl = "{self.board.base}"\n',
                                            encoding="utf-8")
        (root / "tests").mkdir()
        (root / "tests" / "__init__.py").write_text("", encoding="utf-8")
        (root / "tests" / "test_tiny.py").write_text(_TEST_MODULE, encoding="utf-8")
        return key, root

    def start_session(self, key, agent, role="report", silent_s=0, actor=None):
        """A session started on the board, its last sign of life `silent_s`
        ago in the board's store; answers its id."""
        body = {"projectKey": key, "agentId": agent, "role": role}
        if actor is not None:
            body["actor"] = actor
        started = self.request("POST", "/api/v2/sessions/start", body)
        self.assertTrue(started.get("ok"), started)
        session = started["session"]
        if silent_s:
            self.set_silent(session, silent_s)
        return session

    def set_silent(self, session, silent_s):
        at = int(time.time() * 1000) - int(silent_s * 1000)
        db = sqlite3.connect(os.path.join(self.board.tmpdir, "crucible.db"), timeout=20)
        try:
            db.execute("UPDATE agent_sessions SET last_seen = ?, started_at = MIN(started_at, ?) "
                       "WHERE id = ?", (at, at, session))
            db.commit()
        finally:
            db.close()

    def session_status(self, key, session):
        return self.request("GET", f"/api/v2/projects/{key}/sessions/{session}")["session"]["status"]

    # -- the client -----------------------------------------------------------

    def call(self, root, *argv, env_extra=None):
        """One call of the python client: a verb with `--project-dir`, or the
        home view (`--agent <id>` and no verb) from the project's folder;
        `env_extra` added to its environment."""
        env = {k: v for k, v in os.environ.items() if k not in STRIPPED_ENV}
        env.update(env_extra or {})
        env["PY_CRUCIBLE_PYTHON"] = sys.executable
        env["PY_CRUCIBLE_PROJECT_DIR"] = str(root)
        command = [sys.executable, str(self.script), *argv]
        if argv and not argv[0].startswith("-"):
            command += ["--project-dir", str(root)]
        result = subprocess.run(command, cwd=str(root), env=env, capture_output=True,
                                text=True, timeout=180, check=False)
        axi = decode_envelope(result.stdout) or {}
        if not axi:
            at = result.stdout.rfind("\naxi:")
            axi = decode_envelope(result.stdout[at + 1:]) if at >= 0 else {}
        return result, axi or {}

    def assert_offers(self, result, axi, verb, **flags):
        commands = session_commands(axi)
        self.assertEqual([c[0] for c in commands], [verb], why(result, axi))
        for flag, value in flags.items():
            self.assertEqual(_option(commands[0], flag), value, why(result, axi))

    # -- the report that is due ---------------------------------------------

    def agent_calls(self, agent):
        return (("register", ("register", "--agent", agent, "--role", "report")),
                ("a run", ("test", "--agent", agent, "--tests", "tests.test_tiny")),
                ("a check", ("check", "--agent", agent)),
                ("a gate", ("pre-merge-gate", "--agent", agent)))

    def test_an_agent_with_no_session_is_offered_the_start_after_each_of_its_commands(self):
        key, root = self.new_project()
        agent = "offer-none"
        for name, argv in self.agent_calls(agent):
            with self.subTest(call=name):
                result, axi = self.call(root, *argv)
                self.assertIn(argv[0], (axi.get("verb"), "pre-merge-gate"), why(result, axi))
                self.assert_offers(result, axi, "session-start", **{"--agent": agent,
                                                                    "--role": "report"})

    def test_an_agent_with_an_open_session_is_offered_working_after_each_of_its_commands(self):
        key, root = self.new_project()
        agent = "offer-open"
        session = self.start_session(key, agent)
        for name, argv in self.agent_calls(agent):
            with self.subTest(call=name):
                result, axi = self.call(root, *argv)
                self.assert_offers(result, axi, "session-state",
                                   **{"--session": session, "--state": "working"})

    # -- silence --------------------------------------------------------------

    def test_a_session_silent_under_half_the_time_is_not_warned_and_over_half_is(self):
        key, root = self.new_project()
        for silent, warned in ((HALF_S - 10, 0), (HALF_S + 10, 1)):
            with self.subTest(silent_s=silent):
                agent = f"silent-{int(silent)}"
                session = self.start_session(key, agent, silent_s=silent)
                result, axi = self.call(root, "register", "--agent", agent, "--role", "report")
                self.assertEqual(result.returncode, 0, why(result, axi))
                self.assertEqual(len(silence_warnings(axi, session)), warned, why(result, axi))

    def test_a_project_with_thresholds_of_its_own_warns_by_them(self):
        key, root = self.new_project(liveness={"t1_ms": 20_000, "t2_ms": 60_000,
                                               "t3_ms": 120_000})
        for silent, warned in ((25, 0), (40, 1)):
            with self.subTest(silent_s=silent):
                agent = f"own-{silent}"
                session = self.start_session(key, agent, silent_s=silent)
                result, axi = self.call(root, "register", "--agent", agent, "--role", "report")
                self.assertEqual(len(silence_warnings(axi, session)), warned, why(result, axi))

    def test_an_orchestrators_silent_session_is_never_warned(self):
        key, root = self.new_project()
        for name, role, actor in (("by its role", "ORCHESTRATOR", None),
                                  ("by its actor", "report", "orchestrator")):
            with self.subTest(orchestrator=name):
                agent = f"orchestrator-{role}-{actor}"
                session = self.start_session(key, agent, role=role, actor=actor,
                                             silent_s=DEFAULT_LOST_AFTER_S + 100)
                result, axi = self.call(root, "register", "--agent", agent, "--role", role)
                self.assertEqual(result.returncode, 0, why(result, axi))
                self.assertEqual(silence_warnings(axi, session), [], why(result, axi))

    def test_running_the_command_the_warning_names_puts_it_right(self):
        key, root = self.new_project()
        agent = "put-right"
        session = self.start_session(key, agent, silent_s=HALF_S + 30)
        result, axi = self.call(root, "--agent", agent)
        warned = silence_warnings(axi, session)
        self.assertEqual(len(warned), 1, why(result, axi))
        result, reported = self.call(root, "session-state", "--session", session,
                                     "--state", "working")
        self.assertIs(reported.get("ok"), True, why(result, reported))
        result, axi = self.call(root, "--agent", agent)
        self.assertEqual(result.returncode, 0, why(result, axi))
        self.assertEqual(silence_warnings(axi, session), [], why(result, axi))

    def test_a_session_the_board_took_for_lost_is_told_so_and_the_command_brings_it_back(self):
        key, root = self.new_project()
        agent = "taken-for-lost"
        session = self.start_session(key, agent, silent_s=DEFAULT_LOST_AFTER_S + 30)
        self.assertEqual(self.session_status(key, session), "abandoned")
        result, axi = self.call(root, "--agent", agent)
        warned = silence_warnings(axi, session)
        self.assertEqual(len(warned), 1, why(result, axi))
        self.assertIn("lost", warned[0].lower(), warned[0])
        result, reported = self.call(root, "session-state", "--session", session,
                                     "--state", "working")
        self.assertIs(reported.get("ok"), True, why(result, reported))
        self.assertEqual(self.session_status(key, session), "open")

    def test_a_run_is_warned_of_the_silence_before_it(self):
        key, root = self.new_project()
        agent = "silent-runner"
        session = self.start_session(key, agent, silent_s=HALF_S + 30)
        result, axi = self.call(root, "test", "--agent", agent, "--tests", "tests.test_tiny")
        self.assertEqual(result.returncode, 0, why(result, axi))
        self.assertTrue(axi.get("events"), f"the run was filed: {why(result, axi)}")
        self.assertEqual(len(silence_warnings(axi, session)), 1, why(result, axi))
        # The run was a sign of life: the board reads the session live again.
        self.assertEqual(self.session_status(key, session), "open")

    def test_a_gate_over_several_suites_warns_of_the_silence_before_it_once(self):
        # The gate runs each declared suite and takes in each one's warnings;
        # its answer still warns of the silence once, whatever seconds each
        # suite's own answer counted (the first suite takes over a second).
        key, root = self.new_project()
        for tier, body in (("unit", "import time\n        time.sleep(1.5)\n"), ("integration", "")):
            folder = root / "tests" / tier
            folder.mkdir()
            (folder / "__init__.py").write_text("", encoding="utf-8")
            (folder / f"test_{tier}.py").write_text(
                "import unittest\n\n\nclass SuiteTest(unittest.TestCase):\n"
                f"    def test_passes(self):\n        {body}        self.assertTrue(True)\n",
                encoding="utf-8")
        with (root / "crucible.toml").open("a", encoding="utf-8") as toml:
            for tier in ("unit", "integration"):
                toml.write(f'\n[targets."{tier}"]\nframework = "unittest"\n'
                           f'start_dir = "tests/{tier}"\n')
        agent = "silent-gate"
        session = self.start_session(key, agent, silent_s=HALF_S + 30)
        result, axi = self.call(root, "pre-merge-gate", "--agent", agent)
        self.assertEqual(result.returncode, 0, why(result, axi))
        silent = [w for w in axi.get("warnings") or []
                  if isinstance(w, dict) and w.get("code") == "session-silent"]
        self.assertEqual(len(silent), 1, why(result, axi))
        self.assertEqual(len(silence_warnings(axi, session)), 1, why(result, axi))

    # -- the board's clock, never the client's ------------------------------

    def skewed_clock(self, skew_s):
        """An environment whose python clock runs `skew_s` off the real one
        (a `sitecustomize` on `PYTHONPATH`), as a client's machine may."""
        site = Path(tempfile.mkdtemp(prefix="skewed-clock-"))
        self.addCleanup(shutil.rmtree, site, True)
        (site / "sitecustomize.py").write_text(
            "import time\n_real = time.time\n"
            f"time.time = lambda: _real() + {float(skew_s)!r}\n", encoding="utf-8")
        return {"PYTHONPATH": str(site)}

    def test_a_client_clock_an_hour_ahead_never_warns_a_session_that_just_reported(self):
        key, root = self.new_project()
        agent = "clock-ahead"
        session = self.start_session(key, agent)
        result, axi = self.call(root, "register", "--agent", agent, "--role", "report",
                                env_extra=self.skewed_clock(3600))
        self.assertEqual(result.returncode, 0, why(result, axi))
        self.assertEqual(silence_warnings(axi, session), [], why(result, axi))
        result, home = self.call(root, "--agent", agent, env_extra=self.skewed_clock(3600))
        self.assertIn((home.get("caller") or {}).get("silentFor"), (0, 1, 2), why(result, home))

    def test_a_client_clock_an_hour_behind_still_warns_a_session_the_board_saw_go_quiet(self):
        key, root = self.new_project()
        agent = "clock-behind"
        session = self.start_session(key, agent, silent_s=HALF_S + 30)
        result, axi = self.call(root, "register", "--agent", agent, "--role", "report",
                                env_extra=self.skewed_clock(-3600))
        self.assertEqual(result.returncode, 0, why(result, axi))
        self.assertEqual(len(silence_warnings(axi, session)), 1, why(result, axi))

    # -- an id a shell would mangle ---------------------------------------------

    def run_as_printed(self, root, line):
        """The command `line` names (up to ` — `), split as a shell splits it
        and run as it stands."""
        head = str(line).partition(" — ")[0].strip()
        try:
            words = shlex.split(head)
        except ValueError as unbalanced:
            self.fail(f"a shell cannot split `{head}`: {unbalanced}")
        return self.call(root, *words)

    def test_an_agent_whose_id_a_shell_would_mangle_reports_by_the_lines_as_printed(self):
        for agent in ('q"$(x) y', "-lead"):
            with self.subTest(agent=agent):
                key, root = self.new_project()
                result, axi = self.call(root, "register", f"--agent={agent}", "--role", "report")
                self.assertEqual(result.returncode, 0, why(result, axi))
                start = [line for line in axi.get("help") or []
                         if str(line).startswith("session-start")]
                self.assertEqual(len(start), 1, why(result, axi))
                result, started = self.run_as_printed(root, start[0])
                self.assertIs(started.get("ok"), True, why(result, started))
                sessions = self.request("GET", f"/api/v2/projects/{key}/sessions")["sessions"]
                self.assertEqual([s["agentId"] for s in sessions], [agent], sessions)
                result, axi = self.call(root, "register", f"--agent={agent}", "--role", "report")
                working = [line for line in axi.get("help") or []
                           if str(line).startswith("session-state")]
                self.assertEqual(len(working), 1, why(result, axi))
                result, reported = self.run_as_printed(root, working[0])
                self.assertIs(reported.get("ok"), True, why(result, reported))
                self.assertEqual(self.session_status(key, sessions[0]["id"]), "open")


if __name__ == "__main__":
    unittest.main()
