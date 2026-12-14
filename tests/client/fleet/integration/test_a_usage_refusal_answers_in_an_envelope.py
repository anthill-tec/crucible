"""A usage refusal answers in an envelope, in every client.

A usage error is anything the client's parser refuses before a verb runs: an
unknown flag, a required option left out, a verb that does not exist. Each one
answers on stdout with exactly one `ok:false` envelope:

- `verb` names the verb that was typed, known or not;
- `error` states the parser's cause, naming the flag, the option or the verb;
- `help[]` points at the `--help` to read: the verb's own, or for an unknown
  verb the client's.

The process exits 2. Nothing runs, so nothing reaches the board. `--help`
itself is unchanged: argparse's text on stdout, exit 0, and no envelope.

Every client and every verb here comes from the fleet's own parsers, through
the census helpers (`CLIENT_FILES`, `enumerate_verbs`, `build_argv`): this
module names none of them. Every drive is a real subprocess of the shipped
client, aimed at a recording board double declared in its own scratch
project, so "nothing reached the board" is measured across a socket.
"""

import argparse
import http.server
import shutil
import threading
import unittest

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

#: A verb no client declares.
UNKNOWN_VERB = "zz-not-a-verb-of-this-client"

#: The exit a usage refusal owes.
USAGE_EXIT = 2


class _RecordingBoard:
    """A board double that answers every request with a 404 and records it:
    method and path. A usage refusal must leave it with nothing recorded."""

    def __init__(self):
        self.requests = []
        board = self

        class _Handler(http.server.BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.0"

            def _record(self):
                board.requests.append((self.command, self.path))
                length = int(self.headers.get("Content-Length") or 0)
                if length:
                    self.rfile.read(length)
                body = b'{"ok": false, "error": "recording board"}'
                self.send_response(404)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = _record

            def do_HEAD(self):
                board.requests.append((self.command, self.path))
                self.send_response(404)
                self.end_headers()

            def log_message(self, format, *args):
                pass

        self._httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        self.base_url = f"http://127.0.0.1:{self._httpd.server_address[1]}"
        self._thread = threading.Thread(target=self._httpd.serve_forever,
                                        daemon=True)
        self._thread.start()

    def take(self):
        """The requests recorded since the last call, and forget them."""
        taken, self.requests = self.requests, []
        return taken

    def close(self):
        self._httpd.shutdown()
        self._httpd.server_close()
        self._thread.join(timeout=5)


def _required_options(subparser):
    """The options argparse itself requires of a verb, in declared order."""
    return [action for action in subparser._actions
            if action.option_strings and action.required
            and not isinstance(action, argparse._HelpAction)]


def _without_option(argv, flag):
    """`argv` with `flag` and the value after it removed."""
    index = argv.index(flag)
    return argv[:index] + argv[index + 2:]


class _Drive:
    """One subprocess drive: what was typed, what came back, what the board saw."""

    def __init__(self, client, verb, argv, result, requests, toon_module):
        self.client = client
        self.verb = verb
        self.argv = argv
        self.result = result
        self.requests = requests
        self.emits, self.axi = classify_envelope(result.stdout, toon_module)

    @property
    def where(self):
        return f"{self.client}: {' '.join(self.argv)}"

    def transcript(self):
        return (f"exit={self.result.returncode} stdout={self.result.stdout!r} "
                f"stderr={self.result.stderr[-600:]!r} "
                f"board saw={self.requests!r}")

    def envelope_count(self):
        """How many top-level `axi:` documents stdout carries."""
        return sum(1 for line in self.result.stdout.splitlines()
                   if line.rstrip() == "axi:")

    def help_entries(self):
        steps = (self.axi or {}).get("help")
        return [str(step) for step in steps] if isinstance(steps, list) else []

    def error(self):
        return str((self.axi or {}).get("error") or "")


_DRIVES = None


def _get_drives():
    """Every usage drive of every client, made once per process.

    Per client: the client's own `--help`; per enumerated verb, the verb's
    normal argv plus `UNKNOWN_FLAG`, and -- for a verb argparse requires an
    option of -- the normal argv without that option; the verb's own
    `--help`, for the first verb the parser enumerates; `UNKNOWN_VERB`
    alone; and `UNKNOWN_VERB` followed by the first verb's name as the value
    of a flag."""
    global _DRIVES
    if _DRIVES is not None:
        return _DRIVES
    toon_module = _load_toon_module()
    fake_bin_dir = _build_fake_bin_dir()
    board = _RecordingBoard()
    drives = {"unknown_flag": [], "missing_option": [], "unknown_verb": [],
              "unknown_verb_then_known": [], "client_help": [],
              "verb_help": [], "enumerated": {}}

    def drive(kind, client, script_path, verb, argv, project_dir, **extra):
        board.take()
        result = drive_verb(script_path, argv, project_dir, fake_bin_dir,
                            board=board.base_url)
        record = _Drive(client, verb, argv, result, board.take(), toon_module)
        for name, value in extra.items():
            setattr(record, name, value)
        drives[kind].append(record)

    try:
        for client, script_path in CLIENT_FILES.items():
            project_dir = _make_project_dir(client)
            try:
                verbs = enumerate_verbs(client, script_path)
                drives["enumerated"][client] = sorted(verbs)
                for verb, subparser in verbs.items():
                    normal = build_argv(verb, subparser, project_dir)
                    drive("unknown_flag", client, script_path, verb,
                          normal + [UNKNOWN_FLAG], project_dir)
                    required = _required_options(subparser)
                    if required:
                        flag = required[0].option_strings[0]
                        drive("missing_option", client, script_path, verb,
                              _without_option(normal, flag), project_dir,
                              option=flag)
                for first_verb, first_subparser in list(verbs.items())[:1]:
                    drive("verb_help", client, script_path, first_verb,
                          [first_verb, "--help"], project_dir,
                          prog=first_subparser.prog)
                    drive("unknown_verb_then_known", client, script_path,
                          UNKNOWN_VERB,
                          [UNKNOWN_VERB, UNKNOWN_FLAG, first_verb],
                          project_dir, known=first_verb)
                drive("unknown_verb", client, script_path, UNKNOWN_VERB,
                      [UNKNOWN_VERB], project_dir)
                drive("client_help", client, script_path, None,
                      ["--help"], project_dir)
            finally:
                shutil.rmtree(project_dir, ignore_errors=True)
    finally:
        board.close()
        shutil.rmtree(fake_bin_dir, ignore_errors=True)
    _DRIVES = drives
    return drives


class _UsageRefusalCase(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        cls.drives = _get_drives()

    def assertFleetMeasured(self):
        """A broken enumeration must never read as a clean fleet."""
        enumerated = self.drives["enumerated"]
        self.assertEqual(set(enumerated), set(CLIENT_FILES),
                         "the census must enumerate every client it discovers")
        unmeasured = sorted(client for client, verbs in enumerated.items()
                            if not verbs)
        self.assertEqual(unmeasured, [],
                         f"these clients' parsers yielded no verb to drive: "
                         f"{unmeasured!r}")

    def refusal_faults(self, drive, named_verb):
        """What is wrong with `drive` as a usage refusal naming `named_verb`:
        an empty list when it is one."""
        faults = []
        if drive.result.returncode != USAGE_EXIT:
            faults.append(f"exit {drive.result.returncode}, not {USAGE_EXIT}")
        if not drive.emits:
            faults.append("stdout is no envelope")
        else:
            if not drive.result.stdout.lstrip().startswith("axi:"):
                faults.append("something precedes the envelope on stdout")
            if drive.envelope_count() != 1:
                faults.append(f"{drive.envelope_count()} envelopes on stdout")
            if drive.axi.get("ok") is not False:
                faults.append(f"ok={drive.axi.get('ok')!r}")
            if drive.axi.get("verb") != named_verb:
                faults.append(f"verb={drive.axi.get('verb')!r}")
        if drive.requests:
            faults.append(f"the board saw {drive.requests!r}")
        return faults


class AnUnknownFlagOnAnyVerbIsAUsageRefusalTest(_UsageRefusalCase):
    """Every verb of every client, driven with its normal argv plus a flag it
    does not declare."""

    def test_an_unknown_flag_answers_with_one_ok_false_envelope_naming_the_verb_exits_two_and_reaches_no_board(self):
        self.assertFleetMeasured()
        offenders = {}
        for drive in self.drives["unknown_flag"]:
            faults = self.refusal_faults(drive, drive.verb)
            if faults:
                offenders[drive.where] = faults
        self.assertEqual(
            offenders, {},
            f"an unknown flag must answer with one ok:false envelope naming "
            f"the verb, exit {USAGE_EXIT} and reach no board: {offenders!r}")

    def test_an_unknown_flag_is_named_in_the_envelopes_error(self):
        self.assertFleetMeasured()
        offenders = {drive.where: drive.transcript()
                     for drive in self.drives["unknown_flag"]
                     if UNKNOWN_FLAG not in drive.error()}
        self.assertEqual(
            offenders, {},
            f"the envelope's error must name the flag that was refused, "
            f"{UNKNOWN_FLAG}: {offenders!r}")

    def test_an_unknown_flag_points_help_at_the_verbs_own_help(self):
        self.assertFleetMeasured()
        offenders = {}
        for drive in self.drives["unknown_flag"]:
            wanted = f"{drive.verb} --help"
            if not any(wanted in step for step in drive.help_entries()):
                offenders[drive.where] = drive.help_entries() or drive.transcript()
        self.assertEqual(
            offenders, {},
            f"help[] must name `<verb> --help`: {offenders!r}")


class AMissingRequiredOptionIsAUsageRefusalTest(_UsageRefusalCase):
    """Every verb argparse requires an option of, driven without that option."""

    def test_the_fleet_declares_a_required_option_to_leave_out(self):
        self.assertFleetMeasured()
        self.assertNotEqual(
            self.drives["missing_option"], [],
            "no verb of any client requires an option, so the missing-option "
            "drives below measured nothing")

    def test_a_missing_required_option_answers_with_one_ok_false_envelope_naming_the_verb_exits_two_and_reaches_no_board(self):
        offenders = {}
        for drive in self.drives["missing_option"]:
            faults = self.refusal_faults(drive, drive.verb)
            if faults:
                offenders[drive.where] = faults
        self.assertEqual(
            offenders, {},
            f"a missing required option must answer with one ok:false "
            f"envelope naming the verb, exit {USAGE_EXIT} and reach no board: "
            f"{offenders!r}")

    def test_a_missing_required_option_is_named_in_the_envelopes_error(self):
        offenders = {drive.where: (drive.option, drive.transcript())
                     for drive in self.drives["missing_option"]
                     if drive.option not in drive.error()}
        self.assertEqual(
            offenders, {},
            f"the envelope's error must name the option left out: "
            f"{offenders!r}")

    def test_a_missing_required_option_points_help_at_the_verbs_own_help(self):
        offenders = {}
        for drive in self.drives["missing_option"]:
            wanted = f"{drive.verb} --help"
            if not any(wanted in step for step in drive.help_entries()):
                offenders[drive.where] = drive.help_entries() or drive.transcript()
        self.assertEqual(
            offenders, {},
            f"help[] must name `<verb> --help`: {offenders!r}")


class AnUnknownVerbIsAUsageRefusalTest(_UsageRefusalCase):
    """Every client, driven with a verb it does not declare."""

    def test_an_unknown_verb_answers_with_one_ok_false_envelope_naming_what_was_typed_exits_two_and_reaches_no_board(self):
        self.assertEqual({drive.client for drive in self.drives["unknown_verb"]},
                         set(CLIENT_FILES))
        offenders = {}
        for drive in self.drives["unknown_verb"]:
            faults = self.refusal_faults(drive, UNKNOWN_VERB)
            if faults:
                offenders[drive.where] = faults
        self.assertEqual(
            offenders, {},
            f"an unknown verb must answer with one ok:false envelope whose "
            f"verb is what was typed, {UNKNOWN_VERB}, exit {USAGE_EXIT} and "
            f"reach no board: {offenders!r}")

    def test_an_unknown_verb_is_named_in_the_envelopes_error(self):
        offenders = {drive.where: drive.transcript()
                     for drive in self.drives["unknown_verb"]
                     if UNKNOWN_VERB not in drive.error()}
        self.assertEqual(
            offenders, {},
            f"the envelope's error must name the verb that was typed, "
            f"{UNKNOWN_VERB}: {offenders!r}")

    def test_an_unknown_verb_followed_by_a_known_verbs_name_is_named_as_typed(self):
        self.assertEqual(
            {drive.client for drive in self.drives["unknown_verb_then_known"]},
            set(CLIENT_FILES))
        offenders = {}
        for drive in self.drives["unknown_verb_then_known"]:
            faults = self.refusal_faults(drive, UNKNOWN_VERB)
            if any(step.split()[-2:] == [drive.known, "--help"]
                   for step in drive.help_entries()):
                faults.append(f"help={drive.help_entries()!r}")
            if faults:
                offenders[drive.where] = faults
        self.assertEqual(
            offenders, {},
            f"an unknown verb followed by a known verb's name must answer "
            f"naming what was typed in the verb's place, {UNKNOWN_VERB}, and "
            f"never point help at the known verb: {offenders!r}")

    def test_an_unknown_verb_points_help_at_the_clients_own_help(self):
        offenders = {}
        for drive in self.drives["unknown_verb"]:
            if not any("--help" in step
                       and f"{UNKNOWN_VERB} --help" not in step
                       for step in drive.help_entries()):
                offenders[drive.where] = drive.help_entries() or drive.transcript()
        self.assertEqual(
            offenders, {},
            f"help[] must name the client's own `--help`, never one for the "
            f"verb that does not exist: {offenders!r}")


class HelpIsUnchangedTest(_UsageRefusalCase):
    """`--help` is argparse's text on stdout, exit 0, and no envelope."""

    def assertPlainHelp(self, drive, prog):
        self.assertEqual(drive.result.returncode, 0,
                         f"{drive.where}: --help exits 0; {drive.transcript()}")
        self.assertTrue(
            drive.result.stdout.startswith("usage: "),
            f"{drive.where}: --help prints argparse's usage text; "
            f"{drive.transcript()}")
        self.assertIn(prog, drive.result.stdout.split("\n", 1)[0],
                      f"{drive.where}: the usage line names {prog!r}")
        self.assertFalse(
            drive.emits,
            f"{drive.where}: --help prints no envelope; {drive.transcript()}")
        self.assertNotIn("axi:", drive.result.stdout.splitlines(),
                         f"{drive.where}: {drive.transcript()}")
        self.assertEqual(drive.requests, [],
                         f"{drive.where}: --help reaches no board")

    def test_a_clients_help_is_argparses_text_exits_zero_and_prints_no_envelope(self):
        self.assertEqual({drive.client for drive in self.drives["client_help"]},
                         set(CLIENT_FILES))
        for drive in self.drives["client_help"]:
            with self.subTest(client=drive.client):
                self.assertPlainHelp(drive, drive.client)

    def test_a_verbs_help_is_argparses_text_exits_zero_and_prints_no_envelope(self):
        self.assertEqual({drive.client for drive in self.drives["verb_help"]},
                         set(CLIENT_FILES))
        for drive in self.drives["verb_help"]:
            with self.subTest(client=drive.client, verb=drive.verb):
                self.assertPlainHelp(drive, drive.prog)


if __name__ == "__main__":
    unittest.main()
