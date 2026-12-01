# FPGA WireLab

A browser bench for practising FPGA and digital-electronics work. Place parts, run jumper wires
between pins, write Verilog for the dev board, map its ports to pins and program it, then watch
the result on LEDs, a 7-segment display and a logic analyzer.

```bash
./run.sh            # serves on http://127.0.0.1:8840 and opens the browser
npm run verify      # 58 headless checks: Verilog engine, simulator, every lab
```

No build step and no dependencies: plain ES modules plus Python's built-in web server.

## Parts

| Group     | Parts |
|-----------|-------|
| Boards    | **Nexys A7-100T** (Artix-7 XC7A100T: CLK100MHZ, 16 switches, 16 LEDs, 2 RGB LEDs, 8-digit multiplexed 7-segment, BTNC/U/L/R/D, CPU_RESETN, Pmod JA–JD + JXADC) · **Generic FPGA board** (simplified teaching board) · **Breadboard** (30 columns, 4 power rails) |
| Power     | VCC 3.3 V · Ground |
| Inputs    | Toggle switch · Push button · DIP switch ×4 · Clock generator |
| Outputs   | LED (polarity and resistor checks) · LED bar ×8 · 7-segment display (CC/CA) · Buzzer (with sound) |
| Passive   | Resistor |
| Logic     | AND · OR · NOT · NAND · NOR · XOR · XNOR · BUF · 2:1 MUX · D flip-flop |
| Test gear | Logic probe · 8-channel logic analyzer |

The simulator resolves real nets. Breadboard columns and rails are connected internally, and every
pin shows its level: 0, 1, Z (floating) or X. Two outputs fighting over one net are flagged as a
short. An LED lights only when its anode is 1 and its cathode is 0, and it warns you if there is no
resistor in the circuit.

## Nexys A7-100T model

- Package pins come from Digilent's `Nexys-A7-100T-Master.xdc`. Lines pasted from that file work
  unchanged, `set_property -dict { PACKAGE_PIN E3 IOSTANDARD LVCMOS33 } [get_ports { CLK100MHZ }];` included.
  Board names such as `SW0`, `LED3`, `CA`, `AN0` and `JA1` also work in place of package pins.
- The 7-segment display behaves like the real one: the cathodes CA–CG and DP and the anodes AN0–AN7
  are all **active-low**, and the display is **multiplexed**. A 30 ms persistence of vision makes a
  correctly scanned display look steady; scan too slowly and it flickers.
- `CPU_RESETN` is active-low (0 while the red button is held). BTNC/U/L/R/D are 1 while pressed.
- Pmod pins 1–4 and 7–10 are I/O, pins 5/11 are GND and 6/12 are 3.3 V, so you can power external parts from them.
- **Clock:** a browser can't simulate 100 MHz, so CLK100MHZ runs at a rate you set (1 kHz by default,
  up to 10 kHz). Scale your dividers down; the labs give both the simulator value and the hardware value.

## FPGA flow

1. Select the board and write `top.v` (Verilog-2001 subset; see **Help** in the app for the full list).
2. Map ports to pins in `pins.cst`:
   ```
   clk       = CLK
   led[3:0]  = LD3 LD2 LD1 LD0
   seg[0]    = IO16
   set_property PACKAGE_PIN IO3 [get_ports {a}]   # XDC style also works
   ```
   **Auto-map pins** writes this file for you, based on your port names.
3. Press **⚡ Program FPGA** (⌘/Ctrl+Enter). Compile errors and pin errors point to the exact line.
4. Wire external parts to IO0–IO31. Clock edges use proper two-phase semantics, so a flip-flop on
   the breadboard and logic inside the FPGA see the same edge consistently.

## Guided labs

1. Light an LED · 2. Logic gates · 3. Breadboard basics · 4. Nexys A7: switches, LEDs & Pmod I/O ·
5. Nexys A7: counter on the 8-digit display · 6. Ripple counter from flip-flops ·
7. Nexys A7: traffic-light FSM · plus a blank Nexys A7, a blank generic board and an empty bench. Each lab comes with practice tasks.

Your bench autosaves in the browser. Use **Save** and **Open** to keep `.json` copies.

## Layout

```
js/verilog.js     lexer, parser, linker, 2-state interpreter, pin-constraint parser
js/sim.js         net builder (union-find), settle loop, two-phase clock edges, timing
js/components.js  every part: pins, logic, SVG drawing
js/examples.js    guided labs
js/app.js         UI: palette, wiring, inspector, FPGA editor, analyzer, undo/redo
tests/verify.mjs  headless test suite
```
