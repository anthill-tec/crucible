# SKiDL ERC stderr captures

What a SKiDL 3.0.0 script (`board.py`, KiCad 8 tool, Python 3.13) writes to stderr when it builds its netlist and
runs `ERC()`. SKiDL could not be run where these were made, so each file is **written from SKiDL 3.0.0's source**
(the package as published, `skidl/logger.py`, `skidl/erc.py`, `skidl/pin.py`, `skidl/mixins.py`,
`skidl/tools/kicad8/lib.py`, `skidl/part.py`), not recorded from a run. The paths, part names, pin numbers and net
names are illustrative; the line shapes are SKiDL's.

## The line shapes, and where each comes from

| Line | Source |
|---|---|
| `ERC ERROR: <text>`, `ERC WARNING: <text>`, `ERC INFO: <text>` | `logger.py` `_create_logger("ERC_Logger", "ERC ", ".erc")`: formatter `"ERC " + "%(levelname)s: %(message)s"`, trace depth 0 (no `@ [...]` suffix) |
| `ERC INFO: <N> warnings found while running ERC.` then `ERC INFO: <N> errors found while running ERC.` and a blank line | `logger.py` `report_summary("running ERC")`, called by `Circuit.ERC` (`circuit.py`); the errors line ends in `\n`, hence the blank line |
| `ERC INFO: No errors or warnings found while running ERC.` and a blank line | `report_summary` when every counter is 0 |
| `Pin conflict on net <net>, <pin> <==> <pin> (<A> connected to <B>)` | `pin.py` `chk_conflict`; `<pin>` is `erc_desc()`: `<FUNC> pin <num>/<name> of <part>/<ref>` |
| `Unconnected pin: …`, `Incorrectly connected pin: … should not be connected to a net (<net>).` | `erc.py` `dflt_part_erc` |
| `Only one pin (…) attached to net …`, `No drivers for net …`, `Insufficient drive current on net … for pin ….` | `erc.py` `dflt_net_erc` |
| `INFO: <N> warnings found while generating netlist.` / `INFO: <N> errors found while generating netlist.` / `INFO: No errors or warnings found while generating netlist.` | `report_summary("generating netlist")` on the runtime logger (`"%(levelname)s: %(message)s"`, no prefix) |
| `WARNING: <text> @ [<file>:<line>=><file>:<line>]` | the runtime logger, trace depth 2 (`get_trace`) |
| `WARNING: KICAD8_SYMBOL_DIR environment variable is missing, …` | `tools/kicad8/lib.py` `default_lib_paths` |
| `WARNING: Could not load KiCad schematic library "…", falling back to backup library.` | `part.py` |
| `ERROR: No pins found using <part>:<ref>[<ids>] @ [...]` | `mixins.py` `get_pins` (a runtime `ERROR:` line, not an ERC one) |

Illustrative, not from SKiDL's source: the `SyntaxWarning` and its quoted source line (CPython's own warning for an
invalid escape sequence in the script), and the traceback (CPython's; a bad pin name makes `part["…"]` return
`None`, and `None += net` raises the `TypeError`).

## The files

| File | What it shows |
|---|---|
| `erc-1-error-17-warnings.txt` | a `SyntaxWarning`, the symbol-dir `WARNING`, a netlist `WARNING`, the netlist `INFO:` summary, then 1 `ERC ERROR` (`Pin conflict on net SHARED …`), 17 `ERC WARNING` lines and the two `ERC INFO:` summary lines |
| `erc-0-errors-3-warnings.txt` | the symbol-dir `WARNING`, the netlist summary, 3 `ERC WARNING` lines, `ERC INFO: 3 warnings …` and `ERC INFO: 0 errors …` |
| `erc-clean.txt` | the netlist's and ERC's `No errors or warnings found` lines only |
| `crash-bad-pin-name.txt` | the symbol-dir `WARNING`, the runtime `ERROR: No pins found …`, then a traceback ending `TypeError: …` (the script exits 1 before ERC runs) |
| `no-erc-summary.txt` | the symbol-dir `WARNING` and the netlist summary only: a script that never called `ERC()` |
