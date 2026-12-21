// Debts: money you lent (receivable) or borrowed (payable). Repayments are cash movements but NOT income or expense.
import { isPosted } from './ledger.js';

export function debtState(debt, txns, today) {
  const linked = txns.filter((t) => t.debtId === debt.id && isPosted(t));
  const repaid = linked.filter((t) => t.type === 'repay_in' || t.type === 'repay_out').reduce((s, t) => s + t.amountMinor, 0);
  const writtenOff = (debt.events || []).filter((e) => e.kind === 'written_off').reduce((s, e) => s + e.amountMinor, 0);
  const outstanding = Math.max(0, debt.principalMinor - repaid - writtenOff);
  const status = debt.archived ? 'archived' : outstanding === 0 ? (writtenOff > 0 && repaid + writtenOff >= debt.principalMinor && repaid === 0 ? 'written_off' : 'settled') : 'open';
  return { repaidMinor: repaid, writtenOffMinor: writtenOff, outstandingMinor: outstanding, status,
    overdue: status === 'open' && !!debt.dueDate && !!today && debt.dueDate < today };
}

// Chronological history: creation, the cash movements linked to it, and write-offs/notes.
export function debtHistory(debt, txns) {
  const rows = [{ at: debt.startDate, kind: 'created', amountMinor: debt.principalMinor, note: debt.direction === 'lent' ? 'Money lent' : 'Money borrowed' }];
  for (const t of txns) if (t.debtId === debt.id) rows.push({ at: t.localDate, kind: t.status === 'voided' ? 'voided' : t.type, amountMinor: t.amountMinor, transactionId: t.id, note: t.description || '' });
  for (const e of debt.events || []) rows.push({ at: e.date, kind: e.kind, amountMinor: e.amountMinor || 0, note: e.note || '' });
  return rows.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}
export const repaymentType = (debt) => (debt.direction === 'lent' ? 'repay_in' : 'repay_out');
export const fundingType = (debt) => (debt.direction === 'lent' ? 'loan_out' : 'loan_in');

// ---------------------------------------------------------------------------------------------------------------------
// Monthly loan limit: live tracking. Pure maths over finance_debts + finance_transactions; the stored limit supplies only the two caps.
// ---------------------------------------------------------------------------------------------------------------------
export const WARN_AT = 80, EXCEEDED_AT = 100;
export const limitStateOf = (percent) => (percent >= EXCEEDED_AT ? 'exceeded' : percent >= WARN_AT ? 'warning' : 'ok');
const percentOf = (used, max) => (max > 0 ? Math.min(999, Math.round((used / max) * 100)) : EXCEEDED_AT); // a cap of zero means no room at all
const worst = (...states) => (states.includes('exceeded') ? 'exceeded' : states.includes('warning') ? 'warning' : 'ok');

// limit: { month: 'YYYY-MM', currency, maxOwedMinor, maxBorrowMonthlyMinor }
export function loanLimitStatus(limit, debts, txns, today) {
  const borrowed = debts.filter((d) => d.direction === 'borrowed' && d.currency === limit.currency);
  let currentOwed = 0;
  for (const d of borrowed) { if (d.archived) continue; const st = debtState(d, txns, today); if (st.status === 'open') currentOwed += st.outstandingMinor; }
  // Money borrowed THIS calendar month counts even if it was already repaid or the debt was archived: the cap is on new borrowing.
  const borrowedThisMonth = borrowed.filter((d) => String(d.startDate || '').slice(0, 7) === limit.month).reduce((t, d) => t + d.principalMinor, 0);
  const owedPercent = percentOf(currentOwed, limit.maxOwedMinor), monthlyPercent = percentOf(borrowedThisMonth, limit.maxBorrowMonthlyMinor);
  const owedState = limitStateOf(owedPercent), monthlyState = limitStateOf(monthlyPercent);
  return { month: limit.month, currency: limit.currency, currentOwedMinor: currentOwed, borrowedThisMonthMinor: borrowedThisMonth,
    remainingOwedHeadroomMinor: Math.max(0, limit.maxOwedMinor - currentOwed), remainingMonthlyBorrowHeadroomMinor: Math.max(0, limit.maxBorrowMonthlyMinor - borrowedThisMonth),
    owedUtilizationPercent: owedPercent, monthlyUtilizationPercent: monthlyPercent, owedState, monthlyState, state: worst(owedState, monthlyState),
    noRoom: limit.maxOwedMinor <= 0 || limit.maxBorrowMonthlyMinor <= 0 };
}

// Would a NEW borrowed loan of principalMinor starting in startMonth break either cap? The monthly cap only applies to loans that start in the
// limit's own month (an older loan being written down adds to what you owe, not to this month's borrowing).
export function evaluateNewLoan(limit, status, principalMinor, startMonth) {
  const overOwed = status.currentOwedMinor + principalMinor > limit.maxOwedMinor;
  const overMonthly = startMonth === limit.month && status.borrowedThisMonthMinor + principalMinor > limit.maxBorrowMonthlyMinor;
  const afterOwed = percentOf(status.currentOwedMinor + principalMinor, limit.maxOwedMinor), afterMonthly = startMonth === limit.month ? percentOf(status.borrowedThisMonthMinor + principalMinor, limit.maxBorrowMonthlyMinor) : status.monthlyUtilizationPercent;
  const reasons = [...(overOwed ? ['max_owed'] : []), ...(overMonthly ? ['max_borrow_monthly'] : [])];
  return { exceeds: reasons.length > 0, reasons, requestedMinor: principalMinor, afterOwedPercent: afterOwed, afterMonthlyPercent: afterMonthly, afterState: worst(limitStateOf(afterOwed), limitStateOf(afterMonthly)),
    remainingOwedHeadroomMinor: status.remainingOwedHeadroomMinor, remainingMonthlyBorrowHeadroomMinor: status.remainingMonthlyBorrowHeadroomMinor };
}
