# Perfboard Studio fixture board

`led_board.perf` is a small board made once with the real Perfboard Studio 0.23.0 MCP
server (`perfboard-studio-mcp`, installed as a uv tool, `mcp` SDK 1.30.0), headless. The
real-server capture test opens a scratch copy of it; nothing writes to it.

## The board

A 12x8 FR4 pad-per-hole board named `led-board`:

| Ref | Part | Footprint | Height |
|-----|------|-----------|--------|
| J1  | power in, 2-pin header (`+`, `-`) | `hdr-1x2` | 8.5 mm |
| R1  | 330 ohm resistor | `r-axial-4` | 2.5 mm |
| D1  | 5 mm LED (`A`, `K`) | `led-5mm` | 8.6 mm |

Three nets — `VCC` (J1.1, R1.1, power), `LED_A` (R1.2, D1.1, signal) and `GND`
(D1.2, J1.2, ground) — each routed by `autoroute` with one bare wire.

The real server answers it, right after `open_document`:

- `run_lvs`: `matches_schematic: true`, 3 of 3 nets matched, no opens, no shorts, no issues;
- `run_drc`: no errors, no warnings, no violations;
- `run_erc`: no errors, no warnings, no findings;
- `check_heights`: tallest D1 at 8.6 mm, then J1 at 8.5 mm and R1 at 2.5 mm. Under an
  8 mm height limit, D1 and J1 are over it.

## How it was made

`led_board.recipe.json` lists the MCP tool calls, in order. `make_led_board.py` sends
them to the real server:

```sh
python3 tests/fixtures/perfboard/make_led_board.py \
    ~/.local/share/uv/tools/perfboard-studio/bin/perfboard-studio-mcp /tmp/led-board
```

It starts the server over stdio in the out dir, with `QT_QPA_PLATFORM=offscreen` and no
`DISPLAY` or `WAYLAND_DISPLAY`. It runs the `initialize` handshake and sends each call in
the recipe:

1. `new_document`
2. `add_part` ×3
3. `create_net` ×3
4. `place_parts`
5. `optimize_placement`
6. `autoroute`
7. `save_document` (this writes `led_board.perf` into the out dir)

It then prints the four checks' answers.

A re-made board has different bytes: `meta.created` and `meta.modified` are the time it
was saved, and `optimize_placement` may place the parts differently. If you re-make it,
check the answers above again before committing it.
