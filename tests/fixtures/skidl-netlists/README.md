# SKiDL netlists

KiCad netlists (the s-expression `export`) written by **SKiDL 3.0.0** with the KiCad 8 tool
(`set_default_tool(KICAD8)`), its standard symbols resolved from **KiCad 10's** symbol library through
`KICAD8_SYMBOL_DIR=/usr/share/kicad/symbols`. Each file is recorded from a real run and committed byte for byte:
never hand-written, never edited. The tests never run SKiDL; a stub interpreter
(`tests/client/skidl_erc_interpreter.py`) writes these files where a script would.

The circuit: a 1k resistor `R1` from `VCC` to `MID` and a red LED `D1` (KiCad's `Device:LED`, anode on `MID`,
cathode on `GND`). Every part carries `tag=`, so its `tstamps` are stable from run to run.

## The files

| File | How it was made | How it differs from `led_board.net` |
|---|---|---|
| `led_board.net` | the script below, first run (04:13) | — |
| `led_board-a-minute-later.net` | the same script, run again 65 s later (04:14) | only the header's `(date "…")` line |
| `led_board-comment-edit.net` | the script with one comment line added at its top, which moves every part's line | the `(date "…")` line and each part's `(field (name "SKiDL Line") "led_board.py:N")` (`D1` 7 → 8, `R1` 6 → 7) |
| `led_board-changed-circuit.net` | the script with `R1`'s value `1k` → `2k2` and a second resistor `R2` (470, connected to nothing) | the `(date "…")` line, `R1`'s value, and a third component `R2`; the nets are the same |
| `led_board-rewired.net` | the rewiring script below (04:57) | `R2` (470) in series between `R1` and the LED: `MID` is `R1.2`, `R2.1`, and a new net `LED_A` is `R2.2` and the LED's anode; the nets differ |

So the first three hold one circuit (the same components, values, footprints, library parts and nets) and differ
only in what SKiDL writes about the run; the fourth holds another circuit.

## The capture script

Run once, by hand, in a scratch venv holding SKiDL 3.0.0 (`$M/venv`); its output directory was then copied here:

```bash
#!/bin/bash
# Real SKiDL 3.0.0 netlist captures (orchestrator-run; the agents copy them verbatim).
set -e
M=/tmp/crucible-work/cr280-measure
O=/tmp/crucible-work/cr280-fixtures
rm -rf "$O"; mkdir -p "$O/work"
export KICAD8_SYMBOL_DIR=/usr/share/kicad/symbols
cd "$O/work"
base() { cat <<'EOF'
import sys
from skidl import Part, Net, generate_netlist, set_default_tool, KICAD8

set_default_tool(KICAD8)
vcc, gnd, mid = Net("VCC"), Net("GND"), Net("MID")
r1 = Part("Device", "R", value="1k", footprint="Resistor_THT:R_Axial_DIN0207_L6.3mm_D2.5mm_P7.62mm_Horizontal", tag="r1")
d1 = Part("Device", "LED", value="red", footprint="LED_THT:LED_D5.0mm", tag="d1")
vcc += r1[1]
mid += r1[2], d1["A"]
gnd += d1["K"]
EOF
}
base > led_board.py; echo 'generate_netlist(file_=sys.argv[1])' >> led_board.py
"$M/venv/bin/python" led_board.py "$O/led_board.net" > /dev/null 2>&1
date +%H:%M > "$O/run1.time"
sleep 65
"$M/venv/bin/python" led_board.py "$O/led_board-a-minute-later.net" > /dev/null 2>&1
date +%H:%M > "$O/run2.time"
# a comment-only edit that moves every part's line
{ echo '# a comment that moves every line below'; base; echo 'generate_netlist(file_=sys.argv[1])'; } > led_board.py
"$M/venv/bin/python" led_board.py "$O/led_board-comment-edit.net" > /dev/null 2>&1
# a changed circuit: R1 value and a second resistor in series
{ base | sed 's/value="1k"/value="2k2"/'; cat <<'EOF'
r2 = Part("Device", "R", value="470", footprint="Resistor_THT:R_Axial_DIN0207_L6.3mm_D2.5mm_P7.62mm_Horizontal", tag="r2")
gnd2 = Net("GND2")
EOF
echo 'generate_netlist(file_=sys.argv[1])'; } > led_board.py
"$M/venv/bin/python" led_board.py "$O/led_board-changed-circuit.net" > /dev/null 2>&1
rm -rf "$O/work"
ls -la "$O"; diff "$O/led_board.net" "$O/led_board-a-minute-later.net" || true
diff "$O/led_board.net" "$O/led_board-comment-edit.net" | head -20 || true
```

The script's last comment says "in series", but `R2` and `GND2` are never connected, so SKiDL writes `R2` as a
component on no net and leaves the empty `GND2` out of `nets`. So `led_board-changed-circuit.net` changes the
component set, never the nets.

## The rewired netlist

`led_board-rewired.net` is the one whose **nets** differ from `led_board.net`: `R2` really sits in series between
`R1` and the LED. It was captured by the orchestrator, by hand, the same way (SKiDL 3.0.0 in `$M/venv`, KiCad 8 tool,
`KICAD8_SYMBOL_DIR=/usr/share/kicad/symbols`), and copied here byte for byte. The script, run as
`python led_board.py <out>/led_board-rewired.net` in a scratch dir:

```python
import sys
from skidl import Part, Net, generate_netlist, set_default_tool, KICAD8

set_default_tool(KICAD8)
vcc, gnd, mid = Net("VCC"), Net("GND"), Net("MID")
r1 = Part("Device", "R", value="1k", footprint="Resistor_THT:R_Axial_DIN0207_L6.3mm_D2.5mm_P7.62mm_Horizontal", tag="r1")
d1 = Part("Device", "LED", value="red", footprint="LED_THT:LED_D5.0mm", tag="d1")
r2 = Part("Device", "R", value="470", footprint="Resistor_THT:R_Axial_DIN0207_L6.3mm_D2.5mm_P7.62mm_Horizontal", tag="r2")
led_a = Net("LED_A")
vcc += r1[1]
mid += r1[2], r2[1]
led_a += r2[2], d1["A"]
gnd += d1["K"]
generate_netlist(file_=sys.argv[1])
```

Imported by the real Perfboard Studio 0.23.0 into `tests/fixtures/perfboard/led_board_from_netlist.perf` (made from
`led_board.net`), it changes the document's nets from `GND` {D1.2}, `MID` {D1.1, R1.2}, `VCC` {R1.1} to `GND` {D1.2},
`LED_A` {D1.1, R2.2}, `MID` {R1.2, R2.1}, `VCC` {R1.1} (Perfboard Studio numbers the LED's pins its own way: anode 1,
cathode 2), and answers `missing_components: ["R2"]`.
