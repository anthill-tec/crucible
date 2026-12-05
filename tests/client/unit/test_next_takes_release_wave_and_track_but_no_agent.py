"""`next` takes its lane as `--release`, `--wave` and `--track`, carried
verbatim, and refuses an `--agent`: it is a read, so it claims nothing.

The parser is the REAL `next` subparser the shared registrar
(`add_next_verb` in `clients/_crucible_axi.py`) builds for every client,
parsed in process; nothing is spawned and nothing reaches a board.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.unit.test_next_takes_release_wave_and_track_but_no_agent
"""

import argparse
import contextlib
import importlib.util
import io
import unittest

from tests.client import client_script

AXI_MODULE_PATH = client_script("_crucible_axi.py")


def _load(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


AXI = _load(AXI_MODULE_PATH, "next_lane_flags_axi_under_test")


def _parse_next(argv):
    """`(namespace, argparse-error)` for `next <argv>`. argparse exits the
    process on an unknown flag, so the error is CAPTURED and returned: a
    missing flag must read as `unrecognized arguments`, not as a test that
    died before it could assert."""
    parser = argparse.ArgumentParser(prog="crucible")
    sub = parser.add_subparsers(dest="cmd")
    AXI.add_next_verb(sub, lambda *a, **kw: 0)
    err = io.StringIO()
    with contextlib.redirect_stderr(err):
        try:
            return parser.parse_args(["next"] + list(argv)), None
        except SystemExit:
            return None, err.getvalue().strip()


class NextFlagSurfaceTest(unittest.TestCase):
    """`next` takes `--release` and `--wave` alongside `--track`, all three
    declared by the ONE shared registrar, and the verb still writes nothing."""

    def test_next_accepts_release_wave_and_track_and_carries_them_verbatim(self):
        args, error = _parse_next(["--release", "0.2.0", "--wave", "6",
                                   "--track", "2"])
        self.assertIsNone(
            error,
            f"`next` must declare --release, --wave and --track; argparse "
            f"refused the call instead: {error}")
        self.assertEqual(args.release, "0.2.0")
        self.assertEqual(args.wave, "6")
        self.assertEqual(args.track, "2")

    def test_next_refuses_an_agent_flag(self):
        """The verb is an oracle: it performs no write and claims nothing, so
        an identity is refused by argparse itself."""
        args, error = _parse_next(["--agent", "someone"])
        self.assertIsNone(args)
        self.assertIn("--agent", error or "")


if __name__ == "__main__":
    unittest.main()
