"""A Perfboard ingest compares the Perfboard Studio version its capture
recorded with the one installed, and reports a difference as one passing step
of `lvs-matches-schematic`.

Every result file the capture writes records `perfboard_studio_version`. The
ingest (`python -m crucible_gate.perfboard ingest`) reads the installed
distribution's version with `importlib.metadata.version("perfboard-studio")`
(standard library only) and compares the two as PLAIN STRINGS:

- equal: no step, no warning, the seven checks report exactly as before;
- different: exactly one PASSING step on `lvs-matches-schematic`, naming the
  captured version, the installed version and the re-capture command; no
  check's verdict moves, the run still reports seven checks, and the step
  never attaches to `drc-no-errors` (whose steps are its DRC warnings, one
  each);
- never a direction: an upgrade and a downgrade read the same, and no
  "newer", "older" or ordering appears in the message or the code;
- no distribution installed (`PackageNotFoundError`, the CI gate venv): no
  step, no warning, nothing fails;
- a capture that recorded `perfboard_studio_version: null`: one passing step
  on `lvs-matches-schematic` saying so and naming the re-capture; nothing fails.

Tier: unit. The gate's package source (`packages/crucible-gate/src/
crucible_gate/__init__.py` and `perfboard.py`) is loaded fresh by file path
for every test, under a patched `importlib.metadata.version` that plays the
installed `perfboard-studio` distribution (a version, or
`PackageNotFoundError`), with `atexit.register`, `sys.excepthook` and
`sys.modules` patched so the package's exit hook never reaches the runner's
own process. Each test lays the committed `tests/fixtures/perfboard/
led_board.perf` and its `led_board-results/` (captured under a 21.6 mm limit
by Perfboard Studio 0.23.0) into its own temp dir, rewrites the recorded
version in every result file, and drives the real command-line entry
(`perfboard.main(["ingest", ...])`) with `CRUCIBLE_STREAM` naming a temp
file. What is asserted is what the board decodes: the `crucible-events`
`test-end` lines, with their `steps` -- plus the PASS/FAIL lines on stdout and
an empty stderr. No child process, no socket, no wait.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \\
        tests.client.unit.test_a_perfboard_ingest_reports_a_perfboard_studio_version_other_than_the_captured_one
"""

import contextlib
import importlib.metadata
import importlib.util
import io
import json
import os
import re
import shlex
import shutil
import sys
import tempfile
import unittest
import warnings
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parents[3]
GATE_PACKAGE = REPO_ROOT / "packages" / "crucible-gate" / "src" / "crucible_gate"
PERFBOARD_SOURCE = GATE_PACKAGE / "perfboard.py"

FIXTURE_DIR = REPO_ROOT / "tests" / "fixtures" / "perfboard"
FIXTURE_PERF = FIXTURE_DIR / "led_board.perf"
FIXTURE_RESULTS = FIXTURE_DIR / "led_board-results"

#: The distribution whose installed version the ingest reads.
DISTRIBUTION = "perfboard-studio"
#: The version every committed `/2` capture records.
CAPTURED = "0.23.0"
#: The height limit the committed results were captured under.
CAPTURED_LIMIT = "21.6"

STREAM_VAR = "CRUCIBLE_STREAM"

#: The seven checks, in the order the ingest reports them.
CHECKS = ["lvs-matches-schematic", "lvs-no-opens", "lvs-no-shorts",
          "lvs-no-floating-copper", "drc-no-errors", "erc-no-errors",
          "heights-under-limit"]
VERSION_CHECK = "lvs-matches-schematic"

#: Words that would claim a direction between two versions.
DIRECTION_WORDS = re.compile(
    r"\b(newer|older|upgrade[ds]?|downgrade[ds]?|later|earlier|ahead|behind|outdated|"
    r"out of date|greater|lesser|higher|lower)\b",
    re.IGNORECASE)

#: A DRC warning the real server reports (CR-CRU-277's precedent: one passing
#: step of `drc-no-errors`, named `<rule>: <message>`).
DRC_WARNING = {"rule": "pad-near-edge", "message": "pad F8 is 0.4 mm from the edge",
               "severity": "warning", "holes": ["F8"]}


class _VersionedIngest(unittest.TestCase):
    """One ingest of the LED board's results, the installed distribution and
    the captured version set per test."""

    maxDiff = 8000

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="perfboard-version-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        layout = self.tmp / "layout"
        layout.mkdir()
        self.document = layout / "led_board.perf"
        self.results = layout / "led_board-results"
        shutil.copyfile(FIXTURE_PERF, self.document)
        shutil.copytree(FIXTURE_RESULTS, self.results)
        self.stream = self.tmp / "stream.ndjson"
        self.out = io.StringIO()
        self.err = io.StringIO()
        self.enterContext(mock.patch.dict(os.environ))
        os.environ[STREAM_VAR] = str(self.stream)
        self.enterContext(mock.patch("atexit.register"))
        self.enterContext(mock.patch.dict(sys.modules))
        self.enterContext(mock.patch.object(sys, "excepthook", sys.excepthook))

    # -- the fixture -------------------------------------------------------

    def record_version(self, version):
        """Rewrite `perfboard_studio_version` to `version` (None: null) in
        every result file, as one capture would have written it."""
        files = sorted(self.results.glob("*.json"))
        self.assertGreaterEqual(len(files), 5, f"fixture broken: {files}")
        for path in files:
            record = json.loads(path.read_text(encoding="utf-8"))
            self.assertIn("perfboard_studio_version", record, f"fixture broken: {path.name}")
            record["perfboard_studio_version"] = version
            path.write_text(json.dumps(record, indent=2, sort_keys=True) + "\n", encoding="utf-8")

    def edit_result(self, tool, **fields):
        path = self.results / f"{tool}.json"
        record = json.loads(path.read_text(encoding="utf-8"))
        record["result"].update(fields)
        path.write_text(json.dumps(record, indent=2, sort_keys=True) + "\n", encoding="utf-8")

    def capture_command(self):
        """The re-capture command for this ingest, as every other fault of the
        ingest names it."""
        return "python " + shlex.join(["-m", "crucible_gate.perfboard", "capture", str(self.document),
                                       str(self.results), "--height-limit-mm", CAPTURED_LIMIT])

    # -- the drive ---------------------------------------------------------

    def installed(self, version):
        """A stand-in for `importlib.metadata.version`: `perfboard-studio` is
        installed at `version`, or absent when `version` is None; every other
        distribution is absent."""
        def version_of(name):
            if name == DISTRIBUTION and version is not None:
                return version
            raise importlib.metadata.PackageNotFoundError(name)
        return mock.Mock(side_effect=version_of)

    def ingest(self, installed_version):
        """Run `ingest` through `perfboard.main` with `perfboard-studio`
        installed at `installed_version` (None: not installed). The metadata
        stand-in is in place while the modules load and while the ingest runs,
        so it is seen however the module reaches `importlib.metadata`."""
        self.metadata = self.installed(installed_version)
        with warnings.catch_warnings(record=True) as self.python_warnings, \
                mock.patch("importlib.metadata.version", self.metadata), \
                contextlib.redirect_stdout(self.out), contextlib.redirect_stderr(self.err):
            warnings.simplefilter("always")
            self.gate = self.load_source("crucible_gate", GATE_PACKAGE / "__init__.py")
            self.addCleanup(self.gate._stream.close)
            perfboard = self.load_source("crucible_gate.perfboard", PERFBOARD_SOURCE)
            self.exit_status = perfboard.main(["ingest", "--document", str(self.document),
                                               "--results", str(self.results),
                                               "--height-limit-mm", CAPTURED_LIMIT])
        self.gate._stream.close()

    def load_source(self, name, path):
        spec = importlib.util.spec_from_file_location(name, path)
        if spec is None or spec.loader is None:
            self.fail(f"{path} cannot be loaded as a module")
        module = importlib.util.module_from_spec(spec)
        sys.modules[name] = module
        spec.loader.exec_module(module)
        return module

    # -- what the board decodes --------------------------------------------

    def checks(self):
        """The `test-end` events in the stream, by check name, after asserting
        there are exactly the seven, once each, in their order."""
        lines = self.stream.read_text(encoding="utf-8").splitlines() if self.stream.exists() else []
        events = [json.loads(line) for line in lines if line.strip()]
        ends = [event for event in events if event.get("event") == "test-end"]
        self.assertEqual([event["name"] for event in ends], CHECKS,
                         f"the run reports the seven checks once each, in order; stream: {events}")
        return {event["name"]: event for event in ends}

    def steps_of(self, check):
        return self.checks()[check].get("steps")

    def the_version_step(self):
        """The one step on `lvs-matches-schematic`, after asserting it is
        exactly one and passes."""
        steps = self.steps_of(VERSION_CHECK)
        self.assertIsNotNone(steps, f"{VERSION_CHECK} carries no step at all: the ingest does not "
                                    f"report the Perfboard Studio version; events: {self.checks()}")
        self.assertEqual(len(steps), 1, f"{VERSION_CHECK} carries exactly one version step: {steps}")
        step = steps[0]
        self.assertEqual(step.get("status"), "pass", f"the version step passes: {step}")
        self.assertNotIn("failure", step, f"a passing step carries no failure: {step}")
        return step["name"]

    def assert_asked_for_the_installed_version(self):
        self.assertIn(mock.call(DISTRIBUTION), self.metadata.call_args_list,
                      "the ingest reads importlib.metadata.version('perfboard-studio'); "
                      f"calls: {self.metadata.call_args_list}")

    def assert_every_check_passes_without_steps(self):
        checks = self.checks()
        for name in CHECKS:
            with self.subTest(check=name):
                self.assertEqual(checks[name]["status"], "pass", f"{name}: {checks[name]}")
                self.assertNotIn("failure", checks[name])
                self.assertNotIn("steps", checks[name], f"{name} carries no step: {checks[name]}")
        self.assertEqual(self.out.getvalue().splitlines(), [f"PASS {name}" for name in CHECKS])

    def assert_silent(self):
        self.assertEqual(self.err.getvalue(), "", "the ingest says nothing on stderr")
        self.assertEqual([str(w.message) for w in self.python_warnings], [],
                         "the ingest raises no Python warning")

    def assert_nothing_fails(self):
        self.assertEqual(self.exit_status, 0)
        self.assertEqual((self.gate._run.passed, self.gate._run.failed, self.gate._run.pending),
                         (7, 0, 0), "seven checks pass, none fails or is pending")


class AMatchingVersionIsSilentTest(_VersionedIngest):
    """AC1: the captured version equals the installed one."""

    def test_an_installed_version_equal_to_the_captured_one_attaches_no_step_and_warns_nothing(self):
        self.ingest(installed_version=CAPTURED)
        self.assert_asked_for_the_installed_version()
        self.assert_every_check_passes_without_steps()
        self.assert_silent()
        self.assert_nothing_fails()


class ADifferentVersionIsOnePassingStepOfLvsMatchesSchematicTest(_VersionedIngest):
    """AC2: a difference is one passing step on `lvs-matches-schematic`."""

    def test_the_step_names_the_captured_version_the_installed_version_and_the_capture_command(self):
        self.ingest(installed_version="0.24.0")
        self.assert_asked_for_the_installed_version()
        step = self.the_version_step()
        self.assertIn(CAPTURED, step, f"the step names the captured version: {step!r}")
        self.assertIn("0.24.0", step, f"the step names the installed version: {step!r}")
        self.assertIn(self.capture_command(), step, f"the step names the re-capture command: {step!r}")

    def test_no_verdict_moves_the_run_still_reports_seven_checks_and_no_other_check_carries_a_step(self):
        self.ingest(installed_version="0.24.0")
        self.the_version_step()
        checks = self.checks()
        for name in CHECKS:
            with self.subTest(check=name):
                self.assertEqual(checks[name]["status"], "pass", f"{name}: {checks[name]}")
                self.assertNotIn("failure", checks[name])
                if name != VERSION_CHECK:
                    self.assertNotIn("steps", checks[name], f"{name} carries no step: {checks[name]}")
        self.assertEqual(self.out.getvalue().splitlines(), [f"PASS {name}" for name in CHECKS])
        self.assert_nothing_fails()

    def test_a_failing_lvs_matches_schematic_still_fails_and_carries_the_passing_version_step(self):
        self.edit_result("run_lvs", matches_schematic=False, matched_nets=2)
        self.ingest(installed_version="0.24.0")
        step = self.the_version_step()
        self.assertIn("0.24.0", step)
        checks = self.checks()
        self.assertEqual(checks[VERSION_CHECK]["status"], "fail",
                         f"the step does not move {VERSION_CHECK}'s own verdict: {checks[VERSION_CHECK]}")
        self.assertIn("2 of 3 schematic nets matched", checks[VERSION_CHECK]["failure"]["message"])
        for name in CHECKS[1:]:
            with self.subTest(check=name):
                self.assertEqual(checks[name]["status"], "pass", f"{name}: {checks[name]}")
        self.assertEqual((self.gate._run.passed, self.gate._run.failed), (6, 1))


class NoDirectionIsEverClaimedTest(_VersionedIngest):
    """AC3: versions are compared as plain strings and never ordered."""

    def version_step_for(self, installed_version):
        self.out, self.err = io.StringIO(), io.StringIO()
        self.ingest(installed_version=installed_version)
        return self.the_version_step()

    def test_an_upgrade_and_a_downgrade_produce_the_same_wording(self):
        upgrade = self.version_step_for("0.24.0")
        self.stream.unlink()
        os.environ[STREAM_VAR] = str(self.stream)
        downgrade = self.version_step_for("0.22.0")
        self.assertIn("0.24.0", upgrade)
        self.assertIn("0.22.0", downgrade)
        self.assertEqual(upgrade.replace("0.24.0", "<installed>"),
                         downgrade.replace("0.22.0", "<installed>"),
                         "an upgrade and a downgrade are worded alike, only the installed version differs")

    def test_the_step_claims_no_direction_either_way(self):
        for installed_version in ("0.24.0", "0.22.0", "1.0.0", "0.9.0"):
            with self.subTest(installed=installed_version):
                if self.stream.exists():
                    self.stream.unlink()
                os.environ[STREAM_VAR] = str(self.stream)
                step = self.version_step_for(installed_version)
                self.assertIsNone(DIRECTION_WORDS.search(step),
                                  f"the step claims no direction between {CAPTURED} and "
                                  f"{installed_version}: {step!r}")

    def test_versions_equal_only_under_pep_440_still_differ_as_plain_strings(self):
        self.ingest(installed_version="0.23")
        step = self.the_version_step()
        self.assertIn(CAPTURED, step)
        self.assertIn("0.23", step.replace(CAPTURED, ""),
                      f"the step names the installed `0.23` as well as the captured `0.23.0`: {step!r}")

    def test_the_perfboard_module_names_no_direction_and_no_version_parser(self):
        # A pin: perfboard.py holds none of these today; it fails the day the
        # comparison is written as an ordering.
        source = PERFBOARD_SOURCE.read_text(encoding="utf-8")
        self.assertIsNone(re.search(r"\b(newer|older)\b", source, re.IGNORECASE),
                          "perfboard.py claims no direction between versions")
        self.assertNotIn("packaging", source, "perfboard.py parses no version (stdlib only, no ordering)")
        self.assertNotIn("LooseVersion", source)
        self.assertNotIn("parse_version", source)


class DrcNoErrorsIsUntouchedTest(_VersionedIngest):
    """AC4: the version step never attaches to `drc-no-errors`."""

    def test_drc_no_errors_keeps_one_step_per_warning_while_the_version_step_is_on_lvs(self):
        self.edit_result("run_drc", warnings=1, violations=[DRC_WARNING])
        self.ingest(installed_version="0.24.0")
        version_step = self.the_version_step()
        self.assertIn("0.24.0", version_step)
        drc = self.checks()["drc-no-errors"]
        self.assertEqual(drc["status"], "pass")
        self.assertEqual(drc.get("steps"),
                         [{"name": f"{DRC_WARNING['rule']}: {DRC_WARNING['message']}", "status": "pass"}],
                         "drc-no-errors carries exactly its one DRC warning, never the version step")


class AnAbsentDistributionIsSilentTest(_VersionedIngest):
    """AC5: no `perfboard-studio` installed -- the CI gate venv."""

    def test_package_not_found_attaches_no_step_warns_nothing_and_fails_nothing(self):
        self.ingest(installed_version=None)
        self.assert_asked_for_the_installed_version()
        self.assert_every_check_passes_without_steps()
        self.assert_silent()
        self.assert_nothing_fails()


class ACaptureThatRecordsNoVersionIsReportedNotFailedTest(_VersionedIngest):
    """AC6: the capture recorded `perfboard_studio_version: null`."""

    def test_a_null_captured_version_is_one_passing_step_naming_the_capture_command(self):
        self.record_version(None)
        self.ingest(installed_version=CAPTURED)
        step = self.the_version_step()
        self.assertIn(self.capture_command(), step, f"the step names the re-capture command: {step!r}")
        # It says the capture recorded no version -- it never renders the null
        # as if it were one.
        self.assertIsNone(re.search(r"\bNone\b", step), f"the null is not rendered as a version: {step!r}")

    def test_a_null_captured_version_fails_no_check(self):
        self.record_version(None)
        self.ingest(installed_version=CAPTURED)
        self.the_version_step()
        checks = self.checks()
        for name in CHECKS:
            with self.subTest(check=name):
                self.assertEqual(checks[name]["status"], "pass", f"{name}: {checks[name]}")
                if name != VERSION_CHECK:
                    self.assertNotIn("steps", checks[name], f"{name} carries no step: {checks[name]}")
        self.assert_nothing_fails()

    def test_a_null_captured_version_with_no_distribution_installed_is_still_one_passing_step_naming_no_installed_version(self):
        # The user's ruling on the AC5/AC6 overlap: AC6 governs. AC5's silence
        # is about a comparison that cannot be made; a capture recording no
        # version is a fact about the committed artifact, whatever is installed.
        self.record_version(None)
        self.ingest(installed_version=None)
        step = self.the_version_step()
        command = self.capture_command()
        self.assertEqual(step.count(command), 1, f"the step names the re-capture command once: {step!r}")
        self.assertIsNone(re.search(r"\bNone\b", step), f"the null is not rendered as a version: {step!r}")
        # Nothing is installed, so no installed version can be named: outside
        # the re-capture command (which carries the 21.6 mm limit) the step
        # holds no version-shaped token at all -- not the captured 0.23.0 the
        # fixture was written with, not any other.
        rest = step.replace(command, "")
        self.assertIsNone(re.search(r"\d+(?:\.\d+)+", rest),
                          f"the step names no installed version -- none is installed: {step!r}")
        self.assertNotIn(CAPTURED, rest)
        checks = self.checks()
        for name in CHECKS:
            with self.subTest(check=name):
                self.assertEqual(checks[name]["status"], "pass", f"{name}: {checks[name]}")
                self.assertNotIn("failure", checks[name])
                if name != VERSION_CHECK:
                    self.assertNotIn("steps", checks[name], f"{name} carries no step: {checks[name]}")
        self.assertEqual(self.out.getvalue().splitlines(), [f"PASS {name}" for name in CHECKS])
        self.assert_silent()
        self.assert_nothing_fails()


if __name__ == "__main__":
    unittest.main()
