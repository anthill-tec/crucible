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

## The captured results

`led_board-results/` holds the five result files the capture wrote for this board
(`open_document.json`, `run_lvs.json`, `run_drc.json`, `run_erc.json` and
`check_heights.json`), each carrying the board's `document_sha256`. They are in result
format **`crucible-perfboard-result/2`**: every file records `netlist` and
`netlist_digest`, both `null`, because this board's nets were drawn by hand and it was
captured without `--netlist` (so there is no sixth file, `netlist_import.json`). They were
re-captured on **2026-11-30** (`captured_at` `2026-11-30T23:40:33Z`), replacing the
format `/1` capture of 2026-11-29, with the capture command against the same real 0.23.0
server, under a **21.6 mm height limit**, with the board laid out as
`layout/led_board.perf` in a scratch project dir; the files were copied back verbatim:

```sh
cd <scratch project>   # holding layout/led_board.perf, a copy of led_board.perf
env -u DISPLAY -u WAYLAND_DISPLAY QT_QPA_PLATFORM=offscreen \
    PATH=~/.local/share/uv/tools/perfboard-studio/bin:/usr/bin:/bin \
    PYTHONPATH=<checkout>/packages/crucible-gate/src \
    python -m crucible_gate.perfboard capture layout/led_board.perf \
    layout/led_board-results --height-limit-mm 21.6 --agent led-board-fixture
```

so every file names `layout/led_board.perf` as its document. The server answered:

- `run_lvs`: `matches_schematic: true`, 3 of 3 nets matched, no opens, no shorts, no issues;
- `run_drc` and `run_erc`: no errors, no warnings;
- `check_heights`: `height_limit_mm: 21.6`, tallest D1 at 8.6 mm, nothing over the limit,
  no unknown footprint.

An entry over this board passes every check when it declares `height_limit_mm = 21.6`, or
no limit at all. Tests never edit these files: a fault case edits a copy in a temp dir.
If `led_board.perf` is ever re-made, re-capture these too, or every check reads them as
stale.

## The board made from a netlist

`led_board_from_netlist.perf` is a board whose nets came from the real `import_netlist` of
`tests/fixtures/skidl-netlists/led_board.net` (a 1k resistor `R1` and a red LED `D1`). The
file is the server's own output, saved by its `save_document` and copied here byte for
byte; nobody edited it.

It was made once with the real Perfboard Studio **0.23.0** MCP server
(`perfboard-studio-mcp` from the uv tool, `serverInfo` `{"name": "perfboard-studio",
"version": "0.23.0"}`), headless (`QT_QPA_PLATFORM=offscreen`, no `DISPLAY` or
`WAYLAND_DISPLAY`). It ran over stdio in a scratch dir that held a copy of `led_board.net`.
After the `initialize` handshake and `notifications/initialized`, these calls were sent, in
this order:

1. `new_document` `{"name": "led-board-from-netlist"}`. This is the stock board, which the
   server answered as `30x20 FR4`.
2. `import_netlist` `{"path": "led_board.net", "place_missing": true}`. The server answered:
   - `ok: true`, 3 nets;
   - `D1` placed at C2 (rotation 90), `R1` placed at G2;
   - the note that `D1`'s pins are renumbered to the part's own (KiCad's pin 1, K, is its
     pin 2; pin 2, A, is its pin 1).
3. `get_nets` `{}`, answered `GND` {D1.2}, `MID` {D1.1, R1.2}, `VCC` {R1.1}.
4. `autoroute` `{}`, which wired `MID` with one conductor.
5. `run_lvs` `{}`: `matches_schematic: true`, 3 of 3 nets matched, no opens, no shorts, no
   issues.
6. `run_drc` `{}`: 0 errors and 2 warnings (`pin-not-connected` on `D1` pin 2 and `R1` pin 1:
   `GND` and `VCC` each reach one pin only).
7. `run_erc` `{}`: 0 errors and 2 warnings (`single-pin-net` on `GND` and `VCC`).
8. `check_heights` `{}`: tallest `D1` at 8.6 mm, then `R1` at 2.5 mm.
9. `save_document` `{"path": "led_board_from_netlist.perf"}`, which saved 1906 bytes.

The real server then answers, with the board opened:
- `import_netlist` of `led_board.net`: the same three nets, so a capture with
  `--netlist led_board.net` records a match.
- `import_netlist` of `led_board-changed-circuit.net`: the same three nets too. Only the
  components differ.
- `import_netlist` of `led_board-rewired.net`: changes the nets. `MID` becomes
  {R1.2, R2.1}, and a new `LED_A` is {D1.1, R2.2}.

None of these imports touches the file on disk. The real-server capture test opens a scratch
copy of it, and nothing writes to it.

## The captures of the board made from a netlist

`led_board_from_netlist-results/` and `led_board_from_netlist-results-not-reimported/` are
the two captures of `led_board_from_netlist.perf` with `--netlist`, in result format
**`crucible-perfboard-result/2`**: each holds the five result files and the sixth,
`netlist_import.json`. They were made on **2026-11-30** (`captured_at`
`2026-11-30T23:54:21Z` and `2026-11-30T23:54:22Z`) with the capture command against the
real Perfboard Studio **0.23.0** MCP server (`perfboard-studio-mcp` from the uv tool),
headless, with **no height limit**, in a scratch project dir holding byte-identical copies of
the board as `layout/led_board_from_netlist.perf` and of
`tests/fixtures/skidl-netlists/led_board.net` and `led_board-rewired.net` as
`layout/led_board.net` and `layout/led_board-rewired.net`. The board's sha256 was the same
before and after both captures (`7c2556d1…6eac`): neither import was saved. The files were
copied back verbatim (their sha256s match the scratch copies); nobody edited them.

```sh
cd <scratch project>   # holding layout/led_board_from_netlist.perf and the two netlists
env -u DISPLAY -u WAYLAND_DISPLAY QT_QPA_PLATFORM=offscreen \
    PATH=~/.local/share/uv/tools/perfboard-studio/bin:/usr/bin:/bin \
    PYTHONPATH=<checkout>/packages/crucible-gate/src \
    python -m crucible_gate.perfboard capture layout/led_board_from_netlist.perf \
    layout/led_board_from_netlist-results --netlist layout/led_board.net \
    --agent led-board-fixture
env -u DISPLAY -u WAYLAND_DISPLAY QT_QPA_PLATFORM=offscreen \
    PATH=~/.local/share/uv/tools/perfboard-studio/bin:/usr/bin:/bin \
    PYTHONPATH=<checkout>/packages/crucible-gate/src \
    python -m crucible_gate.perfboard capture layout/led_board_from_netlist.perf \
    layout/led_board_from_netlist-results-not-reimported \
    --netlist layout/led_board-rewired.net --agent led-board-fixture
```

Both exited 0. Every file names `layout/led_board_from_netlist.perf` as its document, and the
netlist it was captured with as `netlist`, with that netlist's canonical digest as
`netlist_digest`. The server answered both alike for the five tools:

- `run_lvs`: `matches_schematic: true`, 3 of 3 nets matched, no opens, no shorts, no issues;
- `run_drc`: 0 errors and 2 warnings (`pin-not-connected` on `D1` pin 2 and `R1` pin 1);
- `run_erc`: 0 errors;
- `check_heights`: `height_limit_mm: null`, tallest `D1` at 8.6 mm, nothing over a limit,
  no unknown footprint.

Their `netlist_import.json` differ:

- **`led_board_from_netlist-results/`** (`--netlist layout/led_board.net`, the netlist the
  board was imported from): `netlist_digest` `b6ab7be8…d31e`, `{"matches": true, "missing":
  [], "extra": [], "changed": []}`.
- **`led_board_from_netlist-results-not-reimported/`** (`--netlist
  layout/led_board-rewired.net`, the circuit changed without a re-import):
  `netlist_digest` `3ad3c8dc…2d1e`, `{"matches": false, "missing": ["LED_A"], "extra": [],
  "changed": ["MID"]}`.

An entry over the first, declaring `netlist = "layout/led_board.net"` (that netlist, or the
same circuit with only a comment moved) and no height limit, passes every check. Tests never
edit these files: a fault case edits a copy in a temp dir.

## `led_board_from_netlist-results-changed-components/` — re-captured, never fixed

The case CR-CRU-283 (N3) is about: the board was re-captured against a netlist whose
components changed, and the document was never corrected. Captured 2026-12-01 against the
same real 0.23.0 server, from the same scratch project:

```sh
cd <scratch project>   # holding layout/led_board_from_netlist.perf and the netlist
env -u DISPLAY -u WAYLAND_DISPLAY QT_QPA_PLATFORM=offscreen \
    PATH=~/.local/share/uv/tools/perfboard-studio/bin:/usr/bin:/bin \
    PYTHONPATH=<checkout>/packages/crucible-gate/src \
    python -m crucible_gate.perfboard capture layout/led_board_from_netlist.perf \
    layout/led_board_from_netlist-results-changed-components \
    --netlist layout/led_board-changed-circuit.net --agent led-board-fixture
```

It exited 0 and wrote six files. `netlist_digest` is `80d27946…7905e`, the changed circuit's,
so the capture is FRESH against that netlist and no check is stale. The server answered:

- `run_lvs`: `matches_schematic: true`, no opens, no shorts, no issues;
- `run_drc`: 0 errors and 2 `pin-not-connected` warnings; `run_erc`: 0 errors, 2 warnings;
- `check_heights`: `height_limit_mm: null`, nothing over a limit, no unknown footprint;
- `netlist_import.json`: `{"matches": true, "missing": [], "extra": [], "changed": []}` — the
  NET comparison, which sees nothing wrong.

**When it was captured, every one of the seven checks passed over it, and that was the
defect.** The ingest now compares the document's parts with the netlist's components, so
`lvs-matches-schematic` fails over it, naming `R2` and `R1` with both values; the other six
checks still pass. The capture itself is unchanged. The netlist
names `D1` red, `R1` `2k2` and `R2` `470`; the document holds `D1` red and `R1` `1k` only. So
a part's value differs, and a part the design names is absent from the board — absent on no
net, which is why the net comparison stays silent. It is the only committed capture where the
document and its netlist disagree about COMPONENTS while the digest matches.

Unlike `-not-reimported/`, this one is not a stale-digest case: there the netlist changed
under the board, here the board was brought up to date with the netlist's digest without
being brought up to date with its parts.

## The tool versions these captures record

Every committed capture records `perfboard_studio_version` `"0.23.0"`, the server's
`serverInfo.version`. The three made before the capture recorded the netlist header's tool
string hold no `netlist_tool`; `led_board_from_netlist-results-changed-components/`, captured
after it, records `"SKiDL (3.0.0)"`. `netlist_tool` is an optional key of format
`/2`, so all of them stay `crucible-perfboard-result/2`. Where the key is absent, the
ingest does not read `netlist_tool` at all, so it gates them exactly as before, and none
needs re-capturing. A capture made now
with `--netlist` records the header's string verbatim (`"SKiDL (3.0.0)"` for the netlists
in `tests/fixtures/skidl-netlists/`), and one made without it records `null`. It is a
record only: it never enters the canonical form, so `netlist_digest` does not move, and
no difference in it is ever a step or a warning.

At ingest, `perfboard_studio_version` is compared, as a plain string, with the installed
`perfboard-studio` distribution's version. A difference adds one passing step to
`lvs-matches-schematic` naming both and the re-capture, and the seven verdicts are
unchanged. A test venv without `perfboard-studio` installed makes no comparison, so over
these fixtures the seven checks report exactly what is listed above.
