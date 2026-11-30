# kicad-cli DRC and ERC captures

Recorded with the real `kicad-cli` **10.0.8** (`kicad-cli version` prints `10.0.8`), on scratch copies of the KiCad
templates shipped under `/usr/share/kicad/template/` (`Arduino_Mega` and `EuroCard160mmX100mm`), copied whole into a
scratch directory and checked there. Every report is kicad-cli's own output, committed verbatim: none is hand-written
and none is edited.

## The files

| File | Command (run in the template copy's directory) | Exit | Counts |
|---|---|---|---|
| `arduino-mega-pcb-drc.json` | `kicad-cli pcb drc --format json --severity-error --exit-code-violations -o <f> Arduino_Mega.kicad_pcb` | 5 | 0 `violations`, 8 `unconnected_items` (all `error`, type `unconnected_items`), 0 `schematic_parity` |
| `arduino-mega-sch-erc.json` | `kicad-cli sch erc --format json --severity-error --exit-code-violations -o <f> Arduino_Mega.kicad_sch` | 5 | 1 sheet (`/`) holding 4 `violations` (all `error`, type `power_pin_not_driven`) |
| `arduino-mega-pcb-drc-severity-all.json` | `kicad-cli pcb drc --format json --severity-all -o <f> Arduino_Mega.kicad_pcb` | 0 | 8 `unconnected_items` (`error`), 9 `violations` (`warning`: 7 `lib_footprint_mismatch`, 2 `silk_edge_clearance`), 0 `schematic_parity`, **no `exclusion` item** |
| `eurocard-pcb-drc.json` | `kicad-cli pcb drc --format json --severity-error --exit-code-violations -o <f> EuroCard160mmX100mm.kicad_pcb` | 0 | empty `violations`, `unconnected_items` and `schematic_parity` |
| `eurocard-sch-erc.json` | `kicad-cli sch erc --format json --severity-error --exit-code-violations -o <f> EuroCard160mmX100mm.kicad_sch` | 0 | 1 sheet (`/`) with empty `violations` |
| `missing-pcb-exit-3.txt` | `kicad-cli pcb drc --format json --severity-error --exit-code-violations -o missing.json missing.kicad_pcb > <f> 2>&1` (no such file) | 3 | 12 wx `Debug:` lines and nothing else (no report is written) |

kicad-cli's console output for the four report runs (stdout and stderr) is not committed: it is the same 12 wx
`Debug:` lines, then `Found <n> violations`, `Found <n> unconnected items` (or the ERC equivalent) and
`Saved DRC Report to <f>`.

## Machine-specific values

- Each report's `date` is the capture machine's local time (`2026-11-30T09:18:…`).
- Each line of `missing-pcb-exit-3.txt` starts with the capture machine's wall-clock time and zone
  (`09:18:05 AM IST: Debug: …`).
- `source` is the checked file's basename (`Arduino_Mega.kicad_pcb`), never an absolute path. No report holds an
  absolute path.

## No exclusion item

The `Arduino_Mega` template's `.kicad_pro` declares no DRC or ERC exclusion (`drc_exclusions: []`,
`erc_exclusions: []`), so its `--severity-all` report holds warnings but no item of severity `exclusion`. A test that
needs an `exclusion` item derives one in memory from `arduino-mega-pcb-drc-severity-all.json` (one item's `severity`
set to `exclusion`); the committed file is left as kicad-cli wrote it.
