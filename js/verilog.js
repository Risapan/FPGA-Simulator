// verilog.js — a small Verilog-2001 (+ a little SystemVerilog) subset compiler and
// a 2-state, cycle-based interpreter. Values are unsigned, up to 32 bits wide.
// No DOM access, so it also runs under Node for the test suite.

export class VErr extends Error {
  constructor(msg, line) { super(msg); this.line = line; }
}

export const mask = (v, w) => (w >= 32 ? v >>> 0 : (v >>> 0) & (2 ** w - 1));
const parity = (v) => { v >>>= 0; let p = 0; while (v) { p ^= v & 1; v >>>= 1; } return p; };
const pos = (s, i) => (s.msb >= s.lsb ? i - s.lsb : s.lsb - i);

// ───────────────────────────── lexer ─────────────────────────────
const KW = new Set(('module endmodule input output inout wire reg logic integer parameter localparam ' +
  'assign always always_ff always_comb always_latch initial begin end if else case casez casex endcase ' +
  'default for posedge negedge or signed unsigned genvar generate endgenerate function endfunction task endtask').split(' '));
const OPS3 = ['<<<', '>>>', '===', '!=='];
const OPS2 = ['<=', '>=', '==', '!=', '&&', '||', '<<', '>>', '~&', '~|', '~^', '^~', '+:', '-:', '**'];
const OPS1 = '()[]{};:,.#@?=+-*/%&|^~!<>';

function sizedNum(m, line) {
  const size = m[1] ? parseInt(m[1].replace(/_/g, ''), 10) : 32;
  if (!(size >= 1 && size <= 32)) throw new VErr(`Literal width ${size} is not supported (1–32 bits)`, line);
  const base = m[3].toLowerCase();
  const digits = m[4].replace(/_/g, '');
  let val = 0n, dc = 0n;
  if (base === 'd') {
    if (/[^0-9]/.test(digits)) throw new VErr(`Bad decimal literal '${m[0]}'`, line);
    val = BigInt(digits);
  } else {
    const bits = base === 'b' ? 1 : base === 'o' ? 3 : 4;
    const radix = 2 ** bits;
    for (const ch of digits) {
      val <<= BigInt(bits); dc <<= BigInt(bits);
      if (/[xXzZ?]/.test(ch)) dc |= BigInt(radix - 1);
      else {
        const d = parseInt(ch, radix);
        if (Number.isNaN(d)) throw new VErr(`Digit '${ch}' is not valid in '${m[0]}'`, line);
        val |= BigInt(d);
      }
    }
  }
  return { t: 'num', v: Number(BigInt.asUintN(size, val)), w: size, dc: Number(BigInt.asUintN(size, dc)), line };
}

function lex(src) {
  const toks = [];
  let i = 0, line = 1;
  const n = src.length;
  const reId = /[A-Za-z_][A-Za-z0-9_$]*/y, reSys = /\$[A-Za-z0-9_$]+/y;
  const reSized = /(\d[\d_]*)?\s*'\s*([sS]?)([bBoOdDhH])\s*([0-9a-fA-FxXzZ_?]+)/y;
  const reDec = /\d[\d_]*/y, reStr = /"(?:[^"\\\n]|\\.)*"/y;
  while (i < n) {
    const c = src[i];
    if (c === '\n') { line++; i++; continue; }
    if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') line++; i++; }
      i += 2; continue;
    }
    if (c === '`') { while (i < n && src[i] !== '\n') i++; continue; } // `timescale, `define … ignored
    let m;
    if ((c >= '0' && c <= '9') || c === "'") {
      reSized.lastIndex = i;
      if ((m = reSized.exec(src))) { toks.push(sizedNum(m, line)); i = reSized.lastIndex; continue; }
      reDec.lastIndex = i;
      if ((m = reDec.exec(src))) {
        toks.push({ t: 'num', v: Number(m[0].replace(/_/g, '')) % 2 ** 32, w: 32, dc: 0, line });
        i = reDec.lastIndex; continue;
      }
      throw new VErr(`Bad number near '${src.slice(i, i + 8)}'`, line);
    }
    if (c === '$') {
      reSys.lastIndex = i;
      if ((m = reSys.exec(src))) { toks.push({ t: 'sys', v: m[0], line }); i = reSys.lastIndex; continue; }
    }
    if (c === '"') {
      reStr.lastIndex = i;
      if ((m = reStr.exec(src))) { toks.push({ t: 'str', v: JSON.parse(m[0]), line }); i = reStr.lastIndex; continue; }
      throw new VErr('Unterminated string', line);
    }
    reId.lastIndex = i;
    if ((m = reId.exec(src))) {
      toks.push({ t: KW.has(m[0]) ? 'kw' : 'id', v: m[0], line });
      i = reId.lastIndex; continue;
    }
    const s3 = src.substr(i, 3), s2 = src.substr(i, 2);
    if (OPS3.includes(s3)) { toks.push({ t: 'op', v: s3, line }); i += 3; continue; }
    if (OPS2.includes(s2)) { toks.push({ t: 'op', v: s2, line }); i += 2; continue; }
    if (OPS1.includes(c)) { toks.push({ t: 'op', v: c, line }); i++; continue; }
    throw new VErr(`Unexpected character '${c}'`, line);
  }
  return toks;
}

// ───────────────────────────── parser ─────────────────────────────
const PREC = {
  '||': 1, '&&': 2, '|': 3, '^': 4, '~^': 4, '^~': 4, '&': 5,
  '==': 6, '!=': 6, '===': 6, '!==': 6, '<': 7, '<=': 7, '>': 7, '>=': 7,
  '<<': 8, '>>': 8, '<<<': 8, '>>>': 8, '+': 9, '-': 9, '*': 10, '/': 10, '%': 10, '**': 11,
};
const UNARY = ['!', '~', '-', '+', '&', '|', '^', '~&', '~|', '~^', '^~'];

function parseAll(toks) {
  let p = 0;
  const lastLine = toks.length ? toks[toks.length - 1].line : 1;
  const peek = (o = 0) => toks[p + o] || { t: 'eof', v: '<end of file>', line: lastLine };
  const next = () => { const t = peek(); p++; return t; };
  const is = (v) => { const t = peek(); return (t.t === 'op' || t.t === 'kw') && t.v === v; };
  const accept = (v) => (is(v) ? (p++, true) : false);
  const expect = (v, what) => {
    if (!accept(v)) {
      const t = peek();
      // a missing ';' or ')' belongs to the line before the token we tripped over
      const line = (v === ';' || v === ')') && p > 0 && toks[p - 1].line < t.line ? toks[p - 1].line : t.line;
      throw new VErr(`Expected '${v}'${what ? ' ' + what : ''} but found '${t.v}'`, line);
    }
  };
  const ident = () => {
    const t = peek();
    if (t.t !== 'id') throw new VErr(`Expected a name but found '${t.v}'`, t.line);
    p++; return t;
  };

  let M = null; // module being parsed

  function constEval(n) {
    switch (n.k) {
      case 'num': return n.v;
      case 'id':
        if (M.params.has(n.name)) return M.params.get(n.name);
        throw new VErr(`'${n.name}' must be a constant (parameter or number) here`, n.line);
      case 'un': return unop(n.op, constEval(n.a), 32, 32);
      case 'bin': return binop(n.op, constEval(n.a), constEval(n.b), 32);
      case 'tern': return constEval(n.c) ? constEval(n.a) : constEval(n.b);
      default: throw new VErr('Expected a constant expression', n.line);
    }
  }

  function parseRange() {
    const t = peek();
    expect('[');
    const msb = constEval(parseExpr());
    expect(':', 'in range');
    const lsb = constEval(parseExpr());
    expect(']');
    if (Math.abs(msb - lsb) + 1 > 32) throw new VErr(`Signals wider than 32 bits are not supported ([${msb}:${lsb}])`, t.line);
    return { msb, lsb };
  }

  function declare(tok, { dir = null, isReg = false, range = null }) {
    const name = tok.v;
    const ex = M.sigs.get(name);
    if (ex) {
      if ((ex.dir && !dir) || (!ex.dir && dir)) { // e.g. `output [3:0] q;` + `reg [3:0] q;`
        if (dir) ex.dir = dir;
        if (isReg) ex.isReg = true;
        if (range) {
          if (ex.hasRange && (ex.msb !== range.msb || ex.lsb !== range.lsb))
            throw new VErr(`'${name}' is declared with two different widths`, tok.line);
          Object.assign(ex, range, { width: Math.abs(range.msb - range.lsb) + 1, hasRange: true });
        }
        return ex;
      }
      throw new VErr(`'${name}' is declared twice (first on line ${ex.line})`, tok.line);
    }
    const r = range || { msb: 0, lsb: 0 };
    const s = { name, dir, isReg, msb: r.msb, lsb: r.lsb, width: Math.abs(r.msb - r.lsb) + 1, hasRange: !!range, line: tok.line, order: M.sigs.size };
    M.sigs.set(name, s);
    return s;
  }

  // expressions
  function parseExpr() {
    const c = parseBin(1);
    if (accept('?')) {
      const a = parseExpr();
      expect(':', "in '? :' expression");
      const b = parseExpr();
      return { k: 'tern', c, a, b, line: c.line };
    }
    return c;
  }
  function parseBin(min) {
    let left = parseUnary();
    for (;;) {
      const t = peek();
      if (t.t !== 'op') break;
      const pr = PREC[t.v];
      if (pr === undefined || pr < min) break;
      next();
      const right = parseBin(pr + 1);
      left = { k: 'bin', op: t.v, a: left, b: right, line: t.line };
    }
    return left;
  }
  function parseUnary() {
    const t = peek();
    if (t.t === 'op' && UNARY.includes(t.v)) { next(); return { k: 'un', op: t.v, a: parseUnary(), line: t.line }; }
    return parsePrimary();
  }
  function parseSelect(node) {
    if (!accept('[')) return node;
    const a = parseExpr();
    if (accept(':')) { const b = parseExpr(); expect(']'); return { k: 'part', name: node.name, h: a, l: b, line: node.line }; }
    if (is('+:') || is('-:')) {
      const up = next().v === '+:';
      const w = parseExpr(); expect(']');
      return { k: 'ipart', name: node.name, base: a, wexp: w, up, line: node.line };
    }
    expect(']');
    return { k: 'bit', name: node.name, i: a, line: node.line };
  }
  function parsePrimary() {
    const t = next();
    if (t.t === 'num') return { k: 'num', v: t.v, w: t.w, dc: t.dc, line: t.line };
    if (t.t === 'op' && t.v === '(') { const e = parseExpr(); expect(')'); return e; }
    if (t.t === 'op' && t.v === '{') {
      const first = parseExpr();
      if (accept('{')) {
        const parts = [parseExpr()];
        while (accept(',')) parts.push(parseExpr());
        expect('}'); expect('}');
        return { k: 'rep', n: first, parts, line: t.line };
      }
      const parts = [first];
      while (accept(',')) parts.push(parseExpr());
      expect('}');
      return { k: 'cat', parts, line: t.line };
    }
    if (t.t === 'sys') {
      if (t.v === '$signed' || t.v === '$unsigned') { expect('('); const e = parseExpr(); expect(')'); return e; }
      throw new VErr(`System function '${t.v}' is not supported in expressions`, t.line);
    }
    if (t.t === 'id') return parseSelect({ k: 'id', name: t.v, line: t.line });
    throw new VErr(`Unexpected '${t.v}' in expression`, t.line);
  }

  // statements
  function parseLValue() {
    const t = peek();
    if (accept('{')) {
      const parts = [parseLValue()];
      while (accept(',')) parts.push(parseLValue());
      expect('}');
      return { k: 'lcat', parts, line: t.line };
    }
    if (t.t !== 'id') throw new VErr(`Expected a signal name to assign to, found '${t.v}'`, t.line);
    next();
    return parseSelect({ k: 'id', name: t.v, line: t.line });
  }
  function parseAssign() {
    const t = peek();
    const lv = parseLValue();
    let nb = false;
    if (accept('<=')) nb = true;
    else if (!accept('=')) throw new VErr(`Expected '=' or '<=' after '${t.v}'`, peek().line);
    return { k: 'asg', lv, rhs: parseExpr(), nb, line: t.line };
  }
  function parseStmt() {
    const t = peek();
    if (accept('begin')) {
      if (accept(':')) ident();
      const body = [];
      while (!accept('end')) {
        if (peek().t === 'eof') throw new VErr("Missing 'end' for this 'begin'", t.line);
        body.push(parseStmt());
      }
      return { k: 'blk', body };
    }
    if (accept('if')) {
      expect('(', "after 'if'");
      const c = parseExpr();
      expect(')', 'to close the if condition');
      const a = parseStmt();
      const b = accept('else') ? parseStmt() : null;
      return { k: 'if', c, a, b, line: t.line };
    }
    if (is('case') || is('casez') || is('casex')) {
      const kind = next().v;
      expect('('); const e = parseExpr(); expect(')');
      const items = [];
      let def = null;
      while (!accept('endcase')) {
        if (peek().t === 'eof') throw new VErr("Missing 'endcase'", t.line);
        if (accept('default')) { accept(':'); def = parseStmt(); continue; }
        const labels = [parseExpr()];
        while (accept(',')) labels.push(parseExpr());
        expect(':', 'after case label');
        items.push({ labels, s: parseStmt() });
      }
      return { k: 'case', kind, e, items, def, line: t.line };
    }
    if (accept('for')) {
      expect('(');
      const init = parseAssign(); expect(';');
      const c = parseExpr(); expect(';');
      const step = parseAssign(); expect(')');
      return { k: 'for', init, c, step, body: parseStmt(), line: t.line };
    }
    if (accept(';')) return { k: 'nop' };
    if (t.t === 'sys') {
      next();
      const args = [];
      if (accept('(')) {
        if (!accept(')')) {
          do { args.push(peek().t === 'str' ? { k: 'str', v: next().v } : parseExpr()); } while (accept(','));
          expect(')');
        }
      }
      expect(';');
      return { k: 'sys', name: t.v, args, line: t.line };
    }
    if (t.t === 'kw' && ['wire', 'reg', 'assign', 'always', 'module', 'endmodule'].includes(t.v))
      throw new VErr(`'${t.v}' can't appear inside a begin/end or always block — did you forget an 'end'?`, t.line);
    const s = parseAssign();
    expect(';', 'at the end of the statement');
    return s;
  }

  function parseItem() {
    const t = peek();
    switch (t.v) {
      case 'input': case 'output': case 'inout': {
        next();
        let isReg = false;
        if (accept('wire')) { /* default */ } else if (accept('reg') || accept('logic')) isReg = true;
        accept('signed');
        const range = is('[') ? parseRange() : null;
        do { declare(ident(), { dir: t.v, isReg, range }); } while (accept(','));
        expect(';');
        return;
      }
      case 'wire': case 'reg': case 'logic': case 'integer': {
        next();
        accept('signed');
        const range = t.v === 'integer' ? { msb: 31, lsb: 0 } : (is('[') ? parseRange() : null);
        do {
          const n = ident();
          if (is('[')) throw new VErr(`Memory arrays like '${n.v}[...]' are not supported`, n.line);
          declare(n, { isReg: t.v !== 'wire', range });
          if (accept('=')) {
            const e = parseExpr();
            const lv = { k: 'id', name: n.v, line: n.line };
            if (t.v === 'wire') M.assigns.push({ lv, rhs: e, line: n.line });
            else M.initials.push({ k: 'asg', lv, rhs: e, nb: false, line: n.line });
          }
        } while (accept(','));
        expect(';');
        return;
      }
      case 'parameter': case 'localparam': {
        next();
        accept('integer');
        if (is('[')) parseRange();
        do { const n = ident(); expect('='); M.params.set(n.v, constEval(parseExpr()) >>> 0); } while (accept(','));
        expect(';');
        return;
      }
      case 'assign': {
        next();
        do {
          const lv = parseLValue();
          expect('=', "in 'assign'");
          M.assigns.push({ lv, rhs: parseExpr(), line: t.line });
        } while (accept(','));
        expect(';', "at the end of 'assign'");
        return;
      }
      case 'always': case 'always_ff': case 'always_comb': case 'always_latch': {
        next();
        const edges = [];
        if (!(t.v === 'always_comb' || (t.v === 'always_latch' && !is('@')))) {
          expect('@', `after '${t.v}'`);
          if (!accept('*')) {
            expect('(');
            if (accept('*')) expect(')');
            else {
              do {
                let edge = null;
                if (accept('posedge')) edge = true; else if (accept('negedge')) edge = false;
                const n = ident();
                if (edge !== null) edges.push({ name: n.v, pos: edge, line: n.line });
              } while (accept('or') || accept(','));
              expect(')', 'to close the sensitivity list');
            }
          }
        }
        const body = parseStmt();
        if (edges.length) M.seqs.push({ edges, body, line: t.line });
        else M.combs.push({ body, line: t.line });
        return;
      }
      case 'initial': next(); M.initials.push(parseStmt()); return;
      case 'genvar': case 'generate': case 'function': case 'task':
        throw new VErr(`'${t.v}' is not supported by this simulator yet`, t.line);
      default:
        if (t.t === 'id' && (peek(1).t === 'id' || peek(1).v === '#'))
          throw new VErr(`Module instances ('${t.v} ${peek(1).v} (...)') aren't supported — put the whole design in one module`, t.line);
        throw new VErr(`Unexpected '${t.v}' inside module '${M.name}'`, t.line);
    }
  }

  function parseModule() {
    expect('module');
    const nameTok = ident();
    M = { name: nameTok.v, line: nameTok.line, params: new Map(), sigs: new Map(), assigns: [], combs: [], seqs: [], initials: [], headerPorts: [] };
    if (accept('#')) {
      expect('(');
      if (!accept(')')) {
        do {
          accept('parameter'); accept('integer');
          if (is('[')) parseRange();
          const n = ident(); expect('=');
          M.params.set(n.v, constEval(parseExpr()) >>> 0);
        } while (accept(','));
        expect(')');
      }
    }
    if (accept('(')) {
      if (!accept(')')) {
        let dir = null, isReg = false, range = null;
        do {
          if (is('input') || is('output') || is('inout')) {
            dir = next().v; isReg = false; range = null;
            if (accept('wire')) { /* */ } else if (accept('reg') || accept('logic')) isReg = true;
            accept('signed');
            if (is('[')) range = parseRange();
            const n = ident();
            declare(n, { dir, isReg, range });
            M.headerPorts.push(n);
          } else {
            const n = ident();
            if (dir) declare(n, { dir, isReg, range });
            M.headerPorts.push(n);
          }
        } while (accept(','));
        expect(')', 'to close the port list');
      }
    }
    expect(';', 'after the module header');
    while (!is('endmodule')) {
      if (peek().t === 'eof') throw new VErr(`Missing 'endmodule' for module '${M.name}'`, peek().line);
      parseItem();
    }
    expect('endmodule');
    return M;
  }

  const mods = [];
  while (peek().t !== 'eof') {
    if (!is('module')) throw new VErr(`Expected 'module' but found '${peek().v}'`, peek().line);
    mods.push(parseModule());
  }
  return mods;
}

// ───────────────────────────── linker ─────────────────────────────
const CMP = new Set(['==', '!=', '===', '!==', '<', '<=', '>', '>=', '&&', '||']);
const SHIFT = new Set(['<<', '>>', '<<<', '>>>']);

function link(M) {
  for (const h of M.headerPorts) {
    const s = M.sigs.get(h.v);
    if (!s || !s.dir) throw new VErr(`Port '${h.v}' is listed in the header but has no input/output declaration`, h.line);
  }
  const sigs = [...M.sigs.values()];
  sigs.forEach((s, i) => { s.idx = i; });
  const getSig = (n) => {
    const s = M.sigs.get(n.name);
    if (!s) {
      if (M.params.has(n.name)) throw new VErr(`Parameter '${n.name}' can't be indexed or assigned`, n.line);
      throw new VErr(`'${n.name}' is not declared`, n.line);
    }
    return s;
  };
  const cEval = (n) => {
    if (n.k !== 'num') {
      if (n.k === 'un' || n.k === 'bin' || n.k === 'tern') {
        const walk = (x) => { if (x.k === 'id' || x.sig) throw new VErr('Expected a constant here', x.line); for (const k of ['a', 'b', 'c']) if (x[k]) walk(x[k]); };
        walk(n);
        return n.k === 'un' ? unop(n.op, cEval(n.a), 32, 32) : n.k === 'bin' ? binop(n.op, cEval(n.a), cEval(n.b), 32) : (cEval(n.c) ? cEval(n.a) : cEval(n.b));
      }
      throw new VErr('Expected a constant here', n.line);
    }
    return n.v;
  };
  const chk = (w, line) => { if (w > 32) throw new VErr(`Expression is ${w} bits wide; the simulator supports up to 32`, line); return w; };

  function ex(n) {
    switch (n.k) {
      case 'num': return n.w;
      case 'id': {
        if (M.params.has(n.name) && !M.sigs.has(n.name)) { n.k = 'num'; n.v = M.params.get(n.name); n.w = 32; n.dc = 0; return 32; }
        n.sig = getSig(n); return (n.w = n.sig.width);
      }
      case 'bit': n.sig = getSig(n); ex(n.i); return (n.w = 1);
      case 'part': {
        const s = (n.sig = getSig(n)); ex(n.h); ex(n.l);
        const h = cEval(n.h), l = cEval(n.l);
        const ph = pos(s, h), pl = pos(s, l);
        if (ph < 0 || pl < 0 || ph >= s.width || pl >= s.width)
          throw new VErr(`[${h}:${l}] is outside '${s.name}' [${s.msb}:${s.lsb}]`, n.line);
        n.lo = Math.min(ph, pl);
        return (n.w = Math.abs(h - l) + 1);
      }
      case 'ipart': n.sig = getSig(n); ex(n.base); ex(n.wexp); n.wv = cEval(n.wexp); return (n.w = chk(n.wv, n.line));
      case 'un': { const wa = ex(n.a); return (n.w = ['~', '-', '+'].includes(n.op) ? wa : 1); }
      case 'bin': {
        const wa = ex(n.a), wb = ex(n.b);
        if (CMP.has(n.op)) return (n.w = 1);
        if (SHIFT.has(n.op)) return (n.w = wa);
        if (n.op === '+' || n.op === '-') return (n.w = Math.min(32, Math.max(wa, wb) + 1)); // keep the carry
        if (n.op === '*') return (n.w = Math.min(32, wa + wb));
        if (n.op === '**') return (n.w = 32);
        return (n.w = Math.max(wa, wb));
      }
      case 'tern': ex(n.c); return (n.w = Math.max(ex(n.a), ex(n.b)));
      case 'cat': { let w = 0; for (const p of n.parts) w += ex(p); return (n.w = chk(w, n.line)); }
      case 'rep': {
        ex(n.n); n.cnt = cEval(n.n);
        let w = 0; for (const p of n.parts) w += ex(p);
        n.pw = w;
        return (n.w = chk(w * n.cnt, n.line));
      }
      case 'str': return 0;
      default: throw new VErr('Unknown expression', n.line);
    }
  }
  function lv(n) {
    switch (n.k) {
      case 'lcat': { let w = 0; for (const p of n.parts) w += lv(p); return (n.w = chk(w, n.line)); }
      case 'id': case 'bit': case 'part': case 'ipart': {
        if (M.params.has(n.name) && !M.sigs.has(n.name)) throw new VErr(`Can't assign to parameter '${n.name}'`, n.line);
        const s = getSig(n);
        if (s.dir === 'input') throw new VErr(`Can't assign to input '${s.name}'`, n.line);
        return ex(n);
      }
      default: throw new VErr('Invalid assignment target', n.line);
    }
  }
  function st(s) {
    switch (s.k) {
      case 'blk': s.body.forEach(st); break;
      case 'if': ex(s.c); st(s.a); if (s.b) st(s.b); break;
      case 'case': ex(s.e); for (const it of s.items) { it.labels.forEach(ex); st(it.s); } if (s.def) st(s.def); break;
      case 'for': st(s.init); ex(s.c); st(s.step); st(s.body); break;
      case 'asg': lv(s.lv); ex(s.rhs); break;
      case 'sys': s.args.forEach(ex); break;
      case 'nop': break;
      default: throw new VErr('Unknown statement', s.line);
    }
  }

  for (const a of M.assigns) { lv(a.lv); ex(a.rhs); }
  for (const c of M.combs) st(c.body);
  for (const s of M.initials) st(s);
  const edgeSigs = [];
  for (const b of M.seqs) {
    st(b.body);
    for (const e of b.edges) {
      const s = M.sigs.get(e.name);
      if (!s) throw new VErr(`'${e.name}' in the sensitivity list is not declared`, e.line);
      let ei = edgeSigs.indexOf(s);
      if (ei < 0) { ei = edgeSigs.length; edgeSigs.push(s); }
      e.ei = ei;
    }
  }
  const hdr = M.headerPorts.map((t) => t.v);
  const ports = sigs.filter((s) => s.dir).sort((a, b) => {
    const ia = hdr.indexOf(a.name), ib = hdr.indexOf(b.name);
    return (ia < 0 ? 1e6 + a.order : ia) - (ib < 0 ? 1e6 + b.order : ib);
  });
  for (const p of ports) if (p.dir === 'inout') throw new VErr(`inout port '${p.name}' is not supported — use separate input and output ports`, p.line);
  return { name: M.name, sigs, ports, assigns: M.assigns, combs: M.combs, seqs: M.seqs, initials: M.initials, edgeSigs };
}

// ─────────────────────────── evaluation ───────────────────────────
export function binop(op, a, b, w) {
  switch (op) {
    case '+': return mask(a + b, w);
    case '-': return mask(a - b, w);
    case '*': return mask(Math.imul(a, b), w);
    case '/': return b ? mask(Math.floor(a / b), w) : 0;
    case '%': return b ? mask(a % b, w) : 0;
    case '**': return mask(Math.pow(a, b) % 2 ** 32, w);
    case '&': return mask(a & b, w);
    case '|': return mask(a | b, w);
    case '^': return mask(a ^ b, w);
    case '~^': case '^~': return mask(~(a ^ b), w);
    case '<<': case '<<<': return b >= 32 ? 0 : mask(a << b, w);
    case '>>': case '>>>': return b >= 32 ? 0 : mask(a >>> b, w);
    case '==': case '===': return a === b ? 1 : 0;
    case '!=': case '!==': return a !== b ? 1 : 0;
    case '<': return a < b ? 1 : 0;
    case '<=': return a <= b ? 1 : 0;
    case '>': return a > b ? 1 : 0;
    case '>=': return a >= b ? 1 : 0;
    case '&&': return a && b ? 1 : 0;
    case '||': return a || b ? 1 : 0;
    default: throw new Error('bad op ' + op);
  }
}
export function unop(op, a, w, wa) {
  switch (op) {
    case '!': return a ? 0 : 1;
    case '~': return mask(~a, w);
    case '-': return mask(-a, w);
    case '+': return a;
    case '&': return a === mask(0xffffffff, wa) ? 1 : 0;
    case '~&': return a === mask(0xffffffff, wa) ? 0 : 1;
    case '|': return a ? 1 : 0;
    case '~|': return a ? 0 : 1;
    case '^': return parity(a);
    case '~^': case '^~': return 1 - parity(a);
    default: throw new Error('bad unary ' + op);
  }
}

export class Instance {
  constructor(design) {
    this.D = design;
    this.v = new Array(design.sigs.length).fill(0);
    this.reset();
  }
  reset() {
    this.v.fill(0);
    this.error = null;
    this.log = [];
    const nba = [];
    for (const s of this.D.initials) this.exec(s, nba);
    this.applyNba(nba);
    this.settle();
    this.last = this.D.edgeSigs.map((s) => this.v[s.idx] & 1);
  }
  get(sig) { return this.v[sig.idx]; }
  set(sig, val) { this.v[sig.idx] = mask(val, sig.width); }

  ev(n) {
    const v = this.v;
    switch (n.k) {
      case 'num': return n.v;
      case 'id': return v[n.sig.idx];
      case 'bit': {
        const p = pos(n.sig, this.ev(n.i));
        return p < 0 || p >= n.sig.width ? 0 : (v[n.sig.idx] >>> p) & 1;
      }
      case 'part': return mask(v[n.sig.idx] >>> n.lo, n.w);
      case 'ipart': {
        const b = this.ev(n.base);
        const p = pos(n.sig, n.up ? b : b - n.wv + 1);
        const p2 = pos(n.sig, n.up ? b + n.wv - 1 : b);
        const lo = Math.min(p, p2);
        return lo < 0 || lo >= 32 ? 0 : mask(v[n.sig.idx] >>> lo, n.w);
      }
      case 'un': return unop(n.op, this.ev(n.a), n.w, n.a.w);
      case 'bin':
        if (n.op === '&&') return this.ev(n.a) && this.ev(n.b) ? 1 : 0;
        if (n.op === '||') return this.ev(n.a) || this.ev(n.b) ? 1 : 0;
        return binop(n.op, this.ev(n.a), this.ev(n.b), n.w);
      case 'tern': return mask(this.ev(n.c) ? this.ev(n.a) : this.ev(n.b), n.w);
      case 'cat': { let r = 0; for (const p of n.parts) r = r * 2 ** p.w + this.ev(p); return mask(r, n.w); }
      case 'rep': {
        let one = 0; for (const p of n.parts) one = one * 2 ** p.w + this.ev(p);
        let r = 0; for (let i = 0; i < n.cnt; i++) r = r * 2 ** n.pw + one;
        return mask(r, n.w);
      }
      default: return 0;
    }
  }
  // resolve an lvalue into [{s, lo, w}] (MSB part first)
  targets(n, out = []) {
    switch (n.k) {
      case 'lcat': for (const p of n.parts) this.targets(p, out); break;
      case 'id': out.push({ s: n.sig, lo: 0, w: n.sig.width }); break;
      case 'bit': {
        const p = pos(n.sig, this.ev(n.i));
        out.push(p < 0 || p >= n.sig.width ? { s: n.sig, lo: 0, w: 1, skip: true } : { s: n.sig, lo: p, w: 1 });
        break;
      }
      case 'part': out.push({ s: n.sig, lo: n.lo, w: n.w }); break;
      case 'ipart': {
        const b = this.ev(n.base);
        const lo = Math.min(pos(n.sig, n.up ? b : b - n.wv + 1), pos(n.sig, n.up ? b + n.wv - 1 : b));
        out.push(lo < 0 || lo + n.wv > n.sig.width ? { s: n.sig, lo: 0, w: n.wv, skip: true } : { s: n.sig, lo, w: n.wv });
        break;
      }
    }
    return out;
  }
  writeSegs(segs, val) {
    for (let i = segs.length - 1; i >= 0; i--) {
      const { s, lo, w, skip } = segs[i];
      const part = mask(val, w);
      val = Math.floor(val / 2 ** w);
      if (skip) continue;
      if (lo === 0 && w >= s.width) { this.v[s.idx] = mask(part, s.width); continue; }
      const m = (2 ** w - 1) * 2 ** lo;
      this.v[s.idx] = ((this.v[s.idx] & ~m) | ((part * 2 ** lo) & m)) >>> 0;
    }
  }
  applyNba(nba) { for (let i = 0; i < nba.length; i += 2) this.writeSegs(nba[i], nba[i + 1]); }

  exec(s, nba) {
    switch (s.k) {
      case 'blk': for (const x of s.body) this.exec(x, nba); return;
      case 'if': if (this.ev(s.c)) this.exec(s.a, nba); else if (s.b) this.exec(s.b, nba); return;
      case 'case': {
        const v = this.ev(s.e);
        for (const it of s.items) {
          for (const l of it.labels) {
            const lv = this.ev(l);
            const dc = s.kind !== 'case' && l.k === 'num' ? l.dc : 0;
            if (((v ^ lv) & ~dc) === 0) { this.exec(it.s, nba); return; }
          }
        }
        if (s.def) this.exec(s.def, nba);
        return;
      }
      case 'for': {
        this.exec(s.init, nba);
        let guard = 0;
        while (this.ev(s.c)) {
          if (++guard > 4096) throw new VErr('for loop ran more than 4096 times', s.line);
          this.exec(s.body, nba);
          this.exec(s.step, nba);
        }
        return;
      }
      case 'asg': {
        const val = this.ev(s.rhs);
        const segs = this.targets(s.lv);
        if (s.nb && nba) nba.push(segs, val); else this.writeSegs(segs, val);
        return;
      }
      case 'sys': {
        if (s.name === '$display' || s.name === '$write' || s.name === '$strobe' || s.name === '$monitor') {
          let out = '';
          const args = s.args.slice();
          if (args[0] && args[0].k === 'str') {
            const fmt = args.shift().v;
            out = fmt.replace(/%(0?\d*)([dbhxoct%])/gi, (m, _w, f) => {
              if (f === '%') return '%';
              if (f.toLowerCase() === 't') return '';
              const a = args.shift();
              const val = a ? this.ev(a) : 0;
              const c = f.toLowerCase();
              return c === 'b' ? val.toString(2) : c === 'h' || c === 'x' ? val.toString(16) : c === 'o' ? val.toString(8) : c === 'c' ? String.fromCharCode(val) : String(val);
            });
          }
          out += args.map((a) => (a.k === 'str' ? a.v : String(this.ev(a)))).join(' ');
          this.log.push(out);
          if (this.log.length > 300) this.log.splice(0, 100);
        }
        return;
      }
      default: return;
    }
  }

  // settle continuous assigns + always @* until stable
  settle() {
    const v = this.v, D = this.D;
    if (!D.assigns.length && !D.combs.length) return true;
    for (let it = 0; it < 128; it++) {
      const before = v.slice();
      for (const a of D.assigns) this.writeSegs(this.targets(a.lv), this.ev(a.rhs));
      for (const c of D.combs) { const nba = []; this.exec(c.body, nba); this.applyNba(nba); }
      let same = true;
      for (let i = 0; i < v.length; i++) if (v[i] !== before[i]) { same = false; break; }
      if (same) return true;
    }
    this.error = 'Combinational loop: some signals never settle (an assign or always @* depends on its own output).';
    return false;
  }

  // run clocked blocks for any edges seen since last call; returns true if something ran
  edgeStep() {
    const D = this.D;
    if (!D.seqs.length) return false;
    let any = false;
    for (let k = 0; k < 64; k++) {
      const cur = D.edgeSigs.map((s) => this.v[s.idx] & 1);
      const trig = [];
      for (const b of D.seqs) {
        for (const e of b.edges) {
          const p = this.last[e.ei], c = cur[e.ei];
          if (e.pos ? p === 0 && c === 1 : p === 1 && c === 0) { trig.push(b); break; }
        }
      }
      this.last = cur;
      if (!trig.length) break;
      any = true;
      const nba = [];
      for (const b of trig) this.exec(b.body, nba);
      this.applyNba(nba);
      this.settle();
    }
    return any;
  }
}

export function compile(src) {
  try {
    const mods = parseAll(lex(src));
    if (!mods.length) throw new VErr("No 'module' found", 1);
    const top = mods.find((m) => m.name === 'top') || mods[mods.length - 1];
    const design = link(top);
    const warnings = [];
    if (mods.length > 1) warnings.push(`Using module '${top.name}' as the top level; other modules are ignored (instances aren't supported).`);
    if (!design.ports.length) warnings.push('The top module has no ports, so nothing connects to the board.');
    return { ok: true, design, warnings };
  } catch (e) {
    if (e instanceof VErr) return { ok: false, errors: [{ line: e.line, msg: e.message }] };
    return { ok: false, errors: [{ line: 0, msg: 'Internal compiler error: ' + e.message }] };
  }
}

// ─────────────────────────── pin constraints ───────────────────────────
// board.resolve(rawPin) → { pin: canonical name, kind: 'io' | 'in' (board drives it) | 'out' (board shows it) } | null
export function parseConstraints(text, design, board) {
  const errors = [], warnings = [], map = [];
  const byName = new Map(design.ports.map((p) => [p.name, p]));
  const pinUse = new Map(); // pin -> {dir, line, ref}
  const bitUse = new Map(); // 'port:bit' -> line (inputs only)
  const add = (portName, bit, pinRaw, line) => {
    const port = byName.get(portName);
    if (!port) { errors.push({ line, msg: `'${portName}' is not a port of module '${design.name}'` }); return; }
    if (bit === null) {
      if (port.width !== 1) { errors.push({ line, msg: `'${portName}' is ${port.width} bits — map each bit (${portName}[${port.msb}]…) or use ${portName}[${port.msb}:${port.lsb}] = PIN PIN …` }); return; }
      bit = port.lsb;
    }
    const p = pos(port, bit);
    if (p < 0 || p >= port.width) { errors.push({ line, msg: `${portName}[${bit}] is outside [${port.msb}:${port.lsb}]` }); return; }
    const res = board.resolve(pinRaw);
    if (!res) { errors.push({ line, msg: `Unknown board pin '${pinRaw}'. ${board.help}` }); return; }
    const { pin, kind } = res;
    const ref = port.width > 1 ? `${portName}[${bit}]` : portName;
    if (port.dir === 'input' && kind === 'out') { errors.push({ line, msg: `Input '${ref}' can't read from ${pin} — that pin drives an LED/display on the board, so it is an output.` }); return; }
    if (port.dir === 'output' && kind === 'in') { errors.push({ line, msg: `Output '${ref}' can't drive ${pin} — that pin comes from a switch/button/clock, so it is an input.` }); return; }
    const prev = pinUse.get(pin);
    if (prev && (prev.dir === 'output' || port.dir === 'output')) {
      errors.push({ line, msg: `${pin} is already used by '${prev.ref}' (line ${prev.line}) — two signals can't share one pin.` }); return;
    }
    if (port.dir === 'input') {
      const k = `${portName}:${bit}`;
      if (bitUse.has(k)) { errors.push({ line, msg: `${ref} is already mapped on line ${bitUse.get(k)} — an input bit can only read one pin.` }); return; }
      bitUse.set(k, line);
    }
    pinUse.set(pin, { dir: port.dir, line, ref });
    map.push({ port, pos: p, bit, pin, kind, line, ref });
  };

  text.split('\n').forEach((raw, li) => {
    const line = li + 1;
    const s = raw.replace(/(#|\/\/).*$/, '').trim();
    if (!s) return;
    if (/^(set_property|create_clock|set_|current_)/i.test(s)) {
      const pm = s.match(/PACKAGE_PIN\s+\{?([A-Za-z0-9_]+)\}?/i);
      if (!pm) return; // IOSTANDARD etc.: ignored
      const gm = s.match(/get_ports\s+\{?\s*([A-Za-z_]\w*)(?:\[(\d+)\])?\s*\}?/i);
      if (!gm) { errors.push({ line, msg: 'Could not find [get_ports …] on this line' }); return; }
      add(gm[1], gm[2] !== undefined ? +gm[2] : null, pm[1], line);
      return;
    }
    const m = s.match(/^([A-Za-z_]\w*)\s*(?:\[\s*(\d+)\s*(?::\s*(\d+)\s*)?\])?\s*(?:=|->|:)\s*(.+)$/);
    if (!m) { errors.push({ line, msg: `Can't read this line. Expected:  port = PIN   or   bus[3:0] = PIN3 PIN2 PIN1 PIN0` }); return; }
    const pins = m[4].trim().split(/[\s,;]+/).filter(Boolean);
    const port = byName.get(m[1]);
    if (!port) { errors.push({ line, msg: `'${m[1]}' is not a port of module '${design.name}'` }); return; }
    let bits;
    if (m[2] === undefined) bits = port.width === 1 ? [null] : range(port.msb, port.lsb);
    else if (m[3] === undefined) bits = [+m[2]];
    else bits = range(+m[2], +m[3]);
    if (bits.length !== pins.length) {
      errors.push({ line, msg: `${bits.length} bit${bits.length > 1 ? 's' : ''} but ${pins.length} pin${pins.length > 1 ? 's' : ''} — list one pin per bit, MSB first.` });
      return;
    }
    bits.forEach((b, i) => add(m[1], b, pins[i], line));
  });

  for (const p of design.ports) {
    const missing = [];
    for (let i = 0; i < p.width; i++) {
      const bit = p.msb >= p.lsb ? p.lsb + i : p.lsb - i;
      if (!map.some((e) => e.port === p && e.bit === bit)) missing.push(p.width > 1 ? `${p.name}[${bit}]` : p.name);
    }
    if (missing.length) {
      warnings.push(p.dir === 'input'
        ? `Input ${missing.length > 3 ? `'${p.name}' (${missing.length} bits)` : missing.join(', ')} not mapped — reads as 0.`
        : `Output ${missing.length > 3 ? `'${p.name}' (${missing.length} bits)` : missing.join(', ')} not mapped to any pin.`);
    }
  }
  return { errors, warnings, map };
}
function range(a, b) { const r = []; if (a >= b) for (let i = a; i >= b; i--) r.push(i); else for (let i = a; i <= b; i++) r.push(i); return r; }

// Suggest a pin file from port names.
export function autoPins(design) {
  let io = 0, ioOut = 16, ld = 0, sw = 0, btn = 0, clk = false;
  const lines = ['# auto-generated — edit freely', '# IO0–IO15 = top header, IO16–IO31 = bottom header'];
  const pick = (p) => {
    if (p.dir === 'input') {
      if (!clk && p.width === 1 && /cl(oc)?k/i.test(p.name)) { clk = true; return 'CLK'; }
      if (/btn|button|key|rst|reset/i.test(p.name) && btn < 4) return 'BTN' + btn++;
      if (/^sw|switch/i.test(p.name) && sw < 8) return 'SW' + sw++;
      return io < 16 ? 'IO' + io++ : 'IO' + ioOut++;
    }
    if (/led/i.test(p.name) && ld < 8) return 'LD' + ld++;
    return ioOut < 32 ? 'IO' + ioOut++ : 'IO' + io++;
  };
  for (const p of design.ports) {
    if (p.width === 1) { lines.push(`${p.name} = ${pick(p)}`); continue; }
    const msbFirst = range(p.msb, p.lsb);
    const pins = msbFirst.slice().reverse().map(() => pick(p)).reverse(); // LSB gets the lowest pin number
    lines.push(`${p.name}[${p.msb}:${p.lsb}] = ${pins.join(' ')}`);
  }
  return lines.join('\n') + '\n';
}
