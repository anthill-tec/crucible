# reactor-live-project

A real maven reactor of three modules, for the tests that drive a scoped `pre-merge-gate` over a change and read
which modules' tests it ran.

- `a` depends on no module. `b` depends on `a`. `c` depends on no module, and none depends on it.
- Each module holds one surefire test (`*Test`) and one failsafe integration test (`*IT`).
- The root `pom.xml` is an aggregator. It holds no source and no test, and declares two profiles:
  - `unit` runs the surefire tests (`mvn clean test -Punit`);
  - `integration` runs the failsafe tests alone (`mvn clean verify -Pintegration`, surefire's tests skipped).
- `a/assets/table.txt` lies inside module `a`, and no compiled code reads it.
- This README lies in no module.

It is built only in a `/tmp` copy, offline (`.mvn/maven.config` holds `-o`), from the suite's own maven repository
(`.cache/test-suite/m2`). Every plugin and artifact the root `pom.xml` pins is one the surefire and failsafe live
fixtures pin too, so `scripts/provision-test-caches.sh` fills that repository with all of them.
