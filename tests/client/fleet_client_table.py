"""The fleet's one client table: every closed list of clients is built from it.

The table is derived, when it is CALLED, from the production tuple
`crucible_axi.manifest.CLIENT_STACKS` and from the path the installer's
manifest (`manifest.build_manifest`) publishes for each stack under the
suite's test install. A new client stack therefore joins every list built
from here by construction, and a list that leaves a client out does so only
through `exempt`, which carries the reason.

- `fleet_clients(*, exempt=None)` -- `{stack: FleetClient}`, in
  `CLIENT_STACKS` order, minus the exempted stacks.
- `client_files(*, exempt=None)` -- `{stack: script}`, the same table.

`exempt` maps a stack to the reason it is left out. A blank reason, or a
stack that `CLIENT_STACKS` does not carry, raises `ValueError` naming it.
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


def _checked_exemptions(exempt, stacks):
    """`exempt` as a dict, refusing a stack outside `stacks` or a blank
    reason with a `ValueError` naming the stack."""
    exempt = dict(exempt or {})
    for stack, reason in exempt.items():
        if stack not in stacks:
            raise ValueError(
                f"cannot exempt {stack!r}: it is not a client stack "
                f"(manifest.CLIENT_STACKS is {stacks!r})")
        if not isinstance(reason, str) or not reason.strip():
            raise ValueError(
                f"the exemption of {stack!r} must state its reason; "
                f"got {reason!r}")
    return exempt


def fleet_clients(*, exempt=None):
    """`{stack: FleetClient}` for every stack in `manifest.CLIENT_STACKS`,
    minus the stacks `exempt` names (stack -> reason). Each script is the
    path the installer's manifest publishes for the stack under the test
    install."""
    stacks = tuple(manifest.CLIENT_STACKS)
    exempted = _checked_exemptions(exempt, stacks)
    published = manifest.build_manifest(str(TEST_INSTALL_DIR))["clients"]
    return {
        stack: FleetClient(
            stack=stack,
            script=Path(published[stack]),
            project_dir_variable=project_dir_variable(stack),
        )
        for stack in stacks
        if stack not in exempted
    }


def client_files(*, exempt=None):
    """`{stack: script}` -- `fleet_clients(exempt=exempt)`'s scripts."""
    return {stack: client.script
            for stack, client in fleet_clients(exempt=exempt).items()}
