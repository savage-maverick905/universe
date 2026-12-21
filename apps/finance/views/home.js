import { h, api } from '../lib/api.js';
import { S, txnSheet, emptyState, acctName, setAsideOf } from '../lib/forms.js';
import { linkedLibrariesPanel } from '/shared/pulsar-links.js';
import { money, day, signedFor, TYPE_LABEL } from '../lib/fmt.js';
import { barChart } from '../lib/charts.js';
import { progress } from '../lib/charts.js';
import { icon, catIcon, iconName } from '/shared/icons.js';
import { captureStatus, pending } from '../lib/capture.js';
import { loanLimitCard } from './plan.js';

const resolveCatMeta = (id) => {
  const c = (S.cats || []).find((x) => x.id === id);
  if (!c) return null;
  const p = c.parentId ? (S.cats || []).find((x) => x.id === c.parentId) : null;
  const color = /^#[0-9a-fA-F]{6}$/.test(c.color || '') ? c.color : /^#[0-9a-fA-F]{6}$/.test(p?.color || '') ? p.color : '#FF8A3D';
  return { icon: iconName(c.icon || p?.icon || ''), color };
};

export const txnRow = (t, { onclick, acctId } = {}) => {
  const v = signedFor(t, acctId), cls = t.type === 'transfer' ? 'neutral' : v > 0 ? 'pos' : 'neg';
  const cm = t.categoryId ? resolveCatMeta(t.categoryId) : null;
  const icoEl = cm
    ? h('span', { class: 'ico cat-tinted', style: `color:${cm.color};background:color-mix(in srgb,${cm.color} 16%,var(--raise))` }, catIcon(cm.icon, 18))
    : h('span', { class: `ico ${cls}` }, icon(t.type === 'transfer' ? 'swap' : v > 0 ? 'down' : 'up'));
  return h('button', { class: 'txn', type: 'button', onclick }, icoEl,
    h('span', { class: 'txt' }, h('b', {}, t.description || t.counterparty || TYPE_LABEL[t.type]), h('small', {}, [t.categoryPath || TYPE_LABEL[t.type], t.type === 'transfer' ? `${acctName(t.accountId)} to ${acctName(t.toAccountId)}` : acctName(t.accountId), t.setAsideId ? `from ${setAsideOf(t.setAsideId)?.name || 'a Set Aside'}` : '', day(t.localDate, S.today)].filter(Boolean).join(' · '))),
    h('span', { class: `amt ${cls}` }, money(v, acctId && t.toAccountId === acctId ? t.toCurrency : t.currency, { sign: true })));
};
export async function render({ frame, goto, openAdd, openReview = false }) {
  const range = 'this_month';
  const [d, tr, sm, gp, ll] = await Promise.all([api('GET', `/dashboard?range=${range}`), api('GET', '/reports/trend?range=last_30_days&granularity=day'), api('GET', '/smart/insights').catch((e) => { if (e.offline) throw e; return { insights: [] }; }), api('GET', '/smart/gaps').catch((e) => { if (e.offline) throw e; return { stretches: [] }; }), api('GET', '/loan-limit').catch((e) => { if (e.offline) throw e; return null; })]);
  const cur = S.settings.currency, sum = d.summary[cur] || { income: 0, netExpense: 0, net: 0 };
  const totals = Object.entries(d.totalBalances);
  // Total is what the accounts hold. Available is that minus what you locked away in Set Asides. Both come from the server.
  const locked = (c) => d.setAsideTotals?.[c]?.lockedMinor || 0;
  const hero = h('section', { class: 'hero' }, h('small', {}, 'Total balance'), totals.length ? totals.flatMap(([c, v]) => [h('div', { class: 'big' }, money(v, c)), locked(c) ? h('div', { class: 'chips hero-split' }, h('span', { class: 'chip-strong' }, `Available ${money(d.availableBalances[c], c)}`), h('span', {}, `Set aside ${money(locked(c), c)}`)) : null]) : h('div', { class: 'big' }, money(0, cur)),
    h('div', { class: 'chips' }, h('span', {}, `${d.range.from} to ${d.range.to}`), h('span', {}, `${d.coverage.transactions} transactions`)));
  const stats = h('div', { class: 'grid3' }, [['Income', sum.income, 'pos'], ['Spent', sum.netExpense, 'neg'], ['Net', sum.net, sum.net >= 0 ? 'pos' : 'neg']].map(([l, v, c]) => h('div', { class: 'card stat2' }, h('span', {}, l), h('b', { class: c }, money(v, cur)))));
  const smart = sm.insights.length ? h('div', { class: 'card smart' }, h('h3', {}, icon('sparkle', 16), ' Smart insights'), sm.insights.map((i) => h('div', { class: `insight ${i.tone}` }, h('b', {}, i.title), i.detail ? h('small', {}, i.detail) : null))) : null;
  // Catch-up: the longest quiet stretch (4+ days with nothing recorded) in the last 90 days, with a way to fill it in.
  const gap = [...(gp.stretches || [])].sort((a, b) => b.days - a.days)[0];
  const catchup = gap ? h('div', { class: 'card catchup' }, h('h3', {}, icon('calendar', 16), ' Catch up'),
    h('p', {}, gap.ongoing ? `Nothing recorded for ${gap.days} days, since ${day(gap.from, S.today)}.` : `Nothing recorded ${day(gap.from, S.today)} to ${day(gap.to, S.today)} (${gap.days} days).`),
    h('p', { class: 'fine' }, 'Paste your notes and add them all in one go.'),
    h('button', { class: 'btn small', onclick: async () => { const m = await import('./bulk.js'); m.bulkSheet({ from: gap.from, to: gap.to, onDone: () => goto('#/') }); } }, icon('table'), 'Add missing transactions')) : null;
  // Android app only: bank and wallet alerts waiting for review, or an invitation to switch the feature on. A browser shows neither.
  const cap = captureStatus(), wait = cap.supported && cap.enabled ? pending(S.setAsides) : null;
  const setup = async () => { const m = await import('./capture.js'); m.captureSheet({ onChange: () => goto('#/') }); };
  const alerts = !cap.supported ? null : !cap.enabled
    ? h('div', { class: 'card catchup' }, h('h3', {}, icon('phone', 16), ' Track from your alerts'), h('p', {}, 'Orbit can notice OPay, PalmPay and Moniepoint transaction alerts and keep them here until you review and save them.'), h('button', { class: 'btn small', onclick: setup }, 'Set up'))
    : wait.count ? h('div', { class: 'card catchup' }, h('h3', {}, icon('phone', 16), ` ${wait.count} detected from your alerts`), h('p', {}, 'Waiting for you to pick the account and category and save.'),
      h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: async () => { const m = await import('./bulk.js'); m.bulkSheet({ notices: true, onDone: () => goto('#/') }); } }, 'Review'), h('button', { class: 'btn small ghost', onclick: setup }, 'Manage'))) : null;
  const empty = !S.accounts.length ? emptyState('Start with an account', 'Add the places your money lives: cash, OPay, PalmPay, Moniepoint, your bank.', h('a', { class: 'btn small', href: '#/accounts' }, 'Add account')) : null;
  const chart = h('div', { class: 'card' }, h('div', { class: 'card-h' }, h('h3', {}, 'Last 30 days'), h('div', { class: 'legend' }, h('i', { class: 'b' }), 'Income', h('i', { class: 'o' }), 'Spent')), tr.points.length ? barChart(tr.points, cur) : h('p', { class: 'muted' }, 'No activity in this period yet.'));
  const budgets = d.budgets.length ? h('div', { class: 'card' }, h('h3', {}, 'Budgets'), d.budgets.map((b) => h('div', { class: 'brow' }, h('div', { class: 'line' }, h('span', {}, b.categoryPath), h('b', { class: b.state }, `${money(b.spentMinor, b.currency)} / ${money(b.availableMinor, b.currency)}`)), progress(b.percent, b.state)))) : null;
  const upcoming = d.upcoming.length ? h('div', { class: 'card' }, h('h3', {}, 'Coming up'), d.upcoming.map((u) => h('div', { class: 'line' }, h('span', {}, `${u.name} · ${u.dueDate}`), h('b', { class: u.overdue ? 'neg' : '' }, money(u.amountMinor, u.currency))))) : null;
  const debts = Object.entries(d.debts).length ? h('div', { class: 'card' }, h('h3', {}, 'Debts'), Object.entries(d.debts).map(([c, x]) => h('div', {}, h('div', { class: 'line' }, h('span', {}, 'Owed to you'), h('b', { class: 'pos' }, money(x.owedToYouMinor, c))), h('div', { class: 'line' }, h('span', {}, 'You owe'), h('b', { class: 'neg' }, money(x.youOweMinor, c))), x.overdue ? h('span', { class: 'badge bad' }, `${x.overdue} overdue`) : null))) : null;
  const setAsides = d.setAsides?.length ? h('div', { class: 'card' }, h('h3', {}, 'Set Asides'), d.setAsides.map((x) => h('a', { class: 'line sa-home', href: `#/accounts/${x.parentAccountId}` }, h('span', { class: 'txt' }, h('b', {}, x.name), h('small', {}, `${x.parentName} · ${x.includeInBalance ? 'counts in available' : 'locked away'}`)), h('b', {}, money(x.remainingMinor, x.currency))))) : null;
  const loanCard = loanLimitCard(ll, { compact: true });
  const goals = d.goals.length ? h('div', { class: 'card' }, h('h3', {}, 'Goals'), d.goals.map((g) => h('div', { class: 'brow' }, h('div', { class: 'line' }, h('span', {}, g.name), h('b', {}, `${g.percent}%`)), progress(g.percent)))) : null;
  const recent = h('div', { class: 'card' }, h('div', { class: 'line' }, h('h3', {}, 'Recent'), h('a', { href: '#/activity' }, 'See all')), d.recent.length ? d.recent.map((t) => txnRow(t, { onclick: () => goto(`#/activity/${t.id}`) })) : h('p', { class: 'muted' }, 'Nothing yet. Tap + to add your first transaction.'));
  const note = d.coverage.uncategorised ? h('p', { class: 'fine' }, `${d.coverage.uncategorised} transactions have no category, so category reports are incomplete.`) : null;
  frame('home', h('div', { class: 'page-head' }, h('h1', {}, 'Orbit')), hero, empty, stats, linkedLibrariesPanel('finance'), h('div', { class: 'grid' }, alerts, catchup, smart, chart, setAsides, loanCard, budgets, upcoming, debts, goals, recent), note,
    S.accounts.length ? h('button', { class: 'fab', 'aria-label': 'Add transaction', onclick: () => txnSheet({ onDone: () => goto('#/') }) }, icon('plus')) : null);
  if (openReview && cap.supported) import('./bulk.js').then((m) => m.bulkSheet({ notices: true, onDone: () => goto('#/') })); // opened from the phone's alert popup, after the PIN
}
