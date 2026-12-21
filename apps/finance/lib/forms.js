// Shared form pieces: selects, the add/edit transaction sheet, and the confirm dialog.
import { h, toast, api, newKey } from './api.js';
import { dialog, closer } from '/shared/ui.js';
import { icon, iconName } from '/shared/icons.js';
import { bankOptionMeta } from './banks.js';
import { money, decimal, TYPE_LABEL } from './fmt.js';
import { syncSetAsideLabels } from './capture.js';

export const S = { me: null, meta: null, settings: null, accounts: [], cats: [], today: '', setAsides: [], setAsidesAll: [] };

export async function loadBase() {
  const [meta, settings, accounts, cats, sas] = await Promise.all([api('GET', '/meta'), api('GET', '/settings'), api('GET', '/accounts'), api('GET', '/categories'), api('GET', '/set-asides?all=true')]);
  const active = sas.setAsides.filter((x) => x.status === 'active');
  Object.assign(S, { meta, settings: settings.settings, accounts: accounts.accounts, cats: cats.categories, today: meta.today, setAsidesAll: sas.setAsides, setAsides: active });
  // Orbit is unlocked right now, so the Android alert popup may be given the Set Aside NAMES (never an amount) to tag a bank alert with.
  syncSetAsideLabels(active.map((x) => ({ id: x.id, name: x.name, parentAccountId: x.parentAccountId, parentName: x.parentName })));
  return S;
}
export const acctName = (id) => { const a = S.accounts.find((x) => x.id === id); if (!a) return 'Unknown account'; const p = a.parentId && S.accounts.find((x) => x.id === a.parentId); return p ? `${p.name} › ${a.name}` : a.name; };
export const acct = (id) => S.accounts.find((a) => a.id === id);
export const catPath = (id) => S.cats.find((c) => c.id === id)?.path || '';
export const defaultCurrency = () => S.settings?.currency || 'NGN';

export const field = (label, input, hint) => h('label', {}, label, input, hint ? h('span', { class: 'hint' }, hint) : null);
export const catMeta = (id) => {
  const c = S.cats.find((x) => x.id === id);
  if (!c) return null;
  const p = c.parentId ? S.cats.find((x) => x.id === c.parentId) : null;
  const color = /^#[0-9a-fA-F]{6}$/.test(c.color || '') ? c.color : /^#[0-9a-fA-F]{6}$/.test(p?.color || '') ? p.color : '#FF8A3D';
  return { icon: iconName(c.icon || p?.icon || ''), color };
};
export const optionEls = (options) => options.map((o) => h('option', {
  value: o.value,
  'data-icon': o.icon || null,
  'data-color': o.color || null,
  'data-badge': o.badge || null,
  'data-bg': o.bg || null,
  'data-fg': o.fg || null,
}, o.label));
export function select(options, value, props = {}) {
  const s = h('select', props, optionEls(options));
  s.value = value ?? options[0]?.value ?? ''; return s;
}
// A Set Aside is picked in the SAME list as accounts, indented under the account it belongs to. Its value is "sa:<id>"; splitAccountValue() turns
// that back into { accountId, setAsideId } for the server, which re-checks everything (the account, that it is active, and how much is left).
export const SA = 'sa:';
export const setAsideOf = (id) => S.setAsidesAll.find((x) => x.id === id) || null;
export const splitAccountValue = (value) => {
  const v = String(value || ''); if (!v.startsWith(SA)) return { accountId: v, setAsideId: '' };
  const sa = setAsideOf(v.slice(SA.length)); return { accountId: sa?.parentAccountId || '', setAsideId: sa?.id || '' };
};
// setAsides: true shows the active ones under their account; keepSetAside: also show this one (a transaction already recorded against a dissolved one).
export const accountOptions = ({ include = true, blank = null, exclude = null, currency = null, setAsides = false, keepSetAside = null } = {}) => {
  const out = blank ? [{ value: '', label: blank }] : [];
  for (const a of S.accounts.filter((x) => !x.archived && x.id !== exclude && (!currency || x.currency === currency))) {
    out.push({ value: a.id, label: `${acctName(a.id)} · ${a.currency}`, ...bankOptionMeta(a) });
    if (setAsides || keepSetAside) for (const x of S.setAsidesAll.filter((y) => y.parentAccountId === a.id && (y.id === keepSetAside || (setAsides && y.status === 'active')))) out.push({ value: SA + x.id, label: `\u2003↳ ${x.name}${x.status === 'active' ? '' : ' (dissolved)'}`, icon: 'wallet', color: '#ff8a3d' });
  }
  return out;
};
export function categoryOptions(kind, { blank = 'No category', selected = null } = {}) {
  const list = S.cats.filter((c) => c.kind === kind && (!c.archived || c.id === selected)).sort((a, b) => a.path.localeCompare(b.path));
  return [{ value: '', label: blank }, ...list.map((c) => {
    const m = catMeta(c.id) || { icon: 'tag', color: '#FF8A3D' };
    return { value: c.id, label: `${'\u2003'.repeat(c.depth)}${c.name}`, icon: m.icon, color: m.color };
  })];
}

// Add / edit sheet. `txn` = existing transaction to edit; `preset` = fields to start with. onDone() runs after a successful save.
export function txnSheet({ txn = null, preset = {}, onDone = () => {} } = {}) {
  const editing = !!txn, key = newKey(), base = txn || preset;
  let type = base.type || 'expense';
  const types = editing ? [txn.type] : ['expense', 'income', 'transfer', 'refund', 'adjustment'];
  const err = h('p', { class: 'err', role: 'alert' }), body = h('div', {});
  const amount = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', placeholder: '0.00', class: 'big-amount', value: txn ? decimal(txn.amountMinor, txn.currency) : base.amount || '', 'aria-label': 'Amount' });
  const eligible = () => type === 'expense' || type === 'transfer' || (type === 'adjustment' && dir.value === 'decrease'); // the kinds of outgoing money a Set Aside can pay
  const startValue = base.setAsideId ? SA + base.setAsideId : base.accountId || S.accounts.find((a) => !a.archived)?.id;
  const accountSel = select(accountOptions({ setAsides: type === 'expense' || type === 'transfer', keepSetAside: base.setAsideId || null }), startValue, { 'data-sheet': '' });
  let shownElig = null; const saNote = h('p', { class: 'fine set-aside-note', hidden: '' });
  const refillAccounts = () => { // swap the list in place when the kind of transaction changes, keeping the choice where it is still valid
    const e = eligible(); if (e === shownElig) return; shownElig = e;
    const keep = accountSel.value, { accountId } = splitAccountValue(keep);
    accountSel.replaceChildren(...optionEls(accountOptions({ setAsides: e, keepSetAside: base.setAsideId || null })));
    accountSel.value = [...accountSel.options].some((o) => o.value === keep) ? keep : accountId;
  };
  const toSel = select(accountOptions({ blank: 'Choose…' }), base.toAccountId || '', { 'data-sheet': '' });
  const catSel = () => select(categoryOptions(type === 'income' ? 'income' : 'expense', { selected: base.categoryId }), base.categoryId || '', { 'data-sheet': '' });
  let cat = catSel();
  const date = h('input', { type: 'date', value: txn?.localDate || base.date || S.today, max: '' }), time = h('input', { type: 'time', value: '' });
  const desc = h('input', { type: 'text', maxlength: 200, value: txn?.description || base.description || '', placeholder: 'What was it for?' });
  const who = h('input', { type: 'text', maxlength: 100, value: txn?.counterparty || base.counterparty || '', placeholder: type === 'income' ? 'Who paid you?' : 'Who did you pay?' });
  const tags = h('input', { type: 'text', value: (txn?.tags || []).join(' '), placeholder: 'space-separated' }), notes = h('textarea', { rows: 2, maxlength: 1000 }, txn?.notes || '');
  const fee = h('input', { type: 'text', inputmode: 'decimal', placeholder: '0.00', value: txn?.feeMinor ? decimal(txn.feeMinor, txn.currency) : '' });
  const toAmount = h('input', { type: 'text', inputmode: 'decimal', placeholder: 'Amount that arrives' });
  const dir = select([{ value: 'increase', label: 'Increase the balance' }, { value: 'decrease', label: 'Decrease the balance' }], txn?.direction || 'increase');
  const refundOf = h('input', { type: 'hidden', value: txn?.refundOf || base.refundOf || '' });
  const rules = h('p', { class: 'rule' });
  // Smart suggestion: after you type what it was for, fill the category (and amount) you used for similar ones before. Only fills empty fields.
  const smartNote = h('p', { class: 'fine smart-note', hidden: '' });
  let smartTimer = null, smartSeen = '';
  if (!editing) desc.addEventListener('input', () => {
    clearTimeout(smartTimer); const q = desc.value.trim();
    if (q.length < 3 || !['expense', 'income', 'refund'].includes(type) || q === smartSeen) return;
    smartTimer = setTimeout(async () => {
      try {
        const { suggestion: sg } = await api('GET', `/smart/suggest?q=${encodeURIComponent(q)}&type=${type}`); smartSeen = q; if (!sg || desc.value.trim() !== q) return;
        const bits = [];
        if (sg.categoryId && cat && !cat.value && [...cat.options].some((o) => o.value === sg.categoryId)) { cat.value = sg.categoryId; cat.dispatchEvent(new Event('change', { bubbles: true })); bits.push(sg.categoryPath || 'category'); }
        if (sg.typicalMinor && !amount.value.trim() && sg.currency) { amount.value = decimal(sg.typicalMinor, sg.currency); bits.push(money(sg.typicalMinor, sg.currency)); }
        if (bits.length) { smartNote.textContent = `Suggested from ${sg.count} similar: ${bits.join(', ')}. Change it if that is wrong.`; smartNote.hidden = false; }
      } catch { /* suggestions are optional */ }
    }, 350);
  });
  const RULE = { expense: 'Counts as spending.', income: 'Counts as income.', transfer: 'Moves your own money. Not income or spending (a fee counts as spending).', refund: 'Money back for a purchase. Not income: it reduces spending in that category.', adjustment: 'Corrects the balance. Not income or spending.' };
  function draw() {
    rules.textContent = RULE[type] || '';
    const needsCat = type === 'income' || type === 'expense' || (type === 'refund' && !refundOf.value);
    refillAccounts();
    const from = splitAccountValue(accountSel.value), fromSa = from.setAsideId ? setAsideOf(from.setAsideId) : null;
    saNote.hidden = !fromSa; saNote.textContent = fromSa ? (fromSa.status === 'active' ? `Paid from your "${fromSa.name}" Set Aside, which has ${money(fromSa.remainingMinor, fromSa.currency)} left. It can never be overspent.` : `"${fromSa.name}" has been dissolved. This transaction stays linked to it.`) : '';
    const cross = type === 'transfer' && acct(from.accountId) && acct(toSel.value) && acct(from.accountId).currency !== acct(toSel.value).currency;
    body.replaceChildren(
      field('Amount', amount),
      field(type === 'transfer' ? 'From' : type === 'income' ? 'Paid into' : 'Account', accountSel), saNote,
      type === 'transfer' ? field('To', toSel) : null, cross ? field(`Amount that arrives (${acct(toSel.value).currency})`, toAmount) : null,
      type === 'transfer' ? field('Transfer fee (optional)', fee) : null,
      type === 'adjustment' ? field('Direction', dir) : null,
      needsCat ? field('Category', cat) : null,
      ['income', 'expense', 'refund'].includes(type) ? field(type === 'income' ? 'From' : 'Payee', who) : null,
      field('Description', desc), smartNote, h('div', { class: 'two' }, field('Date', date), field('Time (optional)', time)),
      h('details', {}, h('summary', {}, 'More details'), field('Tags', tags), field('Notes', notes)), rules);
  }
  const seg = h('div', { class: 'seg5', role: 'tablist' }, types.map((t) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(t === type), class: t === type ? 'on' : '', disabled: editing && t !== type ? '' : null, onclick: () => { type = t; cat = catSel(); seg.querySelectorAll('button').forEach((b, i) => { b.className = types[i] === type ? 'on' : ''; b.setAttribute('aria-selected', String(types[i] === type)); }); draw(); } }, (t === 'adjustment' ? 'Adjust' : TYPE_LABEL[t]))));
  accountSel.addEventListener('change', draw); toSel.addEventListener('change', draw); dir.addEventListener('change', draw);
  draw();
  const save = h('button', { class: 'btn', type: 'submit' }, editing ? 'Save changes' : 'Save');
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ''; save.disabled = true; save.textContent = 'Saving…'; // disabled while in flight: a double tap cannot submit twice
    const from = splitAccountValue(accountSel.value);
    const b = { type, amount: amount.value, accountId: from.accountId, description: desc.value, counterparty: ['income', 'expense', 'refund'].includes(type) ? who.value : '', tags: tags.value.split(/[\s,]+/).filter(Boolean), notes: notes.value };
    if (!editing || date.value !== txn.localDate) b.date = date.value; // keep the original time of day unless the date was changed
    if (time.value) b.time = time.value;
    if (type === 'income' || type === 'expense' || (type === 'refund' && !refundOf.value)) b.categoryId = cat.value || null;
    if (type === 'transfer') { b.toAccountId = toSel.value; b.fee = fee.value; if (toAmount.value) b.toAmount = toAmount.value; }
    if (type === 'adjustment') b.direction = dir.value;
    if (eligible()) b.setAsideId = from.setAsideId || null; // paid from a Set Aside, or not (the server checks the account, the kind of transaction and what is left)
    if (type === 'refund' && refundOf.value) b.refundOf = refundOf.value;
    try {
      const r = editing ? await api('PATCH', `/transactions/${txn.id}`, { ...b, type: undefined, expectedVersion: txn.version }) : await api('POST', '/transactions', { ...b, idempotencyKey: key });
      d.close(); toast(editing ? 'Changes saved' : r.replayed ? 'Already saved' : 'Saved'); (r.warnings || []).forEach((w) => toast(w.message)); await onDone(r);
    } catch (x) { err.textContent = x.status === 409 && x.code === 'stale' ? `${x.message}` : x.message; save.disabled = false; save.textContent = editing ? 'Save changes' : 'Save'; }
  } }, body, err, h('div', { class: 'actions row' }, closer('Cancel'), save));
  const d = dialog(editing ? 'Edit transaction' : 'New transaction', seg, form);
  setTimeout(() => amount.focus({ preventScroll: true }), 50);
  return d;
}

export function confirmSheet({ title, message, confirmLabel = 'Confirm', danger = false, extra = null, onConfirm }) {
  const err = h('p', { class: 'err', role: 'alert' }), go = h('button', { class: `btn ${danger ? 'danger' : ''}`, type: 'button' }, confirmLabel);
  const d = dialog(title, h('p', {}, message), extra, err, h('div', { class: 'actions row' }, closer('Cancel'), go));
  go.addEventListener('click', async () => { go.disabled = true; err.textContent = ''; try { await onConfirm(); d.close(); } catch (x) { err.textContent = x.message; go.disabled = false; } });
  return d;
}
export const emptyState = (title, text, action) => h('div', { class: 'empty' }, h('b', {}, title), h('p', { class: 'muted' }, text), action || null);
export const iconBtn = (name, label, onclick) => h('button', { class: 'btn ghost small', type: 'button', 'aria-label': label, title: label, onclick }, icon(name));
