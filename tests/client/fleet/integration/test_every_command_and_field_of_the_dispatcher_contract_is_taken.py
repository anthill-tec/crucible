"""Every command and every field of the table in
`docs/CONTRACT-dispatcher-and-crucible.md` §5 is taken by the clients, as
the table says, and a change to one, in the contract or in a client, fails a
test here that names the contract.

The feature: a dispatcher is built on §5 alone. The table is read from the
contract's own file (`tests/client/dispatcher_contract.py`), never copied
here, so:

- a flag the contract adds or renames, and a flag a client drops, fails the
  test that every client takes every flag of its row;
- a field a client adds to its published report form
  (`crucible-session-report.schema.json`), or makes required, fails the test
  that the form holds only what the row lists;
- a value the row lists that the board no longer takes, or one it lists no
  more that the board still takes, fails the test of the row's values;
- what a row must have, left out, is refused with a reason, and each
  command is taken with its must-haves alone;
- every field is tried once at least, through a stand-in dispatcher
  (`tests/client/stand_in_dispatcher.py`), and read back from a real board.

What every client's verbs send is pinned by the suites beside this one
(`test_every_client_reports_a_session_through_its_verbs.py` and its
neighbours); this suite builds on their tables of flags and fields
(`session_verbs_harness.FIELD_FLAGS`, `plan_quota_harness.QUOTA_FLAGS`,
`orchestrator_event_harness.EVENT_FLAGS`) and does not repeat them.

The board is `RealBoard` behind its recording proxy, with a cycle the
orchestrator made active, as in a project at work.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_every_command_and_field_of_the_dispatcher_contract_is_taken
"""

import json
import re
import shutil
import tempfile
import unittest
from pathlib import Path

from tests.client.dispatcher_contract import (
    CONTRACT_NAME,
    PHRASES,
    REPORT_VERBS,
    clock_skew_minutes,
    commands,
    common_flags,
    given_value,
    roles,
    row,
    rule,
)
from tests.client.orchestrator_event_harness import EVENT_FLAGS
from tests.client.plan_quota_harness import QUOTA_FLAGS
from tests.client.project_create_harness import (
    CLIENT_SCRIPTS,
    ScratchFleet,
    closed_port_url,
)
from tests.client.real_board import RecordingProxy
from tests.client.resend_faults import beyond_the_callers_session_read
from tests.client.session_verbs_harness import (
    FIELD_FLAGS,
    SPEND_FLAGS,
    drive,
    read_schema,
)
from tests.client.stand_in_dispatcher import (
    StandInDispatcher,
    active_cycle,
    answer_busy,
    boot_board,
    now_ms,
    read,
    runs,
    session,
    telemetry,
    write_junit,
)

CLIENTS = tuple(CLIENT_SCRIPTS)

#: Each command's flags and the report field each sets, from the suites that
#: pin what the verbs send, by the first key of its path.
FIELDS_OF = {
    **{verb: {flag: path[0] for flag, path in flags} for verb, flags in FIELD_FLAGS.items()},
    "quota": {flag: path[0] for flag, path in QUOTA_FLAGS},
    "orchestrator-event": dict(EVENT_FLAGS),
}

#: §5's rules this suite holds, by their bold lead, and the words it holds
#: them to: when the contract changes one, the test that holds it changes too.
RUN_NEEDS_ITS_CYCLE = "A run needs its cycle while the project has an active one:"
RUN_NEEDS_ITS_CYCLE_WORDS = (
    "named at its agent's start, or with `--cycle` on `auto-ingest`. Without either the run "
    "is refused, so that no run is missing from its cycle's counts.")
REFUSAL_EXIT = "A refusal's exit:"
REFUSAL_EXIT_WORDS = (
    "2 when the call itself is wrong, a field missing or not allowed, so that sending the "
    "same again never helps; 1 for every other refusal: a folder with no report in it, or with "
    "one that can't be read, a run that needs its cycle, a board that refuses, can't be "
    "reached or is busy.")
CLIENT_REFUSAL_EXIT = 2
BOARD_REFUSAL_EXIT = 1

OUTCOMES = [("turns", "pass"), ("stops", "fail"), ("waits", "skip")]
TOTALS = {"total": 3, "passed": 1, "failed": 1, "pending": 1}

FIRST_SPEND = {"input": 100, "output": 10, "cacheRead": 2000, "cacheCreation": 300,
               "thinking": 40, "contextTokens": 9000, "costUsd": 0.05}
SPEND = {"input": 1200, "output": 340, "cacheRead": 56000, "cacheCreation": 7800,
         "thinking": 910, "contextTokens": 193485, "costUsd": 0.42}
LAST_SPEND = {"input": 2400, "output": 900, "cacheRead": 112000, "cacheCreation": 9100,
              "thinking": 1500, "contextTokens": 193485, "costUsd": 1.37}
_SPEND_KEY = {flag: path[-1] for flag, path in SPEND_FLAGS}


def _read_spend(spend):
    """A spend as the board reads it back."""
    tokens = {k: spend[k] for k in ("input", "output", "cacheRead", "cacheCreation", "thinking")
              if k in spend}
    return {**({"tokens": tokens} if tokens else {}),
            **{k: spend[k] for k in ("contextTokens", "costUsd") if k in spend}}


def _help_flags(fleet, client, verb, root):
    """The flags `<client> <verb> --help` names in its usage."""
    result, _ = drive(fleet.script(client), verb, root, "--help")
    usage = result.stdout.split("\n\n", 1)[0]
    return set(re.findall(r"(--[a-z][a-z-]*)", usage)), result


def _reason(axi):
    """What a refusal says of why: its error, and the detail of each warning
    it carries."""
    details = [str(w.get("detail") or "") for w in axi.get("warnings") or []
               if isinstance(w, dict)]
    return "\n".join([str(axi.get("error") or ""), *details])


def _bare(flag):
    return flag.lstrip("-")


def _camel(flag):
    head, *rest = _bare(flag).split("-")
    return head + "".join(word.capitalize() for word in rest)


class EveryCommandAndFieldOfTheContractTest(unittest.TestCase):

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.scratch = Path(tempfile.mkdtemp(prefix="dispatcher-table-"))
        cls.board = boot_board("dispatcher-table")
        try:
            cls.fleet = ScratchFleet(cls.board.url)
            cls.cycle_id, cls.cr = active_cycle(cls.board, "dispatcher-table")
            cls.dispatcher = StandInDispatcher(cls.board, cls.fleet, cls.scratch)
            cls.table = commands()
            cls.reports = write_junit(cls.scratch / "reports", OUTCOMES)
        except BaseException:
            cls.tearDownClass()
            raise

    @classmethod
    def tearDownClass(cls):
        for name in ("dispatcher", "fleet"):
            held = getattr(cls, name, None)
            if held is not None:
                held.close()
        cls.board.close()
        shutil.rmtree(cls.scratch, ignore_errors=True)
        super().tearDownClass()

    # ── the table, read ──

    def phrase_flags(self, verb, phrase):
        """The flags a phrase of the table stands for; a phrase this suite
        does not know fails, naming the contract."""
        if phrase not in PHRASES:
            self.fail(f"{CONTRACT_NAME} §5's row for {verb} names {phrase!r}, which this "
                      "suite cannot read as flags: change it with the contract")
        return PHRASES[phrase]

    def flags_of(self, command):
        """Every flag the row stands for, its phrases read as flags."""
        flags = list(command.flags())
        for phrase in command.phrases():
            flags += [f for f in self.phrase_flags(command.verb, phrase) if f not in flags]
        return flags

    def value_of(self, flag, agent, session_id=None):
        """The value this suite gives `flag`; a flag the contract lists that
        the suite gives no value fails, naming the contract."""
        now = now_ms()
        values = {
            "--agent": agent, "--session": session_id, "--role": "VERIFY", "--actor": "agent",
            "--harness": "pi", "--provider": "anthropic", "--model": "claude-opus-4-5",
            "--effort": "high", "--billing": "pay-per-token", "--plan": "max",
            "--cap-cost-usd": 4.5, "--cap-tokens": 2000000, "--started-at": now - 60_000,
            "--cycle": self.cycle_id, "--cr": self.cr, "--dispatched-by": "dispatcher-one",
            "--state": "blocked", "--message": "waits on a ruling", "--end-state": "done",
            "--ended-at": now, "--verdict": "PASS with two notes", "--acs-met": 5,
            "--reports": self.reports, "--type": "ruling", "--text": "the spec wins",
            "--at": now - 1000, "--window": "5h", "--used-percent": 42.5,
            "--resets-at": now + 3 * 3_600_000,
        }
        if flag in _SPEND_KEY:
            return None
        if flag not in values:
            self.fail(f"{CONTRACT_NAME} §5 lists {flag}, which this suite gives no value: "
                      "change it with the contract")
        return values[flag]

    def argv_of(self, verb, items, agent, session_id=None, spend=None, skip=()):
        """The argv giving `items` of `verb`'s row: of the flags that stand
        for one another as a command's target, `--session` when a session is
        named, else the first; every other flag listed; the figures of
        `spend` its spend flags and phrases stand for."""
        argv = []

        def add_spend(flags):
            for flag in flags:
                key = _SPEND_KEY[flag]
                if spend is not None and key in spend and flag not in argv:
                    argv.extend([flag, str(spend[key])])

        for item in items:
            if item in skip:
                continue
            if item.phrase:
                flags = self.phrase_flags(verb, item.phrase)
                if flags != ("--report",):
                    add_spend(flags)
                continue
            chosen = list(item.flags)
            if "--session" in item.flags:
                chosen = ["--session" if session_id is not None else item.flags[0]]
            for flag in chosen:
                if flag in _SPEND_KEY:
                    add_spend([flag])
                else:
                    argv.extend([flag, str(self.value_of(flag, agent, session_id))])
        return argv

    def full_argv(self, verb, agent, **kwargs):
        command = row(self.table, verb)
        return self.argv_of(verb, command.must + command.may, agent, **kwargs)

    def run_ok(self, client, verb, *argv, stdin=None):
        call = self.dispatcher.run(client, verb, *argv, stdin=stdin)
        called = f"{CONTRACT_NAME} §5's `{verb}` row, called through {client}: {call.why()}"
        self.assertEqual(call.result.returncode, 0, called)
        self.assertIs(call.axi.get("ok"), True, called)
        self.assertEqual(call.axi.get("verb"), verb, called)
        return call

    def start_plain(self, agent, client="python"):
        return self.run_ok(client, "session-start", "--agent", agent, "--role", "GREEN",
                           "--cycle", str(self.cycle_id))

    # ── the flags ──

    def test_every_client_takes_every_flag_the_contracts_table_lists_for_its_command(self):
        common = common_flags()
        self.assertIn("--project-dir", common, f"{CONTRACT_NAME} §5's prose")
        for verb, command in self.table.items():
            wanted = set(self.flags_of(command)) | {"--project-dir"}
            if verb in REPORT_VERBS:
                wanted.add("--report")
            for client in CLIENTS:
                with self.subTest(command=verb, client=client):
                    taken, result = _help_flags(self.fleet, client, verb, self.dispatcher.root)
                    self.assertEqual(result.returncode, 0, result.stderr[-600:])
                    self.assertEqual(
                        sorted(wanted - taken), [],
                        f"{CONTRACT_NAME} §5 lists these flags for `{verb}`, and {client}'s "
                        f"`{verb} --help` does not name them")

    def test_the_published_report_form_holds_only_the_fields_the_contracts_table_lists(self):
        schema = read_schema(self)["verbs"]
        for verb in REPORT_VERBS:
            with self.subTest(command=verb):
                command = self.table.get(verb)
                if command is None:
                    self.fail(f"{CONTRACT_NAME} §5 has no row for `{verb}`")
                listed = set(self.flags_of(command))
                must = {flag for item in command.must for flag in item.flags}
                for item in command.must:
                    if item.phrase:
                        must |= set(self.phrase_flags(verb, item.phrase))
                flags_of_field = {}
                for flag, name in FIELDS_OF[verb].items():
                    flags_of_field.setdefault(name, set()).add(flag)
                for name, descriptor in schema[verb]["fields"].items():
                    flags = flags_of_field.get(name, set())
                    if not flags:
                        self.fail(f"the published form of `{verb}` holds {name!r}, which no "
                                  "flag of the verbs' pinned tables sets")
                    self.assertTrue(
                        flags & listed,
                        f"the published form of `{verb}` holds {name!r} ({sorted(flags)}), "
                        f"which {CONTRACT_NAME} §5's row does not list")
                    if descriptor.get("required"):
                        self.assertTrue(
                            flags & must,
                            f"the published form of `{verb}` requires {name!r}, which "
                            f"{CONTRACT_NAME} §5's row does not list as a must-have")

    def test_the_values_the_contracts_table_lists_are_the_published_forms(self):
        fields = read_schema(self)["verbs"]
        self.assertEqual(tuple(fields["session-start"]["fields"]["role"]["values"]), roles(),
                         f"the roles of today, as {CONTRACT_NAME} §5 lists them")
        for verb, flag, field in (("session-state", "--state", "state"),
                                  ("session-end", "--end-state", "endState")):
            listed = [item.values for item in row(self.table, verb).must if flag in item.flags]
            self.assertEqual(len(listed), 1, f"{CONTRACT_NAME} §5's `{verb}` row: {flag}")
            self.assertEqual(tuple(fields[verb]["fields"][field]["values"]), listed[0],
                             f"{CONTRACT_NAME} §5 lists {flag} {listed[0]}")

    # ── what a row must have ──

    def holds_rule(self, lead, words):
        self.assertEqual(
            rule(lead), words,
            f"{CONTRACT_NAME} §5 now says '{lead} {rule(lead)}'; this test holds {words!r} "
            "and changes with the contract")

    def test_a_command_given_less_than_it_must_have_is_refused_with_a_reason_and_sends_nothing(self):
        """Every client, every command, every must-have: refused before
        sending (exit 2), with an `error` that names what is missing and a
        `help` — `auto-ingest` as its sister commands are.

        But `auto-ingest` without `--reports` is not tried: the CR's scope
        has each client do then what it does today (its usual report folder,
        or a compile check on Rust and Maven), which is no refusal of a
        must-have left out."""
        for verb, command in self.table.items():
            for client in CLIENTS:
                agent = f"must-{verb}-{client}"
                if verb in ("session-state", "session-spend", "session-end", "auto-ingest"):
                    self.start_plain(agent)
                for dropped in command.must:
                    named = dropped.flags or self.phrase_flags(verb, dropped.phrase)
                    with self.subTest(command=verb, client=client, left_out=named):
                        argv = self.argv_of(verb, command.must, agent, spend={"input": 5},
                                            skip=(dropped,))
                        if (verb, named) == ("auto-ingest", ("--reports",)):
                            continue
                        call = self.dispatcher.run(client, verb, *argv)
                        self.assertEqual(call.result.returncode, CLIENT_REFUSAL_EXIT,
                                         f"{CONTRACT_NAME} §5: the client refuses before "
                                         f"sending; {call.why()}")
                        self.assertIs(call.axi.get("ok"), False, call.why())
                        self.assertEqual(call.axi.get("verb"), verb, call.why())
                        words = [w for f in named for w in (f, _bare(f), _camel(f))]
                        if dropped.phrase:
                            words.append("spend")
                        self.assertTrue(any(w in call.error for w in words),
                                        f"the refusal's error names what is missing "
                                        f"({named}): {call.why()}")
                        help_ = call.axi.get("help")
                        self.assertTrue(isinstance(help_, list) and help_ and all(help_),
                                        f"and its help says what to do: {call.why()}")
                        self.assertEqual([r for r in call.records if r["method"] == "POST"], [],
                                         f"nothing was sent: {call.why()}")

    def hand_on_alone(self, dispatcher, client, agent):
        """`auto-ingest` for `agent` with its must-haves alone."""
        command = row(self.table, "auto-ingest")
        return dispatcher.run(client, "auto-ingest",
                              *self.argv_of("auto-ingest", command.must, agent))

    def test_every_command_is_taken_with_its_must_haves_alone(self):
        self.holds_rule(RUN_NEEDS_ITS_CYCLE, RUN_NEEDS_ITS_CYCLE_WORDS)
        for index, (verb, command) in enumerate(self.table.items()):
            if verb == "auto-ingest":
                continue  # below, as §5's rule on a run and its cycle says
            client = CLIENTS[(index + 3) % len(CLIENTS)]
            agent = f"alone-{verb}"
            with self.subTest(command=verb, client=client):
                if verb in ("session-state", "session-spend", "session-end"):
                    # The agent is started with what a start must have, alone.
                    self.run_ok("python", "session-start", "--agent", agent, "--role", "FIX")
                argv = self.argv_of(verb, command.must, agent, spend={"input": 5})
                call = self.dispatcher.run(client, verb, *argv)
                self.assertEqual(call.result.returncode, 0,
                                 f"{CONTRACT_NAME} §5: `{verb}` must have {argv}, and no more; "
                                 f"{call.why()}")
                self.assertIs(call.axi.get("ok"), True, call.why())

        # A project with no active cycle: a board of its own.
        idle = boot_board("dispatcher-table-idle", proxy=False)
        self.addCleanup(idle.close)
        idle_dispatcher = StandInDispatcher(idle, self.fleet, self.scratch,
                                            name="dispatcher-idle", url=idle.url)
        self.addCleanup(idle_dispatcher.close)

        for client in CLIENTS:
            with self.subTest(command="auto-ingest", client=client,
                              when="the agent's start named the cycle"):
                agent = f"alone-ingest-named-{client}"
                self.run_ok(client, "session-start", "--agent", agent, "--role", "FIX",
                            "--cycle", str(self.cycle_id))
                call = self.hand_on_alone(self.dispatcher, client, agent)
                self.assertEqual(call.result.returncode, 0,
                                 f"{CONTRACT_NAME} §5: a run whose agent's start named the "
                                 f"cycle is taken with its must-haves alone; {call.why()}")
                self.assertIs(call.axi.get("ok"), True, call.why())
                self.assertEqual([(r.get("agentId"), r.get("cycleId"),
                                   {k: (r.get("summary") or {}).get(k) for k in TOTALS})
                                  for r in runs(self.board, agent)],
                                 [(agent, self.cycle_id, TOTALS)])

            with self.subTest(command="auto-ingest", client=client, when="no cycle is active"):
                agent = f"alone-ingest-idle-{client}"
                started = idle_dispatcher.run(client, "session-start", "--agent", agent,
                                              "--role", "FIX")
                self.assertTrue(started.ok, started.why())
                call = self.hand_on_alone(idle_dispatcher, client, agent)
                self.assertEqual(call.result.returncode, 0,
                                 f"{CONTRACT_NAME} §5: with no active cycle a run is taken "
                                 f"with its must-haves alone; {call.why()}")
                self.assertIs(call.axi.get("ok"), True, call.why())
                self.assertEqual([(r.get("agentId"), r.get("cycleId"),
                                   {k: (r.get("summary") or {}).get(k) for k in TOTALS})
                                  for r in runs(idle, agent)],
                                 [(agent, None, TOTALS)])

            with self.subTest(command="auto-ingest", client=client,
                              when="a cycle is active and neither the start nor the run names it"):
                agent = f"alone-ingest-unnamed-{client}"
                self.run_ok(client, "session-start", "--agent", agent, "--role", "FIX")
                call = self.hand_on_alone(self.dispatcher, client, agent)
                self.assertNotEqual(call.result.returncode, 0,
                                    f"{CONTRACT_NAME} §5: without its cycle the run is "
                                    f"refused; {call.why()}")
                self.assertIs(call.axi.get("ok"), False, call.why())
                self.assertIn("active cycle", call.error, f"the reason: {call.why()}")
                said = "\n".join([call.error, *[str(h) for h in call.axi.get("help") or []]])
                self.assertIn(f"--cycle {self.cycle_id}", said,
                              f"and what to send instead: {call.why()}")
                self.assertEqual([r for r in call.records if r["method"] == "POST"], [],
                                 f"nothing was sent: {call.why()}")
                self.assertEqual(runs(self.board, agent), [], "nothing was filed")

    # —— what a refusal exits ——

    def test_a_refusal_exits_2_when_the_call_itself_is_wrong_and_1_for_every_other_refusal(self):
        self.holds_rule(REFUSAL_EXIT, REFUSAL_EXIT_WORDS)
        proxy = RecordingProxy(self.board.base)
        self.addCleanup(proxy.close)
        busy = StandInDispatcher(self.board, self.fleet, self.scratch,
                                 name="dispatcher-busy", url=proxy.url)
        self.addCleanup(busy.close)
        down = StandInDispatcher(self.board, self.fleet, self.scratch,
                                 name="dispatcher-down", url=closed_port_url())
        self.addCleanup(down.close)
        empty = self.scratch / "exit-no-report"
        empty.mkdir(exist_ok=True)
        for client in CLIENTS:
            agent = f"exit-{client}"
            self.start_plain(agent, client=client)
            the_call_is_wrong = {
                "a must-have left out": ("session-start", "--agent", f"{agent}-unstarted"),
                "a value outside the list": ("session-state", "--agent", agent,
                                             "--state", "paused"),
            }
            for what, (verb, *argv) in the_call_is_wrong.items():
                with self.subTest(client=client, refused=what):
                    call = self.dispatcher.run(client, verb, *argv)
                    self.assertIs(call.axi.get("ok"), False, call.why())
                    self.assertEqual(call.records, [], f"nothing was sent: {call.why()}")
                    self.assertEqual(call.result.returncode, CLIENT_REFUSAL_EXIT,
                                     f"{CONTRACT_NAME} §5: the call itself is wrong ({what}), "
                                     f"exit {CLIENT_REFUSAL_EXIT}; {call.why()}")

            a_folder_with_no_report = {
                "a folder that holds no report": ("auto-ingest", "--agent", agent,
                                                  "--reports", str(empty)),
                "a folder that is not there": ("auto-ingest", "--agent", agent, "--reports",
                                               str(self.scratch / "exit-not-there")),
            }
            for what, (verb, *argv) in a_folder_with_no_report.items():
                with self.subTest(client=client, refused=what):
                    call = self.dispatcher.run(client, verb, *argv)
                    self.assertIs(call.axi.get("ok"), False, call.why())
                    self.assertEqual(beyond_the_callers_session_read(call.records), [],
                                     f"nothing was sent: {call.why()}")
                    self.assertEqual(call.result.returncode, BOARD_REFUSAL_EXIT,
                                     f"{CONTRACT_NAME} §5: a folder with no report in it "
                                     f"({what}), exit {BOARD_REFUSAL_EXIT}; {call.why()}")

            with self.subTest(client=client, refused="by the board"):
                call = self.dispatcher.run(client, "session-state", "--agent",
                                           f"{agent}-never-started", "--state", "working")
                self.assertIs(call.axi.get("ok"), False, call.why())
                self.assertEqual([r.get("status") for r in call.posted("/api/v2/sessions/state")],
                                 [409], f"the board refused it: {call.why()}")
                self.assertEqual(call.result.returncode, BOARD_REFUSAL_EXIT,
                                 f"{CONTRACT_NAME} §5: the board refuses, exit "
                                 f"{BOARD_REFUSAL_EXIT}; {call.why()}")

            with self.subTest(client=client, refused="the board can't be reached"):
                call = down.run(client, "session-state", "--agent", agent, "--state", "working")
                self.assertIs(call.axi.get("ok"), False, call.why())
                self.assertEqual(call.result.returncode, BOARD_REFUSAL_EXIT,
                                 f"{CONTRACT_NAME} §5: a board that can't be reached, exit "
                                 f"{BOARD_REFUSAL_EXIT}; {call.why()}")

            with self.subTest(client=client, refused="the board is busy"):
                mark = proxy.count()
                proxy.intercept = answer_busy
                try:
                    call = busy.run(client, "session-state", "--agent", agent,
                                    "--state", "working")
                finally:
                    proxy.intercept = None
                self.assertIs(call.axi.get("ok"), False, call.why())
                self.assertEqual([(r["path"], r.get("status")) for r in proxy.since(mark)],
                                 [("/api/v2/sessions/state", 503)], call.why())
                self.assertEqual(call.result.returncode, BOARD_REFUSAL_EXIT,
                                 f"{CONTRACT_NAME} §5: a busy board, exit "
                                 f"{BOARD_REFUSAL_EXIT}; {call.why()}")

    def test_a_run_handed_on_in_a_folder_that_holds_no_report_or_is_not_there_is_refused_without_a_word_of_a_runner(self):
        """`auto-ingest` of a handed-on folder runs no runner: a refusal of
        an empty or missing folder says so of the folder, never of a runner,
        in its error, its help or its warnings."""
        empty = self.scratch / "handed-on-empty"
        empty.mkdir(exist_ok=True)
        missing = self.scratch / "handed-on-not-there"
        for client in CLIENTS:
            agent = f"no-report-{client}"
            self.start_plain(agent, client=client)
            for what, folder in (("holds no report", empty), ("is not there", missing)):
                with self.subTest(client=client, folder=what):
                    call = self.dispatcher.run(client, "auto-ingest", "--agent", agent,
                                               "--reports", str(folder))
                    self.assertNotEqual(call.result.returncode, 0, call.why())
                    self.assertIs(call.axi.get("ok"), False, call.why())
                    self.assertIn(str(folder), call.error, f"the reason names it: {call.why()}")
                    said = [("error", call.error),
                            *[("help", str(h)) for h in call.axi.get("help") or []],
                            *[(f"warning {w.get('code')}", str(w.get("detail") or ""))
                              for w in call.axi.get("warnings") or [] if isinstance(w, dict)]]
                    self.assertEqual([(where, words) for where, words in said
                                      if "runner" in words.lower()], [],
                                     f"no runner ran: nothing may speak of one; {call.why()}")
                    self.assertEqual(beyond_the_callers_session_read(call.records), [],
                                     f"nothing was sent: {call.why()}")
            self.assertEqual(runs(self.board, agent), [], "nothing was filed")

    # ── the values ──

    def test_each_value_the_table_lists_is_taken_and_one_outside_it_is_refused(self):
        for role in roles():
            with self.subTest(command="session-start", role=role):
                call = self.run_ok("bun", "session-start", "--agent", f"role-{role.lower()}",
                                   "--role", role)
                self.assertEqual(session(self.board, call.axi["session"]).get("role"), role)
        for verb, flag, outside in (("session-state", "--state", "paused"),
                                    ("session-end", "--end-state", "finished")):
            values = [item.values for item in row(self.table, verb).must
                      if flag in item.flags][0]
            for value in values:
                with self.subTest(command=verb, value=value):
                    agent = f"value-{verb}-{value}"
                    started = self.start_plain(agent, client="rust")
                    self.run_ok("rust", verb, "--agent", agent, flag, value)
                    held = session(self.board, started.axi["session"])
                    if verb == "session-state":
                        self.assertEqual(held.get("latestState", {}).get("state"), value)
                    else:
                        self.assertEqual(held.get("endState"), value)
            with self.subTest(command=verb, value=outside):
                agent = f"outside-{verb}"
                self.start_plain(agent, client="go")
                call = self.dispatcher.run("go", verb, "--agent", agent, flag, outside)
                self.assertNotEqual(call.result.returncode, 0, call.why())
                self.assertIn(f'"{outside}"', call.error, call.why())
                for value in values:
                    self.assertIn(value, call.error, f"the refusal names the list: {call.why()}")

    def test_a_time_more_than_the_contracts_minutes_ahead_of_the_boards_clock_is_refused(self):
        minutes = clock_skew_minutes()
        agent = "time-ahead"
        ahead = now_ms() + (minutes + 1) * 60_000
        refused = self.dispatcher.run("python", "session-start", "--agent", agent,
                                      "--role", "RED", "--started-at", str(ahead))
        self.assertNotEqual(refused.result.returncode, 0, refused.why())
        self.assertIn(f"more than {minutes} minutes ahead of the board's clock", refused.error,
                      refused.why())
        within = now_ms() + (minutes - 1) * 60_000
        taken = self.run_ok("python", "session-start", "--agent", agent, "--role", "RED",
                            "--started-at", str(within))
        self.assertEqual(session(self.board, taken.axi["session"])["startedAt"], within)
        late_end = self.dispatcher.run("python", "session-end", "--agent", agent,
                                       "--end-state", "done", "--ended-at",
                                       str(now_ms() + (minutes + 1) * 60_000))
        self.assertNotEqual(late_end.result.returncode, 0, late_end.why())
        self.assertIn(f"more than {minutes} minutes ahead", late_end.error, late_end.why())
        event = self.dispatcher.run("python", "orchestrator-event", "--agent", "dispatcher-one",
                                    "--type", "ruling", "--text", "too early",
                                    "--at", str(now_ms() + (minutes + 1) * 60_000))
        self.assertNotEqual(event.result.returncode, 0, event.why())
        self.assertIn(f"more than {minutes} minutes ahead", event.error, event.why())

    # ── every field, tried and read back ──

    def test_every_session_field_of_the_table_is_taken_by_flags_and_reads_back(self):
        agent = "every-field-by-flags"
        start = self.run_ok("python", "session-start",
                            *self.full_argv("session-start", agent, spend=FIRST_SPEND))
        session_id = start.axi.get("session")
        self.assertRegex(str(session_id), r"^ses-", f"the start answers its id: {start.why()}")
        held = session(self.board, session_id)
        expected = {
            "agentId": agent, "role": "VERIFY", "actor": "agent", "harness": "pi",
            "provider": "anthropic", "model": "claude-opus-4-5", "effort": "high",
            "billing": "pay-per-token", "plan": "max", "cap": {"costUsd": 4.5, "tokens": 2000000},
            "attribution": {"scope": "cycle", "cycleId": self.cycle_id, "cr": self.cr},
            "dispatchedBy": "dispatcher-one", "spend": _read_spend(FIRST_SPEND), "status": "open",
        }
        self.assertEqual({k: held.get(k) for k in expected}, expected,
                         f"{CONTRACT_NAME} §5's `session-start` row: {held!r}")

        self.run_ok("python", "session-state",
                    *self.full_argv("session-state", agent))
        self.run_ok("python", "session-spend",
                    *self.full_argv("session-spend", agent, session_id=session_id, spend=SPEND))
        end = self.run_ok("python", "session-end",
                          *self.full_argv("session-end", agent, spend=LAST_SPEND))
        self.assertEqual(end.axi.get("session"), session_id, end.why())

        held = session(self.board, session_id)
        self.assertEqual({k: held.get(k) for k in ("endState", "verdict", "acsMet", "spend",
                                                   "status")},
                         {"endState": "done", "verdict": "PASS with two notes", "acsMet": 5,
                          "spend": _read_spend(LAST_SPEND), "status": "ended"},
                         f"{CONTRACT_NAME} §5's `session-end` row: {held!r}")
        latest = held.get("latestState") or {}
        self.assertEqual((latest.get("state"), latest.get("message")),
                         ("blocked", "waits on a ruling"),
                         f"{CONTRACT_NAME} §5's `session-state` row: {held!r}")
        self.assertIn(("spend", _read_spend(SPEND)),
                      [(e["kind"], e.get("spend")) for e in telemetry(self.board, session_id)],
                      f"{CONTRACT_NAME} §5's `session-spend` row")

    def test_every_session_command_and_quota_takes_its_report_whole_as_json(self):
        schema_version = read_schema(self)["version"]
        agent = "every-field-as-json"
        now = now_ms()
        start = self.run_ok("rust", "session-start", "--agent", agent, "--report", "-",
                            stdin=json.dumps({"version": schema_version, "role": "GREEN",
                                              "cycleId": self.cycle_id, "harness": "codex",
                                              "spend": {"tokens": {"input": 9}}}))
        session_id = start.axi["session"]
        self.run_ok("eda", "session-state", "--session", session_id, "--report", "-",
                    stdin=json.dumps({"version": schema_version, "state": "working",
                                      "message": "as JSON"}))
        self.run_ok("mvn", "session-spend", "--agent", agent, "--report", "-",
                    stdin=json.dumps({"version": schema_version, "spend": _read_spend(SPEND)}))
        self.run_ok("arduino", "session-end", "--session", session_id, "--report", "-",
                    stdin=json.dumps({"version": schema_version, "endState": "unknown",
                                      "acsMet": 0}))
        held = session(self.board, session_id)
        self.assertEqual({k: held.get(k) for k in ("role", "harness", "spend", "endState",
                                                   "acsMet")},
                         {"role": "GREEN", "harness": "codex", "spend": _read_spend(SPEND),
                          "endState": "unknown", "acsMet": 0}, f"{held!r}")
        self.assertEqual(held["latestState"].get("message"), "as JSON")

        windows = [{"name": "5h", "usedPercent": 40, "resetsAt": now + 3_600_000},
                   {"name": "week", "usedPercent": 10.5, "resetsAt": now + 86_400_000}]
        self.run_ok("go", "quota", "--agent", "dispatcher-one", "--report", "-",
                    stdin=json.dumps({"version": schema_version, "provider": "openai",
                                      "plan": "pro", "windows": windows}))
        plans = [p for p in read(self.board, "/api/v2/quota").get("plans") or []
                 if (p.get("provider"), p.get("plan")) == ("openai", "pro")]
        self.assertEqual(len(plans), 1, f"{plans!r}")
        self.assertEqual([{k: w.get(k) for k in ("name", "usedPercent", "resetsAt")}
                          for w in plans[0]["windows"]], windows)

    def test_quota_by_flags_orchestrator_event_and_auto_ingest_take_every_field_of_the_table(self):
        quota_argv = self.full_argv("quota", "dispatcher-one")
        self.run_ok("bun", "quota", *quota_argv)
        plans = [p for p in read(self.board, "/api/v2/quota").get("plans") or []
                 if (p.get("provider"), p.get("plan")) == ("anthropic", "max")]
        self.assertEqual(len(plans), 1, f"{CONTRACT_NAME} §5's `quota` row: {plans!r}")
        self.assertEqual([{k: w.get(k) for k in ("name", "usedPercent", "resetsAt")}
                          for w in plans[0]["windows"]],
                         [{"name": "5h", "usedPercent": 42.5,
                           "resetsAt": int(given_value("quota", quota_argv, "--resets-at"))}],
                         f"{CONTRACT_NAME} §5's `quota` row, called as {quota_argv!r}")

        event_argv = self.full_argv("orchestrator-event", "dispatcher-one")
        recorded = self.run_ok("arduino", "orchestrator-event", *event_argv)
        events = read(self.board, f"/api/v2/projects/{self.board.key}/orchestrator-events")
        mine = [e for e in events.get("events") or [] if e.get("id") == recorded.axi.get("id")]
        self.assertEqual(mine, [{"id": recorded.axi.get("id"), "type": "ruling",
                                 "reporter": "dispatcher-one", "text": "the spec wins",
                                 "at": int(given_value("orchestrator-event", event_argv, "--at")),
                                 "cycleId": self.cycle_id, "cr": self.cr}],
                         f"{CONTRACT_NAME} §5's `orchestrator-event` row, called as "
                         f"{event_argv!r}: {events!r}")

        agent = "every-field-hands-on"
        self.start_plain(agent, client="eda")
        ingest_argv = self.full_argv("auto-ingest", agent)
        self.run_ok("eda", "auto-ingest", *ingest_argv)
        filed = runs(self.board, agent)
        self.assertEqual([(r.get("agentId"), r.get("cycleId"),
                           {k: (r.get("summary") or {}).get(k) for k in TOTALS}) for r in filed],
                         [(agent, self.cycle_id, TOTALS)],
                         f"{CONTRACT_NAME} §5's `auto-ingest` row, called as {ingest_argv!r}: "
                         f"{filed!r}")


if __name__ == "__main__":
    unittest.main()
