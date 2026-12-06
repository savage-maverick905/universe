// Reads the text of a PDF together with WHERE each piece sits on the page, with no dependencies. It runs on the device, so the
// statement never leaves it. That position is what lets Orbit tell a Debit column from a Credit column.
// Supports: normal and compressed (object stream) files, FlateDecode, simple and Type0/CID fonts through their ToUnicode maps,
// text matrices, TJ kerning, and text inside form XObjects. Not supported: password-protected PDFs, scans (pictures of text), LZW/Ascii85.
import { inflate } from './zip.js';

const latin = (b, s = 0, e = b.length) => { let out = ''; for (let i = s; i < e; i += 8192) out += String.fromCharCode.apply(null, b.subarray(i, Math.min(e, i + 8192))); return out; };
const WS = ' \t\r\n\f\0', DELIM = '()<>[]{}/%';
const isWs = (c) => c !== undefined && WS.includes(c);
function skipWs(s, i) { for (;;) { while (i < s.length && isWs(s[i])) i++; if (s[i] === '%') { while (i < s.length && s[i] !== '\n' && s[i] !== '\r') i++; } else return i; } }
const NUM = /[+-]?(?:\d+\.?\d*|\.\d+)/y;

// One PDF value: dict -> object, array -> array, /Name -> { name }, string -> JS string of byte chars, 12 0 R -> { ref: 12 }, bareword -> { op }.
export function parseValue(s, i, refs = true, depth = 0) {
  if (depth > 40) throw new Error('too deep');
  i = skipWs(s, i); const c = s[i];
  if (c === undefined) return [{ op: '' }, i];
  if (c === '<' && s[i + 1] === '<') {
    const d = {}; i += 2;
    for (;;) {
      i = skipWs(s, i); if (i >= s.length) break;
      if (s[i] === '>' && s[i + 1] === '>') { i += 2; break; }
      const [k, j] = parseValue(s, i, refs, depth + 1); i = j;
      if (!k.name) { if (k.op !== undefined && !k.op) break; continue; }
      const [v, j2] = parseValue(s, i, refs, depth + 1); d[k.name] = v; i = j2;
    }
    return [d, i];
  }
  if (c === '[') {
    const a = []; i++;
    for (;;) { i = skipWs(s, i); if (i >= s.length) break; if (s[i] === ']') { i++; break; } const [v, j] = parseValue(s, i, refs, depth + 1); a.push(v); i = j; }
    return [a, i];
  }
  if (c === '/') { let j = i + 1; while (j < s.length && !isWs(s[j]) && !DELIM.includes(s[j])) j++; return [{ name: s.slice(i + 1, j).replace(/#([0-9a-f]{2})/gi, (m, h) => String.fromCharCode(parseInt(h, 16))) }, j]; }
  if (c === '(') {
    let out = '', lvl = 1, j = i + 1;
    while (j < s.length && lvl) {
      const ch = s[j++];
      if (ch === '\\') {
        const n = s[j++];
        if (n === 'n') out += '\n'; else if (n === 'r') out += '\r'; else if (n === 't') out += '\t'; else if (n === 'b') out += '\b'; else if (n === 'f') out += '\f';
        else if (n >= '0' && n <= '7') { let o = n; while (o.length < 3 && s[j] >= '0' && s[j] <= '7') o += s[j++]; out += String.fromCharCode(parseInt(o, 8) & 255); }
        else if (n === '\r') { if (s[j] === '\n') j++; } else if (n === '\n') { /* line continuation */ } else out += n;
      } else if (ch === '(') { lvl++; out += ch; } else if (ch === ')') { if (--lvl) out += ch; } else out += ch;
    }
    return [out, j];
  }
  if (c === '<') {
    const j = s.indexOf('>', i); const hex = s.slice(i + 1, j < 0 ? s.length : j).replace(/[^0-9a-fA-F]/g, '');
    let out = ''; for (let k = 0; k < hex.length; k += 2) out += String.fromCharCode(parseInt(hex.slice(k, k + 2).padEnd(2, '0'), 16));
    return [out, j < 0 ? s.length : j + 1];
  }
  NUM.lastIndex = i; const m = NUM.exec(s);
  if (m) {
    let j = NUM.lastIndex, v = Number(m[0]);
    if (refs && /^\d+$/.test(m[0])) { const g = /^\s+(\d+)\s+R(?![A-Za-z0-9])/.exec(s.slice(j, j + 24)); if (g) return [{ ref: v }, j + g[0].length]; }
    return [v, j];
  }
  let j = i; while (j < s.length && !isWs(s[j]) && !DELIM.includes(s[j])) j++;
  if (j === i) j++; // a stray delimiter: step over it
  const w = s.slice(i, j);
  return [w === 'true' ? true : w === 'false' ? false : w === 'null' ? null : { op: w }, j];
}

// ---------------- the file: objects, streams, object streams ----------------
function ascii85(data) {
  const t = latin(data).replace(/^\s*<~/, ''), end = t.indexOf('~>'), body = (end < 0 ? t : t.slice(0, end)).replace(/\s+/g, ''), out = [];
  let group = [];
  const flush = (n) => { let v = 0; for (let k = 0; k < 5; k++) v = v * 85 + ((group[k] ?? 84)); for (let k = 0; k < n; k++) out.push((v / 2 ** (24 - 8 * k)) & 255); group = []; };
  for (const ch of body) {
    if (ch === 'z' && !group.length) { out.push(0, 0, 0, 0); continue; }
    const c = ch.charCodeAt(0) - 33; if (c < 0 || c > 84) continue;
    group.push(c); if (group.length === 5) flush(4);
  }
  if (group.length > 1) flush(group.length - 1);
  return Uint8Array.from(out);
}
async function decodeStream(obj, R) {
  if (!obj?.stream) return null;
  let data = obj.stream, f = R(obj.value.Filter); const fl = (Array.isArray(f) ? f : f ? [f] : []).map((x) => R(x)?.name);
  const parms = R(obj.value.DecodeParms); const p0 = Array.isArray(parms) ? R(parms[0]) : parms;
  try {
    for (const name of fl) {
      if (name === 'FlateDecode' || name === 'Fl') data = await inflate(data, 'deflate');
      else if (name === 'ASCIIHexDecode' || name === 'AHx') { const h = latin(data).replace(/>.*$/s, '').replace(/[^0-9a-fA-F]/g, ''); data = Uint8Array.from(h.match(/../g) || [], (x) => parseInt(x, 16)); }
      else if (name === 'ASCII85Decode' || name === 'A85') data = ascii85(data);
      else return null; // LZW, images...: not text we can read
    }
    if (p0 && R(p0.Predictor) > 1) return null;
  } catch { return null; }
  return data;
}

async function openPdf(bytes) {
  const s = latin(bytes), objs = new Map(), re = /(?<!\d)(\d{1,7})\s+(\d{1,5})\s+obj\b/g;
  const encrypted = /\/Encrypt\s*(?:\d+\s+\d+\s+R|<<)/.test(s);
  let m;
  while ((m = re.exec(s))) {
    try {
      const start = m.index + m[0].length, [value, i] = parseValue(s, start); let stream = null;
      if (value && typeof value === 'object' && !Array.isArray(value) && !value.ref) {
        const j = skipWs(s, i);
        if (s.startsWith('stream', j)) {
          let k = j + 6; if (s[k] === '\r') k++; if (s[k] === '\n') k++;
          const len = typeof value.Length === 'number' ? value.Length : -1; let end = -1;
          if (len >= 0 && s.startsWith('endstream', skipWs(s, k + len))) end = k + len;
          if (end < 0) { end = s.indexOf('endstream', k); if (end < 0) end = s.length; if (s[end - 1] === '\n') end--; if (s[end - 1] === '\r') end--; }
          stream = bytes.subarray(k, end); re.lastIndex = end;
        }
      }
      objs.set(Number(m[1]), { value, stream });
    } catch { /* an unreadable object is skipped */ }
  }
  const R = (v) => { for (let n = 0; n < 12 && v && typeof v === 'object' && v.ref !== undefined; n++) v = objs.get(v.ref)?.value; return v; };
  const streamOf = (v) => (v && v.ref !== undefined ? objs.get(v.ref) : null);
  for (const [, o] of [...objs]) { // compressed object streams hold most of the objects in newer PDFs
    if (R(o.value?.Type)?.name !== 'ObjStm' || !o.stream) continue;
    const data = await decodeStream(o, R); if (!data) continue;
    const t = latin(data), n = R(o.value.N), first = R(o.value.First); if (!(n > 0) || !(first >= 0)) continue;
    const head = t.slice(0, first).trim().split(/\s+/).map(Number);
    for (let k = 0; k < n && k * 2 + 1 < head.length; k++) { try { objs.set(head[k * 2], { value: parseValue(t, first + head[k * 2 + 1])[0], stream: null }); } catch { /* skip */ } }
  }
  return { objs, R, streamOf, encrypted, text: s };
}

// ---------------- fonts ----------------
const CP1252 = { 0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰', 0x8a: 'Š', 0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž', 0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›', 0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ' };
const GLYPH = { space: ' ', period: '.', comma: ',', hyphen: '-', minus: '-', endash: '–', emdash: '—', colon: ':', semicolon: ';', slash: '/', backslash: '\\', parenleft: '(', parenright: ')', bracketleft: '[', bracketright: ']', braceleft: '{', braceright: '}', percent: '%', plus: '+', equal: '=', at: '@', ampersand: '&', asterisk: '*', underscore: '_', quotesingle: "'", quotedbl: '"', exclam: '!', question: '?', numbersign: '#', dollar: '$', less: '<', greater: '>', bar: '|', asciitilde: '~', asciicircum: '^', grave: '`', bullet: '•', zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', sterling: '£', Euro: '€', yen: '¥', cent: '¢', naira: '₦', quoteright: '’', quoteleft: '‘', quotedblleft: '“', quotedblright: '”', ellipsis: '…' };
const glyphChar = (n) => (n.length === 1 ? n : GLYPH[n] ?? (/^uni([0-9A-F]{4})$/i.test(n) ? String.fromCharCode(parseInt(n.slice(3), 16)) : /^u([0-9A-F]{4,6})$/i.test(n) ? String.fromCodePoint(parseInt(n.slice(1), 16)) : ''));
const utf16 = (hex) => { if (hex.length <= 2) return hex ? String.fromCharCode(parseInt(hex, 16)) : ''; let o = ''; for (let i = 0; i + 4 <= hex.length; i += 4) o += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16)); return o; };

function parseCMap(text) {
  const map = new Map(); let bytes = 0;
  for (const m of text.matchAll(/begincodespacerange([\s\S]*?)endcodespacerange/g)) for (const r of m[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) bytes = Math.max(bytes, r[1].length / 2);
  for (const m of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const r of m[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) map.set(parseInt(r[1], 16), utf16(r[2]));
  for (const m of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const r of m[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]*)>|\[([^\]]*)\])/g)) {
      const lo = parseInt(r[1], 16), hi = Math.min(parseInt(r[2], 16), lo + 65535);
      if (r[4] !== undefined) { const list = [...r[4].matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => utf16(x[1])); for (let c = lo; c <= hi && c - lo < list.length; c++) map.set(c, list[c - lo]); }
      else { const base = utf16(r[3]); for (let c = lo; c <= hi; c++) { const k = c - lo; map.set(c, k ? base.slice(0, -1) + String.fromCharCode(base.charCodeAt(base.length - 1) + k) : base); } }
    }
  }
  return { map, bytes };
}
const guessWidth = (ch) => (/[0-9]/.test(ch) ? 556 : /[ ,.:;'!|]/.test(ch) ? 278 : /[A-Z]/.test(ch) ? 667 : /[a-z]/.test(ch) ? 500 : 556);

async function makeFont(fd, doc) {
  const { R, streamOf } = doc, sub = R(fd.Subtype)?.name, info = { two: false, map: null, diffs: null, widths: null, dw: 1000, first: 0, missing: null };
  const tu = streamOf(fd.ToUnicode);
  let cmapBytes = 0;
  if (tu) { const data = await decodeStream(tu, R); if (data) { const c = parseCMap(latin(data)); info.map = c.map; cmapBytes = c.bytes; } }
  if (sub === 'Type0') {
    info.two = !(cmapBytes === 1 && !/Identity/i.test(R(fd.Encoding)?.name || '')); // composite fonts read 2 bytes per glyph unless the map says otherwise
    const df = R(R(fd.DescendantFonts)?.[0]); info.dw = typeof R(df?.DW) === 'number' ? R(df.DW) : 1000; info.cw = new Map();
    const W = R(df?.W);
    if (Array.isArray(W)) for (let i = 0; i < W.length;) { const a = R(W[i]), b = R(W[i + 1]); if (Array.isArray(b)) { b.forEach((w, k) => info.cw.set(a + k, R(w))); i += 2; } else { for (let c = a; c <= b && c - a < 65536; c++) info.cw.set(c, R(W[i + 2])); i += 3; } }
  } else {
    const wl = R(fd.Widths); if (Array.isArray(wl)) { info.widths = wl.map((w) => R(w)); info.first = R(fd.FirstChar) || 0; }
    const desc = R(fd.FontDescriptor); if (desc && typeof R(desc.MissingWidth) === 'number') info.missing = R(desc.MissingWidth);
    const enc = R(fd.Encoding);
    if (enc && typeof enc === 'object' && Array.isArray(R(enc.Differences))) { info.diffs = new Map(); let code = 0; for (const d of R(enc.Differences)) { const v = R(d); if (typeof v === 'number') code = v; else if (v?.name) info.diffs.set(code++, glyphChar(v.name)); } }
  }
  return info;
}
function decodeWith(font, str) { // -> [{ code, ch, w }]
  const out = [];
  const w = (code, ch) => (font.cw ? (font.cw.get(code) ?? font.dw) : font.widths && code >= font.first && code - font.first < font.widths.length && typeof font.widths[code - font.first] === 'number' ? font.widths[code - font.first] : font.missing ?? guessWidth(ch));
  if (font.two) for (let i = 0; i + 1 < str.length; i += 2) { const code = (str.charCodeAt(i) << 8) | str.charCodeAt(i + 1), ch = font.map?.get(code) ?? ''; out.push({ code, ch, w: w(code, ch), sp: false }); }
  else for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i); let ch = font.map?.get(code) ?? font.diffs?.get(code) ?? CP1252[code] ?? String.fromCharCode(code);
    if (code < 32 && code !== 9) ch = font.map?.get(code) ?? ''; out.push({ code, ch, w: w(code, ch), sp: code === 32 });
  }
  return out;
}

// ---------------- content streams ----------------
const mul = (A, B) => [A[0] * B[0] + A[1] * B[2], A[0] * B[1] + A[1] * B[3], A[2] * B[0] + A[3] * B[2], A[2] * B[1] + A[3] * B[3], A[4] * B[0] + A[5] * B[2] + B[4], A[4] * B[1] + A[5] * B[3] + B[5]];
const ID = [1, 0, 0, 1, 0, 0], PLAIN = { two: false, map: null, diffs: null, widths: null, dw: 1000, first: 0, missing: null };

async function runContent(doc, content, resources, ctm0, out, ctx, depth = 0) {
  const { R, streamOf } = doc, s = content; let i = 0, ops = [], ctm = ctm0, stack = [], tm = ID, tlm = ID, font = PLAIN, size = 0, tc = 0, tw = 0, tz = 1, tl = 0, rise = 0;
  const fonts = R(resources?.Font) || {}, xobjs = R(resources?.XObject) || {};
  const loadFont = async (name) => { const ref = fonts[name]; if (!ref) return null; const key = ref.ref ?? ref; if (ctx.fonts.has(key)) return ctx.fonts.get(key); const f = await makeFont(R(ref), doc); ctx.fonts.set(key, f); return f; };
  const newLine = (tx, ty) => { tlm = mul([1, 0, 0, 1, tx, ty], tlm); tm = tlm; };
  const emit = (parts) => { // parts: [{ str } | { adj }]
    if (!font) return; const m0 = mul(tm, ctm), x0 = m0[4], y0 = m0[5]; let text = '';
    for (const p of parts) {
      if (p.adj !== undefined) { const a = (-p.adj / 1000) * size * tz; if (a > 0.18 * size && text && !text.endsWith(' ')) text += ' '; tm = [tm[0], tm[1], tm[2], tm[3], tm[4] + a * tm[0], tm[5] + a * tm[1]]; continue; }
      for (const g of decodeWith(font, p.str)) { text += g.ch; const adv = ((g.w / 1000) * size + tc + (g.sp ? tw : 0)) * tz; tm = [tm[0], tm[1], tm[2], tm[3], tm[4] + adv * tm[0], tm[5] + adv * tm[1]]; }
    }
    const m1 = mul(tm, ctm), eff = size * Math.hypot(m0[2], m0[3]);
    if (text.trim()) out.push({ text: text.replace(/\s+/g, ' '), x0, x1: m1[4], y: y0 + rise, size: eff });
  };
  while (i < s.length) {
    let v; try { [v, i] = parseValue(s, i, false); } catch { break; }
    if (!(v && typeof v === 'object' && !Array.isArray(v) && v.op !== undefined)) { ops.push(v); if (ops.length > 600) ops = ops.slice(-100); continue; }
    const op = v.op, n = (k) => (typeof ops[k] === 'number' ? ops[k] : 0);
    switch (op) {
      case 'q': stack.push([ctm, tc, tw, tz, tl, rise, font, size]); break;
      case 'Q': if (stack.length) [ctm, tc, tw, tz, tl, rise, font, size] = stack.pop(); break;
      case 'cm': if (ops.length >= 6) ctm = mul([n(0), n(1), n(2), n(3), n(4), n(5)], ctm); break;
      case 'BT': tm = tlm = ID; break;
      case 'Tf': font = (await loadFont(ops[0]?.name)) || PLAIN; size = n(1); break;
      case 'Tc': tc = n(0); break; case 'Tw': tw = n(0); break; case 'Tz': tz = n(0) / 100; break; case 'TL': tl = n(0); break; case 'Ts': rise = n(0); break;
      case 'Td': newLine(n(0), n(1)); break;
      case 'TD': tl = -n(1); newLine(n(0), n(1)); break;
      case 'Tm': tlm = tm = [n(0), n(1), n(2), n(3), n(4), n(5)]; break;
      case 'T*': newLine(0, -tl); break;
      case 'Tj': if (typeof ops[0] === 'string') emit([{ str: ops[0] }]); break;
      case "'": newLine(0, -tl); if (typeof ops[0] === 'string') emit([{ str: ops[0] }]); break;
      case '"': tw = n(0); tc = n(1); newLine(0, -tl); if (typeof ops[2] === 'string') emit([{ str: ops[2] }]); break;
      case 'TJ': if (Array.isArray(ops[0])) emit(ops[0].map((x) => (typeof x === 'string' ? { str: x } : { adj: typeof x === 'number' ? x : 0 }))); break;
      case 'BI': { const e = /\sEI(?=\s|$)/g; e.lastIndex = i; const m = e.exec(s); i = m ? e.lastIndex : s.length; break; }
      case 'Do': {
        const ref = xobjs[ops[0]?.name], o = streamOf(ref);
        if (o && R(o.value.Subtype)?.name === 'Form' && depth < 4 && ctx.forms++ < 300) {
          const data = await decodeStream(o, R); if (data) { const mat = R(o.value.Matrix); await runContent(doc, latin(data), R(o.value.Resources) || resources, Array.isArray(mat) && mat.length === 6 ? mul(mat.map((x) => R(x)), ctm) : ctm, out, ctx, depth + 1); }
        }
        break;
      }
      default: break;
    }
    ops = [];
  }
}

// ---------------- pages ----------------
export async function readPdf(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (latin(bytes, 0, 1024).indexOf('%PDF') < 0) throw new Error('This is not a PDF file');
  const doc = await openPdf(bytes), { objs, R } = doc;
  if (doc.encrypted) return { pages: [], encrypted: true, pageCount: 0 };
  const pages = [], seen = new Set();
  const visit = (node, inherited, depth = 0) => {
    const d = R(node); if (!d || typeof d !== 'object' || depth > 30) return; const key = node?.ref; if (key !== undefined) { if (seen.has(key)) return; seen.add(key); }
    const res = d.Resources ?? inherited, type = R(d.Type)?.name;
    if (type === 'Pages' || (Array.isArray(R(d.Kids)) && type !== 'Page')) for (const k of R(d.Kids)) visit(k, res, depth + 1);
    else if (type === 'Page' || d.Contents) pages.push({ d, res });
  };
  const root = [...objs.values()].find((o) => R(o.value?.Type)?.name === 'Catalog');
  if (root) visit(root.value.Pages, null);
  if (!pages.length) for (const [, o] of [...objs].sort((a, b) => a[0] - b[0])) if (R(o.value?.Type)?.name === 'Page') pages.push({ d: o.value, res: o.value.Resources });
  const ctx = { fonts: new Map(), forms: 0 }, out = [];
  for (const { d, res } of pages) {
    const items = [], c = R(d.Contents), list = Array.isArray(c) ? c : d.Contents ? [d.Contents] : []; let content = ''; // keep the reference itself: the stream is looked up by it
    for (const part of list) { const o = doc.streamOf(part); const data = o && await decodeStream(o, R); if (data) content += `${latin(data)}\n`; }
    try { await runContent(doc, content, R(res), ID, items, ctx); } catch { /* a page we cannot read yields nothing */ }
    out.push({ items });
  }
  return { pages: out, encrypted: false, pageCount: out.length };
}

// Items -> lines of text, top to bottom, left to right. Items close together on the same line are joined.
export function pageLines(items) {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x0 - b.x0), lines = [];
  for (const it of sorted) {
    const line = lines.find((l) => Math.abs(l.y - it.y) <= Math.max(1.2, 0.45 * Math.min(l.size, it.size)));
    if (line) { line.items.push(it); line.size = Math.max(line.size, it.size); } else lines.push({ y: it.y, size: it.size, items: [it] });
  }
  for (const l of lines) l.items.sort((a, b) => a.x0 - b.x0);
  return lines.sort((a, b) => b.y - a.y);
}
export const lineText = (l) => l.items.map((it, k) => (k && it.x0 - l.items[k - 1].x1 > 0.9 * l.size ? `  ${it.text}` : k ? ` ${it.text}` : it.text)).join('');
