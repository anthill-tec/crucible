"""A client finds its board in the install when its project names none.

The board a client posts to is `[client] url`, read from a chain of
`crucible.toml` files: the bound project directory's, then the install's. The
chain is resolved BY TABLE for the board: the first file that DECLARES a
non-empty string `url` wins, and a file that is absent, does not parse, has no
`[client]` table, or whose `url` is missing, empty, whitespace or not a string
is PASSED OVER. When neither file declares one there is no last resort: the
resolver refuses, and the distribution's own data file is never read for a
board even when it declares one.

The limits keep their own rule: the first file that parses decides them,
whether or not it holds a `[limits]` table. A project file that names no board
falls through for the board and still shadows the install for the limits.

`context.board` keys off the machine's own board: an envelope names the
resolved board only when it differs from the install's declared `url`; when
the install declares none, a project-declared board is always named.

── How it is proven ─────────────────────────────────────────────────────────

The in-process half (the resolver and `context.board` against a scratch fleet)
is `tests/client/unit/test_a_clients_board_chain_passes_over_a_project_that_names_none.py`.

`AVerbFromAProjectThatNamesNoBoardPostsToTheInstallsBoardTest` drives the real
`status` verb of every client as a subprocess from a scratch fleet, with
two recording boards standing in for the install's board and the shipped one.
Before any drive the scratch module is asked, in process, which board it would
resolve, and a drive is refused unless the answer is one of those two boards.

── Safety ───────────────────────────────────────────────────────────────────

No layer names the dev board or the production install.
"""

import shutil
import tempfile
import unittest
import urllib.parse
from pathlib import Path

from tests.client.a_clients_board_is_its_projects_configuration_helpers import (
    CONFIG_NAME,
    _argv_for,
    _RecordingBoard,
    _scratch_fleet,
    _summarise,
    drive,
)
from tests.client.fleet.integration.test_client_fleet_envelope_census import BoardInterlockCase
from tests.client.client_fleet_envelope_census_helpers import (
    CLIENT_FILES,
    _build_fake_bin_dir,
    _load_module,
    _load_toon_module,
    _make_project_dir,
    declare_board,
)

#: The ports of the checkout's dev board and the production install. No layer
#: this suite writes names either, and no drive is made that resolves either.
PRODUCTION_BOARD_PORTS = (3849, 3850)

#: What every Model B project's own file declares: a gate skip and nothing else.
GATE_ONLY = '[gate]\nskip = ["pr"]\n'

#: A limit the install sets inside its range, so the file that decides the
#: limits is visible in the number that resolves.
LIMIT_NAME = "truncate_field_chars"
INSTALL_LIMIT_VALUE = 300


def _install_text(url=None, limit_value=None):
    """An install `crucible.toml`: optionally a limit, optionally a board."""
    parts = []
    if limit_value is not None:
        parts.append(f"[limits.{LIMIT_NAME}]\nvalue = {limit_value}\n")
    if url is not None:
        parts.append(f'[client]\nurl = "{url}"\n')
    return "\n".join(parts) if parts else "# an install that declares nothing\n"


# ── End to end: the real clients, against recording boards ───────────────────

#: The read verb every client carries; it writes nothing to a board.
VERB = "status"

#: The three project files each client is driven from, and what each must do.
#:   names-none       -- only a gate skip: posts to the install's board, names
#:                       no `context.board` (it is the machine's own board).
#:   names-installs   -- declares the install's board: posts there, names none.
#:   names-shipped    -- declares the shipped stand-in, which differs from the
#:                       install's declared board: posts there and names it.
CASES = ("names-none", "names-installs", "names-shipped")

_E2E = None


def _guard(axi_path, project_dir, allowed):
    """`(resolved, reason)`: the board the scratch module would resolve for
    `project_dir`, asked in process, and a refusal reason unless it is one of
    the recording boards this fixture listens on."""
    axi = _load_module(axi_path, f"board_fall_through_guard_{id(project_dir)}")
    axi.bind_project_dir(str(project_dir))
    try:
        resolved = axi.resolve_base_url()
    except Exception as exc:  # noqa: BLE001 -- a resolver that raises is not driven
        return None, f"resolve_base_url() raised {exc!r}"
    finally:
        axi.bind_project_dir(None)
    if urllib.parse.urlsplit(resolved).port in PRODUCTION_BOARD_PORTS:
        return resolved, f"it would resolve {resolved!r}, a production port"
    if resolved not in allowed:
        return resolved, (f"it would resolve {resolved!r}, which no recording "
                          f"board of this fixture listens on")
    return resolved, None


def _e2e_drives():
    """One `status` drive per client per case, from one scratch fleet whose
    install declares the `install` recording board and whose shipped data
    declares the `shipped` one. Built once per module."""
    global _E2E
    if _E2E is not None:
        return _E2E
    fake_bin_dir = _build_fake_bin_dir()
    root = Path(tempfile.mkdtemp(prefix="board-fall-through-fleet-"))
    boards = {"install": _RecordingBoard("install"),
              "shipped": _RecordingBoard("shipped")}
    allowed = {board.url for board in boards.values()}
    drives = {case: {} for case in CASES}
    try:
        scripts, shipped_config, install_config = _scratch_fleet(root)
        declare_board(shipped_config, boards["shipped"].url)
        install_config.write_text(
            _install_text(url=boards["install"].url,
                          limit_value=INSTALL_LIMIT_VALUE), encoding="utf-8")
        axi_path = Path(shipped_config).parent / "_crucible_axi.py"
        project_files = {
            "names-none": GATE_ONLY,
            "names-installs": GATE_ONLY + f'\n[client]\nurl = "{boards["install"].url}"\n',
            "names-shipped": GATE_ONLY + f'\n[client]\nurl = "{boards["shipped"].url}"\n',
        }
        for client, script_path in scripts.items():
            project_dir = _make_project_dir(client)
            try:
                for case in CASES:
                    (Path(project_dir) / CONFIG_NAME).write_text(
                        project_files[case], encoding="utf-8")
                    record = {"result": None, "blocked": None, "resolved": None,
                              "recorded": {name: [] for name in boards}}
                    drives[case][client] = record
                    resolved, reason = _guard(axi_path, project_dir, allowed)
                    record["resolved"] = resolved
                    if reason:
                        record["blocked"] = reason
                        continue
                    marks = {name: board.mark() for name, board in boards.items()}
                    result, _ = drive(script_path, _argv_for(VERB, project_dir),
                                      project_dir, fake_bin_dir)
                    record["result"] = result
                    record["recorded"] = {name: board.since(marks[name])
                                          for name, board in boards.items()}
            finally:
                shutil.rmtree(project_dir, ignore_errors=True)
    finally:
        for board in boards.values():
            board.close()
        shutil.rmtree(root, ignore_errors=True)
        shutil.rmtree(fake_bin_dir, ignore_errors=True)
    _E2E = {"drives": drives,
            "urls": {name: board.url for name, board in boards.items()}}
    return _E2E


class AVerbFromAProjectThatNamesNoBoardPostsToTheInstallsBoardTest(BoardInterlockCase):
    """End to end: every client's real `status`, as a subprocess, from a
    scratch fleet whose install declares one recording board and whose shipped
    data declares another."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.e2e = _e2e_drives()
        cls.toon = _load_toon_module()

    def _context(self, client, record):
        result = record["result"]
        decoded = self.toon.decode(result.stdout)
        self.assertIsInstance(
            decoded, dict,
            f"{client} `{VERB}` emitted no decodable envelope: {_summarise(result)}")
        self.assertIn("axi", decoded)
        context = decoded["axi"].get("context")
        self.assertIsInstance(context, dict,
                              f"{client} `{VERB}` envelope has no context: {decoded!r}")
        self.assertIn("projectKey", context)
        return context

    def _assert_posted_only_to(self, client, case, layer):
        record = self.driven(f"{client}-crucible.py {VERB} [{case}]",
                             self.e2e["drives"][case][client])
        recorded = record["recorded"]
        self.assertNotEqual(
            recorded[layer], [],
            f"{client}-crucible.py {VERB} from a project that {case} must post "
            f"to the {layer} board ({self.e2e['urls'][layer]}); it resolved "
            f"{record['resolved']!r} and that board recorded nothing. "
            f"{_summarise(record['result'])}")
        others = {name: rows for name, rows in recorded.items()
                  if name != layer and rows}
        self.assertEqual(
            others, {},
            f"{client}-crucible.py {VERB} [{case}] also reached another board: "
            f"{others!r}")
        return record

    def test_every_client_from_a_gate_only_project_posts_to_the_installs_board(self):
        """Fails today: the project file wins with no `[client]`, so every
        client posts to the shipped board instead."""
        drives = self.e2e["drives"]["names-none"]
        self.assertEqual(sorted(drives), sorted(CLIENT_FILES))
        for client in sorted(drives):
            with self.subTest(client=client):
                record = self._assert_posted_only_to(client, "names-none", "install")
                context = self._context(client, record)
                self.assertNotIn(
                    "board", context,
                    f"{client} resolved the install's own declared board, so "
                    f"its envelope names none; got {context!r}")

    def test_every_client_declaring_the_installs_board_names_no_board(self):
        """Fails today: the install's board differs from the shipped one, so
        every envelope names it."""
        drives = self.e2e["drives"]["names-installs"]
        self.assertEqual(sorted(drives), sorted(CLIENT_FILES))
        for client in sorted(drives):
            with self.subTest(client=client):
                record = self._assert_posted_only_to(client, "names-installs", "install")
                context = self._context(client, record)
                self.assertNotIn(
                    "board", context,
                    f"{client} resolved the install's own declared board "
                    f"{self.e2e['urls']['install']!r}, so its envelope names "
                    f"none; got {context!r}")

    def test_every_client_declaring_another_board_than_the_installs_names_it(self):
        """The project declares the shipped board, which is not the install's.
        Fails today: it equals the shipped declaration, so it is omitted."""
        drives = self.e2e["drives"]["names-shipped"]
        self.assertEqual(sorted(drives), sorted(CLIENT_FILES))
        for client in sorted(drives):
            with self.subTest(client=client):
                record = self._assert_posted_only_to(client, "names-shipped", "shipped")
                context = self._context(client, record)
                self.assertEqual(
                    context.get("board"), self.e2e["urls"]["shipped"],
                    f"{client} posted to a board that is not the install's "
                    f"declared one, so its envelope must name it; got {context!r}")


if __name__ == "__main__":
    unittest.main()
