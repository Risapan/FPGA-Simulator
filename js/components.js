// components.js — every part you can place on the bench: its pins, its logic, and how it looks.
// Pure functions over (comp, sim); no DOM access, so the test suite can run them under Node.
import { compile, Instance, parseConstraints, autoPins } from './verilog.js';

export const L = 0, H = 1, Z = 2, X = 3;
export const levelName = (l) => ['0', '1', 'Z (floating)', 'X (conflict)'][l] ?? '?';
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
const lbl = (c, x, y, anchor = 'middle') => (c.props.label ? `<text class="lbl" x="${x}" y="${y}" text-anchor="${anchor}">${esc(c.props.label)}</text>` : '');
export const LED_COLORS = { red: '#ff3b3b', green: '#39ff6a', yellow: '#ffd60a', blue: '#3ba0ff', white: '#f4f4f4', orange: '#ff8c1a' };
const COLOR_OPTS = Object.keys(LED_COLORS);
const P_LABEL = { k: 'label', label: 'Label', type: 'text' };
const P_COLOR = { k: 'color', label: 'Colour', type: 'select', options: COLOR_OPTS };
const bitOf = (l) => (l === H ? 1 : 0);
const fmtHz = (f) => (f >= 1000 ? +(f / 1000).toFixed(2) + ' kHz' : +(+f).toFixed(2) + ' Hz');

// ─────────────────────────────── FPGA board geometry ───────────────────────────────
const FW = 600, FH = 380;
const IO_X = (i) => 112 + 25 * (i % 16);
const LED_X = (i) => 140 + 40 * (7 - i);
const BTN_POS = [[500, 240], [548, 240], [500, 292], [548, 292]];
const IO_NAMES = Array.from({ length: 32 }, (_, i) => 'IO' + i);
export function fpgaPinKind(pin) {
  if (/^IO([0-9]|[12][0-9]|3[01])$/.test(pin)) return 'io';
  if (/^LD[0-7]$/.test(pin)) return 'out';
  if (/^(SW[0-7]|BTN[0-3]|CLK)$/.test(pin)) return 'in';
  return null;
}

export const STARTER_CODE = `// top.v — runs on the WireLab FPGA-1 board
// 1) write your design  2) map its ports in pins.cst  3) press Program FPGA
module top (
  input  wire       clk,    // CLK: onboard oscillator
  input  wire [3:0] sw,     // onboard slide switches SW3..SW0
  output wire [3:0] led     // onboard LEDs LD3..LD0
);
  reg [3:0] count = 0;
  always @(posedge clk) count <= count + 1;

  // SW0 on  → LEDs show the counter, otherwise they copy the switches
  assign led = sw[0] ? count : sw;
endmodule
`;
export const STARTER_PINS = `# pins.cst — connect top-level ports to board pins
#   port = PIN          bus[3:0] = PIN3 PIN2 PIN1 PIN0   (MSB first)
# board pins: IO0–IO31 (headers), CLK, SW0–SW7, BTN0–BTN3, LD0–LD7
# XDC style works too:  set_property PACKAGE_PIN IO0 [get_ports {a}]
clk      = CLK
sw[3:0]  = SW3 SW2 SW1 SW0
led[3:0] = LD3 LD2 LD1 LD0
`;

// Compile + map + load. Stores result on the runtime object `r`.
export function programFPGA(c, r) {
  const B = BOARDS[c.type];
  r.ver = (r.ver || 0) + 1;
  const res = compile(c.props.code || '');
  if (!res.ok) { r.inst = null; r.prog = { ok: false, stage: 'code', errors: res.errors, warnings: [] }; return r.prog; }
  const pc = parseConstraints(c.props.pins || '', res.design, B);
  if (pc.errors.length) { r.inst = null; r.prog = { ok: false, stage: 'pins', errors: pc.errors, warnings: [...res.warnings, ...pc.warnings] }; return r.prog; }
  const ins = new Map(), outs = new Map();
  r.pinPorts = {};
  for (const e of pc.map) {
    const m = e.port.dir === 'input' ? ins : outs;
    if (!m.has(e.port)) m.set(e.port, []);
    m.get(e.port).push({ pos: e.pos, pin: e.pin, kind: e.kind });
    r.pinPorts[e.pin] = (r.pinPorts[e.pin] ? r.pinPorts[e.pin] + ', ' : '') + `${e.ref} (${e.port.dir})`;
  }
  r.ins = [...ins].map(([sig, bits]) => ({ sig, bits }));
  r.outs = [...outs].map(([sig, bits]) => ({ sig, bits }));
  r.drivenIO = new Set(pc.map.filter((e) => e.port.dir === 'output' && e.kind === 'io').map((e) => e.pin));
  try {
    r.inst = new Instance(res.design);
  } catch (e) {
    r.inst = null; r.prog = { ok: false, stage: 'runtime', errors: [{ line: e.line || 0, msg: e.message }], warnings: [] };
    return r.prog;
  }
  r.design = res.design;
  r.prog = { ok: true, warnings: [...res.warnings, ...pc.warnings], ports: res.design.ports.length, maps: pc.map.length, name: res.design.name };
  return r.prog;
}
function fpgaFail(r, e) {
  r.inst = null; r.ver = (r.ver || 0) + 1;
  r.prog = { ok: false, stage: 'runtime', errors: [{ line: e.line || 0, msg: 'Runtime error: ' + e.message }], warnings: [] };
}
// Shared behaviour for every FPGA board; `B` describes the board's pins and peripherals.
function fpgaPart(B) {
  return {
    fpga: true,
    clockHz: (c) => +c.props.clk || 0,
    init(c, r) {
      c.state.sw ??= 0;
      r.btn ??= 0;
      r.ob ??= {};
      B.resetVisual?.(r, true);
      if (r.inst === undefined) { r.inst = null; if (c.props.programmed) programFPGA(c, r); }
    },
    reset(c, r) {
      r.btn = 0;
      B.resetVisual?.(r);
      if (r.inst) { try { r.inst.reset(); } catch (e) { fpgaFail(r, e); } }
    },
    evaluate(c, s) {
      const r = s.rt(c);
      B.fixed(c, s, r);
      r.ob = {};
      const inst = r.inst;
      if (!inst) { for (const n of B.ioNames) s.out(c, n, Z); B.after?.(r); return; }
      try {
        for (const { sig, bits } of r.ins) {
          let v = 0;
          for (const b of bits) if (B.readIn(c, s, r, b.pin)) v += 2 ** b.pos;
          inst.set(sig, v);
        }
        inst.settle();
        for (const n of B.ioNames) if (!r.drivenIO.has(n)) s.out(c, n, Z);
        for (const { sig, bits } of r.outs) {
          const v = inst.get(sig);
          for (const b of bits) {
            const bit = Math.floor(v / 2 ** b.pos) & 1;
            if (b.kind === 'io') s.out(c, b.pin, bit ? H : L); else r.ob[b.pin] = bit;
          }
        }
      } catch (e) { fpgaFail(r, e); }
      B.after?.(r);
    },
    prepareEdge(c, s) {
      const r = s.rt(c);
      if (!r.inst) return false;
      try { return r.inst.edgeStep(); } catch (e) { fpgaFail(r, e); return false; }
    },
  };
}

// ─────────────────────────────── Nexys A7-100T ───────────────────────────────
// Package pins taken from Digilent's Nexys-A7-100T-Master.xdc.
const NX = {
  sw: ['J15', 'L16', 'M13', 'R15', 'R17', 'T18', 'U18', 'R13', 'T8', 'U8', 'R16', 'T13', 'H6', 'U12', 'U11', 'V10'],
  led: ['H17', 'K15', 'J13', 'N14', 'R18', 'V17', 'U17', 'U16', 'V16', 'T15', 'U14', 'T16', 'V15', 'V14', 'V12', 'V11'],
  rgb: { LED16_B: 'R12', LED16_G: 'M16', LED16_R: 'N15', LED17_B: 'G14', LED17_G: 'R11', LED17_R: 'N16' },
  seg: { CA: 'T10', CB: 'R10', CC: 'K16', CD: 'K13', CE: 'P15', CF: 'T11', CG: 'L18', DP: 'H15' },
  an: ['J17', 'J18', 'T9', 'J14', 'P14', 'T14', 'K2', 'U13'],
  btn: { BTNC: 'N17', BTNU: 'M18', BTNL: 'P17', BTNR: 'M17', BTND: 'P18', CPU_RESETN: 'C12' },
  pmod: {
    JA: ['C17', 'D18', 'E18', 'G17', 'D17', 'E17', 'F18', 'G18'],
    JB: ['D14', 'F16', 'G16', 'H14', 'E16', 'F13', 'G13', 'H16'],
    JC: ['K1', 'F6', 'J2', 'G6', 'E7', 'J3', 'J4', 'E6'],
    JD: ['H4', 'H1', 'G1', 'G3', 'H2', 'G4', 'G2', 'F3'],
  },
  xadc: { XA1_P: 'A13', XA2_P: 'A15', XA3_P: 'B16', XA4_P: 'B18', XA1_N: 'A14', XA2_N: 'A16', XA3_N: 'B17', XA4_N: 'A18' },
};
const PMOD_SIG = [1, 2, 3, 4, 7, 8, 9, 10];
const SEG_NAMES = ['CA', 'CB', 'CC', 'CD', 'CE', 'CF', 'CG', 'DP'];
const BTN_IDX = { BTNC: 0, BTNU: 1, BTNL: 2, BTNR: 3, BTND: 4, CPU_RESET: 5 };
const NX_TABLE = {}; // canonical name → { pkg, kind, desc }
NX_TABLE.CLK100MHZ = { pkg: 'E3', kind: 'in', desc: '100 MHz oscillator' };
NX.sw.forEach((p, i) => { NX_TABLE['SW' + i] = { pkg: p, kind: 'in', desc: 'slide switch' }; });
NX.led.forEach((p, i) => { NX_TABLE['LED' + i] = { pkg: p, kind: 'out', desc: 'LED' }; });
for (const [k, p] of Object.entries(NX.rgb)) NX_TABLE[k] = { pkg: p, kind: 'out', desc: 'RGB LED (1 = on)' };
for (const [k, p] of Object.entries(NX.seg)) NX_TABLE[k] = { pkg: p, kind: 'out', desc: '7-seg cathode (active-low)' };
NX.an.forEach((p, i) => { NX_TABLE['AN' + i] = { pkg: p, kind: 'out', desc: '7-seg digit enable (active-low)' }; });
for (const [k, p] of Object.entries(NX.btn)) NX_TABLE[k] = { pkg: p, kind: 'in', desc: k === 'CPU_RESETN' ? 'CPU RESET button (active-low: 0 while pressed)' : 'push button (1 while pressed)' };
for (const [h, pins] of Object.entries(NX.pmod)) pins.forEach((p, i) => { NX_TABLE[h + PMOD_SIG[i]] = { pkg: p, kind: 'io', desc: `Pmod ${h} pin ${PMOD_SIG[i]}` }; });
for (const [k, p] of Object.entries(NX.xadc)) NX_TABLE[k] = { pkg: p, kind: 'io', desc: 'Pmod JXADC' };
const NX_BY_PKG = Object.fromEntries(Object.entries(NX_TABLE).map(([k, v]) => [v.pkg, k]));
const NX_IO = Object.keys(NX_TABLE).filter((k) => NX_TABLE[k].kind === 'io');

const NW = 780, NH = 500;
const PMOD_Y = { JA: 40, JB: 130, JC: 220, JD: 310 };
const XADC_Y = 110;
const NX_LED_X = (i) => 110 + 36 * (15 - i);
const NX_BTN = { BTNU: [660, 238], BTNL: [624, 274], BTNC: [660, 274], BTNR: [696, 274], BTND: [660, 310], CPU_RESET: [480, 274] };
const NX_FIXED = [];
const NX_PINS = [];
for (const [h, y0] of Object.entries(PMOD_Y)) {
  for (let k = 1; k <= 12; k++) {
    const n = h + k;
    const pw = k === 5 || k === 6 || k === 11 || k === 12;
    if (k === 5 || k === 11) NX_FIXED.push([n, L]);
    if (k === 6 || k === 12) NX_FIXED.push([n, H]);
    NX_PINS.push({ n, x: k <= 6 ? NW : NW - 14, y: y0 + ((k - 1) % 6) * 13, d: pw ? 'out' : 'io' });
  }
}
for (let k = 1; k <= 12; k++) {
  const n = k <= 4 ? `XA${k}_P` : k >= 7 && k <= 10 ? `XA${k - 6}_N` : 'JXADC' + k;
  const pw = k === 5 || k === 6 || k === 11 || k === 12;
  if (k === 5 || k === 11) NX_FIXED.push([n, L]);
  if (k === 6 || k === 12) NX_FIXED.push([n, H]);
  NX_PINS.push({ n, x: k <= 6 ? 0 : 14, y: XADC_Y + ((k - 1) % 6) * 13, d: pw ? 'out' : 'io' });
}
const nxPinInfo = (n) => {
  if (NX_TABLE[n]) return `pin ${NX_TABLE[n].pkg}`;
  const m = n.match(/^(J[A-D]|JXADC)(\d+)$/);
  if (m) return +m[2] === 5 || +m[2] === 11 ? 'GND' : '3V3';
  return '';
};

export const STARTER_NEXYS = `// top.v — Nexys A7-100T (Artix-7 XC7A100T)
// Port names match Digilent's Master XDC, so its lines work as-is.
module top (
  input  wire        CLK100MHZ,   // board clock (slowed down in the simulator)
  input  wire [15:0] SW,
  input  wire        BTNC,
  output wire [15:0] LED
);
  reg [15:0] count = 0;
  reg [7:0]  div   = 0;

  always @(posedge CLK100MHZ) begin
    div <= div + 1;
    if (div == 0) count <= count + 1;   // once every 256 clocks
  end

  // hold BTNC to show the counter, otherwise the LEDs copy the switches
  assign LED = BTNC ? count : SW;
endmodule
`;
export const xdcLine = (pin, port) => `set_property -dict { PACKAGE_PIN ${NX_TABLE[pin].pkg.padEnd(4)} IOSTANDARD LVCMOS33 } [get_ports { ${port} }];`;
export const XDC_CLOCK = `${xdcLine('CLK100MHZ', 'CLK100MHZ')}\ncreate_clock -add -name sys_clk_pin -period 10.00 -waveform {0 5} [get_ports {CLK100MHZ}];`;
export const xdcBus = (base, port, n, from = 0) => Array.from({ length: n }, (_, i) => xdcLine(base + (from + i), `${port}[${from + i}]`)).join('\n');
export const STARTER_NEXYS_XDC = `## top.xdc — Nexys A7-100T constraints (Digilent Master XDC format)
## Package pins (E3, J15 …) and board names (CLK100MHZ, SW0, JA1 …) both work.

## Clock
${XDC_CLOCK}

## Switches
${xdcBus('SW', 'SW', 16)}

## LEDs
${xdcBus('LED', 'LED', 16)}

## Buttons
${xdcLine('BTNC', 'BTNC')}
`;

// Suggest an XDC from port names (Master-XDC names map directly).
function nexysAutoXdc(design) {
  const lines = ['## auto-generated for Nexys A7-100T — edit freely'];
  const used = new Set();
  const pmodFree = NX_IO.filter((n) => /^J[A-D]/.test(n));
  const take = (cands) => { const n = cands.find((x) => NX_TABLE[x] && !used.has(x)); if (n) used.add(n); return n; };
  for (const p of design.ports) {
    const N = p.name.toUpperCase();
    lines.push('', `## ${p.name} (${p.dir}${p.width > 1 ? `, ${p.width} bits` : ''})`);
    for (let i = 0; i < p.width; i++) {
      const bit = p.msb >= p.lsb ? p.lsb + i : p.lsb - i;
      const ref = p.width > 1 ? `${p.name}[${bit}]` : p.name;
      let pin = null;
      if (p.dir === 'input') {
        if (p.width === 1 && /^(CLK|CLOCK|CLK100MHZ|SYS_CLK)$/.test(N)) pin = take(['CLK100MHZ']);
        else if (p.width === 1 && NX_TABLE[N]?.kind === 'in') pin = take([N]);
        else if (p.width === 1 && /RST|RESET/.test(N)) pin = take(['CPU_RESETN', 'BTNC']);
        else if (/^SW|SWITCH/.test(N)) pin = take(['SW' + i]);
        else if (/BTN|BUTTON|KEY/.test(N)) pin = take(['BTNC', 'BTNU', 'BTNL', 'BTNR', 'BTND']);
      } else {
        if (/^LEDS?$/.test(N)) pin = take(['LED' + i]);
        else if (p.width === 1 && NX_TABLE[N]?.kind === 'out') pin = take([N]);
        else if (/SEG|CATHODE/.test(N) && p.width >= 7) pin = take([SEG_NAMES[i]]);
        else if (/^AN/.test(N)) pin = take(['AN' + i]);
      }
      if (!pin && /^J[A-D]$/.test(N)) pin = take([N + bit]);
      if (!pin) pin = take(pmodFree);
      lines.push(pin ? xdcLine(pin, ref) : `# no free pin left for ${ref}`);
      if (pin === 'CLK100MHZ') lines.push(`create_clock -add -name sys_clk_pin -period 10.00 -waveform {0 5} [get_ports {${p.name}}];`);
    }
  }
  return lines.join('\n') + '\n';
}

export const BOARDS = {
  fpga: {
    fileName: 'pins.cst', clkLabel: 'Clock (CLK) Hz', maxClk: 5000,
    help: 'Use IO0–IO31, CLK, SW0–SW7, BTN0–BTN3 or LD0–LD7.',
    resolve(raw) { const pin = raw.toUpperCase().replace(/^LED/, 'LD'); const kind = fpgaPinKind(pin); return kind ? { pin, kind } : null; },
    pkgOf: () => '',
    ioNames: IO_NAMES,
    fixed(c, s, r) { s.out(c, '3V3', H); s.out(c, 'GND', L); s.out(c, 'GND2', L); s.out(c, 'CLK', r.clk?.level ? H : L); },
    readIn(c, s, r, pin) {
      if (pin === 'CLK') return r.clk?.level ? 1 : 0;
      if (pin[0] === 'S') return (c.state.sw >> +pin.slice(2)) & 1;
      if (pin[0] === 'B') return (r.btn >> +pin.slice(3)) & 1;
      return bitOf(s.lv(c, pin));
    },
    after(r) { let ld = 0; for (let i = 0; i < 8; i++) if (r.ob['LD' + i]) ld |= 1 << i; r.ld = ld; },
    autoPins,
    refRows(c) {
      return [...IO_NAMES.map((p, i) => [p, '', i < 16 ? 'top header' : 'bottom header']), ['CLK', '', `oscillator ${c.props.clk} Hz (also on the left header)`],
        ...Array.from({ length: 8 }, (_, i) => ['SW' + i, '', 'slide switch']), ...[0, 1, 2, 3].map((i) => ['BTN' + i, '', 'push button']),
        ...Array.from({ length: 8 }, (_, i) => ['LD' + i, '', 'LED'])];
    },
  },
  nexys: {
    fileName: 'top.xdc', clkLabel: 'CLK100MHZ sim rate (Hz)', maxClk: 10000,
    help: 'Use a package pin from the Nexys A7 Master XDC (E3, J15, H17, C17 …) or a board name (CLK100MHZ, SW0–SW15, LED0–LED15, LED16_R…, CA–CG, DP, AN0–AN7, BTNC/U/L/R/D, CPU_RESETN, JA1–JD10, XA1_P…).',
    resolve(raw) {
      let n = raw.toUpperCase().replace(/[{}]/g, '').replace(/\[(\d+)\]$/, '$1');
      if (NX_BY_PKG[n]) n = NX_BY_PKG[n];
      const t = NX_TABLE[n];
      return t ? { pin: n, kind: t.kind } : null;
    },
    pkgOf: nxPinInfo,
    ioNames: NX_IO,
    fixed(c, s) { for (const [n, l] of NX_FIXED) s.out(c, n, l); },
    readIn(c, s, r, pin) {
      if (pin === 'CLK100MHZ') return r.clk?.level ? 1 : 0;
      if (pin.startsWith('SW')) return (c.state.sw >> +pin.slice(2)) & 1;
      if (pin === 'CPU_RESETN') return (r.btn >> BTN_IDX.CPU_RESET) & 1 ? 0 : 1;
      if (pin in BTN_IDX) return (r.btn >> BTN_IDX[pin]) & 1;
      return bitOf(s.lv(c, pin));
    },
    resetVisual(r, onlyIfMissing) {
      if (onlyIfMissing && r.segCur) return;
      r.segCur = new Array(8).fill(0); r.segOff = new Float64Array(64).fill(-1);
    },
    autoPins: nexysAutoXdc,
    refRows() { return Object.entries(NX_TABLE).map(([k, v]) => [k, v.pkg, v.desc]); },
  },
};

// 7-segment persistence of vision: a segment that was lit within the last 30 ms
// of simulated time still looks lit, so a properly scanned display shows every digit.
const PERSIST = 0.03;
export function nexysSegLit(c, s, digit, seg) {
  const r = s.rt(c);
  if (!r.segCur) return false;
  if ((r.segCur[digit] >> seg) & 1) return true;
  const off = r.segOff[digit * 8 + seg];
  return off >= 0 && s.time - off < PERSIST;
}
export const nexysLed = (c, s, i) => (s.rt(c).ob?.['LED' + i] ? 1 : 0);

function drawNexys(c, s) {
  const r = s.rt(c);
  const ob = r.ob || {};
  const ok = !!r.inst;
  const err = r.prog && !r.prog.ok;
  let o = `<rect class="pcb nx" x="0" y="0" width="${NW}" height="${NH}" rx="10"/>
<circle class="hole-m" cx="16" cy="16" r="6"/><circle class="hole-m" cx="${NW - 40}" cy="16" r="6"/><circle class="hole-m" cx="16" cy="${NH - 16}" r="6"/><circle class="hole-m" cx="${NW - 40}" cy="${NH - 16}" r="6"/>
<text class="pcb-t big" x="40" y="48">NEXYS A7-100T</text>
<text class="pcb-t" x="40" y="64">Artix-7 XC7A100T-1CSG324C · simulated</text>
<rect class="usb" x="160" y="-6" width="44" height="26" rx="3"/><text class="pcb-t" x="182" y="34" text-anchor="middle">PROG/UART</text>
<rect class="chip" x="330" y="70" width="140" height="130" rx="6"/>
<text class="chip-t" x="400" y="124" text-anchor="middle" style="font-size:17px">ARTIX-7</text>
<text class="chip-t2" x="400" y="144" text-anchor="middle">XC7A100T</text>
<text class="chip-t2" x="400" y="160" text-anchor="middle">1CSG324C</text>
<text class="chip-t2" x="400" y="184" text-anchor="middle">${ok ? esc(r.design?.name || '') : 'not configured'}</text>
<circle cx="510" cy="86" r="5" class="smd ${ok ? 'done' : ''}"/><text class="pcb-t" x="520" y="89">DONE</text>
<circle cx="510" cy="106" r="5" class="smd pwr"/><text class="pcb-t" x="520" y="109">POWER</text>
${err ? `<text class="pcb-err" x="505" y="200">⚠ ${r.prog.stage === 'pins' ? 'XDC error' : r.prog.stage === 'runtime' ? 'runtime error' : 'code error'}</text>` : ''}
<rect class="xtal" x="505" y="130" width="84" height="20" rx="9"/><text class="pcb-t xt" x="547" y="144" text-anchor="middle">100 MHz</text>
<text class="pcb-t" x="547" y="164" text-anchor="middle">sim: ${fmtHz(+c.props.clk || 0)}</text>
<circle cx="597" cy="140" r="3.5" class="smd ${r.clk?.level ? 'done' : ''}"/>`;
  // Pmod headers
  for (const [h, y0] of Object.entries(PMOD_Y)) {
    o += `<rect class="hdr" x="${NW - 22}" y="${y0 - 8}" width="30" height="81" rx="2"/><text class="pmod-t" x="${NW - 30}" y="${y0 + 36}" text-anchor="end">${h}</text>
<text class="pin-t" x="${NW - 30}" y="${y0 + 3}" text-anchor="end">1</text><text class="pin-t" x="${NW - 30}" y="${y0 + 55}" text-anchor="end">GND</text><text class="pin-t" x="${NW - 30}" y="${y0 + 68}" text-anchor="end">3V3</text>`;
    for (const k of PMOD_SIG) if (r.pinPorts?.[h + k]) {
      const row = (k - 1) % 6;
      o += `<rect class="mapped" x="${k <= 6 ? NW - 3 : NW - 17}" y="${y0 + row * 13 - 7}" width="6" height="2" rx="1"/>`;
    }
  }
  o += `<rect class="hdr" x="-8" y="${XADC_Y - 8}" width="30" height="81" rx="2"/><text class="pmod-t" x="30" y="${XADC_Y + 36}">JXADC</text>`;
  // 8-digit 7-segment display (AN7 left … AN0 right)
  o += `<rect class="seg-panel" x="46" y="228" width="290" height="70" rx="4"/>`;
  const SEGS = [[4, 3, 18, 3], [20, 5, 20, 18], [20, 22, 20, 35], [4, 37, 18, 37], [2, 22, 2, 35], [2, 5, 2, 18], [4, 20, 18, 20]];
  for (let d = 0; d < 8; d++) {
    const dx = 62 + 34 * (7 - d), dy = 242;
    SEGS.forEach(([x1, y1, x2, y2], i) => {
      o += `<line x1="${dx + x1}" y1="${dy + y1}" x2="${dx + x2}" y2="${dy + y2}" class="nseg ${nexysSegLit(c, s, d, i) ? 'lit' : ''}"/>`;
    });
    o += `<circle cx="${dx + 25}" cy="${dy + 38}" r="2" class="ndp ${nexysSegLit(c, s, d, 7) ? 'lit' : ''}"/><text class="pin-t" x="${dx + 11}" y="312" text-anchor="middle">AN${d}</text>`;
  }
  // RGB LEDs
  for (const [n, x] of [['LED17', 390], ['LED16', 430]]) {
    const R = ob[n + '_R'] ? 255 : 0, G = ob[n + '_G'] ? 255 : 0, Bc = ob[n + '_B'] ? 255 : 0;
    const on = R || G || Bc;
    o += `${on ? `<circle cx="${x}" cy="270" r="14" fill="rgb(${R},${G},${Bc})" class="halo"/>` : ''}<rect x="${x - 7}" y="263" width="14" height="14" rx="2" class="rgb" fill="${on ? `rgb(${R},${G},${Bc})` : '#e9e9e9'}"/><text class="pin-t" x="${x}" y="292" text-anchor="middle">${n}</text>`;
  }
  // buttons
  for (const [n, [bx, by]] of Object.entries(NX_BTN)) {
    const d = (r.btn >> BTN_IDX[n]) & 1, red = n === 'CPU_RESET';
    o += `<rect class="btn-base" x="${bx - 13}" y="${by - 13}" width="26" height="26" rx="3"/><circle class="btn-cap ${red ? '' : 'grey'} ${d ? 'down' : ''}" cx="${bx}" cy="${by}" r="8.5"/><text class="pin-t" x="${bx}" y="${by + (red ? 24 : -16)}" text-anchor="middle">${red ? 'CPU RESET' : n}</text>`;
  }
  // LEDs + switches
  for (let i = 0; i < 16; i++) {
    const x = NX_LED_X(i), lit = ob['LED' + i], on = (c.state.sw >> i) & 1;
    o += `<rect x="${x - 5}" y="372" width="10" height="6" rx="1.5" class="smd-led g ${lit ? 'lit' : ''}"/>${lit ? `<circle cx="${x}" cy="375" r="9" class="halo gl"/>` : ''}
<text class="pin-t" x="${x}" y="392" text-anchor="middle">LD${i}</text>
<rect class="sw-body" x="${x - 8}" y="404" width="16" height="40" rx="2"/><rect class="sw-knob" x="${x - 5}" y="${on ? 407 : 427}" width="10" height="14" rx="1.5"/>
<text class="pin-t" x="${x}" y="458" text-anchor="middle">SW${i}</text>`;
  }
  return o;
}
const NX_TYPE = {
  name: 'Nexys A7-100T', cat: 'Boards', w: NW, h: NH, pins: NX_PINS,
  defaults: { label: 'Nexys A7', clk: 1000, code: STARTER_NEXYS, pins: STARTER_NEXYS_XDC, programmed: false },
  props: [P_LABEL],
  ...fpgaPart(BOARDS.nexys),
  sample(c, s) {
    const r = s.rt(c), ob = r.ob || {};
    if (!r.segCur) BOARDS.nexys.resetVisual(r);
    for (let d = 0; d < 8; d++) {
      let m = 0;
      if (ob['AN' + d] === 0) for (let i = 0; i < 8; i++) if (ob[SEG_NAMES[i]] === 0) m |= 1 << i;
      const off = r.segCur[d] & ~m;
      if (off) for (let i = 0; i < 8; i++) if ((off >> i) & 1) r.segOff[d * 8 + i] = s.time;
      r.segCur[d] = m;
    }
  },
  click(c, lx, ly) {
    for (let i = 0; i < 16; i++) if (Math.abs(lx - NX_LED_X(i)) <= 11 && ly >= 400 && ly <= 448) { c.state.sw ^= 1 << i; return true; }
    return false;
  },
  press(c, lx, ly, s) {
    const r = s.rt(c);
    for (const [n, [bx, by]] of Object.entries(NX_BTN)) if (Math.hypot(lx - bx, ly - by) <= 14) { r.btn |= 1 << BTN_IDX[n]; return true; }
    return false;
  },
  release(c, s) { s.rt(c).btn = 0; },
  draw: drawNexys,
};

// ─────────────────────────────── gate shapes ───────────────────────────────
const GATE = {
  and: { body: 'M12,2 H34 A18,18 0 0 1 34,38 H12 Z', out: 52, inX: 12, f: (a, b) => a & b },
  nand: { body: 'M12,2 H34 A18,18 0 0 1 34,38 H12 Z', out: 52, bubble: true, inX: 12, f: (a, b) => 1 - (a & b) },
  or: { body: 'M8,2 Q38,2 54,20 Q38,38 8,38 Q18,20 8,2 Z', out: 54, inX: 14, f: (a, b) => a | b },
  nor: { body: 'M8,2 Q38,2 54,20 Q38,38 8,38 Q18,20 8,2 Z', out: 54, bubble: true, inX: 14, f: (a, b) => 1 - (a | b) },
  xor: { body: 'M12,2 Q40,2 56,20 Q40,38 12,38 Q22,20 12,2 Z', extra: 'M5,2 Q15,20 5,38', out: 56, inX: 16, f: (a, b) => a ^ b },
  xnor: { body: 'M12,2 Q40,2 56,20 Q40,38 12,38 Q22,20 12,2 Z', extra: 'M5,2 Q15,20 5,38', out: 56, bubble: true, inX: 16, f: (a, b) => 1 - (a ^ b) },
  not: { body: 'M12,4 L48,20 L12,36 Z', out: 48, bubble: true, inX: 12, one: true, f: (a) => 1 - a },
  buf: { body: 'M12,4 L52,20 L12,36 Z', out: 52, inX: 12, one: true, f: (a) => a },
};
function gateType(kind) {
  const g = GATE[kind];
  const pins = g.one
    ? [{ n: 'A', x: 0, y: 20, d: 'in' }, { n: 'Y', x: 70, y: 20, d: 'out' }]
    : [{ n: 'A', x: 0, y: 10, d: 'in' }, { n: 'B', x: 0, y: 30, d: 'in' }, { n: 'Y', x: 70, y: 20, d: 'out' }];
  return {
    name: kind.toUpperCase() + ' gate', cat: 'Logic', w: 70, h: 40, pins,
    defaults: { label: '' }, props: [P_LABEL],
    evaluate(c, s) {
      const a = s.lv(c, 'A'), b = g.one ? L : s.lv(c, 'B');
      if (a === X || b === X) return s.out(c, 'Y', X);
      s.out(c, 'Y', g.f(bitOf(a), bitOf(b)) ? H : L);
    },
    draw(c, s) {
      const ox = g.bubble ? g.out + 8 : g.out;
      const y = s.lv(c, 'Y');
      return `${g.one ? `<line class="lead" x1="0" y1="20" x2="${g.inX}" y2="20"/>` : `<line class="lead" x1="0" y1="10" x2="${g.inX}" y2="10"/><line class="lead" x1="0" y1="30" x2="${g.inX}" y2="30"/>`}
<line class="lead" x1="${ox}" y1="20" x2="70" y2="20"/>
<path class="gate ${y === H ? 'on' : ''}" d="${g.body}"/>${g.extra ? `<path class="gate-x" d="${g.extra}"/>` : ''}
${g.bubble ? `<circle class="gate ${y === H ? 'on' : ''}" cx="${g.out + 4}" cy="20" r="4"/>` : ''}
<text class="tag" x="${g.one ? 26 : 28}" y="24" text-anchor="middle">${kind.toUpperCase()}</text>${lbl(c, 35, -6)}`;
    },
  };
}

// ─────────────────────────────── breadboard ───────────────────────────────
const BB_COLS = 30;
const BB_ROWS_TOP = ['a', 'b', 'c', 'd', 'e'], BB_ROWS_BOT = ['f', 'g', 'h', 'i', 'j'];
const BB_X = (col) => 20 + (col - 1) * 10;
const BB_Y = { 'T+': 10, 'T-': 20, a: 45, b: 55, c: 65, d: 75, e: 85, f: 105, g: 115, h: 125, i: 135, j: 145, 'B+': 170, 'B-': 180 };
const BB_PINS = [];
const BB_GROUPS = [];
for (const rail of ['T+', 'T-', 'B+', 'B-']) {
  const g = [];
  for (let col = 1; col <= BB_COLS; col++) { const n = rail + col; BB_PINS.push({ n, x: BB_X(col), y: BB_Y[rail], d: 'pass' }); g.push(n); }
  BB_GROUPS.push(g);
}
for (let col = 1; col <= BB_COLS; col++) {
  for (const rows of [BB_ROWS_TOP, BB_ROWS_BOT]) {
    const g = [];
    for (const r of rows) { const n = r + col; BB_PINS.push({ n, x: BB_X(col), y: BB_Y[r], d: 'pass' }); g.push(n); }
    BB_GROUPS.push(g);
  }
}
let BB_STATIC = `<rect class="bb" x="0" y="0" width="330" height="190" rx="6"/>
<rect class="bb-ch" x="4" y="92" width="322" height="6" rx="2"/>
<line class="rail-p" x1="14" y1="4" x2="316" y2="4"/><line class="rail-n" x1="14" y1="26" x2="316" y2="26"/>
<line class="rail-p" x1="14" y1="164" x2="316" y2="164"/><line class="rail-n" x1="14" y1="186" x2="316" y2="186"/>
<text class="bb-t" x="7" y="13">+</text><text class="bb-t" x="7" y="23">−</text><text class="bb-t" x="7" y="173">+</text><text class="bb-t" x="7" y="183">−</text>`;
for (const r of [...BB_ROWS_TOP, ...BB_ROWS_BOT]) BB_STATIC += `<text class="bb-t" x="7" y="${BB_Y[r] + 3}">${r}</text>`;
for (let col = 1; col <= BB_COLS; col += col === 1 ? 4 : 5) {
  BB_STATIC += `<text class="bb-t" x="${BB_X(col)}" y="36" text-anchor="middle">${col}</text><text class="bb-t" x="${BB_X(col)}" y="159" text-anchor="middle">${col}</text>`;
}

// ─────────────────────────────── part catalogue ───────────────────────────────
export const TYPES = {
  nexys: NX_TYPE,
  fpga: {
    name: 'Generic FPGA board', cat: 'Boards', w: FW, h: FH,
    pins: [
      ...IO_NAMES.map((n, i) => ({ n, x: IO_X(i), y: i < 16 ? 0 : FH, d: 'io' })),
      { n: '3V3', x: 0, y: 90, d: 'out' }, { n: 'GND', x: 0, y: 130, d: 'out' },
      { n: 'CLK', x: 0, y: 190, d: 'out' }, { n: 'GND2', x: 0, y: 230, d: 'out' },
    ],
    defaults: { label: 'FPGA-1', clk: 10, code: STARTER_CODE, pins: STARTER_PINS, programmed: false },
    props: [P_LABEL],
    ...fpgaPart(BOARDS.fpga),
    click(c, lx, ly) {
      for (let i = 0; i < 8; i++) {
        if (Math.abs(lx - LED_X(i)) <= 10 && ly >= 260 && ly <= 302) { c.state.sw ^= 1 << i; return true; }
      }
      return false;
    },
    press(c, lx, ly, s) {
      const r = s.rt(c);
      for (let i = 0; i < 4; i++) {
        const [bx, by] = BTN_POS[i];
        if (Math.hypot(lx - bx, ly - by) <= 15) { r.btn |= 1 << i; return true; }
      }
      return false;
    },
    release(c, s) { s.rt(c).btn = 0; },
    draw(c, s) {
      const r = s.rt(c);
      const ok = !!r.inst;
      const err = r.prog && !r.prog.ok;
      let o = `<rect class="pcb" x="0" y="0" width="${FW}" height="${FH}" rx="12"/>
<circle class="hole-m" cx="16" cy="16" r="6"/><circle class="hole-m" cx="${FW - 16}" cy="16" r="6"/><circle class="hole-m" cx="16" cy="${FH - 16}" r="6"/><circle class="hole-m" cx="${FW - 16}" cy="${FH - 16}" r="6"/>
<rect class="hdr" x="${IO_X(0) - 12}" y="-7" width="${IO_X(15) - IO_X(0) + 24}" height="14" rx="2"/>
<rect class="hdr" x="${IO_X(0) - 12}" y="${FH - 7}" width="${IO_X(15) - IO_X(0) + 24}" height="14" rx="2"/>
<rect class="hdr" x="-7" y="76" width="14" height="168" rx="2"/>
<text class="pcb-t big" x="40" y="58">${esc(c.props.label || 'FPGA-1')}</text>
<text class="pcb-t" x="40" y="72">WireLab dev board · 32 I/O · 3.3 V</text>
<rect class="chip" x="235" y="62" width="130" height="110" rx="6"/>
<text class="chip-t" x="300" y="112" text-anchor="middle">WL-7</text>
<text class="chip-t2" x="300" y="130" text-anchor="middle">FPGA</text>
<text class="chip-t2" x="300" y="146" text-anchor="middle">${ok ? esc(r.design?.name || '') : 'blank'}</text>
<circle cx="400" cy="80" r="5" class="smd ${ok ? 'done' : ''}"/><text class="pcb-t" x="410" y="83">DONE</text>
<circle cx="400" cy="100" r="5" class="smd pwr"/><text class="pcb-t" x="410" y="103">PWR</text>
${err ? `<text class="pcb-err" x="400" y="124">⚠ ${r.prog.stage === 'pins' ? 'pin error' : r.prog.stage === 'runtime' ? 'runtime error' : 'code error'}</text>` : ''}
<rect class="xtal" x="420" y="140" width="56" height="20" rx="9"/><text class="pcb-t" x="448" y="154" text-anchor="middle">${fmtHz(+c.props.clk || 0)}</text>
<circle cx="490" cy="150" r="3.5" class="smd ${r.clk?.level ? 'done' : ''}"/>`;
      for (let i = 0; i < 32; i++) {
        const x = IO_X(i), top = i < 16;
        o += `<text class="pin-t" x="${x}" y="${top ? 20 : FH - 13}" text-anchor="middle">IO${i}</text>`;
        if (r.drivenIO?.has('IO' + i) || (r.pinPorts && r.pinPorts['IO' + i])) o += `<rect class="mapped" x="${x - 7}" y="${top ? 24 : FH - 30}" width="14" height="3" rx="1"/>`;
      }
      o += `<text class="pin-t" x="12" y="93">3V3</text><text class="pin-t" x="12" y="133">GND</text><text class="pin-t" x="12" y="193">CLK</text><text class="pin-t" x="12" y="233">GND</text>`;
      for (let i = 0; i < 8; i++) {
        const x = LED_X(i), lit = (r.ld >> i) & 1, on = (c.state.sw >> i) & 1;
        o += `<rect x="${x - 6}" y="226" width="12" height="7" rx="1.5" class="smd-led ${lit ? 'lit' : ''}"/>${lit ? `<circle cx="${x}" cy="229" r="10" class="halo"/>` : ''}
<text class="pin-t" x="${x}" y="248" text-anchor="middle">LD${i}</text>
<rect class="sw-body" x="${x - 8}" y="262" width="16" height="38" rx="2"/>
<rect class="sw-knob" x="${x - 5}" y="${on ? 265 : 283}" width="10" height="14" rx="1.5"/>
<text class="pin-t" x="${x}" y="314" text-anchor="middle">SW${i}</text>`;
      }
      for (let i = 0; i < 4; i++) {
        const [bx, by] = BTN_POS[i], d = (r.btn >> i) & 1;
        o += `<rect class="btn-base" x="${bx - 14}" y="${by - 14}" width="28" height="28" rx="3"/><circle class="btn-cap ${d ? 'down' : ''}" cx="${bx}" cy="${by}" r="9"/><text class="pin-t" x="${bx}" y="${by + 25}" text-anchor="middle">BTN${i}</text>`;
      }
      return o;
    },
  },

  breadboard: {
    name: 'Breadboard', cat: 'Boards', w: 330, h: 190, pins: BB_PINS, pinStyle: 'hole',
    groups: () => BB_GROUPS, defaults: { label: '' }, props: [P_LABEL],
    draw: () => BB_STATIC,
  },

  vcc: {
    name: 'VCC 3.3 V', cat: 'Power', w: 40, h: 34, pins: [{ n: 'V', x: 20, y: 34, d: 'out' }],
    defaults: { label: '' }, props: [P_LABEL],
    evaluate(c, s) { s.out(c, 'V', H); },
    draw: () => `<line class="lead" x1="20" y1="10" x2="20" y2="34"/><line class="pwr-bar" x1="6" y1="10" x2="34" y2="10"/><text class="pwr-t" x="20" y="5" text-anchor="middle">3V3</text>`,
  },
  gnd: {
    name: 'Ground', cat: 'Power', w: 40, h: 34, pins: [{ n: 'G', x: 20, y: 0, d: 'out' }],
    defaults: { label: '' }, props: [P_LABEL],
    evaluate(c, s) { s.out(c, 'G', L); },
    draw: () => `<line class="lead" x1="20" y1="0" x2="20" y2="16"/><line class="gnd-bar" x1="6" y1="16" x2="34" y2="16"/><line class="gnd-bar" x1="11" y1="22" x2="29" y2="22"/><line class="gnd-bar" x1="16" y1="28" x2="24" y2="28"/>`,
  },

  switch: {
    name: 'Toggle switch', cat: 'Inputs', w: 60, h: 40, pins: [{ n: 'OUT', x: 60, y: 20, d: 'out' }],
    defaults: { label: 'SW' }, props: [P_LABEL],
    init(c) { c.state.on ??= false; },
    evaluate(c, s) { s.out(c, 'OUT', c.state.on ? H : L); },
    click(c) { c.state.on = !c.state.on; return true; },
    draw(c) {
      const on = c.state.on;
      return `<rect class="body" width="60" height="40" rx="6"/><line class="lead" x1="52" y1="20" x2="60" y2="20"/>
<rect x="9" y="12" width="36" height="16" rx="8" class="slot ${on ? 'on' : ''}"/><circle cx="${on ? 37 : 17}" cy="20" r="6.5" class="knob"/>
<text class="tag" x="27" y="37" text-anchor="middle">${on ? 'ON · 1' : 'OFF · 0'}</text>${lbl(c, 30, -6)}`;
    },
  },
  button: {
    name: 'Push button', cat: 'Inputs', w: 60, h: 40, pins: [{ n: 'OUT', x: 60, y: 20, d: 'out' }],
    defaults: { label: 'BTN', mode: 'active-high' },
    props: [P_LABEL, { k: 'mode', label: 'Output when pressed', type: 'select', options: ['active-high', 'active-low'] }],
    evaluate(c, s) { const d = !!s.rt(c).down; s.out(c, 'OUT', d === (c.props.mode !== 'active-low') ? H : L); },
    press(c, lx, ly, s) { if (Math.hypot(lx - 27, ly - 20) <= 15) { s.rt(c).down = true; return true; } return false; },
    release(c, s) { s.rt(c).down = false; },
    draw(c, s) {
      const d = s.rt(c).down;
      return `<rect class="body" width="60" height="40" rx="6"/><line class="lead" x1="50" y1="20" x2="60" y2="20"/>
<rect class="btn-base" x="13" y="6" width="28" height="28" rx="3"/><circle class="btn-cap ${d ? 'down' : ''}" cx="27" cy="20" r="9.5"/>${lbl(c, 30, -6)}`;
    },
  },
  dip4: {
    name: 'DIP switch ×4', cat: 'Inputs', w: 100, h: 60,
    pins: [0, 1, 2, 3].map((i) => ({ n: 'O' + i, x: 20 + 20 * i, y: 60, d: 'out' })),
    defaults: { label: 'DIP' }, props: [P_LABEL],
    init(c) { c.state.bits ??= 0; },
    evaluate(c, s) { for (let i = 0; i < 4; i++) s.out(c, 'O' + i, (c.state.bits >> i) & 1 ? H : L); },
    click(c, lx, ly) { const i = Math.round((lx - 20) / 20); if (i >= 0 && i < 4 && ly < 50) { c.state.bits ^= 1 << i; return true; } return false; },
    draw(c) {
      let o = `<rect class="dip" width="100" height="52" rx="4"/>`;
      for (let i = 0; i < 4; i++) {
        const x = 20 + 20 * i, on = (c.state.bits >> i) & 1;
        o += `<line class="lead" x1="${x}" y1="52" x2="${x}" y2="60"/><rect class="dip-slot" x="${x - 6}" y="8" width="12" height="28" rx="1.5"/><rect class="dip-knob" x="${x - 5}" y="${on ? 9 : 23}" width="10" height="12" rx="1"/><text class="dip-t" x="${x}" y="46" text-anchor="middle">${i}</text>`;
      }
      return o + `<text class="dip-t" x="6" y="12">ON</text>${lbl(c, 50, -6)}`;
    },
  },
  clock: {
    name: 'Clock generator', cat: 'Inputs', w: 80, h: 40, pins: [{ n: 'OUT', x: 80, y: 20, d: 'out' }],
    defaults: { label: 'CLK', freq: 1 },
    props: [P_LABEL, { k: 'freq', label: 'Frequency (Hz)', type: 'number', min: 0.1, max: 5000, step: 0.1 }],
    clockHz: (c) => +c.props.freq || 0,
    evaluate(c, s) { s.out(c, 'OUT', s.rt(c).clk?.level ? H : L); },
    draw(c, s) {
      const hi = s.rt(c).clk?.level;
      return `<rect class="body" width="80" height="40" rx="6"/><line class="lead" x1="72" y1="20" x2="80" y2="20"/>
<polyline class="wave" points="8,26 8,12 20,12 20,26 32,26 32,12 44,12 44,26 56,26"/>
<circle cx="66" cy="13" r="3.5" class="smd ${hi ? 'done' : ''}"/>
<text class="tag" x="34" y="36" text-anchor="middle">${fmtHz(+c.props.freq || 0)}</text>${lbl(c, 40, -6)}`;
    },
  },

  led: {
    name: 'LED', cat: 'Outputs', w: 40, h: 60,
    pins: [{ n: 'A', x: 10, y: 60, d: 'in' }, { n: 'K', x: 30, y: 60, d: 'in' }],
    defaults: { label: '', color: 'red' }, props: [P_LABEL, P_COLOR],
    draw(c, s) {
      const lit = ledLit(c, s);
      const col = LED_COLORS[c.props.color] || LED_COLORS.red;
      const warn = lit && !s.netHasType(c, 'A', 'resistor') && !s.netHasType(c, 'K', 'resistor');
      return `<line class="lead" x1="10" y1="40" x2="10" y2="60"/><line class="lead" x1="30" y1="40" x2="30" y2="54"/><line class="lead" x1="30" y1="54" x2="30" y2="60"/>
${lit ? `<circle cx="20" cy="22" r="26" fill="${col}" class="halo"/>` : ''}
<path d="M6,40 V20 A14,14 0 0 1 34,20 V40 Z" fill="${col}" class="led-dome ${lit ? 'lit' : ''}"/>
<rect x="3" y="38" width="34" height="4" rx="1" fill="${col}" class="led-rim"/>
<text class="tag" x="4" y="54">+</text><text class="tag" x="33" y="54">−</text>
${warn ? `<text class="warn" x="20" y="-16" text-anchor="middle">⚠ no resistor</text>` : ''}${lbl(c, 20, -6)}`;
    },
  },
  ledbar8: {
    name: 'LED bar ×8', cat: 'Outputs', w: 180, h: 60,
    pins: [...Array.from({ length: 8 }, (_, i) => ({ n: 'D' + i, x: 10 + 20 * i, y: 0, d: 'in' })), { n: 'K', x: 170, y: 0, d: 'in' }],
    defaults: { label: 'LED bar', color: 'green' }, props: [P_LABEL, P_COLOR],
    draw(c, s) {
      const col = LED_COLORS[c.props.color] || LED_COLORS.green;
      const k = s.lv(c, 'K');
      let o = `<rect class="body" y="6" width="180" height="54" rx="4"/>`;
      for (let i = 0; i < 8; i++) {
        const lit = s.lv(c, 'D' + i) === H && k === L;
        o += `<line class="lead" x1="${10 + 20 * i}" y1="0" x2="${10 + 20 * i}" y2="10"/><rect x="${3 + 20 * i}" y="14" width="14" height="28" rx="2" fill="${col}" class="bar-seg ${lit ? 'lit' : ''}"/><text class="tag" x="${10 + 20 * i}" y="54" text-anchor="middle">${i}</text>`;
      }
      return o + `<line class="lead" x1="170" y1="0" x2="170" y2="10"/><text class="tag" x="170" y="34" text-anchor="middle">K</text><text class="tag" x="170" y="44" text-anchor="middle">−</text>${lbl(c, 90, 74)}`;
    },
  },
  seg7: {
    name: '7-segment display', cat: 'Outputs', w: 100, h: 150,
    pins: [...'abcdefg'.split('').map((n, i) => ({ n, x: 10 + 10 * i, y: 0, d: 'in' })), { n: 'dp', x: 80, y: 0, d: 'in' }, { n: 'COM', x: 90, y: 0, d: 'in' }],
    defaults: { label: '', color: 'red', kind: 'common-cathode' },
    props: [P_LABEL, P_COLOR, { k: 'kind', label: 'Type', type: 'select', options: ['common-cathode', 'common-anode'] }],
    draw(c, s) {
      const col = LED_COLORS[c.props.color] || LED_COLORS.red;
      const segs = { a: [32, 45, 68, 45], b: [72, 49, 72, 84], c: [72, 92, 72, 127], d: [32, 131, 68, 131], e: [28, 92, 28, 127], f: [28, 49, 28, 84], g: [32, 88, 68, 88] };
      let o = `<rect class="seg-body" y="12" width="100" height="138" rx="5"/>`;
      for (const p of this.pins) o += `<line class="lead" x1="${p.x}" y1="0" x2="${p.x}" y2="12"/><text class="seg-pin" x="${p.x}" y="24" text-anchor="middle">${p.n === 'COM' ? 'C' : p.n}</text>`;
      for (const [n, [x1, y1, x2, y2]] of Object.entries(segs)) o += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${col}" class="seg ${segOn(c, s, n) ? 'lit' : ''}"/>`;
      o += `<circle cx="82" cy="133" r="4" fill="${col}" class="seg-dp ${segOn(c, s, 'dp') ? 'lit' : ''}"/>`;
      return o + `<text class="seg-pin" x="50" y="146" text-anchor="middle">${c.props.kind === 'common-anode' ? 'CA' : 'CC'}</text>${lbl(c, 50, 164)}`;
    },
  },
  buzzer: {
    name: 'Buzzer', cat: 'Outputs', w: 50, h: 50,
    pins: [{ n: 'A', x: 15, y: 50, d: 'in' }, { n: 'K', x: 35, y: 50, d: 'in' }],
    defaults: { label: '' }, props: [P_LABEL],
    draw(c, s) {
      const on = buzzerOn(c, s);
      return `<line class="lead" x1="15" y1="38" x2="15" y2="50"/><line class="lead" x1="35" y1="38" x2="35" y2="50"/>
<circle cx="25" cy="22" r="18" class="buzz"/><circle cx="25" cy="22" r="4" class="buzz-hole"/>
${on ? `<path class="buzz-wave" d="M46,10 Q52,22 46,34 M51,5 Q60,22 51,39"/>` : ''}
<text class="tag" x="8" y="48">+</text>${lbl(c, 25, -6)}`;
    },
  },

  resistor: {
    name: 'Resistor', cat: 'Passive', w: 60, h: 20,
    pins: [{ n: 'A', x: 0, y: 10, d: 'pass' }, { n: 'B', x: 60, y: 10, d: 'pass' }],
    groups: () => [['A', 'B']],
    defaults: { label: '', ohms: '220 Ω' }, props: [P_LABEL, { k: 'ohms', label: 'Value', type: 'select', options: ['100 Ω', '220 Ω', '330 Ω', '1 kΩ', '4.7 kΩ', '10 kΩ'] }],
    draw(c) {
      const bands = { '100 Ω': ['#8b4513', '#111', '#8b4513'], '220 Ω': ['#e00', '#e00', '#8b4513'], '330 Ω': ['#f80', '#f80', '#8b4513'], '1 kΩ': ['#8b4513', '#111', '#e00'], '4.7 kΩ': ['#ff0', '#a0f', '#e00'], '10 kΩ': ['#8b4513', '#111', '#f80'] }[c.props.ohms] || ['#e00', '#e00', '#8b4513'];
      return `<line class="lead" x1="0" y1="10" x2="60" y2="10"/><rect class="res" x="14" y="3" width="32" height="14" rx="6"/>
${bands.map((b, i) => `<rect x="${19 + i * 6}" y="3" width="3" height="14" fill="${b}"/>`).join('')}<rect x="39" y="3" width="3" height="14" fill="#c9a227"/>
<text class="tag" x="30" y="-3" text-anchor="middle">${esc(c.props.label || c.props.ohms)}</text>`;
    },
  },

  and: gateType('and'), or: gateType('or'), not: gateType('not'), nand: gateType('nand'),
  nor: gateType('nor'), xor: gateType('xor'), xnor: gateType('xnor'), buf: gateType('buf'),

  mux2: {
    name: '2:1 multiplexer', cat: 'Logic', w: 60, h: 80,
    pins: [{ n: 'I0', x: 0, y: 20, d: 'in' }, { n: 'I1', x: 0, y: 60, d: 'in' }, { n: 'S', x: 30, y: 80, d: 'in' }, { n: 'Y', x: 60, y: 40, d: 'out' }],
    defaults: { label: '' }, props: [P_LABEL],
    evaluate(c, s) {
      const sel = s.lv(c, 'S');
      if (sel === X) return s.out(c, 'Y', X);
      const v = s.lv(c, sel === H ? 'I1' : 'I0');
      s.out(c, 'Y', v === X ? X : v === H ? H : L);
    },
    draw(c) {
      return `<line class="lead" x1="0" y1="20" x2="12" y2="20"/><line class="lead" x1="0" y1="60" x2="12" y2="60"/><line class="lead" x1="30" y1="70" x2="30" y2="80"/><line class="lead" x1="48" y1="40" x2="60" y2="40"/>
<path class="gate" d="M12,4 L48,16 L48,64 L12,76 Z"/><text class="tag" x="17" y="23">0</text><text class="tag" x="17" y="63">1</text><text class="tag" x="34" y="66" text-anchor="middle">S</text><text class="tag" x="30" y="43" text-anchor="middle">MUX</text>${lbl(c, 30, -6)}`;
    },
  },
  dff: {
    name: 'D flip-flop', cat: 'Logic', w: 80, h: 80,
    pins: [{ n: 'D', x: 0, y: 20, d: 'in' }, { n: 'CLK', x: 0, y: 60, d: 'in' }, { n: 'Q', x: 80, y: 20, d: 'out' }, { n: 'QN', x: 80, y: 60, d: 'out' }, { n: 'RST', x: 40, y: 80, d: 'in' }],
    defaults: { label: '' }, props: [P_LABEL],
    init(c, r) { r.q ??= 0; },
    reset(c, r) { r.q = 0; r.prev = undefined; },
    evaluate(c, s) {
      const r = s.rt(c);
      if (s.lv(c, 'RST') === H) r.q = 0;
      s.out(c, 'Q', r.q ? H : L); s.out(c, 'QN', r.q ? L : H);
    },
    prepareEdge(c, s) {
      const r = s.rt(c);
      const clk = bitOf(s.lv(c, 'CLK'));
      if (r.prev === undefined) { r.prev = clk; return false; } // power-on: no edge yet
      const edge = r.prev === 0 && clk === 1;
      r.prev = clk;
      if (edge) r.nq = s.lv(c, 'RST') === H ? 0 : bitOf(s.lv(c, 'D'));
      return edge;
    },
    commitEdge(c, s) { const r = s.rt(c); r.q = r.nq; },
    draw(c, s) {
      const q = s.rt(c).q;
      return `<line class="lead" x1="0" y1="20" x2="10" y2="20"/><line class="lead" x1="0" y1="60" x2="10" y2="60"/><line class="lead" x1="70" y1="20" x2="80" y2="20"/><line class="lead" x1="70" y1="60" x2="80" y2="60"/><line class="lead" x1="40" y1="72" x2="40" y2="80"/>
<rect class="ic" x="10" y="4" width="60" height="68" rx="3"/><path class="ic-line" d="M10,53 L18,60 L10,67"/>
<text class="tag" x="15" y="23">D</text><text class="tag" x="21" y="63">CLK</text><text class="tag" x="65" y="23" text-anchor="end">Q</text><text class="tag" x="65" y="63" text-anchor="end">Q̅</text><text class="tag" x="40" y="69" text-anchor="middle">RST</text>
<text class="ic-q ${q ? 'on' : ''}" x="40" y="44" text-anchor="middle">${q ? 1 : 0}</text>${lbl(c, 40, -6)}`;
    },
  },

  probe: {
    name: 'Logic probe', cat: 'Test', w: 50, h: 30, pins: [{ n: 'IN', x: 0, y: 15, d: 'in' }],
    defaults: { label: '' }, props: [P_LABEL],
    draw(c, s) {
      const l = s.lv(c, 'IN');
      return `<line class="lead" x1="0" y1="15" x2="8" y2="15"/><rect class="probe l${l}" x="8" y="2" width="42" height="26" rx="5"/><text class="probe-t" x="29" y="20" text-anchor="middle">${['0', '1', 'Z', 'X'][l]}</text>${lbl(c, 29, -6)}`;
    },
  },
  analyzer: {
    name: 'Logic analyzer', cat: 'Test', w: 80, h: 100,
    pins: Array.from({ length: 8 }, (_, i) => ({ n: 'CH' + i, x: 0, y: 15 + 10 * i, d: 'in' })),
    defaults: { label: 'Analyzer', names: '' },
    props: [P_LABEL, { k: 'names', label: 'Channel names (comma separated)', type: 'text', placeholder: 'clk, q0, q1, …' }],
    init(c, r) { r.s ??= []; },
    reset(c, r) { r.s = []; },
    sample(c, s) {
      const r = s.rt(c);
      let v = 0, z = 0;
      for (let i = 0; i < 8; i++) { const l = s.lv(c, 'CH' + i); if (l === H) v |= 1 << i; else if (l !== L) z |= 1 << i; }
      const last = r.s[r.s.length - 1];
      if (!last || last.v !== v || last.z !== z) {
        r.s.push({ t: s.time, v, z });
        if (r.s.length > 60000) r.s.splice(0, 20000);
      }
    },
    draw(c, s) {
      const names = (c.props.names || '').split(',').map((x) => x.trim());
      let o = `<rect class="la" width="80" height="100" rx="5"/><text class="tag" x="76" y="96" text-anchor="end">LOGIC 8CH</text>`;
      for (let i = 0; i < 8; i++) {
        const l = s.lv(c, 'CH' + i), y = 15 + 10 * i;
        o += `<circle cx="10" cy="${y}" r="2.6" class="smd ${l === H ? 'done' : ''}"/><text class="la-t" x="16" y="${y + 3}">${esc(names[i] || 'CH' + i)}</text>`;
      }
      return o + lbl(c, 40, -6);
    },
  },
};

export function ledLit(c, s) { return s.lv(c, 'A') === H && s.lv(c, 'K') === L; }
export function buzzerOn(c, s) { return s.lv(c, 'A') === H && s.lv(c, 'K') === L; }
export function segOn(c, s, seg) {
  const p = s.lv(c, seg), com = s.lv(c, 'COM');
  return c.props.kind === 'common-anode' ? p === L && com === H : p === H && com === L;
}

export const CATS = [
  { name: 'Boards', items: ['nexys', 'fpga', 'breadboard'] },
  { name: 'Power', items: ['vcc', 'gnd'] },
  { name: 'Inputs', items: ['switch', 'button', 'dip4', 'clock'] },
  { name: 'Outputs', items: ['led', 'ledbar8', 'seg7', 'buzzer'] },
  { name: 'Passive', items: ['resistor'] },
  { name: 'Logic', items: ['and', 'or', 'not', 'nand', 'nor', 'xor', 'xnor', 'buf', 'mux2', 'dff'] },
  { name: 'Test gear', items: ['probe', 'analyzer'] },
];

const pinCache = new Map();
export function pinsOf(type) { return TYPES[type].pins; }
export function pinMap(type) {
  let m = pinCache.get(type);
  if (!m) { m = Object.fromEntries(TYPES[type].pins.map((p) => [p.n, p])); pinCache.set(type, m); }
  return m;
}
