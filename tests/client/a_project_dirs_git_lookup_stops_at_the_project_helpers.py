"""Hold a client's git-repository lookup to a test's own project directory.

`cr-close` asks git to resolve a hex commit only when its project directory,
or a directory above it, holds a `.git` (`_within_git_repository`,
clients/_crucible_axi.py). A unit test's project directory sits under the
system's temporary directory, and what stands above it is not the test's:
another program may create an empty `/tmp/.git` for a moment, and the lookup
then finds it and the client spawns `git rev-parse`.

`git_lookup_held_to` holds the lookup to the project directory, as
`GIT_CEILING_DIRECTORIES` holds git's own discovery: a `.git` in the project
directory, or in a directory inside it, is found as before, and no directory
above the project directory is looked at.

Holds no `TestCase` and no test.
"""

import contextlib
import os
from unittest import mock


@contextlib.contextmanager
def git_lookup_held_to(client_module, project_dir):
    """While open, `client_module`'s shared `_crucible_axi` copy (its
    `_axi()`) looks for a `.git` from a path up to `project_dir` and no
    further."""
    ceiling = os.path.realpath(project_dir)

    def within_git_repository(path):
        here = os.path.realpath(path)
        while True:
            if os.path.exists(os.path.join(here, ".git")):
                return True
            parent = os.path.dirname(here)
            if here == ceiling or parent == here:
                return False
            here = parent

    with mock.patch.object(client_module._axi(), "_within_git_repository",
                           within_git_repository):
        yield
