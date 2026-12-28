"""A dispatcher hands an agent's test reports on with
`<client> auto-ingest --agent <id> --reports <folder>`, and every client of
the fleet files them the same way.

The feature (`docs/CONTRACT-dispatcher-and-crucible.md` §4 point 9 and §5's
`auto-ingest` row): a folder holding `junit.xml`, one `TEST-*.xml` or several
`TEST-*.xml` is filed as ONE run of the agent named, with the totals of its
reports and under the cycle `--cycle` gives, by each of the seven clients
alike. The verb needs no tool of the stack, no `--crate` or module, and no
registration: the agent was made known by `session-start`, as the contract
says. It exits 0 when the run is filed, whatever its tests' results, and
non-zero with a reason when it is not (the folder empty, the folder missing,
the board refusing), never running a compile in its place. The reports it
was handed are left as they were. Without `--reports` each client does what
it did before; go, which never had the verb, refuses and asks for the
folder, with the exit of a call that is itself wrong. Each client's
`auto-ingest --help` says so.

A folder is taken whole or not at all (§5): one report among good ones that
isn't XML, is cut short, or is XML but no report has the verb file nothing
and send no run, exit 1, and name that file; once the folder is mended the
same call files one run with the full totals. A report of no tests is filed,
as a run of 0. A full path to the folder is read from anywhere, a relative
one from `--project-dir`, never from where the dispatcher runs.

The folder is refused exactly for a report the board can't read, and for
nothing else. A report is judged as it is sent, as UTF-8 text, and as the
board's own reader takes it: a UTF-16 report, or one whose root is under a
prefix, refuses the folder; a raw ESC byte, `&#27;`, an undefined entity, a
UTF-8 byte-order mark, a default namespace or a DTD named (and never fetched)
is filed whole. For each of those reports, and for the committed reports of
real runners, the client refuses if and only if the board, given the same
text, skips it: the board is asked, through the scratch board, rather than a
second copy of its rules.

No fake can prove the totals and the cycle: the board's own JUnit decoding
and storage of the run are what a dispatcher relies on, so they are read back
from a real scratch board (`tests/client/real_board.py`, `bun run
src/server.ts` over a temp store on a free port). The board stands behind its
recording proxy, which logs every request a drive made and, for the refusal
case only, answers the run routes itself.

Every client runs as a subprocess from a scratch copy of the fleet
(`project_create_harness.ScratchFleet`) that declares that board. Its PATH
holds the interpreter, `git` and a tripwire for every stack tool (`bun`,
`cargo`, `mvn`, `go`, `make`, `arduino-cli`, ...): a tripwire that is run
logs itself and fails, so a drive that reached for a tool is seen.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_a_handed_on_reports_folder_is_filed_as_one_run_by_every_client
"""

import hashlib
import json
import os
import shutil
import sys
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from tests.client.project_create_harness import CLIENT_SCRIPTS, ScratchFleet
from tests.client.real_board import REPO_ROOT, RealBoard
from tests.client.session_verbs_harness import (
    STRIPPED_ENV,
    USAGE_EXIT,
    drive,
    make_session_project,
    why,
)

VERB = "auto-ingest"

#: The seven clients, one table: every case below runs over all of them.
CLIENTS = tuple(CLIENT_SCRIPTS)

#: The stack tools no `auto-ingest --reports` may run. Each is a tripwire on
#: the drive's PATH.
STACK_TOOLS = ("bun", "bunx", "node", "npm", "npx", "cargo", "rustc", "mvn",
               "mvnw", "java", "go", "make", "arduino-cli", "pytest", "uv",
               "kicad-cli", "ngspice")

#: The run routes: a refusing board answers these itself, and an empty or
#: missing folder must reach none of them.
RUN_ROUTE = "/api/v2/runs"
COMPILE_ROUTE = "/api/v2/runs/compile"

#: The board's refusal, as the refusing proxy answers a run.
REFUSAL_ERROR = "scripted refusal: this board takes no run"

# ── the reports ────────────────────────────────────────────────────────────

_XML_HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n'


def _case(suite, name, outcome):
    if outcome == "pass":
        return f'    <testcase classname="{suite}" name="{name}" time="0.010"/>\n'
    if outcome == "fail":
        return (f'    <testcase classname="{suite}" name="{name}" time="0.010">'
                f'<failure message="expected 2, got 3" type="AssertionError">'
                f'AssertionError: expected 2, got 3</failure></testcase>\n')
    return (f'    <testcase classname="{suite}" name="{name}" time="0.010">'
            f'<skipped/></testcase>\n')


def _suite(suite, outcomes):
    """One `<testsuite>` of `outcomes` (`(name, "pass"|"fail"|"skip")`)."""
    failures = sum(1 for _, o in outcomes if o == "fail")
    skipped = sum(1 for _, o in outcomes if o == "skip")
    cases = "".join(_case(suite, name, o) for name, o in outcomes)
    return (f'  <testsuite name="{suite}" tests="{len(outcomes)}" '
            f'failures="{failures}" errors="0" skipped="{skipped}" '
            f'time="{0.010 * len(outcomes):.3f}">\n{cases}  </testsuite>\n')


def _testsuites(*suites):
    """A `junit.xml` document, rooted at `<testsuites>` as bun writes it."""
    return _XML_HEAD + "<testsuites>\n" + "".join(suites) + "</testsuites>\n"


def _surefire(suite):
    """A `TEST-*.xml` document, rooted at its one `<testsuite>`."""
    return _XML_HEAD + suite.lstrip()


_WIDGET = (("turns", "pass"), ("stops", "fail"), ("waits", "skip"))
_ALPHA = (("opens", "pass"), ("closes", "fail"))
_BETA = (("locks", "pass"), ("unlocks", "pass"), ("jams", "skip"))

#: Each folder a dispatcher may hand on: its files, and the totals the board
#: must store for the one run they make. Every folder holds a failed test.
FOLDERS = {
    "junit.xml": {
        "files": {"junit.xml": _testsuites(_suite("widget", _WIDGET))},
        "totals": {"total": 3, "passed": 1, "failed": 1, "pending": 1},
    },
    "one TEST-*.xml": {
        "files": {"TEST-widget.xml": _surefire(_suite("widget", _WIDGET))},
        "totals": {"total": 3, "passed": 1, "failed": 1, "pending": 1},
    },
    "several TEST-*.xml": {
        "files": {"TEST-alpha.xml": _surefire(_suite("alpha", _ALPHA)),
                  "TEST-beta.xml": _surefire(_suite("beta", _BETA))},
        "totals": {"total": 5, "passed": 3, "failed": 1, "pending": 1},
    },
}

#: The reports a folder taken whole or not at all is tried with: two good
#: ones, and a third that can't be read, in each way it can fail. Mended, the
#: third is `MENDED`, and the folder's run has `MENDED_TOTALS`.
_GAMMA = (("starts", "pass"), ("halts", "pass"))
GOOD_BESIDE = {"TEST-alpha.xml": _surefire(_suite("alpha", _ALPHA)),
               "TEST-beta.xml": _surefire(_suite("beta", _BETA))}
UNREADABLE_NAME = "TEST-gamma.xml"
_GAMMA_DOCUMENT = _surefire(_suite("gamma", _GAMMA))
UNREADABLE = {
    "one that isn't XML": "the runner crashed before it wrote its report\n",
    "one cut short": _GAMMA_DOCUMENT[:len(_GAMMA_DOCUMENT) // 2],
    "one that is XML but no report": (_XML_HEAD + "<project><name>widget</name>"
                                      "<version>1.0</version></project>\n"),
}
MENDED = _GAMMA_DOCUMENT
MENDED_TOTALS = {"total": 7, "passed": 5, "failed": 1, "pending": 1}

#: A report of no tests: filed, as a run of 0.
NO_TESTS = _testsuites('  <testsuite name="widget" tests="0" failures="0" errors="0" '
                       'skipped="0" time="0.000">\n  </testsuite>\n')
NO_TESTS_TOTALS = {"total": 0, "passed": 0, "failed": 0, "pending": 0}

#: What becomes of a folder holding one report of the table below beside
#: `GOOD_BESIDE`.
REFUSED = "refused whole"
FILED = "filed whole"

#: The path the table's DTD names, on the scratch board's recording proxy:
#: neither a client nor the board may ever fetch it.
NEVER_FETCHED = "/never-fetched.dtd"

#: The agent the board's own judgement of a report is asked under: a
#: fixture of the board's state, registered over HTTP, never a client's.
BOARD_READER = "board-reader"

#: The board's warning for a report its reader can't take.
REPORT_SKIPPED = "report-skipped"

#: The totals of a folder filed whole: `GOOD_BESIDE` and a gamma report of
#: one passed and one failed test.
JUDGED_TOTALS = {"total": 7, "passed": 4, "failed": 2, "pending": 1}


def _gamma(*, prolog=_XML_HEAD, root_attrs="", message="expected 2, got 3",
           text="AssertionError: expected 2, got 3"):
    """A gamma `<testsuite>` of one passed and one failed test, with the
    failure's `message` and `text` as given."""
    return (f'{prolog}<testsuite{root_attrs} name="gamma" tests="2" failures="1" '
            f'errors="0" skipped="0" time="0.020">\n'
            '    <testcase classname="gamma" name="starts" time="0.010"/>\n'
            '    <testcase classname="gamma" name="halts" time="0.010">'
            f'<failure message="{message}" type="AssertionError">{text}</failure>'
            '</testcase>\n'
            '</testsuite>\n')


def judged_reports(board_url):
    """The table: `{case: (fate, the report's bytes)}`, each report to sit as
    `UNREADABLE_NAME` beside `GOOD_BESIDE`. The DTD named is on `board_url`,
    where a fetch of it would be seen."""
    prefixed = (_XML_HEAD + '<j:testsuites xmlns:j="urn:example:junit">\n'
                + _gamma(prolog="") + "</j:testsuites>\n")
    return {
        "UTF-16 with its byte-order mark": (
            REFUSED, _gamma(prolog='<?xml version="1.0" encoding="UTF-16"?>\n').encode("utf-16")),
        "a root under a prefix": (REFUSED, prefixed.encode("utf-8")),
        **{case: (REFUSED, document.encode("utf-8")) for case, document in UNREADABLE.items()},
        "a raw ESC byte in a failure's text": (
            FILED, _gamma(text="\x1b[31mAssertionError: expected 2, got 3\x1b[0m").encode("utf-8")),
        "`&#27;` in a `message`": (
            FILED, _gamma(message="&#27;[31mexpected 2, got 3&#27;[0m").encode("utf-8")),
        "an undefined entity such as `&nbsp;`": (
            FILED, _gamma(text="AssertionError: expected&nbsp;2, got&nbsp;3").encode("utf-8")),
        "a UTF-8 byte-order mark": (FILED, b"\xef\xbb\xbf" + _gamma().encode("utf-8")),
        "a default namespace on the root": (
            FILED, _gamma(root_attrs=' xmlns="urn:example:junit"').encode("utf-8")),
        "a DTD named and not fetched": (
            FILED, _gamma(prolog=_XML_HEAD + f'<!DOCTYPE testsuite SYSTEM '
                                             f'"{board_url}{NEVER_FETCHED}">\n').encode("utf-8")),
    }


#: The committed reports of real runners (pytest, xmlrunner, bun, nextest,
#: surefire, failsafe, arduino), relative to the repository.
RUNNER_FIXTURE_GLOBS = ("tests/fixtures/reports/**/*.xml",
                        "tests/fixtures/nextest/runs/*/junit.xml",
                        "tests/fixtures/surefire-console/*/*.junit.xml")


def runner_fixtures():
    """`{name in the folder: the report's bytes}` of every committed report
    of a real runner, each named `TEST-<its path>.xml`."""
    found = {}
    for pattern in RUNNER_FIXTURE_GLOBS:
        for path in sorted(REPO_ROOT.glob(pattern)):
            if path.name == "pom.xml":
                continue
            relative = path.relative_to(REPO_ROOT / "tests" / "fixtures").with_suffix("")
            found[f"TEST-{_slug(str(relative))}.xml"] = path.read_bytes()
    return found


def _as_sent(raw):
    """A report as a client sends it (§5: judged as it is sent, UTF-8 text):
    its bytes read as UTF-8, a byte that is no UTF-8 replaced, as a JSON body
    must carry it."""
    return raw.decode("utf-8", errors="replace")

#: An all-green report, for the drives without `--reports`.
_GREEN = (("turns", "pass"), ("stops", "pass"))
GREEN_TOTALS = {"total": 2, "passed": 2, "failed": 0, "pending": 0}

#: Where each client reads its reports when no `--reports` is given, as it
#: did before (relative to the project root), and the report it reads there.
#: go is absent: it had no `auto-ingest`.
DEFAULT_REPORTS = {
    "python": ("test-reports", "TEST-widget.xml"),
    "eda": ("test-reports", "TEST-widget.xml"),
    "bun": ("test-reports", "junit.xml"),
    "arduino": ("tests/native/reports", "TEST-widget.xml"),
    "mvn": ("target/surefire-reports", "TEST-widget.xml"),
    "rust": ("target/nextest/default", "junit.xml"),
}

#: What each client needs on its command line, without `--reports`, to read
#: its own default place as before.
DEFAULT_ARGV = {"rust": ("--crate", "widget")}


def _slug(text):
    return "".join(c if c.isalnum() else "-" for c in text).strip("-").lower()


def _write_files(folder, files):
    folder.mkdir(parents=True, exist_ok=True)
    for name, text in files.items():
        (folder / name).write_text(text, encoding="utf-8")


def _write_bytes(folder, files):
    folder.mkdir(parents=True, exist_ok=True)
    for name, raw in files.items():
        (folder / name).write_bytes(raw)


def _snapshot(folder):
    """`{name: sha256}` of every entry of `folder`."""
    return {entry.name: hashlib.sha256(entry.read_bytes()).hexdigest()
            for entry in sorted(Path(folder).iterdir())}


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


def _active_cycle(board, name):
    """A plan of the board's project whose one cycle is active: its id. A
    fixture of the board's own state, made over HTTP."""
    orchestrator = f"{name}-orchestrator"
    status, registered = _request(board.base, "POST", "/api/v2/agents/register", {
        "projectKey": board.key, "agentId": orchestrator, "role": "ORCHESTRATOR"})
    if not registered.get("ok"):
        raise RuntimeError(f"fixture: orchestrator register refused {status} {registered!r}")
    status, filed = _request(board.base, "POST", f"/api/v2/projects/{board.key}/plans", {
        "agentId": orchestrator, "cr": f"{name}-plan", "cycles": [{"label": "solo"}]})
    if not filed.get("ok"):
        raise RuntimeError(f"fixture: plan file refused {status} {filed!r}")
    cycle_id = filed["cycles"][0]["id"]
    status, moved = _request(
        board.base, "PATCH",
        f"/api/v2/projects/{board.key}/plans/{filed['planId']}/cycles/{cycle_id}",
        {"agentId": orchestrator, "status": "active"})
    if not moved.get("ok"):
        raise RuntimeError(f"fixture: cycle activation refused {status} {moved!r}")
    return cycle_id


def _route(record):
    return record["path"].split("?", 1)[0]


class _Drive:
    """One `auto-ingest` drive: its process, its envelope, the requests the
    board received during it, and the stack tools it ran."""

    def __init__(self, result, axi, records, tools_run):
        self.result = result
        self.axi = axi
        self.records = records
        self.tools_run = tools_run

    def posted(self, route):
        return [r for r in self.records
                if r["method"] == "POST" and _route(r) == route]

    def run_posts(self):
        """Every POST to a run route (`/api/v2/runs` and below)."""
        return [r for r in self.records if r["method"] == "POST"
                and (_route(r) == RUN_ROUTE or _route(r).startswith(RUN_ROUTE + "/"))]

    def diag(self):
        routes = [(r["method"], r["path"], r.get("status")) for r in self.records]
        return f"{why(self.result, self.axi)} requests={routes!r} tools_run={self.tools_run!r}"


def _has_reason(axi):
    """Whether a refusing envelope says why: a non-empty `error`, or a
    warning that names a code."""
    if str(axi.get("error") or "").strip():
        return True
    return any(isinstance(w, dict) and str(w.get("code") or "").strip()
               for w in axi.get("warnings") or [])


_MODULE = {}


def setUpModule():
    bun = shutil.which("bun")
    if bun is None:
        raise RuntimeError("bun is required to boot the real scratch board")
    board = RealBoard(bun, "handed-on-reports", proxy=True)
    try:
        fleet = ScratchFleet(board.url)
    except BaseException:
        board.close()
        raise
    try:
        cycle_id = _active_cycle(board, "handed-on-reports")
    except BaseException:
        fleet.close()
        board.close()
        raise
    _MODULE.update(board=board, fleet=fleet, cycle_id=cycle_id)


def tearDownModule():
    fleet = _MODULE.pop("fleet", None)
    if fleet is not None:
        fleet.close()
    board = _MODULE.pop("board", None)
    if board is not None:
        board.close()


class _HandedOnReportsCase(unittest.TestCase):
    """The module's board, fleet and active cycle, a scratch area per class,
    a PATH of tripwires, and one drive of a client's verb."""

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.board = _MODULE["board"]
        cls.fleet = _MODULE["fleet"]
        cls.cycle_id = _MODULE["cycle_id"]
        cls.scratch = Path(cls.fleet.root) / f"scratch-{_slug(cls.__name__)}"
        cls.scratch.mkdir(parents=True, exist_ok=True)
        cls.tool_log = cls.scratch / "tools-run.log"
        cls.path = cls._tripwire_path()
        cls.drives = {}
        cls.roots = []
        cls.drive_all()

    @classmethod
    def tearDownClass(cls):
        for root in cls.roots:
            shutil.rmtree(root, ignore_errors=True)
        shutil.rmtree(cls.scratch, ignore_errors=True)
        super().tearDownClass()

    @classmethod
    def drive_all(cls):
        raise NotImplementedError

    @classmethod
    def _tripwire_path(cls):
        """A PATH holding the interpreter and `git`, and a tripwire for each
        stack tool that logs its run to `tool_log` and fails."""
        tools = cls.scratch / "tripwires"
        tools.mkdir()
        for tool in STACK_TOOLS:
            wire = tools / tool
            wire.write_text(
                "#!/bin/sh\n"
                f"echo \"{tool} $*\" >> '{cls.tool_log}'\n"
                "exit 97\n", encoding="utf-8")
            wire.chmod(0o755)
        kept = cls.scratch / "kept"
        kept.mkdir()
        for name, target in (("python3", sys.executable), ("python", sys.executable),
                             ("git", shutil.which("git"))):
            if target:
                (kept / name).symlink_to(target)
        return os.pathsep.join((str(tools), str(kept)))

    @classmethod
    def project(cls):
        root = make_session_project(cls.board.url, cls.board.key)
        cls.roots.append(root)
        return root

    @classmethod
    def start_session(cls, client, root, agent):
        """The agent made known as the contract says: `session-start` through
        the same client, bound to the active cycle. It is never registered."""
        result, axi = drive(cls.fleet.script(client), "session-start", root,
                            "--agent", agent, "--role", "GREEN",
                            "--cycle", str(cls.cycle_id))
        if result.returncode != 0 or axi.get("ok") is not True:
            raise RuntimeError(f"fixture: {client} session-start {agent}: "
                               f"{why(result, axi)}")

    @classmethod
    def ingest(cls, client, root, *argv, verb=VERB, cwd=None):
        """One `<verb> --project-dir <root> <argv>` of `client` on the
        tripwire PATH, run from `cwd` (the root's parent when not given),
        with what the board received and the tools run."""
        env = {k: v for k, v in os.environ.items() if k not in STRIPPED_ENV}
        env["PATH"] = cls.path
        mark = cls.board.proxy.count()
        if cls.tool_log.exists():
            cls.tool_log.unlink()
        result, axi = drive(cls.fleet.script(client), verb, root, *argv, env=env, cwd=cwd)
        tools_run = (cls.tool_log.read_text(encoding="utf-8").splitlines()
                     if cls.tool_log.exists() else [])
        return _Drive(result, axi, cls.board.proxy.since(mark), tools_run)

    def stored_runs(self, agent):
        """Every run of `agent` the board stores, each read back whole."""
        return [self.board.event(str(e["id"])) for e in self.board.test_events(agent)]


class AHandedOnFolderIsFiledAsOneRunTest(_HandedOnReportsCase):
    """Each client is handed each form of folder, for an agent of its own that
    only `session-start` made known, with `--cycle` naming the active
    cycle."""

    @classmethod
    def drive_all(cls):
        cls.agents = {}
        cls.before = {}
        cls.after = {}
        for client in CLIENTS:
            for form, folder in FOLDERS.items():
                agent = f"handed-{client}-{_slug(form)}"
                root = cls.project()
                reports = cls.scratch / f"{client}-{_slug(form)}"
                _write_files(reports, folder["files"])
                cls.before[(client, form)] = _snapshot(reports)
                cls.start_session(client, root, agent)
                cls.agents[(client, form)] = agent
                cls.drives[(client, form)] = cls.ingest(
                    client, root, "--agent", agent, "--reports", str(reports),
                    "--cycle", str(cls.cycle_id))
                cls.after[(client, form)] = _snapshot(reports)

    def each(self):
        """`(client, folder, drive)` for every client and folder."""
        return [(client, form, self.drives[(client, form)])
                for client in CLIENTS for form in FOLDERS]

    def test_the_run_is_filed_and_the_verb_exits_zero_though_a_test_failed(self):
        for client, form, run in self.each():
            with self.subTest(client=client, case=form):
                self.assertEqual(run.result.returncode, 0, run.diag())
                self.assertEqual(run.axi.get("verb"), VERB, run.diag())
                self.assertIs(run.axi.get("ok"), True, run.diag())

    def test_the_folder_is_filed_as_exactly_one_run_of_the_agent(self):
        for client, form, run in self.each():
            with self.subTest(client=client, case=form):
                stored = self.stored_runs(self.agents[(client, form)])
                self.assertEqual(len(stored), 1, f"stored={stored!r} {run.diag()}")
                self.assertEqual(stored[0].get("agentId"), self.agents[(client, form)],
                                 run.diag())
                self.assertEqual(len(run.posted(RUN_ROUTE)), 1, run.diag())

    def test_the_run_holds_the_folders_totals_on_every_client(self):
        for client, form, run in self.each():
            with self.subTest(client=client, case=form):
                stored = self.stored_runs(self.agents[(client, form)])
                self.assertEqual(len(stored), 1, run.diag())
                summary = stored[0].get("summary") or {}
                self.assertEqual({k: summary.get(k) for k in FOLDERS[form]["totals"]},
                                 FOLDERS[form]["totals"], run.diag())

    def test_the_run_is_filed_under_the_cycle_given(self):
        for client, form, run in self.each():
            with self.subTest(client=client, case=form):
                stored = self.stored_runs(self.agents[(client, form)])
                self.assertEqual([r.get("cycleId") for r in stored], [self.cycle_id],
                                 run.diag())

    def test_no_stack_tool_and_no_compile_run_is_used(self):
        for client, form, run in self.each():
            with self.subTest(client=client, case=form):
                self.assertEqual(run.tools_run, [], run.diag())
                self.assertEqual(run.posted(COMPILE_ROUTE), [], run.diag())

    def test_the_agent_is_never_registered_by_the_verb(self):
        for client, form, run in self.each():
            with self.subTest(client=client, case=form):
                self.assertEqual(run.posted("/api/v2/agents/register"), [], run.diag())

    def test_the_reports_handed_on_are_left_byte_for_byte(self):
        for client, form, run in self.each():
            with self.subTest(client=client, case=form):
                self.assertEqual(self.after[(client, form)], self.before[(client, form)],
                                 run.diag())


class AFolderThatCannotBeFiledIsRefusedWithAReasonTest(_HandedOnReportsCase):
    """Each client is handed an empty folder, a folder that is not there, and a
    good folder the board refuses."""

    CASES = ("an empty folder", "a missing folder", "a refusing board")

    @classmethod
    def drive_all(cls):
        cls.before = {}
        cls.after = {}
        for client in CLIENTS:
            for case in cls.CASES:
                agent = f"refused-{client}-{_slug(case)}"
                root = cls.project()
                reports = cls.scratch / f"{client}-{_slug(case)}"
                if case == "an empty folder":
                    reports.mkdir()
                elif case == "a refusing board":
                    _write_files(reports, FOLDERS["several TEST-*.xml"]["files"])
                    cls.before[client] = _snapshot(reports)
                cls.start_session(client, root, agent)
                argv = ("--agent", agent, "--reports", str(reports),
                        "--cycle", str(cls.cycle_id))
                if case == "a refusing board":
                    cls.board.proxy.intercept = _refuse_runs
                    try:
                        cls.drives[(client, case)] = cls.ingest(client, root, *argv)
                    finally:
                        cls.board.proxy.intercept = None
                    cls.after[client] = _snapshot(reports)
                else:
                    cls.drives[(client, case)] = cls.ingest(client, root, *argv)

    def each(self, cases=None):
        """`(client, case, drive)` for every client and case."""
        return [(client, case, self.drives[(client, case)])
                for client in CLIENTS for case in cases or self.CASES]

    def test_the_verb_exits_non_zero_with_a_refusing_envelope(self):
        for client, case, run in self.each():
            with self.subTest(client=client, case=case):
                self.assertNotEqual(run.result.returncode, 0, run.diag())
                # The call is well formed: its refusal is the verb's, never
                # the command line's usage refusal.
                self.assertNotEqual(run.result.returncode, USAGE_EXIT, run.diag())
                self.assertEqual(run.axi.get("verb"), VERB, run.diag())
                self.assertIs(run.axi.get("ok"), False, run.diag())

    def test_an_empty_or_missing_folder_says_why_and_sends_no_run(self):
        for client, case, run in self.each(("an empty folder", "a missing folder")):
            with self.subTest(client=client, case=case):
                self.assertTrue(_has_reason(run.axi), run.diag())
                self.assertEqual(run.run_posts(), [], run.diag())

    def test_a_refusing_board_s_reason_reaches_the_envelope(self):
        for client, case, run in self.each(("a refusing board",)):
            with self.subTest(client=client, case=case):
                self.assertIn(REFUSAL_ERROR, json.dumps(run.axi), run.diag())
                self.assertEqual(run.posted(COMPILE_ROUTE), [], run.diag())

    def test_no_compile_run_or_stack_tool_takes_the_runs_place(self):
        for client, case, run in self.each():
            with self.subTest(client=client, case=case):
                self.assertEqual(run.tools_run, [], run.diag())
                self.assertEqual(run.posted(COMPILE_ROUTE), [], run.diag())

    def test_a_refused_folder_is_left_byte_for_byte(self):
        for client, case, run in self.each(("a refusing board",)):
            with self.subTest(client=client, case=case):
                self.assertEqual(self.after[client], self.before[client], run.diag())


class AFolderIsTakenWholeOrNotAtAllTest(_HandedOnReportsCase):
    """Each client is handed a folder of two good reports and a third that
    can't be read, in each of the three ways; then the same call again once
    the third is mended. And a folder whose one report holds no test."""

    @classmethod
    def drive_all(cls):
        cls.agents = {}
        cls.mended = {}
        for client in CLIENTS:
            for case, document in UNREADABLE.items():
                agent = f"whole-{client}-{_slug(case)}"
                root = cls.project()
                reports = cls.scratch / f"{client}-{_slug(case)}"
                _write_files(reports, {**GOOD_BESIDE, UNREADABLE_NAME: document})
                cls.start_session(client, root, agent)
                cls.agents[(client, case)] = agent
                argv = ("--agent", agent, "--reports", str(reports),
                        "--cycle", str(cls.cycle_id))
                cls.drives[(client, case)] = cls.ingest(client, root, *argv)
                (reports / UNREADABLE_NAME).write_text(MENDED, encoding="utf-8")
                cls.mended[(client, case)] = cls.ingest(client, root, *argv)
            agent = f"no-tests-{client}"
            root = cls.project()
            reports = cls.scratch / f"{client}-no-tests"
            _write_files(reports, {"junit.xml": NO_TESTS})
            cls.start_session(client, root, agent)
            cls.agents[(client, "no tests")] = agent
            cls.drives[(client, "no tests")] = cls.ingest(
                client, root, "--agent", agent, "--reports", str(reports),
                "--cycle", str(cls.cycle_id))

    def each(self):
        """`(client, case, drive)` for every client and unreadable report."""
        return [(client, case, self.drives[(client, case)])
                for client in CLIENTS for case in UNREADABLE]

    def test_a_folder_with_a_report_that_cannot_be_read_is_refused_with_exit_one(self):
        for client, case, run in self.each():
            with self.subTest(client=client, case=case):
                self.assertEqual(run.result.returncode, 1, run.diag())
                self.assertEqual(run.axi.get("verb"), VERB, run.diag())
                self.assertIs(run.axi.get("ok"), False, run.diag())

    def test_the_refusal_names_the_report_that_cannot_be_read(self):
        for client, case, run in self.each():
            with self.subTest(client=client, case=case):
                error = str(run.axi.get("error") or "")
                self.assertIn(UNREADABLE_NAME, error, run.diag())
                for good in GOOD_BESIDE:
                    self.assertNotIn(good, error, f"only the bad report is named: {run.diag()}")

    def test_nothing_of_the_folder_is_filed_or_sent(self):
        for client, case, run in self.each():
            with self.subTest(client=client, case=case):
                self.assertEqual(run.run_posts(), [], run.diag())
                self.assertEqual(run.tools_run, [], run.diag())
                stored = self.stored_runs(self.agents[(client, case)])
                self.assertEqual(len(stored), 1,
                                 f"the mended call's run alone: {stored!r} {run.diag()}")

    def test_the_same_call_once_the_folder_is_mended_files_one_run_with_the_full_totals(self):
        for client, case, run in self.each():
            mended = self.mended[(client, case)]
            with self.subTest(client=client, case=case):
                self.assertEqual(mended.result.returncode, 0, mended.diag())
                self.assertIs(mended.axi.get("ok"), True, mended.diag())
                self.assertEqual(len(mended.run_posts()), 1, mended.diag())
                stored = self.stored_runs(self.agents[(client, case)])
                self.assertEqual(len(stored), 1, f"{stored!r} {mended.diag()}")
                summary = stored[0].get("summary") or {}
                self.assertEqual({k: summary.get(k) for k in MENDED_TOTALS}, MENDED_TOTALS,
                                 f"{run.diag()} then {mended.diag()}")
                self.assertEqual(stored[0].get("cycleId"), self.cycle_id, mended.diag())

    def test_a_report_of_no_tests_is_filed_as_a_run_of_none(self):
        for client in CLIENTS:
            run = self.drives[(client, "no tests")]
            with self.subTest(client=client):
                self.assertEqual(run.result.returncode, 0, run.diag())
                self.assertIs(run.axi.get("ok"), True, run.diag())
                stored = self.stored_runs(self.agents[(client, "no tests")])
                self.assertEqual(len(stored), 1, run.diag())
                summary = stored[0].get("summary") or {}
                self.assertEqual({k: summary.get(k) for k in NO_TESTS_TOTALS},
                                 NO_TESTS_TOTALS, run.diag())


class EachReportIsJudgedAsTheBoardReadsItTest(_HandedOnReportsCase):
    """Each client is handed, for each report of `judged_reports`, a folder
    of that report beside `GOOD_BESIDE`; a folder of `GOOD_BESIDE` alone,
    whose run shows how the client sends; and a folder of every committed
    report of a real runner. The board's own judgement of each report is
    asked with the same text, under the codec the client sends."""

    @classmethod
    def drive_all(cls):
        # The board's judgement is asked in a project of its own, so that its
        # runs never crowd the drives' runs out of the project's events.
        status, project = _request(cls.board.base, "POST", "/api/v2/projects",
                                   {"name": BOARD_READER})
        if not project.get("ok"):
            raise RuntimeError(f"fixture: {BOARD_READER} project refused {status} {project!r}")
        cls.reader_key = project["project"]["key"]
        status, registered = _request(cls.board.base, "POST", "/api/v2/agents/register", {
            "projectKey": cls.reader_key, "agentId": BOARD_READER, "role": "report"})
        if not registered.get("ok"):
            raise RuntimeError(f"fixture: {BOARD_READER} register refused {status} {registered!r}")
        cls.table = judged_reports(cls.board.url)
        cls.fixtures = runner_fixtures()
        cls.agents = {}
        cls.judged = {}
        good = {name: text.encode("utf-8") for name, text in GOOD_BESIDE.items()}
        for client in CLIENTS:
            folders = {"good": good, "runner fixtures": cls.fixtures,
                       **{case: {**good, UNREADABLE_NAME: raw}
                          for case, (_fate, raw) in cls.table.items()}}
            for case, files in folders.items():
                agent = f"judged-{client}-{_slug(case)}"
                root = cls.project()
                reports = cls.scratch / f"{client}-{_slug(case)}"
                _write_bytes(reports, files)
                cls.start_session(client, root, agent)
                cls.agents[(client, case)] = agent
                cls.drives[(client, case)] = cls.ingest(
                    client, root, "--agent", agent, "--reports", str(reports),
                    "--cycle", str(cls.cycle_id))

    def rows(self, fate=None):
        """`(client, case, drive)` for every client and row of the table (of
        `fate`, when given)."""
        return [(client, case, self.drives[(client, case)])
                for client in CLIENTS for case, (row_fate, _raw) in self.table.items()
                if fate in (None, row_fate)]

    def board_skips(self, client, raw):
        """What the board's reader says of `raw` sent as `client` sends it,
        beside a good report: the `report-skipped` details it answers for it
        (none when it takes it)."""
        if (client, raw) in self.judged:
            return self.judged[(client, raw)]
        good = self.drives[(client, "good")]
        posts = good.posted(RUN_ROUTE)
        if len(posts) != 1 or not isinstance(posts[0].get("body"), dict):
            self.fail(f"{client} sent no one run of a folder of good reports: {good.diag()}")
        sent = posts[0]["body"]
        payload = {"projectKey": self.reader_key, "agentId": BOARD_READER,
                   "codec": sent.get("codec"), "data": [sent["data"][0], _as_sent(raw)]}
        payload.update({key: sent[key] for key in ("framework", "stack") if key in sent})
        status, answer = _request(self.board.base, "POST", RUN_ROUTE, payload)
        if answer.get("ok") is not True:
            self.fail(f"the board took no run of a good report beside the one judged: "
                      f"{status} {answer!r}")
        skipped = [w.get("detail") for w in answer.get("warnings") or []
                   if isinstance(w, dict) and w.get("code") == REPORT_SKIPPED]
        self.judged[(client, raw)] = skipped
        return skipped

    def test_a_report_the_board_cannot_read_refuses_the_folder_with_exit_one_naming_it(self):
        for client, case, run in self.rows(REFUSED):
            with self.subTest(client=client, case=case):
                self.assertEqual(run.result.returncode, 1, run.diag())
                self.assertEqual(run.axi.get("verb"), VERB, run.diag())
                self.assertIs(run.axi.get("ok"), False, run.diag())
                error = str(run.axi.get("error") or "")
                self.assertIn(UNREADABLE_NAME, error, run.diag())
                for good in GOOD_BESIDE:
                    self.assertNotIn(good, error, f"only the bad report is named: {run.diag()}")

    def test_a_report_the_board_cannot_read_has_nothing_of_the_folder_sent_or_filed(self):
        for client, case, run in self.rows(REFUSED):
            with self.subTest(client=client, case=case):
                self.assertEqual(run.run_posts(), [], run.diag())
                self.assertEqual(run.tools_run, [], run.diag())
                self.assertEqual(self.stored_runs(self.agents[(client, case)]), [], run.diag())

    def test_a_report_the_board_can_read_is_filed_whole_with_the_full_totals(self):
        for client, case, run in self.rows(FILED):
            with self.subTest(client=client, case=case):
                self.assertEqual(run.result.returncode, 0, run.diag())
                self.assertIs(run.axi.get("ok"), True, run.diag())
                self.assertEqual(len(run.posted(RUN_ROUTE)), 1, run.diag())
                stored = self.stored_runs(self.agents[(client, case)])
                self.assertEqual(len(stored), 1, f"{stored!r} {run.diag()}")
                summary = stored[0].get("summary") or {}
                self.assertEqual({k: summary.get(k) for k in JUDGED_TOTALS}, JUDGED_TOTALS,
                                 run.diag())
                self.assertEqual(stored[0].get("cycleId"), self.cycle_id, run.diag())

    def test_a_report_the_board_can_read_is_skipped_by_no_one(self):
        for client, case, run in self.rows(FILED):
            with self.subTest(client=client, case=case):
                posts = run.posted(RUN_ROUTE)
                self.assertEqual(len(posts), 1, run.diag())
                answered = (posts[0].get("answer") or {}).get("warnings") or []
                self.assertEqual([w for w in answered if w.get("code") == REPORT_SKIPPED], [],
                                 f"the board skipped a report: {run.diag()}")
                relayed = run.axi.get("warnings") or []
                self.assertEqual([w for w in relayed if isinstance(w, dict)
                                  and w.get("code") == REPORT_SKIPPED], [], run.diag())

    def test_the_dtd_a_report_names_is_never_fetched(self):
        case = "a DTD named and not fetched"
        for client in CLIENTS:
            self.board_skips(client, self.table[case][1])
        fetched = [record for record in self.board.proxy.since(0)
                   if _route(record) == NEVER_FETCHED]
        self.assertEqual(fetched, [], "a client or the board fetched the DTD a report names")
        for client in CLIENTS:
            run = self.drives[(client, case)]
            with self.subTest(client=client):
                self.assertEqual(run.result.returncode, 0, run.diag())
                self.assertEqual(len(self.stored_runs(self.agents[(client, case)])), 1,
                                 run.diag())

    def test_the_client_refuses_a_report_exactly_when_the_board_skips_it(self):
        for client, case, run in self.rows():
            with self.subTest(client=client, case=case):
                skipped = self.board_skips(client, self.table[case][1])
                refused = (run.result.returncode == 1 and run.axi.get("ok") is False
                           and run.run_posts() == [])
                self.assertEqual(
                    refused, bool(skipped),
                    f"the client and the board part over {case!r}: the board "
                    f"{'skips it ' + repr(skipped) if skipped else 'reads it'}, the client "
                    f"{'refuses the folder' if refused else 'does not refuse it'}: {run.diag()}")

    def test_the_committed_reports_of_real_runners_are_refused_exactly_when_the_board_skips_them(
            self):
        self.assertNotEqual(self.fixtures, {}, f"no report found under {RUNNER_FIXTURE_GLOBS!r}")
        for client in CLIENTS:
            run = self.drives[(client, "runner fixtures")]
            with self.subTest(client=client):
                skipped = sorted(name for name, raw in self.fixtures.items()
                                 if self.board_skips(client, raw))
                error = str(run.axi.get("error") or "")
                named = sorted(name for name in self.fixtures if f"/{name}" in error)
                if skipped:
                    self.assertEqual(run.result.returncode, 1, run.diag())
                    self.assertEqual(run.run_posts(), [], run.diag())
                    self.assertEqual(named, skipped, run.diag())
                else:
                    self.assertEqual(run.result.returncode, 0, run.diag())
                    self.assertIs(run.axi.get("ok"), True, run.diag())
                    self.assertEqual(named, [], run.diag())
                    self.assertEqual(len(self.stored_runs(self.agents[(client, "runner fixtures")])),
                                     1, run.diag())


class TheFoldersPathIsReadAsTheContractSaysTest(_HandedOnReportsCase):
    """Each client, run from a folder that is not the project's, is handed
    its folder by a full path outside the project, by a path relative to
    `--project-dir`, and by a path that is there only relative to where it
    runs."""

    CASES = ("a full path", "a path relative to the project",
             "a path there only from where the dispatcher runs")

    @classmethod
    def drive_all(cls):
        cls.agents = {}
        files = FOLDERS["several TEST-*.xml"]["files"]
        for client in CLIENTS:
            for case in cls.CASES:
                agent = f"path-{client}-{_slug(case)}"
                root = cls.project()
                here = cls.scratch / f"{client}-{_slug(case)}-runs-here"
                here.mkdir()
                if case == "a full path":
                    folder = cls.scratch / f"{client}-full-path" / "reports"
                    given = str(folder)
                elif case == "a path relative to the project":
                    folder = Path(root) / "handed" / "reports"
                    given = os.path.join("handed", "reports")
                else:
                    folder = here / "handed" / "reports"
                    given = os.path.join("handed", "reports")
                _write_files(folder, files)
                cls.start_session(client, root, agent)
                cls.agents[(client, case)] = agent
                cls.drives[(client, case)] = cls.ingest(
                    client, root, "--agent", agent, "--reports", given,
                    "--cycle", str(cls.cycle_id), cwd=here)

    def test_a_full_path_or_one_relative_to_the_project_is_filed_from_anywhere(self):
        totals = FOLDERS["several TEST-*.xml"]["totals"]
        for client in CLIENTS:
            for case in self.CASES[:2]:
                run = self.drives[(client, case)]
                with self.subTest(client=client, case=case):
                    self.assertEqual(run.result.returncode, 0, run.diag())
                    self.assertIs(run.axi.get("ok"), True, run.diag())
                    stored = self.stored_runs(self.agents[(client, case)])
                    self.assertEqual(len(stored), 1, run.diag())
                    summary = stored[0].get("summary") or {}
                    self.assertEqual({k: summary.get(k) for k in totals}, totals, run.diag())

    def test_a_relative_path_is_never_read_from_where_the_dispatcher_runs(self):
        case = self.CASES[2]
        for client in CLIENTS:
            run = self.drives[(client, case)]
            with self.subTest(client=client):
                self.assertEqual(run.result.returncode, 1, run.diag())
                self.assertIs(run.axi.get("ok"), False, run.diag())
                self.assertEqual(run.run_posts(), [], run.diag())
                self.assertEqual(self.stored_runs(self.agents[(client, case)]), [], run.diag())


def _refuse_runs(method, path, _body):
    route = path.split("?", 1)[0]
    if method == "POST" and (route == RUN_ROUTE or route.startswith(RUN_ROUTE + "/")):
        return 400, json.dumps({"ok": False, "error": REFUSAL_ERROR}).encode()
    return None


class WithoutReportsEachClientDoesWhatItDidTest(_HandedOnReportsCase):
    """Without `--reports`: the six clients that had the verb read their own
    default place as before; go asks for the folder."""

    @classmethod
    def drive_all(cls):
        cls.agents = {}
        for client, (where, name) in DEFAULT_REPORTS.items():
            agent = f"default-{client}"
            root = cls.project()
            document = (_testsuites(_suite("widget", _GREEN)) if name == "junit.xml"
                        else _surefire(_suite("widget", _GREEN)))
            _write_files(root / where, {name: document})
            cls.start_session(client, root, agent)
            cls.agents[client] = agent
            cls.drives[client] = cls.ingest(
                client, root, "--agent", agent, "--cycle", str(cls.cycle_id),
                *DEFAULT_ARGV.get(client, ()))
        # rust's own place, holding a failed test: it exits 1, as it did.
        agent = "default-rust-red"
        root = cls.project()
        _write_files(root / "target/nextest/default",
                     {"junit.xml": _testsuites(_suite("widget", _WIDGET))})
        cls.start_session("rust", root, agent)
        cls.agents["rust-red"] = agent
        cls.drives["rust-red"] = cls.ingest(
            "rust", root, "--agent", agent, "--cycle", str(cls.cycle_id),
            *DEFAULT_ARGV["rust"])
        # go, asked for the verb with no folder.
        agent = "default-go"
        root = cls.project()
        cls.start_session("go", root, agent)
        cls.drives["go"] = cls.ingest("go", root, "--agent", agent,
                                      "--cycle", str(cls.cycle_id))

    def test_each_client_files_its_own_default_place_as_before(self):
        for client in DEFAULT_REPORTS:
            with self.subTest(client=client):
                run = self.drives[client]
                self.assertEqual(run.result.returncode, 0, run.diag())
                self.assertIs(run.axi.get("ok"), True, run.diag())
                stored = self.stored_runs(self.agents[client])
                self.assertEqual(len(stored), 1, run.diag())
                summary = stored[0].get("summary") or {}
                self.assertEqual({k: summary.get(k) for k in GREEN_TOTALS},
                                 GREEN_TOTALS, run.diag())
                self.assertEqual(stored[0].get("cycleId"), self.cycle_id, run.diag())

    def test_rust_without_a_folder_still_exits_one_for_a_failed_test(self):
        run = self.drives["rust-red"]
        self.assertEqual(run.result.returncode, 1, run.diag())
        stored = self.stored_runs(self.agents["rust-red"])
        self.assertEqual(len(stored), 1, run.diag())
        self.assertEqual((stored[0].get("summary") or {}).get("failed"), 1, run.diag())

    def test_go_without_a_folder_refuses_and_asks_for_it(self):
        run = self.drives["go"]
        # A field missing: the call itself is wrong, which §5 says exits 2.
        self.assertEqual(run.result.returncode, USAGE_EXIT, run.diag())
        self.assertEqual(run.axi.get("verb"), VERB, run.diag())
        self.assertIs(run.axi.get("ok"), False, run.diag())
        self.assertIn("--reports", str(run.axi.get("error") or ""), run.diag())
        self.assertEqual(run.run_posts(), [], run.diag())
        self.assertEqual(run.tools_run, [], run.diag())


class WithoutReportsAReportThatCannotBeReadIsTakenAsBeforeTest(_HandedOnReportsCase):
    """Without `--reports`, a report that can't be read beside a good one in a
    client's own place is taken as it was before: only a folder handed on is
    taken whole or not at all. The clients whose own place holds several
    `TEST-*.xml`."""

    CLIENTS = tuple(client for client, (_, name) in DEFAULT_REPORTS.items()
                    if name.startswith("TEST-"))

    @classmethod
    def drive_all(cls):
        cls.agents = {}
        for client in cls.CLIENTS:
            where, name = DEFAULT_REPORTS[client]
            agent = f"default-unreadable-{client}"
            root = cls.project()
            _write_files(root / where, {name: _surefire(_suite("widget", _GREEN)),
                                        UNREADABLE_NAME: UNREADABLE["one cut short"]})
            cls.start_session(client, root, agent)
            cls.agents[client] = agent
            cls.drives[client] = cls.ingest(
                client, root, "--agent", agent, "--cycle", str(cls.cycle_id),
                *DEFAULT_ARGV.get(client, ()))

    def test_the_good_report_of_the_clients_own_place_is_filed_as_before(self):
        for client in self.CLIENTS:
            with self.subTest(client=client):
                run = self.drives[client]
                self.assertEqual(run.result.returncode, 0, run.diag())
                self.assertIs(run.axi.get("ok"), True, run.diag())
                stored = self.stored_runs(self.agents[client])
                self.assertEqual(len(stored), 1, run.diag())
                summary = stored[0].get("summary") or {}
                self.assertEqual({k: summary.get(k) for k in GREEN_TOTALS},
                                 GREEN_TOTALS, run.diag())


class EachClientsHelpSaysWhatTheVerbTakesTest(_HandedOnReportsCase):
    """`<client> auto-ingest --help` names the folder flag, both forms of
    report it files, and asks for no registration."""

    @classmethod
    def drive_all(cls):
        for client in CLIENTS:
            cls.drives[client] = cls.ingest(client, cls.project(), "--help")

    def test_each_help_names_reports_and_both_forms_of_report(self):
        for client in CLIENTS:
            with self.subTest(client=client):
                run = self.drives[client]
                self.assertEqual(run.result.returncode, 0, run.diag())
                for named in ("--reports", "junit.xml", "TEST-*.xml"):
                    self.assertIn(named, run.result.stdout, run.diag())

    def test_no_help_asks_for_a_registration(self):
        for client in CLIENTS:
            with self.subTest(client=client):
                run = self.drives[client]
                self.assertEqual(run.result.returncode, 0, run.diag())
                self.assertNotIn("must already be registered",
                                 " ".join(run.result.stdout.split()), run.diag())


if __name__ == "__main__":
    unittest.main()
