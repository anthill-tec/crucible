"""A refused answer says whether to send the same call again, as it is, on
real sockets and a real board: the field `resend` beside `error`, on all
seven clients and every command they have.

The feature: a caller that got `ok: false` reads `resend` to know whether
sending the same call again helps (`yes`: it never arrived, or the board was
busy and kept nothing, or only a read failed), is useless (`no`: the call was
wrong, refused by the client before anything was sent, refused by the board,
or its run was filed), or may store it twice (`check`: a write was sent and
its answer was lost, or a command of several calls stored one and a later one
failed). The rule is `tests/client/resend_faults.py`'s `expected_resend`,
read from what the proxy in front of the board saw.

Why no fake can prove it: what a client takes for a refused connection, an
unknown host, a connection closed with no answer, an answer cut short or held
past its bound is the operating system's and `http.client`'s own, on a real
socket; a busy answer is SQLite's own, from a real store another connection
holds; and whether a cut command stored something is what the real board
holds. The unit module of the same name holds the same table at the
transport seam, the faults a socket cannot make on demand (a connect that
timed out, a write's read that timed out) included.

What it covers:

- the table, row by row, for one verb of each kind (a session verb, `quota`,
  `orchestrator-event`, `auto-ingest`, `test`, a plan verb, a queue verb, a
  read), on all seven clients;
- a read held unanswered past its bound, and a store held by another process;
- every verb of every client, walked from its own parser: a wrong call of
  it, and a call of it to a board never reached, one that refuses everything
  and one that answers nothing, each carry a word true to what happened;
- the commands of several calls, cut at each call;
- a run filed, a run whose filing failed, a gate stopped before sending;
- three faults found on the way: `cycle-add`'s and `cycle-done`'s refusals
  carry the board's words, a `milestone` refused by the board is not read as
  an unreachable board, and the lines that offer `abort`, `cycle-skip` and
  `cycle-add` run as named.

THE COST: one scratch board; the seven clients run at once, each in a thread
of its own, so each part costs about as long as its slowest client.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_a_refused_answer_says_whether_to_send_it_again
"""

import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from tests.client import client_fleet_envelope_census_helpers as census
from tests.client.client_cadence_settings import launcher_command
from tests.client.command_walk import (
    AGENT,
    COMMIT,
    CR,
    CYCLE_ACTIVE_STEPS,
    ORCHESTRATOR,
    PLAN_OPEN_STEPS,
    RELEASE,
    ClientWalk,
    NamedCommand,
    added_verb_environment,
    client_verbs,
    help_lines,
    named_commands,
    read_envelope,
    server_addresses,
)
from tests.client.project_create_harness import (
    CLIENT_SCRIPTS,
    ScratchFleet,
    closed_port_url,
)
from tests.client.real_board import RealBoard
from tests.client.resend_faults import (
    BUSY_BODY,
    CUT,
    DROP,
    FORWARD,
    FORWARD_DROP,
    HANG,
    NOT_JSON,
    REFUSAL_BODY,
    STATUS,
    STORED,
    FaultProxy,
    StoreLock,
    expected_resend,
    fault_everything,
)
from tests.client.session_report_board import human_lines
from tests.client.stand_in_dispatcher import write_junit

#: A refusal of the board's whose `help` names its addresses.
ADDRESSED_REFUSAL = {
    "ok": False,
    "error": "no plan 999 in this project",
    "help": ["GET /api/v2/projects/<key>/plans?cr=<cr> — the plans of a CR",
             "check the planId and cycleId in the PATCH path "
             "/api/v2/plans/<planId>/cycles/<cycleId>"],
}

#: Words of that help that no channel of a client may print.
BOARD_HELP_WORDS = ("PATCH path", "/plans?cr=", "the plans of a CR")

_PLAIN_ERROR = re.compile(r" error=(.*)$")

#: An address no resolver knows.
UNKNOWN_HOST = "http://resend-board.invalid:4999"

#: What a stack's own `test` needs to get as far as its run.
TEST_NEEDS = {"rust": ("--crate", "walk"), "eda": ("--tests", "walk_test")}

QUOTA = ["quota", "--agent", ORCHESTRATOR, "--provider", "anthropic", "--plan", "max",
         "--window", "week", "--used-percent", "37.5", "--resets-at", "1798761600000"]

#: The rows a socket makes: a project pointed at an address (`("url", …)`), or
#: what the proxy does to every request.
SOCKET_ROWS = {
    "a port nobody holds": ("url", None),
    "an unknown host": ("url", UNKNOWN_HOST),
    "a busy board (503)": (STATUS, 503, BUSY_BODY),
    "a 409": (STATUS, 409, REFUSAL_BODY),
    "a 500": (STATUS, 500, {"ok": False, "error": "a scripted 500"}),
    "a connection closed with no answer": DROP,
    "an answer lost after the board took the call": FORWARD_DROP,
    "an answer cut short": CUT,
    "an answer that is no JSON": NOT_JSON,
}

#: The causes a plan-change record takes (`CHANGE_CAUSES`, src/v2.ts).
CAUSES = ("spec-design", "gap-analysis")

#: What says to check whether the board runs.
SAYS_CHECK_IT_RUNS = ("is running", "is reachable", "running / reachable")

#: The verb given to one client after this module was written.
ADDED_VERB = "widget-sweep"


def kinds(stack, ctx):
    """One call of each kind, `{kind: argv}`, in project `ctx`."""
    return {
        "a session verb": ["session-state", "--agent", AGENT, "--state", "working"],
        "quota": QUOTA,
        "orchestrator-event": ["orchestrator-event", "--agent", ORCHESTRATOR, "--type",
                               "note", "--text", "resend"],
        "auto-ingest": ["auto-ingest", "--agent", AGENT, "--reports", ctx["reports"]],
        "test": ["test", "--agent", AGENT, *TEST_NEEDS.get(stack, ())],
        "a plan verb": ["cycle-activate", ctx.get("cycle", "1"), "--agent", ORCHESTRATOR],
        "a queue verb": ["cr-plan", "--cr", "WALK-2", "--release", RELEASE, "--wave", "1",
                         "--title", "resend", "--agent", ORCHESTRATOR],
        "a read": ["history"],
    }


def _cycle_done(walk, ctx):
    walk.setup(ctx, "cycle-done", ctx["cycle"], "--agent", ORCHESTRATOR)


def filed(axi):
    events = axi.get("events")
    return bool(isinstance(events, list) and events)


#: The clients whose `test`, its filing refused, leaves its reports in a
#: folder: bun, mvn and arduino file reports in one shot. python and rust
#: stream theirs, go opens its run before testing, and eda's case files a
#: compile record: none of them leaves a report to file again.
LEAVE_A_REPORT_FOLDER = ("bun", "mvn", "arduino")


def is_caller_session_read(attempt):
    """Whether `attempt` is the caller's session read, a GET of
    `/api/v2/projects/<key>/sessions` carrying `newestOf`."""
    method, _cls, path = attempt[0], attempt[1], attempt[2]
    route, _sep, query = str(path).partition("?")
    return (method == "GET" and route.startswith("/api/v2/projects/")
            and route.endswith("/sessions") and "newestOf=" in query)


def describe(stack, label, argv, code, axi, attempts=None):
    return (f"{stack} [{label}] `{' '.join(argv)}` exit={code} resend={axi.get('resend')!r} "
            f"ok={axi.get('ok')!r} error={str(axi.get('error'))[:300]!r} "
            f"help={help_lines(axi)!r} requests={attempts!r}")


class Outcome:
    """One call and what it answered."""

    def __init__(self, stack, label, argv, code, axi, attempts=None, expected=None):
        self.stack, self.label, self.argv = stack, label, list(argv)
        self.code, self.axi, self.attempts, self.expected = code, axi, attempts, expected
        self.ctx = {}
        self.board_error = None

    def where(self):
        return describe(self.stack, self.label, self.argv, self.code, self.axi, self.attempts)


class ARefusedAnswerSaysWhetherToSendItAgainOnARealBoardTest(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        bun = shutil.which("bun")
        if bun is None:
            raise RuntimeError("bun is required to boot the real board")
        cls.cleanups = []
        try:
            cls.board = RealBoard(bun, "resend")
            cls.cleanups.append(cls.board.close)
            cls.fleet = ScratchFleet(cls.board.base)
            cls.cleanups.append(cls.fleet.close)
            cls.fake_bin = census._build_fake_bin_dir()
            cls.cleanups.append(lambda: shutil.rmtree(cls.fake_bin, ignore_errors=True))
            cls.walks = {}
            for stack in CLIENT_SCRIPTS:
                script = cls.fleet.script(stack)
                cls.walks[stack] = ClientWalk(stack, script, client_verbs(stack, script),
                                              cls.board, cls.fake_bin)
                cls.cleanups.append(cls.walks[stack].close)
        except BaseException:
            cls.tearDownClass()
            raise

    @classmethod
    def tearDownClass(cls):
        for cleanup in reversed(cls.cleanups):
            cleanup()
        cls.cleanups = []

    # -- helpers ----------------------------------------------------------------

    def proxy(self, plan=None, stop_after_fault=False):
        proxy = FaultProxy(self.board.base, plan=plan, stop_after_fault=stop_after_fault)
        self.addCleanup(proxy.close)
        return proxy

    @staticmethod
    def point(walk, ctx, url):
        census.declare_and_require_board(Path(ctx["dir"]), url, f"the {walk.stack} resend test")

    def state(self, walk, url, steps=CYCLE_ACTIVE_STEPS, agent=True, label="resend"):
        """A fresh project put through `steps` (and `AGENT` registered to its
        cycle) on the real board, then pointed at `url`."""
        ctx = walk.project(label)
        for step in steps:
            step(walk, ctx)
        if agent and "cycle" in ctx:
            walk.setup(ctx, "register", "--agent", AGENT, "--role", "RED", "--cycle", ctx["cycle"])
        ctx["reports"] = str(write_junit(Path(ctx["dir"]) / "reports", [("a_test_passes", "pass")]))
        self.point(walk, ctx, url)
        return ctx

    @staticmethod
    def call(walk, ctx, argv, env=None):
        code, axi, _seconds = walk.call(ctx, walk.with_project_dir(argv[0], list(argv), ctx), env=env)
        return code, axi

    @staticmethod
    def short_read_call(walk, ctx, argv):
        """`argv` with the read bound at its shortest (1 s)."""
        full = walk.with_project_dir(argv[0], list(argv), ctx)
        result = subprocess.run(launcher_command(walk.script, *full, read_timeout_seconds=1.0),
                                cwd=ctx["dir"], env=walk.environment(), capture_output=True,
                                text=True, timeout=90, stdin=subprocess.DEVNULL)
        return result.returncode, read_envelope(result.stdout)

    def each_client(self, job):
        """`job(stack, walk)` for every client at once; its outcomes, flat."""
        with ThreadPoolExecutor(max_workers=len(self.walks)) as pool:
            futures = [pool.submit(job, stack, walk) for stack, walk in self.walks.items()]
            return [outcome for future in futures for outcome in future.result()]

    def assert_words(self, outcomes):
        """Each outcome refused, with the word it expects; every miss named."""
        misses = [o.where() + f" — expected resend={o.expected!r}" for o in outcomes
                  if o.axi.get("ok") is True or o.axi.get("resend") != o.expected]
        self.assertEqual(misses, [], f"{len(misses)} of {len(outcomes)}:\n" + "\n".join(misses))

    # -- 1. the table, row by row ------------------------------------------------

    def test_the_table_row_by_row_for_one_verb_of_each_kind_on_real_sockets(self):
        def job(stack, walk):
            proxy = FaultProxy(self.board.base)
            try:
                ctx = self.state(walk, proxy.url)
                dead = self.state(walk, closed_port_url(), steps=(), agent=False)
                unknown = self.state(walk, UNKNOWN_HOST, steps=(), agent=False)
                outcomes = []
                for row, how in SOCKET_ROWS.items():
                    where = (dead if how[1] is None else unknown) if how[0] == "url" else ctx
                    if where is ctx:
                        proxy.plan = fault_everything(how)
                    for kind, argv in kinds(stack, where).items():
                        since = proxy.mark()
                        code, axi = self.call(walk, where, argv)
                        attempts = proxy.attempts(since) if where is ctx else None
                        expected = ("yes" if where is not ctx else
                                    expected_resend(attempts, filed=filed(axi)))
                        outcomes.append(Outcome(stack, f"{row}, {kind}", argv, code, axi,
                                                attempts, expected))
                return outcomes
            finally:
                proxy.close()

        self.assert_words(self.each_client(job))

    def test_a_read_held_unanswered_past_its_bound_says_yes(self):
        def job(stack, walk):
            proxy = FaultProxy(self.board.base)
            try:
                ctx = self.state(walk, proxy.url)
                proxy.plan = fault_everything(HANG)
                outcomes = []
                for kind in ("a read", "a plan verb"):
                    argv = kinds(stack, ctx)[kind]
                    since = proxy.mark()
                    code, axi = self.short_read_call(walk, ctx, argv)
                    attempts = proxy.attempts(since)
                    outcomes.append(Outcome(stack, f"held, {kind}", argv, code, axi, attempts,
                                            "yes"))
                return outcomes
            finally:
                proxy.close()

        outcomes = self.each_client(job)
        for outcome in outcomes:
            # Only reads were held: the bound is a read's.
            self.assertEqual({m for m, _c, _p in outcome.attempts}, {"GET"}, outcome.where())
        self.assert_words(outcomes)

    def test_a_store_another_process_holds_answers_busy_and_says_yes(self):
        db = Path(self.board.tmpdir) / "crucible.db"
        outcomes = []
        for stack, walk in self.walks.items():
            proxy = self.proxy()
            ctx = self.state(walk, proxy.url, steps=(), agent=False)
            for argv in (["orchestrator-event", "--agent", ORCHESTRATOR, "--type", "note",
                          "--text", f"held {stack}"],
                         QUOTA,
                         ["register", "--agent", f"held-{stack}", "--role", "ORCHESTRATOR"]):
                since = proxy.mark()
                lock = StoreLock(db)
                try:
                    code, axi = self.call(walk, ctx, argv)
                finally:
                    lock.release()
                attempts = proxy.attempts(since)
                outcome = Outcome(stack, "a store held", argv, code, axi, attempts, "yes")
                # The board itself answered busy: no scripted 503.
                self.assertIn(503, [s for _m, _p, s, _a in proxy.answers(since)], outcome.where())
                outcomes.append(outcome)
        self.assert_words(outcomes)

    # -- runs and gates ------------------------------------------------------------

    def test_a_run_filed_whose_tests_failed_is_accepted_and_carries_no_resend(self):
        def job(stack, walk):
            ctx = self.state(walk, self.board.base)
            folder = write_junit(Path(ctx["dir"]) / "failing",
                                 [("a_test_passes", "pass"), ("a_test_fails", "fail")])
            argv = ["auto-ingest", "--agent", AGENT, "--reports", str(folder)]
            code, axi = self.call(walk, ctx, argv)
            return [Outcome(stack, "a failing run filed", argv, code, axi)]

        for outcome in self.each_client(job):
            with self.subTest(client=outcome.stack):
                self.assertTrue(filed(outcome.axi), outcome.where())
                self.assertIs(outcome.axi.get("ok"), True, outcome.where())
                self.assertNotIn("resend", outcome.axi, outcome.where())

    def test_a_gate_filed_whose_tests_failed_says_no(self):
        # Sending it again would count its runs twice. Python's gate runs the
        # project's own unittest suite, so a failing test is real.
        walk = self.walks["python"]
        ctx = self.state(walk, self.board.base)
        (Path(ctx["dir"]) / "tests" / "test_fails.py").write_text(
            "import unittest\n\n\nclass AFailingTest(unittest.TestCase):\n"
            "    def test_fails(self):\n        self.assertEqual(1, 2)\n", encoding="utf-8")
        argv = ["pre-merge-gate", "--agent", ORCHESTRATOR, "--cycle", ctx["cycle"]]
        code, axi = self.call(walk, ctx, argv)
        outcome = Outcome("python", "a failing gate filed", argv, code, axi, None, "no")
        self.assertTrue(filed(axi), outcome.where())
        self.assert_words([outcome])

    def test_a_run_whose_tests_ran_and_whose_filing_was_busy_says_yes_and_names_its_folder(self):
        def busy_runs(index, method, path):
            if method == "POST" and path.startswith("/api/v2/runs"):
                return (STATUS, 503, BUSY_BODY)
            return FORWARD

        def job(stack, walk):
            proxy = FaultProxy(self.board.base, plan=busy_runs)
            try:
                ctx = self.state(walk, proxy.url)
                argv = kinds(stack, ctx)["test"]
                since = proxy.mark()
                code, axi = self.call(walk, ctx, argv)
                outcome = Outcome(stack, "tests ran, filing busy", argv, code, axi,
                                  proxy.attempts(since), "yes")
                outcome.ctx = ctx
                return [outcome]
            finally:
                proxy.close()

        outcomes = self.each_client(job)
        self.assert_words(outcomes)
        for outcome in outcomes:
            with self.subTest(client=outcome.stack):
                # The board stored nothing of the run.
                self.assertEqual([a for a in outcome.attempts or ()
                                  if a[0] == "POST" and a[2].startswith("/api/v2/runs")
                                  and a[1] == STORED], [], outcome.where())
                commands = [c for c in named_commands(help_lines(outcome.axi),
                                                      self.walks[outcome.stack].verbs)
                            if c.verb == "auto-ingest"]
                if outcome.stack not in LEAVE_A_REPORT_FOLDER:
                    # A run that left no report folder names none: there is
                    # nothing to file, and the command is run again.
                    self.assertEqual(commands, [], outcome.where())
                    self.assertNotIn("--reports", " ".join(help_lines(outcome.axi)),
                                     outcome.where())
                    continue
                self.assertEqual(len(commands), 1, outcome.where())
                words = list(commands[0].words)
                self.assertIn("--reports", words, outcome.where())
                folder = Path(words[words.index("--reports") + 1])
                if not folder.is_absolute():
                    folder = Path(outcome.ctx["dir"]) / folder
                self.assertTrue(folder.is_dir(), outcome.where())
                self.assertTrue(any(p.suffix == ".xml" for p in folder.rglob("*")), outcome.where())

    def test_a_gate_stopped_before_anything_was_sent_says_no(self):
        def job(stack, walk):
            proxy = FaultProxy(self.board.base)
            try:
                ctx = self.state(walk, proxy.url)
                argv = ["pre-merge-gate", "--agent", ORCHESTRATOR, "--scope"]
                since = proxy.mark()
                code, axi = self.call(walk, ctx, argv)
                outcome = Outcome(stack, "a scoped gate refused", argv, code, axi,
                                  proxy.attempts(since), "no")
                return [outcome]
            finally:
                proxy.close()

        outcomes = self.each_client(job)
        for outcome in outcomes:
            self.assertEqual([a for a in outcome.attempts or () if a[0] != "GET"], [],
                             outcome.where())
        self.assert_words(outcomes)

    # -- 4. the commands of several calls, cut at each call -------------------------

    def cut_each_call(self, walk, argv, steps, fresh_each, agent=True):
        """`argv` run once whole, then cut at each of its calls in turn: the
        call refused (never arrived) and the call taken with its answer lost;
        each cut ends the board for the rest of the command. A fresh project
        for each run when `fresh_each`. `argv` may be a function of the
        project."""
        make = argv if callable(argv) else (lambda _ctx: argv)
        whole_proxy = self.proxy()
        ctx = self.state(walk, whole_proxy.url, steps=steps, agent=agent)
        argv = make(ctx)
        code, axi = self.call(walk, ctx, argv)
        calls = whole_proxy.routes()
        self.assertIs(axi.get("ok"), True, describe(walk.stack, "whole", argv, code, axi, calls))
        outcomes = []
        for k in range(len(calls)):
            for cut in ("refused", "lost"):
                if cut == "refused":
                    proxy = self.proxy()
                    proxy.stop_after_index = k - 1
                else:
                    proxy = self.proxy(plan=lambda i, m, p, k=k: FORWARD_DROP if i >= k else FORWARD,
                                       stop_after_fault=True)
                if fresh_each:
                    ctx = self.state(walk, proxy.url, steps=steps, agent=agent)
                    argv = make(ctx)
                else:
                    self.point(walk, ctx, proxy.url)
                if cut == "refused" and k == 0:
                    proxy.stop_listening()
                code, axi = self.call(walk, ctx, argv)
                attempts = proxy.attempts()
                if axi.get("ok") is True:
                    continue  # the command took the cut in its stride: nothing owed
                # Every call after the cut was refused, unseen.
                expected = expected_resend(attempts, filed=filed(axi), unseen_failure=True)
                outcomes.append(Outcome(walk.stack, f"cut at call {k} of {calls}, {cut}", argv,
                                        code, axi, attempts, expected))
        return outcomes

    def test_a_run_cut_at_each_of_its_calls_says_what_its_calls_stored(self):
        walk = self.walks["python"]
        outcomes = self.cut_each_call(walk, ["test", "--agent", AGENT], CYCLE_ACTIVE_STEPS, False)
        self.assertNotEqual(outcomes, [])
        self.assert_words(outcomes)

    def test_an_ingest_cut_at_each_of_its_calls_says_what_its_calls_stored(self):
        walk = self.walks["python"]
        folder = write_junit(Path(tempfile.mkdtemp(prefix="resend-cut-")) / "r",
                             [("a_test_passes", "pass")])
        self.addCleanup(shutil.rmtree, folder.parent, True)
        outcomes = self.cut_each_call(walk, ["auto-ingest", "--agent", AGENT, "--reports",
                                             str(folder)], CYCLE_ACTIVE_STEPS, False)
        self.assertNotEqual(outcomes, [])
        self.assert_words(outcomes)

    def test_the_gate_cut_at_each_of_its_calls_says_what_its_calls_stored(self):
        walk = self.walks["python"]
        outcomes = self.cut_each_call(
            walk, lambda ctx: ["pre-merge-gate", "--agent", ORCHESTRATOR, "--cycle", ctx["cycle"]],
            CYCLE_ACTIVE_STEPS, False)
        self.assertNotEqual(outcomes, [])
        self.assert_words(outcomes)

    def test_cr_close_cut_at_each_of_its_calls_says_what_its_calls_stored(self):
        walk = self.walks["python"]
        outcomes = self.cut_each_call(
            walk, ["cr-close", "--commit", COMMIT, "--cr", CR, "--accept-failing-gate",
                   "the cut", "--agent", ORCHESTRATOR], CYCLE_ACTIVE_STEPS + (_cycle_done,), True,
            agent=False)
        self.assertNotEqual(outcomes, [])
        self.assert_words(outcomes)

    def test_plan_file_cut_at_each_of_its_calls_says_what_its_calls_stored(self):
        walk = self.walks["python"]
        planned = PLAN_OPEN_STEPS[:3]  # registered, a release proposed, the CR planned
        outcomes = self.cut_each_call(
            walk, ["plan-file", "--cr", CR, "--cycle", "a", "--cycle-kind", "red-green",
                   "--release", RELEASE, "--wave", "1", "--title", "the cut",
                   "--agent", ORCHESTRATOR], planned, True)
        self.assertNotEqual(outcomes, [])
        self.assert_words(outcomes)

    # -- 2. every verb of every client -------------------------------------------

    def test_every_verb_of_every_client_says_whether_to_send_it_again(self):
        site = tempfile.mkdtemp(prefix="resend-added-verb-")
        self.addCleanup(shutil.rmtree, site, True)
        added_env = added_verb_environment(site, ADDED_VERB)

        def job(stack, walk):
            env = added_env if stack == "python" else None
            verbs = (client_verbs(stack, walk.script, added_verb=ADDED_VERB)
                     if stack == "python" else walk.verbs)
            refusing = self.proxy(plan=fault_everything((STATUS, 409, REFUSAL_BODY)))
            silent = self.proxy(plan=fault_everything(DROP))
            dead = self.state(walk, closed_port_url(), steps=(), agent=False, label="dead")
            refused = self.state(walk, refusing.url, steps=(), agent=False, label="refusing")
            lost = self.state(walk, silent.url, steps=(), agent=False, label="silent")
            outcomes = []
            for verb in sorted(verbs):
                wrong = walk.with_project_dir(verb, [verb, "--no-such-option"], dead)
                code, axi, _s = walk.call(dead, wrong, env=env)
                outcomes.append(Outcome(stack, "a wrong call", wrong, code, axi, None, "no"))
                if verb == ADDED_VERB:
                    continue
                command = NamedCommand(verb, (verb,))
                for label, ctx, proxy in (("a board never reached", dead, None),
                                          ("a board that refuses everything", refused, refusing),
                                          ("a board that answers nothing", lost, silent)):
                    argv = walk.runnable(command, ctx, ORCHESTRATOR)
                    since = proxy.mark() if proxy else 0
                    code, axi, _s = walk.call(ctx, argv, env=env)
                    if axi.get("ok") is True:
                        continue
                    attempts = proxy.attempts(since) if proxy else None
                    if proxy is None:
                        # Nothing could arrive: never `check`.
                        expected = axi.get("resend") if axi.get("resend") in ("yes", "no") \
                            else "yes or no"
                    elif proxy is refusing:
                        expected = "no"
                    else:
                        # The caller's session read is no part of the command:
                        # it never decides the word.
                        expected = expected_resend(
                            [a for a in attempts or () if not is_caller_session_read(a)],
                            filed=filed(axi))
                    outcomes.append(Outcome(stack, label, argv, code, axi, attempts, expected))
            return outcomes

        started = time.monotonic()
        outcomes = self.each_client(job)
        seconds = time.monotonic() - started
        walked = {(o.stack, o.argv[0]) for o in outcomes}
        for stack, walk in self.walks.items():
            self.assertEqual({v for s, v in walked if s == stack} - {ADDED_VERB}, set(walk.verbs),
                             stack)
        self.assertIn(("python", ADDED_VERB), walked)
        self.assert_words(outcomes)
        self.assertLess(seconds, 600, f"the walk over every verb took {seconds:.0f} s")

    # -- 5. three faults found on the way ---------------------------------------------

    def run_line(self, walk, ctx, line):
        """The command `line` names, run as named: its placeholders filled,
        what the verb requires added, a cause from the record's own two."""
        commands = named_commands([line], walk.verbs)
        self.assertEqual(len(commands), 1, line)
        argv = walk.runnable(commands[0], ctx, ORCHESTRATOR)
        if "--cause" in argv:
            at = argv.index("--cause") + 1
            if argv[at] not in CAUSES:
                given = [c for c in CAUSES if c in argv[at]]
                argv[at] = given[0] if given else CAUSES[0]
        code, axi, _s = walk.call(ctx, argv)
        return argv, code, axi

    def lines_naming(self, walk, axi, verb):
        return [c.line for c in named_commands(help_lines(axi), walk.verbs) if c.verb == verb]

    def test_a_cycle_add_or_cycle_done_the_board_refuses_carries_the_boards_words(self):
        def job(stack, walk):
            proxy = FaultProxy(self.board.base)
            try:
                ctx = self.state(walk, proxy.url)
                outcomes = []
                for label, argv in (
                        ("cycle-add before a done VERIFY",
                         ["cycle-add", "fx", "--plan", ctx["plan"], "--kind", "fix",
                          "--agent", ORCHESTRATOR]),
                        ("cycle-done of a cycle already done", None)):
                    if argv is None:
                        self.call(walk, ctx, ["cycle-done", ctx["cycle"], "--agent", ORCHESTRATOR])
                        argv = ["cycle-done", ctx["cycle"], "--agent", ORCHESTRATOR]
                    since = proxy.mark()
                    code, axi = self.call(walk, ctx, argv)
                    refusals = [a for _m, _p, s, a in proxy.answers(since) if s and s >= 400]
                    outcome = Outcome(stack, label, argv, code, axi, proxy.attempts(since), "no")
                    outcome.board_error = (refusals[-1] or {}).get("error") if refusals else None
                    outcomes.append(outcome)
                return outcomes
            finally:
                proxy.close()

        outcomes = self.each_client(job)
        for outcome in outcomes:
            with self.subTest(client=outcome.stack, call=outcome.label):
                self.assertTrue(outcome.board_error, outcome.where())
                self.assertIn(outcome.board_error, str(outcome.axi.get("error") or ""),
                              outcome.where())
        self.assert_words(outcomes)

    def test_a_milestone_the_board_refuses_carries_its_words_and_is_not_read_as_unreachable(self):
        def job(stack, walk):
            proxy = FaultProxy(self.board.base)
            try:
                ctx = self.state(walk, proxy.url, steps=CYCLE_ACTIVE_STEPS[:1], agent=False)
                argv = ["milestone", "--type", "no-such-type", "--agent", ORCHESTRATOR]
                since = proxy.mark()
                code, axi = self.call(walk, ctx, argv)
                refusals = [a for _m, _p, s, a in proxy.answers(since) if s and s >= 400]
                outcome = Outcome(stack, "a milestone refused", argv, code, axi,
                                  proxy.attempts(since), "no")
                outcome.board_error = (refusals[-1] or {}).get("error") if refusals else None
                return [outcome]
            finally:
                proxy.close()

        outcomes = self.each_client(job)
        for outcome in outcomes:
            with self.subTest(client=outcome.stack):
                self.assertTrue(outcome.board_error, outcome.where())
                self.assertIn(outcome.board_error, str(outcome.axi.get("error") or ""),
                              outcome.where())
                self.assertEqual([line for line in help_lines(outcome.axi)
                                  if any(s in line for s in SAYS_CHECK_IT_RUNS)], [],
                                 outcome.where())
        self.assert_words(outcomes)

    def test_an_eda_compile_record_the_board_was_too_busy_to_take_carries_its_words(self):
        def busy_compile(index, method, path):
            if method == "POST" and path.startswith("/api/v2/runs"):
                return (STATUS, 503, BUSY_BODY)
            return FORWARD

        walk = self.walks["eda"]
        proxy = self.proxy(plan=busy_compile)
        ctx = self.state(walk, proxy.url)
        argv = kinds("eda", ctx)["test"]
        since = proxy.mark()
        code, axi = self.call(walk, ctx, argv)
        attempts = proxy.attempts(since)
        outcome = Outcome("eda", "a compile record refused busy", argv, code, axi, attempts,
                          "yes")
        self.assertIn(("POST", "busy", "/api/v2/runs/compile"),
                      [tuple(a) for a in attempts], outcome.where())
        self.assertIn(BUSY_BODY["error"], str(axi.get("error") or ""), outcome.where())
        self.assert_words([outcome])

    def test_the_lines_that_offer_abort_cycle_skip_and_cycle_add_run_as_named(self):
        def verify_done(walk, ctx):
            axi = walk.setup(ctx, "plan-file", "--cr", CR, "--cycle", "a", "--cycle-kind",
                             "red-green", "--cycle", "v", "--cycle-kind", "verify",
                             "--release", RELEASE, "--wave", "1", "--title", "the lines",
                             "--agent", ORCHESTRATOR)
            ctx["plan"] = str(axi.get("planId"))
            cycles = axi.get("cycles") or []
            ids = [str(c["id"]) for c in cycles] if isinstance(cycles, list) else []
            done = {}
            for cycle in ids:
                walk.setup(ctx, "cycle-activate", cycle, "--agent", ORCHESTRATOR)
                done = walk.setup(ctx, "cycle-done", cycle, "--agent", ORCHESTRATOR)
            ctx["cycle"] = ids[0]
            return done

        def fresh(walk, steps=CYCLE_ACTIVE_STEPS):
            return self.state(walk, self.board.base, steps=steps, agent=False, label="lines")

        def job(stack, walk):
            outcomes = []

            def ran(label, ctx, line):
                argv, code, axi = self.run_line(walk, ctx, line)
                outcomes.append(Outcome(stack, f"{label}: `{line}`", argv, code, axi))

            # abort, offered by a checkpoint, by a stop, and by plan-file's
            # refusal of a second CR on the lane
            for verb, argv in (("checkpoint", ["checkpoint", "--cr", CR, "--agent", ORCHESTRATOR]),
                               ("stop", ["stop", "--agent", ORCHESTRATOR]),
                               ("plan-file", ["plan-file", "--cr", "WALK-2", "--cycle", "a",
                                              "--cycle-kind", "red-green", "--agent",
                                              ORCHESTRATOR])):
                ctx = fresh(walk)
                _code, axi = self.call(walk, ctx, argv)
                lines = self.lines_naming(walk, axi, "abort")
                outcomes.append(Outcome(stack, f"{verb} offers abort", argv, _code, axi,
                                        expected=lines))
                for line in lines:
                    ran(f"after {verb}", fresh(walk) if line != lines[0] else ctx, line)
            # cycle-add after a done VERIFY, and cycle-skip after cycle-add
            ctx = fresh(walk, steps=CYCLE_ACTIVE_STEPS[:3])
            done = verify_done(walk, ctx)
            adds = self.lines_naming(walk, done, "cycle-add")
            outcomes.append(Outcome(stack, "cycle-done offers cycle-add", ["cycle-done"], 0,
                                    done, expected=adds))
            for line in adds:
                argv, code, axi = self.run_line(walk, ctx, line)
                outcomes.append(Outcome(stack, f"after cycle-done: `{line}`", argv, code, axi))
                if axi.get("id") is not None:
                    ctx["cycle"] = str(axi["id"])  # the cycle the answer added
                for skip in self.lines_naming(walk, axi, "cycle-skip"):
                    ran("after cycle-add", ctx, skip)
                if axi.get("ok") is True and not self.lines_naming(walk, axi, "cycle-skip"):
                    outcomes.append(Outcome(stack, "cycle-add offers cycle-skip", argv, code,
                                            axi, expected=[]))
            return outcomes

        outcomes = self.each_client(job)
        for outcome in outcomes:
            with self.subTest(client=outcome.stack, call=outcome.label):
                if outcome.expected is None:
                    self.assertIs(outcome.axi.get("ok"), True, outcome.where())
                else:
                    self.assertNotEqual(outcome.expected, [], outcome.where())

    # -- 6. what a refusal prints, and what helps after a failure ---------------------

    @staticmethod
    def call_whole(walk, ctx, argv):
        """`(exit, axi, stderr's own lines)` of `argv` run in `ctx`."""
        full = walk.with_project_dir(argv[0], list(argv), ctx)
        result = subprocess.run([sys.executable, str(walk.script), *full], cwd=ctx["dir"],
                                env=walk.environment(), capture_output=True, text=True,
                                timeout=180, stdin=subprocess.DEVNULL)
        return result.returncode, read_envelope(result.stdout), human_lines(result.stderr)

    def test_every_verb_refused_with_the_boards_addresses_prints_none_of_them_on_stderr(self):
        # The board's words, never its addresses or its help, on stderr as on
        # stdout: the plain line's `error=` is the envelope's `error`. The
        # plain line is the verb's own (`<verb>: ok=False …`); another line
        # (`pre-merge-gate milestone: …`) reports another post, and holds no
        # address either.
        def job(stack, walk):
            proxy = self.proxy(plan=fault_everything((STATUS, 404, ADDRESSED_REFUSAL)))
            ctx = self.state(walk, proxy.url, steps=(), agent=False, label="addressed")
            outcomes = []
            for verb in sorted(walk.verbs):
                argv = walk.runnable(NamedCommand(verb, (verb,)), ctx, ORCHESTRATOR)
                since = proxy.mark()
                code, axi, err = self.call_whole(walk, ctx, argv)
                if axi.get("ok") is True or not proxy.attempts(since):
                    continue
                text = "\n".join(err)
                wrong = server_addresses(text) + [w for w in BOARD_HELP_WORDS if w in text]
                plain = [m.group(1) for line in err
                         if line.startswith(f"{axi.get('verb')}:") and "ok=False" in line
                         for m in [_PLAIN_ERROR.search(line)] if m]
                wrong += [f"error={said!r}" for said in plain
                          if said != str(axi.get("error"))]
                outcome = Outcome(stack, "refused with the board's addresses", argv, code, axi)
                outcomes.append((outcome, wrong, text[-600:]))
            return outcomes

        outcomes = self.each_client(job)
        for stack in self.walks:
            with self.subTest(client=stack):
                mine = [o for o in outcomes if o[0].stack == stack]
                self.assertGreater(len(mine), 10, f"{stack}: verbs that reached the board")
                wrong = [f"{o.where()} — on stderr: {said!r} in {err!r}"
                         for o, said, err in mine if said]
                self.assertEqual(wrong, [], f"{len(wrong)} of {len(mine)}:\n" + "\n".join(wrong))

    def test_a_store_another_process_holds_is_said_to_be_busy_and_never_to_be_checked_for_running(self):
        db = Path(self.board.tmpdir) / "crucible.db"
        for stack, walk in self.walks.items():
            proxy = self.proxy()
            # The orchestrator registered: its writes reach the store.
            ctx = self.state(walk, proxy.url, steps=PLAN_OPEN_STEPS[:1], agent=False,
                             label="held")
            for argv in (["session-start", "--agent", f"held-{stack}", "--role", "RED"],
                         ["orchestrator-event", "--agent", ORCHESTRATOR, "--type", "note",
                          "--text", f"held {stack}"],
                         ["project-meta", "--set", "OWNER=held", "--agent", ORCHESTRATOR],
                         ["release-propose", "--label", "7.7.7", "--target", "2027-03-01",
                          "--agent", ORCHESTRATOR]):
                with self.subTest(client=stack, verb=argv[0]):
                    since = proxy.mark()
                    lock = StoreLock(db)
                    try:
                        code, axi = self.call(walk, ctx, argv)
                    finally:
                        lock.release()
                    where = describe(stack, "a store held", argv, code, axi,
                                     proxy.attempts(since))
                    self.assertIn(503, [s for _m, _p, s, _a in proxy.answers(since)], where)
                    lines = help_lines(axi)
                    self.assertEqual([line for line in lines
                                      if any(w in line for w in SAYS_CHECK_IT_RUNS)], [], where)
                    self.assertEqual(len([line for line in lines
                                          if "busy" in line and "again" in line]), 1, where)

    def test_a_write_whose_answer_was_lost_names_first_the_read_that_shows_whether_it_was_stored(self):
        # Every read forwarded, every write taken by the board and its answer
        # dropped: the call may have been stored, and the first line is the
        # read that shows it, its ids filled in, which runs as printed. Each
        # read was tried: it shows the write stored. `orchestrator-event`
        # (`activity` shows no note), `release-propose` (no read shows a
        # proposal with no CR) and `gate-report` (no read shows a gate) have
        # none that does: the next test.
        def lost_writes(_index, method, path):
            return FORWARD if method == "GET" or "/agents/heartbeat" in path else FORWARD_DROP

        walk = self.walks["python"]
        planned = PLAN_OPEN_STEPS[:3]
        cases = (
            ("session-start", (), lambda c: ["session-start", "--agent", AGENT, "--role", "RED"],
             ("--agent",)),
            ("plan-file", planned, lambda c: ["plan-file", "--cr", CR, "--cycle", "a",
                                              "--cycle-kind", "red-green", "--release", RELEASE,
                                              "--wave", "1", "--title", "lost",
                                              "--agent", ORCHESTRATOR], ("plans",)),
            ("cycle-activate", PLAN_OPEN_STEPS, lambda c: ["cycle-activate", c["cycle"],
                                                           "--agent", ORCHESTRATOR], ("plans",)),
            ("cycle-done", CYCLE_ACTIVE_STEPS, lambda c: ["cycle-done", c["cycle"], "--agent",
                                                          ORCHESTRATOR], ("plans",)),
            ("cr-close", CYCLE_ACTIVE_STEPS + (_cycle_done,),
             lambda c: ["cr-close", "--commit", COMMIT, "--cr", CR, "--accept-failing-gate",
                        "lost", "--agent", ORCHESTRATOR], ("landings",)),
            ("milestone", PLAN_OPEN_STEPS[:2],
             lambda c: ["milestone", "--type", "release", "--label", RELEASE, "--commit",
                        COMMIT, "--agent", ORCHESTRATOR],
             ("history", "release-notes", "landings")),
            ("project-meta", (), lambda c: ["project-meta", "--set", "OWNER=lost", "--agent",
                                            ORCHESTRATOR], ("project-meta",)),
            ("auto-ingest", CYCLE_ACTIVE_STEPS, lambda c: ["auto-ingest", "--agent", AGENT,
                                                           "--reports", c["reports"]],
             ("run", "runs")),
        )
        for verb, steps, make, reads in cases:
            with self.subTest(verb=verb):
                proxy = self.proxy(plan=lost_writes)
                ctx = self.state(walk, proxy.url, steps=steps, agent=verb == "auto-ingest",
                                 label="lost")
                argv = make(ctx)
                code, axi = self.call(walk, ctx, argv)
                where = describe("python", "a write's answer lost", argv, code, axi,
                                 proxy.attempts())
                self.assertEqual(axi.get("resend"), "check", where)
                lines = help_lines(axi)
                self.assertTrue(lines, where)
                head = lines[0].partition(" — ")[0].strip()
                words = shlex.split(head)
                self.assertIn(words[0], reads, f"the first line is the read: {where}")
                self.assertNotIn("<", head, f"its ids filled in: {where}")
                self.point(walk, ctx, self.board.base)
                if words[0].startswith("-"):
                    code, read, _seconds = walk.call(ctx, words)  # the home view
                else:
                    code, read = self.call(walk, ctx, words)
                self.assertIs(read.get("ok"), True,
                              f"the read runs as printed: {describe('python', 'the read', words, code, read)}")


    def test_a_lost_write_no_command_shows_says_so_and_names_the_projects_page(self):
        # No command of a client shows these stored: the first line says so
        # in words, offers no command as the proof, and names the project's
        # page, with no address in it.
        def lost_writes(_index, method, path):
            return FORWARD if method == "GET" or "/agents/heartbeat" in path else FORWARD_DROP

        walk = self.walks["python"]
        cases = (
            ("orchestrator-event", PLAN_OPEN_STEPS[:1],
             ["orchestrator-event", "--agent", ORCHESTRATOR, "--type", "note", "--text", "lost"]),
            ("release-propose", PLAN_OPEN_STEPS[:1],
             ["release-propose", "--label", "7.7.9", "--target", "2027-03-01",
              "--agent", ORCHESTRATOR]),
            ("gate-report", CYCLE_ACTIVE_STEPS,
             ["gate-report", "--outcome", "passed", "--commit", COMMIT, "--agent",
              ORCHESTRATOR]),
        )
        for verb, steps, argv in cases:
            with self.subTest(verb=verb):
                proxy = self.proxy(plan=lost_writes)
                ctx = self.state(walk, proxy.url, steps=steps, agent=False, label="unshown")
                code, axi = self.call(walk, ctx, argv)
                where = describe("python", "a write's answer lost", argv, code, axi,
                                 proxy.attempts())
                self.assertEqual(axi.get("resend"), "check", where)
                lines = help_lines(axi)
                self.assertTrue(lines, where)
                self.assertEqual(named_commands(lines[:1], walk.verbs), [],
                                 f"no command offered as the proof: {where}")
                self.assertIn("page", lines[0].lower(), f"the project's page: {where}")
                self.assertEqual(server_addresses(lines[0]), [], where)
                self.assertEqual([line for line in lines
                                  if any(w in line for w in SAYS_CHECK_IT_RUNS)], [], where)


if __name__ == "__main__":
    unittest.main()
