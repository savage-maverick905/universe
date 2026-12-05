// Add many transactions at once, for catching up after a missed week or month.
// Paste your notes (or start with blank rows), check every row, then save them all together. The server re-checks each row with the
// same rules as adding one at a time, adds up the totals, and saves everything or nothing. Nothing here does money maths.
import { h, api, toast, newKey } from '../lib/api.js';
import { S, field, select, accountOptions, categoryOptions } from '../lib/forms.js';
import { money, day } from '../lib/fmt.js';
import { dialog, closer } from '/shared/ui.js';
import { icon } from '/shared/icons.js';
import { parseLines } from '../lib/bulkparse.js';

const MAX = 300;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// from / to: an optional quiet stretch to fill in (from the Home card). onDone() runs after a successful save.
export function bulkSheet({ from = '', to = '', onDone = () => {} } = {}) {
  const rows = []; let skippedLines = [], batch = newKey(), seq = 0, timer = null, last = null, list, summary, fill, save;
  const body = h('div', {}), err = h('p', { class: 'err', role: 'alert' });
  const acctSel = select(accountOptions(), S.accounts.find((a) => !a.archived)?.id, { 'data-sheet': '' });
  const d = dialog('Add many transactions', body);
  const newRow = (x = {}) => ({ date: x.date || S.today, type: x.type || 'expense', amount: x.amount || '', description: x.description || '', categoryId: '', skip: false, dupDecided: false, errors: [], dup: '', sugg: null, el: null, status: null });

  // ---------- step 1: paste or start blank ----------
  function intro() {
    const dateIn = h('input', { type: 'date', value: from || S.today }), ta = h('textarea', { rows: 9, spellcheck: 'false', 'aria-label': 'Your notes', placeholder: 'Nov 3\nBolt 2500\nShoprite groceries 18,400\n+Salary 150000\n12/11 data 3k' });
    const read = () => {
      err.textContent = '';
      const r = parseLines(ta.value, { today: S.today, defaultDate: dateIn.value || S.today });
      if (!r.rows.length) { err.textContent = ta.value.trim() ? 'I could not find an amount in any line. Put the amount at the end, like "Bolt 2500".' : 'Paste or type your transactions first.'; return; }
      if (r.rows.length > MAX) { err.textContent = `That is ${r.rows.length} lines. Add up to ${MAX} at a time.`; return; }
      rows.splice(0, rows.length, ...r.rows.map(newRow)); skippedLines = r.skipped; review();
    };
    const blank = () => { rows.splice(0, rows.length, ...Array.from({ length: 5 }, () => newRow({ date: dateIn.value || S.today }))); skippedLines = []; review(); };
    body.replaceChildren(
      from ? h('p', { class: 'rule' }, `Nothing is recorded ${from === to ? `on ${day(from, S.today)}` : `from ${day(from, S.today)} to ${day(to, S.today)}`}.`) : null,
      h('p', { class: 'sub' }, 'Type or paste what you spent and received, one per line. You check every row before anything is saved.'),
      field('Account', acctSel), field('Date for lines without one', dateIn), field('Your notes', ta),
      h('p', { class: 'fine' }, 'A date on its own line ("Nov 3") or at the start of a line applies to the lines below it. Start a line with + for money in. Amounts like 2.5k work.'), err,
      h('div', { class: 'actions row' }, closer('Cancel'), h('button', { class: 'btn ghost', type: 'button', onclick: blank }, 'Blank rows'), h('button', { class: 'btn', type: 'button', onclick: read }, 'Read lines')));
    setTimeout(() => ta.focus({ preventScroll: true }), 50);
  }

  // ---------- step 2: review ----------
  const included = () => rows.filter((r) => !r.skip && (r.amount.trim() || r.description.trim()));
  const payload = (r) => ({ date: r.date, type: r.type, amount: r.amount, description: r.description, categoryId: r.categoryId || undefined });
  function review() {
    err.textContent = '';
    list = h('div', { class: 'bulk-list' }, rows.map(rowEl));
    summary = h('p', { class: 'bulk-sum', 'aria-live': 'polite' }, 'Checking…'); fill = h('button', { class: 'btn ghost small', type: 'button', hidden: '' });
    save = h('button', { class: 'btn', type: 'button', disabled: '', onclick: submit }, 'Save');
    acctSel.onchange = touch;
    body.replaceChildren(
      field('Account for all rows', acctSel),
      skippedLines.length ? h('details', { class: 'bulk-skipped' }, h('summary', {}, `${plural(skippedLines.length, 'line')} had no amount and ${skippedLines.length === 1 ? 'was' : 'were'} left out`), skippedLines.map((l) => h('p', { class: 'fine' }, l))) : null,
      summary, fill, list,
      h('div', { class: 'row' }, h('button', { class: 'btn ghost small', type: 'button', onclick: () => { const r = addRow(); r.el.querySelector('input[type=text]')?.focus(); } }, icon('plus'), 'Add row')),
      err, h('div', { class: 'actions row' }, h('button', { class: 'btn ghost', type: 'button', onclick: () => { clearTimeout(timer); seq++; intro(); } }, 'Back'), save));
    touch();
  }
  function addRow() {
    const r = newRow({ date: rows.at(-1)?.date }); rows.push(r); list.append(rowEl(r)); touch(); return r;
  }
  function rowEl(r) {
    const date = h('input', { type: 'date', value: r.date, 'aria-label': 'Date' }), amt = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', value: r.amount, placeholder: '0.00', 'aria-label': 'Amount' });
    const desc = h('input', { type: 'text', maxlength: 200, value: r.description, placeholder: 'What was it for?', 'aria-label': 'Description' }), catWrap = h('div', {}), status = h('div', { class: 'bulk-status', hidden: '' });
    const kind = h('button', { type: 'button', 'aria-label': 'Money out or in. Tap to switch.' });
    const drawKind = () => { kind.className = `bulk-kind ${r.type}`; kind.textContent = r.type === 'income' ? 'In' : 'Out'; };
    const drawCat = () => { const s = select(categoryOptions(r.type), r.categoryId, { 'aria-label': 'Category' }); s.addEventListener('change', () => { r.categoryId = s.value; touch(); }); catWrap.replaceChildren(s); };
    const edited = () => { r.skip = false; r.dupDecided = false; r.dup = ''; r.errors = []; paint(r); touch(); };
    date.addEventListener('change', () => { r.date = date.value; edited(); }); amt.addEventListener('input', () => { r.amount = amt.value; edited(); }); desc.addEventListener('input', () => { r.description = desc.value; edited(); });
    kind.addEventListener('click', () => { r.type = r.type === 'income' ? 'expense' : 'income'; r.categoryId = ''; r.sugg = null; drawKind(); drawCat(); edited(); });
    amt.addEventListener('keydown', (e) => { if (e.key !== 'Enter') return; e.preventDefault(); const next = rows[rows.indexOf(r) + 1] || addRow(); next.el.querySelector('input[type=text]')?.focus(); });
    const del = h('button', { type: 'button', class: 'btn ghost small', 'aria-label': 'Remove this row', onclick: () => { rows.splice(rows.indexOf(r), 1); r.el.remove(); touch(); } }, icon('x'));
    drawKind(); drawCat();
    r.el = h('div', { class: 'bulk-row' }, h('div', { class: 'bulk-line' }, date, kind, del), desc, h('div', { class: 'two' }, amt, catWrap), status); r.status = status; paint(r);
    return r.el;
  }
  function paint(r) {
    const bits = [];
    for (const e of r.errors) bits.push(h('span', { class: 'err' }, e));
    if (r.dup && !r.errors.length) bits.push(h('span', { class: 'bulk-warn' }, r.skip ? `${r.dup}, so it will be skipped. ` : `${r.dup}. `), h('button', { type: 'button', class: 'bulk-link', onclick: () => { r.skip = !r.skip; paint(r); touch(); } }, r.skip ? 'Add anyway' : 'Skip it'));
    if (r.sugg && !r.categoryId && !r.skip) bits.push(h('button', { type: 'button', class: 'bulk-link', onclick: () => applySuggestion(r) }, `Use ${r.sugg.categoryPath}?`));
    r.status.replaceChildren(...bits); r.status.hidden = !bits.length; r.el?.classList.toggle('skip', r.skip); r.el?.classList.toggle('bad', r.errors.length > 0);
  }
  function applySuggestion(r) {
    const s = r.el.querySelector('select'); if (!s || ![...s.options].some((o) => o.value === r.sugg.categoryId)) return;
    r.categoryId = r.sugg.categoryId; s.value = r.categoryId; r.sugg = null; paint(r); touch();
  }

  // Any change: the old check no longer applies, so Save waits for a fresh one. A new batch key too, because the rows are different now.
  function touch() { batch = newKey(); last = null; ready(); clearTimeout(timer); timer = setTimeout(check, 450); }
  function ready() {
    const ok = last && last.invalid === 0 && last.valid > 0; if (!save) return;
    save.disabled = !ok; save.textContent = ok ? `Save ${plural(last.valid, 'transaction')}` : 'Save';
  }
  async function check() {
    const mine = ++seq, live = included();
    if (!live.length) { summary.textContent = 'Add an amount to at least one row.'; fill.hidden = true; return; }
    summary.textContent = 'Checking…';
    let r; try { r = await api('POST', '/transactions/bulk', { rows: live.map(payload), accountId: acctSel.value, dryRun: true }); }
    catch (e) { if (mine === seq) { err.textContent = e.message; summary.textContent = ''; } return; }
    if (mine !== seq) return; err.textContent = '';
    let moved = false;
    live.forEach((row, i) => {
      const x = r.rows[i]; row.errors = x.errors; row.sugg = x.suggestion;
      row.dup = x.duplicate === 'existing' ? 'Looks like one you already recorded' : x.duplicate === 'batch' ? `Same as row ${rows.indexOf(live[x.duplicateOfRow - 1]) + 1}` : '';
      if (row.dup && !row.dupDecided) { row.dupDecided = true; row.skip = true; moved = true; } // skipped unless you say otherwise: pasting notes that overlap what you already have is the usual cause
    });
    rows.forEach(paint);
    if (moved) { check(); return; } // totals must not count what was just skipped
    last = r; ready();
    const money_ = Object.entries(r.totals).map(([c, t]) => [t.expense ? `${money(t.expense, c)} out` : '', t.income ? `${money(t.income, c)} in` : ''].filter(Boolean).join(' · ')).join(' | ');
    const skipped = rows.filter((x) => x.skip).length, loose = rows.filter((x) => x.sugg && !x.categoryId && !x.skip);
    summary.textContent = [plural(r.valid, 'row') + ' ready', money_, r.invalid ? `${r.invalid} to fix` : '', skipped ? `${skipped} skipped` : ''].filter(Boolean).join(' · ');
    fill.hidden = !loose.length; fill.textContent = `Fill ${plural(loose.length, 'category')} from your history`; fill.onclick = () => { loose.forEach(applySuggestion); };
  }
  async function submit() {
    if (!last || last.invalid) return;
    save.disabled = true; save.textContent = 'Saving…'; err.textContent = '';
    try {
      const r = await api('POST', '/transactions/bulk', { rows: included().map(payload), accountId: acctSel.value, batchId: batch, confirm: true });
      d.close(); toast(`Added ${plural(r.created, 'transaction')}${r.replayed ? ` (${r.replayed} were already saved)` : ''}`); (r.warnings || []).slice(0, 2).forEach((w) => toast(w.message)); await onDone(r);
    } catch (x) { err.textContent = x.message; ready(); }
  }
  intro();
  return d;
}
