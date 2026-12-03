"""The helpers of `test_every_clients_help_says_regression_coverage_is_opt_in.py` that other modules import,
moved out of that test module so no module imports a test module for a
helper (CR-CRU-262). Holds no `TestCase` and no test.
"""

import argparse
import contextlib
import importlib.util
import io
import sys
from pathlib import Path
from unittest import mock

from tests.client import TEST_INSTALL_CLIENTS


CLIENTS_DIR = TEST_INSTALL_CLIENTS


def _load_module(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


#: absolute script path -> (module, root parser), one load per script.
_CLIENTS = {}

_PARSERS = {}


def _client_and_root_parser(script):
    """(module, ROOT argparse parser) of the client script at `script`, the
    parser captured at the moment it parses.

    Mirrors `_root_parser` in `test_client_tier_verb_contract`: `main()` builds
    the parser inline, so `parse_args` is spied on, the bound `self` kept, and
    `SystemExit` raised before any verb is dispatched. Each script is loaded
    once, under a module name of its own, and cached by its absolute path."""
    script = Path(script)
    key = script.absolute()
    if key in _CLIENTS:
        return _CLIENTS[key]
    stem = script.stem.replace("-", "_")
    module = _load_module(script, f"{stem}_under_test_root_parser_{len(_CLIENTS)}")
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
    _CLIENTS[key] = (module, root)
    return _CLIENTS[key]


def _root_parser(client):
    """The ROOT argparse parser of `client`'s script in the test install —
    `_client_and_root_parser`'s capture, cached by stack name."""
    if client in _PARSERS:
        return _PARSERS[client]
    _module, root = _client_and_root_parser(CLIENTS_DIR / f"{client}-crucible.py")
    _PARSERS[client] = root
    return root


def _subparsers_action(client, root=None):
    """The sub-parsers action of `root` — `client`'s own root parser when
    none is given; `client` names the client in a failure."""
    if root is None:
        root = _root_parser(client)
    for action in root._actions:
        if isinstance(action, argparse._SubParsersAction):
            return action
    raise AssertionError(f"{client}-crucible.py's root parser carries no verbs")


def _root_line(client, verb, root=None):
    """The verb's one-line summary in the ROOT `--help` listing — the `help=`
    given to `add_parser`, held on the sub-parsers action's pseudo-action.
    `root` is `client`'s own root parser when none is given."""
    for pseudo in _subparsers_action(client, root)._choices_actions:
        if pseudo.dest == verb:
            return pseudo.help or ""
    raise AssertionError(f"{client}-crucible.py lists no {verb!r} in its root help")


def _plain(text):
    """Lower-cased, backticks dropped, whitespace runs collapsed — a phrase is
    found whether or not it was typeset or wrapped."""
    return " ".join((text or "").replace("`", "").lower().split())
