# FPGA-Based Hardware Morse Code Encoder and Decoder

**Board:** Digilent Nexys A7-100T (AMD/Xilinx Artix-7 XC7A100T-1CSG324C) · **Language:** Verilog-2001 · **Clock:** 100 MHz

A single-FPGA system that **encodes** a selected character into Morse code (light + sound) and
**decodes** Morse keyed by a person, or looped back from the encoder, into letters scrolling on the
board's 8-digit 7-segment display. The whole design is synchronous logic: input conditioning,
two finite-state machines, two lookup ROMs, and a multiplexed display driver. No soft CPU is used.

```
projects/morse-nexys-a7/
├── rtl/morse_top.v                  synthesizable design (one module, parameterised)
├── constraints/nexys_a7_morse.xdc   pin constraints (Digilent Master-XDC lines)
├── sim/tb_morse_top.v               self-checking testbench (Icarus / Vivado xsim)
└── README.md                        this design document
```

The RTL and XDC are generated from `js/morse.js` by `node tools/export-morse.mjs`, so the WireLab
lab and the hardware files are always identical apart from the `CLK_HZ` default.

---

## 1. Requirements

| # | Requirement |
|---|-------------|
| R1 | Encode A–Z and 0–9 (36 symbols, ITU-R M.1677 International Morse). |
| R2 | Output Morse as light (LED15, external LED) and sound (buzzer on a Pmod pin). |
| R3 | Decode Morse from a straight key: onboard button **or** an external key on a Pmod pin. |
| R4 | Display decoded text on the 7-segment display; show the character being encoded. |
| R5 | Tolerate human timing jitter and switch bounce. |
| R6 | Detect invalid patterns and report them. |
| R7 | Self-test mode: the decoder listens to the encoder (loopback). |
| R8 | One parameterised design that runs at 100 MHz on hardware and at a slow clock in simulation. |

## 2. User interface

| Control / output | Function |
|---|---|
| **SW5–SW0** | Character to send: 0 = A … 25 = Z, 26 = 0 … 35 = 9 (values 36–63 show "-" and send nothing) |
| **SW6** | Auto-repeat: keep sending the selected character, with 7-unit word gaps |
| **SW7** | Loopback: the encoder output also drives the decoder input |
| **BTNU** | Send the selected character |
| **BTNC** | Straight key (press = tone) |
| **Pmod JB1** | External telegraph key (active-high; pull-down + key to 3V3 on JB6) |
| **BTND** | Clear the decoded text |
| **CPU RESET** | Reset everything (CPU_RESETN, active-low) |
| **AN7** | Character the encoder will send; its decimal point is lit while sending |
| **AN5–AN0** | Decoded text, newest character on the right, scrolling left |
| **LED15** / **LED17 (blue)** | Encoder output (tone on) |
| **LED0** | Debounced key state |
| **LED3–LED1** | Number of symbols keyed in the current letter |
| **LED8–LED4** | Dot/dash pattern so far (1 = dash) |
| **LED16** | Flashes green when a letter decodes, red for an invalid pattern |
| **Pmod JA1 / JA2** | Morse output → buzzer / LED (JA5 = GND) |

## 3. Morse timing

One **unit** = `UNIT_MS` (default 150 ms ≈ 8 words per minute; PARIS standard: WPM = 1200 / unit-ms).

| Element | Encoder sends | Decoder threshold |
|---|---|---|
| Dot | 1 unit on | mark < 2 units |
| Dash | 3 units on | mark ≥ 2 units |
| Gap inside a letter | 1 unit off | silence < 2 units |
| Gap between letters | 3 units off | silence reaches 2 units → commit the letter |
| Gap between words | 7 units off | silence reaches 5 units → insert a space |

The decoder thresholds sit halfway between the nominal lengths (2 is between 1 and 3; 5 is between
3 and 7). This gives about ±1 unit of tolerance for human keying: the testbench decodes a "K" keyed
with 0.6-unit dots, 2.6-unit dashes and 1.3-unit gaps.

## 4. Architecture

```
            ┌──────────── input conditioning ────────────┐
 BTNU ─────▶│ 2-FF sync ─▶ debounce (5 ms) ─▶ edge detect │──send_go──┐
 BTNC ──┐   │                                             │           ▼
 JB1  ──┼──▶│ 2-FF sync ─▶ debounce (5 ms) ───────────────│─key_db─┐ ┌──────────────┐
 SW7&tx ┘   └─────────────────────────────────────────────┘        │ │ ENCODER FSM  │
 BTND ──────▶ 2-FF sync ──────────────── clr ──────────┐          │ │ IDLE→MARK⇄   │
                                                         │          │ │ SPACE→LETTER │──tx──▶ LED15, JA1, JA2
 SW5..0 ─▶ sel_code ─▶ ENCODE ROM {len,pattern} ────────┼──────────┼▶│ (unit timer) │   │
                                                         ▼          ▼ └──────────────┘   │ (SW7 loopback)
                                              ┌───────────────────────────┐              │
                                              │ DECODER                   │◀─────────────┘
                                              │ mark timer → dot/dash     │
                                              │ shift into {len, pattern} │
                                              │ space timer → commit/word │
                                              │ DECODE ROM → char code    │
                                              └────────────┬──────────────┘
                                                           ▼
                                     text buffer t5…t0 (6 × 6-bit) ──┐
                                     sel_code ───────────────────────┼─▶ digit mux ─▶ FONT ROM ─▶ SEG (active-low)
                                     refresh counter (~1 kHz/digit) ─┴─────────────────────────▶ AN  (active-low)
```

### 4.1 Character encoding and ROM format

Internal 6-bit character code: `0` = blank, `1–26` = A–Z, `27–36` = 0–9, `37` = error "-".

Each Morse character is stored as an 8-bit key `{len[2:0], pattern[4:0]}`. The pattern is
right-aligned with 1 = dash, and the first symbol sits in bit `len-1`. Examples:

| Char | Morse | Key |
|---|---|---|
| A | `.-` | `010_00001` |
| K | `-.-` | `011_00101` |
| 0 | `-----` | `101_11111` |

The **same key** is the encoder ROM output and the decoder ROM input. The decoder builds it by
shifting each new symbol in at the LSB (`pattern <= {pattern[3:0], is_dash}; len <= len + 1`).
Because the ROMs, the font and the testbench are generated from one table, the encoder and decoder
cannot disagree. All 36 keys are unique.

### 4.2 Encoder FSM

| State | Output `tx` | Leaves when | Next |
|---|---|---|---|
| `E_IDLE` | 0 | BTNU edge (or SW6) and the character is valid | `E_MARK` (load len/pattern, index = 0) |
| `E_MARK` | 1 | timer = 1 unit (dot) or 3 units (dash) | `E_SPACE` |
| `E_SPACE` | 0 | timer = 1 unit | `E_MARK` with index+1, or `E_LETTER` after the last symbol |
| `E_LETTER` | 0 | timer = 2 units (6 if auto-repeat) | `E_IDLE` |

### 4.3 Decoder

* While the key is down, `d_press` counts clocks. On release, the mark is classified
  (`d_press ≥ 2·UNIT` → dash) and shifted in.
* While the key is up, `d_idle` counts clocks. At exactly `2·UNIT` the pending pattern is looked up
  and pushed into the text buffer. A 6th symbol sets an overflow flag, so the letter becomes "-".
  At `5·UNIT` (after a letter) a blank is pushed as a word space.
* Unknown patterns (for example `..--`) also decode to "-" and flash LED16 red.

### 4.4 Input conditioning

Every asynchronous input passes through a **2-flip-flop synchroniser** to avoid metastability, then
a **5 ms debounce counter**: the output changes only after the input has been stable for 5 ms. The
loopback signal goes through the same path, so the decoder sees exactly what an external key would.

### 4.5 Display driver

A refresh counter steps `digit` 0–7 every `CLK_HZ/8000` clocks (125 µs per digit, 1 ms frame) and
enables one anode at a time (active-low). The digit mux picks t0…t5, a blank, or `sel_code`. A
36-entry font ROM produces `{g,f,e,d,c,b,a}`, which is inverted for the active-low cathodes. Some
letters can only be approximated on seven segments: S/5 and Z/2 look the same, M and W use stylised
shapes, and lowercase forms are used for b, d, n, o, q, r, t, u and v.

### 4.6 Parameters

| Parameter | Hardware | WireLab / testbench | Derived |
|---|---|---|---|
| `CLK_HZ` | 100 000 000 | 1 000 | |
| `UNIT_MS` | 150 | 150 / 10 | `UNIT = CLK_HZ/1000·UNIT_MS` = 15 000 000 clocks on hardware |
| | | | `DEBOUNCE = CLK_HZ/200` (5 ms), `REFRESH = CLK_HZ/8000` |

All counters are 32 bits wide: the longest interval, the 7-unit word gap at 100 MHz, is 1.05·10⁸
clocks, which fits.

## 5. Verification

| Level | Tool | Result |
|---|---|---|
| Lint | Verilator `--lint-only -Wall` | clean (the only notices are PROCASSINIT, about registers with power-up values, which is intended on Xilinx) |
| RTL simulation | Icarus Verilog 13, `sim/tb_morse_top.v` | **19 / 19 checks pass**: loopback S/O/S/0/9, text scrolling, word space, manual A, sloppy-timing K, external key, invalid pattern + red flash, AN/SEG drive, BTND clear, exact dot length |
| System simulation | WireLab (`npm run verify`, "Project · Morse" lab) | **6 checks pass**: board-level loopback SOS, buzzer on JA1, external KEY button → A, analyzer capture, clear |

Run the testbench:

```bash
cd projects/morse-nexys-a7/sim
iverilog -g2005 -Wall -Wno-timescale -o tb ../rtl/morse_top.v tb_morse_top.v && vvp tb
```

## 6. Building for the real board (Vivado)

1. Create an RTL project for part **xc7a100tcsg324-1**.
2. Add `rtl/morse_top.v` as the design source and `constraints/nexys_a7_morse.xdc` as the constraint file. Set `morse_top` as the top module.
3. Run Synthesis → Implementation → Generate Bitstream, then program the device over USB.
4. External parts on **Pmod JA**: a piezo buzzer (or a transistor-driven speaker) between JA1 and JA5 (GND), and an LED with a 220 Ω resistor from JA2 to GND.
5. Optional external key on **Pmod JB**: key between JB6 (3V3) and JB1, with a 10 kΩ pull-down from JB1 to JB5 (GND).

*Note:* a piezo **buzzer with a built-in oscillator** beeps on a DC level. A plain piezo **transducer**
needs a square wave. Extension E3 adds a ~700 Hz tone generator for that case.

## 7. Trying it in WireLab

Load **"Project · Morse code encoder + decoder (Nexys A7)"** from the lab menu. The board, buzzer,
Morse LED, KEY button and logic analyzer are already wired. Quick demo: SW7 up, set SW4 and SW1
(S = 18), press BTNU. "S" appears on the right of the display, and the analyzer shows three 150 ms dots.

## 8. Extensions

| # | Idea |
|---|---|
| E1 | Speed select on SW15–SW14 (5 / 8 / 12 / 20 WPM) by making `UNIT` a register |
| E2 | Adaptive decoder: track the average dot length and set the threshold at 2× that |
| E3 | Audio tone: gate a ~700 Hz square wave with `tx` for passive piezos or the board's mono audio jack (AUD_PWM) |
| E4 | Message mode: send a whole stored string (e.g. "SOS", or your name) from a ROM |
| E5 | UART bridge: type characters in a PC terminal → Morse out; decoded text → PC (USB-UART on C4/D4) |
| E6 | Prosigns and punctuation (`.-.-.-`, `--..--`, `..--..`, AR, SK) using a 6-symbol pattern |
