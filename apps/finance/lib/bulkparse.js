// Turns pasted notes ("Nov 3", "Bolt 2500", "+Salary 150,000", "12/11 data 3k") into draft rows to review.
// Text work only: amounts stay as text for the server to read and check, and nothing here is saved or trusted.
const MONTH = { jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12 };
const pad = (n) => String(n).padStart(2, '0');
const real = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return y >= 2000 && t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d; };
const SEP = /^[\s,:;|\-\u2013\u2014]+|[\s,:;|\-\u2013\u2014]+$/g;
const WEEKDAY = /^(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)[a-z]*\.?,?\s+/i;

// A date with no year means "the most recent one that is not in the future" (typing "28 Dec" in early December means last year).
function withYear(y, m, d, today) {
  if (y == null) { const ty = Number(today.slice(0, 4)); y = ty; if (real(y, m, d) && `${y}-${pad(m)}-${pad(d)}` > today) y = ty - 1; }
  else if (y < 100) y += 2000;
  return real(y, m, d) ? `${y}-${pad(m)}-${pad(d)}` : null;
}

// Reads a date at the START of the text. Returns { date, rest } or null. Day first (12/11 = 12 November), as is usual in Nigeria.
export function takeDate(text, today) {
  let t = text.trim().replace(WEEKDAY, ''), m;
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/.exec(t))) { const d = withYear(+m[1], +m[2], +m[3], today); return d ? { date: d, rest: t.slice(m[0].length) } : null; }
  if ((m = /^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2}|\d{4}))?(?![\d/-])/.exec(t)) || (m = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})(?!\d)/.exec(t))) {
    const d = withYear(m[3] ? +m[3] : null, +m[2], +m[1], today); return d ? { date: d, rest: t.slice(m[0].length) } : null;
  }
  if ((m = /^(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([A-Za-z]{3,9})\.?(?:,?\s+(\d{4}))?(?![\w])/.exec(t)) && MONTH[m[2].toLowerCase()]) {
    const d = withYear(m[3] ? +m[3] : null, MONTH[m[2].toLowerCase()], +m[1], today); return d ? { date: d, rest: t.slice(m[0].length) } : null;
  }
  if ((m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?(?![\w])/.exec(t)) && MONTH[m[1].toLowerCase()]) {
    const d = withYear(m[3] ? +m[3] : null, MONTH[m[1].toLowerCase()], +m[2], today); return d ? { date: d, rest: t.slice(m[0].length) } : null;
  }
  return null;
}

// Finds the amount in a line. Prefers a figure written like money (with ₦ / N, commas or a k), else the last number.
const NUM = /(?<![\d.,])([+\-\u2212\u2013])?\s*(₦|NGN\s?|N(?=\d)|\$|£|€)?\s*(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?\s*([kKmM])?(?!\w)/g;
export function takeAmount(text) {
  const found = [...text.matchAll(NUM)].map((m) => ({ m, money: !!(m[2] || m[5] || m[3].includes(',')) }));
  if (!found.length) return null;
  const pick = [...found].reverse().find((f) => f.money) || found.at(-1), { m } = pick;
  let n = Number(`${m[3].replace(/,/g, '')}${m[4] || ''}`); const mult = { k: 1e3, m: 1e6 }[(m[5] || '').toLowerCase()];
  if (mult) n = Math.round(n * mult * 100) / 100;
  if (!(n > 0) || !Number.isFinite(n)) return null;
  return { amount: String(n), sign: m[1] === '+' ? '+' : '', rest: `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}` };
}

const INCOME = /^(received|salary|income|credited|deposit(?:ed)?|pocket money|allowance|bonus|gift from|from)\b/i;

// parseLines(text, { today, defaultDate }) -> { rows: [{ date, type, amount, description, line }], skipped: [line] }
// A line that holds only a date ("Nov 3", "Monday 3/11:") sets the date for the lines under it.
export function parseLines(text, { today, defaultDate = today } = {}) {
  const rows = [], skipped = []; let current = defaultDate;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/\t/g, ' ').trim(); if (!line) continue;
    let date = current, body = line;
    const d = takeDate(line, today);
    if (d) { date = d.date; body = d.rest; if (!body.replace(SEP, '')) { current = d.date; continue; } }
    const plus = /^\s*\+/.test(body); // a leading + ("+Salary 150000") or one right before the figure means money in. A dash is just a separator.
    const a = takeAmount(body.replace(/^\s*\+/, '').replace(SEP, ''));
    if (!a) { skipped.push(line); continue; }
    const description = a.rest.replace(/\s+/g, ' ').replace(SEP, '').slice(0, 200);
    const type = plus || a.sign === '+' || INCOME.test(description) ? 'income' : 'expense';
    rows.push({ date, type, amount: a.amount, description, line });
    if (d) current = d.date; // "3 Nov Bolt 2500" also moves the running date, so undated lines below follow it
  }
  return { rows, skipped };
}
