"""Every client prints one shared help for the metadata map, the release reads
and the open-plans read.

The `project-meta` verb, its `--agent` flag, the `history`, `landings` and
`queue` verbs, and the `status` verb with its `plans` alias each carry ONE
help text, defined once in the shared code and composed by every client the
fleet table yields:

  * `PROJECT_META_HELP` and `PROJECT_META_AGENT_HELP` are defined in
    `clients/_crucible_project.py`, beside `add_project_meta_args`, and reach
    a client through its `_axi()` (the core re-exports the project module);
  * `HISTORY_HELP`, `LANDINGS_HELP`, `QUEUE_HELP` and `STATUS_HELP` are
    defined in `clients/_crucible_axi.py`, beside the verb each describes.

Each text is pinned below as a literal, so the shared name can never drift
from what the fleet already prints: the map and release helps are, word for
word, what bun, python, rust, mvn and arduino rendered when each was shared;
the open-plans help is, word for word, what bun, python and rust render for
`status`. `status` and `plans` are two verbs sharing the one name, and each
is read and checked on its own. The help is read from each client's REAL
root parser, captured as `main()` hands it to `parse_args`: the verb's
root-listing line is the `help=` its `add_parser` was given, and the
`--agent` help is the `project-meta` sub-parser's own `--agent` action.
Whitespace is normalised; every word must match.

Invocation:
    python3 clients/python-crucible.py test \
        --tests tests.client.unit.test_every_client_prints_the_shared_help_of_the_map_and_release_reads
"""

import unittest

from tests.client.every_clients_help_says_regression_coverage_is_opt_in_helpers import (
    _client_and_root_parser,
    _root_line,
    _subparsers_action,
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

#: `status`'s (and its alias `plans`'s) root-listing help, as bun, python
#: and rust render it.
STATUS_HELP_TEXT = (
    "Read the open plans, the work in flight (GET "
    "…/plans?status=open), as a TOON-AXI table + "
    "lastClosedCr (the last CR to close) and filed (the "
    "project's plan count). Read-only; `plans` is an alias "
    "of `status`; --format json writes one JSON object.")

#: verb -> (the shared name its root-listing help is, the pinned text). Two
#: verbs may share one name, and then share its one pinned text.
ROOT_LISTING_HELPS = {
    "project-meta": ("PROJECT_META_HELP", PROJECT_META_HELP_TEXT),
    "history": ("HISTORY_HELP", HISTORY_HELP_TEXT),
    "landings": ("LANDINGS_HELP", LANDINGS_HELP_TEXT),
    "queue": ("QUEUE_HELP", QUEUE_HELP_TEXT),
    "status": ("STATUS_HELP", STATUS_HELP_TEXT),
    "plans": ("STATUS_HELP", STATUS_HELP_TEXT),
}

#: The shared name `project-meta --agent`'s help is.
PROJECT_META_AGENT_HELP_NAME = "PROJECT_META_AGENT_HELP"

#: The shared names the project module defines, beside `add_project_meta_args`.
PROJECT_MODULE_HELP_NAMES = {
    "PROJECT_META_HELP": PROJECT_META_HELP_TEXT,
    PROJECT_META_AGENT_HELP_NAME: PROJECT_META_AGENT_HELP_TEXT,
}

def _normalised(text):
    """`text` with every whitespace run collapsed to one space."""
    return " ".join((text or "").split())


def _project_meta_agent_help(stack, root):
    """The help of the `project-meta` sub-parser's own `--agent` action."""
    parser = _subparsers_action(stack, root).choices.get("project-meta")
    if parser is None:
        raise AssertionError(f"{stack}-crucible.py has no project-meta verb")
    for action in parser._actions:
        if "--agent" in action.option_strings:
            return action.help
    raise AssertionError(f"{stack}-crucible.py's project-meta takes no --agent")


def _pinned_texts():
    """shared name -> its one pinned text. A name two verbs share must be
    pinned to one text, or the table itself is wrong."""
    pinned = {PROJECT_META_AGENT_HELP_NAME: PROJECT_META_AGENT_HELP_TEXT}
    for verb, (name, text) in ROOT_LISTING_HELPS.items():
        if pinned.setdefault(name, text) != text:
            raise AssertionError(
                f"`{name}` is pinned to two texts; `{verb}`'s differs")
    return pinned


def _rendered_helps(stack, root):
    """`[(where, shared name, the help this client's parser renders there)]`:
    one entry per verb, so two verbs sharing a name are each read, and one
    for `project-meta --agent`."""
    rendered = [(verb, name, _root_line(stack, verb, root))
                for verb, (name, _text) in ROOT_LISTING_HELPS.items()]
    rendered.append(("project-meta --agent", PROJECT_META_AGENT_HELP_NAME,
                     _project_meta_agent_help(stack, root)))
    return rendered


class EveryClientPrintsTheSharedHelpOfTheMapAndReleaseReadsTest(unittest.TestCase):

    def setUp(self):
        self.clients = client_files()

    def test_every_client_lists_each_read_verb_with_the_pinned_help(self):
        for stack, script in self.clients.items():
            _module, root = _client_and_root_parser(script)
            for verb, (_name, expected) in ROOT_LISTING_HELPS.items():
                with self.subTest(client=stack, verb=verb):
                    self.assertEqual(
                        _normalised(_root_line(stack, verb, root)),
                        _normalised(expected),
                        f"{stack}: `{verb}`'s root-listing help must be, "
                        f"word for word, the text the fleet shares")

    def test_every_clients_project_meta_agent_help_is_the_pinned_text(self):
        for stack, script in self.clients.items():
            _module, root = _client_and_root_parser(script)
            with self.subTest(client=stack):
                rendered = _project_meta_agent_help(stack, root)
                self.assertEqual(
                    _normalised(rendered),
                    _normalised(PROJECT_META_AGENT_HELP_TEXT),
                    f"{stack}: `project-meta --agent`'s help must say a "
                    f"read needs no agent and an unregistered id is "
                    f"refused (409), in the text the fleet shares")

    def test_every_client_renders_each_help_as_the_shared_name_its_axi_carries(self):
        for stack, script in self.clients.items():
            module, root = _client_and_root_parser(script)
            axi = module._axi()
            for where, name, rendered in _rendered_helps(stack, root):
                with self.subTest(client=stack, verb=where, name=name):
                    shared = getattr(axi, name, None)
                    self.assertIsInstance(
                        shared, str,
                        f"{stack}: its `_axi()` carries no shared `{name}`")
                    self.assertEqual(
                        rendered, shared,
                        f"{stack}: the help it renders must be the shared "
                        f"`{name}`, never a literal of its own")

    def test_each_shared_help_is_the_pinned_text(self):
        pinned = _pinned_texts()
        for stack, script in self.clients.items():
            module, _root = _client_and_root_parser(script)
            axi = module._axi()
            for name, expected in pinned.items():
                with self.subTest(client=stack, name=name):
                    self.assertEqual(
                        _normalised(getattr(axi, name, None)),
                        _normalised(expected),
                        f"{stack}: the shared `{name}` must be, word for "
                        f"word, the pinned help the fleet shares")

    def test_the_project_meta_helps_are_defined_by_the_project_module(self):
        for stack, script in self.clients.items():
            module, _root = _client_and_root_parser(script)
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
            _module, root = _client_and_root_parser(script)
            with self.subTest(client=stack):
                lowered = _normalised(
                    _root_line(stack, "project-meta", root)).lower()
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
