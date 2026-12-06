"""The fleet's one client table: every closed list of clients is built from it.

The table is derived, when it is CALLED, from the production tuple
`crucible_axi.manifest.CLIENT_STACKS` and from the path the installer's
manifest (`manifest.build_manifest`) publishes for each stack under the
suite's test install. A new client stack therefore joins every list built
from here by construction.

- `fleet_clients()` -- `{stack: FleetClient}`, in `CLIENT_STACKS` order.
- `client_files()` -- `{stack: script}`, the same table.

Nothing here requires a client's script to exist, and nothing reads any
file's source text.
"""

from dataclasses import dataclass
from pathlib import Path

from crucible_axi import manifest
from tests.client import TEST_INSTALL_DIR

#: The stacks whose project-dir variable does not follow the
#: `$<STACK>_CRUCIBLE_PROJECT_DIR` shape, mapped to the variable they read.
_PROJECT_DIR_VARIABLE_OVERRIDES = {"python": "PY_CRUCIBLE_PROJECT_DIR"}


@dataclass(frozen=True)
class FleetClient:
    """One client of the fleet: its stack, its script in the test install,
    and the project-dir variable its project resolution reads."""

    stack: str
    script: Path
    project_dir_variable: str


def project_dir_variable(stack):
    """The `$<STACK>_CRUCIBLE_PROJECT_DIR` variable `stack`'s client reads
    (python's is `PY_CRUCIBLE_PROJECT_DIR`)."""
    return _PROJECT_DIR_VARIABLE_OVERRIDES.get(
        stack, f"{stack.upper()}_CRUCIBLE_PROJECT_DIR")


def fleet_clients():
    """`{stack: FleetClient}` for every stack in `manifest.CLIENT_STACKS`.
    Each script is the path the installer's manifest publishes for the stack
    under the test install."""
    stacks = tuple(manifest.CLIENT_STACKS)
    published = manifest.build_manifest(str(TEST_INSTALL_DIR))["clients"]
    return {
        stack: FleetClient(
            stack=stack,
            script=Path(published[stack]),
            project_dir_variable=project_dir_variable(stack),
        )
        for stack in stacks
    }


def client_files():
    """`{stack: script}` -- `fleet_clients()`'s scripts."""
    return {stack: client.script
            for stack, client in fleet_clients().items()}
