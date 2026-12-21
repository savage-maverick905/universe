// Set Asides on an account: money you have marked as spoken for. The server does every sum (ledger.js); this file only shows what it returns and sends what you type.
// A Set Aside never moves cash. "Counts in available balance" decides whether what is left in it is treated as spendable or locked away.
import { h, api, toast } from '../lib/api.js';
import { S, field, loadBase } from '../lib/forms.js';
import { money, decimal } from '../lib/fmt.js';
import { dialog, closer } from '/shared/ui.js';
import { icon } from '/shared/icons.js';

const pct = (a, b) => (b > 0 ? Math.max(0, Math.min(100, Math.round((a / b) * 100))) : 0); // a bar's width only

function amountSheet({ title, intro, label, confirm, initial = '', allowEmpty = false, onSave }) {
  const amount = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', placeholder: allowEmpty ? 'Leave empty for all' : '0.00', class: 'big-amount', value: initial, 'aria-label': label });
  const err = h('p', { class: 'err', role: 'alert' }), go = h('button', { class: 'btn', type: 'submit' }, confirm);
  const d = dialog(title, h('form', { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ''; go.disabled = true;
    try { await onSave(amount.value.trim()); d.close(); } catch (x) { err.textContent = x.message; go.disabled = false; }
  } }, intro ? h('p', { class: 'muted' }, intro) : null, field(label, amount), err, h('div', { class: 'actions row' }, closer('Cancel'), go)));
  setTimeout(() => amount.focus({ preventScroll: true }), 50);
  return d;
}

export function setAsideSheet({ account, setAside = null, done = () => {} }) {
  const editing = !!setAside, cur = account.currency;
  const name = h('input', { type: 'text', maxlength: 60, required: '', value: setAside?.name || '', placeholder: 'e.g. Rent, Emergency, School fees', 'aria-label': 'Name' });
  const purpose = h('input', { type: 'text', maxlength: 120, value: setAside?.purpose || '', placeholder: 'What is it for? (optional)' });
  const notes = h('textarea', { rows: 2, maxlength: 500 }, setAside?.notes || '');
  const amount = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', class: 'big-amount', placeholder: '0.00', 'aria-label': 'Amount to set aside' });
  const target = h('input', { type: 'text', inputmode: 'decimal', placeholder: 'Optional goal', value: setAside?.targetMinor ? decimal(setAside.targetMinor, cur) : '' });
  const include = h('input', { type: 'checkbox', role: 'switch', checked: setAside?.includeInBalance ? '' : null });
  const err = h('p', { class: 'err', role: 'alert' }), save = h('button', { class: 'btn', type: 'submit' }, editing ? 'Save changes' : 'Set aside');
  const d = dialog(editing ? 'Edit Set Aside' : `New Set Aside in ${account.name}`, h('form', { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ''; save.disabled = true;
    try {
      if (editing) await api('PATCH', `/set-asides/${setAside.id}`, { name: name.value, purpose: purpose.value, notes: notes.value, target: target.value.trim() || null, includeInBalance: include.checked, expectedVersion: setAside.version });
      else await api('POST', '/set-asides', { parentAccountId: account.id, name: name.value, purpose: purpose.value, notes: notes.value, amount: amount.value, target: target.value.trim() || null, includeInBalance: include.checked });
      d.close(); toast(editing ? 'Saved' : 'Set aside'); await loadBase(); await done();
    } catch (x) { err.textContent = x.message; save.disabled = false; }
  } },
  editing ? null : h('p', { class: 'muted' }, `The money stays in ${account.name}. Setting it aside only marks it as spoken for; spend it by choosing this Set Aside when you add a transaction.`),
  field('Name', name), editing ? null : field(`Amount to set aside (${cur})`, amount), field('Purpose', purpose), field('Goal (optional)', target),
  h('label', { class: 'toggle-row' }, include, h('span', {}, 'Count what is left in my available balance'), ),
  h('p', { class: 'fine' }, 'Off (the usual): the money is locked away and your Available balance is lower by that much. On: it still shows as available.'),
  h('details', {}, h('summary', {}, 'Notes'), notes), err, h('div', { class: 'actions row' }, closer('Cancel'), save)));
  setTimeout(() => name.focus({ preventScroll: true }), 50);
  return d;
}

export const topUpSheet = (sa, done) => amountSheet({ title: `Top up ${sa.name}`, intro: 'Mark more of this account as spoken for. It must be money you have not already set aside.', label: `Amount (${sa.currency})`, confirm: 'Top up',
  onSave: async (amount) => { await api('POST', `/set-asides/${sa.id}/top-up`, { amount }); toast('Topped up'); await loadBase(); await done(); } });

export const releaseSheet = (sa, done) => amountSheet({ title: `Release from ${sa.name}`, label: `Amount to release (${sa.currency})`, confirm: 'Release', allowEmpty: true,
  intro: `Gives earmarked money back to the account's available balance. No cash moves. Release everything (leave the amount empty) and this Set Aside is dissolved, with its history kept.`,
  onSave: async (amount) => { const r = await api('POST', `/set-asides/${sa.id}/release`, amount ? { amount } : {}); toast(r.setAside.status === 'dissolved' ? 'Released and dissolved' : 'Released'); await loadBase(); await done(); } });

function row(sa, done) {
  const left = Math.max(0, sa.remainingMinor), fill = pct(left, sa.earmarkedMinor);
  const flip = h('input', { type: 'checkbox', role: 'switch', 'aria-label': `Count ${sa.name} in the available balance`, checked: sa.includeInBalance ? '' : null });
  flip.addEventListener('change', async () => { flip.disabled = true; try { await api('PATCH', `/set-asides/${sa.id}`, { includeInBalance: flip.checked, expectedVersion: sa.version }); await loadBase(); await done(); } catch (x) { toast(x.message); flip.checked = !flip.checked; flip.disabled = false; } });
  return h('div', { class: 'sa-row' },
    h('div', { class: 'sa-top' }, h('span', { class: 'txt' }, h('b', {}, sa.name), sa.purpose ? h('small', {}, sa.purpose) : null), h('b', { class: 'sa-left' }, money(left, sa.currency))),
    h('div', { class: 'meter', role: 'img', 'aria-label': `${fill}% of ${sa.name} left` }, h('i', { style: `width:${fill}%` })),
    h('small', { class: 'muted' }, `${money(sa.spentMinor, sa.currency)} spent of ${money(sa.earmarkedMinor, sa.currency)} set aside`),
    h('label', { class: 'toggle-row sa-toggle' }, flip, h('span', {}, 'Counts in available balance')),
    h('div', { class: 'row tight' }, h('button', { class: 'btn ghost small', type: 'button', onclick: () => topUpSheet(sa, done) }, 'Top up'), h('button', { class: 'btn ghost small', type: 'button', onclick: () => releaseSheet(sa, done) }, 'Release'),
      h('button', { class: 'btn ghost small', type: 'button', onclick: () => setAsideSheet({ account: S.accounts.find((a) => a.id === sa.parentAccountId), setAside: sa, done }) }, 'Edit')));
}

// The card on an account's page: Available vs Set aside, its Set Asides nested underneath, and a way to add one.
export function setAsideCard(account, done) {
  const mine = S.setAsidesAll.filter((x) => x.parentAccountId === account.id), live = mine.filter((x) => x.status === 'active'), gone = mine.filter((x) => x.status !== 'active');
  return h('div', { class: 'card sa-card' },
    h('div', { class: 'page-head' }, h('h3', {}, 'Set Asides'), !account.archived ? h('button', { class: 'btn small', type: 'button', onclick: () => setAsideSheet({ account, done }) }, icon('plus'), 'New') : null),
    h('div', { class: 'sa-summary' }, h('span', {}, h('small', {}, 'Available'), h('b', {}, money(account.availableMinor ?? account.balanceMinor, account.currency))), h('span', {}, h('small', {}, 'Set aside'), h('b', {}, money(account.setAsideMinor || 0, account.currency)))),
    live.length ? live.map((x) => row(x, done)) : h('p', { class: 'muted' }, 'Nothing set aside here. Mark money for rent, bills or emergencies so you do not spend it by accident.'),
    gone.length ? h('details', {}, h('summary', {}, `Dissolved (${gone.length})`), gone.map((x) => h('div', { class: 'sa-gone' }, h('b', {}, x.name), h('small', { class: 'muted' }, x.dissolvedReason === 'depleted' ? 'Used up' : 'Released')))) : null);
}
