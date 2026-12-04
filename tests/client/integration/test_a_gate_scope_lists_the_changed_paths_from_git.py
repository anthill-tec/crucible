"""A gate's scope is measured from its base: the changed paths are those
between the merge base of `base` and `HEAD`, plus the uncommitted working
tree (staged and unstaged), plus untracked files git does not ignore.

    gate_scope_changed_paths(base, project_dir) -> list[str]

answers each changed path once, relative to the repository root and `/`
separated, and refuses an unknown `base` with the core's
`DeclarationRefused`, its message naming the ref.

Driven in-process through the shared core every client loads, against a
throwaway git repository built in a temporary dir by a real local `git` --
integration tier: a subprocess, but no board and no network. git runs with
no global or system configuration, no hooks and no signing.
"""

import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tests.client import load_client

BASE = "develop"


class GateScopeChangedPathsTest(unittest.TestCase):

    def setUp(self):
        self.axi = load_client("_crucible_axi.py")
        scratch = os.path.realpath(tempfile.mkdtemp(prefix="gate-scope-git-"))
        self.addCleanup(shutil.rmtree, scratch, True)
        self.repo = os.path.join(scratch, "repo")
        os.mkdir(self.repo)
        empty_config = os.path.join(scratch, "gitconfig")
        Path(empty_config).write_text("", encoding="utf-8")
        env = mock.patch.dict(os.environ, {
            "GIT_CONFIG_GLOBAL": empty_config,
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_AUTHOR_NAME": "gate-scope-fixture",
            "GIT_AUTHOR_EMAIL": "gate-scope-fixture@example.invalid",
            "GIT_COMMITTER_NAME": "gate-scope-fixture",
            "GIT_COMMITTER_EMAIL": "gate-scope-fixture@example.invalid",
        })
        env.start()
        self.addCleanup(env.stop)
        for name in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"):
            os.environ.pop(name, None)
        self.build_repository()

    def git(self, *args):
        """Run git in the fixture repository; a fixture that cannot build its
        repository is a fixture bug, so a failure raises."""
        return subprocess.run(
            ["git", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false",
             *args],
            cwd=self.repo, check=True, capture_output=True, text=True)

    def write(self, name, text):
        path = Path(self.repo, name)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")

    def commit(self, message):
        self.git("add", "-A")
        self.git("commit", "-q", "-m", message)

    def build_repository(self):
        """develop: kept.txt, edited.txt, removed.txt, worked.txt. The
        feature branch forks from it; develop then moves on (later.txt), so
        a diff against develop's tip would name later.txt and a diff from the
        merge base does not. On the feature branch: edited.txt changed,
        removed.txt deleted, src/added.py added and worked.txt changed in a
        commit and again in the working tree. Uncommitted: worked.txt and
        kept-unstaged.txt edited and not staged, staged.txt added to the
        index."""
        self.git("init", "-q", "-b", BASE)
        for name in ("kept.txt", "edited.txt", "removed.txt", "worked.txt",
                     "kept-unstaged.txt"):
            self.write(name, f"{name} on {BASE}\n")
        self.commit("the base")
        self.git("checkout", "-q", "-b", "feature")
        self.git("checkout", "-q", BASE)
        self.write("later.txt", "develop moved on\n")
        self.commit("develop moves on after the fork")
        self.git("checkout", "-q", "feature")
        self.write("edited.txt", "edited on the feature\n")
        os.remove(os.path.join(self.repo, "removed.txt"))
        self.write("src/added.py", "ADDED = True\n")
        self.write("worked.txt", "committed on the feature\n")
        self.commit("the feature")
        self.write("worked.txt", "and changed again, uncommitted\n")
        self.write("kept-unstaged.txt", "edited, not staged\n")
        self.write("staged.txt", "added to the index\n")
        self.git("add", "staged.txt")

    def changed(self, base=BASE):
        return self.axi.gate_scope_changed_paths(base, self.repo)

    def test_the_changed_paths_are_the_branch_and_the_working_tree(self):
        changed = self.changed()
        self.assertEqual(sorted(changed), [
            "edited.txt", "kept-unstaged.txt", "removed.txt", "src/added.py",
            "staged.txt", "worked.txt"])

    def test_each_changed_path_is_named_once(self):
        changed = self.changed()
        self.assertEqual(len(changed), len(set(changed)),
                         f"worked.txt changed in a commit and in the tree: {changed!r}")

    def test_a_change_made_on_the_base_after_the_fork_is_not_a_changed_path(self):
        self.assertNotIn("later.txt", self.changed())

    def test_an_unchanged_path_is_not_a_changed_path(self):
        self.assertNotIn("kept.txt", self.changed())

    def test_a_clean_branch_at_the_base_has_no_changed_path(self):
        self.git("reset", "-q", "--hard")
        self.git("checkout", "-q", BASE)
        self.assertEqual(self.changed(), [])

    def test_another_base_ref_measures_from_its_own_merge_base(self):
        self.git("tag", "feature-start", "HEAD")
        self.assertEqual(sorted(self.changed("feature-start")), [
            "kept-unstaged.txt", "staged.txt", "worked.txt"])

    def test_an_untracked_file_git_does_not_ignore_is_a_changed_path(self):
        self.write("untracked.txt", "never added\n")
        self.write("notes/new/draft.txt", "never added, in a new directory\n")
        self.assertEqual(sorted(self.changed()), [
            "edited.txt", "kept-unstaged.txt", "notes/new/draft.txt", "removed.txt",
            "src/added.py", "staged.txt", "untracked.txt", "worked.txt"])

    def test_an_untracked_file_matched_by_gitignore_is_not_a_changed_path(self):
        self.write(".gitignore", "build/\n*.log\n")
        self.git("add", ".gitignore")
        self.git("commit", "-q", "-m", "ignore build output", "--", ".gitignore")
        self.write("build/out.bin", "built\n")
        self.write("run.log", "a log\n")
        self.write("kept-untracked.txt", "not ignored\n")
        changed = self.changed()
        self.assertNotIn("build/out.bin", changed)
        self.assertNotIn("run.log", changed)
        self.assertNotIn("build/", changed)
        self.assertEqual(sorted(changed), [
            ".gitignore", "edited.txt", "kept-unstaged.txt", "kept-untracked.txt",
            "removed.txt", "src/added.py", "staged.txt", "worked.txt"])

    def test_an_unknown_base_ref_is_refused_naming_it(self):
        with self.assertRaises(self.axi.DeclarationRefused) as caught:
            self.changed("no-such-base-ref")
        self.assertIn("no-such-base-ref", str(caught.exception))


if __name__ == "__main__":
    unittest.main()
