"""CR-CRU-090 C6 (AC8) -- the INTEGRATION guard: the real `crucible-axi
install` entry point, end to end, on disk.

This file is deliberately its own module: it is the CR's NAMED integration
test, the one a merge sign-off cites, so it must be trivially findable rather
than buried among the fleet stage's unit contracts.

What separates it from every other CR-CRU-090 test: nothing here calls
`install.run_install`. Every assertion is driven through
`cli.main(["install", "--target-dir", <scratch>])` -- the production seam
`main` -> `_build_parser()` -> `cmd_install(args)` -> `run_install(...)` ->
printed TOON-AXI envelope -> exit code. The 0.1.2 defect was not a broken
stage; it was a call path that materialised nothing while a manifest published
six paths into the void. A stage tested in isolation cannot see that. Only the
entry point can.

The six guards, each an entry-point observation:

- The exit code plus the WIRING: `cli.main` returns 0 and the target dir it was
  ASKED for is the one that ends up holding both `clients/` and the manifest.
- AC2 through the entry point: `<target-dir>/clients/` holds EXACTLY the ten
  packaged files, each byte-identical to `manifest.source_clients_dir()`'s
  copy. Bytes, never sizes -- a truncated copy passes a size check.
- AC3 through the entry point: the manifest ACTUALLY WRITTEN at
  `<target-dir>/crucible-clients.json` publishes six paths that all exist, are
  readable, are non-empty, and are anchored under the requested target. This is
  the assertion that fails on 0.1.2, and it is the definitive proof of the call
  path: the file it reads exists only if `args.target_dir` reached
  `run_install`, and its contents resolve only if `fleet` ran before
  `manifest`.
- Ordering is proved from the OPERATOR-VISIBLE artifact: the envelope
  `cmd_install` prints names the `fleet` stage, and names it before `manifest`.
  The assertion is on the printed text's order, not on `run_install`'s return
  value -- what the operator sees is the contract.
- `--target-dir` is really honoured: `$HOME` is pinned to a scratch dir for the
  duration of every test, and the DEFAULT target (`~/.crucible`) must stay
  absent. The operator's real `~/.crucible` is never touched by this file.
- A second invocation converges, and `--force` re-copies. Note the shape of
  this one: `cmd_install` publishes only `{name, path}` (plus the `[server]`
  stage's `bun`) per stage row, so `converged` is NOT a field of the printed
  envelope. At the entry point convergence is therefore observable as the
  ABSENCE OF A REWRITE -- the ten files' mtimes survive the second run and
  move under `--force`. Backdating to a sentinel mtime first makes that
  independent of filesystem clock resolution. Kept light on purpose: cycle 264
  owns the deep convergence contract; this is only its entry-point echo.

The `[server]` and `[unit]` stages are ALWAYS stubbed, via
`mock.patch.dict(install.DEFAULT_STAGE_RUNNERS, ...)`: the real `[server]` runs
`bun add -g` and provisions GLOBALLY, and the real `[unit]` (CR-CRU-070) writes
a systemd `--user` unit and drives `systemctl --user enable --now` against the
OPERATOR'S user manager. The `fleet` and `manifest` stages are REAL -- that is
the entire point of AC8.

Every test owns a `tempfile.mkdtemp` scratch target and a scratch `$HOME`,
both under `/tmp`, and removes them. Nothing is written inside the repo, into
`~/.crucible`, or into the operator's systemd unit directory.
"""

import contextlib
import importlib
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock
from tests.client import install_clients_candidates
from tests.client.gate_wheel_contract import (
    GATE_HELPER_KEY,
    GATE_PERFBOARD_IN_WHEEL,
    GATE_PERFBOARD_SOURCE,
    WHEELS_DIRNAME,
    expected_record_row,
    expected_wheel_members,
    gate_wheel_name,
    gate_wheel_path,
    gate_wheels_in,
    metadata_problems,
    record_problems,
    record_row,
    wheel_members,
)

REPO_ROOT = Path(__file__).resolve().parents[3]

# The packaged fleet, exactly. Seven clients plus the shared modules
# they load BY FILE PATH from their own directory plus the status contract the
# manifest publishes as `status` plus (CR-CRU-138 §S4) the distribution's own
# limit declarations, which travel as package data beside the module that
# reads them.
EXPECTED_FLEET_FILES = frozenset({
    "bun-crucible.py",
    "python-crucible.py",
    "rust-crucible.py",
    "mvn-crucible.py",
    "arduino-crucible.py",
    "go-crucible.py",
    "eda-crucible.py",
    "_crucible_axi.py",
    # The run pipeline `_crucible_axi.py` loads BY FILE PATH from its own
    # directory and re-exports.
    "_crucible_run.py",
    # The release-notes verb's module, loaded the same way and as eagerly.
    "_crucible_release.py",
    # A project's own verbs' module, loaded the same way and as eagerly.
    "_crucible_project.py",
    # The shared lint runner every client's `lint` verb is built on, loaded
    # the same way and as eagerly.
    "_crucible_lint.py",
    # The board a client posts to, loaded the same way and as eagerly.
    "_crucible_board.py",
    "_crucible_scope.py",
    # The hermetic runner, loaded the same way and as eagerly, and the
    # tripwire it starts by path beside itself.
    "_crucible_hermetic.py",
    "_crucible_tripwire.py",
    "toon.py",
    "STATUS-CONTRACT.md",
    # CR-CRU-138 §S4 -- the distribution's own limit declarations, package
    # data beside the module that reads them. `_crucible_axi.py` resolves
    # them from its OWN directory, so a fleet laid down without this file is
    # a fleet whose every verb raises the moment the operator's editable
    # `<install>/crucible.toml` is absent.
    "crucible.toml",
    "subtest_runner.py",
    # The shipped Vitest reporter, in the `reporters/` subdirectory the client
    # hands a runner as `CRUCIBLE_REPORTERS`. Named by its path under
    # `clients/`.
    "reporters/vitest-crucible.ts",
    "reporters/playwright-crucible.ts",
    # The shipped declaration schema: every stack's Crucible declaration, for
    # writers outside the clients. The manifest lists it as
    # `declaration_schema`.
    "crucible-declaration.schema.json",
})


def _landed_fleet_listing(clients_dir):
    """Every regular file under `clients_dir`, recursively, as a path relative
    to it with `/` separators -- the shape `EXPECTED_FLEET_FILES` names."""
    listing = set()
    for directory, _, files in os.walk(clients_dir):
        for name in files:
            relative = os.path.relpath(os.path.join(directory, name), clients_dir)
            listing.add(Path(relative).as_posix())
    return listing

CLIENT_STACKS = ("bun", "python", "rust", "mvn", "arduino", "go", "eda")

FLEET_STAGE_NAME = "fleet"
MANIFEST_STAGE_NAME = "manifest"
SERVER_STAGE_NAME = "server"
# CR-CRU-069/070 -- the develop-side install grew a fourth stage, `[unit]`,
# which writes a systemd `--user` unit and drives `systemctl --user enable
# --now`. Every default-table run below therefore stubs it as well as
# `[server]`: an unsandboxed `[unit]` reaches the OPERATOR'S real user manager
# (pinning `$HOME` alone does not stop it -- `$XDG_CONFIG_HOME` is the other
# unit-dir resolution rule, and `systemctl` is resolved off PATH).
UNIT_STAGE_NAME = "unit"
CLIENTS_DIRNAME = "clients"
MANIFEST_FILENAME = "crucible-clients.json"

# The default `--target-dir` the parser declares, relative to `$HOME`. Pinned
# `$HOME` makes it a scratch path; it must NEVER be created when the operator
# passed `--target-dir`.
DEFAULT_TARGET_BASENAME = ".crucible"

# A sentinel mtime well in the past (2001-09-09T01:46:40Z). Convergence is
# decided on BYTES, so backdating cannot change the verdict -- it only makes
# "was this file rewritten?" answerable without depending on clock resolution.
SENTINEL_MTIME_NS = 1_000_000_000_000_000_000


def _ensure_repo_root_on_path():
    root_str = str(REPO_ROOT)
    if root_str not in sys.path:
        sys.path.insert(0, root_str)


def _import_fresh(*module_names):
    """Import the named `crucible_axi` modules from the repo-root checkout,
    dropping any already-imported copy first, so `STAGE_ORDER`,
    `DEFAULT_STAGE_RUNNERS` and `cli._COMMANDS` read here are THIS tree's and
    never an installed wheel's. `cli` is imported last so its module-level
    `from crucible_axi import install, manifest` binds the fresh pair."""
    _ensure_repo_root_on_path()
    for name in module_names:
        sys.modules.pop(name, None)
    modules = tuple(importlib.import_module(name) for name in module_names)
    # CR-CRU-260: the core `crucible_axi.cli` vendors takes the test install;
    # `tearDownModule` purges this generation, so the binding stays here.
    manifest = importlib.import_module("crucible_axi.manifest")
    manifest._CLIENTS_CANDIDATES = install_clients_candidates(manifest)
    return modules


def _fast_provision_server_stage(target_dir, force):
    """A `[server]` stage double that PROVISIONS instantly: no subprocess, no
    network, no Bun, no global `bun add -g`. Matches the `(target_dir, force)`
    runner protocol, so `_stage_options` injects nothing extra.

    It reports a `bun` path because the REAL stage always does (CR-CRU-066 --
    the resolved executable the install ran), and `cli.py` adds that field to
    the printed row CONDITIONALLY. A stub that omitted it left the four rows
    carrying identical keys, which is the only condition under which
    `_extract_tabular_fields` (toon.py) emits the TABULAR form -- so this
    fixture printed an envelope shape a real install has never produced, and
    every assertion made against it was made against the stub rather than
    against what an operator sees. That is this CR's own defect one layer
    down: two halves each tested against something that was not the other.
    """
    return {"path": os.path.join(target_dir, "server"), "converged": False,
            "bun": os.path.join(target_dir, "bun", "bin", "bun")}


def _fast_unit_stage(target_dir, force):
    """A `[unit]` stage double that provisions NOTHING: no unit file, no
    `systemctl`, no user manager. Matches the `(target_dir, force)` runner
    protocol, so `_stage_options` injects nothing extra."""
    return {"path": os.path.join(target_dir, UNIT_STAGE_NAME),
            "converged": False}


def _parse_stage_rows(stdout: str) -> list[tuple[str, str]]:
    """The `stages[N]` rows of a printed TOON-AXI install envelope, IN PRINTED
    ORDER, as `(name, path)` pairs.

    Reads only what the operator reads, and reads BOTH shapes TOON emits,
    because which one an install prints is not this suite's to decide: the
    tabular `stages[N]{name,path}:` form is used only when EVERY row carries
    identical keys, and a real install has never satisfied that -- the
    `[server]` stage reports its resolved `bun` path (CR-CRU-066) and the
    `[manifest]` stage its `server_config` report (CR-CRU-138 §S2), so
    production envelopes are the LIST form. A parser that understood only the
    table was reading the shape this suite's own stub happened to produce,
    which is how it would have gone green on an envelope no operator sees.

    In the list form a row OPENS at `- name: <n>` and its own keys sit one
    level in; `path` is taken ONLY at that level, never from a nested block --
    `server_config:` carries a `path:` of its own, and a parser that took the
    first one it met would report the stage's path as the nested one.
    """
    lines = stdout.splitlines()
    header = next(
        (i for i, line in enumerate(lines)
         if line.strip().startswith("stages[")),
        None,
    )
    if header is None:
        return []
    header_indent = len(lines[header]) - len(lines[header].lstrip())
    tabular = "{" in lines[header]
    rows: list[list[str]] = []
    key_indent = None
    for line in lines[header + 1:]:
        if not line.strip():
            break
        indent = len(line) - len(line.lstrip())
        if indent <= header_indent:  # dedent ends the block
            break
        entry = line.strip()
        if tabular:
            name, _, path = entry.partition(",")
            if not path:
                break
            rows.append([name, path])
            continue
        if entry.startswith("- name:"):
            key_indent = indent + 2
            rows.append([entry.split(":", 1)[1].strip(), ""])
        elif (rows and indent == key_indent
                and entry.startswith("path:")):
            rows[-1][1] = entry.split(":", 1)[1].strip()
    return [(name, path) for name, path in rows]


class _CliInstallCase(unittest.TestCase):
    """Shared fixture: a throwaway target dir, a pinned throwaway `$HOME`, the
    `[server]` and `[unit]` stages stubbed, and every invocation made through
    `cli.main`."""

    def setUp(self):
        self.install, self.manifest, self.cli = _import_fresh(
            "crucible_axi.install", "crucible_axi.manifest", "crucible_axi.cli")
        self.target = tempfile.mkdtemp(prefix="cr090-cli-target-")
        self.addCleanup(shutil.rmtree, self.target, ignore_errors=True)
        # Pin $HOME so the parser's `~/.crucible` default resolves inside the
        # scratch, never the operator's real home. Held for the whole test.
        # $HOME alone does not isolate the real `[manifest]` stage: the
        # server's store (and the `crucible.toml` beside it) resolves from
        # $XDG_DATA_HOME first, its database from $CRUCIBLE_DB (else an
        # existing `<cwd>/data/crucible.db`), and the provisioned server from
        # $BUN_INSTALL. Each is pinned under the scratch home, so the stage
        # neither reads nor writes the operator's server config.
        self.home = tempfile.mkdtemp(prefix="cr090-cli-home-")
        self.addCleanup(shutil.rmtree, self.home, ignore_errors=True)
        home_patch = mock.patch.dict(os.environ, {
            "HOME": self.home,
            "XDG_DATA_HOME": os.path.join(self.home, "data-home"),
            "BUN_INSTALL": os.path.join(self.home, "bun-install"),
            "CRUCIBLE_DB": os.path.join(self.home, "store", "crucible.db"),
        })
        home_patch.start()
        self.addCleanup(home_patch.stop)

    def clients_dir(self) -> str:
        return os.path.join(self.target, CLIENTS_DIRNAME)

    def manifest_path(self) -> str:
        return os.path.join(self.target, MANIFEST_FILENAME)

    def default_target(self) -> str:
        """The `--target-dir` default the parser declares, under pinned $HOME."""
        return os.path.join(self.home, DEFAULT_TARGET_BASENAME)

    def source_clients_dir(self) -> str:
        return self.manifest.source_clients_dir()

    def run_cli_install(self, *extra_argv) -> tuple[int, str]:
        """Drive the PRODUCTION entry point and return `(exit_code, stdout)`.

        The `[server]` and `[unit]` stages are stubbed -- `fleet` and
        `manifest` are the real runners, which is the entire point of AC8.
        `[unit]` is a double and not merely env-sandboxed because it is the one
        stage that hands work to the operator's own systemd user manager, and a
        test must never reach it. Stdout is captured so the envelope does not
        pollute the test runner's output and can be quoted in failure messages.
        """
        argv = ["install", "--target-dir", self.target, *extra_argv]
        buffer = io.StringIO()
        with (mock.patch.dict(self.install.DEFAULT_STAGE_RUNNERS,
                              {SERVER_STAGE_NAME: _fast_provision_server_stage,
                               UNIT_STAGE_NAME: _fast_unit_stage}),
              contextlib.redirect_stdout(buffer)):
            code = self.cli.main(argv)
        return code, buffer.getvalue()

    def assertFleetLanded(self, stdout):
        """The ten files are on disk under the REQUESTED target -- asserted
        as a precondition wherever a later step would otherwise crash on a
        missing path, so the failure names the defect instead of raising
        FileNotFoundError."""
        clients_dir = self.clients_dir()
        self.assertTrue(
            os.path.isdir(clients_dir),
            f"AC2/AC8 -- {clients_dir} does not exist: `cli.main install "
            f"--target-dir` laid NO fleet down under the target it was given. "
            f"envelope:\n{stdout}")
        landed = _landed_fleet_listing(clients_dir)
        self.assertEqual(
            EXPECTED_FLEET_FILES, landed,
            f"AC2/AC8 -- <target-dir>/clients/ must hold EXACTLY the "
            f"{len(EXPECTED_FLEET_FILES)} packaged fleet files after "
            f"`cli.main install`. "
            f"missing={sorted(EXPECTED_FLEET_FILES - landed)} "
            f"unexpected={sorted(landed - EXPECTED_FLEET_FILES)}. "
            f"envelope:\n{stdout}")

    def fleet_mtimes(self) -> dict[str, int]:
        return {
            name: os.stat(os.path.join(self.clients_dir(), name)).st_mtime_ns
            for name in sorted(EXPECTED_FLEET_FILES)
        }

    def backdate_fleet(self):
        """Stamp every laid-down file with the sentinel mtime, so a rewrite on
        the next run is detectable regardless of filesystem clock resolution."""
        for name in EXPECTED_FLEET_FILES:
            os.utime(os.path.join(self.clients_dir(), name),
                     ns=(SENTINEL_MTIME_NS, SENTINEL_MTIME_NS))

    def assertCliOk(self, code, stdout, argv_note=""):
        self.assertEqual(
            0, code,
            f"AC8 -- `crucible-axi install --target-dir <scratch>"
            f"{argv_note}` must exit 0 through cli.main with only the "
            f"[server] and [unit] stages stubbed; got {code}. "
            f"envelope:\n{stdout}")


class CliMainInstallWiringTest(_CliInstallCase):
    """AC8 -- the CALL PATH: `cli.main` returns 0 and the target dir it was
    asked for is the one that ends up populated."""

    def test_cli_main_install_returns_zero_and_populates_the_requested_target(self):
        code, stdout = self.run_cli_install()
        self.assertCliOk(code, stdout)
        self.assertTrue(
            os.path.isdir(self.clients_dir()),
            f"AC8 -- cli.main must lay the fleet down under the "
            f"--target-dir it was GIVEN; {self.clients_dir()} is absent, so "
            f"args.target_dir never reached run_install (or no stage "
            f"materialises it). envelope:\n{stdout}")
        self.assertTrue(
            os.path.isfile(self.manifest_path()),
            f"AC8 -- the manifest must be written into the GIVEN "
            f"--target-dir; {self.manifest_path()} is absent. "
            f"envelope:\n{stdout}")

    def test_cli_main_install_emits_exactly_one_ok_install_envelope(self):
        """The operator-visible contract of the entry point: one envelope, verb
        `install`, `ok: true` -- the only thing a caller of the console script
        can observe besides the exit code."""
        code, stdout = self.run_cli_install()
        self.assertCliOk(code, stdout)
        self.assertEqual(
            1, stdout.count("verb: install"),
            f"AC8 -- cmd_install must emit EXACTLY ONE `install` envelope on "
            f"stdout; envelope:\n{stdout}")
        self.assertIn(
            "ok: true", stdout,
            f"AC8 -- the printed envelope must report ok: true when every "
            f"stage ran; envelope:\n{stdout}")


class CliMainInstallFleetBytesTest(_CliInstallCase):
    """AC2, through the entry point -- exactly the ten packaged files land
    under `<target-dir>/clients/`, byte-identical to their source."""

    def test_cli_main_install_lands_exactly_the_packaged_fleet_files(self):
        code, stdout = self.run_cli_install()
        self.assertCliOk(code, stdout)
        self.assertFleetLanded(stdout)

    def test_cli_main_install_lands_each_fleet_file_byte_identical(self):
        code, stdout = self.run_cli_install()
        self.assertCliOk(code, stdout)
        source_dir = self.source_clients_dir()
        for name in sorted(EXPECTED_FLEET_FILES):
            source = Path(source_dir) / name
            landed = Path(self.clients_dir()) / name
            self.assertTrue(
                landed.is_file(),
                f"AC2/AC8 -- {name} did not land at {landed}. "
                f"envelope:\n{stdout}")
            self.assertEqual(
                source.read_bytes(), landed.read_bytes(),
                f"AC2/AC8 -- {name} must be BYTE-IDENTICAL to its source "
                f"{source}; a size- or mtime-based copy would pass a "
                f"truncated file. source={source.stat().st_size}B "
                f"landed={landed.stat().st_size}B. envelope:\n{stdout}")


class CliMainInstallManifestResolvesTest(_CliInstallCase):
    """AC3, through the entry point -- THE definitive call-path proof.

    The manifest read here is the one `cmd_install` actually caused to be
    written, at the target dir the CLI was actually given, and every path it
    publishes must resolve. It is the assertion that fails on 0.1.2, and it
    cannot pass unless: `args.target_dir` reached `run_install`, the `fleet`
    stage ran, and it ran BEFORE `manifest`.
    """

    def test_cli_main_install_publishes_a_manifest_whose_six_paths_all_resolve(self):
        code, stdout = self.run_cli_install()
        self.assertCliOk(code, stdout)
        self.assertTrue(
            os.path.isfile(self.manifest_path()),
            f"AC3/AC8 -- no manifest at {self.manifest_path()}; the CLI "
            f"either ignored --target-dir or never ran [manifest]. "
            f"envelope:\n{stdout}")
        document = json.loads(
            Path(self.manifest_path()).read_text(encoding="utf-8"))
        clients = document.get("clients", {})
        self.assertEqual(
            set(CLIENT_STACKS), set(clients),
            f"the manifest must publish all seven stacks; "
            f"got {sorted(clients)}. envelope:\n{stdout}")
        published = [clients[stack] for stack in CLIENT_STACKS]
        published.append(document.get("status"))
        self.assertEqual(
            len(CLIENT_STACKS) + 1, len(published),
            f"AC3/AC8 -- {len(CLIENT_STACKS) + 1} published paths expected "
            f"(seven clients + status); got {published!r}. envelope:\n{stdout}")
        anchor = self.clients_dir() + os.sep
        for path in published:
            self.assertTrue(
                isinstance(path, str) and path.startswith(anchor),
                f"AC3/AC8 -- every published path must be anchored under the "
                f"REQUESTED target's clients dir {anchor!r}; got {path!r}. "
                f"A path elsewhere means the CLI installed somewhere other "
                f"than the --target-dir it was given. envelope:\n{stdout}")
            self.assertTrue(
                os.path.exists(path),
                f"AC3/AC8 -- the manifest publishes {path!r}, which does NOT "
                f"exist: the 0.1.2 defect, now seen from the production entry "
                f"point. envelope:\n{stdout}")
            self.assertTrue(
                os.path.isfile(path),
                f"AC3/AC8 -- published path {path!r} is not a regular file. "
                f"envelope:\n{stdout}")
            self.assertGreater(
                os.path.getsize(path), 0,
                f"AC3/AC8 -- published path {path!r} is EMPTY; an existing "
                f"but empty file is as dead a feed as a missing one. "
                f"envelope:\n{stdout}")
            self.assertTrue(
                os.access(path, os.R_OK),
                f"AC3/AC8 -- published path {path!r} is not readable. "
                f"envelope:\n{stdout}")

    def test_cli_main_install_names_the_eda_client_it_lays_down_byte_for_byte(self):
        """The eda client, through the entry point: the manifest's
        `clients.eda` names `<target-dir>/clients/eda-crucible.py`, and the
        file at that path is byte-identical to the packaged source."""
        code, stdout = self.run_cli_install()
        self.assertCliOk(code, stdout)
        document = json.loads(
            Path(self.manifest_path()).read_text(encoding="utf-8"))
        clients = document.get("clients", {})
        expected = os.path.join(self.clients_dir(), "eda-crucible.py")
        self.assertEqual(
            expected, clients.get("eda"),
            f"`crucible-clients.json` must name the eda client at {expected!r} "
            f"under `clients.eda`; got clients={clients!r}. "
            f"envelope:\n{stdout}")
        landed = Path(expected)
        self.assertTrue(
            landed.is_file(),
            f"the install must lay `eda-crucible.py` down at {landed}. "
            f"envelope:\n{stdout}")
        source = Path(self.source_clients_dir()) / "eda-crucible.py"
        self.assertEqual(
            source.read_bytes(), landed.read_bytes(),
            f"the landed eda client must be byte-identical to {source}. "
            f"envelope:\n{stdout}")


class CliMainInstallEnvelopeOrderTest(_CliInstallCase):
    """AC1/AC8 -- the ordering the OPERATOR sees. Asserted on the printed
    envelope's stage rows, never on `run_install`'s return value."""

    def test_printed_envelope_names_the_fleet_stage_with_the_clients_path(self):
        code, stdout = self.run_cli_install()
        self.assertCliOk(code, stdout)
        rows = dict(_parse_stage_rows(stdout))
        self.assertIn(
            FLEET_STAGE_NAME, rows,
            f"AC1/AC8 -- the printed envelope must name a {FLEET_STAGE_NAME!r} "
            f"stage; rows={sorted(rows)}. envelope:\n{stdout}")
        self.assertTrue(
            rows[FLEET_STAGE_NAME].endswith("/" + CLIENTS_DIRNAME),
            f"AC1/AC8 -- the printed {FLEET_STAGE_NAME!r} row's path must end "
            f"/{CLIENTS_DIRNAME}; got {rows[FLEET_STAGE_NAME]!r}. "
            f"envelope:\n{stdout}")

    def test_printed_envelope_names_fleet_before_manifest(self):
        code, stdout = self.run_cli_install()
        self.assertCliOk(code, stdout)
        names = [name for name, _ in _parse_stage_rows(stdout)]
        self.assertIn(
            FLEET_STAGE_NAME, names,
            f"AC1/AC8 -- printed stage rows carry no {FLEET_STAGE_NAME!r}; "
            f"names={names}. envelope:\n{stdout}")
        self.assertIn(MANIFEST_STAGE_NAME, names)
        self.assertLess(
            names.index(FLEET_STAGE_NAME), names.index(MANIFEST_STAGE_NAME),
            f"AC1/AC8 -- the envelope the operator reads must present "
            f"{FLEET_STAGE_NAME!r} BEFORE {MANIFEST_STAGE_NAME!r}: the paths "
            f"are laid down before they are published. names={names}. "
            f"envelope:\n{stdout}")


class CliMainInstallTargetDirHonouredTest(_CliInstallCase):
    """AC8 -- `--target-dir` is really honoured: the DEFAULT target
    (`~/.crucible`, resolved under a pinned scratch `$HOME`) stays absent."""

    def test_default_home_crucible_target_is_never_created(self):
        self.assertFalse(
            os.path.exists(self.default_target()),
            "fixture -- the scratch $HOME must start without .crucible")
        code, stdout = self.run_cli_install()
        self.assertCliOk(code, stdout)
        self.assertFalse(
            os.path.exists(self.default_target()),
            f"AC8 -- `install --target-dir <scratch>` must write NOTHING to "
            f"the parser's default target; {self.default_target()} was "
            f"created, which on an operator's machine is their real "
            f"~/.crucible. envelope:\n{stdout}")
        self.assertTrue(
            os.path.isdir(self.clients_dir()),
            f"AC8 -- and the fleet must have landed under the requested "
            f"target instead. envelope:\n{stdout}")


class CliMainInstallSecondRunTest(_CliInstallCase):
    """AC5/AC8 -- the entry-point echo of convergence. `cmd_install` prints
    only `{name, path}` per stage, so `converged` is not an envelope field;
    at this level convergence IS the absence of a rewrite."""

    def test_second_cli_main_install_rewrites_nothing(self):
        first_code, first_stdout = self.run_cli_install()
        self.assertCliOk(first_code, first_stdout)
        self.assertFleetLanded(first_stdout)
        self.backdate_fleet()
        before = self.fleet_mtimes()

        second_code, second_stdout = self.run_cli_install()
        self.assertCliOk(second_code, second_stdout, argv_note=" (2nd run)")
        self.assertIn(
            FLEET_STAGE_NAME, dict(_parse_stage_rows(second_stdout)),
            f"AC8 -- the second invocation must still report the "
            f"{FLEET_STAGE_NAME!r} stage. envelope:\n{second_stdout}")
        self.assertEqual(
            before, self.fleet_mtimes(),
            f"AC5/AC8 -- a second `cli.main install` over an unchanged target "
            f"must CONVERGE: bytes already match, so not one of the ten "
            f"files is rewritten. envelope:\n{second_stdout}")

    def test_force_re_copies_every_fleet_file_through_the_entry_point(self):
        first_code, first_stdout = self.run_cli_install()
        self.assertCliOk(first_code, first_stdout)
        self.assertFleetLanded(first_stdout)
        self.backdate_fleet()
        before = self.fleet_mtimes()

        force_code, force_stdout = self.run_cli_install("--force")
        self.assertCliOk(force_code, force_stdout, argv_note=" --force")
        after = self.fleet_mtimes()
        unchanged = sorted(name for name in before if before[name] == after[name])
        self.assertEqual(
            [], unchanged,
            f"AC5/AC8 -- `--force` through the entry point must re-copy EVERY "
            f"fleet file unconditionally; these were left alone: "
            f"{unchanged}. envelope:\n{force_stdout}")


class CliMainInstallBuildsTheGateWheelTest(_CliInstallCase):
    """`crucible-axi install --target-dir` builds the crucible-gate wheel
    into `<target>/wheels/` and the manifest it writes lists it."""

    def install_and_read_manifest(self) -> dict:
        code, stdout = self.run_cli_install()
        self.assertCliOk(code, stdout)
        return json.loads(Path(self.manifest_path()).read_text(encoding="utf-8"))

    def test_the_install_writes_the_gate_wheel_the_manifest_lists(self):
        document = self.install_and_read_manifest()
        version = document["version"]
        wheel = gate_wheel_path(self.target, version)
        self.assertEqual(
            [gate_wheel_name(version)], gate_wheels_in(self.target),
            f"`crucible-axi install --target-dir {self.target}` writes exactly "
            f"one gate wheel into {os.path.join(self.target, WHEELS_DIRNAME)}, "
            f"named with the manifest's version {version!r}; the target holds "
            f"{sorted(os.listdir(self.target))}")
        self.assertEqual(
            {"path": wheel, "version": version}, document.get(GATE_HELPER_KEY),
            f"the manifest lists the gate wheel as `{GATE_HELPER_KEY}`; got "
            f"{document.get(GATE_HELPER_KEY)!r}")

    def test_the_gate_wheel_the_install_writes_has_a_record_pip_accepts(self):
        document = self.install_and_read_manifest()
        wheel = gate_wheel_path(self.target, document["version"])
        self.assertTrue(os.path.isfile(wheel), f"no gate wheel at {wheel}")
        self.assertEqual([], record_problems(wheel), f"the RECORD of {wheel}")
        self.assertEqual([], metadata_problems(wheel, document["version"]),
                         f"the METADATA and WHEEL of {wheel}")

    def test_the_gate_wheel_the_install_writes_carries_the_perfboard_capture_module(self):
        document = self.install_and_read_manifest()
        wheel = gate_wheel_path(self.target, document["version"])
        self.assertTrue(os.path.isfile(wheel), f"no gate wheel at {wheel}")
        self.assertEqual(
            expected_wheel_members(document["version"]), wheel_members(wheel),
            f"the gate wheel `crucible-axi install` writes packs "
            f"{GATE_PERFBOARD_IN_WHEEL} beside crucible_gate/__init__.py")
        self.assertEqual(
            expected_record_row(GATE_PERFBOARD_SOURCE.read_bytes()),
            record_row(wheel, GATE_PERFBOARD_IN_WHEEL),
            f"the RECORD of {wheel} lists {GATE_PERFBOARD_IN_WHEEL} with its "
            f"sha256 and size")

    def test_the_gate_wheel_adds_nothing_under_clients(self):
        code, stdout = self.run_cli_install()
        self.assertCliOk(code, stdout)
        self.assertNotEqual([], gate_wheels_in(self.target),
                            f"no gate wheel under {self.target}/{WHEELS_DIRNAME}")
        self.assertFleetLanded(stdout)

    def test_a_second_install_rewrites_not_the_gate_wheel(self):
        document = self.install_and_read_manifest()
        wheel = gate_wheel_path(self.target, document["version"])
        self.assertTrue(os.path.isfile(wheel), f"no gate wheel at {wheel}")
        os.utime(wheel, ns=(SENTINEL_MTIME_NS, SENTINEL_MTIME_NS))
        code, stdout = self.run_cli_install()
        self.assertCliOk(code, stdout, argv_note=" (2nd run)")
        self.assertEqual(
            SENTINEL_MTIME_NS, os.stat(wheel).st_mtime_ns,
            f"a second install with nothing changed converges: the gate wheel "
            f"is not rewritten. envelope:\n{stdout}")


def tearDownModule():
    """Purge the `crucible_axi` generation bound to the test install, so no
    later module imports it."""
    for name in list(sys.modules):
        if name == "crucible_axi" or name.startswith("crucible_axi."):
            del sys.modules[name]


if __name__ == "__main__":
    unittest.main()
