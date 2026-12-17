"""A usage refusal answers in the format asked for, in every client.

A verb that takes `--format` writes its envelope as JSON when asked
(`--format json`), as TOON otherwise. A usage refusal -- an unknown flag, a
required option left out -- answers the same way: when `--format json` is
among the verb's options, wherever it appears, spelled as the verb's parser
reads it (`--format=json`, or an abbreviation of `--format` it accepts),
stdout carries ONE JSON object holding the same fields and values as the TOON
envelope the same call prints without it, and the process still exits 2.

Without `--format json` the refusal is the TOON envelope it always was, and a
`--format` value that is itself invalid stays a usage error answered in TOON.
So does `--format json` after a `--`, which is no option, and a refusal at
the top level, which takes no `--format`.

Every client and every verb here comes from the fleet's own parsers, through
the census helpers (`CLIENT_FILES`, `enumerate_verbs`, `build_argv`): a verb
is measured when its parser declares `--format` with `json` among its
choices. Every drive is a real subprocess of the shipped client in its own
scratch project, aimed at an unreachable board.
"""

import argparse
import json
import shutil
import unittest
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from tests.client.client_fleet_envelope_census_helpers import (
    CLIENT_FILES,
    _build_fake_bin_dir,
    _load_toon_module,
    _make_project_dir,
    build_argv,
    classify_envelope,
    drive_verb,
    enumerate_verbs,
)

#: A flag no verb of any client declares, and no prefix of one either.
UNKNOWN_FLAG = "--zz-not-a-flag-of-this-verb"

#: The arguments that ask for a JSON envelope.
ASK_FOR_JSON = ["--format", "json"]

#: The same request in one word, its value after `=`.
ASK_FOR_JSON_JOINED = ["--format=json"]

#: The argument that ends a command line's options: what follows is never
#: read as a flag.
END_OF_OPTIONS = "--"

#: The arguments that ask for a TOON envelope by name.
ASK_FOR_TOON = ["--format", "toon"]

#: A `--format` value no verb accepts.
INVALID_FORMAT = "zz-not-a-format"

#: The exit a usage refusal owes.
USAGE_EXIT = 2


def _format_action(subparser):
    """The verb's `--format` option when `json` is one of its choices."""
    for action in subparser._actions:
        if "--format" in action.option_strings and action.choices \
                and "json" in action.choices:
            return action
    return None


def _format_abbreviation(subparser):
    """The shortest abbreviation of `--format` the verb's parser accepts:
    a long prefix of it that begins no other option. None when the parser
    accepts none."""
    if not subparser.allow_abbrev:
        return None
    for end in range(3, len("--format")):
        prefix = "--format"[:end]
        if [s for s in subparser._option_string_actions
                if s.startswith(prefix)] == ["--format"]:
            return prefix
    return None


def _first_required_option(subparser):
    """The first option argparse itself requires of a verb, or None."""
    for action in subparser._actions:
        if action.option_strings and action.required \
                and not isinstance(action, argparse._HelpAction):
            return action.option_strings[0]
    return None


def _without_option(argv, flag):
    """`argv` with `flag` and the value after it removed."""
    index = argv.index(flag)
    return argv[:index] + argv[index + 2:]


class _Drive:
    """One subprocess drive: what was typed and what came back."""

    def __init__(self, client, verb, argv, result, toon_module):
        self.client = client
        self.verb = verb
        self.argv = argv
        self.result = result
        self.emits_toon, self.axi = classify_envelope(result.stdout,
                                                      toon_module)

    @property
    def where(self):
        """The client and what was typed, the scratch project's path left
        out."""
        typed = list(self.argv)
        if "--project-dir" in typed:
            typed = _without_option(typed, "--project-dir")
        return f"{self.client}: {' '.join(typed)}"

    def transcript(self):
        return (f"exit={self.result.returncode} stdout={self.result.stdout!r} "
                f"stderr={self.result.stderr[-400:]!r}")

    def json_object(self):
        """stdout read whole as one JSON object, or None when it is not."""
        try:
            decoded = json.loads(self.result.stdout)
        except ValueError:
            return None
        return decoded if isinstance(decoded, dict) else None


class _Pair:
    """A refusal asked for in JSON, and its TOON twin: the same call without
    `--format json`."""

    def __init__(self, asked, twin, help_step):
        self.asked = asked
        self.twin = twin
        self.help_step = help_step


def _drive_client(client, script_path, verbs, fake_bin_dir, toon_module):
    """Every drive of one client's `verbs`, in its own scratch project."""
    drives = {"enumerated": [], "json_before": [], "json_after": [],
              "json_joined": [], "json_abbreviated": [],
              "json_missing_option": [], "toon_default": [],
              "toon_named": [], "toon_after_end_of_options": [],
              "invalid_format": [], "toon_no_verb": []}
    project_dir = _make_project_dir(client)

    def drive(verb, argv):
        result = drive_verb(script_path, argv, project_dir, fake_bin_dir)
        return _Drive(client, verb, argv, result, toon_module)

    try:
        # No verb: argparse takes `json` for the verb, an invalid choice.
        drives["toon_no_verb"].append(
            drive("json", [UNKNOWN_FLAG] + ASK_FOR_JSON))
        for verb, subparser in verbs.items():
            if _format_action(subparser) is None:
                continue
            drives["enumerated"].append(verb)
            step = f"{verb} --help"
            normal = build_argv(verb, subparser, project_dir)
            twin = drive(verb, normal + [UNKNOWN_FLAG])
            drives["toon_default"].append(twin)
            drives["json_before"].append(_Pair(
                drive(verb, normal + ASK_FOR_JSON + [UNKNOWN_FLAG]),
                twin, step))
            drives["json_after"].append(_Pair(
                drive(verb, normal + [UNKNOWN_FLAG] + ASK_FOR_JSON),
                twin, step))
            drives["json_joined"].append(_Pair(
                drive(verb, normal + [UNKNOWN_FLAG] + ASK_FOR_JSON_JOINED),
                twin, step))
            abbreviation = _format_abbreviation(subparser)
            if abbreviation:
                drives["json_abbreviated"].append(_Pair(
                    drive(verb, normal + [UNKNOWN_FLAG, abbreviation,
                                          "json"]),
                    twin, step))
            drives["toon_named"].append(
                drive(verb, normal + ASK_FOR_TOON + [UNKNOWN_FLAG]))
            drives["toon_after_end_of_options"].append(
                drive(verb, normal + [UNKNOWN_FLAG, END_OF_OPTIONS]
                      + ASK_FOR_JSON))
            drives["invalid_format"].append(
                drive(verb, normal + ["--format", INVALID_FORMAT]))
            required = _first_required_option(subparser)
            if required:
                missing = _without_option(normal, required)
                drives["json_missing_option"].append(_Pair(
                    drive(verb, missing + ASK_FOR_JSON),
                    drive(verb, missing), step))
    finally:
        shutil.rmtree(project_dir, ignore_errors=True)
    return client, drives


_DRIVES = None


def _get_drives():
    """Every drive of every client, made once per process. The parsers are
    enumerated one client at a time (enumeration patches `argparse` and
    `sys.argv` process-wide); the subprocess drives then run side by side,
    each client in its own scratch project."""
    global _DRIVES
    if _DRIVES is not None:
        return _DRIVES
    toon_module = _load_toon_module()
    parsers = {client: enumerate_verbs(client, script_path)
               for client, script_path in CLIENT_FILES.items()}
    fake_bin_dir = _build_fake_bin_dir()
    try:
        with ThreadPoolExecutor(max_workers=len(CLIENT_FILES) or 1) as pool:
            per_client = dict(pool.map(
                lambda item: _drive_client(item[0], item[1],
                                           parsers[item[0]], fake_bin_dir,
                                           toon_module),
                CLIENT_FILES.items()))
    finally:
        shutil.rmtree(fake_bin_dir, ignore_errors=True)
    drives: dict[str, Any] = {"enumerated": {}}
    for client, client_drives in per_client.items():
        drives["enumerated"][client] = client_drives.pop("enumerated")
        for kind, records in client_drives.items():
            drives.setdefault(kind, []).extend(records)
    _DRIVES = drives
    return drives


class _FormatRefusalCase(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        cls.drives = _get_drives()

    def assertFleetMeasured(self, kind):
        """A broken enumeration must never read as a clean fleet: every
        client discovered is enumerated, each offers a verb that takes
        `--format`, and `kind` holds drives to judge."""
        enumerated = self.drives["enumerated"]
        self.assertEqual(set(enumerated), set(CLIENT_FILES),
                         "every client discovered must be enumerated")
        unmeasured = sorted(client for client, verbs in enumerated.items()
                            if not verbs)
        self.assertEqual(unmeasured, [],
                         f"these clients' parsers yielded no verb taking "
                         f"--format json: {unmeasured!r}")
        self.assertNotEqual(self.drives[kind], [],
                            f"no {kind} drive was made")

    def json_refusal_faults(self, pair):
        """What is wrong with `pair.asked` as the JSON form of its TOON
        twin's refusal: an empty list when it is one."""
        asked, twin = pair.asked, pair.twin
        faults = []
        if asked.result.returncode != USAGE_EXIT:
            faults.append(f"exit {asked.result.returncode}, not {USAGE_EXIT}")
        if not twin.emits_toon:
            faults.append(f"its TOON twin printed no envelope: "
                          f"{twin.transcript()}")
            return faults
        decoded = asked.json_object()
        if decoded is None:
            faults.append(f"stdout is not one JSON object; it begins "
                          f"{asked.result.stdout[:24]!r}")
            return faults
        if decoded != twin.axi:
            faults.append(f"JSON {decoded!r} differs from TOON {twin.axi!r}")
        if decoded.get("ok") is not False:
            faults.append(f"ok={decoded.get('ok')!r}")
        if decoded.get("verb") != asked.verb:
            faults.append(f"verb={decoded.get('verb')!r}")
        if decoded.get("help") != [pair.help_step]:
            faults.append(f"help={decoded.get('help')!r}")
        return faults

    def assertJsonRefusals(self, kind, what):
        self.assertFleetMeasured(kind)
        offenders = {}
        for pair in self.drives[kind]:
            faults = self.json_refusal_faults(pair)
            if faults:
                offenders[pair.asked.where] = faults
        self.assertEqual(
            offenders, {},
            f"{what} with --format json must print one JSON object carrying "
            f"the TOON refusal's fields and values, exit {USAGE_EXIT}: "
            f"{offenders!r}")

    def toon_refusal_faults(self, drive):
        """What is wrong with `drive` as a TOON usage refusal of its verb."""
        faults = []
        if drive.result.returncode != USAGE_EXIT:
            faults.append(f"exit {drive.result.returncode}, not {USAGE_EXIT}")
        if not drive.emits_toon:
            faults.append(f"stdout is no TOON envelope: "
                          f"{drive.result.stdout!r}")
            return faults
        if not drive.result.stdout.lstrip().startswith("axi:"):
            faults.append("something precedes the envelope on stdout")
        if drive.axi.get("ok") is not False:
            faults.append(f"ok={drive.axi.get('ok')!r}")
        if drive.axi.get("verb") != drive.verb:
            faults.append(f"verb={drive.axi.get('verb')!r}")
        if drive.axi.get("help") != [f"{drive.verb} --help"]:
            faults.append(f"help={drive.axi.get('help')!r}")
        return faults


class AUsageRefusalAskedForJsonAnswersInJsonTest(_FormatRefusalCase):
    """Every verb that takes `--format json`, refused with it among its
    arguments."""

    def test_an_unknown_flag_after_format_json_answers_one_json_object_with_the_toon_refusals_fields_and_exits_two(self):
        self.assertJsonRefusals("json_before",
                                "an unknown flag after --format json")

    def test_an_unknown_flag_before_format_json_answers_one_json_object_with_the_toon_refusals_fields_and_exits_two(self):
        self.assertJsonRefusals("json_after",
                                "an unknown flag before --format json")

    def test_an_unknown_flag_with_format_joined_to_json_answers_one_json_object_with_the_toon_refusals_fields_and_exits_two(self):
        self.assertJsonRefusals("json_joined",
                                "an unknown flag before --format=json")

    def test_an_unknown_flag_with_an_abbreviated_format_json_answers_one_json_object_with_the_toon_refusals_fields_and_exits_two(self):
        self.assertJsonRefusals("json_abbreviated",
                                "an unknown flag before an abbreviation of "
                                "--format the verb accepts")

    def test_a_missing_required_option_with_format_json_answers_one_json_object_with_the_toon_refusals_fields_and_exits_two(self):
        self.assertJsonRefusals("json_missing_option",
                                "a missing required option")

    def test_the_json_refusal_names_the_unknown_flag_in_its_error(self):
        self.assertFleetMeasured("json_before")
        offenders = {}
        for pair in self.drives["json_before"] + self.drives["json_after"]:
            decoded = pair.asked.json_object() or {}
            error = str(decoded.get("error") or "")
            if UNKNOWN_FLAG not in error or "--format" in error:
                offenders[pair.asked.where] = f"error={error!r}"
        self.assertEqual(
            offenders, {},
            f"the JSON refusal's error must name {UNKNOWN_FLAG}, and only "
            f"it: {offenders!r}")


class AUsageRefusalNotAskedForJsonStaysToonTest(_FormatRefusalCase):
    """The same verbs, refused without `--format json`."""

    def test_an_unknown_flag_without_any_format_answers_the_toon_envelope_and_exits_two(self):
        self.assertFleetMeasured("toon_default")
        offenders = {drive.where: faults
                     for drive in self.drives["toon_default"]
                     if (faults := self.toon_refusal_faults(drive))}
        self.assertEqual(offenders, {},
                         f"a refusal with no --format must stay TOON, exit "
                         f"{USAGE_EXIT}: {offenders!r}")

    def test_an_unknown_flag_with_format_toon_answers_the_toon_envelope_and_exits_two(self):
        self.assertFleetMeasured("toon_named")
        offenders = {drive.where: faults
                     for drive in self.drives["toon_named"]
                     if (faults := self.toon_refusal_faults(drive))}
        self.assertEqual(offenders, {},
                         f"a refusal with --format toon must stay TOON, exit "
                         f"{USAGE_EXIT}: {offenders!r}")

    def test_format_json_after_the_end_of_options_answers_the_toon_envelope_and_exits_two(self):
        self.assertFleetMeasured("toon_after_end_of_options")
        offenders = {drive.where: faults
                     for drive in self.drives["toon_after_end_of_options"]
                     if (faults := self.toon_refusal_faults(drive))}
        self.assertEqual(offenders, {},
                         f"--format json after {END_OF_OPTIONS} is no flag: "
                         f"the refusal must stay TOON, exit {USAGE_EXIT}: "
                         f"{offenders!r}")

    def test_a_top_level_refusal_with_format_json_answers_the_toon_unknown_verb_envelope_and_exits_two(self):
        """The top level takes no `--format`: with no verb typed, argparse
        reads `json` as the verb, and the refusal is the TOON one an
        unknown verb gets, naming what was typed and pointing at
        `--help`."""
        self.assertFleetMeasured("toon_no_verb")
        offenders = {}
        for drive in self.drives["toon_no_verb"]:
            faults = []
            if drive.result.returncode != USAGE_EXIT:
                faults.append(f"exit {drive.result.returncode}, not "
                              f"{USAGE_EXIT}")
            if not drive.emits_toon or not drive.result.stdout.lstrip(
                    ).startswith("axi:"):
                faults.append(f"stdout is no TOON envelope: "
                              f"{drive.result.stdout!r}")
            elif (drive.axi.get("ok"), drive.axi.get("verb"),
                  drive.axi.get("help")) != (False, drive.verb, ["--help"]):
                faults.append(f"ok={drive.axi.get('ok')!r} "
                              f"verb={drive.axi.get('verb')!r} "
                              f"help={drive.axi.get('help')!r}")
            if faults:
                offenders[drive.where] = faults
        self.assertEqual(offenders, {},
                         f"a top-level refusal must stay the TOON unknown-"
                         f"verb envelope, exit {USAGE_EXIT}: {offenders!r}")

    def test_an_invalid_format_value_is_a_toon_refusal_naming_the_value_and_exits_two(self):
        self.assertFleetMeasured("invalid_format")
        offenders = {}
        for drive in self.drives["invalid_format"]:
            faults = self.toon_refusal_faults(drive)
            if drive.emits_toon and INVALID_FORMAT not in str(
                    drive.axi.get("error") or ""):
                faults.append(f"error={drive.axi.get('error')!r}")
            if faults:
                offenders[drive.where] = faults
        self.assertEqual(offenders, {},
                         f"an invalid --format value must stay a TOON "
                         f"refusal naming it, exit {USAGE_EXIT}: "
                         f"{offenders!r}")


if __name__ == "__main__":
    unittest.main()
