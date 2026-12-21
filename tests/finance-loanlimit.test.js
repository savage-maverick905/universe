// Orbit monthly loan limit: the deterministic formula, AI answers that are validated and clamped, live tracking, and warn / block / override in debtops.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, closeAll } from './helpers.js';
import { loanLimitFormula, loanLimitBounds, clampAiLimit, loanInputs } from '../apps/finance/server/smart.js';
import { loanLimitStatus, evaluateNewLoan, limitStateOf } from '../apps/finance/server/debts.js';
after(() => closeAll());

const B = '/api/apps/finance', PIN = '482915';
const key = (() => { let i = 0; return () => `ll-key-${Date.now()}-${++i}`; })();

// A fake AI provider whose answer each test chooses. It records every request so tests can see exactly what a model was shown.
function fakeAi() {
  const f = { id: 'fake', calls: [], reply: null, async chat(req) { f.calls.push(structuredClone(req)); const r = typeof f.reply === 'function' ? f.reply(req) : f.reply; if (r instanceof Error) throw r; return { content: r ?? 'hello', toolCalls: [], usage: null }; } };
  return f;
}
async function setup() {
  const ai = fakeAi(), t = await startTestApp({}, { providers: { fake: ai } });
  const admin = await t.login('admin@example.com', 'correct-horse-battery');
  assert.equal((await t.request('POST', `${B}/install`, { cookie: admin.cookie })).status, 200);
  const unlocked = async (login) => {
    const su = await t.request('POST', `${B}/pin/setup`, { cookie: login.cookie, body: { pin: PIN, confirm: PIN } }); assert.equal(su.status, 201, su.text);
    let jar = `${login.cookie}; ${su.headers.get('set-cookie').split(';')[0]}`;
    return async (method, path, body) => { const r = await t.request(method, B + path, { cookie: jar, body }); const sc = r.headers.get('set-cookie'); if (sc?.startsWith('orbit_unlock=') && !sc.includes('Max-Age=0')) jar = `${login.cookie}; ${sc.split(';')[0]}`; return r; };
  };
  const call = await unlocked(admin);
  const today = (await call('GET', '/meta')).json.today;
  const wallet = (await call('POST', '/accounts', { name: 'SecretWallet', openingBalance: '500,000' })).json.account;
  const cats = (await call('GET', '/categories')).json.categories, cat = (n) => cats.find((c) => c.name === n).id;
  // three past months of 300,000 in and 200,000 out
  const ym = (back) => { const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - back); return d.toISOString().slice(0, 7); };
  const history = async (income = '300,000', spent = '200,000') => {
    for (const back of [1, 2, 3]) {
      assert.equal((await call('POST', '/transactions', { type: 'income', amount: income, accountId: wallet.id, categoryId: cat('Salary'), date: `${ym(back)}-05`, idempotencyKey: key() })).status, 201);
      assert.equal((await call('POST', '/transactions', { type: 'expense', amount: spent, accountId: wallet.id, categoryId: cat('Groceries'), date: `${ym(back)}-06`, idempotencyKey: key() })).status, 201);
    }
  };
  const borrow = (amount, extra = {}) => call('POST', '/debts', { direction: 'borrowed', counterparty: 'Chidi Okafor', amount, accountId: wallet.id, idempotencyKey: key(), ...extra });
  return { t, admin, ai, call, unlocked, wallet, today, history, borrow, month: today.slice(0, 7) };
}
const code = (r) => r.json.error?.code;

// ---------------------------------------------------------------------------------------------------- pure maths
const I = (o = {}) => ({ currency: 'NGN', avgMonthlyIncomeMinor: 30_000_000, avgMonthlyExpenseMinor: 20_000_000, netMonthlyCashflowMinor: 10_000_000, liquidBalanceMinor: 5_000_000, currentOwedMinor: 0, estimatedMonthlyRepaymentBurdenMinor: 0, openBorrowedDebts: 0, monthsOfHistory: 3, usingPartialMonth: false, insufficientData: false, ...o });

test('loan limit formula: deterministic, rounded down, and it never invents room that the cashflow cannot repay', () => {
  const a = loanLimitFormula(I());
  assert.deepEqual([a.maxBorrowMonthlyMinor, a.maxOwedMinor], [15_000_000, 90_000_000]); // min(3 x 100k, 50% of 300k) and min(3 x 300k, 12 x 100k)
  assert.match(a.rationale, /₦300,000\.00/);
  // an existing repayment burden shrinks what can be borrowed; what is already owed raises the ceiling by exactly that much
  const b = loanLimitFormula(I({ currentOwedMinor: 6_000_000, estimatedMonthlyRepaymentBurdenMinor: 1_000_000 }));
  assert.deepEqual([b.maxBorrowMonthlyMinor, b.maxOwedMinor], [15_000_000, 90_000_000]); // capacity 9m: 27m vs 15m -> 15m; 6m + 108m vs 90m -> 90m
  const c = loanLimitFormula(I({ avgMonthlyIncomeMinor: 10_000_000, avgMonthlyExpenseMinor: 9_000_000, netMonthlyCashflowMinor: 1_000_000, currentOwedMinor: 500_000 }));
  assert.deepEqual([c.maxBorrowMonthlyMinor, c.maxOwedMinor], [3_000_000, 12_500_000]); // 3 x 1m, and 0.5m + 12 x 1m
  // spending that eats all income: no new borrowing, and no raise above what is already owed
  const d = loanLimitFormula(I({ avgMonthlyExpenseMinor: 30_000_000, netMonthlyCashflowMinor: 0, currentOwedMinor: 2_000_000 }));
  assert.deepEqual([d.maxBorrowMonthlyMinor, d.maxOwedMinor], [0, 2_000_000]); assert.match(d.rationale, /no safe room/i);
  // no income recorded: based on money held, and says so
  const e = loanLimitFormula(I({ insufficientData: true, avgMonthlyIncomeMinor: 0, avgMonthlyExpenseMinor: 0, netMonthlyCashflowMinor: 0, liquidBalanceMinor: 1_000_001 }));
  assert.deepEqual([e.maxBorrowMonthlyMinor, e.maxOwedMinor], [300_000, 600_000]); assert.match(e.rationale, /no income recorded/i);
  // the monthly cap can never be above the total cap
  assert.ok(loanLimitFormula(I({ currentOwedMinor: 0, avgMonthlyIncomeMinor: 1, netMonthlyCashflowMinor: 1 })).maxBorrowMonthlyMinor <= 3);
});

test('loan limit: an AI answer is accepted only inside the band the maths allows (never looser, never invalid)', () => {
  const inputs = I({ currentOwedMinor: 10_000_000 }), det = loanLimitFormula(inputs), bd = loanLimitBounds(det, inputs);
  assert.deepEqual(bd.owed, [45_000_000, det.maxOwedMinor]); assert.deepEqual(bd.borrow, [Math.floor(det.maxBorrowMonthlyMinor / 2), det.maxBorrowMonthlyMinor]);
  const ask = (o) => clampAiLimit(typeof o === 'string' ? o : `Here you go:\n\`\`\`json\n${JSON.stringify(o)}\n\`\`\``, det, inputs);
  const good = ask({ maxOwedMinor: 60_000_000, maxBorrowMonthlyMinor: 9_000_000, rationale: 'Your cashflow is steady but your debts are growing.' });
  assert.deepEqual([good.ok, good.maxOwedMinor, good.maxBorrowMonthlyMinor, good.clamped], [true, 60_000_000, 9_000_000, false]);
  const greedy = ask({ maxOwedMinor: 10 ** 12, maxBorrowMonthlyMinor: 10 ** 11, rationale: 'Borrow as much as you like, you are rich!' });
  assert.deepEqual([greedy.maxOwedMinor, greedy.maxBorrowMonthlyMinor, greedy.clamped], [det.maxOwedMinor, det.maxBorrowMonthlyMinor, true]); // pulled down to the formula
  const timid = ask({ maxOwedMinor: 0, maxBorrowMonthlyMinor: 0, rationale: 'Do not borrow anything at all this month.' });
  assert.deepEqual([timid.maxOwedMinor, timid.maxBorrowMonthlyMinor], [bd.owed[0], bd.borrow[0]]); // never below half, and never below what is already owed
  assert.ok(timid.maxOwedMinor >= inputs.currentOwedMinor);
  assert.equal(ask({ maxOwedMinor: '60000000', maxBorrowMonthlyMinor: '9000000', rationale: 'Numbers sent as strings are fine.' }).maxOwedMinor, 60_000_000);
  assert.equal(ask({ maxOwedMinor: 60_000_000.9, maxBorrowMonthlyMinor: 9_000_000.9, rationale: 'Fractions are rounded down.' }).maxBorrowMonthlyMinor, 9_000_000);
  assert.equal(ask({ maxOwedMinor: 60_000_000, maxBorrowMonthlyMinor: 9_000_000, rationale: 'x' }).rationale, det.rationale); // too short to be an explanation
  assert.equal(ask({ maxOwedMinor: 60_000_000, maxBorrowMonthlyMinor: 9_000_000, rationale: 'line one\n\u0000line two   spaced' }).rationale, 'line one line two spaced');
  for (const bad of ['no json here', '{"maxOwedMinor": -5, "maxBorrowMonthlyMinor": 1}', '{"maxOwedMinor": "abc", "maxBorrowMonthlyMinor": 1}', '{"maxOwedMinor": null, "maxBorrowMonthlyMinor": 1}', '{"maxOwedMinor": 1e99, "maxBorrowMonthlyMinor": 1}', '{"maxBorrowMonthlyMinor": 1}', '{oops}', '']) assert.equal(ask(bad).ok, false, bad);
  // the monthly cap can not exceed the total cap even if the model says so
  const weird = clampAiLimit('{"maxOwedMinor": 45000000, "maxBorrowMonthlyMinor": 15000000, "rationale": "Quite a long explanation here."}', det, I({ currentOwedMinor: 0 }));
  assert.ok(weird.maxBorrowMonthlyMinor <= weird.maxOwedMinor);
});

test('loan limit status: owed and borrowed-this-month headroom, percentages and the 80% / 100% flags', () => {
  const limit = { month: '2026-12', currency: 'NGN', maxOwedMinor: 1_000_000, maxBorrowMonthlyMinor: 500_000 };
  const debt = (o) => ({ id: `d${Math.random()}`, direction: 'borrowed', currency: 'NGN', principalMinor: 100_000, startDate: '2026-12-03', dueDate: null, archived: false, events: [], ...o });
  const debts = [debt({ principalMinor: 400_000 }), debt({ principalMinor: 300_000, startDate: '2026-10-01' }), debt({ direction: 'lent', principalMinor: 9_999_999 }), debt({ principalMinor: 5_000, currency: 'USD' }), debt({ principalMinor: 50_000, archived: true, startDate: '2026-12-09' })];
  const s = loanLimitStatus(limit, debts, [], '2026-12-15');
  assert.equal(s.currentOwedMinor, 700_000); // 400k + 300k open borrowed NGN; lent, USD and archived ones are not part of what you owe
  assert.equal(s.borrowedThisMonthMinor, 450_000); // 400k + 50k started in December (the archived one still was borrowed this month)
  assert.deepEqual([s.remainingOwedHeadroomMinor, s.remainingMonthlyBorrowHeadroomMinor, s.owedUtilizationPercent, s.monthlyUtilizationPercent], [300_000, 50_000, 70, 90]);
  assert.deepEqual([s.owedState, s.monthlyState, s.state], ['ok', 'warning', 'warning']);
  assert.deepEqual([79, 80, 99, 100, 250].map(limitStateOf), ['ok', 'warning', 'warning', 'exceeded', 'exceeded']);
  assert.equal(loanLimitStatus({ ...limit, maxBorrowMonthlyMinor: 0 }, [], [], '2026-12-15').noRoom, true);
  // repayments lower what is owed but not what was borrowed this month
  const paid = loanLimitStatus(limit, [debt({ id: 'p1', principalMinor: 400_000 })], [{ debtId: 'p1', type: 'repay_out', status: 'posted', amountMinor: 400_000, localDate: '2026-12-10' }], '2026-12-15');
  assert.deepEqual([paid.currentOwedMinor, paid.borrowedThisMonthMinor], [0, 400_000]);
  // a new loan: the monthly cap only applies to loans that start in the limit's month
  const ev = evaluateNewLoan(limit, s, 60_000, '2026-12'); assert.deepEqual([ev.exceeds, ev.reasons], [true, ['max_borrow_monthly']]);
  assert.equal(evaluateNewLoan(limit, s, 60_000, '2026-09').exceeds, false);
  assert.deepEqual(evaluateNewLoan(limit, s, 350_000, '2026-09').reasons, ['max_owed']);
  assert.equal(evaluateNewLoan(limit, s, 50_000, '2026-12').exceeds, false); // exactly the headroom is allowed
});

test('loan inputs: figures come from the ledger, savings locked in Set Asides are not liquid, and nothing identifying is included', () => {
  const T = (o) => ({ id: `x${Math.random()}`, status: 'posted', currency: 'NGN', tags: [], ...o });
  const acct = { id: 'a1', kind: 'wallet', currency: 'NGN', openingBalanceMinor: 1_000_000, archived: false, name: 'Private name' };
  const txns = ['2026-09', '2026-10', '2026-11'].flatMap((m) => [T({ type: 'income', accountId: 'a1', amountMinor: 3_000_000, localDate: `${m}-05` }), T({ type: 'expense', accountId: 'a1', amountMinor: 2_000_000, localDate: `${m}-06`, description: 'Secret shop' })]);
  const sa = { id: 's1', parentAccountId: 'a1', amountMinor: 400_000, status: 'active', includeInBalance: false, events: [] };
  const i = loanInputs({ txns, debts: [], accounts: [acct], setAsides: [sa], today: '2026-12-10', currency: 'NGN' });
  assert.deepEqual([i.avgMonthlyIncomeMinor, i.avgMonthlyExpenseMinor, i.netMonthlyCashflowMinor, i.monthsOfHistory, i.insufficientData], [3_000_000, 2_000_000, 1_000_000, 3, false]);
  assert.equal(i.liquidBalanceMinor, 1_000_000 + 3 * 1_000_000 - 400_000); // opening + net history - the locked Set Aside
  assert.doesNotMatch(JSON.stringify(i), /Private|Secret|a1|s1/);
  assert.equal(loanInputs({ txns: [], debts: [], accounts: [acct], today: '2026-12-10', currency: 'NGN' }).insufficientData, true);
});

// ---------------------------------------------------------------------------------------------------- the real API
test('loan limit: calculating with AI stores the clamped answer, shows the model only summary figures, and the cap stays fixed for the month', async () => {
  const { t, admin, ai, call, history, borrow, wallet, month } = await setup();
  await history(); await borrow('10,000', { counterparty: 'Chidi Okafor', notes: 'private note' });
  assert.equal((await call('GET', '/loan-limit')).json.limit, null); // nothing set yet

  ai.reply = JSON.stringify({ maxOwedMinor: 60_000_000, maxBorrowMonthlyMinor: 9_000_000, rationale: 'Steady income, modest debts: a middling limit is sensible.' });
  const r = await call('POST', '/loan-limit/calculate', {}); assert.equal(r.status, 200, r.text);
  assert.equal(r.json.month, month); assert.equal(r.json.limit.source, 'ai'); assert.equal(r.json.limit.lockedForMonth, true); assert.equal(r.json.limit.guardrailMode, 'block');
  assert.deepEqual([r.json.limit.maxOwedMinor, r.json.limit.maxBorrowMonthlyMinor], [60_000_000, 9_000_000]);
  assert.match(r.json.limit.rationale, /middling limit/); assert.equal(r.json.limit.currency, 'NGN'); assert.equal(r.json.limit.inputsSnapshot.monthsOfHistory, 3);
  assert.equal(r.json.status.currentOwedMinor, 1_000_000); assert.equal(r.json.status.borrowedThisMonthMinor, 1_000_000);

  // what the model saw: figures and nothing that names a person, account, note or id
  assert.equal(ai.calls.length, 1); const seen = JSON.stringify(ai.calls[0].messages);
  assert.match(seen, /avgMonthlyIncomeMinor/); assert.match(seen, /30000000/);
  for (const secret of ['Chidi', 'Okafor', 'SecretWallet', 'private note', wallet.id, 'admin@example.com', 'Admin']) assert.ok(!seen.includes(secret), `leaked ${secret}`);
  assert.deepEqual(ai.calls[0].tools, []); // no tools: the model cannot read or change anything

  // fixed for the month: a second calculation is refused until you ask for a recalculation
  const again = await call('POST', '/loan-limit/calculate', {}); assert.equal(again.status, 409); assert.equal(code(again), 'limit_locked'); assert.equal(ai.calls.length, 1);
  ai.reply = JSON.stringify({ maxOwedMinor: 50_000_000, maxBorrowMonthlyMinor: 8_000_000, rationale: 'Recalculated with a tighter view of spending.' });
  const re = await call('POST', '/loan-limit/calculate', { recalculate: true }); assert.equal(re.status, 200); assert.equal(re.json.limit.maxOwedMinor, 50_000_000);
  assert.equal((await call('GET', '/loan-limit')).json.limit.maxBorrowMonthlyMinor, 8_000_000);
  const stored = await t.app.services.storage.collection('finance_loan_limits').find({ limit: 10 }); assert.equal(stored.length, 1); assert.equal(stored[0].recalculations, 1); assert.match(stored[0].id, new RegExp(`_${month}$`));
  const trail = await t.app.services.storage.collection('finance_audit').find({ where: { entityType: 'loan_limit' }, limit: 20 }); assert.deepEqual(trail.map((x) => x.action).sort(), ['loan_limit.calculate', 'loan_limit.recalculate']);
  void admin;
});

test('loan limit: an over-generous or broken AI answer is clamped or replaced by the formula, and no AI at all still works', async () => {
  const { ai, call, history, unlocked, t, admin } = await setup();
  await history();
  const calc = async (recalculate = true) => (await call('POST', '/loan-limit/calculate', { recalculate })).json;
  const formula = [15_000_000, 90_000_000]; // 3 months of 300k in / 200k out, nothing owed

  ai.reply = '{"maxOwedMinor": 99999999999, "maxBorrowMonthlyMinor": 99999999999, "rationale": "You deserve a big limit, borrow freely."}';
  let r = await calc(false); assert.equal(r.limit.source, 'ai'); assert.deepEqual([r.limit.maxBorrowMonthlyMinor, r.limit.maxOwedMinor], formula); assert.equal(r.limit.aiNote, 'clamped');

  ai.reply = 'Sorry, I cannot help with that.'; r = await calc();
  assert.equal(r.limit.source, 'deterministic'); assert.deepEqual([r.limit.maxBorrowMonthlyMinor, r.limit.maxOwedMinor], formula); assert.equal(r.limit.aiNote, 'invalid_not_json'); assert.match(r.limit.rationale, /usually earn/);
  ai.reply = '{"maxOwedMinor": -1, "maxBorrowMonthlyMinor": "lots"}'; r = await calc(); assert.equal(r.limit.source, 'deterministic'); assert.equal(r.limit.aiNote, 'invalid_bad_numbers');
  ai.reply = new Error('provider is down'); r = await calc(); assert.equal(r.limit.source, 'deterministic'); assert.equal(r.limit.aiNote, 'error'); assert.deepEqual([r.limit.maxBorrowMonthlyMinor, r.limit.maxOwedMinor], formula);

  // asked not to use AI: the model is not contacted
  const before = ai.calls.length; r = await calc(); ai.reply = null;
  r = (await call('POST', '/loan-limit/calculate', { recalculate: true, useAi: false })).json; assert.equal(r.limit.source, 'deterministic'); assert.equal(r.limit.aiNote, 'no_ai'); assert.equal(ai.calls.length, before + 1);

  // someone without the AI permission gets the formula, and the model is never called for them
  await t.request('POST', '/api/users', { cookie: admin.cookie, body: { email: 'noai@example.com', displayName: 'No AI', password: 'a-decent-password', roleId: 'resident' } });
  const users = t.app.services.storage.collection('users'), u = (await users.find({ where: { email: 'noai@example.com' } }))[0]; await users.update(u.id, { grants: ['finance.access'] });
  const them = await unlocked(await t.login('noai@example.com', 'a-decent-password')); const n = ai.calls.length;
  const mine = await them('POST', '/loan-limit/calculate', {}); assert.equal(mine.status, 200, mine.text); assert.equal(mine.json.limit.source, 'deterministic'); assert.equal(ai.calls.length, n);
  assert.equal(mine.json.limit.maxBorrowMonthlyMinor, 0); assert.match(mine.json.limit.rationale, /no income recorded/i); // their own (empty) records, not the other user's
});

test('loan limit: block mode refuses a loan past either cap with 409 and the exact headroom, and leaves nothing behind', async () => {
  const { call, ai, history, borrow, wallet, t } = await setup();
  await history();
  assert.equal((await borrow('5,000,000')).status, 201); // no limit set for this month yet: nothing is enforced
  ai.reply = null; await call('POST', '/loan-limit/calculate', { useAi: false }); // 150,000 a month, 900,000 owed in total; 5,000,000 already owed and borrowed this month
  const s0 = (await call('GET', '/loan-limit')).json.status; assert.equal(s0.currentOwedMinor, 500_000_000); assert.equal(s0.state, 'exceeded'); assert.equal(s0.remainingOwedHeadroomMinor, 0);

  const refused = await borrow('1,000'); assert.equal(refused.status, 409); assert.equal(code(refused), 'loan_limit_exceeded');
  const d = refused.json.error.details; assert.deepEqual(d.reasons, ['max_owed', 'max_borrow_monthly']);
  assert.deepEqual([d.remainingOwedHeadroomMinor, d.remainingMonthlyBorrowHeadroomMinor, d.requestedMinor, d.overrideAllowed], [0, 0, 100_000, false]);
  assert.match(refused.json.error.message, /monthly loan limit/);
  assert.equal((await t.app.services.storage.collection('finance_debts').find({ limit: 20 })).length, 1); // nothing was created by the refusal
  const bal = (await call('GET', `/accounts/${wallet.id}`)).json.account.balanceMinor; assert.equal(bal, 50_000_000 + 3 * 10_000_000 + 500_000_000);
});

test('loan limit: block mode allows a loan that fits, refuses the one that would not, and reports headroom after each', async () => {
  const { call, ai, history, borrow, month } = await setup();
  await history(); ai.reply = null; await call('POST', '/loan-limit/calculate', { useAi: false }); // 150,000 a month; 900,000 total
  assert.equal((await borrow('100,000')).status, 201);
  let s = (await call('GET', '/loan-limit')).json.status; assert.deepEqual([s.remainingMonthlyBorrowHeadroomMinor, s.remainingOwedHeadroomMinor, s.monthlyUtilizationPercent, s.state], [5_000_000, 80_000_000, 67, 'ok']);
  const prev = (await call('GET', '/loan-limit/check?amount=60,000')).json; assert.deepEqual([prev.applies, prev.decision, prev.reasons], [true, 'block', ['max_borrow_monthly']]); // the form's live preview
  assert.equal((await call('GET', '/loan-limit/check?amount=40,000')).json.decision, 'near_limit'); // fits, but ends at 93% of the month
  assert.equal((await call('GET', '/loan-limit/check?amount=10,000')).json.decision, 'ok');
  const no = await borrow('50,000.01'); assert.equal(no.status, 409); assert.deepEqual(no.json.error.details.remainingMonthlyBorrowHeadroomMinor, 5_000_000);
  assert.equal((await borrow('50,000')).status, 201); // exactly the headroom
  s = (await call('GET', '/loan-limit')).json.status; assert.deepEqual([s.remainingMonthlyBorrowHeadroomMinor, s.monthlyState, s.state], [0, 'exceeded', 'exceeded']);
  // a loan dated in an earlier month does not use this month's borrowing cap (only the total cap)
  const old = new Date(`${month}-01T00:00:00Z`); old.setUTCMonth(old.getUTCMonth() - 2);
  assert.equal((await borrow('10,000', { startDate: `${old.toISOString().slice(0, 7)}-10` })).status, 201);
  // lending is never limited, and neither is recording an older loan with no cash movement
  assert.equal((await call('POST', '/debts', { direction: 'lent', counterparty: 'Ada', amount: '400,000', accountId: (await call('GET', '/accounts')).json.accounts[0].id, idempotencyKey: key() })).status, 201);
  assert.equal((await borrow('900,000', { noCashMovement: true, accountId: undefined })).status, 201);
});

test('loan limit: warn mode lets the loan through with a structured warning that is also audited', async () => {
  const { t, call, ai, history, borrow } = await setup();
  await history(); ai.reply = null; await call('POST', '/loan-limit/calculate', { useAi: false });
  assert.equal((await call('PATCH', '/loan-limit', { guardrailMode: 'warn' })).json.limit.guardrailMode, 'warn');
  const r = await borrow('400,000'); assert.equal(r.status, 201, r.text);
  assert.equal(r.json.limitWarning.code, 'loan_limit_exceeded'); assert.deepEqual(r.json.limitWarning.reasons, ['max_borrow_monthly']); assert.equal(r.json.limitWarning.requestedMinor, 40_000_000); assert.match(r.json.limitWarning.message, /can borrow/);
  const entry = (await t.app.services.storage.collection('finance_audit').find({ where: { action: 'debt.create' }, limit: 5 })).find((x) => x.changes?.limit);
  assert.deepEqual(entry.changes.limit, [null, 'loan_limit_exceeded']);
  const small = await borrow('1'); assert.equal(small.status, 201); assert.equal(small.json.limitWarning?.code, 'loan_limit_exceeded'); // still over the monthly cap: still warned
  // a retry with the same key replays the debt without a second warning or a second loan
  const key1 = key(), a = await borrow('500', { idempotencyKey: key1 }), b = await borrow('500', { idempotencyKey: key1 });
  assert.equal(a.status, 201); assert.equal(b.status, 200); assert.equal(b.json.replayed, true); assert.equal(b.json.limitWarning, undefined);
  assert.equal((await call('PATCH', '/loan-limit', { guardrailMode: 'loose' })).status, 400); assert.equal((await call('PATCH', '/loan-limit', {})).status, 400);
});

test('loan limit: "borrow anyway" works only when the person has allowed it, and is recorded', async () => {
  const { t, call, ai, history, borrow } = await setup();
  await history(); ai.reply = null; await call('POST', '/loan-limit/calculate', { useAi: false });
  const blocked = await borrow('400,000', { overrideLimit: true }); assert.equal(blocked.status, 409); assert.equal(code(blocked), 'loan_limit_exceeded'); assert.match(blocked.json.error.message, /switched off/); assert.equal(blocked.json.error.details.overrideAllowed, false);
  const s = (await call('PATCH', '/loan-limit', { allowOverride: true })).json; assert.deepEqual(s.settings, { guardrailMode: 'block', allowOverride: true });
  assert.equal((await borrow('400,000')).status, 409); // allowed, but still needs the explicit flag each time
  const ok = await borrow('400,000', { overrideLimit: true }); assert.equal(ok.status, 201, ok.text); assert.equal(ok.json.limitWarning.code, 'loan_limit_overridden');
  const entry = (await t.app.services.storage.collection('finance_audit').find({ where: { action: 'debt.create' }, limit: 5 })).find((x) => x.changes?.limit); assert.deepEqual(entry.changes.limit, [null, 'loan_limit_overridden']);
  assert.equal((await borrow('1', { overrideLimit: 'yes' })).status, 409); // only a real true counts
});

test('loan limit: every route needs the PIN, and the limit belongs to one person only', async () => {
  const { t, admin, call, ai, history, borrow, unlocked } = await setup();
  await history(); ai.reply = null; await call('POST', '/loan-limit/calculate', { useAi: false });
  await t.request('POST', `${B}/lock`, { cookie: admin.cookie });
  for (const [m, p, body] of [['GET', '/loan-limit'], ['GET', '/loan-limit/check?amount=5'], ['POST', '/loan-limit/calculate', {}], ['PATCH', '/loan-limit', { guardrailMode: 'warn' }]]) {
    const r = await t.request(m, B + p, { cookie: admin.cookie, body }); assert.equal(r.status, 423, `${m} ${p}`); assert.doesNotMatch(r.text, /maxOwedMinor|rationale/);
  }
  // another person sees no limit of mine and is not held to it
  await t.request('POST', '/api/users', { cookie: admin.cookie, body: { email: 'bola@example.com', displayName: 'Bola', password: 'a-decent-password', roleId: 'resident' } });
  const users = t.app.services.storage.collection('users'), u = (await users.find({ where: { email: 'bola@example.com' } }))[0]; await users.update(u.id, { grants: ['finance.access', 'finance.ai'] });
  const bola = await unlocked(await t.login('bola@example.com', 'a-decent-password'));
  assert.equal((await bola('GET', '/loan-limit')).json.limit, null);
  const acc = (await bola('POST', '/accounts', { name: 'Own', openingBalance: '1,000' })).json.account;
  assert.equal((await bola('POST', '/debts', { direction: 'borrowed', counterparty: 'X', amount: '10,000', accountId: acc.id, idempotencyKey: key() })).status, 201);
  void borrow;
});
