# Crucible

Crucible is the test-reporting and orchestration backbone for the Model-B
workflow. It is two cooperating stacks behind one product:

- a **Bun server** (`src/server.ts`) that ingests test runs, tracks agents,
  cycles and events, and streams live changes over SSE; and
- a **Python client fleet** (`crucible-axi` — `_crucible_axi.py` plus the
  per-stack `{bun,python,rust,mvn,arduino,go,eda}-crucible.py` scripts) that runs a
  stack's tests AND ingests the results to the server under an agent id. A new
  project registers itself with any client's `project-create` verb, which
  creates the project on the board, or finds it, by its token.

RED/GREEN/VERIFY agents report every run through the stack client; the server
gives orchestrators a live picture of the fleet, the cycle plan, and coverage.

## Quick start

This section is the install guide. Other documents link here rather than
repeat its commands.

### Install

<!-- install-guide:install -->

One-line, distro-agnostic bootstrap — the only prerequisites are `curl` + `sh`
(no `apt`/`dnf`/`pacman`, no pre-existing system Python or Node):

```sh
curl -fsSL https://raw.githubusercontent.com/anthill-tec/crucible/master/install.sh | sh
```

The bootstrap ensures **`uv`** (Astral's single static binary, which brings its
own Python) is present, then installs the primary orchestrator and provisions
the server:

```sh
uv tool install crucible-axi --python 3.14
crucible-axi install
```

<!-- /install-guide:install -->

`--python 3.14` follows the package name: it lands the tool on python 3.14, the
floor crucible-axi requires, rather than on uv's default interpreter.

`crucible-axi install` provisions and then **exits** — it never starts anything.
It guarantees **Bun** (the server's runtime: detected on `PATH`, otherwise
bootstrapped from <https://bun.sh>, re-resolved under `$BUN_INSTALL/bin` and
verified by running `bun --version`; if Bun still cannot be resolved the install
fails outright with that remedy), provisions the server user-scoped via
`bun add -g @anthill-tec/crucible-server@<pinned>` — Bun's global prefix lives
under `$HOME`, so there is no system-permission problem — then creates its
target directory (`--target-dir`, default `~/.crucible`), lays the
`*-crucible.py` **client fleet** (the seven clients, the fifteen shared modules
they load by path — `_crucible_axi.py`, `_crucible_run.py`,
`_crucible_release.py`, `_crucible_project.py`, `_crucible_lint.py`,
`_crucible_board.py`, `_crucible_scope.py`, `_crucible_gate.py`,
`_crucible_session.py`, `_crucible_goal.py`, `_crucible_next.py`, `_crucible_caller.py`,
`_crucible_hermetic.py`,
`_crucible_tripwire.py` and `toon.py` — the `subtest_runner.py` the Python client runs,
`STATUS-CONTRACT.md`, the shipped `crucible.toml` limit defaults, the shipped
Vitest and Playwright reporters under `reporters/`, the stack-declaration
schema `crucible-declaration.schema.json` and the session report schema
`crucible-session-report.schema.json`) down in `<target-dir>/clients/`, and
writes the client discovery **manifest** naming those paths into it; the
manifest's `declaration_schema` and `session_report_schema` keys list the two
schemas as `{path, version}`. Those
four stages — `server`, `fleet`, `manifest` and `unit` (the systemd `--user`
service, below), in that order, so the manifest is written only after the paths
it names exist — are the whole install. It reports
a TOON-AXI envelope naming each stage's installed
path plus the absolute Bun it resolved. A second run at the same version is a
no-op; re-running after an upgrade re-provisions the server, because the
`server` stage counts as converged only when the installed server is exactly
the pinned version. `--force` re-runs every stage regardless.
`uvx crucible-axi …` is the on-demand form.

Rather not pipe a remote script into a shell? Install Bun yourself first and
pass `--no-bun-bootstrap` (or set `CRUCIBLE_NO_BUN_BOOTSTRAP=1`): an absent Bun
then fails immediately with the remedy instead of fetching an installer.

### Upgrade

<!-- install-guide:upgrade -->

**Upgrading is the same one-liner.** Re-run it (or `install.sh` directly) and
the script advances an existing install instead of no-opping on it: it reports
`crucible-axi upgraded: 0.1.1 -> 0.1.2`, then re-runs the staged install so the
server half is re-provisioned to the new release's pin — CLI and server move in
lockstep. On a machine that is already current it says so and stops, doing no
work. Note that plain `uv tool upgrade crucible-axi` is *not* sufficient by
hand: it resolves within the constraint the tool was installed under, so a
pinned install reports "already current" forever. The installer uses
`uv tool install --upgrade`, which ignores that pin. Version selection is
entirely uv's — the installer never pins a `crucible-axi` version. To upgrade
by hand, name the python too:

```sh
uv tool install --upgrade crucible-axi --python 3.14
```

uv keeps a tool environment's interpreter across `--upgrade`, so an environment
on an older python would stay on the newest release that python allows;
`--python 3.14` makes uv rebuild it on 3.14. The installer says so before it
rebuilds one, naming the python the environment ran.

<!-- /install-guide:upgrade -->

### Run the server

Running the server is a separate, explicit step. Start it in the foreground and
check its health:

```sh
crucible-axi serve              # loopback default; see docs/RUNBOOK.md
curl -fsSL http://127.0.0.1:3849/api/health
```

`crucible-axi serve` execs the provisioned server by absolute path and passes
the server's exit code straight through, so a shell — or a process supervisor —
sees the real failure. The listener is a `[server]` table in the server's own
`crucible.toml`, not an export: `--host` / `--port` **write** that table and
then boot, so the choice survives the shell (see `docs/RUNBOOK.md`).

### Run as a service

On a systemd machine the install also provisions a **`--user` service**, so the
server survives logout and comes back on login without a terminal held open:

```sh
systemctl --user status crucible-server     # provisioned by `crucible-axi install`
systemctl --user stop crucible-server       # clean stop — leaves Result=success
journalctl --user -u crucible-server -f
```

The unit is **`--user` only** — no root, no `sudo`, nothing in
`/etc/systemd/system` — matching the user-scoped `bun add -g`. Its `ExecStart`
is the same absolute argv `serve` uses, it carries `Restart=on-failure`, and it
puts the resolved Bun's directory on `PATH`: the published `crucible-server` bin
is a shim that spawns `bun` itself, and a unit inherits no shell `PATH`. Only
the `CRUCIBLE_*` variables you actually set are forwarded.

Don't want a daemon? `crucible-axi install --no-service` (or
`CRUCIBLE_NO_SERVICE=1`) skips that stage. On a machine with no systemd — or no
user D-Bus session — the stage reports itself skipped with the reason and the
install still succeeds.

### Uninstall

Uninstalling inverts the install along the same path — the verb reverses the
stages it owns, then uv removes the tool that ran it:

```sh
crucible-axi uninstall          # program only: store and config survive
uv tool uninstall crucible-axi  # LAST — a running tool cannot remove itself
```

A plain `crucible-axi uninstall` removes **program artifacts only**: the
user-scoped server package and its `crucible-server` symlink, via
`bun remove -g` with the same absolute Bun the install resolved. It reports each
stage in the usual TOON-AXI envelope and names the two things it deliberately
kept — the **store** (`$XDG_DATA_HOME/crucible`, else `~/.local/share/crucible`)
and the **config** (`<target-dir>/crucible-clients.json`) — with their paths,
marked `retained`. Stage order is `unit`, `server`, `config`, `store`: the
service first, destructive last, so a failing step can never leave your data
gone and the program still installed.

Destroying data is opt-in and explicit:

```sh
crucible-axi uninstall --purge  # also removes the store AND the config
```

Without `--purge` nothing is deleted: a non-interactive run always retains (so
automation cannot silently lose a database), and an interactive one asks once,
naming both paths and the store's size, keeping them on empty input, EOF, or
Ctrl-C. **Bun is never removed** — the install only guarantees it, it does not
own it. Absent artifacts converge with no subprocess, so re-running is
indistinguishable from running once.

## EDA projects

An electronics project runs its gates through the `eda` client. This section
covers the gate helper the install builds for it, and how a project declares
its gates.

**The gate helper, `crucible-gate`.** The `fleet` stage also builds the
`crucible-gate` wheel into `<target-dir>/wheels/`
(`crucible_gate-<version>-py3-none-any.whl`, the install's own version; one
wheel only — an upgrade replaces the old one), and the manifest lists it under
`gate_helper` as `{path, version}`. It is a stdlib-only package for Python 3.12
and later that a standalone gate script imports to report each check it makes:

```python
from crucible_gate import check, skip

check("rowA", True)
check("rowB", False, "U4 B3 unconnected")
check("nets", False, "GND open", steps=[("VCC", True), ("GND", False, "open")])
skip("bench", "not populated")
```

`check(name, ok, detail=None, *, suite=None, steps=None)` records a pass or a
fail (each step is `(name, ok[, detail])`; `ok`, not the steps, decides the
check), `skip(name, reason)` a pending check, and `API_VERSION` (an integer, now
`1`) names the API. Each call prints `PASS <name>`, `FAIL <name>: <detail or name>`
or `SKIP <name>: <reason>`; with `CRUCIBLE_STREAM` unset that is all it does (by
hand), and with it set each check is also written to that file as a
`crucible-events` stream. A failed check, or an exception that escapes the
script, makes the script exit 1 through `os._exit`, so exit handlers the script
registered before importing `crucible_gate` do not run (exit handlers run newest
first). Install it into the project's own venv from the path the manifest names:

<!-- install-guide:gate-helper -->

```sh
<interpreter> -m pip install --upgrade <wheel>
uv pip install --python <interpreter> <wheel>   # for a uv venv
```

<!-- /install-guide:gate-helper -->

Re-run it after each upgrade; do not pin the wheel by its path in a project's
requirements.

**Running a gate script through the `eda` client.** A project declares each
script as an eda entry with `framework = "eda-gate"`:

```toml
[targets."integration/net"]
framework = "eda-gate"
script = "boards/controller/check_nets.py"
stream = { codec = "crucible-events", path = "env:CRUCIBLE_STREAM" }
```

`script` names an existing `.py` file, relative to the project dir or absolute;
`stream` is required exactly as shown. The tier verbs, `--entry`, `regression`
and `pre-merge-gate` run it as `<interpreter> <script>` in the script's own
directory (resolve the files it reads from `__file__`), headless, with
`CRUCIBLE_STREAM` naming a fresh stream file whose checks reach the board as
one run, framework `eda-gate`. Before any run opens, the client probes the
interpreter's `crucible_gate`: one that is missing, or whose `API_VERSION` is
not the client's own, is refused with `ok: false`, and the help names both
install commands above with the wheel's path from the manifest's
`gate_helper`. A project of only `eda-gate` entries needs no pytest.
`regression` files one run per gate entry beside the pytest union run (filed
only when an `eda-pytest` entry exists), all under `regression`, and the gate
runs each gate entry as its own suite.

**Capturing a Perfboard Studio layout.** The wheel also carries
`crucible_gate.perfboard`, which captures a Perfboard Studio layout's checks
into result files committed beside the `.perf`. Run it in the project venv:

```sh
python -m crucible_gate.perfboard capture <document> <results> [--height-limit-mm N] [--agent ID] [--project-dir DIR] [--netlist NET]
```

It starts `perfboard-studio-mcp` headless (beside the venv interpreter, then on
`PATH`) and drives it through a small built-in MCP client, so no `mcp` SDK is
needed. It opens the document, calls `run_lvs`, `run_drc`, `run_erc` and
`check_heights`, and writes five files to `<results>` — `open_document.json`,
`run_lvs.json`, `run_drc.json`, `run_erc.json` and `check_heights.json` — each
in the format `crucible-perfboard-result/2`, holding the tool's answer verbatim
with the document's sha256. With `--netlist NET` (the `.net` file the layout
was imported from), once those five answers are in, it asks the open document
for its nets (`get_nets`), imports NET into it (`import_netlist`), asks for its
nets again, and never saves the document: the `.perf` on disk is untouched. The
two answers are compared net by net (name → set of `REF.PIN`) into a sixth
file, `netlist_import.json`, whose `result` is `{matches, missing, extra,
changed}`: `missing` names the nets only the netlist holds, `extra` those only
the document held, `changed` those both hold with other pins. Every file
records `netlist` (NET, relative to the project dir) and `netlist_digest` (the
digest of its canonical form, below); both are `null` without `--netlist`.
Every path in the files is relative to the project
dir. A failed capture leaves an earlier results dir as it was. It exits 0 on
success, 2 for a document or netlist it cannot read or a netlist that is not a
KiCad netlist, 3 when `open_document` does not
answer `ok`, and 5 when the server cannot be found or started, answers an
incompatible protocol, fails a call (`import_netlist` among them), answers
`get_nets` with something other than nets or refuses the height limit, or when the
results dir cannot be written. Commit the results beside the `.perf`. Results
in the older format `crucible-perfboard-result/1` fail every check, so every
board is re-captured once after the upgrade. The board
designer and FIX run it after any layout change; VERIFY never re-captures, and
no client verb captures; a `[[eda.perfboard.boards]]` board gates the committed results.
See `docs/RUNBOOK.md` for the details.

**Gating a Perfboard Studio layout through the `eda` client.** A project
maps `layout = "perfboard"` in `[eda.traits]` and declares each board as one
`[[eda.perfboard.boards]]` table (see "The eda declaration" below):

```toml
[eda.traits]
layout = "perfboard"

[[eda.perfboard.boards]]
document = "boards/controller/controller.perf"
results = "boards/controller/results"
height_limit_mm = 21.6
```

`document` names an existing `.perf` file and `results` a directory that may
not exist yet, each relative to the project dir or absolute;
`height_limit_mm` is optional and, when given, a number above 0. Each board
is its own eda entry, keyed `module/layout/<stem>` (`<stem>` is the
document's file name without `.perf`, so the board above is
`module/layout/controller`), filed under the tier `module` with framework
`eda-perfboard`. The tier verbs, `--entry`, `regression` and
`pre-merge-gate` run it as `<interpreter>
-m crucible_gate.perfboard ingest --document <document> --results <results>
[--height-limit-mm N]` in the project dir, headless, its checks reaching the
board as one run, framework `eda-perfboard`; the client also probes that the
interpreter's `crucible_gate` carries `crucible_gate.perfboard`. The ingest
reads the committed result files only: no MCP server runs at gate time. It
files seven checks: `lvs-matches-schematic`, `lvs-no-opens`, `lvs-no-shorts`,
`lvs-no-floating-copper`, `drc-no-errors`, `erc-no-errors` and
`heights-under-limit`. A DRC warning never fails: it is a passing step of
`drc-no-errors`, named by its rule and message. When the board declares
`height_limit_mm`, the results must have been captured with the same limit;
a capture with none, or with another, fails `heights-under-limit`, naming
both. A declared layout whose results are missing or stale (captured for
another sha256 of the `.perf`) fails every check that reads them, naming the
capture command to re-run; it is never SKIP; a stale result fails only its own
board's row. `regression` files one run per board under `regression`, and the
gate runs each as its own suite (`--suites` selects one by key); a project of only boards needs no pytest.

**A board's netlist.** A board may also declare `netlist`, the existing `.net`
file its layout was imported from (relative to the project dir or absolute):

```toml
[[eda.perfboard.boards]]
document = "boards/controller/controller.perf"
results = "boards/controller/results"
netlist = "boards/controller/board.net"
```

It need not be listed in `[eda.skidl] netlists`, and two boards may share one.
The board's results are then captured with `--netlist`, and its entry runs the
ingest with `--netlist <netlist>`. Every result file must have been captured
from that netlist path with the circuit digest the netlist holds now: a
capture with no netlist, another path or another digest fails all seven
checks as stale, each naming the netlist and both fixes — re-import it into
the document through Perfboard Studio and save it, then re-capture with
`python -m crucible_gate.perfboard capture <document> <results> --netlist
<net>`. A comment-only change to the `.net` keeps its digest and passes. When
`netlist_import.json` records `matches: false` (the netlist was regenerated
but never re-imported), `lvs-matches-schematic` fails, naming the `missing`,
`extra` and `changed` nets and the re-import; the count stays at seven. A
board without a netlist (nets drawn by hand) keeps today's checks and gets no
netlist check.

`lvs-matches-schematic` also compares the committed `.perf` document's parts
with the components the board's netlist names. A part the netlist names that
the document lacks, holds unplaced, or holds at another value fails it, naming
the part (and both values) and the edit to make in Perfboard Studio — add and
place the part, set its value to the netlist's — then the re-capture; a `ref`
the document holds more than once fails it too. A part the netlist does not
name is a passing step naming it. Values compare as plain strings (`1k` is not
`1000`), and footprints, `lib` and `part` are not compared. The parts are read
from the `.perf`, not from a result file, so the result format stays `/2` and
no capture needs re-making.

Every perfboard board, with or without `netlist`, needs a gate wheel whose
`crucible_gate.perfboard` reads result format `crucible-perfboard-result/2`,
compared by equality. The client's probe refuses a module reading any other
format, one stating none, and one whose answer cannot be read, before anything
is posted, naming what it found, with the install help's pip and uv lines for
the `crucible_gate` wheel this client ships.

**The eda declaration.** An eda project's `crucible.toml` maps each capability
it uses to the tool that provides it in `[eda.traits]`, and declares each
tool's settings in that tool's own table. The vocabulary is `netlist`
(`skidl`), `layout` (`perfboard`), `drc` (`kicad`) and `sim` (`ngspice`):

| Capability → tool | Tool table | What the client runs |
|---|---|---|
| `netlist = "skidl"` | `[eda.skidl] scripts`, `netlists` | `check`, and the gate's check stage |
| `layout = "perfboard"` | `[[eda.perfboard.boards]]` | one `module/layout/<stem>` entry per board |
| `drc = "kicad"` | `[eda.kicad] pcb`, `sch` | `drc`, and the gate's drc stage |
| `sim = "ngspice"` | `[[eda.ngspice.decks]]` | one `integration/sim/<stem>` entry per deck |
| no capability | — | no step, no gate stage, no warning |

A project with a KiCad board and schematic adds:

```toml
[eda.traits]
drc = "kicad"

[eda.kicad]
pcb = ["pcb/controller.kicad_pcb"]
sch = ["pcb/controller.kicad_sch"]
```

A project with an ngspice deck and its bounds adds:

```toml
[eda.traits]
sim = "ngspice"

[eda.ngspice]
env = { SPICE_LIB_DIR = "lib" }        # optional

[[eda.ngspice.decks]]
deck = "sim/rc.cir"                    # required
[eda.ngspice.decks.meas]               # optional; it belongs to the deck above
vmax  = { min = 3.5, max = 3.8 }
trise = { max = 2.5e-3 }               # one side may be open
```

A full declaration for a perfboard project:

```toml
[eda]
python = ".venv/bin/python"

[eda.traits]
netlist = "skidl"
layout = "perfboard"

[eda.skidl]
scripts = ["boards/controller/board.py"]
netlists = ["boards/controller/board.net"]

[[eda.perfboard.boards]]
document = "boards/controller/controller.perf"
results = "boards/controller/results"
height_limit_mm = 21.6
netlist = "boards/controller/board.net"

[targets."unit"]
framework = "eda-pytest"
paths = ["tests/unit"]

[targets."integration/net"]
framework = "eda-gate"
script = "boards/controller/check_nets.py"
stream = { codec = "crucible-events", path = "env:CRUCIBLE_STREAM" }
```

- **The vocabulary.** An unknown capability, or a tool its capability does
  not list, is refused naming the vocabulary (`netlist (skidl), layout
  (perfboard), drc (kicad), sim (ngspice)`). `[eda.traits]` is optional: a project with no traits runs its
  `[targets]` entries and nothing else. pytest entries and gate scripts need
  no capability.
- **The agreement.** A trait and its tool table are declared together: a
  trait whose table is missing or empty (`layout = "perfboard"` with no
  board) is refused naming the key to declare, and a tool table no trait
  names is refused naming the trait to add. `[eda.kicad]` holds `pcb` (a
  list of `.kicad_pcb` files) and `sch` (a list of `.kicad_sch` files), each
  relative to the project dir or absolute; at least one of them is a
  non-empty list. A missing file, a wrong suffix or a value that is not a
  list is refused naming the field. `env` names no file, so an
  `[eda.kicad]` holding only `env` is still refused naming `pcb` and `sch`.
- **A tool's environment.** `[eda.skidl]`, `[eda.kicad]` and `[eda.ngspice]` each accept an
  optional `env`, a table of names to string values. A name matches
  `[A-Za-z_][A-Za-z0-9_]*`; a value is read literally (no `~`, no `$VAR`, no
  resolution against the project dir), and an empty string is allowed. Each
  name is set over the client's own child environment on that tool's runs
  only: `[eda.skidl] env` on every script `check` and the gate's check stage
  run, `[eda.kicad] env` on every kicad-cli run of `drc` and the gate's drc
  stage, `[eda.ngspice] env` on every ngspice run of a deck. A declared value wins over the same name in the caller's
  environment, and it is set before the hermetic wrap, which keeps it, so a
  run sees the same value with and without `--hermetic`. No other child gets
  it: an `eda-pytest` run, an `eda-gate` script and the perfboard ingest run
  as before, and a gate script or test that needs the variable sets it
  itself. `env` that is not a table, a name off the pattern, a value that is
  not a string, and a protected name are refused naming the file, the table,
  `env` and the name. The protected names are `PATH`, `HOME`, `DOCKER_HOST`,
  `XDG_*`, `LD_*`, `PYTHON*`, `CRUCIBLE_*`, `HERMETIC_*`, `EDA_CRUCIBLE_*`,
  `QT_QPA_PLATFORM`, `DISPLAY`, `WAYLAND_DISPLAY`, `SANDESH_PROJECT`,
  `SANDESH_ADDRESS`, `WORKFLOW_ORCHESTRATOR`, `PROJECT_TOKEN`,
  `PROJECT_STACKS` and `KNOWLEDGE_CATEGORY` (a `*` is a prefix). An absolute
  path in a value is host-specific: a project shared across hosts declares
  the path every host has, or leaves the variable to each host.
  SKiDL finds KiCad's standard symbols through `KICAD8_SYMBOL_DIR`:

  ```toml
  [eda.skidl]
  scripts = ["boards/controller/board.py"]
  env = { KICAD8_SYMBOL_DIR = "/usr/share/kicad/symbols" }
  ```
- **The netlists.** `[eda.skidl] netlists` (optional) lists the `.net` files
  the scripts write, and a board's `netlist` (optional) names the `.net` file
  its layout was imported from. Each is relative to the project dir or
  absolute and must be an existing `.net` file: a missing file, a wrong
  suffix, an empty list or a `netlists` that is not a list is refused naming
  the field. An `eda-pytest` or `eda-gate` entry refuses `netlist`, as it
  refuses every board field.
- **The boards.** Two boards whose documents share a file name, and a board
  whose key equals a `[targets]` key, are refused naming both.
- **The decks.** `sim = "ngspice"` needs at least one `[[eda.ngspice.decks]]`
  deck. `deck` is an existing `.cir` file, relative to the project dir or
  absolute. Each deck is the `integration` entry `integration/sim/<stem>`
  (framework `eda-ngspice`), so it runs wherever entries run: `integration`,
  `integration --entry integration/sim/<stem>`, `regression` (its own run
  beside the pytest run) and the gate (a suite of its own, which `--suites`
  can name). Two decks sharing a stem, and a deck whose key equals a
  `[targets]` key, are refused naming both.
  - **Bounds.** `meas` is optional; each key names a measurement and each
    value is a bound with `min`, `max` or both, each a finite number (not a
    boolean, `nan` or `inf`), with `min` ≤ `max`. A bound passes when the
    value lies within it, inclusive. Values are compared as ngspice prints
    them, to 6 significant digits. A name is refused if it is `runs` in any
    case, holds whitespace or `=`, or equals another of the deck's names
    once both are lowercased.
  - **The `runs` case.** Each deck's run holds `runs`, then one case per
    declared measurement, every case's suite the declared `deck` path.
    `runs` passes when ngspice exits 0; on any other exit it fails with
    ngspice's stderr (at most 20 lines) and every measurement fails as not
    measured. A deck with no `meas` is checked only for running.
  - **The reading rule.** The client runs `ngspice -b <deck file>` in the
    deck's directory and reads its stdout: the first line anywhere (not
    only in a `Measurements for` block) of the form `<name> = <value>`
    whose value is in exponent form (`4.96629e+00`) gives the measurement,
    names compared lowercased, anything after the value ignored. A bare
    number (`Stack = 0 bytes.`) is not a measurement. Out of bounds, the
    case fails with `<name> = <value> outside [<min>, <max>]` (an open side
    `-inf` or `inf`); with no such line it fails with `<name> was not
    measured`, followed by ngspice's `Error: measure …` line when its
    stderr says that measurement failed.
  - **What reaches the board.** No passing value reaches the board. The
    run's `raw` is ngspice's stderr (empty for a quiet passing deck); its
    stdout stays in a file in the run's reports dir.
  - **Interpreter and PATH.** A deck spawns ngspice, never the project's
    interpreter, so a project whose only entries are decks needs no
    `[eda] python`, and its envelope carries no `gateHelper`; a run that
    mixes a pytest entry and a deck still needs one. `ngspice` must be on
    the PATH every eda child gets, the declared interpreter's venv `bin/`
    first; with none there, every verb that would run a deck is refused
    naming it, before any run opens (in the gate, after its check and drc
    stages). A project with no deck never looks for it.
  - **`--hermetic`.** Under `--hermetic` ngspice runs inside the hermetic
    wrap with a scratch `HOME` and the declared `env` kept, so a user
    `~/.spiceinit` is not read under it.
- **Closed tables.** `[eda]` (`python`, `traits`, `skidl`, `perfboard`,
  `kicad`, `ngspice`), `[eda.traits]`, `[eda.skidl]` (`scripts`, `env`, `netlists`), `[eda.perfboard]`
  (`boards`), `[eda.kicad]` (`pcb`, `sch`, `env`), `[eda.ngspice]` (`decks`,
  `env`), each board (`document`, `results`, `height_limit_mm`, `netlist`),
  each deck (`deck`, `meas`) and each bound (`min`, `max`) refuse a key they do
  not list, naming the keys they accept.
- **Retired.** `[eda] erc` is refused at any value, naming its new home,
  `[eda.skidl] scripts` with `netlist = "skidl"` in `[eda.traits]`. A
  `[targets]` entry of framework `eda-perfboard` is refused, naming its new
  home, a `[[eda.perfboard.boards]]` table with `layout = "perfboard"` in
  `[eda.traits]`. The rust, arduino, maven and python readers still skip an
  `eda-perfboard` entry.

Every refusal is made when the declaration is read, before anything is
posted, and names the file and the field.

## Development

Working on the Python client? Install the dev extras into your `.venv` so the
Python coverage gate (`python-crucible.py regression --coverage`) has
`coverage.py` available:

```sh
pip install -e '.[dev]'
```

The client suite needs the same extra: it builds wheels offline with `build`,
`hatchling` and `hatch-vcs`, and drives `pytest` and `ruff`. Run
`scripts/provision-test-caches.sh` once (it needs the network and `mvn`) to
fill the suite's maven repository under `.cache/test-suite/`, then run the
tiers with the `.venv` active, because the client scripts call `python3`:
`bun run test:unit`, `bun run test:integration`, `bun run test:client-unit` and
`bun run test:client-integration`, or `bun run test:regression` for the whole
bun suite and both client tiers in one run.

## Documentation

- [docs/RUNBOOK.md](https://github.com/anthill-tec/crucible/blob/master/docs/RUNBOOK.md) — operating the server (start/stop, db
  path, health, port/bind config).
- `clients/` — the per-stack reporting clients
  (`{bun,python,rust,mvn,arduino,go,eda}-crucible.py`) plus the shared TOON-AXI
  envelope module every one of them emits through. The Go client,
  `go-crucible.py`, streams `go test -json` to the board; it needs go 1.24 or
  later. Its `check` compiles the module (`go build ./...`), `check --tests`
  compiles test files too without running a test, and `--coverage` on `test`
  and `regression` sends each module's coverprofile as Go statement coverage
  (`go-coverprofile`, on the `lines` axis). Its `auto-ingest --reports
  <folder>` files a folder of JUnit reports (`junit.xml`, `TEST-*.xml`) as
  one run, as every client's does; without `--reports` it refuses. A Go project declares a tier by
  build tag: `//go:build <tier>` in a `_test.go` file that declares a test.
  The tier verbs `unit`, `module`, `integration`, `e2e` and `bdd` run only the
  tests the tier's tag adds, never an untagged test, into one run filed under
  its tier; a tier no module declares is refused, and so is a tier test whose
  name is also declared in a test file the untagged build compiles.
  `regression` runs the untagged tests and then every declared tier's tests.
  The `pre-merge-gate` runs each declared tier as a suite with its own row,
  filed under that tier, beside the `untagged` row (the whole run), filed
  under `regression`; `e2e` is listed and excluded.
  A run that kept coverage states a `coverage` block in its envelope: its
  lines and functions percents, its file count and its 10 least covered files.
  `run <event-id> --files <n>|all` lists a stored run's files in the same
  block, and a gate composed of several runs states each run's block as a row
  of `coverageRuns`.
  The EDA client, `eda-crucible.py`, runs an electronics project's pytest
  gates in the project's own interpreter and files each run's JUnit report
  under the `eda-pytest` framework. Its verbs are `test --tests <path or node
  id> …` (one run with no tier), the tier verbs `unit`, `module`,
  `integration`, `e2e` and `bdd`, `regression`, `check`, `drc`,
  `pre-merge-gate` and `auto-ingest`, beside the fleet's lifecycle, plan, cycle and status verbs.
  Its project dir is `--project-dir`, else `EDA_CRUCIBLE_PROJECT_DIR`, else
  the git repo of the working directory, else the working directory; a
  project whose eda work lives in a sub-project (`hardware/`) names that
  directory explicitly. Its key is `CRUCIBLE_PROJECT_KEY` from
  `<project-dir>/.env` only, never a parent's. Its interpreter is `--python`,
  else `EDA_CRUCIBLE_PYTHON`, else `crucible.toml` `[eda] python` (relative
  to the project dir); with none of the three, every verb that runs the
  interpreter is refused naming them and posts nothing (on `pre-merge-gate`,
  no outcome milestone, as on every client: a gate refused before any of its
  suites ran records no outcome milestone, so `cr-close` finds no result for
  it); a run whose entries are all ngspice decks needs
  none ("The decks" above). No interpreter is ever substituted: not a
  `<project-dir>/.venv/bin/python`, not the client's own. For a pytest run
  the chosen one must import pytest. When the interpreter sits in a venv
  (the parent of its directory holds `pyvenv.cfg`), every eda child runs with
  that venv's `bin/` first on `PATH`, `--hermetic` included, so a tool in the
  venv wins over one elsewhere on `PATH`; an interpreter in no venv leaves
  `PATH` as it is. A
  tier is declared by its eda entries, `[targets."<tier>"]` or
  `[targets."<tier>/<label>"]` with `framework = "eda-pytest"` and `paths`;
  each entry is its own pytest run, and `--entry` runs one. It refuses `test`
  without `--tests`, a tier with no entry, `regression` in a project with no
  entry, `pre-merge-gate` in a project left with no entry and no stage
  (naming the eda entries, `[eda.traits]`, `--skip-check` and
  `--skip-drc`), a declaration it cannot read, and an
  interpreter it cannot find or that cannot import pytest. Its declaration
  is "The eda declaration" above. Each run's
  verdict is `fail`, `skip` (only skipped tests filed) or `pass`, and the
  envelope lists the skipped tests with their reasons (`skipped[]`, at most
  20, the rest counted in `skippedNotListed`). The gate runs each entry as
  its own suite; `e2e` is listed and excluded. A project's verification
  levels map onto the tiers: L1 → `unit`, L1b → `module`, L2 →
  `integration`, L3 → `e2e` (excluded from the gate); `bdd` is unused.
  Its `check` is SKiDL ERC, configured by `netlist = "skidl"` in
  `[eda.traits]`: it runs each script `[eda.skidl] scripts` lists
  (`scripts = ["controller-board/board.py"]`, `.py` paths relative to the
  project dir or absolute) as `<interpreter> <script>`, headless, in the script's own
  directory, in the client's child environment with `[eda.skidl] env` set
  over it, so the project declares `KICAD8_SYMBOL_DIR` there (or the script
  sets it before it imports `skidl`). SKiDL's `ERC()` exits 0 on errors, so `check` reads each
  script's ERC summary line (`No errors or warnings found` reads as clean):
  a script fails on a non-zero exit, on errors, or on no summary line, and a
  script that runs ERC more than once fails when any of its summaries states
  errors. With
  `--agent` each failing script is filed as a `skidl` compile run. Without
  `netlist = "skidl"`, an explicit `check` is refused naming
  `[eda.traits] netlist`, before anything is posted. The gate runs `check`
  first when `netlist = "skidl"` is mapped and stops at `stage: check` when
  it fails (`--skip-check` skips it); without it the gate has no check stage
  and gives no warning.
  `check` also confirms each `[eda.skidl] netlists` netlist is fresh. A
  netlist is compared by its **canonical form**: its components (`ref`,
  `value`, `footprint`, and `libsource` lib and part) and its nets (name →
  set of `REF.PIN`); its `date`, `source`, `tool`, fields (SKiDL's `SKiDL
  Line` among them), `tstamps` and `sheet` are ignored. Its digest is the
  sha256 of that form serialised in a fixed order, so two runs a minute
  apart, or a run after a comment-only edit, have one digest; a text that is
  not a KiCad netlist is reported naming the file. `check` reads each
  declared netlist before the scripts run, runs every script in place, then
  compares: an unchanged circuit passes and the bytes it read are written
  back, so `check` leaves no date-only change in the tree; a changed circuit
  fails, naming the netlist (the script now produces a different circuit
  than the one committed), and the regenerated file is left as the change to
  commit; a declared netlist no script rewrote (its modification time and
  inode unchanged) fails, naming `[eda.skidl] scripts`. With `--agent` each
  failing netlist is filed as a `skidl` compile run naming it. The same
  holds in the gate's check stage, `--hermetic` too.
  Its `drc` is KiCad's own checks, configured by `drc = "kicad"` in
  `[eda.traits]`: it runs `kicad-cli pcb drc` on each `[eda.kicad] pcb` file,
  then `kicad-cli sch erc` on each `sch` file, every file even after one
  fails, each with `--format json --severity-error --exit-code-violations`,
  headless, in the project dir, with `[eda.kicad] env` set over the child
  environment. Each writes its JSON report to
  `<reports>/<i>-<stem>.drc.json` (or `.erc.json`), `<i>` its place in its
  list, so two files of the same stem keep both reports. kicad-cli is found on
  the PATH every eda child gets, the declared interpreter's venv `bin/`
  first; with none there, `drc` is refused naming it, before anything is
  posted. `drc` needs no interpreter. A file passes on exit 0 and fails on
  anything else: exit 5 means kicad-cli found errors. With `--agent` each
  failing file is filed as one compile run in the `kicad` format, its
  `source` the file's declared path: an exit 5's report as it was written,
  otherwise the line `kicad-cli <command> exited <n> on <path> (error)` and
  kicad-cli's output without its wx Debug lines. The envelope lists every
  file in `drc[]`. Without `drc = "kicad"`, an explicit `drc` is refused
  naming `[eda.traits] drc`, before anything is posted.
  The gate runs its check stage, then its drc stage when `drc = "kicad"` is
  mapped, then its suites, scoped or not. A failing file, or no kicad-cli,
  stops it at `stage: drc` with the shared step-abort help and warning, and
  no suite runs; `--skip-drc` skips the stage. Without the capability the
  gate has no drc stage and gives no warning. A project that declares no eda
  entry gates on its stages alone, and its passing envelope names the last
  (`stage: drc` when it maps `drc`); a drc-only gate needs no interpreter. A
  project left with no stage and no entry is refused.
- `clients/STATUS-CONTRACT.md` — the status/dashboard payload contract the
  orchestrators read.

## Filing a plan: one open CR per lane

An orchestrator files a CR's cycle plan through any stack's client:

```sh
<stack>-crucible.py plan-file --cr <cr> --wave <n> \
  --cycle C1 --cycle-kind red-green --agent <agentId>
```

The plan's track is `$WORKFLOW_ROLE` when it is set (`mainline`, `track-2`, `2`), and none
otherwise. **One lane holds at most one open CR.** While another CR has an open plan on the
lane the new plan would take, the board refuses it and stores nothing. This holds in any wave,
and whether or not either CR is in the queue. What a lane is depends on the project's queue:

- **Solo** — the queue declares at most one track. The project has one lane, and every plan
  is on it, whatever its track.
- **Multi-track** — the queue declares more than one track. A plan's lane is its track,
  normalised to `track-<n>` (`2`, `track-2` and `Track 2` are one lane). A plan with no track,
  or with `mainline` as its track, is on the Mainline lane.

The refusal is HTTP 409 with `code: in-flight`, the word `next` uses when it answers `HOLD`.
It names the CR that holds the lane (`openCr`), its plan (`openPlanId`) and the lane (`lane`:
`track-<n>`, or `null` for the Solo and the Mainline lane). When a lane holds more than one
open plan, the one with the lowest plan id is named. `plan-file` answers `ok: false` with
those fields, its `code`, and `cr` still the CR you asked for. To free the lane, close the
holder's plan (`cr-close --cr <openCr> --commit <sha> --agent <agentId>`) or abort it
(`abort --cr <openCr> --user-approved --agent <agentId>`, with its change record); `next`
shows what the board holds.

The wave guard answers first: a plan for a CR in another wave while a wave holds open work is
still refused 400 `already-active`, and one whose earlier wave is unfinished 400
`out-of-order`. Re-filing a CR whose own plan is open is refused 400, as before.

**`next` and this refusal agree.** `next`'s `in-flight` names the CR whose open plan holds
the lane, by the refusal's own rule. The lane `next` asks about is its `--track` value, or no
track; a Solo project has one lane. Every open plan counts, in any wave or release, queued or
not, and the lane is the plan's own track, not its queue entry's. So `next` answers `HOLD`
with `in-flight` exactly when the lane refusal (409 `in-flight`) would refuse the plan it
names. The wave guard answers first and is not what `next` reports: where it refuses
(`already-active`, `out-of-order`), filing that plan is refused 400 with its code instead. A
queue entry that reads `IN_PROGRESS` holds nothing by itself: its plan holds only the lane it
was filed on.

## Telling Crucible a release shipped

Crucible does not observe your release process, so a release only appears on the
board if something reports it. This is worth stating explicitly because **not
every stack has a release script** — the pattern below is the strategy, and the
script is only one way to run it.

The unit is a `release` **milestone**, posted through any stack's client:

```sh
<stack>-crucible.py milestone --type release \
  --label 1.4.0 --commit "$(git rev-list -n1 1.4.0)" --agent <agentId>
```

`--agent` is **required** and has no fallback: an agent identity is a real
registration, and a derived default would plant a phantom row on the agent rail.
`$WORKFLOW_ROLE` is a track lane (`mainline` | `track-n`), not an identity.

**What depends on it.** Skip this and the loss is silent but wide: the roadmap
draws no release-boundary rows (nothing distinguishes work *in* a release from
work deferred past it), gate retirement has no completion event to fire on, and
delivery forecasting has no release to anchor to. Three releases of this project
shipped with no record at all before the gap was noticed.

**Adoption strategies**, in the order most projects should consider them:

1. **Release script / ceremony hook** — if the stack has one (`release.sh`, a
   Maven release plugin, `cargo release`), post the milestone *after the push
   succeeds*, so a recorded release always corresponds to a real remote tag.
2. **CI on tag push** — no release script needed: a tag-triggered job posts the
   milestone. Best fit for stacks whose release *is* "push a tag".
3. **By hand, once per release** — a single command, entirely acceptable for
   small projects. Better a manual report than an unrecorded release.
4. **Backfill** — already shipped releases can be replayed from their tags at
   any time; reporting is idempotent per tag/commit.

**Two rules learned the hard way.** Make reporting **non-fatal** — never roll
back or fail a published release because a tracking call failed; the artifact is
already public and the record can be backfilled. But check the **identity at
preflight**, before the tag exists, because a non-fatal report that fails at the
end is a warning nobody reads: this project's ceremony exited clean while
recording nothing, three times. Fail early, warn late.

## Version

Published on [PyPI](https://pypi.org/project/crucible-axi/) (`crucible-axi`) and
[npm](https://www.npmjs.com/package/@anthill-tec/crucible-server) (`@anthill-tec/crucible-server`).

The authoritative value is the **git tag** and what those two registries serve; `package.json`
is aligned to it by the release ceremony. This section deliberately carries no version number:
it went stale at 0.1.3 because a hotfix merge-back bumped the manifest and not this file.
