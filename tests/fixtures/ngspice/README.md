# ngspice batch-mode captures

Recorded with the real **ngspice-47** (`ngspice --version` prints `** ngspice-47 : Circuit level simulation program`),
captured on 2026-12-02 by the orchestrator. Each deck was run in the decks' own directory, in an empty environment
with a scratch `HOME` (so no user `~/.spiceinit` was read):

    env -i PATH=… HOME=<scratch dir> ngspice -b <deck>

stdout, stderr and the exit code were each written to their own file. The capture script was
`test-reports/work/cr249-captures/cr249-capture.sh`. Every file here is a verbatim copy of what it captured: none is
hand-written and none is edited, the trailing spaces included.

The tests never run a real ngspice. They put a stub `ngspice` (`tests/client/ngspice_stub.py`) first on the eda
client's `PATH`. The stub replays one capture per call: it picks the capture by the deck file name it is given, writes
the recorded stdout and stderr, and exits with the recorded code.

## The files

`decks/<name>.cir` is the deck. `out/<name>.stdout`, `out/<name>.stderr` and `out/<name>.exit` are what
`ngspice -b <name>.cir` wrote and the code it exited with. `out/version.*` is `ngspice --version`.

| Capture | Deck | Exit | What it shows |
|---|---|---|---|
| C1 | `rc.cir` (`.meas tran vmax MAX v(out)`) | 0 | stdout: `vmax                =  4.96629e+00 at=  5.00000e-03`, under a `Measurements for Transient Analysis` header. The name is padded to 20 columns, the value is in exponent form with a 6-digit mantissa, and a tail follows. stderr is empty. |
| C2 | `broken.cir` (a title and `.end` only) | 1 | stdout holds only the banner and `Circuit:`. stderr is three lines: `Error: incomplete or empty netlist` / `or no ".plot", ".print", or ".fourier" lines in batch mode;` / `no simulations run!` |
| C3 | `failed-meas.cir` (`.meas tran tcross WHEN v(out)=10`, never reached, then `vmax`) | 0 | `tcross` is absent from stdout and `vmax` is printed. stderr: `Error: measure  tcross  when(WHEN) : out of interval` (two spaces after `measure`), then ` .meas tran tcross when v(out)=10 failed!` (indented one space). |
| C4 | `trig-targ.cir` (`TRIG … TARG …`) | 0 | `trise               =  2.19721e-03 targ=  2.30307e-03 trig=  1.05862e-04` |
| C5 | `mixed-case.cir` (`.meas tran VMax MAX v(out)`) | 0 | the name is printed lowercased: `vmax                =  4.96629e+00 at=  5.00000e-03` |
| C6 | `find-avg.cir` (`FIND … AT=2m` and `AVG … FROM=1m TO=4m`) | 0 | `vat2m               =  4.32299e+00` (FIND…AT has no tail), then `vavg                =  4.41855e+00 from=  1.00000e-03 to=  4.00530e-03` |
| C7 | `control.cir` (a `.control` block with `meas` and `print vmax`) | 0 | no `Measurements for` header; the measurement line `vmax                =  4.96629e+00 at=  5.00000e-03`, then the `print` line `vmax = 4.966295e+00`, at a different precision |
| C8 | `ngspice --version` (`out/version.*`) | 0 | `** ngspice-47 : Circuit level simulation program` |

Every batch deck's stdout except C7's ends with memory statistics, among them `Stack = 0 bytes.`: a label, `=` and a
bare integer.

## Machine-specific values

The timing lines (`Total analysis time`, `Total elapsed time`) and the memory lines (`Total DRAM available`, the
program and page sizes) are the capture machine's. The measured values are not: a capture under the real `HOME`
printed every measurement identically.
