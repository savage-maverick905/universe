// Add many transactions at once, for catching up after a missed week or month.
// Paste your notes, choose a PDF / Excel / CSV statement, or start with blank rows; check every row, then save them all together. The server re-checks each row with the
// same rules as adding one at a time, adds up the totals, and saves everything or nothing. Nothing here does money maths.
import { h, api, toast, newKey } from '../lib/api.js';
import { S, field, select, accountOptions, categoryOptions, catPath, setAsideOf, defaultCurrency } from '../lib/forms.js';
import { money, day } from '../lib/fmt.js';
import { dialog, closer } from '/shared/ui.js';
import { icon } from '/shared/icons.js';
import { parseLines } from '../lib/bulkparse.js';
import { captureSupported, captureDrop, pending } from '../lib/capture.js';
import { accountForApp } from '../lib/notice.js';

const MAX = 500;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// from / to: an optional quiet stretch to fill in (from the Home card). notices: start from the alerts the Android app kept (OPay, PalmPay, Moniepoint...).
// onDone() runs after a successful save.
export function bulkSheet({ from = '', to = '', notices = false, onDone = () => {} } = {}) {
  const rows = []; let skippedLines = [], notes = [], fromFile = false, perRow = false, checks = [], loans = [], ignoredIds = [], batch = newKey(), seq = 0, timer = null, last = null, list, summary, fill, save;
  const dismissed = new Set(), body = h('div', {}), err = h('p', { class: 'err', role: 'alert' });
  const acctSel = select(accountOptions(), S.accounts.find((a) => !a.archived)?.id, { 'data-sheet': '' });
  const d = dialog('Add many transactions', body);
  const newRow = (x = {}) => ({ date: x.date || S.today, type: x.type || 'expense', amount: x.amount || '', description: x.description || '', categoryId: '', skip: false, dupDecided: false, errors: [], dup: '', sugg: null, offer: null, unsure: !!x.uncertain, accountId: x.accountId || '', toAccountId: x.toAccountId || '', ids: x.ids || [], notes: x.notes || '', hint: x.accountHint || '', fromApp: x.fromApp || '', setAsideId: x.setAsideId || '', toApp: x.toApp || '', el: null, status: null, sel: null });

  // ---------- from your bank / wallet alerts (Android app only) ----------
  const rowFromDraft = (x) => newRow({ date: x.date, type: x.type, amount: x.amount, description: x.description, notes: x.notes, ids: x.ids, accountHint: x.accountHint, setAsideId: x.setAsideId,
    accountId: x.setAsideAccountId || (x.type === 'transfer' ? accountForApp(x.fromApp, S.accounts) : accountForApp(x.app, S.accounts)), toAccountId: x.type === 'transfer' ? accountForApp(x.toApp, S.accounts) : '', fromApp: x.fromApp, toApp: x.toApp });
  function startNotices() {
    const p = pending(S.setAsides); ignoredIds = p.ignored; checks = p.checks.map((c) => ({ ...c })); loans = p.loans.map((l) => ({ ...l }));
    if (!p.rows.length && !p.checks.length && !p.loans.length) {
      captureDrop(p.ignored);
      body.replaceChildren(h('p', { class: 'sub' }, 'Nothing new was detected. When OPay, PalmPay or Moniepoint send you a transaction alert it waits here until you review it.'), h('div', { class: 'actions row' }, closer('Close'), h('button', { class: 'btn ghost', type: 'button', onclick: intro }, 'Add another way')));
      return;
    }
    rows.splice(0, rows.length, ...p.rows.map(rowFromDraft)); skippedLines = []; fromFile = false; perRow = true;
    notes = [`${plural(p.rows.length, 'transaction')} found in your alerts. Pick the account and category of each, then save. Anything you leave here stays pending.`, ...(p.rows.some((r) => r.setAsideId) ? ['Rows marked with a Set Aside are paid from it.'] : [])]; review();
  }

  // ---------- step 1: paste or start blank ----------
  function intro() {
    perRow = false; checks = []; ignoredIds = [];
    const waiting = captureSupported() ? pending(S.setAsides).count : 0;
    const dateIn = h('input', { type: 'date', value: from || S.today }), ta = h('textarea', { rows: 9, spellcheck: 'false', 'aria-label': 'Your notes', placeholder: 'Nov 3\nBolt 2500\nShoprite groceries 18,400\n+Salary 150000\n12/11 data 3k' });
    const read = () => {
      err.textContent = '';
      const r = parseLines(ta.value, { today: S.today, defaultDate: dateIn.value || S.today });
      if (!r.rows.length) { err.textContent = ta.value.trim() ? 'I could not find an amount in any line. Put the amount at the end, like "Bolt 2500".' : 'Paste or type your transactions first.'; return; }
      if (r.rows.length > MAX) { err.textContent = `That is ${r.rows.length} lines. Add up to ${MAX} at a time.`; return; }
      rows.splice(0, rows.length, ...r.rows.map(newRow)); skippedLines = r.skipped; fromFile = false; notes = []; review();
    };
    const busy = h('p', { class: 'fine', role: 'status' }), file = h('input', { type: 'file', 'aria-label': 'Statement file', accept: '.pdf,.xlsx,.csv,.tsv,.txt,application/pdf,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    file.addEventListener('change', async () => {
      const f = file.files?.[0]; if (!f) return; err.textContent = ''; busy.textContent = `Reading ${f.name}…`;
      try {
        const { readStatement } = await import('../lib/statement.js'), r = await readStatement(f, { today: S.today });
        if (!r.rows.length) { if (r.text) ta.value = r.text; err.textContent = 'I could not find the columns (Date, and Debit / Credit or Amount) in this file, so nothing was added. The text I read is in the box below: tidy it into one transaction per line and tap Read lines.'; return; }
        const days = r.rows.map((x) => x.date).sort();
        rows.splice(0, rows.length, ...r.rows.map(newRow)); skippedLines = r.skipped; fromFile = true;
        notes = [...r.notes, `${plural(r.rows.length, 'transaction')}, ${days[0] === days.at(-1) ? day(days[0], S.today) : `${day(days[0], S.today)} to ${day(days.at(-1), S.today)}`}.`]; review();
      } catch (e) { err.textContent = e.message || 'Could not read that file.'; } finally { busy.textContent = ''; }
    });
    const blank = () => { rows.splice(0, rows.length, ...Array.from({ length: 5 }, () => newRow({ date: dateIn.value || S.today }))); skippedLines = []; fromFile = false; notes = []; review(); };
    body.replaceChildren(
      from ? h('p', { class: 'rule' }, `Nothing is recorded ${from === to ? `on ${day(from, S.today)}` : `from ${day(from, S.today)} to ${day(to, S.today)}`}.`) : null,
      h('p', { class: 'sub' }, 'Read a statement, or type or paste what you spent and received. You check every row before anything is saved.'),
      waiting ? h('div', { class: 'bulk-file' }, h('p', {}, `${plural(waiting, 'transaction')} detected from your bank and wallet alerts.`), h('button', { class: 'btn small', type: 'button', onclick: startNotices }, 'Review them')) : null,
      field('Account', acctSel),
      h('div', { class: 'bulk-file' }, field('Statement (PDF, Excel or CSV)', file, 'Read on this phone. Only the rows you review are sent to Orbit. Password-protected PDFs and scans cannot be read.'), busy),
      h('p', { class: 'bulk-or' }, 'or type your own'),
      field('Date for lines without one', dateIn), field('Your notes', ta),
      h('p', { class: 'fine' }, 'A date on its own line ("Nov 3") or at the start of a line applies to the lines below it. Start a line with + for money in. Amounts like 2.5k work.'), err,
      h('div', { class: 'actions row' }, closer('Cancel'), h('button', { class: 'btn ghost', type: 'button', onclick: blank }, 'Blank rows'), h('button', { class: 'btn', type: 'button', onclick: read }, 'Read lines')));
    setTimeout(() => ta.focus({ preventScroll: true }), 50);
  }

  // ---------- step 2: review ----------
  const included = () => rows.filter((r) => !r.skip && (r.amount.trim() || r.description.trim()));
  const payload = (r) => ({ date: r.date, type: r.type, amount: r.amount, description: r.description, ...(r.type !== 'transfer' && r.categoryId ? { categoryId: r.categoryId } : {}),
    ...(perRow ? { accountId: r.accountId } : {}), ...(r.type === 'transfer' ? { toAccountId: r.toAccountId } : {}), ...(r.type === 'expense' && r.setAsideId ? { setAsideId: r.setAsideId } : {}), ...(r.notes ? { notes: r.notes } : {}) });
  const top = () => (perRow ? {} : { accountId: acctSel.value }); // alert rows each carry their own account; a row with none is refused, never put in a default one
  function review() {
    err.textContent = '';
    list = h('div', { class: 'bulk-list' }, rows.map(rowEl));
    summary = h('p', { class: 'bulk-sum', 'aria-live': 'polite' }, 'Checking…'); fill = h('button', { class: 'btn ghost small', type: 'button', hidden: '' });
    save = h('button', { class: 'btn', type: 'button', disabled: '', onclick: submit }, 'Save');
    acctSel.onchange = touch;
    body.replaceChildren(
      perRow ? null : field('Account for all rows', acctSel),
      notes.length ? h('p', { class: 'fine' }, notes.join(' ')) : null,
      skippedLines.length ? h('details', { class: 'bulk-skipped' }, h('summary', {}, fromFile ? `${plural(skippedLines.length, 'line')} could not be read as a transaction and ${skippedLines.length === 1 ? 'was' : 'were'} left out` : `${plural(skippedLines.length, 'line')} had no amount and ${skippedLines.length === 1 ? 'was' : 'were'} left out`), skippedLines.map((l) => h('p', { class: 'fine' }, l))) : null,
      checkPile(), loanPile(),
      summary, h('div', { class: 'row bulk-tools' }, fill, h('button', { class: 'btn ghost small', type: 'button', onclick: (e) => { const on = list.classList.toggle('only-loose'); e.currentTarget.textContent = on ? 'Show all rows' : 'Only rows without a category'; } }, 'Only rows without a category')), list,
      h('div', { class: 'row' }, h('button', { class: 'btn ghost small', type: 'button', onclick: () => { const r = addRow(); r.el.querySelector('input[type=text]')?.focus(); } }, icon('plus'), 'Add row')),
      err, h('div', { class: 'actions row' }, h('button', { class: 'btn ghost', type: 'button', onclick: () => { clearTimeout(timer); seq++; intro(); } }, 'Back'), save));
    touch();
  }
  // Alerts you marked as a loan or debt on the phone. They are recorded as debts (never as plain transactions), one at a time, after you confirm who and which account.
  const LOAN_LABEL = { borrowed: 'I borrowed this', lent: 'I lent this', repayment: 'A loan repayment' };
  function loanPile() {
    if (!loans.length) return null;
    const box = h('div', { class: 'bulk-checks bulk-loans' });
    const card = (l) => {
      const who = h('input', { type: 'text', maxlength: 100, value: l.counterparty || '', placeholder: l.kind === 'repayment' ? 'Optional' : 'Who?', 'aria-label': 'Person' }), msg = h('p', { class: 'err', role: 'alert' });
      const account = select(accountOptions({ blank: 'Choose account' }), accountForApp(l.app, S.accounts), { 'aria-label': 'Account' });
      const debtSel = h('div', {}); let debts = [], debtPick = null;
      if (l.kind === 'repayment') api('GET', '/debts').then((r) => {
        debts = (r.debts || []).filter((x) => x.status === 'open' && x.direction === (l.direction === 'in' ? 'lent' : 'borrowed'));
        debtPick = select([{ value: '', label: debts.length ? 'Which loan?' : 'No open loan to repay' }, ...debts.map((x) => ({ value: x.id, label: `${x.counterparty} · ${money(x.outstandingMinor, x.currency)} left` }))], '', { 'aria-label': 'Loan' });
        debtSel.replaceChildren(field(l.direction === 'in' ? 'Who paid you back' : 'Which loan you paid', debtPick));
      }).catch(() => {});
      const finish = () => { captureDrop(l.ids); loans.splice(loans.indexOf(l), 1); toast('Recorded'); draw(); onDone?.(); };
      const record = async (override = false) => {
        msg.textContent = ''; const key = `${l.ids.join('-')}-${l.kind}`.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 80).padEnd(8, '0'); // same alert + same choice = same key, so a double tap never records twice
        try {
          if (l.kind === 'repayment') { if (!debtPick?.value) { msg.textContent = 'Choose which loan this repays.'; return; } await api('POST', `/debts/${debtPick.value}/repayments`, { amount: l.amount, accountId: account.value, date: l.date, idempotencyKey: `loan-${key}` }); }
          else await api('POST', '/debts', { direction: l.kind, counterparty: who.value, amount: l.amount, accountId: account.value, startDate: l.date, idempotencyKey: `loan-${key}`, ...(override ? { overrideLimit: true } : {}) });
          finish();
        } catch (x) {
          msg.textContent = x.message;
          if (x.code === 'loan_limit_exceeded' && x.details?.overrideAllowed) msg.append(' ', h('button', { type: 'button', class: 'bulk-link', onclick: () => record(true) }, 'Borrow anyway'));
        }
      };
      return h('div', { class: 'bulk-check' }, h('p', {}, h('b', {}, LOAN_LABEL[l.kind]), ` · ${defaultCurrency()} ${l.amount} · ${l.appLabel} · ${l.date}`), l.kind === 'repayment' ? debtSel : field('Person', who), field('Account', account), msg,
        h('div', { class: 'row' }, h('button', { class: 'btn small', type: 'button', onclick: () => record() }, 'Record'),
          h('button', { class: 'btn ghost small', type: 'button', onclick: () => { l.ids.forEach((i) => dismissed.add(i)); captureDrop(l.ids); loans.splice(loans.indexOf(l), 1); draw(); } }, 'Dismiss')));
    };
    const draw = () => box.replaceChildren(h('p', { class: 'bulk-sum' }, loans.length ? `${plural(loans.length, 'loan or debt alert')} to record` : 'Loans recorded'), ...loans.map(card));
    draw(); return box;
  }

  function addRow() {
    const r = newRow({ date: rows.at(-1)?.date }); rows.push(r); list.append(rowEl(r)); touch(); return r;
  }
  const redraw = () => list.replaceChildren(...rows.map(rowEl));
  // Alerts that could be a reward, a refund or something unclear: you decide. Nothing here is saved unless you add it.
  function checkPile() {
    if (!checks.length) return null;
    const box = h('div', { class: 'bulk-checks' }, h('p', { class: 'bulk-sum' }, `${plural(checks.length, 'alert')} to check`));
    const draw = () => box.replaceChildren(h('p', { class: 'bulk-sum' }, checks.length ? `${plural(checks.length, 'alert')} to check` : 'All checked'), ...checks.map((c) => {
      const add = (type) => { const r = newRow({ date: c.date, type, amount: c.amount, description: `${c.appLabel}: ${c.title || 'alert'}`.slice(0, 120), notes: `${c.appLabel} notification`, ids: c.ids, accountId: accountForApp(c.app, S.accounts) }); rows.push(r); checks.splice(checks.indexOf(c), 1); redraw(); draw(); touch(); };
      return h('div', { class: 'bulk-row' }, h('p', { class: 'fine' }, `${c.appLabel} · ${day(c.date, S.today)} · ${c.amount}`), h('p', {}, c.text.slice(0, 220)), h('p', { class: 'bulk-warn' }, c.reason),
        h('div', { class: 'row' }, h('button', { class: 'btn ghost small', type: 'button', onclick: () => add('expense') }, 'Add as money out'), h('button', { class: 'btn ghost small', type: 'button', onclick: () => add('income') }, 'Add as money in'),
          h('button', { class: 'btn ghost small', type: 'button', onclick: () => { c.ids.forEach((i) => dismissed.add(i)); checks.splice(checks.indexOf(c), 1); draw(); } }, 'Dismiss')));
    }));
    draw(); return box;
  }
  const splitMove = (r) => { // "Not a transfer": one expense from the first account and one income into the second
    const i = rows.indexOf(r), a = newRow({ date: r.date, type: 'expense', amount: r.amount, description: `To ${r.toApp || 'another account'}`, notes: r.notes, ids: r.ids, accountId: r.accountId }), b = newRow({ date: r.date, type: 'income', amount: r.amount, description: `From ${r.fromApp || 'another account'}`, notes: r.notes, accountId: r.toAccountId });
    rows.splice(i, 1, a, b); redraw(); touch();
  };
  function rowEl(r) {
    const date = h('input', { type: 'date', value: r.date, 'aria-label': 'Date' }), amt = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', value: r.amount, placeholder: '0.00', 'aria-label': 'Amount' });
    const desc = h('input', { type: 'text', maxlength: 200, value: r.description, placeholder: 'What was it for?', 'aria-label': 'Description' }), catWrap = h('div', {}), status = h('div', { class: 'bulk-status', hidden: '' });
    const kind = h('button', { type: 'button', 'aria-label': 'Money out or in. Tap to switch.' });
    const drawKind = () => { kind.className = `bulk-kind ${r.type}`; kind.textContent = r.type === 'income' ? 'In' : r.type === 'transfer' ? 'Move' : 'Out'; };
    const saChip = h('div', { class: 'bulk-setaside' });
    const drawChip = () => { const sa = r.setAsideId && setAsideOf(r.setAsideId); saChip.replaceChildren(...(sa ? [h('span', { class: 'chip set-aside-chip' }, `Paid from ${sa.name}`), h('button', { type: 'button', class: 'bulk-link', onclick: () => { r.setAsideId = ''; drawChip(); touch(); } }, 'Not from a Set Aside')] : [])); };
    const acct = (prop, label) => { const s = select(accountOptions({ blank: 'Choose account' }), r[prop] || '', { 'aria-label': label }); s.addEventListener('change', () => { r[prop] = s.value; if (prop === 'accountId' && r.setAsideId && setAsideOf(r.setAsideId)?.parentAccountId !== s.value) { r.setAsideId = ''; saChip.replaceChildren(); } touch(); }); return s; };
    const drawCat = () => { if (r.type === 'transfer') { catWrap.replaceChildren(); return; } const s = select(categoryOptions(r.type), r.categoryId, { 'aria-label': 'Category' }); r.sel = s; s.addEventListener('change', () => { r.categoryId = s.value; r.sugg = r.categoryId ? null : r.sugg; offerSimilar(r); paint(r); touch(); }); catWrap.replaceChildren(s); };
    const edited = () => { r.skip = false; r.dupDecided = false; r.dup = ''; r.errors = []; paint(r); touch(); };
    date.addEventListener('change', () => { r.date = date.value; edited(); }); amt.addEventListener('input', () => { r.amount = amt.value; edited(); }); desc.addEventListener('input', () => { r.description = desc.value; edited(); });
    kind.addEventListener('click', () => { if (r.type === 'transfer') return; r.type = r.type === 'income' ? 'expense' : 'income'; if (r.type === 'income') r.setAsideId = ''; r.categoryId = ''; r.sugg = null; r.offer = null; r.unsure = false; drawKind(); drawCat(); edited(); });
    amt.addEventListener('keydown', (e) => { if (e.key !== 'Enter') return; e.preventDefault(); const next = rows[rows.indexOf(r) + 1] || addRow(); next.el.querySelector('input[type=text]')?.focus(); });
    const del = h('button', { type: 'button', class: 'btn ghost small', 'aria-label': 'Remove this row', onclick: () => { r.ids.forEach((i) => dismissed.add(i)); rows.splice(rows.indexOf(r), 1); r.el.remove(); touch(); } }, icon('x'));
    drawKind(); drawCat(); drawChip();
    const accts = !perRow ? null : r.type === 'transfer' ? h('div', { class: 'bulk-accts' }, acct('accountId', 'From account'), h('span', {}, '→'), acct('toAccountId', 'To account')) : h('div', { class: 'bulk-accts' }, acct('accountId', 'Account'));
    r.el = h('div', { class: 'bulk-row' }, h('div', { class: 'bulk-line' }, date, kind, del), desc, accts, saChip, h('div', { class: 'two' }, amt, catWrap), status); r.status = status; paint(r);
    return r.el;
  }
  function paint(r) {
    const bits = [];
    for (const e of r.errors) bits.push(h('span', { class: 'err' }, e));
    if (r.dup && !r.errors.length) bits.push(h('span', { class: 'bulk-warn' }, r.skip ? `${r.dup}, so it will be skipped. ` : `${r.dup}. `), h('button', { type: 'button', class: 'bulk-link', onclick: () => { r.skip = !r.skip; paint(r); touch(); } }, r.skip ? 'Add anyway' : 'Skip it'));
    if (r.type === 'transfer' && !r.errors.length) bits.push(h('span', { class: 'bulk-warn' }, 'Both apps sent an alert for this, so it is one move between your accounts. '), h('button', { type: 'button', class: 'bulk-link', onclick: () => splitMove(r) }, 'Not a transfer? Split it'));
    if (r.hint && !r.errors.length && perRow) bits.push(h('span', { class: 'fine' }, `Alert said account ${r.hint}`));
    if (r.unsure && !r.errors.length) bits.push(h('span', { class: 'bulk-warn' }, 'The statement gives no sign here. Is this money in or out?'));
    if (r.sugg && !r.categoryId && !r.skip) bits.push(h('button', { type: 'button', class: 'bulk-link', onclick: () => applySuggestion(r) }, `Use ${r.sugg.categoryPath}?`));
    if (r.offer) bits.push(h('button', { type: 'button', class: 'bulk-link', onclick: () => applyOffer(r) }, `Use ${catPath(r.offer.categoryId) || 'this category'} for ${plural(r.offer.rows.length, 'similar row')}?`));
    r.el?.classList.toggle('has-cat', !!r.categoryId);
    r.status.replaceChildren(...bits); r.status.hidden = !bits.length; r.el?.classList.toggle('skip', r.skip); r.el?.classList.toggle('bad', r.errors.length > 0);
  }
  const setCat = (r, id) => { if (!r.sel || (id && ![...r.sel.options].some((o) => o.value === id))) return false; r.categoryId = id; r.sel.value = id; r.sugg = null; r.offer = null; return true; };
  function applySuggestion(r) { if (r.sugg && setCat(r, r.sugg.categoryId)) { paint(r); touch(); } }
  // After you categorise one row, offer the same category for other uncategorised rows that look alike (same first two words, same direction).
  const likeKey = (t) => String(t || '').toLowerCase().replace(/[0-9]+/g, ' ').replace(/[^a-z\s]/g, ' ').split(/\s+/).filter((w) => w.length > 2).slice(0, 2).join(' ');
  function offerSimilar(r) {
    r.offer = null; const k = likeKey(r.description); if (!r.categoryId || !k) return;
    const like = rows.filter((x) => x !== r && !x.skip && !x.categoryId && x.type === r.type && likeKey(x.description) === k);
    if (like.length) r.offer = { categoryId: r.categoryId, rows: like };
  }
  function applyOffer(r) { const { categoryId, rows: like } = r.offer; r.offer = null; like.forEach((x) => { if (setCat(x, categoryId)) paint(x); }); paint(r); touch(); }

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
    let r; try { r = await api('POST', '/transactions/bulk', { rows: live.map(payload), ...top(), dryRun: true }); }
    catch (e) { if (mine === seq) { err.textContent = e.message; summary.textContent = ''; } return; }
    if (mine !== seq) return; err.textContent = '';
    let moved = false;
    live.forEach((row, i) => {
      const x = r.rows[i]; row.errors = x.errors; row.sugg = x.suggestion;
      row.dup = x.duplicate === 'existing' ? 'Looks like one you already recorded' : x.duplicate === 'similar' ? 'Same amount and day as one you already have' : x.duplicate === 'batch' ? `Same as row ${rows.indexOf(live[x.duplicateOfRow - 1]) + 1}` : '';
      if (row.dup && !row.dupDecided) { row.dupDecided = true; row.skip = true; moved = true; } // skipped unless you say otherwise: pasting notes that overlap what you already have is the usual cause
    });
    rows.forEach(paint);
    if (moved) { check(); return; } // totals must not count what was just skipped
    last = r; ready();
    const money_ = Object.entries(r.totals).map(([c, t]) => [t.expense ? `${money(t.expense, c)} out` : '', t.income ? `${money(t.income, c)} in` : ''].filter(Boolean).join(' · ')).join(' | ');
    const skipped = rows.filter((x) => x.skip).length, loose = rows.filter((x) => x.sugg && !x.categoryId && !x.skip);
    summary.textContent = [plural(r.valid, 'row') + ' ready', money_, r.transfers ? plural(r.transfers, 'transfer') : '', r.invalid ? `${r.invalid} to fix` : '', skipped ? `${skipped} skipped` : ''].filter(Boolean).join(' · ');
    fill.hidden = !loose.length; fill.textContent = `Fill ${plural(loose.length, 'category')} from your history`; fill.onclick = () => { loose.forEach(applySuggestion); };
  }
  async function submit() {
    if (!last || last.invalid) return;
    save.disabled = true; save.textContent = 'Saving…'; err.textContent = '';
    try {
      const r = await api('POST', '/transactions/bulk', { rows: included().map(payload), ...top(), batchId: batch, confirm: true, source: fromFile ? 'statement' : 'bulk' });
      if (perRow) captureDrop([...rows.flatMap((x) => x.ids), ...dismissed, ...ignoredIds]); // saved, skipped as duplicates, or dismissed: all dealt with. Unchecked alerts stay pending.
      d.close(); toast(`Added ${plural(r.created, 'transaction')}${r.replayed ? ` (${r.replayed} were already saved)` : ''}`); (r.warnings || []).slice(0, 2).forEach((w) => toast(w.message)); await onDone(r);
    } catch (x) { err.textContent = x.message; ready(); }
  }
  if (notices) startNotices(); else intro();
  return d;
}
