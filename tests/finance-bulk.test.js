// Orbit "Add many": the paste parser (pure text) and the bulk endpoint through the REAL app (validation, duplicates, atomic save, retries, access).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, closeAll } from './helpers.js';
import { parseLines, takeDate, takeAmount } from '../apps/finance/lib/bulkparse.js';
after(() => closeAll());
const B = '/api/apps/finance', PIN = '482915';

// ---------------- the parser ----------------
const T = '2026-12-05';
const parse = (text, extra = {}) => parseLines(text, { today: T, ...extra });

test('parser: dates on their own line apply to the lines below, in several styles', () => {
  const r = parse('Nov 3\nBolt 2500\n9 Nov:\nlunch 1,800.50\nMonday 12/11\ndata 3k\n2026-11-20\nrent 120000');
  assert.deepEqual(r.rows.map((x) => [x.date, x.description, x.amount]), [['2026-11-03', 'Bolt', '2500'], ['2026-11-09', 'lunch', '1800.5'], ['2026-11-12', 'data', '3000'], ['2026-11-20', 'rent', '120000']]);
  assert.deepEqual(r.skipped, []);
});
test('parser: a date at the start of a line applies to that line, day first, and a missing year means the latest past date', () => {
  assert.equal(takeDate('12/11 data 3k', T).date, '2026-11-12');
  assert.equal(takeDate('2nd Nov, airtime', T).date, '2026-11-02');
  assert.equal(takeDate('November 3rd bolt', T).date, '2026-11-03');
  assert.equal(takeDate('28 Dec gift', T).date, '2025-12-28'); // 28 Dec 2026 is in the future
  assert.equal(takeDate('5/12/25 x', T).date, '2025-12-05');
  assert.equal(takeDate('31/02 nonsense', T), null); // not a real date
  assert.equal(takeDate('2500 Bolt', T), null); // an amount is never a date
  assert.equal(takeDate('3.5 lunch', T), null); // nor is a decimal
});
test('parser: amounts, k suffix, currency marks, and which number wins', () => {
  assert.equal(takeAmount('Shoprite 18,400').amount, '18400');
  assert.equal(takeAmount('data 2.5k').amount, '2500');
  assert.equal(takeAmount('fuel N2500').amount, '2500');
  assert.equal(takeAmount('lunch ₦1,800.50').amount, '1800.5');
  assert.equal(takeAmount('Bolt 2 pax 3500').amount, '3500');
  assert.equal(takeAmount('5000kg of rice'), null); // a unit, not money
  assert.equal(takeAmount('just words'), null);
});
test('parser: + and income words mean money in; a dash is only a separator; lines with no amount are reported, not dropped silently', () => {
  const r = parse('+Salary 150000\nSalary - 200,000\nBolt - 2500\nreceived 5k from Ada\nnothing to see');
  assert.deepEqual(r.rows.map((x) => [x.type, x.amount]), [['income', '150000'], ['income', '200000'], ['expense', '2500'], ['income', '5000']]);
  assert.deepEqual(r.skipped, ['nothing to see']);
});
test('parser: undated lines use the default date; blank input gives nothing', () => {
  assert.equal(parse('Bolt 500', { defaultDate: '2026-10-01' }).rows[0].date, '2026-10-01');
  assert.deepEqual(parse('  \n\n'), { rows: [], skipped: [] });
});

// ---------------- the endpoint ----------------
async function setup() {
  const t = await startTestApp({}, { providers: { fake: { id: 'fake', async chat() { return { content: 'hi', toolCalls: [], usage: null }; } } } });
  const admin = await t.login('admin@example.com', 'correct-horse-battery');
  assert.equal((await t.request('POST', `${B}/install`, { cookie: admin.cookie })).status, 200);
  const unlocked = async (login) => {
    const su = await t.request('POST', `${B}/pin/setup`, { cookie: login.cookie, body: { pin: PIN, confirm: PIN } }); assert.equal(su.status, 201, su.text);
    let jar = `${login.cookie}; ${su.headers.get('set-cookie').split(';')[0]}`;
    return async (method, path, body) => { const r = await t.request(method, B + path, { cookie: jar, body }); const sc = r.headers.get('set-cookie'); if (sc?.startsWith('orbit_unlock=') && !sc.includes('Max-Age=0')) jar = `${login.cookie}; ${sc.split(';')[0]}`; return r; };
  };
  return { t, admin, call: await unlocked(admin) };
}
const daysAgo = (today, n) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 864e5).toISOString().slice(0, 10);

test('bulk: preview checks every row, finds duplicates and suggestions, adds the totals, and saves nothing', async () => {
  const { call } = await setup();
  const acct = (await call('POST', '/accounts', { name: 'OPay', openingBalance: '100,000' })).json.account;
  const cats = (await call('GET', '/categories')).json.categories, groceries = cats.find((c) => c.name === 'Groceries').id;
  const today = (await call('GET', '/meta')).json.today, d1 = daysAgo(today, 20), d2 = daysAgo(today, 19);
  await call('POST', '/transactions', { type: 'expense', amount: '4,000', accountId: acct.id, categoryId: groceries, description: 'Shoprite', date: d1, idempotencyKey: 'seed-key-0001' });
  const rows = [
    { date: d1, type: 'expense', amount: '4000', description: 'Shoprite' }, // already recorded
    { date: d2, type: 'expense', amount: '1500', description: 'Shoprite' }, // new, and the category is known from history
    { date: d2, type: 'expense', amount: '1500', description: 'Shoprite' }, // same as the row above
    { date: d2, type: 'income', amount: '20,000', description: 'Gift' },
    { date: d2, type: 'expense', amount: 'abc', description: 'bad amount' },
    { date: '', type: 'expense', amount: '10' },
    { date: d2, type: 'refund', amount: '10' },
  ];
  const r = await call('POST', '/transactions/bulk', { rows, accountId: acct.id, dryRun: true });
  assert.equal(r.status, 200, r.text);
  const j = r.json; assert.equal(j.applied, false); assert.equal(j.total, 7); assert.equal(j.valid, 4); assert.equal(j.invalid, 3); assert.equal(j.duplicates, 2);
  assert.equal(j.rows[0].duplicate, 'existing'); assert.equal(j.rows[1].duplicate, null); assert.equal(j.rows[2].duplicate, 'batch'); assert.equal(j.rows[2].duplicateOfRow, 2);
  assert.equal(j.rows[1].suggestion.categoryId, groceries);
  assert.ok(j.rows[4].errors.length && j.rows[5].errors[0] === 'Choose a date' && /income, expenses and transfers/.test(j.rows[6].errors[0]));
  assert.deepEqual(j.totals.NGN, { income: 2000000, expense: 4000 * 100 + 1500 * 100 * 2 }); // integer kobo, added by the server
  assert.equal((await call('GET', '/transactions')).json.total, 1, 'a preview saves nothing');
});

test('bulk: saves everything in one go, then a retry with the same batchId adds nothing', async () => {
  const { call } = await setup();
  const acct = (await call('POST', '/accounts', { name: 'Cash', openingBalance: '50,000' })).json.account, today = (await call('GET', '/meta')).json.today;
  const rows = [{ date: daysAgo(today, 30), type: 'expense', amount: '2,500', description: 'Bolt' }, { date: daysAgo(today, 29), type: 'income', amount: '10000', description: 'Gift' }, { date: daysAgo(today, 28), type: 'expense', amount: '1,200.50', description: 'Lunch' }];
  const body = { rows, accountId: acct.id, batchId: 'batch-0001-abcd', confirm: true };
  const a = await call('POST', '/transactions/bulk', body); assert.equal(a.status, 200, a.text); assert.equal(a.json.created, 3); assert.equal(a.json.replayed, 0);
  const list = (await call('GET', '/transactions')).json; assert.equal(list.total, 3); assert.ok(list.items.every((t) => t.source === 'bulk'));
  assert.equal((await call('GET', `/accounts/${acct.id}`)).json.account.balanceMinor, (50000 - 2500 + 10000 - 1200.5) * 100);
  const again = await call('POST', '/transactions/bulk', body); assert.equal(again.status, 200); assert.equal(again.json.created, 0); assert.equal(again.json.replayed, 3);
  assert.equal((await call('GET', '/transactions')).json.total, 3, 'a retry never doubles anything');
});

test('bulk: all or nothing, and it refuses unsafe requests', async () => {
  const { call } = await setup();
  const acct = (await call('POST', '/accounts', { name: 'Cash', openingBalance: '1,000' })).json.account, today = (await call('GET', '/meta')).json.today, ok = { date: today, type: 'expense', amount: '100', description: 'x' };
  const bad = await call('POST', '/transactions/bulk', { rows: [ok, { ...ok, amount: '-5' }, ok], accountId: acct.id, batchId: 'batch-0002-abcd', confirm: true });
  assert.equal(bad.status, 400); assert.equal(bad.json.error.code, 'invalid_rows'); assert.match(bad.json.error.message, /row 2/);
  assert.equal((await call('GET', '/transactions')).json.total, 0, 'one bad row means none are saved');
  assert.equal((await call('POST', '/transactions/bulk', { rows: [ok], accountId: acct.id, confirm: true })).json.error.code, 'idempotency_required');
  assert.equal((await call('POST', '/transactions/bulk', { rows: [ok], accountId: acct.id, batchId: 'batch-0003-abcd' })).json.applied, false, 'without confirm: true it is only a preview');
  assert.equal((await call('POST', '/transactions/bulk', { rows: Array(501).fill(ok), accountId: acct.id, dryRun: true })).json.error.code, 'too_many_rows');
  assert.equal((await call('POST', '/transactions/bulk', { rows: [], accountId: acct.id, dryRun: true })).status, 400);
  const sneaky = await call('POST', '/transactions/bulk', { rows: [{ ...ok, status: 'voided' }], accountId: acct.id, dryRun: true });
  assert.match(sneaky.json.rows[0].errors[0], /Unknown field/, 'an unknown field is a problem on that row');
  assert.equal((await call('POST', '/transactions/bulk', { rows: [{ ...ok, status: 'voided' }], accountId: acct.id, batchId: 'batch-0004-abcd', confirm: true })).json.error.code, 'invalid_rows');
  assert.equal((await call('POST', '/transactions/bulk', { rows: [ok], accountId: 'nope', dryRun: true })).json.rows[0].errors[0], 'Choose one of your accounts');
  assert.equal((await call('GET', '/transactions')).json.total, 0);
});

test('bulk: needs the unlock cookie and another person\'s account is never usable', async () => {
  const { t, admin, call } = await setup();
  const mine = (await call('POST', '/accounts', { name: 'Mine', openingBalance: '1,000' })).json.account;
  await t.request('POST', '/api/users', { cookie: admin.cookie, body: { email: 'x@example.com', displayName: 'X', password: 'a-decent-password', roleId: 'resident' } });
  const users = t.app.services.storage.collection('users'), u = (await users.find({ where: { email: 'x@example.com' } }))[0]; await users.update(u.id, { grants: ['finance.access', 'finance.export'] });
  const other = await t.login('x@example.com', 'a-decent-password'), su = await t.request('POST', `${B}/pin/setup`, { cookie: other.cookie, body: { pin: PIN, confirm: PIN } });
  const jar = `${other.cookie}; ${su.headers.get('set-cookie').split(';')[0]}`;
  const r = await t.request('POST', `${B}/transactions/bulk`, { cookie: jar, body: { rows: [{ date: '2026-01-01', amount: '5' }], accountId: mine.id, dryRun: true } });
  assert.equal(r.json.rows[0].errors[0], 'Choose one of your accounts');
  const locked = await t.request('POST', `${B}/transactions/bulk`, { cookie: admin.cookie, body: { rows: [], dryRun: true } }); assert.equal(locked.status, 423);
  assert.equal((await t.request('GET', `${B}/smart/gaps`, { cookie: admin.cookie })).status, 423);
});

test('gaps: finds quiet stretches, flags one that runs to today, and ignores the time before your first entry', async () => {
  const { call } = await setup();
  const acct = (await call('POST', '/accounts', { name: 'Cash', openingBalance: '1,000' })).json.account, today = (await call('GET', '/meta')).json.today;
  assert.deepEqual((await call('GET', '/smart/gaps')).json.stretches, [], 'nothing recorded yet, so nothing is "missing"');
  const add = (n) => call('POST', '/transactions', { type: 'expense', amount: '10', accountId: acct.id, date: daysAgo(today, n), idempotencyKey: `gap-key-${n}-xxxx` });
  for (const n of [50, 49, 40, 39]) await add(n); // quiet from 48 to 41 days ago (8 days), then quiet again from 38 days ago to today
  const g = (await call('GET', '/smart/gaps')).json;
  assert.equal(g.lastEntry, daysAgo(today, 39));
  assert.deepEqual(g.stretches.map((s) => [s.from, s.to, s.days, !!s.ongoing]), [[daysAgo(today, 38), today, 39, true], [daysAgo(today, 48), daysAgo(today, 41), 8, false]]);
  await add(2); await add(1); await add(0); // now the gap closes up to 3 days ago and nothing is ongoing
  const g2 = (await call('GET', '/smart/gaps')).json;
  assert.ok(!g2.stretches.some((s) => s.ongoing)); assert.equal(g2.stretches[0].to, daysAgo(today, 3));
});

test('bulk: transfers between your own accounts are saved as ONE move (both balances change), and a missing or same destination is refused', async () => {
  const { call } = await setup();
  const a = (await call('POST', '/accounts', { name: 'PalmPay', openingBalance: '10,000' })).json.account, b = (await call('POST', '/accounts', { name: 'OPay', openingBalance: '0' })).json.account, today = (await call('GET', '/meta')).json.today;
  const mv = { date: today, type: 'transfer', amount: '100', description: 'PalmPay to OPay', accountId: a.id, toAccountId: b.id };
  const pre = (await call('POST', '/transactions/bulk', { rows: [mv, { ...mv, toAccountId: undefined }, { ...mv, toAccountId: a.id }, { ...mv, amount: '5', type: 'expense' }], accountId: a.id, dryRun: true })).json;
  assert.equal(pre.valid, 1); assert.equal(pre.invalid, 3); assert.equal(pre.transfers, 1); assert.match(pre.rows[1].errors[0], /account the money goes to/); assert.match(pre.rows[2].errors[0], /two different accounts/); assert.match(pre.rows[3].errors[0], /Only transfers have a destination/);
  const r = await call('POST', '/transactions/bulk', { rows: [mv], accountId: a.id, batchId: 'move-batch-0001', confirm: true, source: 'statement' }); assert.equal(r.json.created, 1);
  assert.equal((await call('GET', `/accounts/${a.id}`)).json.account.balanceMinor, 9900_00); assert.equal((await call('GET', `/accounts/${b.id}`)).json.account.balanceMinor, 100_00);
  assert.equal((await call('GET', '/transactions')).json.total, 1, 'one transaction, not two');
});

test('bulk: the same amount on the same day in the same account is flagged "similar" even when it is described differently (a notification vs a statement)', async () => {
  const { call } = await setup();
  const acct = (await call('POST', '/accounts', { name: 'Moniepoint', openingBalance: '5,000' })).json.account, today = (await call('GET', '/meta')).json.today;
  await call('POST', '/transactions', { type: 'expense', amount: '400', accountId: acct.id, date: today, description: 'TRANSFER TO POS Transfer-AWOSANYA', idempotencyKey: 'sim-seed-0001' });
  const r = (await call('POST', '/transactions/bulk', { rows: [{ date: today, type: 'expense', amount: '400.00', description: 'Debit alert' }, { date: today, type: 'expense', amount: '401', description: 'Debit alert' }, { date: today, type: 'income', amount: '400', description: 'x' }], accountId: acct.id, dryRun: true })).json;
  assert.deepEqual(r.rows.map((x) => x.duplicate), ['similar', null, null]); assert.equal(r.duplicates, 1);
});
