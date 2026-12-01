// sim.js — turns parts + wires into electrical nets and runs the digital simulation.
// Levels: 0 = L, 1 = H, 2 = Z (nothing drives the net), 3 = X (two drivers disagree → short).
import { TYPES, L, H, Z, X } from './components.js';

export class Sim {
  constructor() { this.clear(); }

  clear() {
    this.time = 0;
    this.rtm = new Map();     // comp id → runtime object (not saved)
    this.drv = new Map();     // pin key → level this pin drives
    this.nets = [];
    this.netOf = new Map();   // pin key → net
    this.comps = [];
    this.clocks = [];
    this.oscillating = false;
    this.slow = false;
    this.shorts = 0;
  }

  rt(c) { let r = this.rtm.get(c.id); if (!r) { r = {}; this.rtm.set(c.id, r); } return r; }
  lv(c, p) { const n = this.netOf.get(c.id + ':' + p); return n ? n.v : Z; }
  out(c, p, l) { const k = c.id + ':' + p; if (this.drv.get(k) !== l) { this.drv.set(k, l); this.changed = true; } }
  isConnected(c, p) { const n = this.netOf.get(c.id + ':' + p); return !!n && n.keys.length > 1; }
  netHasType(c, p, type) { const n = this.netOf.get(c.id + ':' + p); return !!n && n.types.has(type); }
  netSize(c, p) { const n = this.netOf.get(c.id + ':' + p); return n ? n.keys.length : 0; }

  rebuild(project) {
    const comps = (this.comps = project.comps);
    const ids = new Set(comps.map((c) => c.id));
    for (const id of [...this.rtm.keys()]) if (!ids.has(id)) this.rtm.delete(id);

    const parent = new Map(), info = new Map();
    const find = (k) => {
      let r = k;
      while (parent.get(r) !== r) r = parent.get(r);
      while (parent.get(k) !== r) { const n = parent.get(k); parent.set(k, r); k = n; }
      return r;
    };
    const union = (a, b) => {
      if (!parent.has(a) || !parent.has(b)) return;
      const ra = find(a), rb = find(b);
      if (ra !== rb) parent.set(ra, rb);
    };
    for (const c of comps) {
      const T = TYPES[c.type];
      for (const p of T.pins) { const k = c.id + ':' + p.n; parent.set(k, k); info.set(k, { c, p }); }
      for (const g of T.groups?.(c) || []) for (let i = 1; i < g.length; i++) union(c.id + ':' + g[0], c.id + ':' + g[i]);
    }
    for (const w of project.wires) union(w.a.c + ':' + w.a.p, w.b.c + ':' + w.b.p);

    const byRoot = new Map();
    for (const k of parent.keys()) {
      const r = find(k);
      let n = byRoot.get(r);
      if (!n) { n = { keys: [], drivers: [], types: new Set(), v: Z }; byRoot.set(r, n); }
      const { c, p } = info.get(k);
      n.keys.push(k);
      n.types.add(c.type);
      if (p.d === 'out' || p.d === 'io') n.drivers.push(k);
    }
    this.nets = [...byRoot.values()];
    this.netOf = new Map();
    for (const n of this.nets) for (const k of n.keys) this.netOf.set(k, n);
    for (const k of [...this.drv.keys()]) if (!parent.has(k)) this.drv.delete(k);

    for (const c of comps) TYPES[c.type].init?.(c, this.rt(c), this);
    this.clocks = comps.filter((c) => TYPES[c.type].clockHz);
    for (const c of this.clocks) { const r = this.rt(c); if (!r.clk) r.clk = { level: 0, next: this.time + this.half(c) }; }
    this.propagate();
  }

  half(c) { const hz = TYPES[c.type].clockHz(c); return hz > 0 ? 0.5 / Math.min(hz, 100000) : Infinity; }
  retime(c) { const r = this.rt(c); if (r.clk) r.clk.next = this.time + this.half(c); }

  resolve() {
    for (const n of this.nets) {
      let v = Z;
      for (const k of n.drivers) {
        const d = this.drv.get(k);
        if (d === undefined || d === Z) continue;
        if (d === X) { v = X; break; }
        if (v === Z) v = d;
        else if (v !== d) { v = X; break; }
      }
      n.v = v;
    }
  }

  settle() {
    for (let i = 0; i < 64; i++) {
      this.resolve();
      this.changed = false;
      for (const c of this.comps) TYPES[c.type].evaluate?.(c, this);
      if (!this.changed) return true;
    }
    this.oscillating = true;
    this.resolve();
    return false;
  }

  // settle combinational logic, then fire clock edges (two-phase so every flip-flop
  // samples its D input before any of them changes), repeat until quiet.
  propagate() {
    this.oscillating = false;
    for (let k = 0; k < 64; k++) {
      this.settle();
      const edged = [];
      for (const c of this.comps) { const T = TYPES[c.type]; if (T.prepareEdge && T.prepareEdge(c, this)) edged.push(c); }
      if (!edged.length) break;
      for (const c of edged) TYPES[c.type].commitEdge?.(c, this);
    }
    this.shorts = 0;
    for (const n of this.nets) if (n.v === X) this.shorts++;
    for (const c of this.comps) TYPES[c.type].sample?.(c, this);
  }

  nextEventTime() {
    let t = Infinity;
    for (const c of this.clocks) { const r = this.rt(c); if (r.clk.next < t) t = r.clk.next; }
    return t;
  }
  fire(t) {
    this.time = t;
    for (const c of this.clocks) {
      const r = this.rt(c).clk;
      if (r.next <= t + 1e-12) {
        r.level ^= 1;
        r.next += this.half(c);
        if (r.next <= t) r.next = t + this.half(c);
      }
    }
    this.propagate();
  }

  advance(dt) {
    const target = this.time + dt;
    let n = 0;
    this.slow = false;
    const t0 = performance.now();
    for (;;) {
      const t = this.nextEventTime();
      if (t > target) break;
      this.fire(t);
      // cap the work per call so a fast clock can't freeze the page
      if (++n > 3000 || ((n & 63) === 0 && performance.now() - t0 > 30)) {
        this.slow = true;
        for (const c of this.clocks) { const r = this.rt(c).clk; if (r.next < target) r.next = target + this.half(c); }
        break;
      }
    }
    this.time = target;
  }

  step() { const t = this.nextEventTime(); if (t < Infinity) this.fire(t); }

  reset() {
    this.time = 0;
    for (const c of this.comps) {
      const r = this.rt(c);
      TYPES[c.type].reset?.(c, r, this);
      if (r.clk) r.clk = { level: 0, next: this.half(c) };
    }
    this.propagate();
  }
}
