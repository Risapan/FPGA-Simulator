// node tests/verify.mjs — headless checks for the Verilog engine, the simulator and every lab.
import { compile, Instance, parseConstraints } from '../js/verilog.js';
import { TYPES, BOARDS, ledLit, segOn, nexysSegLit, nexysLed, STARTER_CODE, STARTER_PINS, STARTER_NEXYS, STARTER_NEXYS_XDC } from '../js/components.js';
import { Sim } from '../js/sim.js';
import { EXAMPLES } from '../js/examples.js';
import { codeOf } from '../js/morse.js';

let pass = 0, fail = 0;
// step like the app does (≤ 50 ms per frame) so long runs never hit the per-frame event cap
const adv = (sim, t) => { while (t > 1e-9) { const d = Math.min(0.05, t); sim.advance(d); t -= d; } };
const ok = (cond, name, extra = '') => { if (cond) pass++; else { fail++; console.log('  ✗', name, extra); } };
const section = (s) => console.log('▸ ' + s);

function run(src) {
  const r = compile(src);
  if (!r.ok) throw new Error('compile failed: ' + JSON.stringify(r.errors));
  const inst = new Instance(r.design);
  const sig = (n) => r.design.sigs.find((s) => s.name === n);
  return {
    inst, d: r.design,
    set(n, v) { inst.set(sig(n), v); inst.settle(); },
    get(n) { return inst.get(sig(n)); },
    tick(clk = 'clk') { this.set(clk, 0); inst.edgeStep(); this.set(clk, 1); inst.edgeStep(); },
  };
}

section('Verilog: combinational');
{
  const m = run(`module top(input [3:0] a, b, output [3:0] sum, output cout, output [7:0] cat, output r_and, r_xor, output [3:0] inv);
    assign {cout, sum} = a + b;
    assign cat = {a, b};
    assign r_and = &a;
    assign r_xor = ^b;
    assign inv = ~a;
  endmodule`);
  m.set('a', 9); m.set('b', 8);
  ok(m.get('sum') === 1 && m.get('cout') === 1, 'adder keeps carry', `${m.get('cout')}:${m.get('sum')}`);
  ok(m.get('cat') === 0x98, 'concat');
  ok(m.get('inv') === 6, 'bitwise not width');
  m.set('a', 15); ok(m.get('r_and') === 1, 'reduction and');
  m.set('b', 7); ok(m.get('r_xor') === 1, 'reduction xor');
}
{
  const m = run(`module top(input [1:0] s, input [3:0] d, output reg y, output [2:0] rep, output z);
    always @* begin
      y = 0;
      case (s)
        2'b00: y = d[0];
        2'b01: y = d[1];
        2'b10, 2'b11: y = d[s];
      endcase
    end
    assign rep = {3{s[0]}};
    assign z = (s == 2) ? 1'b1 : 1'b0;
  endmodule`);
  m.set('d', 0b1010);
  const ys = [0, 1, 2, 3].map((s) => (m.set('s', s), m.get('y')));
  ok(ys.join('') === '0101', 'mux via case', ys.join(''));
  m.set('s', 1); ok(m.get('rep') === 7, 'replication');
  m.set('s', 2); ok(m.get('z') === 1, 'ternary');
}
{
  const m = run(`module top(input [3:0] x, output reg [1:0] y);
    always @* casez (x)
      4'b1???: y = 3; 4'b01??: y = 2; 4'b001?: y = 1; default: y = 0;
    endcase
  endmodule`);
  const r = [8, 5, 3, 1].map((v) => (m.set('x', v), m.get('y')));
  ok(r.join('') === '3210', 'casez priority encoder', r.join(''));
}
{
  const m = run(`module top(a, y); input [7:0] a; output [3:0] y; reg [3:0] y; integer i;
    always @(*) begin y = 0; for (i = 0; i < 8; i = i + 1) y = y + a[i]; end
  endmodule`);
  m.set('a', 0b10110111); ok(m.get('y') === 6, 'non-ANSI ports + for loop popcount', m.get('y'));
}
section('Verilog: sequential');
{
  const m = run(`module top #(parameter N = 4) (input clk, input rst, output reg [N-1:0] q, output [N-1:0] sh);
    reg [N-1:0] s = 4'b0001;
    always @(posedge clk or posedge rst)
      if (rst) q <= 0; else q <= q + 1;
    always @(posedge clk) s <= {s[N-2:0], s[N-1]};
    assign sh = s;
  endmodule`);
  for (let i = 0; i < 5; i++) m.tick();
  ok(m.get('q') === 5, 'counter', m.get('q'));
  ok(m.get('sh') === 0b0010, 'rotating shift register', m.get('sh'));
  m.set('rst', 1); m.inst.edgeStep(); ok(m.get('q') === 0, 'async reset');
}
{
  const m = run(`module top(input clk, output reg a, output reg b);
    initial begin a = 1; b = 0; end
    always @(posedge clk) begin a <= b; b <= a; end
  endmodule`);
  m.tick(); ok(m.get('a') === 0 && m.get('b') === 1, 'non-blocking swap');
}
{
  const m = run(`module top(input clk, output reg slow, output reg [1:0] n);
    reg [1:0] div = 0;
    always @(posedge clk) begin div <= div + 1; slow <= div[1]; end
    always @(posedge slow) n <= n + 1;
  endmodule`);
  for (let i = 0; i < 16; i++) m.tick();
  ok(m.get('n') === 0 || m.get('n') >= 3, 'derived clock domain', m.get('n'));
}
section('Verilog: errors');
{
  const e1 = compile('module top(input a, output y);\n  assign y = b;\nendmodule');
  ok(!e1.ok && e1.errors[0].line === 2 && /not declared/.test(e1.errors[0].msg), 'undeclared → line 2', JSON.stringify(e1.errors));
  const e2 = compile('module top(input a, output y);\n  assign y = a\nendmodule');
  ok(!e2.ok && /Expected ';'/.test(e2.errors[0].msg), 'missing semicolon', JSON.stringify(e2.errors));
  const e3 = compile('module top(input a, output y);\n  always @* begin\n    y = a;\nendmodule');
  ok(!e3.ok, 'missing end', JSON.stringify(e3.errors));
  const e4 = compile('module top(input a, output y);\n  assign a = 1;\nendmodule');
  ok(!e4.ok && /input/.test(e4.errors[0].msg), 'assign to input');
  const r = compile('module top(input a, output y); assign y = ~y; endmodule');
  const i = new Instance(r.design); ok(!!i.error, 'combinational loop detected');
}
section('Pin constraints');
{
  const d = compile(STARTER_CODE).design;
  const c = parseConstraints(STARTER_PINS, d, BOARDS.fpga);
  ok(c.errors.length === 0 && c.map.length === 9, 'starter pins', JSON.stringify(c.errors));
  const x = parseConstraints('set_property PACKAGE_PIN IO3 [get_ports {led[2]}]\nset_property IOSTANDARD LVCMOS33 [get_ports clk]\nclk = CLK', d, BOARDS.fpga);
  ok(x.errors.length === 0 && x.map.some((m) => m.pin === 'IO3' && m.bit === 2), 'XDC syntax', JSON.stringify(x.errors));
  const bad = parseConstraints('led[0] = SW1\nsw[0] = LD0\nled[1] = IO99\nled[2] = IO4\nled[3] = IO4', d, BOARDS.fpga);
  ok(bad.errors.length === 4, 'bad pins rejected', JSON.stringify(bad.errors.map((e) => e.msg)));
}

// ───────────── circuit-level helpers ─────────────
function load(id) {
  const ex = EXAMPLES.find((e) => e.id === id);
  const p = ex.build();
  for (const c of p.comps) c.props = { ...structuredClone(TYPES[c.type].defaults), ...c.props };
  const sim = new Sim();
  sim.rebuild(p);
  const find = (pred) => p.comps.find(pred);
  return { p, sim, find };
}

section('Lab 1 · LED');
{
  const { sim, find } = load('led');
  const sw = find((c) => c.type === 'switch'), d1 = find((c) => c.props.label === 'D1');
  ok(!ledLit(d1, sim), 'LED off with switch off');
  sw.state.on = true; sim.propagate();
  ok(ledLit(d1, sim), 'LED on with switch on');
  const bt = find((c) => c.type === 'button'), d2 = find((c) => c.props.label === 'D2');
  TYPES.button.press(bt, 27, 20, sim); sim.propagate();
  ok(ledLit(d2, sim), 'button lights LED');
  TYPES.button.release(bt, sim); sim.propagate();
  ok(!ledLit(d2, sim), 'button release');
}
section('Lab 2 · gates');
{
  const { sim, find } = load('gates');
  const [A, B] = ['A', 'B'].map((l) => find((c) => c.props.label === l));
  const bar = find((c) => c.type === 'ledbar8');
  const read = () => [0, 1, 2, 3].map((i) => (sim.lv(bar, 'D' + i) === 1 ? 1 : 0)).join('');
  const rows = [];
  for (const [a, b] of [[0, 0], [0, 1], [1, 0], [1, 1]]) { A.state.on = !!a; B.state.on = !!b; sim.propagate(); rows.push(read()); }
  ok(rows.join(' ') === '0001 0111 0110 1100', 'truth table AND OR XOR NOT', rows.join(' '));
}
section('Lab 3 · breadboard');
{
  const { sim, find } = load('bb');
  const sw = find((c) => c.type === 'switch'), d = find((c) => c.type === 'led');
  ok(!ledLit(d, sim), 'off');
  sw.state.on = true; sim.propagate();
  ok(ledLit(d, sim), 'switch → column 5 → resistor → column 12 → LED → rail');
}
section('Nexys A7 · Master XDC parsing');
{
  const d = compile(`module top(input CLK100MHZ, input [15:0] SW, output [15:0] LED, output [6:0] SEG, output [7:0] AN, input CPU_RESETN, inout_free_dummy_placeholder);
endmodule`.replace(', inout_free_dummy_placeholder', '')).design;
  // lines exactly as they appear in Digilent's file once the leading '#' is removed
  const xdc = `## Clock signal
set_property -dict { PACKAGE_PIN E3    IOSTANDARD LVCMOS33 } [get_ports { CLK100MHZ }]; #IO_L12P_T1_MRCC_35 Sch=clk100mhz
create_clock -add -name sys_clk_pin -period 10.00 -waveform {0 5} [get_ports {CLK100MHZ}];
set_property -dict { PACKAGE_PIN J15   IOSTANDARD LVCMOS33 } [get_ports { SW[0] }]; #IO_L24N_T3_RS0_15 Sch=sw[0]
set_property -dict { PACKAGE_PIN H17   IOSTANDARD LVCMOS33 } [get_ports { LED[0] }]; #IO_L18P_T2_A24_15 Sch=led[0]
set_property -dict { PACKAGE_PIN T10   IOSTANDARD LVCMOS33 } [get_ports { SEG[0] }];
set_property -dict { PACKAGE_PIN J17   IOSTANDARD LVCMOS33 } [get_ports { AN[0] }];
set_property -dict { PACKAGE_PIN C12   IOSTANDARD LVCMOS33 } [get_ports { CPU_RESETN }];
SW[1] = SW1
LED[1] = LED1`;
  const c = parseConstraints(xdc, d, BOARDS.nexys);
  ok(c.errors.length === 0, 'master XDC lines accepted', JSON.stringify(c.errors));
  const pin = (ref) => c.map.find((m) => m.ref === ref)?.pin;
  ok(pin('CLK100MHZ') === 'CLK100MHZ' && pin('SW[0]') === 'SW0' && pin('LED[0]') === 'LED0' && pin('SEG[0]') === 'CA' && pin('AN[0]') === 'AN0' && pin('SW[1]') === 'SW1', 'package pins resolve to board names');
  const bad = parseConstraints('set_property -dict { PACKAGE_PIN Z99 IOSTANDARD LVCMOS33 } [get_ports { LED[2] }];\nset_property PACKAGE_PIN J15 [get_ports {LED[3]}]', d, BOARDS.nexys);
  ok(bad.errors.length === 2, 'unknown pin + output on a switch pin rejected', JSON.stringify(bad.errors.map((e) => e.msg)));
  const auto = BOARDS.nexys.autoPins(d);
  ok(parseConstraints(auto, d, BOARDS.nexys).errors.length === 0 && /PACKAGE_PIN E3/.test(auto) && /PACKAGE_PIN T10 .*SEG\[0\]/.test(auto), 'auto-map produces valid XDC', auto);
}
section('Lab 4 · Nexys IO');
{
  const { sim, find } = load('fpga-io');
  const f = find((c) => c.type === 'nexys');
  ok(sim.rt(f).prog?.ok, 'programs', JSON.stringify(sim.rt(f).prog));
  const dip = find((c) => c.type === 'dip4');
  const AND = find((c) => c.props.label === 'AND'), XOR = find((c) => c.props.label === 'XOR');
  dip.state.bits = 1; sim.propagate();
  ok(!ledLit(AND, sim) && ledLit(XOR, sim), 'JA1=1 JA2=0');
  dip.state.bits = 3; sim.propagate();
  ok(ledLit(AND, sim) && !ledLit(XOR, sim), 'JA1=1 JA2=1');
  TYPES.nexys.click(f, 650, 420); sim.propagate();
  ok(nexysLed(f, sim, 0) === 1 && nexysLed(f, sim, 1) === 0, 'onboard SW0 → LD0');
  TYPES.nexys.click(f, 110, 420); sim.propagate();
  ok(sim.rt(f).ob.LED16_R === 1 && sim.rt(f).ob.LED16_G === 0, 'SW15 → RGB red');
}
section('Lab 5 · Nexys 7-segment counter');
{
  const { sim, find } = load('counter');
  const f = find((c) => c.type === 'nexys');
  ok(sim.rt(f).prog?.ok, 'programs', JSON.stringify(sim.rt(f).prog));
  const count = () => Array.from({ length: 16 }, (_, i) => nexysLed(f, sim, i) << i).reduce((a, b) => a | b, 0);
  adv(sim, 1.1);
  ok(count() === 4, 'counted to 4 in 1.1 s at TICK=250', count());
  const shown = (d) => [0, 1, 2, 3, 4, 5, 6].filter((i) => nexysSegLit(f, sim, d, i)).map((i) => 'abcdefg'[i]).join('');
  ok(shown(0) === 'bcfg', 'digit 0 shows 4 (scanned)', shown(0));
  ok(shown(1) === 'abcdef' && shown(3) === 'abcdef', 'digits 1 and 3 show 0', shown(1) + ' ' + shown(3));
  ok(shown(5) === '', 'digit 5 dark', shown(5));
  const an = find((c) => c.type === 'analyzer');
  ok(sim.rt(an).s.length >= 5, 'analyzer recorded JA');
  TYPES.nexys.press(f, 480, 274, sim); adv(sim, 0.05); TYPES.nexys.release(f, sim); sim.propagate();
  ok(count() === 0, 'CPU RESET (active-low) clears', count());
  TYPES.nexys.press(f, 660, 274, sim); adv(sim, 1.0); 
  ok(count() === 0, 'BTNC pauses', count());
  TYPES.nexys.release(f, sim);
}
section('Lab 6 · ripple counter');
{
  const { sim, find } = load('ripple');
  const ffs = ['FF0', 'FF1', 'FF2'].map((l) => find((c) => c.props.label === l));
  const val = () => ffs.reduce((v, c, i) => v | (sim.rt(c).q << i), 0);
  const seen = [];
  for (let i = 0; i < 9; i++) { adv(sim, 0.5); seen.push(val()); } // 2 Hz → one rising edge per 0.5 s
  ok(seen.join(',') === '1,2,3,4,5,6,7,0,1', 'counts 1..7,0', seen.join(','));
}
section('Lab 7 · Nexys traffic light');
{
  const { sim, find } = load('traffic');
  const f = find((c) => c.type === 'nexys');
  ok(sim.rt(f).prog?.ok, 'programs', JSON.stringify(sim.rt(f).prog));
  const led = (l) => ledLit(find((c) => c.props.label === l), sim);
  ok(led('GREEN') && !led('RED') && sim.rt(f).ob.LED16_G === 1, 'starts green');
  adv(sim, 4.3); ok(led('YELLOW'), 'yellow after 4 s');
  adv(sim, 1.6); ok(led('RED') && nexysLed(f, sim, 0) === 1, 'red + WALK after yellow');
  adv(sim, 3.2); ok(led('GREEN'), 'back to green');
  TYPES.nexys.press(f, 660, 274, sim); adv(sim, 0.2); TYPES.nexys.release(f, sim);
  adv(sim, 1.0); ok(led('YELLOW'), 'pedestrian request (BTNC) shortens green');
}
section('Project · Morse encoder/decoder');
{
  const { sim, find } = load('morse');
  const f = find((c) => c.type === 'nexys');
  ok(sim.rt(f).prog?.ok, 'programs', JSON.stringify(sim.rt(f).prog));
  const r = sim.rt(f);
  const sig = (n) => r.inst.get(r.design.sigs.find((x) => x.name === n));
  const btn = (x, y, secs) => { TYPES.nexys.press(f, x, y, sim); adv(sim, secs); TYPES.nexys.release(f, sim); sim.propagate(); };
  const SWX = (i) => 110 + 36 * (15 - i);
  const setSw = (v) => { for (let i = 0; i < 8; i++) if (((f.state.sw >> i) & 1) !== ((v >> i) & 1)) TYPES.nexys.click(f, SWX(i), 420); sim.propagate(); };
  const send = (ch) => { setSw(0x80 | (codeOf(ch) - 1)); btn(660, 238, 0.05); adv(sim, 3.0); };
  send('S'); send('O'); send('S');
  // 3 s between presses is longer than a word gap (5 units = 0.75 s), so each letter is its own word
  const text = ['t5', 't4', 't3', 't2', 't1', 't0'].map(sig).join();
  ok(text === [codeOf('S'), 0, codeOf('O'), 0, codeOf('S'), 0].join(), 'loopback S O S decoded with word spaces', text);
  const bz = find((c) => c.type === 'buzzer');
  setSw(0x80 | (codeOf('T') - 1)); TYPES.nexys.press(f, 660, 238, sim); adv(sim, 0.1); TYPES.nexys.release(f, sim);
  adv(sim, 0.1);
  ok(TYPES.buzzer && sim.lv(bz, 'A') === 1, 'buzzer on JA1 sounds while sending T');
  adv(sim, 2);
  // manual keying on the external KEY button: A = .-
  setSw(0);
  const key = find((c) => c.props.label === 'KEY');
  const press = (secs, gap) => { TYPES.button.press(key, 27, 20, sim); adv(sim, secs); TYPES.button.release(key, sim); sim.propagate(); adv(sim, gap); };
  press(0.15, 0.15); press(0.45, 0.4);
  ok(sig('t0') === codeOf('A'), 'external key: .- → A', sig('t0'));
  const an = find((c) => c.type === 'analyzer');
  ok(sim.rt(an).s.length > 10, 'analyzer captured tx/key');
  btn(660, 310, 0.05); adv(sim, 0.05);
  ok(sig('t0') === 0 && sig('t1') === 0, 'BTND clears');
}
section('Blank boards + short circuit');
{
  const a = load('blank-fpga');
  ok(a.sim.rt(a.find((c) => c.type === 'nexys')).prog?.ok, 'Nexys starter programs', JSON.stringify(a.sim.rt(a.find((c) => c.type === 'nexys')).prog));
  const b = load('blank-generic');
  const g = b.find((c) => c.type === 'fpga');
  ok(b.sim.rt(g).prog?.ok, 'generic starter programs');
  TYPES.fpga.click(g, 140 + 40 * 7, 280); adv(b.sim, 1.05);
  ok(b.sim.rt(g).ld > 0, 'generic board counts with SW0 on', b.sim.rt(g).ld);
  const p = { comps: [{ id: 1, type: 'vcc', x: 0, y: 0, props: {}, state: {} }, { id: 2, type: 'gnd', x: 0, y: 0, props: {}, state: {} }], wires: [{ id: 3, a: { c: 1, p: 'V' }, b: { c: 2, p: 'G' } }] };
  const s2 = new Sim(); s2.rebuild(p);
  ok(s2.shorts === 1, 'VCC→GND short detected');
}

console.log(`\n${fail ? '✗' : '✓'} ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
