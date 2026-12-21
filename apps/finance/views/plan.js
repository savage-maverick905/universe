// Budgets, debts, goals, bills and net worth.
import { h, api, toast, newKey } from '../lib/api.js';
import { S, field, select, accountOptions, categoryOptions, confirmSheet, emptyState, acctName, loadBase } from '../lib/forms.js';
import { money, decimal } from '../lib/fmt.js';
import { progress } from '../lib/charts.js';
import { dialog, closer } from '/shared/ui.js';
import { icon } from '/shared/icons.js';

const TABS = [['budgets', 'Budgets'], ['debts', 'Debts'], ['goals', 'Goals'], ['bills', 'Bills & plans'], ['networth', 'Net worth']];
function form(title, fields, onSubmit, { submit = 'Save', extra = [] } = {}) {
  const err = h('p', { class: 'err', role: 'alert' }), go = h('button', { class: 'btn', type: 'submit' }, submit);
  const d = dialog(title, h('form', { onsubmit: async (e) => { e.preventDefault(); go.disabled = true; err.textContent = ''; try { await onSubmit(); d.close(); } catch (x) { err.textContent = x.message; go.disabled = false; } } }, ...fields, err, h('div', { class: 'actions row' }, closer('Cancel'), ...extra, go)));
  return d;
}
const inp = (props) => h('input', { type: 'text', ...props });

// ---------------------------------------------------------------------------------------------------------------------
// Monthly loan limit. The server calculates the two caps (an AI model only chooses inside a band the maths allows, or the standard formula
// is used) and tracks the headroom live. This only shows it. ll: what GET /loan-limit returns, or null if it could not be loaded.
// ---------------------------------------------------------------------------------------------------------------------
const BAR = { ok: 'ok', warning: 'warning', exceeded: 'over' };
const STATE_TEXT = { ok: 'Within your limit', warning: 'Getting close', exceeded: 'Limit reached' };
export function loanLimitCard(ll, { compact = false, again = () => {} } = {}) {
  if (!ll) return null;
  const { limit, status, settings } = ll;
  if (!limit) {
    if (compact) return h('a', { class: 'card loan-card', href: '#/plan/debts' }, h('div', { class: 'line' }, h('h3', {}, 'Monthly loan limit'), h('span', { class: 'badge off' }, 'Not set')), h('p', { class: 'fine' }, 'Set a limit for how much you can borrow this month. Orbit works it out from your income and spending.'));
    const go = h('button', { class: 'btn small', type: 'button', onclick: async () => { go.disabled = true; try { const r = await api('POST', '/loan-limit/calculate', {}); toast(r.limit.source === 'ai' ? 'Limit set with AI' : 'Limit set'); again(); } catch (x) { toast(x.message); go.disabled = false; } } }, icon('sparkle', 16), 'Set this month\'s limit');
    return h('div', { class: 'card loan-card' }, h('div', { class: 'line' }, h('h3', {}, 'Monthly loan limit'), h('span', { class: 'badge off' }, 'Not set')), h('p', { class: 'muted' }, 'Not enforced until you set it. Orbit works out a fixed limit for this month from your recorded income, spending, balances and what you already owe. It stays the same all month.'), go);
  }
  const c = limit.currency, bars = h('div', { class: 'headroom' },
    h('div', { class: 'hr-row' }, h('div', { class: 'line' }, h('span', {}, 'Can still borrow this month'), h('b', { class: status.monthlyState === 'exceeded' ? 'neg' : '' }, money(status.remainingMonthlyBorrowHeadroomMinor, c))), progress(status.monthlyUtilizationPercent, BAR[status.monthlyState]),
      h('small', { class: 'muted' }, `${money(status.borrowedThisMonthMinor, c)} of ${money(limit.maxBorrowMonthlyMinor, c)} borrowed`)),
    h('div', { class: 'hr-row' }, h('div', { class: 'line' }, h('span', {}, 'Room left in total owed'), h('b', { class: status.owedState === 'exceeded' ? 'neg' : '' }, money(status.remainingOwedHeadroomMinor, c))), progress(status.owedUtilizationPercent, BAR[status.owedState]),
      h('small', { class: 'muted' }, `${money(status.currentOwedMinor, c)} owed of ${money(limit.maxOwedMinor, c)} allowed`)));
  const head = h('div', { class: 'line' }, h('h3', {}, 'Monthly loan limit'), h('span', { class: `badge ${status.state === 'exceeded' ? 'bad' : status.state === 'warning' ? 'warn' : ''}` }, STATE_TEXT[status.state]));
  if (compact) return h('a', { class: 'card loan-card', href: '#/plan/debts' }, head, bars);
  const mode = select([{ value: 'block', label: 'Block loans past the limit' }, { value: 'warn', label: 'Warn me, but allow it' }], settings.guardrailMode, { 'aria-label': 'When a loan would go past the limit', 'data-sheet': '' });
  const over = h('input', { type: 'checkbox', role: 'switch', checked: settings.allowOverride ? '' : null, 'aria-label': 'Allow borrow anyway' });
  const save = async (patch) => { try { await api('PATCH', '/loan-limit', patch); toast('Saved'); again(); } catch (x) { toast(x.message); again(); } };
  mode.addEventListener('change', () => save({ guardrailMode: mode.value })); over.addEventListener('change', () => save({ allowOverride: over.checked }));
  const redo = () => confirmSheet({ title: 'Recalculate this month\'s limit?', message: 'The limit is fixed for the month so it cannot be nudged by one big expense. Recalculating replaces it using your records as they are now.', confirmLabel: 'Recalculate',
    onConfirm: async () => { const r = await api('POST', '/loan-limit/calculate', { recalculate: true }); toast(r.limit.source === 'ai' ? 'Recalculated with AI' : 'Recalculated'); again(); } });
  return h('div', { class: 'card loan-card' }, head, bars,
    h('div', { class: 'chips' }, h('span', { class: `src-badge ${limit.source}` }, limit.source === 'ai' ? 'AI-assisted' : 'Standard formula'), h('span', {}, limit.month), limit.aiNote === 'clamped' ? h('span', {}, 'AI answer kept within safe bounds') : null),
    h('p', { class: 'rationale' }, limit.rationale), field('When a loan would go past it', mode), h('label', { class: 'toggle-row' }, over, h('span', {}, 'Let me choose "borrow anyway"')),
    h('div', { class: 'row' }, h('button', { class: 'btn ghost small', type: 'button', onclick: redo }, 'Recalculate')),
    h('p', { class: 'fine' }, 'Only recording new borrowed money is checked. Older loans you write down and money you lend are never blocked. Your figures are worked out on the server; an AI model, if one is used, only sees summary numbers.'));
}

export async function render({ frame, goto, rest }) {
  // Reopen on the tab you used last (a bill added under "Bills & plans" used to look missing because Plan always opened on Budgets).
  const saved = (() => { try { return localStorage.getItem('orbit.plan.tab'); } catch { return null; } })();
  const tab = rest?.[0] || (TABS.some(([id]) => id === saved) ? saved : 'budgets'), body = h('div', {});
  try { localStorage.setItem('orbit.plan.tab', tab); } catch { /* storage may be blocked */ }
  const tabs = h('div', { class: 'tabs', role: 'tablist' }, TABS.map(([id, label]) => h('a', { href: `#/plan/${id}`, role: 'tab', 'aria-selected': String(id === tab), class: id === tab ? 'on' : '' }, label)));
  frame('plan', h('div', { class: 'page-head' }, h('h1', {}, 'Plan')), tabs, body);
  const again = () => goto(`#/plan/${tab}`);
  ({ budgets, debts, goals, bills, networth })[tab]?.(body, again);
}

async function budgets(body, again) {
  const { budgets: list, summary } = await api('GET', '/budgets');
  const add = () => form('New budget', (() => { const cat = select(categoryOptions('expense', { blank: 'All spending' }), ''), per = select([{ value: 'monthly', label: 'Monthly' }, { value: 'weekly', label: 'Weekly' }, { value: 'custom', label: 'Custom dates' }], 'monthly'), amt = inp({ inputmode: 'decimal', required: '', placeholder: '0.00' }), from = h('input', { type: 'date' }), to = h('input', { type: 'date' }), roll = h('input', { type: 'checkbox' }), warn = inp({ inputmode: 'numeric', value: '80' });
    add.f = { cat, per, amt, from, to, roll, warn }; return [field('Category', cat), field('Period', per), field('Amount', amt), h('div', { class: 'two' }, field('Starts (custom)', from), field('Ends (custom)', to)), h('label', { class: 'check' }, roll, 'Roll unspent money into the next period'), field('Warn me at (% used)', warn)]; })(),
    async () => { const f = add.f; await api('POST', '/budgets', { categoryId: f.cat.value || null, period: f.per.value, amount: f.amt.value, rollover: f.roll.checked, warnAtPercent: Number(f.warn.value), ...(f.per.value === 'custom' ? { startDate: f.from.value, endDate: f.to.value } : {}) }); toast('Budget added'); again(); });
  body.replaceChildren(h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: add }, icon('plus'), 'Add budget')),
    Object.entries(summary).map(([c, s]) => h('div', { class: 'card' }, h('h3', {}, `Overall (${c})`), h('div', { class: 'line' }, h('span', {}, 'Budgeted'), h('b', {}, money(s.budgetMinor, c))), h('div', { class: 'line' }, h('span', {}, 'Spent'), h('b', {}, money(s.spentMinor, c))), h('div', { class: 'line' }, h('span', {}, 'Left'), h('b', { class: s.remainingMinor < 0 ? 'neg' : 'pos' }, money(s.remainingMinor, c))), h('p', { class: 'fine' }, 'Counts top-level budgets only, so a subcategory budget is never counted twice.'))),
    list.length ? list.map((b) => { const s = b.status; return h('div', { class: 'card' }, h('div', { class: 'line' }, h('h3', {}, b.categoryPath), h('span', { class: `badge ${s.state === 'over' ? 'bad' : s.state === 'warning' ? 'warn' : ''}` }, b.period)),
      h('div', { class: 'line' }, h('span', {}, `${money(s.spentMinor, b.currency)} of ${money(s.availableMinor, b.currency)}`), h('b', { class: s.state }, `${s.percent}%`)), progress(s.percent, s.state),
      h('p', { class: 'fine' }, [`${money(Math.abs(s.remainingMinor), b.currency)} ${s.remainingMinor < 0 ? 'over' : 'left'}`, s.daysLeft ? `${s.daysLeft} days left` : '', s.rolloverMinor ? `incl. ${money(s.rolloverMinor, b.currency)} rolled over` : '', b.status.nestedUnder ? 'within a larger budget' : '', `last period ${money(s.previous.spentMinor, b.currency)}`].filter(Boolean).join(' · ')),
      h('button', { class: 'btn ghost small', onclick: () => editBudget(b, again) }, icon('pencil'), 'Edit'), h('button', { class: 'btn ghost small danger', onclick: () => confirmSheet({ title: 'Delete budget?', message: 'Your transactions are not affected.', danger: true, confirmLabel: 'Delete', onConfirm: async () => { await api('DELETE', `/budgets/${b.id}`); again(); } }) }, icon('trash'), 'Delete')); }) : emptyState('No budgets', 'Set a limit for a category or for all spending.'));
}

async function debts(body, again) {
  const [{ debts: list, totals }, ll] = await Promise.all([api('GET', '/debts?all=true'), api('GET', '/loan-limit').catch((e) => { if (e.offline) throw e; return null; })]);
  const add = (direction) => { const who = inp({ required: '', maxlength: 100, placeholder: 'Name or organisation' }), amt = inp({ inputmode: 'decimal', required: '' }), acc = select(accountOptions({ blank: 'No cash movement (older debt)' }), S.accounts[0]?.id || ''), due = h('input', { type: 'date' }), note = inp({ maxlength: 500 }), key = newKey();
    const verdict = h('div', { class: 'loan-check', role: 'status', 'aria-live': 'polite', hidden: '' }), override = h('input', { type: 'checkbox', role: 'switch' }), overrideRow = h('label', { class: 'toggle-row', hidden: '' }, override, h('span', {}, 'Borrow anyway, past my limit'));
    let timer = null, dlg = null;
    const refresh = () => { // asks the server what recording this would do, so the warning shows BEFORE you submit
      clearTimeout(timer); verdict.hidden = true; overrideRow.hidden = true;
      if (direction !== 'borrowed' || !acc.value || !amt.value.trim()) return;
      timer = setTimeout(async () => {
        try {
          const r = await api('GET', `/loan-limit/check?amount=${encodeURIComponent(amt.value.trim())}&currency=${encodeURIComponent(S.accounts.find((a) => a.id === acc.value)?.currency || S.settings.currency)}`);
          const go = dlg?.querySelector('button[type=submit]'); if (go) go.disabled = false;
          if (!r.applies || r.decision === 'ok') return;
          verdict.className = `loan-check ${r.decision}`; verdict.hidden = false;
          if (r.decision === 'near_limit') verdict.textContent = `This would use ${Math.max(r.afterMonthlyPercent, r.afterOwedPercent)}% of your monthly loan limit.`;
          else if (r.decision === 'warn') verdict.textContent = `${r.message} Your limit is set to warn only, so you can still record it.`;
          else { verdict.textContent = `Blocked. ${r.message}`; if (r.overrideAllowed) overrideRow.hidden = false; else if (go) go.disabled = true; }
        } catch { /* the server still checks when you save */ }
      }, 300);
    };
    amt.addEventListener('input', refresh); acc.addEventListener('change', refresh); override.addEventListener('change', () => { const go = dlg?.querySelector('button[type=submit]'); if (go) go.disabled = !override.checked && !verdict.hidden && verdict.classList.contains('block'); });
    dlg = form(direction === 'lent' ? 'I lent money' : 'I borrowed money', [h('p', { class: 'rule' }, direction === 'lent' ? 'The money leaves your account and is recorded as owed to you. It is not an expense, and when it is repaid that is not income.' : 'The money arrives in your account and is recorded as owed by you. It is not income, and repaying it is not an expense.'), field(direction === 'lent' ? 'Lent to' : 'Borrowed from', who), field('Amount', amt), field('Account', acc), direction === 'borrowed' ? verdict : null, direction === 'borrowed' ? overrideRow : null, field('Due date (optional)', due), field('Notes', note)],
      async () => { const r = await api('POST', '/debts', { direction, counterparty: who.value, amount: amt.value, accountId: acc.value || undefined, noCashMovement: !acc.value, dueDate: due.value || undefined, notes: note.value, idempotencyKey: key, ...(direction === 'borrowed' && override.checked ? { overrideLimit: true } : {}) }); toast(r.limitWarning ? r.limitWarning.message : 'Recorded'); again(); }); };
  const repay = (d) => { const amt = inp({ inputmode: 'decimal', required: '', value: decimal(d.outstandingMinor, d.currency) }), acc = select(accountOptions({ currency: d.currency }), ''), key = newKey();
    form(d.direction === 'lent' ? `${d.counterparty} paid me` : `I paid ${d.counterparty}`, [h('p', { class: 'rule' }, 'Reduces the debt. Not counted as income or expense.'), field('Amount', amt), field('Account', acc)], async () => { await api('POST', `/debts/${d.id}/repayments`, { amount: amt.value, accountId: acc.value, idempotencyKey: key }); toast('Repayment recorded'); again(); }); };
  const open = async (d) => { const r = await api('GET', `/debts/${d.id}`); dialog(d.counterparty, h('p', {}, `${d.direction === 'lent' ? 'They owe you' : 'You owe them'} ${money(r.debt.outstandingMinor, d.currency)} of ${money(d.principalMinor, d.currency)}`), h('ul', { class: 'items' }, r.history.map((x) => h('li', {}, `${x.at} · ${x.kind.replace('_', ' ')} · ${money(x.amountMinor, d.currency)}`, x.note ? h('div', { class: 'sub' }, x.note) : null))), h('div', { class: 'actions row' }, closer('Close'), r.debt.status === 'open' ? h('button', { class: 'btn ghost', onclick: () => confirmSheet({ title: 'Write off?', message: 'Removes the remaining amount from the debt. No money moves, so it is not counted as income or expense.', danger: true, confirmLabel: 'Write off', onConfirm: async () => { await api('POST', `/debts/${d.id}/write-off`, { confirm: true }); again(); } }) }, 'Write off') : null)); };
  body.replaceChildren(h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: () => add('lent') }, 'I lent'), h('button', { class: 'btn small ghost', onclick: () => add('borrowed') }, 'I borrowed')), loanLimitCard(ll, { again }),
    Object.entries(totals).map(([c, t]) => h('div', { class: 'card' }, h('div', { class: 'line' }, h('span', {}, 'Owed to you'), h('b', { class: 'pos' }, money(t.owedToYouMinor, c))), h('div', { class: 'line' }, h('span', {}, 'You owe'), h('b', { class: 'neg' }, money(t.youOweMinor, c))))),
    list.length ? list.map((d) => h('div', { class: 'card' }, h('div', { class: 'line' }, h('h3', {}, d.counterparty), h('span', { class: `badge ${d.overdue ? 'bad' : d.status === 'open' ? 'warn' : 'off'}` }, d.overdue ? 'overdue' : d.status.replace('_', ' '))), h('p', { class: 'sub' }, `${d.direction === 'lent' ? 'Owes you' : 'You owe'} ${money(d.outstandingMinor, d.currency)} of ${money(d.principalMinor, d.currency)}${d.dueDate ? ` · due ${d.dueDate}` : ''}`), progress(((d.principalMinor - d.outstandingMinor) / d.principalMinor) * 100),
      h('div', { class: 'row' }, d.status === 'open' ? h('button', { class: 'btn small', onclick: () => repay(d) }, 'Record repayment') : null, h('button', { class: 'btn small ghost', onclick: () => open(d) }, 'History'), h('button', { class: 'btn small ghost', onclick: () => editDebt(d, again) }, icon('pencil'), 'Edit'), h('button', { class: 'btn small ghost danger', onclick: () => confirmSheet({ title: 'Delete this debt?', message: 'Only possible when nothing was repaid yet. Otherwise archive it by recording the repayments.', danger: true, confirmLabel: 'Delete', onConfirm: async () => { try { await api('DELETE', `/debts/${d.id}`, { confirm: true }); toast('Deleted'); again(); } catch (e) { toast(e.message); } } }) }, icon('trash'), 'Delete')))) : emptyState('No debts', 'Record money you lent or borrowed so repayments are tracked properly.'));
}

async function goals(body, again) {
  const { goals: list } = await api('GET', '/goals');
  const add = () => { const n = inp({ required: '', maxlength: 60 }), t = inp({ inputmode: 'decimal', required: '' }), dl = h('input', { type: 'date' }), a = select(accountOptions({ blank: 'No linked account' }), ''), k = select([{ value: 'goal', label: 'Savings goal' }, { value: 'sinking_fund', label: 'Sinking fund' }], 'goal');
    form('New goal', [field('Name', n), field('Type', k), field('Target amount', t), field('Deadline (optional)', dl), field('Savings account', a)], async () => { await api('POST', '/goals', { name: n.value, kind: k.value, target: t.value, deadline: dl.value || undefined, accountId: a.value || undefined }); again(); }); };
  const contribute = (g) => { const amt = inp({ inputmode: 'decimal', required: '' }), from = select(accountOptions(), ''), to = select(accountOptions({ blank: g.accountId ? 'Linked account' : 'Choose…' }), ''), key = newKey();
    form(`Add to ${g.name}`, [h('p', { class: 'rule' }, 'This is a real transfer between your accounts, tagged to the goal. It is not an expense.'), field('Amount', amt), field('From', from), field('Into', to)], async () => { await api('POST', `/goals/${g.id}/contributions`, { fromAccountId: from.value, toAccountId: to.value || undefined, amount: amt.value, idempotencyKey: key }); again(); }); };
  body.replaceChildren(h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: add }, icon('plus'), 'New goal')), list.length ? list.map((g) => { const p = g.progress; return h('div', { class: 'card' }, h('div', { class: 'line' }, h('h3', {}, g.name), h('b', {}, `${p.percent}%`)), progress(p.percent, p.overdue ? 'over' : 'ok'),
    h('p', { class: 'sub' }, `${money(p.savedMinor, g.currency)} of ${money(g.targetMinor, g.currency)}${g.deadline ? ` by ${g.deadline}` : ''}${p.suggestedMonthlyMinor ? ` · save ${money(p.suggestedMonthlyMinor, g.currency)} a month` : ''}`),
    h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: () => contribute(g) }, 'Add money'), h('button', { class: 'btn small ghost', onclick: () => editGoal(g, again) }, icon('pencil'), 'Edit'), h('button', { class: 'btn small ghost danger', onclick: () => confirmSheet({ title: 'Archive goal?', message: 'The transactions stay.', onConfirm: async () => { await api('DELETE', `/goals/${g.id}`); again(); } }) }, 'Archive'))); }) : emptyState('No goals', 'Save towards something and track progress from real transfers.'));
}

async function bills(body, again) {
  const { rules, due } = await api('GET', '/recurring');
  const add = () => { const n = inp({ required: '', maxlength: 60 }), amt = inp({ inputmode: 'decimal', required: '' }), acc = select(accountOptions(), ''), cat = select(categoryOptions('expense'), ''), fr = select(['monthly', 'weekly', 'biweekly', 'quarterly', 'yearly', 'daily', 'once'].map((v) => ({ value: v, label: v })), 'monthly'), nd = h('input', { type: 'date', value: S.today, required: '' }), kind = select([{ value: 'bill', label: 'Bill' }, { value: 'subscription', label: 'Subscription' }, { value: 'planned', label: 'Planned expense' }, { value: 'income', label: 'Regular income' }], 'bill');
    form('New bill or plan', [field('Name', n), field('Kind', kind), field('Amount', amt), field('Account', acc), field('Category', cat), field('Repeats', fr), field('Next due', nd)], async () => { await api('POST', '/recurring', { name: n.value, kind: kind.value, amount: amt.value, accountId: acc.value, categoryId: cat.value || null, frequency: fr.value, nextDue: nd.value }); again(); }); };
  const act = (r, o, action) => async () => { try { const x = await api('POST', `/recurring/${r.id}/${action}`, { dueDate: o.dueDate }); toast(action === 'post' ? (x.replayed ? 'Already posted' : 'Posted') : 'Skipped'); again(); } catch (e) { toast(e.message); } };
  body.replaceChildren(h('p', { class: 'fine' }, 'Orbit reminds you here; nothing is posted until you tap Post.'), h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: add }, icon('plus'), 'Add')),
    due.length ? h('div', { class: 'card' }, h('h3', {}, 'Due soon'), due.map((o) => { const r = rules.find((x) => x.id === o.ruleId); return h('div', { class: 'brow' }, h('div', { class: 'line' }, h('span', {}, `${o.name} · ${o.dueDate}`), h('b', { class: o.overdue ? 'neg' : '' }, money(o.amountMinor, o.currency))), h('div', { class: 'row tight' }, h('button', { class: 'btn small', onclick: act(r, o, 'post') }, 'Post'), h('button', { class: 'btn small ghost', onclick: act(r, o, 'skip') }, 'Skip'))); })) : null,
    rules.length ? h('div', { class: 'card' }, h('h3', {}, 'All'), rules.map((r) => h('div', { class: 'brow' }, h('div', { class: 'line' }, h('span', {}, `${r.name} · ${r.frequency} · next ${r.nextDue}`), h('b', {}, money(r.amountMinor, r.currency))),
      h('div', { class: 'row tight' }, h('button', { class: 'btn small ghost', onclick: () => editBill(r, again) }, icon('pencil'), 'Edit'),
        h('button', { class: 'btn small ghost danger', onclick: () => confirmSheet({ title: 'Delete this bill or plan?', message: 'Transactions you already posted are not affected.', danger: true, confirmLabel: 'Delete', onConfirm: async () => { await api('DELETE', `/recurring/${r.id}`); toast('Deleted'); again(); } }) }, icon('trash'), 'Delete'))))) : emptyState('Nothing scheduled', 'Add rent, subscriptions or planned expenses.'));
}

async function networth(body, again) {
  const nw = await api('GET', '/networth');
  const add = () => { const n = inp({ required: '', maxlength: 60 }), v = inp({ inputmode: 'decimal', required: '' }), k = select([{ value: 'asset', label: 'Asset (you own it)' }, { value: 'liability', label: 'Liability (you owe it)' }], 'asset');
    form('Add asset or liability', [field('Name', n), field('Type', k), field('Current value', v)], async () => { await api('POST', '/networth/items', { name: n.value, kind: k.value, value: v.value }); again(); }); };
  body.replaceChildren(h('p', { class: 'fine' }, nw.explanation), h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: add }, icon('plus'), 'Add asset / liability')),
    Object.entries(nw.byCurrency).map(([c, x]) => h('div', { class: 'card' }, h('h3', {}, `Net worth (${c})`), h('div', { class: 'big' }, money(x.netWorth, c)), h('div', { class: 'line' }, h('span', {}, 'Assets'), h('b', { class: 'pos' }, money(x.assets, c))), h('div', { class: 'line' }, h('span', {}, 'Liabilities'), h('b', { class: 'neg' }, money(x.liabilities, c))),
      h('details', {}, h('summary', {}, 'What is included'), x.lines.map((l) => h('div', { class: 'line' }, h('span', {}, l.label), h('b', {}, `${l.kind === 'liability' ? '-' : ''}${money(l.minor, c)}`)))))),
    nw.items.length ? h('div', { class: 'card' }, h('h3', {}, 'Your list'), nw.items.map((i) => h('div', { class: 'line' }, h('span', {}, `${i.name} (${i.kind})`), h('span', { class: 'row tight' }, h('b', {}, money(i.valueMinor, i.currency)), h('button', { class: 'btn ghost small', 'aria-label': `Remove ${i.name}`, onclick: async () => { await api('DELETE', `/networth/items/${i.id}`); again(); } }, icon('trash'))))) ) : null);
}

// ---- edit dialogs (the server already supported all of these; the screens just had no buttons) ----
function editBill(r, again) {
  const n = inp({ required: '', maxlength: 60, value: r.name }), amt = inp({ inputmode: 'decimal', required: '', value: decimal(r.amountMinor, r.currency) }), acc = select(accountOptions(), r.accountId),
    cat = select(categoryOptions(r.type === 'income' ? 'income' : 'expense', { blank: 'No category' }), r.categoryId || ''),
    fr = select(['monthly', 'weekly', 'biweekly', 'quarterly', 'yearly', 'daily', 'once'].map((v) => ({ value: v, label: v })), r.frequency), nd = h('input', { type: 'date', value: r.nextDue || S.today, required: '' });
  form('Edit bill or plan', [field('Name', n), field('Amount', amt), field('Account', acc), field('Category', cat), field('Repeats', fr), field('Next due', nd)],
    async () => { await api('PATCH', `/recurring/${r.id}`, { name: n.value, amount: amt.value, accountId: acc.value, categoryId: cat.value || null, frequency: fr.value, nextDue: nd.value }); toast('Saved'); again(); });
}
function editBudget(b, again) {
  const amt = inp({ inputmode: 'decimal', required: '', value: decimal(b.amountMinor, b.currency) }), warn = inp({ inputmode: 'numeric', required: '', value: String(b.warnAtPercent ?? 80) }), roll = h('input', { type: 'checkbox' });
  roll.checked = !!b.rollover;
  form(`Edit budget: ${b.categoryPath}`, [field('Amount', amt), h('label', { class: 'check' }, roll, 'Roll unspent money into the next period'), field('Warn me at (% used)', warn)],
    async () => { await api('PATCH', `/budgets/${b.id}`, { amount: amt.value, rollover: roll.checked, warnAtPercent: Number(warn.value) }); toast('Saved'); again(); });
}
function editGoal(g, again) {
  const n = inp({ required: '', maxlength: 60, value: g.name }), t = inp({ inputmode: 'decimal', required: '', value: decimal(g.targetMinor, g.currency) }), dl = h('input', { type: 'date', value: g.deadline || '' });
  form('Edit goal', [field('Name', n), field('Target amount', t), field('Deadline (optional)', dl)], async () => { await api('PATCH', `/goals/${g.id}`, { name: n.value, target: t.value, deadline: dl.value || null }); toast('Saved'); again(); });
}
function editDebt(d, again) {
  const who = inp({ required: '', maxlength: 100, value: d.counterparty }), due = h('input', { type: 'date', value: d.dueDate || '' }), note = inp({ maxlength: 500, value: d.notes || '' });
  form(`Edit: ${d.counterparty}`, [field('Name', who), field('Due date (optional)', due), field('Notes', note)], async () => { await api('PATCH', `/debts/${d.id}`, { counterparty: who.value, dueDate: due.value || null, notes: note.value }); toast('Saved'); again(); });
}
