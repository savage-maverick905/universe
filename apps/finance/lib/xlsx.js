// Reads an .xlsx workbook into grids of text (one per sheet). No dependencies; runs on the device.
// Dates are converted to YYYY-MM-DD by looking at each cell's number format, the way Excel decides what to show as a date.
import { listZip } from './zip.js';

const dec = new TextDecoder();
const unesc = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''; }
  return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e.toLowerCase()];
});
const attr = (tag, name) => { const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag); return m ? unesc(m[1]) : null; };
const textOf = (xml) => [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => unesc(m[1])).join('');
const colIndex = (ref) => { let n = 0; for (const ch of /^[A-Z]+/i.exec(ref)?.[0] || 'A') n = n * 26 + (ch.toUpperCase().charCodeAt(0) - 64); return n - 1; };

// Excel's built-in date/time formats, plus any custom format that contains day/month/year/hour letters outside quotes.
const BUILTIN_DATE = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
const customIsDate = (code) => /[dmyhs]/i.test(code.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '').replace(/_./g, '')) && !/^general$/i.test(code);
export function serialToDate(n, date1904 = false) {
  if (!(n >= 1 && n < 2958466)) return null;
  const ms = Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : 30) + Math.floor(n) * 864e5;
  return new Date(ms).toISOString().slice(0, 10);
}
const plain = (v) => { const n = Number(v); if (!Number.isFinite(n)) return v; return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100); };

export async function readXlsx(buffer, { maxRows = 20000 } = {}) {
  const files = listZip(buffer), get = async (name) => (files.has(name) ? dec.decode(await files.get(name)()) : '');
  const wb = await get('xl/workbook.xml');
  if (!wb) throw new Error('This does not look like an Excel workbook. Save it as .xlsx or CSV and try again.');
  const date1904 = /<workbookPr\b[^>]*date1904="(1|true)"/i.test(wb);
  const rels = new Map([...(await get('xl/_rels/workbook.xml.rels')).matchAll(/<Relationship\b[^>]*>/g)].map((m) => [attr(m[0], 'Id'), attr(m[0], 'Target')]));
  const strings = [...(await get('xl/sharedStrings.xml')).matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]));
  const styles = await get('xl/styles.xml'), custom = new Map([...styles.matchAll(/<numFmt\b[^>]*>/g)].map((m) => [Number(attr(m[0], 'numFmtId')), attr(m[0], 'formatCode') || '']));
  const xfBlock = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] || '';
  const isDateXf = [...xfBlock.matchAll(/<xf\b[^>]*>/g)].map((m) => { const id = Number(attr(m[0], 'numFmtId')); return BUILTIN_DATE.has(id) || (custom.has(id) && customIsDate(custom.get(id))); });

  const sheets = [];
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    const name = attr(m[0], 'name') || `Sheet ${sheets.length + 1}`, rid = attr(m[0], 'r:id');
    let target = rels.get(rid); if (!target) continue;
    target = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
    const xml = await get(target); if (!xml) continue;
    const rows = [];
    for (const rm of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      if (rows.length >= maxRows) break;
      const r = Number(attr(rm[0], 'r')) || rows.length + 1, cells = [];
      for (const cm of (rm[1] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const head = cm[1], ref = attr(head, 'r'), t = attr(head, 't'), s = Number(attr(head, 's')), body = cm[2] || '';
        const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1];
        let text = '';
        if (t === 'inlineStr') text = textOf(body);
        else if (v == null) text = '';
        else if (t === 's') text = strings[Number(v)] ?? '';
        else if (t === 'str' || t === 'e') text = unesc(v);
        else if (t === 'b') text = v === '1' ? 'TRUE' : 'FALSE';
        else if (isDateXf[s]) text = serialToDate(Number(v), date1904) || plain(v);
        else text = plain(v);
        cells[ref ? colIndex(ref) : cells.length] = text.trim();
      }
      for (let i = 0; i < cells.length; i++) cells[i] ??= '';
      rows[r - 1] = cells;
    }
    for (let i = 0; i < rows.length; i++) rows[i] ??= [];
    sheets.push({ name, rows });
  }
  if (!sheets.length) throw new Error('No sheets found in this workbook');
  return sheets;
}
