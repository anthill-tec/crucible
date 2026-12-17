"""Plain helpers for the suites that record a shipped CR's lost landing from
its merge commit through a client:

    milestone --type cr-merged --cr <id> --label <id> --commit <sha> --agent <id>

The client resolves `<sha>` in the project's own git repository and posts the
`cr-merged` milestone with the FULL sha as `commit` and the merge commit's
committer date (`git log -1 --format=%ct <sha>`, epoch seconds) as
`mergedAt`. A commit git cannot resolve is refused before anything is posted.

Holds the scratch git-flow repository builder, the scrubbed git environment a
drive runs under, and the in-process drive of a client's real `main()`. Not a
test module: it holds no `TestCase`.
"""

import os
import subprocess
import tempfile
from pathlib import Path
from unittest import mock

from tests.client import TEST_INSTALL_CLIENTS
from tests.client.plan_file_names_the_release_it_plans_helpers import (
    ENV_KEYS,
    _load_module_by_path,
    _run_main,
)

VERB = "milestone"
MERGED_TYPE = "cr-merged"
MILESTONES_PATH = "/api/v2/milestones"

#: A synthetic CR id: the contract under test is id-independent.
SHIPPED_CR = "LOST-LANDING-1"
AGENT = "lost-landing-recorder"

#: The feature branch's own commit, then the merge commit: author and
#: committer dates differ on the merge so a client reading the AUTHOR date
#: (`%at`) instead of the committer date (`%ct`) sends the wrong one. The
#: develop commit made after the merge moves HEAD away from it, so a client
#: dating HEAD instead of the named commit sends the wrong one too.
FEATURE_AT = 1779000000
MERGE_AUTHORED_AT = 1780000000
MERGE_COMMITTED_AT = 1781000000
AFTER_MERGE_AT = 1782000000

#: Well-formed, and in no repository a test builds.
UNKNOWN_COMMIT = "0badc0ffee0badc0ffee0badc0ffee0badc0ffee"

#: How many hex digits of the merge sha the caller gives: an abbreviation, so
#: the full sha on the wire can only have come from git.
ABBREVIATED = 10


def clients():
    """Every client in the test install, by its script name."""
    scripts = sorted(p for p in TEST_INSTALL_CLIENTS.glob("*-crucible.py"))
    return {p.name[: -len("-crucible.py")]: p for p in scripts}


def git_environment(scratch_dir):
    """The environment every git call in a test runs under, the fixture's and
    the client's alike: no global or system configuration (a user's
    `log.showSignature` or hooks would change what git prints), a fixed
    identity, and none of the variables that point git at another
    repository. Answers (patch, empty config path); the caller starts and
    stops the patch."""
    empty_config = os.path.join(scratch_dir, "empty.gitconfig")
    Path(empty_config).write_text("", encoding="utf-8")
    values = {
        "GIT_CONFIG_GLOBAL": empty_config,
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_AUTHOR_NAME": "lost-landing-fixture",
        "GIT_AUTHOR_EMAIL": "lost-landing-fixture@example.invalid",
        "GIT_COMMITTER_NAME": "lost-landing-fixture",
        "GIT_COMMITTER_EMAIL": "lost-landing-fixture@example.invalid",
    }
    return mock.patch.dict(os.environ, values)


def _git(project_dir, *args, authored_at=None, committed_at=None):
    """Run git in the scratch project; a fixture that cannot build its
    repository is a fixture bug, so a failure raises."""
    env = {k: v for k, v in os.environ.items()
           if k not in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE")}
    if authored_at is not None:
        env["GIT_AUTHOR_DATE"] = f"@{authored_at} +0000"
    if committed_at is not None:
        env["GIT_COMMITTER_DATE"] = f"@{committed_at} +0000"
    return subprocess.run(
        ["git", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", *args],
        cwd=project_dir, env=env, check=True, capture_output=True, text=True,
    ).stdout.strip()


class MergeRepository:
    """A scratch git-flow repository in `project_dir`: a baseline on
    `develop`, a feature branch with one commit, its `--no-ff` merge into
    `develop`, and one later commit on `develop`. `merge` is the merge
    commit's full sha, `head` the later commit's."""

    def __init__(self, project_dir):
        self.project_dir = project_dir
        _git(project_dir, "init", "-q", "-b", "develop")
        Path(project_dir, "NOTES").write_text("baseline\n", encoding="utf-8")
        _git(project_dir, "add", "NOTES")
        _git(project_dir, "commit", "-q", "-m", "baseline",
             authored_at=FEATURE_AT - 1000, committed_at=FEATURE_AT - 1000)
        _git(project_dir, "checkout", "-q", "-b", "feature/lost-landing")
        Path(project_dir, "NOTES").write_text("baseline\nfeature\n", encoding="utf-8")
        _git(project_dir, "commit", "-q", "-am", "feature work",
             authored_at=FEATURE_AT, committed_at=FEATURE_AT)
        _git(project_dir, "checkout", "-q", "develop")
        _git(project_dir, "merge", "-q", "--no-ff", "feature/lost-landing",
             "-m", "Merge branch 'feature/lost-landing' into develop",
             authored_at=MERGE_AUTHORED_AT, committed_at=MERGE_COMMITTED_AT)
        self.merge = _git(project_dir, "rev-parse", "HEAD")
        Path(project_dir, "LATER").write_text("after the merge\n", encoding="utf-8")
        _git(project_dir, "add", "LATER")
        _git(project_dir, "commit", "-q", "-m", "after the merge",
             authored_at=AFTER_MERGE_AT, committed_at=AFTER_MERGE_AT)
        self.head = _git(project_dir, "rev-parse", "HEAD")

    @property
    def abbreviated_merge(self):
        return self.merge[:ABBREVIATED]

    def committer_date(self, sha):
        """The fixture's own reading of a commit's committer date: a premise
        check, so a fixture that did not date the merge as intended fails
        loudly instead of passing on a coincidence."""
        return int(_git(self.project_dir, "log", "-1", "--format=%ct", sha))


def scratch_project(prefix):
    """A fresh, resolved scratch directory holding a `project` subdirectory;
    answers (scratch root, project dir). The caller removes the root."""
    root = os.path.realpath(tempfile.mkdtemp(prefix=prefix))
    project_dir = os.path.join(root, "project")
    os.makedirs(project_dir)
    return root, project_dir


def clear_fleet_context():
    """Pop the env keys the fleet's `context` block reads, so an ambient
    orchestrator session cannot colour a payload; answers the saved values
    for `restore_fleet_context`."""
    saved = {k: os.environ.get(k) for k in ENV_KEYS}
    for k in ENV_KEYS:
        os.environ.pop(k, None)
    return saved


def restore_fleet_context(saved):
    for k, v in saved.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v


def drive_milestone(client_path, client, project_dir, toon, *argv, urlopen=None):
    """Drive one client's real `main()` with `milestone <argv> --agent AGENT
    --project-dir <project_dir>`; answers (exit code, decoded axi envelope,
    stderr). `urlopen`, when given, stands in for the board's transport."""
    return drive_verb(client_path, client, project_dir, toon, VERB, *argv,
                      urlopen=urlopen)


def drive_verb(client_path, client, project_dir, toon, verb, *argv, urlopen=None,
               agent=True):
    """Drive one client's real `main()` with `<verb> <argv> --agent AGENT
    --project-dir <project_dir>` (no `--agent` for a read verb, `agent`
    false); answers (exit code, decoded axi envelope, stderr). `urlopen`,
    when given, stands in for the board's transport."""
    module = _load_module_by_path(
        client_path, f"lost_landing_under_test_{client.replace('-', '_')}")
    identity = ["--agent", AGENT] if agent else []
    full = [verb, *argv, *identity, "--project-dir", project_dir]
    if urlopen is None:
        code, out, err = _run_main(module, full)
    else:
        with mock.patch("urllib.request.urlopen", urlopen):
            code, out, err = _run_main(module, full)
    decoded = toon.decode(out)
    if "axi" not in decoded:
        raise AssertionError(f"[{client}] stdout must be a TOON-AXI envelope; "
                             f"stdout={out!r} stderr={err!r}")
    return code, decoded["axi"], err
