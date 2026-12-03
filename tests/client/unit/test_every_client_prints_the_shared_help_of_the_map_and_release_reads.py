"""Every client prints one shared help for the metadata map and the release reads.

The `project-meta` verb, its `--agent` flag, and the `history`, `landings`
and `queue` verbs each carry ONE help text, defined once in the shared code
and composed by every client the fleet table yields:

  * `PROJECT_META_HELP` and `PROJECT_META_AGENT_HELP` are defined in
    `clients/_crucible_project.py`, beside `add_project_meta_args`, and reach
    a client through its `_axi()` (the core re-exports the project module);
  * `HISTORY_HELP`, `LANDINGS_HELP` and `QUEUE_HELP` are defined in
    `clients/_crucible_axi.py`, beside the verb each describes.

Each text is, word for word, the help bun, python, rust, mvn and arduino
render today; it is pinned below as a literal, so the shared name can never
drift from what those five already print. The help is read from each
client's REAL root parser, captured as `main()` hands it to `parse_args`:
the verb's root-listing line is the `help=` its `add_parser` was given, and
the `--agent` help is the `project-meta` sub-parser's own `--agent` action.
Whitespace is normalised; every word must match.

Invocation:
    python3 clients/python-crucible.py test \
        --tests tests.client.unit.test_every_client_prints_the_shared_help_of_the_map_and_release_reads
"""

import argparse
import contextlib
import io
import sys
import unittest
from unittest import mock

from tests.client.every_clients_help_says_regression_coverage_is_opt_in_helpers import (
    _load_module,
)
from tests.client.fleet_client_table import client_files

#: `project-meta`'s root-listing help, as the five render it today.
PROJECT_META_HELP_TEXT = (
    "A project's metadata map (a copy of its .env facts). "
    "Readable by anything that reaches the board: "
    "non-secret facts only. No flags reads it; "
    "--set KEY=VALUE / --unset KEY write it (requires "
    "--agent); --format json writes one JSON object.")

#: `project-meta --agent`'s help, as the five render it today.
PROJECT_META_AGENT_HELP_TEXT = (
    "Registered agent id — required only for a write "
    "(--set/--unset), which posts as a live registered "
    "ORCHESTRATOR caller; a read (no --set/--unset) needs "
    "none. An unregistered id is refused by the server (409).")

#: `history`'s root-listing help, as the five render it today.
HISTORY_HELP_TEXT = (
    "A project's releases, their states, waves, gate runs "
    "and verification (GET …/history) as a TOON-AXI table; "
    "--release <label> lists that release's gate runs. "
    "Read-only; --format json writes one JSON object.")

#: `landings`'s root-listing help, as the five render it today.
LANDINGS_HELP_TEXT = (
    "The closed plans and the merge commit each recorded — for "
    "programs such as the release ceremony (GET "
    "…/plans?status=closed). Read-only; --format json "
    "writes one JSON object.")

#: `queue`'s root-listing help, as the five render it today.
QUEUE_HELP_TEXT = (
    "Read the registered CR queue (GET …/queue) plus the "
    "cr-merged milestone ids as a TOON-AXI table. Read-only; "
    "--format json writes one JSON object.")

#: verb -> (the shared name its root-listing help is, the pinned text).
ROOT_LISTING_HELPS = {
    "project-meta": ("PROJECT_META_HELP", PROJECT_META_HELP_TEXT),
    "history": ("HISTORY_HELP", HISTORY_HELP_TEXT),
    "landings": ("LANDINGS_HELP", LANDINGS_HELP_TEXT),
    "queue": ("QUEUE_HELP", QUEUE_HELP_TEXT),
}

#: The shared name `project-meta --agent`'s help is.
PROJECT_META_AGENT_HELP_NAME = "PROJECT_META_AGENT_HELP"

#: The shared names the project module defines, beside `add_project_meta_args`.
PROJECT_MODULE_HELP_NAMES = {
    "PROJECT_META_HELP": PROJECT_META_HELP_TEXT,
    PROJECT_META_AGENT_HELP_NAME: PROJECT_META_AGENT_HELP_TEXT,
}

_CAPTURED = {}


def _normalised(text):
    """`text` with every whitespace run collapsed to one space."""
    return " ".join((text or "").split())


def _captured_client(stack, script):
    """(module, root parser) of `stack`'s client loaded from `script`: the
    module is loaded once, and its root parser is captured as `main()` hands
    it to `parse_args`, which raises `SystemExit` before any verb runs."""
    if stack in _CAPTURED:
        return _CAPTURED[stack]
    module = _load_module(script, f"{stack}_crucible_under_test_shared_read_help")
    captured = {}

    def spy(self, args=None, namespace=None):
        captured.setdefault("root", self)
        raise SystemExit(0)

    with mock.patch.object(argparse.ArgumentParser, "parse_args", spy), \
            mock.patch.object(sys, "argv", [script.name, "status"]), \
            contextlib.redirect_stdout(io.StringIO()), \
            contextlib.redirect_stderr(io.StringIO()), \
            contextlib.suppress(SystemExit):
        module.main()
    root = captured.get("root")
    assert root is not None, f"{script.name} never parsed its arguments"
    _CAPTURED[stack] = (module, root)
    return _CAPTURED[stack]


def _verbs(root, script):
    for action in root._actions:
        if isinstance(action, argparse._SubParsersAction):
            return action
    raise AssertionError(f"{script.name}'s root parser carries no verbs")


def _root_listing_help(root, script, verb):
    """The verb's line in the root `--help` listing: the `help=` its
    `add_parser` was given."""
    for pseudo in _verbs(root, script)._choices_actions:
        if pseudo.dest == verb:
            return pseudo.help
    raise AssertionError(f"{script.name} lists no {verb!r} in its root help")


def _project_meta_agent_help(root, script):
    """The help of the `project-meta` sub-parser's own `--agent` action."""
    parser = _verbs(root, script).choices.get("project-meta")
    if parser is None:
        raise AssertionError(f"{script.name} has no project-meta verb")
    for action in parser._actions:
        if "--agent" in action.option_strings:
            return action.help
    raise AssertionError(f"{script.name}'s project-meta takes no --agent")


def _rendered_helps(root, script):
    """shared name -> the help this client's parser renders for it."""
    rendered = {name: _root_listing_help(root, script, verb)
                for verb, (name, _text) in ROOT_LISTING_HELPS.items()}
    rendered[PROJECT_META_AGENT_HELP_NAME] = _project_meta_agent_help(root, script)
    return rendered


class EveryClientPrintsTheSharedHelpOfTheMapAndReleaseReadsTest(unittest.TestCase):

    def setUp(self):
        self.clients = client_files()

    def test_every_client_lists_each_read_verb_with_the_pinned_help(self):
        for stack, script in self.clients.items():
            _module, root = _captured_client(stack, script)
            for verb, (_name, expected) in ROOT_LISTING_HELPS.items():
                with self.subTest(client=stack, verb=verb):
                    self.assertEqual(
                        _normalised(_root_listing_help(root, script, verb)),
                        _normalised(expected),
                        f"{stack}: `{verb}`'s root-listing help must be, "
                        f"word for word, the text the fleet shares")

    def test_every_clients_project_meta_agent_help_is_the_pinned_text(self):
        for stack, script in self.clients.items():
            _module, root = _captured_client(stack, script)
            with self.subTest(client=stack):
                rendered = _project_meta_agent_help(root, script)
                self.assertEqual(
                    _normalised(rendered),
                    _normalised(PROJECT_META_AGENT_HELP_TEXT),
                    f"{stack}: `project-meta --agent`'s help must say a "
                    f"read needs no agent and an unregistered id is "
                    f"refused (409), in the text the fleet shares")

    def test_every_client_renders_each_help_as_the_shared_name_its_axi_carries(self):
        for stack, script in self.clients.items():
            module, root = _captured_client(stack, script)
            axi = module._axi()
            for name, rendered in _rendered_helps(root, script).items():
                with self.subTest(client=stack, name=name):
                    shared = getattr(axi, name, None)
                    self.assertIsInstance(
                        shared, str,
                        f"{stack}: its `_axi()` carries no shared `{name}`")
                    self.assertEqual(
                        rendered, shared,
                        f"{stack}: the help it renders must be the shared "
                        f"`{name}`, never a literal of its own")

    def test_each_shared_help_is_the_pinned_text(self):
        pinned = dict(ROOT_LISTING_HELPS.values())
        pinned[PROJECT_META_AGENT_HELP_NAME] = PROJECT_META_AGENT_HELP_TEXT
        for stack, script in self.clients.items():
            module, _root = _captured_client(stack, script)
            axi = module._axi()
            for name, expected in pinned.items():
                with self.subTest(client=stack, name=name):
                    self.assertEqual(
                        _normalised(getattr(axi, name, None)),
                        _normalised(expected),
                        f"{stack}: the shared `{name}` must be, word for "
                        f"word, the help the five render today")

    def test_the_project_meta_helps_are_defined_by_the_project_module(self):
        for stack, script in self.clients.items():
            module, _root = _captured_client(stack, script)
            axi = module._axi()
            project_namespace = axi.cmd_project_meta.__globals__
            for name, expected in PROJECT_MODULE_HELP_NAMES.items():
                with self.subTest(client=stack, name=name):
                    self.assertTrue(
                        name in project_namespace,
                        f"`{name}` must be defined in "
                        f"{project_namespace.get('__file__')!r}, beside "
                        f"`add_project_meta_args`")
                    self.assertIs(
                        getattr(axi, name, None), project_namespace[name],
                        f"{stack}: `_axi().{name}` must be the project "
                        f"module's own object, re-exported")
                    self.assertEqual(
                        _normalised(project_namespace[name]),
                        _normalised(expected))

    def test_every_clients_project_meta_help_says_the_map_is_openly_readable_and_non_secret(self):
        for stack, script in self.clients.items():
            _module, root = _captured_client(stack, script)
            with self.subTest(client=stack):
                lowered = _normalised(
                    _root_listing_help(root, script, "project-meta")).lower()
                self.assertIn(
                    "reaches the board", lowered,
                    f"{stack}: `project-meta`'s help must say the map is "
                    f"readable by anything that reaches the board")
                self.assertIn(
                    "non-secret", lowered,
                    f"{stack}: `project-meta`'s help must say the map holds "
                    f"non-secret facts only")


if __name__ == "__main__":
    unittest.main()
