// app.js — the workbench UI: palette, canvas, wiring, inspector, FPGA editor, logic analyzer.
import { TYPES, CATS, BOARDS, L, H, Z, X, levelName, programFPGA, pinMap, buzzerOn } from './components.js';
import { Sim } from './sim.js';
import { EXAMPLES } from './examples.js';
import { compile } from './verilog.js';

const $ = (s, r = document) => r.querySelector(s);
const NS = 'http://www.w3.org/2000/svg';
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
const STORE = 'fpga-wirelab:bench:v2';
const GRID = 10;
const snap = (v) => Math.round(v / GRID) * GRID;

const svg = $('#board'), vpG = $('#viewport'), compL = $('#comps'), wireL = $('#wires'), ovL = $('#overlay');
const stage = $('#stage'), tip = $('#tip'), hint = $('#hint'), statusEl = $('#status'), insp = $('#inspector');

const WIRE_COLORS = { red: '#e5484d', black: '#4a505a', blue: '#3e8ef7', green: '#30a46c', yellow: '#f5d90a', orange: '#f76b15', white: '#e8e8e8', purple: '#a16ee8' };
const AUTO_CYCLE = ['blue', 'green', 'yellow', 'orange', 'purple', 'white'];

const sim = new Sim();
let project = null;
let view = { x: 40, y: 40, k: 1 };
let sel = null;          // {k:'comp'|'wire', id}
let wiring = null;       // {from:{c,p}, pts, cur, hover, fresh, sx, sy}
let act = null;          // pointer action in progress
let running = true, speed = 1, wireColor = 'auto', soundOn = false, spaceDown = false;
let fpgaTab = 'code', inspWide = false;
let laDiv = 0.2, laFrozen = null;
const undoS = [], redoS = [];

const byId = (id) => project.comps.find((c) => c.id === id);
const isFpga = (c) => !!(c && TYPES[c.type].fpga);
const isSel = (k, id) => sel && sel.k === k && sel.id === id;

// ───────────────────────────── project state ─────────────────────────────
function normalize(p) {
  p.comps = (p.comps || []).filter((c) => TYPES[c.type]);
  p.wires = p.wires || [];
  p.meta = p.meta || {};
  let max = 0;
  for (const c of p.comps) {
    c.props = { ...structuredClone(TYPES[c.type].defaults || {}), ...(c.props || {}) };
    c.state = c.state || {};
    max = Math.max(max, c.id);
  }
  const ids = new Map(p.comps.map((c) => [c.id, c]));
  p.wires = p.wires.filter((w) => {
    const a = ids.get(w.a?.c), b = ids.get(w.b?.c);
    return a && b && pinMap(a.type)[w.a.p] && pinMap(b.type)[w.b.p];
  });
  for (const w of p.wires) { w.pts = w.pts || []; w.color = w.color || 'blue'; max = Math.max(max, w.id || 0); }
  p.nextId = Math.max(p.nextId || 1, max + 1);
  for (const w of p.wires) if (!w.id) w.id = p.nextId++;
  return p;
}
const snapshot = () => JSON.stringify({ comps: project.comps, wires: project.wires, nextId: project.nextId, meta: project.meta });
function pushUndo() { undoS.push(snapshot()); if (undoS.length > 150) undoS.shift(); redoS.length = 0; }
function restore(json) { project = normalize(JSON.parse(json)); sel = null; wiring = null; topo(); renderInspector(); }
function undo() { if (!undoS.length) return; redoS.push(snapshot()); restore(undoS.pop()); }
function redo() { if (!redoS.length) return; undoS.push(snapshot()); restore(redoS.pop()); }

let saveT = 0;
function scheduleSave() {
  clearTimeout(saveT);
  saveT = setTimeout(() => { try { localStorage.setItem(STORE, snapshot()); } catch { /* storage unavailable */ } }, 300);
}
function topo() { sim.rebuild(project); scheduleSave(); }

function loadProject(p, { fitView = true } = {}) {
  project = normalize(p);
  sel = null; wiring = null;
  undoS.length = 0; redoS.length = 0;
  sim.clear();
  for (const el of compL.querySelectorAll('.comp')) el.remove();
  compEls.clear();
  topo();
  renderInspector();
  if (fitView) requestAnimationFrame(fit);
}

function addComp(type, x, y, props = {}) {
  pushUndo();
  const T = TYPES[type];
  const c = { id: project.nextId++, type, x: snap(x), y: snap(y), props: { ...structuredClone(T.defaults || {}), ...props }, state: {} };
  if (c.props.label !== undefined && ['switch', 'button', 'led', 'clock', 'dff'].includes(type)) {
    const base = { switch: 'SW', button: 'BTN', led: 'D', clock: 'CLK', dff: 'FF' }[type];
    const n = project.comps.filter((o) => o.type === type).length;
    c.props.label = base + (type === 'dff' ? n : n + 1);
  }
  project.comps.push(c);
  if (type === 'breadboard') project.comps.unshift(project.comps.pop()); // keep breadboards underneath
  topo();
  select({ k: 'comp', id: c.id });
  return c;
}
function removeComp(id) {
  project.comps = project.comps.filter((c) => c.id !== id);
  project.wires = project.wires.filter((w) => w.a.c !== id && w.b.c !== id);
}
function deleteSel() {
  if (!sel) return;
  pushUndo();
  if (sel.k === 'comp') removeComp(sel.id);
  else project.wires = project.wires.filter((w) => w.id !== sel.id);
  sel = null;
  topo(); renderInspector();
}
function duplicate() {
  if (!sel || sel.k !== 'comp') return;
  const c = byId(sel.id);
  pushUndo();
  const n = structuredClone({ ...c, id: project.nextId++, x: c.x + 30, y: c.y + 30 });
  if (isFpga(n)) n.props.programmed = false;
  project.comps.push(n);
  topo();
  select({ k: 'comp', id: n.id });
}

// ───────────────────────────── geometry ─────────────────────────────
function toWorld(e) {
  const r = svg.getBoundingClientRect();
  return [(e.clientX - r.left - view.x) / view.k, (e.clientY - r.top - view.y) / view.k];
}
function applyView() { vpG.setAttribute('transform', `translate(${view.x} ${view.y}) scale(${view.k})`); }
function pinPos(cid, pn) { const c = byId(cid); const p = pinMap(c.type)[pn]; return [c.x + p.x, c.y + p.y]; }
function pinNormal(c, p) {
  const T = TYPES[c.type];
  // wires leave a pin towards the nearest edge of its part (e.g. both rows of a Pmod header)
  const d = [[p.y, [0, -1]], [T.h - p.y, [0, 1]], [p.x, [-1, 0]], [T.w - p.x, [1, 0]]].sort((a, b) => a[0] - b[0])[0];
  return d[0] <= 20 ? d[1] : [0, -1];
}
function pinAt(w) {
  const R = Math.min(9, Math.max(5, 8 / view.k));
  let best = null;
  for (let i = project.comps.length - 1; i >= 0; i--) {
    const c = project.comps[i], T = TYPES[c.type];
    if (w[0] < c.x - R || w[0] > c.x + T.w + R || w[1] < c.y - R || w[1] > c.y + T.h + R) continue;
    for (const p of T.pins) {
      const d = Math.hypot(c.x + p.x - w[0], c.y + p.y - w[1]);
      if (d <= R && (!best || d < best.d)) best = { c, p, d };
    }
    if (best && T.pinStyle !== 'hole') return best; // pins of a part on top win
  }
  return best;
}
function compAt(w) {
  for (let i = project.comps.length - 1; i >= 0; i--) {
    const c = project.comps[i], T = TYPES[c.type];
    if (w[0] >= c.x && w[0] <= c.x + T.w && w[1] >= c.y && w[1] <= c.y + T.h) return c;
  }
  return null;
}
function wirePathD(pts, nA, nB) {
  if (pts.length > 2) return 'M' + pts.map((p) => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' L');
  const [A, B] = pts;
  const d = Math.hypot(B[0] - A[0], B[1] - A[1]);
  const k = Math.min(90, 18 + d * 0.35);
  return `M${A[0]} ${A[1]} C${A[0] + nA[0] * k} ${A[1] + nA[1] * k} ${B[0] + nB[0] * k} ${B[1] + nB[1] * k} ${B[0]} ${B[1]}`;
}
function wireD(w) {
  const ca = byId(w.a.c), cb = byId(w.b.c);
  const A = pinPos(w.a.c, w.a.p), B = pinPos(w.b.c, w.b.p);
  return wirePathD([A, ...w.pts, B], pinNormal(ca, pinMap(ca.type)[w.a.p]), pinNormal(cb, pinMap(cb.type)[w.b.p]));
}

// ───────────────────────────── rendering ─────────────────────────────
const compEls = new Map(), wireEls = new Map();
function pinsSvg(c) {
  const T = TYPES[c.type];
  let s = '';
  if (T.pinStyle === 'hole') {
    for (const p of T.pins) s += `<rect class="hole${sim.isConnected(c, p.n) ? ' c' : ''} l${sim.lv(c, p.n)}" x="${p.x - 2.5}" y="${p.y - 2.5}" width="5" height="5" rx="1"/>`;
  } else {
    for (const p of T.pins) s += `<circle class="pin l${sim.lv(c, p.n)}${sim.isConnected(c, p.n) ? ' c' : ''}" cx="${p.x}" cy="${p.y}" r="${c.type === 'fpga' ? 4.2 : c.type === 'nexys' ? 3.4 : 3.6}"/>`;
  }
  return s;
}
function renderComps() {
  const seen = new Set();
  let prev = null;
  for (const c of project.comps) {
    const T = TYPES[c.type];
    let g = compEls.get(c.id);
    if (!g) { g = document.createElementNS(NS, 'g'); g.classList.add('comp'); g.dataset.id = c.id; compEls.set(c.id, g); }
    const want = prev ? prev.nextSibling : compL.firstChild;
    if (want !== g) compL.insertBefore(g, want);
    prev = g;
    seen.add(c.id);
    const t = `translate(${c.x} ${c.y})`;
    if (g._t !== t) { g.setAttribute('transform', t); g._t = t; }
    const m = T.draw(c, sim) + pinsSvg(c) + (isSel('comp', c.id) ? `<rect class="selbox" x="-7" y="-7" width="${T.w + 14}" height="${T.h + 14}" rx="7"/>` : '');
    if (g._m !== m) { g.innerHTML = m; g._m = m; }
  }
  for (const [id, g] of compEls) if (!seen.has(id)) { g.remove(); compEls.delete(id); }
}
function renderWires() {
  const seen = new Set();
  for (const w of project.wires) {
    let g = wireEls.get(w.id);
    if (!g) {
      g = document.createElementNS(NS, 'g');
      g.classList.add('wire'); g.dataset.id = w.id;
      g.innerHTML = '<path class="hit"/><path class="base"/><path class="core"/>';
      wireL.appendChild(g); wireEls.set(w.id, g);
    }
    seen.add(w.id);
    const d = wireD(w);
    if (g._d !== d) { for (const p of g.children) p.setAttribute('d', d); g._d = d; }
    const col = WIRE_COLORS[w.color] || w.color;
    if (g._c !== col) { g.children[1].setAttribute('stroke', col); g._c = col; }
    const cls = `wire l${sim.lv(byId(w.a.c), w.a.p)}${isSel('wire', w.id) ? ' sel' : ''}`;
    if (g._k !== cls) { g.setAttribute('class', cls); g._k = cls; }
  }
  for (const [id, g] of wireEls) if (!seen.has(id)) { g.remove(); wireEls.delete(id); }
}
function renderOverlay() {
  let s = '';
  if (wiring) {
    const A = pinPos(wiring.from.c.id, wiring.from.p.n);
    const end = wiring.hover ? [wiring.hover.c.x + wiring.hover.p.x, wiring.hover.c.y + wiring.hover.p.y] : wiring.cur;
    const nA = pinNormal(wiring.from.c, wiring.from.p);
    const nB = wiring.hover ? pinNormal(wiring.hover.c, wiring.hover.p) : [0, 0];
    s += `<path class="preview" d="${wirePathD([A, ...wiring.pts, end], nA, nB)}"/>`;
    for (const p of wiring.pts) s += `<circle cx="${p[0]}" cy="${p[1]}" r="3" fill="#3fb6ff"/>`;
  }
  const hp = hoverPin;
  if (hp && (!act || wiring)) s += `<circle class="pinhl" cx="${hp.c.x + hp.p.x}" cy="${hp.c.y + hp.p.y}" r="7"/>`;
  if (placing && placing.ghost) {
    const T = TYPES[placing.type];
    s += `<g class="ghost" transform="translate(${placing.ghost[0]} ${placing.ghost[1]})">${T.draw(placing.dummy, DUMMY)}</g>`;
  }
  if (ovL._m !== s) { ovL.innerHTML = s; ovL._m = s; }
}

function updateStatus() {
  $('#simTime').textContent = `t = ${sim.time.toFixed(3)} s`;
  const parts = [`${project.comps.length} parts`, `${project.wires.length} wires`];
  if (sim.shorts) parts.push(`<span class="bad">⚠ ${sim.shorts} short${sim.shorts > 1 ? 's' : ''}: two outputs drive one net with different levels</span>`);
  if (sim.oscillating) parts.push('<span class="warnc">⚠ circuit oscillates (combinational loop)</span>');
  if (sim.slow) parts.push('<span class="warnc">⚠ clock too fast to simulate in real time; lower the frequency or speed</span>');
  for (const c of project.comps) {
    if (!isFpga(c)) continue;
    const r = sim.rt(c);
    if (r.inst?.error) parts.push(`<span class="warnc">⚠ ${esc(c.props.label)}: ${esc(r.inst.error)}</span>`);
    else if (r.prog && !r.prog.ok) parts.push(`<span class="bad">⚠ ${esc(c.props.label)}: not programmed (${r.prog.stage} error)</span>`);
  }
  if (!running) parts.unshift('<span class="warnc">⏸ paused</span>');
  const h = parts.join(' · ');
  if (statusEl._h !== h) { statusEl.innerHTML = h; statusEl._h = h; }
}

// ───────────────────────────── pointer interaction ─────────────────────────────
let hoverPin = null, placing = null;
const DUMMY = { lv: () => Z, rt: () => ({}), isConnected: () => false, netHasType: () => true, time: 0 };

function select(s) {
  const changed = JSON.stringify(s) !== JSON.stringify(sel);
  sel = s;
  if (changed) renderInspector();
}
function setHint(t) { if (t) { hint.textContent = t; hint.hidden = false; } else hint.hidden = true; }
function autoColor(a, b) {
  const isPos = (x) => ['V', '3V3'].includes(x.p.n) || /^[TB]\+/.test(x.p.n) || (x.c.type === 'nexys' && /^(J[A-D]|JXADC)(6|12)$/.test(x.p.n));
  const isNeg = (x) => ['G', 'GND', 'GND2', 'K', 'COM'].includes(x.p.n) && (x.c.type === 'gnd' || x.c.type === 'fpga') || /^[TB]-/.test(x.p.n) || (x.c.type === 'nexys' && /^(J[A-D]|JXADC)(5|11)$/.test(x.p.n));
  if (isPos(a) || isPos(b)) return 'red';
  if (isNeg(a) || isNeg(b) || (a.c.type === 'gnd' || b.c.type === 'gnd')) return 'black';
  return AUTO_CYCLE[project.wires.length % AUTO_CYCLE.length];
}
function finishWire(to) {
  const from = wiring.from;
  const dup = project.wires.some((w) =>
    (w.a.c === from.c.id && w.a.p === from.p.n && w.b.c === to.c.id && w.b.p === to.p.n) ||
    (w.b.c === from.c.id && w.b.p === from.p.n && w.a.c === to.c.id && w.a.p === to.p.n));
  if (!dup) {
    pushUndo();
    project.wires.push({
      id: project.nextId++, a: { c: from.c.id, p: from.p.n }, b: { c: to.c.id, p: to.p.n },
      pts: wiring.pts, color: wireColor === 'auto' ? autoColor(from, to) : wireColor,
    });
    topo();
  }
  wiring = null;
  svg.classList.remove('wiring');
  setHint(null);
}
function cancelWire() { wiring = null; svg.classList.remove('wiring'); setHint(null); }

svg.addEventListener('contextmenu', (e) => e.preventDefault());
svg.addEventListener('pointerdown', (e) => {
  svg.setPointerCapture(e.pointerId);
  const w = toWorld(e);
  if (e.button === 1 || (e.button === 0 && spaceDown)) { act = { k: 'pan', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y }; svg.classList.add('panning'); return; }
  if (e.button === 2) { if (wiring) cancelWire(); return; }
  if (e.button !== 0) return;
  const pin = pinAt(w);
  if (wiring) {
    if (pin) {
      if (pin.c.id === wiring.from.c.id && pin.p.n === wiring.from.p.n) cancelWire();
      else finishWire(pin);
    } else wiring.pts.push([snap(w[0]), snap(w[1])]);
    return;
  }
  if (pin) {
    wiring = { from: pin, pts: [], cur: w, hover: null, fresh: true, sx: e.clientX, sy: e.clientY };
    svg.classList.add('wiring');
    setHint('Click another pin to connect · click empty space to add a bend · Esc / right-click to cancel');
    return;
  }
  const c = compAt(w);
  if (c && TYPES[c.type].press && TYPES[c.type].press(c, w[0] - c.x, w[1] - c.y, sim)) {
    act = { k: 'press', c };
    sim.propagate();
    return;
  }
  const wEl = e.target.closest?.('.wire');
  if (wEl) { select({ k: 'wire', id: +wEl.dataset.id }); return; }
  if (c) {
    select({ k: 'comp', id: c.id });
    act = { k: 'move', c, sx: w[0], sy: w[1], ox: c.x, oy: c.y, moved: false, cx: e.clientX, cy: e.clientY };
    return;
  }
  select(null);
  act = { k: 'pan', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y };
  svg.classList.add('panning');
});
svg.addEventListener('pointermove', (e) => {
  const w = toWorld(e);
  if (act?.k === 'pan') { view.x = act.vx + e.clientX - act.sx; view.y = act.vy + e.clientY - act.sy; applyView(); return; }
  if (act?.k === 'move') {
    if (!act.moved && Math.hypot(e.clientX - act.cx, e.clientY - act.cy) < 4) return;
    if (!act.moved) { pushUndo(); act.moved = true; }
    act.c.x = snap(act.ox + w[0] - act.sx); act.c.y = snap(act.oy + w[1] - act.sy);
    tip.hidden = true;
    return;
  }
  hoverPin = pinAt(w);
  if (wiring) { wiring.cur = w; wiring.hover = hoverPin && !(hoverPin.c === wiring.from.c && hoverPin.p === wiring.from.p) ? hoverPin : null; }
  showTip(e, hoverPin);
});
svg.addEventListener('pointerup', (e) => {
  const w = toWorld(e);
  if (act?.k === 'press') { TYPES[act.c.type].release?.(act.c, sim); sim.propagate(); }
  else if (act?.k === 'move') {
    if (act.moved) scheduleSave();
    else {
      const T = TYPES[act.c.type];
      if (T.click && T.click(act.c, w[0] - act.c.x, w[1] - act.c.y, sim)) { sim.propagate(); scheduleSave(); }
    }
  }
  if (wiring && wiring.fresh) {
    wiring.fresh = false;
    if (Math.hypot(e.clientX - wiring.sx, e.clientY - wiring.sy) > 8) { // drag-to-connect
      const p = pinAt(w);
      if (p && !(p.c.id === wiring.from.c.id && p.p.n === wiring.from.p.n)) finishWire(p);
      else cancelWire();
    }
  }
  act = null;
  svg.classList.remove('panning');
});
svg.addEventListener('pointerleave', () => { tip.hidden = true; hoverPin = null; });
svg.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.01));
  else { view.x -= e.deltaX; view.y -= e.deltaY; applyView(); }
}, { passive: false });
function zoomAt(cx, cy, f) {
  const r = svg.getBoundingClientRect();
  const k = Math.min(3, Math.max(0.2, view.k * f));
  const px = cx - r.left, py = cy - r.top;
  view.x = px - ((px - view.x) * k) / view.k;
  view.y = py - ((py - view.y) * k) / view.k;
  view.k = k;
  applyView();
}
function fit() {
  if (!project.comps.length) { view = { x: 60, y: 60, k: 1 }; applyView(); return; }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const c of project.comps) { const T = TYPES[c.type]; x0 = Math.min(x0, c.x); y0 = Math.min(y0, c.y - 20); x1 = Math.max(x1, c.x + T.w); y1 = Math.max(y1, c.y + T.h + 20); }
  const r = svg.getBoundingClientRect();
  const k = Math.min(1.6, Math.max(0.2, Math.min((r.width - 80) / (x1 - x0), (r.height - 80) / (y1 - y0))));
  view = { k, x: (r.width - (x1 - x0) * k) / 2 - x0 * k, y: (r.height - (y1 - y0) * k) / 2 - y0 * k };
  applyView();
}

function showTip(e, hp) {
  if (!hp) { tip.hidden = true; return; }
  const { c, p } = hp;
  const T = TYPES[c.type];
  const l = sim.lv(c, p.n);
  const n = sim.netSize(c, p.n);
  let extra = '';
  if (isFpga(c)) {
    const m = sim.rt(c).pinPorts?.[p.n];
    const pkg = BOARDS[c.type].pkgOf(p.n);
    if (pkg) extra += ` · ${esc(pkg)}`;
    if (m) extra += ` · ↔ <b>${esc(m)}</b>`;
    else if (p.d === 'io') extra = ' · unmapped (Z)';
  }
  const name = c.props.label || T.name;
  tip.innerHTML = `<b>${esc(name)}</b>.${esc(p.n)} · <span class="lvl l${l}"></span> ${levelName(l)} · ${n > 1 ? `net of ${n} points` : 'not connected'}${extra}`;
  const r = stage.getBoundingClientRect();
  tip.style.left = e.clientX - r.left + 14 + 'px';
  tip.style.top = e.clientY - r.top + 14 + 'px';
  tip.hidden = false;
}

// keyboard
window.addEventListener('keydown', (e) => {
  const mod = e.metaKey || e.ctrlKey;
  if (e.target.closest('input, textarea, select')) {
    if (mod && e.key === 'Enter' && e.target.id === 'ed') { e.preventDefault(); $('#progBtn')?.click(); }
    return;
  }
  const k = e.key.toLowerCase();
  if (e.key === ' ') { spaceDown = true; e.preventDefault(); return; }
  if (e.key === 'Escape') { if (wiring) cancelWire(); else select(null); $('#help').hidden = true; return; }
  if (e.key === 'Backspace' && wiring) { wiring.pts.pop(); e.preventDefault(); return; }
  if (e.key === 'Delete' || e.key === 'Backspace') { deleteSel(); e.preventDefault(); return; }
  if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if (mod && k === 'y') { e.preventDefault(); redo(); return; }
  if (mod && k === 'd') { e.preventDefault(); duplicate(); return; }
  if (mod) return;
  if (k === 'f') fit();
  else if (k === 'p') toggleRun();
  else if (k === 's') stepSim();
  else if (k === '?') $('#help').hidden = false;
});
window.addEventListener('keyup', (e) => { if (e.key === ' ') spaceDown = false; });

// ───────────────────────────── palette ─────────────────────────────
function buildPalette() {
  const pal = $('#palette');
  let html = '';
  for (const cat of CATS) {
    html += `<h4>${cat.name}</h4><div class="pal-grid">`;
    for (const type of cat.items) {
      const T = TYPES[type];
      const dummy = { id: 0, type, x: 0, y: 0, props: structuredClone(T.defaults || {}), state: {} };
      T.init?.(dummy, {}, DUMMY);
      dummy.props.programmed = false;
      const pad = 14;
      const body = T.draw(dummy, DUMMY);
      const pins = T.pinStyle === 'hole' ? '' : T.pins.map((p) => `<circle class="pin" cx="${p.x}" cy="${p.y}" r="3"/>`).join('');
      html += `<div class="pal-item${T.w > 200 ? ' wide' : ''}" data-type="${type}" title="${esc(T.name)}">
        <svg viewBox="${-pad} ${-pad - 8} ${T.w + pad * 2} ${T.h + pad * 2 + 16}" preserveAspectRatio="xMidYMid meet">${body}${pins}</svg><span>${esc(T.name)}</span></div>`;
    }
    html += '</div>';
  }
  pal.innerHTML = html;
  pal.addEventListener('pointerdown', (e) => {
    const it = e.target.closest('.pal-item');
    if (!it) return;
    e.preventDefault();
    const type = it.dataset.type;
    const T = TYPES[type];
    const dummy = { id: 0, type, x: 0, y: 0, props: structuredClone(T.defaults || {}), state: {} };
    placing = { type, dummy, ghost: null, sx: e.clientX, sy: e.clientY };
  });
}
window.addEventListener('pointermove', (e) => {
  if (!placing) return;
  const r = svg.getBoundingClientRect();
  if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
    const w = toWorld(e), T = TYPES[placing.type];
    placing.ghost = [snap(w[0] - T.w / 2), snap(w[1] - T.h / 2)];
  } else placing.ghost = null;
});
window.addEventListener('pointerup', (e) => {
  if (!placing) return;
  const p = placing;
  placing = null;
  const T = TYPES[p.type];
  if (p.ghost) addComp(p.type, p.ghost[0], p.ghost[1]);
  else if (Math.hypot(e.clientX - p.sx, e.clientY - p.sy) < 6) {
    const r = svg.getBoundingClientRect();
    const cx = (r.width / 2 - view.x) / view.k, cy = (r.height / 2 - view.y) / view.k;
    const n = project.comps.length % 5;
    addComp(p.type, cx - T.w / 2 + n * 20, cy - T.h / 2 + n * 20);
  }
});

// ───────────────────────────── inspector ─────────────────────────────
function renderInspector() {
  const main = $('#main');
  const c = sel?.k === 'comp' ? byId(sel.id) : null;
  main.classList.toggle('wide', !!(isFpga(c) && inspWide));
  if (!sel) return renderLab();
  if (sel.k === 'wire') return renderWireInsp();
  if (!c) { sel = null; return renderLab(); }
  const T = TYPES[c.type];
  let h = `<h2>${esc(T.name)}</h2><div class="muted small">#${c.id} · ${T.pins.length} pins${T.groups ? ' (internally connected groups)' : ''}</div>`;
  for (const p of T.props || []) {
    const v = c.props[p.k] ?? '';
    h += `<div class="field"><label>${esc(p.label)}</label>`;
    if (p.type === 'select') h += `<select data-k="${p.k}">${p.options.map((o) => `<option${o === v ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    else h += `<input data-k="${p.k}" type="${p.type}" value="${esc(v)}"${p.min !== undefined ? ` min="${p.min}" max="${p.max}" step="${p.step}"` : ''}${p.placeholder ? ` placeholder="${esc(p.placeholder)}"` : ''}>`;
    h += '</div>';
  }
  h += PART_HELP[c.type] ? `<p class="muted small">${PART_HELP[c.type]}</p>` : '';
  if (isFpga(c)) h += fpgaHtml(c);
  h += `<div class="row"><button class="btn" id="dupBtn">Duplicate</button><button class="btn" id="frontBtn">Bring to front</button><button class="btn" id="backBtn">Send to back</button><button class="btn danger" id="delBtn">Delete</button></div>`;
  insp.innerHTML = h;

  insp.querySelectorAll('[data-k]').forEach((el) => {
    el.addEventListener('change', () => {
      pushUndo();
      const p = (T.props || []).find((x) => x.k === el.dataset.k);
      c.props[el.dataset.k] = p?.type === 'number' ? Math.max(+p.min || 0, Math.min(+p.max || 1e9, +el.value || 0)) : el.value;
      if (T.clockHz) sim.retime(c);
      sim.propagate();
      scheduleSave();
    });
  });
  $('#dupBtn').onclick = duplicate;
  $('#delBtn').onclick = deleteSel;
  $('#frontBtn').onclick = () => { pushUndo(); project.comps = [...project.comps.filter((x) => x !== c), c]; topo(); };
  $('#backBtn').onclick = () => { pushUndo(); project.comps = [c, ...project.comps.filter((x) => x !== c)]; topo(); };
  if (isFpga(c)) bindFpga(c);
}

const PART_HELP = {
  nexys: 'Digilent Nexys A7-100T model (Artix-7 XC7A100T). Onboard: CLK100MHZ, 16 switches, 16 LEDs, two RGB LEDs, an 8-digit multiplexed 7-segment display (CA–CG, DP and AN0–AN7 are all active-low), BTNC/U/L/R/D, and CPU_RESETN (active-low). Pmod JA–JD and JXADC: pins 1–4 and 7–10 are I/O, 5/11 are GND, 6/12 are 3.3 V. Constraint lines from the Master XDC work unchanged.',
  fpga: 'A simplified teaching board with 32 I/O, an easy pin-file format and a slow onboard clock.',
  led: 'Lights when <b>+</b> (anode) is 1 and <b>−</b> (cathode) is 0. Put a resistor in series and take − to GND.',
  ledbar8: 'Eight LEDs with built-in resistors and a common cathode <b>K</b>. Wire K to GND.',
  seg7: 'Segments a–g and dp. Common-cathode: COM → GND and drive a segment with 1. Common-anode: COM → 3V3 and drive it with 0.',
  resistor: 'In a digital simulation the resistor passes the signal straight through. LEDs need one to be wired correctly.',
  breadboard: 'The holes in each column a–e are connected, and so are the holes in each column f–j. The four long rails are each connected along their length. The centre gap separates the two halves.',
  dff: 'On a rising edge of CLK, Q takes the value of D. RST = 1 clears Q to 0 straight away (asynchronous).',
  mux2: 'Y = I0 when S = 0, and Y = I1 when S = 1.',
  clock: 'Square wave, 50% duty cycle. The simulation keeps up in real time to roughly 1 kHz at 1× speed.',
  analyzer: 'Wire CH0–CH7 to signals and watch the waveforms in the panel at the bottom.',
  button: 'Hold the mouse down on the red cap to press it.',
  switch: 'Click to toggle. Drives 1 when ON and 0 when OFF.',
  dip4: 'Click a slider to toggle it. Outputs O0–O3.',
  probe: 'Shows the level of the net it is connected to: 0, 1, Z (floating) or X (short).',
};

function renderWireInsp() {
  const w = project.wires.find((x) => x.id === sel.id);
  if (!w) { sel = null; return renderLab(); }
  const a = byId(w.a.c), b = byId(w.b.c);
  const nm = (c) => esc(c.props.label || TYPES[c.type].name);
  const l = sim.lv(a, w.a.p);
  insp.innerHTML = `<h2>Wire</h2><p>${nm(a)}.<b>${esc(w.a.p)}</b> ⟶ ${nm(b)}.<b>${esc(w.b.p)}</b></p>
  <p><span class="lvl l${l}"></span> ${levelName(l)} · net of ${sim.netSize(a, w.a.p)} points</p>
  <h3>Colour</h3><div class="wc">${Object.entries(WIRE_COLORS).map(([k, v]) => `<button class="swatch${w.color === k ? ' sel' : ''}" data-c="${k}" style="background:${v}" title="${k}"></button>`).join('')}</div>
  <div class="row"><button class="btn" id="straight">Remove bends</button><button class="btn danger" id="delBtn">Delete wire</button></div>
  <p class="muted small">Tip: pick a colour convention. Red = 3V3, black = GND, other colours for signals.</p>`;
  insp.querySelectorAll('[data-c]').forEach((el) => el.addEventListener('click', () => { pushUndo(); w.color = el.dataset.c; scheduleSave(); renderWireInsp(); }));
  $('#straight').onclick = () => { pushUndo(); w.pts = []; scheduleSave(); };
  $('#delBtn').onclick = deleteSel;
}

function renderLab() {
  const m = project.meta || {};
  insp.innerHTML = `<h2>${esc(m.title || 'Your bench')}</h2>
  ${m.about ? `<p>${esc(m.about)}</p>` : ''}
  ${m.tasks?.length ? `<h3>Practice tasks</h3><ol>${m.tasks.map((t) => `<li>${esc(t)}</li>`).join('')}</ol>` : ''}
  <h3>Quick start</h3>
  <ul class="small">
    <li>Drag parts from the left. Click a <b>pin</b>, then another pin, to run a wire.</li>
    <li>Click a part to select it and edit it here. Select the <b>FPGA board</b> to write Verilog and program it.</li>
    <li>Hover any pin to see its level. Watch for <span style="color:var(--danger)">red X</span> shorts.</li>
    <li>Load other guided labs from the menu at the top. Your bench saves automatically in this browser.</li>
  </ul>
  <div class="row"><button class="btn" id="helpBtn2">Full help</button><button class="btn danger" id="clearBtn">Clear bench</button></div>`;
  $('#helpBtn2').onclick = () => { $('#help').hidden = false; };
  $('#clearBtn').onclick = () => {
    if (!project.comps.length || confirm('Remove every part and wire from the bench?')) { pushUndo(); project.comps = []; project.wires = []; project.meta = { title: 'Your bench' }; topo(); renderLab(); }
  };
}

// FPGA editor
function fpgaHtml(c) {
  const r = sim.rt(c);
  const st = r.inst ? `<span class="chip ok">● programmed: ${esc(r.design?.name)}</span>` : r.prog && !r.prog.ok ? '<span class="chip err">● not programmed (error)</span>' : '<span class="chip">○ blank</span>';
  const B = BOARDS[c.type];
  return `<div class="field"><label>${B.clkLabel}</label><input id="clkHz" type="number" min="0.1" max="${B.maxClk}" step="0.1" value="${c.props.clk}"></div>
  ${c.type === 'nexys' ? '<p class="muted small">The real board runs at 100 MHz. The simulator slows it down to this rate, so scale clock dividers down (the labs show both values).</p>' : ''}
  <div class="row" style="align-items:center">${st}<span class="grow"></span><button class="btn icon" id="wideBtn" title="Wider editor">${inspWide ? '⇥' : '⇤'}</button></div>
  <div class="tabs"><button data-t="code"${fpgaTab === 'code' ? ' class="on"' : ''}>top.v</button><button data-t="pins"${fpgaTab === 'pins' ? ' class="on"' : ''}>${B.fileName}</button><button data-t="ref"${fpgaTab === 'ref' ? ' class="on"' : ''}>board pins</button></div>
  <div id="edWrap" class="editor"${fpgaTab === 'ref' ? ' hidden' : ''}><pre class="gutter" id="gutter"></pre><textarea id="ed" spellcheck="false" autocomplete="off" autocapitalize="off"></textarea></div>
  <div id="refWrap"${fpgaTab === 'ref' ? '' : ' hidden'}></div>
  <div class="row"><button class="btn primary" id="progBtn" title="⌘/Ctrl + Enter">⚡ Program FPGA</button><button class="btn" id="autoBtn" title="Write a pin file from your port names">Auto-map pins</button><button class="btn" id="eraseBtn">Erase</button></div>
  <div class="log" id="plog"></div>
  <div class="console" id="vcon" hidden></div>`;
}
function bindFpga(c) {
  const r = sim.rt(c);
  const ed = $('#ed'), gut = $('#gutter');
  let errLines = new Set();
  const key = () => (fpgaTab === 'pins' ? 'pins' : 'code');
  const syncGutter = () => {
    const n = ed.value.split('\n').length;
    let s = '';
    for (let i = 1; i <= n; i++) s += errLines.has(i) ? `<span class="e">${i}</span>\n` : i + '\n';
    gut.innerHTML = s;
    gut.scrollTop = ed.scrollTop;
  };
  const markErrors = () => {
    errLines = new Set();
    const p = r.prog;
    if (p && !p.ok && ((p.stage === 'pins') === (fpgaTab === 'pins'))) for (const e of p.errors) errLines.add(e.line);
    syncGutter();
  };
  const showLog = () => {
    const p = r.prog, log = $('#plog');
    if (!log) return;
    if (!p) { log.innerHTML = '<div class="w">Not programmed yet. Press ⚡ Program FPGA.</div>'; return; }
    let h = '';
    if (p.ok) h += `<div class="o">✔ ${esc(p.name)} loaded · ${p.ports} ports · ${p.maps} pin mappings</div>`;
    else for (const e of p.errors) h += `<div class="e" data-line="${e.line}" data-stage="${p.stage}">✖ ${p.stage === 'pins' ? BOARDS[c.type].fileName : 'top.v'}${e.line ? ':' + e.line : ''}: ${esc(e.msg)}</div>`;
    for (const w of p.warnings || []) h += `<div class="w">⚠ ${esc(w)}</div>`;
    log.innerHTML = h;
    log.querySelectorAll('.e[data-line]').forEach((el) => el.addEventListener('click', () => {
      const want = el.dataset.stage === 'pins' ? 'pins' : 'code';
      if (fpgaTab !== want) { fpgaTab = want; renderInspector(); }
      jumpTo(+el.dataset.line);
    }));
  };
  const jumpTo = (line) => {
    const e2 = $('#ed');
    if (!e2 || !line) return;
    const lines = e2.value.split('\n');
    let start = 0;
    for (let i = 0; i < line - 1 && i < lines.length; i++) start += lines[i].length + 1;
    e2.focus();
    e2.setSelectionRange(start, start + (lines[line - 1] || '').length);
    e2.scrollTop = Math.max(0, (line - 6) * 18);
  };
  if (ed) {
    ed.value = c.props[key()] || '';
    ed.addEventListener('input', () => { c.props[key()] = ed.value; scheduleSave(); syncGutter(); });
    ed.addEventListener('scroll', () => { gut.scrollTop = ed.scrollTop; });
    ed.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        const s = ed.selectionStart;
        ed.setRangeText('  ', s, ed.selectionEnd, 'end');
        ed.dispatchEvent(new Event('input'));
      } else if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) {
        const s = ed.selectionStart;
        const lineStart = ed.value.lastIndexOf('\n', s - 1) + 1;
        const indent = ed.value.slice(lineStart).match(/^[ \t]*/)[0];
        e.preventDefault();
        ed.setRangeText('\n' + indent, s, ed.selectionEnd, 'end');
        ed.dispatchEvent(new Event('input'));
      }
    });
    markErrors();
  }
  if (fpgaTab === 'ref') renderPinRef(c);
  showLog();
  insp._fpgaVer = r.ver;
  insp._showLog = () => { showLog(); markErrors(); };

  insp.querySelectorAll('.tabs [data-t]').forEach((b) => b.addEventListener('click', () => { fpgaTab = b.dataset.t; renderInspector(); }));
  $('#wideBtn').onclick = () => { inspWide = !inspWide; renderInspector(); };
  $('#clkHz').addEventListener('change', (e) => {
    pushUndo();
    c.props.clk = Math.max(0.1, Math.min(BOARDS[c.type].maxClk, +e.target.value || 1));
    sim.retime(c); scheduleSave();
  });
  $('#progBtn').onclick = () => {
    const res = programFPGA(c, r);
    c.props.programmed = res.ok;
    if (res.ok) sim.retime(c);
    sim.propagate();
    scheduleSave();
    if (!res.ok && ((res.stage === 'pins') !== (fpgaTab === 'pins')) && fpgaTab !== 'ref') {
      fpgaTab = res.stage === 'pins' ? 'pins' : 'code';
      renderInspector();
      jumpTo(res.errors[0]?.line);
    } else {
      renderInspector();
      if (!res.ok) jumpTo(res.errors[0]?.line);
    }
  };
  $('#autoBtn').onclick = () => {
    const res = compile(c.props.code || '');
    if (!res.ok) { r.prog = { ok: false, stage: 'code', errors: res.errors, warnings: [] }; r.ver = (r.ver || 0) + 1; fpgaTab = 'code'; renderInspector(); return; }
    if (c.props.pins.trim() && !confirm(`Replace the current ${BOARDS[c.type].fileName} with an auto-generated one?`)) return;
    c.props.pins = BOARDS[c.type].autoPins(res.design);
    fpgaTab = 'pins';
    scheduleSave();
    renderInspector();
  };
  $('#eraseBtn').onclick = () => {
    r.inst = null; r.prog = null; r.design = null; r.pinPorts = {}; r.drivenIO = new Set(); r.ver = (r.ver || 0) + 1;
    c.props.programmed = false;
    sim.propagate(); scheduleSave(); renderInspector();
  };
}
function renderPinRef(c) {
  const r = sim.rt(c);
  const rows = BOARDS[c.type].refRows(c);
  $('#refWrap').innerHTML = `<p class="muted small">Every pin the constraint file can use${c.type === 'nexys' ? ' (board name and FPGA package pin, from the Nexys A7-100T Master XDC)' : ''}, and what your design connects to it.</p>
  <table class="pintable">${rows.map(([n, pkg, desc]) => `<tr><td>${n}</td>${c.type === 'nexys' ? `<td class="pkg">${pkg}</td>` : ''}<td>${r.pinPorts?.[n] ? `<b>${esc(r.pinPorts[n])}</b>` : `<span class="muted">${esc(desc)}</span>`}</td></tr>`).join('')}</table>`;
}
function updateFpgaLive() {
  if (sel?.k !== 'comp') return;
  const c = byId(sel.id);
  if (!isFpga(c)) return;
  const r = sim.rt(c);
  if (insp._fpgaVer !== r.ver) { insp._fpgaVer = r.ver; insp._showLog?.(); }
  const con = $('#vcon');
  if (con) {
    const log = r.inst?.log || [];
    if (log.length) {
      con.hidden = false;
      const txt = log.slice(-60).join('\n');
      if (con._t !== txt) { con.textContent = txt; con._t = txt; con.scrollTop = 1e9; }
    } else con.hidden = true;
  }
}

// ───────────────────────────── logic analyzer panel ─────────────────────────────
const cv = $('#la'), cx2 = cv.getContext('2d');
function drawAnalyzer() {
  if ($('#laPanel').classList.contains('collapsed')) return;
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth, Hh = cv.clientHeight;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(Hh * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(Hh * dpr); }
  cx2.setTransform(dpr, 0, 0, dpr, 0, 0);
  cx2.fillStyle = '#080b0f'; cx2.fillRect(0, 0, W, Hh);
  const selC = sel?.k === 'comp' ? byId(sel.id) : null;
  const an = selC?.type === 'analyzer' ? selC : project.comps.find((c) => c.type === 'analyzer');
  const src = $('#laSource');
  if (!an) {
    if (src.textContent) src.textContent = '';
    cx2.fillStyle = '#5c6878'; cx2.font = '13px system-ui'; cx2.textAlign = 'center';
    cx2.fillText('Add a Logic analyzer part (Test gear) and wire its CH0–CH7 pins to signals to see waveforms here.', W / 2, Hh / 2);
    return;
  }
  const label = `— ${an.props.label || 'Analyzer'}`;
  if (src.textContent !== label) src.textContent = label;
  const S = sim.rt(an).s || [];
  const names = (an.props.names || '').split(',').map((x) => x.trim());
  const span = laDiv * 10;
  const t1 = laFrozen ?? sim.time, t0 = t1 - span;
  const LW = 64, rowH = (Hh - 18) / 8, PW = W - LW - 8;
  const xOf = (t) => LW + ((t - t0) / span) * PW;
  cx2.strokeStyle = '#18202a'; cx2.lineWidth = 1;
  cx2.font = '10px ui-monospace, Menlo, monospace'; cx2.textAlign = 'center'; cx2.fillStyle = '#4d5866';
  for (let i = 0; i <= 10; i++) {
    const x = LW + (i / 10) * PW;
    cx2.beginPath(); cx2.moveTo(x, 0); cx2.lineTo(x, Hh - 14); cx2.stroke();
    if (i % 2 === 0) { const t = t0 + i * laDiv; if (t >= 0) cx2.fillText(fmtT(t), x, Hh - 3); }
  }
  let lo = 0, hi = S.length - 1, start = 0;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (S[m].t <= t0) { start = m; lo = m + 1; } else hi = m - 1; }
  const colors = ['#f5d90a', '#3fe07a', '#3e8ef7', '#a16ee8', '#f76b15', '#e8e8e8', '#e5484d', '#30c9c9'];
  for (let ch = 0; ch < 8; ch++) {
    const yT = 4 + ch * rowH, yH = yT + 4, yL = yT + rowH - 5;
    cx2.textAlign = 'left'; cx2.fillStyle = '#8b97a6';
    cx2.fillText((names[ch] || 'CH' + ch).slice(0, 9), 6, yT + rowH / 2 + 3);
    if (!S.length) continue;
    let floating = true;
    for (let i = start; i < S.length && S[i].t <= t1; i++) if (!((S[i].z >> ch) & 1)) { floating = false; break; }
    if (floating) { // not connected / undriven: faint dashed mid-line
      cx2.strokeStyle = '#2a333f'; cx2.lineWidth = 1; cx2.setLineDash([4, 4]);
      cx2.beginPath(); cx2.moveTo(LW, (yH + yL) / 2); cx2.lineTo(LW + PW, (yH + yL) / 2); cx2.stroke();
      cx2.setLineDash([]);
      continue;
    }
    cx2.strokeStyle = colors[ch]; cx2.lineWidth = 1.5;
    cx2.beginPath();
    let first = true, py = 0;
    for (let i = start; i < S.length; i++) {
      const s = S[i];
      if (s.t > t1) break;
      const x = Math.max(LW, xOf(s.t));
      const z = (s.z >> ch) & 1, v = (s.v >> ch) & 1;
      const y = z ? (yH + yL) / 2 : v ? yH : yL;
      if (first) { cx2.moveTo(x, y); first = false; } else { cx2.lineTo(x, py); cx2.lineTo(x, y); }
      py = y;
    }
    if (!first) cx2.lineTo(xOf(t1), py);
    cx2.stroke();
  }
}
const fmtT = (t) => (laDiv < 0.01 ? (t * 1000).toFixed(0) + 'ms' : laDiv < 1 ? t.toFixed(laDiv < 0.1 ? 2 : 1) + 's' : t.toFixed(0) + 's');

// ───────────────────────────── audio (buzzers) ─────────────────────────────
let audio = null;
function updateAudio() {
  if (!soundOn || !audio) return;
  const on = running && project.comps.some((c) => c.type === 'buzzer' && buzzerOn(c, sim));
  audio.gain.gain.setTargetAtTime(on ? 0.05 : 0, audio.ctx.currentTime, 0.01);
}

// ───────────────────────────── toolbar ─────────────────────────────
function toggleRun() {
  running = !running;
  $('#runBtn').textContent = running ? '⏸ Pause' : '▶ Run';
  $('#runBtn').classList.toggle('on', !running);
}
function stepSim() { if (running) toggleRun(); sim.step(); }

function buildToolbar() {
  $('#runBtn').onclick = toggleRun;
  $('#stepBtn').onclick = stepSim;
  $('#resetBtn').onclick = () => { sim.reset(); laFrozen = null; $('#laFreeze').classList.remove('on'); };
  $('#speed').onchange = (e) => { speed = +e.target.value; };
  $('#undoBtn').onclick = undo;
  $('#redoBtn').onclick = redo;
  $('#zoomIn').onclick = () => { const r = svg.getBoundingClientRect(); zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1.25); };
  $('#zoomOut').onclick = () => { const r = svg.getBoundingClientRect(); zoomAt(r.left + r.width / 2, r.top + r.height / 2, 0.8); };
  $('#fitBtn').onclick = fit;
  $('#helpBtn').onclick = () => { $('#help').hidden = false; };
  $('#helpClose').onclick = () => { $('#help').hidden = true; };
  $('#help').addEventListener('click', (e) => { if (e.target.id === 'help') $('#help').hidden = true; });

  const wc = $('#wireColors');
  wc.innerHTML = `<button class="swatch auto sel" data-c="auto" title="Automatic (red for power, black for ground)"></button>` +
    Object.entries(WIRE_COLORS).map(([k, v]) => `<button class="swatch" data-c="${k}" style="background:${v}" title="${k}"></button>`).join('');
  wc.addEventListener('click', (e) => {
    const b = e.target.closest('[data-c]');
    if (!b) return;
    wireColor = b.dataset.c;
    wc.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('sel', s === b));
  });

  const labs = $('#labs');
  labs.innerHTML = `<option value="">📚 Load a lab…</option>` + EXAMPLES.map((x) => `<option value="${x.id}">${esc(x.title)}</option>`).join('');
  labs.onchange = () => {
    const ex = EXAMPLES.find((x) => x.id === labs.value);
    labs.value = '';
    if (!ex) return;
    if (project.comps.length && !confirm(`Load "${ex.title}"? This replaces the current bench. Use Save first if you want to keep it.`)) return;
    loadProject(ex.build());
  };

  $('#soundBtn').onclick = () => {
    soundOn = !soundOn;
    if (soundOn && !audio) {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.type = 'square'; osc.frequency.value = 2200; gain.gain.value = 0;
      osc.connect(gain).connect(ctx.destination); osc.start();
      audio = { ctx, gain };
    }
    if (audio) { if (soundOn) audio.ctx.resume(); else audio.gain.gain.value = 0; }
    $('#soundBtn').textContent = soundOn ? '🔊 Sound' : '🔇 Sound';
    $('#soundBtn').classList.toggle('on', soundOn);
  };

  $('#exportBtn').onclick = () => {
    const blob = new Blob([JSON.stringify(JSON.parse(snapshot()), null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (project.meta?.title || 'bench').replace(/[^\w-]+/g, '-').replace(/^-|-$/g, '').toLowerCase() + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  $('#importBtn').onclick = () => $('#importFile').click();
  $('#importFile').onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try { loadProject(JSON.parse(await f.text())); } catch (err) { alert('That file is not a valid bench: ' + err.message); }
  };

  $('#laToggle').onclick = () => {
    const p = $('#laPanel');
    p.classList.toggle('collapsed');
    $('#laToggle').textContent = p.classList.contains('collapsed') ? '▸' : '▾';
  };
  $('#laDiv').onchange = (e) => { laDiv = +e.target.value; };
  $('#laFreeze').onclick = () => {
    laFrozen = laFrozen === null ? sim.time : null;
    $('#laFreeze').classList.toggle('on', laFrozen !== null);
  };
  $('#laClear').onclick = () => { for (const c of project.comps) if (c.type === 'analyzer') sim.rt(c).s = []; };
}

// ───────────────────────────── main loop ─────────────────────────────
let lastT = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - lastT) / 1000);
  lastT = now;
  if (running) sim.advance(dt * speed);
  renderComps();
  renderWires();
  renderOverlay();
  drawAnalyzer();
  updateStatus();
  updateAudio();
  updateFpgaLive();
  requestAnimationFrame(frame);
}

function boot() {
  buildPalette();
  buildToolbar();
  applyView();
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORE) || 'null'); } catch { saved = null; }
  const want = new URLSearchParams(location.search).get('lab');
  const lab = want && EXAMPLES.find((e) => e.id === want);
  if (lab) { loadProject(lab.build()); history.replaceState(null, '', location.pathname); }
  else if (saved && saved.comps) loadProject(saved);
  else loadProject(EXAMPLES.find((e) => e.id === 'counter').build());
  requestAnimationFrame(frame);
}
boot();

// small hook so automated browser checks can drive the app
window.__wirelab = { sim, get project() { return project; }, loadLab: (id) => loadProject(EXAMPLES.find((e) => e.id === id).build()) };
