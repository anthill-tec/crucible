# reactor-live-extra-modules

Two modules that the scoped-gate tests add to a `/tmp` copy of `reactor-live-project` when a drive needs a deeper
reactor. The test lists both in the copy's root `<modules>`.

- `x` depends on no module.
- `d` depends on `b` and on `x`.
- Each holds one surefire test (`*Test`) and one failsafe integration test (`*IT`).

They use only the artifacts the reactor already pins, so they build offline from the suite's own maven repository.
