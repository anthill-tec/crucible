"""CR-CRU-090 C1 (§S1, ACs 1, 2 and 6) + C2 (§S1 "Rules", AC5) -- the `fleet`
stage: the ten packaged fleet files land under `<target-dir>/clients/` BEFORE the
manifest that names them, and land only when they are actually stale.

Why these three assertions, and why they are the whole of this cycle:

At 0.1.2 `install.STAGE_ORDER` is `("server", "manifest")` and NO stage copies
the fleet. The wheel force-includes `clients` as `crucible_axi/clients`, so the
files exist only inside the installed package, while `manifest.build_manifest`
publishes `clients[stack] = <install_dir>/clients/<stack>-crucible.py` and
`status = <install_dir>/clients/STATUS-CONTRACT.md`. The manifest therefore
writes successfully, converges idempotently, and names SIX paths that do not
exist. `cli.py` hides the gap because it resolves the fleet from the package
for its own use (through `manifest.source_clients_dir()`, §S2's single
resolver), so no in-repo path exercises the declaration `--target-dir`
actually makes.

- AC1 pins the ORDER as data: `STAGE_ORDER ==
  ("server", "fleet", "manifest", "unit")` (the merge-back shape -- CR-CRU-070's
  `[unit]` stays LAST), `fleet` strictly before `manifest`, a runner registered
  under that key, and a real `run_install` reporting a `fleet` stage whose
  `path` is the clients dir.
- AC2 pins the PAYLOAD as bytes: exactly the ten packaged files, no extras,
  each byte-identical to its source. Bytes, not sizes -- a truncated or
  rewritten copy is the failure a size check would pass. The five clients load
  `_crucible_axi.py` and `toon.py` BY FILE PATH from their own directory, so
  those two plus `STATUS-CONTRACT.md` are as load-bearing as the clients.
- AC6 proves the ordering is ENFORCED by `STAGE_ORDER`, not incidental: with
  the `fleet` stage raising, the fail-fast contract must stop `manifest` from
  running at all, so a manifest is never written naming paths that were never
  laid down. On 0.1.2 this fails loudly for the diagnostic reason -- `fleet` is
  not in `STAGE_ORDER`, so the stub is never reached and `manifest` writes
  anyway.

C2 (§S1's "Rules" block, AC5) pins the CONVERGENCE half of the same stage: a
destination file whose bytes already match its source is not rewritten, the
stage reports `converged: True` only when ALL of them already matched, `--force`
re-copies unconditionally and reports `converged: False`, and destination files
the install does not manage are never touched.

C3 (§S3, AC3) BACKFILLS the guard the whole CR exists for: after a real
`run_install`, every path the on-disk manifest publishes resolves -- readable,
non-empty, and anchored under `<target-dir>/clients/`.

C4 (§S1, AC4) BACKFILLS the executability guard: after a real `run_install`,
every copied client RUNS from `<target-dir>/clients/` -- `--help` exits 0 with
output, and each client's own by-path loader resolves BOTH shared modules out
of the copied directory. That is the clients-only-copy defect's only trap.

C7 (the FIX round on §S1's own stated rules) pins the two guarantees the stage
DECLARED but did not enforce: the copy is CONFINED to `<target-dir>/clients/`
-- a pre-existing symlink at one of the packaged destination names is replaced,
never followed, because both `os.path.isfile` and `Path.write_bytes` traverse a
link and would otherwise write a client's bytes into a file the operator never
pointed `--target-dir` at -- and a landed file carries its SOURCE's mode bits,
so an executable source does not arrive 0o644 under the umask and die with
"Permission denied" when run directly, and a restrictive one is not widened.

NOT this cycle (owned elsewhere in plan 89): the
`manifest.source_clients_dir()` single resolver (§S2/AC7) and the `cli.main()`
integration (AC8).

Every test owns a `tempfile.mkdtemp` scratch target under `/tmp` and removes
it; the `[server]` stage is always stubbed to a no-subprocess provision double,
because the real one runs `bun add -g` and provisions GLOBALLY, and the
`[unit]` stage (CR-CRU-070) is always stubbed too, because the real one writes
a systemd `--user` unit and drives `systemctl --user enable --now` against the
OPERATOR'S user manager. Nothing is written inside the repo, into
`~/.crucible`, or into the operator's systemd unit directory.
"""

import contextlib
import filecmp
import importlib
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tests.client import CLIENT_SOURCE_DIR
from tests.client.gate_wheel_contract import (
    GATE_HELPER_KEY,
    GATE_MODULE_IN_WHEEL,
    GATE_MODULE_SOURCE,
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
    wheel_member_bytes,
    wheel_members,
)

REPO_ROOT = Path(__file__).resolve().parents[3]

# The SOURCE of truth for the copy: the repo checkout's own fleet directory,
# which is what `manifest.source_clients_dir()` resolves to in a source
# checkout and what the wheel force-includes as `crucible_axi/clients`.
SOURCE_CLIENTS_DIR = CLIENT_SOURCE_DIR

# The packaged fleet, exactly. Seven clients plus the shared modules
# they load by file path plus the status contract the manifest publishes.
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
    # directory and re-exports: a fleet landed without it cannot load its
    # shared module at all.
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
    # CR-CRU-138 §S4 -- the distribution's own limit declarations. They are
    # PACKAGE DATA and travel with the fleet for the same reason `toon.py`
    # does: `_crucible_axi.py` resolves them from its OWN directory, so a
    # fleet landed without this file cannot say what it enforces the moment
    # the operator's editable `<install>/crucible.toml` is absent.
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

# The MERGED four-stage pipeline (CR-CRU-090 §S1 `[fleet]` + CR-CRU-070
# `[unit]`): `fleet` strictly before `manifest`, `unit` last. Asserted as the
# exact tuple -- a subset or a length would pass on a pipeline that ran the
# wrong stages, or ran them out of order.
EXPECTED_STAGE_ORDER = ("server", "fleet", "manifest", "unit")

FLEET_STAGE_NAME = "fleet"
MANIFEST_STAGE_NAME = "manifest"
CLIENTS_DIRNAME = "clients"

# CR-CRU-070 -- the `[unit]` stage writes a systemd `--user` unit and drives
# `systemctl --user enable --now`. Every default-table run below stubs it, so
# no test in this module can reach the operator's own user manager.
UNIT_STAGE_NAME = "unit"
MANIFEST_FILENAME = "crucible-clients.json"

STAGE_FAILED_CODE = "stage-failed"


def _ensure_repo_root_on_path():
    root_str = str(REPO_ROOT)
    if root_str not in sys.path:
        sys.path.insert(0, root_str)


def _import_fresh(*module_names):
    """Import the named `crucible_axi` modules from the repo-root checkout,
    purging the WHOLE package first so the module-level `STAGE_ORDER` and
    `DEFAULT_STAGE_RUNNERS` read here are this tree's, never an installed
    wheel's.

    The whole package, not only the names asked for (and the same rule
    `test_cr070_systemd_unit._import_fresh` already states): dropping
    `crucible_axi.install` alone leaves a `crucible_axi.cli` in `sys.modules`
    still bound to the DISCARDED install module, so a later suite that patches
    `install.DEFAULT_STAGE_RUNNERS` patches one dict while `cli.cmd_install`
    reads another -- and its stage doubles silently do not apply.
    """
    _ensure_repo_root_on_path()
    for name in list(sys.modules):
        if name == "crucible_axi" or name.startswith("crucible_axi."):
            del sys.modules[name]
    return tuple(importlib.import_module(name) for name in module_names)


def _fast_provision_server_stage(target_dir, force):
    """A [server] stage double that PROVISIONS instantly: no subprocess, no
    network, no Bun, no global `bun add -g`. Matches the `(target_dir, force)`
    runner protocol."""
    return {"path": os.path.join(target_dir, "server"), "converged": False}


def _fast_unit_stage(target_dir, force):
    """A `[unit]` stage double that provisions NOTHING: no unit file, no
    `systemctl`, no user manager. Matches the `(target_dir, force)` runner
    protocol."""
    return {"path": os.path.join(target_dir, UNIT_STAGE_NAME),
            "converged": False}


class _ScratchInstallCase(unittest.TestCase):
    """Shared fixture: one throwaway target dir per test, under `/tmp`.

    CR-CRU-143 §S2 -- provisioned-ness is part of the sandbox, DECLARED here
    rather than read off the machine. Every test below runs the REAL
    `[manifest]` stage, and that stage lays the SERVER's operator-editable
    `crucible.toml` down beside the server's own database -- a path outside the
    scratch target entirely, which on a developer box that has run
    `crucible-axi install` is the operator's live store. So the DEFAULT is the
    unprovisioned answer, declared for every test, and the two classes whose
    subject is the conditional key opt into the provisioned one by entering
    `server_provisioning(True)` themselves (the nested patch wins and restores
    to this default on exit).

    Unprovisioned is the safe default AND the neutral one: no test outside
    those two classes reads the manifest's conditional `server_config` key, and
    convergence is unaffected either way -- `lay_down_config` NEVER overwrites,
    so the server file only ever counts as written on a machine that did not
    already have one.
    """

    def setUp(self):
        self.target = tempfile.mkdtemp(prefix="cr090-fleet-target-")
        self.install, = _import_fresh("crucible_axi.install")
        sandbox = contextlib.ExitStack()
        self.addCleanup(sandbox.close)
        sandbox.enter_context(self.server_provisioning(False))

    def tearDown(self):
        shutil.rmtree(self.target, ignore_errors=True)

    def clients_dir(self):
        return os.path.join(self.target, CLIENTS_DIRNAME)

    def manifest_path(self):
        return os.path.join(self.target, MANIFEST_FILENAME)

    def run_install_with_stubbed_server(self, **kwargs):
        """`run_install` against the scratch target with the [server] and
        [unit] stages stubbed -- the real `fleet` and `manifest` runners
        execute, which is the whole point of AC2. [unit] is a double because it
        is the one stage that hands work to the operator's own systemd user
        manager, and a test must never reach it."""
        with mock.patch.dict(self.install.DEFAULT_STAGE_RUNNERS,
                             {"server": _fast_provision_server_stage,
                              UNIT_STAGE_NAME: _fast_unit_stage}):
            return self.install.run_install(self.target, **kwargs)

    @contextlib.contextmanager
    def server_provisioning(self, provisioned):
        """DECLARE, for the installs run inside this block, whether a Crucible
        server is provisioned on the machine -- the condition the manifest's
        `server_config` key is published under (CR-CRU-138 §S2).

        CR-CRU-143 §S2: without this, the `[manifest]` stage asks the WORKSTATION
        whether a server is provisioned, so the manifest a test reads means one
        thing on a CI runner and another on a developer box, and the suite
        silently tests two different documents. Provisioned-ness is a property
        of the sandbox here, and each test says which one it runs under.

        Two production seams, both redirected INTO the scratch target:

        * `_provisioned_server_config_source` IS the probe `server_config_plan()`
          consults -- `src/crucible.toml` inside a provisioned server package,
          or None. The real `server_config_plan()` still computes the plan, so
          the unprovisioned branch carries the module's own stated reason
          rather than a reason this fixture invented.
        * `server_config_path` is where that plan would WRITE. Unredirected,
          the provisioned branch copies a file into the operator's real store
          dir beside their live database; a test must never touch that.

        Yields the sandboxed destination, which is what the manifest publishes
        when the condition holds.

        `setUp` enters this for EVERY test at `provisioned=False`, so no test
        can reach the operator's store by forgetting to declare; a class whose
        subject IS the conditional key re-enters it with its own answer.
        """
        config_filename = self.install.manifest.CONFIG_FILENAME
        destination = os.path.join(self.target, "server-store", config_filename)
        source = None
        if provisioned:
            package_src = os.path.join(self.target, "server-package", "src")
            os.makedirs(package_src, exist_ok=True)
            source = os.path.join(package_src, config_filename)
            Path(source).write_text(
                "# stand-in for the provisioned server's shipped limits\n",
                encoding="utf-8")
        with mock.patch.object(self.install,
                               "_provisioned_server_config_source",
                               return_value=source), \
                mock.patch.object(self.install, "server_config_path",
                                  return_value=destination):
            yield destination


class FleetStageOrderContractTest(_ScratchInstallCase):
    """AC1 -- the stage exists, is registered, is ordered strictly BEFORE
    `manifest`, and reports the clients dir as its path."""

    def test_stage_order_is_exactly_server_fleet_manifest_unit(self):
        self.assertEqual(
            self.install.STAGE_ORDER, EXPECTED_STAGE_ORDER,
            f"§S1/AC1 -- STAGE_ORDER must be exactly {EXPECTED_STAGE_ORDER!r} "
            f"so the manifest is written only AFTER the paths it names exist; "
            f"got {self.install.STAGE_ORDER!r}")

    def test_fleet_is_ordered_strictly_before_manifest(self):
        """The relation, asserted independently of the exact tuple: even if a
        future stage joins the order, `fleet` must precede `manifest`."""
        order = list(self.install.STAGE_ORDER)
        self.assertIn(
            FLEET_STAGE_NAME, order,
            f"§S1 -- no {FLEET_STAGE_NAME!r} stage in STAGE_ORDER={order!r}; "
            f"nothing materialises <target-dir>/clients/ today")
        self.assertIn(MANIFEST_STAGE_NAME, order)
        self.assertLess(
            order.index(FLEET_STAGE_NAME), order.index(MANIFEST_STAGE_NAME),
            f"AC1 -- {FLEET_STAGE_NAME!r} must run BEFORE "
            f"{MANIFEST_STAGE_NAME!r}, else the manifest names paths that do "
            f"not exist yet; order={order!r}")

    def test_default_stage_runners_registers_a_fleet_runner(self):
        runners = self.install.DEFAULT_STAGE_RUNNERS
        self.assertIn(
            FLEET_STAGE_NAME, runners,
            f"AC1 -- DEFAULT_STAGE_RUNNERS must carry a {FLEET_STAGE_NAME!r} "
            f"runner; keys={sorted(runners)}")
        self.assertTrue(
            callable(runners.get(FLEET_STAGE_NAME)),
            f"the {FLEET_STAGE_NAME!r} entry must be a callable stage runner; "
            f"got {runners.get(FLEET_STAGE_NAME)!r}")

    def test_run_install_reports_a_fleet_stage_pathed_at_the_clients_dir(self):
        ok, stages, warnings = self.run_install_with_stubbed_server()
        names = [s["name"] for s in stages]
        self.assertIn(
            FLEET_STAGE_NAME, names,
            f"AC1 -- run_install's envelope must report a "
            f"{FLEET_STAGE_NAME!r} stage; stages={stages} warnings={warnings}")
        fleet = next(s for s in stages if s["name"] == FLEET_STAGE_NAME)
        self.assertTrue(
            fleet["path"].endswith(os.sep + CLIENTS_DIRNAME),
            f"AC1 -- the {FLEET_STAGE_NAME!r} stage's path must end "
            f"{os.sep + CLIENTS_DIRNAME!r} (the laid-down fleet directory the "
            f"manifest anchors on); got {fleet['path']!r}")
        self.assertTrue(
            ok,
            f"an install whose only stub is [server] must be ok:true; "
            f"warnings={warnings}")


class FleetStageLandsThePackagedFilesTest(_ScratchInstallCase):
    """AC2 -- after a real `run_install`, `<target-dir>/clients/` holds exactly
    the ten packaged files, each byte-identical to its source."""

    def setUp(self):
        super().setUp()
        self.ok, self.stages, self.warnings = \
            self.run_install_with_stubbed_server()

    def test_the_clients_directory_is_created_under_the_target_dir(self):
        self.assertTrue(
            os.path.isdir(self.clients_dir()),
            f"AC2 -- run_install must CREATE {self.clients_dir()!r}; nothing "
            f"in crucible_axi materialises it today, which is why all six "
            f"manifest paths dangle. ok={self.ok} stages={self.stages} "
            f"warnings={self.warnings}")

    def test_exactly_the_packaged_files_land_with_no_extras(self):
        if not os.path.isdir(self.clients_dir()):
            self.fail(
                f"AC2 -- {self.clients_dir()!r} does not exist at all, so the "
                f"fleet never landed; ok={self.ok} stages={self.stages} "
                f"warnings={self.warnings}")
        landed = _landed_fleet_listing(self.clients_dir())
        self.assertEqual(
            landed, set(EXPECTED_FLEET_FILES),
            f"AC2 -- <target-dir>/clients/ must hold EXACTLY the "
            f"{len(EXPECTED_FLEET_FILES)} packaged files (seven clients + the "
            f"shared modules they load by path + STATUS-CONTRACT.md + the "
            f"shipped crucible.toml + subtest_runner.py), no extras. "
            f"missing={sorted(set(EXPECTED_FLEET_FILES) - landed)} "
            f"unexpected={sorted(landed - set(EXPECTED_FLEET_FILES))}")

    def test_every_landed_file_is_byte_identical_to_its_source(self):
        """Bytes, not sizes: a truncated, re-encoded or template-substituted
        copy is exactly the corruption a size or existence check waves
        through."""
        if not os.path.isdir(self.clients_dir()):
            self.fail(
                f"AC2 -- {self.clients_dir()!r} does not exist, so there is "
                f"nothing to compare; warnings={self.warnings}")
        mismatched = []
        for name in sorted(EXPECTED_FLEET_FILES):
            source = SOURCE_CLIENTS_DIR / name
            self.assertTrue(
                source.is_file(),
                f"fixture invariant -- the source fleet file {source} must "
                f"exist in the repo checkout")
            landed = Path(self.clients_dir()) / name
            if not landed.is_file():
                mismatched.append(f"{name}: absent")
                continue
            if landed.read_bytes() != source.read_bytes():
                mismatched.append(
                    f"{name}: {len(landed.read_bytes())} bytes landed vs "
                    f"{len(source.read_bytes())} bytes at source")
        self.assertEqual(
            mismatched, [],
            f"AC2 -- every landed file must be BYTE-IDENTICAL to its source "
            f"under {SOURCE_CLIENTS_DIR}; offenders={mismatched}")

    def test_landed_clients_compare_equal_shallow_false_against_source(self):
        """The same guarantee through `filecmp` with `shallow=False`, so the
        comparison is content-based even where mtime/size coincide."""
        if not os.path.isdir(self.clients_dir()):
            self.fail(
                f"AC2 -- {self.clients_dir()!r} does not exist; "
                f"warnings={self.warnings}")
        match, mismatch, errors = filecmp.cmpfiles(
            str(SOURCE_CLIENTS_DIR), self.clients_dir(),
            sorted(EXPECTED_FLEET_FILES), shallow=False)
        self.assertEqual(
            (sorted(mismatch), sorted(errors)), ([], []),
            f"AC2 -- filecmp must report every one of the packaged files as a "
            f"content MATCH; mismatch={sorted(mismatch)} "
            f"errors={sorted(errors)} matched={sorted(match)}")


class FleetBeforeManifestIsEnforcedTest(_ScratchInstallCase):
    """AC6 -- ordering is enforced by `STAGE_ORDER` + the fail-fast contract,
    not incidental: a failing `fleet` stage must stop `manifest` from writing a
    manifest that names paths nothing laid down."""

    def test_a_raising_fleet_stage_prevents_the_manifest_stage_entirely(self):
        reached = []

        def exploding_fleet_stage(target_dir, force):
            reached.append(FLEET_STAGE_NAME)
            raise RuntimeError("fleet stage boom")

        with mock.patch.dict(
                self.install.DEFAULT_STAGE_RUNNERS,
                {"server": _fast_provision_server_stage,
                 FLEET_STAGE_NAME: exploding_fleet_stage,
                 UNIT_STAGE_NAME: _fast_unit_stage}):
            ok, stages, warnings = self.install.run_install(self.target)

        names = [s["name"] for s in stages]

        self.assertNotIn(
            MANIFEST_STAGE_NAME, names,
            f"AC6 -- the {MANIFEST_STAGE_NAME!r} stage must NOT run after "
            f"{FLEET_STAGE_NAME!r} failed (fail-fast); stages={stages}")
        self.assertFalse(
            os.path.exists(self.manifest_path()),
            f"AC6 -- no {MANIFEST_FILENAME} may exist once "
            f"{FLEET_STAGE_NAME!r} failed: a manifest written here would name "
            f"six paths that were never laid down (the 0.1.2 defect, now "
            f"structural); found {self.manifest_path()!r}")
        self.assertFalse(
            ok,
            f"AC6 -- a failing {FLEET_STAGE_NAME!r} stage must surface as "
            f"ok:false; stages={stages} warnings={warnings}")
        self.assertEqual(
            reached, [FLEET_STAGE_NAME],
            f"AC6 -- the {FLEET_STAGE_NAME!r} runner must actually be invoked "
            f"by run_install (it is only reached when {FLEET_STAGE_NAME!r} is "
            f"in STAGE_ORDER={self.install.STAGE_ORDER!r}); reached={reached!r}")

    def test_the_stage_failed_warning_names_the_fleet_stage(self):
        def exploding_fleet_stage(target_dir, force):
            raise RuntimeError("fleet stage boom")

        with mock.patch.dict(
                self.install.DEFAULT_STAGE_RUNNERS,
                {"server": _fast_provision_server_stage,
                 FLEET_STAGE_NAME: exploding_fleet_stage,
                 UNIT_STAGE_NAME: _fast_unit_stage}):
            ok, stages, warnings = self.install.run_install(self.target)

        stage_failures = [
            w for w in warnings if w.get("code") == STAGE_FAILED_CODE]
        self.assertTrue(
            stage_failures,
            f"AC6 -- the failure must be recorded VISIBLY as a "
            f"{STAGE_FAILED_CODE!r} warning, never swallowed; "
            f"warnings={warnings}")
        self.assertTrue(
            any(FLEET_STAGE_NAME in str(w.get("detail", ""))
                for w in stage_failures),
            f"AC6 -- a {STAGE_FAILED_CODE!r} warning must NAME the "
            f"{FLEET_STAGE_NAME!r} stage so the operator knows which stage "
            f"halted the install; warnings={warnings}")


# --- CR-CRU-090 C2 (§S1 "Rules", AC5) -- convergence and `--force` ---------

# A timestamp no filesystem clock can produce incidentally: epoch + 1,000,000 s
# (1970-01-12). Pinning each landed file to this EXACT value and re-asserting
# it after a second run turns "nothing was rewritten" into a byte-exact claim
# instead of a race against mtime granularity: `shutil.copyfile` stamps its
# destination with the current time, so one rewritten file is unmissable and a
# converged one is provably untouched.
PINNED_MTIME_NS = 1_000_000 * 1_000_000_000

# A destination file that is NOT one of the packaged ones -- the install manages the
# fleet, never the directory.
UNMANAGED_FILENAME = "operator-note.txt"
UNMANAGED_CONTENT = b"operator's own note; the install does not manage me\n"

# The two halves of the fleet the all-or-nothing rule must hold for
# identically: a client entry point and a shared module the clients load by
# file path. A convergence check keyed off filename shape or extension would
# pass one and fail the other.
TAMPERED_CLIENT_FILE = "python-crucible.py"
TAMPERED_SHARED_MODULE = "_crucible_axi.py"


class _FleetConvergenceCase(_ScratchInstallCase):
    """Fixture for §S1's convergence rules: land the fleet, pin every landed
    file's mtime into the past, then observe what a SECOND run does."""

    def fleet_stage(self, stages):
        matches = [s for s in stages if s["name"] == FLEET_STAGE_NAME]
        self.assertEqual(
            len(matches), 1,
            f"AC5 -- run_install must report exactly one {FLEET_STAGE_NAME!r} "
            f"stage to read `converged` off; stages={stages}")
        return matches[0]

    def landed_path(self, name):
        return os.path.join(self.clients_dir(), name)

    def source_bytes(self, name):
        return (SOURCE_CLIENTS_DIR / name).read_bytes()

    def land_the_fleet(self):
        """First install: the packaged files land. Returns the reported fleet stage."""
        ok, stages, warnings = self.run_install_with_stubbed_server()
        self.assertTrue(
            ok,
            f"fixture invariant -- the first install (only [server] stubbed) "
            f"must succeed; stages={stages} warnings={warnings}")
        return self.fleet_stage(stages)

    def reach_convergence(self):
        """Land the fleet, then run again so the target is CONVERGED -- the
        precondition the `--force` and all-or-nothing rules are measured
        against, asserted explicitly rather than assumed. On an unconditional
        copy this baseline is the first thing to fail, and that IS the
        diagnostic: with no convergence detection there is no converged state
        for `--force` to override or for a tampered file to flip."""
        self.land_the_fleet()
        ok, stages, warnings = self.run_install_with_stubbed_server()
        stage = self.fleet_stage(stages)
        self.assertTrue(
            stage["converged"],
            f"AC5 baseline -- a second, unchanged run must leave the target "
            f"CONVERGED: every packaged file already matches its source "
            f"byte-for-byte, so the {FLEET_STAGE_NAME!r} stage must report "
            f"converged:True. Got {stage!r}; ok={ok} warnings={warnings}")
        return stage

    def pin_landed_mtimes(self):
        """Stamp every landed file with PINNED_MTIME_NS."""
        for name in sorted(EXPECTED_FLEET_FILES):
            path = self.landed_path(name)
            self.assertTrue(
                os.path.isfile(path),
                f"fixture invariant -- {name} must have landed at {path!r} "
                f"before its mtime can be pinned")
            os.utime(path, ns=(PINNED_MTIME_NS, PINNED_MTIME_NS))

    def landed_mtimes(self):
        """name -> st_mtime_ns for every packaged file present on disk."""
        return {
            name: os.stat(self.landed_path(name)).st_mtime_ns
            for name in sorted(EXPECTED_FLEET_FILES)
            if os.path.isfile(self.landed_path(name))
        }


class FleetStageConvergesOnASecondRunTest(_FleetConvergenceCase):
    """AC5, first half -- a second run with nothing changed converges and
    rewrites nothing."""

    def test_a_second_unchanged_run_reports_the_fleet_stage_converged(self):
        self.land_the_fleet()
        ok, stages, warnings = self.run_install_with_stubbed_server()
        stage = self.fleet_stage(stages)
        self.assertTrue(
            stage["converged"],
            f"AC5 -- the second run changes nothing, so the "
            f"{FLEET_STAGE_NAME!r} stage must report converged:True, "
            f"mirroring the [manifest] stage's contract. Today the copy is "
            f"unconditional and `converged` is hard-coded False, so an "
            f"operator can never tell a no-op install from a real laydown. "
            f"Got {stage!r}; ok={ok} warnings={warnings}")

    def test_a_converged_second_run_rewrites_not_one_packaged_file(self):
        """The bytes-level rule behind `converged`: a destination file whose
        bytes already match its source is NOT rewritten. Measured against a
        pinned past mtime, so the assertion cannot pass by clock luck."""
        self.land_the_fleet()
        self.pin_landed_mtimes()
        before = self.landed_mtimes()
        self.assertEqual(
            sorted(before), sorted(EXPECTED_FLEET_FILES),
            f"fixture invariant -- all {len(EXPECTED_FLEET_FILES)} packaged "
            f"files must be on disk and pinned before the second run; "
            f"pinned={sorted(before)}")

        ok, stages, warnings = self.run_install_with_stubbed_server()
        after = self.landed_mtimes()
        rewritten = sorted(
            name for name, mtime in after.items()
            if mtime != PINNED_MTIME_NS)

        self.assertEqual(
            rewritten, [],
            f"AC5 -- a file already byte-identical to its source must NOT be "
            f"rewritten: every landed file's mtime must still be the pinned "
            f"{PINNED_MTIME_NS} ns. rewritten={rewritten} "
            f"stage={self.fleet_stage(stages) if stages else None} "
            f"ok={ok} warnings={warnings}")


class FleetForceRecopiesUnconditionallyTest(_FleetConvergenceCase):
    """AC5, second half -- `--force` re-copies unconditionally and reports
    `converged: False`, which is only a distinguishable behaviour once
    convergence exists to be overridden."""

    def test_force_reports_non_convergence_against_a_converged_target(self):
        self.reach_convergence()
        ok, stages, warnings = self.run_install_with_stubbed_server(force=True)
        stage = self.fleet_stage(stages)
        self.assertFalse(
            stage["converged"],
            f"AC5 -- `--force` re-copies unconditionally, so it must report "
            f"converged:False even on a target that converged a moment ago; "
            f"got {stage!r}; ok={ok} warnings={warnings}")

    def test_force_rewrites_every_file_it_would_otherwise_skip(self):
        self.reach_convergence()
        self.pin_landed_mtimes()

        ok, stages, warnings = self.run_install_with_stubbed_server(force=True)
        after = self.landed_mtimes()
        self.assertEqual(
            sorted(after), sorted(EXPECTED_FLEET_FILES),
            f"fixture invariant -- all {len(EXPECTED_FLEET_FILES)} packaged "
            f"files must still be on disk after a forced run; "
            f"present={sorted(after)}")
        skipped = sorted(
            name for name, mtime in after.items()
            if mtime == PINNED_MTIME_NS)

        self.assertEqual(
            skipped, [],
            f"AC5 -- `--force` must REWRITE every packaged file, so not one "
            f"may still "
            f"carry the pinned mtime {PINNED_MTIME_NS} ns that convergence "
            f"would have preserved; skipped={skipped} "
            f"stage={self.fleet_stage(stages) if stages else None} "
            f"ok={ok} warnings={warnings}")
        for name in sorted(EXPECTED_FLEET_FILES):
            self.assertEqual(
                Path(self.landed_path(name)).read_bytes(),
                self.source_bytes(name),
                f"AC5 -- a forced re-copy must still land {name} "
                f"byte-identical to its source")


class FleetConvergenceIsAllOrNothingTest(_FleetConvergenceCase):
    """AC5 -- `converged: True` is claimed ONLY when every packaged file
    already matched. One stale file flips the whole stage to False and is
    restored, for a client entry point and for a shared module alike."""

    def _tamper_and_rerun(self, name):
        """Converge, corrupt exactly ONE landed file, run again; return the
        reported fleet stage."""
        self.reach_convergence()
        victim = Path(self.landed_path(name))
        victim.write_bytes(
            self.source_bytes(name) + b"\n# tampered out of band\n")
        self.assertNotEqual(
            victim.read_bytes(), self.source_bytes(name),
            f"fixture invariant -- {name} must actually differ from its "
            f"source after tampering")
        self.pin_landed_mtimes()

        ok, stages, warnings = self.run_install_with_stubbed_server()
        return self.fleet_stage(stages), ok, warnings

    def _assert_one_stale_file_breaks_convergence(self, name):
        stage, ok, warnings = self._tamper_and_rerun(name)
        self.assertFalse(
            stage["converged"],
            f"AC5 -- convergence is ALL-OR-NOTHING: with {name} no longer "
            f"matching its source, the {FLEET_STAGE_NAME!r} stage must report "
            f"converged:False, never True because all the others matched; "
            f"got {stage!r}; ok={ok} warnings={warnings}")
        self.assertEqual(
            Path(self.landed_path(name)).read_bytes(), self.source_bytes(name),
            f"AC5 -- the stale file {name} must be RE-COPIED, restoring it "
            f"byte-identical to {SOURCE_CLIENTS_DIR / name}; a convergence "
            f"check that skips it would leave a corrupt client installed")
        self.assertNotEqual(
            os.stat(self.landed_path(name)).st_mtime_ns, PINNED_MTIME_NS,
            f"AC5 -- {name} must have been rewritten, so its pinned mtime "
            f"{PINNED_MTIME_NS} ns must be gone")
        others = sorted(
            other for other, mtime in self.landed_mtimes().items()
            if other != name and mtime != PINNED_MTIME_NS)
        self.assertEqual(
            others, [],
            f"AC5 -- only the stale file is rewritten: the seven that still "
            f"match their sources must keep the pinned mtime; "
            f"rewritten={others}")

    def test_one_tampered_client_file_flips_the_stage_to_non_converged(self):
        self._assert_one_stale_file_breaks_convergence(TAMPERED_CLIENT_FILE)

    def test_one_tampered_shared_module_flips_the_stage_to_non_converged(self):
        """The same rule for a shared module the five clients load by file
        path -- so convergence is a property of the whole packaged set, not of whatever
        subset a `*-crucible.py` shaped check happens to notice."""
        self._assert_one_stale_file_breaks_convergence(TAMPERED_SHARED_MODULE)


class UnmanagedDestinationFilesSurviveTest(_FleetConvergenceCase):
    """AC5/§S1 -- "files present in the destination but not in the source set
    are left untouched": the install never removes what it does not manage,
    and an unmanaged file is not evidence of divergence either."""

    def setUp(self):
        super().setUp()
        os.makedirs(self.clients_dir(), exist_ok=True)
        self.unmanaged = Path(
            os.path.join(self.clients_dir(), UNMANAGED_FILENAME))
        self.unmanaged.write_bytes(UNMANAGED_CONTENT)

    def test_an_unmanaged_file_survives_the_laydown_with_its_bytes_intact(self):
        self.land_the_fleet()
        self.assertTrue(
            self.unmanaged.is_file(),
            f"§S1 -- {UNMANAGED_FILENAME!r} is not a packaged file, so the "
            f"[fleet] stage must leave it alone; it is gone from "
            f"{self.clients_dir()!r} (contents="
            f"{sorted(os.listdir(self.clients_dir()))})")
        self.assertEqual(
            self.unmanaged.read_bytes(), UNMANAGED_CONTENT,
            "§S1 -- an unmanaged destination file must keep its own bytes")

    def test_an_unmanaged_file_does_not_defeat_convergence(self):
        """Every packaged file matches, so the stage converges -- the extra file is
        not in the source set and therefore cannot be 'divergent'."""
        self.land_the_fleet()
        self.pin_landed_mtimes()
        os.utime(self.unmanaged, ns=(PINNED_MTIME_NS, PINNED_MTIME_NS))

        ok, stages, warnings = self.run_install_with_stubbed_server()
        stage = self.fleet_stage(stages)
        self.assertTrue(
            stage["converged"],
            f"AC5 -- an unmanaged {UNMANAGED_FILENAME!r} sitting beside the "
            f"packaged set must not make the {FLEET_STAGE_NAME!r} stage claim "
            f"non-convergence: convergence is decided over the packaged source "
            f"files only. Got {stage!r}; ok={ok} warnings={warnings}")
        self.assertEqual(
            self.unmanaged.read_bytes(), UNMANAGED_CONTENT,
            f"§S1 -- {UNMANAGED_FILENAME!r} must still hold its own bytes "
            f"after a converged run")
        self.assertEqual(
            os.stat(self.unmanaged).st_mtime_ns, PINNED_MTIME_NS,
            "§S1 -- an unmanaged file must not even be touched by a "
            "converged run")


# --- CR-CRU-090 C3 (§S3, AC3) -- every path the manifest publishes resolves --

# BACKFILL, not RED: the `fleet` stage (C1/C2) already lays the packaged files
# down, so this guard passes on its first execution. Its worth was proved by
# MUTATION instead: with `"fleet"` removed from `install.STAGE_ORDER`, or with
# the stage skipping `STATUS-CONTRACT.md`, or with `build_manifest` publishing
# the package-internal location, or with an extra top-level manifest key, the
# class fails. That is exactly the 0.1.2 defect this CR exists for.

# §S3 -- the manifest's shape is UNCHANGED by this CR, so the guard pins it:
# exactly the published top-level keys, no more, and exactly the five client
# stacks. The key set is DECLARED ONCE in `manifest_contract` and imported here
# rather than restated: three suites pin it, and three copies of one contract is
# a schema change that can land on two of them (CR-CRU-131 §S1c).
#
# CR-CRU-143 -- the contract has two halves and both are imported: the
# UNCONDITIONAL floor, and the keys published only under a stated condition.
# Neither list is restated here, and the bound is computed by the contract
# module's own helpers, so adding a conditional key is one edit there.
from tests.client.manifest_contract import (  # noqa: E402
    ALLOWED_MANIFEST_KEYS,
    EXPECTED_MANIFEST_KEYS,
    missing_manifest_keys,
    unexpected_manifest_keys,
)

EXPECTED_CLIENT_STACKS = frozenset({
    "bun", "python", "rust", "mvn", "arduino", "go", "eda",
})

# The `status` entry is published at top level, not inside `clients`; the guard
# treats it as one more published path with identical obligations.
STATUS_MANIFEST_KEY = "status"


class ManifestPublishedPathsResolveTest(_ScratchInstallCase):
    """AC3/§S3 -- after a REAL `run_install` (only `[server]` stubbed; `fleet`
    and `manifest` both real), every path the manifest document on disk
    publishes must be a readable, non-empty file anchored under
    `<target-dir>/clients/`.

    Read from `<target-dir>/crucible-clients.json` -- the artefact a consumer
    actually consumes -- never from `build_manifest`'s return value, which
    would only re-assert the builder against itself.

    CR-CRU-009's acceptance asked only that the manifest "exists with a stable
    schema"; that is satisfiable while all six paths dangle, which is how this
    defect shipped in 0.1.0 and survived two releases. So existence alone is
    not enough here: each path is opened and read.
    """

    #: CR-CRU-143 §S2 -- this class runs under a PROVISIONED server, declared
    #: rather than inherited from the machine. It is the shape that matches the
    #: `[server]` double this fixture already installs with (it "PROVISIONS
    #: instantly"), and it is the shape the pre-merge gate actually runs in on a
    #: workstation, so the harder of the two cases is the one pinned here: the
    #: manifest carries the conditional `server_config` key as well as the floor.
    SERVER_IS_PROVISIONED = True

    def setUp(self):
        super().setUp()
        with self.server_provisioning(self.SERVER_IS_PROVISIONED) as destination:
            self.server_config_destination = destination
            self.ok, self.stages, self.warnings = \
                self.run_install_with_stubbed_server()
        manifest_file = Path(self.manifest_path())
        self.assertTrue(
            manifest_file.exists(),
            f"AC3 -- no manifest at {manifest_file}; ok={self.ok} "
            f"stages={self.stages} warnings={self.warnings}")
        self.document = json.loads(manifest_file.read_text(encoding="utf-8"))

    def published_paths(self):
        """The six published paths, keyed by the manifest key that publishes
        each -- so a failure names the offending key, not just a path."""
        published = {
            f"clients.{stack}": path
            for stack, path in self.document.get("clients", {}).items()
        }
        published[STATUS_MANIFEST_KEY] = self.document.get(STATUS_MANIFEST_KEY)
        return published

    def test_all_six_published_paths_are_present_and_exist_on_disk(self):
        """AC3 -- the five `clients[stack]` values and `status` are present as
        manifest keys AND `os.path.exists()`. This is the assertion that fails
        on 0.1.2, where all six name package-external paths nothing created."""
        self.assertEqual(
            set(self.document.get("clients", {})), EXPECTED_CLIENT_STACKS,
            f"the manifest must publish exactly the seven client stacks "
            f"{sorted(EXPECTED_CLIENT_STACKS)}; got "
            f"{sorted(self.document.get('clients', {}))}")
        published = self.published_paths()
        self.assertIsNotNone(
            published[STATUS_MANIFEST_KEY],
            f"AC3 -- the manifest must publish a {STATUS_MANIFEST_KEY!r} "
            f"path; document keys={sorted(self.document)}")
        missing = sorted(
            f"{key} -> {path}"
            for key, path in published.items()
            if not os.path.exists(path))
        self.assertEqual(
            [], missing,
            f"AC3 -- every path the manifest publishes must exist on disk; "
            f"{len(missing)} of {len(published)} dangle: {missing}. A "
            f"consumer reading {self.manifest_path()!r} gets a dead feed.")

    def test_every_published_path_is_a_readable_non_empty_file(self):
        """AC3 -- "exist and be readable". Existence alone was the weak
        CR-CRU-009 acceptance; a directory, an unreadable file or an empty
        stub all satisfy `exists` and are all useless to a consumer, so each
        path is stat'd, access-checked and actually read."""
        broken = []
        for key, path in sorted(self.published_paths().items()):
            if not os.path.isfile(path):
                broken.append(f"{key} -> {path}: not a regular file")
                continue
            if not os.access(path, os.R_OK):
                broken.append(f"{key} -> {path}: not readable (R_OK)")
                continue
            try:
                content = Path(path).read_bytes()
            except OSError as exc:
                broken.append(f"{key} -> {path}: unreadable ({exc})")
                continue
            if not content:
                broken.append(f"{key} -> {path}: readable but EMPTY")
        self.assertEqual(
            [], broken,
            f"AC3/§S3 -- every published path must be a readable, non-empty "
            f"file: {broken}")

    def test_every_published_path_is_anchored_under_the_target_clients_dir(self):
        """§S3 -- "consumers anchor on `<target-dir>/clients/`, never on the
        package's internal location, which moves with the interpreter". A
        manifest publishing `.../site-packages/crucible_axi/clients/...` could
        satisfy exists+readable on the build machine and still be the very
        defect this CR fixes, so the anchor is pinned separately."""
        expected_dir = os.path.realpath(self.clients_dir())
        stray = sorted(
            f"{key} -> {path}"
            for key, path in self.published_paths().items()
            if os.path.dirname(os.path.realpath(path)) != expected_dir)
        self.assertEqual(
            [], stray,
            f"§S3 -- every published path must sit directly in "
            f"{expected_dir!r} (the declared `--target-dir` anchor); "
            f"off-anchor: {stray}")

    def test_the_manifest_shape_is_unchanged_by_this_cr(self):
        """§S3 -- `build_manifest` "keeps its signature and its keys": the
        contract is tightened by TEST, not by shape. So the guard also pins
        that nothing was ADDED -- the unconditional keys all present, nothing
        outside the declared contract published, `clients` a seven-entry mapping
        of stack to string path, and a non-empty `version`.

        CR-CRU-143 §S1 -- the key set is judged as a CLOSED BOUND, not by exact
        equality with the unconditional half. The floor must be there and an
        undeclared key must not; a key that is conditional BY CONTRACT is judged
        against its condition (below) instead of counted as an intruder. Exact
        equality made this test mean "no server is provisioned here", which is a
        fact about the machine, not about `build_manifest`.
        """
        self.assertEqual(
            [], missing_manifest_keys(self.document),
            f"§S3 -- the manifest must publish every unconditional key "
            f"{sorted(EXPECTED_MANIFEST_KEYS)} (the consumer contract is "
            f"byte-compatible; only the values become real); got "
            f"{sorted(self.document)}")
        self.assertEqual(
            [], unexpected_manifest_keys(self.document),
            f"§S3 -- the manifest must publish NOTHING outside "
            f"{sorted(ALLOWED_MANIFEST_KEYS)} (the unconditional keys plus the "
            f"declared conditional ones); an undeclared key is internal state "
            f"leaking into a document other tools parse. Got "
            f"{sorted(self.document)}")
        # The conditional key by its CONDITION (CR-CRU-143 §S1, over the key
        # CR-CRU-138 §S2 declares): this fixture declares a provisioned server,
        # so `server_config` is OWED -- and owed as the path the install really
        # wrote, not as a bare key. The lineage stays in the comment: an
        # assertion message is live text, and real board ids stay out of it.
        self.assertIn(
            "server_config", self.document,
            f"this install provisioned a server "
            f"(SERVER_IS_PROVISIONED={self.SERVER_IS_PROVISIONED}), so the "
            f"manifest owes a `server_config` entry naming the operator-editable "
            f"file it laid down at {self.server_config_destination!r}; got "
            f"{sorted(self.document)}")
        self.assertEqual(
            self.server_config_destination, self.document["server_config"],
            f"`server_config` must publish the file the "
            f"install actually wrote; published "
            f"{self.document['server_config']!r}")
        clients = self.document["clients"]
        self.assertEqual(
            EXPECTED_CLIENT_STACKS, set(clients),
            f"`clients` must map exactly the seven stacks; got "
            f"{sorted(clients)}")
        non_strings = sorted(
            f"clients.{stack} -> {value!r}"
            for stack, value in clients.items()
            if not isinstance(value, str))
        self.assertEqual(
            [], non_strings,
            f"§S3 -- every `clients[stack]` value must be a path string; "
            f"got {non_strings}")
        self.assertIsInstance(self.document[STATUS_MANIFEST_KEY], str)
        self.assertTrue(
            self.document["version"],
            f"§S3 -- the manifest must carry a non-empty `version`; got "
            f"{self.document['version']!r}")


# --- CR-CRU-143 §S1 -- the conditional key, judged by its condition ----------

# `server_config` is the manifest's one CONDITIONAL key (CR-CRU-138 §S2), and a
# conditional key is worth nothing asserted one-sidedly: "present" passes on a
# build that publishes it unconditionally -- the dangling-path defect CR-CRU-090
# closed -- and "absent" passes on a build that never publishes it at all. So
# BOTH branches are pinned, with provisioned-ness controlled by the sandbox
# rather than read off the machine.


class ConditionalServerConfigKeyTest(_ScratchInstallCase):
    """CR-CRU-143 §S1/§S2 -- the manifest publishes `server_config` exactly
    when the install provisioned a server locally, and when it did not, says
    why instead of publishing a path nothing wrote."""

    def _install_and_read(self, provisioned):
        """Run the real `fleet`+`manifest` stages under a DECLARED
        provisioned-ness; return `(document, manifest_stage, destination)`."""
        with self.server_provisioning(provisioned) as destination:
            ok, stages, warnings = self.run_install_with_stubbed_server()
        self.assertTrue(
            ok,
            f"fixture invariant -- the install must succeed whether or not a "
            f"server is provisioned (provisioned={provisioned}); "
            f"stages={stages} warnings={warnings}")
        document = json.loads(
            Path(self.manifest_path()).read_text(encoding="utf-8"))
        stage = next(s for s in stages if s["name"] == MANIFEST_STAGE_NAME)
        return document, stage, destination

    def test_a_provisioned_server_publishes_the_file_the_install_wrote(self):
        document, stage, destination = self._install_and_read(provisioned=True)
        # BOTH bounds, in BOTH branches: the floor and the ceiling are
        # independent failures, and a branch that checked only one would pass a
        # build that dropped an unconditional key under one condition or leaked
        # an undeclared one under the other.
        self.assertEqual(
            [], missing_manifest_keys(document),
            f"the provisioned install still owes every unconditional key "
            f"{sorted(EXPECTED_MANIFEST_KEYS)}; got {sorted(document)}")
        self.assertEqual(
            [], unexpected_manifest_keys(document),
            f"the provisioned install must still publish nothing outside "
            f"{sorted(ALLOWED_MANIFEST_KEYS)}; got {sorted(document)}")
        self.assertEqual(
            destination, document.get("server_config"),
            f"with a server provisioned, the manifest must "
            f"publish the operator-editable file at {destination!r}; got "
            f"{document.get('server_config')!r} (keys={sorted(document)})")
        # CR-CRU-090 -- a published path that names nothing is the defect this
        # C3 section exists over, so the key is judged by the file on disk.
        self.assertTrue(
            os.path.isfile(destination),
            f"the published `server_config` path must RESOLVE: "
            f"the stage must have laid the file down at {destination!r}, not "
            f"merely named it")
        self.assertIsNone(
            stage.get("server_config", {}).get("reason"),
            f"a written file needs no excuse; stage={stage}")

    def test_no_provisioned_server_publishes_no_key_and_states_the_reason(self):
        document, stage, destination = self._install_and_read(provisioned=False)
        self.assertEqual(
            [], missing_manifest_keys(document),
            f"the unprovisioned install still owes every unconditional key "
            f"{sorted(EXPECTED_MANIFEST_KEYS)}; got {sorted(document)}")
        self.assertEqual(
            [], unexpected_manifest_keys(document),
            f"the unprovisioned install must publish nothing outside "
            f"{sorted(ALLOWED_MANIFEST_KEYS)} either -- declining one "
            f"conditional key is no licence to invent another; got "
            f"{sorted(document)}")
        self.assertNotIn(
            "server_config", document,
            f"with NO server provisioned there is nothing to "
            f"write beside, so publishing `server_config` would publish a path "
            f"that does not exist -- the dangling-path defect this suite "
            f"closed. Got {document.get('server_config')!r}")
        self.assertFalse(
            os.path.exists(destination),
            f"nothing may be written at {destination!r} when no server is "
            f"provisioned")
        reason = stage.get("server_config", {}).get("reason")
        self.assertTrue(
            reason,
            f"the install must STATE why it wrote no server configuration "
            f"rather than staying silent -- silence is what let the original "
            f"hole survive a whole release; stage={stage}")
        # CR-CRU-143 -- the CONDITION, not one word of the sentence. What the
        # install owes here is not a vocabulary (`server_config_plan`'s wording
        # may be rewritten) but two facts that make the decision actionable:
        # the prerequisite it looked for and did not find, and the file it
        # therefore declined to write. Both are asserted as the paths
        # themselves -- one resolved by the production probe the plan consults,
        # one chosen by this fixture -- so any rewording that still discloses
        # them passes, while a bare "not provisioned" that names neither, and a
        # plan that quietly stops mentioning where it looked, both fail.
        looked_for = self.install.abbreviate_home(
            self.install._provisioned_server_package_dir())
        self.assertIn(
            looked_for, reason,
            f"the reason must NAME the missing prerequisite -- the provisioned "
            f"server package at {looked_for!r} -- or an operator cannot see "
            f"where the install looked; got {reason!r}")
        self.assertIn(
            self.install.abbreviate_home(destination), reason,
            f"the reason must NAME the file it declined to write "
            f"({destination!r}), or it explains a decision about a file the "
            f"operator cannot identify; got {reason!r}")


# --- CR-CRU-090 C4 (§S1, AC4) -- a copied client actually RUNS ---------------

# BACKFILL, not RED: the `fleet` stage (C1/C2) already lays every packaged file
# down, so this guard passes on its first execution. Its worth was proved by
# MUTATION: dropping `"_crucible_axi.py"` from `install.FLEET_FILES` kills the
# `--help` guards (all five copied clients die at import), and dropping
# `"toon.py"` kills the shared-module seam guard. Those two mutations ARE the
# clients-only-copy defect §S1 warns about -- "a copy without them yields five
# unrunnable clients".

# The seven stacks, as the manifest keys them. Parity matters: the `fleet` stage
# copies a tuple, and a guard that only exercised `python` would pass a stage
# that dropped, truncated or mis-copied any of the other six.
COPIED_CLIENT_STACKS = ("bun", "python", "rust", "mvn", "arduino", "go", "eda")

# AC4's literal subject: `python3 <target-dir>/clients/python-crucible.py --help`.
AC4_CLIENT_STACK = "python"

# The shared modules the five load BY FILE PATH from their own directory
# (`os.path.dirname(os.path.abspath(__file__))`), reached through each client's
# own `_axi()` / `_toon()` loader -- and the run pipeline the shared module
# itself loads BY FILE PATH from ITS own directory, reached through `_axi()`
# (`RUN_MODULE_LOADER`, resolved by the probe below).
RUN_MODULE_LOADER = "_axi_run"
SHARED_MODULE_LOADERS = (("_axi", "_crucible_axi.py"), ("_toon", "toon.py"),
                         (RUN_MODULE_LOADER, "_crucible_run.py"))
# The go and eda clients load only the shared modules they use: they encode
# nothing themselves, so neither has a `_toon()` loader.
CLIENTS_WITHOUT_A_TOON_LOADER = frozenset({"go", "eda"})
NO_TOON_SHARED_MODULE_LOADERS = tuple(loader for loader in SHARED_MODULE_LOADERS
                                      if loader[0] != "_toon")


def _shared_module_loaders(stack):
    """The by-path loaders `stack`'s copied client is probed through."""
    if stack in CLIENTS_WITHOUT_A_TOON_LOADER:
        return NO_TOON_SHARED_MODULE_LOADERS
    return SHARED_MODULE_LOADERS

# Bounded so a wedged interpreter fails the test instead of hanging the suite.
# `--help` is argparse-only work; a second would do, 60 is slack for a loaded
# CI box.
CLIENT_SUBPROCESS_TIMEOUT_SECONDS = 60

# The copied client must load its shared modules THROUGH ITS OWN LOADER, from
# the directory it was copied into. Printed on stdout as `<key>:<path>` so a
# failure names the resolved path, which is what distinguishes "loaded from the
# copy" (correct) from "loaded from the repo checkout" (a false pass). The run
# module has no client loader of its own: the path printed for it is the file
# the shared module's moved `ingest_reports` runs from (its globals are the run
# module's namespace).
_SHARED_MODULE_PROBE = """\
import importlib.util, sys

client_path = sys.argv[1]
spec = importlib.util.spec_from_file_location("copied_client_under_test",
                                              client_path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
for loader_name, _filename in %(loaders)r:
    if loader_name == %(run_loader)r:
        path = module._axi().ingest_reports.__globals__["__file__"]
    else:
        path = getattr(module, loader_name)().__file__
    sys.stdout.write("%%s:%%s\\n" %% (loader_name, path))
"""


class CopiedClientsActuallyRunTest(_ScratchInstallCase):
    """AC4/§S1 -- after a REAL `run_install` (only `[server]` stubbed), a client
    copied into `<target-dir>/clients/` actually RUNS there.

    This is the only guard that catches the obvious wrong implementation: a
    clients-only copy. The five clients load `_crucible_axi.py` (the shared AXI
    envelope) and `toon.py` (the codec) BY FILE PATH from their own directory,
    so a stage that laid down five `*-crucible.py` files and nothing else would
    satisfy "the clients are there" and yield five entry points that die on
    import. AC2's byte-comparison would catch that particular shape, but only
    because it enumerates the packaged names; nothing there proves the copied
    tree is EXECUTABLE.

    Two hygiene rules make the pass meaningful rather than accidental:

    - `cwd` is the scratch target, never the repo. Run from the repo root, a
      client that resolved a shared module relative to the CWD instead of to
      its own `__file__` would import the repo's `clients/` copy and the test
      would pass on a broken install -- defeating the entire point.
    - the subprocess env is BUILT, not inherited. `PYTHONPATH` could put the
      repo tree on `sys.path`, and `PY_CRUCIBLE_*` / `CRUCIBLE_*` could point
      the client back at the checkout or at a live server. `HOME` is pinned to
      the scratch target so nothing can touch the real `~/.crucible`.

    Nothing here contacts the Crucible server or registers anything: `--help`
    is argparse-only, and the shared-module probe only imports the shared
    modules.
    """

    def setUp(self):
        super().setUp()
        self.ok, self.stages, self.warnings = \
            self.run_install_with_stubbed_server()
        self.assertTrue(
            os.path.isdir(self.clients_dir()),
            f"AC4 -- the install laid down no {self.clients_dir()!r} to run "
            f"from; ok={self.ok} stages={self.stages} "
            f"warnings={self.warnings}")

    def copied_client(self, stack):
        return os.path.join(self.clients_dir(), f"{stack}-crucible.py")

    def isolated_env(self):
        """A minimal env BUILT from nothing, so no inherited variable can point
        the copied client at the repo tree or at a live server. Locale and IO
        encoding are pinned because the clients' help text carries non-ASCII
        (em dashes), and a C-locale interpreter must not fail writing it."""
        return {
            "PATH": os.defpath,
            "HOME": self.target,
            "LC_ALL": "C.UTF-8",
            "PYTHONIOENCODING": "utf-8",
        }

    def run_from_the_copy(self, *argv):
        """Run `sys.executable <argv...>` with the scratch target as CWD and a
        built-from-nothing env. `sys.executable` is the "bare `python3`" AC4
        names: the clients declare PEP 723 `dependencies = []`, so no venv, no
        `uv` and no third-party import is in play."""
        return subprocess.run(
            [sys.executable, *argv],
            cwd=self.target,
            env=self.isolated_env(),
            capture_output=True,
            text=True,
            timeout=CLIENT_SUBPROCESS_TIMEOUT_SECONDS,
            check=False)

    @staticmethod
    def _diagnose(stack, completed):
        """The failure text. A bare "exit != 0" makes a future regression
        unreadable -- the traceback naming the missing shared module IS the
        diagnosis, so both streams are always reported."""
        return (
            f"{stack}: exit={completed.returncode}\n"
            f"  stdout: {completed.stdout.strip() or '<empty>'}\n"
            f"  stderr: {completed.stderr.strip() or '<empty>'}")

    def test_the_copied_python_client_runs_with_help(self):
        """AC4, verbatim -- `python3 <target-dir>/clients/python-crucible.py
        --help` exits 0, proving the shared-module-by-path load works from the
        copied location. `python-crucible.py` binds `_crucible_axi` at MODULE
        level (`_AXI_UNSET = _axi().AXI_UNSET`), so this exit code really does
        traverse the envelope-module seam; it is not a hollow argparse call."""
        client = self.copied_client(AC4_CLIENT_STACK)
        completed = self.run_from_the_copy(client, "--help")
        self.assertEqual(
            0, completed.returncode,
            f"AC4 -- `python3 {client} --help` must exit 0 from the COPIED "
            f"location (cwd={self.target}, env built from nothing). A "
            f"clients-only copy -- five clients without `_crucible_axi.py` / "
            f"`toon.py` -- fails exactly here.\n"
            f"{self._diagnose(AC4_CLIENT_STACK, completed)}")
        self.assertTrue(
            completed.stdout.strip(),
            f"AC4 -- `--help` exited 0 but printed nothing to stdout, which is "
            f"not a working client.\n"
            f"{self._diagnose(AC4_CLIENT_STACK, completed)}")

    def test_all_five_copied_clients_run_with_help(self):
        """AC4/§S1 fleet parity -- the stage copies five clients, so all five
        must run from the copy, not just the one AC4 names. Every failing stack
        is collected and reported in ONE message: dying on the first would hide
        whether the breakage is fleet-wide (a missing shared module) or
        stack-local (one truncated client)."""
        broken = []
        for stack in COPIED_CLIENT_STACKS:
            client = self.copied_client(stack)
            if not os.path.isfile(client):
                broken.append(f"{stack}: not copied at all ({client})")
                continue
            try:
                completed = self.run_from_the_copy(client, "--help")
            except subprocess.TimeoutExpired:
                broken.append(
                    f"{stack}: `--help` did not finish within "
                    f"{CLIENT_SUBPROCESS_TIMEOUT_SECONDS}s")
                continue
            if completed.returncode != 0:
                broken.append(self._diagnose(stack, completed))
            elif not completed.stdout.strip():
                broken.append(
                    f"{stack}: exit=0 but stdout was EMPTY\n"
                    f"{self._diagnose(stack, completed)}")
        self.assertEqual(
            [], broken,
            f"AC4/§S1 -- all {len(COPIED_CLIENT_STACKS)} copied clients must "
            f"exit 0 on `--help` from {self.clients_dir()!r}; "
            f"{len(broken)} failed:\n" + "\n".join(broken))

    def test_the_install_lays_the_release_notes_module_beside_the_core(self):
        """The release-notes verb's module lands in the same directory as the
        core that loads it by path, byte-identical to its source."""
        landed = os.path.join(self.clients_dir(), "_crucible_release.py")
        source = os.path.join(SOURCE_CLIENTS_DIR, "_crucible_release.py")
        self.assertTrue(
            os.path.isfile(landed),
            f"the install lays `_crucible_release.py` down beside "
            f"`_crucible_axi.py` in {self.clients_dir()!r}")
        with open(landed, "rb") as got, open(source, "rb") as want:
            self.assertEqual(got.read(), want.read())

    def test_each_copied_client_reaches_release_notes_from_the_copy(self):
        """Every copied client offers the `release-notes` verb, with its
        `--release` and `--date` flags, running from the install."""
        broken = []
        for stack in COPIED_CLIENT_STACKS:
            completed = self.run_from_the_copy(
                self.copied_client(stack), "release-notes", "--help")
            if completed.returncode != 0 or "--release" not in completed.stdout \
                    or "--date" not in completed.stdout:
                broken.append(self._diagnose(stack, completed))
        self.assertEqual(
            [], broken,
            "every copied client reaches `release-notes --help` from the "
            "install:\n" + "\n".join(broken))

    def test_the_copied_core_cannot_load_without_its_release_notes_module(self):
        """The core loads the module eagerly, by path, from its OWN
        directory: with the installed copy removed, the copied client no
        longer starts, even though the source checkout still holds one."""
        landed = os.path.join(self.clients_dir(), "_crucible_release.py")
        self.assertTrue(os.path.isfile(landed),
                        f"the install laid down {landed!r}")
        os.remove(landed)
        client = self.copied_client(AC4_CLIENT_STACK)
        completed = self.run_from_the_copy(client, "--help")
        self.assertNotEqual(
            0, completed.returncode,
            f"a copied core whose release-notes module is gone cannot load: "
            f"it reads the module from its own directory, never the "
            f"checkout's.\n{self._diagnose(AC4_CLIENT_STACK, completed)}")

    def test_each_copied_client_loads_both_shared_modules_from_the_copy(self):
        """AC4/§S1, the seam DIRECTLY -- "the shared envelope + codec modules
        the five load BY FILE PATH from their own directory".

        `--help` alone cannot prove this half: `_toon()` is LAZY in all five
        clients, so a copy missing `toon.py` still exits 0 on `--help`. Rather
        than accept that hole -- or run a real verb, which a test must never do
        (it would need the server) -- this drives each COPIED client's OWN
        loaders, `_axi()` and `_toon()`, in a subprocess. Importing a client is
        side-effect free: `main()` sits behind an `if __name__ == "__main__"`
        guard, so nothing is registered and no request is made.

        The resolved `__file__` of each loaded module is asserted to sit in the
        COPIED clients dir. Bare importability is not enough -- a module
        resolved out of the repo checkout would import fine and still mean the
        install laid nothing down."""
        expected_dir = os.path.realpath(self.clients_dir())
        broken = []
        for stack in COPIED_CLIENT_STACKS:
            probe = _SHARED_MODULE_PROBE % {"loaders": _shared_module_loaders(stack),
                                            "run_loader": RUN_MODULE_LOADER}
            client = self.copied_client(stack)
            try:
                completed = self.run_from_the_copy("-c", probe, client)
            except subprocess.TimeoutExpired:
                broken.append(
                    f"{stack}: shared-module probe did not finish within "
                    f"{CLIENT_SUBPROCESS_TIMEOUT_SECONDS}s")
                continue
            if completed.returncode != 0:
                broken.append(self._diagnose(stack, completed))
                continue
            resolved = dict(
                line.split(":", 1)
                for line in completed.stdout.splitlines() if ":" in line)
            for loader_name, filename in _shared_module_loaders(stack):
                path = resolved.get(loader_name)
                if path is None:
                    broken.append(
                        f"{stack}: {loader_name}() resolved no path for "
                        f"{filename}\n{self._diagnose(stack, completed)}")
                elif os.path.dirname(os.path.realpath(path)) != expected_dir:
                    broken.append(
                        f"{stack}: {loader_name}() loaded {filename} from "
                        f"{path!r}, OUTSIDE the copied fleet dir "
                        f"{expected_dir!r}")
                elif os.path.basename(path) != filename:
                    broken.append(
                        f"{stack}: {loader_name}() resolved {path!r}, not "
                        f"{filename}")
        self.assertEqual(
            [], broken,
            f"AC4/§S1 -- every copied client must load `_crucible_axi.py`, "
            f"`toon.py` and the run module `_crucible_axi.py` loads, "
            f"`_crucible_run.py`, from {expected_dir!r} through the by-path "
            f"loaders; "
            f"{len(broken)} problem(s):\n" + "\n".join(broken))


# --- CR-CRU-090 C7 FIX -- §S1's own confinement + mode rules, ENFORCED ------

# The stage's docstring and §S1 both state "the copy is confined to
# `<target-dir>/clients/`". On the C1/C2 implementation that is an INTENTION,
# not a guarantee: `os.path.isfile()` and `Path.write_bytes()` BOTH traverse a
# symlink, so a pre-existing link at a packaged destination name makes a
# single `run_install` read -- and write ~70 KB of client source into -- a file
# outside the target dir entirely, leaving the link in place so every later run
# does it again. Two link shapes are exercised, because they escape through
# DIFFERENT branches of the copy:
#
#   - a link to an EXISTING outside file: `os.path.isfile(destination)` is
#     True, so the compare reads the outside file and the write OVERWRITES it;
#   - a DANGLING link: `os.path.isfile(destination)` is False, so the write
#     CREATES an outside file that was never there.
#
# The second rule is the mode: `Path.write_bytes` creates with the process
# umask, so an executable source would land 0o644 and an operator running it
# directly from `~/.crucible/clients/` would get "Permission denied".
# Source modes are read at RUNTIME, never hardcoded: the repo fleet's own
# modes are not this suite's to pin, so stand-in modes are set on the source
# below rather than re-asserting whatever the checkout happens to carry.

SENTINEL_TEMPLATE = (
    b"operator's own file, OUTSIDE the install root -- the [fleet] stage must "
    b"never write here (hijack name: %s)\n")

# One client entry point and one shared module, so confinement is proven as a
# property of the EIGHT rather than of whatever a `*-crucible.py`-shaped guard
# happens to notice.
HIJACKED_NAMES = ("python-crucible.py", "_crucible_axi.py")

# Two stand-in source modes chosen so the assertion cannot pass by umask
# coincidence -- both files are 0o644 in the repo checkout, so a copy that
# merely inherits the umask lands 0o644 and fails BOTH:
#   - 0o755: the executable bit must be CARRIED (the real defect);
#   - 0o600: a restrictive mode must be carried too, not widened to the umask's
#     0o644 -- which pins "copy the source's mode", not "chmod +x".
MODE_STAND_IN_EXECUTABLE = ("STATUS-CONTRACT.md", 0o755)
MODE_STAND_IN_PRIVATE = ("python-crucible.py", 0o600)


class FleetStageConfinementAndModeTest(_FleetConvergenceCase):
    """§S1/C7 -- the two rules `run_fleet_stage` STATES: every write lands
    inside `<target-dir>/clients/`, and a landed file carries its source's
    mode bits."""

    def setUp(self):
        super().setUp()
        # A scratch root OUTSIDE the install target, with its own lifetime --
        # if the stage escapes confinement, this is where it lands, and the
        # evidence must survive the target's teardown.
        self.outside = tempfile.mkdtemp(prefix="cr090-fleet-outside-")
        self.addCleanup(shutil.rmtree, self.outside, ignore_errors=True)
        os.makedirs(self.clients_dir(), exist_ok=True)

    def sentinel_bytes(self, name):
        return SENTINEL_TEMPLATE % name.encode()

    def plant_hijack_symlink(self, name):
        """An operator file outside the install root, plus a symlink at
        `<target>/clients/<name>` pointing at it. Returns the outside path."""
        sentinel = Path(os.path.join(self.outside, f"sentinel-{name}"))
        sentinel.write_bytes(self.sentinel_bytes(name))
        os.symlink(str(sentinel), self.landed_path(name))
        return sentinel

    def stand_in_source_dir(self):
        """A scratch SOURCE fleet holding every packaged file with DIFFERENT modes
        from the repo's, so `manifest.source_clients_dir()` can be pointed at
        it and the landed modes compared against a known, non-coincidental
        set. `shutil.copyfile` copies bytes only, so every file starts at the
        umask's mode and the two stand-ins are then chmod'd explicitly."""
        # Laid out as a source install's `clients/`: the installer reads each
        # packaged file by name from this directory, whatever it is called.
        source_dir = os.path.join(self.outside, "stand-in-source", "clients")
        os.makedirs(source_dir, exist_ok=True)
        for name in sorted(EXPECTED_FLEET_FILES):
            destination = os.path.join(source_dir, name)
            os.makedirs(os.path.dirname(destination), exist_ok=True)
            shutil.copyfile(str(SOURCE_CLIENTS_DIR / name), destination)
        for name, mode in (MODE_STAND_IN_EXECUTABLE, MODE_STAND_IN_PRIVATE):
            os.chmod(os.path.join(source_dir, name), mode)
        return source_dir

    @staticmethod
    def file_mode(path):
        return stat.S_IMODE(os.stat(path).st_mode)

    def test_a_destination_symlink_is_replaced_and_never_followed(self):
        """§S1 -- "the copy is confined to `<target-dir>/clients/`". The
        outside file must be byte-for-byte untouched, the destination must no
        longer be a link, and it must hold the source's bytes as a regular
        file."""
        sentinels = {name: self.plant_hijack_symlink(name)
                     for name in HIJACKED_NAMES}

        ok, stages, warnings = self.run_install_with_stubbed_server()

        violations = []
        for name, sentinel in sorted(sentinels.items()):
            expected = self.sentinel_bytes(name)
            actual = sentinel.read_bytes()
            if actual != expected:
                violations.append(
                    f"{name}: ESCAPED confinement -- the outside file "
                    f"{sentinel} was written THROUGH the symlink "
                    f"({len(actual)} bytes now, {len(expected)} before)")
            landed = self.landed_path(name)
            if os.path.islink(landed):
                violations.append(
                    f"{name}: {landed} is STILL a symlink -> "
                    f"{os.readlink(landed)}, so every later run escapes too")
            elif not os.path.isfile(landed):
                violations.append(
                    f"{name}: {landed} is not a regular file after the "
                    f"install")
            elif Path(landed).read_bytes() != self.source_bytes(name):
                violations.append(
                    f"{name}: {landed} is a regular file but does not hold "
                    f"its source's bytes")
        self.assertEqual(
            [], violations,
            f"§S1 -- a symlink at a packaged destination name must be "
            f"REPLACED by a regular file, never followed: `os.path.isfile` "
            f"and `Path.write_bytes` both traverse a link, so the stage "
            f"writes the client's bytes outside {self.clients_dir()!r} while "
            f"claiming the copy is confined to it. "
            f"{len(violations)} violation(s):\n" + "\n".join(violations)
            + f"\nok={ok} stages={stages} warnings={warnings}")

    def test_a_dangling_destination_symlink_creates_no_file_outside(self):
        """The other escape branch: `os.path.isfile()` is False for a dangling
        link, so the write CREATES the outside file. Nothing the operator did
        not create may appear outside `<target-dir>/clients/`."""
        dangling = {}
        for name in HIJACKED_NAMES:
            dangling[name] = os.path.join(self.outside, f"never-created-{name}")
            os.symlink(dangling[name], self.landed_path(name))

        ok, stages, warnings = self.run_install_with_stubbed_server()

        created = sorted(
            f"{name} -> {path} ({os.path.getsize(path)} bytes)"
            for name, path in dangling.items() if os.path.isfile(path))
        self.assertEqual(
            [], created,
            f"§S1 -- a DANGLING symlink at a destination name must be "
            f"replaced, not written through: the stage created "
            f"{len(created)} file(s) outside {self.clients_dir()!r}: "
            f"{created}; ok={ok} warnings={warnings}")
        still_links = sorted(
            name for name in HIJACKED_NAMES
            if os.path.islink(self.landed_path(name)))
        self.assertEqual(
            [], still_links,
            f"§S1 -- the dangling link must be gone, replaced by the real "
            f"file; still symlinks: {still_links}")
        for name in HIJACKED_NAMES:
            self.assertEqual(
                Path(self.landed_path(name)).read_bytes(),
                self.source_bytes(name),
                f"§S1 -- {name} must have landed byte-identical to its source "
                f"in place of the dangling link")

    def test_replacing_a_symlink_still_converges_on_the_following_run(self):
        """Confinement must not be bought with a permanently non-converging
        stage: the run that replaces the link reports `converged: False`
        (something WAS written), and the next run -- now comparing regular
        files -- converges and rewrites nothing."""
        for name in HIJACKED_NAMES:
            self.plant_hijack_symlink(name)

        first = self.fleet_stage(self.run_install_with_stubbed_server()[1])
        self.assertFalse(
            first["converged"],
            f"the run that replaces a hijacking symlink WROTE files, so it "
            f"must report converged:False; got {first!r}")
        still_links = sorted(
            name for name in HIJACKED_NAMES
            if os.path.islink(self.landed_path(name)))
        self.assertEqual(
            [], still_links,
            f"§S1 -- the first run must have replaced every hijacking "
            f"symlink; still links: {still_links}")

        self.pin_landed_mtimes()
        ok, stages, warnings = self.run_install_with_stubbed_server()
        stage = self.fleet_stage(stages)
        self.assertTrue(
            stage["converged"],
            f"AC5 -- once the links are replaced the target is normal, so the "
            f"second run must report converged:True; an unconditional unlink "
            f"would make the stage never converge again. Got {stage!r}; "
            f"ok={ok} warnings={warnings}")
        rewritten = sorted(
            name for name, mtime in self.landed_mtimes().items()
            if mtime != PINNED_MTIME_NS)
        self.assertEqual(
            [], rewritten,
            f"AC5 -- the converged second run must rewrite nothing; "
            f"rewritten={rewritten}")

    def test_every_landed_file_carries_its_sources_mode_bits(self):
        """§S1 -- the payload includes the mode. Read from the sources at
        RUNTIME, because the repo fleet's own modes are deliberately mixed and
        hardcoding them would assert the fixture instead of the copy."""
        self.land_the_fleet()
        wrong = []
        for name in sorted(EXPECTED_FLEET_FILES):
            expected = self.file_mode(SOURCE_CLIENTS_DIR / name)
            landed = self.landed_path(name)
            if not os.path.isfile(landed):
                wrong.append(f"{name}: absent")
                continue
            actual = self.file_mode(landed)
            if actual != expected:
                wrong.append(
                    f"{name}: landed 0o{actual:o} vs source 0o{expected:o}")
        self.assertEqual(
            [], wrong,
            f"§S1 -- every landed file must carry its source's mode bits. "
            f"`Path.write_bytes` creates with the process umask, so the "
            f"executable clients land 0o644 and "
            f"`{self.clients_dir()}/rust-crucible.py` cannot be run "
            f"directly. Offenders: {wrong}")

    def test_a_sources_exact_mode_is_carried_even_against_the_umask(self):
        """The distinction forced: a stand-in source dir whose modes are NOT
        the repo's (one 0o755, one 0o600, both 0o644 in the checkout), pointed
        at through §S2's single resolver. A copy that inherits the umask lands
        0o644 for both."""
        source_dir = self.stand_in_source_dir()
        with mock.patch.object(self.install.manifest, "source_clients_dir",
                               return_value=source_dir):
            ok, stages, warnings = self.run_install_with_stubbed_server()
        self.assertTrue(
            ok,
            f"fixture invariant -- the install against the stand-in source "
            f"must succeed; stages={stages} warnings={warnings}")

        wrong = []
        for name in sorted(EXPECTED_FLEET_FILES):
            expected = self.file_mode(os.path.join(source_dir, name))
            actual = self.file_mode(self.landed_path(name))
            if actual != expected:
                wrong.append(
                    f"{name}: landed 0o{actual:o} vs source 0o{expected:o}")
        self.assertEqual(
            [], wrong,
            f"§S1 -- the landed mode must equal the SOURCE's mode, whatever "
            f"it is, not the umask's default; source dir={source_dir!r}; "
            f"offenders: {wrong}")

        for name, mode in (MODE_STAND_IN_EXECUTABLE, MODE_STAND_IN_PRIVATE):
            self.assertEqual(
                mode, self.file_mode(self.landed_path(name)),
                f"§S1 -- {name} is 0o{mode:o} in the stand-in source (and "
                f"0o644 in the repo checkout), so the landed copy must be "
                f"0o{mode:o}: the mode is COPIED, never inferred from the "
                f"filename or left to the umask")


# --- the fleet stage builds the crucible-gate wheel ---------------------------

# A gate wheel version no install of this checkout reports, planted in
# `<target>/wheels/` to stand for the wheel an earlier release left there.
STALE_GATE_VERSION = "0.0.1"
STALE_GATE_BYTES = b"an earlier release's gate wheel\n"


class FleetStageBuildsTheGateWheelTest(_ScratchInstallCase):
    """A real `run_install` (only `[server]` and `[unit]` stubbed) builds
    `crucible_gate-<version>-py3-none-any.whl` into `<target>/wheels/`, with
    `<version>` the manifest's own `version`, and the manifest lists it as
    `gate_helper: {path, version}`."""

    def install_and_read_manifest(self):
        """Install into the scratch target; answer the manifest it wrote."""
        ok, stages, warnings = self.run_install_with_stubbed_server()
        self.assertTrue(
            ok, f"the install must succeed; stages={stages} warnings={warnings}")
        return json.loads(Path(self.manifest_path()).read_text(encoding="utf-8"))

    def require_gate_wheel(self, document):
        """The gate wheel the install wrote for the manifest's version."""
        version = document["version"]
        wheel = gate_wheel_path(self.target, version)
        self.assertTrue(
            os.path.isfile(wheel),
            f"the fleet stage must build {gate_wheel_name(version)} into "
            f"{os.path.join(self.target, WHEELS_DIRNAME)}; the target holds "
            f"{sorted(os.listdir(self.target))}")
        return wheel

    def test_the_install_writes_the_gate_wheel_named_with_the_manifest_version(self):
        document = self.install_and_read_manifest()
        self.require_gate_wheel(document)
        self.assertEqual(
            [gate_wheel_name(document["version"])], gate_wheels_in(self.target),
            "`wheels/` holds exactly one gate wheel, named with the manifest's "
            "version")

    def test_the_gate_wheel_holds_its_modules_and_a_dist_info_and_nothing_else(self):
        document = self.install_and_read_manifest()
        wheel = self.require_gate_wheel(document)
        self.assertEqual(
            expected_wheel_members(document["version"]), wheel_members(wheel),
            "the gate wheel holds `crucible_gate/__init__.py`, "
            "`crucible_gate/perfboard.py` and a dist-info with METADATA, WHEEL "
            "and RECORD")

    def test_the_gate_wheel_carries_the_perfboard_capture_module_byte_for_byte(self):
        document = self.install_and_read_manifest()
        wheel = self.require_gate_wheel(document)
        self.assertIn(
            GATE_PERFBOARD_IN_WHEEL, wheel_members(wheel),
            f"the gate wheel packs {GATE_PERFBOARD_IN_WHEEL} beside "
            f"{GATE_MODULE_IN_WHEEL}")
        self.assertEqual(
            GATE_PERFBOARD_SOURCE.read_bytes(),
            wheel_member_bytes(wheel, GATE_PERFBOARD_IN_WHEEL),
            f"the wheel's {GATE_PERFBOARD_IN_WHEEL} is the packaged source "
            f"{GATE_PERFBOARD_SOURCE}, byte for byte")

    def test_the_gate_wheel_record_lists_the_perfboard_capture_module(self):
        document = self.install_and_read_manifest()
        wheel = self.require_gate_wheel(document)
        self.assertEqual(
            expected_record_row(GATE_PERFBOARD_SOURCE.read_bytes()),
            record_row(wheel, GATE_PERFBOARD_IN_WHEEL),
            f"the RECORD of {wheel} lists {GATE_PERFBOARD_IN_WHEEL} with the "
            f"sha256 and size of {GATE_PERFBOARD_SOURCE}")

    def test_the_gate_wheel_carries_the_packaged_module_byte_for_byte(self):
        document = self.install_and_read_manifest()
        wheel = self.require_gate_wheel(document)
        self.assertEqual(
            GATE_MODULE_SOURCE.read_bytes(),
            wheel_member_bytes(wheel, GATE_MODULE_IN_WHEEL),
            f"the wheel's {GATE_MODULE_IN_WHEEL} is the packaged source "
            f"{GATE_MODULE_SOURCE}, byte for byte")

    def test_the_gate_wheel_record_states_every_members_sha256_and_size(self):
        document = self.install_and_read_manifest()
        wheel = self.require_gate_wheel(document)
        self.assertEqual(
            [], record_problems(wheel),
            f"the RECORD of {wheel} must list every member with its sha256 "
            f"(urlsafe base64, no padding) and size")

    def test_the_gate_wheel_metadata_names_the_package_its_version_and_python_floor(self):
        document = self.install_and_read_manifest()
        wheel = self.require_gate_wheel(document)
        self.assertEqual(
            [], metadata_problems(wheel, document["version"]),
            f"METADATA and WHEEL of {wheel} must describe a pure-Python "
            f"crucible-gate {document['version']} wheel needing Python >=3.12")

    def test_the_manifest_lists_the_gate_wheel_as_gate_helper(self):
        document = self.install_and_read_manifest()
        wheel = self.require_gate_wheel(document)
        self.assertEqual(
            {"path": wheel, "version": document["version"]},
            document.get(GATE_HELPER_KEY),
            f"the manifest lists the wheel it built as `{GATE_HELPER_KEY}`, "
            f"its path absolute under <target>/{WHEELS_DIRNAME}/ and its "
            f"version the manifest's; got {document.get(GATE_HELPER_KEY)!r}")
        self.assertTrue(os.path.isabs(document[GATE_HELPER_KEY]["path"]))

    def test_the_gate_wheel_lands_beside_the_clients_and_adds_nothing_to_them(self):
        document = self.install_and_read_manifest()
        self.require_gate_wheel(document)
        landed = _landed_fleet_listing(self.clients_dir())
        self.assertEqual(
            EXPECTED_FLEET_FILES, landed,
            f"the client fleet is unchanged by the gate wheel; "
            f"unexpected under clients/: {sorted(landed - EXPECTED_FLEET_FILES)}")

    def test_two_installs_of_the_same_source_write_byte_identical_wheels(self):
        document = self.install_and_read_manifest()
        first = Path(self.require_gate_wheel(document)).read_bytes()
        second_target = tempfile.mkdtemp(prefix="cr090-fleet-second-target-")
        self.addCleanup(shutil.rmtree, second_target, ignore_errors=True)
        with mock.patch.dict(self.install.DEFAULT_STAGE_RUNNERS,
                             {"server": _fast_provision_server_stage,
                              UNIT_STAGE_NAME: _fast_unit_stage}):
            ok, stages, warnings = self.install.run_install(second_target)
        self.assertTrue(ok, f"stages={stages} warnings={warnings}")
        second = gate_wheel_path(second_target, document["version"])
        self.assertTrue(os.path.isfile(second), f"no gate wheel at {second}")
        self.assertEqual(
            first, Path(second).read_bytes(),
            "the same source and version build the same wheel, byte for byte")

    def test_a_second_unchanged_install_rewrites_not_the_gate_wheel(self):
        document = self.install_and_read_manifest()
        wheel = self.require_gate_wheel(document)
        os.utime(wheel, ns=(PINNED_MTIME_NS, PINNED_MTIME_NS))
        ok, stages, warnings = self.run_install_with_stubbed_server()
        fleet = [stage for stage in stages if stage["name"] == FLEET_STAGE_NAME]
        self.assertEqual(
            PINNED_MTIME_NS, os.stat(wheel).st_mtime_ns,
            f"a second install with nothing changed leaves the gate wheel "
            f"alone; it was rewritten. stages={stages} warnings={warnings}")
        self.assertEqual(
            [True], [stage["converged"] for stage in fleet],
            f"the second install's fleet stage converges; fleet={fleet}")

    def test_an_install_over_another_versions_gate_wheel_leaves_only_the_new_one(self):
        wheels = os.path.join(self.target, WHEELS_DIRNAME)
        os.makedirs(wheels)
        stale = os.path.join(wheels, gate_wheel_name(STALE_GATE_VERSION))
        Path(stale).write_bytes(STALE_GATE_BYTES)
        document = self.install_and_read_manifest()
        self.assertNotEqual(STALE_GATE_VERSION, document["version"],
                            "fixture invariant: the planted wheel is another version's")
        self.require_gate_wheel(document)
        self.assertEqual(
            [gate_wheel_name(document["version"])], gate_wheels_in(self.target),
            "an upgrade keeps exactly one gate wheel, the new one; "
            f"{os.path.basename(stale)} must be gone")


if __name__ == "__main__":
    unittest.main()
