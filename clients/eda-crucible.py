#!/usr/bin/env python3
# /// script
# requires-python = ">=3.14"
# dependencies = []
# ///
"""EDA Crucible CLI — single entry point for orchestrator + eda-{red,green,fix,
verify} agent lifecycle ops AND for an electronics project's pytest gates,
each declared in the project's own `crucible.toml` and run in the project's
own interpreter.

This script is tool-specific (pytest over an EDA project's gates), not
project-specific — the project path is parameterizable.

Subcommands:
  register, unregister  Agent lifecycle.
  test                  --tests <path or node id> …: one pytest run with no
                        tier. Without --tests it is refused, naming the tier
                        verbs.
  unit, module, integration, e2e, bdd
                        The tier verbs. A tier is declared by its eda
                        entries: `[targets."<tier>"]` or
                        `[targets."<tier>/<label>"]` with framework =
                        "eda-pytest". A tier with no entry is refused.
  regression            Every eda entry (`e2e` included): the eda-pytest
                        entries' paths as one run, each eda-gate entry's
                        script, perfboard board and ngspice deck as its
                        own; refused when the project declares no eda
                        entry.
  pre-merge-gate        The gate: its check stage first when the project
                        maps `netlist = "skidl"` (the ERC over every
                        `[eda.skidl] scripts` script; a failure stops the
                        gate there, --skip-check bypasses it), then its drc
                        stage when it maps `drc = "kicad"` (kicad-cli over
                        every `[eda.kicad]` file; a failure stops the gate
                        there, --skip-drc bypasses it), then, through the
                        shared composition, one suite per eda entry. A
                        project that declares no eda entry gates on its
                        stages alone; one left with no stage and no entry
                        is refused.
  auto-ingest           Ingest only: an already-produced reports dir's JUnit
                        is sent to the board, framework eda-pytest.
  check                 Every `[eda.skidl] scripts` SKiDL script run in its own
                        directory, headless; a script fails on a non-zero
                        exit, an ERC summary stating errors, or no ERC
                        summary at all. With --agent each failing script is
                        filed as a `skidl` compile run.
  plan / cycle / status verbs, the roadmap verbs and `next`: the fleet's
                        shared implementations, one thin delegator each.

What a run verb does:
  It resolves the project dir, its key, its declaration and its interpreter,
  and probes that the interpreter imports pytest. A tier verb then runs each
  of its entries (or the one --entry names) as its own run, in key order;
  `regression` runs every eda-pytest entry's paths once, as one run keyed
  `regression`, and each eda-gate entry's script as a run of its own; `test`
  runs its --tests. Each run is opened on the board before pytest starts, headless
  and EDA_PYTEST_COLUMNS wide, and is filed by how pytest exited: its JUnit
  report, a compile record when pytest failed as a runner or wrote no
  report, or aborted when it ran nothing. A signal while pytest runs aborts
  the open run; a signal while the run is being filed lets the filing
  finish, so the run is filed. Either way a tier verb, `test` and
  `regression` run nothing more, and the exit is 128+signal; in the gate
  the signalled suite counts as failed and the gate goes on to its next
  suite. One envelope states every run: its `verdict` (fail,
  skip or pass), `entries[]` for a tier verb, `events[]`, and the skipped
  tests (`skipped[]`, at most SKIPPED_LIST_LIMIT, `skippedNotListed`). A
  `unit` run whose wall clock is at or over twice its child CPU carries the
  fleet's wall-vs-CPU warning. The gate runs each eda entry as its own
  suite, exactly as that entry's tier verb runs it, and states every suite
  in one envelope; `e2e` is listed and excluded, and `--hermetic` carries to
  every suite and to the check stage's ERC scripts. A signal while an ERC
  script runs takes the script down with the client, and the exit is
  128+signal.

The project dir, in this order:
  --project-dir > $EDA_CRUCIBLE_PROJECT_DIR > the git repo of the working
  directory > the working directory. For a project whose eda work lives in a
  sub-directory (`hardware/`), that sub-directory is named explicitly.

The key:
  CRUCIBLE_PROJECT_KEY from <project-dir>/.env only, never a parent's.

The interpreter, in this order:
  --python > $EDA_CRUCIBLE_PYTHON > crucible.toml `[eda] python` (relative to
  the project dir). With none, a verb that runs an entry spawning one is
  refused, naming the three: no interpreter is ever substituted, neither
  the project's .venv nor the client's own. A run whose entries are all
  ngspice decks needs none.
  A deck runs the `ngspice` found on the PATH every eda child gets, looked
  for once, before any run opens, only when a deck is among the entries;
  with none there the verb is refused naming it, and nothing is posted. A
  deck run reads the board's health, as a gate script's does, but probes
  no `crucible_gate`. When the interpreter sits in a venv (the parent of its
  unresolved directory holds pyvenv.cfg), every eda child runs with that
  directory first on PATH; an interpreter in no venv leaves PATH as it is,
  and --hermetic keeps it. When
  an "eda-pytest" entry runs, the chosen interpreter must import pytest,
  probed headless (QT_QPA_PLATFORM=offscreen, no DISPLAY, no
  WAYLAND_DISPLAY); when an "eda-gate" entry runs, it must import
  `crucible_gate` stating the client's GATE_API_VERSION, probed the same way,
  and when an "eda-perfboard" entry runs it must also import
  `crucible_gate.perfboard` reading the client's result format
  (crucible-perfboard-result/2, compared by equality), else every
  perfboard board is refused before any POST, naming the format it reads
  (or that it states none, or that its answer could not be read), with the
  install help's pip and uv lines.
  A board's declared netlist is compared with its .perf document's nets
  and parts: a part the netlist names that the document lacks or leaves
  unplaced, or holds at another value (compared as plain strings), fails
  `lvs-matches-schematic` naming it; a part the netlist does not name is a
  passing step.

The declaration (<project-dir>/crucible.toml):
  An eda entry is a `[targets."<key>"]` table whose framework is
  "eda-pytest"; its key is `<tier>` or `<tier>/<label>` (tier one of unit,
  module, integration, e2e, bdd; label non-empty), and its `paths` is a
  non-empty list of paths relative to the project dir, each optionally
  followed by `::<node id>`, whose file or directory exists; it refuses
  `script` and `stream`. An entry whose framework is "eda-gate" has the
  same key; its `script` names an existing .py file, relative to the project
  dir or absolute, and its `stream` is { codec = "crucible-events", path =
  "env:CRUCIBLE_STREAM" }; it refuses `paths`, `junit`, `console` and
  `coverage`. Each `[[eda.perfboard.boards]]` board (named by
  `layout = "perfboard"`) is one "eda-perfboard" entry keyed
  `module/layout/<document stem>`; its `document` names an existing .perf
  file and its `results` a directory that may not exist yet, each relative
  to the project dir or absolute, its optional `height_limit_mm` is a
  number above 0, and its optional `netlist` names an existing .net file it
  was imported from; it refuses any other key, and an "eda-pytest" or
  "eda-gate" entry refuses its four fields. Two boards whose documents
  share a file name, or a board whose key is a `[targets]` key, are
  refused naming both. A `[targets]` entry of framework "eda-perfboard" is
  retired, refused naming `[[eda.perfboard.boards]]` and
  `layout = "perfboard"`. A tier verb runs an "eda-perfboard" entry as `<interpreter> -m crucible_gate.perfboard ingest
  --document <document> --results <results> [--height-limit-mm N]
  [--netlist <netlist>]` in the project dir, headless, its stream relayed as a gate script's is (framework
  "eda-perfboard"); `regression` files it as a run of its own under
  `regression`, and `pre-merge-gate` runs it as a suite of its own under its
  tier, no pytest probed for it. A tier
  verb runs a gate entry's script as `<interpreter>
  <script>` in the script's own directory, headless, with CRUCIBLE_STREAM
  naming a fresh stream file it relays to the run it opened (framework
  "eda-gate"); a board that decodes no `crucible-events` stream is refused
  before the run opens. `regression` and `pre-merge-gate` run a gate
  entry's script the same way. Any other field is ignored. An entry naming another stack's framework, or no framework
  (rust's), is skipped; a framework no stack reserves is refused. An absent
  file declares nothing; one that does not parse is refused.

  `[eda.traits]` maps a capability to its tool, from the vocabulary
  `netlist (skidl), layout (perfboard), drc (kicad), sim (ngspice)`; an
  unknown capability or tool is refused naming it. `layout = "perfboard"`
  names `[[eda.perfboard.boards]]`, at least one board: the trait without a
  board, or a board without the trait, is refused naming the other.
  `sim = "ngspice"` names `[[eda.ngspice.decks]]` the same way, at least one
  deck; each deck names an existing `.cir` file in `deck` and, in its
  optional `meas`, each measurement's bounds (`min` and/or `max`, finite,
  `min` at most `max`), and is one `integration/sim/<deck stem>` entry of
  framework `eda-ngspice`.
  `netlist = "skidl"` names `[eda.skidl] scripts`, a non-empty list of
  existing .py files, relative to the project dir or absolute: the trait
  without the table, or the table without the trait, is refused naming the
  other. `[eda]` accepts `python`, `traits`, `skidl`, `perfboard`, `kicad`
  and `ngspice`, `[eda.skidl]` accepts `scripts`, `netlists` and `env`,
  `[eda.kicad]` accepts `pcb`, `sch` and `env`, `[eda.perfboard]` accepts
  `boards`, `[eda.ngspice]` accepts `decks` and `env`, and a deck accepts
  `deck` and `meas`; any other key is refused. The retired `[eda] erc` is
  refused naming its new home.
  A tool table's `env` maps names to literal string values, set over the
  client's child environment on that tool's runs only (the ERC scripts for
  `[eda.skidl]`, kicad-cli for `[eda.kicad]`, ngspice for
  `[eda.ngspice]`), before the hermetic wrap,
  which keeps the caller's environment and so keeps them; a declared value
  wins over the caller's. A protected name (PATH, HOME, XDG_*, …) is
  refused.

Project + Crucible endpoint:
  Posts to the first `[client] url` declared by the project's crucible.toml,
  then the install's (with neither declaring one, a verb that must reach the
  board refuses). The client parses no test report.

Examples:
  eda-crucible.py register --agent <agentId> --role RED --cycle <cycleId>
  eda-crucible.py unit --agent <agentId> --project-dir hardware
  eda-crucible.py test --agent <agentId> --tests tests/unit/check_board.py
"""

# pi-lens-ignore: I001 — pi-lens lints with its own ruff configuration, which sets no target version, so ruff files `tomllib` as third-party whatever the declared floor
import collections  # noqa: I001
import contextlib
import glob
import hashlib
import importlib.util
import json
import math
import os
import re
import shutil
import signal
import subprocess
import sys
import tomllib

# The STACK this client's runs belong to — the name its sibling clients address
# it by (`eda-crucible.py`).
_STACK = "eda"
# The framework an eda entry declares, and every run this client files names.
EDA_FRAMEWORK = "eda-pytest"
# The framework an eda entry declares to run one gate script of its own.
EDA_GATE_FRAMEWORK = "eda-gate"
# The framework an eda entry declares to gate one Perfboard Studio layout
# from its committed results.
EDA_PERFBOARD_FRAMEWORK = "eda-perfboard"
#: The framework of each `[[eda.ngspice.decks]]` deck's entry.
EDA_NGSPICE_FRAMEWORK = "eda-ngspice"
# The frameworks whose run is one child reporting through a
# `crucible-events` stream: a gate script, or a perfboard ingest.
_STREAMED_FRAMEWORKS = (EDA_GATE_FRAMEWORK, EDA_PERFBOARD_FRAMEWORK)
# The fields only one eda framework accepts: the others refuse them.
_PYTEST_ONLY_FIELDS = ("paths",)
_GATE_ONLY_FIELDS = ("script", "stream")
_PERFBOARD_ONLY_FIELDS = ("document", "results", "height_limit_mm",
                          "netlist")
# The report-file fields an `eda-gate` or `eda-perfboard` entry refuses: a
# gate script reports through its declared stream, and a layout through its
# committed results, never a report file.
_REPORT_FILE_FIELDS = ("junit", "console", "coverage")
# The fields an `eda-gate` entry refuses beside its own.
_GATE_REFUSED_FIELDS = (*_PYTEST_ONLY_FIELDS, *_PERFBOARD_ONLY_FIELDS,
                        *_REPORT_FILE_FIELDS)
# The suffix of the document an `eda-perfboard` entry names.
_PERFBOARD_DOCUMENT_SUFFIX = ".perf"
# The stream an `eda-gate` entry declares, field by field.
_GATE_STREAM = {"codec": "crucible-events", "path": "env:CRUCIBLE_STREAM"}
# The suffix of the script an `eda-gate` entry names.
_GATE_SCRIPT_SUFFIX = ".py"
#: The `crucible_gate` call surface this client speaks: an interpreter whose
#: `crucible_gate` states another `API_VERSION` is refused.
GATE_API_VERSION = 1
# The codec and the environment variable a gate script's stream is declared
# with, read off the declared stream, and the file the stream is written to
# in the run's reports dir.
_GATE_STREAM_CODEC = _GATE_STREAM["codec"]
_GATE_STREAM_VAR = _GATE_STREAM["path"].split(":", 1)[1]
_GATE_STREAM_FILE = "crucible-events.ndjson"
# The probe of the interpreter's `crucible_gate`, and how long it may take.
_GATE_PROBE = ("import crucible_gate; "
               "print(crucible_gate.API_VERSION, crucible_gate.__version__)")
_GATE_PROBE_TIMEOUT_S = 30
# The module a perfboard entry's ingest runs as, and the distributions whose
# installed versions a perfboard run's envelope states as `tools`, keyed as
# it states them.
_PERFBOARD_MODULE = "crucible_gate.perfboard"
_PERFBOARD_TOOLS = (("perfboardStudio", "perfboard-studio"), ("skidl", "skidl"))
# Its probe: one JSON line, `[the module's RESULT_FORMAT, each of
# `_PERFBOARD_TOOLS`' installed versions (null when it is absent)]`.
_PERFBOARD_PROBE = (
    f"import {_PERFBOARD_MODULE}, importlib.metadata as m, json\n"
    "def v(name):\n"
    "    try:\n"
    "        return m.version(name)\n"
    "    except m.PackageNotFoundError:\n"
    "        return None\n"
    f"print(json.dumps([getattr({_PERFBOARD_MODULE}, 'RESULT_FORMAT', ''), "
    f"*(v(name) for name in {tuple(d for _, d in _PERFBOARD_TOOLS)!r})]))")
# The result format a `crucible_gate.perfboard` must read for any perfboard
# board, compared by equality: the one whose records state the netlist
# captured.
_PERFBOARD_RESULT_FORMAT = "crucible-perfboard-result/2"
# Where the install keeps the `crucible_gate` wheel: the path its manifest
# lists under `gate_helper`, else the one wheel in its `wheels/`.
_INSTALL_MANIFEST = "crucible-clients.json"
_GATE_HELPER_KEY = "gate_helper"
_GATE_WHEELS_DIR = "wheels"
_GATE_WHEEL_GLOB = "crucible_gate-*.whl"
# How long the relay's `finish` may take once a gate script exited, and once
# a signal interrupted it.
_STREAM_FINISH_SECONDS = 60.0
_INTERRUPTED_FINISH_SECONDS = 5.0
# The board codec that decodes a pytest JUnit report.
JUNIT_CODEC = "junit"
# The client's own steering variables: its project dir and its interpreter.
_PROJECT_DIR_VAR = "EDA_CRUCIBLE_PROJECT_DIR"
_PYTHON_VAR = "EDA_CRUCIBLE_PYTHON"
# The table and field a project declares its interpreter in.
_EDA_TABLE = "eda"
_PYTHON_FIELD = "python"
# The capability map's sub-table, the SKiDL tool table and its one field,
# and the Perfboard Studio tool table and its array of boards.
_TRAITS_TABLE = "traits"
_SKIDL_TABLE = "skidl"
_SCRIPTS_FIELD = "scripts"
# The SKiDL table's optional list of the netlists its scripts write, and the
# suffix each bears.
_NETLISTS_FIELD = "netlists"
_NETLIST_SUFFIX = ".net"
_PERFBOARD_TABLE = "perfboard"
_BOARDS_FIELD = "boards"
# The capability that maps the netlist to its tool, and SKiDL, its one tool;
# the capability that maps the layout to its tool, and Perfboard Studio.
_NETLIST_CAPABILITY = "netlist"
_SKIDL_TOOL = "skidl"
_LAYOUT_CAPABILITY = "layout"
_PERFBOARD_TOOL = "perfboard"
# The capability that maps the design rules check to its tool, KiCad; its
# tool table and that table's two lists, each with the suffix its files bear
# and the kicad-cli command that checks them.
_DRC_CAPABILITY = "drc"
_KICAD_TOOL = "kicad"
_KICAD_TABLE = "kicad"
_PCB_FIELD = "pcb"
_SCH_FIELD = "sch"
# The capability that maps the simulation to its tool, ngspice; its tool
# table, that table's array of decks, each deck's two fields, the suffix a
# deck bears, and the two sides of a measurement's bounds.
_SIM_CAPABILITY = "sim"
_NGSPICE_TOOL = "ngspice"
_NGSPICE_TABLE = "ngspice"
_DECKS_FIELD = "decks"
_DECK_FIELD = "deck"
_MEAS_FIELD = "meas"
_DECK_SUFFIX = ".cir"
_BOUND_KEYS = ("min", "max")
# A measurement name ngspice can print: no whitespace and no `=`; `runs`, in
# any case, is the deck's own case and never a measurement.
_MEAS_NAME = re.compile(r"[^\s=]+")
_RESERVED_MEAS_NAMES = ("runs",)
# The field a tool table declares its tool's environment in: a table of
# names to string values, each name matching `_ENV_NAME`, none protected.
_ENV_FIELD = "env"
_ENV_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
#: The names a tool table's `env` never sets, each exact or, ending in `*`,
#: a prefix: each would behave differently with and without `--hermetic`
#: (the hermetic wrap sets or removes it) or would break the client.
PROTECTED_ENV_NAMES = ("PATH", "HOME", "DOCKER_HOST", "XDG_*", "LD_*",
                       "PYTHON*", "CRUCIBLE_*", "HERMETIC_*",
                       "EDA_CRUCIBLE_*", "QT_QPA_PLATFORM", "DISPLAY",
                       "WAYLAND_DISPLAY", "SANDESH_PROJECT",
                       "SANDESH_ADDRESS", "WORKFLOW_ORCHESTRATOR",
                       "PROJECT_TOKEN", "PROJECT_STACKS",
                       "KNOWLEDGE_CATEGORY")
# The gate's stages, in the order they run: each one's name in the gate's
# `stage`, the flag that skips it, and how a refusal names it.
_CHECK_STAGE = "check"
_DRC_STAGE = "drc"
_SKIP_CHECK_FLAG = "--skip-check"
_SKIP_DRC_FLAG = "--skip-drc"
_GATE_STAGES = {
    _CHECK_STAGE: (_SKIP_CHECK_FLAG,
                   f"the ERC check over [{_EDA_TABLE}.{_SKIDL_TABLE}] "
                   f"{_SCRIPTS_FIELD}"),
    _DRC_STAGE: (_SKIP_DRC_FLAG,
                 f"the drc over [{_EDA_TABLE}.{_KICAD_TABLE}] "
                 f"{_PCB_FIELD} and {_SCH_FIELD}"),
}
#: Each `[eda.kicad]` list, in the order `drc` runs them: its field, the
#: suffix its files bear, the kicad-cli command that checks one, and the
#: suffix of the report that check writes.
KICAD_LISTS = ((_PCB_FIELD, ".kicad_pcb", ("pcb", "drc"), ".drc.json"),
               (_SCH_FIELD, ".kicad_sch", ("sch", "erc"), ".erc.json"))
#: The capability map's vocabulary: each capability this client honours and
#: the tools it lists for it, in the order a refusal names them.
CAPABILITIES = {_NETLIST_CAPABILITY: (_SKIDL_TOOL,),
                _LAYOUT_CAPABILITY: (_PERFBOARD_TOOL,),
                _DRC_CAPABILITY: (_KICAD_TOOL,),
                _SIM_CAPABILITY: (_NGSPICE_TOOL,)}
# The keys `[eda]`, `[eda.skidl]`, `[eda.perfboard]`, `[eda.kicad]`,
# `[eda.ngspice]`, each board and each deck accept; each refuses any other.
_EDA_KEYS = (_PYTHON_FIELD, _TRAITS_TABLE, _SKIDL_TABLE, _PERFBOARD_TABLE,
             _KICAD_TABLE, _NGSPICE_TABLE)
_SKIDL_KEYS = (_SCRIPTS_FIELD, _NETLISTS_FIELD, _ENV_FIELD)
_PERFBOARD_KEYS = (_BOARDS_FIELD,)
# `[eda.kicad]`'s file lists, at least one a non-empty list; `env` names no
# file.
_KICAD_FILE_KEYS = (_PCB_FIELD, _SCH_FIELD)
_KICAD_KEYS = (*_KICAD_FILE_KEYS, _ENV_FIELD)
_BOARD_KEYS = _PERFBOARD_ONLY_FIELDS
_NGSPICE_KEYS = (_DECKS_FIELD, _ENV_FIELD)
_DECK_KEYS = (_DECK_FIELD, _MEAS_FIELD)
#: The tool table each capability -> tool pair names, the field it requires,
#: and the keys it accepts.
_NAMED_TABLES = {
    (_NETLIST_CAPABILITY, _SKIDL_TOOL): (_SKIDL_TABLE, _SCRIPTS_FIELD,
                                         _SKIDL_KEYS),
    (_LAYOUT_CAPABILITY, _PERFBOARD_TOOL): (_PERFBOARD_TABLE, _BOARDS_FIELD,
                                            _PERFBOARD_KEYS),
    (_DRC_CAPABILITY, _KICAD_TOOL): (_KICAD_TABLE, None, _KICAD_KEYS),
    (_SIM_CAPABILITY, _NGSPICE_TOOL): (_NGSPICE_TABLE, _DECKS_FIELD,
                                       _NGSPICE_KEYS),
}
# How crucible.toml writes one board, and the tier and label prefix of the
# entry each board runs as (`module/layout/<document stem>`).
_BOARDS_ARRAY = f"[[{_EDA_TABLE}.{_PERFBOARD_TABLE}.{_BOARDS_FIELD}]]"
_BOARD_TIER = "module"
_BOARD_LABEL_PREFIX = "layout/"
# How crucible.toml writes one deck, and the tier and label prefix of the
# entry each deck runs as (`integration/sim/<deck stem>`).
_DECKS_ARRAY = f"[[{_EDA_TABLE}.{_NGSPICE_TABLE}.{_DECKS_FIELD}]]"
_DECK_TIER = "integration"
_DECK_LABEL_PREFIX = "sim/"
#: Each tool table that is an array of tables: how crucible.toml writes one
#: element, and what one element is called.
_ARRAY_TABLES = {_PERFBOARD_TABLE: (_BOARDS_ARRAY, "board"),
                 _NGSPICE_TABLE: (_DECKS_ARRAY, "deck")}
# `[eda]` fields this client no longer reads, each with its new home: the
# tool table and field, and the trait that names that table.
_RETIRED_FIELDS = {"erc": (_SKIDL_TABLE, _SCRIPTS_FIELD,
                           (_NETLIST_CAPABILITY, _SKIDL_TOOL))}
# The compile format a failing ERC script is filed in.
_SKIDL_FORMAT = "skidl"
# SKiDL's ERC summary on stderr: a count line per kind, or the one line it
# writes when ERC found neither. The netlist's own `INFO:` summary carries
# no `ERC ` prefix and is never read.
_ERC_COUNT_LINE = re.compile(
    r"^ERC INFO: (?P<count>\d+) (?P<kind>error|warning)s? found while "
    r"running ERC\.\s*$", re.MULTILINE)
_ERC_CLEAN_LINE = re.compile(
    r"^ERC INFO: No errors or warnings found while running ERC\.\s*$",
    re.MULTILINE)
# The file a venv's root holds: an interpreter whose directory's parent holds
# it sits in a venv, and that directory comes first on every child's PATH.
_VENV_MARKER = "pyvenv.cfg"
# What separates an entry path from the pytest node id it names.
_NODE_ID_SEPARATOR = "::"
# The environment every child that runs project code gets: no display, and
# Qt told to draw offscreen, so no tool a gate drives can open a window.
_HEADLESS_SET = {"QT_QPA_PLATFORM": "offscreen"}
_HEADLESS_UNSET = ("DISPLAY", "WAYLAND_DISPLAY")

#: The terminal width every pytest child is told it has, so no `-v` line (a
#: skip's reason above all) is cut to fit the terminal the client was given.
EDA_PYTEST_COLUMNS = 4096

#: The most skipped tests an envelope lists; the rest are counted in
#: `skippedNotListed`.
SKIPPED_LIST_LIMIT = 20

# A run's verdict: it failed, every test it ran was skipped, or it passed.
VERDICT_FAIL = "fail"
VERDICT_SKIP = "skip"
VERDICT_GREEN = "pass"

# The warning a run whose every test was skipped carries.
_TIER_SKIPPED_CODE = "tier-skipped"

# pytest's `-v` line for one skipped test: `<node id> SKIPPED (<reason>)`,
# then the progress marker. The node id is read as the shared verdict line
# reads it (a path, `::`, then anything, spaces included) and ends at its
# first ` SKIPPED` the rest of the line fits; the reason is everything up to
# the line's last closing parenthesis before the marker.
_PYTEST_SKIPPED_LINE = re.compile(
    r"^(?P<test>\S+::\S.*?) SKIPPED(?: \((?P<reason>.*)\))?"
    r"(?:\s+\[\s*\d+%\])?\s*$")


def _resolve_project_dir(arg_value):
    """Resolution order: --project-dir > $EDA_CRUCIBLE_PROJECT_DIR > git repo
    of CWD > CWD.

    No project is hardcoded. The `.env` holding CRUCIBLE_PROJECT_KEY must live
    at the resolved root. The root is BOUND into the shared module here, on
    the client's own boot path, so the project's `crucible.toml` beside that
    `.env` is the one its limits and board are read from."""
    if arg_value:
        root = arg_value
    elif (env_value := os.environ.get(_PROJECT_DIR_VAR)):
        root = env_value
    else:
        r = subprocess.run(["git", "rev-parse", "--show-toplevel"],
                           capture_output=True, text=True, check=False)
        root = (r.stdout.strip() if r.returncode == 0 and r.stdout.strip()
                else os.getcwd())
    root = os.path.abspath(root)
    _axi().bind_project_dir(root)
    return root


def _read_env(project_dir):
    """Parse <project-dir>/.env into a dict (ignores blanks/comments). Empty if absent."""
    env = {}
    path = os.path.join(project_dir, ".env")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    env[k.strip()] = v.strip()
    return env


def _project_key(project_dir):
    key = _read_env(project_dir).get("CRUCIBLE_PROJECT_KEY", "").strip()
    if not key:  # an empty or whitespace-only key is a missing one
        sys.exit(f"[crucible] ERROR: CRUCIBLE_PROJECT_KEY not found in {project_dir}/.env")
    return key


def _base_url():
    """The board this client posts to, read at the point of use from the
    fleet's one resolver (`resolve_base_url` in `_crucible_board.py`), which
    refuses when no file declares a board."""
    return _axi().resolve_base_url()


def _request(method, path, payload=None, timeout=None):
    """JSON request to Crucible through the fleet's one transport,
    `_crucible_axi.http_request`. Returns parsed JSON, or {ok:False,error}."""
    return _axi().http_request(_base_url(), method, path, payload, timeout)


def _post(path, payload, timeout=None):
    return _request("POST", path, payload, timeout=timeout)


def _get(path, timeout=None):
    # The read path is bounded by the `read_timeout_seconds` setting, read at
    # each call, so an unreachable board can't hang a session-start hook; an
    # explicit `timeout` wins.
    if timeout is None:
        timeout = _axi().SETTINGS.read_timeout_seconds
    return _request("GET", path, timeout=timeout)


def _patch(path, payload):
    return _request("PATCH", path, payload)


# ── the shared TOON-AXI envelope module (loaded by file path) ───────────────

_AXI_MOD = None


def _axi():
    """Lazily load the shared clients/_crucible_axi.py envelope module by path."""
    global _AXI_MOD
    if _AXI_MOD is None:
        axi_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "_crucible_axi.py")
        spec = importlib.util.spec_from_file_location(f"{__name__}_axi_shared", axi_path)
        if spec is None or spec.loader is None:
            raise RuntimeError(f"could not load shared AXI module at {axi_path}")
        _AXI_MOD = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(_AXI_MOD)
    return _AXI_MOD


_AXI_UNSET = _axi().AXI_UNSET
# The frameworks other stacks reserve in the same `[targets.*]` table: an
# entry naming one is another stack's, skipped rather than refused.
_OTHER_STACKS_FRAMEWORKS = _axi().other_stacks_frameworks("eda")


def _axi_context(project_dir, agent_id=None, cr=None, cycle_id=_AXI_UNSET):
    """The envelope context, the project key resolved from `.env` and the rest
    delegated to the shared `axi_context`, so it is byte-identical across
    clients."""
    return _axi().axi_context(
        _project_key(project_dir), agent_id=agent_id, cr=cr, cycle_id=cycle_id)


def _emit_axi(verb, ok, result_fields, context, warnings, legacy_line=None):
    """Write the TOON-AXI envelope (delegates to the shared module)."""
    return _axi().emit_axi(verb, ok, result_fields, context, warnings, legacy_line)


def _ops():
    """This client's own callables, handed to the shared verb implementations.
    Built FRESH per call from the module globals so a test that patches
    `_post`/`_emit_axi`/`_agent_id` is observed."""
    return _axi().ClientOps(
        get=_get, post=_post, patch=_patch,
        emit=_emit_axi, context=_axi_context, agent_id=_agent_id,
        project_key=_project_key, plans_path=_plans_path,
        open_plans=_open_plans, resolve_plan=_resolve_plan_or_emit,
        post_gate=_post_gate, post_milestone=_post_milestone,
        base_url=_base_url)


def _open_gate_identity(project_dir, agent_id, cycle_id, message):
    """Open a gated run's identity and learn whether the run CREATED it.
    Delegates to the shared implementation."""
    return _axi().open_gate_identity(project_dir, agent_id, cycle_id, message,
                                     _ops())


def _close_gate_identity(project_dir, identity):
    """The closing half of the gated-run bracket. Delegates to the shared
    implementation."""
    return _axi().close_gate_identity(project_dir, identity, _ops())


def _plans_path(project_dir):
    """This project's plans-collection URL (the shared template)."""
    return _axi().plans_path(_project_key(project_dir))


def _open_plans(project_dir):
    """This project's open plans, through the shared reader."""
    return _axi().open_plans(_get, _plans_path(project_dir))


def _resolve_plan_or_emit(verb, project_dir, cr, result_fields, open_only):
    """Resolve exactly ONE target plan for a write verb, or emit the ok:false
    envelope and return `(None, 1)` — a thin delegator to the shared
    `resolve_plan_or_emit`."""
    return _axi().resolve_plan_or_emit(
        verb, cr, result_fields, open_only,
        _get, _plans_path(project_dir), _emit_axi,
        lambda: _axi_context(project_dir, cr=cr))


def _agent_id(args):
    """The agentId for a fleet event: DECLARED (`--agent`) or the verb FAILS,
    through the shared resolver (`require_agent_id`), which raises the typed
    hard stop `main` turns into the ok:false envelope."""
    return _axi().require_agent_id(args)


def _post_gate(project_dir, agent_id, gate, context=None, release=None):
    """POST a gate event through the shared builder."""
    return _axi().post_gate(_project_key(project_dir), agent_id, gate, _post,
                            context, release)


def _post_milestone(project_dir, agent_id, mtype, label=None, commit=None,
                    context=None, released_at=None, crs=None, packages=None,
                    repair_provenance=False):
    """POST a workflow milestone through the shared builder."""
    return _axi().post_milestone(_project_key(project_dir), agent_id, mtype,
                                 _post, label=label, commit=commit,
                                 context=context, released_at=released_at,
                                 crs=crs, packages=packages,
                                 repair_provenance=repair_provenance)


# ── the declaration: the project's eda entries and its interpreter ──────────

#: One declared eda entry: its `[targets.*]` key, the key's tier and label
#: (None for a bare `<tier>` key), its `paths` as declared (empty for a gate
#: entry), its framework, its gate `script` resolved against the project
#: dir (None for a pytest entry), its `PerfboardLayout` (None but for a
#: perfboard entry), and its `NgspiceDeck` (None but for a deck's entry).
EdaEntry = collections.namedtuple(
    "EdaEntry", ("key", "tier", "label", "paths", "framework", "script",
                 "layout", "deck"),
    defaults=(EDA_FRAMEWORK, None, None, None))

#: What an `eda-ngspice` entry runs: its deck as `crucible.toml` declares it,
#: that deck resolved against the project dir and made absolute, and its
#: measurements' bounds as `NgspiceBound`s in declared order (empty when it
#: declares none).
NgspiceDeck = collections.namedtuple("NgspiceDeck",
                                     ("declared", "path", "bounds"))

#: One measurement's bounds: its name as declared, and its `min` and `max`
#: as declared numbers (None for a side it leaves open).
NgspiceBound = collections.namedtuple("NgspiceBound", ("name", "min", "max"))

#: What an `eda-perfboard` entry gates: its document and its results dir,
#: each absolute, its height limit (None when it declares none), and the
#: netlist its layout was imported from, resolved against the project dir
#: (None when it declares none).
PerfboardLayout = collections.namedtuple(
    "PerfboardLayout", ("document", "results", "height_limit_mm", "netlist"),
    defaults=(None,))

#: What a project's `crucible.toml` declares for this client: the file read,
#: its eda entries in key order, and its `[eda] python` resolved against the
#: project dir (None when it declares none), and the `[eda.skidl] scripts`
#: its `netlist = "skidl"` trait names (`SkidlScript`s, empty when it maps
#: no netlist), and the `[eda.kicad]` files its `drc = "kicad"` trait names
#: (`KicadFile`s, pcbs then schs, empty when it maps no drc), and the
#: `[eda.skidl] env` and `[eda.kicad] env` each tool runs with, as
#: `(name, value)` pairs in declared order (empty when it declares none), and
#: the `[eda.skidl] netlists` its scripts write (`SkidlNetlist`s, empty when
#: it declares none), and the `[eda.ngspice] env` ngspice runs with, as
#: `(name, value)` pairs in declared order (empty when it declares none). A
#: tier verb never runs the SKiDL scripts or the KiCad checks.
EdaDeclaration = collections.namedtuple(
    "EdaDeclaration", ("path", "entries", "python", "skidl", "kicad",
                       "skidl_env", "kicad_env", "skidl_netlists",
                       "ngspice_env"),
    defaults=((), (), (), (), (), ()))

#: What `_declared_tools` reads from the tool tables the traits name: the
#: `SkidlScript`s, the boards' `EdaEntry`s, the `KicadFile`s, the SKiDL and
#: KiCad `env` pairs, the `SkidlNetlist`s, the decks' `EdaEntry`s and the
#: ngspice `env` pairs (each empty when not declared).
_DeclaredTools = collections.namedtuple(
    "_DeclaredTools", ("skidl", "boards", "kicad", "skidl_env", "kicad_env",
                       "skidl_netlists", "decks", "ngspice_env"),
    defaults=((),) * 8)

#: One `[eda.kicad]` file: its path as `crucible.toml` declares it, that path
#: resolved against the project dir, the kicad-cli command that checks it
#: (`("pcb", "drc")` or `("sch", "erc")`), and the name of the report that
#: check writes (`<i>-<stem>.drc.json`, `<i>` its 1-based place in its list).
KicadFile = collections.namedtuple(
    "KicadFile", ("declared", "path", "command", "report"))

#: One `[eda.skidl] scripts` script: its path as `crucible.toml` declares
#: it, and that path resolved against the project dir.
SkidlScript = collections.namedtuple("SkidlScript", ("declared", "path"))

#: One `[eda.skidl] netlists` netlist: its path as `crucible.toml` declares
#: it, and that path resolved against the project dir.
SkidlNetlist = collections.namedtuple("SkidlNetlist", ("declared", "path"))


class NetlistUnreadable(ValueError):
    """A text `canonical_netlist` cannot reduce to a KiCad netlist; its
    message names the file the text came from."""


# One s-expression token: a quoted string (with its escapes), a parenthesis,
# or a bare atom.
_SEXP_TOKEN = re.compile(r'\s*(?:(")((?:[^"\\]|\\.)*)"|([()])|([^\s()"]+))',
                         re.DOTALL)

# What is left of a text once its last token is read: whitespace only.
_SEXP_END = re.compile(r"\s*\Z")


def _sexp(text, source):
    """The one top-level list `text` holds, as nested lists of strings; a
    text that is not exactly one balanced list raises `NetlistUnreadable`."""
    stack, top, at = [], None, 0
    while not _SEXP_END.match(text, at):
        match = _SEXP_TOKEN.match(text, at)
        if match is None or top is not None:
            raise NetlistUnreadable(
                f"{source} is not a KiCad netlist: it does not parse as one "
                f"s-expression (at character {at})")
        at = match.end()
        quoted, paren, atom = match.group(1), match.group(3), match.group(4)
        if paren == "(":
            stack.append([])
        elif paren == ")":
            if not stack:
                raise NetlistUnreadable(
                    f"{source} is not a KiCad netlist: it closes a list it "
                    f"never opened (at character {at})")
            done = stack.pop()
            if stack:
                stack[-1].append(done)
            else:
                top = done
        elif not stack:
            raise NetlistUnreadable(
                f"{source} is not a KiCad netlist: it holds text outside any "
                f"list (at character {at})")
        else:
            stack[-1].append(re.sub(r"\\(.)", r"\1", match.group(2))
                             if quoted else atom)
    if stack or top is None:
        raise NetlistUnreadable(
            f"{source} is not a KiCad netlist: it ends inside an unclosed list "
            f"or holds no list at all")
    return top


def _sexp_children(node, head):
    """Each list in `node` whose first item is `head`."""
    return [child for child in node[1:]
            if isinstance(child, list) and child and child[0] == head]


def _sexp_value(node, head):
    """The first atom of `node`'s first `head` list ("" when it has none)."""
    for child in _sexp_children(node, head):
        if len(child) > 1 and isinstance(child[1], str):
            return child[1]
    return ""


def canonical_netlist(text, source):
    """The canonical form of the KiCad netlist `text`, read from `source`
    (used only to name it): `{"components": {ref: {"value", "footprint",
    "lib", "part"}}, "nets": {name: sorted "REF.PIN" list}}`. Its date,
    source, tool, fields, tstamps and sheet are ignored. A text that is not
    an s-expression `export` raises `NetlistUnreadable` naming `source`."""
    root = _sexp(text, source)
    if not root or root[0] != "export":
        raise NetlistUnreadable(
            f"{source} is not a KiCad netlist: its top-level form is not an "
            f"export")
    components = {}
    for table in _sexp_children(root, "components"):
        for comp in _sexp_children(table, "comp"):
            libsource = (_sexp_children(comp, "libsource") or [["libsource"]])[0]
            components[_sexp_value(comp, "ref")] = {
                "value": _sexp_value(comp, "value"),
                "footprint": _sexp_value(comp, "footprint"),
                "lib": _sexp_value(libsource, "lib"),
                "part": _sexp_value(libsource, "part")}
    nets = {}
    for table in _sexp_children(root, "nets"):
        for net in _sexp_children(table, "net"):
            pins = nets.setdefault(_sexp_value(net, "name"), set())
            for node in _sexp_children(net, "node"):
                pins.add(f"{_sexp_value(node, 'ref')}.{_sexp_value(node, 'pin')}")
    return {"components": components,
            "nets": {name: sorted(pins) for name, pins in nets.items()}}


def netlist_digest(canonical):
    """The sha256 of `canonical`, serialised in a fixed order: 64 lowercase
    hex characters."""
    fixed = {"components": canonical["components"],
             "nets": {name: sorted(pins)
                      for name, pins in canonical["nets"].items()}}
    text = json.dumps(fixed, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _entry_tiers():
    """The tiers an eda entry's key may name: the vocabulary's, `regression`
    excepted (a union of entries, never an entry)."""
    return tuple(tier for tier in _axi().TIER_MEANINGS if tier != "regression")


def _declaration_refused(table, field, path, why):
    """The shared `DeclarationRefused` hard stop naming the table, the field
    (when one is at fault) and the file."""
    named = f"{table} `{field}`" if field else table
    return _axi().DeclarationRefused(
        f"{named} in {path} {why}; nothing was run",
        [f"fix {table} in {path}, then re-run", "status"])


def _read_declaration(project_dir):
    """The project's `EdaDeclaration`, read from `<project-dir>/crucible.toml`.

    An absent file declares nothing. A file that does not parse, an entry at
    fault, or an `[eda] python` that is not an executable file raises the
    shared `DeclarationRefused` hard stop."""
    path = os.path.join(project_dir, "crucible.toml")
    try:
        with open(path, "rb") as handle:
            parsed = tomllib.load(handle)
    except FileNotFoundError:
        return EdaDeclaration(path, (), None)
    except (OSError, ValueError) as error:
        raise _axi().DeclarationRefused(
            f"the project's crucible.toml ({path}) does not parse ({error}), so "
            f"its eda entries cannot be read; nothing was run",
            [f"fix {path}, then re-run", "status"]) from error
    targets = parsed.get("targets")
    entries = []
    if isinstance(targets, dict):
        for key in sorted(targets):
            entry = _eda_entry(key, targets[key], project_dir, path)
            if entry is not None:
                entries.append(entry)
    python = _declared_python(parsed, project_dir, path)
    tools = _declared_tools(parsed, project_dir, path)
    _refuse_colliding_keys(targets, (*tools.boards, *tools.decks), path)
    entries = sorted([*entries, *tools.boards, *tools.decks],
                     key=lambda entry: entry.key)
    return EdaDeclaration(path, tuple(entries), python, tools.skidl,
                          tools.kicad, tools.skidl_env, tools.kicad_env,
                          tools.skidl_netlists, tools.ngspice_env)


def _declared_env(tool_table, name, path):
    """`[eda.<name>] env` as `(name, value)` pairs in declared order (()
    when the table declares none). An `env` that is not a table, a name
    that does not match `_ENV_NAME` in full, a name `PROTECTED_ENV_NAMES`
    lists (exactly, or by a prefix ending in `*`), and a value that is not
    a string are refused, naming the table, `env` and the name. Values are
    literal: nothing is expanded or resolved."""
    named = f"[{_EDA_TABLE}.{name}]"
    env = tool_table.get(_ENV_FIELD, {})
    if not isinstance(env, dict):
        raise _declaration_refused(
            named, _ENV_FIELD, path,
            f"is {env!r}, not a table: it maps each name the tool runs with "
            f"to its string value")
    for key, value in env.items():
        if not _ENV_NAME.fullmatch(key):
            raise _declaration_refused(
                named, _ENV_FIELD, path,
                f"names {key!r}, which is not a variable name: a name "
                f"matches {_ENV_NAME.pattern}")
        protected = _protected_env_name(key)
        if protected is not None:
            raise _declaration_refused(
                named, _ENV_FIELD, path,
                f"names {key!r}, which is protected ({protected}): it would "
                f"behave differently with and without --hermetic, or break "
                f"the client; the protected names are "
                f"{', '.join(PROTECTED_ENV_NAMES)}")
        if not isinstance(value, str):
            raise _declaration_refused(
                named, _ENV_FIELD, path,
                f"gives {key!r} the value {value!r}, which is not a string: "
                f"each value is a string, read literally")
    return tuple(env.items())


def _protected_env_name(name):
    """The `PROTECTED_ENV_NAMES` entry `name` matches (exactly, or by the
    prefix of an entry ending in `*`), or None when it matches none."""
    for protected in PROTECTED_ENV_NAMES:
        if protected.endswith("*"):
            if name.startswith(protected[:-1]):
                return protected
        elif name == protected:
            return protected
    return None


def _eda_entry(key, entry, project_dir, path):
    """The `EdaEntry` under `[targets."<key>"]`, or None for another stack's
    entry (one with no framework, or a framework another stack reserves),
    decided on `framework` before any other field is checked."""
    table = f'[targets."{key}"]'
    framework = entry.get("framework") if isinstance(entry, dict) else None
    if framework is None or framework in _OTHER_STACKS_FRAMEWORKS:
        return None
    if framework == EDA_PERFBOARD_FRAMEWORK:
        raise _declaration_refused(
            table, "framework", path,
            f"declares framework = \"{EDA_PERFBOARD_FRAMEWORK}\", which is "
            f"retired: declare the layout as a {_BOARDS_ARRAY} table, with "
            f"{_trait(_LAYOUT_CAPABILITY, _PERFBOARD_TOOL)} in "
            f"[{_EDA_TABLE}.{_TRAITS_TABLE}]")
    if framework not in (EDA_FRAMEWORK, EDA_GATE_FRAMEWORK):
        raise _declaration_refused(
            table, "framework", path,
            f"declares framework = {framework!r}, which no stack reserves (an "
            f"eda entry declares framework = \"{EDA_FRAMEWORK}\" or "
            f"\"{EDA_GATE_FRAMEWORK}\")")
    tier, slash, label = key.partition("/")
    tiers = _entry_tiers()
    if tier not in tiers:
        raise _declaration_refused(
            table, None, path,
            f"names the tier {tier!r}, which is not one of {', '.join(tiers)}: "
            f"an eda entry's key is `<tier>` or `<tier>/<label>`")
    if slash and not label:
        raise _declaration_refused(
            table, None, path,
            "has an empty label: an eda entry's key is `<tier>` or "
            "`<tier>/<label>`, its label non-empty")
    if framework == EDA_GATE_FRAMEWORK:
        return _gate_entry(key, tier, label, entry, project_dir, path)
    return _pytest_entry(key, tier, label, entry, project_dir, path)


def _pytest_entry(key, tier, label, entry, project_dir, path):
    """The `EdaEntry` of an `eda-pytest` entry, whose key is already read:
    its `paths` is a non-empty list of paths that exist under the project
    dir, and a field only a gate entry or a board takes is refused."""
    table = f'[targets."{key}"]'
    for fields, owner in ((_GATE_ONLY_FIELDS,
                           f"an \"{EDA_GATE_FRAMEWORK}\" entry"),
                          (_PERFBOARD_ONLY_FIELDS, f"a {_BOARDS_ARRAY} board")):
        for field in fields:
            if field in entry:
                raise _declaration_refused(
                    table, field, path,
                    f"is declared beside framework = \"{EDA_FRAMEWORK}\", "
                    f"which runs its paths and takes no {field} (only "
                    f"{owner} does)")
    paths = entry.get("paths")
    if (not isinstance(paths, list) or not paths
            or not all(isinstance(item, str) for item in paths)):
        raise _declaration_refused(
            table, "paths", path,
            f"is {paths!r}: an eda entry's paths is a non-empty list of "
            f"strings, each relative to the project dir")
    for item in paths:
        named = item.split(_NODE_ID_SEPARATOR, 1)[0]
        if not os.path.exists(os.path.join(project_dir, named)):
            raise _declaration_refused(
                table, "paths", path,
                f"names {item!r}, but {named!r} does not exist under the "
                f"project dir {project_dir}")
    return EdaEntry(key, tier, label or None, tuple(paths))


def _gate_entry(key, tier, label, entry, project_dir, path):
    """The `EdaEntry` of an `eda-gate` entry, whose key is already read: its
    `script` names an existing `.py` file, relative to the project dir or
    absolute, and its `stream` is the declared crucible-events stream. A
    field only a report-file run takes is refused."""
    table = f'[targets."{key}"]'
    for field in _GATE_REFUSED_FIELDS:
        if field in entry:
            raise _declaration_refused(
                table, field, path,
                f"is declared beside framework = \"{EDA_GATE_FRAMEWORK}\", "
                f"which runs one script reporting through its stream and "
                f"takes no {field}")
    script = entry.get("script")
    if not isinstance(script, str) or not script:
        raise _declaration_refused(
            table, "script", path,
            f"is {script!r}: an \"{EDA_GATE_FRAMEWORK}\" entry names the "
            f"{_GATE_SCRIPT_SUFFIX} file it runs, relative to the project dir "
            f"or absolute")
    resolved = os.path.join(project_dir, script)
    if not (os.path.isfile(resolved) and script.endswith(_GATE_SCRIPT_SUFFIX)):
        raise _declaration_refused(
            table, "script", path,
            f"names {script!r} ({resolved}), which is not an existing "
            f"{_GATE_SCRIPT_SUFFIX} file")
    stream = entry.get("stream")
    expected = ", ".join(f'{name} = "{value}"'
                         for name, value in _GATE_STREAM.items())
    if not isinstance(stream, dict) or any(
            stream.get(name) != value for name, value in _GATE_STREAM.items()):
        raise _declaration_refused(
            table, "stream", path,
            f"is {stream!r}: an \"{EDA_GATE_FRAMEWORK}\" entry declares "
            f"stream = {{ {expected} }}")
    return EdaEntry(key, tier, label or None, (), EDA_GATE_FRAMEWORK, resolved)


def _board_entry(entry, project_dir, path):
    """The `EdaEntry` of one `[[eda.perfboard.boards]]` board: an
    `eda-perfboard` entry keyed `module/layout/<document stem>`. Its
    `document` names an existing `.perf` file and its `results` a directory
    (which may not exist yet, but is no other kind of file), each relative
    to the project dir or absolute, its optional `height_limit_mm` is a
    finite positive number, and its optional `netlist` names an existing
    `.net` file, relative to the project dir or absolute. A board is closed:
    a key it does not list is refused. Nothing is created."""
    table = _BOARDS_ARRAY
    if not isinstance(entry, dict):
        raise _declaration_refused(
            table, None, path,
            f"holds {entry!r}, which is not a table: each board is a "
            f"{_BOARDS_ARRAY} table")
    _refuse_unlisted_keys(entry, table, _BOARD_KEYS, path)
    document = entry.get("document")
    if not isinstance(document, str) or not document:
        raise _declaration_refused(
            table, "document", path,
            f"is {document!r}: a board names "
            f"the {_PERFBOARD_DOCUMENT_SUFFIX} document it gates, relative to "
            f"the project dir or absolute")
    resolved = os.path.join(project_dir, document)
    if not (os.path.isfile(resolved)
            and document.endswith(_PERFBOARD_DOCUMENT_SUFFIX)):
        raise _declaration_refused(
            table, "document", path,
            f"names {document!r} ({resolved}), which is not an existing "
            f"{_PERFBOARD_DOCUMENT_SUFFIX} file")
    results = entry.get("results")
    if not isinstance(results, str) or not results:
        raise _declaration_refused(
            table, "results", path,
            f"is {results!r}: a board names "
            f"the directory its results are captured to, relative to the "
            f"project dir or absolute")
    results_dir = os.path.join(project_dir, results)
    if os.path.exists(results_dir) and not os.path.isdir(results_dir):
        raise _declaration_refused(
            table, "results", path,
            f"names {results!r} ({results_dir}), which exists and is not a "
            f"directory: a board's results is "
            f"a directory, which may not exist yet")
    if "height_limit_mm" in entry:
        limit = entry["height_limit_mm"]
        if (isinstance(limit, bool) or not isinstance(limit, (int, float))
                or not math.isfinite(limit) or not limit > 0):
            raise _declaration_refused(
                table, "height_limit_mm", path,
                f"is {limit!r}: a board's "
                f"height limit is a finite number of millimetres above 0")
    layout = PerfboardLayout(
        os.path.abspath(resolved),
        os.path.abspath(results_dir),
        entry.get("height_limit_mm"),
        _board_netlist(entry, project_dir, path))
    label = _BOARD_LABEL_PREFIX + os.path.basename(document)[
        :-len(_PERFBOARD_DOCUMENT_SUFFIX)]
    return EdaEntry(f"{_BOARD_TIER}/{label}", _BOARD_TIER, label, (),
                    EDA_PERFBOARD_FRAMEWORK, None, layout)


def _board_netlist(entry, project_dir, path):
    """A board's `netlist` resolved against the project dir, or None when it
    declares none; a value that is not an existing `.net` file, relative to
    the project dir or absolute, is refused."""
    if "netlist" not in entry:
        return None
    netlist = entry["netlist"]
    takes = (f"a board's netlist is the {_NETLIST_SUFFIX} file its layout was "
             f"imported from, relative to the project dir or absolute")
    if not isinstance(netlist, str) or not netlist:
        raise _declaration_refused(_BOARDS_ARRAY, "netlist", path,
                                   f"is {netlist!r}: {takes}")
    resolved = os.path.join(project_dir, netlist)
    if not (os.path.isfile(resolved) and netlist.endswith(_NETLIST_SUFFIX)):
        raise _declaration_refused(
            _BOARDS_ARRAY, "netlist", path,
            f"names {netlist!r} ({resolved}), which is not an existing "
            f"{_NETLIST_SUFFIX} file: {takes}")
    return os.path.abspath(resolved)


def _declared_python(parsed, project_dir, path):
    """`[eda] python` resolved against the project dir, or None when the
    project declares none. One that is not an executable file is refused."""
    if _EDA_TABLE not in parsed:
        return None
    table = parsed[_EDA_TABLE]
    named = f"[{_EDA_TABLE}]"
    if not isinstance(table, dict):
        raise _declaration_refused(named, None, path, "is not a table")
    if _PYTHON_FIELD not in table:
        return None
    value = table[_PYTHON_FIELD]
    if not isinstance(value, str) or not value:
        raise _declaration_refused(named, _PYTHON_FIELD, path,
                                   f"is {value!r}, not an interpreter's path")
    python = os.path.join(project_dir, value)
    if not (os.path.isfile(python) and os.access(python, os.X_OK)):
        raise _declaration_refused(
            named, _PYTHON_FIELD, path,
            f"names {value!r} ({python}), which is not an executable file")
    return python


def _vocabulary():
    """How a refusal names the capability map's vocabulary: each capability
    followed by its tools in brackets, joined by `, `."""
    return ", ".join(f"{capability} ({', '.join(tools)})"
                     for capability, tools in CAPABILITIES.items())


def _trait(capability, tool):
    """How a refusal names a trait to add: `<capability> = "<tool>"`."""
    return f'{capability} = "{tool}"'


def _refuse_unlisted_keys(table, named, accepted, path):
    """Refuse the first key of the closed `table` (written `named`) that
    `accepted` does not list, naming the keys it accepts."""
    for key in table:
        if key not in accepted:
            raise _declaration_refused(
                named, key, path,
                f"is not a key {named} accepts: it accepts "
                f"{', '.join(accepted)}")


def _declared_traits(table, path):
    """`[eda.traits]` as `{capability: tool}` ({} when the project declares
    none). A traits value that is not a table, a capability the vocabulary
    does not list, and a tool its capability does not list are refused,
    naming the vocabulary."""
    named = f"[{_EDA_TABLE}.{_TRAITS_TABLE}]"
    traits = table.get(_TRAITS_TABLE, {})
    if not isinstance(traits, dict):
        raise _declaration_refused(
            named, None, path,
            f"is {traits!r}, not a table: it maps a capability to its tool "
            f"(the vocabulary is {_vocabulary()})")
    for capability, tool in traits.items():
        if capability not in CAPABILITIES:
            raise _declaration_refused(
                named, capability, path,
                f"is not a capability this client honours: the vocabulary is "
                f"{_vocabulary()}")
        if not isinstance(tool, str) or tool not in CAPABILITIES[capability]:
            raise _declaration_refused(
                named, capability, path,
                f"names {tool!r}, which is not one of its tools: the "
                f"vocabulary is {_vocabulary()}")
    return traits


def _declared_tools(parsed, project_dir, path):
    """A `_DeclaredTools`: the
    `[eda.skidl] scripts` a `netlist = "skidl"` trait names, as a tuple of
    `SkidlScript`s, each declared path beside its resolution against the
    project dir (() when the project maps no netlist), the `EdaEntry` of
    each `[[eda.perfboard.boards]]` board a `layout = "perfboard"` trait
    names (() when it maps no layout), and the `KicadFile` of each
    `[eda.kicad]` file a `drc = "kicad"` trait names (() when it maps no
    drc), then the `[eda.skidl] env` and `[eda.kicad]
    env` of the tables read (`_declared_env`; () for a table not read), and
    the `[eda.skidl] netlists` as `SkidlNetlist`s (() when it declares
    none), then the `EdaEntry` of each `[[eda.ngspice.decks]]` deck a
    `sim = "ngspice"` trait names and the `[eda.ngspice] env` (() when it
    maps no sim).

    `[eda]`, `[eda.skidl]`, `[eda.perfboard]`, `[eda.ngspice]`, each board
    and each deck are closed, a
    retired `[eda]` field is refused naming its new home, `[eda.traits]` is
    read against the vocabulary, and a trait and its tool table agree: each
    is refused without the other. A `scripts` that is not a non-empty list
    of existing `.py` files, a `netlists` that is not one of existing `.net`
    files, a board at fault, and two boards whose
    documents share a file name are refused. `[eda]` itself is already known
    to be a table, when present (`_declared_python`)."""
    table = parsed.get(_EDA_TABLE)
    if not isinstance(table, dict):
        return _DeclaredTools()
    named_eda = f"[{_EDA_TABLE}]"
    for field, (home, home_field, trait) in _RETIRED_FIELDS.items():
        if field in table:
            raise _declaration_refused(
                named_eda, field, path,
                f"is retired: declare its scripts in "
                f"[{_EDA_TABLE}.{home}] {home_field}, with {_trait(*trait)} "
                f"in [{_EDA_TABLE}.{_TRAITS_TABLE}]")
    _refuse_unlisted_keys(table, named_eda, _EDA_KEYS, path)
    traits = _declared_traits(table, path)
    for pair, (name, field, keys) in _NAMED_TABLES.items():
        _refuse_disagreement(table, traits, pair, (name, field, keys), path)
    skidl, skidl_env, skidl_netlists = (), (), ()
    if traits.get(_NETLIST_CAPABILITY) == _SKIDL_TOOL:
        skidl = _skidl_scripts(table[_SKIDL_TABLE][_SCRIPTS_FIELD],
                               project_dir, path)
        if _NETLISTS_FIELD in table[_SKIDL_TABLE]:
            skidl_netlists = _skidl_netlists(
                table[_SKIDL_TABLE][_NETLISTS_FIELD], project_dir, path)
        skidl_env = _declared_env(table[_SKIDL_TABLE], _SKIDL_TABLE, path)
    boards = ()
    if traits.get(_LAYOUT_CAPABILITY) == _PERFBOARD_TOOL:
        boards = _boards(table[_PERFBOARD_TABLE][_BOARDS_FIELD], project_dir,
                         path)
    kicad, kicad_env = (), ()
    if traits.get(_DRC_CAPABILITY) == _KICAD_TOOL:
        kicad = _kicad_files(table[_KICAD_TABLE], project_dir, path)
        kicad_env = _declared_env(table[_KICAD_TABLE], _KICAD_TABLE, path)
    decks, ngspice_env = (), ()
    if traits.get(_SIM_CAPABILITY) == _NGSPICE_TOOL:
        decks = _decks(table[_NGSPICE_TABLE][_DECKS_FIELD], project_dir,
                       path)
        ngspice_env = _declared_env(table[_NGSPICE_TABLE], _NGSPICE_TABLE,
                                    path)
    return _DeclaredTools(skidl, boards, kicad, skidl_env, kicad_env,
                          skidl_netlists, decks, ngspice_env)


def _refuse_disagreement(table, traits, pair, named_table, path):
    """Refuse the tool table `[eda.<name>]` and the trait `pair` (`(capability,
    tool)`) that names it when they disagree: a trait whose table is
    missing, empty or without its required `field` (an array of tables
    without an element, naming how one element is written), naming that
    key; a table no trait names, naming the
    trait to add. `named_table` is `(name, field, keys)`: the table is
    closed to any key `keys` does not list. A table that requires no one
    field (`field` None) is refused only when missing or empty, naming
    each of its keys but `env`, which names no file; that at least one of
    them names a file is its reader's to refuse (`_kicad_files`)."""
    capability, tool = pair
    name, field, keys = named_table
    named = f"[{_EDA_TABLE}.{name}]"
    tool_table = table.get(name)
    if tool_table is not None and not isinstance(tool_table, dict):
        raise _declaration_refused(named, None, path, "is not a table")
    if tool_table is not None:
        _refuse_unlisted_keys(tool_table, named, keys, path)
    if traits.get(capability) != tool:
        if tool_table is not None:
            raise _declaration_refused(
                named, None, path,
                f"is declared, but no trait names it: add "
                f"{_trait(capability, tool)} to "
                f"[{_EDA_TABLE}.{_TRAITS_TABLE}]")
        return
    if name in _ARRAY_TABLES:
        array, element = _ARRAY_TABLES[name]
        if not tool_table or tool_table.get(field) in (None, []):
            raise _declaration_refused(
                array, None, path,
                f"is not declared, but [{_EDA_TABLE}.{_TRAITS_TABLE}] maps "
                f"{_trait(capability, tool)}, which needs at least one "
                f"{element}: declare each {element} as a {array} table")
        return
    if field is None:
        if not tool_table:
            raise _declaration_refused(
                named, None, path,
                f"is not declared, but [{_EDA_TABLE}.{_TRAITS_TABLE}] maps "
                f"{_trait(capability, tool)}, which needs it: declare "
                f"{' or '.join(key for key in keys if key != _ENV_FIELD)} "
                f"there, at least one a non-empty list")
        return
    if not tool_table or field not in tool_table:
        raise _declaration_refused(
            named, field, path,
            f"is not declared, but [{_EDA_TABLE}.{_TRAITS_TABLE}] maps "
            f"{_trait(capability, tool)}, which needs it: declare it there")


def _boards(value, project_dir, path):
    """The `EdaEntry` of each `[[eda.perfboard.boards]]` board; a value
    that is not a list of tables, a board at fault, and two boards whose
    documents share a file name (and so a key) are refused."""
    if not isinstance(value, list) or not value:
        raise _declaration_refused(
            _BOARDS_ARRAY, None, path,
            f"is {value!r}: declare each board as a {_BOARDS_ARRAY} table")
    boards = {}
    for board in value:
        entry = _board_entry(board, project_dir, path)
        if entry.key in boards:
            raise _declaration_refused(
                _BOARDS_ARRAY, None, path,
                f"holds two boards whose documents share a file name, "
                f"{boards[entry.key][0]!r} and {board['document']!r}: "
                f"each board's key is {_BOARD_TIER}/{_BOARD_LABEL_PREFIX}"
                f"<document stem>, so rename one")
        boards[entry.key] = (board["document"], entry)
    return tuple(entry for _document, entry in boards.values())


def _refuse_colliding_keys(targets, entries, path):
    """Refuse a board or a deck whose key equals a `[targets]` key, naming
    both."""
    if not isinstance(targets, dict):
        return
    for entry in entries:
        if entry.key not in targets:
            continue
        if entry.deck is not None:
            raise _declaration_refused(
                f'[targets."{entry.key}"]', None, path,
                f"has the key of the {_DECKS_ARRAY} deck "
                f"{entry.deck.declared!r}, which runs as {entry.key}: "
                f"rename the [targets] entry or the deck")
        raise _declaration_refused(
            f'[targets."{entry.key}"]', None, path,
            f"has the key of the {_BOARDS_ARRAY} board whose document "
            f"is {entry.layout.document}, which runs as {entry.key}: "
            f"rename the [targets] entry or the board's document")


def _decks(value, project_dir, path):
    """The `EdaEntry` of each `[[eda.ngspice.decks]]` deck; a value that is
    not a list of tables, a deck at fault, and two decks whose files share a
    stem (and so a key) are refused."""
    if not isinstance(value, list) or not value:
        raise _declaration_refused(
            _DECKS_ARRAY, None, path,
            f"is {value!r}: declare each deck as a {_DECKS_ARRAY} table")
    decks = {}
    for deck in value:
        entry = _deck_entry(deck, project_dir, path)
        if entry.key in decks:
            raise _declaration_refused(
                _DECKS_ARRAY, None, path,
                f"holds two decks whose files share a stem, "
                f"{decks[entry.key].deck.declared!r} and "
                f"{entry.deck.declared!r}: each deck's key is "
                f"{_DECK_TIER}/{_DECK_LABEL_PREFIX}<deck stem>, so rename one")
        decks[entry.key] = entry
    return tuple(decks.values())


def _deck_entry(deck, project_dir, path):
    """The `EdaEntry` of one `[[eda.ngspice.decks]]` deck: an `eda-ngspice`
    entry keyed `integration/sim/<deck stem>`, its `NgspiceDeck` carrying
    the deck and its bounds. Its `deck` names an existing `.cir` file,
    relative to the project dir or absolute, and its optional `meas` maps
    each measurement name to its bounds (`_deck_bounds`). A deck is closed:
    a key it does not list is refused. Nothing is run."""
    table = _DECKS_ARRAY
    if not isinstance(deck, dict):
        raise _declaration_refused(
            table, None, path,
            f"holds {deck!r}, which is not a table: each deck is a "
            f"{_DECKS_ARRAY} table")
    _refuse_unlisted_keys(deck, table, _DECK_KEYS, path)
    declared = deck.get(_DECK_FIELD)
    takes = (f"a deck names the ngspice {_DECK_SUFFIX} deck it runs, "
             f"relative to the project dir or absolute")
    if not isinstance(declared, str) or not declared:
        raise _declaration_refused(table, _DECK_FIELD, path,
                                   f"is {declared!r}: {takes}")
    resolved = os.path.join(project_dir, declared)
    if not (os.path.isfile(resolved) and declared.endswith(_DECK_SUFFIX)):
        raise _declaration_refused(
            table, _DECK_FIELD, path,
            f"names {declared!r} ({resolved}), which is not an existing "
            f"{_DECK_SUFFIX} file: {takes}")
    bounds = _deck_bounds(deck.get(_MEAS_FIELD, {}), declared, path)
    label = _DECK_LABEL_PREFIX + os.path.basename(declared)[
        :-len(_DECK_SUFFIX)]
    return EdaEntry(f"{_DECK_TIER}/{label}", _DECK_TIER, label, (),
                    EDA_NGSPICE_FRAMEWORK, None, None,
                    NgspiceDeck(declared, os.path.abspath(resolved), bounds))


def _deck_bounds(meas, declared, path):
    """A deck's `meas` as `NgspiceBound`s in declared order. A `meas` that
    is not a table is refused; so is a name that holds whitespace or `=`,
    is `runs` in any case, or equals another once both are lowercased, and
    a bound `_deck_bound` refuses -- each naming the deck and the
    measurement."""
    table = _DECKS_ARRAY
    if not isinstance(meas, dict):
        raise _declaration_refused(
            table, _MEAS_FIELD, path,
            f"of the deck {declared!r} is {meas!r}, not a table: it maps "
            f"each measurement name to its bounds")
    bounds, seen = [], {}
    for name, bound in meas.items():
        if not _MEAS_NAME.fullmatch(name):
            raise _declaration_refused(
                table, _MEAS_FIELD, path,
                f"of the deck {declared!r} names {name!r}, which ngspice "
                f"cannot print as one measurement: a name holds no "
                f"whitespace and no =")
        if name.lower() in _RESERVED_MEAS_NAMES:
            raise _declaration_refused(
                table, _MEAS_FIELD, path,
                f"of the deck {declared!r} names {name!r}, which is the "
                f"deck's own case ({', '.join(_RESERVED_MEAS_NAMES)}, in any "
                f"case), never a measurement")
        if name.lower() in seen:
            raise _declaration_refused(
                table, _MEAS_FIELD, path,
                f"of the deck {declared!r} names {seen[name.lower()]!r} and "
                f"{name!r}, which ngspice prints as one name once "
                f"lowercased: keep one")
        seen[name.lower()] = name
        bounds.append(_deck_bound(name, bound, declared, path))
    return tuple(bounds)


def _deck_bound(name, bound, declared, path):
    """The `NgspiceBound` of the measurement `name`: a table of at least one
    of `min` and `max` and no other key, each a finite number (never a
    boolean), `min` at most `max`; anything else is refused naming the deck,
    the measurement and the side at fault."""
    low_key, high_key = _BOUND_KEYS
    sides = f"{low_key} and {high_key}"
    of = f"of the deck {declared!r} bounds {name!r}"
    if not isinstance(bound, dict) or not bound:
        raise _declaration_refused(
            _DECKS_ARRAY, _MEAS_FIELD, path,
            f"{of} with {bound!r}: a bound is a table of {sides}, at least "
            f"one of them")
    for key, value in bound.items():
        if key not in _BOUND_KEYS:
            raise _declaration_refused(
                _DECKS_ARRAY, _MEAS_FIELD, path,
                f"{of} with {key!r}, which is not a side of a bound: a "
                f"bound accepts {sides}")
        if (isinstance(value, bool) or not isinstance(value, (int, float))
                or (isinstance(value, float) and not math.isfinite(value))):
            raise _declaration_refused(
                _DECKS_ARRAY, _MEAS_FIELD, path,
                f"{of} with {key} = {value!r}: each side is a finite number")
    low, high = bound.get(low_key), bound.get(high_key)
    if low is not None and high is not None and low > high:
        raise _declaration_refused(
            _DECKS_ARRAY, _MEAS_FIELD, path,
            f"{of} with {low_key} = {low!r} above {high_key} = {high!r}: "
            f"{low_key} is at most {high_key}")
    return NgspiceBound(name, low, high)


def _skidl_scripts(value, project_dir, path):
    """`[eda.skidl] scripts` as a tuple of `SkidlScript`s; a value that is
    not a non-empty list of existing `.py` files, each relative to the
    project dir or absolute, is refused."""
    named = f"[{_EDA_TABLE}.{_SKIDL_TABLE}]"
    if not isinstance(value, list) or not value:
        raise _declaration_refused(
            named, _SCRIPTS_FIELD, path,
            f"is {value!r}: it is a non-empty list of SKiDL scripts, each a "
            f"{_GATE_SCRIPT_SUFFIX} file relative to the project dir or "
            f"absolute")
    scripts = []
    for item in value:
        if not isinstance(item, str) or not item:
            raise _declaration_refused(
                named, _SCRIPTS_FIELD, path,
                f"holds {item!r}, which is not a script's path")
        resolved = os.path.join(project_dir, item)
        if not (os.path.isfile(resolved)
                and item.endswith(_GATE_SCRIPT_SUFFIX)):
            raise _declaration_refused(
                named, _SCRIPTS_FIELD, path,
                f"names {item!r} ({resolved}), which is not an existing "
                f"{_GATE_SCRIPT_SUFFIX} file")
        scripts.append(SkidlScript(item, resolved))
    return tuple(scripts)


def _skidl_netlists(value, project_dir, path):
    """`[eda.skidl] netlists` as a tuple of `SkidlNetlist`s; a value that is
    not a non-empty list of existing `.net` files, each relative to the
    project dir or absolute, is refused."""
    named = f"[{_EDA_TABLE}.{_SKIDL_TABLE}]"
    takes = (f"it is a non-empty list of the netlists the scripts write, "
             f"each a {_NETLIST_SUFFIX} file relative to the project dir or "
             f"absolute")
    if not isinstance(value, list) or not value:
        raise _declaration_refused(named, _NETLISTS_FIELD, path,
                                   f"is {value!r}: {takes}")
    netlists = []
    for item in value:
        if not isinstance(item, str) or not item:
            raise _declaration_refused(
                named, _NETLISTS_FIELD, path,
                f"holds {item!r}, which is not a netlist's path: {takes}")
        resolved = os.path.join(project_dir, item)
        if not (os.path.isfile(resolved)
                and item.endswith(_NETLIST_SUFFIX)):
            raise _declaration_refused(
                named, _NETLISTS_FIELD, path,
                f"names {item!r} ({resolved}), which is not an existing "
                f"{_NETLIST_SUFFIX} file: {takes}")
        netlists.append(SkidlNetlist(item, resolved))
    return tuple(netlists)


def _kicad_files(table, project_dir, path):
    """`[eda.kicad]` as a tuple of `KicadFile`s, its `pcb` files then its
    `sch` files, each list in declared order. A list that is not a list of
    existing files bearing its suffix, each relative to the project dir or
    absolute, is refused naming its field; a table whose lists name no file
    at all is refused naming both."""
    named = f"[{_EDA_TABLE}.{_KICAD_TABLE}]"
    files = []
    for field, suffix, command, report in KICAD_LISTS:
        value = table.get(field, [])
        if not isinstance(value, list):
            raise _declaration_refused(
                named, field, path,
                f"is {value!r}: it is a list of KiCad files, each a {suffix} "
                f"file relative to the project dir or absolute")
        for place, item in enumerate(value, start=1):
            if not isinstance(item, str) or not item:
                raise _declaration_refused(
                    named, field, path,
                    f"holds {item!r}, which is not a {suffix} file's path")
            resolved = os.path.join(project_dir, item)
            if not (os.path.isfile(resolved) and item.endswith(suffix)):
                raise _declaration_refused(
                    named, field, path,
                    f"names {item!r} ({resolved}), which is not an existing "
                    f"{suffix} file")
            stem = os.path.basename(item)[:-len(suffix)]
            files.append(KicadFile(item, resolved, command,
                                   f"{place}-{stem}{report}"))
    if not files:
        raise _declaration_refused(
            named, None, path,
            f"names no file: at least one of {' and '.join(_KICAD_FILE_KEYS)} is "
            f"a non-empty list")
    return tuple(files)


def _declaration(args):
    """The project's declaration, once per invocation: resolved with the
    project dir and its key (a missing key refuses here, before anything is
    read or posted), then kept on `args`."""
    held = getattr(args, "eda_declaration", None)
    if held is None:
        project_dir = _resolve_project_dir(args.project_dir)
        _project_key(project_dir)
        held = _read_declaration(project_dir)
        args.eda_declaration = held
    return held


class _NoEdaEntry(_axi().TierRunUndeclared):
    """The shared tier-run-undeclared hard stop, for a verb that runs every
    eda entry (`regression`, the gate) on a project that declares none:
    raised before anything is spawned or posted, so `run_verb` writes the
    refusal and a gate that ran nothing records nothing. Its words name the
    declaration file and where an eda entry goes.

    The shared constructor builds words of its own and takes none, so it is
    not run: these words are built once, the exception is initialised with
    its detail, and it carries every field the shared refusal carries.

    `skipped` names the stages its flags removed from a gate with no eda
    entry, as `(flag, stage)` pairs (`_GATE_STAGES`): its words say those
    were its only stages. `gate` is a gate left with no stage at all: its
    words name the `[eda.traits]` capabilities that give it one, and the
    flag that skips each."""

    def __init__(self, verb, declaration, skipped=(), gate=False):
        declare = (f'declare one: [targets."<tier>"] (or '
                   f'[targets."<tier>/<label>"]) with framework = '
                   f'"{EDA_FRAMEWORK}" and paths = ["<path>", …], in '
                   f"{declaration.path}")
        traits = f"[{_EDA_TABLE}.{_TRAITS_TABLE}]"
        stages = (f"or map {_trait(_NETLIST_CAPABILITY, _SKIDL_TOOL)} in "
                  f"{traits} with [{_EDA_TABLE}.{_SKIDL_TABLE}] "
                  f"{_SCRIPTS_FIELD} to gate on the ERC check (the stage "
                  f"{_SKIP_CHECK_FLAG} skips), or "
                  f"{_trait(_DRC_CAPABILITY, _KICAD_TOOL)} with "
                  f"[{_EDA_TABLE}.{_KICAD_TABLE}] {' and '.join(_KICAD_FILE_KEYS)} "
                  f"to gate on the drc (the stage {_SKIP_DRC_FLAG} skips)")
        if skipped:
            one = len(skipped) == 1
            flags = " and ".join(flag for flag, _stage in skipped)
            only = " and ".join(stage for _flag, stage in skipped)
            detail = (f"{declaration.path} declares no eda entry, so {only} "
                      f"{'is' if one else 'are'} {verb}'s only "
                      f"{'stage' if one else 'stages'}, and {flags} skipped "
                      f"{'it' if one else 'them'}: nothing is left to gate; "
                      f"nothing was run")
            help_steps = [f"re-run {verb} without {flags} to gate on {only}",
                          declare, stages, "status"]
        elif gate:
            detail = (f"{declaration.path} declares no eda entry and maps "
                      f"neither {_NETLIST_CAPABILITY} nor {_DRC_CAPABILITY} "
                      f"in {traits}, so {verb} has no suite and no stage "
                      f"(the stages {_SKIP_CHECK_FLAG} and {_SKIP_DRC_FLAG} "
                      f"skip); nothing was run")
            help_steps = [declare, stages, "status"]
        else:
            detail = (f"{declaration.path} declares no eda entry, so "
                      f"{verb} has nothing to run; nothing was run")
            help_steps = [declare, "status"]
        Exception.__init__(self, detail)
        self.tier = verb
        self.declared = []
        self.surface = _TIER_DECLARATION_SURFACE.names
        self.detail = detail
        self.help = help_steps


# ── the interpreter: the project's, never this client's own ────────────────


def _headless_env(python):
    """The environment of every eda child run by `python`: this process's,
    made headless (`QT_QPA_PLATFORM=offscreen`, no `DISPLAY`, no
    `WAYLAND_DISPLAY`) and, when `python` sits in a venv (the parent of its
    unresolved directory holds `pyvenv.cfg`), with that directory first on
    `PATH`. An interpreter in no venv, or none at all (`python` None: a
    child that needs no interpreter), leaves `PATH` as it is."""
    env = dict(os.environ)
    env.update(_HEADLESS_SET)
    for name in _HEADLESS_UNSET:
        env.pop(name, None)
    if python is None:
        return env
    bin_dir = os.path.dirname(os.path.abspath(str(python)))
    if os.path.isfile(os.path.join(os.path.dirname(bin_dir), _VENV_MARKER)):
        path = env.get("PATH")
        env["PATH"] = bin_dir + os.pathsep + path if path else bin_dir
    return env


def _resolve_python(args, declaration):
    """--python > $EDA_CRUCIBLE_PYTHON > `[eda] python`, or None when none
    of them names an interpreter. No interpreter is ever substituted: not
    the project's venv, not the client's own (`[eda] python` was resolved
    against the project dir already)."""
    flag = getattr(args, "python", None)
    if flag:
        return os.path.abspath(flag)
    from_env = os.environ.get(_PYTHON_VAR)
    if from_env:
        return os.path.abspath(from_env)
    if declaration.python:
        return declaration.python
    return None


class _NoInterpreter(_axi().DeclarationRefused):
    """The shared declaration-refused hard stop, for a project that names no
    interpreter by any of the three sources: raised before anything is
    spawned or posted, so `run_verb` writes the refusal and a gate refused
    this way records nothing. Its words name the three sources."""

    def __init__(self, declaration):
        super().__init__(
            f"no interpreter resolves for this project: no --python was "
            f"given, {_PYTHON_VAR} is unset, and {declaration.path} "
            f"declares no [{_EDA_TABLE}] {_PYTHON_FIELD}; no interpreter "
            f"is ever substituted, and this client never runs a "
            f"project's tests in its own interpreter; nothing was run",
            [f"name the project's interpreter with --python <path>, "
             f"{_PYTHON_VAR}=<path> or [{_EDA_TABLE}] {_PYTHON_FIELD} = "
             f"\"<path>\" in {declaration.path}"])


def _interpreter_refusal(python, project_dir, declaration, needs_pytest=True):
    """`(error, help)` when `python` cannot run the project's pytest — it
    cannot import pytest, or its probe did not answer in time — else None.
    With no interpreter resolved it raises the `_NoInterpreter` hard stop
    instead, so nothing is posted. The probe runs headless, in the project
    dir, and only when `needs_pytest` (an `eda-pytest` entry runs)."""
    if python is None:
        raise _NoInterpreter(declaration)
    if not needs_pytest:
        return None
    importable = _axi().pytest_importable(python, project_dir,
                                          env=_headless_env(python))
    if importable is None:
        return ((f"the interpreter {python} did not answer whether it can "
                 f"import pytest within {_axi().pytest_probe_timeout()}s; "
                 f"nothing was run"),
                ["check that interpreter, or name another with --python <path>"])
    if not importable:
        return ((f"the interpreter {python} cannot import pytest, which every "
                 f"\"{EDA_FRAMEWORK}\" run needs; nothing was run"),
                [f"install pytest into {python}, or name another interpreter "
                 f"with --python <path>"])
    return None


def _refuse(verb, project_dir, agent, error, help_steps):
    """ONE ok:false envelope for a run refused before anything ran; exit 1."""
    _emit_axi(verb, False, {"error": error, "help": list(help_steps)},
              _axi_context(project_dir, agent_id=agent), [],
              f"[crucible] ERROR: {error}")
    return 1


def _refuse_unattributed(args, project_dir, agent):
    """Refuse a run the board would file under no cycle (or while a cycle is
    active elsewhere) before an interpreter is spawned or anything runs."""
    _axi().refuse_unattributed_run(
        _get, _project_key(project_dir), agent,
        cycle_id=getattr(args, "cycle", None),
        release=getattr(args, "release", None), context=None)


def _resolved_python(verb, args, needs_pytest=True, needs_interpreter=True):
    """The steps every run verb takes once its declaration is read: the
    unattributed-run refusal, then the interpreter and (when `needs_pytest`)
    its pytest probe, each refused before anything is posted. Without
    `needs_interpreter` (no entry the verb runs spawns one) a project naming
    no interpreter runs with none (`python` None). Returns `(python, None)`,
    or `(None, exit)` once a refusal was written."""
    agent = _agent_id(args)
    project_dir = _resolve_project_dir(args.project_dir)
    declaration = _declaration(args)
    _refuse_unattributed(args, project_dir, agent)
    python = _resolve_python(args, declaration)
    if python is None and not needs_interpreter:
        return None, None
    refused = _interpreter_refusal(python, project_dir, declaration,
                                   needs_pytest)
    if refused is not None:
        return None, _refuse(verb, project_dir, agent, *refused)
    return python, None


# ── the runs: one pytest per eda entry, filed by how pytest exited ──────────


#: What every pytest run of one invocation shares: where it runs, under whom,
#: with which interpreter and environment, where its reports go, and the
#: identity its gated-run bracket opened (None outside one), which every
#: run's narration observes.
_RunSetting = collections.namedtuple(
    "_RunSetting",
    ("project_dir", "project_key", "agent", "python", "env", "reports_dir",
     "context", "release", "log", "hermetic", "identity"),
    defaults=(None,))

#: One pytest run's result: the key it ran (an entry's, or the verb's), its
#: verdict, the figures the board filed (None when it filed none), the board's
#: answer to its filing (None when it filed none), its warnings, its skipped
#: tests, whether it was filed with counts, and the signal and run id when a
#: signal ended it.
_PytestRun = collections.namedtuple(
    "_PytestRun",
    ("key", "verdict", "figures", "resp", "warnings", "skipped", "filed",
     "signum", "run_id"),
    defaults=(None, None))


def _pytest_env(python):
    """The environment of a pytest child run by `python`: `_headless_env`'s,
    and told its terminal is `EDA_PYTEST_COLUMNS` wide."""
    env = _headless_env(python)
    env["COLUMNS"] = str(EDA_PYTEST_COLUMNS)
    return env


def _run_setting(verb, args, needs_pytest=True, needs_interpreter=True):
    """The `_RunSetting` of a run verb, once its interpreter resolved (its
    pytest probed when `needs_pytest`; none required without
    `needs_interpreter`) and its pre-flight attribution was read;
    `(setting, preflight warnings, None)`, or `(None, None, exit)` once a
    refusal was written."""
    python, refused = _resolved_python(verb, args, needs_pytest,
                                       needs_interpreter)
    if refused is not None:
        return None, None, refused
    agent = _agent_id(args)
    project_dir = _resolve_project_dir(args.project_dir)
    project_key = _project_key(project_dir)
    cycle_id = getattr(args, "cycle", None)
    release = getattr(args, "release", None)
    context = _axi().cycle_context(_axi().run_context(), cycle_id)
    preflight = _axi().preflight_cycle_warnings(
        _get, project_key, agent, cycle_id=cycle_id, context=context,
        release=release)
    reports_dir = _axi().run_reports_dir(project_dir, args.reports, agent)
    os.makedirs(reports_dir, exist_ok=True)
    setting = _RunSetting(
        project_dir=project_dir, project_key=project_key, agent=agent,
        python=python, env=_pytest_env(python), reports_dir=reports_dir,
        context=context, release=release, log=getattr(args, "log", None),
        hermetic=bool(getattr(args, "hermetic", False)))
    return setting, list(preflight), None


def _skipped_tests(output):
    """Every `{test, reason}` pytest's `-v` output reports as skipped, in
    output order; `reason` is None when the line carries none."""
    found = []
    for line in (output or "").splitlines():
        match = _PYTEST_SKIPPED_LINE.match(line.rstrip("\r"))
        if match:
            found.append({"test": match.group("test"),
                          "reason": match.group("reason")})
    return found


def _figures(resp):
    """The figures the board filed a run with (`RUN_FIGURE_KEYS`), each an
    int or None."""
    filed = _axi().filed_run(resp)
    return {key: (filed.get(key) if isinstance(filed.get(key), int)
                  and not isinstance(filed.get(key), bool) else None)
            for key in _axi().RUN_FIGURE_KEYS}


def _filed_verdict(resp):
    """The verdict of a run the board answered the filing of: `fail` when it
    did not file it, filed it without its passed and failed counts, or filed
    a failure; `skip` when it filed only skipped tests; else `pass`."""
    if not (resp or {}).get("ok"):
        return VERDICT_FAIL
    figures = _figures(resp)
    passed, failed, pending = (figures["passed"], figures["failed"],
                               figures["pending"])
    if passed is None or failed is None or failed > 0:
        return VERDICT_FAIL
    if passed == 0 and failed == 0 and isinstance(pending, int) and pending > 0:
        return VERDICT_SKIP
    return VERDICT_GREEN


def _board_warnings(resp):
    """The warnings the board's answer carries."""
    return [w for w in ((resp or {}).get("warnings") or []) if isinstance(w, dict)]


def _no_report_warning(verb, result):
    """The shared no-report warning for a pytest run that left nothing to
    file, carrying pytest's own error line."""
    output = result.stdout or ""
    return _axi().no_report_warning(
        _axi().pytest_no_report_subject(verb), _axi().JUNIT_REPORT_GLOB,
        result.returncode, output, cause=_axi().pytest_error_line(output))


def _file_compile(setting, run_id, result, silent=None):
    """File a run that left no result as a compile record carrying its
    captured output (pytest's error line among it), closing `run_id`;
    `silent` is what the record says when the run printed nothing (pytest's
    no-report text when not given). Returns the board's answer when it
    refused the record, else None."""
    payload = {"projectKey": setting.project_key, "format": "python",
               "errors": ((result.stdout or "").strip()
                          or silent or _axi().PYTEST_NO_REPORT_TEXT),
               "agentId": setting.agent}
    if setting.context:
        payload["context"] = setting.context
    if run_id:
        payload["runId"] = run_id
    resp = _axi().post_ingest(_post, _axi().COMPILE_INGEST_PATH, payload,
                              stack=_STACK, release=setting.release)
    print(f"ingest compile ({_STACK}): ok={resp.get('ok')}"
          + (f" error={resp['error']}" if resp.get("error") else ""),
          file=sys.stderr)
    return None if resp.get("ok") else resp


def _run_pytest(verb, setting, key, selection, tier):
    """One pytest run over `selection`, opened under `tier` before pytest is
    spawned and filed by how pytest exited (`pytest_run_outcome`): its JUnit
    filed, a run that ran nothing aborted, a runner failure or a run with no
    JUnit filed as a compile record. A signal while it runs aborts it; a
    signal while it is being filed is held until the filing is done, so the
    run is filed, not aborted, and the signal is then reported with it.
    Returns its `_PytestRun`, named `key`."""
    reports_dir = setting.reports_dir
    _axi().wipe_junit_reports(reports_dir)
    cmd = _axi().pytest_command(setting.python, reports_dir, selection)
    run_id, warnings = _axi().open_run(
        _post, setting.project_key, setting.agent, _STACK, tier=tier,
        context=setting.context, release=setting.release,
        framework=EDA_FRAMEWORK)
    warnings = list(warnings)
    progress = _axi().PytestProgress()
    narrator = _axi().RunNarrator(
        _axi().narration_poster(_post, setting.project_key, setting.agent,
                                setting.identity),
        progress.recognise, total=lambda: progress.selected)
    watch = _axi().PytestSubtestWatch(narrator)
    print(f"[crucible] running: {' '.join(cmd)}", file=sys.stderr)
    # The timing brackets the one pytest child alone, so a `unit` run that
    # spent its wall clock waiting is told so; every other tier is not.
    filed = None
    try:
        with _axi().abandon_trap(run_id) as trap:
            with (_axi().hermetic_wrap(cmd, setting.env,
                                       enabled=setting.hermetic,
                                       project_dir=setting.project_dir)
                  as wrapped,
                  _axi().ChildRunTiming() as timing):
                result = _axi().run_streamed(wrapped.cmd, setting.project_dir,
                                             wrapped.env, setting.log, watch,
                                             capture=True)
            with trap.held():
                filed = _file_pytest_run(verb, setting, key, tier, run_id,
                                         result, narrator, watch, timing,
                                         warnings)
    except _axi().RunAbandoned as abandoned:
        if filed is not None:
            return filed._replace(signum=abandoned.signum, run_id=run_id)
        signame = _signal_name(abandoned.signum)
        closing = ([_axi().abort_run(_post, setting.project_key, setting.agent,
                                     run_id,
                                     _axi().SIGNAL_ABORT_REASON.format(
                                         signame=signame))]
                   if run_id is not None else [])
        return _PytestRun(key, VERDICT_FAIL, None, None,
                          warnings + watch.warnings() + closing, [], False,
                          signum=abandoned.signum, run_id=run_id)
    return filed


def _file_pytest_run(verb, setting, key, tier, run_id, result, narrator,
                     watch, timing, warnings):
    """File the finished pytest `result` of run `run_id` by how pytest
    exited (`pytest_run_outcome`). Returns its `_PytestRun`, named `key`."""
    reports_dir = setting.reports_dir
    print(f"[crucible] pytest exit={result.returncode}", file=sys.stderr)
    _axi().close_narration(narrator)
    warnings += watch.warnings()
    warnings += _axi().unit_run_wall_vs_cpu_warnings(tier, _STACK, timing)
    skipped = _skipped_tests(result.stdout)
    outcome = _axi().pytest_run_outcome(result.returncode, reports_dir)
    runner_exit = _axi().runner_exit_code(result.returncode)
    if outcome == _axi().PYTEST_OUTCOME_FILE:
        resp = _axi().ingest_reports(
            _post, _get, stack=_STACK, project_key=setting.project_key,
            agent_id=setting.agent, codec=JUNIT_CODEC,
            report_paths=_axi().junit_report_paths(reports_dir),
            raw=result.stdout, tier=tier, context=setting.context,
            run_id=run_id, release=setting.release, runner_exit=runner_exit,
            framework=EDA_FRAMEWORK)
        return _PytestRun(key, _filed_verdict(resp), _figures(resp), resp,
                          warnings + _board_warnings(resp), skipped,
                          bool(resp.get("ok")))
    if outcome == _axi().PYTEST_OUTCOME_RAN_NOTHING:
        warnings += _axi().no_report_left_open_warnings(
            run_id, _axi().JUNIT_REPORT_GLOB, post_fn=_post,
            project_key=setting.project_key, agent_id=setting.agent)
        return _PytestRun(key, VERDICT_FAIL, None, None,
                          warnings + [_no_report_warning(verb, result)],
                          skipped, False)
    # A hermetic run that caught a tripwire hit is filed with its leaks.
    leaked = _axi().file_leaked_run(
        _post, stack=_STACK, project_key=setting.project_key,
        agent_id=setting.agent, run_id=run_id, raw=result.stdout or None,
        runner_exit=runner_exit, tier=tier, context=setting.context,
        release=setting.release, framework=EDA_FRAMEWORK)
    if leaked is not None:
        return _PytestRun(key, VERDICT_FAIL, _figures(leaked), leaked,
                          warnings + _board_warnings(leaked)
                          + [_no_report_warning(verb, result)], skipped, False)
    # A refused record's answer rides the run, so the envelope carries the
    # board's words.
    refused = _file_compile(setting, run_id, result)
    return _PytestRun(key, VERDICT_FAIL, None, refused,
                      warnings + [_no_report_warning(verb, result)], skipped,
                      False)


#: What a gate run carries beside the pytest runs' setting: the probed
#: `crucible_gate` (`{apiVersion, version}`), the board's health and, for a
#: perfboard run, the installed tools (`{perfboardStudio, skidl}`).
_GateSetting = collections.namedtuple("_GateSetting", ("helper", "health", "tools"))


def _gate_helper(python, project_dir):
    """`({apiVersion, version}, None)` for the `crucible_gate` `python`
    imports, probed headless in the project dir with a timeout; `(None,
    why)` when it imports none, states another `API_VERSION` than
    `GATE_API_VERSION`, or does not answer in time. The answer is the
    probe's last stdout line, so what the interpreter prints as it starts (a
    `sitecustomize` or a `.pth` that prints) is not read as its answer."""
    try:
        probe = subprocess.run([python, "-c", _GATE_PROBE], cwd=project_dir,
                               env=_headless_env(python), capture_output=True,
                               text=True, check=False,
                               timeout=_GATE_PROBE_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        return None, (f"the interpreter {python} did not answer whether it "
                      f"can import crucible_gate within "
                      f"{_GATE_PROBE_TIMEOUT_S}s")
    except OSError as exc:
        return None, (f"the interpreter {python} could not be run "
                      f"({exc.strerror or type(exc).__name__})")
    lines = probe.stdout.splitlines()
    stated = lines[-1].split() if lines else []
    if probe.returncode != 0 or len(stated) != 2:
        return None, (f"the interpreter {python} cannot import crucible_gate, "
                      f"the helper every \"{EDA_GATE_FRAMEWORK}\" script "
                      f"reports through")
    api_version, version = stated
    if api_version != str(GATE_API_VERSION):
        return None, (f"the interpreter {python} holds crucible_gate {version}, "
                      f"whose API_VERSION is {api_version}; this client "
                      f"speaks API_VERSION {GATE_API_VERSION}")
    return {"apiVersion": GATE_API_VERSION, "version": version}, None


def _gate_wheel():
    """The `crucible_gate` wheel this client's install holds: the path its
    manifest lists under `gate_helper`, else the one wheel in its `wheels/`,
    else None."""
    install = _axi()._INSTALL_DIR
    manifest = os.path.join(install, _INSTALL_MANIFEST)
    try:
        with open(manifest, encoding="utf-8") as handle:
            listed = json.load(handle)
    except FileNotFoundError:
        listed = None
    except (OSError, ValueError) as exc:
        print(f"[crucible] WARN: could not read {manifest} ({exc}); its "
              f"{_GATE_HELPER_KEY} is not named", file=sys.stderr)
        listed = None
    helper = listed.get(_GATE_HELPER_KEY) if isinstance(listed, dict) else None
    path = helper.get("path") if isinstance(helper, dict) else None
    if isinstance(path, str) and path:
        return os.path.join(install, path)
    wheels = glob.glob(os.path.join(install, _GATE_WHEELS_DIR, _GATE_WHEEL_GLOB))
    return wheels[0] if len(wheels) == 1 else None


def _gate_install_help(python):
    """How to install the install's `crucible_gate` wheel into `python`:
    pip's and uv's commands, after `crucible-axi install` when the install
    holds no wheel."""
    wheel = _gate_wheel()
    if wheel is None:
        return ["run crucible-axi install, which lays the crucible_gate wheel "
                "down beside this client, then re-run",
                f"install that wheel: {python} -m pip install --upgrade <wheel>, "
                f"or uv pip install --python {python} <wheel>"]
    return [f"{python} -m pip install --upgrade {wheel}",
            f"uv pip install --python {python} {wheel}"]


def _gate_board_refusal(health):
    """(PURE) Why the board whose health is `health` cannot take a gate
    script's stream (no `crucible-events` under `codecs.stream`), or None. A
    health that cannot be read is no refusal."""
    if not isinstance(health, dict) or health.get("ok") is False:
        return None
    codecs = health.get("codecs")
    streams = codecs.get("stream") if isinstance(codecs, dict) else None
    if isinstance(streams, list) and _GATE_STREAM_CODEC in streams:
        return None
    version = health.get("version") or "an unstated version"
    return (f"the board (version {version}) lists no `{_GATE_STREAM_CODEC}` "
            f"under `codecs.stream`, so it takes no gate script's stream; "
            f"nothing was run")


def _perfboard_probe(python, project_dir):
    """`({perfboardStudio, skidl}, None)` -- the installed versions of
    `_PERFBOARD_TOOLS`, each None when absent -- when `python` can run the
    perfboard ingest, probed headless in the project dir with a timeout;
    `(None, why)` when it cannot import `crucible_gate.perfboard` or its
    module reads another result format than the client's (formats compare
    by equality), states none, or answers in a line that cannot be read --
    each named apart. The answer is the probe's last stdout line."""
    try:
        probe = subprocess.run([python, "-c", _PERFBOARD_PROBE],
                               cwd=project_dir, env=_headless_env(python),
                               capture_output=True, text=True, check=False,
                               timeout=_GATE_PROBE_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        return None, (f"the interpreter {python} did not answer whether it can "
                      f"import {_PERFBOARD_MODULE} within {_GATE_PROBE_TIMEOUT_S}s")
    except OSError as exc:
        return None, (f"the interpreter {python} could not be run "
                      f"({exc.strerror or type(exc).__name__})")
    if probe.returncode != 0:
        return None, (f"the interpreter {python} cannot import {_PERFBOARD_MODULE}, "
                      f"the ingest every \"{EDA_PERFBOARD_FRAMEWORK}\" entry runs")
    result_format, versions = _perfboard_answer(probe.stdout)
    install = "install the crucible_gate wheel this client ships"
    if result_format is None:
        return None, (f"the interpreter's {_PERFBOARD_MODULE} answered the result "
                      f"format probe with a line this client cannot read (its last "
                      f"stdout line is not the probe's JSON answer), so the result "
                      f"format it reads is unknown; {install}")
    if result_format == "":
        return None, (f"the interpreter's {_PERFBOARD_MODULE} states no result format "
                      f"(no RESULT_FORMAT), and this client reads "
                      f"{_PERFBOARD_RESULT_FORMAT}; {install}")
    if result_format != _PERFBOARD_RESULT_FORMAT:
        return None, (f"the interpreter's {_PERFBOARD_MODULE} reads result format "
                      f"{result_format}, not {_PERFBOARD_RESULT_FORMAT}, the one this "
                      f"client reads; {install}")
    return dict(zip((key for key, _ in _PERFBOARD_TOOLS), versions, strict=True)), None


def _perfboard_answer(stdout):
    """(PURE) `(result format, [version or None per _PERFBOARD_TOOLS])` read
    off the perfboard probe's last stdout line: the format is `""` when the
    module states none (or a non-string), and None -- with no versions --
    when the line is not an answer of the probe's shape."""
    lines = stdout.splitlines()
    try:
        answer = json.loads(lines[-1]) if lines else None
    except ValueError:
        answer = None
    nothing = [None] * len(_PERFBOARD_TOOLS)
    if not (isinstance(answer, list) and len(answer) == 1 + len(_PERFBOARD_TOOLS)):
        return None, nothing
    result_format = answer[0] if isinstance(answer[0], str) else ""
    return result_format, [v if isinstance(v, str) else None for v in answer[1:]]


def _gate_preflight(verb, setting, perfboard=False):
    """The steps before any gate run opens: the interpreter's
    `crucible_gate` probed (and, with `perfboard`, its
    `crucible_gate.perfboard`, which must read the client's result format),
    then the board's health read.
    `(_GateSetting, None)`, or `(None, exit)` once a refusal was written;
    nothing is posted either way."""
    helper, why = _gate_helper(setting.python, setting.project_dir)
    tools = None
    if why is None and perfboard:
        tools, why = _perfboard_probe(setting.python, setting.project_dir)
    if why is not None:
        return None, _refuse(verb, setting.project_dir, setting.agent,
                             f"{why}; nothing was run",
                             _gate_install_help(setting.python))
    health = _get(_axi().INGEST_HEALTH_PATH)
    refusal = _gate_board_refusal(health)
    if refusal is not None:
        return None, _refuse(verb, setting.project_dir, setting.agent, refusal,
                             ["status", f"re-run {verb} on a board that decodes "
                              f"`{_GATE_STREAM_CODEC}` streams"])
    return _GateSetting(helper, health if isinstance(health, dict) else {}, tools), None


def _stream_skipped(path):
    """Every `{test, reason}` the stream at `path` reports as pending, in
    stream order: the test is the `test-end`'s name, the reason its
    `failure.message` (None when it carries none)."""
    found = []
    try:
        with open(path, encoding="utf-8", errors="replace") as handle:
            for line in handle:
                try:
                    event = json.loads(line)
                except ValueError:
                    continue
                if not (isinstance(event, dict)
                        and event.get("event") == "test-end"
                        and event.get("status") == "pending"):
                    continue
                failure = event.get("failure")
                found.append({"test": event.get("name"),
                              "reason": (failure.get("message")
                                         if isinstance(failure, dict) else None)})
    except FileNotFoundError:
        return []
    except OSError as exc:
        print(f"[crucible] WARN: could not read the stream {path} ({exc}); "
              f"no skip is listed from it", file=sys.stderr)
        return []
    return found


#: How one streamed gate child is launched: its command, the directory it
#: runs in, the framework its run is opened with, what it is called in
#: warnings and logs, and what reports its checks (named in a help step).
_GateLaunch = collections.namedtuple(
    "_GateLaunch", ("cmd", "cwd", "framework", "name", "reporter"))


def _gate_launch(setting, entry):
    """The `_GateLaunch` of `entry`: a gate entry's script run as
    `<interpreter> <script>` in the script's own directory, or a perfboard
    entry's ingest run as `<interpreter> -m crucible_gate.perfboard ingest
    --document <document> --results <results> [--height-limit-mm N]
    [--netlist <netlist>]` in the project dir."""
    if entry.framework == EDA_PERFBOARD_FRAMEWORK:
        layout = entry.layout
        cmd = [setting.python, "-m", _PERFBOARD_MODULE, "ingest",
               "--document", layout.document, "--results", layout.results]
        if layout.height_limit_mm is not None:
            cmd += ["--height-limit-mm", str(layout.height_limit_mm)]
        if layout.netlist is not None:
            cmd += ["--netlist", layout.netlist]
        return _GateLaunch(
            cmd, setting.project_dir, EDA_PERFBOARD_FRAMEWORK,
            f"perfboard ingest of {os.path.basename(layout.document)}",
            f"the {_PERFBOARD_MODULE} ingest of {layout.document}")
    return _GateLaunch([setting.python, entry.script],
                       os.path.dirname(entry.script), EDA_GATE_FRAMEWORK,
                       os.path.basename(entry.script), entry.script)


def _gate_subject(verb, launch):
    """What a gate run's no-report warning says ran."""
    return f"{verb} gate script {launch.name}"


def _gate_ran_nothing(verb, launch):
    """The shared close's zero-discovery reading for a gate script: one that
    wrote no event and exited 0 ran nothing, answered `(warning, help
    step)`; any other exit is None."""
    def reading(result):
        if result.returncode != 0:
            return None
        warning = _axi().no_report_warning(
            _gate_subject(verb, launch), _GATE_STREAM_FILE, 0,
            result.stdout or "")
        return warning, (f"have {launch.reporter} report its checks through "
                         f"crucible_gate's check() and skip()")
    return reading


def _file_gate_run(verb, setting, entry, launch, tier, run_id, result, held,
                   stream_path, narrator, timing, warnings):
    """File the finished gate child `result` of run `run_id` through the
    shared streamed-run close, its envelope kept rather than written (one
    envelope states every entry). Returns its `_PytestRun`."""
    print(f"[crucible] {launch.name} exit={result.returncode}",
          file=sys.stderr)
    said = {}

    def keep(ok, fields, found, _line, **_echo):
        said.update(ok=ok, fields=fields, warnings=found)

    def keep_filed(resp, _help, found, ok):
        said.update(ok=ok, resp=resp, warnings=found)

    _axi().close_streamed_run(
        verb, result, run_id=run_id, held=held, stream_path=stream_path,
        stack=_STACK, framework=launch.framework, post_fn=_post,
        project_key=setting.project_key, agent_id=setting.agent, tier=tier,
        context=setting.context, release=setting.release, warnings=warnings,
        emit=keep, emit_ingest=keep_filed, ran_nothing_through_emit=True,
        ingest_compile=lambda ran: _file_compile(
            setting, run_id, ran,
            f"{launch.reporter} exited {ran.returncode} having written no "
            f"event and printed nothing") and None,
        no_report_warning=lambda ran: _axi().no_report_warning(
            _gate_subject(verb, launch), _GATE_STREAM_FILE, ran.returncode,
            ran.stdout or ""),
        zero_discovery=_gate_ran_nothing(verb, launch), narrator=narrator,
        codec=_GATE_STREAM_CODEC,
        close_warnings=_axi().unit_run_wall_vs_cpu_warnings(tier, _STACK,
                                                             timing))
    skipped = _stream_skipped(stream_path)
    found = list(said.get("warnings") or [])
    resp = said.get("resp")
    if resp is None:
        error = (said.get("fields") or {}).get("error")
        return _PytestRun(entry.key, VERDICT_FAIL, None,
                          {"ok": False, "error": error} if error else None,
                          found, skipped, False)
    filed = bool(resp.get("ok")) and said.get("ok") is not False
    return _PytestRun(entry.key, _filed_verdict(resp) if filed else VERDICT_FAIL,
                      _figures(resp), resp, found + _board_warnings(resp),
                      skipped, filed)


def _run_gate(verb, setting, gate, entry, tier):
    """One streamed gate child's run (a gate entry's script, or a perfboard
    entry's ingest, as `_gate_launch` states it): opened under `tier` with
    the entry's framework before the child is spawned, headless, its stream
    relayed to the open run and the run closed through the shared
    streamed-run close. A signal while it runs aborts the run, which keeps
    what it streamed; a signal while it is being closed is held until the
    close is done. Returns its `_PytestRun`."""
    launch = _gate_launch(setting, entry)
    stream_path = os.path.join(setting.reports_dir, _GATE_STREAM_FILE)
    with contextlib.suppress(FileNotFoundError):
        os.remove(stream_path)
    run_id, warnings = _axi().open_run(
        _post, setting.project_key, setting.agent, _STACK, tier=tier,
        context=setting.context, release=setting.release,
        framework=launch.framework)
    warnings = list(warnings)
    env = _headless_env(setting.python)
    relay = narrator = None
    if run_id:
        env[_GATE_STREAM_VAR] = stream_path
        relay, narrator = _axi().start_stream_relay(
            _post, _axi().narration_poster(_post, setting.project_key,
                                           setting.agent, setting.identity),
            setting.project_key, setting.agent, run_id, stream_path,
            _GATE_STREAM_CODEC, _axi()._ingest_body_limit(gate.health))
    cmd = launch.cmd
    print(f"[crucible] running: {' '.join(cmd)}", file=sys.stderr)
    filed = None
    try:
        with _axi().abandon_trap(run_id) as trap:
            with (_axi().hermetic_wrap(cmd, env, enabled=setting.hermetic,
                                       project_dir=setting.project_dir)
                  as wrapped,
                  _axi().ChildRunTiming() as timing):
                result = _axi().run_streamed(
                    wrapped.cmd, launch.cwd, wrapped.env,
                    setting.log, None, capture=True)
            with trap.held():
                held = relay.finish(_STREAM_FINISH_SECONDS)[0] if relay else 0
                relay = None
                filed = _file_gate_run(verb, setting, entry, launch, tier,
                                       run_id, result, held, stream_path,
                                       narrator, timing, warnings)
    except _axi().RunAbandoned as abandoned:
        if filed is not None:
            return filed._replace(signum=abandoned.signum, run_id=run_id)
        if relay is not None:
            # What the script streamed before the signal reaches the board
            # before the run is aborted.
            relay.finish(_INTERRUPTED_FINISH_SECONDS)
        closing = ([_axi().abort_run(_post, setting.project_key, setting.agent,
                                     run_id,
                                     _axi().SIGNAL_ABORT_REASON.format(
                                         signame=_signal_name(abandoned.signum)))]
                   if run_id is not None else [])
        return _PytestRun(entry.key, VERDICT_FAIL, None, None,
                          warnings + closing, _stream_skipped(stream_path),
                          False, signum=abandoned.signum, run_id=run_id)
    except BaseException:
        if relay is not None:
            relay.finish(0)
        raise
    return filed


# ── the deck runs: one ngspice run per deck, read against its bounds ────────

#: The executable a deck runs under, found on the child's `PATH`, and the
#: flag that runs a deck in batch mode.
_NGSPICE = "ngspice"
_NGSPICE_BATCH_FLAG = "-b"
#: A deck's own case: it passes when ngspice exits 0.
_RUNS_CASE = "runs"
#: How many lines of ngspice's stderr the failing `runs` case carries.
_RUNS_STDERR_LINES = 20
#: The file ngspice's stdout is written to in the run's reports dir, by deck
#: stem; a stem is unique among a project's decks.
_NGSPICE_STDOUT_FILE = "{stem}.ngspice.stdout"
#: One measurement line of ngspice's stdout: a name, `=`, and a value in
#: exponent form, anything after it ignored.
_MEAS_LINE = re.compile(
    r"^\s*(?P<name>\S+)\s*=\s*(?P<value>[-+]?\d+(?:\.\d*)?[eE][-+]?\d+)(?=\s|$)")
#: An open bound side, as a failing case's message writes it.
_OPEN_MIN = "-inf"
_OPEN_MAX = "inf"

#: What every deck run of one invocation shares: the `ngspice` found on the
#: child's `PATH`, `[eda.ngspice] env` as `(name, value)` pairs, and the
#: board's ingest body limit its relay batches within.
_DeckSetting = collections.namedtuple(
    "_DeckSetting", ("binary", "env", "batch_limit"))


class _NoNgspice(_axi().DeclarationRefused):
    """The shared declaration-refused hard stop, for a verb about to run a
    deck while no ngspice is on the PATH its children get: raised before
    any run opens, so nothing is posted."""

    def __init__(self, path):
        super().__init__(
            f"{_NGSPICE} is not on the PATH every eda child gets ({path}), "
            f"so no [[{_EDA_TABLE}.{_NGSPICE_TABLE}.{_DECKS_FIELD}]] deck "
            f"can run; nothing was run",
            [f"install {_NGSPICE} so it is on the PATH, or into the "
             f"declared interpreter's venv bin/, then re-run", "status"])


def _deck_setting(verb, setting, gate, ngspice_env):
    """The `_DeckSetting` of a verb about to run a deck, checked once
    before any run opens: `ngspice` found on the PATH its child gets
    (`_headless_env`, venv-first, with `ngspice_env` set over it), else
    `_NoNgspice` is raised; then the board's health -- the gate setting's
    when a gate entry already read it, else read here -- which must decode
    the deck's stream. `(_DeckSetting, None)`, or `(None, exit)` once a
    refusal was written; nothing is posted either way."""
    env = _headless_env(setting.python)
    env.update(ngspice_env)
    binary = shutil.which(_NGSPICE, path=env.get("PATH", ""))
    if binary is None:
        raise _NoNgspice(env.get("PATH", ""))
    if gate is not None:
        health = gate.health
    else:
        health = _get(_axi().INGEST_HEALTH_PATH)
        refusal = _gate_board_refusal(health)
        if refusal is not None:
            return None, _refuse(
                verb, setting.project_dir, setting.agent, refusal,
                ["status", f"re-run {verb} on a board that decodes "
                 f"`{_GATE_STREAM_CODEC}` streams"])
        health = health if isinstance(health, dict) else {}
    return _DeckSetting(binary, tuple(ngspice_env),
                        _axi()._ingest_body_limit(health)), None


class _EventsWriter:
    """A deck run's `crucible-events` stream: one JSON event per line,
    appended to the file at `path` and flushed as each is written, so the
    run's relay sends each as it lands."""

    def __init__(self, path):
        self.path = path

    def write(self, event):
        """Append `event` as one line."""
        with open(self.path, "a", encoding="utf-8") as handle:
            handle.write(json.dumps(event) + "\n")


def _deck_values(stdout):
    """Each measurement ngspice printed in `stdout`, by its name lowercased:
    the value text of the FIRST line anywhere in it that matches
    `_MEAS_LINE`. A value not in exponent form is no measurement."""
    values = {}
    for line in stdout.splitlines():
        match = _MEAS_LINE.match(line)
        if match:
            values.setdefault(match.group("name").lower(), match.group("value"))
    return values


def _failed_measure_detail(name, stderr):
    """ngspice's `Error: measure  <name> …` line, stripped, when its stderr
    says the `.meas` of `name` `failed!`; else None."""
    lines = stderr.splitlines()
    failed = re.compile(
        rf"^\s*\.meas\S*\s+\S+\s+{re.escape(name)}\s.*failed!", re.IGNORECASE)
    if not any(failed.match(line) for line in lines):
        return None
    error = re.compile(rf"^\s*Error:\s*measure\s+{re.escape(name)}(?=\s|$)",
                       re.IGNORECASE)
    return next((line.strip() for line in lines if error.match(line)), None)


def _bound_side(value, open_side):
    """One bound side as a failing case's message writes it."""
    return open_side if value is None else str(value)


def _deck_cases(deck, exit_code, stdout, stderr):
    """The cases of one deck's run, `runs` first and then each declared
    measurement in declared order, as `(name, failure message or None)`.
    `runs` passes on exit 0; on any other exit it fails with ngspice's
    stderr, stripped and capped at `_RUNS_STDERR_LINES` lines, and every
    measurement is not measured. A measurement passes within its bounds,
    inclusive, its value read by `_deck_values`; else it fails out of
    bounds or not measured, the `failed!` detail appended when there is
    one."""
    if exit_code != 0:
        detail = "\n".join(stderr.strip().splitlines()[:_RUNS_STDERR_LINES])
        return [(_RUNS_CASE, detail or f"{_NGSPICE} exited {exit_code}")] + [
            (bound.name, f"{bound.name} was not measured")
            for bound in deck.bounds]
    values = _deck_values(stdout)
    cases: list[tuple[str, str | None]] = [(_RUNS_CASE, None)]
    for bound in deck.bounds:
        text = values.get(bound.name.lower())
        if text is None:
            message = f"{bound.name} was not measured"
            detail = _failed_measure_detail(bound.name, stderr)
            cases.append((bound.name,
                          f"{message}: {detail}" if detail else message))
            continue
        value = float(text)
        if ((bound.min is None or value >= bound.min)
                and (bound.max is None or value <= bound.max)):
            cases.append((bound.name, None))
            continue
        cases.append((bound.name,
                      f"{bound.name} = {text} outside "
                      f"[{_bound_side(bound.min, _OPEN_MIN)}, "
                      f"{_bound_side(bound.max, _OPEN_MAX)}]"))
    return cases


def _write_deck_cases(events, entry, cases):
    """Stream each of `cases` as a `test-end` under the deck's declared
    path, then the run's `run-end`, printing one summary line per case to
    stderr; no passing case's value is printed or streamed."""
    deck = entry.deck
    failed = 0
    for name, message in cases:
        event = {"event": "test-end", "name": name, "suite": deck.declared,
                 "status": "fail" if message else "pass"}
        if message:
            event["failure"] = {"message": message}
            failed += 1
        events.write(event)
        print(f"[crucible] {deck.declared} {name}: "
              f"{'fail' if message else 'pass'}", file=sys.stderr)
    events.write({"event": "run-end", "total": len(cases),
                  "passed": len(cases) - failed, "failed": failed,
                  "pending": 0})


def _read_text(path):
    """The text of the file at `path`, empty when there is none."""
    try:
        with open(path, encoding="utf-8", errors="replace") as handle:
            return handle.read()
    except FileNotFoundError:
        return ""


def _file_deck_run(verb, setting, entry, tier, run_id, result, held,
                   stream_path, narrator, timing, warnings):
    """Close the finished deck run `run_id` through the shared streamed-run
    close, its `raw` ngspice's stderr and its `runnerExit` ngspice's exit,
    its envelope kept rather than written (one envelope states every
    entry). Returns its `_PytestRun`."""
    said = {}

    def keep(ok, fields, found, _line):
        said.update(ok=ok, fields=fields, warnings=found)

    def keep_filed(resp, _help, found, ok):
        said.update(ok=ok, resp=resp, warnings=found)

    subject = f"{verb} {_NGSPICE} deck {entry.deck.declared}"
    _axi().close_streamed_run(
        verb, result, run_id=run_id, held=held, stream_path=stream_path,
        stack=_STACK, framework=EDA_NGSPICE_FRAMEWORK, post_fn=_post,
        project_key=setting.project_key, agent_id=setting.agent, tier=tier,
        context=setting.context, release=setting.release, warnings=warnings,
        emit=keep, emit_ingest=keep_filed, ran_nothing_through_emit=True,
        ingest_compile=None,
        no_report_warning=lambda ran: _axi().no_report_warning(
            subject, _GATE_STREAM_FILE, ran.returncode, ran.stdout or ""),
        narrator=narrator, codec=_GATE_STREAM_CODEC,
        close_warnings=_axi().unit_run_wall_vs_cpu_warnings(tier, _STACK,
                                                             timing))
    found = list(said.get("warnings") or [])
    resp = said.get("resp")
    if resp is None:
        error = (said.get("fields") or {}).get("error")
        return _PytestRun(entry.key, VERDICT_FAIL, None,
                          {"ok": False, "error": error} if error else None,
                          found, [], False)
    filed = bool(resp.get("ok")) and said.get("ok") is not False
    return _PytestRun(entry.key, _filed_verdict(resp) if filed else VERDICT_FAIL,
                      _figures(resp), resp, found + _board_warnings(resp),
                      [], filed)


def _run_deck(verb, setting, entry, tier, decks):
    """One `eda-ngspice` entry's run: opened under `tier` before ngspice is
    spawned, its `run-start` (1 + the declared measurements) streamed
    first and relayed in batches within `decks.batch_limit`, then
    `<decks.binary> -b <deck file name>` run in the deck's directory,
    headless, with `decks.env` (`[eda.ngspice] env`) set over its
    environment before the hermetic wrap, its stdout written to a file in
    the reports dir and its stderr echoed. Once ngspice exits its stdout is
    read against the deck's bounds (`_deck_cases`), each case streamed under
    the declared deck path, and the run closed through the shared
    streamed-run close. A signal while ngspice runs takes its process group
    down and aborts the run, which holds its `run-start` and no case; a
    signal while the run is being closed is held until the close is done.
    Returns its `_PytestRun`."""
    deck = entry.deck
    stem = os.path.basename(deck.path)[:-len(_DECK_SUFFIX)]
    stream_path = os.path.join(setting.reports_dir, _GATE_STREAM_FILE)
    stdout_path = os.path.join(setting.reports_dir,
                               _NGSPICE_STDOUT_FILE.format(stem=stem))
    for stale in (stream_path, stdout_path):
        with contextlib.suppress(FileNotFoundError):
            os.remove(stale)
    run_id, warnings = _axi().open_run(
        _post, setting.project_key, setting.agent, _STACK, tier=tier,
        context=setting.context, release=setting.release,
        framework=EDA_NGSPICE_FRAMEWORK)
    warnings = list(warnings)
    events = _EventsWriter(stream_path)
    events.write({"event": "run-start", "total": 1 + len(deck.bounds)})
    relay = narrator = None
    if run_id:
        relay, narrator = _axi().start_stream_relay(
            _post, _axi().narration_poster(_post, setting.project_key,
                                           setting.agent, setting.identity),
            setting.project_key, setting.agent, run_id, stream_path,
            _GATE_STREAM_CODEC, decks.batch_limit)
    env = _headless_env(setting.python)
    # `[eda.ngspice] env` is set over ngspice's environment alone, before
    # the hermetic wrap, which keeps it.
    env.update(decks.env)
    cmd = [decks.binary, _NGSPICE_BATCH_FLAG, os.path.basename(deck.path)]
    print(f"[crucible] running: {' '.join(cmd)} ({deck.declared})",
          file=sys.stderr)
    filed = None
    try:
        with _axi().abandon_trap(run_id) as trap:
            with (_axi().hermetic_wrap(cmd, env, enabled=setting.hermetic,
                                       project_dir=setting.project_dir)
                  as wrapped,
                  _axi().ChildRunTiming() as timing):
                result = _axi().run_streamed(
                    wrapped.cmd, os.path.dirname(deck.path), wrapped.env,
                    setting.log, None, capture=True, stdout_path=stdout_path)
            with trap.held():
                print(f"[crucible] {_NGSPICE} {deck.declared} "
                      f"exit={result.returncode}", file=sys.stderr)
                _write_deck_cases(events, entry, _deck_cases(
                    deck, result.returncode, _read_text(stdout_path),
                    result.stdout or ""))
                held = relay.finish(_STREAM_FINISH_SECONDS)[0] if relay else 0
                relay = None
                filed = _file_deck_run(verb, setting, entry, tier, run_id,
                                       result, held, stream_path, narrator,
                                       timing, warnings)
    except _axi().RunAbandoned as abandoned:
        if filed is not None:
            return filed._replace(signum=abandoned.signum, run_id=run_id)
        if relay is not None:
            # The `run-start` streamed before the signal reaches the board
            # before the run is aborted.
            relay.finish(_INTERRUPTED_FINISH_SECONDS)
        closing = ([_axi().abort_run(_post, setting.project_key, setting.agent,
                                     run_id,
                                     _axi().SIGNAL_ABORT_REASON.format(
                                         signame=_signal_name(abandoned.signum)))]
                   if run_id is not None else [])
        return _PytestRun(entry.key, VERDICT_FAIL, None, None,
                          warnings + closing, [], False,
                          signum=abandoned.signum, run_id=run_id)
    except BaseException:
        if relay is not None:
            relay.finish(0)
        raise
    return filed


def _signal_name(signum):
    """The name of the signal `signum` (`SIGTERM`)."""
    return signal.Signals(signum).name


def _verdict_of(runs):
    """The verdict of several runs: `fail` if any failed, `skip` if every one
    is a skip, else `pass`."""
    verdicts = [run.verdict for run in runs]
    if not verdicts or VERDICT_FAIL in verdicts:
        return VERDICT_FAIL
    if all(v == VERDICT_SKIP for v in verdicts):
        return VERDICT_SKIP
    return VERDICT_GREEN


def _summed_figures(runs):
    """The sum of the runs' filed figures; a figure no run filed is None."""
    summed = {}
    for key in _axi().RUN_FIGURE_KEYS:
        values = [run.figures[key] for run in runs
                  if run.figures is not None and run.figures.get(key) is not None]
        summed[key] = sum(values) if values else None
    return summed


def _run_warnings(preflight, runs):
    """An envelope's warnings: the pre-flight's, then each run's, one
    `tier-skipped` per run whose every test was skipped, and each code a run
    carries without detail of its own (`subtests-uncounted`) once."""
    warnings = list(preflight)
    once = {"subtests-uncounted"}
    seen = set()
    for run in runs:
        for warning in run.warnings:
            code = warning.get("code")
            if code in once:
                if code in seen:
                    continue
                seen.add(code)
            warnings.append(warning)
        if run.verdict == VERDICT_SKIP:
            total = run.figures.get("total") if run.figures else None
            warnings.append({"code": _TIER_SKIPPED_CODE,
                             "detail": f"{run.key}: all {total} tests skipped"})
    return warnings


def _runs_help(verb, signalled):
    """The next steps after a run verb: the verb's own, unless a signal
    ended a run that was not filed, which is then left to settle."""
    if signalled is not None and not signalled.filed:
        return _axi().run_left_open_help()
    return _axi().HELP_STEPS.get(verb, ["status"])


def _emit_runs(verb, setting, preflight, runs, *, keyed, gate=None):
    """The ONE envelope of a run verb over its pytest `runs`: the summed
    `run` block, its `verdict`, `entries[]` (when `keyed`: one per entry
    run), every filed run's event, and the skipped tests listed up to
    `SKIPPED_LIST_LIMIT`. A signal that ended a run names it, and the exit is
    128+signal; otherwise the exit is 1 on `fail` and 0 otherwise. With a
    `gate`, its probed `crucible_gate` is stated as `gateHelper` and, for a
    perfboard run, the installed tools as `tools: {perfboardStudio, skidl}`."""
    verdict = _verdict_of(runs)
    signalled = next((run for run in runs if run.signum is not None), None)
    skipped = [item for run in runs for item in run.skipped]
    fields = {"run": _summed_figures(runs),
              "help": _runs_help(verb, signalled),
              "verdict": verdict}
    if gate is not None:
        fields["gateHelper"] = gate.helper
        if gate.tools is not None:
            fields["tools"] = gate.tools
    if keyed:
        fields["entries"] = [
            {"key": run.key, "verdict": run.verdict,
             **{k: (run.figures or {}).get(k)
                for k in ("passed", "failed", "pending")},
             "event": (run.resp or {}).get("event") if run.filed else None}
            for run in runs]
    fields["events"] = _axi().filed_run_events()
    fields["skipped"] = skipped[:SKIPPED_LIST_LIMIT]
    fields["skippedNotListed"] = max(0, len(skipped) - SKIPPED_LIST_LIMIT)
    if signalled is not None:
        fields["signal"] = _signal_name(signalled.signum)
        if signalled.run_id is not None:
            fields["runId"] = signalled.run_id
        # This envelope is the exit's one report of the signal: a later one
        # landing on the gated bracket's closing removal is not reported again.
        _axi().note_gated_signal_reported()
    errors = [run.resp.get("error") for run in runs
              if run.resp is not None and run.resp.get("error") is not None]
    if errors:
        fields["error"] = errors[0]
    filed = [run.resp for run in runs if run.filed]
    ok = signalled is None and all(run.filed for run in runs)
    _emit_axi(verb, ok, fields,
              _axi_context(setting.project_dir, agent_id=setting.agent,
                           cycle_id=_axi().echoed_cycle_id(filed[-1])
                           if filed else _AXI_UNSET),
              _run_warnings(preflight, runs),
              f"{verb}: ok={ok} verdict={verdict}")
    if signalled is not None:
        return 128 + signalled.signum
    return 1 if verdict == VERDICT_FAIL else 0


def _run_entries(verb, args, entries, tier):
    """A tier verb's run: each of `entries` its own run (a pytest run over
    its paths, its gate script's run, or its deck's ngspice run), filed
    under `tier`, in key order. pytest is probed only when an `eda-pytest`
    entry runs; with a gate entry its `crucible_gate` and the board, and
    with a deck `ngspice` and the board, are checked before any run opens.
    A signal stops the entries still to run. One envelope states them all."""
    setting, preflight, gate, decks, refused = _gate_entries_setting(
        verb, args, entries)
    if refused is not None:
        return refused
    with _gated_run(verb, args, setting) as setting:
        return _run_entries_in(verb, setting, preflight, entries, tier, gate,
                               decks)


def _run_entries_in(verb, setting, preflight, entries, tier, gate=None,
                    decks=None):
    """`_run_entries` once its setting resolved: each entry its own run, in
    order, a signal stopping the rest; one envelope states them. `gate` is
    the checked gate setting when a gate entry is among them; `decks` the
    checked deck setting when a deck is."""
    runs = []
    for entry in entries:
        if entry.framework in _STREAMED_FRAMEWORKS:
            run = _run_gate(verb, setting, gate, entry, tier)
        elif entry.framework == EDA_NGSPICE_FRAMEWORK:
            run = _run_deck(verb, setting, entry, tier, decks)
        else:
            run = _run_pytest(verb, setting, entry.key, list(entry.paths),
                              tier)
        runs.append(run)
        if run.signum is not None:
            break
    if gate is not None and not any(
            entry.framework == EDA_PERFBOARD_FRAMEWORK for entry in entries):
        # `tools` is a perfboard run's: a gate setting shared with a
        # perfboard entry (a pre-merge gate's suites) states none on an
        # envelope that runs no perfboard entry.
        gate = gate._replace(tools=None)
    return _emit_runs(verb, setting, preflight, runs, keyed=True, gate=gate)


def _run_selection(verb, args, selection, tier):
    """One pytest run over `selection`, filed under `tier` (None: no tier),
    stated in one envelope."""
    setting, preflight, refused = _run_setting(verb, args)
    if refused is not None:
        return refused
    with _gated_run(verb, args, setting) as setting:
        run = _run_pytest(verb, setting, verb, list(selection), tier)
        return _emit_runs(verb, setting, preflight, [run], keyed=False)


@contextlib.contextmanager
def _gated_run(verb, args, setting):
    """The shared gated-run bracket around a run verb's runs, entered once
    every refusal before them has passed: it opens the run's identity (bound
    to `--cycle` when given) before any run opens, and removes it on the way
    out only when this run created it. Yields `setting` carrying that
    identity, which every run's narration observes."""
    with _axi().gated_run(setting.project_dir, setting.agent,
                          getattr(args, "cycle", None),
                          f"gated {verb} run starting",
                          open_fn=_open_gate_identity,
                          close_fn=_close_gate_identity) as identity:
        yield setting._replace(identity=identity)


# ── verbs ────────────────────────────────────────────────────────────────────


def cmd_register(args):
    """Register / heartbeat. `--cycle` binds the agent to an ACTIVE cycle of
    an OPEN plan; the server REQUIRES it for TDD roles. Delegates to the
    shared implementation, which owns the runtime identity hard stop."""
    return _axi().cmd_register(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_unregister(args):
    """Remove this agent's row (journals an 'unregistered' lifecycle event).
    Delegates to the shared implementation."""
    return _axi().cmd_unregister(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_test(args):
    """One pytest run over `--tests` (paths or node ids), filed under no
    tier. Without `--tests` it is refused, naming the tier verbs."""
    verb = "test"
    agent = _agent_id(args)
    project_dir = _resolve_project_dir(args.project_dir)
    _declaration(args)
    if not getattr(args, "tests", None):
        return _refuse(
            verb, project_dir, agent,
            "test runs the paths or node ids --tests names, and none was given; "
            "nothing was run",
            ["name them: test --tests <path-or-node-id> …",
             "or run a tier verb: " + ", ".join(f"`{tier} --agent <agentId>`" for tier in
                                               (*_entry_tiers(), "regression")),
             "scope — what the scoped gate would run"])
    return _run_selection(verb, args, args.tests, None)


def _gate_entries_setting(verb, args, entries):
    """The run setting of a verb about to run `entries`: an interpreter
    required unless every one is a deck (a deck spawns ngspice, never the
    project's interpreter), pytest probed only when an `eda-pytest` entry
    is among them, `crucible_gate` and the board checked when a gate entry
    is, and `ngspice` and the board checked when a deck is
    (`_deck_setting`). Returns `(setting, preflight, gate, decks, None)`,
    or `(None, None, None, None, exit)` once a refusal was written. An
    `eda-perfboard` entry among them also has `crucible_gate.perfboard`
    probed."""
    gates = [e for e in entries if e.framework in _STREAMED_FRAMEWORKS]
    decks = [e for e in entries if e.framework == EDA_NGSPICE_FRAMEWORK]
    setting, preflight, refused = _run_setting(
        verb, args, needs_pytest=len(gates) + len(decks) < len(entries),
        needs_interpreter=not decks or len(decks) < len(entries))
    if refused is not None:
        return None, None, None, None, refused
    gate = None
    if gates:
        gate, refused = _gate_preflight(
            verb, setting,
            perfboard=any(e.framework == EDA_PERFBOARD_FRAMEWORK
                          for e in gates))
        if refused is not None:
            return None, None, None, None, refused
    deck_setting = None
    if decks:
        deck_setting, refused = _deck_setting(
            verb, setting, gate, _declaration(args).ngspice_env)
        if refused is not None:
            return None, None, None, None, refused
    return setting, preflight, gate, deck_setting, None


def cmd_regression(args):
    """Every eda entry under `regression` (`e2e` included): the paths of
    every `eda-pytest` entry as one run keyed `regression`, when there is
    one, and each `eda-gate` script, `eda-perfboard` layout and
    `eda-ngspice` deck as a run of its own, keyed by its entry. pytest is
    probed only when an `eda-pytest` entry is declared. A signal stops the
    runs still to come. One envelope states them all; refused when the
    project declares no eda entry."""
    verb = "regression"
    declaration = _declaration(args)
    if not declaration.entries:
        raise _NoEdaEntry(verb, declaration)
    setting, preflight, gate, decks, refused = _gate_entries_setting(
        verb, args, declaration.entries)
    if refused is not None:
        return refused
    selection = []
    for entry in declaration.entries:
        if (entry.framework not in _STREAMED_FRAMEWORKS
                and entry.framework != EDA_NGSPICE_FRAMEWORK):
            selection += [path for path in entry.paths
                          if path not in selection]
    with _gated_run(verb, args, setting) as setting:
        runs = []
        if selection:
            runs.append(_run_pytest(verb, setting, verb, selection, verb))
        for entry in declaration.entries:
            if runs and runs[-1].signum is not None:
                break
            if entry.framework in _STREAMED_FRAMEWORKS:
                runs.append(_run_gate(verb, setting, gate, entry, verb))
            elif entry.framework == EDA_NGSPICE_FRAMEWORK:
                runs.append(_run_deck(verb, setting, entry, verb, decks))
        return _emit_runs(verb, setting, preflight, runs, keyed=True,
                          gate=gate)


def _gate_scope_inputs(args):
    """What this client's gate scopes by, handed both to `pre-merge-gate`
    and to `scope`, so the two answer from one place."""
    return {"surface": _TIER_DECLARATION_SURFACE, "stack": _STACK,
            "project_dir": lambda: _resolve_project_dir(args.project_dir)}


def cmd_scope(args):
    """What `pre-merge-gate --scope` would select for the current change,
    with nothing run and nothing filed. Delegates to the shared
    implementation."""
    return _axi().answer_gate_scope(
        args, project_key_fn=lambda a: _project_key(
            _resolve_project_dir(getattr(a, "project_dir", None))),
        **_gate_scope_inputs(args))


def cmd_pre_merge_gate(args):
    """ORCHESTRATOR pre-merge gate, its outcome recorded as the gate's
    milestone. After the shared refusal of a scoped gate that cannot run as
    asked, it composes the declared suites through the shared
    `gate_regression`: each eda entry is a suite of its own, run as its tier
    verb runs it and filed under its tier (a pytest run over its paths, or
    its gate script's or layout ingest's run); `e2e` is listed and
    excluded; `--suites` scopes it to the entries named. pytest is probed
    only when a suite in scope is an `eda-pytest` entry, and `crucible_gate`
    and the board are checked when one is an `eda-gate` or `eda-perfboard`
    entry. There is no whole-suite run.

    Its stages come first, on every gate, scoped or not: its check stage
    when the project maps `netlist = "skidl"` (`_check_stage`), then its
    drc stage when it maps `drc = "kicad"` (`_drc_stage`). A failing stage
    stops the gate there; under `--hermetic` each stage's children run
    inside the hermetic wrap. `--skip-check` and `--skip-drc` skip them. A
    capability the project does not map gives no stage, and nothing is said
    of it. A project that declares no eda entry gates on its stages alone,
    with no interpreter needed when it runs no check; one left with no
    stage and no entry is refused, recording nothing."""
    _axi().refuse_unrunnable_scoped_gate(
        args, get=_get,
        project_key=lambda: _project_key(_resolve_project_dir(args.project_dir)),
        **_gate_scope_inputs(args))
    verb = "pre-merge-gate"
    agent = _agent_id(args)
    project_dir = _resolve_project_dir(args.project_dir)
    declaration = _declaration(args)
    mapped = {_CHECK_STAGE: bool(declaration.skidl),
              _DRC_STAGE: bool(declaration.kicad)}
    skips = {_CHECK_STAGE: bool(getattr(args, "skip_check", False)),
             _DRC_STAGE: bool(getattr(args, "skip_drc", False))}
    stages = [s for s in _GATE_STAGES if mapped[s] and not skips[s]]
    if not declaration.entries and not stages:
        raise _NoEdaEntry(
            verb, declaration,
            skipped=[_GATE_STAGES[s] for s in _GATE_STAGES if mapped[s]],
            gate=True)
    entries = {entry.key: entry for entry in declaration.entries}
    named = _axi().scoped_gate_targets(args)
    in_scope = [
        entries[suite.target]
        for suite in _axi().declared_gate_suites(
            args, _TIER_DECLARATION_SURFACE, _STACK)
        if suite.gated and suite.target in entries
        and (named is None or suite.target in named)]
    check_warnings = []
    if stages:
        # Each stage files from its first failure, so an unattributed gate is
        # refused before any stage runs.
        _refuse_unattributed(args, project_dir, agent)
    for stage in stages:
        run_stage = _check_stage if stage == _CHECK_STAGE else _drc_stage
        _axi().gate_log_stage(stage)
        warnings, stopped = run_stage(verb, args, project_dir, agent,
                                      check_warnings)
        if stopped is not None:
            return stopped
        check_warnings = warnings
    if not declaration.entries:
        # A project with stages and no entry: its last passing stage is the
        # gate's verdict, and its next step is the one every passing gate
        # names.
        _emit_axi(verb, True,
                  {"stage": stages[-1],
                   "help": _axi().run_help(verb, True, 0, _base_url())},
                  _axi_context(project_dir, agent_id=agent),
                  list(check_warnings),
                  f"{verb}: ok=True — the {stages[-1]} stage passed; no eda "
                  f"entry to run")
        return 0
    # Only the suites that will run are probed for: a gate whose every entry
    # is excluded probes nothing.
    setting, preflight, gate, decks, refused = _gate_entries_setting(
        verb, args, in_scope)
    if refused is not None:
        # Refused before any suite ran: the gate records nothing.
        return _axi().refuse_before_suites(refused)

    def run_suite(suite):
        entry = entries[suite.target]
        # The check stage's warnings ride each suite's envelope, whose
        # warnings the gate's own envelope adopts.
        return _run_entries_in(entry.tier, setting,
                               [*(preflight or ()), *check_warnings],
                               (entry,),
                               entry.tier, gate, decks)

    def whole_suite():
        raise RuntimeError("an eda gate has no whole-suite run: every eda "
                           "suite runs under a framework of its own")

    # One identity for the whole gate: opened before its first suite and
    # removed once, after its milestone, which is posted inside the bracket.
    with _gated_run(verb, args, setting) as setting:
        code = _axi().gate_regression(
            args, surface=_TIER_DECLARATION_SURFACE, stack=_STACK, verb=verb,
            whole_suite=whole_suite, dispatch=None, run_suite=run_suite,
            whole_framework=None,
            context=_axi_context(project_dir, agent_id=agent),
            crucible_url=_base_url)
        code = _axi().record_gate_outcome_in_bracket(args, code, project_dir,
                                                     _ops())
    return code


def _check_stage(verb, args, project_dir, agent, warnings):
    """The gate's check stage: `_check_step` under the gate's attribution,
    before any suite. Returns `(warnings, None)` when the gate goes on, the
    warnings so far (`warnings`, then its own) to ride its envelope; or
    `([], exit)` once the stop was written: a failing ERC stops the gate at
    `stage: check` (`_stage_stop`). With no interpreter, `_check_step`
    raises the hard stop, recording nothing."""
    state = _check_step(args, agent)
    if state["ok"]:
        return [*warnings, *state["warnings"]], None
    return [], _stage_stop(
        verb, project_dir, agent, _CHECK_STAGE, {"erc": state["erc"]},
        state["error"], [*warnings, *state["warnings"]],
        step="ERC check", why="an ERC script failed",
        remedy="fix what each failing script's ERC reports",
        cycle_id=state["cycleId"])


def _drc_stage(verb, args, project_dir, agent, warnings):
    """The gate's drc stage: `_drc_step` under the gate's attribution, after
    its check and before any suite, `--hermetic` carried through. Returns
    as `_check_stage` does: a failing file, or no kicad-cli on the PATH its
    children get, stops the gate at `stage: drc` (`_stage_stop`). It
    resolves no interpreter of its own: a drc spawns none."""
    try:
        state = _drc_step(args, agent)
    except _NoKicadCli as missing:
        return [], _stage_stop(
            verb, project_dir, agent, _DRC_STAGE, {"drc": []},
            missing.detail, warnings, step="drc",
            why=f"{KICAD_CLI} is not on the PATH",
            remedy=f"install KiCad so {KICAD_CLI} is on the PATH")
    if state["ok"]:
        return [*warnings, *state["warnings"]], None
    return [], _stage_stop(
        verb, project_dir, agent, _DRC_STAGE, {"drc": state["drc"]},
        state["error"], [*warnings, *state["warnings"]], step="drc",
        why="a KiCad file failed its check",
        remedy="fix what each failing file's kicad-cli report states",
        cycle_id=state["cycleId"])


def _stage_stop(verb, project_dir, agent, stage, fields, error, warnings, *,
                step, why, remedy, cycle_id=_AXI_UNSET):
    """Write the stop of a gate whose `stage` failed, and return its exit:
    `stage`, the stage's own `fields` and `error`, the shared step-abort
    help (`remedy`, or the stage's skip flag to bypass) and the shared
    step-abort warning after `warnings`, its context stating `cycle_id`, the
    cycle the board answered the stage's filing with. No tier run is opened
    and no pytest runs."""
    flag, _named = _GATE_STAGES[stage]
    print(f"[crucible] pre-merge gate FAILED at the {step} stage — skipped "
          f"every suite. Fix it first (or {flag} to bypass).",
          file=sys.stderr)
    _emit_axi(verb, False,
              {"stage": stage, **fields, "error": error,
               "help": _axi().gate_step_abort_help(
                   verb, f"{remedy} (or {flag} to bypass)")},
              _axi_context(project_dir, agent_id=agent, cycle_id=cycle_id),
              [*warnings, _axi().gate_step_abort_warning(verb, step, why)],
              f"{verb}: ok=False exit=1 — aborted at the {step} stage")
    return 1


def cmd_auto_ingest(args):
    """Ingest an already-produced reports dir: its JUnit reports are sent to
    the board for it to decode, framework eda-pytest, under no tier."""
    verb = _axi().AUTO_INGEST_VERB
    project_dir = _resolve_project_dir(args.project_dir)
    # The shared verb: a folder handed on is filed from both forms of report;
    # the default place keeps its `TEST-*.xml`.
    return _axi().auto_ingest(
        _axi().run_reports_dir(project_dir, args.reports), get_fn=_get,
        project_key=_project_key(project_dir), agent_id=args.agent,
        cycle_id=getattr(args, "cycle", None), run_context=None,
        file_reports=lambda paths, context: _axi().ingest_reports(
            _post, _get, stack=_STACK, project_key=_project_key(project_dir),
            agent_id=args.agent, codec=JUNIT_CODEC, report_paths=paths,
            context=context, framework=EDA_FRAMEWORK),
        emit=lambda ok, fields, warnings, line: _emit_axi(
            verb, ok, fields, _axi_context(project_dir, agent_id=args.agent),
            warnings, line),
        emit_run=lambda resp, warnings: _axi().emit_run_axi(
            verb, resp,
            _axi_context(project_dir, agent_id=args.agent,
                         cycle_id=_axi().echoed_cycle_id(resp)),
            _emit_axi, warnings=warnings,
            fields={"verdict": _filed_verdict(resp)}),
        names=(_axi().HANDED_ON_REPORT_NAMES if args.reports
               else (_axi().JUNIT_REPORT_GLOB,)),
        handed_on=bool(args.reports))


#: The next steps after `check`: on a pass, and on a failure.
_CHECK_PASSED_HELP = ["regression --agent <agentId>", "status"]
_CHECK_FAILED_HELP = ["fix what each failing script's ERC reports, then re-run "
                      "check --agent <agentId>", "status"]


def _erc_summary(stderr):
    """`(errors, warnings)` SKiDL's ERC summary in `stderr` states, each
    None when its line is absent. A script that runs ERC more than once
    prints one summary per run, so each count is the sum of its kind's count
    lines (any one stating errors fails the script); the clean line states 0
    of each only when no count line is present."""
    counts = {}
    for count, kind in _ERC_COUNT_LINE.findall(stderr):
        counts[kind] = counts.get(kind, 0) + int(count)
    if not counts and _ERC_CLEAN_LINE.search(stderr):
        return 0, 0
    return counts.get("error"), counts.get("warning")


def _erc_failure(exit_code, errors):
    """Why one ERC script failed, or None when it passed: a non-zero exit,
    an ERC summary stating errors, or no ERC summary at all (ERC did not
    run). Warnings never fail it."""
    if exit_code != 0:
        return f"it exited {exit_code}"
    if errors is None:
        return "it printed no ERC summary line, so ERC did not run"
    if errors > 0:
        return f"ERC found {errors} error(s)"
    return None


def _file_erc_failure(project_key, agent, context, stderr, why):
    """File one failing ERC script as a `skidl` compile run carrying its
    stderr. Returns the cycle the board answered with."""
    return _file_compile_failure(project_key, agent, context, _SKIDL_FORMAT,
                                 stderr.strip() or why)


def _file_compile_failure(project_key, agent, context, fmt, errors,
                          source=None):
    """File one failing check as a compile run of format `fmt` carrying
    `errors`, with `source` the declared file it checked when given.
    Returns the cycle the board answered with (`echoed_cycle_id`)."""
    payload = {"projectKey": project_key, "format": fmt, "errors": errors,
               "agentId": agent}
    if source is not None:
        payload["source"] = source
    if context:
        payload["context"] = context
    resp = _axi().post_ingest(_post, _axi().COMPILE_INGEST_PATH, payload,
                              stack=_STACK)
    print(f"ingest compile ({_STACK}): ok={resp.get('ok')}"
          + (f" error={resp['error']}" if resp.get("error") else ""),
          file=sys.stderr)
    return _axi().echoed_cycle_id(resp)


def _run_filing_verb(args, verb, refuse_unmapped, step, listed, passed_help,
                     failed_help):
    """The shape `check` and `drc` share, in one envelope: the declaration
    read, and `refuse_unmapped(declaration, verb)` raising for a project
    that maps no capability `verb` serves, before anything is posted; then
    `--agent`'s attribution settled, the cycle preflight, and `step(args,
    agent)` run. The envelope carries the step's `listed` entries, its
    `error` when it has one, and `passed_help` or `failed_help`; the exit is
    0 exactly when the step passed."""
    agent = getattr(args, "agent", None) or None
    project_dir = _resolve_project_dir(args.project_dir)
    project_key = _project_key(project_dir)
    refuse_unmapped(_declaration(args), verb)
    cycle_id = getattr(args, "cycle", None)
    context = _axi().cycle_context(_axi().run_context(), cycle_id)
    # A filing verb's attribution is settled first, as on every fleet
    # `check`, whether or not there is anything to check.
    if agent:
        _refuse_unattributed(args, project_dir, agent)
    preflight = _axi().preflight_cycle_warnings(
        _get, project_key, agent, cycle_id=cycle_id, context=context)
    state = step(args, agent)
    ok = state["ok"]
    fields = {listed: state[listed],
              "help": list(passed_help if ok else failed_help)}
    if state["error"]:
        fields["error"] = state["error"]
    _emit_axi(verb, ok, fields,
              _axi_context(project_dir, agent_id=agent, cycle_id=state["cycleId"]),
              [*preflight, *state["warnings"]], f"{verb}: ok={ok}")
    return 0 if ok else 1


def _refuse_without_skidl(declaration, verb):
    """Refuse `verb` at the declaration when `[eda.traits]` maps no
    `netlist = "skidl"`, naming the trait to map and the scripts to name."""
    if not declaration.skidl:
        raise _declaration_refused(
            f"[{_EDA_TABLE}.{_TRAITS_TABLE}]", _NETLIST_CAPABILITY,
            declaration.path,
            f"is not mapped, so {verb} has no SKiDL script to run: map "
            f"{_trait(_NETLIST_CAPABILITY, _SKIDL_TOOL)} there and name the "
            f"scripts in [{_EDA_TABLE}.{_SKIDL_TABLE}] {_SCRIPTS_FIELD}")


def cmd_check(args):
    """SKiDL ERC over every `[eda.skidl] scripts` script (`_check_step`),
    stated in one envelope carrying `erc[]` (`_run_filing_verb`). With
    `--agent`, each failing script is filed as a `skidl` compile run; a
    clean check files nothing. A project that maps no `netlist = "skidl"`
    in `[eda.traits]` is refused at the declaration, before anything is
    posted. The interpreter is never probed for pytest."""
    return _run_filing_verb(args, "check", _refuse_without_skidl,
                            _check_step, "erc", _CHECK_PASSED_HELP,
                            _CHECK_FAILED_HELP)


def _run_erc_script(interpreter, script, project_dir, hermetic,
                    declared_env=()):
    """One ERC script's run: `<interpreter> <script>` in the script's own
    directory, in the client's child environment (`_headless_env`) with
    `declared_env` (`[eda.skidl] env`'s pairs) set over it, inside
    the shared hermetic wrap when `hermetic` (as every suite of a
    `--hermetic` gate runs). Its stderr is relayed live and captured; its
    stdout is discarded. SIGINT/SIGTERM are trapped while it runs
    (`abandon_trap`, armed with the script, since no run is open on the
    board), so a signal takes the script's whole process group down
    (`run_streamed`) and then propagates as `RunAbandoned`, which
    `run_verb` turns into the exit's one envelope. Returns its
    `CompletedProcess`, whose `stdout` is the script's stderr."""
    env = _headless_env(interpreter)
    env.update(declared_env)
    return _run_eda_child([interpreter, script.path], env,
                          os.path.dirname(script.path), project_dir,
                          hermetic, script.path, stdout_path=os.devnull)


def _run_eda_child(cmd, env, cwd, project_dir, hermetic, subject,
                   stdout_path=None):
    """One eda child's run: `cmd` in `cwd` with `env`, inside the shared
    hermetic wrap when `hermetic`, its output relayed live and captured
    (its stdout discarded to `stdout_path` when given, else captured with
    its stderr). SIGINT/SIGTERM are trapped while it runs, naming
    `subject`, so a signal takes its process group down and propagates as
    `RunAbandoned`. Returns its `CompletedProcess`."""
    with (_axi().abandon_trap(subject),
          _axi().hermetic_wrap(cmd, env, enabled=hermetic,
                               project_dir=project_dir) as wrapped):
        return _axi().run_streamed(wrapped.cmd, cwd, wrapped.env, None,
                                   capture=True, stdout_path=stdout_path)


def _check_step(args, agent):
    """The check itself, in the step form that never emits, so each verb that
    runs it (`check`, and the gate's first stage) owns its one envelope.
    Every `[eda.skidl] scripts` script runs as `<interpreter> <script>` in its own
    directory, headless, with `[eda.skidl] env` set over the child
    environment (inside the hermetic wrap under a `--hermetic` gate;
    `_run_erc_script`), every
    script run even after one fails; each verdict is read from its exit and
    its ERC summary (`_erc_failure`), and with `agent` each failing script is
    filed as a `skidl` compile run. Each `[eda.skidl] netlists` netlist is
    read before the scripts run and judged after (`_netlist_failure`): an
    unchanged circuit has its read bytes written back, and a failing one is
    filed the same way. Returns `{ok, erc, error, warnings, cycleId}`,
    `cycleId` the cycle the board answered its last filing with.
    With no interpreter it raises the `_NoInterpreter` hard stop before any
    script runs; the interpreter is never probed for pytest. Each caller
    runs it only on a project that maps `netlist = "skidl"`, so there is
    always a script to run."""
    project_dir = _resolve_project_dir(args.project_dir)
    declaration = _declaration(args)
    project_key = _project_key(project_dir)
    context = _axi().cycle_context(_axi().run_context(),
                                   getattr(args, "cycle", None))
    state = {"ok": True, "erc": [], "error": None, "warnings": [],
             "cycleId": _AXI_UNSET}
    python = _resolve_python(args, declaration)
    if python is None:
        raise _NoInterpreter(declaration)
    interpreter = str(python)
    hermetic = bool(getattr(args, "hermetic", False))
    erc, failures = [], []
    before = [(netlist, _netlist_snapshot(netlist))
              for netlist in declaration.skidl_netlists]
    for script in declaration.skidl:
        print(f"[crucible] running: ERC {script.declared}", file=sys.stderr)
        result = _run_erc_script(interpreter, script, project_dir, hermetic,
                                 declaration.skidl_env)
        stderr = result.stdout or ""
        errors, warnings = _erc_summary(stderr)
        why = _erc_failure(result.returncode, errors)
        print(f"[crucible] ERC {script.declared} exit={result.returncode} "
              f"errors={errors} warnings={warnings}", file=sys.stderr)
        erc.append({"script": script.declared, "exit": result.returncode,
                    "errors": errors, "warnings": warnings})
        if why is None:
            continue
        failures.append(f"{script.declared}: {why}")
        if agent:
            state["cycleId"] = _file_erc_failure(project_key, agent, context,
                                                 stderr, why)
    stale = []
    for netlist, snapshot in before:
        why = _netlist_failure(netlist, snapshot)
        if why is None:
            continue
        stale.append(why)
        if agent:
            state["cycleId"] = _file_compile_failure(
                project_key, agent, context, _SKIDL_FORMAT, why)
    state.update(ok=not failures and not stale, erc=erc)
    reasons = []
    if failures:
        reasons.append(f"{len(failures)} of {len(erc)} ERC script(s) "
                       f"failed: " + "; ".join(failures))
    if stale:
        reasons.append(f"{len(stale)} of {len(before)} netlist(s) in "
                       f"[{_EDA_TABLE}.{_SKIDL_TABLE}] {_NETLISTS_FIELD} "
                       f"failed: " + "; ".join(stale))
    if reasons:
        state["error"] = "; ".join(reasons)
    return state


def _netlist_snapshot(netlist):
    """One declared netlist as read before the scripts run: `(bytes,
    (mtime_ns, inode), canonical form)`, the form None with the reason it
    could not be read beside it as `(bytes, stamp, None, why)`. A file that
    cannot be read at all -- gone since the declaration named it -- is
    `(None, None, None, why)`, a failure `_netlist_failure` returns as is."""
    try:
        with open(netlist.path, "rb") as handle:
            data = handle.read()
            stat = os.fstat(handle.fileno())
    except OSError as error:
        return None, None, None, (
            f"{netlist.declared} cannot be read before the scripts ran "
            f"({error})")
    try:
        return data, (stat.st_mtime_ns, stat.st_ino), _canonical_bytes(
            data, netlist.declared), None
    except NetlistUnreadable as error:
        return data, (stat.st_mtime_ns, stat.st_ino), None, str(error)


def _canonical_bytes(data, source):
    """`canonical_netlist` of `data`, decoded as UTF-8; bytes that do not
    decode raise `NetlistUnreadable` naming `source`."""
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError as error:
        raise NetlistUnreadable(
            f"{source} is not a KiCad netlist: it is not UTF-8 text "
            f"({error})") from error
    return canonical_netlist(text, source)


def _netlist_failure(netlist, snapshot):
    """Why one declared netlist fails the check now every script has run,
    or None when it passes: a netlist no script rewrote (its modification
    time and inode unchanged), one gone or unreadable, and one whose circuit
    differs from the one read before fail, the file left as the scripts
    left it; an unchanged circuit passes and has its read bytes written
    back, so the check leaves no date-only change."""
    data, stamp, canonical, unreadable = snapshot
    if data is None:
        return unreadable
    try:
        stat = os.stat(netlist.path)
        if (stat.st_mtime_ns, stat.st_ino) == stamp:
            return (f"{netlist.declared} was not rewritten by any script in "
                    f"[{_EDA_TABLE}.{_SKIDL_TABLE}] {_SCRIPTS_FIELD}: name "
                    f"the script that writes it there, or drop it from "
                    f"[{_EDA_TABLE}.{_SKIDL_TABLE}] {_NETLISTS_FIELD}")
        with open(netlist.path, "rb") as handle:
            written = handle.read()
    except OSError as error:
        return (f"{netlist.declared} cannot be read after the scripts ran "
                f"({error})")
    if unreadable is not None:
        return f"{unreadable}; the regenerated file stays, to commit"
    try:
        regenerated = _canonical_bytes(written, netlist.declared)
    except NetlistUnreadable as error:
        return str(error)
    if regenerated != canonical:
        return (f"{netlist.declared}: the script now produces a different "
                f"circuit than the one committed; the regenerated file "
                f"stays, as the change to commit")
    with open(netlist.path, "wb") as handle:
        handle.write(data)
    return None


# ── drc: kicad-cli over each declared KiCad file ────────────────────────────

#: The kicad-cli binary `drc` runs, found on the PATH every eda child gets.
KICAD_CLI = "kicad-cli"
#: The flags every kicad-cli check runs with: a JSON report of the errors the
#: project's own policy leaves, and exit 5 when any is left.
KICAD_CLI_FLAGS = ("--format", "json", "--severity-error",
                   "--exit-code-violations")
# kicad-cli's exit codes: a clean check, and one that found violations.
_KICAD_CLEAN_EXIT = 0
_KICAD_VIOLATIONS_EXIT = 5
# The compile format a failing kicad-cli check is filed in.
_KICAD_FORMAT = "kicad"
# A wx debug line in kicad-cli's output, never filed: `Debug: ` at the start
# of the line, after wx's optional timestamp (`09:18:05 AM IST: `). The
# board's kicad codec drops the same lines by the same rule.
_WX_DEBUG_LINE = re.compile(r"^(?:\d{1,2}:\d{2}:\d{2}[^:]*: )?Debug: ")

#: The next steps after `drc`: on a pass, and on a failure.
_DRC_PASSED_HELP = ["regression --agent <agentId>", "status"]
_DRC_FAILED_HELP = ["fix what each failing file's kicad-cli report states, "
                    "then re-run drc --agent <agentId>", "status"]


class _NoKicadCli(_axi().DeclarationRefused):
    """The shared declaration-refused hard stop, for a project that maps
    `drc = "kicad"` while no kicad-cli is on the PATH its children get:
    raised before anything is spawned or posted."""

    def __init__(self, path):
        super().__init__(
            f"{KICAD_CLI} is not on the PATH every eda child gets ({path}), "
            f"so drc cannot check the [{_EDA_TABLE}.{_KICAD_TABLE}] files; "
            f"nothing was run",
            [f"install KiCad so {KICAD_CLI} is on the PATH, or into the "
             f"declared interpreter's venv bin/, then re-run", "status"])


def _kicad_failure_text(command, exit_code, declared, output):
    """What a kicad-cli check that left no report to file is filed as: the
    line naming the command, its exit and the file, then its captured
    output with every wx debug line dropped."""
    kept = [line for line in output.splitlines()
            if not _WX_DEBUG_LINE.match(line)]
    return "\n".join([f"{KICAD_CLI} {command} exited {exit_code} on "
                      f"{declared} (error)", *kept])


def _kicad_report_text(report):
    """The text of the report at `report`, or None when it is missing or
    unreadable."""
    try:
        with open(report, encoding="utf-8") as handle:
            return handle.read()
    except (OSError, UnicodeDecodeError):
        return None


def _drc_step(args, agent):
    """The drc itself, in the step form that never emits. Every
    `[eda.kicad]` file runs, pcbs then schs, even after one fails:
    `kicad-cli pcb drc` or `kicad-cli sch erc` with `KICAD_CLI_FLAGS`,
    writing `<reports>/<i>-<stem>.<drc|erc>.json` (any report already there
    is removed first), in the project dir, headless, with `[eda.kicad] env`
    set over the child environment, inside the hermetic wrap under
    `--hermetic` (`_run_eda_child`).
    kicad-cli is found on the PATH every eda child gets (`_headless_env`);
    with none there it raises `_NoKicadCli` before anything runs. No
    interpreter is spawned. Exit 0 passes; anything else fails, and with
    `agent` is filed as one `kicad` compile run under the declared path: the
    report untouched on an exit 5 that left one, else the failure line
    (`_kicad_failure_text`). Returns `{ok, drc, error, warnings, cycleId}`,
    `cycleId` the cycle the board answered its last filing with."""
    project_dir = _resolve_project_dir(args.project_dir)
    declaration = _declaration(args)
    env = _headless_env(_resolve_python(args, declaration))
    # `[eda.kicad] env` is set over the child environment before the
    # hermetic wrap, which keeps it; it never names PATH.
    env.update(declaration.kicad_env)
    binary = shutil.which(KICAD_CLI, path=env.get("PATH", ""))
    if binary is None:
        raise _NoKicadCli(env.get("PATH", ""))
    project_key = _project_key(project_dir)
    context = _axi().cycle_context(_axi().run_context(),
                                   getattr(args, "cycle", None))
    reports_dir = _axi().run_reports_dir(project_dir, None, agent)
    os.makedirs(reports_dir, exist_ok=True)
    hermetic = bool(getattr(args, "hermetic", False))
    drc, failures, echoed = [], [], _AXI_UNSET
    for kicad_file in declaration.kicad:
        command = " ".join(kicad_file.command)
        report = os.path.join(reports_dir, kicad_file.report)
        # An earlier run's report is never read as this run's.
        with contextlib.suppress(FileNotFoundError):
            os.remove(report)
        cmd = [binary, *kicad_file.command, *KICAD_CLI_FLAGS, "-o", report,
               kicad_file.path]
        print(f"[crucible] running: {KICAD_CLI} {command} "
              f"{kicad_file.declared}", file=sys.stderr)
        result = _run_eda_child(cmd, env, project_dir, project_dir, hermetic,
                                kicad_file.path)
        exit_code = result.returncode
        print(f"[crucible] {KICAD_CLI} {command} {kicad_file.declared} "
              f"exit={exit_code}", file=sys.stderr)
        drc.append({"file": kicad_file.declared, "command": command,
                    "exit": exit_code})
        if exit_code == _KICAD_CLEAN_EXIT:
            continue
        failures.append(f"{kicad_file.declared}: {KICAD_CLI} {command} "
                        f"exited {exit_code}")
        if not agent:
            continue
        text = (_kicad_report_text(report)
                if exit_code == _KICAD_VIOLATIONS_EXIT else None)
        if text is None:
            text = _kicad_failure_text(command, exit_code,
                                       kicad_file.declared, result.stdout or "")
        echoed = _file_compile_failure(project_key, agent, context,
                                       _KICAD_FORMAT, text,
                                       source=kicad_file.declared)
    state = {"ok": not failures, "drc": drc, "error": None, "warnings": [],
             "cycleId": echoed}
    if failures:
        state["error"] = (f"{len(failures)} of {len(drc)} KiCad file(s) "
                          f"failed: " + "; ".join(failures))
    return state


def _refuse_without_kicad(declaration, verb):
    """Refuse `verb` at the declaration when `[eda.traits]` maps no
    `drc = "kicad"`, naming the trait to map and the lists to name."""
    if not declaration.kicad:
        raise _declaration_refused(
            f"[{_EDA_TABLE}.{_TRAITS_TABLE}]", _DRC_CAPABILITY,
            declaration.path,
            f"is not mapped, so {verb} has no KiCad file to check: map "
            f"{_trait(_DRC_CAPABILITY, _KICAD_TOOL)} there and name the "
            f"files in [{_EDA_TABLE}.{_KICAD_TABLE}] "
            f"{' and '.join(_KICAD_FILE_KEYS)}")


def cmd_drc(args):
    """kicad-cli over every `[eda.kicad]` file (`_drc_step`), stated in one
    envelope carrying `drc[]` (`_run_filing_verb`). With `--agent`, each
    failing file is filed as a `kicad` compile run; a clean drc files
    nothing. A project that maps no `drc = "kicad"` in `[eda.traits]` is
    refused at the declaration, before anything is posted."""
    return _run_filing_verb(args, "drc", _refuse_without_kicad, _drc_step,
                            "drc", _DRC_PASSED_HELP, _DRC_FAILED_HELP)


# ── the tier verbs' declaration surface ─────────────────────────────────────


def _read_declared_entries(args, target):
    """The eda entries whose key's tier is `target`, in key order (empty when
    the project declares none for it)."""
    return tuple(e for e in _declaration(args).entries if e.tier == target)


def _run_declared_entries(args, tier, entries):
    """A tier verb's run over its declared `entries`, or the one `--entry`
    names; an `--entry` that is not one of them is refused before anything
    is posted."""
    named = getattr(args, "entry", None)
    if named is not None:
        chosen = tuple(e for e in entries if e.key == named)
        if not chosen:
            project_dir = _resolve_project_dir(args.project_dir)
            other = next((e for e in _declaration(args).entries
                          if e.key == named), None)
            reason = (f"--entry {named} is a {other.tier} entry, not a {tier} one"
                      if other is not None else
                      f"--entry {named} is not declared")
            return _refuse(
                tier, project_dir, _agent_id(args),
                f"{reason}; nothing was run",
                [f"name one of the {tier} entries: "
                 + ", ".join(e.key for e in entries)])
        entries = chosen
    return _run_entries(tier, args, entries, tier)


def _read_declared_suites(args, _surface):
    """The gate's suites: one per eda entry, `(key, None, <framework>)`; the
    shared code reads each key's tier from its first segment."""
    return tuple((e.key, None, e.framework) for e in _declaration(args).entries)


def _runnable_tiers(args):
    """The tier verbs this client runs on this project: the tiers its eda
    entries declare, as far as the declaration was read."""
    held = getattr(args, "eda_declaration", None)
    entries = held.entries if held is not None else ()
    return sorted({e.tier for e in entries})


# ── gate verbs: thin delegators to the shared module ─────────────────────────


def cmd_gate_report(args):
    """Report a single already-run gate. Delegates to the shared implementation."""
    return _axi().cmd_gate_report(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_gate_run(args):
    """axi PROXY around `no-mistakes axi run`. Delegates to the shared
    implementation; tool discovery stays here (this module's own `shutil`) so
    each client keeps its patch seam."""
    return _axi().cmd_gate_run(
        args, _resolve_project_dir(args.project_dir), shutil.which("no-mistakes"), _ops())


def cmd_gate_respond(args):
    """axi PROXY around `no-mistakes axi respond`. Delegates to the shared
    implementation; tool discovery stays here, as for `gate-run`."""
    return _axi().cmd_gate_respond(
        args, _resolve_project_dir(args.project_dir), shutil.which("no-mistakes"), _ops())


def cmd_milestone(args):
    """POST a workflow milestone. Delegates to the shared implementation."""
    return _axi().cmd_milestone(args, _resolve_project_dir(args.project_dir), _ops())


# ── plan / cycle / status verbs: thin delegators to the shared module ──────


def cmd_plan_file(args):
    """File a workflow plan (CR + its cycles). Delegates to the shared implementation."""
    return _axi().cmd_plan_file(args, _resolve_project_dir(args.project_dir), _ops())


def _cycle_transition(args, status):
    """Transition a cycle to `status`. Delegates to the shared implementation."""
    return _axi().cycle_transition(args, _resolve_project_dir(args.project_dir), _ops(), status)


def cmd_cycle_activate(args):
    return _cycle_transition(args, "active")


def cmd_cycle_done(args):
    return _cycle_transition(args, "done")


def cmd_cycle_skip(args):
    """Mark a PENDING cycle skipped. Delegates to the shared implementation."""
    return _axi().cmd_cycle_skip(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_cr_close(args):
    """Close the resolved OPEN plan and post the cr-merged milestone. The
    gate's declaration surface is handed on, so a red declared suite is
    offered a gate scoped to it. Delegates to the shared implementation."""
    return _axi().cmd_cr_close(args, _resolve_project_dir(args.project_dir), _ops(),
                               surface=_TIER_DECLARATION_SURFACE, stack=_STACK)


def cmd_cycle_add(args):
    """Append a cycle to the resolved plan. Delegates to the shared implementation."""
    return _axi().cmd_cycle_add(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_checkpoint(args):
    """Checkpoint the resolved OPEN plan. Delegates to the shared implementation."""
    return _axi().cmd_checkpoint(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_stop(args):
    """Project-level stop. Delegates to the shared implementation."""
    return _axi().cmd_stop(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_abort(args):
    """Abort the resolved OPEN plan. Delegates to the shared implementation."""
    return _axi().cmd_abort(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_status(args):
    """The work-in-flight READ verb (alias `plans`). Delegates to the shared implementation."""
    return _axi().cmd_status(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_queue(args):
    """The registered CR queue READ verb. Delegates to the shared implementation."""
    return _axi().cmd_queue(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_landings(args):
    """The closed plans' merge commits READ verb. Delegates to the shared implementation."""
    return _axi().cmd_landings(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_history(args):
    """A project's releases READ verb. Delegates to the shared implementation."""
    return _axi().cmd_history(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_release_notes(args):
    """Draft one release's CHANGELOG section. Delegates to the shared implementation."""
    return _axi().cmd_release_notes(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_activity(args):
    """The indices of one scope and its spend (read-only, no --agent).
    Delegates to the shared implementation."""
    return _axi().cmd_activity(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_goal(args):
    """A project's goals: listed, one read, registered, changed or
    withdrawn. Delegates to the shared implementation."""
    return _axi().cmd_goal(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_runs(args):
    """List a cycle's or a release's stored runs. Delegates to the shared implementation."""
    return _axi().cmd_runs(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_run(args):
    """Show one stored run. Delegates to the shared implementation."""
    return _axi().cmd_run(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_project_meta(args):
    """A project's metadata map, read or written. Delegates to the shared implementation."""
    return _axi().cmd_project_meta(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_session(args):
    """An agent's session reported to the board: one of the four session
    verbs. Delegates to the shared implementation."""
    return _axi().cmd_session(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_project_create(args):
    """Create this project on the board, or find it, by its token, under
    `--project-dir` made absolute. Delegates to the shared implementation."""
    return _axi().cmd_project_create(args, os.path.abspath(args.project_dir), _ops())


def cmd_release_propose(args):
    """Record or revise a proposed release. Delegates to the shared implementation."""
    return _axi().cmd_release_propose(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_cr_plan(args):
    """Declare one CR's release, wave and title. Delegates to the shared implementation."""
    return _axi().cmd_cr_plan(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_wave_sequence(args):
    """Author a whole wave's order. Delegates to the shared implementation."""
    return _axi().cmd_wave_sequence(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_cr_depends(args):
    """Declare one CR's complete dependency set. Delegates to the shared implementation."""
    return _axi().cmd_cr_depends(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_release_remove(args):
    """List one label's release records, or remove a stray one behind the
    run-deletion gate. Delegates to the shared implementation."""
    return _axi().cmd_release_remove(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_release_start(args):
    """Record that a proposed release has started: its branch was cut.
    Delegates to the shared implementation."""
    return _axi().cmd_release_start(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_release_gate(args):
    """Review the whole release with no-mistakes, measured from the
    production branch. Delegates to the shared implementation."""
    return _axi().cmd_release_gate(args, _resolve_project_dir(args.project_dir), _ops(),
                                    client_main=main)


def cmd_cr_supersede(args):
    """Record that a CR's work moves to a successor. Delegates to the shared implementation."""
    return _axi().cmd_cr_supersede(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_cr_void(args):
    """Record that a CR's work is not happening. Delegates to the shared implementation."""
    return _axi().cmd_cr_void(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_next(args):
    """Ask the declared roadmap what is actionable now (NEXT | HOLD |
    DRAINED). Read-only. Delegates to the shared implementation."""
    return _axi().cmd_next(args, _resolve_project_dir(args.project_dir), _ops())


_DASHBOARD_PURPOSE_LINE = (
    "eda-crucible.py -- EDA Crucible CLI "
    "(agent lifecycle, test/ingest, plan/cycle verbs)."
)


def cmd_dashboard():
    """A bare invocation (no args) returns the LIVE board: the status
    dashboard on stdout, plus a one-line tool purpose + the executable path
    on stderr."""
    print(_DASHBOARD_PURPOSE_LINE, file=sys.stderr)
    print(_axi().abbrev_home(os.path.abspath(__file__)), file=sys.stderr)
    return cmd_status(_axi().status_namespace())


# ── argument surface ────────────────────────────────────────────────────────


def _add_project_dir_arg(p):
    p.add_argument(
        "--project-dir",
        help="Override project root (default: $EDA_CRUCIBLE_PROJECT_DIR, else the git "
             "repo containing the current directory). For an eda sub-project "
             "(e.g. hardware/) name it here. The .env at the project root must "
             "contain CRUCIBLE_PROJECT_KEY.",
    )


def _add_workflow_agent_arg(p, extra=""):
    """The shared `--agent` flag for workflow verbs: every mutating workflow
    verb posts as a LIVE registered caller and hard-stops client-side when the
    identity is undeclared."""
    p.add_argument(
        "--agent",
        help="Registered agent id — REQUIRED: every workflow verb posts as a "
             "live registered caller; the identity is declared or the verb fails, "
             "with no fallback. An unregistered id is refused by the server (409)."
             + extra,
    )


_CLI_DESCRIPTION = (
    "EDA Crucible CLI — one entry point for the orchestrator and for the "
    "eda-{red,green,fix,verify} agent lifecycle, and for an electronics "
    "project's pytest gates, declared as eda-pytest entries in its own "
    "crucible.toml.\n\n"
    "Tool-specific (pytest over EDA gates), never project-specific: the project "
    "path is parameterizable. Run `<verb> --help` for a verb's own flags.\n\n"
    "The interpreter is the project's: --python, else EDA_CRUCIBLE_PYTHON, else "
    "crucible.toml [eda] python; with none the run is refused, and no "
    "interpreter is ever substituted. When it sits in a venv, its bin/ comes "
    "first on every eda child's PATH. An eda-pytest entry's run needs it to import "
    "pytest; check runs the [eda.skidl] scripts in it and never probes for "
    "pytest.\n\n"
    + _axi().BOARD_CONFIGURATION_HELP
)


def _add_filing_cycle_arg(p):
    """Bind `--cycle` on a filing verb (`auto-ingest`, `check`, `drc`): the
    cycle its result is filed under. Such a verb opens no gated identity, so
    it takes the shared filing binding and the fleet documents it
    identically."""
    return _axi().add_filing_cycle_arg(p)


def _add_gate_cycle_arg(p):
    """Bind `--cycle` on a run verb: its runs enter the gated-run bracket, so
    the cycle binds the identity the bracket opens, as the fleet documents
    it identically."""
    return _axi().add_gate_cycle_arg(p)


def _add_run_args(p):
    """`--agent`, `--log` and `--reports`, as every run verb takes them."""
    p.add_argument("--agent",
                   help="Registered agent id to file the run under — REQUIRED, "
                        "enforced at RUNTIME.")
    p.add_argument("--log",
                   help="Write the run's output, as it streams, to this file "
                        "as well. A pre-merge-gate's log holds every stage "
                        "it runs, in order, each headed by a line naming "
                        "it.")
    p.add_argument("--reports", help=_axi().REPORTS_HELP)


def _add_python_arg(p):
    p.add_argument("--python",
                   help="The project's interpreter (default: "
                        "$EDA_CRUCIBLE_PYTHON, else crucible.toml [eda] "
                        "python; never substituted). An "
                        "eda-pytest entry's run needs it to import pytest. "
                        "The client's own interpreter is never used.")


def _add_declared_tier_args(p):
    """The flags a declared tier verb takes."""
    _add_run_args(p)
    _add_python_arg(p)
    _add_gate_cycle_arg(p)
    _axi().add_run_release_arg(p)
    p.add_argument("--entry",
                   help="Run only this eda entry of the tier, by its key "
                        "(`<tier>` or `<tier>/<label>`).")


def _add_lifecycle_verbs(sub):
    """`register`, `unregister`, `test` and `auto-ingest`."""
    r = sub.add_parser("register",
                       help="Register / heartbeat an agent. TDD roles must bind a "
                            "cycle with --cycle.")
    r.add_argument(
        "--agent",
        help="Agent id — a free-form identifier. REQUIRED, but enforced at RUNTIME "
             "so a missing id yields the ok:false AXI envelope, not a bare argparse "
             "usage error. The role is declared by --role and is never inferred "
             "from the agentId's shape.")
    r.add_argument(
        "--role",
        choices=["RED", "GREEN", "FIX", "VERIFY", "ORCHESTRATOR", "report"],
        required=True,
        help="Declared role — the ONLY role channel. Use `report` for a registration "
             "that is not exercising a TDD role.")
    r.add_argument(
        "--cycle", type=int,
        help="Cycle id to BIND this agent to (an ACTIVE cycle of an OPEN plan). "
             "TDD roles (RED/GREEN/FIX/VERIFY) MUST bind — the server refuses an "
             "unbound TDD registration (409). ORCHESTRATOR/report may register "
             "unbound. A bound agent's ingests are server-stamped with this cycle.")
    r.add_argument("--source", default="claude-md",
                   choices=["claude-md", "package-json", "git-repo", "manual"],
                   help="Identity discovery source per agent-protocol (default: claude-md)")
    r.add_argument("--message", help="Optional status message")
    _add_project_dir_arg(r)
    r.set_defaults(func=cmd_register)

    u = sub.add_parser("unregister", help="Unregister an agent")
    u.add_argument("--agent",
                   help="Agent id — REQUIRED, but enforced at RUNTIME so a missing "
                        "id yields the ok:false AXI envelope, not a bare argparse "
                        "usage error.")
    _add_project_dir_arg(u)
    u.set_defaults(func=cmd_unregister)

    t = sub.add_parser(
        "test",
        help="One pytest run over --tests (paths or node ids), filed under no tier.")
    _add_run_args(t)
    t.add_argument("--tests", nargs="+",
                   help="The paths or pytest node ids to run, relative to the "
                        "project dir. Required: without it the run is refused.")
    _add_python_arg(t)
    _add_gate_cycle_arg(t)
    _axi().add_run_release_arg(t)
    _add_project_dir_arg(t)
    _axi().add_hermetic_arg(t)
    t.set_defaults(func=cmd_test)

    a = sub.add_parser("auto-ingest",
                       help="Ingest an already-produced reports dir's JUnit, "
                            "framework eda-pytest.")
    a.add_argument("--agent", required=True, help=_axi().AUTO_INGEST_AGENT_HELP)
    _axi().add_auto_ingest_reports_arg(
        a, "the TEST-*.xml of the run's reports dir. " + _axi().REPORTS_HELP)
    _add_filing_cycle_arg(a)
    _add_project_dir_arg(a)
    a.set_defaults(func=cmd_auto_ingest)

    c = sub.add_parser(
        "check",
        help="SKiDL ERC: every [eda.skidl] scripts script run in its own "
             "directory (refused unless [eda.traits] maps netlist = "
             "\"skidl\"), "
             "headless; a non-zero exit, an ERC summary stating errors or no "
             "ERC summary fails it. Warnings never do.")
    c.add_argument("--agent",
                   help="Registered agent id — optional. With it, each failing "
                        "script is filed as a skidl compile run; without it "
                        "nothing is filed.")
    _add_filing_cycle_arg(c)
    _add_project_dir_arg(c)
    _add_python_arg(c)
    c.set_defaults(func=cmd_check)

    d = sub.add_parser(
        "drc",
        help="KiCad DRC and ERC: kicad-cli pcb drc on every [eda.kicad] pcb "
             "file, then kicad-cli sch erc on every sch file, in the project "
             "dir (refused unless [eda.traits] maps drc = \"kicad\"); "
             "kicad-cli's own exit decides: 0 passes, any other fails. "
             "Warnings are never requested.")
    d.add_argument("--agent",
                   help="Registered agent id — optional. With it, each failing "
                        "file is filed as a kicad compile run; without it "
                        "nothing is filed.")
    _add_filing_cycle_arg(d)
    _add_project_dir_arg(d)
    _axi().add_hermetic_arg(d)
    d.set_defaults(func=cmd_drc)


# The eda declaration surface: a tier is declared by its eda entries, each a
# `[targets."<tier>"]` or `[targets."<tier>/<label>"]` table.
_TIER_DECLARATION_SURFACE = _axi().DeclaredTierSurface(
    target="<tier>",
    names=(f'[targets."<target>"] (or [targets."<target>/<label>"]) with '
           f'framework = "{EDA_FRAMEWORK}" and paths = ["<path>", …], or '
           f'framework = "{EDA_GATE_FRAMEWORK}", script = "<path>.py" and '
           f'stream = {{ codec = "{_GATE_STREAM_CODEC}", path = '
           f'"env:{_GATE_STREAM_VAR}" }}, in the project dir\'s crucible.toml'),
    read=_read_declared_entries,
    run=_run_declared_entries,
    add_args=(_add_declared_tier_args,),
    suites=_read_declared_suites,
    runnable=_runnable_tiers,
    labelled=True,
)


def _add_tier_verbs(sub):
    """The six tier verbs, through the shared registration: `regression`
    wired with its own flags, the other five declared by eda entries."""
    _axi().add_tier_verbs(
        sub,
        # pi-lens-ignore: C408 — the keyword form keeps the tier names out of a string-keyed literal, so the shared module holds the one copy of the tier vocabulary
        dict(regression=_axi().TierVerb(  # noqa: C408
            cmd_regression,
            "Every eda entry's paths (e2e included) as one pytest run filed "
            "under regression; refused when the project declares no eda entry.",
            (_add_run_args, _add_python_arg, _add_gate_cycle_arg,
             _axi().add_run_release_arg))),
        declares=_TIER_DECLARATION_SURFACE,
        add_args=(_add_project_dir_arg,))


def _add_gate_verbs(sub):
    """`pre-merge-gate`: its ERC check stage first, then its drc stage, then
    one suite per eda entry, its outcome the gate's milestone."""
    stages, stages_description = _axi().gate_stages_help(
        check="ERC check", lint=False, unit_check=False,
        before_tests=("drc",), tests=_axi().GATE_TESTS_SUITES_ONLY,
        notes=("The ERC check runs every [eda.skidl] scripts script, when "
               "[eda.traits] maps netlist = \"skidl\"; drc runs kicad-cli "
               "over every [eda.kicad] pcb and sch file, when it maps drc = "
               "\"kicad\". Each eda entry is one of the declared suites, "
               "e2e entries listed and excluded; a project with no eda "
               "entry gates on its stages alone."))
    g = sub.add_parser("pre-merge-gate",
                       help=(f"ORCHESTRATOR pre-merge gate: {stages}. Its "
                             "outcome is posted as the pre-merge-gate "
                             "milestone."),
                       description=stages_description)
    _add_run_args(g)
    _add_python_arg(g)
    _add_gate_cycle_arg(g)
    _axi().add_run_release_arg(g)
    _axi().add_gate_suites_arg(g)
    g.add_argument(_SKIP_CHECK_FLAG, action="store_true",
                   help=("--skip-check: skip the gate's first stage, the ERC "
                         "check over every [eda.skidl] scripts script"))
    g.add_argument(_SKIP_DRC_FLAG, action="store_true",
                   help=("--skip-drc: skip the gate's drc stage, kicad-cli "
                         "over every [eda.kicad] pcb and sch file"))
    _add_project_dir_arg(g)
    _axi().add_hermetic_arg(g)
    g.set_defaults(func=cmd_pre_merge_gate)
    _axi().add_scope_verb(sub, cmd_scope, add_args=(_add_project_dir_arg,))




def _add_gate_proxy_verbs(sub):
    """`gate-run`, `gate-respond`, `gate-report` and `milestone`, as the rust
    client registers them."""
    gr = sub.add_parser("gate-run",
                        help="axi PROXY: run `no-mistakes axi run`, post throttled interim "
                             "+ final gates, relay the axi detail to the caller.")
    gr.add_argument("--intent", required=True, help="The intent/goal passed down to `axi run`.")
    gr.add_argument("--agent", help="Agent id for the gate events — REQUIRED: the "
                          "identity is declared or the verb fails; there is "
                          "no fallback.")
    gr.add_argument("--skip", help="Pipeline steps to skip, forwarded VERBATIM to "
                          "`no-mistakes axi run --skip` (pure passthrough — the "
                          "client never validates or rewrites the value). Exists "
                          "because no-mistakes' `ci` step is PR-based, and a "
                          "git-flow project that merges directly has no PR for it "
                          "to watch — skipping nothing, the gate blocks until "
                          "ci_timeout. Omitted, the project's declared "
                          "`[gate] skip` (crucible.toml) applies; a value "
                          "REPLACES it, and --skip \"\" skips nothing.")
    _axi().add_gate_release_arg(gr)
    _add_project_dir_arg(gr)
    gr.set_defaults(func=cmd_gate_run)

    _axi().add_gate_respond_verb(sub, cmd_gate_respond,
                                 add_args=(_add_workflow_agent_arg, _add_project_dir_arg))

    grp = sub.add_parser("gate-report",
                         help="Report a single already-run gate → POST /api/v2/gates.")
    grp.add_argument("--outcome", required=True,
                     help="Gate outcome (checks-passed|passed|failed|cancelled).")
    grp.add_argument("--commit", help="The pushed commit sha (gate.push.commit).")
    grp.add_argument("--steps", help='Comma-separated "name:status" step results.')
    grp.add_argument("--intent", help="Gate intent (default: derived from --outcome).")
    grp.add_argument("--agent", help="Agent id — REQUIRED: the identity is declared or "
                         "the verb fails; there is no fallback.")
    grp.add_argument("--full", action="store_true",
                     help="Emit large text fields (e.g. a server error detail) untruncated.")
    _axi().add_gate_release_arg(grp)
    _add_project_dir_arg(grp)
    grp.set_defaults(func=cmd_gate_report)

    ms = sub.add_parser("milestone", help="POST a workflow milestone → /api/v2/milestones.")
    ms.add_argument("--type", required=True,
                    help="Milestone type. The vocabulary is this project's own, not this "
                         "CLI's: PATCH /api/v2/projects/<key> {milestoneTypes: [...]} "
                         "declares it, GET /api/v2/projects reads back what this project "
                         "declared, and a refused milestone names the live accepted set "
                         "back to you.")
    ms.add_argument("--label", help="Human-readable milestone label.")
    ms.add_argument("--cr", help="CR id (rides context.cr).")
    ms.add_argument("--commit", help=_axi().MILESTONE_COMMIT_HELP)
    ms.add_argument("--released-at", dest="released_at", type=int,
                    help="Release SHIP date: the tag's own commit date in epoch "
                         "SECONDS (`git log -1 --format=%%ct <tag>`), which is "
                         "when the release shipped rather than when it was "
                         "recorded.")
    ms.add_argument("--crs",
                    help="Optional cross-check: comma-separated CR ids the "
                         "ceremony found in the tag range. The board derives "
                         "the release's CRs itself and never stores this list; "
                         "a difference is answered with a crs-differ warning.")
    ms.add_argument("--packages",
                    help="Comma-separated `registry:name:version` entries the "
                         "release DELIVERED, e.g. `pypi:crucible-axi:0.4.0,"
                         "npm:@anthill-tec/crucible-server:0.4.0`. Pass an "
                         "empty string to record that it delivered none "
                         "— on a recording only: with "
                         "--repair-provenance an empty value writes nothing "
                         "(it never overwrites a stored set) and the repair is "
                         "REFUSED.")
    ms.add_argument("--repair-provenance", dest="repair_provenance",
                    action="store_true",
                    help="RE-DERIVE a recorded release's provenance from this "
                         "post's --released-at/--packages instead of replaying it. "
                         "Opt-in and non-default. The repair names the release "
                         "it corrects by --commit <sha>, and changes only that "
                         "record's provenance: its version, commit and row are "
                         "kept. A repair matching no recorded release (no "
                         "--commit, or one the label does not hold) is refused "
                         "with nothing written.")
    ms.add_argument("--agent", help="Agent id — REQUIRED: the identity is declared or "
                         "the verb fails; there is no fallback.")
    _add_project_dir_arg(ms)
    ms.set_defaults(func=cmd_milestone)


def _add_plan_verbs(sub):
    """The plan / cycle / status verbs and the roadmap verbs, the shared
    module's registrars used wherever one exists."""
    pf = sub.add_parser("plan-file",
                        help="File a cycle plan; prints the ASSIGNED numeric cycle ids. "
                             "Requires --agent <registered id>.")
    pf.add_argument("--cr", required=True,
                    help="CR id — caller-owned free text, e.g. CR-<PROJECT>-<n>.")
    pf.add_argument("--title", help="Optional plan title.")
    pf.add_argument("--cycle", action="append",
                    help="One cycle label, never split; repeat --cycle per cycle.")
    _axi().add_plan_file_cycle_kind_arg(pf)
    pf.add_argument(
        "--cycles",
        help='Legacy comma-split form, REFUSED for filing: a filed '
             'cycle declares its kind, so repeat --cycle with its own '
             '--cycle-kind instead.')
    _add_workflow_agent_arg(
        pf, extra=" The registered id is also stored as the plan's orchestrator.")
    pf.add_argument("--wave", help="Wave number. Resolution: --wave > $WORKFLOW_WAVE.")
    _axi().add_plan_file_release_arg(pf)
    _add_project_dir_arg(pf)
    pf.set_defaults(func=cmd_plan_file)

    for name, func, help_text in (
            ("cycle-activate", cmd_cycle_activate, "Transition a plan cycle to active."),
            ("cycle-done", cmd_cycle_done, "Transition an ACTIVE plan cycle to done.")):
        cv = sub.add_parser(name, help=help_text + " Requires --agent <registered id>.")
        cv.add_argument("cycle_id", type=int, help="Numeric cycle id (unique per project).")
        _add_workflow_agent_arg(cv)
        _add_project_dir_arg(cv)
        cv.set_defaults(func=func)

    _axi().add_cycle_skip_verb(sub, cmd_cycle_skip,
                               add_args=(_add_workflow_agent_arg, _add_project_dir_arg))

    cc = sub.add_parser("cr-close",
                        help="Close the single OPEN plan (PATCH status=closed + "
                             "merge.commit). Requires --agent <registered id>.")
    cc.add_argument("--commit", required=True, help="Merge commit sha.")
    cc.add_argument("--cr", help="Disambiguate when multiple plans are open.")
    _axi().add_cr_close_gate_arg(cc)
    _add_workflow_agent_arg(cc, extra=" The same id posts the closing cr-merged milestone.")
    _add_project_dir_arg(cc)
    cc.set_defaults(func=cmd_cr_close)

    cad = sub.add_parser("cycle-add",
                         help="Append a cycle to a plan; prints the ASSIGNED numeric id. "
                              "Requires --agent <registered id>.")
    cad.add_argument("label", help="Label for the new cycle.")
    cad.add_argument("--cr", help="Disambiguate when multiple plans exist.")
    _axi().add_cycle_add_target_args(cad)
    _add_workflow_agent_arg(cad)
    _add_project_dir_arg(cad)
    cad.set_defaults(func=cmd_cycle_add)

    cp = sub.add_parser("checkpoint",
                        help="Checkpoint the resolved OPEN plan. "
                             "Requires --agent <registered id>.")
    cp.add_argument("--cr", help="Disambiguate when multiple plans are open.")
    _add_workflow_agent_arg(cp)
    _add_project_dir_arg(cp)
    cp.set_defaults(func=cmd_checkpoint)

    stp = sub.add_parser("stop",
                         help="Stop the project — checkpoint every open plan. "
                              "Requires --agent <registered id>.")
    _add_workflow_agent_arg(stp)
    _add_project_dir_arg(stp)
    stp.set_defaults(func=cmd_stop)

    ab = sub.add_parser("abort",
                        help="Abort the resolved OPEN plan. Requires --user-approved "
                             "and --agent <registered id>.")
    ab.add_argument("--user-approved", action="store_true",
                    help="Map to body userApproved:true (the server refuses without it).")
    ab.add_argument("--cr", help="Disambiguate when multiple plans are open.")
    _axi().add_change_record_args(ab)
    _add_workflow_agent_arg(ab)
    _add_project_dir_arg(ab)
    ab.set_defaults(func=cmd_abort)

    for name in ("status", "plans"):
        sv = sub.add_parser(name, help=_axi().STATUS_HELP)
        sv.add_argument("--fields",
                        help="Comma-separated EXTRA columns to add to the minimal "
                             "cr,wave,status,activeCycleId set.")
        _add_project_dir_arg(sv)
        _axi().add_status_format_arg(sv)
        sv.set_defaults(func=cmd_status)

    qv = sub.add_parser("queue", help=_axi().QUEUE_HELP)
    _add_project_dir_arg(qv)
    _axi().add_queue_view_args(qv)
    qv.set_defaults(func=cmd_queue)

    lv = sub.add_parser("landings", help=_axi().LANDINGS_HELP)
    _add_project_dir_arg(lv)
    _axi().add_status_format_arg(lv)
    lv.set_defaults(func=cmd_landings)

    hv = sub.add_parser("history", help=_axi().HISTORY_HELP)
    _add_project_dir_arg(hv)
    _axi().add_history_args(hv)
    hv.set_defaults(func=cmd_history)

    pmv = sub.add_parser("project-meta", help=_axi().PROJECT_META_HELP)
    _axi().add_project_meta_args(pmv)
    pmv.add_argument("--agent", help=_axi().PROJECT_META_AGENT_HELP)
    _add_project_dir_arg(pmv)
    pmv.set_defaults(func=cmd_project_meta)

    # An agent's session: its start, state, spend and end.
    _axi().add_session_verbs(sub, cmd_session, _add_project_dir_arg)

    pcv = sub.add_parser("project-create",
                         help="Create this project on the board, or find it, by its "
                              "token; print its key (`--write-env` writes it to .env).")
    _axi().add_project_create_args(pcv)
    pcv.set_defaults(func=cmd_project_create)

    _axi().add_roadmap_verbs(
        sub,
        {"release-propose": cmd_release_propose, "cr-plan": cmd_cr_plan,
         "wave-sequence": cmd_wave_sequence, "cr-supersede": cmd_cr_supersede,
         "cr-void": cmd_cr_void},
        add_args=(_add_workflow_agent_arg, _add_project_dir_arg))
    _axi().add_cr_depends_verb(
        sub, cmd_cr_depends,
        add_args=(_add_workflow_agent_arg, _add_project_dir_arg))
    # The stray-release-record removal verb, built by its module's shared
    # registrar.
    _axi().add_release_remove_verb(
        sub, cmd_release_remove,
        add_args=(_add_workflow_agent_arg, _add_project_dir_arg))
    _axi().add_release_start_verb(
        sub, cmd_release_start,
        add_args=(_add_workflow_agent_arg, _add_project_dir_arg))
    _axi().add_release_gate_verb(
        sub, cmd_release_gate,
        add_args=(_add_workflow_agent_arg, _add_project_dir_arg))
    _axi().add_next_verb(sub, cmd_next, add_args=(_add_project_dir_arg,))
    _axi().add_run_read_verbs(sub, {"runs": cmd_runs, "run": cmd_run},
                              add_args=(_add_project_dir_arg,))
    # The indices READ verb, built by its module's shared registrar.
    _axi().add_activity_verb(sub, cmd_activity, add_args=(_add_project_dir_arg,))
    _axi().add_goal_verb(sub, cmd_goal, add_args=(_add_project_dir_arg,))
    _axi().add_release_notes_verb(sub, {"release-notes": cmd_release_notes},
                                  add_args=(_add_project_dir_arg,))

def main():
    p = _axi().UsageParser(prog="eda-crucible", description=_CLI_DESCRIPTION)
    # The subcommand is OPTIONAL: a bare invocation falls through to the live
    # dashboard, never argparse's required-subcommand error.
    sub = p.add_subparsers(dest="cmd", required=False)
    # The commands only this client has, where their caller is (`_crucible_next.py`).
    _axi().add_next_steps({
        "check": ("drc — KiCad's design and electrical rule checks",),
        "integration": ("scope — what the scoped gate would run",),
    })
    _add_lifecycle_verbs(sub)
    _add_plan_verbs(sub)
    _add_tier_verbs(sub)
    _add_gate_verbs(sub)
    _add_gate_proxy_verbs(sub)

    args = p.parse_args()
    if getattr(args, "func", None) is None:
        sys.exit(_axi().run_dashboard(
            cmd_dashboard,
            lambda a: _project_key(_resolve_project_dir(getattr(a, "project_dir", None)))))
    # Dispatch through the shared `run_verb`, which turns a typed hard stop
    # (an undeclared agent identity, a refused declaration, an undeclared
    # tier among them) into the ok:false envelope + a non-zero exit instead
    # of an unhandled traceback. `project-create` reads no key of its own:
    # its hard stop or escaped failure carries an empty context.
    project_key_fn = (None if args.cmd == _axi().PROJECT_CREATE_VERB else
                      lambda a: _project_key(_resolve_project_dir(getattr(a, "project_dir", None))))
    sys.exit(_axi().run_verb(
        args.func, args, project_key_fn,
        ops_fn=_ops,
        project_dir_fn=lambda a: _resolve_project_dir(getattr(a, "project_dir", None))))


if __name__ == "__main__":
    main()


