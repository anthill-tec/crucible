"""A rust run refused before it starts posts nothing.

`RefusedRustRunPostsNothingTest` — behavioural, a real subprocess against a
`RecordingBoard`. rust `smoke-test` refused by a held gate lock, or by its
disk guard, must post NOTHING — the same as `workspace-regression`, which
makes both checks before it opens any identity. `docker-e2e-gate` shares the
smoke body and, like `smoke-test`, opens its identity only after those checks;
its refusal posts nothing too (a guard, unchanged).

Invocation:
    python3 -m unittest tests.client.rust.integration.test_a_refused_rust_run_posts_nothing -v
"""

import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

from tests.client.live_run_harness import (
    CLIENTS,
    RecordingBoard,
    install_project,
    scrubbed_env,
    write_fake_cargo,
)

AGENT = "refused-run-fixture"
PROJECT_KEY = "test-key-refused-run"

_FAKE_DF_LOW = """#!/bin/sh
echo "Filesystem 1G-blocks Used Available Use% Mounted on"
echo "/dev/fake 100G 99G 1G 99% /home"
"""


def _write_fake_df(bin_dir):
    path = os.path.join(bin_dir, "df")
    with open(path, "w") as f:
        f.write(_FAKE_DF_LOW)
    os.chmod(path, 0o755)


class RefusedRustRunPostsNothingTest(unittest.TestCase):

    def setUp(self):
        self.tmpdir = tempfile.mkdtemp(prefix="refused-run-")
        self.project_dir = os.path.join(self.tmpdir, "proj")
        self.bin_dir = os.path.join(self.tmpdir, "bin")
        os.makedirs(self.project_dir)
        os.makedirs(self.bin_dir)
        write_fake_cargo(self.bin_dir)
        self.board = RecordingBoard()
        install_project(self.project_dir, self.board.url, PROJECT_KEY)
        self.holder = None

    def tearDown(self):
        if self.holder is not None:
            self.holder.terminate()
            self.holder.wait(timeout=10)
        self.board.close()
        shutil.rmtree(self.tmpdir, ignore_errors=True)

    def _hold_gate_lock(self):
        """A LIVE holder the client recognises as a gate runner: the project
        is a git repo (so the lock path resolves to its root) and the lock
        names a running process whose command line says `cargo`."""
        subprocess.run(["git", "init", "-q", self.project_dir], check=True,
                       capture_output=True)
        self.holder = subprocess.Popen(
            [sys.executable, "-c", "import time; time.sleep(120)", "cargo"])
        with open(os.path.join(self.project_dir, "nai-gate.lock"), "w") as f:
            f.write(f"owner=someone-else\ncr=\npid={self.holder.pid}\n"
                    f"epoch={int(time.time())}\n")

    def _run(self, verb, *extra):
        cmd = [sys.executable, str(CLIENTS / "rust-crucible.py"), verb,
               "--agent", AGENT, "--project-dir", self.project_dir, *extra]
        return subprocess.run(cmd, cwd=self.project_dir,
                              env=scrubbed_env(path_prefix=self.bin_dir,
                                               FAKE_TOTAL="1"),
                              capture_output=True, text=True, timeout=90)

    def _assert_refused_silently(self, result, rc, what):
        self.assertEqual(
            result.returncode, rc,
            f"{what} must be refused with exit {rc}; stdout={result.stdout!r} "
            f"stderr={result.stderr[-2000:]!r}")
        posts = self.board.posts()
        self.assertEqual(
            posts, [],
            f"{what} was refused before it ran, so it must post nothing to "
            f"the board (no opening heartbeat, no closing removal); got "
            f"{posts!r}")

    def test_smoke_test_refused_by_a_held_gate_lock_posts_nothing(self):
        self._hold_gate_lock()
        result = self._run("smoke-test", "--cycle", "7")
        self._assert_refused_silently(result, 75, "a gate-locked smoke-test")

    def test_smoke_test_refused_by_the_disk_guard_posts_nothing(self):
        _write_fake_df(self.bin_dir)
        result = self._run("smoke-test", "--all-features", "--cycle", "7")
        self._assert_refused_silently(result, 2, "a disk-guarded smoke-test")

    def test_workspace_regression_refused_by_the_disk_guard_posts_nothing(self):
        """Guard — the sibling verb smoke-test is being made to match."""
        result = self._run("workspace-regression", "--min-free-g", "999999999",
                           "--keep-target", "--cycle", "7")
        self._assert_refused_silently(result, 2,
                                      "a disk-guarded workspace-regression")

    def test_docker_e2e_gate_refused_by_the_disk_guard_posts_nothing(self):
        """Guard — the shared smoke body's other caller opens its identity only
        after its refusals, so its refusal posts nothing."""
        _write_fake_df(self.bin_dir)
        result = self._run("docker-e2e-gate")
        self._assert_refused_silently(result, 2, "a disk-guarded docker-e2e-gate")


if __name__ == "__main__":
    unittest.main()
