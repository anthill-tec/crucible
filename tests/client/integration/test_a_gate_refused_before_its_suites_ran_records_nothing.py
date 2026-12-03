"""A pre-merge gate refused before any of its suites ran records nothing.

A refusal before the suites is either RAISED (a `DeclarationRefused`, eda's
missing `ngspice` among them), which escapes to the shared `run_verb` and
posts nothing, or RETURNED: the client writes its own `ok: false` envelope and
returns a non-zero exit. Both are the same event, a gate that ran nothing, so
both record the same: no `pre-merge-gate` milestone, and none of the
milestone post's own identity bracket (`record_gate_outcome`,
`clients/_crucible_axi.py`), which is a heartbeat opening the identity, the
milestone, and an unregister when that heartbeat created the agent.

The returned refusals driven here:

  * every client's gate the fleet table yields (`client_files()`), with
    `--agent`, on the census drive (`drive`, the real client subprocess, from
    `test_every_run_names_the_board_events_it_filed`) against a
    `RecordingBoard` whose health lists no codec at all, so the board's codec
    refusal fires. Each is driven twice: with the agent pre-registered (every
    heartbeat answered `changed: false`) and with an agent the run's own
    heartbeat creates (`changed: true`);
  * eda's gate with an interpreter that cannot import pytest, and with one
    that cannot import `crucible_gate` (eda's harness and fixtures);
  * every other refusal a gate writes before anything runs, each driven on
    its own suite's harness and fixture with `--agent`: bun's off-template
    target; rust's cargo-nextest below its floor and its `[targets.ci]`
    entry at fault; go's missing toolchain and missing module; and eda's
    pytest probe that outlasts its timeout, its `crucible_gate` of another
    API version, its `crucible_gate` with no `perfboard` module, and its
    board taking no `crucible-events` stream for a gate script or for a
    deck. Each records no milestone, and none of its identity bracket.

The codec refusal does not come at the same point on every client, and the
drive itself says where. A gate that opened a run on the board
(`/api/v2/runs/start`) before its refusal ran its suite first: the codec
refusal came when its results were sent, so the gate ran its suite and keeps
its one `fail` milestone (its envelope says the suite "RAN, and was not
filed", `gate-suite-unreported`). A gate that opened no run refused before its
runner started, so it ran nothing and records nothing. Each client is put in
one group or the other by its own drives, never by a list kept here, and the
groups the drives yield are then held to the spec's: python, rust and go are
refused before their runner, and bun, mvn, arduino and eda run their suite.

What the gate still does is unchanged and is asserted to hold: it exits
non-zero and ends `ok: false` with the refusal's words. The posts a client
makes BEFORE its refusal are not this suite's business and are neither
required nor forbidden: a check step's compile record, and the identity
bracket of python's own gated run, whose removal of an agent it created is
bookkeeping and stays.

Guards beside them, which hold today and must keep holding:

  * a gate whose suite ran before the codec refusal posts exactly one
    `pre-merge-gate` milestone, `outcome: fail`, and its envelope keeps the
    codec refusal and its `gate-suite-unreported` warning;
  * a python gate whose fail-fast check step fails on that same board is a
    gate that ran a step, not a refusal: it still posts one `fail` milestone;
  * eda's gate refused for want of `ngspice` (a raised refusal) posts
    nothing at all.

The passing gate's `pass` milestone and the failing suite's `fail` milestone
with its counts are held by `test_the_gate_records_its_outcome_and_a_red_gate_stops_the_close`.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \\
        tests.client.integration.test_a_gate_refused_before_its_suites_ran_records_nothing
"""

import contextlib
import io
import os
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

from tests.client import load_client
from tests.client.eda_gate_interpreter import (
    build_gate_wheel,
    gate_python,
    no_gate_python,
    perfboardless_gate_python,
    stub_gate_python,
)
from tests.client.eda_project_harness import AGENT as EDA_AGENT
from tests.client.eda_project_harness import (
    EDA_CLIENT,
    EdaProject,
    diagnostics,
    envelope,
    pytestless_python,
    said,
    scratch,
)
from tests.client.fleet_client_table import client_files
from tests.client.go_client_harness import GoProject
from tests.client.integration import (
    test_a_rust_run_reads_its_projects_targets_declaration as rust_targets,
)
from tests.client.integration import (
    test_an_eda_gate_script_runs_and_is_filed_by_how_it_ended as gate_scripts,
)
from tests.client.integration import (
    test_an_eda_interpreter_is_resolved_or_refused as eda_interpreter,
)
from tests.client.integration import (
    test_an_eda_ngspice_deck_needs_ngspice_on_the_childs_path as ngspice_gate,
)
from tests.client.integration import (
    test_an_eda_ngspice_deck_needs_no_interpreter_and_reads_the_boards_health as deck_health,
)
from tests.client.integration import (
    test_an_eda_perfboard_layout_is_gated_from_its_committed_results as perfboard_layout,
)
from tests.client.integration import (
    test_every_run_names_the_board_events_it_filed as census,
)
from tests.client.integration import (
    test_the_bun_gate_runs_every_declared_frameworks_suite as bun_frameworks,
)
from tests.client.integration import (
    test_the_bun_gate_runs_the_marked_entry_as_its_whole_suite as bun_marked,
)
from tests.client.live_run_harness import RecordingBoard, new_scratch
from tests.client.rust_stream_harness import StreamedRustProject
from tests.client.the_bun_gate_runs_every_declared_frameworks_suite_helpers import (
    VITEST_JUNIT_ENV_ENTRY,
)

GATE = "pre-merge-gate"
MILESTONES = "/api/v2/milestones"
HEARTBEAT = "/api/v2/agents/heartbeat"
UNREGISTER = "/api/v2/agents/unregister"
RUN_START = census.START
GATE_MILESTONE_TYPE = "pre-merge-gate"

#: The warning a gate whose suite ran but was not filed carries.
GATE_SUITE_UNREPORTED = "gate-suite-unreported"

#: The board modes of this suite's census drives: a board whose health lists
#: no codec, with the agent pre-registered, or created by the run's heartbeat.
NO_CODEC = "no-codec"
NO_CODEC_CREATED = "no-codec-created"
_CENSUS_MODE = {NO_CODEC: census.CENSUS, NO_CODEC_CREATED: census.CREATED}

#: What every client's codec refusal says, whichever codec it names.
CODEC_REFUSAL_WORDS = "needs a board of version"

#: The message of the heartbeat `record_gate_outcome` opens the milestone
#: post's own identity with.
GATE_OUTCOME_IDENTITY_MESSAGE = "posting the pre-merge-gate outcome"

#: The clients whose gate runs inside a gated-run identity bracket of its own
#: (python's `gated_run`, and bun's, mvn's and arduino's): a heartbeat opens
#: it and, when that heartbeat created the agent, ONE silent unregister closes
#: it once the run is over. That is the run's own bookkeeping and stays. rust's,
#: go's and eda's gates open no such bracket, so remove nothing of their own.
GATED_RUN_BRACKET_CLIENTS = ("arduino", "bun", "mvn", "python")

#: The posts that file or open something on the board: everything but an
#: identity touch and the milestone.
_IDENTITY_OR_MILESTONE = (HEARTBEAT, UNREGISTER, MILESTONES)


def _no_codec_health(board):
    """The board's own health with every codec list emptied."""
    health = board.default_health()
    health["codecs"] = {kind: [] for kind in health.get("codecs") or {}}
    return health


def _census_driver(case):
    """A census drive whose own board modes (`NO_CODEC`, `NO_CODEC_CREATED`)
    are the census's, on a board whose health lists no codec. Built here so
    the census's own tests are never collected from this module."""

    class _NoCodecDrive(census.EveryFilingVerbNamesItsEventsTest):
        def _script_the_board(self, board, board_mode, project_key, agent_id, refused):
            ids = super()._script_the_board(
                board, _CENSUS_MODE.get(board_mode, board_mode), project_key,
                agent_id, refused)
            if board_mode in _CENSUS_MODE:
                board.script_health(_no_codec_health(board))
            return ids

        def runTest(self):  # pragma: no cover - never run as a test
            pass

    driver = _NoCodecDrive()
    case.addClassCleanup(driver.doCleanups)
    return driver


def _paths(drive):
    return [path for path, _ in drive.posts]


def _opened_a_run(drive):
    """Whether the gate opened a run on the board (`runs/start`) before its
    refusal: its runner started, so its suite ran."""
    return RUN_START in _paths(drive)


def _warning_codes(axi):
    return [w.get("code") for w in (axi or {}).get("warnings") or []
            if isinstance(w, dict)]


def _transcript(drive):
    return (f"{drive.transcript()} bodies="
            f"{[(p, {k: b.get(k) for k in ('message', 'silent', 'outcome')}) for p, b in drive.posts if isinstance(b, dict)]!r}")


def _after_its_own_run(client, posts):
    """The posts a gate whose heartbeat created its agent made once its own
    run was over: after the last one that filed or opened something (a
    compile record, a run's start, abort or ingest) and, for a client with a
    gated-run bracket, after the unregister that closed it. All of them when
    it filed nothing and has no bracket."""
    last = -1
    for i, (path, _) in enumerate(posts):
        if path not in _IDENTITY_OR_MILESTONE:
            last = i
    if client in GATED_RUN_BRACKET_CLIENTS:
        closed = [i for i, (path, _) in enumerate(posts) if path == UNREGISTER]
        if closed:
            last = max(last, closed[0])
    return posts[last + 1:]


class AGateTheBoardsCodecsRefusedRecordsNothingTest(unittest.TestCase):
    """Every client's gate, with `--agent`, against a board whose health lists
    no codec, the agent pre-registered and the agent its heartbeat created;
    and python's gate whose check step fails on that same board."""

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        cls.clients = sorted(client_files())
        driver = _census_driver(cls)
        cls.drives = {
            mode: {client: driver.drive(client, GATE, "pass", board_mode=mode)
                   for client in cls.clients}
            for mode in (NO_CODEC, NO_CODEC_CREATED)}
        cls.check_failed = driver.drive("python", GATE, census.COMPILE_FAIL,
                                        board_mode=NO_CODEC)
        # A client's suite ran before its refusal when any of its drives
        # opened a run; the split's own test holds both drives to agree.
        cls.suite_ran_first = sorted(
            client for client in cls.clients
            if any(_opened_a_run(cls.drives[mode][client]) for mode in cls.drives))
        cls.refused_before_its_runner = sorted(
            client for client in cls.clients if client not in cls.suite_ran_first)

    def each_drive(self, clients=None):
        for mode, drives in self.drives.items():
            for client in (self.clients if clients is None else clients):
                yield mode, client, drives[client]

    def test_the_fleet_table_yields_every_client_to_drive(self):
        self.assertEqual(
            self.clients, sorted(["arduino", "bun", "eda", "go", "mvn", "python", "rust"]),
            "the drive covers each client the fleet table yields")

    def test_the_drives_split_the_fleet_into_gates_refused_before_their_runner_and_gates_whose_suite_ran(self):
        """Both groups are driven, and each client's two drives agree on
        whether its runner started before the refusal. (The envelope's
        `gate-suite-unreported` warning cannot split them: rust's refusal
        carries it too, beside its own "nothing was run".)"""
        self.assertTrue(self.refused_before_its_runner,
                        "some gate is refused before its runner starts")
        self.assertTrue(self.suite_ran_first,
                        "some gate runs its suite before the refusal")
        self.assertEqual(sorted(self.refused_before_its_runner + self.suite_ran_first),
                         self.clients, "each client is in exactly one group")
        self.assertEqual(self.refused_before_its_runner, ["go", "python", "rust"],
                         "the gates the drives find refused before their runner are "
                         "exactly the spec's")
        self.assertEqual(self.suite_ran_first, ["arduino", "bun", "eda", "mvn"],
                         "the gates the drives find ran their suite first are exactly "
                         "the spec's")
        for client in self.clients:
            with self.subTest(client=client):
                opened = {mode: _opened_a_run(self.drives[mode][client])
                          for mode in self.drives}
                self.assertEqual(
                    len(set(opened.values())), 1,
                    f"{client}: both drives open a run, or neither does; {opened!r} "
                    f"{_transcript(self.drives[NO_CODEC][client])}")

    def test_each_refused_gate_still_exits_non_zero_and_ends_not_ok_with_the_refusal(self):
        for mode, client, drive in self.each_drive():
            with self.subTest(client=client, mode=mode):
                where = _transcript(drive)
                self.assertNotEqual(drive.result.returncode, 0,
                                    f"{client}: the refused gate exits non-zero; {where}")
                self.assertIs(drive.axi.get("ok"), False,
                              f"{client}: the gate's envelope ends ok: false; {where}")
                self.assertIn(CODEC_REFUSAL_WORDS, drive.result.stdout,
                              f"{client}: the envelope carries the board's codec "
                              f"refusal; {where}")

    def test_a_gate_whose_suite_ran_before_the_codec_refusal_posts_one_fail_milestone(self):
        for mode, client, drive in self.each_drive(self.suite_ran_first):
            with self.subTest(client=client, mode=mode):
                where = _transcript(drive)
                milestones = [body for path, body in drive.posts if path == MILESTONES]
                self.assertEqual(len(milestones), 1,
                                 f"{client}: a gate that ran its suite posts exactly "
                                 f"one milestone; {where}")
                self.assertEqual(milestones[0].get("type"), GATE_MILESTONE_TYPE, where)
                self.assertEqual(milestones[0].get("agentId"), drive.agent_id, where)
                self.assertEqual(milestones[0].get("outcome"), "fail",
                                 f"{client}: its suite ran and was not filed, so the "
                                 f"gate failed; {where}")

    def test_a_gate_whose_suite_ran_before_the_codec_refusal_keeps_the_refusal_and_names_its_suite_unreported(self):
        for mode, client, drive in self.each_drive(self.suite_ran_first):
            with self.subTest(client=client, mode=mode):
                where = _transcript(drive)
                self.assertIn(CODEC_REFUSAL_WORDS, drive.result.stdout,
                              f"{client}: the envelope keeps the codec refusal; {where}")
                self.assertIn(GATE_SUITE_UNREPORTED, _warning_codes(drive.axi),
                              f"{client}: the envelope says the suite ran and was not "
                              f"filed; {where}")

    def test_a_refused_gate_posts_no_milestone_for_a_pre_registered_agent(self):
        for client in self.refused_before_its_runner:
            drive = self.drives[NO_CODEC][client]
            with self.subTest(client=client):
                self.assertEqual(
                    [body for path, body in drive.posts if path == MILESTONES], [],
                    f"{client}: a gate refused before its suites ran posts no "
                    f"pre-merge-gate milestone; {_transcript(drive)}")

    def test_a_refused_gate_posts_no_milestone_for_an_agent_its_heartbeat_created(self):
        for client in self.refused_before_its_runner:
            drive = self.drives[NO_CODEC_CREATED][client]
            with self.subTest(client=client):
                self.assertEqual(
                    [body for path, body in drive.posts if path == MILESTONES], [],
                    f"{client}: a gate refused before its suites ran posts no "
                    f"pre-merge-gate milestone; {_transcript(drive)}")

    def test_a_refused_gate_opens_no_identity_to_post_a_milestone(self):
        for mode, client, drive in self.each_drive(self.refused_before_its_runner):
            with self.subTest(client=client, mode=mode):
                where = _transcript(drive)
                self.assertEqual(
                    [body for path, body in drive.posts if path == HEARTBEAT
                     and (body or {}).get("message") == GATE_OUTCOME_IDENTITY_MESSAGE],
                    [],
                    f"{client}: no heartbeat opens the milestone post's identity; {where}")

    def test_a_refused_gate_whose_heartbeat_created_its_agent_posts_nothing_once_its_run_is_over(self):
        """Whatever the message: once the run's own work (and its own
        bracket) is over, a refused gate posts no heartbeat, milestone or
        unregister."""
        for client in self.refused_before_its_runner:
            drive = self.drives[NO_CODEC_CREATED][client]
            with self.subTest(client=client):
                tail = _after_its_own_run(client, drive.posts)
                self.assertEqual(
                    [path for path, _ in tail], [],
                    f"{client}: nothing is posted for a milestone after the "
                    f"refused run; {_transcript(drive)}")

    def test_a_refused_gate_removes_no_agent_on_behalf_of_a_milestone(self):
        for client in self.refused_before_its_runner:
            with self.subTest(client=client, mode=NO_CODEC):
                drive = self.drives[NO_CODEC][client]
                self.assertEqual(
                    [body for path, body in drive.posts if path == UNREGISTER], [],
                    f"{client}: a pre-registered agent is never removed; "
                    f"{_transcript(drive)}")
            with self.subTest(client=client, mode=NO_CODEC_CREATED):
                drive = self.drives[NO_CODEC_CREATED][client]
                removed = [body for path, body in drive.posts if path == UNREGISTER]
                self.assertEqual(
                    len(removed), 1 if client in GATED_RUN_BRACKET_CLIENTS else 0,
                    f"{client}: only the run's own bracket removes the agent its "
                    f"heartbeat created, and nothing removes it for a milestone; "
                    f"{_transcript(drive)}")
                for body in removed:
                    self.assertEqual(body.get("agentId"), drive.agent_id,
                                     f"{client}: {_transcript(drive)}")
                    self.assertIs(body.get("silent"), True,
                                  f"{client}: {_transcript(drive)}")

    def test_a_python_gate_whose_check_step_failed_on_that_board_still_posts_one_fail_milestone(self):
        """A failing check step is a gate that ran a step, not a refusal."""
        drive = self.check_failed
        where = _transcript(drive)
        self.assertNotEqual(drive.result.returncode, 0, f"the gate failed; {where}")
        self.assertIs(drive.axi.get("ok"), False, where)
        self.assertNotIn(CODEC_REFUSAL_WORDS, drive.result.stdout,
                         f"the check step stopped the gate before the codec refusal; {where}")
        self.assertEqual(len(drive.posted("/api/v2/runs/compile")), 1,
                         f"the failing check filed its compile record; {where}")
        milestones = [body for path, body in drive.posts if path == MILESTONES]
        self.assertEqual(len(milestones), 1,
                         f"the gate posts exactly one milestone; {where}")
        self.assertEqual(milestones[0].get("type"), GATE_MILESTONE_TYPE, where)
        self.assertEqual(milestones[0].get("agentId"), drive.agent_id, where)
        self.assertEqual(milestones[0].get("outcome"), "fail",
                         f"a gate stopped by its failing check posts fail; {where}")


class AnEdaGateItsInterpreterRefusedRecordsNothingTest(unittest.TestCase):
    """eda's gate on the fixture project, refused by `_refuse` for its
    interpreter: one that cannot import pytest (the fixture's `eda-pytest`
    entries need it), and one that cannot import `crucible_gate` (a project
    declaring one `eda-gate` entry, whose script must never run)."""

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        cls.pytestless = pytestless_python(cls)
        cls.no_gate = no_gate_python(cls)

    def assert_refused_recording_nothing(self, project, result, why):
        where = f"{why}; posts={[p for p, _ in project.posts()]!r} {diagnostics(result)}"
        self.assertEqual(result.returncode, 1, f"the gate is refused with exit 1; {where}")
        axi = envelope(result.stdout)
        self.assertIsNotNone(axi, f"one envelope on stdout; {where}")
        self.assertIs((axi or {}).get("ok"), False, where)
        self.assertEqual([body for path, body in project.posts() if path == MILESTONES], [],
                         f"a gate refused before its suites ran posts no milestone; {where}")
        self.assertEqual(project.posts(), [],
                         f"nor any heartbeat or unregister for one: nothing is posted; {where}")
        return said(axi)

    def test_a_gate_whose_interpreter_cannot_import_pytest_posts_nothing(self):
        project = EdaProject(self)
        result = project.drive(GATE, python=self.pytestless)
        words = self.assert_refused_recording_nothing(
            project, result, "an interpreter that cannot import pytest")
        self.assertIn(self.pytestless, words, diagnostics(result))
        self.assertIn("pytest", words.replace(self.pytestless, ""),
                      f"the refusal says the interpreter needs pytest; {diagnostics(result)}")

    def test_a_gate_whose_interpreter_cannot_import_crucible_gate_posts_nothing(self):
        project = EdaProject(self)
        project.declare_only_the_board()
        project.write(gate_scripts.MARKED_SCRIPT, gate_scripts.MARKED_GATE)
        project.declare(gate_scripts.gate_entry("integration/net", gate_scripts.MARKED_SCRIPT))
        result = project.drive(GATE, python=self.no_gate)
        words = self.assert_refused_recording_nothing(
            project, result, "an interpreter that cannot import crucible_gate")
        self.assertIn("crucible_gate", words, diagnostics(result))
        self.assertFalse(
            Path(project.path(gate_scripts.MARKED_SCRIPT)).parent.joinpath(
                gate_scripts.RAN_MARKER).exists(),
            f"the gate script never ran; {diagnostics(result)}")


class AnEdaGateRefusedForWantOfNgspiceStillPostsNothingTest(unittest.TestCase):
    """A raised refusal: the eda gate whose deck finds no `ngspice` on its
    child's `PATH`, driven through that suite's own fixture."""

    @classmethod
    def setUpClass(cls):
        # A subclass of the fixture's own, kept out of this module's
        # namespace so its tests are not collected here.
        fixture = type("_NgspiceGateFixture",
                       (ngspice_gate.NoNgspiceOnTheChildPathIsRefusedTest,), {})
        cls.addClassCleanup(fixture.doClassCleanups)
        fixture.setUpClass()
        cls.drive = fixture.drives[ngspice_gate.GATE]

    def test_the_gate_refused_for_want_of_ngspice_posts_nothing(self):
        drive = self.drive
        self.assertNotEqual(drive.result.returncode, 0, drive.diag())
        self.assertIs((drive.axi or {}).get("ok"), False, drive.diag())
        self.assertIn(ngspice_gate.NGSPICE, said(drive.axi), drive.diag())
        self.assertEqual([p for p, _ in drive.posts if p == MILESTONES], [],
                         f"a raised refusal posts no milestone; {drive.diag()}")
        self.assertEqual(drive.posts, [], f"nor anything else; {drive.diag()}")


def _refusal_words(case, returncode, stdout, where):
    """The refused gate's words, once it is shown to exit non-zero with one
    `ok: false` envelope."""
    case.assertNotEqual(returncode, 0, f"the refused gate exits non-zero; {where}")
    axi = envelope(stdout)
    case.assertIsNotNone(axi, f"one envelope on stdout; {where}")
    case.assertIs((axi or {}).get("ok"), False, f"the envelope ends ok: false; {where}")
    return said(axi)


def _assert_recorded_nothing(case, posts, where):
    """No `pre-merge-gate` milestone, and none of the identity bracket its
    post opens: no heartbeat opening it, and no unregister."""
    case.assertEqual([body for path, body in posts if path == MILESTONES], [],
                     f"a gate refused before its suites ran posts no milestone; {where}")
    case.assertEqual(
        [body for path, body in posts if path == HEARTBEAT
         and (body or {}).get("message") == GATE_OUTCOME_IDENTITY_MESSAGE], [],
        f"no heartbeat opens the milestone post's identity; {where}")
    case.assertEqual([body for path, body in posts if path == UNREGISTER], [],
                     f"no agent is removed on behalf of a milestone; {where}")


class ABunGateRefusedForAnOffTemplateTargetRecordsNothingTest(
        bun_frameworks._GateFrameworksCase):
    """bun's gate, with `--agent`, over a package whose only target is a
    Vitest entry keyed `build`: refused before anything runs, on the bun
    gate suites' own package, fake `bun` and board."""

    def test_the_gate_refused_for_an_off_template_target_posts_nothing(self):
        self.declare({"build": "vitest run"},
                     {"targets": {"build": dict(VITEST_JUNIT_ENV_ENTRY)}})
        drive = self.gate()
        where = f"posts={self.board.posts()!r}; {drive.diag()}"
        self.assertEqual(drive.returncode, 1, f"the refusal exits 1, as before; {where}")
        axi = self.envelope(drive)
        self.assertEqual((axi.get("verb"), axi.get("ok")), (GATE, False), where)
        self.assertEqual(
            [w.get("detail") for w in self.warnings(drive)
             if w.get("code") == bun_marked.TARGET_REFUSED],
            [bun_marked.BUILD_OFF_TEMPLATE_DETAIL],
            f"the envelope keeps the refusal's own detail; {where}")
        self.assertEqual(self.spawns(), [], f"nothing ran; {where}")
        _assert_recorded_nothing(self, self.board.posts(), where)


class ARustGateRefusedBeforeItStreamsRecordsNothingTest(unittest.TestCase):
    """rust's gate, with `--agent`, on the streamed-run suites' project and
    fake cargo: refused for a cargo-nextest below its floor, and for a
    `[targets.ci]` entry declaring `junit`."""

    maxDiff = 8000
    GATE_ARGV = (GATE, "--min-free-g", "0", "--keep-target")

    def project(self):
        p = StreamedRustProject(self)
        subprocess.run(["git", "init", "-q", p.dir], check=True)
        return p

    def gate(self, p, **fake):
        result = p.drive(GATE, verb_argv=self.GATE_ARGV, FAKE_TOTAL="1", **fake)
        return result, f"posts={p.posts()!r}; {diagnostics(result)}"

    def test_the_gate_refused_for_an_old_nextest_posts_nothing(self):
        p = self.project()
        result, where = self.gate(p, FAKE_NEXTEST_VERSION="0.9.129")
        words = _refusal_words(self, result.returncode, result.stdout, where)
        self.assertIn("0.9.129", words, f"the refusal names the version found; {where}")
        _assert_recorded_nothing(self, p.posts(), where)

    def test_the_gate_refused_for_its_targets_entry_posts_nothing(self):
        p = self.project()
        Path(p.dir, "crucible.toml").write_text(
            rust_targets._client_table(p.board.url) + "\n[targets.ci]\n"
            + rust_targets.REFUSED_ENTRIES["junit"])
        result, where = self.gate(p)
        words = _refusal_words(self, result.returncode, result.stdout, where)
        self.assertIn("targets.ci", words, f"the refusal names the entry; {where}")
        self.assertIn("junit", words, f"the refusal names the field; {where}")
        _assert_recorded_nothing(self, p.posts(), where)


class AGoGateRefusedBeforeItsModulesRunRecordsNothingTest(unittest.TestCase):
    """go's gate, with `--agent`, on an empty project of the go suites'
    harness: refused with no `go` on `PATH`, and with a `go` at the floor
    (the recording shim stating it, running nothing) and no module."""

    maxDiff = 8000

    def gate(self, p, **extra):
        result = p.drive(verb=GATE, **extra)
        return result, f"posts={p.posts()!r}; {diagnostics(result)}"

    def test_the_gate_refused_for_want_of_a_toolchain_posts_nothing(self):
        p = GoProject(self, fixture=None)
        empty = os.path.join(new_scratch("go-gate-no-toolchain-"), "bin")
        os.makedirs(empty, exist_ok=True)
        result, where = self.gate(p, PATH=empty)
        words = _refusal_words(self, result.returncode, result.stdout, where)
        self.assertIn("PATH", words, f"the refusal names the missing toolchain; {where}")
        self.assertNotIn("no go module", words, f"not the module refusal; {where}")
        _assert_recorded_nothing(self, p.posts(), where)

    def test_the_gate_refused_for_want_of_a_module_posts_nothing(self):
        p = GoProject(self, fixture=None)
        result, where = self.gate(p, GO_SHIM_VERSION="go1.24.0", GO_SHIM_FAKE_ONLY="1")
        words = _refusal_words(self, result.returncode, result.stdout, where)
        self.assertIn("no go module was found", words,
                      f"the refusal names the missing module; {where}")
        self.assertEqual(p.test_calls(), [], f"no `go test` runs; {where}")
        _assert_recorded_nothing(self, p.posts(), where)


class AnEdaGateRefusedBehindTheMarkRecordsNothingTest(unittest.TestCase):
    """eda's gate, with `--agent`, refused by `_gate_entries_setting` for its
    other causes, each on the eda suites' own harness and fixtures: a
    pytest probe that outlasts its timeout (run in-process, the timeout
    patched short); a `crucible_gate` stating another API version, and one
    with no `perfboard` module; and a board that takes no `crucible-events`
    stream, for a gate script and for a deck."""

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        cls.stub = stub_gate_python(cls)
        cls.perfboardless = perfboardless_gate_python(cls)
        cls.gate = gate_python(
            cls, build_gate_wheel(scratch(cls, "eda-refused-gate-wheel-")))

    def gate_script_project(self, board=None):
        """A copy declaring one `eda-gate` entry, whose script says it ran."""
        if board is not None:
            self.addCleanup(board.close)
        project = EdaProject(self, board=board)
        project.declare_only_the_board()
        project.write(gate_scripts.MARKED_SCRIPT, gate_scripts.MARKED_GATE)
        project.declare(gate_scripts.gate_entry("integration/net", gate_scripts.MARKED_SCRIPT))
        return project

    def assert_script_never_ran(self, project, where):
        self.assertFalse(
            Path(project.path(gate_scripts.MARKED_SCRIPT)).parent.joinpath(
                gate_scripts.RAN_MARKER).exists(),
            f"the gate script never ran; {where}")

    def test_a_gate_whose_pytest_probe_outlasts_its_timeout_posts_nothing(self):
        project = EdaProject(self)
        root = scratch(self, "eda-gate-slow-python-")
        slow = os.path.join(root, "slow-python")
        Path(slow).write_text(f"#!/bin/sh\nexec sleep {eda_interpreter.SLOW_STUB_SLEEP_S}\n")
        os.chmod(slow, 0o700)
        client = load_client(EDA_CLIENT.name)
        run_module = client._axi()._RUN
        out, err = io.StringIO(), io.StringIO()
        argv = [str(EDA_CLIENT), GATE, "--agent", EDA_AGENT, "--project-dir", project.dir,
                "--python", slow]
        with mock.patch.object(run_module, "PYTEST_PROBE_TIMEOUT_S",
                               eda_interpreter.PATCHED_PROBE_TIMEOUT_S), \
                mock.patch.object(sys, "argv", argv), \
                mock.patch.dict(os.environ, project.env(), clear=True), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                code = client.main()
            except SystemExit as stop:
                code = stop.code if isinstance(stop.code, int) else 1
        out, err = out.getvalue(), err.getvalue()
        where = f"posts={project.posts()!r}; exit={code} stdout={out!r} stderr={err[-2000:]!r}"
        words = _refusal_words(self, code, out, where)
        self.assertIn(slow, words, f"the refusal names the interpreter; {where}")
        self.assertIn(str(eda_interpreter.PATCHED_PROBE_TIMEOUT_S), words,
                      f"the refusal names the probe's timeout; {where}")
        _assert_recorded_nothing(self, project.posts(), where)

    def test_a_gate_whose_crucible_gate_states_another_api_version_posts_nothing(self):
        project = self.gate_script_project()
        result = project.drive(GATE, python=self.stub)
        where = f"posts={project.posts()!r}; {diagnostics(result)}"
        words = _refusal_words(self, result.returncode, result.stdout, where)
        self.assertIn("crucible_gate", words, f"the refusal names crucible_gate; {where}")
        self.assert_script_never_ran(project, where)
        _assert_recorded_nothing(self, project.posts(), where)

    def test_a_gate_whose_crucible_gate_has_no_perfboard_module_posts_nothing(self):
        project = EdaProject(self)
        project.declare_only_the_board()
        perfboard_layout.lay_down(project)
        project.declare(perfboard_layout.perfboard_entry())
        result = project.drive(GATE, python=self.perfboardless)
        where = f"posts={project.posts()!r}; {diagnostics(result)}"
        words = _refusal_words(self, result.returncode, result.stdout, where)
        self.assertIn("crucible_gate.perfboard", words,
                      f"the refusal names crucible_gate.perfboard; {where}")
        _assert_recorded_nothing(self, project.posts(), where)

    def test_a_gate_whose_board_takes_no_gate_stream_posts_nothing(self):
        project = self.gate_script_project(board=RecordingBoard(stream_codec=False))
        result = project.drive(GATE, python=self.gate)
        where = f"posts={project.posts()!r}; {diagnostics(result)}"
        words = _refusal_words(self, result.returncode, result.stdout, where)
        self.assertIn(gate_scripts.STREAM_CODEC, words, f"the refusal names the codec; {where}")
        self.assert_script_never_ran(project, where)
        _assert_recorded_nothing(self, project.posts(), where)

    def test_a_gate_whose_board_takes_no_deck_stream_posts_nothing(self):
        deck = deck_health._DeckProject(
            self, f"{deck_health.sim_trait()}\n{deck_health.deck_table()}",
            board=RecordingBoard(stream_codec=False))
        drive = deck.drive(GATE)
        where = drive.diag()
        words = _refusal_words(self, drive.result.returncode, drive.result.stdout, where)
        self.assertIn(deck_health.STREAM_CODEC, words, f"the refusal names the codec; {where}")
        self.assertEqual(drive.calls, [], f"ngspice never runs; {where}")
        _assert_recorded_nothing(self, drive.posts, where)


if __name__ == "__main__":
    unittest.main()
