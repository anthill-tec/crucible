"""Plain helpers for the `release-gate` client suites: a scratch git-flow
project with its origin and its `no-mistakes` remote, a recording double of
`no-mistakes` on `PATH`, the scripted board the gate reads its release from,
and the per-client drive.

    release-gate --release X.Y.Z --agent <id>

The real `no-mistakes` is never run. The double is a script named
`no-mistakes` in a directory of its own, put first on a `PATH` from which
every directory holding another `no-mistakes` is removed. Each call appends
one JSON line to its log: the argv, the working directory, whatever arrived
on stdin, and the content of the file `--intent-file` names, read at call
time. It answers only what it is scripted to:

- `--version`: the installed tool's own shape,
  `no-mistakes version v<X.Y.Z> (<sha>) <iso-time>`, with the version the
  test installs;
- `axi status`: the "no runs yet" answer no-mistakes v1.106.1 gave on a
  fresh repository (`test-reports/work/scratch/nm_tag_base_probe.out`);
- `axi run`: a completed run whose outcome is `passed`, with no finding and
  push, pr and ci skipped, in the shape the push-off probe recorded
  (`nm_push_off_probe.out`);
- `axi sync --recover`: custody returned, nothing moved (the same probe's
  recover answer);
- anything else: an `error:` and exit 1.

It never touches a repository.
"""

import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
from pathlib import Path
from unittest import mock

from tests.client.a_release_start_is_recorded_through_the_client_helpers import (
    PROJECT_KEY,
    ReleaseStartCase,
)
from tests.client.plan_file_names_the_release_it_plans_helpers import (
    _load_module_by_path,
    _run_main,
)

VERB = "release-gate"
AGENT = "release-gate-under-test"
RELEASE = "0.3.0"
PREVIOUS_TAG = "0.2.0"
OLDER_TAG = "0.1.0"
NEEDED_VERSION = "1.106.1"
NO_MISTAKES = "no-mistakes"

HISTORY_PATH = f"/api/v2/projects/{PROJECT_KEY}/history"
PLANS_PATH = f"/api/v2/projects/{PROJECT_KEY}/plans"
QUEUE_PATH = f"/api/v2/projects/{PROJECT_KEY}/queue"
PROPOSALS_PATH = f"/api/v2/projects/{PROJECT_KEY}/release-proposals"

#: The CRs the board's history lists completed for the release, and their
#: titles. Each title carries a word found nowhere else in the fixture.
RELEASE_CRS = {
    "CR-GATE-1": "The sprocket widens to the whole release",
    "CR-GATE-2": "A lantern answers in its own envelope",
}

#: A CR the previous release completed: never this release's.
PREVIOUS_CR = ("CR-GATE-0", "The teapot whistles at the old release")

CHANGELOG_RELEASE_BODY = (
    "### Added\n"
    "\n"
    "- The gate reviews the whole release against the last one (marmalade).\n"
    "- A second line, with `code`, punctuation; and a trailing clause.\n"
    "\n"
    "### Fixed\n"
    "\n"
    "- The lantern no longer flickers under a long wait (quokka).\n"
)
CHANGELOG_UNRELEASED_WORD = "zeppelin"
CHANGELOG_PREVIOUS_WORD = "harpsichord"
CHANGELOG = (
    "# Changelog\n"
    "\n"
    "## [Unreleased]\n"
    "\n"
    f"- An unreleased line about the {CHANGELOG_UNRELEASED_WORD}.\n"
    "\n"
    f"## [{RELEASE}] - 2026-12-20\n"
    "\n"
    f"{CHANGELOG_RELEASE_BODY}"
    "\n"
    f"## [{PREVIOUS_TAG}] - 2026-11-01\n"
    "\n"
    "### Changed\n"
    "\n"
    f"- An old line about the {CHANGELOG_PREVIOUS_WORD}.\n"
)

_STATUS_NO_RUNS = (
    "current_branch: {branch}\n"
    "runs_on_current_branch: 0\n"
    "runs: 0 runs yet in this repository\n"
)

_RUN_PASSED = (
    "run:\n"
    "  id: \"01M9VEXWRQ4WW87EPVKAHC7R70\"\n"
    "  branch: {branch}\n"
    "  status: completed\n"
    "  head: {short}\n"
    "  head_sha: {head}\n"
    "  verification_plan: none\n"
    "  findings: 0\n"
    "  steps[9]{{step,status,findings,duration_ms}}:\n"
    "    intent,completed,0,3\n"
    "    rebase,completed,0,39\n"
    "    review,completed,0,55383\n"
    "    test,completed,0,20871\n"
    "    document,completed,0,13392\n"
    "    lint,completed,0,12\n"
    "    push,skipped,0,0\n"
    "    pr,skipped,0,0\n"
    "    ci,skipped,0,0\n"
    "outcome: passed\n"
)

_RECOVER_RETURNED = (
    "branch_sync:\n"
    "  state: user_owned\n"
    "  changed: false\n"
    "  local:\n"
    "    branch: {branch}\n"
    "    head: {head}\n"
    "    clean: true\n"
    "  relation: equal\n"
    "  safety: custody_returned\n"
    "  pr_state: none\n"
    "  next_action:\n"
    "    code: run_pipeline\n"
    "    command: \"no-mistakes axi run --intent \\\"<what the user set out to accomplish>\\\"\"\n"
)

_DOUBLE = '''#!{python}
"""A recording double of no-mistakes for the release-gate suites."""
import json, os, select, subprocess, sys

LOG = {log!r}
VERSION = {version!r}
STATUS = {status!r}
RUN = {run!r}
RECOVER = {recover!r}


def stdin_text():
    try:
        ready, _, _ = select.select([sys.stdin], [], [], 0.2)
    except (OSError, ValueError):
        return ""
    if not ready:
        return ""
    try:
        os.set_blocking(sys.stdin.fileno(), False)
        return sys.stdin.read() or ""
    except (OSError, ValueError, TypeError):
        return ""


def intent_text(argv):
    path = None
    for i, arg in enumerate(argv):
        if arg == "--intent-file" and i + 1 < len(argv):
            path = argv[i + 1]
        elif arg.startswith("--intent-file="):
            path = arg.split("=", 1)[1]
    if path is None:
        return None
    try:
        with open(path, encoding="utf-8") as fh:
            return fh.read()
    except OSError as exc:
        return "<unreadable: %s>" % exc


def git(*args):
    done = subprocess.run(["git", *args], capture_output=True, text=True)
    return done.stdout.strip() if done.returncode == 0 else ""


argv = sys.argv[1:]
with open(LOG, "a", encoding="utf-8") as fh:
    fh.write(json.dumps({{"argv": argv, "cwd": os.getcwd(),
                         "stdin": stdin_text(),
                         "intent": intent_text(argv)}}) + "\\n")
branch = git("rev-parse", "--abbrev-ref", "HEAD")
head = git("rev-parse", "HEAD")
fill = {{"branch": branch, "head": head, "short": head[:8]}}
if argv == ["--version"]:
    print("no-mistakes version v" + VERSION + " (5732d1e) 2026-10-31T05:16:02Z")
    sys.exit(0)
if argv[:2] == ["axi", "status"]:
    sys.stdout.write(STATUS.format(**fill))
    sys.exit(0)
if argv[:2] == ["axi", "run"]:
    sys.stdout.write(RUN.format(**fill))
    sys.exit(0)
if argv[:2] == ["axi", "sync"] and "--recover" in argv:
    sys.stdout.write(RECOVER.format(**fill))
    sys.exit(0)
print("error: the double scripts no answer for " + " ".join(argv))
sys.exit(1)
'''


def is_version_query(call):
    """Whether a recorded call only asked the double its version."""
    return call["argv"] == ["--version"]


def flag_values(argv, flag):
    """Every value `flag` is given in `argv`, written `--flag value` or
    `--flag=value`, in order."""
    values = []
    for i, arg in enumerate(argv):
        if arg == flag and i + 1 < len(argv):
            values.append(argv[i + 1])
        elif arg.startswith(flag + "="):
            values.append(arg.split("=", 1)[1])
    return values


def path_without_no_mistakes(extra=None):
    """The current PATH with every directory that holds a `no-mistakes`
    removed (so the real one can never run), `extra` put first when given."""
    kept = [d for d in os.environ.get("PATH", "").split(os.pathsep)
            if d and not os.path.exists(os.path.join(d, NO_MISTAKES))]
    return os.pathsep.join(([extra] if extra else []) + kept)


def board_answers(history_releases=None):
    """The scripted board's answers for a gate's release reads: the history
    (this release's row and the previous one's), the closed plans and the
    queue, each carrying the same titles."""
    if history_releases is None:
        history_releases = [
            {"labels": [RELEASE], "state": "in progress", "crCount": 2, "pendingCount": 0,
             "waves": [{"wave": "31", "crs": ["CR-GATE-1"], "pendingCount": 0},
                       {"wave": "32", "crs": ["CR-GATE-2"], "pendingCount": 0}]},
            {"labels": [PREVIOUS_TAG], "state": "shipped", "shippedAt": 1793000000,
             "tag": PREVIOUS_TAG, "crCount": 1, "pendingCount": 0,
             "waves": [{"wave": "30", "crs": [PREVIOUS_CR[0]], "pendingCount": 0}]},
        ]
    plans = [{"id": 900 + i, "cr": cr, "title": title, "merge": f"{i:040d}",
              "closedAt": 1797000000 + i, "status": "closed"}
             for i, (cr, title) in enumerate(
                 [*RELEASE_CRS.items(), PREVIOUS_CR], start=1)]
    entries = [{"cr": cr, "title": title, "release": RELEASE, "status": "done"}
               for cr, title in RELEASE_CRS.items()]
    entries.append({"cr": PREVIOUS_CR[0], "title": PREVIOUS_CR[1],
                    "release": PREVIOUS_TAG, "status": "done"})
    return {
        ("GET", HISTORY_PATH): (200, {"ok": True, "releases": history_releases}),
        ("GET", PLANS_PATH): (200, {"ok": True, "plans": plans}),
        ("GET", QUEUE_PATH): (200, {"ok": True, "entries": entries}),
    }


class ReleaseGateCase(ReleaseStartCase):
    """A scratch git-flow project as the project directory: its origin and its
    `no-mistakes` remote are bare repositories beside it; `release/0.3.0` is
    checked out and pushed; the production branch carries `0.2.0` at its tip.
    The double is on `PATH` and the real `no-mistakes` is not. Every client is
    driven in process through its real `main()`.

    Class attributes shape the project before it is built:"""

    #: The production branch's name; set `gitflow.branch.master` when not `master`.
    production = "master"
    #: `gitflow.prefix.release`, or None to leave it unset (`release/`).
    release_prefix = None
    #: The tags on the production branch: `OLDER_TAG` on its first commit and
    #: `PREVIOUS_TAG` on its tip. False builds a project with no tag at all.
    tagged = True
    #: Push one more commit to origin's production branch after its tag.
    advance_origin_base = False
    #: Add the `no-mistakes` remote, as `no-mistakes init` does.
    nm_remote = True
    #: The branch checked out when the gate is driven; None is the release branch.
    checkout = None
    #: The version the double answers.
    double_version = NEEDED_VERSION
    #: Put the double on PATH.
    double_on_path = True
    #: A `[gate] skip` list to declare in the project's crucible.toml, or None.
    gate_skip: tuple[str, ...] | None = None

    def prepare_project(self):
        scratch = os.path.realpath(tempfile.mkdtemp(prefix="release-gate-remotes-"))
        self.addCleanup(shutil.rmtree, scratch, True)
        self.scratch = scratch
        empty_config = os.path.join(scratch, "empty.gitconfig")
        Path(empty_config).write_text("", encoding="utf-8")
        env = mock.patch.dict(os.environ, {
            "GIT_CONFIG_GLOBAL": empty_config,
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_AUTHOR_NAME": "release-gate-fixture",
            "GIT_AUTHOR_EMAIL": "release-gate-fixture@example.invalid",
            "GIT_COMMITTER_NAME": "release-gate-fixture",
            "GIT_COMMITTER_EMAIL": "release-gate-fixture@example.invalid",
        })
        env.start()
        self.addCleanup(env.stop)
        for name in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"):
            os.environ.pop(name, None)

        self.origin = os.path.join(scratch, "origin.git")
        self.gate_remote = os.path.join(scratch, "gate.git")
        self.run_git(scratch, "init", "-q", "--bare", "-b", self.production, self.origin)
        self.run_git(scratch, "init", "-q", "--bare", "-b", self.production, self.gate_remote)

        self.git("init", "-q", "-b", self.production)
        exclude = Path(self.tmpdir, ".git", "info", "exclude")
        exclude.parent.mkdir(parents=True, exist_ok=True)
        exclude.write_text(".env\ncrucible.toml\n", encoding="utf-8")
        self.git("remote", "add", "origin", self.origin)
        if self.production != "master":
            self.git("config", "gitflow.branch.master", self.production)
        if self.release_prefix is not None:
            self.git("config", "gitflow.prefix.release", self.release_prefix)

        self.commit("greet.py", "def greet(name):\n    return f'Hello, {name}!'\n", "initial")
        if self.tagged:
            self.git("tag", OLDER_TAG)
        self.commit("CHANGELOG.md", CHANGELOG.replace(f"## [{RELEASE}]", "## [old]"),
                    "the previous release")
        if self.tagged:
            self.git("tag", PREVIOUS_TAG)
        self.git("push", "-q", "origin", self.production, "--tags")
        self.git("checkout", "-q", "-b", "develop")
        self.git("push", "-q", "origin", "develop")

        if self.advance_origin_base:
            self.git("checkout", "-q", self.production)
            self.commit("HOTFIX.md", "a commit after the tag\n", "a commit past the tag")
            self.git("push", "-q", "origin", self.production)
            self.git("reset", "-q", "--hard", PREVIOUS_TAG if self.tagged else "HEAD~1")
            self.git("checkout", "-q", "develop")

        self.release_branch = (self.release_prefix or "release/") + RELEASE
        self.git("checkout", "-q", "-b", self.release_branch)
        self.commit("greet.py", "def hello(name):\n    return f'Hello, {name}!'\n",
                    "rename greet to hello")
        self.commit("CHANGELOG.md", CHANGELOG, "the release's changelog section")
        self.git("push", "-q", "origin", self.release_branch)
        if self.nm_remote:
            self.git("remote", "add", NO_MISTAKES, self.gate_remote)
        self.git("fetch", "-q", "origin")
        if self.checkout is not None:
            self.git("checkout", "-q", self.checkout)

        self.log_path = os.path.join(scratch, "no-mistakes-calls.jsonl")
        bin_dir = os.path.join(scratch, "bin")
        os.mkdir(bin_dir)
        double = Path(bin_dir, NO_MISTAKES)
        double.write_text(_DOUBLE.format(
            python=sys.executable, log=self.log_path, version=self.double_version,
            status=_STATUS_NO_RUNS, run=_RUN_PASSED, recover=_RECOVER_RETURNED),
            encoding="utf-8")
        double.chmod(double.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        path = path_without_no_mistakes(bin_dir if self.double_on_path else None)
        path_patch = mock.patch.dict(os.environ, {"PATH": path})
        path_patch.start()
        self.addCleanup(path_patch.stop)

    def setUp(self):
        super().setUp()
        if self.gate_skip is not None:
            listed = ", ".join(json.dumps(step) for step in self.gate_skip)
            with open(os.path.join(self.tmpdir, "crucible.toml"), "a", encoding="utf-8") as fh:
                fh.write(f"\n[gate]\nskip = [{listed}]\n")

    @staticmethod
    def run_git(cwd, *args):
        """Run git; a fixture that cannot build its repository is a fixture
        bug, so a failure raises."""
        return subprocess.run(
            ["git", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false",
             "-c", "tag.gpgsign=false", *args],
            cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()

    def git(self, *args):
        return self.run_git(self.tmpdir, *args)

    def commit(self, name, text, message):
        Path(self.tmpdir, name).write_text(text, encoding="utf-8")
        self.git("add", name)
        self.git("commit", "-q", "-m", message)

    def origin_refs(self):
        return self.run_git(self.scratch, "ls-remote", self.origin)

    def calls(self):
        """Every call the double recorded, in order."""
        if not os.path.exists(self.log_path):
            return []
        with open(self.log_path, encoding="utf-8") as fh:
            return [json.loads(line) for line in fh if line.strip()]

    def pipeline_calls(self):
        """The recorded calls other than `--version`."""
        return [c for c in self.calls() if not is_version_query(c)]

    def run_calls(self):
        return [c for c in self.calls() if c["argv"][:2] == ["axi", "run"]]

    def drive(self, client, board, *argv):
        if os.path.exists(self.log_path):
            os.remove(self.log_path)
        module = _load_module_by_path(
            self.clients[client], f"release_gate_under_test_{client.replace('-', '_')}")
        with mock.patch("urllib.request.urlopen", board):
            code, out, err = _run_main(module, [
                VERB, "--release", RELEASE, *argv,
                "--agent", AGENT, "--project-dir", self.tmpdir])
        decoded = self.toon.decode(out) if out.strip() else {}
        self.assertIn("axi", decoded,
                      f"[{client}] stdout must be a TOON-AXI envelope; "
                      f"stdout={out!r} stderr={err!r}")
        return code, decoded["axi"], err

    @staticmethod
    def said(axi):
        """The envelope's error and help as one text, to look a name up in."""
        return " ".join([str(axi.get("error") or "")]
                        + [str(line) for line in axi.get("help") or []])
