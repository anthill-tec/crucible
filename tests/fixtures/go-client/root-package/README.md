# root-package

A go module whose root is itself a package, for the scoped-gate tests: `rootgraph` (the root directory) is imported by
`user`, and `alone` stands alone. Each package holds one untagged test and one test the `integration` build tag adds.
This file lies in the root package's own directory.
