// The monthly loan limit: stored once per user per calendar month, then enforced when borrowed money is recorded.
//  - The figures come from loanInputs() / loanLimitFormula() in smart.js (pure maths over your own records).
//  - An AI model may be asked to pick a value INSIDE the band that maths allows. It sees only summary figures, and its answer is parsed and
//    clamped (clampAiLimit). If there is no provider, or the call or the answer fails, the formula's own figures are stored instead.
//  - The caps are fixed for the month (lockedForMonth) until you ask for a recalculation.
import { HttpError, badRequest, conflict } from '../../../shared/errors.js';
import { nowIso } from '../../../shared/ids.js';
import { todayIn } from './dates.js';
import { formatMoney } from './money.js';
import { loanInputs, loanLimitFormula, loanLimitBounds, clampAiLimit } from './smart.js';
import { loanLimitStatus, evaluateNewLoan } from './debts.js';

export const GUARDRAIL_MODES = ['block', 'warn'];
export const limitId = (ownerId, month) => `${ownerId}_${month}`;
const strip = ({ ownerId, id, ...d }) => d;

export const prefsOf = (st) => ({ guardrailMode: st.loanGuardrailMode === 'warn' ? 'warn' : 'block', allowOverride: st.loanAllowOverride === true });

// The prompt carries only the summary figures. Nothing that identifies a person, an account or a transaction is ever put in it.
export function aiPrompt(inputs, det, month) {
  const bd = loanLimitBounds(det, inputs), M = (n) => Number.isFinite(n) ? n : 0;
  return {
    system: 'You are a careful, conservative personal-finance risk assistant. You are given summary figures about one person\'s money. Choose a monthly borrowing limit for them. '
      + 'Reply with ONLY a JSON object: {"maxOwedMinor": <integer>, "maxBorrowMonthlyMinor": <integer>, "rationale": "<one or two plain sentences, under 300 characters>"}. '
      + 'All amounts are integers in minor currency units (for example kobo). Stay inside the allowed ranges given. Never include anything but the JSON.',
    prompt: JSON.stringify({ month, currency: inputs.currency, figures: { avgMonthlyIncomeMinor: M(inputs.avgMonthlyIncomeMinor), avgMonthlyExpenseMinor: M(inputs.avgMonthlyExpenseMinor), netMonthlyCashflowMinor: M(inputs.netMonthlyCashflowMinor),
      liquidBalanceMinor: M(inputs.liquidBalanceMinor), currentOwedMinor: M(inputs.currentOwedMinor), estimatedMonthlyRepaymentBurdenMinor: M(inputs.estimatedMonthlyRepaymentBurdenMinor), openBorrowedDebts: inputs.openBorrowedDebts, monthsOfHistory: inputs.monthsOfHistory, insufficientData: inputs.insufficientData },
      allowedRanges: { maxOwedMinor: bd.owed, maxBorrowMonthlyMinor: bd.borrow } }),
  };
}

export function makeLoanLimitOps(store) {
  const { col, all, audit, storage } = store;

  async function world(user) {
    const [st, accounts, txns, debts, setAsides] = await Promise.all([col.settings.get(user.id), all(col.accounts, user.id), all(col.txns, user.id), all(col.debts, user.id), all(col.setAsides, user.id)]);
    const today = todayIn(st.timezone);
    return { st, accounts, txns, debts, setAsides, today, month: today.slice(0, 7), currency: st.currency, prefs: prefsOf(st) };
  }
  const view = (limit, status, prefs) => ({ limit: limit ? strip(limit) : null, status, settings: prefs });

  async function get(user) {
    const w = await world(user), limit = await col.loanLimits.get(limitId(user.id, w.month));
    return { month: w.month, ...view(limit, limit ? loanLimitStatus(limit, w.debts, w.txns, w.today) : null, w.prefs) };
  }

  // aiAsk: async ({ system, prompt }) => string, or null when no model should be used.
  async function calculate(user, { aiAsk = null, recalculate = false } = {}) {
    const w = await world(user), id = limitId(user.id, w.month), existing = await col.loanLimits.get(id);
    if (existing?.lockedForMonth && !recalculate) throw conflict(`This month's limit is already set and stays fixed until you recalculate it.`, 'limit_locked');
    const inputs = loanInputs({ txns: w.txns, debts: w.debts, accounts: w.accounts, setAsides: w.setAsides, today: w.today, currency: w.currency });
    const det = loanLimitFormula(inputs);
    let pick = { maxOwedMinor: det.maxOwedMinor, maxBorrowMonthlyMinor: det.maxBorrowMonthlyMinor, rationale: det.rationale }, source = 'deterministic', aiNote = aiAsk ? null : 'no_ai';
    if (aiAsk) {
      try {
        const out = clampAiLimit(await aiAsk(aiPrompt(inputs, det, w.month)), det, inputs);
        if (out.ok) { pick = out; source = 'ai'; aiNote = out.clamped ? 'clamped' : null; } else aiNote = `invalid_${out.reason}`;
      } catch (e) { aiNote = e instanceof HttpError ? `unavailable_${e.code || e.status}` : 'error'; }
    }
    const now = nowIso();
    const doc = { month: w.month, currency: w.currency, maxOwedMinor: pick.maxOwedMinor, maxBorrowMonthlyMinor: pick.maxBorrowMonthlyMinor, source, rationale: pick.rationale, inputsSnapshot: inputs,
      guardrailMode: w.prefs.guardrailMode, calculatedAt: now, lockedForMonth: true, aiNote, updatedAt: now };
    const saved = await storage.transaction(async () => {
      const saved = existing ? await col.loanLimits.update(id, { ...doc, version: (existing.version || 1) + 1, recalculations: (existing.recalculations || 0) + 1 })
        : await col.loanLimits.insert({ id, ownerId: user.id, schemaVersion: 1, ...doc, version: 1, recalculations: 0, createdAt: now });
      await audit(user.id, { action: existing ? 'loan_limit.recalculate' : 'loan_limit.calculate', entityType: 'loan_limit', entityId: id, source: source === 'ai' ? 'ai' : 'manual',
        changes: { maxOwedMinor: [existing?.maxOwedMinor ?? null, saved.maxOwedMinor], maxBorrowMonthlyMinor: [existing?.maxBorrowMonthlyMinor ?? null, saved.maxBorrowMonthlyMinor] } });
      return saved;
    });
    return { month: w.month, ...view(saved, loanLimitStatus(saved, w.debts, w.txns, w.today), w.prefs) };
  }

  // Guardrail mode, and whether "borrow anyway" is allowed. The caps themselves never change here.
  async function setPrefs(user, { guardrailMode, allowOverride }) {
    const w = await world(user), patch = {};
    if (guardrailMode !== undefined) { if (!GUARDRAIL_MODES.includes(guardrailMode)) throw badRequest('guardrailMode must be "block" or "warn"', 'validation_error'); patch.loanGuardrailMode = guardrailMode; }
    if (allowOverride !== undefined) { if (typeof allowOverride !== 'boolean') throw badRequest('allowOverride must be true or false', 'validation_error'); patch.loanAllowOverride = allowOverride; }
    if (!Object.keys(patch).length) throw badRequest('Nothing to change', 'validation_error');
    await storage.transaction(async () => {
      await col.settings.update(user.id, patch);
      const cur = await col.loanLimits.get(limitId(user.id, w.month));
      if (cur && patch.loanGuardrailMode) await col.loanLimits.update(cur.id, { guardrailMode: patch.loanGuardrailMode, version: (cur.version || 1) + 1, updatedAt: nowIso() });
      await audit(user.id, { action: 'loan_limit.settings', entityType: 'loan_limit', entityId: limitId(user.id, w.month), source: 'manual', changes: { guardrailMode: [w.prefs.guardrailMode, patch.loanGuardrailMode ?? w.prefs.guardrailMode], allowOverride: [w.prefs.allowOverride, patch.loanAllowOverride ?? w.prefs.allowOverride] } });
    });
    return get(user);
  }

  // What recording this loan would do. Used by the form (live preview) and by createDebt (enforcement), so both always agree.
  async function evaluate(user, { principalMinor, currency, startDate }) {
    const w = await world(user), limit = await col.loanLimits.get(limitId(user.id, w.month));
    if (!limit || limit.currency !== currency) return { applies: false, month: w.month, reason: limit ? 'other_currency' : 'not_set', settings: w.prefs };
    const status = loanLimitStatus(limit, w.debts, w.txns, w.today), ev = evaluateNewLoan(limit, status, principalMinor, String(startDate || w.today).slice(0, 7));
    const mode = limit.guardrailMode === 'warn' ? 'warn' : 'block';
    const decision = !ev.exceeds ? (ev.afterState === 'warning' ? 'near_limit' : 'ok') : mode === 'warn' ? 'warn' : 'block';
    return { applies: true, month: w.month, decision, mode, ...ev, currentOwedMinor: status.currentOwedMinor, borrowedThisMonthMinor: status.borrowedThisMonthMinor, maxOwedMinor: limit.maxOwedMinor, maxBorrowMonthlyMinor: limit.maxBorrowMonthlyMinor,
      currency, overrideAllowed: w.prefs.allowOverride, message: ev.exceeds ? refusal(ev, currency, w.st) : null, settings: w.prefs };
  }
  return { get, calculate, setPrefs, evaluate };
}

export function refusal(ev, currency, st) {
  const M = (n) => formatMoney(n, currency, st?.customCurrencies || []), parts = [];
  if (ev.reasons.includes('max_borrow_monthly')) parts.push(`you can borrow ${M(ev.remainingMonthlyBorrowHeadroomMinor)} more this month`);
  if (ev.reasons.includes('max_owed')) parts.push(`you can owe ${M(ev.remainingOwedHeadroomMinor)} more in total`);
  return `Borrowing ${M(ev.requestedMinor)} goes past your monthly loan limit: ${parts.join(' and ')}.`;
}
