"""CR-CRU-131 §S1b -- what a CLIENT TELLS A USER about an abandoned run names
the LIMIT, not a retired environment variable.

CR-CRU-170 §S2 RE-PIN NOTE: this builder (`_run_left_open_warning` /
`_crucible_axi.run_left_open_warning`) used to be the ONLY disclosure a
client gave for a run it opened and could not close by ingest -- CR-CRU-017
§S2's abort route did not exist, so the client posted nothing and this
warning was unconditional. §S1/§S2 of CR-CRU-170 built that route and wire
every such exit to call it first; this warning now rides the envelope ONLY
when that abort attempt itself FAILS (the board refused it, or was
unreachable) -- a successful abort is disclosed by a NEW `run-aborted`
warning instead, pinned in `test_a_client_aborts_a_run_it_cannot_file.py`
and `test_every_opened_run_is_closed_or_disclosed.py`, not here. The builder
and its wording are UNCHANGED by this re-pin (the sentence below still
describes exactly what a reader sees when the abort failed); only the
MODULE DOCSTRINGS/test docstrings below that described it as the client's
UNIVERSAL disclosure are corrected to name the narrower role it keeps.

`_run_left_open_warning` (clients/bun-crucible.py) builds the `{code,
detail}` entry that rides the AXI envelope when a run this client OPENED is
interrupted before it could be closed. Its detail currently ends:

    "... else `abandoned` once the run is older than CRUCIBLE_RUN_ABANDON_MS"

That is not a comment. It is text a user reads, on any project's board, and
after this cycle it names a lever that does not exist: setting
$CRUCIBLE_RUN_ABANDON_MS will not move the deadline by one millisecond. Advice
that cannot be followed is worse than none -- a user pulls the lever, nothing
changes, and nothing says why.

So the detail must name the LIMIT the server actually resolves --
`run_abandon_ms`, in the server's own `crucible.toml` -- and no retired
variable. The client does not resolve that limit and must not pretend to: the
server enforces it, possibly on another machine (CR-CRU-131 Context, the
ownership split). Naming it is all a client can honestly do, and all it needs
to do.

-- Why this file drives the BUILDER and not another signalled run -----------

tests/client/bun/integration/test_cr017_client_lifecycle.py already drives the real SIGINT and
SIGTERM paths end to end against a fake board, and asserts that the envelope's
warning text says the run was left to the server's own `auto-abort` and was
`abandoned` rather than lost. That is the wiring proof, and it exists. What it
does NOT pin is WHICH lever the text sends the reader to, which is exactly what
this cycle changes. This file pins that, on the one production function whose
return value IS that text -- so a second process spawn buys nothing a direct
call does not already give, and the two files together cover the path and its
wording without either repeating the other.

-- Where the SOURCE scan lives ---------------------------------------------

There is exactly ONE scan for a retired name across the shipped tree, and it is
on the bun side (tests/unit/limits-have-no-environment-layer.test.ts), walking
`src/`, `clients/` and `public/` together -- one walker, both stacks, the "no
seventh walker" discipline CR-CRU-128 §S2 established. It is what catches the
module comment above `NO_LIFECYCLE_ENV` in clients/bun-crucible.py. This file asserts BEHAVIOUR: what
a user is told.

Invocation:
    python3 -m pytest tests/client/unit/test_open_run_warning_names_the_limit.py -q
"""

import importlib.util
import itertools
import unittest
from tests.client import client_script

BUN_CLIENT_PATH = client_script("bun-crucible.py")

#: The environment variables CR-CRU-131 RETIRES as limit overrides.
RETIRED_LIMIT_ENV = (
    "CRUCIBLE_DEFAULT_RETENTION",
    "CRUCIBLE_RUN_ABANDON_MS",
    "CRUCIBLE_PROJECT_INACTIVE_MS",
)

#: The SERVER limit that actually decides when an open run is settled
#: `abandoned` -- its own name, as the operator's `crucible.toml` spells it
#: (src/limits.ts `SERVER_LIMIT_NAMES`), not a transliteration of the retired
#: variable.
RUN_ABANDON_LIMIT = "run_abandon_ms"

_COUNTER = itertools.count()


def _load_module_by_path(path, cache_key):
    """The fleet's own loader idiom, as every sibling test in this directory
    uses it (e.g. tests/client/unit/test_client_limits_resolve_from_configuration.py).
    A FRESH module object per call, so no test inherits another's state."""
    spec = importlib.util.spec_from_file_location(cache_key, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class OpenRunWarningTest(unittest.TestCase):
    """The warning a user actually receives when their run was interrupted."""

    RUN_ID = "run-019f6228-63a7-7000-b3d4-000000000131"
    CAUSE = "SIGINT received"

    def setUp(self):
        self.client = _load_module_by_path(
            BUN_CLIENT_PATH, "bun_crucible_open_run_warning_%d" % next(_COUNTER))
        builder = getattr(self.client, "_run_left_open_warning", None)
        if builder is None:
            raise AssertionError(
                "clients/bun-crucible.py exports no `_run_left_open_warning`. It is the "
                "function that builds the {code, detail} a user reads when a run this "
                "client opened could not be closed, and CR-CRU-131 §S1b changes what that "
                "detail must name.")
        self.warning = builder(self.RUN_ID, self.CAUSE)
        self.detail = self.warning.get("detail") or ""

    def test_the_detail_names_the_run_abandon_limit_a_user_can_actually_set(self):
        # Non-vacuity: the detail is real text about THIS run, not an empty
        # string that would satisfy every negative below for free.
        self.assertEqual(self.warning.get("code"), "run-left-open",
                         "the warning must still ride its own code; got %r"
                         % (self.warning,))
        self.assertIn(self.RUN_ID, self.detail,
                      "the detail must name the run that was left open; got %r"
                      % (self.detail,))
        self.assertIn(
            RUN_ABANDON_LIMIT, self.detail,
            "the detail must name the LIMIT that settles the run -- `%s`, which an "
            "operator sets in the server's crucible.toml -- since that is the only "
            "lever left once the environment override is retired; got %r"
            % (RUN_ABANDON_LIMIT, self.detail))

    def test_the_detail_names_no_retired_environment_variable(self):
        offenders = [name for name in RETIRED_LIMIT_ENV if name in self.detail]
        self.assertEqual(
            offenders, [],
            "the detail sends the user to %r, which this cycle retires: setting it "
            "moves no deadline, so the advice cannot be followed and the user has no "
            "way to learn that. Name the limit instead; got %r"
            % (offenders, self.detail))

if __name__ == "__main__":
    unittest.main()
