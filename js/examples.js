// examples.js — guided labs. Each builds a ready-wired project with notes and practice tasks.
import { STARTER_CODE, STARTER_PINS, STARTER_NEXYS, STARTER_NEXYS_XDC, xdcLine, xdcBus, XDC_CLOCK } from './components.js';
import { morseRtl, morseXdc } from './morse.js';

function lab(meta, fn) {
  return {
    ...meta,
    build() {
      const p = { comps: [], wires: [], nextId: 1, meta: { title: meta.title, about: meta.about, tasks: meta.tasks } };
      const add = (type, x, y, props = {}, state = {}) => { const id = p.nextId++; p.comps.push({ id, type, x, y, props, state }); return id; };
      const wire = (a, pa, b, pb, color, pts = []) => p.wires.push({ id: p.nextId++, a: { c: a, p: pa }, b: { c: b, p: pb }, color, pts });
      fn(add, wire);
      return p;
    },
  };
}

const decoder = (sel) => `  always @(*) begin
    case (${sel})            //  gfedcba
      4'h0: seg = 7'b0111111;
      4'h1: seg = 7'b0000110;
      4'h2: seg = 7'b1011011;
      4'h3: seg = 7'b1001111;
      4'h4: seg = 7'b1100110;
      4'h5: seg = 7'b1101101;
      4'h6: seg = 7'b1111101;
      4'h7: seg = 7'b0000111;
      4'h8: seg = 7'b1111111;
      4'h9: seg = 7'b1101111;
      4'hA: seg = 7'b1110111;
      4'hB: seg = 7'b1111100;
      4'hC: seg = 7'b0111001;
      4'hD: seg = 7'b1011110;
      4'hE: seg = 7'b1111001;
      default: seg = 7'b1110001; // F
    endcase
  end`;

export const EXAMPLES = [
  lab({
    id: 'led', title: 'Lab 1 · Light an LED',
    about: 'The most basic circuit: a logic source, a current-limiting resistor, an LED and ground. Current flows from the LED’s + leg (anode, long leg) to its − leg (cathode).',
    tasks: [
      'Flip the switch and press the button — the LEDs follow.',
      'Delete the resistor in the top circuit and rewire switch → LED directly. Notice the "no resistor" warning.',
      'Swap the LED’s + and − wires. A reversed LED never lights.',
      'Remove the wire to GND. With the cathode floating no current can flow.',
    ],
  }, (add, wire) => {
    const sw = add('switch', 100, 140, { label: 'SW1' });
    const r1 = add('resistor', 200, 150, {});
    const d1 = add('led', 300, 110, { color: 'red', label: 'D1' });
    const g1 = add('gnd', 310, 210);
    wire(sw, 'OUT', r1, 'A', 'yellow'); wire(r1, 'B', d1, 'A', 'orange'); wire(d1, 'K', g1, 'G', 'black');
    const bt = add('button', 100, 300, { label: 'BTN1' });
    const r2 = add('resistor', 200, 310, {});
    const d2 = add('led', 300, 270, { color: 'green', label: 'D2' });
    const g2 = add('gnd', 310, 370);
    wire(bt, 'OUT', r2, 'A', 'blue'); wire(r2, 'B', d2, 'A', 'green'); wire(d2, 'K', g2, 'G', 'black');
  }),

  lab({
    id: 'gates', title: 'Lab 2 · Logic gates',
    about: 'Two switches feed AND, OR, XOR and NOT gates. The LED bar shows each output (bar 0 = AND, 1 = OR, 2 = XOR, 3 = NOT A). The bar has built-in resistors; its K pin goes to ground.',
    tasks: [
      'Fill in a truth table for all four switch combinations.',
      'Add a NAND gate and wire it to LED bar input 4.',
      'Build XOR again using only AND, OR and NOT gates, and show it on bar 5.',
      'Use a probe to check the level of any wire.',
    ],
  }, (add, wire) => {
    const a = add('switch', 60, 100, { label: 'A' });
    const b = add('switch', 60, 260, { label: 'B' });
    const gA = add('and', 240, 100), gO = add('or', 240, 180), gX = add('xor', 240, 260), gN = add('not', 240, 340);
    const bar = add('ledbar8', 420, 200, { label: 'outputs' });
    const g = add('gnd', 570, 130);
    for (const gg of [gA, gO, gX]) { wire(a, 'OUT', gg, 'A', 'yellow'); wire(b, 'OUT', gg, 'B', 'blue'); }
    wire(a, 'OUT', gN, 'A', 'yellow');
    wire(gA, 'Y', bar, 'D0', 'green'); wire(gO, 'Y', bar, 'D1', 'green'); wire(gX, 'Y', bar, 'D2', 'green'); wire(gN, 'Y', bar, 'D3', 'green');
    wire(bar, 'K', g, 'G', 'black');
  }),

  lab({
    id: 'bb', title: 'Lab 3 · Breadboard basics',
    about: 'On a breadboard every column of 5 holes (a–e, and f–j) is connected inside, and each long rail (+ / −) is connected along its length. Hover a hole to see how many points share its net.',
    tasks: [
      'Hover holes in column 5 — a5…e5 are one net, f5…j5 another.',
      'Move the LED’s + wire from d12 to g12. Why does the LED go dark?',
      'Add a push button to the board that lights a second LED.',
      'Power the bottom rails from the top rails with two wires.',
    ],
  }, (add, wire) => {
    const bb = add('breadboard', 100, 200);
    const v = add('vcc', 40, 110);
    const g = add('gnd', 40, 240);
    const sw = add('switch', 100, 90, { label: 'SW' });
    const r = add('resistor', 170, 140, {});
    const d = add('led', 260, 80, { color: 'blue' });
    wire(v, 'V', bb, 'T+1', 'red'); wire(g, 'G', bb, 'T-1', 'black');
    wire(sw, 'OUT', bb, 'a5', 'yellow');
    wire(bb, 'b5', r, 'A', 'orange'); wire(r, 'B', bb, 'b12', 'orange');
    wire(bb, 'd12', d, 'A', 'green'); wire(d, 'K', bb, 'T-18', 'black');
  }),

  lab({
    id: 'fpga-io', title: 'Lab 4 · Nexys A7: switches, LEDs & Pmod I/O',
    about: 'Your first Nexys A7-100T design. SW0–SW15 drive LD0–LD15, SW15..SW13 mix the RGB LED16, and two external DIP switches on Pmod JA (pins 1–2) feed logic that drives two external LEDs on Pmod JB (pins 1–2). The constraints are Digilent Master-XDC lines. Click the board to see top.v and top.xdc.',
    tasks: [
      'Toggle the onboard switches and the external DIP switches.',
      'Change JB[2] to an OR (JA[1] | JA[2]), press Program FPGA and test it.',
      'Add a third external LED on JB pin 3 (package pin G16) that shows NOT JA[1]. Remember the resistor and GND (Pmod pin 5).',
      'Make LED[15:8] show the inverse of SW[7:0].',
    ],
  }, (add, wire) => {
    const f = add('nexys', 100, 40, {
      label: 'Nexys A7', programmed: true, clk: 1000,
      code: `// Lab 4 — Nexys A7: switches, LEDs, RGB LED and Pmod I/O
module top (
  input  wire [15:0] SW,
  output wire [15:0] LED,
  input  wire [2:1]  JA,        // external DIP switches on Pmod JA pins 1-2
  output wire [2:1]  JB,        // external LEDs on Pmod JB pins 1-2
  output wire        LED16_R, LED16_G, LED16_B
);
  assign LED   = SW;                           // each switch drives its LED
  assign JB[1] = JA[1] & JA[2];                // AND → external green LED
  assign JB[2] = JA[1] ^ JA[2];                // XOR → external yellow LED
  assign {LED16_R, LED16_G, LED16_B} = SW[15:13];  // RGB colour from SW15..SW13
endmodule
`,
      pins: `## top.xdc — Nexys A7-100T (lines from the Digilent Master XDC)

## Switches
${xdcBus('SW', 'SW', 16)}

## LEDs
${xdcBus('LED', 'LED', 16)}

## RGB LED16
${xdcLine('LED16_B', 'LED16_B')}
${xdcLine('LED16_G', 'LED16_G')}
${xdcLine('LED16_R', 'LED16_R')}

## Pmod JA (inputs) and JB (outputs)
${xdcLine('JA1', 'JA[1]')}
${xdcLine('JA2', 'JA[2]')}
${xdcLine('JB1', 'JB[1]')}
${xdcLine('JB2', 'JB[2]')}
`,
    });
    const dip = add('dip4', 950, 10, { label: 'ext switches' });
    wire(dip, 'O0', f, 'JA1', 'yellow'); wire(dip, 'O1', f, 'JA2', 'blue');
    const r1 = add('resistor', 940, 160), d1 = add('led', 1020, 120, { color: 'green', label: 'AND' }), g1 = add('gnd', 1070, 190);
    const r2 = add('resistor', 940, 250), d2 = add('led', 1020, 210, { color: 'yellow', label: 'XOR' }), g2 = add('gnd', 1070, 280);
    wire(f, 'JB1', r1, 'A', 'green'); wire(r1, 'B', d1, 'A', 'green'); wire(d1, 'K', g1, 'G', 'black');
    wire(f, 'JB2', r2, 'A', 'orange'); wire(r2, 'B', d2, 'A', 'orange'); wire(d2, 'K', g2, 'G', 'black');
  }),

  lab({
    id: 'counter', title: 'Lab 5 · Nexys A7: counter on the 8-digit display',
    about: 'A 16-bit counter shown in hex on the right-hand four digits of the Nexys A7 display. The display is multiplexed: the cathodes CA–CG are shared and active-low, and AN0–AN7 pick one digit at a time (also active-low). The design scans the digits fast enough that they all look lit. The low 4 bits also go to Pmod JA for the logic analyzer. CLK100MHZ runs at 1 kHz in the simulator, so the dividers are scaled down; the comments give the values for real hardware.',
    tasks: [
      'Hold BTNC to pause the count; press the red CPU RESET to clear it (CPU_RESETN is active-low!).',
      'Slow the scan down: use a bigger refresh counter (e.g. reg [5:0] refresh; digit = refresh[5:4]). When does the display start to flicker?',
      'Show the count on all eight digits (upper four as zeros, or the switch value).',
      'Make it a decimal (BCD) counter 0000–9999.',
      'Light the decimal point on digit 2.',
    ],
  }, (add, wire) => {
    const f = add('nexys', 100, 40, {
      label: 'Nexys A7', programmed: true, clk: 1000,
      code: `// Lab 5 — 16-bit counter on the Nexys A7 8-digit 7-segment display
module top (
  input  wire        CLK100MHZ,
  input  wire        CPU_RESETN,   // red CPU RESET button: 0 while pressed
  input  wire        BTNC,         // hold to pause
  output wire [15:0] LED,
  output wire [6:0]  SEG,          // {CG,CF,CE,CD,CC,CB,CA}, active-low
  output wire        DP,
  output wire [7:0]  AN,           // digit enables, active-low
  output wire [4:1]  JA            // count[3:0] → logic analyzer
);
  // CLK100MHZ runs at 1 kHz in the simulator (see the inspector).
  // On real hardware use TICK = 25_000_000 for the same 4 counts per second.
  localparam TICK = 250;

  reg [27:0] div   = 0;
  reg [15:0] count = 0;
  always @(posedge CLK100MHZ) begin
    if (!CPU_RESETN) begin
      div <= 0; count <= 0;
    end else if (!BTNC) begin
      if (div == TICK - 1) begin div <= 0; count <= count + 1; end
      else div <= div + 1;
    end
  end
  assign LED = count;
  assign JA  = count[3:0];

  // Scan: enable one digit at a time, fast enough that all four look lit.
  // On hardware use an 18-bit refresh counter and take bits [17:16].
  reg [1:0] digit = 0;
  always @(posedge CLK100MHZ) digit <= digit + 1;
  assign AN = ~(8'b0000_0001 << digit);      // active-low

  reg [3:0] nibble;
  always @(*) begin
    case (digit)
      2'd0:    nibble = count[3:0];
      2'd1:    nibble = count[7:4];
      2'd2:    nibble = count[11:8];
      default: nibble = count[15:12];
    endcase
  end

  reg [6:0] seg;   // active-high here, inverted below
${decoder('nibble')}
  assign SEG = ~seg;      // the board's cathodes are active-low
  assign DP  = 1'b1;      // decimal points off
endmodule
`,
      pins: `## top.xdc — Nexys A7-100T (lines from the Digilent Master XDC)

## Clock
${XDC_CLOCK}

## Buttons
${xdcLine('CPU_RESETN', 'CPU_RESETN')}
${xdcLine('BTNC', 'BTNC')}

## LEDs
${xdcBus('LED', 'LED', 16)}

## 7-segment display
${['CA', 'CB', 'CC', 'CD', 'CE', 'CF', 'CG'].map((n, i) => xdcLine(n, `SEG[${i}]`)).join('\n')}
${xdcLine('DP', 'DP')}
${xdcBus('AN', 'AN', 8)}

## Pmod JA → logic analyzer
${[1, 2, 3, 4].map((i) => xdcLine('JA' + i, `JA[${i}]`)).join('\n')}
`,
    });
    const an = add('analyzer', 960, 60, { label: 'Analyzer', names: 'q0,q1,q2,q3' });
    for (let i = 0; i < 4; i++) wire(f, 'JA' + (i + 1), an, 'CH' + i, ['yellow', 'green', 'blue', 'purple'][i]);
  }),

  lab({
    id: 'ripple', title: 'Lab 6 · Ripple counter from flip-flops',
    about: 'Three D flip-flops wired as toggle stages (Q̅ → D). Each stage clocks the next from its Q̅ output, making a 3-bit binary up-counter without any FPGA. The analyzer shows the clock and Q outputs.',
    tasks: [
      'Watch the LED bar count 0 → 7 in binary.',
      'Hold RESET to clear all three flip-flops.',
      'Add a fourth stage so it counts to 15.',
      'Clock stage 2 from Q instead of Q̅. What does the counter do now?',
    ],
  }, (add, wire) => {
    const ck = add('clock', 40, 140, { label: 'CLK', freq: 2 });
    const ff = [add('dff', 180, 100, { label: 'FF0' }), add('dff', 340, 100, { label: 'FF1' }), add('dff', 500, 100, { label: 'FF2' })];
    const rst = add('button', 60, 250, { label: 'RESET' });
    wire(ck, 'OUT', ff[0], 'CLK', 'yellow');
    for (let i = 0; i < 3; i++) {
      wire(ff[i], 'QN', ff[i], 'D', 'blue', [[180 + 160 * i + 92, 160], [180 + 160 * i + 92, 78], [180 + 160 * i - 12, 78], [180 + 160 * i - 12, 120]]);
      wire(rst, 'OUT', ff[i], 'RST', 'red');
      if (i < 2) wire(ff[i], 'QN', ff[i + 1], 'CLK', 'green');
    }
    const bar = add('ledbar8', 220, 330, { label: 'Q2 Q1 Q0 → bar 2 1 0', color: 'yellow' });
    for (let i = 0; i < 3; i++) wire(ff[i], 'Q', bar, 'D' + i, 'orange');
    const g = add('gnd', 410, 280);
    wire(bar, 'K', g, 'G', 'black');
    const an = add('analyzer', 680, 120, { names: 'clk,q0,q1,q2' });
    wire(ck, 'OUT', an, 'CH0', 'yellow');
    for (let i = 0; i < 3; i++) wire(ff[i], 'Q', an, 'CH' + (i + 1), 'purple');
  }),

  lab({
    id: 'traffic', title: 'Lab 7 · Nexys A7: traffic-light FSM',
    about: 'A finite-state machine (GREEN → YELLOW → RED) drives three external LEDs on Pmod JC pins 1–3, and the RGB LED16 shows the same colour. BTNC is a pedestrian request that shortens the green phase. The red CPU RESET button resets the FSM (it is active-low). LD0 is the WALK light. A clock-enable "tick" divides the 1 kHz sim clock down to 10 Hz, so timer = 40 means 4 seconds.',
    tasks: [
      'Press BTNC during green and watch it change early.',
      'Add a RED+YELLOW state before GREEN (as used in the UK).',
      'Make WALK (LD0) blink during the last second of red.',
      'Show the remaining seconds of the current phase on the 7-segment display.',
    ],
  }, (add, wire) => {
    const f = add('nexys', 100, 40, {
      label: 'Nexys A7', programmed: true, clk: 1000,
      code: `// Lab 7 — traffic-light finite-state machine on the Nexys A7
module top (
  input  wire        CLK100MHZ,
  input  wire        CPU_RESETN,   // active-low reset (red button)
  input  wire        BTNC,         // pedestrian request
  output wire [3:1]  JC,           // JC1 red, JC2 yellow, JC3 green → external LEDs
  output wire        LED16_R, LED16_G, LED16_B,
  output wire [15:0] LED           // LED[0] = WALK
);
  // 1 kHz sim clock → 10 ticks per second (hardware: TICK = 10_000_000)
  localparam TICK = 100;
  localparam GREEN = 2'd0, YELLOW = 2'd1, RED = 2'd2;

  reg  [23:0] div = 0;
  wire        tick = (div == TICK - 1);
  always @(posedge CLK100MHZ) div <= tick ? 0 : div + 1;

  reg [1:0] state = GREEN;
  reg [5:0] timer = 0;
  reg       req   = 0;

  always @(posedge CLK100MHZ) begin
    if (!CPU_RESETN) begin
      state <= GREEN; timer <= 0; req <= 0;
    end else begin
      if (BTNC) req <= 1;
      if (tick) begin
        timer <= timer + 1;
        case (state)
          GREEN:  if (timer >= 40 || (req && timer >= 10)) begin state <= YELLOW; timer <= 0; end
          YELLOW: if (timer >= 15) begin state <= RED; timer <= 0; end
          RED:    if (timer >= 30) begin state <= GREEN; timer <= 0; req <= 0; end
          default: state <= GREEN;
        endcase
      end
    end
  end

  wire red = (state == RED), yellow = (state == YELLOW), green = (state == GREEN);
  assign JC = {green, yellow, red};
  assign LED16_R = red | yellow;
  assign LED16_G = green | yellow;
  assign LED16_B = 1'b0;
  assign LED = {15'b0, red};       // WALK while the cars have red
endmodule
`,
      pins: `## top.xdc — Nexys A7-100T (lines from the Digilent Master XDC)
${XDC_CLOCK}
${xdcLine('CPU_RESETN', 'CPU_RESETN')}
${xdcLine('BTNC', 'BTNC')}
${xdcLine('JC1', 'JC[1]')}
${xdcLine('JC2', 'JC[2]')}
${xdcLine('JC3', 'JC[3]')}
${xdcLine('LED16_R', 'LED16_R')}
${xdcLine('LED16_G', 'LED16_G')}
${xdcLine('LED16_B', 'LED16_B')}
${xdcBus('LED', 'LED', 16)}
`,
    });
    const cols = ['red', 'yellow', 'green'];
    for (let i = 0; i < 3; i++) {
      const r = add('resistor', 930, 240 + 110 * i);
      const d = add('led', 1010, 210 + 110 * i, { color: cols[i], label: cols[i].toUpperCase() });
      const g = add('gnd', 1060, 280 + 110 * i);
      wire(f, 'JC' + (i + 1), r, 'A', cols[i]);
      wire(r, 'B', d, 'A', 'orange'); wire(d, 'K', g, 'G', 'black');
    }
  }),

  lab({
    id: 'morse', title: 'Project · Morse code encoder + decoder (Nexys A7)',
    about: 'A complete FPGA project. ENCODER: SW5–SW0 pick a character (0 = A … 25 = Z, 26–35 = digits 0–9), shown on the far-left digit. BTNU sends it in Morse on LED15, the buzzer (JA1) and the external LED (JA2). SW6 = auto-repeat. DECODER: key Morse on BTNC or on the external KEY button (Pmod JB1). Under 2 units of press = dot, 2 or more = dash. A 2-unit pause ends a letter, and a 5-unit pause adds a word space. Decoded text scrolls across the right six digits. SW7 = loopback (the decoder listens to the encoder). BTND clears the text, CPU RESET resets everything. 1 unit = 150 ms.',
    tasks: [
      'Self-test: slide SW7 up (loopback), set SW5–SW0 to 18 (S = SW4 + SW1) and press BTNU. Then send O (14) and S again to spell SOS.',
      'Turn SW7 off and key "E" (one short press) and "T" (one long press) on the KEY button. Watch LED8–LED1 build the pattern.',
      'Turn on SW6 to auto-repeat a character. Watch tx and key in the logic analyzer and measure the dot, dash and gap lengths.',
      'Key six dots in a row: the decoder flags an invalid pattern (red RGB flash, "-" on the display).',
      'Extension: add a speed control (SW15–SW14 choose 5/8/12/20 WPM by changing UNIT at run time).',
      'Extension: make the decoder adapt to the operator by measuring the average dot length.',
    ],
  }, (add, wire) => {
    const f = add('nexys', 100, 40, { label: 'Nexys A7', programmed: true, clk: 1000, code: morseRtl({ clkHz: 1000 }), pins: morseXdc(xdcLine, XDC_CLOCK) });
    const bz = add('buzzer', 960, 30, { label: 'tone' });
    wire(f, 'JA1', bz, 'A', 'yellow'); wire(bz, 'K', f, 'JA5', 'black');
    const r = add('resistor', 1040, 110), d = add('led', 1120, 70, { color: 'blue', label: 'Morse' }), g = add('gnd', 1150, 160);
    wire(f, 'JA2', r, 'A', 'blue'); wire(r, 'B', d, 'A', 'blue'); wire(d, 'K', g, 'G', 'black');
    const k = add('button', 940, 250, { label: 'KEY' });
    wire(k, 'OUT', f, 'JB1', 'green');
    const an = add('analyzer', 1080, 230, { label: 'Analyzer', names: 'tx,key' });
    wire(f, 'JA1', an, 'CH0', 'yellow'); wire(k, 'OUT', an, 'CH1', 'green');
  }),

  lab({
    id: 'blank-fpga', title: 'Blank Nexys A7-100T',
    about: 'A Nexys A7-100T with a starter design. Write Verilog in top.v and constrain it in top.xdc. You can paste lines from Digilent\'s Nexys-A7-100T-Master.xdc; both package pins (E3, J15 …) and board names work. Wire external parts to Pmod JA–JD (pins 1–4 and 7–10 are I/O, pin 5/11 GND, 6/12 3.3 V). Press Program FPGA.',
    tasks: [
      'Program the starter design, then hold BTNC to see the counter.',
      'Wire an external LED (with a resistor) from JA1 to JA5 (GND) and drive JA[1] from your code.',
      'Rename ports to Master-XDC names (SW, LED, BTNU …) and try Auto-map pins.',
    ],
  }, (add) => { add('nexys', 100, 60, { code: STARTER_NEXYS, pins: STARTER_NEXYS_XDC, programmed: true }); }),

  lab({
    id: 'blank-generic', title: 'Blank generic FPGA board (simple)',
    about: 'A simpler 32-I/O teaching board with an easy pin file format (led[3:0] = LD3 LD2 LD1 LD0).',
    tasks: ['Program the starter design. Slide SW0 up to see the counter.'],
  }, (add) => { add('fpga', 120, 80, { code: STARTER_CODE, pins: STARTER_PINS, programmed: true }); }),

  lab({ id: 'empty', title: 'Empty bench', about: 'Nothing here yet. Drag parts in from the left.', tasks: [] }, () => {}),
];
