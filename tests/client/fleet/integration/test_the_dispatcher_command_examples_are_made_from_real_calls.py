"""The file of examples Crucible gives Model B, `docs/dispatcher-command-examples.md`,
is made from real calls: for each command of
`docs/CONTRACT-dispatcher-and-crucible.md` §5, its call and its answer, and
each refusal with its reason.

The feature: Model B builds its stand-in client from the contract's form and
these examples (§9), so they must be what the client answers, never what
someone wrote by hand. A stand-in dispatcher (`tests/client/stand_in_dispatcher.py`)
makes every call against a real scratch board, and the file is written from
the calls it made. Ids, times, paths, the board's address and the project's
key are put as named placeholders, so the file does not change from run to
run, and it holds no project's own data, name or key.

A test fails when the committed file differs from what the calls make, and
says how to write it anew: run this module with `DISPATCHER_EXAMPLES_WRITE=1`
in its environment, and commit the file it writes.

The examples are held to the contract too: every flag an example gives is in
its command's row of §5 (or is the flag a refusal names as not taken), so a
flag dropped from a row fails a test that names the contract; the file's
header says a refusal's exit in §5's own words; and the answers a dispatcher
acts on say what is true of `auto-ingest`, which runs no runner, and give the
whole call to send again.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_the_dispatcher_command_examples_are_made_from_real_calls
"""

import difflib
import json
import os
import re
import shutil
import tempfile
import time
import unittest
from pathlib import Path

from tests.client.dispatcher_contract import CONTRACT_NAME, commands, row, row_flags, rule
from tests.client.project_create_harness import ScratchFleet, closed_port_url
from tests.client.real_board import REPO_ROOT, RecordingProxy
from tests.client.stand_in_dispatcher import (
    StandInDispatcher,
    active_cycle,
    answer_busy,
    boot_board,
    junit_document,
    runs,
    write_junit,
)

EXAMPLES = REPO_ROOT / "docs" / "dispatcher-command-examples.md"
EXAMPLES_NAME = "docs/dispatcher-command-examples.md"
MODULE = "tests.client.fleet.integration.test_the_dispatcher_command_examples_are_made_from_real_calls"

#: The variable that has this module write the file anew.
WRITE_VARIABLE = "DISPATCHER_EXAMPLES_WRITE"

WRITE_ANEW = (f"write it anew with `{WRITE_VARIABLE}=1 .venv/bin/python clients/python-crucible.py "
              f"test --agent <id> --tests {MODULE}` and commit {EXAMPLES_NAME}")

#: The client every example is made with; the file names it `<client>`.
CLIENT = "python"

#: §5's rule on a refusal's exit, by its bold lead: the file's header gives it.
REFUSAL_EXIT = "A refusal's exit:"

#: The report of the unreadable folder that is cut short, beside a good one.
CUT_SHORT = "TEST-cut.xml"

PLACEHOLDERS = (
    ("<client>", "the project's installed client"),
    ("<project-dir>", "the project's root, where its `.env` and `crucible.toml` are"),
    ("<board>", "the board's address, from the project's `crucible.toml`"),
    ("<project-key>", "the project's key"),
    ("<cycle-id>", "the active cycle's id"),
    ("<session-id-N>", "a session's id, as the board gave it: N tells the sessions apart"),
    ("<run-id-N>", "a stored run's id"),
    ("<event-id>", "an orchestrator event's id"),
    ("<time-ms>", "a time, in epoch milliseconds"),
    ("<reports-folder>", "a folder of JUnit reports"),
    ("<empty-folder>", "a folder holding no report"),
    ("<missing-folder>", "a folder that is not there"),
    ("<unreadable-folder>", "a folder holding a report that can't be read"),
)

_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)


class _Example:
    def __init__(self, title, call):
        self.title = title
        self.call = call


class _Placeholders:
    """Puts each id, time, path and address of a run as its placeholder."""

    def __init__(self, literal, cycle_id):
        self.literal = sorted(literal.items(), key=lambda kv: -len(kv[0]))
        self.cycle_id = cycle_id
        self.numbered = {}

    def _number(self, kind, match):
        key = (kind, match.group(0))
        if key not in self.numbered:
            count = sum(1 for k in self.numbered if k[0] == kind) + 1
            self.numbered[key] = f"<{kind}-{count}>"
        return self.numbered[key]

    def put(self, text):
        for value, placeholder in self.literal:
            text = text.replace(value, placeholder)
        text = re.sub(r"ses-[0-9a-f-]{36}", lambda m: self._number("session-id", m), text)
        text = re.sub(r"evt-\d+-\d+", lambda m: self._number("run-id", m), text)
        text = re.sub(r"\b1\d{12}\b", "<time-ms>", text)
        text = re.sub(rf'(?i)(cycle(?:id)?"?:?\s\(?){self.cycle_id}\b', r"\1<cycle-id>", text)
        text = re.sub(r"(?m)^(\s*id: )\d+$", r"\1<event-id>", text)
        return text


def _reason(axi):
    details = [str(w.get("detail") or "") for w in axi.get("warnings") or []
               if isinstance(w, dict)]
    return "\n".join(part for part in [str(axi.get("error") or ""), *details] if part)


class TheDispatcherCommandExamplesTest(unittest.TestCase):

    maxDiff = None

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.scratch = Path(tempfile.mkdtemp(prefix="dispatcher-examples-"))
        cls.board = boot_board("dispatcher-examples", proxy=False)
        try:
            cls.fleet = ScratchFleet(cls.board.url)
            cls.cycle_id, cls.cr = active_cycle(cls.board, "examples")
            cls.dispatcher = StandInDispatcher(cls.board, cls.fleet, cls.scratch)
            cls.down_url = closed_port_url()
            cls.down = StandInDispatcher(cls.board, cls.fleet, cls.scratch, url=cls.down_url)
            cls.busy_proxy = RecordingProxy(cls.board.base, intercept=answer_busy)
            cls.busy = StandInDispatcher(cls.board, cls.fleet, cls.scratch,
                                         url=cls.busy_proxy.url)
            cls.reports = write_junit(cls.scratch / "reports",
                                      [("turns", "pass"), ("stops", "fail"), ("waits", "skip")])
            cls.empty = cls.scratch / "empty"
            cls.empty.mkdir()
            cls.missing = cls.scratch / "missing"
            cls.unreadable = write_junit(cls.scratch / "unreadable", [("turns", "pass")])
            whole = junit_document([("stops", "pass"), ("waits", "skip")])
            (cls.unreadable / CUT_SHORT).write_text(whole[:len(whole) // 2], encoding="utf-8")
            cls.examples = cls.make_examples()
            cls.text = cls.render()
        except BaseException:
            cls.tearDownClass()
            raise

    @classmethod
    def tearDownClass(cls):
        for name in ("dispatcher", "down", "busy", "busy_proxy", "fleet"):
            held = getattr(cls, name, None)
            if held is not None:
                held.close()
        cls.board.close()
        shutil.rmtree(cls.scratch, ignore_errors=True)
        super().tearDownClass()

    # ── the calls ──

    @classmethod
    def make_examples(cls):
        d = cls.dispatcher
        cycle = str(cls.cycle_id)
        now = int(time.time() * 1000)
        made = []

        def call(title, verb, *argv, stdin=None, dispatcher=None):
            made.append(_Example(title, (dispatcher or d).run(CLIENT, verb, *argv, stdin=stdin)))

        call("Taken: an agent starts, with what is known of it", "session-start",
             "--agent", "red-1", "--role", "RED", "--actor", "agent", "--harness", "pi",
             "--provider", "anthropic", "--model", "claude-opus-4-5", "--effort", "high",
             "--billing", "plan", "--plan", "max", "--cap-cost-usd", "4.5",
             "--cap-tokens", "2000000", "--cycle", cycle, "--dispatched-by", "dispatcher-one",
             "--input-tokens", "100", "--output-tokens", "10")
        call("Taken: a start given whole as JSON", "session-start", "--agent", "green-1",
             "--report", "-", stdin=json.dumps({"version": 1, "role": "GREEN", "cycleId": cls.cycle_id,
                                                "harness": "claude-code", "dispatchedBy": "dispatcher-one"}))
        call("Refused: a role not in the list", "session-start", "--agent", "planner-1",
             "--role", "PLANNER")
        call("Refused: no agent", "session-start", "--role", "RED")
        call("Refused: a time more than five minutes ahead of the board's clock", "session-start",
             "--agent", "red-2", "--role", "RED", "--started-at", str(now + 10 * 60_000))
        call("Refused: a CR that is not the cycle's", "session-start", "--agent", "red-3",
             "--role", "RED", "--cycle", cycle, "--cr", "OTHER-1")

        call("Taken: the agent is blocked", "session-state", "--agent", "red-1",
             "--state", "blocked", "--message", "waits on a ruling")
        call("Taken: the agent works again, its session named by its id", "session-state",
             "--session", made[0].call.axi.get("session", ""), "--state", "working")
        call("Refused: a state not in the list", "session-state", "--agent", "red-1",
             "--state", "paused")
        call("Refused: an agent with no open session", "session-state", "--agent", "never-started",
             "--state", "working")
        call("Not taken: the board cannot be reached; send it again later", "session-state",
             "--agent", "red-1", "--state", "working", dispatcher=cls.down)
        call("Not taken: the board is busy; send it again later", "session-state",
             "--agent", "red-1", "--state", "working", dispatcher=cls.busy)

        call("Taken: the spend, as running totals", "session-spend", "--agent", "red-1",
             "--input-tokens", "1200", "--output-tokens", "340", "--cache-read-tokens", "56000",
             "--cache-creation-tokens", "7800", "--thinking-tokens", "910",
             "--context-tokens", "193485", "--cost-usd", "0.42")
        call("Refused: no figure", "session-spend", "--agent", "red-1")

        call("Taken: a test run handed on", "auto-ingest", "--agent", "red-1",
             "--reports", str(cls.reports), "--cycle", cycle)
        call("Taken: a run of an agent whose start named the cycle, with what it must have "
             "alone", "auto-ingest", "--agent", "red-1", "--reports", str(cls.reports))
        call("Refused: a folder that holds no report", "auto-ingest", "--agent", "red-1",
             "--reports", str(cls.empty), "--cycle", cycle)
        call("Refused: a folder that is not there", "auto-ingest", "--agent", "red-1",
             "--reports", str(cls.missing), "--cycle", cycle)
        call("Refused: a folder with a report that can't be read", "auto-ingest",
             "--agent", "red-1", "--reports", str(cls.unreadable), "--cycle", cycle)
        call("Taken: an agent started for no cycle", "session-start", "--agent", "report-1",
             "--role", "report")
        call("Refused: a run that would carry no cycle while one is active", "auto-ingest",
             "--agent", "report-1", "--reports", str(cls.reports))
        call("Refused: a run that names its session", "auto-ingest", "--agent", "red-1",
             "--reports", str(cls.reports), "--session", made[0].call.axi.get("session", ""))

        call("Taken: the agent's end", "session-end", "--agent", "red-1", "--end-state", "done",
             "--verdict", "PASS with two notes", "--acs-met", "5", "--input-tokens", "2400",
             "--output-tokens", "900", "--cost-usd", "1.37")
        call("Refused: an end not in the list", "session-end", "--agent", "green-1",
             "--end-state", "finished")
        call("Refused: an end that differs from the one recorded", "session-end",
             "--session", made[0].call.axi.get("session", ""), "--end-state", "abandoned")

        call("Taken: an orchestrator's decision", "orchestrator-event", "--agent", "mainline",
             "--type", "ruling", "--text", "the spec wins", "--cycle", cycle, "--at", str(now))
        call("Refused: no text", "orchestrator-event", "--agent", "mainline", "--type", "ruling")

        call("Taken: one window of a plan's quota", "quota", "--agent", "dispatcher-one",
             "--provider", "anthropic", "--plan", "max", "--window", "5h",
             "--used-percent", "42.5", "--resets-at", str(now + 3 * 3_600_000))
        call("Taken: several windows, as JSON", "quota", "--agent", "dispatcher-one",
             "--report", "-", stdin=json.dumps({
                 "version": 1, "provider": "anthropic", "plan": "max",
                 "windows": [{"name": "5h", "usedPercent": 42.5, "resetsAt": now + 3_600_000},
                             {"name": "week", "usedPercent": 12, "resetsAt": now + 86_400_000}]}))
        call("Refused: no plan", "quota", "--agent", "dispatcher-one", "--provider", "anthropic")
        return made

    # ── the file ──

    @classmethod
    def placeholders(cls):
        return _Placeholders({
            str(cls.dispatcher.root): "<project-dir>",
            str(cls.down.root): "<project-dir>",
            str(cls.reports): "<reports-folder>",
            str(cls.busy.root): "<project-dir>",
            str(cls.empty): "<empty-folder>",
            str(cls.missing): "<missing-folder>",
            str(cls.unreadable): "<unreadable-folder>",
            cls.busy_proxy.url: "<board>",
            cls.board.url: "<board>",
            cls.board.base: "<board>",
            cls.down_url: "<board>",
            cls.board.key: "<project-key>",
        }, cls.cycle_id)

    @classmethod
    def render(cls):
        put = cls.placeholders().put
        lines = [
            "# The dispatcher's commands: an example of each",
            "",
            "Each command of [the contract between the dispatcher and Crucible]"
            "(CONTRACT-dispatcher-and-crucible.md), §5, with its answer, and each refusal with its "
            "reason, as the client gives them.",
            "",
            "Made from real calls against a scratch board by "
            "`tests/client/fleet/integration/test_the_dispatcher_command_examples_are_made_from_real_calls.py`. "
            "Never edit it by hand: when the commands change, the test fails, and the file is "
            f"written anew with `{WRITE_VARIABLE}=1` set for that test.",
            "",
            "Every answer is an envelope that says `ok`; a command exits non-zero when it is "
            f"refused. **{REFUSAL_EXIT}** {rule(REFUSAL_EXIT)} Send a refused call again only "
            "when its `resend` says `yes`; on `check`, look at the board first (the contract's "
            "§6).",
            "",
            "**Placeholders:**",
            "",
            *[f"- `{name}`: {what}" for name, what in PLACEHOLDERS],
        ]
        by_verb = {}
        for example in cls.examples:
            by_verb.setdefault(example.call.verb, []).append(example)
        for verb, command in commands().items():
            lines += ["", f"## `{verb}`: {command.when}"]
            for example in by_verb.get(verb, []):
                c = example.call
                shell = " ".join(["$ <client>", verb, "--project-dir", "<project-dir>",
                                  *[_quote(a) for a in c.argv]])
                if c.stdin is not None:
                    shell += f" <<'JSON'\n{json.dumps(json.loads(c.stdin), indent=2)}\nJSON"
                lines += ["", f"### {example.title}", "", "```", put(shell), "```", "",
                          f"Answer, exit {c.result.returncode}:", "", "```",
                          put(c.result.stdout.rstrip("\n")), "```"]
        return "\n".join(lines) + "\n"

    # ── the tests ──

    def test_the_committed_examples_are_the_ones_the_calls_make(self):
        if os.environ.get(WRITE_VARIABLE) == "1":
            EXAMPLES.write_text(self.text, encoding="utf-8")
        committed = EXAMPLES.read_text(encoding="utf-8") if EXAMPLES.is_file() else ""
        if committed != self.text:
            diff = "".join(list(difflib.unified_diff(
                committed.splitlines(True), self.text.splitlines(True),
                fromfile=f"{EXAMPLES_NAME} (committed)", tofile="the calls made"))[:80])
            self.fail(f"{EXAMPLES_NAME} is not what the calls make: {WRITE_ANEW}.\n{diff}")

    def test_the_examples_hold_no_id_time_or_path_that_changes_from_run_to_run(self):
        text = self.text
        for changing in (r"ses-[0-9a-f]", r"evt-\d", r"\b\d{13}\b", r"127\.0\.0\.1:\d+"):
            self.assertEqual(re.findall(changing, text), [], changing)
        self.assertNotIn(str(self.scratch), text)
        self.assertIn("<session-id-1>", text)
        self.assertIn("<time-ms>", text)

    def test_the_examples_hold_no_projects_own_data_name_or_key(self):
        text = self.text
        self.assertEqual(_UUID.findall(text), [], "no key and no id of any project or session")
        for own in (self.board.key, self.board.name, self.board.base, str(self.dispatcher.root),
                    "127.0.0.1", tempfile.gettempdir() + os.sep, str(Path.home()), "localhost"):
            self.assertNotIn(own, text)
        self.assertNotIn("CRUCIBLE_PROJECT_KEY", text)

    def test_each_command_of_the_contract_has_an_example_taken_and_each_refusal_says_why(self):
        verbs = list(commands())
        taken = {e.call.verb for e in self.examples if e.title.startswith("Taken")}
        self.assertEqual(sorted(set(verbs) - taken), [],
                         f"every command of {CONTRACT_NAME} §5 has an example taken")
        for example in self.examples:
            c = example.call
            with self.subTest(example=example.title, command=c.verb):
                self.assertEqual(c.axi.get("verb"), c.verb, c.why())
                if example.title.startswith("Taken"):
                    self.assertEqual((c.result.returncode, c.axi.get("ok")), (0, True), c.why())
                else:
                    self.assertNotEqual(c.result.returncode, 0, c.why())
                    self.assertIs(c.axi.get("ok"), False, c.why())
                    self.assertTrue(_reason(c.axi), f"a refusal says why: {c.why()}")
                    self.assertEqual(c.not_taken, example.title.startswith("Not taken"), c.why())
        self.assertIn(f"## `{verbs[0]}`", self.text)

    def test_every_flag_an_example_gives_is_in_its_commands_row_of_the_contract(self):
        table = commands()
        for example in self.examples:
            c = example.call
            with self.subTest(example=example.title, command=c.verb):
                listed = row_flags(row(table, c.verb))
                given = [a.split("=", 1)[0] for a in c.argv if a.startswith("--")]
                outside = [flag for flag in given if flag not in listed]
                # A flag outside the row is given only to show it refused,
                # and the refusal names it.
                named = [flag for flag in outside
                         if example.title.startswith("Refused") and flag in c.error]
                self.assertEqual(
                    outside, named,
                    f"{CONTRACT_NAME} §5's row for `{c.verb}` lists {listed}, and the example "
                    f"'{example.title}' gives {outside}: the contract and the examples differ")

    def example(self, title):
        found = [e for e in self.examples if e.title == title]
        self.assertEqual(len(found), 1, f"one example titled {title!r}")
        return found[0].call

    def test_the_examples_header_says_a_refusals_exit_in_the_contracts_words(self):
        header = self.text.split("**Placeholders:**", 1)[0]
        self.assertIn(f"**{REFUSAL_EXIT}** {rule(REFUSAL_EXIT)}", " ".join(header.split()))
        self.assertNotIn("Exit 2 is a refusal by the client, before anything is sent", header)

    def test_a_run_refused_for_want_of_a_cycle_speaks_of_no_runner(self):
        c = self.example("Refused: a run that would carry no cycle while one is active")
        self.assertEqual(c.result.returncode, 1, c.why())
        self.assertIn("nothing was filed", c.error, c.why())
        said = " ".join([c.error, *[str(h) for h in c.axi.get("help") or []]]).lower()
        self.assertNotIn("runner", said, f"auto-ingest runs no runner: {c.why()}")
        self.assertNotIn("nothing ran", said, f"auto-ingest runs nothing: {c.why()}")

    def test_the_help_after_a_folder_with_no_report_gives_the_whole_call_again(self):
        for title in ("Refused: a folder that holds no report",
                      "Refused: a folder that is not there"):
            c = self.example(title)
            with self.subTest(example=title):
                self.assertEqual(c.result.returncode, 1, c.why())
                again = [str(h) for h in c.axi.get("help") or []
                         if "auto-ingest" in str(h)]
                self.assertEqual(len(again), 1, f"one help gives the call again: {c.why()}")
                for flag in ("--agent", "--reports"):
                    self.assertIn(flag, again[0], f"the call again is whole: {c.why()}")

    def test_a_folder_with_a_report_that_cannot_be_read_is_refused_naming_it(self):
        c = self.example("Refused: a folder with a report that can't be read")
        self.assertEqual((c.result.returncode, c.axi.get("ok")), (1, False), c.why())
        self.assertIn(CUT_SHORT, c.error, c.why())
        # red-1's two runs taken are all it filed: the folder was not half filed.
        filed = [run.get("summary", {}).get("total") for run in runs(self.board, "red-1")]
        self.assertEqual(filed, [3, 3], c.why())


def _quote(arg):
    return arg if re.fullmatch(r"[\w<>./:@%+=,-]+", arg) else "'" + arg.replace("'", "'\\''") + "'"


if __name__ == "__main__":
    unittest.main()
