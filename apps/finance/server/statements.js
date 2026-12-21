// Monthly statements and financial updates as plain Markdown, built ONLY from figures that ledger.js / debts.js / budgets.js / setasides
// already computed. Nothing here adds money up in a new way and no AI is involved. The Markdown is also turned into Pulsar blocks
// (markdownToBlocks) so Orbit can keep a page in a linked Pulsar library up to date.
import { summarize, categoryBreakdown, accountBalances, accountAvailability, spendIndex, setAsideState, countsInTotal } from './ledger.js';
import { debtState } from './debts.js';
import { budgetStatus } from './budgets.js';
import { pathOf, byId } from './categories.js';
import { formatMoney } from './money.js';
import { startOfMonth, endOfMonth, addMonths } from './dates.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthName = (m) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
export const lastCompletedMonth = (today) => addMonths(startOfMonth(today), -1).slice(0, 7);
const cell = (x) => String(x ?? '').replace(/\|/g, '/').replace(/[\r\n]+/g, ' ').trim();

// w: { accounts, txns, cats, setAsides, debts, budgets, settings, today, loanLimit? (the object GET /loan-limit returns) }
export function buildStatement(w, month) {
  const cur = w.settings.currency, range = { from: `${month}-01`, to: endOfMonth(`${month}-01`) };
  const s = summarize(w.txns, { range })[cur] || { income: 0, netExpense: 0, net: 0, refunds: 0 };
  const exp = categoryBreakdown(w.txns, w.cats, { kind: 'expense', range, currency: cur });
  const top = [...exp.roots].filter((n) => n.totalMinor > 0).sort((a, b) => b.totalMinor - a.totalMinor).slice(0, 8).map((n) => ({ name: n.name, totalMinor: n.totalMinor }));
  if (exp.uncategorisedMinor > 0) top.push({ name: 'Uncategorised', totalMinor: exp.uncategorisedMinor });
  const bal = accountBalances(w.accounts, w.txns, { asOf: range.to });
  const accounts = w.accounts.filter((a) => !a.archived).map((a) => ({ name: a.name, currency: a.currency, balanceMinor: bal.get(a.id) || 0 }));
  return { kind: 'statement', month, currency: cur, range, incomeMinor: s.income, spentMinor: s.netExpense, netMinor: s.net, refundsMinor: s.refunds || 0, top, spentTotalMinor: exp.totalMinor, accounts };
}

export function buildSnapshot(w) {
  const cur = w.settings.currency, idx = spendIndex(w.txns), bal = accountBalances(w.accounts, w.txns), names = new Map(w.accounts.map((a) => [a.id, a.name]));
  const accounts = w.accounts.filter((a) => !a.archived).map((a) => ({ name: a.name, currency: a.currency, ...accountAvailability(bal.get(a.id) || 0, a.id, w.setAsides, idx) }));
  const setAsides = w.setAsides.filter((x) => x.status === 'active').map((x) => ({ name: x.name, parentName: names.get(x.parentAccountId) || '', currency: x.currency, includeInBalance: !!x.includeInBalance, ...(({ remainingMinor, earmarkedMinor }) => ({ remainingMinor: Math.max(0, remainingMinor), earmarkedMinor }))(setAsideState(x, idx)) }));
  const open = w.debts.filter((d) => !d.archived).map((d) => ({ d, st: debtState(d, w.txns, w.today) })).filter((x) => x.st.status === 'open');
  const sum = (dir) => open.filter((x) => x.d.direction === dir && x.d.currency === cur).reduce((t, x) => t + x.st.outstandingMinor, 0);
  const cm = byId(w.cats);
  const budgets = w.budgets.filter((b) => !b.archived && b.period !== 'custom' && b.currency === cur).map((b) => ({ name: b.categoryId ? pathOf(cm, b.categoryId) : 'All spending', ...(({ spentMinor, availableMinor, percent, state }) => ({ spentMinor, availableMinor, percent, state }))(budgetStatus(b, w.txns, w.cats, w.today, w.settings.weekStartsOn)) }));
  const ll = w.loanLimit?.limit ? { month: w.loanLimit.limit.month, source: w.loanLimit.limit.source, maxOwedMinor: w.loanLimit.limit.maxOwedMinor, maxBorrowMonthlyMinor: w.loanLimit.limit.maxBorrowMonthlyMinor, rationale: w.loanLimit.limit.rationale, ...w.loanLimit.status } : null;
  return { kind: 'snapshot', month: w.today.slice(0, 7), asOf: w.today, currency: cur, accounts, setAsides,
    debts: { owedMinor: sum('borrowed'), owedToYouMinor: sum('lent'), open: open.slice(0, 15).map((x) => ({ counterparty: x.d.counterparty, direction: x.d.direction, currency: x.d.currency, outstandingMinor: x.st.outstandingMinor, dueDate: x.d.dueDate })) }, loanLimit: ll, budgets };
}

const table = (head, rows) => [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)].join('\n');

export function statementMarkdown(r) {
  const M = (n, c = r.currency) => formatMoney(n, c);
  const share = (n) => (r.spentTotalMinor > 0 ? `${Math.round((n / r.spentTotalMinor) * 1000) / 10}%` : '');
  return [
    `> Orbit statement for ${monthName(r.month)} (${r.range.from} to ${r.range.to}). Every figure was calculated by Orbit from the transactions you recorded.`,
    '## Summary', table(['', 'Amount'], [['Income', M(r.incomeMinor)], ['Spent (after refunds)', M(r.spentMinor)], ['Net cashflow', M(r.netMinor)], ['Refunds', M(r.refundsMinor)]]),
    '## Spending by category', r.top.length ? table(['Category', 'Amount', 'Share'], r.top.map((c) => [c.name, M(c.totalMinor), share(c.totalMinor)])) : 'Nothing was spent in this month.',
    '## Account balances at month end', r.accounts.length ? table(['Account', 'Balance'], r.accounts.map((a) => [a.name, M(a.balanceMinor, a.currency)])) : 'No accounts.',
  ].join('\n\n') + '\n';
}

export function snapshotMarkdown(r) {
  const M = (n, c = r.currency) => formatMoney(n, c), parts = [`> Orbit financial update as of ${r.asOf}. This page is refreshed in place; it is not a new copy each time.`];
  parts.push('## Accounts', r.accounts.length ? table(['Account', 'Balance', 'Set aside', 'Available'], r.accounts.map((a) => [a.name, M(a.balanceMinor, a.currency), M(a.setAsideMinor, a.currency), M(a.availableMinor, a.currency)])) : 'No accounts.');
  parts.push('## Set Asides', r.setAsides.length ? table(['Set Aside', 'Account', 'Left', 'Counts in available balance'], r.setAsides.map((x) => [x.name, x.parentName, M(x.remainingMinor, x.currency), x.includeInBalance ? 'Yes' : 'No (locked away)'])) : 'No active Set Asides.');
  parts.push('## Debts', table(['', 'Amount'], [['You owe', M(r.debts.owedMinor)], ['Owed to you', M(r.debts.owedToYouMinor)]]));
  if (r.debts.open.length) parts.push(table(['Person', 'Direction', 'Outstanding', 'Due'], r.debts.open.map((d) => [d.counterparty, d.direction === 'borrowed' ? 'You owe' : 'Owes you', M(d.outstandingMinor, d.currency), d.dueDate || ''])));
  parts.push('## Monthly loan limit');
  if (r.loanLimit) {
    const l = r.loanLimit;
    parts.push(table(['', 'Limit', 'Used', 'Headroom'], [['Borrowed this month', M(l.maxBorrowMonthlyMinor), M(l.borrowedThisMonthMinor), M(l.remainingMonthlyBorrowHeadroomMinor)], ['Total owed', M(l.maxOwedMinor), M(l.currentOwedMinor), M(l.remainingOwedHeadroomMinor)]]),
      `Status: **${l.state}** (${l.source === 'ai' ? 'AI-assisted' : 'standard formula'}). ${cell(l.rationale)}`);
  } else parts.push('No loan limit has been set for this month.');
  parts.push('## Budgets', r.budgets.length ? table(['Budget', 'Spent', 'Budget', 'Used', 'State'], r.budgets.map((b) => [b.name, M(b.spentMinor), M(b.availableMinor), `${b.percent}%`, b.state])) : 'No budgets.');
  return parts.join('\n\n') + '\n';
}

// ---------------------------------------------------------------------------------------------------------------------
// Markdown -> Pulsar blocks. Understands exactly what the builders above write: headings, > notes, tables, - lists, **bold**, paragraphs.
// Pulsar re-sanitises every block it stores, and text is escaped here first, so nothing typed in Orbit can become markup in Pulsar.
// ---------------------------------------------------------------------------------------------------------------------
const escHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const inline = (s) => escHtml(s).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<i>$2</i>');
export function markdownToBlocks(md, newId) {
  const lines = String(md).split('\n'), out = [], b = (type, extra = {}) => out.push({ id: newId('b'), type, ...extra });
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (!ln.trim()) continue;
    const h = /^(#{1,3}) (.*)$/.exec(ln);
    if (h) { b(`h${h[1].length}`, { html: inline(h[2]) }); continue; }
    if (ln.startsWith('> ')) { b('callout', { html: inline(ln.slice(2)), icon: 'i' }); continue; }
    if (ln.startsWith('- ')) { b('ul', { html: inline(ln.slice(2)) }); continue; }
    if (ln.trim() === '---') { b('hr'); continue; }
    if (ln.startsWith('|')) {
      const rows = []; while (i < lines.length && lines[i].startsWith('|')) { if (!/^\|[\s|:-]+\|$/.test(lines[i])) rows.push(lines[i].replace(/^\||\|$/g, '').split(' | ').map((c) => inline(c.trim()))); i++; }
      i--; b('table', { header: true, rows }); continue;
    }
    b('p', { html: inline(ln) });
  }
  return out;
}
