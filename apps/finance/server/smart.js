// Orbit's "smart" layer: plain, checkable maths over your own transactions. No AI provider is involved and nothing leaves the server,
// so it works without an API key and behind the PIN like everything else. It learns from how YOU record things.
import { addDays, addMonths, daysBetween, endOfMonth, startOfMonth } from './dates.js';
import { summarize, accountBalances, accountAvailability, spendIndex, countsInTotal } from './ledger.js';
import { debtState } from './debts.js';
import { MAX_MINOR } from './money.js';
import { formatMoney } from './money.js';
import { budgetStatus } from './budgets.js';
import { byId, pathOf } from './categories.js';

const norm = (s) => String(s || '').toLowerCase().replace(/[0-9]+/g, ' ').replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
const live = (t) => t.status !== 'voided';
const spendOf = (t) => (t.type === 'expense' ? t.amountMinor : t.type === 'refund' ? -t.amountMinor : 0);
const median = (xs) => { const a = [...xs].sort((x, y) => x - y), m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
const top = (map) => [...map.entries()].sort((a, b) => b[1] - a[1])[0];

// Best guess for what a new transaction is, from what you called similar ones before.
export function suggest(txns, q, type = 'expense') {
  const key = norm(q); if (key.length < 3) return null;
  const words = key.split(' ').filter((w) => w.length > 2);
  const pool = txns.filter((t) => live(t) && t.type === type && (t.description || t.counterparty));
  let hits = pool.filter((t) => norm(t.description || t.counterparty) === key);
  if (!hits.length) hits = pool.filter((t) => { const d = norm(`${t.description} ${t.counterparty || ''}`); return words.length && words.every((w) => d.includes(w)); });
  if (!hits.length) return null;
  const cat = new Map(), acc = new Map(), cur = new Map();
  for (const t of hits) { if (t.categoryId) cat.set(t.categoryId, (cat.get(t.categoryId) || 0) + 1); acc.set(t.accountId, (acc.get(t.accountId) || 0) + 1); cur.set(t.currency, (cur.get(t.currency) || 0) + 1); }
  return { categoryId: top(cat)?.[0] ?? null, accountId: top(acc)?.[0] ?? null, currency: top(cur)?.[0], typicalMinor: Math.round(median(hits.map((t) => t.amountMinor))), count: hits.length };
}

export function insights({ txns, cats, accounts, budgets, today, currency, custom = [], weekStartsOn = 1 }) {
  const out = [], money = (m) => formatMoney(m, currency, custom), C = byId(cats);
  const mine = txns.filter((t) => live(t) && t.currency === currency);
  const mStart = startOfMonth(today), mEnd = endOfMonth(today), pStart = startOfMonth(addMonths(mStart, -1)), pEnd = addDays(mStart, -1);
  const inR = (t, a, b) => t.localDate >= a && t.localDate <= b, days = daysBetween(mStart, mEnd) + 1, elapsed = daysBetween(mStart, today) + 1;
  const spent = mine.filter((t) => inR(t, mStart, today)).reduce((s, t) => s + spendOf(t), 0);
  const prevSpent = mine.filter((t) => inR(t, pStart, pEnd)).reduce((s, t) => s + spendOf(t), 0);
  const income = mine.filter((t) => inR(t, mStart, today) && t.type === 'income').reduce((s, t) => s + t.amountMinor, 0);

  // 1. Where this month is heading
  if (spent > 0 && elapsed >= 3) {
    const pace = Math.round((spent / elapsed) * days);
    const vs = prevSpent > 0 ? (pace > prevSpent * 1.1 ? `, about ${Math.round(((pace - prevSpent) / prevSpent) * 100)}% more than last month (${money(prevSpent)})` : pace < prevSpent * 0.9 ? `, about ${Math.round(((prevSpent - pace) / prevSpent) * 100)}% less than last month (${money(prevSpent)})` : ', about the same as last month') : '';
    out.push({ kind: 'forecast', tone: prevSpent > 0 && pace > prevSpent * 1.1 ? 'warn' : 'info', title: `On pace to spend ${money(pace)} this month`, detail: `You have spent ${money(spent)} in ${elapsed} day${elapsed === 1 ? '' : 's'}${vs}.` });
  }
  // 2. Budgets close to or over their limit
  for (const b of budgets.filter((x) => !x.archived && x.currency === currency)) {
    const st = budgetStatus(b, txns, cats, today, weekStartsOn); if (st.state === 'ok') continue;
    const name = b.categoryId ? pathOf(C, b.categoryId) : 'All spending';
    out.push({ kind: 'budget', tone: st.state === 'over' ? 'bad' : 'warn', title: st.state === 'over' ? `${name} is over budget by ${money(-st.remainingMinor)}` : `${name}: ${st.percent}% of the budget used`, detail: st.daysLeft > 0 && st.remainingMinor > 0 ? `${money(st.remainingMinor)} left for ${st.daysLeft} day${st.daysLeft === 1 ? '' : 's'}, about ${money(st.dailyAllowanceMinor)} a day.` : '' });
  }
  // 3. Categories that jumped compared with last month
  const sumBy = (a, b) => { const m = new Map(); for (const t of mine) if (inR(t, a, b) && (t.type === 'expense' || t.type === 'refund')) m.set(t.categoryId || '', (m.get(t.categoryId || '') || 0) + spendOf(t)); return m; };
  const now = sumBy(mStart, today), before = sumBy(pStart, addDays(pStart, elapsed - 1 > daysBetween(pStart, pEnd) ? daysBetween(pStart, pEnd) : elapsed - 1));
  const movers = [...now.entries()].filter(([id, v]) => id && v >= 100 * 100 && (before.get(id) || 0) > 0 && v > before.get(id) * 1.25).map(([id, v]) => ({ id, v, was: before.get(id), up: v - before.get(id) })).sort((a, b) => b.up - a.up).slice(0, 2);
  for (const m of movers) out.push({ kind: 'category', tone: 'warn', title: `${pathOf(C, m.id)} is up ${Math.round((m.up / m.was) * 100)}%`, detail: `${money(m.v)} so far, against ${money(m.was)} at this point last month.` });
  // 4. Unusually large purchases this month (against what you normally spend in that category)
  const hist = new Map(); for (const t of mine) if (t.type === 'expense' && t.categoryId && t.localDate < mStart) (hist.get(t.categoryId) || hist.set(t.categoryId, []).get(t.categoryId)).push(t.amountMinor);
  const odd = mine.filter((t) => t.type === 'expense' && inR(t, addDays(today, -13), today) && t.categoryId && (hist.get(t.categoryId)?.length || 0) >= 5 && t.amountMinor > median(hist.get(t.categoryId)) * 3 && t.amountMinor >= 50 * 100)
    .sort((a, b) => b.amountMinor - a.amountMinor).slice(0, 2);
  for (const t of odd) out.push({ kind: 'unusual', tone: 'info', title: `Larger than usual: ${t.description || pathOf(C, t.categoryId)} (${money(t.amountMinor)})`, detail: `Your typical ${pathOf(C, t.categoryId)} spend is ${money(Math.round(median(hist.get(t.categoryId))))}.`, txnId: t.id });
  // 5. Things that look like subscriptions: same name, similar amount, about a month apart, at least three times
  const groups = new Map(); for (const t of mine) if (t.type === 'expense' && t.description) { const k = norm(t.description); if (k.length >= 3) (groups.get(k) || groups.set(k, []).get(k)).push(t); }
  const subs = [];
  for (const [k, list] of groups) {
    if (list.length < 3) continue; const l = [...list].sort((a, b) => (a.localDate < b.localDate ? -1 : 1)).slice(-4), gaps = l.slice(1).map((t, i) => daysBetween(l[i].localDate, t.localDate));
    const amt = median(l.map((t) => t.amountMinor));
    if (gaps.every((g) => g >= 26 && g <= 35) && l.every((t) => Math.abs(t.amountMinor - amt) <= amt * 0.1) && daysBetween(l.at(-1).localDate, today) <= 45) subs.push({ name: l.at(-1).description, amt: Math.round(amt) });
  }
  if (subs.length) out.push({ kind: 'subscriptions', tone: 'info', title: `${subs.length} repeating payment${subs.length === 1 ? '' : 's'} found: about ${money(subs.reduce((s, x) => s + x.amt, 0))} a month`, detail: subs.slice(0, 4).map((x) => `${x.name} ${money(x.amt)}`).join(', ') + '.' });
  // 6. Savings rate
  if (income > 0 && elapsed >= 7) { const kept = income - spent, pct = Math.round((kept / income) * 100); out.push({ kind: 'savings', tone: kept < 0 ? 'bad' : 'good', title: kept < 0 ? `Spending is ${money(-kept)} above income this month` : `You have kept ${pct}% of your income this month`, detail: `${money(income)} in, ${money(spent)} out.` }); }
  // 7. Tidy-up
  const loose = txns.filter((t) => live(t) && (t.type === 'expense' || t.type === 'income') && !t.categoryId).length;
  if (loose) out.push({ kind: 'tidy', tone: 'info', title: `${loose} transaction${loose === 1 ? '' : 's'} without a category`, detail: 'Categorising them makes your reports and budgets more accurate.' });
  const order = { bad: 0, warn: 1, info: 2, good: 3 };
  return out.sort((a, b) => order[a.tone] - order[b.tone]).slice(0, 8);
}

// ---------------------------------------------------------------------------------------------------------------------
// Monthly loan limit. Every figure is worked out HERE, from your own records, and the formula below is the whole story when no AI is
// configured. When an AI provider is available it only receives the summary figures from loanInputs() and may only pick a value inside
// the band this file computes (clampAiLimit): it can make the limit stricter, never looser than the formula, and never invalid.
// ---------------------------------------------------------------------------------------------------------------------
export const LOAN_HISTORY_MONTHS = 3, UNDATED_REPAYMENT_MONTHS = 6;

// Summary figures for one currency, as integer minor units. No names, ids or descriptions: this object is also what the AI is shown.
export function loanInputs({ txns, debts, accounts, setAsides = [], today, currency }) {
  const thisMonth = startOfMonth(today);
  let income = 0, expense = 0, active = 0;
  for (let i = 1; i <= LOAN_HISTORY_MONTHS; i++) {
    const from = startOfMonth(addMonths(thisMonth, -i)), s = summarize(txns, { range: { from, to: endOfMonth(from) } })[currency];
    if (s && (s.income || s.expense)) { active++; income += s.income; expense += s.netExpense; }
  }
  let avgIncome = active ? Math.round(income / active) : 0, avgExpense = active ? Math.round(expense / active) : 0, partial = false;
  if (!active) { // a brand-new user: fall back to this month so far
    const s = summarize(txns, { range: { from: thisMonth, to: today } })[currency];
    if (s && s.income > 0) { avgIncome = s.income; avgExpense = s.netExpense; partial = true; }
  }
  const bal = accountBalances(accounts, txns), idx = spendIndex(txns);
  const liquid = accounts.filter((a) => !a.archived && a.currency === currency && a.kind !== 'credit' && countsInTotal(a))
    .reduce((t, a) => t + Math.max(0, accountAvailability(bal.get(a.id) || 0, a.id, setAsides, idx).availableMinor), 0);
  let owed = 0, burden = 0, open = 0;
  for (const d of debts) {
    if (d.direction !== 'borrowed' || d.currency !== currency || d.archived) continue;
    const st = debtState(d, txns, today); if (st.status !== 'open') continue;
    open++; owed += st.outstandingMinor;
    const months = d.dueDate ? Math.max(1, Math.ceil(daysBetween(today, d.dueDate) / 30)) : UNDATED_REPAYMENT_MONTHS; // an estimate: nobody records a repayment schedule
    burden += Math.ceil(st.outstandingMinor / months);
  }
  return { currency, avgMonthlyIncomeMinor: avgIncome, avgMonthlyExpenseMinor: avgExpense, netMonthlyCashflowMinor: avgIncome - avgExpense, liquidBalanceMinor: liquid,
    currentOwedMinor: owed, estimatedMonthlyRepaymentBurdenMinor: burden, openBorrowedDebts: open, monthsOfHistory: active, usingPartialMonth: partial, insufficientData: avgIncome <= 0 };
}

// The deterministic limit. Rules (all integer maths, rounded down so the limit never rounds up in your favour):
//  capacity           = net monthly cashflow - estimated monthly repayments already committed
//  borrow per month   = min(3 x capacity, 50% of a month's income)            (0 if capacity is not positive)
//  total owed ceiling = min(3 x monthly income, what you owe now + 12 x capacity)   (what you owe now if capacity is not positive)
//  no income recorded = 30% of the money you hold per month, 60% in total (never below what you already owe)
export function loanLimitFormula(i) {
  const money = (m) => formatMoney(m, i.currency), cap = i.netMonthlyCashflowMinor - i.estimatedMonthlyRepaymentBurdenMinor;
  let maxBorrowMonthlyMinor, maxOwedMinor, why;
  if (i.insufficientData) {
    maxBorrowMonthlyMinor = Math.floor(i.liquidBalanceMinor * 0.3); maxOwedMinor = Math.max(i.currentOwedMinor, Math.floor(i.liquidBalanceMinor * 0.6));
    why = `Orbit has no income recorded in the last ${LOAN_HISTORY_MONTHS} months, so it cannot judge what you can repay. This limit is based only on the ${money(i.liquidBalanceMinor)} you hold now. Record your income and recalculate for a fairer figure.`;
  } else if (cap <= 0) {
    maxBorrowMonthlyMinor = 0; maxOwedMinor = i.currentOwedMinor;
    why = `Your usual spending${i.estimatedMonthlyRepaymentBurdenMinor ? ' and the repayments you already owe' : ''} take all of your usual income (${money(i.avgMonthlyIncomeMinor)} a month in, ${money(i.avgMonthlyExpenseMinor)} out${i.estimatedMonthlyRepaymentBurdenMinor ? `, about ${money(i.estimatedMonthlyRepaymentBurdenMinor)} of repayments` : ''}). There is no safe room to borrow more this month.`;
  } else {
    maxBorrowMonthlyMinor = Math.floor(Math.min(cap * 3, i.avgMonthlyIncomeMinor * 0.5));
    maxOwedMinor = Math.max(i.currentOwedMinor, Math.floor(Math.min(i.avgMonthlyIncomeMinor * 3, i.currentOwedMinor + cap * 12)));
    why = `You usually earn ${money(i.avgMonthlyIncomeMinor)} and spend ${money(i.avgMonthlyExpenseMinor)} a month${i.estimatedMonthlyRepaymentBurdenMinor ? `, with about ${money(i.estimatedMonthlyRepaymentBurdenMinor)} a month already going to repay what you owe` : ''}. That leaves about ${money(cap)} a month to repay new borrowing, so up to ${money(maxBorrowMonthlyMinor)} may be borrowed this month and no more than ${money(maxOwedMinor)} owed at any time.`;
  }
  maxBorrowMonthlyMinor = Math.max(0, Math.min(maxBorrowMonthlyMinor, maxOwedMinor));
  return { maxOwedMinor, maxBorrowMonthlyMinor, rationale: why };
}

// What an AI answer may be: strictly between half the formula's figure and the formula's figure (and never below what you already owe).
export function loanLimitBounds(det, i) {
  return { owed: [Math.min(det.maxOwedMinor, Math.max(Math.floor(det.maxOwedMinor * 0.5), i.currentOwedMinor)), det.maxOwedMinor], borrow: [Math.floor(det.maxBorrowMonthlyMinor * 0.5), det.maxBorrowMonthlyMinor] };
}
const whole = (x) => { const n = typeof x === 'string' && /^\d{1,15}$/.test(x.trim()) ? Number(x.trim()) : x; return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= MAX_MINOR ? Math.floor(n) : null; };
// Parses the model's reply (untrusted text) into a limit, or returns { ok: false, reason }.
export function clampAiLimit(text, det, i) {
  const a = String(text ?? '').indexOf('{'), b = String(text ?? '').lastIndexOf('}');
  let o; try { if (a < 0 || b < a) throw new Error(); o = JSON.parse(String(text).slice(a, b + 1)); } catch { return { ok: false, reason: 'not_json' }; }
  const owed = whole(o?.maxOwedMinor), borrow = whole(o?.maxBorrowMonthlyMinor);
  if (owed === null || borrow === null) return { ok: false, reason: 'bad_numbers' };
  const bd = loanLimitBounds(det, i), clampTo = (x, [lo, hi]) => Math.min(hi, Math.max(lo, x));
  const maxOwedMinor = clampTo(owed, bd.owed), maxBorrowMonthlyMinor = Math.min(clampTo(borrow, bd.borrow), maxOwedMinor);
  const note = typeof o.rationale === 'string' ? o.rationale.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400) : '';
  return { ok: true, maxOwedMinor, maxBorrowMonthlyMinor, rationale: note.length >= 12 ? note : det.rationale, clamped: maxOwedMinor !== owed || maxBorrowMonthlyMinor !== borrow };
}
