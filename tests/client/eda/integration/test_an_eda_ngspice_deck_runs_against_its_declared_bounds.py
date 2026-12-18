"""An eda project's ngspice deck runs as an `integration` entry and is read
against the bounds it declares.

A project maps `sim = "ngspice"` in `[eda.traits]` and declares each deck as
a `[[eda.ngspice.decks]]` table: a `.cir` `deck` and, optionally, a `meas`
table of bounds (`{ min, max }`, either side may be open). Each deck is the
entry `integration/sim/<stem>`. The `integration` tier verb (and
`integration --entry integration/sim/<stem>`) runs it:

- it opens a run (stack `eda`, framework `eda-ngspice`, tier `integration`)
  and streams a `run-start` stating 1 + the declared measurements;
- it runs `ngspice -b <deck file name>` in the deck's directory, ngspice's
  stdout going to a file and not to the console;
- it reads that stdout: the FIRST line anywhere in it matching
  `<name> = <value in exponent form>[ tail]`, the name compared lowercased;
  a value not in exponent form (`Stack = 0 bytes.`) is not a measurement;
- it streams one case per name, every case's suite the declared `deck`
  path: `runs` passes on exit 0 and fails on any other exit with ngspice's
  stderr; each measurement passes within its bounds (inclusive), else fails
  with `<name> = <value> outside [<min>, <max>]` (`<value>` the value's
  text exactly as ngspice printed it, `4.96629e+00`, `2.19721e-03`; an open
  side `-inf` or `inf`), or with `<name> was not measured`, to which ngspice's
  `Error: measure  <name> …` line is appended when its stderr says the
  measurement `failed!`; a non-zero exit leaves every measurement not
  measured;
- it prints one summary line per case to its stderr, in place of ngspice's
  console, and closes the run with `runnerExit` = ngspice's exit.

ngspice is the STUB of `tests/client/ngspice_stub.py`, first on the client's
`PATH`, replaying the committed ngspice-47 captures of
`tests/fixtures/ngspice/` (see its README for C1-C7) by the deck's file name.
Every drive spawns the REAL `clients/eda-crucible.py` as an OS subprocess on
a scratch copy of `tests/fixtures/eda-project` that declares only decks and
an `[eda] python` (a recording interpreter in the copy), against a
`RecordingBoard`: what the client filed is read from the stream the board
holds for each run and the close it was sent.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \\
        tests.client.eda.integration.test_an_eda_ngspice_deck_runs_against_its_declared_bounds
"""

import json
import os
import re
import unittest

from tests.client.eda_project_harness import (
    EdaProject,
    RecordingInterpreter,
    diagnostics,
    envelope,
    real_dir,
    scratch,
)
from tests.client.live_run_harness import RecordingBoard
from tests.client.ngspice_stub import (
    BROKEN,
    CONTROL,
    FAILED_MEAS,
    FIND_AVG,
    MIXED_CASE,
    RC,
    TRIG_TARG,
    NgspiceStub,
    Replay,
    deck_text,
    recorded,
)

VERB = "integration"
TIER = "integration"
STACK = "eda"
FRAMEWORK = "eda-ngspice"
RUN_START = "/api/v2/runs/start"
RUN_CLOSE = "/api/v2/runs"
#: The interpreter every copy declares as `[eda] python`, relative to it.
PYTHON = "tools/eda-python"
#: Where each deck lives in the copy.
DECK_DIR = "sim"

#: Each deck: its stem, the capture its file name replays, and its `meas`
#: table as TOML (None: no `meas`).
DECKS = (
    ("rc-in", RC, "{ vmax = { min = 4.9, max = 5.0 } }"),
    ("rc-out", RC, "{ vmax = { min = 3.5, max = 3.6 } }"),
    ("rc-max", RC, "{ vmax = { max = 4.5 } }"),
    ("rc-min", RC, "{ vmax = { min = 4.97 } }"),
    ("rc-stack", RC, "{ stack = { min = -1, max = 1 } }"),
    ("trig-targ", TRIG_TARG, "{ trise = { min = 2.197e-3, max = 2.198e-3 } }"),
    ("trig-targ-out", TRIG_TARG, "{ trise = { max = 0.002 } }"),
    ("mixed-case", MIXED_CASE, "{ VMax = { min = 4.96, max = 4.97 } }"),
    ("find-avg", FIND_AVG,
     "{ vat2m = { min = 4.322, max = 4.324 }, vavg = { min = 4.418, max = 4.419 } }"),
    ("control-meas", CONTROL, "{ vmax = { min = 4.96629, max = 4.96629 } }"),
    ("control-print", CONTROL, "{ vmax = { min = 4.966295, max = 4.966295 } }"),
    ("failed-meas", FAILED_MEAS,
     "{ tcross = { max = 1 }, vmax = { min = 4.9, max = 5.0 } }"),
    ("broken", BROKEN, "{ vmax = { min = 4.9, max = 5.0 }, tcross = { max = 1 } }"),
)
#: The deck the `--entry` drive runs alone.
ENTRY_STEM = "rc-in"


def deck_path(stem):
    """The deck's declared path, which is every one of its cases' suite."""
    return f"{DECK_DIR}/{stem}.cir"


def deck_key(stem):
    return f"integration/sim/{stem}"


def ngspice_tables():
    """`[eda] python`, `sim = "ngspice"` and one `[[eda.ngspice.decks]]` per deck."""
    lines = [f'[eda]\npython = "{PYTHON}"\n', '[eda.traits]\nsim = "ngspice"\n']
    for stem, _capture, meas in DECKS:
        table = f'[[eda.ngspice.decks]]\ndeck = "{deck_path(stem)}"\n'
        if meas is not None:
            table += f"meas = {meas}\n"
        lines.append(table)
    return "\n".join(lines)


class DeckRun:
    """One run the client opened: its start body, the events of the stream
    the board holds for it, and every close it was sent."""

    def __init__(self, run_id, start, stream, closes):
        self.run_id = run_id
        self.start = start
        self.stream = stream
        self.events = [json.loads(line) for line in stream.splitlines() if line.strip()]
        self.closes = closes

    def of(self, kind):
        return [e for e in self.events if e.get("event") == kind]

    def cases(self):
        """`{name: (status, failure message or None)}` over its `test-end`s."""
        return {e.get("name"): (e.get("status"), (e.get("failure") or {}).get("message"))
                for e in self.of("test-end")}

    def suites(self):
        return {e.get("suite") for e in self.of("test-end")}

    def __repr__(self):
        return (f"DeckRun({self.run_id}, start={self.start!r}, stream={self.stream!r}, "
                f"closes={self.closes!r})")


class Drive:
    """One client drive: its result, the runs it opened, the board writes it
    made and the ngspice calls it caused."""

    def __init__(self, result, runs, posts, calls):
        self.result = result
        self.axi = envelope(result.stdout)
        self.runs = runs
        self.posts = posts
        self.calls = calls

    def diag(self):
        return f"runs={self.runs!r}; ngspice={self.calls!r}; {diagnostics(self.result)}"


class _ModuleScope:
    """What the shared fixtures register their cleanups on: the module."""

    @staticmethod
    def addCleanup(function, *args, **kwargs):  # noqa: N802 -- unittest's own spelling
        unittest.addModuleCleanup(function, *args, **kwargs)


class _Decks:
    """One scratch copy declaring every deck of `DECKS`, its stub ngspice and
    its recording interpreter, on one `RecordingBoard`;
    `integration --entry integration/sim/rc-in` is driven once, then
    `integration` once, and every test reads those two drives."""

    def __init__(self):
        scope = _ModuleScope()
        self.board = RecordingBoard()
        scope.addCleanup(self.board.close)
        self.project = EdaProject(scope, board=self.board)
        self.project.declare_only_the_board()
        self.python = RecordingInterpreter(self.project.path(PYTHON))
        for stem, capture, _meas in DECKS:
            self.project.write(deck_path(stem), deck_text(capture))
        self.project.declare(ngspice_tables())
        self.ngspice = NgspiceStub(os.path.join(scratch(scope, "eda-ngspice-bin-"), "bin"),
                                   {f"{stem}.cir": Replay(capture) for stem, capture, _m in DECKS})
        self.env = self.project.env()
        self.env["PATH"] = os.pathsep.join([self.ngspice.dir, self.env.get("PATH", "")])
        self.entry_drive = self.drive("--entry", deck_key(ENTRY_STEM))
        self.tier_drive = self.drive()

    def drive(self, *argv):
        posts_before = len(self.board.posts())
        runs_before = len(self.board.run_ids_opened())
        calls_before = len(self.ngspice.calls())
        result = self.project.drive(VERB, *argv, env=self.env)
        posts = self.board.posts()[posts_before:]
        starts = [body for path, body in posts if path == RUN_START]
        run_ids = self.board.run_ids_opened()[runs_before:]
        runs = []
        for index, run_id in enumerate(run_ids):
            closes = [body for path, body in posts
                      if path == RUN_CLOSE and isinstance(body, dict) and body.get("runId") == run_id]
            runs.append(DeckRun(run_id, starts[index] if index < len(starts) else None,
                                self.board.held_stream(run_id), closes))
        return Drive(result, runs, posts, self.ngspice.calls()[calls_before:])


_MODULE = {}


def setUpModule():
    _MODULE["decks"] = _Decks()


def tearDownModule():
    _MODULE.clear()


class _DecksOnARecordingBoard(unittest.TestCase):
    """Every test reads the module's two drives (`_Decks`)."""

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        decks = _MODULE["decks"]
        cls.project = decks.project
        cls.entry_drive = decks.entry_drive
        cls.tier_drive = decks.tier_drive

    # ── readers ────────────────────────────────────────────────────────────
    def the_run_of(self, stem, drive=None):
        """The one run whose cases are all filed under the deck's declared path."""
        drive = drive or self.tier_drive
        suite = deck_path(stem)
        found = [run for run in drive.runs if suite in run.suites()]
        self.assertEqual(len(found), 1,
                         f"exactly one run streams cases under suite {suite!r}; {drive.diag()}")
        run = found[0]
        self.assertEqual(run.suites(), {suite},
                         f"every case of the deck's run is filed under {suite!r}; {run!r}")
        return run

    def the_cases_of(self, stem):
        return self.the_run_of(stem).cases()


class ADeckIsFiledAgainstItsBoundsTest(_DecksOnARecordingBoard):
    """C1 under four sets of bounds: within, outside, only a `max`, only a
    `min`."""

    def test_a_deck_within_its_bounds_files_two_passing_cases_runs_and_vmax(self):
        run = self.the_run_of("rc-in")
        self.assertEqual(run.cases(), {"runs": ("pass", None), "vmax": ("pass", None)}, repr(run))
        self.assertEqual([(e.get("total"), e.get("passed"), e.get("failed"))
                          for e in run.of("run-end")], [(2, 2, 0)],
                         f"the run ends stating 2 cases, both passed; {run!r}")

    def test_a_deck_outside_its_bounds_fails_vmax_naming_the_value_and_the_bounds(self):
        run = self.the_run_of("rc-out")
        self.assertEqual(run.cases(), {
            "runs": ("pass", None),
            "vmax": ("fail", "vmax = 4.96629e+00 outside [3.5, 3.6]"),
        }, repr(run))
        self.assertEqual([(e.get("total"), e.get("passed"), e.get("failed"))
                          for e in run.of("run-end")], [(2, 1, 1)],
                         f"the run ends failed, one case of two failing; {run!r}")

    def test_a_bound_with_only_a_max_writes_its_open_min_as_minus_inf(self):
        self.assertEqual(self.the_cases_of("rc-max").get("vmax"),
                         ("fail", "vmax = 4.96629e+00 outside [-inf, 4.5]"))

    def test_a_bound_with_only_a_min_writes_its_open_max_as_inf(self):
        self.assertEqual(self.the_cases_of("rc-min").get("vmax"),
                         ("fail", "vmax = 4.96629e+00 outside [4.97, inf]"))

    def test_a_failing_value_far_from_one_is_shown_as_ngspice_printed_it_not_reformatted(self):
        # C4 prints trise = 2.19721e-03; reformatted it would read 0.00219721.
        run = self.the_run_of("trig-targ-out")
        self.assertEqual(run.cases(), {
            "runs": ("pass", None),
            "trise": ("fail", "trise = 2.19721e-03 outside [-inf, 0.002]"),
        }, repr(run))
        self.assertNotIn("0.00219721", run.stream,
                         f"the value is never reformatted from ngspice's text; {run!r}")

    def test_the_run_is_opened_under_integration_on_stack_eda_with_framework_eda_ngspice(self):
        run = self.the_run_of("rc-in")
        self.assertEqual({k: (run.start or {}).get(k) for k in ("tier", "stack", "framework")},
                         {"tier": TIER, "stack": STACK, "framework": FRAMEWORK}, repr(run))

    def test_the_stream_starts_with_a_total_of_one_plus_the_declared_measurements(self):
        for stem, total in (("rc-in", 2), ("find-avg", 3), ("broken", 3)):
            with self.subTest(deck=stem):
                run = self.the_run_of(stem)
                starts = run.of("run-start")
                self.assertEqual([e.get("total") for e in starts], [total], repr(run))
                self.assertEqual(run.events[0].get("event"), "run-start",
                                 f"the stream opens with its run-start; {run!r}")

    def test_the_run_closes_with_ngspices_exit_as_runner_exit(self):
        for stem, code in (("rc-in", 0), ("failed-meas", 0), ("broken", 1)):
            with self.subTest(deck=stem):
                run = self.the_run_of(stem)
                self.assertEqual(len(run.closes), 1, f"the run is closed once; {run!r}")
                self.assertEqual(run.closes[0].get("runnerExit"), code, repr(run))
                self.assertIs(type(run.closes[0].get("runnerExit")), int, repr(run))


class TheReadingRuleTest(_DecksOnARecordingBoard):
    """Which line of ngspice's stdout a measurement is read from, against the
    recorded captures."""

    def test_a_trig_targ_measurement_is_read_past_its_tails(self):
        # trise = 2.19721e-03; its tails targ= 2.30307e-03 and trig= 1.05862e-04
        # both lie outside [2.197e-3, 2.198e-3].
        self.assertEqual(self.the_cases_of("trig-targ"),
                         {"runs": ("pass", None), "trise": ("pass", None)})

    def test_find_at_and_avg_from_to_measurements_are_read_past_their_tails(self):
        # vat2m = 4.32299e+00 (no tail); vavg = 4.41855e+00, then from= and to=.
        self.assertEqual(self.the_cases_of("find-avg"), {
            "runs": ("pass", None), "vat2m": ("pass", None), "vavg": ("pass", None)})

    def test_a_measurement_declared_vmax_in_mixed_case_is_read_from_its_lowercased_line(self):
        cases = self.the_cases_of("mixed-case")
        self.assertEqual(len(cases), 2, f"runs and the one declared measurement; {cases!r}")
        self.assertEqual(cases.get("runs"), ("pass", None), repr(cases))
        declared = [name for name in cases if name != "runs"]
        self.assertEqual([n.lower() for n in declared], ["vmax"], repr(cases))
        self.assertEqual(cases[declared[0]], ("pass", None),
                         f"VMax is read from ngspice's `vmax` line; {cases!r}")

    def test_a_control_deck_is_read_from_its_measurement_line_not_its_print_line(self):
        # The measurement line prints 4.96629e+00; the `print` line after it
        # prints 4.966295e+00. A bound pinned to the first passes ...
        self.assertEqual(self.the_cases_of("control-meas"),
                         {"runs": ("pass", None), "vmax": ("pass", None)})

    def test_a_bound_pinned_to_the_print_lines_value_fails_on_the_measurement_lines(self):
        # ... and one pinned to the `print` line's value fails, naming the value read.
        self.assertEqual(self.the_cases_of("control-print").get("vmax"),
                         ("fail", "vmax = 4.96629e+00 outside [4.966295, 4.966295]"))

    def test_a_measurement_named_stack_is_not_measured_rather_than_read_as_zero(self):
        # `Stack = 0 bytes.` is not in exponent form: a 0 would pass [-1, 1].
        self.assertEqual(self.the_cases_of("rc-stack"), {
            "runs": ("pass", None), "stack": ("fail", "stack was not measured")})


class NotMeasuredAndBrokenTest(_DecksOnARecordingBoard):
    """C3, a measurement ngspice reports failed!, and C2, a deck that does
    not simulate."""

    def test_a_failed_measurement_is_not_measured_with_ngspices_error_line_appended(self):
        self.assertEqual(self.the_cases_of("failed-meas"), {
            "runs": ("pass", None),
            "tcross": ("fail",
                       "tcross was not measured: Error: measure  tcross  when(WHEN) : out of interval"),
            "vmax": ("pass", None),
        })

    def test_a_broken_deck_fails_runs_with_ngspices_three_stderr_lines(self):
        cases = self.the_cases_of("broken")
        status, message = cases.get("runs") or (None, None)
        self.assertEqual(status, "fail", repr(cases))
        expected = [line.strip() for line in recorded(BROKEN, "stderr").splitlines() if line.strip()]
        self.assertEqual(len(expected), 3, "the capture holds three stderr lines")
        self.assertEqual([line.strip() for line in (message or "").splitlines() if line.strip()],
                         expected, f"runs carries ngspice's stderr, stripped; {cases!r}")

    def test_a_broken_deck_leaves_every_declared_measurement_not_measured(self):
        cases = self.the_cases_of("broken")
        self.assertEqual({name: value for name, value in cases.items() if name != "runs"}, {
            "vmax": ("fail", "vmax was not measured"),
            "tcross": ("fail", "tcross was not measured"),
        }, repr(cases))


class WhereAndHowNgspiceRunsTest(_DecksOnARecordingBoard):
    """The ngspice calls, the envelope, and the console."""

    def test_each_deck_is_run_once_as_ngspice_b_its_file_name_in_its_own_directory(self):
        drive = self.tier_drive
        self.assertEqual(len(drive.calls), len(DECKS), f"one ngspice call per deck; {drive.diag()}")
        deck_dir = real_dir(self.project.path(DECK_DIR))
        for stem, _capture, _meas in DECKS:
            with self.subTest(deck=stem):
                calls = [c for c in drive.calls if c["argv"][-1:] == [f"{stem}.cir"]]
                self.assertEqual(len(calls), 1, drive.diag())
                self.assertEqual(calls[0]["argv"], ["-b", f"{stem}.cir"], repr(calls[0]))
                self.assertEqual(real_dir(calls[0]["cwd"]), deck_dir, repr(calls[0]))

    def test_integration_runs_every_deck_as_its_own_entry_of_the_envelope(self):
        drive = self.tier_drive
        axi = drive.axi or {}
        self.assertEqual(axi.get("verb"), VERB, drive.diag())
        self.assertEqual(sorted(str(e.get("key")) for e in axi.get("entries") or []),
                         sorted(deck_key(stem) for stem, _c, _m in DECKS), drive.diag())
        self.assertEqual(len(drive.runs), len(DECKS), f"one run per deck; {drive.diag()}")
        self.assertEqual({(r.start or {}).get("framework") for r in drive.runs}, {FRAMEWORK},
                         drive.diag())

    def test_integration_with_entry_runs_only_that_deck(self):
        drive = self.entry_drive
        self.assertEqual([c["argv"] for c in drive.calls], [["-b", f"{ENTRY_STEM}.cir"]],
                         f"ngspice runs the one deck only; {drive.diag()}")
        self.assertEqual(len(drive.runs), 1, f"one run is opened; {drive.diag()}")
        run = self.the_run_of(ENTRY_STEM, drive)
        self.assertEqual(run.cases(), {"runs": ("pass", None), "vmax": ("pass", None)}, repr(run))
        axi = drive.axi or {}
        self.assertEqual([e.get("key") for e in axi.get("entries") or []], [deck_key(ENTRY_STEM)],
                         drive.diag())

    def test_one_summary_line_per_case_reaches_the_clients_stderr(self):
        stderr = self.entry_drive.result.stderr
        lines = stderr.splitlines()
        for name in ("runs", "vmax"):
            with self.subTest(case=name):
                named = [line for line in lines if re.search(rf"\b{name}\b", line)]
                self.assertTrue(named, f"a stderr line names the case {name!r}; stderr={stderr!r}")

    def test_ngspices_stdout_is_not_echoed_to_the_clients_console(self):
        drive = self.entry_drive
        self.assertEqual(len(drive.calls), 1, f"ngspice ran; {drive.diag()}")
        for line in ("Measurements for Transient Analysis", "No. of Data Rows", "Stack = 0 bytes."):
            with self.subTest(line=line):
                self.assertNotIn(line, drive.result.stderr, drive.diag())
                self.assertNotIn(line, drive.result.stdout, drive.diag())


# The shared base drives nothing of its own: out of the module's namespace, so
# unittest's loader collects only the concrete classes above.
del _DecksOnARecordingBoard

if __name__ == "__main__":
    unittest.main()
