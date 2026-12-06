// Reads a bank or wallet statement (PDF, Excel or CSV) into transaction rows, on the device. Nothing is uploaded.
// It finds the header row (Date / Description / Debit / Credit / Amount / Balance ...), works out which column is which, and reads
// each row under it. For PDFs the columns come from where the header words sit on the page. Anything it cannot place is reported,
// never guessed. The rows then go through the same review as "Add many", and the server re-checks every one.
import { takeDate } from './bulkparse.js';
import { readPdf, pageLines, lineText } from './pdftext.js';
import { readXlsx } from './xlsx.js';

export const MAX_FILE = 15 * 1024 * 1024;
const clean = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();

// ---------- headers ----------
const norm = (t) => clean(t).toLowerCase().replace(/\(.*?\)/g, ' ').replace(/[^a-z/ ]/g, ' ').replace(/\s+/g, ' ').trim();
const KINDS = [
  ['balance', /\bbal(ance)?\b/],
  ['type', /^(type|dr\/cr|cr\/dr|dr cr|cr dr|transaction type|txn type|trans type)$/],
  ['debit', /^(debits?|debit amount|withdrawals?|money out|paid out|amount out|outflows?|dr)\b/],
  ['credit', /^(credits?|credit amount|deposits?|money in|paid in|amount in|inflows?|cr)\b/],
  ['valueDate', /value\s*date/],
  ['date', /date|time|posted/],
  ['description', /descr|narrat|particular|details?|remarks?|memo|payee|beneficiary|to\/from|merchant/],
  ['amount', /amount|\bsum\b|\bvalue\b/],
];
export const kindOf = (t) => { const n = norm(t); if (!n) return null; for (const [k, re] of KINDS) if (re.test(n)) return k; return null; };
const qualifies = (kinds) => kinds.includes('date') && (kinds.includes('amount') || kinds.includes('debit') || kinds.includes('credit'));
const mapOf = (kinds) => {
  const first = (k) => { const i = kinds.indexOf(k); return i < 0 ? undefined : i; };
  return { date: first('date'), debit: first('debit'), credit: first('credit'), amount: first('amount'), balance: first('balance'), type: first('type'), desc: kinds.map((k, i) => (k === 'description' ? i : -1)).filter((i) => i >= 0) };
};

// ---------- cells ----------
export function parseAmount(text) {
  let t = clean(text); if (!t) return null;
  let neg = false, pos = false, flag = null;
  const fm = /(?:^|\s)(dr|cr)\.?$|^(dr|cr)\.?\s/i.exec(t); if (fm) { flag = (fm[1] || fm[2]).toLowerCase(); t = t.replace(fm[0], ' ').trim(); }
  if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
  const sign = () => { if (/^[-\u2212\u2013]/.test(t)) { neg = true; t = t.slice(1).trim(); } else if (/^\+/.test(t)) { pos = true; t = t.slice(1).trim(); } };
  sign(); if (/-$/.test(t)) { neg = true; t = t.slice(0, -1); }
  t = t.replace(/₦|NGN|GHS|KES|USD|GBP|EUR|ZAR|XOF|\$|£|€|N(?=\d)/gi, '').trim(); sign();
  t = t.replace(/[,\s]/g, '');
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  return { value: t.replace(/^0+(?=\d)/, ''), neg, pos, flag, zero: !(Number(t) > 0) };
}
function dateOrder(texts) { // 12/11/2026: day first unless the file shows a month-first date (like 11/25/2026)
  for (const t of texts) { const m = /^\s*(\d{1,2})[/.-](\d{1,2})[/.-]\d{2,4}/.exec(t); if (m && +m[1] > 12) return 'dmy'; }
  for (const t of texts) { const m = /^\s*(\d{1,2})[/.-](\d{1,2})[/.-]\d{2,4}/.exec(t); if (m && +m[2] > 12) return 'mdy'; }
  return 'dmy';
}
export function parseDateCell(text, order, today) {
  let t = clean(text); if (!t) return null;
  t = t.replace(/^(\d{1,2})[-/. ]([A-Za-z]{3,9})[-/. ,]+(\d{2,4})/, '$1 $2 $3');
  if (order === 'mdy') t = t.replace(/^(\d{1,2})([/.-])(\d{1,2})(?=[/.-]\d{2,4})/, '$3$2$1');
  const d = takeDate(t, today);
  if (!d) return null;
  const rest = d.rest.trim(); // only a time of day may follow the date; anything else means this is not a date cell
  return !rest || /^[T,]?\s*\d{1,2}:\d{2}/.test(rest) || /^(at\s+)?\d{1,2}:\d{2}/i.test(rest) ? d.date : null;
}

// ---------- rows from a grid of cells ----------
const BALANCE_ROW = /\b(opening|closing|brought forward|carried forward|b\/f|c\/f|balance|total|summary)\b/i;
const OUT = /\b(dr|debit|withdraw\w*|payment|purchase|out|charge|fee|transfer to)\b/i, IN = /\b(cr|credit|deposit|receipt|received|inflow|in|transfer from|refund)\b/i;
export function rowsFromGrid(grid, map, { today }) {
  const rows = [], skipped = [], cell = (r, i) => (i == null ? '' : clean(r[i] ?? ''));
  const order = dateOrder(grid.map((r) => cell(r, map.date)));
  const anyNegative = grid.some((r) => { const a = parseAmount(cell(r, map.amount)); return a && !a.zero && (a.neg || a.flag === 'dr'); });
  let last = null, conts = 0;
  for (const r of grid) {
    const all = r.map(clean).filter(Boolean); if (!all.length) continue;
    if (qualifies(r.map((c) => kindOf(c)))) continue; // a repeated header (each page of a PDF has one)
    const date = parseDateCell(cell(r, map.date), order, today), text = map.desc.map((i) => cell(r, i)).filter(Boolean).join(' – ');
    const dr = parseAmount(cell(r, map.debit)), cr = parseAmount(cell(r, map.credit)), one = parseAmount(cell(r, map.amount));
    const hasMoney = [dr, cr, one].some((a) => a && !a.zero);
    if (!date) {
      // wrapped description lines carry text but no date or amount: they belong to the row above
      if (last && !hasMoney && text && conts < 4 && r.cont !== false) { last.description = clean(`${last.description} ${text}`).slice(0, 200); conts++; }
      else if (hasMoney && !BALANCE_ROW.test(all.join(' '))) skipped.push(all.join('  '));
      continue;
    }
    conts = 0; let type = null, value = null, uncertain = false;
    const d = dr && !dr.zero ? dr : null, c = cr && !cr.zero ? cr : null, o = one && !one.zero ? one : null;
    if (d && c) { skipped.push(all.join('  ')); continue; } // both columns filled: cannot tell which is meant
    if (d) { type = 'expense'; value = d.value; } else if (c) { type = 'income'; value = c.value; }
    else if (o) {
      value = o.value; const label = cell(r, map.type);
      if (o.flag) type = o.flag === 'dr' ? 'expense' : 'income';
      else if (label && OUT.test(label) && !IN.test(label)) type = 'expense';
      else if (label && IN.test(label) && !OUT.test(label)) type = 'income';
      else if (o.neg) type = 'expense';
      else if (o.pos || anyNegative) type = 'income';
      else { type = 'expense'; uncertain = true; } // no sign anywhere in this column: assume spending and say so
    } else { if (!BALANCE_ROW.test(`${text} ${all.join(' ')}`)) skipped.push(all.join('  ')); continue; }
    last = { date, type, amount: value, description: text.slice(0, 200), line: all.join('  '), ...(uncertain ? { uncertain } : {}) };
    rows.push(last);
  }
  return { rows, skipped };
}

// ---------- PDF: header words give the column positions ----------
function cellsOfLine(line) { // merge words that sit close together into one cell
  const cells = [];
  for (const it of line.items) {
    const prev = cells.at(-1);
    if (prev && it.x0 - prev.x1 <= 0.8 * line.size) { prev.text += ` ${it.text}`; prev.x1 = Math.max(prev.x1, it.x1); } else cells.push({ text: it.text, x0: it.x0, x1: it.x1 });
  }
  return cells;
}
function columnFor(cols, c) { // nearest column by left edge, right edge or centre: numbers may be left, right or centre aligned
  let best = 0, bestD = Infinity;
  cols.forEach((col, i) => { const d = Math.min(Math.abs(c.x0 - col.x0), Math.abs(c.x1 - col.x1), Math.abs((c.x0 + c.x1) / 2 - (col.x0 + col.x1) / 2)); if (d < bestD) { bestD = d; best = i; } });
  return best;
}
export function segmentsFromPdf(pages) {
  const segs = []; let cur = null, prev = null;
  for (const page of pages) {
    prev = null;
    for (const line of pageLines(page.items)) {
      const cells = cellsOfLine(line), kinds = cells.map((c) => kindOf(c.text));
      if (qualifies(kinds)) { cur = { cols: cells, map: mapOf(kinds), grid: [] }; segs.push(cur); prev = null; continue; }
      if (!cur) continue;
      const row = cur.cols.map(() => []); for (const c of cells) row[columnFor(cur.cols, c)].push(c.text);
      const out = row.map((p) => p.join(' ')); out.cont = prev ? prev.y - line.y <= 1.75 * line.size : false;
      cur.grid.push(out); prev = line;
    }
  }
  return segs;
}

// ---------- spreadsheets and CSV ----------
export function segmentsFromGrid(rows) {
  for (let i = 0; i < Math.min(rows.length, 80); i++) {
    const kinds = (rows[i] || []).map((c) => kindOf(c));
    if (qualifies(kinds)) return [{ map: mapOf(kinds), grid: rows.slice(i + 1).map((r) => r || []) }];
  }
  return [];
}
export function parseCsvText(text) {
  text = String(text).replace(/^\uFEFF/, '');
  const first = text.split(/\r?\n/, 1)[0] || '', delim = [',', ';', '\t'].map((d) => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"' && cell === '') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some((x) => x.trim())) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}

// ---------- the whole thing ----------
const MAX_ROWS = 500;
function finish(segs, today, extra) {
  let rows = [], skipped = [];
  for (const s of segs) { const r = rowsFromGrid(s.grid, s.map, { today }); rows.push(...r.rows); skipped.push(...r.skipped); }
  const { notes: pre = [], ...rest } = extra, notes = [...pre]; let truncated = 0;
  if (rows.length > MAX_ROWS) { truncated = rows.length - MAX_ROWS; rows = rows.slice(0, MAX_ROWS); notes.push(`Found ${rows.length + truncated} transactions. Loaded the first ${MAX_ROWS}. Save these, then choose the file again for the rest: rows you already saved are skipped.`); }
  const unsure = rows.filter((r) => r.uncertain).length;
  if (unsure) notes.push(`${unsure} amount${unsure === 1 ? ' has' : 's have'} no sign, so ${unsure === 1 ? 'it is' : 'they are'} marked as spending. Tap Out/In on any that are money in.`);
  return { rows, skipped, notes, truncated, ...rest, found: segs.length > 0 };
}

// readStatement(file | { name, bytes }, { today }) -> { rows, skipped, notes, source, text? }
// A statement with no recognisable table gives rows: [] and `text`, the lines that were read, so you can fix them by hand.
export async function readStatement(input, { today }) {
  // `input` is a File chosen on the phone, or { name, bytes: Uint8Array } (tests). A real File has its OWN bytes() METHOD in newer browsers,
  // so only a Uint8Array counts as ready-made bytes: anything else is read with arrayBuffer().
  const ready = input.bytes instanceof Uint8Array ? input.bytes : null, size = input.size ?? ready?.length ?? 0;
  if (size > MAX_FILE) throw new Error('That file is too big. Use a statement under 15 MB.');
  const bytes = ready ?? new Uint8Array(await input.arrayBuffer()), name = String(input.name || '').toLowerCase();
  const magic = String.fromCharCode(...bytes.subarray(0, 5));
  if (magic.startsWith('%PDF') || /\.pdf$/.test(name)) {
    const pdf = await readPdf(bytes);
    if (pdf.encrypted) throw new Error('This PDF is password protected and Orbit cannot unlock it. Open it with the password and print or save a new copy, or download the Excel or CSV version of the statement, then try again.');
    if (!pdf.pages.some((p) => p.items.length)) throw new Error('This PDF has no readable text (it looks like a scan or a photo). Download the PDF, Excel or CSV version straight from your bank or wallet app and try again.');
    const out = finish(segmentsFromPdf(pdf.pages), today, { source: 'pdf', notes: [`Read ${pdf.pageCount} page${pdf.pageCount === 1 ? '' : 's'}.`] });
    if (!out.rows.length) out.text = pdf.pages.flatMap((p) => pageLines(p.items).map(lineText)).join('\n');
    return out;
  }
  if (magic.startsWith('PK') || /\.xlsx$/.test(name)) {
    const sheets = await readXlsx(bytes); let best = null;
    for (const s of sheets) { const o = finish(segmentsFromGrid(s.rows), today, { source: 'xlsx', notes: [] }); if (o.rows.length > (best?.rows.length ?? -1)) best = { ...o, sheet: s.name, sheetRows: s.rows }; }
    if (!best.rows.length) best.text = sheets[0].rows.map((r) => (r || []).map(clean).filter(Boolean).join('  ')).filter(Boolean).join('\n');
    if (sheets.length > 1 && best.rows.length) best.notes.unshift(`Used the sheet "${best.sheet}".`);
    delete best.sheetRows; return best;
  }
  if (magic.startsWith('\xD0\xCF\x11\xE0') || /\.xls$/.test(name)) throw new Error('This is an old Excel file (.xls). Open it and choose Save As, then Excel Workbook (.xlsx) or CSV, and try again.');
  const grid = parseCsvText(new TextDecoder().decode(bytes)), out = finish(segmentsFromGrid(grid), today, { source: 'csv', notes: [] });
  if (!out.rows.length) out.text = grid.map((r) => r.map(clean).filter(Boolean).join('  ')).join('\n');
  return out;
}
